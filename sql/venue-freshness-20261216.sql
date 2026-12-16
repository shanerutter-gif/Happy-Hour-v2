-- Item 18 — venue-data freshness system.
--   venue_sources              one row per venue: platform, tracked pages + content hashes,
--                              when to check next (change detection)
--   venue_check_events         one row per check (changed? verdict?) → measured stale rates
--   venue_field_verifications  every verified fact: field, value, source_url, verified_at, method
--   verification_queue         venues that need a look, by reason + priority (the lane eats this)
--   verification_lane_runs     lane records: what each run confirmed / corrected / added / removed
--   freshness_segments         per-segment decay parameters, re-fit from measured stale rates
--   freshness_snapshots        daily verified-fresh % of the base (the weekly report series)
-- All service-role written; admins (is_giveaway_admin) can read. No client writes.

create table if not exists public.freshness_segments (
  segment        text primary key check (segment in ('chain','independent')),
  stale_rate     numeric not null,         -- share of facts found wrong over interval_days
  interval_days  numeric not null,
  check_hours    int not null,             -- change-detection cadence
  sample_n       int not null default 0,
  fitted_at      timestamptz,
  note           text
);
insert into public.freshness_segments (segment, stale_rate, interval_days, check_hours, note) values
  ('chain', 0.10, 105, 168, 'seed: Dec 15 crew pass ~20% stale at median age 105d; chains slower'),
  ('independent', 0.22, 105, 72, 'seed: Dec 15 crew pass ~20% stale at median age 105d')
on conflict (segment) do nothing;

create table if not exists public.venue_sources (
  venue_id          uuid primary key references public.venues(id) on delete cascade,
  site_url          text,
  platform          text,
  platform_variant  text,
  embeds            text[] not null default '{}',
  segment           text not null default 'independent' references public.freshness_segments(segment),
  pages             jsonb not null default '[]'::jsonb,   -- [{url,hash,etag,last_modified,checked_at,changed_at}]
  pdfs              text[] not null default '{}',
  last_checked_at   timestamptz,
  last_changed_at   timestamptz,
  next_check_at     timestamptz not null default now(),
  fail_count        int not null default 0,
  last_error        text,
  last_verdict      text,          -- match | mismatch | missing_in_db | none_on_site | unknown
  last_parser       text,
  updated_at        timestamptz not null default now()
);
create index if not exists venue_sources_next_check on public.venue_sources (next_check_at);
create index if not exists venue_sources_platform on public.venue_sources (platform);

create table if not exists public.venue_check_events (
  id          bigserial primary key,
  venue_id    uuid not null references public.venues(id) on delete cascade,
  checked_at  timestamptz not null default now(),
  segment     text,
  platform    text,
  changed     boolean not null,
  verdict     text,
  parser      text
);
create index if not exists venue_check_events_time on public.venue_check_events (checked_at);

create table if not exists public.venue_field_verifications (
  id           bigserial primary key,
  venue_id     uuid not null references public.venues(id) on delete cascade,
  field        text not null check (field in ('hh_window','hh_prices','price_pairs','no_happy_hour','hours')),
  value        jsonb,
  source_url   text,
  verified_at  timestamptz not null default now(),
  method       text not null check (method in ('parser','parser_text','ai','crew','venue_claimed')),
  confidence   numeric,                      -- confidence at verification time
  lane_run_id  bigint,
  note         text
);
create index if not exists vfv_venue_field on public.venue_field_verifications (venue_id, field, verified_at desc);

create table if not exists public.verification_queue (
  id           bigserial primary key,
  venue_id     uuid not null references public.venues(id) on delete cascade,
  reason       text not null check (reason in ('changed','mismatch','missing_in_db','none_on_site','needs_ai','pdf_menu','stale','low_confidence','new','site_down','blocked')),
  priority     numeric not null default 0,
  method_hint  text not null default 'ai' check (method_hint in ('parser','ai','crew')),
  evidence     jsonb,
  status       text not null default 'pending' check (status in ('pending','claimed','done','skipped')),
  claimed_by   text,
  claimed_at   timestamptz,
  attempts     int not null default 0,
  result       jsonb,
  last_error   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  done_at      timestamptz
);
create unique index if not exists verification_queue_open on public.verification_queue (venue_id) where status in ('pending','claimed');
create index if not exists verification_queue_pick on public.verification_queue (status, priority desc);

create table if not exists public.verification_lane_runs (
  id            bigserial primary key,
  lane          text not null,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  items         int not null default 0,
  confirmed     int not null default 0,
  corrections   jsonb not null default '[]'::jsonb,   -- [{venue_id, field, before, after, source_url}]
  additions     jsonb not null default '[]'::jsonb,
  removals      jsonb not null default '[]'::jsonb,
  notes         text
);

create table if not exists public.freshness_snapshots (
  day             date primary key,
  active          int not null,
  fresh           int not null,        -- active venues whose hh_window confidence >= bar and that
                                       -- have no open mismatch / none_on_site item in the queue
  verified_ever   int not null,
  queue_pending   int not null,
  by_platform     jsonb,
  created_at      timestamptz not null default now()
);

do $$ declare t text; begin
  foreach t in array array['freshness_segments','venue_sources','venue_check_events','venue_field_verifications','verification_queue','verification_lane_runs','freshness_snapshots'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "Admins read %s" on public.%I for select using (public.is_giveaway_admin())', t, t);
  end loop;
end $$;

-- ── confidence (mirror of api/_lib/vdata/freshness.js) ─────────────────────
create or replace function public.vf_method_base(p_method text) returns numeric language sql immutable as $$
  select case p_method when 'venue_claimed' then 0.95 when 'crew' then 0.9 when 'parser' then 0.85
                       when 'ai' then 0.75 when 'parser_text' then 0.7 else 0.5 end $$;
create or replace function public.vf_half_life_days(p_segment text) returns numeric language sql stable as $$
  select coalesce((select interval_days * ln(2) / -ln(1 - least(0.95, greatest(0.01, stale_rate)))
                   from public.freshness_segments where segment = coalesce(p_segment, 'independent')), 300) $$;
create or replace function public.vf_confidence(p_method text, p_verified_at timestamptz, p_segment text, p_now timestamptz default now())
returns numeric language sql stable as $$
  select case when p_verified_at is null then 0 else round(
    public.vf_method_base(p_method) * power(0.5, greatest(0, extract(epoch from (p_now - p_verified_at)) / 86400) / public.vf_half_life_days(p_segment)), 3) end $$;

-- Latest verification per venue + field with its decayed confidence.
create or replace view public.venue_freshness with (security_invoker = true) as
select distinct on (f.venue_id, f.field)
  f.venue_id, f.field, f.method, f.verified_at, f.source_url, f.value,
  coalesce(s.segment, 'independent') as segment,
  public.vf_confidence(f.method, f.verified_at, s.segment) as confidence
from public.venue_field_verifications f
left join public.venue_sources s on s.venue_id = f.venue_id
order by f.venue_id, f.field, f.verified_at desc;

-- ── queue ───────────────────────────────────────────────────────────────────
create or replace function public.enqueue_verification(p_venue uuid, p_reason text, p_priority numeric, p_method text default 'ai', p_evidence jsonb default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  update verification_queue set priority = greatest(priority, p_priority),
         reason = case when p_priority > priority then p_reason else reason end,
         evidence = coalesce(p_evidence, evidence), updated_at = now()
   where venue_id = p_venue and status in ('pending','claimed') returning id into v_id;
  if v_id is null then
    insert into verification_queue (venue_id, reason, priority, method_hint, evidence)
    values (p_venue, p_reason, p_priority, coalesce(p_method,'ai'), p_evidence) returning id into v_id;
  end if;
  return v_id;
end $$;

-- The lane claims the highest-priority items (claims older than 6h are re-offered).
create or replace function public.claim_verification_items(p_n int, p_lane text, p_method text default null)
returns setof public.verification_queue language plpgsql security definer set search_path = public as $$
begin
  update verification_queue set status = 'pending', claimed_by = null, claimed_at = null
   where status = 'claimed' and claimed_at < now() - interval '6 hours';
  return query
  update verification_queue q set status = 'claimed', claimed_by = p_lane, claimed_at = now(), attempts = attempts + 1, updated_at = now()
   where q.id in (select id from verification_queue where status = 'pending' and (p_method is null or method_hint = p_method)
                  order by priority desc, created_at limit greatest(1, least(p_n, 200)) for update skip locked)
  returning q.*;
end $$;

create or replace function public.complete_verification_item(p_id bigint, p_status text, p_result jsonb default null, p_error text default null)
returns void language sql security definer set search_path = public as $$
  update verification_queue set status = case when p_status in ('done','skipped','pending') then p_status else 'done' end,
         result = p_result, last_error = p_error, done_at = case when p_status in ('done','skipped') then now() end,
         claimed_by = case when p_status = 'pending' then null else claimed_by end, updated_at = now()
   where id = p_id $$;

-- Demand per venue over 30 days: listing impressions, sheet/page views, check-ins.
create or replace function public.venue_demand_30d()
returns table (venue_id uuid, impressions bigint, views bigint, checkins bigint)
language sql stable security definer set search_path = public as $$
  with imp as (
    select x.vid::uuid vid, count(*) n
      from analytics_events e, jsonb_array_elements_text(case when jsonb_typeof(e.props->'ids') = 'array' then e.props->'ids' else '[]'::jsonb end) as x(vid)
     where e.event_name = 'venue_impressions' and e.created_at > now() - interval '30 days' and x.vid ~ '^[0-9a-f-]{36}$' group by 1),
  vw as (
    select (props->>'id')::uuid vid, count(*) n from analytics_events
     where event_name = 'venue_view' and created_at > now() - interval '30 days'
       and props->>'id' ~ '^[0-9a-f-]{36}$' group by 1),
  ck as (select c.venue_id vid, count(*) n from check_ins c where c.created_at > now() - interval '30 days' and c.user_id is not null group by 1)
  select v.id, coalesce(imp.n,0), coalesce(vw.n,0), coalesce(ck.n,0)
    from venues v left join imp on imp.vid = v.id left join vw on vw.vid = v.id left join ck on ck.vid = v.id
   where v.active $$;

-- Daily: venues whose happy-hour facts decayed below the bar (or were never
-- verified) enter the queue, ordered by demand then staleness.
create or replace function public.refresh_verification_queue(p_bar numeric default 0.6, p_limit int default 400)
returns int language plpgsql security definer set search_path = public as $$
declare n int := 0; r record;
begin
  for r in
    select d.venue_id, d.impressions, d.views, d.checkins, coalesce(f.confidence, 0) conf, f.verified_at
      from venue_demand_30d() d
      left join venue_freshness f on f.venue_id = d.venue_id and f.field = 'hh_window'
      left join venue_sources s on s.venue_id = d.venue_id
     where coalesce(f.confidence, 0) < p_bar
       and coalesce(s.platform, '') not in ('no_site')
       and not exists (select 1 from verification_queue q where q.venue_id = d.venue_id and q.status in ('pending','claimed'))
     order by (ln(1 + d.impressions) + 3 * ln(1 + d.views) + 6 * ln(1 + d.checkins)) desc, coalesce(f.confidence,0)
     limit p_limit
  loop
    perform enqueue_verification(r.venue_id, case when r.verified_at is null then 'low_confidence' else 'stale' end,
      round((ln(1 + r.impressions) + 3 * ln(1 + r.views) + 6 * ln(1 + r.checkins) + (1 - least(1, r.conf)) * 4)::numeric, 3),
      'ai', jsonb_build_object('confidence', r.conf, 'impressions', r.impressions, 'views', r.views, 'checkins', r.checkins));
    n := n + 1;
  end loop;
  return n;
end $$;

-- Weekly: re-fit each segment's stale rate from what change detection found.
-- stale share = checks where the site contradicts a happy hour we show
-- (mismatch / none_on_site) ÷ checks that compared a stored window, over the
-- window. (missing_in_db is a coverage gap and db_format a storage problem,
-- not decay, so neither moves the stale rate.)
-- the window length is the interval. Needs >= 50 verdicts to move a segment.
create or replace function public.refit_freshness_segments(p_days int default 28)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r record; res jsonb := '{}'::jsonb;
begin
  for r in
    select segment, count(*) filter (where verdict in ('match','mismatch','none_on_site')) n,
           count(*) filter (where verdict in ('mismatch','none_on_site')) bad
      from venue_check_events where checked_at > now() - make_interval(days => p_days) and segment is not null group by 1
  loop
    if r.n >= 50 then
      update freshness_segments set stale_rate = greatest(0.01, round(r.bad::numeric / r.n, 4)), interval_days = p_days,
             sample_n = r.n, fitted_at = now(), note = format('fit: %s of %s verdicts disagreed over %s days', r.bad, r.n, p_days)
       where segment = r.segment;
    end if;
    res := res || jsonb_build_object(r.segment, jsonb_build_object('n', r.n, 'stale', r.bad));
  end loop;
  return res;
end $$;

create or replace function public.snapshot_freshness(p_bar numeric default 0.6)
returns void language sql security definer set search_path = public as $$
  insert into freshness_snapshots (day, active, fresh, verified_ever, queue_pending, by_platform)
  select current_date,
    (select count(*) from venues where active),
    (select count(*) from venues v join venue_freshness f on f.venue_id = v.id and f.field = 'hh_window' where v.active and f.confidence >= p_bar and not exists (select 1 from verification_queue q where q.venue_id = v.id and q.status in ('pending','claimed') and q.reason in ('mismatch','none_on_site'))),
    (select count(distinct f.venue_id) from venue_field_verifications f join venues v on v.id = f.venue_id and v.active),
    (select count(*) from verification_queue where status in ('pending','claimed')),
    (select jsonb_object_agg(coalesce(platform,'unknown'), n) from (select platform, count(*) n from venue_sources group by 1) x)
  on conflict (day) do update set active = excluded.active, fresh = excluded.fresh, verified_ever = excluded.verified_ever,
    queue_pending = excluded.queue_pending, by_platform = excluded.by_platform, created_at = now() $$;

-- The report: platform mix + coverage, parser hit rate per platform, queue
-- depth, verified-fresh % (today + weekly series).
create or replace function public.freshness_report(p_bar numeric default 0.6)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare res jsonb;
begin
  if not (public.is_giveaway_admin()) then raise exception 'admin only'; end if;
  with act as (select id from venues where active),
  plat as (
    select coalesce(s.platform,'unknown') platform, count(*) venues,
           count(*) filter (where s.last_verdict is not null) parsed,
           count(*) filter (where s.last_verdict in ('match','mismatch','db_format','missing_in_db','none_on_site')) hit,
           count(*) filter (where s.last_verdict = 'match') matched
      from act a left join venue_sources s on s.venue_id = a.id group by 1),
  q as (select reason, status, count(*) n from verification_queue where status in ('pending','claimed') group by 1,2)
  select jsonb_build_object(
    'active', (select count(*) from act),
    'tracked', (select count(*) from venue_sources s join act on act.id = s.venue_id),
    'platforms', (select jsonb_agg(jsonb_build_object('platform', platform, 'venues', venues,
                    'share', round(100.0 * venues / nullif((select count(*) from act),0), 1),
                    'parser_hit_rate', case when parsed > 0 then round(100.0 * hit / parsed, 1) end,
                    'matched', matched) order by venues desc) from plat),
    'queue', jsonb_build_object('depth', (select coalesce(sum(n),0) from q),
                    'by_reason', (select jsonb_object_agg(reason, n) from (select reason, sum(n) n from q group by 1) x)),
    'fresh_pct', (select round(100.0 * count(*) filter (where f.confidence >= p_bar
                      and not exists (select 1 from verification_queue q where q.venue_id = act.id and q.status in ('pending','claimed') and q.reason in ('mismatch','none_on_site'))) / nullif((select count(*) from act),0), 1)
                    from act join venue_freshness f on f.venue_id = act.id and f.field = 'hh_window'),
    'weekly', (select jsonb_agg(jsonb_build_object('week', wk, 'fresh_pct', pct) order by wk) from (
                 select date_trunc('week', day)::date wk, round(avg(100.0 * fresh / nullif(active,0)), 1) pct
                   from freshness_snapshots group by 1) w),
    'segments', (select jsonb_agg(to_jsonb(s) - 'note') from freshness_segments s)
  ) into res;
  return res;
end $$;

revoke all on function public.enqueue_verification(uuid,text,numeric,text,jsonb), public.claim_verification_items(int,text,text),
  public.complete_verification_item(bigint,text,jsonb,text), public.venue_demand_30d(), public.refresh_verification_queue(numeric,int),
  public.refit_freshness_segments(int), public.snapshot_freshness(numeric) from public, anon, authenticated;
grant execute on function public.freshness_report(numeric) to authenticated;

-- Daily: re-rank pending items by demand (30d impressions/views/check-ins) +
-- staleness + the reason they were queued for.
create or replace function public.reprioritize_verification_queue()
returns int language sql security definer set search_path = public as $$
  with d as (select * from venue_demand_30d()),
  upd as (
    update verification_queue q set priority = round((
        ln(1 + coalesce(d.impressions,0)) + 3 * ln(1 + coalesce(d.views,0)) + 6 * ln(1 + coalesce(d.checkins,0))
      + (1 - least(1, coalesce(f.confidence, 0))) * 4
      + case q.reason when 'mismatch' then 4 when 'none_on_site' then 4 when 'missing_in_db' then 3 when 'changed' then 3
                      when 'needs_ai' then 1 when 'pdf_menu' then 1 when 'low_confidence' then 1 else 0 end)::numeric, 3),
      updated_at = now()
    from d left join venue_freshness f on f.venue_id = d.venue_id and f.field = 'hh_window'
    where q.venue_id = d.venue_id and q.status = 'pending'
    returning 1)
  select count(*)::int from upd $$;
revoke all on function public.reprioritize_verification_queue() from public, anon, authenticated;
