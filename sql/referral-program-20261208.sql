-- Referral program (Phase 8, 2026-12-08).
--   Tier 1 · "Spotd Original": 3 shares (all time) → profiles.spotd_original_at,
--            shown as the orange verified check next to the name.
--   Tier 2 · monthly raffle ($100 gift card to a Spotd venue): 5 shares OR 5
--            referred signups in the current Pacific-time month → one
--            referral_raffle_entries row per user per month.
-- Shares are counted server-side (referral_shares), written only through the
-- record_referral_share() RPC. Awards are made only by _referral_evaluate(),
-- which runs after every share and every new referral.

-- ── Badge column on the profile record ──────────────────────────────
alter table public.profiles add column if not exists spotd_original_at timestamptz;

-- Clients may update their own profile row (RLS "Users manage own profile"),
-- so the badge column is protected by a trigger: only the award function
-- (spotd.award GUC), the service role or an admin can change it.
create or replace function public._guard_spotd_original()
returns trigger language plpgsql as $$
declare allowed boolean;
begin
  allowed := coalesce(current_setting('spotd.award', true), '') = '1'
          or coalesce(auth.role(), '') = 'service_role'
          or coalesce(public.is_giveaway_admin(), false);
  if allowed then return new; end if;
  if tg_op = 'INSERT' then
    new.spotd_original_at := null;
  elsif new.spotd_original_at is distinct from old.spotd_original_at then
    new.spotd_original_at := old.spotd_original_at;
  end if;
  return new;
end $$;

drop trigger if exists trg_guard_spotd_original on public.profiles;
create trigger trg_guard_spotd_original
  before insert or update on public.profiles
  for each row execute function public._guard_spotd_original();

-- ── Shares ──────────────────────────────────────────────────────────
create table if not exists public.referral_shares (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  method     text,
  code       text,
  created_at timestamptz not null default now()
);
create index if not exists referral_shares_user_time on public.referral_shares (user_id, created_at);
alter table public.referral_shares enable row level security;
drop policy if exists "Users read own referral shares" on public.referral_shares;
create policy "Users read own referral shares" on public.referral_shares
  for select using (user_id = auth.uid());
drop policy if exists "Admins manage referral_shares" on public.referral_shares;
create policy "Admins manage referral_shares" on public.referral_shares
  for all using (public.is_giveaway_admin()) with check (public.is_giveaway_admin());

-- ── Monthly raffle entries ──────────────────────────────────────────
create table if not exists public.referral_raffle_entries (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users(id) on delete cascade,
  period           text not null,              -- 'YYYY-MM', Pacific time
  qualified_by     text not null check (qualified_by in ('shares', 'signups')),
  shares_at_entry  int  not null default 0,
  signups_at_entry int  not null default 0,
  created_at       timestamptz not null default now(),
  unique (user_id, period)
);
alter table public.referral_raffle_entries enable row level security;
drop policy if exists "Users read own raffle entries" on public.referral_raffle_entries;
create policy "Users read own raffle entries" on public.referral_raffle_entries
  for select using (user_id = auth.uid());
drop policy if exists "Admins manage referral_raffle_entries" on public.referral_raffle_entries;
create policy "Admins manage referral_raffle_entries" on public.referral_raffle_entries
  for all using (public.is_giveaway_admin()) with check (public.is_giveaway_admin());

-- ── Period helpers (Pacific calendar month) ─────────────────────────
create or replace function public._referral_period()
returns text language sql stable as $$
  select to_char(now() at time zone 'America/Los_Angeles', 'YYYY-MM')
$$;
create or replace function public._referral_period_start()
returns timestamptz language sql stable as $$
  select date_trunc('month', now() at time zone 'America/Los_Angeles') at time zone 'America/Los_Angeles'
$$;

-- ── Evaluation: award the badge and the raffle entry ───────────────
create or replace function public._referral_evaluate(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  total_shares int; month_shares int; month_signups int;
  mstart timestamptz := public._referral_period_start();
begin
  if p_user is null then return; end if;
  select count(*) into total_shares from referral_shares where user_id = p_user;
  select count(*) into month_shares from referral_shares where user_id = p_user and created_at >= mstart;
  select count(*) into month_signups from referrals where referrer_id = p_user and signed_up_at >= mstart;

  if total_shares >= 3 then
    perform set_config('spotd.award', '1', true);
    update profiles set spotd_original_at = now() where id = p_user and spotd_original_at is null;
    perform set_config('spotd.award', '', true);
  end if;

  if month_shares >= 5 or month_signups >= 5 then
    insert into referral_raffle_entries (user_id, period, qualified_by, shares_at_entry, signups_at_entry)
    values (p_user, public._referral_period(),
            case when month_shares >= 5 then 'shares' else 'signups' end,
            month_shares, month_signups)
    on conflict (user_id, period) do nothing;
  end if;
end $$;
revoke all on function public._referral_evaluate(uuid) from public, anon, authenticated;

-- A new referral credits the REFERRER (the referee is the one inserting).
create or replace function public._referral_after_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public._referral_evaluate(new.referrer_id);
  return new;
end $$;
drop trigger if exists trg_referral_evaluate on public.referrals;
create trigger trg_referral_evaluate after insert on public.referrals
  for each row execute function public._referral_after_insert();

-- ── State for the profile card ─────────────────────────────────────
create or replace function public.referral_program_state()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  mstart timestamptz := public._referral_period_start();
  r jsonb;
begin
  if uid is null then return null; end if;
  perform public._referral_evaluate(uid);
  select jsonb_build_object(
    'code',           (select code from referral_codes where user_id = uid),
    'shares',         (select count(*) from referral_shares where user_id = uid),
    'shares_month',   (select count(*) from referral_shares where user_id = uid and created_at >= mstart),
    'signups',        (select count(*) from referrals where referrer_id = uid),
    'signups_month',  (select count(*) from referrals where referrer_id = uid and signed_up_at >= mstart),
    'has_referrer',   exists (select 1 from referrals where referee_id = uid),
    'spotd_original_at', (select spotd_original_at from profiles where id = uid),
    'period',         public._referral_period(),
    'raffle_entered', exists (select 1 from referral_raffle_entries where user_id = uid and period = public._referral_period()),
    'badge_at',       3,
    'raffle_at',      5
  ) into r;
  return r;
end $$;
revoke all on function public.referral_program_state() from public, anon;
grant execute on function public.referral_program_state() to authenticated;

-- One counted share per completed share action. A second share within 20s
-- (double tap / share sheet re-open) is not counted again.
create or replace function public.record_referral_share(p_method text, p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from referral_shares where user_id = uid and created_at > now() - interval '20 seconds') then
    insert into referral_shares (user_id, method, code)
    values (uid, left(coalesce(p_method, ''), 32), left(coalesce(p_code, ''), 12));
  end if;
  return public.referral_program_state();
end $$;
revoke all on function public.record_referral_share(text, text) from public, anon;
grant execute on function public.record_referral_share(text, text) to authenticated;

-- ── Admin: raffle entries for a month (default: current) ───────────
create or replace function public.admin_referral_raffle_entries(p_period text default null)
returns table (period text, user_id uuid, display_name text, email text,
               qualified_by text, shares_at_entry int, signups_at_entry int, entered_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_giveaway_admin() then raise exception 'admin only'; end if;
  return query
    select e.period, e.user_id, p.display_name, u.email::text, e.qualified_by,
           e.shares_at_entry, e.signups_at_entry, e.created_at
    from referral_raffle_entries e
    left join profiles p on p.id = e.user_id
    left join auth.users u on u.id = e.user_id
    where e.period = coalesce(p_period, public._referral_period())
    order by e.created_at;
end $$;
revoke all on function public.admin_referral_raffle_entries(text) from public, anon;
grant execute on function public.admin_referral_raffle_entries(text) to authenticated;

-- ── Backfill: shares already recorded as referral_shared events ─────
insert into public.referral_shares (user_id, method, code, created_at)
select ae.user_id, coalesce(ae.props->>'method', 'unknown'), ae.props->>'code', ae.created_at
from public.analytics_events ae
where ae.event_name = 'referral_shared' and ae.user_id is not null
  and not exists (select 1 from public.referral_shares s where s.user_id = ae.user_id and s.created_at = ae.created_at);

select public._referral_evaluate(x.user_id)
from (select distinct user_id from public.referral_shares
      union select distinct referrer_id from public.referrals) x;
