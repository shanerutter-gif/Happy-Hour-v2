-- Sitewide email capture (2026-12-28). Repairs the half-built
-- public.newsletter_subscribers: it had 0 rows, kept only one row per email
-- with no context, and let anyone with the public key insert anything.
--
-- Now: one row per email + thing watched (signup_key), with the venue,
-- neighborhood and city it came from. Written only by /api/email-signup with
-- the service key; admins can read; nobody else can do anything.

begin;

alter table public.newsletter_subscribers
  add column if not exists signup_key        text,         -- 'venue:<uuid>' | 'hood:<city>/<slug>' | 'city:<slug>'
  add column if not exists source_type       text,         -- kind of page
  add column if not exists placement         text,         -- which of the three placements
  add column if not exists venue_id          uuid references public.venues(id) on delete set null,
  add column if not exists venue_name        text,
  add column if not exists neighborhood      text,
  add column if not exists neighborhood_slug text,
  add column if not exists city_slug         text,
  add column if not exists topics            text[] not null default '{friday_drop}',
  add column if not exists loops_status      text not null default 'pending',
  add column if not exists loops_error       text,
  add column if not exists loops_synced_at   timestamptz,
  add column if not exists ip_hash           text,
  add column if not exists updated_at        timestamptz not null default now();

update public.newsletter_subscribers set signup_key = 'city:san-diego', city_slug = 'san-diego', source_type = 'other' where signup_key is null;
alter table public.newsletter_subscribers
  alter column signup_key set not null,
  alter column city_slug  set not null,
  alter column source_type set not null,
  alter column status     set not null;

alter table public.newsletter_subscribers
  add constraint newsletter_subscribers_source_type_check  check (source_type in ('venue','neighborhood','city','other')),
  add constraint newsletter_subscribers_placement_check    check (placement in ('inline','sticky','exit')),
  add constraint newsletter_subscribers_status_check       check (status in ('active','unsubscribed','test')),
  add constraint newsletter_subscribers_topics_check       check (topics <@ '{friday_drop,venue_alerts}'::text[]),
  add constraint newsletter_subscribers_loops_status_check check (loops_status in ('pending','synced','held','failed','skipped'));

alter table public.newsletter_subscribers drop constraint if exists newsletter_subscribers_email_key;
alter table public.newsletter_subscribers add constraint newsletter_subscribers_email_signup_key unique (email, signup_key);
create index if not exists newsletter_subscribers_segment_idx on public.newsletter_subscribers (city_slug, neighborhood_slug) where status = 'active';
create index if not exists newsletter_subscribers_venue_idx   on public.newsletter_subscribers (venue_id) where status = 'active';
create index if not exists newsletter_subscribers_ip_idx      on public.newsletter_subscribers (ip_hash, updated_at);

comment on table  public.newsletter_subscribers is 'Sitewide email capture. One row per email + thing watched. Written only by /api/email-signup (service role); admins read.';
comment on column public.newsletter_subscribers.topics is 'friday_drop = the Friday email for neighborhood_slug (or the city when null). venue_alerts = follows venue_id: tell them when its happy hour changes.';
comment on column public.newsletter_subscribers.source is 'Path of the page they signed up on.';
comment on column public.newsletter_subscribers.loops_status is 'held = stored but not sent to Loops, see loops_error. skipped = QA address.';

-- Access: service role writes, admins read, no one else.
alter table public.newsletter_subscribers enable row level security;
drop policy if exists "Anyone can subscribe" on public.newsletter_subscribers;
drop policy if exists "Admins manage newsletter_subscribers" on public.newsletter_subscribers;
drop policy if exists "Admins read newsletter_subscribers" on public.newsletter_subscribers;
create policy "Admins read newsletter_subscribers" on public.newsletter_subscribers
  for select to authenticated using (public.is_giveaway_admin());
revoke all on public.newsletter_subscribers from anon, authenticated;
grant select on public.newsletter_subscribers to authenticated;

commit;
