// End-to-end check of the database and functions against a local Supabase (npx supabase start).
import { createClient } from "@supabase/supabase-js";
import assert from "node:assert/strict";
const URL_ = process.env.API_URL ?? "http://127.0.0.1:54321", KEY = process.env.ANON_KEY;
const tag = Date.now().toString(36).slice(-6);
const call = async (c, fn, body) => { const { data, error } = await c.functions.invoke(fn, { body }); if (error) throw error; return data; };
const user = async (n) => {
  const c = createClient(URL_, KEY, { auth: { persistSession: false } });
  const email = `${n}_${tag}@example.com`, password = "test-pass-123";
  assert.deepEqual(await call(c, "signup", { email, password }), { ok: true });
  const { data, error } = await c.auth.signInWithPassword({ email, password }); if (error) throw error;
  c.me = data.user.id; c.n = `${n}_${tag}`;
  const r = await c.from("profiles").update({ username: c.n }).eq("id", c.me).select(); assert.equal(r.data.length, 1);
  return c;
};
const [a, b, x] = await Promise.all(["ann", "bob", "eve"].map(user));
// friends
assert.equal((await a.rpc("add_friend", { p_username: b.n.toUpperCase() })).data, "sent");
await a.from("friendships").update({ accepted: true }).eq("requester", a.me);
assert.equal((await a.from("friendships").select()).data[0].accepted, false, "cannot accept your own request");
assert.equal((await b.rpc("add_friend", { p_username: a.n })).data, "accepted");
assert.equal((await x.from("friendships").select()).data.length, 0);
// game
const ok = async (c, body) => { const r = await call(c, "game", body); assert.ok(r.game, r.error); return r.game; };
const bad = async (c, body) => { const r = await call(c, "game", body); assert.ok(r.error, "should fail"); return r.error; };
let g = await ok(a, { op: "create", cfg: { start: 101, legsToWin: 1, teamSize: 1, rated: true }, invite: [b.me, x.me] });
assert.deepEqual(g.invited, [b.me], "only friends can be invited");
assert.equal((await b.from("games").select().eq("id", g.id)).data.length, 1);
assert.equal((await x.from("games").select().eq("id", g.id)).data.length, 0);
await bad(a, { op: "start", id: g.id });
// live updates
let seen = 0, ready; const vs = [];
await b.realtime.setAuth((await b.auth.getSession()).data.session.access_token);
const sub = new Promise((r) => (ready = r));
b.channel("t").on("postgres_changes", { event: "UPDATE", schema: "public", table: "games", filter: `id=eq.${g.id}` }, (p) => { seen++; vs.push(p.new.version); }).subscribe((s) => s === "SUBSCRIBED" && ready());
await sub; await new Promise((r) => setTimeout(r, 3500));
await ok(b, { op: "join", code: g.code.toLowerCase() });
assert.match(await bad(x, { op: "join", code: g.code }), /full/);
await ok(a, { op: "start", id: g.id });
const act = (c, action, aid) => ({ op: "act", id: g.id, action, aid });
assert.match(await bad(b, act(b, { type: "dart", s: 20, m: 3, src: "m" })), /not your turn/);
await bad(x, act(x, { type: "resign" }));
// signalling channel is for players only
const joinCh = (c) => new Promise(async (r) => { await c.realtime.setAuth((await c.auth.getSession()).data.session.access_token); c.channel(`game:${g.id}`, { config: { private: true } }).subscribe((s) => (s === "SUBSCRIBED" || s === "CHANNEL_ERROR") && r(s)); });
assert.equal(await joinCh(a), "SUBSCRIBED"); assert.equal(await joinCh(x), "CHANNEL_ERROR");
// a rated game takes no dart that was typed in, whatever the phone sends
assert.equal(g.cfg.rated, true);
assert.match(await bad(a, act(a, { type: "dart", s: 20, m: 3, src: "m" })), /camera/);
assert.match(await bad(a, act(a, { type: "dart", s: 20, m: 3 })), /camera/);
// same action twice, at once
const t0 = Date.now();
await Promise.all([1, 2].map(() => ok(a, act(a, { type: "dart", s: 17, m: 3, src: "c", conf: 0.93 }, "one"))));
console.log("two concurrent darts", Date.now() - t0, "ms");
await ok(a, act(a, { type: "dart", s: 25, m: 2, src: "c" }, "two"));
g = await ok(a, act(a, { type: "endTurn" }, "three"));
assert.equal(g.status, "finished"); assert.equal(g.state.winner, 0);
assert.equal((await b.from("game_legs").select().eq("game_id", g.id)).data.length, 1);
// writing directly is refused
assert.ok((await a.from("games").update({ status: "active" }).eq("id", g.id)).error);
assert.ok((await a.from("game_results").insert({})).error);
assert.ok((await createClient(URL_, KEY).from("profiles").select()).error);
const lb = (await a.rpc("leaderboard", { p_start: 101, p_friends: true })).data;
assert.equal(lb.length, 2); assert.equal(lb[0].username, a.n); assert.equal(Number(lb[0].avg3), 151.5); assert.equal(lb[0].best_leg, 2);
// ratings: one win between two new players moves both by 20
assert.deepEqual(lb.map((r) => r.rating), [1020, 980]);
const rated = async (c, id) => (await c.rpc("game_ratings", { p_game: id })).data;
const change = await rated(b, g.id); assert.equal(change.length, 2); assert.equal(change.find((r) => r.user_id === b.me).rating_after, 980);
assert.equal((await rated(x, g.id)).length, 0, "only the players see a game's ratings");
assert.ok((await createClient(URL_, KEY).rpc("game_ratings", { p_game: g.id })).error);
for (const f of ["rating", "best_rating", "rated_games"]) assert.ok((await a.from("profiles").update({ [f]: 3000 }).eq("id", a.me)).error, f + " is not writable");
assert.ok((await a.rpc("rate_game", { p_game: g.id })).error, "players cannot rate a game");
// games ending at the same moment all count, once each
const many = await Promise.all(Array.from({ length: 6 }, async (_, i) => {
  const h = i % 2 ? a : b, o = i % 2 ? b : a, m = await ok(h, { op: "create", cfg: { start: 101, legsToWin: 1, teamSize: 1, rated: true } });
  await ok(o, { op: "join", code: m.code }); await ok(h, { op: "start", id: m.id });
  await ok(h, { op: "act", id: m.id, action: { type: "endTurn" } }); await ok(o, { op: "act", id: m.id, action: { type: "endTurn" } });
  return m;
}));
await Promise.all(many.map((m) => ok(b, { op: "act", id: m.id, action: { type: "resign" } })));
const after = (await a.from("profiles").select("id,rating,rated_games").in("id", [a.me, b.me])).data;
for (const p of after) assert.equal(p.rated_games, 7);
assert.ok(after.find((p) => p.id === a.me).rating > 1090); assert.equal(after[0].rating + after[1].rating, 2000);
// resigning before both have thrown changes nothing
const early = await ok(a, { op: "create", cfg: { start: 101, legsToWin: 1, teamSize: 1, rated: true } });
await ok(b, { op: "join", code: early.code }); await ok(a, { op: "start", id: early.id }); await ok(a, { op: "act", id: early.id, action: { type: "resign" } });
assert.equal((await rated(a, early.id)).length, 0);
// a casual game takes typed darts and leaves the ratings alone
const cas = await ok(a, { op: "create", cfg: { start: 101, legsToWin: 1, teamSize: 1, rated: "yes" } }); assert.equal(cas.cfg.rated, undefined);
await ok(b, { op: "join", code: cas.code }); await ok(a, { op: "start", id: cas.id });
for (const action of [{ type: "dart", s: 17, m: 3, src: "m" }, { type: "dart", s: 25, m: 2, src: "m" }, { type: "endTurn" }]) await ok(a, { op: "act", id: cas.id, action });
assert.equal((await a.from("game_results").select().eq("game_id", cas.id)).data.length, 1); assert.equal((await rated(a, cas.id)).length, 0);
assert.equal((await a.from("profiles").select("rated_games").eq("id", a.me).single()).data.rated_games, 7);
const [r1, r2] = await Promise.all([ok(a, { op: "rematch", id: g.id }), ok(b, { op: "rematch", id: g.id })]);
assert.equal(r1.id, r2.id, "both land in the same rematch"); assert.equal(r1.cfg.rated, true);
await new Promise((r) => setTimeout(r, 800));
assert.ok(seen >= 5, "live updates arrive: " + vs);
console.log("backend ok, live updates:", seen);
process.exit(0);
