-- Profiles -------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  username text check (username ~ '^[A-Za-z0-9_]{3,16}$'),
  created_at timestamptz not null default now()
);
create unique index profiles_username_key on public.profiles (lower(username));
alter table public.profiles enable row level security;
create policy "signed in players can see names" on public.profiles for select to authenticated using (true);
create policy "own name" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (username) on public.profiles to authenticated;

create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id);
  return new;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Friends --------------------------------------------------------------
create table public.friendships (
  requester uuid not null references public.profiles on delete cascade,
  addressee uuid not null references public.profiles on delete cascade,
  accepted boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (requester, addressee),
  check (requester <> addressee)
);
create unique index friendships_pair on public.friendships (least(requester, addressee), greatest(requester, addressee));
create index friendships_addressee on public.friendships (addressee);
alter table public.friendships enable row level security;
create policy "own friendships" on public.friendships for select to authenticated
  using ((select auth.uid()) in (requester, addressee));
create policy "accept a request" on public.friendships for update to authenticated
  using (addressee = (select auth.uid())) with check (addressee = (select auth.uid()));
create policy "remove a friend" on public.friendships for delete to authenticated
  using ((select auth.uid()) in (requester, addressee));
revoke all on public.friendships from anon, authenticated;
grant select, delete on public.friendships to authenticated;
grant update (accepted) on public.friendships to authenticated;

-- Asking somebody who already asked you makes you friends straight away.
create function public.add_friend(p_username text) returns text
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); them uuid;
begin
  if me is null then raise exception 'Sign in first'; end if;
  select id into them from public.profiles where lower(username) = lower(trim(p_username));
  if them is null then raise exception 'No player has that name'; end if;
  if them = me then raise exception 'That is you'; end if;
  update public.friendships set accepted = true where requester = them and addressee = me;
  if found then return 'accepted'; end if;
  insert into public.friendships (requester, addressee) values (me, them) on conflict do nothing;
  return 'sent';
end $$;
revoke execute on function public.add_friend(text) from public, anon;
grant execute on function public.add_friend(text) to authenticated;

-- Games ----------------------------------------------------------------
-- Players only read these tables. Every change goes through the "game" function,
-- which applies the rules, so nobody can write a score directly.
create table public.games (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  host uuid not null references public.profiles on delete cascade,
  cfg jsonb not null,
  video boolean not null default false,
  status text not null default 'lobby' check (status in ('lobby', 'active', 'finished', 'abandoned')),
  teams jsonb not null default '[[],[]]',
  players uuid[] not null default '{}',
  invited uuid[] not null default '{}',
  state jsonb,
  version int not null default 0,
  rematch text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index games_players on public.games using gin (players);
create index games_invited on public.games using gin (invited);
create index games_host on public.games (host);
alter table public.games enable row level security;
create policy "players and invited can read" on public.games for select to authenticated
  using ((select auth.uid()) = any (players) or (select auth.uid()) = any (invited));
revoke all on public.games from anon, authenticated;
grant select on public.games to authenticated;
alter publication supabase_realtime add table public.games, public.friendships;

create table public.game_legs (
  game_id uuid not null references public.games on delete cascade,
  no int not null,
  winner int not null,
  turns jsonb not null,
  primary key (game_id, no)
);
alter table public.game_legs enable row level security;
create policy "players can read" on public.game_legs for select to authenticated
  using (exists (select 1 from public.games g where g.id = game_id and (select auth.uid()) = any (g.players)));
revoke all on public.game_legs from anon, authenticated;
grant select on public.game_legs to authenticated;

create table public.game_results (
  game_id uuid not null references public.games on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  won boolean not null,
  start_score int not null,
  team_size int not null,
  darts int not null, points int not null,
  t100 int not null, t140 int not null, t180 int not null,
  hi_out int not null, best_leg int not null, corrections int not null,
  finished_at timestamptz not null default now(),
  primary key (game_id, user_id)
);
create index game_results_user on public.game_results (user_id);
alter table public.game_results enable row level security;
create policy "own results" on public.game_results for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.game_results from anon, authenticated;
grant select on public.game_results to authenticated;

-- Totals per player. p_start null means every game type.
create function public.leaderboard(p_start int default null, p_friends boolean default false)
returns table (id uuid, username text, games bigint, wins bigint, avg3 numeric, t180 bigint, hi_out int, best_leg int, t100 bigint, t140 bigint)
language sql stable security definer set search_path = '' as $$
  select p.id, p.username, count(*), count(*) filter (where r.won),
    coalesce(round(3.0 * sum(r.points) / nullif(sum(r.darts), 0), 1), 0),
    sum(r.t180), max(r.hi_out), min(nullif(r.best_leg, 0)), sum(r.t100), sum(r.t140)
  from public.game_results r join public.profiles p on p.id = r.user_id
  where auth.uid() is not null
    and (p_start is null or r.start_score = p_start)
    and (not p_friends or p.id = auth.uid() or exists (
      select 1 from public.friendships f where f.accepted
        and ((f.requester = auth.uid() and f.addressee = p.id) or (f.addressee = auth.uid() and f.requester = p.id))))
  group by p.id, p.username
  order by 4 desc, 5 desc limit 100
$$;
revoke execute on function public.leaderboard(int, boolean) from public, anon;
grant execute on function public.leaderboard(int, boolean) to authenticated;

-- Private realtime channel "game:<id>", used to connect the live video ----
create function public.in_game_topic(p_topic text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.games g where 'game:' || g.id::text = p_topic and auth.uid() = any (g.players))
$$;
revoke execute on function public.in_game_topic(text) from public, anon;
grant execute on function public.in_game_topic(text) to authenticated;
create policy "players read their game channel" on realtime.messages for select to authenticated
  using (public.in_game_topic((select realtime.topic())));
create policy "players write their game channel" on realtime.messages for insert to authenticated
  with check (public.in_game_topic((select realtime.topic())));
