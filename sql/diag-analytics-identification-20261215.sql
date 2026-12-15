-- =====================================================================
-- Item 14, step 1 — analytics identification diagnostic (READ-ONLY)
-- Prepared 2026-12-15. NOT run by the session that wrote it.
--
-- Run in the Supabase SQL Editor (postgres role: it reads auth.users for
-- QA classification). Every statement is a SELECT; nothing is written.
-- Run each numbered block on its own and paste the results back.
--
-- Questions:
--   (a) Identified events: real users vs QA/test accounts (48h and 7d).
--   (b) Since Dec 13 (Pacific): how much of the identified share comes from
--       the new Items 10/11 surfaces (map_people_shown, people_search_open,
--       people_follow_toggle, profile_list_open) vs the classic paths.
--   (c) Attribution header (27) vs breakdown sum (28): which rows differ.
--
-- QA / test classification (edit the patterns in qa_rules if needed):
--   email like 'spotd-qa-%' · email at example.com / example.org / example.net
--   · any '+alias' address (founder test aliases; the bare founder address
--   is already dropped at ingest) · display_name starting 'qa' / 'test'.
-- Dependency note: step 3's scope assumes (a) shows real identified traffic
-- is thin; if (a) says most identified events are QA, step 3's "identify on
-- all paths" fix matters more than the tile split.
-- =====================================================================


-- ── (a1) Identified vs guest events, real vs QA, last 48h and 7d ──────
with qa_rules as (
  select u.id as user_id
  from auth.users u
  left join public.profiles p on p.id = u.id
  where u.email ilike 'spotd-qa-%'
     or u.email ~* '@example\.(com|org|net)$'
     or u.email like '%+%@%'
     or p.display_name ~* '^(qa|test)'
),
win as (
  select '48h' as win, now() - interval '48 hours' as since
  union all select '7d', now() - interval '7 days'
)
select w.win,
       count(*)                                                       as all_events,
       count(*) filter (where e.user_id is null)                      as guest_events,
       count(*) filter (where e.user_id is not null)                  as identified_events,
       count(*) filter (where e.user_id in (select user_id from qa_rules)) as identified_qa,
       count(*) filter (where e.user_id is not null
                          and e.user_id not in (select user_id from qa_rules)) as identified_real,
       round(100.0 * count(*) filter (where e.user_id is not null) / nullif(count(*), 0), 1) as pct_identified,
       round(100.0 * count(*) filter (where e.user_id is not null
                          and e.user_id not in (select user_id from qa_rules)) / nullif(count(*), 0), 1) as pct_identified_real,
       count(distinct e.user_id) filter (where e.user_id is not null
                          and e.user_id not in (select user_id from qa_rules)) as real_users,
       count(distinct e.user_id) filter (where e.user_id in (select user_id from qa_rules)) as qa_users
from win w
join public.analytics_events e on e.created_at >= w.since
where e.event_name <> 'bot_hit'
group by w.win
order by w.win;


-- ── (a2) Who the identified users are (7d), so the QA rule can be eyeballed ──
with qa_rules as (
  select u.id as user_id
  from auth.users u
  left join public.profiles p on p.id = u.id
  where u.email ilike 'spotd-qa-%'
     or u.email ~* '@example\.(com|org|net)$'
     or u.email like '%+%@%'
     or p.display_name ~* '^(qa|test)'
)
select e.user_id,
       p.display_name,
       split_part(u.email, '@', 2)                     as email_domain,   -- domain only, no address
       (e.user_id in (select user_id from qa_rules))   as is_qa,
       count(*)                                        as events_7d,
       count(distinct e.session_id)                    as sessions_7d,
       min(e.created_at)                               as first_seen,
       max(e.created_at)                               as last_seen
from public.analytics_events e
left join auth.users u     on u.id = e.user_id
left join public.profiles p on p.id = e.user_id
where e.created_at >= now() - interval '7 days'
  and e.user_id is not null
group by 1, 2, 3, 4
order by events_7d desc
limit 50;


-- ── (b1) Identified events since Dec 13 (Pacific) by surface group, per day ──
with qa_rules as (
  select u.id as user_id
  from auth.users u
  left join public.profiles p on p.id = u.id
  where u.email ilike 'spotd-qa-%'
     or u.email ~* '@example\.(com|org|net)$'
     or u.email like '%+%@%'
     or p.display_name ~* '^(qa|test)'
),
ev as (
  select e.*,
         (e.created_at at time zone 'America/Los_Angeles')::date as day_pt,
         case
           when e.event_name in ('map_people_shown','people_search_open','people_follow_toggle','profile_list_open')
             then 'items_10_11'
           when e.event_name in ('identify','login','login_completed','oauth_login','signup','signup_completed')
             then 'identify_auth'
           when e.event_name = 'page_view' then 'page_view'
           else 'other_track'
         end as grp
  from public.analytics_events e
  where e.created_at >= timestamptz '2026-12-13 00:00 America/Los_Angeles'
    and e.event_name <> 'bot_hit'
)
select day_pt,
       grp,
       count(*)                                                          as events,
       count(*) filter (where user_id is not null)                       as identified,
       count(*) filter (where user_id is not null
                          and user_id not in (select user_id from qa_rules)) as identified_real,
       round(100.0 * count(*) filter (where user_id is not null)
             / nullif(sum(count(*) filter (where user_id is not null)) over (partition by day_pt), 0), 1)
                                                                         as pct_of_day_identified
from ev
group by 1, 2
order by 1, 2;


-- ── (b2) Did Items 10/11 bring in NEW identified people, or the same ones? ──
-- For each identified user since Dec 13: do they have any identified event
-- that ISN'T an Items 10/11 event? only_10_11 = true means those surfaces are
-- the only reason this user shows as identified.
with ev as (
  select e.user_id,
         bool_or(e.event_name in ('map_people_shown','people_search_open','people_follow_toggle','profile_list_open')) as has_10_11,
         bool_or(e.event_name not in ('map_people_shown','people_search_open','people_follow_toggle','profile_list_open')) as has_other,
         count(*) as events
  from public.analytics_events e
  where e.created_at >= timestamptz '2026-12-13 00:00 America/Los_Angeles'
    and e.user_id is not null
    and e.event_name <> 'bot_hit'
  group by 1
)
select (has_10_11 and not has_other) as only_10_11,
       has_10_11,
       count(*)    as users,
       sum(events) as events
from ev
group by 1, 2
order by 1, 2;


-- ── (b3) Same window, before vs after Dec 13: identified share of all events ──
select case when created_at >= timestamptz '2026-12-13 00:00 America/Los_Angeles'
            then 'since_dec13' else 'dec06_to_dec13' end as period,
       count(*) as events,
       count(*) filter (where user_id is not null) as identified,
       round(100.0 * count(*) filter (where user_id is not null) / nullif(count(*), 0), 1) as pct_identified
from public.analytics_events
where created_at >= timestamptz '2026-12-06 00:00 America/Los_Angeles'
  and event_name <> 'bot_hit'
group by 1
order by 1;


-- ── (c1) Attribution: header vs breakdown, for the same 30-day window ──
-- Header  = admin_attribution_coverage.with_source
--         = profiles CREATED in the window that have an attribution row.
-- Breakdown sum = admin_attribution_breakdown
--         = attribution rows CREATED in the window (no profile join).
-- They differ whenever an attribution row's created_at and its profile's
-- created_at fall on different sides of the window edge, or an attribution
-- row has no profile (deleted account). Change '30 days' to match the screen.
with w as (select now() - interval '30 days' as since, now() as until),
hdr as (
  select p.id as user_id
  from public.profiles p
  join public.signup_attributions sa on sa.user_id = p.id, w
  where p.created_at >= w.since
),
bd as (
  select sa.user_id
  from public.signup_attributions sa, w
  where sa.created_at >= w.since and sa.created_at < w.until
)
select (select count(*) from hdr) as header_with_attribution,
       (select count(*) from bd)  as breakdown_sum,
       (select count(*) from bd where user_id not in (select user_id from hdr)) as in_breakdown_only,
       (select count(*) from hdr where user_id not in (select user_id from bd)) as in_header_only;


-- ── (c2) The rows that differ, with the reason ──
with w as (select now() - interval '30 days' as since, now() as until),
hdr as (
  select p.id as user_id
  from public.profiles p
  join public.signup_attributions sa on sa.user_id = p.id, w
  where p.created_at >= w.since
),
bd as (
  select sa.user_id
  from public.signup_attributions sa, w
  where sa.created_at >= w.since and sa.created_at < w.until
)
select sa.user_id,
       sa.source,
       sa.created_at                        as attribution_created_at,
       p.created_at                         as profile_created_at,
       (u.id is not null)                   as auth_user_exists,
       case
         when p.id is null then 'no profile row (account deleted / never created)'
         when p.created_at < (select since from w) then 'profile created BEFORE the window, attribution written later'
         when sa.created_at < (select since from w) then 'attribution written before the window, profile inside it'
         else 'other — inspect'
       end                                  as reason,
       (sa.user_id in (select user_id from hdr)) as in_header,
       (sa.user_id in (select user_id from bd))  as in_breakdown
from public.signup_attributions sa
left join public.profiles p on p.id = sa.user_id
left join auth.users u      on u.id = sa.user_id
where (sa.user_id in (select user_id from hdr)) <> (sa.user_id in (select user_id from bd))
order by sa.created_at desc;
