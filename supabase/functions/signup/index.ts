// Creates an email account that can sign in at once. The free Supabase mail server only
// delivers to the project's own team, so a confirmation email would never reach a friend.
// Before a public launch: add a mail server, turn confirmation on and delete this function.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-region",
};
const reply = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const { email, password } = await req.json().catch(() => ({}));
  if (typeof email !== "string" || !/^\S+@\S+\.\S+$/.test(email)) return reply({ error: "Enter a valid email" });
  if (typeof password !== "string" || password.length < 8) return reply({ error: "Use at least 8 characters for the password" });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { count } = await db.from("profiles").select("id", { count: "exact", head: true })
    .gt("created_at", new Date(Date.now() - 3600e3).toISOString());
  if ((count ?? 0) >= 40) return reply({ error: "Too many new accounts right now. Try again in an hour" });
  const { error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) return reply({ error: error.code === "email_exists" ? "That email already has an account" : error.message });
  return reply({ ok: true });
});
