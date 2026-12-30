// Takes pictures of every screen on iPhone sizes, with the server's answers faked, and checks that the game fits without scrolling.
// Needs only `npm run dev`. SHOTS=folder saves the pictures.
import { chromium, devices } from "playwright";
import assert from "node:assert/strict";
import { apply, newGame } from "../supabase/functions/game/engine.ts";
const base = process.env.APP_URL ?? "http://localhost:5173/", shots = process.env.SHOTS, only = process.env.ONLY?.split(",");
const me = "11111111-1111-4111-8111-111111111111", bo = "22222222-2222-4222-8222-222222222222";
const names = { [me]: "malik", [bo]: "big_trebles_99", 3: "oche_ann", 4: "tom", 5: "jonas", 6: "lea_180" };
const exp = Math.floor(Date.now() / 1000) + 36000, b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const user = { id: me, aud: "authenticated", role: "authenticated", email: "me@example.com", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const session = { access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: me, exp, role: "authenticated" })}.x`, refresh_token: "r", token_type: "bearer", expires_in: 36000, expires_at: exp, user };
const cfg = { start: 501, doubleOut: true, legsToWin: 2, teamSize: 1 };
const legsOf = new Map();
const play = (turns, extra = {}, teams = [[me], [bo]]) => {
  let s = newGame({ ...cfg, ...extra }, teams); const legs = [];
  for (const t of turns) for (const d of t) { const p = s.turns.at(-1).p; const n = apply(s, p, d === "end" ? { type: "endTurn" } : d.type ? d : { type: "dart", s: d[0], m: d[1], src: extra.rated ? "c" : "m" }); s = n.state; if (n.leg) legs.push(n.leg); }
  legsOf.set(s, legs); return s;
};
const T = [20, 3], big = [T, T, T, "end"], ton = [T, [20, 1], [20, 1], "end"];
const row = (s, x = {}) => ({ id: "g1", code: "K7PQX", host: me, cfg: s?.cfg ?? cfg, status: "active", teams: s?.teams ?? [[me], [bo]], players: [me, bo], invited: [], state: s, version: 3, rematch: null, updated_at: new Date().toISOString(), ...x });
// A 301 over three legs. Whoever starts wins, after being behind in the last leg.
const low = [[5, 1], [1, 1], [5, 1], "end"], out = [T, [1, 1], [20, 2], "end"];
const match = [ton, ton, big, low, [[1, 1], [10, 2], "end"], ton, low, ton, low, out, low, ton, ton, ton, [T, [25, 1], [4, 1], "end"], [T, [1, 1], [20, 1], "end"], out];
const rank = [bo, me, "3", "4"].map((id, i) => ({ id, username: names[id] ?? ["", "", "oche_ann", "tom"][i], games: 20 - i * 3, wins: 14 - i * 3, avg3: 61.4 - i * 7, t180: 4 - i, t140: 9, t100: 31, hi_out: [121, 96, 40, 0][i], best_leg: [18, 21, 30, null][i], rating: [1214, 1187, 1064, null][i] }));
const past = [41, 38.2, 47, 44.1, 52.6, 49.3, 45, 54.8, 51.2, 58.4].map((v, i) => ({ g: { id: `p${i}`, cfg, teams: i % 3 ? [[me], [bo]] : [["3"], [me]], players: [me, i % 3 ? bo : "3"], legs: i % 3 ? [2, i % 2] : [i % 2 ? 2 : 1, i % 2 ? 1 : 2], winner: i % 3 ? 0 : i % 2 ? 0 : 1, updated_at: new Date(Date.UTC(2026, 11, 20 + i)).toISOString() }, r: { game_id: `p${i}`, darts: 60, points: v * 20, finished_at: new Date(Date.UTC(2026, 11, 20 + i)).toISOString(), rating_before: 1100, rating_after: 1100 + (i % 2 ? 16 : -9) } })).reverse();
const scenes = {
  signin: { hash: "", out: true }, fresh: { hash: "", alone: true }, badcode: { hash: "#/join/XXXXX", refuse: "No game has that code" }, daily: { hash: "", usual: true, done: [{ id: "g9", teams: [[me], [bo]], players: [me, bo], legs: [1, 2], winner: 1 }], days: [0, 1, 3, 4] }, home: { hash: "", usual: true, games: [row(play([big])), row(null, { id: "g2", host: bo, players: [bo], status: "lobby" })] }, new: { hash: "#/new" }, friends: { hash: "#/friends" }, rankings: { hash: "#/rankings" }, me: { hash: "#/me", past, tall: true }, newme: { hash: "#/me", alone: true }, newrank: { hash: "#/rankings", alone: true }, newfriends: { hash: "#/friends", alone: true }, credits: { hash: "#/credits" },
  player: { hash: `#/player/${bo}`, past: past.filter((x) => x.g.players.includes(bo)), tall: true }, stranger: { hash: "#/player/4", tall: true }, noplayer: { hash: "#/player/9" },
  practice: { hash: "#/practice" }, lobby: { hash: "#/game/g1", games: [row(null, { status: "lobby", teams: [[me], []], players: [me] })] },
  room: { hash: "#/game/g1", games: [row(null, { status: "lobby" })] }, seats: { hash: "#/game/g1", games: [row(null, { status: "lobby", cfg: { ...cfg, teamSize: 2 }, teams: [[me, "3"], [bo]], players: [me, bo, "3"], invited: ["4"] })] },
  undo: { hash: "#/game/g1", games: [row(play([ton, ton, [T, T, { type: "remove", i: 1 }, [20, 1], { type: "remove", i: 1 }, { type: "edit", i: 0, s: 5, m: 3 }]]))] },
  throws: { hash: "#/game/g1", games: [row(play([ton, big, low, ton, [T]]))], act: (p) => p.getByText("Throws", { exact: true }).click() },
  match: { hash: "#/game/g1", games: [row(play(match, { start: 301 }))], long: true }, beaten: { hash: "#/game/g1", games: [row(play(match, { start: 301 }, [[bo], [me]]))], long: true },
  elo: { hash: "#/game/g1", games: [row(play(match, { start: 301, rated: true }))] }, eloroom: { hash: "#/game/g1", games: [row(null, { status: "lobby", cfg: { ...cfg, rated: true } })] },
  setup: { hash: "#/practice/game" }, rules: { hash: "#/practice", act: (p) => p.getByText("Bob's 27").click() },
  ...Object.fromEntries([["bobs27", ["2x1", "0x0", "2x1"]], ["halve", ["1x15", "1x15", "end", "2x16", "0x0", "0x0", "end", "1x3"]], ["121", ["3x20", "1x20", "1x1", "end"]], ["cricket", ["3x20", "1x19"]], ["ladder", ["1x20", "1x20", "0x0", "end"]], ["countup", ["3x20", "3x20", "3x20"]], ["jdc", ["1x10", "2x10", "3x10"]]]
    .map(([id, darts]) => [`drill-${id}`, { hash: "#/practice/play", drill: { id, darts } }])),
  start: { hash: "#/game/g1", games: [row(play([]))], quick: true },
  mine: { hash: "#/game/g1", games: [row(play([ton, ton, [[19, 3]]]))] }, theirs: { hash: "#/game/g1", games: [row(play([ton, [T, [5, 1]]]))] },
  finish: { hash: "#/game/g1", games: [row(play([big, ton, big, ton, [[19, 3]]]))] }, over: { hash: "#/game/g1", games: [row(play([ton, ton, [[19, 3], [7, 1], [25, 2]]]))] },
  bust: { hash: "#/game/g1", games: [row(play([[[1, 1], "end"], [T, T]], { start: 101 }))] }, single: { hash: "#/game/g1", games: [row(play([ton, [[1, 1], "end"], [[1, 1], [1, 1], [11, 1], "end"], [[1, 1], "end"]], { start: 121 }))] },
  camera: { hash: "#/game/g1", games: [row(play([ton, ton, [[19, 3]]]))], act: async (p) => { await p.getByText("Turn on the camera").click(); await p.waitForTimeout(1500); } },
  max: { hash: "#/game/g1", games: [row(play([ton, ton, [T, T]]))], quick: true, act: (p) => p.evaluate(() => 0).then(async () => { await p.getByRole("button", { name: "Treble" }).click(); await p.locator(".pad").getByRole("button", { name: "20", exact: true }).click(); await p.waitForTimeout(600); }) },
  won: { hash: "#/game/g1", games: [row(play([[T, [1, 1], [20, 2], "end"]], { start: 101, legsToWin: 1 }))] }, lost: { hash: "#/game/g1", games: [row(play([[[1, 1], "end"], [T, [1, 1], [20, 2], "end"]], { start: 101, legsToWin: 1 }))] },
};
const { defaultBrowserType: _, ...phone } = devices["iPhone 13"];
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
const bad = [];
const jobs = Object.entries(scenes).filter(([n]) => !only || only.includes(n)).flatMap(([n, c]) => [["", {}], ["-small", { viewport: { width: 375, height: 553 } }]].filter(([tag]) => !tag || /game|play/.test(c.hash)).map(([tag, size]) => ({ n, c, tag, size })));
const work = async ({ n, c, tag, size }) => {
  const ctx = await browser.newContext({ ...phone, ...size, permissions: ["camera"] }), p = await ctx.newPage(); p.setDefaultTimeout(8000);
  p.on("pageerror", (e) => bad.push(`${n}: ${e.message}`));
  if (!c.out) await ctx.addInitScript((s) => { localStorage.setItem("sb-127-auth-token", s); localStorage.setItem("sb-wgiyjgiulywtahjmrzpu-auth-token", s); }, JSON.stringify(session));
  if (c.usual) await ctx.addInitScript(() => localStorage.setItem("cfg", JSON.stringify({ start: 501, doubleOut: true, legsToWin: 2, teamSize: 1 })));
  if (c.drill) {
    const state = c.drill.darts.reduce((s, d) => apply(s, me, d === "end" ? { type: "endTurn" } : { type: "dart", s: +d.split("x")[1], m: +d[0], src: "m" }).state, newGame({ ...cfg, start: 1e6, doubleOut: false, legsToWin: 1, solo: true }, [[me], []]));
    await ctx.addInitScript(([k, v]) => localStorage.setItem(k, v), [`practice.${me}`, JSON.stringify({ current: { setup: { kind: "drill", drill: c.drill.id, start: 501, doubleOut: false, legs: 1, against: "none", level: 0 }, state } })]);
  }
  await ctx.route(/127\.0\.0\.1:54321|supabase\.co/, (r) => {
    const u = r.request().url(), one = u.includes("id=eq."), games = c.games ?? [];
    const json = u.includes("/profiles") ? (one ? Object.entries(names).filter(([id]) => u.includes(`id=eq.${id}`)).map(([id, username]) => ({ id, username, rating: id === bo ? 1214 : 1187, best_rating: 1231, rated_games: id === "4" ? 0 : 14 })) : Object.entries(names).map(([id, username]) => ({ id, username, rating: id === me ? 1187 : 1064, rated_games: 14 }))) : u.includes("/user") ? user : u.includes("leaderboard") ? (c.alone ? [] : rank) : u.includes("game_ratings") ? [{ user_id: me, rating_before: 1171, rating_after: 1187 }, { user_id: bo, rating_before: 1080, rating_after: 1064 }] : c.past && u.includes("/game_results") ? c.past.map((x) => x.r) : c.past && u.includes("status=eq.finished") ? c.past.map((x) => x.g)
      : u.includes("/friendships") ? c.alone ? [] : u.includes("accepted=eq.true") ? [bo, "3", "4", "5", "6"].map((id) => ({ requester: me, addressee: id, accepted: true })) : [{ requester: me, addressee: bo, accepted: true }, { requester: "3", addressee: me, accepted: false }] : u.includes("/game_results") ? (c.days ?? []).map((d) => ({ finished_at: new Date(Date.now() - d * 864e5).toISOString() })) : u.includes("status=eq.finished") ? c.done ?? [] : u.includes("/games") ? (one ? games.slice(0, 1) : games) : [];
    if (c.refuse && u.includes("/functions/")) return r.fulfill({ headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, json: { error: c.refuse, rule: true } });
    return r.fulfill({ headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-expose-headers": "*", "content-range": "0-0/1" }, json });
  });
  await p.goto(base + c.hash); await p.waitForTimeout(c.quick ? 900 : 1500); if (c.quick && c.act) await p.mouse.click(5, 5);
  try { await c.act?.(p); } catch (e) { bad.push(`${n}${tag}: ${e.message.split("\n")[0]}`); }
  if (shots) await p.screenshot({ path: `${shots}/${n}${tag}.png` });
  if (shots && c.tall) await p.screenshot({ path: `${shots}/${n}-all.png`, fullPage: true });
  if (shots && c.long) await p.screenshot({ path: `${shots}/${n}${tag}-full.png`, fullPage: true });
  if (shots && c.usual) { await p.evaluate(() => scrollTo(0, 1e5)); await p.screenshot({ path: `${shots}/${n}-end.png` }); }
  const over = await p.evaluate(() => { const g = document.querySelector(".game"); return { side: document.documentElement.scrollWidth > innerWidth, down: !!g && (g.scrollHeight > innerHeight + 1 || [...g.querySelectorAll(".n, .btn, .pad button, .who")].some((e) => { const b = e.getBoundingClientRect(); return b.bottom > innerHeight + 1 || b.right > innerWidth + 1; })), over: (() => { const a = g?.querySelector(":scope > .pad .wide"), b = a && [...g.children].filter((e) => !e.matches(".shade")).at(-1); return !!a && b.getBoundingClientRect().top < a.getBoundingClientRect().bottom + 3; })(), clip: [...document.querySelectorAll(".game .n")].some((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().right > e.parentElement.getBoundingClientRect().right + 1; }) }; });
  if (over.side || over.down || over.clip || over.over) bad.push(`${n}${tag} does not fit: ${JSON.stringify(over)}`);
  await ctx.close();
};
await Promise.all(Array.from({ length: 4 }, async () => { while (jobs.length) await work(jobs.shift()); }));
await browser.close(); assert.deepEqual(bad, []); console.log("look ok");
