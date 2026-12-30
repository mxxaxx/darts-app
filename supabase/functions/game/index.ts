// The only way to change a game. Checks who is asking, applies the rules, saves the result.
import { createClient } from "npm:@supabase/supabase-js@2";
import { apply, newGame, RuleError, type Config } from "./engine.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-region",
};
const reply = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { ...cors, "Content-Type": "application/json" } });
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const no = (m: string): never => {
  throw new RuleError(m);
};
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ";
const newCode = () => [...crypto.getRandomValues(new Uint8Array(5))].map((b) => LETTERS[b % LETTERS.length]).join("");

// deno-lint-ignore no-explicit-any
type Row = any;
async function load(col: "id" | "code", v: string): Promise<Row> {
  const { data, error } = await db.from("games").select("*").eq(col, v).maybeSingle();
  if (error) throw error;
  return data ?? no("Game not found");
}
/** Save only if nobody else changed the game since we read it. */
async function save(g: Row, patch: Row): Promise<Row | null> {
  const { data, error } = await db.from("games")
    .update({ ...patch, version: g.version + 1, updated_at: new Date().toISOString() })
    .eq("id", g.id).eq("version", g.version).select("*").maybeSingle();
  if (error) throw error;
  return data;
}
function config(c: Row): Config {
  if (![101, 301, 501].includes(c?.start)) no("Pick 101, 301 or 501");
  const legs = Number(c.legsToWin);
  if (!Number.isInteger(legs) || legs < 1 || legs > 7) no("Pick 1 to 7 legs");
  return { start: c.start, doubleOut: c.doubleOut !== false, legsToWin: legs, teamSize: c.teamSize === 2 ? 2 : 1, ...(c.rated === true ? { rated: true } : {}) };
}
async function create(me: string, cfg: Config, video: boolean, invited: string[]): Promise<Row> {
  for (let i = 0; i < 5; i++) {
    const { data, error } = await db.from("games").insert({
      code: newCode(), host: me, cfg, video, teams: [[me], []], players: [me], invited,
    }).select("*").single();
    if (!error) return data;
    if (error.code !== "23505") throw error;
  }
  return no("Could not create the game. Try again");
}
async function friendsOnly(me: string, ids: unknown): Promise<string[]> {
  if (!Array.isArray(ids) || !ids.length) return [];
  const { data } = await db.from("friendships").select("requester,addressee").eq("accepted", true)
    .or(`requester.eq.${me},addressee.eq.${me}`);
  const mine = new Set((data ?? []).map((f) => (f.requester === me ? f.addressee : f.requester)));
  return ids.filter((x) => typeof x === "string" && mine.has(x)).slice(0, 10);
}

async function step(me: string, b: Row): Promise<Row | null> {
  if (b.op === "create") return create(me, config(b.cfg), !!b.video, await friendsOnly(me, b.invite));

  const g = b.op === "join" ? await load("code", String(b.code ?? "").toUpperCase().trim()) : await load("id", String(b.id));
  const inside = g.players.includes(me);

  if (b.op === "join") {
    if (inside && (g.status !== "lobby" || b.team === undefined)) return g;
    if (g.status !== "lobby") no("That game has already started");
    const teams: string[][] = g.teams.map((t: string[]) => t.filter((p) => p !== me));
    const room = (t: number) => teams[t].length < g.cfg.teamSize;
    const want = b.team === 0 || b.team === 1 ? b.team : teams[0].length > teams[1].length || !room(0) ? 1 : 0;
    if (!room(want)) no(room(1 - want) ? "That team is full" : "That game is full");
    teams[want].push(me);
    return save(g, { teams, players: teams.flat() });
  }
  if (b.op === "decline") return inside ? g : save(g, { invited: g.invited.filter((p: string) => p !== me) });
  if (!inside) no("You are not in this game");

  switch (b.op) {
    case "invite": {
      if (g.status !== "lobby") no("That game has already started");
      const more = await friendsOnly(me, b.invite);
      return save(g, { invited: [...new Set([...g.invited, ...more])] });
    }
    case "leave": {
      if (g.status !== "lobby") no("The game has started");
      if (g.host === me) return save(g, { status: "abandoned" });
      const teams = g.teams.map((t: string[]) => t.filter((p) => p !== me));
      return save(g, { teams, players: teams.flat() });
    }
    case "start": {
      if (g.host !== me) no("Only the player who made the game can start it");
      if (g.status !== "lobby") return g;
      if (g.teams.some((t: string[]) => t.length !== g.cfg.teamSize)) no("Wait for everyone to join");
      return save(g, { status: "active", state: newGame(g.cfg, g.teams) });
    }
    case "act": {
      if (g.status !== "active") return g;
      const r = apply(g.state, me, b.action, typeof b.aid === "string" ? b.aid : undefined);
      if (r.state === g.state) return g;
      const done = r.state.winner !== null;
      const saved = await save(g, { state: r.state, ...(done ? { status: "finished" } : {}) });
      if (!saved) return null;
      if (r.leg) {
        const { error } = await db.from("game_legs").insert({ game_id: g.id, no: r.leg.no, winner: r.leg.winner, turns: r.leg.turns });
        if (error) console.error("leg", error);
      }
      // Leaving before both sides have thrown does not count for anyone.
      if (done && (r.leg || g.state.leg > 1 || g.state.turns.length > 2)) {
        const { error } = await db.from("game_results").insert(g.players.map((p: string) => {
          const s = r.state.stats[p];
          return {
            game_id: g.id, user_id: p, won: r.state.teams[r.state.winner!].includes(p),
            start_score: g.cfg.start, team_size: g.cfg.teamSize, darts: s.darts, points: s.points,
            t100: s.t100, t140: s.t140, t180: s.t180, hi_out: s.hiOut, best_leg: s.bestLeg, corrections: s.corrections,
          };
        }));
        if (error) console.error("results", error);
      }
      return saved;
    }
    case "abandon": {
      if (g.status !== "active") return g;
      if (Date.now() - Date.parse(g.updated_at) < 10 * 60e3) no("You can end the game after 10 quiet minutes");
      return save(g, { status: "abandoned" });
    }
    case "rematch": {
      if (g.status !== "finished") no("Finish this game first");
      if (g.rematch) return load("code", g.rematch);
      const next = await create(me, g.cfg, g.video, g.players.filter((p: string) => p !== me));
      if (await save(g, { rematch: next.code })) return next;
      await db.from("games").delete().eq("id", next.id); // the other player got there first
      return null;
    }
  }
  return no("Unknown request");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer /, "");
    const { data } = await db.auth.getClaims(token).catch(() => ({ data: null }));
    const me = data?.claims?.role === "authenticated" ? data.claims.sub : null;
    if (!me) return reply({ error: "Sign in again" });
    const body = await req.json();
    for (let i = 0; i < 6; i++) {
      const game = await step(me, body);
      if (game) return reply({ game });
    }
    return reply({ error: "The game is busy. Try again" });
  } catch (e) {
    if (e instanceof RuleError) return reply({ error: e.message, rule: true });
    console.error(e);
    return reply({ error: "Something went wrong. Try again" });
  }
});
