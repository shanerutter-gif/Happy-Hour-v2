-- Item 17: savings verification pass + average-savings methodology.
--
-- venue_price_pairs      one row per verified happy-hour saving read from the
--                        venue's OWN website/menu (source URL + fetch time kept).
--                        regular_price/hh_price are null for a "stated" saving
--                        ("$2 off drafts") where the site lists the difference
--                        but not the absolute prices.
-- venue_price_checks     one row per venue the pass attempted: outcome + the
--                        happy-hour window/days text the site shows.
-- savings_city_averages  city × category average saving from the verified set
--                        (the labelled-estimate fallback). 'drink' = per-drink
--                        average across cocktail/beer/wine.
-- venues.savings_profile denormalised per-venue summary the app reads:
--   {v:1, per:{cocktail,beer,wine,food}, per_drink,          exact pairs
--    per_est:{...}, per_drink_est,                            percentage offers
--                                                             applied to the
--                                                             venue's own menu
--                                                             prices (estimate)
--    food_discount, pairs, source_url, checked_at}
-- All three tables: public read (it's the venues' own published prices and an
-- aggregate), no client writes (service role only).

create table if not exists public.venue_price_pairs (
  id                 uuid primary key default gen_random_uuid(),
  venue_id           uuid not null references public.venues(id) on delete cascade,
  city_slug          text not null,
  category           text not null check (category in ('cocktail','beer','wine','food')),
  item               text,
  regular_price      numeric(6,2) check (regular_price is null or regular_price > 0),
  hh_price           numeric(6,2) check (hh_price is null or hh_price >= 0),
  saving             numeric(6,2) not null check (saving > 0 and saving <= 40),
  kind               text not null check (kind in ('explicit','same_item','off_menu','pct_menu','stated_off')),
  source_url         text not null,
  regular_source_url text,
  fetched_at         timestamptz not null,
  snippet            text,
  created_at         timestamptz not null default now(),
  check (regular_price is null or hh_price is null or hh_price < regular_price)
);
create index if not exists venue_price_pairs_venue on public.venue_price_pairs (venue_id);
create index if not exists venue_price_pairs_city on public.venue_price_pairs (city_slug, category);

create table if not exists public.venue_price_checks (
  venue_id      uuid primary key references public.venues(id) on delete cascade,
  city_slug     text not null,
  status        text not null check (status in ('verified','menu_estimate','hh_no_prices','no_hh_found','no_own_site','unreachable')),
  pairs         int not null default 0,
  hh_text       text,
  hh_source_url text,
  site_url      text,
  checked_at    timestamptz not null default now()
);
create index if not exists venue_price_checks_city on public.venue_price_checks (city_slug, status);

create table if not exists public.savings_city_averages (
  city_slug   text not null,
  category    text not null check (category in ('cocktail','beer','wine','food','drink')),
  avg_saving  numeric(6,2) not null check (avg_saving > 0),
  n_venues    int not null,
  n_pairs     int not null,
  scope       text not null default 'city' check (scope in ('city','all_cities')),
  computed_at timestamptz not null default now(),
  primary key (city_slug, category)
);

alter table public.venues add column if not exists savings_profile jsonb;

alter table public.venue_price_pairs     enable row level security;
alter table public.venue_price_checks    enable row level security;
alter table public.savings_city_averages enable row level security;

drop policy if exists "Anyone reads venue price pairs" on public.venue_price_pairs;
create policy "Anyone reads venue price pairs" on public.venue_price_pairs for select using (true);
drop policy if exists "Anyone reads savings city averages" on public.savings_city_averages;
create policy "Anyone reads savings city averages" on public.savings_city_averages for select using (true);
drop policy if exists "Admins read venue price checks" on public.venue_price_checks;
create policy "Admins read venue price checks" on public.venue_price_checks for select using (public.is_giveaway_admin());

-- Profile counter: the visit basket is now 3 drinks (+1 appetizer where the
-- venue discounts food). Credits keep the amount they were written with.
alter table public.savings_credits add column if not exists tier text check (tier in ('verified','listed','estimate'));
alter table public.savings_credits add column if not exists food numeric(6,2) not null default 0;
alter table public.savings_credits drop constraint if exists savings_credits_per_drink_check;
alter table public.savings_credits add constraint savings_credits_per_drink_check check (per_drink >= 0);

create or replace function public.my_savings()
returns jsonb language sql stable set search_path to 'public' as $function$
  select jsonb_build_object(
    'year',        extract(year from (now() at time zone 'America/Los_Angeles'))::int,
    'year_total',  coalesce(sum(amount) filter (where check_in_date >= date_trunc('year', now() at time zone 'America/Los_Angeles')::date), 0),
    'year_visits', count(*) filter (where check_in_date >= date_trunc('year', now() at time zone 'America/Los_Angeles')::date),
    'all_total',   coalesce(sum(amount), 0),
    'all_visits',  count(*),
    'drinks',      3
  )
  from public.savings_credits
  where user_id = auth.uid();
$function$;
