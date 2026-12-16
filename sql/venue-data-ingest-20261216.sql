-- Item 18 (code-only correction, Dec 15): ingestion side of the venue-data
-- pipeline that Jeff operates (scripts/venue-data/). Same maths as the Item 17
-- finalize step, but per venue, so a crew file can be applied incrementally.
--   rebuild_savings_profile(venue)  venue_price_pairs → venues.savings_profile
--     exact pairs (explicit / same_item / stated_off / off_menu) → per, per_drink  (tier verified)
--     pct_menu pairs (percentage off the venue's own menu prices)  → per_est, per_drink_est (estimate)
--   rebuild_savings_city_averages() verified venues only; a city needs >= 5
--     venues for a category, else the all-cities value is used (scope says which)
-- Service-role only.

create unique index if not exists savings_city_averages_city_cat on public.savings_city_averages (city_slug, category);

create or replace function public.rebuild_savings_profile(p_venue uuid, p_method text default 'crew')
returns jsonb language plpgsql security definer set search_path = public as $$
declare prof jsonb;
begin
  with cat as (
    select (kind = 'pct_menu') est, category, round(percentile_cont(0.5) within group (order by saving)::numeric, 2) s, count(*) n
      from venue_price_pairs where venue_id = p_venue and saving > 0 group by 1, 2
  ), agg as (
    select coalesce(jsonb_object_agg(category, s) filter (where not est), '{}'::jsonb) per,
           round(avg(s) filter (where not est and category <> 'food'), 2) per_drink,
           coalesce(jsonb_object_agg(category, s) filter (where est), '{}'::jsonb) per_est,
           round(avg(s) filter (where est and category <> 'food'), 2) per_drink_est,
           sum(n) npairs
      from cat
  )
  select case when per_drink is null and per_drink_est is null then null else jsonb_strip_nulls(jsonb_build_object(
           'v', 1, 'per', per, 'per_drink', per_drink, 'per_est', per_est, 'per_drink_est', per_drink_est,
           'food_discount', (per ? 'food') or (per_est ? 'food') or coalesce((select (savings_profile->>'food_discount')::boolean from venues where id = p_venue), false),
           'pairs', npairs,
           'source_url', (select source_url from venue_price_pairs pp where pp.venue_id = p_venue and pp.category <> 'food' order by (pp.kind = 'pct_menu'), pp.saving desc limit 1),
           'checked_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'method', p_method)) end
    into prof from agg;
  update venues set savings_profile = prof where id = p_venue;
  return prof;
end $$;

create or replace function public.rebuild_savings_city_averages()
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  with vv as (
    select city_slug, (savings_profile->>'per_drink')::numeric drink,
           (savings_profile->'per'->>'cocktail')::numeric cocktail, (savings_profile->'per'->>'beer')::numeric beer,
           (savings_profile->'per'->>'wine')::numeric wine, (savings_profile->'per'->>'food')::numeric food,
           coalesce((savings_profile->>'pairs')::int, 0) pairs
      from venues where active and savings_profile ? 'per_drink'
  ), long as (
    select city_slug, 'drink' cat, drink val, pairs from vv union all
    select city_slug, 'cocktail', cocktail, pairs from vv where cocktail is not null union all
    select city_slug, 'beer', beer, pairs from vv where beer is not null union all
    select city_slug, 'wine', wine, pairs from vv where wine is not null union all
    select city_slug, 'food', food, pairs from vv where food is not null
  ), cityavg as (select city_slug, cat, round(avg(val), 2) a, count(*) n, sum(pairs) np from long group by 1, 2),
  allavg as (select cat, round(avg(val), 2) a, count(*) n, sum(pairs) np from long group by 1),
  cities as (select distinct city_slug from venues where active),
  cats as (select unnest(array['drink','cocktail','beer','wine','food']) cat),
  up as (
    insert into savings_city_averages (city_slug, category, avg_saving, n_venues, n_pairs, scope, computed_at)
    select c.city_slug, k.cat,
           case when ca.n >= 5 then ca.a else aa.a end, case when ca.n >= 5 then ca.n else aa.n end,
           case when ca.n >= 5 then ca.np else aa.np end, case when ca.n >= 5 then 'city' else 'all_cities' end, now()
      from cities c cross join cats k join allavg aa on aa.cat = k.cat
      left join cityavg ca on ca.city_slug = c.city_slug and ca.cat = k.cat
    on conflict (city_slug, category) do update set avg_saving = excluded.avg_saving, n_venues = excluded.n_venues,
      n_pairs = excluded.n_pairs, scope = excluded.scope, computed_at = excluded.computed_at
    returning 1)
  select count(*) into n from up;
  return n;
end $$;

revoke all on function public.rebuild_savings_profile(uuid, text), public.rebuild_savings_city_averages() from public, anon, authenticated;
