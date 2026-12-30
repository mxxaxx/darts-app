// Premium. The drills belong to it, and a free account may start a few of them each day.
// For now every account has it. To charge later: keep the plan and the day's count with the account on the
// server, because this one is only kept on the phone, and let isPremium() ask for that plan.
const EVERYONE = true;
export const FREE_A_DAY = 3;

/** While developing, localStorage.plan = "free" shows what a free account sees. */
export const isPremium = () => EVERYONE && !(import.meta.env.DEV && localStorage.getItem("plan") === "free");

const key = (me: string) => `drillsused.${me}`;
const today = () => new Date().toLocaleDateString("en-CA");
function used(me: string): number {
  try { const u = JSON.parse(localStorage.getItem(key(me)) ?? "{}"); return u.day === today() ? u.n : 0; } catch { return 0; }
}
/** How many drills this account may still start today. */
export const left = (me: string) => (isPremium() ? Infinity : Math.max(0, FREE_A_DAY - used(me)));
/** Counts one drill. False when there is none left today. */
export function takeOne(me: string): boolean {
  if (isPremium()) return true;
  if (!left(me)) return false;
  try { localStorage.setItem(key(me), JSON.stringify({ day: today(), n: used(me) + 1 })); } catch { /* storage is off: nothing to count with */ }
  return true;
}
