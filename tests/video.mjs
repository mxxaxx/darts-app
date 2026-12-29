// Two phones with fake cameras play a video game against a local Supabase: the watcher must see the thrower's picture move.
import { chromium, devices } from "playwright";
import assert from "node:assert/strict";
const base = process.env.APP_URL ?? "http://localhost:5173/", tag = Date.now().toString(36).slice(-5), shots = process.env.SHOTS;
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--disable-features=WebRtcHideLocalIpsWithMdns"] });
const errors = [];
const phone = async (n) => {
  const { defaultBrowserType: _, ...d } = devices["iPhone 13"], p = await (await browser.newContext({ ...d, permissions: ["camera"] })).newPage(); p.setDefaultTimeout(15000);
  p.on("pageerror", (e) => errors.push(e.message)); p.on("console", (m) => /error|warning/.test(m.type()) && !/onnx|GPU|WebGL/i.test(m.text()) && errors.push(m.text()));
  await p.goto(base); await p.getByText("New here?").click(); await p.getByLabel("Email").fill(`${n}_${tag}@example.com`); await p.getByLabel("Password").fill("test-pass-123");
  await p.getByRole("button", { name: "Create account" }).click(); await p.getByLabel("Player name").fill(`${n}_${tag}`); await p.getByRole("button", { name: "Save name" }).click();
  await p.getByRole("heading", { name: "Play" }).waitFor(); p.tap_ = (t) => p.getByRole("button", { name: t, exact: true }).click(); return p;
};
const [a, b] = await Promise.all([phone("vid"), phone("wat")]);
try {
  await a.goto(base + "#/new"); await a.getByRole("switch", { name: "Live video" }).click(); await a.tap_("Create game");
  const code = await a.locator(".code").innerText(); await b.goto(base + "#/join/" + code); await a.tap_("Start game");
  // everything fits on the smallest layout: nothing covers the keypad
  const box = (l) => l.boundingBox(), pad = await box(a.locator(".pad .wide")), end = await box(a.getByRole("button", { name: "All three missed" }));
  assert.ok(pad.y + pad.height <= end.y, `keypad overlaps by ${pad.y + pad.height - end.y}px`); assert.ok(end.y + end.height <= a.viewportSize().height);
  await Promise.all([a, b].map((p) => p.tap_("Turn on the camera")));
  const moving = async (p) => { const v = p.locator(".media.big video"); await v.waitFor(); await p.waitForFunction(() => { const v = [...document.querySelectorAll(".media.big video")].at(-1); return v?.videoWidth > 0 && v.currentTime > 0.5; }); };
  await moving(b); if (shots) await b.screenshot({ path: `${shots}/video.png` });
  // no board in the fake camera's picture: the scorer loads, finds nothing and says so
  await a.getByText(/Looking for the board|Move |Point |light/i).first().waitFor({ timeout: 25000 }); if (shots) await a.screenshot({ path: `${shots}/camera.png` });
  await a.tap_("Tap in scores by hand");
  for (const s of ["20", "19", "18"]) await a.locator(".pad").getByRole("button", { name: s, exact: true }).click();
  if (shots) await a.screenshot({ path: `${shots}/thrower.png` });
  await a.tap_("Darts out, next player"); await moving(a);
  assert.deepEqual(errors, []); console.log("video ok");
} catch (e) { if (shots) { await a.screenshot({ path: `${shots}/va.png` }); await b.screenshot({ path: `${shots}/vb.png` }); } console.log(errors); throw e; } finally { await browser.close(); }
