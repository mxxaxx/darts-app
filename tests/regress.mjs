// Bugs that a real game ran into, or would have. Needs `npm run dev` and `npx supabase start`, like e2e.mjs.
// ONLY=rematch,video runs a part of it.
import { chromium, devices } from "playwright";
const base = process.env.APP_URL ?? "http://localhost:5173/", api = process.env.API_URL ?? "http://127.0.0.1:54321", only = process.env.ONLY?.split(",");
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--disable-features=WebRtcHideLocalIpsWithMdns"] });
const { defaultBrowserType: _, ...iphone } = devices["iPhone 13"];
let count = 0;
const phone = async (n) => {
  const p = await (await browser.newContext({ ...iphone, permissions: ["camera"] })).newPage(), name = `${n}${++count}_${Date.now().toString(36).slice(-5)}`; p.setDefaultTimeout(9000);
  p.errors = []; p.on("pageerror", (e) => p.errors.push(e.message)); p.name = name;
  await p.goto(base); await p.getByText("New here?").click(); await p.getByLabel("Email").fill(`${name}@example.com`); await p.getByLabel("Password").fill("test-pass-123");
  await p.getByRole("button", { name: "Create account" }).click(); await p.getByLabel("Player name").fill(name); await p.getByRole("button", { name: "Save name" }).click();
  await p.getByRole("heading", { name: "Play" }).waitFor();
  p.tap_ = (t) => p.getByRole("button", { name: t, exact: true }).click();
  p.hit = (s) => p.locator(".pad").getByRole("button", { name: String(s), exact: true }).click();
  const token = await p.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.endsWith("auth-token")))).access_token);
  /** Talks to the game server without the screen, to get to a position quickly. */
  p.op = async (body) => {
    const r = await (await fetch(`${api}/functions/v1/game`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
    if (r.error) throw new Error(r.error); return r.game;
  };
  p.act = (id, action) => p.op({ op: "act", id, action, aid: crypto.randomUUID() });
  return p;
};
const pair = async (cfg = {}, video = false) => {
  const [a, b] = await Promise.all([phone("ann"), phone("bob")]);
  const g = await a.op({ op: "create", cfg: { start: 501, legsToWin: 1, teamSize: 1, ...cfg }, video, invite: [] });
  await b.op({ op: "join", code: g.code }); await a.op({ op: "start", id: g.id });
  await Promise.all([a, b].map((p) => p.goto(`${base}#/game/${g.id}`)));
  await a.getByRole("button", { name: "Treble" }).waitFor(); await b.getByText("is throwing").waitFor();
  return [a, b, g];
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tests = {
  // After a long leg, the live update about a rematch leaves the scores out, because they did not change.
  async rematch() {
    const [a, b, g] = await pair();
    for (let t = 0; t < 20; t++) for (const x of [0, 1, 2, 3]) await (t % 2 ? b : a).act(g.id, x < 3 ? { type: "dart", s: 1 + ((t * 7 + x * 3) % 6), m: 1, src: "c", conf: 0.5 + ((t * 13 + x * 29) % 50) / 100 } : { type: "endTurn" });
    await b.act(g.id, { type: "resign" });
    await Promise.all([a.getByText("You won").waitFor(), b.getByText(`${a.name} won`).waitFor()]);
    await wait(1500); await a.tap_("Rematch"); await b.tap_("Join the rematch"); await b.getByText("starts the game").waitFor();
    return [a, b];
  },
  // The thrower has no camera on: say who is throwing instead of showing a black picture.
  async video() {
    const [a, b] = await pair({}, true);
    await wait(4000); await b.getByText("is throwing").waitFor({ timeout: 1000 }); await b.getByText("Their camera is off").waitFor({ timeout: 1000 });
    await a.tap_("Turn on the camera"); await b.waitForFunction(() => { const v = document.querySelector(".media.big video"); return v?.videoWidth > 0 && v.currentTime > 0.3; });
    await a.tap_("Menu"); await a.tap_("Turn off the camera"); await b.getByText("Their camera is off").waitFor();
    return [a, b];
  },
  // Going to another tab and straight back must not stop live invites.
  async invites() {
    const [a, b] = await Promise.all([phone("ann"), phone("bob")]);
    // a mobile network answers slower than this computer does
    await b.routeWebSocket(/realtime/, (ws) => { const s = ws.connectToServer(); ws.onMessage((m) => setTimeout(() => s.send(m), 150)); s.onMessage((m) => setTimeout(() => ws.send(m), 150)); }); await b.reload();
    await a.goto(base + "#/friends"); await a.getByLabel("Player name").fill(b.name); await a.tap_("Add"); await b.locator(".badge").waitFor(); await b.goto(base + "#/friends"); await b.tap_("Accept"); await b.getByRole("button", { name: "Remove" }).waitFor();
    await b.evaluate(async () => { for (const h of ["#/", "#/friends", "#/"]) { location.hash = h; await new Promise((r) => setTimeout(r, 60)); } });
    await wait(4000);
    const id = await b.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.endsWith("auth-token")))).user.id);
    await a.op({ op: "create", cfg: { start: 101, legsToWin: 1, teamSize: 1 }, invite: [id] }); await b.locator(".call").getByText("wants to play").waitFor();
    return [a, b];
  },
  // Three quick taps and then leaving the game: all three darts count.
  async leave() {
    const [a, b] = await pair();
    await a.route("**/functions/v1/game", async (r) => { await wait(400); await r.continue(); });
    for (const s of [20, 19, 18]) await a.hit(s);
    await a.tap_("Menu"); await a.tap_("Leave for now"); await b.locator(".score .n", { hasText: "444" }).waitFor();
    return [a, b];
  },
  // The other side asks for a correction while darts are in the air: those darts still count.
  async asking() {
    const [a, b, g] = await pair();
    for (const s of [20, 20, 20]) await a.hit(s); await a.tap_("Darts out, next player"); await b.getByRole("button", { name: "Treble" }).waitFor();
    await a.act(g.id, { type: "propose", turn: 0, i: 0, s: 5, m: 1 });
    await b.act(g.id, { type: "dart", s: 19, m: 1, src: "c" });
    await b.tap_("Agree"); await a.locator(".score .n", { hasText: "456" }).waitFor(); await a.locator(".score .n", { hasText: "482" }).waitFor();
    return [a, b];
  },
  // One stuck request must not hold up the darts behind it.
  async stuck() {
    const [a, b] = await pair(); let first = true;
    await a.route("**/functions/v1/game", async (r) => { if (first) { first = false; return; } await r.continue(); });
    await a.hit(20); await a.hit(19); await b.locator(".score .n", { hasText: "462" }).waitFor({ timeout: 20000 });
    return [a, b];
  },
};
const failed = [];
await Promise.all(Object.entries(tests).filter(([n]) => !only || only.includes(n)).map(async ([n, f]) => {
  try { const bad = (await f()).flatMap((p) => p.errors); if (bad.length) throw new Error(bad.join("\n")); console.log("ok", n); } catch (e) { failed.push(n); console.log("FAILED", n, e.message.split("\n").slice(0, 3).join(" ")); }
}));
await browser.close(); if (failed.length) process.exit(1); console.log("regress ok");
