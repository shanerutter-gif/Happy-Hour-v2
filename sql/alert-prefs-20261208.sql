-- Alert preferences (Phase 6 onboarding, 2026-12-08).
-- The alert-preference sheet promises what each push type is and how often it
-- comes; these two switches make those promises enforceable server-side.
--   alert_prefs = {"daily": bool, "social": bool}   (missing key = on)
--   daily  → Spotd's broadcast campaigns (the daily "Happy hour is starting"
--            push): api/push-runner.js drops users with daily=false.
--   social → follow / like / comment / tag pushes: send_push_to_user() below
--            returns early for social=false (in-app notifications rows still
--            land; only the push is skipped). The admin venue-request push
--            (tag 'venue-request') is not a user alert and is exempt.
-- Additive + backwards compatible: default '{}' = everything on, as before.

alter table public.profiles
  add column if not exists alert_prefs jsonb not null default '{}'::jsonb;

CREATE OR REPLACE FUNCTION public.send_push_to_user(p_user_id uuid, p_title text, p_body text, p_url text DEFAULT '/'::text, p_tag text DEFAULT 'spotd'::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_key text;
BEGIN
  IF p_user_id IS NULL THEN RETURN; END IF;

  -- Respect the user's alert preference for social pushes (Phase 6).
  IF coalesce(p_tag, '') <> 'venue-request' AND EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = p_user_id AND (alert_prefs ->> 'social') = 'false'
  ) THEN
    RETURN;
  END IF;

  -- Pull the API key from Vault. Missing key = no-op.
  BEGIN
    SELECT decrypted_secret INTO v_key
    FROM vault.decrypted_secrets
    WHERE name = 'push_api_key' LIMIT 1;
  EXCEPTION WHEN OTHERS THEN
    RETURN;
  END;
  IF v_key IS NULL OR v_key = '' THEN RETURN; END IF;

  -- Async fire-and-forget POST. Errors are swallowed so we never break
  -- the calling transaction (notifications + likes/comments still land).
  -- MUST be www: the apex 308-redirect strips the Authorization header.
  BEGIN
    PERFORM net.http_post(
      url     := 'https://www.spotd.biz/api/send-push',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || v_key
      ),
      body    := jsonb_build_object(
        'user_ids', jsonb_build_array(p_user_id),
        'title',    p_title,
        'body',     p_body,
        'url',      p_url,
        'tag',      p_tag,
        'inapp',    false
      )
    );
  EXCEPTION WHEN OTHERS THEN
    RETURN;
  END;
END;
$function$;
