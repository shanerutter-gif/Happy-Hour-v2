-- Spotd admin MCP, phase 1 (read tools) — 2026-12-15
--
-- NOT applied automatically. Run it once in the Supabase SQL editor (or via the
-- Supabase MCP with Shane approving) before the MCP's analytics tools work.
--
-- What it does:
--   1. Adds public.mcp_audit_log: one row per MCP tool call (reads included).
--      Written only by /api/mcp with the service key; only the admin can read
--      it (RLS, is_giveaway_admin()); nobody can edit or delete rows through
--      the API.
--   2. Lets a service-key caller pass public.is_giveaway_admin().
--      The analytics + referral RPCs (ae_*, admin_referral_*) already GRANT
--      EXECUTE to service_role, but they all check is_giveaway_admin() inside,
--      and that function only knew about Shane's signed-in user. A server call
--      with the service key therefore got empty rows / NULL / "admin only".
--      The service role already bypasses RLS and can read every table these
--      functions read, so recognising it here grants nothing new. User JWTs
--      (authenticated / anon) are unchanged: the role claim comes from the
--      signed JWT, which a user cannot forge.
--
-- Rollback for (2): re-run the old body (the first SELECT only, without the
-- "or auth.role() = 'service_role'" line).

-- ── 1. Audit log ────────────────────────────────────────────────────────────
create table if not exists public.mcp_audit_log (
  id           bigint generated always as identity primary key,
  created_at   timestamptz not null default now(),
  actor        text        not null default 'shane',
  scope        text        not null default 'read',   -- 'read' now; 'send' in phase 3
  tool         text        not null,
  args         jsonb,
  ok           boolean     not null,
  error        text,
  result_bytes integer,
  duration_ms  integer,
  user_agent   text
);

create index if not exists mcp_audit_log_created_idx on public.mcp_audit_log (created_at desc);
create index if not exists mcp_audit_log_tool_idx    on public.mcp_audit_log (tool, created_at desc);

alter table public.mcp_audit_log enable row level security;

drop policy if exists "Admins read mcp_audit_log" on public.mcp_audit_log;
create policy "Admins read mcp_audit_log" on public.mcp_audit_log
  for select to authenticated using (public.is_giveaway_admin());

revoke all on public.mcp_audit_log from anon, authenticated;
grant select on public.mcp_audit_log to authenticated;   -- still RLS-gated to the admin

-- ── 2. Service-key callers pass the admin gate ──────────────────────────────
create or replace function public.is_giveaway_admin()
returns boolean
language sql
stable security definer
set search_path to 'public', 'pg_temp'
as $function$
  select coalesce(
    (select email from auth.users where id = auth.uid())
    in ('shanerutter@gmail.com'),
    false
  )
  or coalesce(auth.role(), '') = 'service_role';
$function$;

-- Grants on the RPCs the MCP calls are already in place for service_role
-- (checked 2026-12-15); restated here so a fresh project matches.
grant execute on function public.is_giveaway_admin() to service_role;
grant execute on function public.ae_kpis(timestamptz, timestamptz) to service_role;
grant execute on function public.ae_timeseries(timestamptz, timestamptz, text) to service_role;
grant execute on function public.ae_top_events(timestamptz, timestamptz, integer) to service_role;
grant execute on function public.ae_traffic_kpis(timestamptz, timestamptz, text) to service_role;
grant execute on function public.ae_traffic_timeseries(timestamptz, timestamptz, text, text) to service_role;
grant execute on function public.ae_traffic_breakdown(text, timestamptz, timestamptz, integer, text) to service_role;
grant execute on function public.ae_recent_journeys(timestamptz, timestamptz, text, integer) to service_role;
grant execute on function public.ae_journey(text, integer) to service_role;
grant execute on function public.ae_venue_impressions(timestamptz, timestamptz, text, text, text, integer) to service_role;
grant execute on function public.ae_venue_impression_series(uuid, timestamptz, timestamptz, text, text) to service_role;
grant execute on function public.admin_referral_summary() to service_role;
grant execute on function public.admin_referral_users() to service_role;
grant execute on function public.admin_referral_raffle_periods() to service_role;
grant execute on function public.admin_referral_raffle_entries(text) to service_role;
