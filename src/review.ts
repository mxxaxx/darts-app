// Looks back at a finished game: what went well comes first, also after a defeat, and then at most one thing to practise.
import { label, value, type Config, type Dart, type Turn } from "../supabase/functions/game/engine.ts";

export interface Leg { no: number; winner: number; turns: Turn[] }
export interface Review {
  /** Your best three darts, to draw on a board. */
  best: { darts: Dart[]; pts: number } | null;
  moments: { big: string; text: string }[];
  /** Darts at a double, when enough of them missed to be worth practising. */
  doubles: { tried: number; hit: number } | null;
}

/** One dart can finish from here. */
const onDouble = (left: number) => left === 50 || (left <= 40 && left >= 2 && left % 2 === 0);

export function review(legs: Leg[], me: string, cfg: Config): Review {
  let best: Review["best"] = null, finish: { pts: number; on: string } | null = null, quick = 0, behind = 0, tons = 0, tried = 0, hit = 0;
  for (const leg of legs) {
    const left = [cfg.start, cfg.start];
    let mine = -1, darts = 0, gap = 0;
    for (const t of leg.turns) {
      const before = left[t.t];
      if (t.p === me) {
        mine = t.t;
        if (t.pts > (best?.pts ?? 0)) best = { darts: t.darts, pts: t.pts };
        if (t.pts >= 100) tons++;
        if (t.out && t.pts > (finish?.pts ?? 0)) { const d = t.darts[t.darts.length - 1]; finish = { pts: t.pts, on: label(d.s, d.m) }; }
        let l = before;
        for (const d of t.darts) { if (cfg.doubleOut && onDouble(l)) { tried++; if (value(d) === l && d.m === 2) hit++; } l -= value(d); }
      }
      if (t.t === mine) darts += t.darts.length;
      left[t.t] = before - t.pts;
      if (mine >= 0) gap = Math.max(gap, left[mine] - left[1 - mine]);
    }
    if (mine >= 0 && leg.winner === mine) {
      behind = Math.max(behind, gap);
      if (cfg.teamSize === 1) quick = quick ? Math.min(quick, darts) : darts;
    }
  }
  const moments: Review["moments"] = [];
  if (best) moments.push({ big: String(best.pts), text: "your best three darts" });
  if (finish) moments.push({ big: String(finish.pts), text: `finished on ${finish.on}` });
  // A gap can also come from who threw first, so only a clear one is a comeback.
  if (behind >= 100) moments.push({ big: String(behind), text: "behind, and you still won the leg" });
  else if (quick) moments.push({ big: String(quick), text: "darts in your quickest leg" });
  if (tons > 1) moments.push({ big: String(tons), text: "turns of 100 or more" });
  return { best, moments: moments.slice(0, 3), doubles: tried - hit >= 4 ? { tried, hit } : null };
}
