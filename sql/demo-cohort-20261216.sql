-- Item 20: demo account + demo cohort scoping (Dec 16, 2026).
--
-- One mechanism: public.demo_users lists the demo account (demo@spotd.biz)
-- and the cohort (@demo.spotd.biz). Every social table gets a RESTRICTIVE
-- select policy: rows written by a demo user are visible only to demo
-- viewers. Real users (and admins signed in with their own JWT) never see
-- demo people, posts, check-ins, reviews, follows, likes, comments,
-- referrals or badges. The demo account sees real content plus the cohort's.
-- Service-role reads bypass RLS; the edge code that reads social rows with
-- the service key filters demo ids itself (api/_lib/demo.js).
--
-- Analytics: demo users are added to _ae_team_user_ids(), so their sessions
-- are excluded from the Site Traffic headline exactly like team/QA.

create table if not exists public.demo_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.demo_users enable row level security;
-- No policies: clients never read the table directly. The helpers below are
-- SECURITY DEFINER and only return ids / a boolean.

insert into public.demo_users (user_id)
select id from auth.users
where lower(email) = 'demo@spotd.biz' or lower(email) like '%@demo.spotd.biz'
on conflict do nothing;

create or replace function public._demo_ids()
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(user_id), '{}') from public.demo_users
$$;

create or replace function public._viewer_is_demo()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.demo_users where user_id = auth.uid())
$$;

grant execute on function public._demo_ids() to anon, authenticated, service_role;
grant execute on function public._viewer_is_demo() to anon, authenticated, service_role;

-- Restrictive select policies. (select ...) makes each helper an initplan,
-- evaluated once per statement rather than per row.
do $$
declare
  r record;
begin
  for r in select * from (values
    ('profiles',               'id'),
    ('check_ins',              'user_id'),
    ('checkin_photos',         'user_id'),
    ('activity_feed',          'user_id'),
    ('reviews',                'user_id'),
    ('social_likes',           'user_id'),
    ('social_comments',        'user_id'),
    ('post_saves',             'user_id'),
    ('favorites',              'user_id'),
    ('user_lists',             'user_id'),
    ('list_saves',             'user_id'),
    ('venue_follows',          'user_id'),
    ('neighborhood_follows',   'user_id'),
    ('going_intents',          'user_id'),
    ('user_badges',            'user_id'),
    ('referral_codes',         'user_id'),
    ('referral_shares',        'user_id'),
    ('referral_raffle_entries','user_id'),
    ('savings_credits',        'user_id'),
    ('notifications',          'actor_id')
  ) as t(tbl, col)
  loop
    if to_regclass('public.' || r.tbl) is null then continue; end if;
    if exists (select 1 from pg_policies where schemaname = 'public' and tablename = r.tbl and policyname = 'Demo cohort scope') then continue; end if;
    execute format(
      'create policy "Demo cohort scope" on public.%I as restrictive for select to public
         using (%I is null or not (%I = any (coalesce((select public._demo_ids()), ''{}''::uuid[]))) or (select public._viewer_is_demo()))',
      r.tbl, r.col, r.col);
  end loop;
end $$;

-- Two-sided tables: hide the row if either side is a demo user.
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'user_follows' and policyname = 'Demo cohort scope') then
    create policy "Demo cohort scope" on public.user_follows as restrictive for select to public
      using ((not (follower_id = any (coalesce((select public._demo_ids()), '{}'::uuid[])))
              and not (following_id = any (coalesce((select public._demo_ids()), '{}'::uuid[]))))
             or (select public._viewer_is_demo()));
  end if;
end $$;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'post_tags' and policyname = 'Demo cohort scope') then
    create policy "Demo cohort scope" on public.post_tags as restrictive for select to public
      using ((not (tagged_by = any (coalesce((select public._demo_ids()), '{}'::uuid[])))
              and not (tagged_user_id = any (coalesce((select public._demo_ids()), '{}'::uuid[]))))
             or (select public._viewer_is_demo()));
  end if;
end $$;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'referrals' and policyname = 'Demo cohort scope') then
    create policy "Demo cohort scope" on public.referrals as restrictive for select to public
      using ((not (referrer_id = any (coalesce((select public._demo_ids()), '{}'::uuid[])))
              and not (referee_id = any (coalesce((select public._demo_ids()), '{}'::uuid[]))))
             or (select public._viewer_is_demo()));
  end if;
end $$;

-- profile_list is SECURITY DEFINER (bypasses RLS): apply the same rule.
create or replace function public.profile_list(p_user uuid, p_kind text, p_limit integer default 200)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $function$
declare
  v_viewer uuid := auth.uid();
  v_public boolean;
  v_lim int := least(greatest(coalesce(p_limit, 200), 1), 500);
  v_items jsonb;
  v_demo uuid[] := public._demo_ids();
  v_viewer_demo boolean := public._viewer_is_demo();
begin
  if p_kind not in ('followers', 'following', 'checkins') then
    raise exception 'invalid kind %', p_kind using errcode = '22023';
  end if;

  if p_user = any (v_demo) and not v_viewer_demo then
    return jsonb_build_object('private', false, 'items', '[]'::jsonb);
  end if;

  select coalesce(is_public, true) into v_public from profiles where id = p_user;
  if not found then
    return jsonb_build_object('private', false, 'items', '[]'::jsonb);
  end if;

  if not v_public and (v_viewer is null or v_viewer <> p_user) and not coalesce(is_giveaway_admin(), false) then
    return jsonb_build_object('private', true);
  end if;

  if p_kind = 'checkins' then
    select coalesce(jsonb_agg(row_to_json(t) order by t.created_at desc), '[]'::jsonb) into v_items from (
      select c.venue_id, v.name as venue_name, v.neighborhood, c.city_slug, c.date, c.created_at
      from check_ins c left join venues v on v.id = c.venue_id
      where c.user_id = p_user
      order by c.created_at desc
      limit v_lim
    ) t;
  else
    select coalesce(jsonb_agg(row_to_json(t) order by t.followed_at desc), '[]'::jsonb) into v_items from (
      select p.id, p.display_name, p.username, p.avatar_emoji, p.avatar_url,
             f.created_at as followed_at,
             (v_viewer is not null and exists (
               select 1 from user_follows mf where mf.follower_id = v_viewer and mf.following_id = p.id
             )) as viewer_follows
      from user_follows f
      join profiles p on p.id = case when p_kind = 'followers' then f.follower_id else f.following_id end
      where ((p_kind = 'followers' and f.following_id = p_user)
          or (p_kind = 'following' and f.follower_id = p_user))
        and (v_viewer_demo or not (p.id = any (v_demo)))
      order by f.created_at desc
      limit v_lim
    ) t;
  end if;

  return jsonb_build_object('private', false, 'items', v_items);
end;
$function$;

-- Analytics: demo users count as team/QA (excluded from Site Traffic
-- headline numbers, tagged in the "team" view).
create or replace function public._ae_team_user_ids()
returns table(user_id uuid) language sql stable security definer set search_path to 'public', 'pg_temp' as $function$
  select a.id
  from auth.users a
  where a.email ilike 'spotd-qa-%'
     or a.email ~* '@example\.(com|org|net)$'
     or (a.email like '%+%@%'
         and exists (select 1 from auth.users b
                     where lower(b.email) = lower(regexp_replace(a.email, '\+[^@]*@', '@'))))
  union
  select d.user_id from public.demo_users d;
$function$;

-- Keep the demo cohort out of the email crons (fake addresses): no digests,
-- and the re-engagement stamps mark them as already sent.
update public.profiles
set digest_enabled = false,
    reengaged_7d_at = coalesce(reengaged_7d_at, now()),
    reengaged_30d_at = coalesce(reengaged_30d_at, now())
where id in (select user_id from public.demo_users);
