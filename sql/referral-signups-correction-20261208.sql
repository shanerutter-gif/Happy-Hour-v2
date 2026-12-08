-- Referral program correction (2026-12-08, Shane ~3:35 PM PT).
-- Credit counts ONLY confirmed signups attributed to a user's code or link.
-- Sharing earns nothing by itself (shares are still recorded, for analytics).
--   3 referred signups (all time)          → Spotd Original (orange check)
--   5 referred signups in a calendar month  → one entry in that month's
--                                              $100 gift-card raffle
-- A "confirmed referred signup" is a referrals row recorded within 30 days of
-- the referee's account being created, so an old account typing a code in
-- later does not credit anyone.

create or replace function public._referral_signups(p_user uuid, p_since timestamptz default null)
returns int language sql stable security definer set search_path = public as $$
  select count(*)::int
  from referrals r
  join auth.users u on u.id = r.referee_id
  where r.referrer_id = p_user
    and r.signed_up_at <= u.created_at + interval '30 days'
    and (p_since is null or r.signed_up_at >= p_since)
$$;
revoke all on function public._referral_signups(uuid, timestamptz) from public, anon, authenticated;

create or replace function public._referral_evaluate(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  total_signups int; month_signups int;
begin
  if p_user is null then return; end if;
  total_signups := public._referral_signups(p_user);
  month_signups := public._referral_signups(p_user, public._referral_period_start());

  if total_signups >= 3 then
    perform set_config('spotd.award', '1', true);
    update profiles set spotd_original_at = now() where id = p_user and spotd_original_at is null;
    perform set_config('spotd.award', '', true);
  end if;

  if month_signups >= 5 then
    insert into referral_raffle_entries (user_id, period, qualified_by, shares_at_entry, signups_at_entry)
    values (p_user, public._referral_period(), 'signups', 0, month_signups)
    on conflict (user_id, period) do nothing;
  end if;
end $$;
revoke all on function public._referral_evaluate(uuid) from public, anon, authenticated;

-- A share no longer awards anything: it is recorded, then the state returned.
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

create or replace function public.referral_program_state()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  r jsonb;
begin
  if uid is null then return null; end if;
  perform public._referral_evaluate(uid);
  select jsonb_build_object(
    'code',              (select code from referral_codes where user_id = uid),
    'signups',           public._referral_signups(uid),
    'signups_month',     public._referral_signups(uid, public._referral_period_start()),
    'has_referrer',      exists (select 1 from referrals where referee_id = uid),
    'spotd_original_at', (select spotd_original_at from profiles where id = uid),
    'period',            public._referral_period(),
    'raffle_entered',    exists (select 1 from referral_raffle_entries where user_id = uid and period = public._referral_period()),
    'metric',            'signups',
    'badge_at',          3,
    'raffle_at',         5
  ) into r;
  return r;
end $$;
revoke all on function public.referral_program_state() from public, anon;
grant execute on function public.referral_program_state() to authenticated;

-- ── Remove credit that wasn't earned from signups ──────────────────
delete from public.referral_raffle_entries e
where e.qualified_by <> 'signups'
   or public._referral_signups(e.user_id, ((e.period || '-01')::timestamp at time zone 'America/Los_Angeles')) < 5;

select set_config('spotd.award', '1', false);
update public.profiles p set spotd_original_at = null
where p.spotd_original_at is not null and public._referral_signups(p.id) < 3;
select set_config('spotd.award', '', false);

alter table public.referral_raffle_entries drop constraint if exists referral_raffle_entries_qualified_by_check;
alter table public.referral_raffle_entries add constraint referral_raffle_entries_qualified_by_check
  check (qualified_by = 'signups');

-- Re-award anyone who does qualify on signups.
select public._referral_evaluate(x.referrer_id)
from (select distinct referrer_id from public.referrals) x;
