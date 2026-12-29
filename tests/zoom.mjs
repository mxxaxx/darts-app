// Zooming a simulated phone camera must never add, lose or repeat a dart.
// The camera is a canvas showing CLIP_URL (three darts, then pulled) and it honours the zoom setting like a phone.
import { chromium, devices } from "playwright";
import assert from "node:assert/strict";
const base = process.env.APP_URL ?? "http://localhost:5173/", clip = process.env.CLIP_URL, tag = Date.now().toString(36).slice(-5), shots = process.env.SHOTS;
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const fake = (url) => {
  navigator.mediaDevices.getUserMedia = async () => {
    const v = document.createElement("video"); v.src = url; v.muted = true; await new Promise((r, j) => { v.onloadeddata = r; v.onerror = j; v.load(); }); await new Promise((r) => { v.onseeked = r; v.currentTime = 0.2; });
    const c = document.createElement("canvas"); c.width = 1920; c.height = 1080; const x = c.getContext("2d");
    let zoom = 1; const cam = (window.cam = { v, calls: 0, shake: 0, get zoom() { return zoom; } });
    // half size at zoom 1 and a little off centre: a board that is too far away
    setInterval(() => { const k = zoom * 0.5, sx = (Math.random() - 0.5) * cam.shake, sy = (Math.random() - 0.5) * cam.shake; x.fillStyle = "#444"; x.fillRect(0, 0, 1920, 1080); x.drawImage(v, 960 + (60 - 960) * k + sx, 540 + (20 - 540) * k + sy, 1920 * k, 1080 * k); }, 40);
    const st = c.captureStream(25), t = st.getVideoTracks()[0];
    t.getCapabilities = () => ({ zoom: { min: 1, max: 10 } }); t.getSettings = () => ({ zoom, width: 1920, height: 1080 });
    t.applyConstraints = async (q) => { cam.calls++; const to = q.advanced[0].zoom, from = zoom; for (let i = 1; i <= 6; i++) { await new Promise((r) => setTimeout(r, 40)); zoom = from + ((to - from) * i) / 6; } };
    return st;
  };
};
const phone = async (n) => {
  const { defaultBrowserType: _, ...d } = devices["iPhone 13"], p = await (await browser.newContext(d)).newPage(); p.setDefaultTimeout(15000);
  if (n === "zoo") await p.addInitScript(fake, clip);
  p.on("pageerror", (e) => { console.log(n, e.message); process.exitCode = 1; });
  await p.goto(base); await p.getByText("New here?").click(); await p.getByLabel("Email").fill(`${n}_${tag}@example.com`); await p.getByLabel("Password").fill("test-pass-123");
  await p.getByRole("button", { name: "Create account" }).click(); await p.getByLabel("Player name").fill(`${n}_${tag}`); await p.getByRole("button", { name: "Save name" }).click();
  await p.getByRole("heading", { name: "Play" }).waitFor(); p.tap_ = (t) => p.getByRole("button", { name: t, exact: true }).click(); return p;
};
const [a, b] = await Promise.all([phone("zoo"), phone("wat")]);
const seen = async () => (await b.locator(".darts button").allInnerTexts()).join(" ").replace(/\s*check/g, " check").replace(/\s+/g, " ").trim();
const locked = () => a.getByText("Board found").waitFor();
const expectDarts = async (want, why) => { const end = Date.now() + 9000; let g; while ((g = (await seen()).replace(/ check/g, "")) !== want && Date.now() < end) await a.waitForTimeout(150); assert.equal(g, want, why); };
const calm = async (want, why) => { await locked(); await a.waitForTimeout(3000); assert.equal((await seen()).replace(/ check/g, ""), want, why); };
const at = (s) => a.evaluate((t) => { cam.v.currentTime = t; }, s);
try {
  await a.goto(base + "#/new"); await a.tap_("Create game"); const code = await a.locator(".code").innerText();
  await b.goto(base + "#/join/" + code); await a.tap_("Start game"); await a.tap_("Turn on the camera");
  await calm("", "nothing thrown yet"); if (shots) await a.screenshot({ path: `${shots}/zoom1.png` });
  await a.tap_("Zoom in"); await a.tap_("Zoom in"); await calm("", "zooming in on an empty board adds nothing");
  await a.tap_("Fit board"); await calm("", "fitting the board adds nothing"); if (shots) await a.screenshot({ path: `${shots}/zoom2.png` });
  const k = await a.evaluate(() => cam.zoom); assert.ok(k > 1.6 && k < 2.6, `fit chose ${k}`);
  await at(5); await expectDarts("3", "first dart");
  // the score is compared with the darts the camera counts: silent while they agree, a warning when they do not
  const warn = a.locator(".warn[role=status]"), pick = (n) => a.locator(".pad").getByRole("button", { name: n, exact: true }).click();
  await a.waitForTimeout(8000); assert.equal(await warn.count(), 0, "no warning while the score is right");
  await a.getByRole("button", { name: "Add a missed dart" }).first().click(); await pick("9");
  await a.getByText("The camera sees 1 dart, but 2 are scored").waitFor(); if (shots) await a.screenshot({ path: `${shots}/count.png` });
  await a.locator(".darts button").nth(1).click(); await a.getByRole("button", { name: "No such dart" }).click(); await warn.waitFor({ state: "detached" });
  await a.tap_("Zoom out"); await calm("3", "zooming out with a dart in the board adds nothing");
  await a.tap_("Zoom in"); await calm("3", "zooming in with a dart in the board adds nothing");
  await at(8); await expectDarts("3 3", "second dart"); await at(11); await expectDarts("3 3 19", "third dart");
  await a.tap_("Zoom out"); await locked(); await a.waitForTimeout(1500); assert.equal(await b.getByText("is throwing").count(), 1, "zooming does not pass the turn");
  await at(0.2); await b.getByRole("button", { name: "Treble" }).waitFor();
  console.log("zoom ok");
} catch (e) { console.log("seen:", await seen().catch(() => "")); if (shots) await a.screenshot({ path: `${shots}/zoom-fail.png` }); throw e; } finally { await browser.close(); }
