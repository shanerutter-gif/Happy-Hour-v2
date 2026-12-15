-- Item 14, step 3 — App Users "Active users" can tell "nobody signed in" apart
-- from "signed in but unidentified".
--
-- api/track-event.js now marks rows from a client that HOLDS a session but
-- whose batch wasn't attributed (token missing or rejected) with
-- props._auth = 'no_token' | 'token_rejected', plus props._auth_uid (the
-- user id the client believes it is; a match hint, never trusted to set
-- user_id). The user's next accepted batch adopts those rows, so these
-- counts shrink as identification catches up.
--
-- ae_kpis keeps every existing field (same signature, same filters) and adds:
--   signed_in_unidentified_events    rows with user_id null and an _auth mark
--   signed_in_unidentified_sessions  distinct sessions among those rows
--   signed_in_unidentified_users     distinct _auth_uid hints among those rows
--   guest_sessions                   sessions with null-user rows and no mark
-- Admin-gated like every ae_* RPC.

create or replace function public.ae_kpis(p_from timestamptz, p_to timestamptz)
returns json
language sql
stable security definer
set search_path to 'public', 'pg_temp'
as $function$
  select case when public.is_giveaway_admin() then (
    select json_build_object(
      'total_events',     count(*),
      'unique_users',     count(distinct user_id) filter (where user_id is not null),
      'guest_events',     count(*) filter (where user_id is null),
      'signed_in_events', count(*) filter (where user_id is not null),
      'sessions',         count(distinct session_id),
      'event_types',      count(distinct event_name),
      'signed_in_unidentified_events',   count(*) filter (where user_id is null and props ? '_auth'),
      'signed_in_unidentified_sessions', count(distinct session_id) filter (where user_id is null and props ? '_auth'),
      'signed_in_unidentified_users',    count(distinct props->>'_auth_uid') filter (where user_id is null and props ? '_auth'),
      'guest_sessions',                  count(distinct session_id) filter (where user_id is null and not (props ? '_auth'))
    )
    from public.analytics_events
    where created_at >= p_from and created_at < p_to
      and event_name <> 'bot_hit'
      and not public._ae_suspect(user_id, device, country, props, user_agent)
  ) else null end;
$function$;
