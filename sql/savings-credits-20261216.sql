-- Item 16 layer 2: estimated savings credits for happy-hour check-ins.
--
-- One row per qualifying check-in. Written ONLY by the edge function
-- /api/savings-credit with the service key, after it has verified that the
-- check-in exists, belongs to the caller, happened during the venue's happy
-- hour, and that the venue's own deal text states a per-drink saving
-- (js/savings.js). Clients can read their own rows and nothing else.
--
-- amount = per_drink × drinks (drinks = 2, the conservative assumption);
-- the app labels every total as an estimate.

create table if not exists public.savings_credits (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  venue_id      uuid not null references public.venues(id) on delete cascade,
  check_in_id   uuid not null unique references public.check_ins(id) on delete cascade,
  check_in_date date not null,
  city_slug     text,
  per_drink     numeric(6,2) not null check (per_drink > 0),
  drinks        integer not null default 2 check (drinks between 1 and 10),
  amount        numeric(8,2) not null check (amount > 0),
  item          text,
  deal_line     text,
  created_at    timestamptz not null default now()
);

create index if not exists idx_savings_credits_user on public.savings_credits (user_id, check_in_date);
create index if not exists idx_savings_credits_venue on public.savings_credits (venue_id, check_in_date);

alter table public.savings_credits enable row level security;

drop policy if exists "Users read own savings credits" on public.savings_credits;
create policy "Users read own savings credits" on public.savings_credits
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "Admins read savings credits" on public.savings_credits;
create policy "Admins read savings credits" on public.savings_credits
  for select to authenticated using (public.is_giveaway_admin());

-- No insert/update/delete policies: only the service role writes.

-- The caller's totals. "This year" is the calendar year of the check-in
-- date (check_ins.date is the user's local date).
create or replace function public.my_savings()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select jsonb_build_object(
    'year',        extract(year from (now() at time zone 'America/Los_Angeles'))::int,
    'year_total',  coalesce(sum(amount) filter (where check_in_date >= date_trunc('year', now() at time zone 'America/Los_Angeles')::date), 0),
    'year_visits', count(*) filter (where check_in_date >= date_trunc('year', now() at time zone 'America/Los_Angeles')::date),
    'all_total',   coalesce(sum(amount), 0),
    'all_visits',  count(*),
    'drinks',      2
  )
  from public.savings_credits
  where user_id = auth.uid();
$$;

revoke all on function public.my_savings() from public, anon;
grant execute on function public.my_savings() to authenticated;
