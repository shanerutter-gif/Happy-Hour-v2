-- Venue plans: Claim (free) / Spotd Pro / Spotd Managed (2026-12-24)
--
-- venues.plan_tier      the ONE answer to "what plan is this venue on".
-- venues.is_featured    generated from plan_tier, so badge + featured position
--                       can never disagree with the plan. Not writable.
-- venue_subscriptions   one row per subscription (Stripe or manual). RLS is on
--                       with no policies: only the service role reads or writes.
--                       A trigger rolls the rows up into venues.plan_tier.
--
-- Set a plan by hand (portfolio deals, comps, tests), from the SQL editor:
--   insert into venue_subscriptions (venue_id, tier, source) values ('<venue uuid>', 'managed', 'manual');
-- End it:   update venue_subscriptions set status = 'canceled' where id = '<row uuid>';
-- Quick test flag without a subscription row:
--   update venues set plan_tier = 'pro' where id = '<venue uuid>';
-- Attach a payment that arrived without a venue (venue_id is null):
--   update venue_subscriptions set venue_id = '<venue uuid>' where id = '<row uuid>';
--
-- venues.subscription_tier is legacy: it now only marks founding partners.

-- 1. Plan on the venue ------------------------------------------------------
alter table public.venues add column if not exists plan_tier text not null default 'free';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'venues_plan_tier_check') then
    alter table public.venues add constraint venues_plan_tier_check check (plan_tier in ('free', 'pro', 'managed'));
  end if;
end $$;
alter table public.venues add column if not exists is_featured boolean
  generated always as (plan_tier in ('pro', 'managed')) stored;
comment on column public.venues.plan_tier is 'free | pro | managed. Written by the venue_subscriptions trigger or by hand; owners cannot change it.';
comment on column public.venues.is_featured is 'Generated from plan_tier: true for pro and managed.';
comment on column public.venues.subscription_tier is 'Legacy. Only marks founding partners; read plan_tier for the plan.';

-- 2. Subscriptions ----------------------------------------------------------
create table if not exists public.venue_subscriptions (
  id                         uuid primary key default gen_random_uuid(),
  venue_id                   uuid references public.venues(id) on delete set null,
  tier                       text not null check (tier in ('pro', 'managed')),
  status                     text not null default 'active' check (status in
                               ('active', 'trialing', 'past_due', 'unpaid', 'paused', 'incomplete', 'incomplete_expired', 'canceled')),
  source                     text not null default 'stripe' check (source in ('stripe', 'manual')),
  stripe_customer_id         text,
  stripe_subscription_id     text unique,
  stripe_checkout_session_id text,
  customer_email             text,
  current_period_end         timestamptz,
  cancel_at_period_end       boolean not null default false,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now()
);
alter table public.venue_subscriptions enable row level security;
revoke all on table public.venue_subscriptions from anon, authenticated;
grant all on table public.venue_subscriptions to service_role;
create index if not exists idx_venue_subscriptions_venue on public.venue_subscriptions (venue_id);
comment on table public.venue_subscriptions is 'One row per venue subscription. Service role only (RLS on, no policies). venue_id null = paid but not yet matched to a venue.';

-- 3. Roll subscriptions up into the venue -----------------------------------
-- Access holds through past_due (Stripe is still retrying the card) and ends
-- on unpaid / canceled / paused. The highest live tier wins, so cancelling an
-- old Pro after moving to Managed changes nothing. Founding partners never
-- fall below pro. Stripe ids stay on this table: venues is publicly readable.
create or replace function public._sync_venue_plan(p_venue uuid)
returns void language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare s public.venue_subscriptions;
begin
  if p_venue is null then return; end if;
  select * into s from public.venue_subscriptions
   where venue_id = p_venue
   order by (status in ('active', 'trialing', 'past_due')) desc, (tier = 'managed') desc, created_at desc
   limit 1;
  update public.venues v set
    plan_tier = case
      when s.id is not null and s.status in ('active', 'trialing', 'past_due') then s.tier
      when v.subscription_tier = 'founding' then 'pro'
      else 'free' end,
    subscription_status = coalesce(s.status, 'inactive'),
    subscription_current_period_end = s.current_period_end
  where v.id = p_venue;
end $$;
revoke all on function public._sync_venue_plan(uuid) from public, anon, authenticated;
grant execute on function public._sync_venue_plan(uuid) to service_role;

create or replace function public._venue_subscriptions_sync()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if tg_op <> 'DELETE' then perform public._sync_venue_plan(new.venue_id); end if;
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.venue_id is distinct from new.venue_id) then
    perform public._sync_venue_plan(old.venue_id);
  end if;
  return null;
end $$;
revoke all on function public._venue_subscriptions_sync() from public, anon, authenticated;

create or replace trigger trg_venue_subscriptions_updated_at before update on public.venue_subscriptions
  for each row execute function public.set_updated_at();
create or replace trigger trg_venue_subscriptions_sync after insert or update or delete on public.venue_subscriptions
  for each row execute function public._venue_subscriptions_sync();

-- 4. Owners can't change their own plan --------------------------------------
-- The owner UPDATE policies on venues cover every column, so a signed-in owner
-- could set their own tier through the REST API. Any API caller who isn't the
-- admin or the service role keeps the old values. The SQL editor is unaffected.
create or replace function public._guard_venue_plan()
returns trigger language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if coalesce(auth.role(), '') not in ('anon', 'authenticated') or public.is_giveaway_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.plan_tier := 'free';
    new.subscription_tier := 'free';
    new.subscription_status := 'inactive';
    new.stripe_customer_id := null;
    new.stripe_subscription_id := null;
    new.subscription_current_period_end := null;
    new.founding_partner_since := null;
    new.featured := false;
    new.is_hero := false;
  else
    new.plan_tier := old.plan_tier;
    new.subscription_tier := old.subscription_tier;
    new.subscription_status := old.subscription_status;
    new.stripe_customer_id := old.stripe_customer_id;
    new.stripe_subscription_id := old.stripe_subscription_id;
    new.subscription_current_period_end := old.subscription_current_period_end;
    new.founding_partner_since := old.founding_partner_since;
    new.featured := old.featured;
    new.is_hero := old.is_hero;
  end if;
  return new;
end $$;
revoke all on function public._guard_venue_plan() from public, anon, authenticated;
create or replace trigger trg_guard_venue_plan before insert or update on public.venues
  for each row execute function public._guard_venue_plan();

-- 5. A claim always starts pending -------------------------------------------
-- The insert policy accepted any status, so a claim could be filed as already
-- approved. An approved claim opens billing and full analytics, so close it.
alter policy "Anyone can insert claims" on public.venue_claims
  with check (coalesce(status, 'pending') = 'pending');

-- 6. Existing founding partner keeps the Pro it was promised ------------------
update public.venues set plan_tier = 'pro' where subscription_tier = 'founding' and plan_tier = 'free';

create or replace view public.active_pro_venues as
  select id, name, neighborhood, city_slug, subscription_tier
    from public.venues where active = true and plan_tier in ('pro', 'managed');
