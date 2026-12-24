/* ═══════════════════════════════════════════════════════
   DB.JS — Supabase client + all data helpers
   !! Replace the two placeholders below before deploying !!
   ═══════════════════════════════════════════════════════ */

const SUPABASE_URL      = 'https://opcskuzbdfrlnyhraysk.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_M97B-GmwsRF6xPVahp_ytw_49nI9igs';

// Storage key — derived from your project ref
const _projectRef  = SUPABASE_URL.match(/\/\/([^.]+)\./)?.[1] || 'project';
const _storageKey  = `sb-${_projectRef}-auth-token`;

const { createClient } = supabase;
const db = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// ── ADMIN ─────────────────────────────────────────────
// Add your admin email(s) here to enable in-app editing
const ADMIN_EMAILS = ['shanerutter@gmail.com'];
function isAdmin() { return currentUser && ADMIN_EMAILS.includes(currentUser.email); }

// ── ANALYTICS ─────────────────────────────────────────
// Single entry point for GA4 events. Safe no-op if gtag isn't loaded
// (e.g. user disabled GA via ?disable_ga=true). Strips known PII keys
// before sending. Snake_case event names; values are scalars only.
// 'ios_app' inside the native iOS shell (Capacitor runtime / spotdNative
// bridge / capacitor:// origin), 'web' everywhere else. Computed per call —
// the native bridge may be injected after this script parses.
function _trackPlatform() {
  try {
    if (window.Capacitor?.isNativePlatform?.()) return 'ios_app';
    if (window.spotdNative) return 'ios_app';
    if (location.protocol === 'capacitor:') return 'ios_app';
  } catch (e) {}
  return 'web';
}
function track(eventName, params) {
  if (!eventName) return;
  const safe = {};
  try {
    if (params && typeof params === 'object') {
      const blocked = new Set(['email','password','token','phone','full_name','display_name']);
      for (const k of Object.keys(params)) {
        if (blocked.has(k)) continue;
        const v = params[k];
        if (v == null) continue;
        // Only allow scalar values; coerce booleans/numbers/strings.
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          safe[k] = v;
        }
      }
    }
    // Auto-tag every event with the running platform (GA4 custom dimension
    // "platform") so native-app vs web traffic is segmentable.
    safe.platform = _trackPlatform();
    if (typeof gtag === 'function') gtag('event', String(eventName).slice(0, 40), safe);
  } catch (e) { /* never let analytics break the app */ }
  // Tee to our own backend so events are captured per-user for the admin
  // User Activity dashboard. Runs even when gtag is unavailable (blocked / not
  // yet loaded), so the backend log is complete.
  try { captureEvent(eventName, safe); } catch (e) { /* analytics must never break the app */ }
}

// ── BACKEND EVENT CAPTURE ─────────────────────────────
// Buffers track() events and flushes them to /api/track-event in small batches.
// Server-side, the signed-in user is derived from _accessToken (sent as the
// bearer) so events are attributed without trusting client-supplied ids; guests
// are captured against an anonymous per-tab session id only. Fire-and-forget:
// every path is swallowed so analytics can never disrupt the UI.
// Innocuous alias of /api/track-event — the literal name matched EasyPrivacy-
// style "track" filter patterns, so content blockers were killing the request.
const _AE_ENDPOINT   = '/api/vibe';
const _AE_FLUSH_MS   = 8000;
const _AE_MAX_BUFFER = 25;
let   _aeBuffer  = [];
let   _aeTimer   = null;
let   _aeSession = null;
let   _aeVisitor = null;

function _aeVisitorId() {
  if (_aeVisitor) return _aeVisitor;
  try {
    // Shared with js/site-analytics.js (key 'spotd_vid') so a visitor's
    // pre-signup journey across the SEO pages + the app is one identity.
    _aeVisitor = localStorage.getItem('spotd_vid');
    if (!_aeVisitor) {
      _aeVisitor = (self.crypto && crypto.randomUUID)
        ? crypto.randomUUID()
        : 'v_' + Date.now() + '_' + Math.random().toString(36).slice(2);
      localStorage.setItem('spotd_vid', _aeVisitor);
    }
  } catch (e) { _aeVisitor = 'v_' + Date.now(); }
  return _aeVisitor;
}

function _aeExistingVisitorId() {
  if (_aeVisitor) return _aeVisitor;
  try { return localStorage.getItem('spotd_vid'); } catch (e) { return null; }
}

function _aeDevice() {
  try {
    const ua = navigator.userAgent || '';
    if (/iPad|Tablet|PlayBook|Silk/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) return 'tablet';
    if (/Mobi|iPhone|iPod|Android.*Mobile|Windows Phone|IEMobile/.test(ua)) return 'mobile';
    return 'desktop';
  } catch (e) { return 'unknown'; }
}

function _aeSessionId() {
  if (_aeSession) return _aeSession;
  try {
    _aeSession = sessionStorage.getItem('spotd_ae_sid');
    if (!_aeSession) {
      _aeSession = (self.crypto && crypto.randomUUID)
        ? crypto.randomUUID()
        : 's_' + Date.now() + '_' + Math.random().toString(36).slice(2);
      sessionStorage.setItem('spotd_ae_sid', _aeSession);
    }
  } catch (e) { _aeSession = 's_' + Date.now(); }
  return _aeSession;
}

function captureEvent(name, props) {
  if (!name) return;
  try {
    _aeBuffer.push({
      n: String(name).slice(0, 60),
      p: (props && typeof props === 'object') ? props : {},
      path: location.pathname,
      t: Date.now(),
    });
    if (_aeBuffer.length >= _AE_MAX_BUFFER) { _aeFlush(); return; }
    if (!_aeTimer) _aeTimer = setTimeout(_aeFlush, _AE_FLUSH_MS);
  } catch (e) { /* swallow */ }
}

// Consent state owned by js/consent.js (window.__spotdConsent). 'unknown' falls
// open so analytics never silently breaks if consent.js is absent.
function _aeConsentState() {
  try { return window.__spotdConsent || localStorage.getItem('spotd_consent') || 'unknown'; }
  catch (e) { return 'unknown'; }
}

// ── Identification (Item 14, step 3) ──
// A signed-in user's events must carry a token the server accepts. Two gaps
// stored them as guest: (1) at launch initAuth restores the stored token even
// when it has EXPIRED and refreshes in the background, and (2) after the app
// sat in the background the refresh timer may not have fired. So a normal
// flush waits (up to AE_AUTH_WAIT_MS) while we know there is a session but
// hold no usable token. Forced flushes (page hidden / torn down) send now;
// the batch then carries auth:'signed_in' + the stored user id as a hint, the
// server stores it unidentified-but-flagged, and the next accepted batch from
// the same user backfills it (api/track-event.js).
const AE_AUTH_WAIT_MS = 15000;
let _aeAuthWaitStart = 0;
function _aeStoredSession() {
  try {
    const s = JSON.parse(localStorage.getItem(_storageKey) || 'null');
    return (s && s.user && (s.access_token || s.refresh_token)) ? s : null;
  } catch (e) { return null; }
}
function _aeTokenExp(t) {
  try {
    const b = t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return +(JSON.parse(atob(b)).exp) || 0;
  } catch (e) { return 0; }
}
function _aeTokenUsable() {
  let t = null;
  try { t = _accessToken; } catch (e) { return false; }
  return !!t && _aeTokenExp(t) > Date.now() / 1000 + 10;
}
function _aeSignedInUserId() {
  try { if (currentUser && currentUser.id) return currentUser.id; } catch (e) {}
  const s = _aeStoredSession();
  return (s && s.user && s.user.id) || null;
}

function _aeFlush(force) {
  force = force === true;
  if (_aeTimer) { clearTimeout(_aeTimer); _aeTimer = null; }
  if (!_aeBuffer.length) return;
  // Internal browsers (?internal=1, see js/consent.js) send nothing.
  if (window.__spotdInternal) { _aeBuffer = []; return; }
  const _signedInUid = _aeSignedInUserId();
  const _tokenOk = _aeTokenUsable();
  if (!force && _signedInUid && !_tokenOk) {
    if (!_aeAuthWaitStart) _aeAuthWaitStart = Date.now();
    if (Date.now() - _aeAuthWaitStart < AE_AUTH_WAIT_MS) {
      _aeTimer = setTimeout(_aeFlush, 1500);
      return;
    }
  }
  _aeAuthWaitStart = 0;
  // Consent gate: hold (capped) while undecided, drop if declined, send if granted.
  // SIGNED-IN EXCEPTION (Oct 2026 fix): for an authenticated user the batch is
  // first-party account telemetry — the same class as last_seen, check-ins and
  // saves, which were never consent-gated. Holding it hostage to the marketing
  // banner silently zeroed ALL per-user activity in the admin Users page for
  // every signup who hadn't answered the banner (the banner defers during
  // onboarding/auth, and a dismissal snoozes it for 7 days, so in practice
  // almost no new signup ever got identified — no identify events at all from
  // Oct 9 2026 until this fix). An explicit 'denied' is still respected for
  // everyone; anonymous batches keep the original gate unchanged.
  const _cs = _aeConsentState();
  if (_cs === 'denied') { _aeBuffer = []; return; }
  if (_cs === 'pending' && !_tokenOk && !_signedInUid) { if (_aeBuffer.length > 60) _aeBuffer = _aeBuffer.slice(-60); return; }
  // If consent.js already counted this page load anonymously (visitor accepted
  // the banner mid-session), drop the held page_view so it isn't double-counted.
  if (window.__spotdAnonPinged) {
    let _dropped = false;
    _aeBuffer = _aeBuffer.filter(e => {
      if (!_dropped && e.n === 'page_view') { _dropped = true; return false; }
      return true;
    });
    try { window.__spotdAnonPinged = false; } catch (e) {}
    if (!_aeBuffer.length) return;
  }
  const batch = _aeBuffer;
  _aeBuffer = [];
  let payload;
  try {
    payload = JSON.stringify({
      session_id: _aeSessionId(),
      // A signed-in batch may be sent before consent (see above), but the
      // persistent visitor id is only CREATED once consent is granted —
      // before that we pass along an existing one and never write storage.
      visitor_id: (_cs === 'granted' || _cs === 'unknown') ? _aeVisitorId() : _aeExistingVisitorId(),
      platform:   _trackPlatform(),
      device:     _aeDevice(),
      surface:    'app',   // the app shell (web PWA + iOS); SEO pages send 'site'
      // Signed-in claim + the stored user id as a MATCH hint only: the server
      // never assigns a user from it, it only lets that user's next accepted
      // batch adopt these rows (Item 14, step 3).
      auth:       _signedInUid ? 'signed_in' : 'guest',
      auth_uid:   _signedInUid || undefined,
      events:     batch,
    });
  } catch (e) { return; }
  const headers = { 'Content-Type': 'application/json' };
  if (_tokenOk) headers['Authorization'] = 'Bearer ' + _accessToken;
  try {
    // keepalive lets the request outlive a page navigation / app backgrounding
    // (so we don't lose the last actions), and still carries the auth header
    // (which navigator.sendBeacon cannot).
    fetch(_AE_ENDPOINT, { method: 'POST', headers, body: payload, keepalive: true }).catch(() => {});
  } catch (e) { /* swallow */ }
}

// Records a page_view for the app shell (the SEO pages do this themselves via
// js/site-analytics.js). One per app load is enough for traffic counts.
function analyticsPageView() {
  let props = { device: _aeDevice() };
  try { if (document.referrer) props.referrer = document.referrer.slice(0, 300); } catch (e) {}
  try {
    const p = new URLSearchParams(location.search);
    ['utm_source','utm_medium','utm_campaign','utm_term','utm_content'].forEach(k => {
      const v = p.get(k); if (v) props[k] = String(v).slice(0, 80);
    });
  } catch (e) {}
  captureEvent('page_view', props);
  // Tell consent.js the tracker is alive and captured the landing view — it
  // skips its blocked-tracker anonymous fallback ping when this flag is set.
  try { window.__spotdPV = true; } catch (e) {}
}

// Fired once per session right after the user authenticates. The server uses
// the (now-known) user_id + the shared visitor_id to backfill this visitor's
// earlier ANONYMOUS events onto their account — stitching the full journey
// from "landed on a venue page from Google" through signup.
function analyticsIdentify() {
  try {
    if (!currentUser?.id) return;
    const key = 'spotd_ae_identified_' + currentUser.id;
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
    captureEvent('identify', {});
    _aeFlush(); // send promptly so the backfill runs
  } catch (e) {}
}

// Flush the buffer when the app is hidden or being torn down so trailing
// actions (e.g. tapping a blog link that navigates away) aren't lost.
// These are forced: the page may not come back, so never wait for auth here.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') _aeFlush(true); });
window.addEventListener('pagehide', () => _aeFlush(true));
// Flush held events (or drop them) the moment the visitor makes a consent choice.
document.addEventListener('spotd:consent', () => {
  const cs = _aeConsentState();
  if (cs === 'granted') _aeFlush();
  else if (cs === 'denied') _aeBuffer = [];
});

// One page_view per app load (counts the app shell in site-wide traffic).
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', analyticsPageView);
else analyticsPageView();

// ── AUTH STATE ─────────────────────────────────────────
let currentUser   = null;
let userFavorites = new Set();
let _accessToken  = null;

// initAuth — called explicitly from the END of app.js so that
// onAuthChange is guaranteed to be defined before it fires.
let _refreshTimer = null;

async function _refreshAndPersist(refreshToken) {
  const { data, error } = await db.auth.refreshSession({
    refresh_token: refreshToken,
  });
  if (error || !data?.session) return null;
  const s = data.session;
  currentUser  = s.user;
  _accessToken = s.access_token;
  localStorage.setItem(_storageKey, JSON.stringify({
    access_token:  s.access_token,
    refresh_token: s.refresh_token,
    expires_at:    s.expires_at,
    expires_in:    s.expires_in,
    token_type:    'bearer',
    user:          s.user,
  }));
  await db.auth.setSession({
    access_token:  s.access_token,
    refresh_token: s.refresh_token,
  });
  _scheduleTokenRefresh(s.expires_in);
  // Ping last_seen now that we have a fresh token. The initAuth call fires
  // synchronously before this background refresh resolves (when the stored
  // token was already expired), so without this, returning users whose token
  // had lapsed never recorded a last_seen — the main reason the admin column
  // showed "Never" for clearly-active users. Throttled to 1/hour internally.
  _updateLastSeen();
  analyticsIdentify();
  return s;
}

function _scheduleTokenRefresh(expiresInSec) {
  if (_refreshTimer) clearTimeout(_refreshTimer);
  if (!expiresInSec || expiresInSec < 30) return;
  // Refresh 2 minutes before expiry (or at half-life if < 5 min)
  const refreshIn = Math.max((expiresInSec - 120), expiresInSec / 2) * 1000;
  _refreshTimer = setTimeout(async () => {
    try {
      const raw = localStorage.getItem(_storageKey);
      if (!raw) return;
      const stored = JSON.parse(raw);
      if (!stored?.refresh_token) return;
      const s = await _refreshAndPersist(stored.refresh_token);
      if (!s) {
        // Refresh failed — sign out cleanly
        localStorage.removeItem(_storageKey);
        currentUser = null; _accessToken = null; userFavorites = new Set();
        if (typeof onAuthChange === 'function') onAuthChange(null);
      }
    } catch(e) { console.warn('[tokenRefresh] error', e); }
  }, refreshIn);
}

async function initAuth() {
  try {
    let raw = localStorage.getItem(_storageKey);
    let stored = null;
    try { stored = raw ? JSON.parse(raw) : null; } catch (e) { stored = null; }

    if (!stored?.user) {
      // The app keeps its own session copy (read above), but the auth
      // library can hold a session the app never copied — e.g. a PKCE OAuth
      // return the library exchanged by itself, or a callback that was
      // interrupted before persisting. Adopt the library session instead of
      // presenting as logged out: copy it into the app's storage, then fall
      // through to the normal restore path below.
      try {
        const { data } = await db.auth.getSession();
        const s = data?.session;
        if (s?.user && s.access_token) {
          localStorage.setItem(_storageKey, JSON.stringify({
            access_token:  s.access_token,
            refresh_token: s.refresh_token,
            expires_at:    s.expires_at,
            expires_in:    s.expires_in,
            token_type:    s.token_type || 'bearer',
            user:          s.user,
          }));
          raw = localStorage.getItem(_storageKey);
          stored = raw ? JSON.parse(raw) : null;
        }
      } catch (e) {}
      if (!stored?.user) return;
    }

    const now = Math.floor(Date.now() / 1000);

    // Immediately restore user so the UI doesn't flash the home page
    currentUser  = stored.user;
    _accessToken = stored.access_token;

    if (stored.expires_at > now) {
      // Token still valid — restore session
      await db.auth.setSession({
        access_token:  stored.access_token,
        refresh_token: stored.refresh_token || '',
      });
      _scheduleTokenRefresh(stored.expires_at - now);
    } else if (stored.refresh_token) {
      // Token expired — enter city immediately, refresh in background
      _refreshAndPersist(stored.refresh_token).then(s => {
        if (!s) {
          localStorage.removeItem(_storageKey);
          currentUser = null; _accessToken = null; userFavorites = new Set();
          if (typeof onAuthChange === 'function') onAuthChange(null);
        }
      }).catch(() => {});
    } else {
      // No refresh token — clear and bail
      localStorage.removeItem(_storageKey);
      currentUser = null; _accessToken = null;
      return;
    }

    // Load favorites in background — don't block city entry
    loadFavorites().catch(() => {});
    if (typeof onAuthChange === 'function') onAuthChange(currentUser);

    // Fire-and-forget: record this authenticated session start (force past the
    // hourly throttle so every launch is logged, not just one per hour).
    _updateLastSeen(true);
    analyticsIdentify();
  } catch(e) {
    console.warn('[initAuth] error', e);
    // If we had a user but hit an error, still try to enter
    if (currentUser && typeof onAuthChange === 'function') onAuthChange(currentUser);
  }
}

// Update last_seen on profiles table (fire-and-forget). Throttled to once per
// hour for incidental pings (token refresh, foregrounding), but pass force=true
// on a genuine authenticated session start so every session is recorded even if
// the user was last seen <1h ago.
function _updateLastSeen(force) {
  if (!currentUser?.id || !_accessToken) return;
  const key = `last_seen_ping_${currentUser.id}`;
  const lastPing = parseInt(localStorage.getItem(key) || '0', 10);
  if (!force && Date.now() - lastPing < 3600000) return; // throttle: once per hour
  localStorage.setItem(key, String(Date.now()));
  fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${currentUser.id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'apikey': SUPABASE_ANON_KEY,
      'Authorization': `Bearer ${_accessToken}`,
      'Prefer': 'return=minimal',
    },
    body: JSON.stringify({ last_seen: new Date().toISOString() }),
  }).catch(() => {});
}

// Re-validate session when app returns from background (iOS/Android)
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible') return;
  if (!currentUser) return;
  try {
    const raw = localStorage.getItem(_storageKey);
    if (!raw) return;
    const stored = JSON.parse(raw);
    const now = Math.floor(Date.now() / 1000);
    // If token expired or will expire within 60s, refresh now
    if (stored.expires_at && stored.expires_at - now < 60 && stored.refresh_token) {
      const s = await _refreshAndPersist(stored.refresh_token);
      if (!s) {
        localStorage.removeItem(_storageKey);
        currentUser = null; _accessToken = null; userFavorites = new Set();
        if (typeof onAuthChange === 'function') onAuthChange(null);
        return;
      }
    }
    // Record the visit every time the app comes to the foreground (the iOS
    // WKWebView stays alive across backgrounding, so initAuth only runs once
    // per launch — without this a daily returning user pings last_seen at most
    // once). Throttled to 1/hour internally; only fires with a valid token.
    _updateLastSeen();
  } catch(e) { console.warn('[visibilitychange] refresh error', e); }
});

function getSession() {
  return _accessToken ? { user: currentUser, access_token: _accessToken } : null;
}

// ── LOOPS ONBOARDING (fire-and-forget) ────────────────
// Gathers the onboarding context (city, vibes, platform, attribution) that the
// user picked in the onboarding flow so we can write it onto the Loops contact
// at signup. All sources are optional/best-effort — never let this throw.
function _loopsSignupContext() {
  // Picks stashed by onboarding (js/onboarding.js _obStashPicks). This is the
  // only source that survives the OAuth full-page redirect: on the return
  // load obState is back at its defaults (citySlug 'san-diego', no vibes),
  // and the old precedence read obState FIRST — so every Google/Apple signup
  // was written to Loops as San Diego with no vibes, whatever the user
  // picked. Precedence now mirrors _persistSignupCity: stored pick first.
  let picks = {};
  try { picks = JSON.parse(sessionStorage.getItem('spotd-ob-picks') || '{}') || {}; } catch (e) {}

  let citySlug = 'san-diego';
  try {
    citySlug = localStorage.getItem('spotd-last-city')
      || picks.citySlug
      || (typeof obState !== 'undefined' && obState.citySlug)
      || 'san-diego';
  } catch (e) {}

  let cityName = '';
  try {
    cityName = (typeof OB_CITY_CONFIG !== 'undefined' && OB_CITY_CONFIG[citySlug] && OB_CITY_CONFIG[citySlug].name)
      || citySlug.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  } catch (e) {}

  let vibes = '';
  try {
    if (typeof obState !== 'undefined' && obState.selectedVibes && obState.selectedVibes.size) vibes = [...obState.selectedVibes].join(',');
    else if (Array.isArray(picks.vibes) && picks.vibes.length) vibes = picks.vibes.join(',');
  } catch (e) {}

  let neighborhood = '';
  try {
    neighborhood = (typeof obState !== 'undefined' && obState.selectedNeighborhood && obState.selectedNeighborhood.name)
      || picks.neighborhood || '';
  } catch (e) {}

  let platform = 'web';
  try {
    if (window.spotdNative || /iPad|iPhone|iPod/.test(navigator.userAgent)) platform = 'ios';
  } catch (e) {}

  let sourceDetail = '';
  try {
    sourceDetail = localStorage.getItem('spotd_pending_attribution')
      || sessionStorage.getItem('spotd_pending_attribution')
      || (typeof obState !== 'undefined' && obState.selectedAttribution)
      || '';
  } catch (e) {}

  // Marketing UTMs captured at landing (first-touch, best-effort).
  let utm = {};
  try { utm = _readPendingUtm(); } catch (e) {}

  return { city_slug: citySlug, cityName, vibes, neighborhood, platform, sourceDetail, ...utm };
}

function triggerLoopsOnboarding(email, firstName, userId, source) {
  const ctx = _loopsSignupContext();
  fetch('/api/loops-onboarding', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, firstName, userId, source, ...ctx }),
    // keepalive: this fetch is fire-and-forget and the signup moment is
    // exactly when the page is most likely to navigate (OAuth redirect
    // callback, fast onboarding taps). Without keepalive a navigating page
    // cancels the beacon, the Loops contact is never created, and the
    // welcome email is silently lost forever — no retry exists.
    keepalive: true,
  }).catch(e => console.warn('[Loops] Onboarding trigger failed:', e.message));
}

// Persist the user's chosen city onto their profile so the per-city digest
// crons (weekly-digest / daily-deals) route them correctly. Prefers the
// onboarding selection (localStorage 'spotd-last-city'), falling back to the
// in-memory onboarding state, then the column default. Fire-and-forget; only
// runs once we hold an authenticated session (profile row exists by then).
function _persistSignupCity() {
  if (!currentUser?.id || !_accessToken) return;
  let citySlug;
  try {
    citySlug = localStorage.getItem('spotd-last-city')
      || (typeof obState !== 'undefined' && obState.citySlug)
      || 'san-diego';
  } catch (e) { citySlug = 'san-diego'; }
  fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${currentUser.id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'apikey': SUPABASE_ANON_KEY,
      'Authorization': `Bearer ${_accessToken}`,
      'Prefer': 'return=minimal',
    },
    body: JSON.stringify({ city_slug: citySlug }),
  }).catch(e => console.warn('[profile] city_slug persist failed:', e.message));
}

// ── LOOPS EVENTS (fire-and-forget) ───────────────────
function sendLoopsEvent(eventName, properties) {
  const email = currentUser?.email;
  if (!email) return;
  fetch('/api/loops-event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, eventName, properties }),
  }).catch(e => console.warn(`[Loops] Event "${eventName}" failed:`, e.message));
}

// Update Loops contact properties (fire-and-forget).
function updateLoopsContact(properties) {
  const email = currentUser?.email;
  if (!email) return;
  fetch('/api/loops-update-contact', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, properties }),
  }).catch(e => console.warn('[Loops] Contact update failed:', e.message));
}

// Flip the Loops contact to userGroup:"activated" on the user's first check-in.
// Guarded by a localStorage flag so it only fires once per user/device.
function markLoopsActivated() {
  if (!currentUser?.email) return;
  try {
    if (localStorage.getItem('spotd-loops-activated')) return;
    localStorage.setItem('spotd-loops-activated', '1');
  } catch (e) {}
  updateLoopsContact({ userGroup: 'activated' });
}

// ── AUTH ───────────────────────────────────────────────
async function authSignIn(email, password) {
  try {
    const res = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'signin', email, password })
    });
    const data = await res.json();
    if (data.error_description) return { error: { message: data.error_description } };
    if (data.error)             return { error: { message: data.error } };
    if (!data.access_token)     return { error: { message: 'No token received' } };

    // Persist session
    localStorage.setItem(_storageKey, JSON.stringify({
      access_token:  data.access_token,
      refresh_token: data.refresh_token,
      expires_at:    data.expires_at,
      expires_in:    data.expires_in,
      token_type:    'bearer',
      user:          data.user
    }));

    currentUser  = data.user;
    _accessToken = data.access_token;
    // Inject token into db client so RLS works
    await db.auth.setSession({
      access_token:  data.access_token,
      refresh_token: data.refresh_token || '',
    });
    if (data.expires_in) _scheduleTokenRefresh(data.expires_in);
    await loadFavorites();
    if (typeof onAuthChange === 'function') onAuthChange(currentUser);
    // Genuine session start — stamp last_seen now rather than waiting for a
    // later page load's initAuth (email signup funnels through here too).
    _updateLastSeen(true);
    analyticsIdentify();
    return { data, error: null };
  } catch (e) {
    return { error: { message: e.message } };
  }
}

// ── EMAIL SIGN-IN CODE (onboarding account step) ─────────
// Passwordless: /api/auth otp_send emails a one-time code (creating the
// account on first use); otp_verify trades email + code for a session, which
// is adopted exactly like a password sign-in.
async function authSendEmailCode(email) {
  try {
    const res = await fetch('/api/auth', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'otp_send', email })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { error: { message: data.msg || data.error_description || data.error || 'Could not send the code' } };
    return { error: null };
  } catch (e) { return { error: { message: e.message } }; }
}
async function authVerifyEmailCode(email, code) {
  try {
    const res = await fetch('/api/auth', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'otp_verify', email, code })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) return { error: { message: data.msg || data.error_description || data.error || 'That code didn’t work' } };
    const user = data.user || {};
    // First sign-in on a just-created account = a signup.
    const isNew = user.created_at && (Date.now() - new Date(user.created_at).getTime() < 15 * 60 * 1000);
    if (isNew) {
      _markWelcomePending();
      triggerLoopsOnboarding(email, user.user_metadata?.full_name || '', user.id, 'email-code-signup');
    }
    localStorage.setItem(_storageKey, JSON.stringify({
      access_token:  data.access_token,
      refresh_token: data.refresh_token,
      expires_at:    data.expires_at,
      expires_in:    data.expires_in,
      token_type:    'bearer',
      user
    }));
    currentUser  = user;
    _accessToken = data.access_token;
    await db.auth.setSession({ access_token: data.access_token, refresh_token: data.refresh_token || '' });
    if (data.expires_in) _scheduleTokenRefresh(data.expires_in);
    await loadFavorites();
    if (isNew) {
      _persistSignupCity();
      // Attribution first: it reads the pending ?ref= code to classify the
      // source, and applyPendingReferral clears it.
      try { await applyPendingAttribution(user.id); } catch (e) {}
      try { await applyPendingReferral(user.id); } catch (e) {}
    }
    track(isNew ? 'signup_completed' : 'login_completed', { method: 'email_code' });
    if (typeof onAuthChange === 'function') onAuthChange(currentUser);
    _updateLastSeen(true);
    analyticsIdentify();
    return { data, error: null, isNew };
  } catch (e) { return { error: { message: e.message } }; }
}

// Flag a brand-new account so js/welcome-tour.js shows the post-signup
// walkthrough once the app is ready. Set BEFORE the session starts so the
// city entry it triggers already sees it, and so other post-signup prompts
// queue behind the tour (window.__spotdWelcomeActive).
function _markWelcomePending() {
  try {
    if (localStorage.getItem('spotd-welcome-done')) return;
    localStorage.setItem('spotd-welcome-pending', '1');
  } catch (e) {}
  window.__spotdWelcomeActive = true;
}

async function authSignUp(email, password, displayName) {
  track('signup_started', { method: 'email' });
  try {
    const res = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'signup', email, password, name: displayName })
    });
    const data = await res.json();
    if (data.error_description) { track('signup_failed', { method: 'email' }); return { error: { message: data.error_description } }; }
    if (data.error)             { track('signup_failed', { method: 'email' }); return { error: { message: data.error } }; }
    // Trigger onboarding email sequence (fire-and-forget)
    triggerLoopsOnboarding(email, displayName, data.user?.id, 'email-signup');
    if (data.access_token) {
      _markWelcomePending();
      const res = await authSignIn(email, password);
      // Now that we hold a session, persist the chosen city to the profile.
      _persistSignupCity();
      return res;
    }
    // No session token in the signup response. With email-confirmation OFF
    // (our current setting), Supabase returns an obfuscated user with no tokens
    // when the email is ALREADY registered (anti-enumeration). Returning a
    // success-shaped {error:null} here used to silently drop the user onto the
    // guest city-selector landing with an "Account created!" toast but no
    // session. Instead, try to sign them in with the same credentials (recovers
    // a returning user who hit "sign up" by mistake); if that fails, surface a
    // clear, actionable error.
    const signin = await authSignIn(email, password);
    if (!signin.error) {
      _persistSignupCity();
      return signin;
    }
    track('signup_failed', { method: 'email', reason: 'no_session' });
    return { error: { message: 'This email may already be registered. Try signing in instead.' } };
  } catch (e) {
    track('signup_failed', { method: 'email', reason: 'network' });
    return { error: { message: e.message } };
  }
}

async function authSignOut() {
  localStorage.removeItem(_storageKey);
  currentUser  = null;
  _accessToken = null;
  userFavorites = new Set();
  try { await db.auth.signOut(); } catch(e) {}
  if (typeof onAuthChange === 'function') onAuthChange(null);
}

// ── GOOGLE SSO ────────────────────────────────────────
async function authSignInWithGoogle() {
  try {
    // On native iOS, use skipBrowserRedirect so we can route through ASWebAuthenticationSession
    if (window.spotdNative?.openOAuth) {
      const { data, error } = await db.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: 'spotd://auth-callback',
          skipBrowserRedirect: true,
        }
      });
      if (error) throw error;
      if (data?.url) window.spotdNative.openOAuth(data.url);
      return { data, error: null };
    }
    const { data, error } = await db.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin + '/?auth_callback=1',
      }
    });
    if (error) throw error;
    return { data, error: null };
  } catch(e) {
    return { error: { message: e.message } };
  }
}

// Handle the OAuth redirect callback (called from DOMContentLoaded).
// Two return shapes exist and BOTH must work: the implicit flow returns the
// tokens in the URL hash (#access_token=...), the PKCE flow returns a
// one-time code in the query (?code=...). The auth library is loaded from a
// CDN and its default flow has changed across versions — when the return
// shape switched to ?code=, this handler (hash-only at the time) silently
// ignored every return: the account was created but the session was never
// adopted, so no last_seen, no identify, no per-user activity was recorded
// for OAuth signups (first seen Oct 2026; last identified event Oct 9).
async function handleOAuthCallback() {
  const hash = window.location.hash;
  const search = window.location.search;

  const hashParams = (hash && hash.includes('access_token'))
    ? new URLSearchParams(hash.replace('#', ''))
    : null;
  const authCode = new URLSearchParams(search || '').get('code');

  if (!hashParams && !authCode) return false;

  try {
    let user = null;
    let accessToken = null;
    let refreshToken = null;
    let expiresIn = 3600;
    let expiresAt = 0;

    if (hashParams) {
      // Implicit return: tokens are in the hash.
      accessToken  = hashParams.get('access_token');
      refreshToken = hashParams.get('refresh_token');
      expiresIn    = parseInt(hashParams.get('expires_in') || '3600', 10);
      expiresAt    = Math.floor(Date.now() / 1000) + expiresIn;

      if (!accessToken) return false;

      // Set the session in Supabase client
      const { data, error } = await db.auth.setSession({
        access_token:  accessToken,
        refresh_token: refreshToken || '',
      });

      if (error) throw error;

      user = data?.session?.user || data?.user;
      if (data?.session) {
        accessToken  = data.session.access_token  || accessToken;
        refreshToken = data.session.refresh_token || refreshToken;
        if (data.session.expires_in) expiresIn = data.session.expires_in;
        if (data.session.expires_at) expiresAt = data.session.expires_at;
      }
    } else {
      // PKCE return: a one-time code is in the query. The library may
      // already have exchanged it on load (detectSessionInUrl) — adopt that
      // session if so, and only exchange the code when it hasn't.
      let session = null;
      try {
        const { data } = await db.auth.getSession();
        session = data?.session || null;
      } catch (e) {}
      if (!session) {
        const { data, error } = await db.auth.exchangeCodeForSession(authCode);
        if (error) throw error;
        session = data?.session || null;
      }
      if (!session?.user) return false;

      user         = session.user;
      accessToken  = session.access_token;
      refreshToken = session.refresh_token;
      expiresIn    = session.expires_in || 3600;
      expiresAt    = session.expires_at || (Math.floor(Date.now() / 1000) + expiresIn);
    }

    if (!user) return false;

    // Persist session
    localStorage.setItem(_storageKey, JSON.stringify({
      access_token:  accessToken,
      refresh_token: refreshToken,
      expires_at:    expiresAt,
      expires_in:    expiresIn,
      token_type:    'bearer',
      user:          user,
    }));

    currentUser  = user;
    _accessToken = accessToken;
    _scheduleTokenRefresh(expiresIn);
    await loadFavorites();

    // Persist the chosen city to the profile for per-city digest routing.
    _persistSignupCity();
    // This is a genuine authenticated session start. initAuth cannot cover
    // this load (it runs before the OAuth session exists), so record the
    // visit here — without this, OAuth users who never trigger a later
    // initAuth restore keep a NULL last_seen.
    _updateLastSeen(true);
    analyticsIdentify();

    const _provider = user.app_metadata?.provider || 'oauth';
    const _isNew = !!(user.created_at && (Date.now() - new Date(user.created_at).getTime() < 60000));
    if (_isNew) _markWelcomePending();
    // Trigger onboarding ONLY for genuinely new OAuth signups. The old code
    // fired on every OAuth sign-in (the comment claimed "Loops dedupes
    // existing contacts", but contact-create idempotency is not the point —
    // the 'signup' event in /api/loops-onboarding re-enters the contact into
    // the onboarding loop, so returning Google users re-received welcome
    // email #1 on every login).
    if (_isNew && user.email) {
      triggerLoopsOnboarding(user.email, user.user_metadata?.full_name, user.id, 'google-oauth');
    }
    track(_isNew ? 'signup_completed' : 'oauth_login', { method: _provider, new_user: _isNew });
    // login_completed fires alongside (never instead of) the legacy events
    // above — GA continuity. Normalized {method} across email + OAuth.
    if (!_isNew) track('login_completed', { method: _provider });

    // Apply any pending referral code captured before the OAuth redirect.
    // No-op if there's no stashed code or the user was already referred.
    // Attribution runs first: it reads the pending code to classify the
    // source, and applyPendingReferral clears it.
    try { await applyPendingAttribution(user.id); } catch(e) {}
    // Referral credit is for NEW accounts only: an existing user signing in
    // through someone's link was not brought to Spotd by them.
    if (_isNew) { try { await applyPendingReferral(user.id); } catch(e) {} }
    // No automatic referral popup (removed 2026-12-08): people who arrive
    // holding a code use the manual openReferralCodeEntry() from the profile.

    // Clean URL
    window.history.replaceState({}, document.title, window.location.pathname);

    if (typeof onAuthChange === 'function') onAuthChange(currentUser);
    if (typeof showToast === 'function') showToast('Welcome, ' + (user.user_metadata?.full_name || user.email?.split('@')[0] || '') + '!');

    return true;
  } catch(e) {
    console.warn('[OAuth callback] error:', e);
    return false;
  }
}

// ── PROFILE ────────────────────────────────────────────
async function getProfile(userId) {
  const { data } = await db.from('profiles').select('*').eq('id', userId).maybeSingle();
  return data;
}
async function updateProfile(userId, updates) {
  return db.from('profiles').upsert({ id: userId, ...updates });
}
async function getFollowedNeighborhoods(userId) {
  const { data } = await db.from('neighborhood_follows').select('neighborhood').eq('user_id', userId);
  return (data || []).map(r => r.neighborhood);
}
async function toggleNeighborhoodFollow(userId, neighborhood) {
  const followed = await getFollowedNeighborhoods(userId);
  if (followed.includes(neighborhood)) {
    const { error } = await db.from('neighborhood_follows').delete().eq('user_id', userId).eq('neighborhood', neighborhood);
    if (error) return true; // delete rejected — still following
    return false;
  }
  const { error } = await db.from('neighborhood_follows').insert({ user_id: userId, neighborhood });
  if (error) return false; // insert rejected — not following
  return true;
}
async function setDigestPreference(userId, enabled) {
  return db.from('profiles').update({ digest_enabled: enabled }).eq('id', userId);
}

// ── VENUES & EVENTS (from Supabase) ───────────────────
async function fetchVenues(citySlug) {
  // NOTE: every column here MUST exist in the `venues` table. PostgREST rejects
  // the WHOLE query (400) if any named column is missing, which silently zeroes
  // out the venue list. `hours_start`/`hours_end`/`is_official` are NOT real
  // venue columns (they're documented in CLAUDE.md but never existed in the DB),
  // so they must not be selected.
  const { data, error } = await db.from('venues')
    .select([
      'id', 'city_slug', 'name', 'neighborhood', 'address', 'lat', 'lng',
      'hours', 'days', 'cuisine', 'deals', 'savings_profile',
      'promo_code', 'promo_description', 'photo_url', 'photo_urls',
      'phone', 'url', 'google_rating', 'yelp_rating',
      'owner_verified', 'active', 'featured', 'is_hero', 'plan_tier',
      'has_happy_hour', 'has_live_music', 'has_trivia', 'has_karaoke',
      'has_sports_tv', 'is_dog_friendly', 'has_bingo', 'has_comedy',
    ].join(', '))
    .eq('city_slug', citySlug)
    .eq('active', true)
    .order('name');
  // PostgREST reports failures in the result's error field, it does not
  // throw — reading only `data` turned a rejected read (400/RLS/network)
  // into an empty city, and enterCity painted it as "No spots found"
  // (Sofia 2026-11-07). null = load FAILED; the feed's entry point gates
  // on it. The one best-effort caller (renderProfile's fallback list)
  // coalesces with || [].
  if (error) { console.warn('fetchVenues error', error); return null; }
  return data || [];
}
// Published DB-backed blog posts (admin Blog Manager) for the in-app Blog tab.
// RLS limits anon reads to status='published'. Graceful: returns [] on any error
// so the hardcoded NEWS_ARTICLES list is never affected.
async function fetchDbBlogPosts() {
  try {
    const { data, error } = await db.from('blog_posts')
      .select('slug,title,author,tag,city_slug,excerpt,featured_image_url,content,created_at')
      .eq('status', 'published')
      .order('created_at', { ascending: false });
    if (error) return [];
    return data || [];
  } catch (e) { return []; }
}
// Campus Guide: weekly schedule columns (trivia / live music / karaoke / bingo)
// for the venues inside a campus's bounding box only — the main venue load
// stays lean. Every column named here exists on `venues`. null = failed read.
async function fetchCampusVenueSchedules(citySlug, box) {
  try {
    const { data, error } = await db.from('venues')
      .select([
        'id', 'lat', 'lng',
        'trivia_days', 'trivia_time', 'live_music_days', 'live_music_time',
        'karaoke_days', 'karaoke_time', 'bingo_days', 'bingo_time',
      ].join(', '))
      .eq('city_slug', citySlug)
      .eq('active', true)
      .gte('lat', box.minLat).lte('lat', box.maxLat)
      .gte('lng', box.minLng).lte('lng', box.maxLng);
    if (error) { console.warn('fetchCampusVenueSchedules error', error); return null; }
    return data || [];
  } catch (e) { return null; }
}
async function fetchEvents(citySlug) {
  // Same rule as fetchVenues — `deals`/`photo_url`/`photo_urls` do NOT exist on
  // the `events` table, so selecting them 400s the query and drops all events.
  const { data, error } = await db.from('events')
    .select([
      'id', 'city_slug', 'name', 'venue_name', 'neighborhood', 'address',
      'lat', 'lng', 'hours', 'days', 'event_type', 'url', 'active', 'featured',
      // price + description DO exist on events (unlike deals/photo_url) and
      // renderModal prints both — omitting them here made every event read
      // "· Free" and suppressed every description (Sofia 2026-11-21).
      'price', 'description',
    ].join(', '))
    .eq('city_slug', citySlug)
    .eq('active', true)
    .order('name');
  // Same rule as fetchVenues (Sofia 2026-11-07): null = load FAILED.
  // Events are supplementary (card chips + the modal section), so
  // enterCity degrades a failed events read to [] instead of gating
  // the whole feed on it.
  if (error) { console.warn('fetchEvents error', error); return null; }
  return data || [];
}
async function fetchCities() {
  try {
    const { data, error } = await db.from('cities').select('*').order('name');
    if (error) throw error;
    return data || [];
  } catch(e) { return []; }
}

// ── REVIEWS ────────────────────────────────────────────
async function fetchReviews(itemId, itemType = 'venue') {
  const col = itemType === 'venue' ? 'venue_id' : 'event_id';
  try {
    const { data, error } = await db.from('reviews')
      .select('*')
      .eq(col, itemId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    // Enrich with display names from profiles
    const reviews = data || [];
    const userIds = [...new Set(reviews.map(r => r.user_id).filter(Boolean))];
    if (userIds.length) {
      const { data: profiles } = await db.from('profiles')
        .select('id, display_name, avatar_emoji, avatar_url, is_official')
        .in('id', userIds);
      const pMap = {};
      (profiles || []).forEach(p => { pMap[p.id] = p; });
      reviews.forEach(r => { if (r.user_id) r.profiles = pMap[r.user_id] || null; });
    }
    return reviews;
  } catch(e) {
    // A failed load must not masquerade as "no reviews yet": return null —
    // the toggleFavorite precedent (2026-10-27) — so callers can tell
    // "load failed" apart from a genuinely empty list, render an error
    // state instead of "No Spotd reviews yet — be the first" on a venue
    // that has reviews, and avoid caching the failure as an empty list.
    // Same masquerade class as the loadFavorites wipe fixed 2026-10-27
    // (Sofia 2026-10-30).
    console.warn('fetchReviews error:', e?.message || e);
    return null;
  }
}
async function fetchMyReviews(userId) {
  // Read `error` like the integrity-fixed readers: PostgREST reports a
  // rejected read there instead of throwing, and data||[] turned it into
  // "you have no reviews" (Sofia 2026-11-03). null = load FAILED; the
  // profile renders gate on it, other callers coalesce with || [].
  const { data, error } = await db.from('reviews').select('*').eq('user_id', userId)
    .order('created_at', { ascending: false });
  if (error) { console.warn('fetchMyReviews error', error); return null; }
  return data || [];
}
async function postReview({ itemId, itemType = 'venue', rating, text, guestName }) {
  const session = getSession();
  const col = itemType === 'venue' ? 'venue_id' : 'event_id';
  const payload = {
    [col]: itemId, rating, text: text || null,
    user_id: session?.user?.id || null,
    name: session?.user?.user_metadata?.full_name || guestName || 'Anonymous'
  };

  // Use authed client if user is logged in so RLS allows insert + read-back
  let client = db;
  if (session?.access_token) {
    client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: `Bearer ${session.access_token}` } }
    });
  }

  const { data, error } = await client.from('reviews').insert(payload).select().single();
  if (error) console.error('postReview error:', error);
  if (!error) {
    track('review_submitted', { item_type: itemType, rating: rating, has_text: !!text });
  }
  // Loops: first_review event
  if (!error && session?.user?.id) {
    db.from('reviews').select('id').eq('user_id', session.user.id).then(({ data: all }) => {
      if (all?.length === 1) {
        sendLoopsEvent('first_review', { itemId, itemType, rating });
        track('first_review', { item_type: itemType, rating: rating });
      }
    }).catch(() => {});
  }
  return { data, error };
}
async function updateReview(reviewId, { rating, text }) {
  const { data, error } = await db.from('reviews')
    .update({ rating, text, updated_at: new Date().toISOString() })
    .eq('id', reviewId).select().single();
  return { data, error };
}
async function deleteReview(reviewId) {
  const { error } = await db.from('reviews').delete().eq('id', reviewId);
  return error;
}

// ── FAVORITES ──────────────────────────────────────────
async function loadFavorites() {
  if (!currentUser) { userFavorites = new Set(); return; }
  const { data, error } = await db.from('favorites').select('item_id').eq('user_id', currentUser.id);
  // A failed load must not masquerade as "no favorites": keep the prior set
  // rather than wiping every star in the feed (Sofia 2026-10-27).
  if (error) { console.warn('loadFavorites error:', error.message); return; }
  userFavorites = new Set((data || []).map(r => r.item_id));
}
function isFavorite(itemId) { return userFavorites.has(String(itemId)); }
async function toggleFavorite(itemId, itemType = 'venue') {
  if (!currentUser) return null;
  const id = String(itemId);
  // PostgREST reports failures in the result's error field, it does not
  // throw — read it before touching local state, mirroring followUser /
  // removeCheckIn (Sofia 2026-10-27: the feed's save star still flipped and
  // toasted "Saved" on a rejected write). Returns null on failure so the
  // caller can tell "write failed" apart from false = "removed".
  try {
    if (isFavorite(id)) {
      const { error } = await db.from('favorites').delete().eq('user_id', currentUser.id).eq('item_id', id);
      if (error) { console.warn('toggleFavorite delete error:', error.message); return null; }
      userFavorites.delete(id);
      track('favorite_toggled', { item_type: itemType, saved: false });
      return false;
    }
    const { error } = await db.from('favorites').insert({ user_id: currentUser.id, item_id: id, item_type: itemType });
    if (error) { console.warn('toggleFavorite insert error:', error.message); return null; }
    userFavorites.add(id);
    track('favorite_toggled', { item_type: itemType, saved: true });
    return true;
  } catch (e) { console.warn('toggleFavorite error:', e); return null; }
}
async function getFavoriteItems(userId) {
  const { data, error } = await db.from('favorites').select('item_id, item_type').eq('user_id', userId);
  if (error) { console.warn('getFavoriteItems error', error); return null; } // null = load failed (Sofia 2026-11-03)
  return data || [];
}
// ── CHECK-INS (legacy aliases kept for any remaining references) ──
// Main implementations are in the CHECK-INS block below
async function fetchGoingCounts(citySlug, date) { return fetchCheckInCounts(citySlug, date); }
async function fetchMyGoingTonight(userId, date) { return fetchMyCheckIns(userId, date); }
async function addGoingTonight(args) { return addCheckIn(args); }
async function removeGoingTonight(userId, venueId, date) { return removeCheckIn(userId, venueId, date); }


// ── VENUE REQUESTS ─────────────────────────────────────
async function submitVenueRequestToDB(payload) {
  let res = await db.from('venue_requests').insert(payload);
  if (res.error && /source/i.test(res.error.message || '')) {
    // The source column isn't migrated yet — retry without it so the request isn't lost.
    // (Remove this fallback once sql/venue-requests-source-20260929.sql is applied.)
    const { source: _dropped, ...rest } = payload;
    res = await db.from('venue_requests').insert(rest);
  }
  const { data, error } = res;
  if (error) console.error('submitVenueRequest error:', error);
  if (!error) sendLoopsEvent('venue_request_submitted', { venueName: payload.venue_name, citySlug: payload.city_slug });
  return { data, error };
}

// ── CHECK-INS (renamed from going_tonight) ─────────────
// Calendar-day key in the USER'S LOCAL time. `toISOString().slice(0,10)` is
// UTC, so during PDT the check-in "day" rolled over at 5 PM local — a 4:30 PM
// check-in vanished at 5:30, the 5/day limit reset mid-happy-hour, and every
// night's counts split across two dates. Used by every check_ins.date read/write.
function localDateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
async function fetchCheckInCounts(citySlug, date) {
  try {
    // Paginate (Sofia 2026-12-05): PostgREST caps a single response at
    // 1,000 rows, and this query returns one row per check-in — so on
    // any day a city crosses 1,000 check-ins the old single fetch
    // silently truncated and every venue's "N here tonight" count,
    // fire badge, and going-count froze at a partial tally with no
    // error anywhere. Page in 1,000-row chunks (stable id order) until
    // a short page confirms the tally is complete.
    const rows = [];
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await db.from('check_ins')
        .select('venue_id')
        .eq('city_slug', citySlug).eq('date', date)
        // User-attributed rows only (design overhaul item 6): rows with no
        // user_id are demo/seed count-fuel and must never inflate a shown
        // count — same rule as fetchTodayCheckInsWithProfiles + the feed.
        .not('user_id', 'is', null)
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) throw error;
      const page = data || [];
      rows.push(...page);
      if (page.length < PAGE) break;
    }
    const counts = {};
    rows.forEach(r => { counts[r.venue_id] = (counts[r.venue_id] || 0) + 1; });
    return Object.entries(counts).map(([venue_id, count]) => ({ venue_id, count }));
  } catch(e) { console.warn('fetchCheckInCounts error', e); return null; } // null = load FAILED (Sofia 2026-10-31): [] would masquerade as "nobody is here" and loadGoingTonight would wipe the venue counts
}
async function fetchMyCheckIns(userId, date) {
  try {
    // Read `error` like every other integrity-fixed reader: PostgREST
    // reports failures there instead of throwing, so the old destructure
    // turned a rejected read into "you have no check-ins today" (Sofia
    // 2026-10-31). null = load failed; the caller keeps its last state.
    const { data, error } = await db.from('check_ins').select('venue_id').eq('user_id', userId).eq('date', date);
    if (error) throw error;
    return data || [];
  } catch(e) { console.warn('fetchMyCheckIns error', e); return null; }
}
async function fetchAllCheckIns(userId) {
  try {
    // null = load FAILED (Sofia 2026-11-03): a rejected read used to become
    // [] here, so the profile painted "No check-ins yet" + 0 stats for a
    // user with check-ins. The venue-name hydration below stays best-effort.
    const { data, error } = await db.from('check_ins').select('*').eq('user_id', userId).order('created_at', { ascending: false });
    if (error) throw error;
    const rows = data || [];
    // check_ins doesn't denormalize the venue name, and the profile only has the
    // currently-loaded city's venues in memory — so check-ins at venues from any
    // other city fell back to "A spot". Hydrate name + neighborhood from the DB
    // for all referenced venues so every row shows its real name.
    const ids = [...new Set(rows.map(r => r.venue_id).filter(Boolean))];
    if (ids.length) {
      const { data: venues } = await db.from('venues').select('id, name, neighborhood').in('id', ids);
      const vMap = {}; (venues || []).forEach(v => { vMap[v.id] = v; });
      rows.forEach(r => {
        const v = vMap[r.venue_id];
        if (v) { r.venue_name = v.name; if (!r.neighborhood) r.neighborhood = v.neighborhood; }
      });
    }
    return rows;
  } catch(e) { console.warn('fetchAllCheckIns error', e); return null; }
}
async function addCheckIn({ userId, venueId, citySlug, date, note }) {
  try {
    const { error } = await db.from('check_ins').insert({ user_id: userId, venue_id: venueId, city_slug: citySlug, date, note: note || null });
    if (error) throw error;
    // Log to activity feed
    await logActivity(userId, 'check_in', venueId, { note });
    // Check badges
    await checkAndAwardBadges(userId);
    // Loops events: first check-in + milestones
    _fireCheckinLoopsEvents(userId, venueId);
    track('checkin_added', { venue_id: venueId, city_slug: citySlug, has_note: !!note });
    return true;
  } catch(e) { console.warn('addCheckIn error', e); return false; }
}
async function _fireCheckinLoopsEvents(userId, venueId) {
  try {
    const { data } = await db.from('check_ins').select('id').eq('user_id', userId);
    const count = data?.length || 0;
    if (count === 1) { sendLoopsEvent('first_checkin', { venueId }); markLoopsActivated(); track('first_checkin', { venue_id: venueId }); }
    if (count === 3 || count === 5 || count === 10 || count === 25 || count === 50) {
      sendLoopsEvent('checkin_streak', { count, venueId });
      track('checkin_milestone', { count: count, venue_id: venueId });
    }
  } catch(e) {}
}
async function removeCheckIn(userId, venueId, date) {
  try {
    // PostgREST returns failures in the result's `error` field — it does not
    // throw. The old code awaited without reading `error`, so this function
    // returned true even when the DELETE was rejected (RLS, network, 4xx),
    // which made the caller's existence-checked rollback in doGoingTonight
    // unreachable: the UI claimed "Check-in removed" while the row persisted.
    // Mirror addCheckIn, which has always checked `error`.
    const { error } = await db.from('check_ins').delete().eq('user_id', userId).eq('venue_id', venueId).eq('date', date);
    if (error) throw error;
    track('checkin_removed', { venue_id: venueId });
    // Also remove the matching activity_feed row so the social feed
    // doesn't keep stale "Shane checked in at X" cards after un-check-in.
    // Match by user + venue + same calendar day.
    try {
      // created_at is timestamptz (UTC instants). The window must be the
      // USER'S LOCAL calendar day expressed as UTC instants: the old
      // `${date}T00:00:00` strings carry no offset, so Postgres read them
      // as UTC midnight — for a PDT user every feed row created after
      // 5pm local (i.e. all of happy hour) fell OUTSIDE the window and
      // survived the un-check-in as a stale "checked in" feed card, while
      // the previous evening's rows were swept up instead (Sofia 2026-10-31).
      const dayStart = new Date(`${date}T00:00:00`).toISOString();
      const dayEnd   = new Date(`${date}T23:59:59.999`).toISOString();
      const { error: feedError } = await db.from('activity_feed')
        .delete()
        .eq('user_id', userId)
        .eq('venue_id', venueId)
        .eq('activity_type', 'check_in')
        .gte('created_at', dayStart)
        .lte('created_at', dayEnd);
      // Best-effort: a feed-cleanup failure must not fail the removal, but
      // log it instead of letting the error object pass silently.
      if (feedError) console.warn('removeCheckIn activity_feed cleanup error', feedError);
    } catch (e) { /* best-effort cleanup */ }
    return true;
  } catch(e) { return false; }
}

// ── ACTIVITY FEED ──────────────────────────────────────
async function logActivity(userId, type, venueId, meta = {}) {
  try {
    // Get venue info for denormalization
    let venue_name = null, neighborhood = null;
    if (venueId) {
      const { data } = await db.from('venues').select('name, neighborhood').eq('id', venueId).single();
      venue_name = data?.name; neighborhood = data?.neighborhood;
    }
    await db.from('activity_feed').insert({ user_id: userId, activity_type: type, venue_id: venueId, venue_name, neighborhood, meta });
  } catch(e) { console.warn('logActivity error', e); }
}
async function fetchActivityFeed(userIds, limit = 30) {
  try {
    // Read `error` like the other integrity-fixed readers (Sofia
    // 2026-11-07): a rejected read used to return [] indistinguishable
    // from "no activity", and loadFeedTab painted "No activity yet".
    // null = load FAILED; loadFeedTab (the only caller) gates on it.
    const { data, error } = await db.from('activity_feed')
      .select('*')
      .in('user_id', userIds)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    const rows = data || [];
    const ids = [...new Set(rows.map(r => r.user_id).filter(Boolean))];
    if (ids.length) {
      const { data: profiles, error: profErr } = await db.from('profiles').select('id, display_name, avatar_emoji, avatar_url, username, is_official').in('id', ids);
      if (profErr) throw profErr;
      const pMap = {};
      (profiles || []).forEach(p => { pMap[p.id] = p; });
      rows.forEach(r => { r.profiles = pMap[r.user_id] || null; });
    }
    return rows;
  } catch(e) { console.warn('fetchActivityFeed error', e); return null; }
}
async function fetchUserActivity(userId, limit = 20) {
  try {
    // Same rule as fetchActivityFeed (Sofia 2026-11-07): null = load
    // FAILED, distinct from a genuinely empty history.
    const { data, error } = await db.from('activity_feed')
      .select('*').eq('user_id', userId)
      .order('created_at', { ascending: false }).limit(limit);
    if (error) throw error;
    return data || [];
  } catch(e) { console.warn('fetchUserActivity error', e); return null; }
}

// ── FOLLOWS ────────────────────────────────────────────
async function followUser(followerId, followingId) {
  try {
    const { error } = await db.from('user_follows').insert({ follower_id: followerId, following_id: followingId });
    if (error) { console.warn('followUser error:', error.message); return false; }
    track('user_followed', {});
    // Loops: first_follow (for the person doing the follow)
    db.from('user_follows').select('id').eq('follower_id', followerId).then(({ data }) => {
      if (data?.length === 1) sendLoopsEvent('first_follow', { followingId });
    }).catch(() => {});
    // Loops: got_first_follower (for the person being followed)
    db.from('user_follows').select('id').eq('following_id', followingId).then(async ({ data }) => {
      if (data?.length === 1) {
        // Look up their email to send the event
        const { data: profile } = await db.from('profiles').select('id').eq('id', followingId).single();
        if (profile) {
          // We need their email from auth — but we can only get it if it's the current user
          // Instead, send via the follower's email with the followingId as context
          sendLoopsEvent('got_first_follower', { followedUserId: followingId, followerId });
        }
      }
    }).catch(() => {});
    return true;
  } catch(e) { return false; }
}
async function unfollowUser(followerId, followingId) {
  try {
    // PostgREST reports failures in the result's error field, it does not
    // throw — read it, mirroring followUser/addCheckIn (Sofia 2026-10-22:
    // the removeCheckIn lesson of 2026-10-20, one table over).
    const { error } = await db.from('user_follows').delete().eq('follower_id', followerId).eq('following_id', followingId);
    if (error) throw error;
    return true;
  } catch(e) { return false; }
}
async function getFollowing(userId) {
  try {
    // Read `error` like the other integrity-fixed readers (Sofia
    // 2026-11-24): null = load FAILED, [] = genuinely following nobody.
    // Returning [] on failure made every caller paint its false-empty
    // state ("Follow friends to tag them", "Follow people to see their
    // check-ins") on a transient error — the fetchMyCheckIns /
    // fetchCheckInCounts masquerade (2026-10-31), one helper over.
    // Callers that only need a list coalesce with `|| []` / `?.`.
    const { data, error } = await db.from('user_follows').select('following_id').eq('follower_id', userId);
    if (error) throw error;
    return (data || []).map(r => r.following_id);
  } catch(e) { console.warn('getFollowing error', e); return null; }
}
async function getFollowers(userId) {
  try {
    const { data, error } = await db.from('user_follows').select('follower_id').eq('following_id', userId);
    // null = the read FAILED (Sofia 2026-11-26) — the followers-side twin
    // of the getFollowing tri-state (Sofia 2026-11-24). Callers that only
    // need a count coalesce with .then(r => r || []); showFollowersList
    // gates on null so a failure never paints "No followers yet".
    if (error) { console.warn('getFollowers error', error); return null; }
    return data || [];
  } catch(e) { console.warn('getFollowers error', e); return null; }
}
async function isFollowing(followerId, followingId) {
  try {
    const { data, error } = await db.from('user_follows').select('id').eq('follower_id', followerId).eq('following_id', followingId).maybeSingle();
    if (error) return false;
    return !!data;
  } catch(e) { return false; }
}
// header_url MUST stay in this select: renderPublicProfile reads
// profile.header_url for the banner, and this hand-listed select is the
// only source — omitting it made public-profile banners never render
// (Sofia 2026-11-03; getProfile's select * masked it on your own profile).
async function fetchPublicProfile(userId) {
  try {
    const { data, error } = await db.from('profiles')
      .select('id, display_name, bio, avatar_emoji, avatar_url, header_url, username, digest_enabled, is_public, is_official, is_creator, creator_tier, spotd_original_at')
      .eq('id', userId)
      .maybeSingle();
    if (error) {
      console.warn('fetchPublicProfile error:', error.message);
      // Return a minimal stub so profile page still renders
      return { id: userId, display_name: null, bio: null, avatar_emoji: null, is_public: true };
    }
    // If no profile row exists yet, return a stub (user exists but never set up profile)
    if (!data) return { id: userId, display_name: null, bio: null, avatar_emoji: null, is_public: true };
    // Respect privacy — is_public defaults to true if column doesn't exist yet
    if (data.is_public === false) return null;
    return data;
  } catch(e) { return { id: userId, display_name: null, bio: null, avatar_emoji: null, is_public: true }; }
}
async function searchProfiles(query) {
  try {
    const { data, error } = await db.from('profiles')
      .select('id, display_name, avatar_emoji, avatar_url, bio, is_official')
      .not('display_name', 'is', null)
      .ilike('display_name', `%${query}%`)
      .limit(15);
    if (error) return [];
    return data || [];
  } catch(e) { return []; }
}
// ── PEOPLE DISCOVERY (Share tab, item 10) ──────────────
// Tri-state like the other integrity-fixed readers: null = the read FAILED,
// [] = genuinely no matches. The Share-tab search paints an error state on
// null and "No one found" only on [].
async function searchPeople(query) {
  // PostgREST or() filter: strip the characters that would break the
  // filter syntax or act as wildcards, and quote the value.
  const q = String(query || '').replace(/[%_,()*"\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!q) return [];
  try {
    const { data, error } = await db.from('profiles')
      .select('id, display_name, username, avatar_emoji, avatar_url, is_official')
      .not('display_name', 'is', null)
      .or(`display_name.ilike."*${q}*",username.ilike."*${q}*"`)
      .order('display_name')
      .limit(20);
    if (error) throw error;
    const rows = data || [];
    // Live follower counts for the result rows (profiles.follower_count
    // drifts from user_follows, so it is never used). A failed count read
    // only drops the count line; it never fails the search.
    if (rows.length) {
      const { data: f, error: fErr } = await db.from('user_follows')
        .select('following_id').in('following_id', rows.map(r => r.id)).limit(5000);
      if (!fErr) {
        const n = {};
        (f || []).forEach(e => { n[e.following_id] = (n[e.following_id] || 0) + 1; });
        rows.forEach(r => { r.follower_count = n[r.id] || 0; });
      }
    }
    return rows;
  } catch (e) { console.warn('searchPeople error', e); return null; }
}

// Suggested people to follow. Ranking (V1), most specific signal first:
//   1. followed by people you follow (friends-of-friends),
//   2. live follower count (from user_follows),
//   3. check-ins in the last 30 days, then the most recent one.
// Excludes you, people you already follow, private profiles
// (is_public = false) and profiles with no signal at all, so an empty list
// is a real "nobody to suggest", not a padded random one.
// Returns { following: [ids], items: [...] }, or null on a failed read.
async function fetchPeopleSuggestions(viewerId, limit = 12) {
  try {
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const [f, c, p] = await Promise.all([
      db.from('user_follows').select('follower_id, following_id').limit(10000),
      db.from('check_ins').select('user_id, created_at').not('user_id', 'is', null).gte('created_at', since).limit(10000),
      db.from('profiles').select('id, display_name, username, avatar_emoji, avatar_url, is_official, is_public')
        .not('display_name', 'is', null).limit(5000),
    ]);
    const err = f.error || c.error || p.error;
    if (err) throw err;
    const edges = f.data || [];
    const followers = {};
    const mine = new Set();
    edges.forEach(e => {
      followers[e.following_id] = (followers[e.following_id] || 0) + 1;
      if (e.follower_id === viewerId) mine.add(e.following_id);
    });
    const viaFriends = {};
    edges.forEach(e => {
      if (mine.has(e.follower_id) && e.following_id !== viewerId) (viaFriends[e.following_id] = viaFriends[e.following_id] || []).push(e.follower_id);
    });
    const recent = {}, last = {};
    (c.data || []).forEach(r => {
      recent[r.user_id] = (recent[r.user_id] || 0) + 1;
      if (!last[r.user_id] || r.created_at > last[r.user_id]) last[r.user_id] = r.created_at;
    });
    const names = {};
    (p.data || []).forEach(x => { names[x.id] = x.display_name; });
    const items = (p.data || [])
      .filter(x => x.id !== viewerId && !mine.has(x.id) && x.is_public !== false)
      .map(x => ({
        id: x.id, display_name: x.display_name, username: x.username,
        avatar_emoji: x.avatar_emoji, avatar_url: x.avatar_url, is_official: x.is_official,
        follower_count: followers[x.id] || 0,
        recent_checkins: recent[x.id] || 0,
        last_checkin: last[x.id] || '',
        mutual_names: (viaFriends[x.id] || []).map(id => names[id]).filter(Boolean),
      }))
      .filter(x => x.mutual_names.length || x.follower_count || x.recent_checkins)
      .sort((a, b) => (b.mutual_names.length - a.mutual_names.length)
        || (b.follower_count - a.follower_count)
        || (b.recent_checkins - a.recent_checkins)
        || String(b.last_checkin).localeCompare(String(a.last_checkin)))
      .slice(0, limit);
    return { following: [...mine], items };
  } catch (e) { console.warn('fetchPeopleSuggestions error', e); return null; }
}

async function savePrivacySetting(userId, isPublic) {
  try {
    // updateProfile resolves with the PostgREST result — a rejected upsert
    // lands in `error`, it does not throw (Sofia 2026-10-22).
    const { error } = await updateProfile(userId, { is_public: isPublic });
    if (error) throw error;
    return true;
  } catch(e) { return false; }
}

// ── BADGES ─────────────────────────────────────────────
async function getUserBadges(userId) {
  try {
    const { data, error } = await db.from('user_badges').select('badge_key, earned_at').eq('user_id', userId);
    if (error) throw error;
    return data || [];
  } catch(e) { console.warn('getUserBadges error', e); return null; } // null = load failed (Sofia 2026-11-03)
}
async function awardBadge(userId, badgeKey) {
  try {
    await db.from('user_badges').insert({ user_id: userId, badge_key: badgeKey });
    await logActivity(userId, 'badge', null, { badge_key: badgeKey });
    return true;
  } catch(e) { return false; } // unique constraint handles duplicates silently
}
async function checkAndAwardBadges(userId) {
  try {
    const [checkIns, reviews, following, existingBadges] = await Promise.all([
      fetchAllCheckIns(userId).then(r => r || []),
      fetchMyReviews(userId).then(r => r || []),
      getFollowing(userId),
      getUserBadges(userId).then(r => r || []),
    ]);
    const earned = new Set(existingBadges.map(b => b.badge_key));
    const award = key => !earned.has(key) && awardBadge(userId, key);

    // First check-in
    if (checkIns.length >= 1) award('first_checkin');

    // Regular — same venue 3+ times
    const venueCounts = {};
    checkIns.forEach(c => { venueCounts[c.venue_id] = (venueCounts[c.venue_id] || 0) + 1; });
    if (Object.values(venueCounts).some(c => c >= 3)) award('regular');

    // Explorer — 5+ distinct neighborhoods
    const hoods = new Set(checkIns.map(c => c.neighborhood).filter(Boolean));
    if (hoods.size >= 5) award('explorer');

    // Critic / Top Reviewer
    if (reviews.length >= 10) award('critic');
    if (reviews.length >= 25) award('top_reviewer');

    // Social
    if (following.length >= 5) award('social');

    // Streak — check for 4 and 8 consecutive weeks with a check-in
    const weekSet = new Set(checkIns.map(c => {
      const d = new Date(c.date || c.created_at);
      const jan1 = new Date(d.getFullYear(), 0, 1);
      return `${d.getFullYear()}-W${Math.ceil(((d - jan1) / 86400000 + 1) / 7)}`;
    }));
    const weeks = [...weekSet].sort();
    let maxStreak = 1, cur = 1;
    for (let i = 1; i < weeks.length; i++) {
      // rough consecutive check
      cur = weeks[i] > weeks[i-1] ? cur + 1 : 1;
      maxStreak = Math.max(maxStreak, cur);
    }
    if (maxStreak >= 4) award('streak_4');
    if (maxStreak >= 8) award('streak_8');
  } catch(e) { console.warn('checkAndAwardBadges error', e); }
}

// ── VENUE FOLLOWS (deal alerts) ────────────────────────
async function followVenue(userId, venueId) {
  try {
    const { error } = await db.from('venue_follows').insert({ user_id: userId, venue_id: venueId });
    if (error) throw error;
    track('venue_followed', { venue_id: venueId });
    return true;
  } catch(e) { return false; }
}
async function unfollowVenue(userId, venueId) {
  try {
    const { error } = await db.from('venue_follows').delete().eq('user_id', userId).eq('venue_id', venueId);
    if (error) throw error;
    return true;
  } catch(e) { return false; }
}
async function isFollowingVenue(userId, venueId) {
  try {
    const { data } = await db.from('venue_follows').select('id').eq('user_id', userId).eq('venue_id', venueId).maybeSingle();
    return !!data;
  } catch(e) { return false; }
}

// ── TAG A FRIEND ───────────────────────────────────────
// Tags are attached to a checkin_photos post via the post_tags table.
// The post owner is the only one who can attach tags (enforced by RLS).
// Inserting a row fires a trigger that creates an in-app notification +
// push notification on the tagged user.
async function saveTagsForPost(postId, friendIds) {
  if (!postId || !Array.isArray(friendIds) || !friendIds.length) return [];
  if (!currentUser) return [];
  // Dedup + drop self-tags client-side (defense in depth — trigger also skips)
  const ids = [...new Set(friendIds)].filter(id => id && id !== currentUser.id);
  if (!ids.length) return [];
  try {
    // post_tags RLS requires tagged_by = auth.uid() AND the post to belong to the
    // caller, so the INSERT must run as the authenticated user — the bare anon
    // `db` client has no JWT (auth.uid() is null) and every insert silently fails
    // the WITH CHECK policy. Build a token-carrying client like saveCheckinPhoto.
    const session = getSession();
    const client  = session?.access_token
      ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
          global: { headers: { Authorization: `Bearer ${session.access_token}` } }
        })
      : db;
    const rows = ids.map(id => ({
      post_id:        postId,
      tagged_user_id: id,
      tagged_by:      currentUser.id,
    }));
    const { data, error } = await client.from('post_tags').insert(rows).select('id, tagged_user_id');
    if (error) { console.warn('saveTagsForPost error', error); return []; }
    track('post_tagged', { post_id: postId, count: ids.length });
    return data || [];
  } catch (e) { console.warn('saveTagsForPost error', e); return []; }
}

// Photos where the given user is tagged. Used by the Tagged section on
// their profile. Hydrates with the photo + venue + tagger profile.
async function fetchTaggedPostsForUser(userId, limit = 30) {
  if (!userId) return [];
  try {
    const { data, error } = await db.from('post_tags')
      .select(`
        id, created_at, tagged_by,
        post:checkin_photos(
          id, user_id, venue_id, city_slug, photo_url, media_urls, caption,
          created_at, post_type, title, body
        )
      `)
      .eq('tagged_user_id', userId)
      .order('created_at', { ascending: false })
      .limit(limit);
    // null = the read FAILED (the Tagged tab shows a retry, not "not tagged")
    if (error) { console.warn('fetchTaggedPostsForUser error', error); return null; }
    const rows = (data || []).filter(r => r.post);
    // Hydrate tagger + venue
    const userIds = [...new Set(rows.flatMap(r => [r.tagged_by, r.post.user_id]).filter(Boolean))];
    const venueIds = [...new Set(rows.map(r => r.post.venue_id).filter(Boolean))];
    const [profilesRes, venuesRes] = await Promise.all([
      userIds.length ? db.from('profiles').select('id, display_name, avatar_emoji, avatar_url, username, is_official').in('id', userIds) : Promise.resolve({ data: [] }),
      venueIds.length ? db.from('venues').select('id, name, neighborhood, city_slug').in('id', venueIds) : Promise.resolve({ data: [] }),
    ]);
    const pMap = {}; (profilesRes.data || []).forEach(p => { pMap[p.id] = p; });
    const vMap = {}; (venuesRes.data  || []).forEach(v => { vMap[v.id] = v; });
    return rows.map(r => ({
      tag_id:     r.id,
      tagged_at:  r.created_at,
      tagger:     pMap[r.tagged_by]    || null,
      author:     pMap[r.post.user_id] || null,
      venue:      vMap[r.post.venue_id] || null,
      post:       r.post,
    }));
  } catch (e) { console.warn('fetchTaggedPostsForUser error', e); return null; }
}

// Bulk fetch tags for a list of photo posts, hydrated with tagged profiles.
// Returns { [postId]: [{ id, display_name, avatar_emoji, avatar_url, username }] }
async function fetchTagsForPosts(postIds) {
  if (!Array.isArray(postIds) || !postIds.length) return {};
  try {
    const { data, error } = await db.from('post_tags')
      .select('post_id, tagged_user_id')
      .in('post_id', postIds);
    if (error || !data?.length) return {};
    const taggedIds = [...new Set(data.map(r => r.tagged_user_id))];
    const { data: profiles } = await db.from('profiles')
      .select('id, display_name, avatar_emoji, avatar_url, username')
      .in('id', taggedIds);
    const pMap = {}; (profiles || []).forEach(p => { pMap[p.id] = p; });
    const out = {};
    data.forEach(r => {
      if (!out[r.post_id]) out[r.post_id] = [];
      const p = pMap[r.tagged_user_id];
      if (p) out[r.post_id].push(p);
    });
    return out;
  } catch (e) { console.warn('fetchTagsForPosts error', e); return {}; }
}

// ── TAG A FRIEND (legacy — kept temporarily for older call sites) ──────
// Writes an activity_feed entry visible on the tagged user's feed.
// No new table needed — reuses existing activity_feed infrastructure.
async function tagFriendAtCheckIn(fromUserId, toUserId, venueId, venueName) {
  try {
    // Denormalize venue info for feed display
    let neighborhood = null;
    if (venueId) {
      const { data } = await db.from('venues').select('neighborhood').eq('id', venueId).single();
      neighborhood = data?.neighborhood || null;
    }
    await db.from('activity_feed').insert({
      user_id:       toUserId,        // appears on the tagged user's feed
      activity_type: 'tagged_at',
      venue_id:      venueId,
      venue_name:    venueName,
      neighborhood,
      meta:          { tagged_by: fromUserId }
    });
    return true;
  } catch(e) { console.warn('tagFriendAtCheckIn error', e); return false; }
}

// ── PHOTO CHECK-INS ────────────────────────────────────
const CHECKIN_PHOTO_BUCKET = 'checkin-photos';

async function uploadCheckinPhoto(file, userId) {
  // Path: {userId}/{timestamp}-{random}.jpg  — bucket RLS enforces owner-only writes
  const ext  = file.name.split('.').pop().replace('heic','jpg') || 'jpg';
  const path = `${userId}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;

  const session = getSession();
  const client  = session?.access_token
    ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        global: { headers: { Authorization: `Bearer ${session.access_token}` } }
      })
    : db;

  console.log('[Photo] Uploading to', path, 'size:', file.size, 'type:', file.type);
  const { data, error } = await client.storage
    .from(CHECKIN_PHOTO_BUCKET)
    .upload(path, file, { contentType: file.type || 'image/jpeg', upsert: false });

  if (error) { console.error('[Photo] Upload error:', JSON.stringify(error)); return null; }
  console.log('[Photo] Upload success:', data);

  const { data: urlData } = client.storage
    .from(CHECKIN_PHOTO_BUCKET)
    .getPublicUrl(path);

  console.log('[Photo] Public URL:', urlData.publicUrl);
  return { url: urlData.publicUrl, storagePath: path };
}

// Identical to uploadCheckinPhoto but preserves video content type
async function uploadCheckinVideo(file, userId) {
  const ext  = file.name.split('.').pop() || 'mp4';
  const path = `${userId}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;

  const session = getSession();
  const client  = session?.access_token
    ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        global: { headers: { Authorization: `Bearer ${session.access_token}` } }
      })
    : db;

  console.log('[Video] Uploading to', path, 'size:', file.size, 'type:', file.type);
  const { data, error } = await client.storage
    .from(CHECKIN_PHOTO_BUCKET)
    .upload(path, file, { contentType: file.type || 'video/mp4', upsert: false });

  if (error) {
    console.error('[Video] Upload error:', JSON.stringify(error));
    return { error: error.message || error.statusCode || 'Upload failed' };
  }
  console.log('[Video] Upload success:', data);

  const { data: urlData } = client.storage
    .from(CHECKIN_PHOTO_BUCKET)
    .getPublicUrl(path);

  console.log('[Video] Public URL:', urlData.publicUrl);
  return { url: urlData.publicUrl, storagePath: path };
}

// Delete an activity feed post (and its storage file if video/photo)
async function deleteActivityPost(postId, postType, meta) {
  const session = getSession();
  if (!session?.access_token) throw new Error('Not authenticated');
  const client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${session.access_token}` } }
  });

  // Determine the DB table and real ID from the normalized post ID
  let table, realId;
  if (postType === 'photo' || postId.startsWith('photo-')) {
    table = 'checkin_photos';
    realId = postId.replace('photo-', '');
  } else if (postType === 'going_tonight' || postId.startsWith('going-')) {
    table = 'check_ins';
    realId = postId.replace('going-', '');
  } else {
    table = 'activity_feed';
    realId = postId.replace('activity-', '');
  }

  console.log('[Delete] Deleting', table, realId, 'postId:', postId);

  // Delete the post itself first (most important)
  const { error } = await client.from(table).delete().eq('id', realId);
  if (error) { console.error('[Delete] Error:', error); throw error; }

  // Best-effort cleanup of storage, likes, comments (don't throw)
  try {
    const storagePath = meta?.photo_storage_path || meta?.video_storage_path;
    if (storagePath) await client.storage.from(CHECKIN_PHOTO_BUCKET).remove([storagePath]);
  } catch(e) { console.warn('[Delete] Storage cleanup error:', e); }

  try { await client.from('social_likes').delete().eq('post_id', postId); } catch(e) {}
  try { await client.from('social_comments').delete().eq('post_id', postId); } catch(e) {}

  return true;
}

async function saveCheckinPhoto({ userId, venueId, citySlug, photoUrl, storagePath, caption, mediaUrls, mediaCaptions, postType, title, body, pinnedUntil, visibility, expiresAt, customVenue }) {
  try {
    const session = getSession();
    const client  = session?.access_token
      ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
          global: { headers: { Authorization: `Bearer ${session.access_token}` } }
        })
      : db;
    const payload = {
      user_id: userId,
      venue_id: venueId || null,
      city_slug: citySlug,
      photo_url: photoUrl || (Array.isArray(mediaUrls) && mediaUrls[0]) || null,
      storage_path: storagePath || null,
      caption: caption || null,
      media_urls: Array.isArray(mediaUrls) && mediaUrls.length ? mediaUrls : (photoUrl ? [photoUrl] : null),
      media_captions: Array.isArray(mediaCaptions) ? mediaCaptions : null,
      post_type: postType || 'photo',
      title: title || null,
      body: body || null,
      pinned_until: pinnedUntil || null,
      visibility: visibility || 'public',
      expires_at: expiresAt || null,
      // Free-text venue tag (venue not on Spotd yet) — rendered as the venue
      // headline in the feed; the composer also files a venue_requests row.
      custom_venue: (!venueId && customVenue) ? customVenue : null,
    };
    const { data, error } = await client.from('checkin_photos').insert(payload).select().single();
    if (error) throw error;
    const isVideo = /\.(mp4|mov|webm)(\?|$)/i.test(photoUrl || '');
    const eventName = postType === 'editorial' ? 'editorial_posted'
                    : postType === 'text'      ? 'status_posted'
                    : isVideo                  ? 'video_posted'
                                               : 'photo_posted';
    track(eventName, { venue_id: venueId || null, city_slug: citySlug, has_caption: !!caption, media_count: payload.media_urls?.length || 0 });
    return data;
  } catch(e) { console.error('saveCheckinPhoto error', e); return null; }
}

// Quick text-only status post. Optional venue tag.
async function saveTextPost({ text, venueId, citySlug, visibility, customVenue }) {
  if (!currentUser) return null;
  if (!text || !text.trim()) return null;
  return saveCheckinPhoto({
    userId:    currentUser.id,
    venueId:   venueId || null,
    citySlug:  citySlug || (typeof state !== 'undefined' && state?.city?.slug) || 'san-diego',
    caption:   text.trim(),
    postType:  'text',
    visibility: visibility || 'public',
    customVenue: customVenue || null,
  });
}

// Editorial post (officials only — client gates via is_official check).
async function saveEditorialPost({ title, body, mediaUrls, venueId, citySlug, pinnedUntilDays }) {
  if (!currentUser) return null;
  const pinnedUntil = pinnedUntilDays
    ? new Date(Date.now() + pinnedUntilDays * 86400000).toISOString()
    : null;
  return saveCheckinPhoto({
    userId:    currentUser.id,
    venueId:   venueId || null,
    citySlug:  citySlug || (typeof state !== 'undefined' && state?.city?.slug) || 'san-diego',
    title:     title || null,
    body:      body || null,
    mediaUrls: Array.isArray(mediaUrls) ? mediaUrls : null,
    postType:  'editorial',
    pinnedUntil,
  });
}

// Edit caption / title / body of a post you own (RLS enforces ownership).
async function updateMyPost(postId, { caption, title, body, pinnedUntilDays }) {
  if (!currentUser) return { error: 'Not signed in' };
  const session = getSession();
  if (!session?.access_token) return { error: 'No auth' };
  const client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${session.access_token}` } }
  });
  const patch = { edited: true, updated_at: new Date().toISOString() };
  if (typeof caption !== 'undefined') patch.caption = caption || null;
  if (typeof title   !== 'undefined') patch.title   = title   || null;
  if (typeof body    !== 'undefined') patch.body    = body    || null;
  if (typeof pinnedUntilDays !== 'undefined') {
    patch.pinned_until = pinnedUntilDays ? new Date(Date.now() + pinnedUntilDays * 86400000).toISOString() : null;
  }
  const { error } = await client.from('checkin_photos').update(patch).eq('id', postId).eq('user_id', currentUser.id);
  if (error) return { error: error.message };
  track('post_edited', {});
  return { ok: true };
}

// ── STREAKS & LEADERBOARDS ────────────────────────────────────────
async function fetchUserWeeklyStreak(userId) {
  if (!userId) return 0;
  try {
    const { data } = await db.rpc('user_weekly_streak', { p_user_id: userId });
    return Number(data) || 0;
  } catch (e) { return 0; }
}
async function fetchFriendLeaderboard(metric) {
  if (!currentUser) return [];
  try {
    const { data, error } = await db.rpc('friend_leaderboard', { p_metric: metric });
    // null = the RPC FAILED (Sofia 2026-11-26): a PostgREST/RPC failure
    // resolves { data: null, error } and never throws, so the old
    // data-only read painted a failed load as an empty leaderboard.
    // The renderer gates on null; [] still means genuinely no rows.
    if (error) { console.warn('fetchFriendLeaderboard error', error); return null; }
    return data || [];
  } catch (e) { console.warn('fetchFriendLeaderboard error', e); return null; }
}

// Active 24h stories for a city, grouped by author for the strip UI.
async function fetchActiveStories(citySlug, limit = 30) {
  try {
    const { data } = await db.rpc('active_stories', { p_city_slug: citySlug, p_limit: limit });
    return data || [];
  } catch (e) { return []; }
}

// All active stories for a single user (for the viewer).
async function fetchUserStories(userId) {
  try {
    const { data } = await db.rpc('user_active_stories', { p_user_id: userId });
    return data || [];
  } catch (e) { return []; }
}

// Currently-pinned editorial posts for a city. Used to render at top of feed.
async function fetchPinnedEditorialPosts(citySlug, limit = 3) {
  try {
    const { data } = await db.from('checkin_photos')
      .select('id, user_id, venue_id, photo_url, media_urls, caption, title, body, post_type, city_slug, pinned_until, created_at, edited')
      .eq('city_slug', citySlug)
      .eq('post_type', 'editorial')
      .gt('pinned_until', new Date().toISOString())
      .order('pinned_until', { ascending: false })
      .limit(limit);
    return data || [];
  } catch(e) { return []; }
}

async function fetchCheckinPhotos(venueId, limit = 20) {
  try {
    const { data, error } = await db.from('checkin_photos')
      .select('*')
      .eq('venue_id', venueId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    const rows = data || [];
    // Enrich with display names
    const userIds = [...new Set(rows.map(r => r.user_id).filter(Boolean))];
    if (userIds.length) {
      const { data: profiles, error: profErr } = await db.from('profiles')
        .select('id, display_name, avatar_emoji, avatar_url, is_official').in('id', userIds);
      // A failed author lookup would credit every post to "Someone".
      if (profErr) throw profErr;
      const pMap = {};
      (profiles || []).forEach(p => { pMap[p.id] = p; });
      rows.forEach(r => { r.profile = pMap[r.user_id] || null; });
    }
    return rows;
  } catch(e) {
    // A failed load must not masquerade as "no crowd photos / no posts":
    // return null (the fetchReviews tri-state, Sofia 2026-10-30) so the
    // venue sheet can paint a load-error state instead of silently
    // dropping the venue's UGC sections (Sofia 2026-12-03).
    console.warn('fetchCheckinPhotos error:', e?.message || e);
    return null;
  }
}

async function deleteCheckinPhotoFromDB(photoId, storagePath) {
  try {
    const session = getSession();
    const client  = session?.access_token
      ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
          global: { headers: { Authorization: `Bearer ${session.access_token}` } }
        })
      : db;
    // Read the `error` fields (Sofia 2026-12-05): storage.remove and the
    // PostgREST delete RESOLVE with an error instead of throwing, so the
    // old await-and-return-true reported success for rejected deletes —
    // doDeleteCheckinPhoto removed the thumbnail, showed no error, and
    // the photo silently resurrected on the next sheet open. The DB row
    // is the source of truth: its delete failing fails the whole call.
    // A storage failure is best-effort (an orphaned file is invisible;
    // a surviving row is not), mirroring deleteActivityPost.
    if (storagePath) {
      const { error: storageError } = await client.storage.from(CHECKIN_PHOTO_BUCKET).remove([storagePath]);
      if (storageError) console.warn('deleteCheckinPhotoFromDB storage cleanup error', storageError);
    }
    const { error } = await client.from('checkin_photos').delete().eq('id', photoId);
    if (error) { console.warn('deleteCheckinPhotoFromDB delete error', error); return false; }
    return true;
  } catch(e) { return false; }
}

// ── PROFILE PHOTO UPLOAD ──────────────────────────────
const PROFILE_PHOTO_BUCKET = 'checkin-photos'; // reuse same bucket, different path prefix

async function uploadProfilePhoto(file, userId, type) {
  // type: 'avatar' or 'header'
  const ext  = file.name?.split('.').pop().replace('heic','jpg') || 'jpg';
  const path = `profiles/${userId}/${type}-${Date.now()}.${ext}`;

  const session = getSession();
  const client  = session?.access_token
    ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        global: { headers: { Authorization: `Bearer ${session.access_token}` } }
      })
    : db;

  const { data, error } = await client.storage
    .from(PROFILE_PHOTO_BUCKET)
    .upload(path, file, { contentType: file.type, upsert: true });

  if (error) { console.error('uploadProfilePhoto error', error); return null; }

  const { data: urlData } = client.storage
    .from(PROFILE_PHOTO_BUCKET)
    .getPublicUrl(path);

  // Save URL to profile — if this write is rejected the photo is NOT on
  // the profile (it would vanish on reload), so fail the upload instead
  // of returning a URL the UI will celebrate (Sofia 2026-10-22).
  const field = type === 'avatar' ? 'avatar_url' : 'header_url';
  const { error: saveError } = await updateProfile(userId, { [field]: urlData.publicUrl });
  if (saveError) { console.error('uploadProfilePhoto profile-save error', saveError); return null; }

  return urlData.publicUrl;
}

// ── SOCIAL COMMENTS ───────────────────────────────────
// null = the read FAILED (the sheet offers a retry, not "No comments yet").
async function fetchComments(postId, postType) {
  try {
    const { data, error } = await db.from('social_comments')
      .select('id, user_id, post_id, post_type, text, created_at')
      .eq('post_id', postId)
      .eq('post_type', postType)
      .order('created_at', { ascending: true })
      .limit(50);
    if (error) throw error;
    if (!data || !data.length) return [];
    const uids = [...new Set(data.map(c => c.user_id))];
    const { data: profiles, error: profErr } = await db.from('profiles').select('id, display_name, avatar_emoji, avatar_url, is_official').in('id', uids);
    if (profErr) throw profErr;
    const pmap = Object.fromEntries((profiles||[]).map(p => [p.id, p]));
    return data.map(c => ({ ...c, profile: pmap[c.user_id] || {} }));
  } catch(e) { console.error('fetchComments:', e); return null; }
}

async function addComment(postId, postType, userId, text) {
  try {
    const session = getSession();
    const client = session?.access_token
      ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
          global: { headers: { Authorization: `Bearer ${session.access_token}` } }
        })
      : db;
    const { data, error } = await client.from('social_comments').insert({
      post_id: postId, post_type: postType, user_id: userId, text
    }).select().single();
    if (error) throw error;
    track('comment_added', { post_type: postType });
    return data;
  } catch(e) { console.error('addComment:', e); return null; }
}

// fetchCommentCountsBulk / fetchLikesBulk / fetchMySavesBulk return null when
// the read FAILED, so callers keep the state they already show instead of
// repainting every post as unliked, unsaved and comment-free.
async function fetchCommentCountsBulk(postIds) {
  try {
    if (!postIds.length) return {};
    const { data, error } = await db.from('social_comments')
      .select('post_id')
      .in('post_id', postIds);
    if (error) throw error;
    const map = {};
    (data || []).forEach(r => {
      map[r.post_id] = (map[r.post_id] || 0) + 1;
    });
    return map;
  } catch(e) { console.error('fetchCommentCountsBulk:', e); return null; }
}

// ── SOCIAL LIKES ──────────────────────────────────────
async function fetchLikes(postId, postType) {
  try {
    const { data, count } = await db.from('social_likes')
      .select('id, user_id', { count: 'exact' })
      .eq('post_id', postId)
      .eq('post_type', postType);
    return { count: count || (data?.length || 0), likes: data || [] };
  } catch(e) { console.error('fetchLikes:', e); return { count: 0, likes: [] }; }
}

async function fetchLikesBulk(postIds) {
  try {
    if (!postIds.length) return {};
    const { data, error } = await db.from('social_likes')
      .select('post_id, user_id')
      .in('post_id', postIds);
    if (error) throw error;
    const map = {};
    (data || []).forEach(r => {
      if (!map[r.post_id]) map[r.post_id] = [];
      map[r.post_id].push(r.user_id);
    });
    return map;
  } catch(e) { console.error('fetchLikesBulk:', e); return null; }
}

// ── POST SAVES (bookmarks) ────────────────────────────
// Returns the set of post IDs the current user has saved, for the
// given list of post IDs. Used to set the bookmark icon state.
async function fetchMySavesBulk(postIds) {
  try {
    if (!currentUser || !postIds.length) return new Set();
    const { data, error } = await db.from('post_saves')
      .select('post_id')
      .eq('user_id', currentUser.id)
      .in('post_id', postIds);
    if (error) throw error;
    return new Set((data || []).map(r => r.post_id));
  } catch(e) { console.warn('fetchMySavesBulk:', e); return null; }
}

// Hydrate a single post item with author profile, venue name, and the
// like/comment/save state — so a post opened on its own (e.g. from a
// notification) renders identically to one from the loaded feed.
async function _hydratePostExtras(item, venueId, userId) {
  try {
    const [profRes, venRes, likes, cmts, saves] = await Promise.all([
      userId ? db.from('profiles')
        .select('id, display_name, avatar_emoji, avatar_url, username, is_official')
        .eq('id', userId).maybeSingle() : Promise.resolve({ data: null }),
      (venueId && !item.venue_name) ? db.from('venues')
        .select('id, name, neighborhood').eq('id', venueId).maybeSingle() : Promise.resolve({ data: null }),
      fetchLikesBulk([item.id]),
      fetchCommentCountsBulk([item.id]),
      fetchMySavesBulk([item.id]),
    ]);
    if (profRes.error) return null; // would render the post as "Someone"'s
    item.profile = profRes.data || item.profile || null;
    if (venRes.data) { item.venue_name = venRes.data.name; item.neighborhood = venRes.data.neighborhood; }
    const likers = (likes || {})[item.id] || [];
    item._likeCount = likers.length;
    item._liked = currentUser ? likers.includes(currentUser.id) : false;
    item._commentCount = (cmts || {})[item.id] || 0;
    item._saved = !!saves && saves.has(item.id);
  } catch (e) { /* best-effort hydration */ }
  return item;
}

// Resolve a single post from its composed feed id ("photo-<uuid>",
// "activity-<uuid>", "going-<uuid>"). Used when a notification points at a post
// that isn't in the currently-loaded feed. Returns a feed-shaped item, false when
// the post no longer exists, or null when the read FAILED.
async function fetchPostById(composedId, postType) {
  if (!composedId) return false;
  try {
    const dash = composedId.indexOf('-');
    if (dash < 0) return false;
    const prefix = composedId.slice(0, dash);
    const rawId = composedId.slice(dash + 1);

    if (prefix === 'photo') {
      const { data: r, error } = await db.from('checkin_photos')
        .select('id, user_id, venue_id, custom_venue, photo_url, media_urls, media_captions, caption, title, body, post_type, edited, created_at')
        .eq('id', rawId).maybeSingle();
      if (error) throw error;
      if (!r) return false;
      const item = {
        id: `photo-${r.id}`, post_id_raw: r.id,
        type: r.post_type === 'editorial' ? 'editorial' : r.post_type === 'text' ? 'text' : 'photo',
        user_id: r.user_id, venue_id: r.venue_id, venue_name: r.custom_venue || null, photo_url: r.photo_url,
        media_urls: Array.isArray(r.media_urls) ? r.media_urls : (r.photo_url ? [r.photo_url] : []),
        media_captions: Array.isArray(r.media_captions) ? r.media_captions : null,
        caption: r.caption || '', title: r.title || null, body: r.body || null,
        edited: !!r.edited, created_at: r.created_at,
      };
      return await _hydratePostExtras(item, r.venue_id, r.user_id);
    }

    if (prefix === 'activity') {
      const { data: r, error } = await db.from('activity_feed')
        .select('id, user_id, activity_type, venue_id, venue_name, neighborhood, meta, created_at')
        .eq('id', rawId).maybeSingle();
      if (error) throw error;
      if (!r) return false;
      const meta = r.meta || {};
      const item = {
        id: `activity-${r.id}`, type: r.activity_type, user_id: r.user_id,
        venue_id: r.venue_id, venue_name: r.venue_name, neighborhood: r.neighborhood,
        meta, caption: meta.note || meta.text || '', photo_url: meta.photo_url || '',
        created_at: r.created_at,
      };
      return await _hydratePostExtras(item, r.venue_id, r.user_id);
    }

    if (prefix === 'going') {
      const { data: r, error } = await db.from('check_ins')
        .select('id, user_id, venue_id, created_at')
        .eq('id', rawId).maybeSingle();
      if (error) throw error;
      if (!r) return false;
      const item = {
        id: `going-${r.id}`, type: 'going_tonight', user_id: r.user_id,
        venue_id: r.venue_id, caption: '', created_at: r.created_at,
      };
      return await _hydratePostExtras(item, r.venue_id, r.user_id);
    }

    return false;
  } catch (e) { console.error('fetchPostById:', e); return null; }
}

async function toggleSavePost(postId, postType) {
  if (!currentUser) return { error: 'Not signed in' };
  try {
    const session = getSession();
    const client = session?.access_token
      ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
          global: { headers: { Authorization: `Bearer ${session.access_token}` } }
        })
      : db;
    // PostgREST reports failures in the result's error field, it does not
    // throw — read it on every step before claiming a state change
    // (Theo 2026-10-29, flagged by Sofia 2026-10-27: this was the last
    // unread-error member of the phantom-success family fixed for
    // check-ins, follows, settings and favorites). A rejected write used
    // to fire post_saved/post_unsaved and return a success shape, so
    // doToggleSave toasted "Saved"/"Removed" for a write that never landed.
    const { data: existing, error: lookupError } = await client.from('post_saves')
      .select('id')
      .eq('user_id', currentUser.id)
      .eq('post_id', postId)
      .maybeSingle();
    if (lookupError) return { error: lookupError.message };
    if (existing) {
      const { error } = await client.from('post_saves').delete().eq('id', existing.id);
      if (error) return { error: error.message };
      track('post_unsaved', { post_type: postType });
      return { saved: false };
    }
    const { error } = await client.from('post_saves').insert({
      user_id: currentUser.id, post_id: postId, post_type: postType
    });
    if (error) return { error: error.message };
    track('post_saved', { post_type: postType });
    return { saved: true };
  } catch(e) { return { error: e.message }; }
}

// All posts the current user has saved, in reverse-chronological order.
// Returns hydrated post objects (currently only `photo`-flavored entries
// from checkin_photos — same as fetchSocialFeed normalizes).
async function fetchMySavedPosts(limit = 60) {
  if (!currentUser) return [];
  try {
    const { data: saves, error: savesErr } = await db.from('post_saves')
      .select('post_id, post_type, created_at')
      .eq('user_id', currentUser.id)
      .order('created_at', { ascending: false })
      .limit(limit);
    // null = the read FAILED (Saved posts shows a retry, not "No saved posts")
    if (savesErr) { console.warn('fetchMySavedPosts error', savesErr); return null; }
    if (!saves || !saves.length) return [];

    // Pull photo posts in one shot (the only post-type with rich content today)
    const photoIds = saves
      .filter(s => s.post_id?.startsWith('photo-'))
      .map(s => s.post_id.slice(6));
    let photos = [];
    if (photoIds.length) {
      const { data, error: photosErr } = await db.from('checkin_photos')
        .select('id, user_id, venue_id, custom_venue, photo_url, media_urls, caption, title, body, post_type, city_slug, created_at, edited')
        .in('id', photoIds);
      if (photosErr) throw photosErr;
      photos = data || [];
    }

    // Build a map keyed by post_id
    const byId = {};
    photos.forEach(p => { byId[`photo-${p.id}`] = p; });

    // Hydrate profiles + venues
    const userIds  = [...new Set(photos.map(p => p.user_id).filter(Boolean))];
    const venueIds = [...new Set(photos.map(p => p.venue_id).filter(Boolean))];
    const [pRes, vRes] = await Promise.all([
      userIds.length
        ? db.from('profiles').select('id, display_name, avatar_emoji, avatar_url, username, is_official').in('id', userIds)
        : Promise.resolve({ data: [] }),
      venueIds.length
        ? db.from('venues').select('id, name, neighborhood').in('id', venueIds)
        : Promise.resolve({ data: [] }),
    ]);
    if (pRes.error) throw pRes.error;
    const pMap = {}; (pRes.data || []).forEach(p => pMap[p.id] = p);
    const vMap = {}; (vRes.data || []).forEach(v => vMap[v.id] = v);

    return saves.map(s => {
      const r = byId[s.post_id];
      if (!r) return null;
      return {
        id:           `photo-${r.id}`,
        post_id_raw:  r.id,
        type:         r.post_type === 'editorial' ? 'editorial'
                    : r.post_type === 'text'      ? 'text'
                    :                               'photo',
        user_id:      r.user_id,
        venue_id:     r.venue_id,
        photo_url:    r.photo_url,
        media_urls:   Array.isArray(r.media_urls) ? r.media_urls : (r.photo_url ? [r.photo_url] : []),
        caption:      r.caption || '',
        title:        r.title || null,
        body:         r.body || null,
        edited:       !!r.edited,
        venue_name:   vMap[r.venue_id]?.name || r.custom_venue || null,
        neighborhood: vMap[r.venue_id]?.neighborhood || null,
        created_at:   r.created_at,
        profile:      pMap[r.user_id] || null,
        savedAt:      s.created_at,
      };
    }).filter(Boolean);
  } catch(e) { console.error('fetchMySavedPosts:', e); return null; }
}

async function toggleLike(postId, postType, userId) {
  try {
    const session = getSession();
    const client = session?.access_token
      ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
          global: { headers: { Authorization: `Bearer ${session.access_token}` } }
        })
      : db;
    // Check if already liked
    // PostgREST reports failures in the result's error field, it does not
    // throw — read it on every step before claiming a state change
    // (Sofia 2026-10-29, flagged by Theo 2026-10-29: this was the next
    // unread-error member of the phantom-success family fixed for
    // check-ins, follows, settings, favorites and post saves). A rejected
    // write used to fire like_toggled/post_liked and return a success
    // shape, so doToggleLike flipped the heart and the count for a write
    // that never landed.
    const { data: existing, error: lookupError } = await client.from('social_likes')
      .select('id')
      .eq('post_id', postId)
      .eq('post_type', postType)
      .eq('user_id', userId)
      .maybeSingle();
    if (lookupError) return { error: lookupError.message };
    if (existing) {
      const { error } = await client.from('social_likes').delete().eq('id', existing.id);
      if (error) return { error: error.message };
      track('like_toggled', { post_type: postType, liked: false });
      return { liked: false };
    } else {
      const { error } = await client.from('social_likes').insert({ post_id: postId, post_type: postType, user_id: userId });
      if (error) return { error: error.message };
      // Loops: post_liked — fire for the liker (could trigger "your community is active" campaigns)
      sendLoopsEvent('post_liked', { postId, postType });
      track('like_toggled', { post_type: postType, liked: true });
      return { liked: true };
    }
  } catch(e) { console.error('toggleLike:', e); return null; }
}

// ── NOTIFICATIONS (table-backed, with read state) ─────
// Returns the user's most recent notifications, hydrated with the actor's
// profile. [] = none (or signed out); null = the read FAILED.
async function fetchMyNotifications(limit = 50) {
  if (!currentUser) return [];
  try {
    const { data, error } = await db.from('notifications')
      .select('id, actor_id, type, post_id, post_type, preview, title, url, created_at, read_at')
      .eq('user_id', currentUser.id)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    if (!data?.length) return [];
    const actorIds = [...new Set(data.map(n => n.actor_id).filter(Boolean))];
    if (actorIds.length) {
      const { data: profiles, error: profErr } = await db.from('profiles')
        .select('id, display_name, avatar_emoji, avatar_url, username, is_official')
        .in('id', actorIds);
      if (profErr) throw profErr;
      const pMap = {};
      (profiles || []).forEach(p => { pMap[p.id] = p; });
      data.forEach(n => { n.actor = pMap[n.actor_id] || null; });
    }
    return data;
  } catch (e) { console.warn('fetchMyNotifications error', e); return null; }
}

async function fetchUnreadNotificationCount() {
  if (!currentUser) return 0;
  try {
    const { count, error } = await db.from('notifications')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', currentUser.id)
      .is('read_at', null);
    if (error) throw error;
    return count || 0;
  } catch (e) { return null; } // failed, not "nothing unread"
}

async function markAllNotificationsRead() {
  if (!currentUser) return false;
  try {
    await db.rpc('mark_all_notifications_read');
    return true;
  } catch (e) { return false; }
}

// Clears the iOS app-icon badge by asking the server to send a silent
// badge-only APNs push (badge: 0) to this user's own devices — no native
// code needed. Fire-and-forget; no-op for users without iOS push tokens.
function clearPushBadge() {
  if (!_accessToken) return;
  if (!/iPad|iPhone|iPod/.test(navigator.userAgent)) return;
  fetch('/api/clear-badge', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${_accessToken}` },
  }).catch(() => {});
}

// ── ACTIVITY NOTIFICATIONS (legacy — kept for backwards compat) ─────
// Fetch likes and comments on the current user's posts
async function fetchMyPostActivity(userId) {
  try {
    // Get all post IDs owned by this user from activity_feed, checkin_photos, check_ins
    const [af, cp, ci] = await Promise.all([
      db.from('activity_feed').select('id').eq('user_id', userId),
      db.from('checkin_photos').select('id').eq('user_id', userId),
      db.from('check_ins').select('id, venue_id').eq('user_id', userId),
    ]);
    const myPostIds = new Set();
    (af.data || []).forEach(r => myPostIds.add('activity-' + r.id));
    (cp.data || []).forEach(r => myPostIds.add('photo-' + r.id));
    (ci.data || []).forEach(r => myPostIds.add('going-' + r.id));
    if (!myPostIds.size) return [];

    const postIdArr = [...myPostIds];
    // Fetch likes on my posts (not by me)
    const { data: likes } = await db.from('social_likes')
      .select('id, post_id, post_type, user_id, created_at')
      .in('post_id', postIdArr)
      .neq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(50);

    // Fetch comments on my posts (not by me)
    const { data: comments } = await db.from('social_comments')
      .select('id, post_id, post_type, user_id, text, created_at')
      .in('post_id', postIdArr)
      .neq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(50);

    // Fetch profiles for all users involved
    const userIds = [...new Set([...(likes||[]).map(l=>l.user_id), ...(comments||[]).map(c=>c.user_id)])];
    const profiles = {};
    if (userIds.length) {
      const { data: pdata } = await db.from('profiles').select('id, display_name, avatar_emoji, avatar_url, is_official').in('id', userIds);
      (pdata || []).forEach(p => { profiles[p.id] = p; });
    }

    // Merge into unified list sorted by time
    const items = [];
    (likes || []).forEach(l => items.push({ type: 'like', ...l, profile: profiles[l.user_id] || {} }));
    (comments || []).forEach(c => items.push({ type: 'comment', ...c, profile: profiles[c.user_id] || {} }));
    items.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return items.slice(0, 50);
  } catch(e) { console.error('fetchMyPostActivity:', e); return []; }
}

// ── SOCIAL FEED ────────────────────────────────────────
// Fetches a city-wide social feed merging photos, check-ins,
// reviews, and going-tonight activity. Following-first ordering
// is applied client-side after the parallel fetches.
async function fetchSocialFeed(citySlug, followingIds = [], limit = 60) {
  try {
    // Parallel fetch all four sources
    const [photosRes, activityRes, goingRes] = await Promise.allSettled([
      // 1. Posts (city-wide, all time — newest first up to `limit`). post_type
      //    covers photo / text / editorial. Friends-only posts get filtered
      //    client-side (followingIds drives it).
      db.from('checkin_photos')
        .select('id, user_id, venue_id, custom_venue, photo_url, media_urls, media_captions, caption, title, body, post_type, city_slug, pinned_until, edited, visibility, created_at')
        .eq('city_slug', citySlug)
        .order('created_at', { ascending: false })
        .limit(limit),

      // 2. Activity feed (check-ins, reviews, favorites) for THIS city.
      // activity_feed has no city column, and this query used to carry no
      // city filter at all — every city's social feed received the same
      // latest-60 activity rows from all cities (live-verified Sofia
      // 2026-11-07: an Austin check-in at Flightpath Coffeehouse sat in
      // the unfiltered set served to San Diego, Los Angeles, and every
      // other city, contradicting the feed's own "what's happening in
      // your city" promise and its city-keyed cache guard). Scope it
      // server-side with an inner join on the venue's city. Rows whose
      // venue was deleted drop out — they cannot be attributed to any
      // city, and a city feed is the wrong place for them.
      db.from('activity_feed')
        .select('id, user_id, activity_type, venue_id, venue_name, neighborhood, meta, created_at, venues!inner(city_slug)')
        .in('activity_type', ['check_in', 'review', 'favorite', 'tagged_at'])
        .eq('venues.city_slug', citySlug)
        .order('created_at', { ascending: false })
        .limit(limit),

      // 3. Going tonight (today only). Anonymous rows (user_id null — demo
      // badge-count seeds) are excluded: a feed card needs an author, otherwise
      // it renders as "Someone checked in". They still count toward fire badges.
      db.from('check_ins')
        .select('id, user_id, venue_id, city_slug, created_at')
        .eq('city_slug', citySlug)
        .eq('date', localDateKey())
        .not('user_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(40),
    ]);

    // PostgREST failures RESOLVE with { data: null, error } — they do not
    // reject, so allSettled reports them as "fulfilled" and the old code
    // silently turned a failed posts read into an empty feed, which
    // loadSocialFeed then painted as "Follow people to see their
    // activity" / "Be the first in {city}" (Sofia 2026-11-07). The posts
    // query is this feed's primary source: its failure fails the load
    // (null, gated in loadSocialFeed). The activity / going sources are
    // supplementary and stay best-effort below.
    if (photosRes.status !== 'fulfilled' || photosRes.value.error) {
      if (photosRes.status === 'fulfilled') console.error('fetchSocialFeed posts error', photosRes.value.error);
      return null;
    }

    const photos   = photosRes.status   === 'fulfilled' ? (photosRes.value.data   || []) : [];
    const activity = activityRes.status === 'fulfilled' ? (activityRes.value.data || []) : [];
    const going    = goingRes.status    === 'fulfilled' ? (goingRes.value.data    || []) : [];

    // Nothing to show AND a supplementary read failed: we don't know that the
    // city is quiet, so this is a failed load, not "Be the first in {city}".
    const readFailed = r => r.status !== 'fulfilled' || !!r.value.error;
    if (!photos.length && !activity.length && !going.length && (readFailed(activityRes) || readFailed(goingRes))) return null;

    // Collect all unique user IDs and venue IDs across all sources up-front so
    // the two enrichment queries can fire in parallel instead of sequentially.
    const allUserIds = [...new Set([
      ...photos.map(r => r.user_id),
      ...activity.map(r => r.user_id),
      ...going.map(r => r.user_id),
    ].filter(Boolean))];

    const venueIds = [...new Set([
      ...going.map(r => r.venue_id),
      ...photos.map(r => r.venue_id),
    ].filter(Boolean))];

    // Fetch profiles + venue names in one parallel round-trip. Both are
    // independent of each other — running them sequentially wastes ~50–150ms
    // on every feed load (one extra DB RTT per open).
    const [profilesRes, venuesRes] = await Promise.all([
      allUserIds.length
        ? db.from('profiles')
            .select('id, display_name, avatar_emoji, avatar_url, username, is_official')
            .in('id', allUserIds)
        : Promise.resolve({ data: [] }),
      venueIds.length
        ? db.from('venues')
            .select('id, name, neighborhood')
            .in('id', venueIds)
        : Promise.resolve({ data: [] }),
    ]);

    // Without authors every card reads "Someone": fail the load instead.
    if (profilesRes.error) { console.error('fetchSocialFeed profiles error', profilesRes.error); return null; }

    const pMap = {};
    (profilesRes.data || []).forEach(p => { pMap[p.id] = p; });
    // Fetch venue names for posts + going-tonight. checkin_photos/check_ins
    // don't denormalize the venue name, so without this a post whose venue isn't
    // in the currently-loaded city renders as "a spot" in the feed.
    const vMap = {};
    (venuesRes.data || []).forEach(v => { vMap[v.id] = v; });

    // Normalise into a unified shape
    const followSet = new Set(followingIds);

    // Filter out 'friends'-only posts the current viewer can't see.
    // Visible if: it's the viewer's own post, OR the viewer follows the author.
    const myId = currentUser?.id || null;
    const visiblePhotos = photos.filter(r => {
      if (r.visibility !== 'friends') return true;
      if (r.user_id === myId) return true;
      return followSet.has(r.user_id);
    });

    const items = [
      // Posts (photo / text / editorial — all live in checkin_photos)
      ...visiblePhotos.map(r => ({
        id:             `photo-${r.id}`,
        post_id_raw:    r.id,
        type:           r.post_type === 'editorial' ? 'editorial'
                      : r.post_type === 'text'      ? 'text'
                      :                               'photo',
        user_id:        r.user_id,
        venue_id:       r.venue_id,
        photo_url:      r.photo_url,
        media_urls:     Array.isArray(r.media_urls) ? r.media_urls : (r.photo_url ? [r.photo_url] : []),
        media_captions: Array.isArray(r.media_captions) ? r.media_captions : null,
        caption:        r.caption || '',
        title:          r.title || null,
        body:           r.body || null,
        pinned_until:   r.pinned_until || null,
        edited:         !!r.edited,
        visibility:     r.visibility || 'public',
        venue_name:     vMap[r.venue_id]?.name || r.custom_venue || null,
        neighborhood:   vMap[r.venue_id]?.neighborhood || null,
        created_at:     r.created_at,
        profile:        pMap[r.user_id] || null,
        isFollowing:    followSet.has(r.user_id),
      })),

      // Activity feed events (dedupe check-ins that also have a photo)
      ...activity.map(r => ({
        id:          `activity-${r.id}`,
        type:        r.activity_type,  // 'check_in' | 'review' | 'favorite'
        user_id:     r.user_id,
        venue_id:    r.venue_id,
        venue_name:  r.venue_name,
        neighborhood: r.neighborhood,
        meta:        r.meta || {},
        created_at:  r.created_at,
        profile:     pMap[r.user_id] || null,
        isFollowing: followSet.has(r.user_id),
      })),

      // Going tonight
      ...going.map(r => ({
        id:          `going-${r.id}`,
        type:        'going_tonight',
        user_id:     r.user_id,
        venue_id:    r.venue_id,
        venue_name:  vMap[r.venue_id]?.name || null,
        neighborhood: vMap[r.venue_id]?.neighborhood || null,
        created_at:  r.created_at,
        profile:     pMap[r.user_id] || null,
        isFollowing: followSet.has(r.user_id),
      })),
    ];

    // Remove current user's own activity (they see it in their profile)
    // Actually keep it — seeing yourself in the city feed is a nice touch

    // Dedupe by (user, venue, day). A single check-in can surface from up to
    // three sources at once: a photo post, the check_ins table ("going_tonight"),
    // and the activity_feed row. Prefer photo > going_tonight > check_in so the
    // user only ever sees one card.
    const keyOf = (i) => `${i.user_id}-${i.venue_id}-${i.created_at?.slice(0,10)}`;
    // A photo OR a venue-tagged text check-in (e.g. a tag-only check-in with no
    // photo) both represent the same real-world check-in, so either should
    // suppress the plain going_tonight / check_in duplicate row for that visit.
    const postKeys  = new Set(items.filter(i => (i.type === 'photo' || i.type === 'text') && i.venue_id).map(keyOf));
    const goingKeys = new Set(items.filter(i => i.type === 'going_tonight').map(keyOf));
    const deduped = items.filter(i => {
      if (i.type === 'photo') return true;
      const k = keyOf(i);
      // going_tonight loses to a photo / text post of the same check-in
      if (i.type === 'going_tonight') return !postKeys.has(k);
      // check_in (activity_feed) loses to either a post or a going_tonight
      if (i.type === 'check_in') return !postKeys.has(k) && !goingKeys.has(k);
      return true;
    });

    // Sort: following first, then by recency within each group
    deduped.sort((a, b) => {
      if (a.isFollowing && !b.isFollowing) return -1;
      if (!a.isFollowing && b.isFollowing) return 1;
      return new Date(b.created_at) - new Date(a.created_at);
    });

    return deduped.slice(0, limit);
  } catch(e) {
    console.error('fetchSocialFeed error', e);
    return null; // failed, not empty — loadSocialFeed gates on null
  }
}

// ── CURATED LISTS ─────────────────────────────────────
async function fetchUserLists(userId) {
  try {
    // null = the read FAILED (the Lists tab shows a retry, not "No lists yet")
    const { data, error } = await db.from('user_lists')
      .select('*, list_items(count)')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false });
    if (error) { console.warn('fetchUserLists error', error); return null; }
    return data || [];
  } catch(e) { console.warn('fetchUserLists error', e); return null; }
}

async function createList(title, description, emoji) {
  if (!currentUser) return null;
  const { data, error } = await db.from('user_lists')
    .insert({
      user_id: currentUser.id,
      title,
      description: description || null,
      cover_emoji: emoji || '\uD83C\uDF78',
    })
    .select()
    .single();
  if (error) { console.error('createList error', error); return null; }
  return data;
}

async function fetchListDetail(listId) {
  try {
    const { data: list, error: listErr } = await db.from('user_lists')
      .select('*, profiles(display_name, avatar_url)')
      .eq('id', listId)
      .single();
    if (listErr || !list) {
      // Retry without join in case profiles relation fails
      const { data: listOnly } = await db.from('user_lists')
        .select('*')
        .eq('id', listId)
        .single();
      if (!listOnly) return null;
      Object.assign(listOnly, { profiles: null });
      const { data: items } = await db.from('list_items')
        .select('*, venues(id, name, neighborhood, cuisine, photo_url, deals, days)')
        .eq('list_id', listId)
        .order('position');
      listOnly.items = items || [];
      return listOnly;
    }
    const { data: items } = await db.from('list_items')
      .select('*, venues(id, name, neighborhood, cuisine, photo_url, deals, days)')
      .eq('list_id', listId)
      .order('position');
    list.items = items || [];
    return list;
  } catch(e) { console.error('fetchListDetail error:', e); return null; }
}

async function addToList(listId, venueId, note) {
  const { data: items } = await db.from('list_items')
    .select('position')
    .eq('list_id', listId)
    .order('position', { ascending: false })
    .limit(1);
  const nextPos = items?.length ? (items[0].position + 1) : 0;
  const { error } = await db.from('list_items')
    .insert({ list_id: listId, venue_id: venueId, note: note || null, position: nextPos });
  if (!error) {
    await db.from('user_lists').update({ updated_at: new Date().toISOString() }).eq('id', listId);
  }
  return !error;
}

async function removeFromList(listId, venueId) {
  const { error } = await db.from('list_items')
    .delete()
    .eq('list_id', listId)
    .eq('venue_id', venueId);
  return !error;
}

// null = either read FAILED. The second matters as much as the first: without
// it every list shows "+", and a tap adds the venue to a list twice.
async function fetchListsContainingVenue(venueId) {
  if (!currentUser) return [];
  try {
    const { data: lists, error: listsErr } = await db.from('user_lists')
      .select('id, title, cover_emoji')
      .eq('user_id', currentUser.id)
      .order('updated_at', { ascending: false });
    if (listsErr) throw listsErr;
    if (!lists?.length) return [];
    const { data: items, error: itemsErr } = await db.from('list_items')
      .select('list_id')
      .eq('venue_id', venueId)
      .in('list_id', lists.map(l => l.id));
    if (itemsErr) throw itemsErr;
    const inSet = new Set((items || []).map(i => i.list_id));
    return lists.map(l => ({ ...l, hasVenue: inSet.has(l.id) }));
  } catch(e) { console.warn('fetchListsContainingVenue error', e); return null; }
}

async function toggleListSave(listId) {
  if (!currentUser) return;
  const { data: existing } = await db.from('list_saves')
    .select('id')
    .eq('user_id', currentUser.id)
    .eq('list_id', listId)
    .maybeSingle();
  if (existing) {
    await db.from('list_saves').delete().eq('id', existing.id);
    return false;
  } else {
    await db.from('list_saves').insert({ user_id: currentUser.id, list_id: listId });
    return true;
  }
}

async function deleteList(listId) {
  if (!currentUser) return false;
  const { error } = await db.from('user_lists')
    .delete()
    .eq('id', listId)
    .eq('user_id', currentUser.id);
  return !error;
}

// ── CHECK-IN MAP DATA ─────────────────────────────────
// check_ins has NO foreign key to profiles, so an embedded `profiles(...)`
// select fails with PGRST200 and returns no rows (found 2026-12-12: the
// venue-sheet "who's here" line and the Share "Out tonight" strip had read
// [] since they shipped). Profiles are attached with a second query instead.
async function _attachCheckinProfiles(rows) {
  const ids = [...new Set((rows || []).map(r => r.user_id).filter(Boolean))];
  if (!ids.length) return rows || [];
  const { data, error } = await db.from('profiles')
    .select('id, display_name, avatar_url, avatar_emoji, is_public').in('id', ids);
  if (error) throw error;
  const byId = {};
  (data || []).forEach(p => { byId[p.id] = p; });
  return rows.map(r => Object.assign({}, r, { profiles: byId[r.user_id] || null }));
}

// Tonight's user-attributed check-ins in a city, with profiles. Private
// profiles (is_public = false) are dropped unless they're you: private is
// owner-only (Item 8), so they're neither named nor counted to others.
async function fetchTodayCheckInsWithProfiles(citySlug) {
  const today = localDateKey();
  try {
    const { data, error } = await db.from('check_ins')
      .select('venue_id, user_id, created_at')
      .eq('city_slug', citySlug)
      .eq('date', today)
      .not('user_id', 'is', null);
    if (error) throw error;
    const rows = await _attachCheckinProfiles(data || []);
    const me = typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null;
    return rows.filter(r => r.user_id === me || (r.profiles && r.profiles.is_public !== false));
  } catch(e) { console.warn('fetchTodayCheckInsWithProfiles error', e); return null; } // null = read FAILED; [] = nobody is out tonight
}

// People on the map (item 11): recent user check-ins in a city since `sinceIso`,
// newest first, with the poster's public profile fields. Tri-state: null =
// the read FAILED (the map shows nothing new and keeps quiet), [] = nobody.
// The privacy filter (private profiles never shown to others) and the
// "people you follow" scope are applied by the caller, mapPeopleVisible().
async function fetchMapCheckIns(citySlug, sinceIso) {
  try {
    const { data, error } = await db.from('check_ins')
      .select('venue_id, user_id, created_at')
      .eq('city_slug', citySlug)
      .gte('created_at', sinceIso)
      .not('user_id', 'is', null)
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) throw error;
    return await _attachCheckinProfiles(data || []);
  } catch (e) { console.warn('fetchMapCheckIns error', e); return null; }
}

// ════════════════════════════════════════════════════════
// REFERRAL SYSTEM (the weekly giveaway it originally fed was retired 2026-09-29)
// ════════════════════════════════════════════════════════

const PENDING_REFERRAL_KEY = 'spotd_pending_referral';

// Capture ?ref= from the URL on first load and stash it for the signup step.
// Sign-in is deferred (browse-first onboarding), so the code is kept in
// localStorage as well as sessionStorage: a visitor who lands on a ?ref=
// link and signs up in a later session is still credited.
function _isReferralCode(code) { return /^[A-Z0-9]{6}$/.test(String(code || '')); }
function captureReferralFromURL() {
  try {
    const params = new URLSearchParams(window.location.search);
    const code = (params.get('ref') || '').trim().toUpperCase();
    if (_isReferralCode(code)) {
      setPendingReferralCode(code);
      track('referral_link_landing', { code });
    }
    return getPendingReferralCode();
  } catch(e) { return null; }
}

function getPendingReferralCode() {
  try { return sessionStorage.getItem(PENDING_REFERRAL_KEY) || localStorage.getItem(PENDING_REFERRAL_KEY) || null; } catch(e) { return null; }
}

function setPendingReferralCode(code) {
  try {
    if (!code) {
      sessionStorage.removeItem(PENDING_REFERRAL_KEY);
      localStorage.removeItem(PENDING_REFERRAL_KEY);
    } else {
      sessionStorage.setItem(PENDING_REFERRAL_KEY, String(code).toUpperCase());
      localStorage.setItem(PENDING_REFERRAL_KEY, String(code).toUpperCase());
    }
  } catch(e) {}
}

// Client that carries the signed-in user's JWT, so RLS (auth.uid()) and the
// referral RPCs see the user even if the shared client's session is late.
// Profile stat lists (Item 8, 2026-12-10): followers / following / checkins
// for any user, through the profile_list RPC, which decides privacy
// server-side BEFORE reading rows. Returns { private: true } for a private
// profile the viewer may not see, { private: false, items: [...] }, or null
// when the read FAILED. Sent with the user's JWT so auth.uid() is the viewer.
async function fetchProfileList(userId, kind) {
  try {
    const { data, error } = await _referralClient().rpc('profile_list', { p_user: userId, p_kind: kind });
    if (error || !data) { console.warn('fetchProfileList error', error); return null; }
    return data;
  } catch (e) { return null; }
}
function _referralClient() {
  const session = getSession();
  return session?.access_token
    ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        global: { headers: { Authorization: `Bearer ${session.access_token}` } }
      })
    : db;
}

// Program state for the profile card: { code, signups, signups_month,
// has_referrer, spotd_original_at, period, raffle_entered, metric:'signups',
// badge_at, raffle_at }. Only confirmed referred signups count (corrected
// 2026-12-08); awards (Spotd Original at 3, monthly raffle at 5 in a month)
// are made server-side. null on failure.
async function fetchReferralProgramState() {
  if (!currentUser) return null;
  try {
    const { data, error } = await _referralClient().rpc('referral_program_state');
    if (error) { console.warn('referral_program_state', error); return null; }
    return data || null;
  } catch(e) { return null; }
}

// Log one completed share server-side (analytics only: shares earn nothing).
// Returns the program state.
async function recordReferralShare(method, code) {
  if (!currentUser) return null;
  try {
    const { data, error } = await _referralClient().rpc('record_referral_share', { p_method: method, p_code: code || null });
    if (error) { console.warn('record_referral_share', error); return null; }
    return data || null;
  } catch(e) { return null; }
}

// Apply a stashed referral code to the freshly-signed-up user.
// Looks up the referrer by code, inserts a row in `referrals`, and sets
// profiles.referred_by. Idempotent: safe to call multiple times.
async function applyPendingReferral(newUserId) {
  if (!newUserId) return null;
  const code = getPendingReferralCode();
  if (!code) return null;
  const client = _referralClient();

  try {
    const { data: codeRow, error: codeErr } = await client
      .from('referral_codes')
      .select('user_id')
      .eq('code', code.toUpperCase())
      .maybeSingle();

    if (codeErr || !codeRow) {
      setPendingReferralCode(null);
      return null;
    }
    if (codeRow.user_id === newUserId) {
      setPendingReferralCode(null);
      return null;
    }

    const { error: refErr } = await client.from('referrals').insert({
      referrer_id:        codeRow.user_id,
      referee_id:         newUserId,
      referral_code_used: code.toUpperCase(),
    });

    // Unique violation = already referred; treat as success.
    if (refErr && refErr.code !== '23505') {
      console.warn('applyPendingReferral insert error', refErr);
    }

    if (!refErr || refErr.code === '23505') {
      try {
        await client.from('profiles')
          .update({ referred_by: codeRow.user_id })
          .eq('id', newUserId);
      } catch(e) {}
      if (!refErr) track('referral_applied', { source: 'pending_code', code: code.toUpperCase() });
    }

    setPendingReferralCode(null);
    return codeRow.user_id;
  } catch(e) {
    console.warn('applyPendingReferral error', e);
    return null;
  }
}

async function getMyReferralCode() {
  if (!currentUser) return null;
  try {
    const { data } = await db.from('referral_codes')
      .select('code')
      .eq('user_id', currentUser.id)
      .maybeSingle();
    return data?.code || null;
  } catch(e) { return null; }
}

async function getMyReferralStats() {
  if (!currentUser) return { totalReferred: 0 };
  try {
    const { count: totalReferred } = await _referralClient().from('referrals')
      .select('*', { count: 'exact', head: true })
      .eq('referrer_id', currentUser.id);
    return { totalReferred: totalReferred ?? 0 };
  } catch(e) {
    return { totalReferred: 0 };
  }
}

// ════════════════════════════════════════════════════════
// SIGNUP ATTRIBUTION
// ════════════════════════════════════════════════════════

const PENDING_ATTRIBUTION_KEY = 'spotd_pending_attribution';

function getPendingAttribution() {
  try { return localStorage.getItem(PENDING_ATTRIBUTION_KEY) || sessionStorage.getItem(PENDING_ATTRIBUTION_KEY) || null; } catch(e) { return null; }
}

// ── UTM CAPTURE (marketing attribution) ─────────────────────────────
// Stash first-touch UTMs + landing referrer in sessionStorage on page load so
// they survive until signup (same tab, incl. the OAuth redirect round-trip).
// Best-effort and silent: never throws, never overwrites an existing stash.
const PENDING_UTM_KEY = 'spotd_pending_utm';
const UTM_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];

// First touch across sessions (Item 14, step 3). Sign-in is deferred since
// Phase 6, so most signups happen in a LATER session than the visit that
// carried the UTMs, and the session-only stash was gone by then. The first
// touch is also kept in localStorage for 30 days (written here and by
// js/site-analytics.js on the SEO pages, same key and shape); the
// attribution row uses it first and fills gaps from the session stash.
const FIRST_TOUCH_KEY = 'spotd_first_touch';
const FIRST_TOUCH_TTL_MS = 30 * 864e5;

function _readFirstTouch() {
  try {
    const ft = JSON.parse(localStorage.getItem(FIRST_TOUCH_KEY) || 'null');
    if (!ft || typeof ft !== 'object') return null;
    if (!ft.at || Date.now() - ft.at > FIRST_TOUCH_TTL_MS) return null;
    return ft;
  } catch (e) { return null; }
}

function _ftHasSignal(o) {
  return !!(o && (o.referrer || UTM_PARAMS.some(k => o[k])));
}

function _readPendingUtm() {
  let sess = {};
  try {
    const raw = sessionStorage.getItem(PENDING_UTM_KEY);
    sess = raw ? JSON.parse(raw) : {};
  } catch (e) { sess = {}; }
  const ft = _readFirstTouch();
  if (!ft) return sess;
  const out = { ...sess };
  for (const k of [...UTM_PARAMS, 'referrer', 'landing_page']) {
    if (ft[k]) out[k] = ft[k];   // the earliest touch wins
  }
  return out;
}

function capturePendingUtm() {
  try {
    const q = new URLSearchParams(window.location.search || '');
    const utm = {};
    for (const k of UTM_PARAMS) {
      const v = (q.get(k) || '').trim().slice(0, 200);
      if (v) utm[k] = v;
    }
    // Landing referrer (first-touch): skip empty and same-origin.
    try {
      const r = document.referrer || '';
      if (r) {
        const ru = new URL(r);
        if (ru.origin !== window.location.origin) utm.referrer = r.slice(0, 500);
      }
    } catch (e) {}
    // Landing page: where this session's journey started. Stashed
    // unconditionally (2026-10-14) so EVERY signup can write an
    // attribution row carrying real signal — referrer + landing page —
    // instead of only the UTM-tagged minority.
    utm.landing_page = (window.location.pathname || '/').slice(0, 500);
    // First-touch wins within the tab session: never overwrite.
    if (!sessionStorage.getItem(PENDING_UTM_KEY)) sessionStorage.setItem(PENDING_UTM_KEY, JSON.stringify(utm));
    // Cross-session first touch: write once, keep for 30 days. A touch with
    // no signal (plain direct open) may be replaced by a later touch that has
    // UTMs or an external referrer; a touch with signal is never replaced.
    try {
      const prev = _readFirstTouch();
      if (!prev || (!_ftHasSignal(prev) && _ftHasSignal(utm))) {
        localStorage.setItem(FIRST_TOUCH_KEY, JSON.stringify({ ...utm, at: Date.now() }));
      }
    } catch (e) {}
  } catch (e) { /* best-effort */ }
}

// Run at script parse: window.location + sessionStorage are available this early.
try { capturePendingUtm(); } catch (e) {}

// Source classification for the always-written attribution row. The
// onboarding survey answer is the most specific signal and wins; otherwise a
// signup that arrived via an external referrer or a ?ref= code counts as
// 'referral'; a plain direct arrival is 'web'. All outcomes are inside the
// signup_attributions source CHECK (16 values incl. referral/web).
function resolveAttributionSource(surveySource, utm, hasRefCode) {
  if (surveySource) return surveySource;
  if ((utm && utm.referrer) || hasRefCode) return 'referral';
  return 'web';
}

// Write an attribution row for EVERY signup (2026-10-14). Previously the
// insert was stash-gated: a direct arrival with no UTMs and no survey
// answer wrote no row at all, so those signups were unattributable. The
// row always carries what is genuinely knowable — the survey answer when
// given, the external referrer, the UTMs, and the landing page where the
// session started. Idempotent: PK is user_id, so a second insert (returning
// sign-in, repeat call) hits 23505 and is treated as success — first-touch
// is never overwritten. signup_attributions.source is NOT NULL with a CHECK
// constraint, so the row must always carry a source (see
// resolveAttributionSource; previously missing-source inserts were rejected
// with 23502 and the rows silently lost).
async function applyPendingAttribution(newUserId) {
  if (!newUserId) return null;
  let surveySource = null;
  // Sign-in is deferred (Phase 6), so the onboarding answer can come from an
  // earlier session: localStorage first, the same-tab sessionStorage stash
  // as before.
  try { surveySource = localStorage.getItem(PENDING_ATTRIBUTION_KEY) || sessionStorage.getItem(PENDING_ATTRIBUTION_KEY); } catch(e) {}
  const utm = _readPendingUtm() || {};
  const source = resolveAttributionSource(surveySource, utm, !!getPendingReferralCode());
  const utmKeys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'referrer', 'landing_page'];

  try {
    const row = { user_id: newUserId, source };
    for (const k of utmKeys) {
      if (utm[k]) row[k] = utm[k];
    }
    let { error } = await db.from('signup_attributions').insert(row);
    // The landing_page column lands via sql/add-signup-landing-page.sql;
    // until that migration is applied PostgREST rejects the unknown column
    // (PGRST204). Drop it and retry so the row itself is never lost.
    if (error && error.code === 'PGRST204' && row.landing_page) {
      delete row.landing_page;
      ({ error } = await db.from('signup_attributions').insert(row));
    }
    // 23505 = already recorded; treat as success
    if (error && error.code !== '23505') {
      console.warn('applyPendingAttribution error', error);
    }
  } catch(e) {
    console.warn('applyPendingAttribution exception', e);
  } finally {
    try {
      sessionStorage.removeItem(PENDING_ATTRIBUTION_KEY);
      localStorage.removeItem(PENDING_ATTRIBUTION_KEY);
      sessionStorage.removeItem(PENDING_UTM_KEY);
      localStorage.removeItem(FIRST_TOUCH_KEY);
    } catch(e) {}
  }
  return source;
}

// Has this user already been referred? Used to gate the post-signup
// "Did someone refer you?" modal so it doesn't show for users who came in
// via ?ref=CODE.
async function userHasReferrer(userId) {
  if (!userId) return false;
  try {
    const { data } = await _referralClient().from('referrals')
      .select('referee_id')
      .eq('referee_id', userId)
      .maybeSingle();
    return !!data;
  } catch(e) { return false; }
}

// Apply a referral code typed in by the user post-signup (from the
// "Did someone refer you?" modal or the profile-tile fallback).
// Returns { ok, error, referrerId }.
async function applyReferralCodeManually(code, source) {
  if (!currentUser) return { ok: false, error: 'Not signed in' };
  const clean = String(code || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(clean)) return { ok: false, error: 'Code should be 6 letters/numbers' };
  const client = _referralClient();

  try {
    const { data: codeRow } = await client.from('referral_codes')
      .select('user_id')
      .eq('code', clean)
      .maybeSingle();
    if (!codeRow) return { ok: false, error: "We couldn't find that code" };
    if (codeRow.user_id === currentUser.id) return { ok: false, error: "Can't use your own code" };

    const { error: refErr } = await client.from('referrals').insert({
      referrer_id:        codeRow.user_id,
      referee_id:         currentUser.id,
      referral_code_used: clean,
    });
    if (refErr && refErr.code !== '23505') {
      return { ok: false, error: refErr.message || 'Could not save referral' };
    }
    if (refErr && refErr.code === '23505') {
      return { ok: false, error: 'You already entered a referral code' };
    }

    // Mirror onto profiles.referred_by for fast lookup
    try {
      await client.from('profiles')
        .update({ referred_by: codeRow.user_id })
        .eq('id', currentUser.id);
    } catch(e) {}
    setPendingReferralCode(null);

    track('referral_applied', { source: source || 'manual_modal', code: clean });
    return { ok: true, referrerId: codeRow.user_id };
  } catch(e) {
    return { ok: false, error: e.message || 'Unexpected error' };
  }
}
