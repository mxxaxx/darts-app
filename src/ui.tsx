import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";

let show: (m: string) => void = () => {};
export const toast = (m: string) => show(m);
export function Toasts() {
  const [m, set] = useState("");
  useEffect(() => { show = set; }, []);
  useEffect(() => { if (m) { const t = setTimeout(() => set(""), 3500); return () => clearTimeout(t); } }, [m]);
  return m ? <div class="toast" role="status">{m}</div> : null;
}
export const go = (path: string) => { location.hash = path; };
export const errText = (e: unknown) => (e instanceof Error ? e.message : (e as { message?: string })?.message ?? "Something went wrong");

/** A button that shows it is busy and reports what went wrong. */
export function Act(p: { onAct: () => unknown; class?: string; disabled?: boolean; children: ComponentChildren }) {
  const [busy, set] = useState(false);
  return <button class={p.class ?? "btn"} disabled={busy || p.disabled} onClick={async () => {
    set(true);
    try { await p.onAct(); } catch (e) { toast(errText(e)); }
    set(false);
  }}>{p.children}</button>;
}
export function Choice<T extends string | number>(p: { label: string; big?: boolean; /** The options explain themselves, so the label is only read aloud. */ quiet?: boolean; value: T; options: [T, string][]; onPick: (v: T) => void }) {
  return <div class="stack">{!p.quiet && <h2>{p.label}</h2>}<div class={`seg ${p.big ? "big" : ""}`} role="group" aria-label={p.label}>
    {p.options.map(([v, t]) => <button key={v} aria-pressed={v === p.value} onClick={() => p.onPick(v)}>{t}</button>)}
  </div></div>;
}
export function Toggle(p: { on: boolean; set: (v: boolean) => void; children: ComponentChildren }) {
  return <button class="check" role="switch" aria-checked={p.on} onClick={() => p.set(!p.on)}><span>{p.children}</span><i /></button>;
}
export function Sheet(p: { onClose?: () => void; label: string; children: ComponentChildren }) {
  return <div class="shade" onClick={(e) => e.target === e.currentTarget && p.onClose?.()}>
    <div class="sheet" role="dialog" aria-modal="true" aria-label={p.label}>{p.children}</div></div>;
}

/** A player's own little board: the wedges and the turn come from the id, so everyone keeps the same one everywhere. */
export function Avatar({ id, name, size = 44 }: { id: string; name: string; size?: number }) {
  let h = 7;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const step = 360 / [6, 8, 10, 12][h % 4], tone = ["var(--sisal)", "var(--amber)", "#b79ac9", "#f08a5d", "#7fb7d6"][(h >>> 3) % 5];
  return <span class="avatar" aria-hidden="true" style={`--s:${size}px;--tone:${tone};--step:${step}deg;--turn:${(h >>> 6) % 360}deg`}><b>{(name.match(/[a-z0-9]/i)?.[0] ?? "?").toUpperCase()}</b></span>;
}
/** One number that matters, with what it is underneath. */
export const Stat = ({ n, children }: { n: string | number; children: ComponentChildren }) => <div class="stat"><b>{n}</b><span>{children}</span></div>;
