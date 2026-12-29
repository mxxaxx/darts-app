/**
 * One vote from several independent opinions about "a dart landed here".
 *
 *   score   network 1, before against after: how sure it is of a new tip here
 *   undo    the same network with the pictures swapped: a real throw leaves nothing here
 *   away    plain vision: share of the rest of the board that changed too; a throw changes only one place
 *   seen    network 2, one picture: does it see a dart here now
 *   before  network 2: did it already see one here before 
 *   odd     plain vision on the board mesh: a bed is broken here that was whole before
 *
 * Every opinion is an average over several pictures. The weights were learned (logistic regression) from practice throws
 * and simulated scenes where nobody throws. The answer is in log-odds: above 0 speaks for a dart.
 */
export interface Ballot { score: number; undo: number; away: number; seen?: number; before?: number; odd: number }
const lg = (p: number, floor = 0.01) => { const q = Math.min(1 - floor, Math.max(floor, p)); return Math.log(q / (1 - q)); };
export function vote(b: Ballot): number {
  const first = Math.log10(b.away + 1e-4) + 4;
  // The irregularity check neither helped nor hurt on the practice scenes, so it only tips close calls.
  const third = 0.2 * lg(b.odd, 0.05);
  return b.seen === undefined || b.before === undefined
    ? 3.115 * lg(b.score) - 0.11 * lg(b.undo) - 1.478 * first + third + 3.173
    : 3.256 * lg(b.score) - 0.025 * lg(b.undo) - 1.925 * first + 1.004 * lg(b.seen, 0.04) - 0.365 * lg(b.before, 0.04) + third + 4.236;
}
