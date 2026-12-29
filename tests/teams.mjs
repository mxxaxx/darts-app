// Four players play 2 v 2 against a local Supabase.
import { createClient } from "@supabase/supabase-js";
import assert from "node:assert/strict";
const URL_ = process.env.API_URL ?? "http://127.0.0.1:54321", KEY = process.env.ANON_KEY, tag = Date.now().toString(36).slice(-6);
const call = async (c, fn, body) => { const { data, error } = await c.functions.invoke(fn, { body }); if (error) throw error; return data; };
const user = async (n) => {
  const c = createClient(URL_, KEY, { auth: { persistSession: false } }), email = `${n}_${tag}@example.com`, password = "test-pass-123";
  await call(c, "signup", { email, password }); const { data } = await c.auth.signInWithPassword({ email, password }); c.me = data.user.id;
  await c.from("profiles").update({ username: `${n}_${tag}` }).eq("id", c.me); return c;
};
const [a, b, c, d] = await Promise.all(["a11", "b22", "c33", "d44"].map(user)), who = Object.fromEntries([a, b, c, d].map((x) => [x.me, x]));
const ok = async (x, body) => { const r = await call(x, "game", body); assert.ok(r.game, r.error); return r.game; };
let g = await ok(a, { op: "create", cfg: { start: 101, legsToWin: 2, teamSize: 2 }, video: false });
// three join at the same moment and nobody is lost
await Promise.all([b, c, d].map((x) => ok(x, { op: "join", code: g.code })));
g = await ok(a, { op: "start", id: g.id });
assert.deepEqual(g.teams.map((t) => t.length), [2, 2]);
const order = [];
while (g.status === "active") {
  const cur = g.state.turns.at(-1), x = who[cur.p], left = g.state.left[cur.t];
  order.push(cur.p);
  const act = async (action) => (g = await ok(x, { op: "act", id: g.id, action, aid: crypto.randomUUID() }));
  if (left === 101) { await act({ type: "dart", s: 17, m: 3, src: "m" }); await act({ type: "endTurn" }); }
  else { await act({ type: "dart", s: 25, m: 2, src: "m" }); await act({ type: "endTurn" }); }
  assert.ok(order.length < 20);
}
assert.equal(new Set(order.slice(0, 4)).size >= 3, true);
const { data } = await a.from("game_results").select(); assert.equal(data.length, 1); assert.equal(data[0].team_size, 2);
assert.equal((await a.from("game_legs").select().eq("game_id", g.id)).data.length, g.state.legsWon[0] + g.state.legsWon[1]);
console.log("teams ok", g.state.legsWon); process.exit(0);
