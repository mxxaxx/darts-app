// A phone whose camera shows a recorded turn of real darts plays online: darts score by themselves and pulling them passes the turn.
// AGAIN=1 plays a second turn too. CLIP is an .mjpeg file at 30 fps, because Chrome plays it at that speed whatever it was made at. WANT is the expected darts, such as "T20 5 1".
// The clip must start with about 4 seconds of empty board: the scorer needs that long to load and time itself.
import { chromium, devices } from "playwright";
const base = process.env.APP_URL ?? "http://localhost:5173/", tag = Date.now().toString(36).slice(-5), shots = process.env.SHOTS;
const phone = async (n, args) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args });
  const { defaultBrowserType: _, ...d } = devices["iPhone 13"], p = await (await browser.newContext({ ...d, permissions: ["camera"] })).newPage(); p.setDefaultTimeout(15000);
  p.on("pageerror", (e) => console.log(n, e.message));
  await p.goto(base); await p.getByText("New here?").click(); await p.getByLabel("Email").fill(`${n}_${tag}@example.com`); await p.getByLabel("Password").fill("test-pass-123");
  await p.getByRole("button", { name: "Create account" }).click(); await p.getByLabel("Player name").fill(`${n}_${tag}`); await p.getByRole("button", { name: "Save name" }).click();
  await p.getByRole("heading", { name: "Play" }).waitFor(); p.tap_ = (t) => p.getByRole("button", { name: t, exact: true }).click(); p.end = () => browser.close(); return p;
};
const [a, b] = await Promise.all([phone("cam", ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${process.env.CLIP}`]), phone("opp", [])]);
let said = "", got = "", tips = new Set(), ok = false;
try {
  await a.goto(base + "#/new"); await a.tap_("Create game"); const code = await a.locator(".code").innerText();
  await b.goto(base + "#/join/" + code); await a.tap_("Start game"); await a.tap_("Turn on the camera");
  // a dart the camera missed can be added with two taps, and the camera keeps going
  await a.locator(".tip").waitFor();
  if (process.env.MISSED) { await a.getByRole("button", { name: "Add a missed dart" }).first().click(); await a.locator(".pad").getByRole("button", { name: "9", exact: true }).click(); await a.locator(".tip").waitFor(); }
  const t0 = Date.now();
  while (Date.now() - t0 < 45000) {
    const tip = await a.locator(".tip").textContent({ timeout: 100 }).catch(() => ""); if (tip && !tips.has(tip)) { tips.add(tip); console.log(((Date.now() - t0) / 1000).toFixed(1) + "s", tip); }
    if (!said && await a.locator(".warn").isVisible()) { said = await a.locator(".warn").innerText(); console.log(((Date.now() - t0) / 1000).toFixed(1) + "s", said.replace(/\n/g, " / ")); if (shots) await a.screenshot({ path: `${shots}/pull.png` }); }
    const now = (await b.locator(".darts button").allInnerTexts()).join(" ").replace(/\s*check/g, " check").replace(/\s+/g, " ");
    if (now && now !== got) { got = now; console.log(((Date.now() - t0) / 1000).toFixed(1) + "s opponent sees:", got); if (shots) await a.screenshot({ path: `${shots}/cam.png` }); }
    if (await b.getByRole("button", { name: "Treble" }).isVisible()) { ok = true; break; }
    await a.waitForTimeout(150);
  }
  // The next turn needs no tap on the camera phone either.
  if (ok && process.env.AGAIN) { const one = got; got = ""; await b.getByRole("button", { name: "All three missed" }).click(); ok = false;
    for (const end = Date.now() + 40000; Date.now() < end && !ok; await a.waitForTimeout(150)) { const now = (await b.locator(".darts button").allInnerTexts()).join(" ").replace(/\s*check/g, " check").replace(/\s+/g, " "); if (now) got = now; ok = !!got && await b.getByRole("button", { name: "Treble" }).isVisible(); }
    console.log("second turn:", got); if (got !== one) ok = false; }
  console.log(ok ? "turn passed by pulling the darts" : "the turn never passed");
  if (!ok || (process.env.WANT && process.env.WANT !== got)) { console.log("FAILED, wanted", process.env.WANT, "got", got); process.exitCode = 1; } else console.log("camera ok");
} finally { if (shots) await a.screenshot({ path: `${shots}/cam-end.png` }); await Promise.all([a.end(), b.end()]); }
