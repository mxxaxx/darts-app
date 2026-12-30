-- Elo ratings. Every game that lands in game_results counts, whatever its length; practice never gets there.
alter table public.profiles
  add column rating int not null default 1000,
  add column rated_games int not null default 0,
  add column best_rating int not null default 1000;
alter table public.game_results add column rating_before int, add column rating_after int;

-- A side is as strong as the average of its players. New players move faster (40 a game at most for
-- the first 10 games, then 24), so they reach the right level soon.
create function public.rate_game(p_game uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- In id order, so two games ending together cannot block each other. "No key" because the insert
  -- into game_results already holds a key share lock on the same rows.
  perform 1 from public.profiles p
    where p.id in (select r.user_id from public.game_results r where r.game_id = p_game)
    order by p.id for no key update;
  if exists (select 1 from public.game_results r where r.game_id = p_game and r.rating_after is not null) then return; end if;

  with r as (
    select r.user_id, r.won, p.rating, case when p.rated_games < 10 then 40 else 24 end as k
    from public.game_results r join public.profiles p on p.id = r.user_id where r.game_id = p_game
  ), side as (
    select avg(rating) filter (where won) as w, avg(rating) filter (where not won) as l from r
  ), upset as ( -- how unexpected the result was, 0 to 1
    select 1 - 1 / (1 + power(10::float8, (l - w)::float8 / 400)) as u from side where w is not null and l is not null
  )
  update public.game_results g
    set rating_before = r.rating,
        rating_after = greatest(100, r.rating + (case when r.won then 1 else -1 end) * greatest(1, round(r.k * upset.u)::int))
    from r, upset where g.game_id = p_game and g.user_id = r.user_id;

  update public.profiles p
    set rating = g.rating_after, rated_games = p.rated_games + 1, best_rating = greatest(p.best_rating, g.rating_after)
    from public.game_results g where g.game_id = p_game and g.user_id = p.id and g.rating_after is not null;
end $$;
revoke execute on function public.rate_game(uuid) from public, anon, authenticated;

create function public.rate_new_results() returns trigger
language plpgsql security definer set search_path = '' as $$
declare g uuid;
begin
  for g in select distinct game_id from added order by game_id loop
    begin
      perform public.rate_game(g);
    exception when others then -- a rating problem must never lose the result itself
      raise warning 'rating game %: %', g, sqlerrm;
    end;
  end loop;
  return null;
end $$;
revoke execute on function public.rate_new_results() from public, anon, authenticated;
create trigger rate_new_results after insert on public.game_results
  referencing new table as added for each statement execute function public.rate_new_results();

-- Games finished before ratings existed, oldest first.
do $$
declare g uuid;
begin
  for g in select game_id from public.game_results group by game_id order by min(finished_at), game_id loop
    perform public.rate_game(g);
  end loop;
end $$;

-- What a game did to the ratings, for the players of that game. Empty until the result is saved.
create function public.game_ratings(p_game uuid) returns table (user_id uuid, rating_before int, rating_after int)
language sql stable security definer set search_path = '' as $$
  select r.user_id, r.rating_before, r.rating_after from public.game_results r
  join public.games g on g.id = r.game_id
  where r.game_id = p_game and r.rating_after is not null and auth.uid() = any (g.players)
$$;
revoke execute on function public.game_ratings(uuid) from public, anon;
grant execute on function public.game_ratings(uuid) to authenticated;

-- Same totals as before, now in order of rating.
drop function public.leaderboard(int, boolean);
create function public.leaderboard(p_start int default null, p_friends boolean default false)
returns table (id uuid, username text, games bigint, wins bigint, avg3 numeric, t180 bigint, hi_out int, best_leg int, t100 bigint, t140 bigint, rating int, best_rating int)
language sql stable security definer set search_path = '' as $$
  select p.id, p.username, count(*), count(*) filter (where r.won),
    coalesce(round(3.0 * sum(r.points) / nullif(sum(r.darts), 0), 1), 0),
    sum(r.t180), max(r.hi_out), min(nullif(r.best_leg, 0)), sum(r.t100), sum(r.t140), p.rating, p.best_rating
  from public.game_results r join public.profiles p on p.id = r.user_id
  where auth.uid() is not null
    and (p_start is null or r.start_score = p_start)
    and (not p_friends or p.id = auth.uid() or exists (
      select 1 from public.friendships f where f.accepted
        and ((f.requester = auth.uid() and f.addressee = p.id) or (f.addressee = auth.uid() and f.requester = p.id))))
  group by p.id, p.username
  order by p.rating desc, 4 desc, 5 desc limit 100
$$;
revoke execute on function public.leaderboard(int, boolean) from public, anon;
grant execute on function public.leaderboard(int, boolean) to authenticated;
