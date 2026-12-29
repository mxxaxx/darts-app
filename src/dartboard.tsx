// A drawn dartboard that can light the beds that were hit. Plain SVG, so it costs nothing while it stands still.
import { memo } from "preact/compat";

const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
/** Real ring sizes in mm. */
const R = { bull: 6.35, ring: 15.9, t0: 99, t1: 107, d0: 162, d1: 170 };
// The thin rings are drawn a little wider than on a real board, or they vanish on a phone.
const T0 = 95, T1 = 110, D0 = 155;
const at = (r: number, deg: number) => { const a = ((deg - 90) * Math.PI) / 180; return `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`; };
const bed = (i: number, r0: number, r1: number) => {
  const a = i * 18 - 9, b = a + 18;
  return `M${at(r0, a)}L${at(r1, a)}A${r1} ${r1} 0 0 1 ${at(r1, b)}L${at(r0, b)}A${r0} ${r0} 0 0 0 ${at(r0, a)}Z`;
};
const all = (r0: number, r1: number, odd: number) => ORDER.map((_, i) => (i % 2 === odd ? bed(i, r0, r1) : "")).join("");
const Face = memo(() => <><circle r={R.d1 + 30} class="b-rim" /><g class="b-face">
  <circle r={R.d1} class="b-dark" />
  <path class="b-light" d={all(R.ring, D0, 1)} />
  <path class="b-red" d={all(T0, T1, 0) + all(D0, R.d1, 0)} />
  <path class="b-green" d={all(T0, T1, 1) + all(D0, R.d1, 1)} />
  <circle r={R.ring + 2} class="b-green" /><circle r={R.bull + 2} class="b-red" />
  {ORDER.map((n, i) => { const [x, y] = at(R.d1 + 15, i * 18).split(" "); return <text key={n} x={x} y={y} class="b-num">{n}</text>; })}
</g></>);

const shape = (s: number, m: number) => {
  if (s === 25) return m === 2 ? <circle r={R.bull + 3} /> : <path fill-rule="evenodd" d={`M${R.ring + 2} 0A${R.ring + 2} ${R.ring + 2} 0 1 0 ${-R.ring - 2} 0A${R.ring + 2} ${R.ring + 2} 0 1 0 ${R.ring + 2} 0ZM${R.bull + 2} 0A${R.bull + 2} ${R.bull + 2} 0 1 0 ${-R.bull - 2} 0A${R.bull + 2} ${R.bull + 2} 0 1 0 ${R.bull + 2} 0Z`} />;
  const i = ORDER.indexOf(s);
  // Which of the two single beds was hit is not known, so both light up.
  return <path d={m === 3 ? bed(i, T0, T1) : m === 2 ? bed(i, D0, R.d1) : bed(i, R.ring + 2, T0) + bed(i, T1, D0)} />;
};

export function Dartboard({ hits = [], class: c = "" }: { hits?: { s: number; m: number }[]; class?: string }) {
  return <svg class={`board ${c} ${hits.length ? "dimmed" : ""}`} viewBox="-201 -201 402 402" aria-hidden="true"><Face />
    <g class="b-hits">{hits.map((h, i) => h.s && h.m ? <g key={`${i}.${h.s}.${h.m}`}>{shape(h.s, h.m)}</g> : null)}</g></svg>;
}
export const T20 = [{ s: 20, m: 3 }];
