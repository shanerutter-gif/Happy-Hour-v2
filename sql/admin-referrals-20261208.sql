-- Admin Referrals panel (2026-12-08). Read-only, admin-gated
-- (is_giveaway_admin()) SECURITY DEFINER RPCs over the existing referral data:
-- referral_codes, referrals (referred-by attribution), profiles.spotd_original_at
-- and referral_raffle_entries. Counts use the corrected signup metric
-- (_referral_signups: a referral recorded within 30 days of the referee's
-- account); shares are not counted anywhere.

create or replace function public.admin_referral_summary()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  if not public.is_giveaway_admin() then raise exception 'admin only'; end if;
  with confirmed as (
    select r.referrer_id, r.signed_up_at
    from referrals r join auth.users u on u.id = r.referee_id
    where r.signed_up_at <= u.created_at + interval '30 days'
  )
  select jsonb_build_object(
    'codes_issued',          (select count(*) from referral_codes),
    'referred_signups_all',  (select count(*) from confirmed),
    'referred_signups_30d',  (select count(*) from confirmed where signed_up_at >= now() - interval '30 days'),
    'referred_signups_month',(select count(*) from confirmed where signed_up_at >= public._referral_period_start()),
    'referrers',             (select count(distinct referrer_id) from confirmed),
    'unconfirmed_referrals', (select count(*) from referrals) - (select count(*) from confirmed),
    'originals',             (select count(*) from profiles where spotd_original_at is not null),
    'raffle_entries_month',  (select count(*) from referral_raffle_entries where period = public._referral_period()),
    'period',                public._referral_period()
  ) into r;
  return r;
end $$;
revoke all on function public.admin_referral_summary() from public, anon;
grant execute on function public.admin_referral_summary() to authenticated;

-- One row per user holding a referral code.
create or replace function public.admin_referral_users()
returns table (user_id uuid, display_name text, email text, code text,
               referred_signups int, referred_signups_month int,
               badge_earned boolean, badge_at timestamptz,
               raffle_entries int, last_referral_at timestamptz, joined_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_giveaway_admin() then raise exception 'admin only'; end if;
  return query
    with confirmed as (
      select r.referrer_id, r.signed_up_at
      from referrals r join auth.users u on u.id = r.referee_id
      where r.signed_up_at <= u.created_at + interval '30 days'
    )
    select rc.user_id, p.display_name, au.email::text, rc.code,
           (select count(*)::int from confirmed c where c.referrer_id = rc.user_id),
           (select count(*)::int from confirmed c where c.referrer_id = rc.user_id and c.signed_up_at >= public._referral_period_start()),
           p.spotd_original_at is not null, p.spotd_original_at,
           (select count(*)::int from referral_raffle_entries e where e.user_id = rc.user_id),
           (select max(c.signed_up_at) from confirmed c where c.referrer_id = rc.user_id),
           au.created_at
    from referral_codes rc
    left join profiles p on p.id = rc.user_id
    left join auth.users au on au.id = rc.user_id
    order by 5 desc, 10 desc nulls last, au.created_at desc;
end $$;
revoke all on function public.admin_referral_users() from public, anon;
grant execute on function public.admin_referral_users() to authenticated;

-- Months that have raffle entries (for the draw's month picker).
create or replace function public.admin_referral_raffle_periods()
returns table (period text, entries int)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_giveaway_admin() then raise exception 'admin only'; end if;
  return query
    select e.period, count(*)::int from referral_raffle_entries e group by e.period order by e.period desc;
end $$;
revoke all on function public.admin_referral_raffle_periods() from public, anon;
grant execute on function public.admin_referral_raffle_periods() to authenticated;
