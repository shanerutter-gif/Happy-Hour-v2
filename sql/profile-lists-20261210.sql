-- Item 8 (2026-12-10): profile stats open real lists, privacy respected.
--
-- Privacy model that exists today: profiles.is_public (default true). When a
-- user turns it off in Settings ("Only you can see your activity") their
-- activity is owner-only. There is NO follow-request / approved-follower
-- model, so "private" = visible to the owner (and admins) only.
--
-- profile_list(p_user, p_kind) is the ONLY path the app uses to read these
-- lists. It decides visibility server-side BEFORE reading any rows: an
-- unauthorized viewer of a private profile gets {"private": true} and no
-- list contents. kinds: followers | following | checkins.
--
-- NOTE: the raw tables (user_follows, check_ins) still have "Anyone can view"
-- RLS policies, so a hand-written direct PostgREST read can still see them.
-- Tightening those policies is a follow-up (counts, the map, "who's here"
-- and the feed read them today).

create or replace function public.profile_list(p_user uuid, p_kind text, p_limit int default 200)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_viewer uuid := auth.uid();
  v_public boolean;
  v_lim int := least(greatest(coalesce(p_limit, 200), 1), 500);
  v_items jsonb;
begin
  if p_kind not in ('followers', 'following', 'checkins') then
    raise exception 'invalid kind %', p_kind using errcode = '22023';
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
      where (p_kind = 'followers' and f.following_id = p_user)
         or (p_kind = 'following' and f.follower_id = p_user)
      order by f.created_at desc
      limit v_lim
    ) t;
  end if;

  return jsonb_build_object('private', false, 'items', v_items);
end;
$$;

revoke all on function public.profile_list(uuid, text, int) from public;
grant execute on function public.profile_list(uuid, text, int) to anon, authenticated;
