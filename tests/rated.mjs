// Two phones play a rated game: no keypad, corrections need the other side, and the ratings move. Needs `npm run dev` and `npx supabase start`.
import { chromium, devices } from "playwright";
import assert from "node:assert/strict";
const base = process.env.APP_URL ?? "http://localhost:5173/", api = process.env.API_URL ?? "http://127.0.0.1:54321", shots = process.env.SHOTS, tag = Date.now().toString(36).slice(-5);
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
const { defaultBrowserType: _, ...iphone } = devices["iPhone 13"], errors = [];
const phone = async (n) => {
  const p = await (await browser.newContext({ ...iphone, permissions: ["camera"] })).newPage(); p.setDefaultTimeout(9000); p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(base); await p.getByText("New here?").click(); await p.getByLabel("Email").fill(`${n}_${tag}@example.com`); await p.getByLabel("Password").fill("test-pass-123");
  await p.getByRole("button", { name: "Create account" }).click(); await p.getByLabel("Player name").fill(`${n}_${tag}`); await p.getByRole("button", { name: "Save name" }).click(); await p.getByRole("heading", { name: "Play" }).waitFor();
  p.tap_ = (t) => p.getByRole("button", { name: t, exact: true }).click(); p.shot = (s) => shots && p.screenshot({ path: `${shots}/${s}.png` });
  const token = await p.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.endsWith("auth-token")))).access_token);
  p.op = async (body) => (await fetch(`${api}/functions/v1/game`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
  /** What the camera would send. */
  p.cam = (id, s, m) => p.op({ op: "act", id, action: { type: "dart", s, m, src: "c", conf: 0.9 } });
  return p;
};
const [a, b] = await Promise.all([phone("ann"), phone("bob")]);
try {
  await a.goto(base + "#/new"); await a.tap_("101"); await a.tap_("Rated"); await a.getByText("Only darts the camera sees count").waitFor(); await a.shot("rated-new"); await a.tap_("Create game");
  await a.getByText("Rated: the result changes").waitFor(); const code = await a.locator(".code").innerText(), id = a.url().split("/").pop();
  await b.goto(base + `#/join/${code}`); await b.getByText("Rated: the result changes").waitFor(); await b.locator(".oche > div", { hasText: `ann_${tag}` }).getByText("1000").waitFor(); await b.shot("rated-lobby");
  await a.tap_("Start game"); await a.getByText("Turn on the camera to throw").waitFor(); await a.shot("rated-nocam");
  assert.equal(await a.locator(".pad").count(), 0, "no keypad"); assert.equal(await a.getByLabel("Add a missed dart").count(), 0);
  assert.match((await a.op({ op: "act", id, action: { type: "dart", s: 20, m: 3, src: "m" } })).error, /camera/);
  await a.tap_("Turn on the camera"); await a.locator(".media.big").waitFor(); assert.equal(await a.getByText("Tap in scores by hand").count(), 0); assert.equal(await a.locator(".pad").count(), 0);
  await a.cam(id, 17, 3); await a.cam(id, 5, 1); await a.locator(".dart", { hasText: "5" }).nth(0).waitFor();
  // a phantom dart goes only when the other side agrees
  await a.locator(".darts button").nth(1).click(); await a.shot("rated-fix"); await a.tap_("No such dart");
  await b.getByText("because that dart was never thrown").waitFor(); await b.shot("rated-ask"); await a.getByText("Waiting for the other side").waitFor(); await b.locator(".score .n", { hasText: "45" }).waitFor();
  await b.tap_("Agree"); await b.locator(".score .n", { hasText: "50" }).waitFor();
  // and so does a wrong number
  await a.cam(id, 25, 1); await a.locator(".darts button", { hasText: "25" }).click(); await a.locator(".pad").getByRole("button", { name: "Bull" }).click();
  await b.getByText("from 25 to Bull").waitFor(); await b.tap_("Agree"); await a.getByText("You finished the leg").waitFor(); await a.shot("rated-out"); await a.tap_("Finish leg");
  await a.locator(".change.up", { hasText: "+20" }).waitFor(); await b.locator(".change.down", { hasText: "−20" }).waitFor(); await a.shot("rated-won");
  await a.goto(base + "#/me"); await a.locator(".rating .big", { hasText: "1020" }).waitFor();
  assert.deepEqual(errors, []); console.log("rated ok");
} catch (e) { await a.shot("fail-a"); await b.shot("fail-b"); console.log(errors); throw e; } finally { await browser.close(); }
