-- Players now choose rated or casual. Only rated games change ratings; the game function writes the choice into cfg.
create or replace function public.rate_game(p_game uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.games where id = p_game and cfg -> 'rated' = 'true'::jsonb) then return; end if;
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

-- A player without a rated game has no rating yet and comes last.
create or replace function public.leaderboard(p_start int default null, p_friends boolean default false)
returns table (id uuid, username text, games bigint, wins bigint, avg3 numeric, t180 bigint, hi_out int, best_leg int, t100 bigint, t140 bigint, rating int, best_rating int)
language sql stable security definer set search_path = '' as $$
  select p.id, p.username, count(*), count(*) filter (where r.won),
    coalesce(round(3.0 * sum(r.points) / nullif(sum(r.darts), 0), 1), 0),
    sum(r.t180), max(r.hi_out), min(nullif(r.best_leg, 0)), sum(r.t100), sum(r.t140),
    case when p.rated_games > 0 then p.rating end, case when p.rated_games > 0 then p.best_rating end
  from public.game_results r join public.profiles p on p.id = r.user_id
  where auth.uid() is not null
    and (p_start is null or r.start_score = p_start)
    and (not p_friends or p.id = auth.uid() or exists (
      select 1 from public.friendships f where f.accepted
        and ((f.requester = auth.uid() and f.addressee = p.id) or (f.addressee = auth.uid() and f.requester = p.id))))
  group by p.id, p.username
  order by (p.rated_games = 0), p.rating desc, 4 desc, 5 desc limit 100
$$;
