// Plays every kind of practice on an iPhone-sized screen. Needs `npm run dev`, not a build, for the switch to a free account: the server's answers are faked.
import { chromium, devices } from "playwright";
import assert from "node:assert/strict";
const base = process.env.APP_URL ?? "http://localhost:5173/", shots = process.env.SHOTS;
const { defaultBrowserType: _, ...phone } = devices["iPhone 13"];
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const ctx = await browser.newContext(phone), p = await ctx.newPage(), errors = [];
p.setDefaultTimeout(8000);
p.on("pageerror", (e) => errors.push(e.message));
const id = "11111111-1111-4111-8111-111111111111", exp = Math.floor(Date.now() / 1000) + 36000;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const user = { id, aud: "authenticated", role: "authenticated", email: "me@example.com", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const session = { access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: id, exp, role: "authenticated" })}.x`, refresh_token: "r", token_type: "bearer", expires_in: 36000, expires_at: exp, user };
await ctx.addInitScript((s) => localStorage.setItem("sb-127-auth-token", s), JSON.stringify(session));
await ctx.route("http://127.0.0.1:54321/**", (r) => {
  const u = r.request().url();
  return r.fulfill({ headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, json: u.includes("/profiles") ? { id, username: "malik" } : u.includes("/user") ? user : [] });
});
const shot = (n) => shots && p.screenshot({ path: `${shots}/practice-${n}.png` });
const tap = (t) => p.getByRole("button", { name: t, exact: true }).click();
const hit = async (s, m = 1) => { if (m > 1) await tap(m === 2 ? "Double" : "Treble"); await p.locator(".pad").getByRole("button", { name: String(s), exact: true }).click(); };
const left = (t, n) => p.locator(".score .n").nth(t).filter({ hasText: new RegExp(`^${n}$`) }).waitFor();
const see = (t) => p.getByText(t).first().waitFor();
try {
  await p.goto(base); await tap("Practice alone"); await tap("Change the game"); await tap("101"); await shot("setup");
  await tap("My best leg"); assert.equal(await p.getByRole("button", { name: "Start practice" }).isDisabled(), true);
  // alone, with a correction to an earlier turn and a restart in the middle
  await tap("Nobody"); await tap("Start practice"); await hit(20, 3); await hit(1); await hit(20); await tap("Darts out, next turn"); await left(0, 20);
  await tap("Throws"); await p.locator(".hist button").nth(1).click(); await p.locator(".sheet .pad").getByRole("button", { name: "5", exact: true }).click(); await left(0, 16);
  await shot("alone"); await p.reload(); await left(0, 16);
  await hit(8, 2); await see("You finished the leg!"); await tap("Finish leg"); await see("4 darts"); await shot("done");
  // against the best leg
  await tap("Back to practice"); await tap("Change the game"); await tap("My best leg"); await see("took 4 darts"); await shot("home"); await tap("Start practice");
  await hit(17, 3); await tap("End turn, rest missed"); await see("Your best leg is throwing"); await shot("best"); await left(1, 16);
  await tap("All three missed");
  await see("Your best leg won"); await shot("lost");
  await tap("Go again"); await hit(17, 3); await tap("Bull"); await tap("Finish leg"); await see("New best leg"); await see("You beat your best leg");
  // both sides
  await tap("Back to practice"); await tap("Change the game"); await tap("Both sides"); await tap("Start practice"); await hit(20); await tap("End turn, rest missed"); await hit(19); await left(1, 82); await shot("sides");
  await tap("Menu"); await tap("Leave for now"); await tap("Carry on"); await left(1, 82); await tap("Menu"); await shot("menu"); await tap("End practice, keep finished legs");
  // finishes
  await tap("Change the game"); await tap("Finishes"); await tap("Doubles"); await tap("Start practice");
  for (let i = 1; i <= 10; i++) {
    await see(`Finish ${i} of 10`); const n = Number(await p.locator(".score .n").innerText());
    if (i % 2) { if (n === 50) { await tap("Bull"); } else await hit(n / 2, 2); await see("You got it!"); if (i === 1) await shot("finish"); await tap("Darts out, next finish"); } else await tap("All three missed");
  }
  await see("You hit 5 of 10"); await shot("finished"); await tap("Back to practice"); await see("Bob's 27"); await shot("start"); await tap("Change the game"); await see("50%"); await p.locator(".list").scrollIntoViewIfNeeded(); await shot("history");
  // drills: rules, a whole one by keypad, coming back in the middle, the best result, and the limit for free accounts
  await tap("Back"); await see("which every account has for now");
  const open = async (n) => { await p.locator(".drill").filter({ hasText: n }).click(); };
  await open("Bob's 27"); await see("Start with 27 points"); await shot("drill-rules"); await tap("Start drill"); await see("Hit double 1"); await shot("drill");
  await p.getByRole("button", { name: "Double", exact: true, pressed: true }).waitFor();
  await p.locator(".pad .aim").click(); await see("Score 29"); await tap("End turn, rest missed"); await see("Hit double 2");
  await p.reload(); await see("Turn 2 of 21"); await tap("Menu"); await tap("Leave for now"); await see("Not finished yet"); await tap("Carry on");
  for (let i = 2; i <= 6; i++) await tap("All three missed").then(() => p.waitForTimeout(60)); await see("That was the last one").catch(() => {});
  await see("−"); await shot("drill-result"); await tap("Back to practice"); await see("best");
  await open("Shanghai"); await tap("Start drill"); await p.locator(".pad .aim").click(); await tap("Menu"); await tap("End drill, no result");
  await p.evaluate(() => localStorage.setItem("plan", "free")); await p.reload(); await see("3 of 3 free drills left today");
  for (let i = 0; i < 3; i++) { await open("Golf"); await tap("Start drill"); await see("Hit any 1"); await tap("Menu"); await tap("End drill, no result"); }
  await see("You have used today's free drills"); await open("Golf"); assert.equal(await p.getByRole("button", { name: "Start drill" }).isDisabled(), true); await shot("drill-limit");
  assert.deepEqual(errors, []); console.log("practice ok");
} catch (e) { await shot("fail"); console.log(errors, await p.locator("#app").innerText()); throw e; } finally { await browser.close(); }
