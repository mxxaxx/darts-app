// Practice alone with nothing but the camera: a recorded turn plays over and over, and after "Turn on the camera" nobody touches the phone.
// CLIP is an .mjpeg file at 30 fps, which Chrome repeats. TURNS is how many turns must pass, WANT the darts of each, such as "3 3 19".
// DROP=all acts as if the camera misses every dart, DROP=first the first one of each turn: the app must notice from the count and still end the turn.
// It must start with about 4 seconds of empty board: the scorer needs that long to load and time itself.
import { chromium, devices } from "playwright";
import assert from "node:assert/strict";
const base = process.env.APP_URL ?? "http://localhost:5173/", shots = process.env.SHOTS;
const { defaultBrowserType: _, ...phone } = devices["iPhone 13"];
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${process.env.CLIP}`, "--autoplay-policy=no-user-gesture-required"] });
const ctx = await browser.newContext({ ...phone, permissions: ["camera"] }), p = await ctx.newPage(), errors = [];
p.setDefaultTimeout(15000);
p.on("pageerror", (e) => errors.push(e.message));
const id = "11111111-1111-4111-8111-111111111111", exp = Math.floor(Date.now() / 1000) + 36000;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const user = { id, aud: "authenticated", role: "authenticated", email: "me@example.com", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const session = { access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: id, exp, role: "authenticated" })}.x`, refresh_token: "r", token_type: "bearer", expires_in: 36000, expires_at: exp, user };
await ctx.addInitScript((s) => { localStorage.setItem("sb-127-auth-token", s); localStorage.setItem("sb-wgiyjgiulywtahjmrzpu-auth-token", s); }, JSON.stringify(session));
await ctx.route(/127\.0\.0\.1:54321|supabase\.co/, (r) => {
  const u = r.request().url();
  return r.fulfill({ headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, json: u.includes("/profiles") ? { id, username: "malik" } : u.includes("/user") ? user : [] });
});
// Counts how often the clip "next" really plays, by its length in bytes.
await ctx.addInitScript(() => {
  window.sounds = []; window.cue = -1; const sizes = new WeakMap(), decode = AudioContext.prototype.decodeAudioData, start = AudioBufferSourceNode.prototype.start;
  AudioContext.prototype.decodeAudioData = async function (b) { const n = b.byteLength, r = await decode.call(this, b); sizes.set(r, n); return r; };
  AudioBufferSourceNode.prototype.start = function (...a) { if (this.buffer && sizes.has(this.buffer)) window.sounds.push(sizes.get(this.buffer)); return start.apply(this, a); };
  const real = window.fetch; window.fetch = async (...a) => { const r = await real(...a); if (String(a[0]).endsWith("caller-en-gb.bin")) { const b = await r.clone().arrayBuffer(), n = new DataView(b).getUint32(0, true); window.cue = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 4, n))).next[1]; } return r; };
});
await ctx.addInitScript((drop) => {
  window.counts = []; let first = true;
  window.Worker = class extends Worker { set onmessage(f) { super.onmessage = (e) => {
    const { event, value } = e.data; if (event === "count") window.counts.push(value);
    if (drop === "all" && ["dart", "dartsRemoved"].includes(event)) return;
    if (event === "dartsRemoved") first = true;
    if (event === "dart" && first) { first = false; if (drop === "first") return; }
    f(e);
  }; } };
}, process.env.DROP);
const tap = (t) => p.getByRole("button", { name: t, exact: true }).click(), turns = Number(process.env.TURNS ?? 3), t0 = Date.now();
const saved = () => p.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "{}").current?.state, `practice.${id}`);
try {
  await p.goto(base);
  // a best leg to play against, with AGAINST="My best leg"
  await p.evaluate((k) => localStorage.setItem(k, JSON.stringify({ log: [], bests: { "501d": { darts: 30, turns: Array(10).fill([{ s: 1, m: 1 }, { s: 5, m: 1 }, { s: 1, m: 1 }]) } } })), `practice.${id}`);
  await tap("Practice alone"); 
  // or a practice drill, with DRILL="Count up"
  if (process.env.DRILL) { await p.locator(".drill").filter({ hasText: process.env.DRILL }).click(); await tap("Start drill"); }
  else { await tap("Change the game"); await tap("501"); await tap(process.env.AGAINST ?? "Nobody"); await tap("Start practice"); }
  await tap("Turn on the camera");
  await p.evaluate(() => { window.warned = []; new MutationObserver(() => { const t = document.querySelector(".warn[role=status]")?.innerText.replace(/\d+\)|\n/g, " "); if (t && window.warned.at(-1) !== t) window.warned.push(t); }).observe(document.body, { subtree: true, childList: true, characterData: true }); });
  let log = "", s;
  while (Date.now() - t0 < 75000) {
    s = await saved(); const now = s.turns.filter((t) => t.p !== "ghost").map((t) => t.darts.map((d) => ["miss", "", "D", "T"][d.m] + (d.m ? d.s : "")).join(" ")).join(" / ");
    if (now !== log) { log = now; console.log(((Date.now() - t0) / 1000).toFixed(1) + "s", now); }
    if (now.split(" / ").length > turns) break;
    await p.waitForTimeout(200);
  }
  const warned = await p.evaluate(() => window.warned); console.log("counts:", await p.evaluate(() => window.counts.map((c) => `${c.seen}@${c.sure.toFixed(2)}`).join(" ")), "warnings:", warned);
  if (shots) await p.screenshot({ path: `${shots}/handsfree.png` });
  assert.ok(log.split(" / ").length > turns, "turns did not pass by themselves");
  if (process.env.WANT) for (const t of log.split(" / ").slice(0, turns)) assert.equal(t, process.env.WANT);
  await p.waitForTimeout(5000); const cues = await p.evaluate(() => window.sounds.filter((x) => x === window.cue).length); console.log("spoken cues:", cues); assert.ok(cues >= turns, "the next three darts were not called");
  await tap("Menu"); console.log(await p.getByText("Camera speed on this phone").innerText());
  if (shots) await p.screenshot({ path: `${shots}/handsfree-menu.png` });
  assert.deepEqual(errors, []); console.log("hands-free ok");
} finally { await browser.close(); }
