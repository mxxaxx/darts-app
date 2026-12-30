// Two phones play a full game against a local Supabase. Needs `npm run dev` and `npx supabase start`.
import { chromium, devices } from "playwright";
import assert from "node:assert/strict";
const base = process.env.APP_URL ?? "http://localhost:5173/", shots = process.env.SHOTS;
const tag = Date.now().toString(36).slice(-5);
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
const errors = [];
const phone = async (n) => {
  const { defaultBrowserType: _, ...d } = devices["iPhone 13"];
  const ctx = await browser.newContext({ ...d, permissions: ["camera"] });
  const p = await ctx.newPage(); p.setDefaultTimeout(12000);
  p.on("pageerror", (e) => errors.push(`${n}: ${e.message}`));
  p.on("console", (m) => m.type() === "error" && errors.push(`${n}: ${m.text()}`));
  await p.goto(base);
  await p.getByText("New here?").click();
  await p.getByLabel("Email").fill(`${n}_${tag}@example.com`); await p.getByLabel("Password").fill("test-pass-123");
  await p.getByRole("button", { name: "Create account" }).click();
  await p.getByLabel("Player name").fill(`${n}_${tag}`); await p.getByRole("button", { name: "Save name" }).click();
  await p.getByRole("heading", { name: "Play" }).waitFor();
  p.shot = (s) => shots && p.screenshot({ path: `${shots}/${s}.png` });
  p.tap_ = (t) => p.getByRole("button", { name: t, exact: true }).click();
  p.hit = async (s, m = 1) => { if (m > 1) await p.tap_(m === 2 ? "Double" : "Treble"); await p.locator(".pad").getByRole("button", { name: String(s), exact: true }).click(); };
  return p;
};
const [a, b] = await Promise.all([phone("ann"), phone("bob")]);
const A = `ann_${tag}`, B = `bob_${tag}`;
try {
  await a.getByRole("link", { name: "Friends" }).click(); await a.getByLabel("Player name").fill(B); await a.tap_("Add");
  await b.locator(".badge").waitFor(); await b.getByRole("link", { name: "Friends" }).click(); await b.tap_("Accept"); await b.getByRole("button", { name: "Remove" }).waitFor();
  await b.shot("friends"); await b.getByRole("link", { name: "Play" }).click();
  await a.goto(base + "#/new"); await a.tap_("101"); await a.getByRole("switch", { name: B }).click(); await a.shot("new"); await a.tap_("Create game");
  await a.locator(".code").waitFor(); await a.shot("lobby");
  await b.locator(".call").getByRole("button", { name: "Join" }).click(); await a.tap_("Start game");
  await a.getByRole("button", { name: "Treble" }).waitFor(); await b.getByText(`${A} is throwing`).waitFor();
  await a.hit(20, 3); await b.locator(".dart", { hasText: "T20" }).waitFor(); await b.shot("wait");
  // fix a dart in the current turn: the opponent sees it
  await a.locator(".darts button").first().click(); await a.shot("fix"); await a.hit(5);
  await b.getByText("was T20").waitFor(); await a.hit(1); await a.hit(1); await a.shot("turnover"); await a.tap_("Darts out, next player");
  await b.getByRole("button", { name: "Treble" }).waitFor(); await b.hit(20); await b.shot("play");
  // correct an earlier turn: the other side must agree
  await a.tap_("Throws"); await a.locator(".hist button").nth(1).click(); await a.hit(7); await b.getByText("Score correction").first().waitFor(); await b.shot("ask"); await b.tap_("Agree");
  await b.locator(".score .n", { hasText: "88" }).waitFor();
  await b.tap_("End turn, rest missed");
  // finish with a corrected dart: needs the opponent
  await a.getByText("To finish:").waitFor(); await a.hit(20, 3); await a.hit(14); await a.hit(7);
  await a.locator(".darts button").nth(2).click(); await a.hit(7, 2); await a.shot("out"); await a.tap_("Finish leg");
  await b.getByText("changed by hand").waitFor(); await b.shot("confirm"); await b.tap_("Yes, leg over");
  await a.getByText("You won").waitFor(); await b.getByText(`${A} won`).waitFor(); await a.locator(".change.up", { hasText: "+20" }).waitFor(); await b.locator(".change.down", { hasText: "−20" }).waitFor(); await a.shot("won");
  await a.tap_("Rematch"); await b.tap_("Join the rematch"); await a.locator(".card", { hasText: A }).getByText("1020").waitFor(); await a.shot("lobby2"); await a.tap_("Start game");
  await a.getByRole("button", { name: "Treble" }).waitFor();
  // a dropped connection must not lose or double a dart
  await a.context().setOffline(true); await a.hit(20); await a.hit(19); await a.getByText("Reconnecting").waitFor(); await a.context().setOffline(false);
  await b.locator(".score .n", { hasText: "62" }).waitFor(); await a.reload(); await a.locator(".score .n", { hasText: "62" }).waitFor();
  await a.goto(base + "#/rankings"); await a.locator(".ladder .me").waitFor(); await a.shot("rank"); await a.goto(base + "#/me"); await a.locator(".band", { hasText: "three-dart average" }).waitFor(); await a.locator(".lines", { hasText: "1020" }).waitFor(); await a.locator(".people a", { hasText: `You beat ${B}` }).waitFor(); await a.shot("me");
  await a.goto(base + "#/friends"); await a.locator(".people a", { hasText: B }).click(); await a.locator(".duel", { hasText: "1 to 0" }).waitFor(); await a.shot("player");
  // the start screen: last game, streak, and one tap to challenge a friend to the usual game
  await a.goto(base + "#/"); await a.getByText(`You beat ${B}`).waitFor(); await a.getByText("day in your streak").waitFor(); await a.shot("start");
  await a.locator(".mates button", { hasText: B }).click(); await a.locator(".code").waitFor(); await b.goto(base + "#/"); await b.getByText(`${A} beat you`).waitFor();
  await b.locator(".call").getByRole("button", { name: "Join" }).click(); await a.tap_("Start game"); await a.getByRole("button", { name: "Treble" }).waitFor();
  const real = errors.filter((e) => !/ERR_INTERNET_DISCONNECTED|Failed to fetch|WebSocket/.test(e));
  assert.deepEqual(real, []); console.log("e2e ok");
} catch (e) { await a.shot("fail-a"); await b.shot("fail-b"); console.log(errors); throw e; } finally { await browser.close(); }
