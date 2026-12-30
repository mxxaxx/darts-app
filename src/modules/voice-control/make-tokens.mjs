// Writes tokens.ts: every word the player can say, in the speech model's own pieces. Run it after changing the words in grammar.ts.
import fs from "node:fs";
import tokenizer from "llama-tokenizer-js";
import { WORDS } from "./grammar.ts";
const NUM = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ");
// What the model tends to write for these words when it hears them across a room, or with a German accent.
const LIKE = {
  treble: ["travel", "trouble", "trebel", "tremble", "table", "tablet", "tabled", "tabel"], dart: ["dot", "dark"], darts: ["dots"], bull: ["ball", "bowl", "bill"], bullseye: ["bull's eye", "bulls eye"], twentyfive: ["twenty five", "twenty-five", "25"],
  two: ["too", "to"], four: ["for"], eight: ["ate"], one: ["won"], twelve: ["twelfth"], undo: ["and do", "undue", "under"], leg: ["lag", "like"], add: ["at", "and"], single: ["singles"],
  twenty: ["venti", "venty"], remove: ["I move"], wrong: ["hong", "rong"],
  first: ["1st"], second: ["2nd"], third: ["3rd", "fourth"], correction: ["corrections"],
};
const spell = (w) => {
  const all = [w === "twentyfive" ? [] : w, LIKE[w] ?? [], NUM.includes(w) ? String(NUM.indexOf(w) + 1) : []].flat();
  return [...new Set(all.flatMap((x) => [x, x[0].toUpperCase() + x.slice(1)]))].map((x) => tokenizer.encode(x, false, true));
};
export const table = () => `// Made by make-tokens.mjs.\nexport const BETWEEN = ${JSON.stringify([",", "."].map((c) => tokenizer.encode("a" + c, false, false).at(-1)))};\nexport const SPELL: Record<string, number[][]> = {\n${WORDS.map((w) => `  ${JSON.stringify(w)}: ${JSON.stringify(spell(w))},`).join("\n")}\n};\n`;
/** Every piece as text, a line each, so that the app can show what it heard. Raw bytes are left out. */
const pieces = () => tokenizer.vocabById.map((p) => (/^<.*>$/.test(p) ? "" : p.replace(/\n/g, " "))).join("\n");
if (process.argv[1]?.endsWith("make-tokens.mjs")) {
  fs.writeFileSync(new URL("./tokens.ts", import.meta.url), table());
  fs.writeFileSync(new URL("./assets/pieces.txt", import.meta.url), pieces());
}
