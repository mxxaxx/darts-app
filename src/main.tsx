import "./style.css";
import { render } from "preact";
import { useEffect, useErrorBoundary, useState } from "preact/hooks";
import type { Session } from "@supabase/supabase-js";
import { db, gameOp, liveChannel, googleEnabled, setName, signUp } from "./api";
import { CodeField, Home, NewGame } from "./pages";
import { Credits, Friends, Me, Player, Rankings } from "./people";
import { Dartboard, T20 } from "./dartboard";
import { GameScreen } from "./game";
import { PracticeGame, PracticeHome, PracticeSetup } from "./practice-pages";
import { Act, errText, go, toast, Toasts } from "./ui";

const path = () => location.hash.replace(/^#\/?/, "").split("/");

function SignIn() {
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState(""), [pw, setPw] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const [google, setGoogle] = useState(false);
  useEffect(() => { googleEnabled().then(setGoogle); }, []);
  const submit = async (e: Event) => {
    e.preventDefault(); setErr(""); setBusy(true);
    try {
      if (mode === "up") await signUp(email.trim(), pw);
      const { error } = await db.auth.signInWithPassword({ email: email.trim(), password: pw });
      if (error) throw new Error(error.code === "invalid_credentials" ? "That email and password do not match an account" : error.message);
    } catch (x) { setErr(errText(x)); }
    setBusy(false);
  };
  return <div class="page">
    <div class="hero"><Dartboard hits={T20} class="spin" /><div><h1>Darts</h1><p>Play your friends, each on your own board.</p></div></div>
    {google && <button class="btn wide" onClick={() => {
      sessionStorage.setItem("after", location.hash);
      db.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + location.pathname } });
    }}>Continue with Google</button>}
    <form class="stack" onSubmit={submit}>
      <label class="stack small">Email<input class="field" type="email" autocomplete="email" required value={email} onInput={(e) => setEmail(e.currentTarget.value)} /></label>
      <label class="stack small">Password<input class="field" type="password" minLength={8} required autocomplete={mode === "up" ? "new-password" : "current-password"} value={pw} onInput={(e) => setPw(e.currentTarget.value)} /></label>
      {err && <p class="err" role="alert">{err}</p>}
      <button class="btn main wide" disabled={busy}>{mode === "up" ? "Create account" : "Sign in"}</button>
    </form>
    <button class="link" onClick={() => { setMode(mode === "in" ? "up" : "in"); setErr(""); }}>{mode === "in" ? "New here? Create an account" : "Already have an account? Sign in"}</button>
  </div>;
}

function PickName({ id, done }: { id: string; done: (n: string) => void }) {
  const [text, set] = useState(""), n = text.trim();
  return <div class="page"><h1>Pick a player name</h1><p class="dim">Friends use it to find you. Letters, numbers and _, 3 to 16 long.</p>
    <input class="field" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck={false} maxLength={17} aria-label="Player name" value={text} onInput={(e) => set(e.currentTarget.value)} />
    <Act class="btn main wide" disabled={!/^\w{3,16}$/.test(n)} onAct={async () => {
      const { error } = await db.from("profiles").update({ username: n }).eq("id", id);
      if (error) throw new Error(error.code === "23505" ? "That name is taken" : error.message);
      done(n);
    }}>Save name</Act></div>;
}

function Tabs({ at, asks }: { at: string; asks: number }) {
  const tab = (to: string, t: string, n = 0) => <a href={`#/${to}`} aria-current={at === to ? "page" : undefined}><span>{t}{n > 0 && <span class="badge">{n}</span>}</span></a>;
  return <nav class="tabs" data-at={at}><div>{tab("", "Play")}{tab("friends", "Friends", asks)}{tab("rankings", "Rankings")}{tab("me", "Me")}</div></nav>;
}

function App() {
  const [session, setSession] = useState<Session | null | undefined>();
  const [name, setMyName] = useState<string | null | undefined>();
  const [route, setRoute] = useState(path());
  const [asks, setAsks] = useState(0);
  const me = session?.user.id;
  useEffect(() => {
    const f = () => setRoute(path());
    addEventListener("hashchange", f);
    const { data } = db.auth.onAuthStateChange((_, s) => setSession((old) => (old && s && old.user.id === s.user.id ? old : s)));
    return () => { removeEventListener("hashchange", f); data.subscription.unsubscribe(); };
  }, []);
  useEffect(() => {
    if (!me) { setMyName(undefined); return; }
    // The name from last time opens the app at once; the server's answer follows.
    const known = localStorage.getItem(`name.${me}`);
    if (known) { setName(me, known); setMyName(known); }
    let live = true;
    const load = async () => {
      const { data, error } = await db.from("profiles").select("username").eq("id", me).maybeSingle();
      if (!live) return;
      if (error) { if (!known) toast("No connection. Trying again"); setTimeout(load, 3000); return; }
      if (!data) { db.auth.signOut(); return; }
      if (data.username) { setName(me, data.username); localStorage.setItem(`name.${me}`, data.username); }
      setMyName(data.username);
      const after = sessionStorage.getItem("after");
      if (after) { sessionStorage.removeItem("after"); if (!location.hash) location.hash = after; }
    };
    load();
    const count = () => db.from("friendships").select("requester", { count: "exact", head: true }).eq("addressee", me).eq("accepted", false)
      .then(({ count: c }) => live && setAsks(c ?? 0));
    count();
    const changed = () => { count(); dispatchEvent(new Event("friends")); };
    const ch = liveChannel("asks").on("postgres_changes", { event: "*", schema: "public", table: "friendships" }, changed)
      // Look again once connected: a request sent while the phone was still connecting is not announced.
      .subscribe((s) => s === "SUBSCRIBED" && changed());
    // iPhone drops live updates while the phone sleeps.
    const wake = () => document.visibilityState === "visible" && changed();
    document.addEventListener("visibilitychange", wake);
    return () => { live = false; document.removeEventListener("visibilitychange", wake); db.removeChannel(ch); };
  }, [me]);

  if (session === undefined || (me && name === undefined)) return <div class="page"><p class="dim">Loading…</p></div>;
  if (!me) return <SignIn />;
  if (!name) return <PickName id={me} done={(n) => { setName(me, n); setMyName(n); }} />;
  const [at, arg] = route;
  if (at === "game" && arg) return <GameScreen key={arg} id={arg} me={me} />;
  if (at === "join" && arg) return <Join key={arg} code={arg} />;
  if (at === "practice") return arg === "play" ? <PracticeGame me={me} /> : arg === "game" ? <PracticeSetup me={me} /> : <PracticeHome me={me} />;
  if (at === "new") return <NewGame me={me} />;
  if (at === "credits") return <Credits />;
  if (at === "player" && arg === me) return <><Me me={me} name={name} /><Tabs at="me" asks={asks} /></>;
  return <>
    {at === "player" && arg ? <Player key={arg} me={me} id={arg} /> : at === "friends" ? <Friends me={me} /> : at === "rankings" ? <Rankings me={me} /> : at === "me" ? <Me me={me} name={name} /> : <Home me={me} />}
    <Tabs at={["friends", "rankings", "me"].includes(at) ? at : at === "player" ? "friends" : ""} asks={asks} /></>;
}
function Join({ code }: { code: string }) {
  const [err, setErr] = useState("");
  useEffect(() => {
    gameOp({ op: "join", code }).then((g) => location.replace(`#/game/${g.id}`), (e) => setErr(errText(e)));
  }, [code]);
  return <div class="page"><h1>{err || "Joining…"}</h1>{err && <><p class="dim">Code {code}. Check it with your friend and try again.</p><CodeField /><button class="link" onClick={() => go("/")}>Back to Play</button></>}</div>;
}
/** If a screen breaks, offer a way on. The game itself is safe on the server. */
function Safe() {
  const [broken] = useErrorBoundary((e) => console.error(e));
  return broken ? <div class="page"><h1>Something went wrong</h1><p class="dim">Your game is saved. Open the app again to carry on.</p><button class="btn main" onClick={() => location.reload()}>Open again</button></div> : <App />;
}
render(<><Safe /><Toasts /></>, document.getElementById("app")!);
