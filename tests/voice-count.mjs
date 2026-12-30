// "No darts" is checked against the darts the camera counts. Needs `npm run dev`. See voice.mjs for the sign-in.
// CLIP (.mjpeg, 30 fps) shows an empty board and then one dart that stays. ASK is a WAV that says "no darts", "yes", "undo"; QUICK says "no darts" every few seconds.
// All three are in the project files: modules/test/count (one-clean.mjpeg; one.mjpeg shows a second dart for a moment).
import { chromium, devices } from "playwright";
import assert from "node:assert/strict";
const base = process.env.APP_URL ?? "http://localhost:5173/", shots = process.env.SHOTS, { defaultBrowserType: _, ...phone } = devices["iPhone 13"];
const id = "11111111-1111-4111-8111-111111111111", exp = Math.floor(Date.now() / 1000) + 36000, b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const user = { id, aud: "authenticated", role: "authenticated", email: "me@example.com", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const session = JSON.stringify({ access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: id, exp, role: "authenticated" })}.x`, refresh_token: "r", token_type: "bearer", expires_in: 36000, expires_at: exp, user });

async function run(name, talk, counted, done) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${process.env.CLIP}`, `--use-file-for-fake-audio-capture=${talk}%noloop`, "--autoplay-policy=no-user-gesture-required"] });
  const ctx = await browser.newContext({ ...phone, permissions: ["microphone", "camera"] }), p = await ctx.newPage(), got = [], errors = [];
  p.setDefaultTimeout(20000); p.on("pageerror", (e) => errors.push(e.message));
  await ctx.addInitScript((s) => { localStorage.setItem("sb-127-auth-token", s); localStorage.setItem("sb-wgiyjgiulywtahjmrzpu-auth-token", s); }, session);
  await ctx.route(/127\.0\.0\.1:54321|supabase\.co/, (r) => { const u = r.request().url(); return r.fulfill({ headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, json: u.includes("/profiles") ? { id, username: "malik" } : u.includes("/user") ? user : [] }); });
  const tap = (t) => p.getByRole("button", { name: t, exact: true }).click(), mic = () => p.getByRole("button", { name: "Turn voice control on" }).click();
  try {
    await p.goto(base); await tap("Practice alone"); await tap("Change the game"); await tap("501"); await tap("Nobody"); await tap("Start practice");
    if (!counted) await mic();
    await tap("Turn on the camera");
    const t0 = Date.now(), log = (x) => console.log(name, `${((Date.now() - t0) / 1000).toFixed(1)}s`, x);
    let score = "";
    if (counted) { await p.waitForFunction(() => /\d/.test(document.querySelector(".darts button")?.textContent ?? "")); log("dart scored"); await p.waitForTimeout(7000); await mic(); }
    while (Date.now() - t0 < 50000 && !done(got)) {
      const l = await p.locator(".heard").textContent({ timeout: 50 }).catch(() => null), d = (await p.locator(".darts button").allInnerTexts()).join(" ").replace(/\s+/g, " ");
      if (d !== score) { score = d; log(`darts: ${d}`); }
      if (l && !/^(Loading|Listening|Heard|No sound|Now I hear)/.test(l) && l !== got.at(-1)) { got.push(l); log(l); if (shots) await p.screenshot({ path: `${shots}/count-${name}-${got.length}.png` }); }
      await p.waitForTimeout(40);
    }
    assert.deepEqual(errors, []); assert.ok(done(got), `${name}: ${got.join(" | ")}`);
  } finally { if (shots) await p.screenshot({ path: `${shots}/count-${name}-end.png` }); await browser.close(); }
}
await run("counted", process.env.ASK, true, (g) => g.length === 3 && /^The camera sees 1 dart in the board\. Clear anyway/.test(g[0]) && /^Cleared 1 dart\./.test(g[1]) && /^Brought back 1 dart/.test(g[2]));
// Whichever comes first: the count, so it asks, or the words, so it clears and tells afterwards.
await run("quick", process.env.QUICK, false, (g) => /^The camera sees 1 dart in the board/.test(g.find((l) => /camera|Cleared/.test(l)) ?? "") || g.some((l, i) => /^The camera still sees 1 dart\./.test(l) && g.slice(0, i).some((x) => /^Cleared 1 dart\./.test(x))));
console.log("voice count ok");
