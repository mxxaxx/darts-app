// Days on which you threw, online or in practice. Up to two days off keep a streak alive.
const DAY = 864e5;
/** The number of a day on this phone's calendar, so that a late game counts for the evening it was played. */
export const dayOf = (at: number) => { const d = new Date(at); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY); };

export function streak(times: number[], now = Date.now()) {
  const today = dayOf(now), days = [...new Set(times.map(dayOf))].filter((d) => d <= today).sort((a, b) => b - a);
  let count = 0, last = today;
  for (const d of days) { if ((count > 0 && last - d > 3) || (count === 0 && today - d > 2)) break; count++; last = d; }
  return {
    /** Days played in the running streak. */
    count,
    /** The last seven days, oldest first. */
    week: Array.from({ length: 7 }, (_, i) => ({ day: today - 6 + i, played: days.includes(today - 6 + i) })),
    /** It ends tonight unless you throw. */
    last: count > 1 && today - days[0] === 2,
  };
}
export const weekday = (day: number) => new Date(day * DAY).toLocaleDateString(undefined, { weekday: "narrow", timeZone: "UTC" });
