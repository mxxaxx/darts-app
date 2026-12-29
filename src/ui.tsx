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
export function Choice<T extends string | number>(p: { label: string; big?: boolean; value: T; options: [T, string][]; onPick: (v: T) => void }) {
  return <div class="stack"><h2>{p.label}</h2><div class={`seg ${p.big ? "big" : ""}`} role="group" aria-label={p.label}>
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
