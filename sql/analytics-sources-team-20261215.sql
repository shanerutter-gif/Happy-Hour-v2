-- Item 14, step 4 — Site Traffic: split "(direct)" into what it really is,
-- give AI assistants their own bucket, and tag team/QA sessions so internal
-- testing is excluded from (and separately labelled in) the headline numbers.
--
-- 1. Team / QA sessions — _ae_team_sessions(from, to)
--    A session is team/QA when any of its events in the window:
--      · belongs to a QA/test account (_ae_team_user_ids): spotd-qa-* addresses,
--        @example.com/.org/.net, or a "+alias" address whose base address is
--        ALSO a registered account (someone's test alias of their own account;
--        no address is hard-coded here);
--      · carries such an account as the step-3 match hint (props._auth_uid);
--      · comes from a visitor id that account used in the last 30 days; or
--      · has an emulator / test-harness user agent (_ae_test_ua).
--    (iOS Simulator traffic uses a normal iPhone UA, so it can't be told apart
--    by UA alone; it is caught when the tester is signed in to a QA account.)
--
-- 2. Headline RPCs keep their signatures and exclude team sessions:
--    ae_traffic_kpis (adds team_sessions + team_pageviews so the UI can label
--    what was left out), ae_traffic_timeseries, ae_traffic_breakdown.
--
-- 3. ae_traffic_sources(from, to, surface, team, limit) — SESSION-level source
--    from each session's landing page_view (the old per-pageview "source"
--    counted every internal click as a spotd.biz referral). Buckets:
--      AI assistant   utm_source or referrer is an AI host, or an AI agent UA
--      Search         search-engine referrer / utm
--      Social         social referrer / utm
--      Campaign       any other utm_source
--      Referral       any other external referrer
--      Direct         split by source:
--        (direct) · in-app browser    known in-app webview UA (referrer stripped)
--        (direct) · app open          the app shell / iOS app, no referrer
--        (direct) · same-site         landing referrer is spotd.biz itself
--        (direct) · suspected automated   single page, <= 2s, no referrer/utm,
--                                     and the same UA landed from >= 3 countries
--                                     in that hour (multi-country burst)
--        (direct) · typed / bookmark  everything else with no referrer
--      Team / QA      only when p_team = 'label' (default 'exclude'; 'only'
--                     returns just the team sessions).
-- All admin-gated like every ae_* RPC. Helpers that can see user ids are
-- revoked from client roles.

-- ── helpers ────────────────────────────────────────────────────────────
create or replace function public._ae_test_ua(p_ua text)
returns boolean language sql immutable as $$
  select coalesce(p_ua, '') ~* '(HeadlessChrome|Playwright|Puppeteer|Cypress|Electron/|sdk_gphone|Android SDK built for|Emulator|Lighthouse|PTST|WebPageTest)';
$$;

create or replace function public._ae_ai_host(p_host text)
returns boolean language sql immutable as $$
  select coalesce(p_host, '') ~* '^(.*\.)?(chatgpt\.com|chat\.openai\.com|openai\.com|perplexity\.ai|claude\.ai|gemini\.google\.com|bard\.google\.com|copilot\.microsoft\.com|you\.com|phind\.com|poe\.com|meta\.ai)$';
$$;

create or replace function public._ae_ai_ua(p_ua text)
returns boolean language sql immutable as $$
  select coalesce(p_ua, '') ~* '(ChatGPT|OpenAI|OAI-SearchBot|GPTBot|Perplexity|Claude|Anthropic|cohere-ai|YouBot)';
$$;

create or replace function public._ae_inapp_ua(p_ua text)
returns boolean language sql immutable as $$
  select coalesce(p_ua, '') ~* '(Instagram|FBAN|FBAV|FB_IAB|musical_ly|BytedanceWebview|TikTok|Snapchat|LinkedInApp|Twitter for|Pinterest|GSA/|\yLine/|KAKAOTALK|WhatsApp|Reddit|Barcelona)';
$$;

create or replace function public._ae_search_host(p_host text)
returns boolean language sql immutable as $$
  select coalesce(p_host, '') ~* '^(.*\.)?(google|bing|duckduckgo|yahoo|ecosia|search\.brave|yandex|baidu|startpage|qwant)\.[a-z.]+$';
$$;

create or replace function public._ae_social_host(p_host text)
returns boolean language sql immutable as $$
  select coalesce(p_host, '') ~* '^(.*\.)?(instagram\.com|facebook\.com|fb\.com|fb\.me|t\.co|x\.com|twitter\.com|tiktok\.com|reddit\.com|linkedin\.com|lnkd\.in|pinterest\.[a-z.]+|youtube\.com|youtu\.be|snapchat\.com|threads\.net|nextdoor\.com)$';
$$;

create or replace function public._ae_team_user_ids()
returns table(user_id uuid)
language sql stable security definer
set search_path to 'public', 'pg_temp'
as $$
  select a.id
  from auth.users a
  where a.email ilike 'spotd-qa-%'
     or a.email ~* '@example\.(com|org|net)$'
     or (a.email like '%+%@%'
         and exists (select 1 from auth.users b
                     where lower(b.email) = lower(regexp_replace(a.email, '\+[^@]*@', '@'))));
$$;

create or replace function public._ae_team_sessions(p_from timestamptz, p_to timestamptz)
returns table(session_id text)
language sql stable security definer
set search_path to 'public', 'pg_temp'
as $$
  with tu as (select user_id from public._ae_team_user_ids()),
  tv as (
    select distinct e.visitor_id
    from public.analytics_events e
    where e.user_id in (select user_id from tu)
      and e.visitor_id is not null
      and e.created_at >= p_from - interval '30 days' and e.created_at < p_to
  )
  select distinct e.session_id
  from public.analytics_events e
  where e.created_at >= p_from and e.created_at < p_to
    and e.session_id is not null
    and (e.user_id in (select user_id from tu)
         or (e.props->>'_auth_uid') in (select user_id::text from tu)
         or e.visitor_id in (select visitor_id from tv)
         or public._ae_test_ua(e.user_agent));
$$;

revoke execute on function public._ae_team_user_ids() from public, anon, authenticated;
revoke execute on function public._ae_team_sessions(timestamptz, timestamptz) from public, anon, authenticated;

-- ── headline RPCs: same signatures, team sessions excluded ─────────────
create or replace function public.ae_traffic_kpis(p_from timestamptz, p_to timestamptz, p_surface text default 'all')
returns json
language sql stable security definer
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
      'sessions',        count(distinct session_id) filter (where not is_team),
      'visitors',        count(distinct visitor_id) filter (where not is_team),
      'signed_in_users', count(distinct user_id) filter (where user_id is not null and not is_team),
      'signups',         count(distinct visitor_id) filter (where not is_team and visitor_id in (
                            select visitor_id from public.analytics_events
                            where event_name in ('signup_completed','signup') and visitor_id is not null)),
      'total_events',    count(*) filter (where not is_team),
      'team_sessions',   count(distinct session_id) filter (where is_team),
      'team_pageviews',  count(*) filter (where event_name = 'page_view' and is_team)
    )
    from base
  ) else null end;
$function$;

create or replace function public.ae_traffic_timeseries(p_from timestamptz, p_to timestamptz, p_bucket text, p_surface text default 'all')
returns table(bucket timestamptz, pageviews bigint, sessions bigint, visitors bigint)
language sql stable security definer
set search_path to 'public', 'pg_temp'
as $function$
  with team as (select session_id from public._ae_team_sessions(p_from, p_to))
  select date_trunc(case when p_bucket = 'hour' then 'hour' else 'day' end, e.created_at) as bucket,
         count(*) filter (where e.event_name = 'page_view')::bigint as pageviews,
         count(distinct e.session_id)::bigint as sessions,
         count(distinct e.visitor_id)::bigint as visitors
  from public.analytics_events e
  where public.is_giveaway_admin()
    and e.created_at >= p_from and e.created_at < p_to
    and e.event_name <> 'bot_hit'
    and not public._ae_suspect(e.user_id, e.device, e.country, e.props, e.user_agent)
    and (p_surface = 'all' or public._ae_surface(e.surface, e.platform, e.path) = p_surface)
    and not exists (select 1 from team t where t.session_id = e.session_id)
  group by 1 order by 1;
$function$;

create or replace function public.ae_traffic_breakdown(p_dim text, p_from timestamptz, p_to timestamptz, p_limit integer, p_surface text default 'all')
returns table(value text, sessions bigint, pageviews bigint)
language sql stable security definer
set search_path to 'public', 'pg_temp'
as $function$
  with team as (select session_id from public._ae_team_sessions(p_from, p_to))
  select
    case p_dim
      when 'page'     then coalesce(nullif(e.path, ''), '(none)')
      when 'device'   then coalesce(nullif(e.device, ''), 'unknown')
      when 'country'  then coalesce(nullif(e.country, ''), 'unknown')
      when 'platform' then coalesce(nullif(e.platform, ''), 'unknown')
      when 'referrer' then coalesce(public._ae_host(e.props->>'referrer'), '(direct)')
      when 'source'   then coalesce(nullif(e.props->>'utm_source', ''), public._ae_host(e.props->>'referrer'), '(direct)')
      else '(none)'
    end as value,
    count(distinct e.session_id)::bigint as sessions,
    count(*)::bigint as pageviews
  from public.analytics_events e
  where public.is_giveaway_admin()
    and e.event_name = 'page_view'
    and e.created_at >= p_from and e.created_at < p_to
    and not public._ae_suspect(e.user_id, e.device, e.country, e.props, e.user_agent)
    and (p_surface = 'all' or public._ae_surface(e.surface, e.platform, e.path) = p_surface)
    and not exists (select 1 from team t where t.session_id = e.session_id)
  group by 1
  order by pageviews desc
  limit coalesce(p_limit, 15);
$function$;

-- ── session-level sources ──────────────────────────────────────────────
create or replace function public.ae_traffic_sources(
  p_from timestamptz, p_to timestamptz,
  p_surface text default 'all', p_team text default 'exclude', p_limit integer default 40)
returns table(bucket text, source text, sessions bigint, pageviews bigint, visitors bigint)
language sql stable security definer
set search_path to 'public', 'pg_temp'
as $function$
  with team as (select session_id from public._ae_team_sessions(p_from, p_to)),
  ev as (
    select e.*
    from public.analytics_events e
    where public.is_giveaway_admin()
      and e.created_at >= p_from and e.created_at < p_to
      and e.event_name <> 'bot_hit'
      and e.session_id is not null
      and not public._ae_suspect(e.user_id, e.device, e.country, e.props, e.user_agent)
      and (p_surface = 'all' or public._ae_surface(e.surface, e.platform, e.path) = p_surface)
  ),
  sess as (
    select e.session_id,
           count(*) filter (where e.event_name = 'page_view') as pageviews,
           extract(epoch from (max(e.created_at) - min(e.created_at))) as dur_s,
           max(e.visitor_id) as visitor_id,
           exists (select 1 from team t where t.session_id = e.session_id) as is_team
    from ev e
    group by e.session_id
  ),
  landing as (
    select distinct on (e.session_id)
           e.session_id, e.created_at, e.user_agent, e.country, e.platform, e.surface, e.path,
           lower(nullif(e.props->>'utm_source', '')) as utm,
           public._ae_host(e.props->>'referrer') as ref_host
    from ev e
    where e.event_name = 'page_view'
    order by e.session_id, e.created_at
  ),
  joined as (
    select s.*, l.created_at as landed_at, l.user_agent, l.country, l.platform, l.surface, l.path, l.utm,
           case when l.ref_host ~* '(^|\.)spotd\.biz$' then null else l.ref_host end as ext_host,
           (l.ref_host ~* '(^|\.)spotd\.biz$') as same_site
    from sess s join landing l using (session_id)
  ),
  burst as (
    select user_agent, date_trunc('hour', landed_at) as hr
    from joined
    where pageviews <= 1 and dur_s <= 2 and utm is null and ext_host is null and not coalesce(same_site, false)
    group by 1, 2
    having count(distinct country) >= 3
  ),
  classified as (
    select j.*,
      case
        when j.is_team then 'Team / QA'
        when j.utm is not null and (public._ae_ai_host(j.utm) or j.utm ~* '(chatgpt|openai|perplexity|claude|gemini|copilot)') then 'AI assistant'
        when j.utm is not null and (public._ae_search_host(j.utm) or j.utm ~* '^(google|bing|duckduckgo|yahoo)$') then 'Search'
        when j.utm is not null and (public._ae_social_host(j.utm) or j.utm ~* '^(ig|instagram|fb|facebook|tiktok|twitter|x|reddit|linkedin|pinterest|youtube|snapchat|threads)$') then 'Social'
        when j.utm is not null then 'Campaign'
        when j.ext_host is not null and public._ae_ai_host(j.ext_host) then 'AI assistant'
        when j.ext_host is not null and public._ae_search_host(j.ext_host) then 'Search'
        when j.ext_host is not null and public._ae_social_host(j.ext_host) then 'Social'
        when j.ext_host is not null then 'Referral'
        when public._ae_ai_ua(j.user_agent) then 'AI assistant'
        else 'Direct'
      end as bucket,
      case
        when j.is_team then 'team / QA session'
        when j.utm is not null then j.utm
        when j.ext_host is not null then j.ext_host
        when public._ae_ai_ua(j.user_agent) then '(direct) · AI agent'
        when public._ae_inapp_ua(j.user_agent) then '(direct) · in-app browser'
        when coalesce(j.same_site, false) then '(direct) · same-site'
        when exists (select 1 from burst b where b.user_agent = j.user_agent and b.hr = date_trunc('hour', j.landed_at))
             and j.pageviews <= 1 and j.dur_s <= 2 then '(direct) · suspected automated'
        when j.platform = 'ios_app' or public._ae_surface(j.surface, j.platform, j.path) = 'app' then '(direct) · app open'
        else '(direct) · typed / bookmark'
      end as source
    from joined j
  )
  select bucket, source,
         count(*)::bigint as sessions,
         sum(pageviews)::bigint as pageviews,
         count(distinct visitor_id)::bigint as visitors
  from classified
  where case coalesce(p_team, 'exclude')
          when 'only'  then is_team
          when 'label' then true
          else not is_team
        end
  group by 1, 2
  order by sessions desc
  limit coalesce(p_limit, 40);
$function$;
