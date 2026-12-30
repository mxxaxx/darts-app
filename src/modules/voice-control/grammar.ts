// What the player can say. ( | ) is a choice, [ ] may be left out, {x} marks what was said.
const NUMBERS = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ");
const NUM = `(${NUMBERS.map((w, i) => `${w} {n${i + 1}}`).join("|")})`;
const SCORE = `([a|the] ([(single {m1}|double {m2}|(treble|triple) {m3})] ${NUM} | (twentyfive|outer bull|single bull) {n25} {m1} | [double] bull {n25} {m2} | bullseye {n25} {m2} | (miss|missed) {n0}))`;
const DART = "([the] (first dart|dart one) {i0}|[the] (second dart|dart two) {i1}|[the] (third dart|dart three) {i2}|[the] last dart {last})";
/** How people start a sentence. */
const WELL = "[okay|and|so|now|please|go to [the]]";
const PHRASES = [
  `${SCORE} {score}`,
  `[no|oh|actually|sorry] (it was|it's|it is|that was|that's|that is|it should be|that should be|should be|make it|make that|change it to|change that to|change to) ${SCORE} {fix}`,
  `(no|sorry|correction|change) ${SCORE} {fix}`,
  `[no|sorry|correction] [change] ${DART} [is|was|to|should be] ${SCORE} {fix}`,
  `correction {fix}`, `[correction] [change] ${DART} {fix}`, `(correction|change) (dart|that|it) {fix}`,
  `add [a] [dart] ${SCORE} {add}`, `add [a] dart {add}`,
  `(last|previous) (turn|round) ${DART} [is|was|to|should be] ${SCORE} {prev}`,
  // "Oh, it's a different thing." The app then asks what it was.
  `[oh|no] (it's|that's|it was|that was|that is) ([a] different (thing|one|score|number)|different|wrong|not right|incorrect) {fix}`, `wrong (score|number|one) {fix}`,
  `[no|oh] (it's|that's|it was|that was) (not a|no) dart {remove}`,
  `${WELL} ([start] [the] next leg|next game|new leg|finish [the] leg|end [the] leg|leg over|leg finished) [please] {leg}`,
  `${WELL} (next [player|turn|round|person]|next three [darts]|end [my|the] turn|turn over|darts out|i'm done) [please] {turn}`,
  `${WELL} (no darts [there]|no dart [there]|there are no darts|clear [the] darts|clear [the] board|clear [it|all|everything]) [please] {none}`,
  `(remove|delete) (${DART}|dart|that|it|that dart|the dart) [please] {remove}`, `take (that|it) (off|out|away) {remove}`,
  `${WELL} (undo [that|it]|go back) [please] {undo}`, `(cancel|never mind|stop) {cancel}`, `(yes|yeah|yep|sure|correct) {yes}`, `(no|nope) {no}`,
  `(what's left|what is left|how much [is] left|how many left|what do i need|what's my score) {left}`,
];
export const WORDS = [...new Set(PHRASES.join(" ").replace(/\{\w+\}/g, "").match(/[\w']+/g)!)];

export interface Graph {
  /** For each state, the pieces that can come next, where they lead and what they mark. */
  next: { p: number; to: number; tags: string[] }[][];
  /** What a phrase that ends in this state marks, or null when none can end there. */
  end: (string[] | null)[];
}

/** `spell` gives each way the model may write a word, in its own pieces. `between` are pieces that may follow any word. */
export function buildGraph(spell: Record<string, number[][]>, between: number[] = [], phrases = PHRASES): Graph {
  type Edge = { to: number; p?: number; tag?: string };
  const edges: Edge[][] = [[], []], node = () => edges.push([]) - 1;
  for (const text of phrases) {
    const tok = text.match(/[()[\]|]|\{\w+\}|[\w']+/g)!;
    let i = 0;
    const choice = (from: number, to: number) => {
      do {
        let at = from;
        while (i < tok.length && !/^[)\]|]$/.test(tok[i])) {
          const t = tok[i++], b = node();
          if (t === "(" || t === "[") { choice(at, b); if (t === "[") edges[at].push({ to: b }); }
          else if (t[0] === "{") edges[at].push({ to: b, tag: t.slice(1, -1) });
          else {
            if (!spell[t]) throw new Error(`No spelling for "${t}"`);
            const w = node();
            for (const ps of spell[t]) ps.reduce((s, p, k) => { const d = k === ps.length - 1 ? w : node(); edges[s].push({ to: d, p }); return d; }, at);
            edges[w].push({ to: b }, ...between.map((p) => ({ to: b, p })));
          }
          at = b;
        }
        edges[at].push({ to });
      } while (tok[i++] === "|");
    };
    choice(0, 1);
  }
  const next: Graph["next"] = [], end: Graph["end"] = [];
  edges.forEach((_, s) => {
    next[s] = []; end[s] = null;
    const walk = (n: number, tags: string[]) => {
      if (n === 1) end[s] ??= tags;
      for (const e of edges[n]) {
        if (e.p === undefined) walk(e.to, e.tag ? [...tags, e.tag] : tags);
        else next[s].push({ p: e.p, to: e.to, tags });
      }
    };
    walk(s, []);
  });
  return { next, end };
}

export interface Heard {
  kind: "score" | "fix" | "add" | "prev" | "leg" | "turn" | "none" | "remove" | "undo" | "cancel" | "yes" | "no" | "left";
  /** The dart that was named, 0 to 2, or "last". */
  dart?: number | "last";
  score?: { s: number; m: number };
}
export function meaning(tags: string[]): Heard {
  const out: Heard = { kind: "score" };
  let n = -1, m = 1;
  for (const t of tags) {
    if (/^n\d+$/.test(t)) n = Number(t.slice(1));
    else if (/^m\d$/.test(t)) m = Number(t[1]);
    else if (/^i\d$/.test(t)) out.dart = Number(t[1]);
    else if (t === "last") out.dart = "last";
    else out.kind = t as Heard["kind"];
  }
  if (n >= 0) out.score = n ? { s: n, m } : { s: 0, m: 0 };
  return out;
}
