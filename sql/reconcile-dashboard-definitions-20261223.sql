-- One definition per dashboard number (Build Desk brief 2026-12-21, batch 2).
--
-- Traffic: "session" and "visitor" now mean the same thing on every panel: a
-- human, non-team session (or visitor) with at least one page_view in the
-- window. Before this,
--   ae_traffic_kpis / _timeseries  counted sessions with ANY event (a session
--                                  whose page_view fell outside the window, or
--                                  that only sent clicks, still counted);
--   ae_bot_kpis / _timeseries      counted our own team / QA sessions as human;
--   ae_traffic_sources             already used this definition.
--
-- Attribution: the header and the breakdown now describe the same people:
-- accounts created in the window, demo accounts excluded. Before this the
-- header counted accounts created in the window (demo cohort included) and the
-- breakdown counted answers recorded in the window, so an answer given days
-- after signup landed in only one of them.
--
-- Signatures and return shapes are unchanged; ae_bot_kpis gains one key
-- (team_pageviews) and admin_attribution_coverage gains a (p_since, p_until)
-- overload so a dashboard can ask for the exact window it is showing.

create or replace function public.ae_traffic_kpis(p_from timestamp with time zone, p_to timestamp with time zone, p_surface text default 'all'::text)
 returns json
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  with team as (select session_id from public._ae_team_sessions(p_from, p_to)),
  base as (
    select e.*,
           exists (select 1 from team t where t.session_id = e.session_id) as is_team
    from public.analytics_events e
    where e.created_at >= p_from and e.created_at < p_to
      and e.event_name <> 'bot_hit'
      and not public._ae_suspect(e.user_id, e.device, e.country, e.props, e.user_agent)
      and (p_surface = 'all' or public._ae_surface(e.surface, e.platform, e.path) = p_surface)
  )
  select case when public.is_giveaway_admin() then (
    select json_build_object(
      'pageviews',       count(*) filter (where event_name = 'page_view' and not is_team),
      'sessions',        count(distinct session_id) filter (where event_name = 'page_view' and not is_team),
      'visitors',        count(distinct visitor_id) filter (where event_name = 'page_view' and not is_team),
      'signed_in_users', count(distinct user_id) filter (where user_id is not null and not is_team),
      'signups',         count(distinct visitor_id) filter (where not is_team and visitor_id in (
                            select visitor_id from public.analytics_events
                            where event_name in ('signup_completed','signup') and visitor_id is not null)),
      'total_events',    count(*) filter (where not is_team),
      'team_sessions',   count(distinct session_id) filter (where event_name = 'page_view' and is_team),
      'team_pageviews',  count(*) filter (where event_name = 'page_view' and is_team)
    )
    from base
  ) else null end;
$function$;

create or replace function public.ae_traffic_timeseries(p_from timestamp with time zone, p_to timestamp with time zone, p_bucket text, p_surface text default 'all'::text)
 returns table(bucket timestamp with time zone, pageviews bigint, sessions bigint, visitors bigint)
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  with team as (select session_id from public._ae_team_sessions(p_from, p_to))
  select date_trunc(case when p_bucket = 'hour' then 'hour' else 'day' end, e.created_at) as bucket,
         count(*)::bigint as pageviews,
         count(distinct e.session_id)::bigint as sessions,
         count(distinct e.visitor_id)::bigint as visitors
  from public.analytics_events e
  where public.is_giveaway_admin()
    and e.created_at >= p_from and e.created_at < p_to
    and e.event_name = 'page_view'
    and not public._ae_suspect(e.user_id, e.device, e.country, e.props, e.user_agent)
    and (p_surface = 'all' or public._ae_surface(e.surface, e.platform, e.path) = p_surface)
    and not exists (select 1 from team t where t.session_id = e.session_id)
  group by 1 order by 1;
$function$;

-- Team / QA rows leave the HUMAN count only. Automation that shares a test
-- user agent still shows up as a bot.
create or replace function public.ae_bot_kpis(p_from timestamp with time zone, p_to timestamp with time zone, p_surface text default 'all'::text)
 returns json
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  with team as (select session_id from public._ae_team_sessions(p_from, p_to)),
  tagged as (
    select public._ae_traffic_bucket(e.user_id, e.device, e.country, e.props, e.user_agent) as bucket,
           e.session_id, e.visitor_id,
           exists (select 1 from team t where t.session_id = e.session_id) as is_team
    from public.analytics_events e
    where e.created_at >= p_from and e.created_at < p_to
      and e.event_name in ('page_view', 'bot_hit')
      and (p_surface = 'all' or public._ae_surface(e.surface, e.platform, e.path) = p_surface)
  )
  select case when public.is_giveaway_admin() then (
    select json_build_object(
      'total_pageviews',   count(*) filter (where b.bucket is not null),
      'human_pageviews',   count(*) filter (where b.bucket = 'human'),
      'bot_pageviews',     count(*) filter (where b.bucket = 'bot'),
      'blocked_pageviews', count(*) filter (where b.bucket = 'blocked'),
      'unknown_pageviews', count(*) filter (where b.bucket = 'unknown'),
      'human_sessions',    count(distinct b.session_id) filter (where b.bucket = 'human'),
      'human_visitors',    count(distinct b.visitor_id) filter (where b.bucket = 'human'),
      'human_share',       case when count(*) = 0 then null
                                else round(100.0 * count(*) filter (where b.bucket = 'human') / count(*), 1) end,
      'team_pageviews',    (select count(*) from tagged x where x.bucket = 'human' and x.is_team))
    from tagged b
    where not (b.is_team and b.bucket = 'human')
  ) else null end;
$function$;

create or replace function public.ae_bot_timeseries(p_from timestamp with time zone, p_to timestamp with time zone, p_bucket text, p_surface text default 'all'::text)
 returns table(bucket timestamp with time zone, human bigint, bots bigint, blocked bigint, unknown bigint)
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  with team as (select session_id from public._ae_team_sessions(p_from, p_to))
  select date_trunc(case when p_bucket = 'hour' then 'hour' else 'day' end, t.created_at) as bucket,
         count(*) filter (where t.b = 'human' and not t.is_team)::bigint,
         count(*) filter (where t.b = 'bot')::bigint,
         count(*) filter (where t.b = 'blocked')::bigint,
         count(*) filter (where t.b = 'unknown')::bigint
  from (
    select e.created_at, public._ae_traffic_bucket(e.user_id, e.device, e.country, e.props, e.user_agent) as b,
           exists (select 1 from team s where s.session_id = e.session_id) as is_team
    from public.analytics_events e
    where public.is_giveaway_admin()
      and e.created_at >= p_from and e.created_at < p_to
      and e.event_name in ('page_view', 'bot_hit')
      and (p_surface = 'all' or public._ae_surface(e.surface, e.platform, e.path) = p_surface)
  ) t
  group by 1 order by 1;
$function$;

create or replace function public.admin_attribution_coverage(p_since timestamp with time zone, p_until timestamp with time zone)
 returns table(total_signups bigint, with_source bigint, pct_covered numeric)
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.is_giveaway_admin() then
    raise exception 'Not authorized';
  end if;
  return query
    select count(*)::bigint,
           count(sa.user_id)::bigint,
           case when count(*) = 0 then 0::numeric
                else round(count(sa.user_id)::numeric / count(*) * 100, 1) end
    from public.profiles p
    left join public.signup_attributions sa on sa.user_id = p.id
    where p.created_at >= p_since and p.created_at < p_until
      and p.id <> all (public._demo_ids());
end;
$function$;
revoke all on function public.admin_attribution_coverage(timestamp with time zone, timestamp with time zone) from public, anon;
grant execute on function public.admin_attribution_coverage(timestamp with time zone, timestamp with time zone) to authenticated, service_role;

create or replace function public.admin_attribution_coverage(p_days integer default 30)
 returns table(total_signups bigint, with_source bigint, pct_covered numeric)
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
begin
  return query
    select * from public.admin_attribution_coverage(now() - make_interval(days => greatest(1, p_days)), now());
end;
$function$;

create or replace function public.admin_attribution_breakdown(p_since timestamp with time zone default (now() - '30 days'::interval), p_until timestamp with time zone default now())
 returns table(source text, signups bigint, pct numeric)
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.is_giveaway_admin() then
    raise exception 'Not authorized';
  end if;
  return query
    select sa.source,
           count(*)::bigint as signups,
           round(count(*)::numeric / sum(count(*)) over () * 100, 1) as pct
    from public.profiles p
    join public.signup_attributions sa on sa.user_id = p.id
    where p.created_at >= p_since and p.created_at < p_until
      and p.id <> all (public._demo_ids())
    group by sa.source
    order by count(*) desc;
end;
$function$;

-- Self-check: every pair must agree on live data, or the migration rolls back.
do $check$
declare
  d int; sf text; k json; b json; src bigint; att record; brk bigint;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  foreach d in array array[7, 30] loop
    foreach sf in array array['site', 'app', 'all'] loop
      k := public.ae_traffic_kpis(now() - make_interval(days => d), now(), sf);
      b := public.ae_bot_kpis(now() - make_interval(days => d), now(), sf);
      select coalesce(sum(s.sessions), 0) into src
        from public.ae_traffic_sources(now() - make_interval(days => d), now(), sf, 'exclude', 100000) s;
      if (k->>'sessions') is distinct from (b->>'human_sessions')
         or (k->>'visitors') is distinct from (b->>'human_visitors')
         or (k->>'pageviews') is distinct from (b->>'human_pageviews')
         or (k->>'sessions')::bigint is distinct from src then
        raise exception 'traffic mismatch % days % : kpis % bots % sources %', d, sf, k, b, src;
      end if;
    end loop;
  end loop;
  foreach d in array array[7, 30, 90] loop
    select * into att from public.admin_attribution_coverage(d);
    select coalesce(sum(x.signups), 0) into brk
      from public.admin_attribution_breakdown(now() - make_interval(days => d), now()) x;
    if att.with_source is distinct from brk then
      raise exception 'attribution mismatch % days: header % breakdown %', d, att.with_source, brk;
    end if;
  end loop;
end;
$check$;
