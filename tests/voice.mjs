// FAULT breaks the microphone in one way: "worklet" or "stuck" (it must recover by itself and still pass), "missing" or "denied" (it must say so).
// Speaks to the app: a phone whose microphone plays recorded commands plays practice. Needs `npm run dev` or a preview.
// TALK is a 16 kHz mono WAV with the commands in it (project files: modules/test/voice-talk.wav). WANT lists the lines that should show, separated by "|".
import { chromium, devices } from "playwright";
import assert from "node:assert/strict";
const base = process.env.APP_URL ?? "http://localhost:5173/", shots = process.env.SHOTS, want = process.env.WANT.split("|");
const { defaultBrowserType: _, ...phone } = devices["iPhone 13"];
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${process.env.TALK}%noloop`, "--autoplay-policy=no-user-gesture-required"] });
const ctx = await browser.newContext({ ...phone, permissions: ["microphone", "camera"] }), p = await ctx.newPage(), errors = [];
p.setDefaultTimeout(10000); p.on("pageerror", (e) => errors.push(e.message)); p.on("console", (m) => ["warning", "error"].includes(m.type()) && console.log("console:", m.text().slice(0, 200)));
const id = "11111111-1111-4111-8111-111111111111", exp = Math.floor(Date.now() / 1000) + 36000, b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const user = { id, aud: "authenticated", role: "authenticated", email: "me@example.com", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const session = JSON.stringify({ access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: id, exp, role: "authenticated" })}.x`, refresh_token: "r", token_type: "bearer", expires_in: 36000, expires_at: exp, user });
const fault = process.env.FAULT;
await ctx.addInitScript((f) => {
  if (f === "worklet") window.AudioWorkletNode = class extends AudioWorkletNode { get port() { return { set onmessage(_) {} }; } }; // sound never comes out of it
  if (f === "stuck") { let n = 0; const A = AudioContext; window.AudioContext = class extends A { constructor(o) { super(o); if (++n < 3) { void super.suspend(); this.resume = () => new Promise(() => {}); } } }; } // an engine that never wakes
  if (f === "missing" || f === "denied") navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("test", f === "missing" ? "NotFoundError" : "NotAllowedError"));
}, fault);
await ctx.addInitScript((s) => { localStorage.setItem("sb-127-auth-token", s); localStorage.setItem("sb-wgiyjgiulywtahjmrzpu-auth-token", s); }, session);
await ctx.route(/127\.0\.0\.1:54321|supabase\.co/, (r) => { const u = r.request().url(); return r.fulfill({ headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, json: u.includes("/profiles") ? { id, username: "malik" } : u.includes("/user") ? user : [] }); });
const tap = (t) => p.getByRole("button", { name: t, exact: true }).click(), hit = (s) => p.locator(".pad").getByRole("button", { name: String(s), exact: true }).click();
try {
  await p.goto(base); await tap("Practice alone"); await tap("Change the game"); await tap("501"); await tap("Nobody"); await tap("Start practice");
  await tap("Treble"); await hit(20); await hit(5); await hit(1);
  if (process.env.CAMERA) { await tap("Turn on the camera"); await p.waitForTimeout(500); }
  const t0 = Date.now(); await p.getByRole("button", { name: "Turn voice control on" }).click();
  if (fault === "missing" || fault === "denied") { await p.getByText(fault === "missing" ? "No microphone found" : "Microphone access is off").waitFor(); await p.locator(".mic.off").waitFor(); console.log("voice ok,", fault); process.exit(0); }
  await p.locator(".mic.ready").waitFor({ timeout: 40000 }); console.log(`ready after ${Date.now() - t0} ms`);
  const got = [];
  while (Date.now() - t0 < 60000 && got.length < want.length) {
    const l = await p.locator(".heard").textContent({ timeout: 50 }).catch(() => null);
    if (l && !/^(Loading|Listening|No sound|Now I hear)/.test(l) && l !== got.at(-1)) { got.push(l); console.log(((Date.now() - t0) / 1000).toFixed(1) + "s", l); if (shots) await p.screenshot({ path: `${shots}/voice-${got.length}.png` }); }
    await p.waitForTimeout(40);
  }
  assert.deepEqual(got, want); assert.deepEqual(errors, []);
  await p.getByRole("button", { name: "Turn voice control off" }).click(); await p.locator(".mic.off").waitFor();
  await tap("Menu"); await tap("What can I say?"); if (shots) await p.screenshot({ path: `${shots}/voice-help.png` });
  console.log("voice ok");
} finally { await browser.close(); }
