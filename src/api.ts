import { createClient } from "@supabase/supabase-js";
import type { Action, Config, GameState } from "../supabase/functions/game/engine.ts";

const url = import.meta.env.VITE_SUPABASE_URL as string;
const key = import.meta.env.VITE_SUPABASE_KEY as string;
export const db = createClient(url, key, { auth: { flowType: "pkce" } });

let opened = 0;
/** Live changes to a table. Each gets its own name: asking for a name that is still closing gives back the dying channel. */
export const liveChannel = (name: string) => db.channel(`${name}:${++opened}`);

export interface Game {
  id: string; code: string; host: string; cfg: Config; video: boolean;
  status: "lobby" | "active" | "finished" | "abandoned";
  teams: [string[], string[]]; players: string[]; invited: string[];
  state: GameState | null; version: number; rematch: string | null; updated_at: string;
}
export type GameOp =
  | { op: "create"; cfg: Config; video: boolean; invite: string[] }
  | { op: "join"; code: string; team?: 0 | 1 }
  | { op: "invite"; id: string; invite: string[] }
  | { op: "act"; id: string; action: Action; aid: string }
  | { op: "leave" | "start" | "decline" | "abandon" | "rematch"; id: string };

/** An answer from the server that trying again will not change. */
export class Refused extends Error {}

async function call(fn: string, body: unknown) {
  // Run next to the database: each request reads and writes it a few times.
  const { data, error } = await db.functions.invoke(fn, { body: body as Record<string, unknown>, headers: { "x-region": "eu-central-1" },
    // A phone that changes networks can leave a request hanging for a minute. Darts carry an id, so sending one again cannot count it twice.
    timeout: 10_000,
  });
  if (error) throw new Error("Could not reach the server. Check your connection");
  if (data.error) throw data.rule || fn === "signup" ? new Refused(data.error) : new Error(data.error);
  return data;
}
export const gameOp = async (b: GameOp): Promise<Game> => (await call("game", b)).game;
export const signUp = (email: string, password: string) => call("signup", { email, password });

let google: Promise<boolean> | undefined;
/** The Google button only shows once Google sign-in is switched on for the project. */
export const googleEnabled = () => (google ??= fetch(`${url}/auth/v1/settings`, { headers: { apikey: key } })
  .then((r) => r.json()).then((s) => !!s.external?.google).catch(() => false));

const names = new Map<string, string>();
export const nameOf = (id: string) => names.get(id) ?? "…";
export const setName = (id: string, n: string) => void names.set(id, n);
export async function loadNames(ids: string[]) {
  const need = [...new Set(ids)].filter((i) => !names.has(i));
  if (!need.length) return;
  const { data } = await db.from("profiles").select("id,username").in("id", need);
  data?.forEach((p) => names.set(p.id, p.username ?? "New player"));
}
