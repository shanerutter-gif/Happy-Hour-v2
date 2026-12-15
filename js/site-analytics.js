/* site-analytics.js — lightweight first-party telemetry for the PUBLIC SITE
 * (SSR venue/city pages, the /spots directory, static blog posts, and the
 * marketing/legal pages). These pages do NOT load js/db.js, so this is their
 * only path into our own analytics backend (/api/track-event → analytics_events).
 *
 * It is deliberately tiny, dependency-free, and defensive: every path is wrapped
 * so it can never break a page or hurt SEO. It shares the SAME visitor/session
 * ids as the app (js/db.js) so a visitor's pre-signup journey across the SEO
 * pages and the app stitches into one timeline.
 *
 * Captures: page_view (with referrer + UTM + device), outbound link clicks, and
 * CTA clicks (anything with [data-track] or an "open in app"/app-store link).
 * Bots are skipped client-side (and again server-side in /api/track-event).
 */
(function () {
  'use strict';

  // Shared id keys — MUST match js/db.js so the journey is one identity.
  var VID_KEY = 'spotd_vid';      // persistent visitor id (localStorage)
  var SID_KEY = 'spotd_ae_sid';   // per-tab session id (sessionStorage)
  // Innocuous alias of /api/track-event — the literal name matched EasyPrivacy-
  // style "track" filter patterns, so content blockers were killing the request.
  var ENDPOINT = '/api/vibe';

  function isBot() {
    try {
      if (navigator.webdriver) return true;
      return /bot|crawl|spider|slurp|mediapartners|googlebot|bingpreview|adsbot|headless|lighthouse|pagespeed|gtmetrix|pingdom|uptime|facebookexternalhit|embedly|quora|whatsapp|telegram|slackbot|discordbot|preview|scrapy|python-requests|axios|curl|wget|phantomjs/i.test(navigator.userAgent || '');
    } catch (e) { return false; }
  }
  // Respect Do-Not-Track and the consent gate (js/consent.js). DNT is turned
  // into a 'denied' state by consent.js; here we only hard-skip obvious bots.
  if (isBot()) return;
  // Internal browsers (?internal=1, set by js/consent.js) send nothing.
  try { if (window.__spotdInternal || localStorage.getItem('spotd_internal') === '1') return; } catch (e) {}

  // Consent state is owned by js/consent.js (window.__spotdConsent). 'unknown'
  // (consent.js absent) falls open so analytics never silently breaks.
  function consentState() {
    try { return window.__spotdConsent || localStorage.getItem('spotd_consent') || 'unknown'; }
    catch (e) { return 'unknown'; }
  }

  function uuid() {
    try { if (self.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) {}
    return 'v_' + Date.now() + '_' + Math.random().toString(36).slice(2);
  }
  function visitorId() {
    try {
      var v = localStorage.getItem(VID_KEY);
      if (!v) { v = uuid(); localStorage.setItem(VID_KEY, v); }
      return v;
    } catch (e) { return null; }
  }
  function existingVisitorId() {
    try { return localStorage.getItem(VID_KEY); } catch (e) { return null; }
  }

  // ── Signed-in identification (Item 14, step 3) ──
  // The app keeps its session in localStorage under this key (js/db.js
  // _storageKey; same origin, so the SEO pages can read it). These pages
  // never loaded the session, so a signed-in user browsing them was always
  // stored as a guest. Send the access token while it's valid; when it has
  // expired these pages can't refresh it (no auth library here), so the
  // batch carries the signed-in claim + user id as a MATCH hint and the
  // user's next accepted batch adopts the rows (api/track-event.js).
  var AUTH_KEY = 'sb-opcskuzbdfrlnyhraysk-auth-token';
  function storedSession() {
    try {
      var s = JSON.parse(localStorage.getItem(AUTH_KEY) || 'null');
      return (s && s.user && s.user.id) ? s : null;
    } catch (e) { return null; }
  }
  function tokenUsable(s) {
    return !!(s && s.access_token && (+s.expires_at || 0) > Date.now() / 1000 + 10);
  }

  // ── First-touch UTMs (Item 14, step 3) ──
  // Same keys and shape as js/db.js (capturePendingUtm): a per-tab stash and a
  // 30-day cross-session first touch, so a visitor who lands on an SEO page
  // from a campaign and signs up days later in the app keeps the UTMs.
  var PENDING_UTM_KEY = 'spotd_pending_utm';
  var FIRST_TOUCH_KEY = 'spotd_first_touch';
  var FT_TTL_MS = 30 * 864e5;
  var UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
  function hasSignal(o) {
    if (!o) return false;
    if (o.referrer) return true;
    for (var i = 0; i < UTM_KEYS.length; i++) if (o[UTM_KEYS[i]]) return true;
    return false;
  }
  function stashFirstTouch() {
    try {
      var q = new URLSearchParams(location.search), t = {};
      UTM_KEYS.forEach(function (k) { var v = (q.get(k) || '').trim().slice(0, 200); if (v) t[k] = v; });
      try {
        var r = document.referrer || '';
        if (r && new URL(r).origin !== location.origin) t.referrer = r.slice(0, 500);
      } catch (e) {}
      t.landing_page = (location.pathname || '/').slice(0, 500);
      if (!sessionStorage.getItem(PENDING_UTM_KEY)) sessionStorage.setItem(PENDING_UTM_KEY, JSON.stringify(t));
      var prev = null;
      try { prev = JSON.parse(localStorage.getItem(FIRST_TOUCH_KEY) || 'null'); } catch (e) {}
      if (prev && (!prev.at || Date.now() - prev.at > FT_TTL_MS)) prev = null;
      if (!prev || (!hasSignal(prev) && hasSignal(t))) {
        t.at = Date.now();
        localStorage.setItem(FIRST_TOUCH_KEY, JSON.stringify(t));
      }
    } catch (e) {}
  }
  stashFirstTouch();
  function sessionId() {
    try {
      var s = sessionStorage.getItem(SID_KEY);
      if (!s) { s = uuid(); sessionStorage.setItem(SID_KEY, s); }
      return s;
    } catch (e) { return null; }
  }
  function device() {
    try {
      var ua = navigator.userAgent || '';
      if (/iPad|Tablet|PlayBook|Silk/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) return 'tablet';
      if (/Mobi|iPhone|iPod|Android.*Mobile|Windows Phone|IEMobile/.test(ua)) return 'mobile';
      return 'desktop';
    } catch (e) { return 'unknown'; }
  }
  function utm() {
    var o = {};
    try {
      var p = new URLSearchParams(location.search);
      ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'].forEach(function (k) {
        var v = p.get(k); if (v) o[k] = String(v).slice(0, 80);
      });
    } catch (e) {}
    return o;
  }

  var buffer = [], timer = null;
  var DEV = device();

  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!buffer.length) return;
    // Consent gate: never send until granted. Hold (capped) while undecided so
    // the landing page_view isn't lost if the visitor accepts; drop if declined.
    var cs = consentState();
    var sess = storedSession();
    var tokOk = tokenUsable(sess);
    if (cs === 'denied') { buffer = []; return; }
    // Signed-in exception, same as the app (js/db.js): an account holder's
    // batch is first-party telemetry and isn't held behind the banner.
    if (cs === 'pending' && !sess) { if (buffer.length > 60) buffer = buffer.slice(-60); return; }
    // If consent.js already counted this page anonymously (visitor accepted the
    // banner mid-page), drop the held landing page_view so it isn't double-counted.
    if (window.__spotdAnonPinged) {
      var dropped = false;
      buffer = buffer.filter(function (e) {
        if (!dropped && e.n === 'page_view') { dropped = true; return false; }
        return true;
      });
      try { window.__spotdAnonPinged = false; } catch (e) {}
      if (!buffer.length) return;
    }
    var batch = buffer; buffer = [];
    var payload;
    try {
      payload = JSON.stringify({
        session_id: sessionId(),
        // The persistent id is only CREATED once consent is granted.
        visitor_id: (cs === 'granted' || cs === 'unknown') ? visitorId() : existingVisitorId(),
        platform: 'web',
        device: DEV,
        surface: 'site',   // the public website pages; the app shell sends 'app'
        auth: sess ? 'signed_in' : 'guest',
        auth_uid: sess ? sess.user.id : undefined,
        events: batch,
      });
    } catch (e) { return; }
    var headers = { 'Content-Type': 'application/json' };
    if (tokOk) headers.Authorization = 'Bearer ' + sess.access_token;
    try {
      fetch(ENDPOINT, { method: 'POST', headers: headers, body: payload, keepalive: true }).catch(function () {});
    } catch (e) {}
  }

  function cap(name, props) {
    if (!name) return;
    try {
      buffer.push({ n: String(name).slice(0, 60), p: props || {}, path: location.pathname, t: Date.now() });
      if (buffer.length >= 15) { flush(); return; }
      if (!timer) timer = setTimeout(flush, 6000);
    } catch (e) {}
  }

  // ── page_view ──
  var pvProps = { device: DEV, title: (document.title || '').slice(0, 120) };
  try { if (document.referrer) pvProps.referrer = document.referrer.slice(0, 300); } catch (e) {}
  var u = utm();
  for (var k in u) pvProps[k] = u[k];
  cap('page_view', pvProps);
  // Tell consent.js the tracker is alive and captured the landing view — it
  // skips its blocked-tracker anonymous fallback ping when this flag is set.
  try { window.__spotdPV = true; } catch (e) {}

  // ── click capture (outbound + CTAs) ──
  document.addEventListener('click', function (e) {
    try {
      var el = e.target && e.target.closest && e.target.closest('a[href], [data-track]');
      if (!el) return;
      var dt = el.getAttribute && el.getAttribute('data-track');
      var href = el.getAttribute && el.getAttribute('href');
      if (dt) { cap('cta_click', { label: String(dt).slice(0, 60), path: location.pathname }); return; }
      if (!href || href.charAt(0) === '#' || /^(javascript|mailto|tel):/i.test(href)) return;
      var isAppStore = /apps\.apple\.com|play\.google\.com/i.test(href);
      var isOutbound = /^https?:\/\//i.test(href) && href.indexOf(location.host) === -1;
      if (isAppStore) cap('app_store_click', { href: href.slice(0, 200) });
      else if (isOutbound) cap('outbound_click', { href: href.slice(0, 200) });
    } catch (err) {}
  }, true);

  // Flush trailing events when the page is hidden / navigated away.
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(); });
  window.addEventListener('pagehide', flush);
  // When the visitor makes a consent choice, flush held events (or drop them).
  document.addEventListener('spotd:consent', function () {
    var cs = consentState();
    if (cs === 'granted') flush();
    else if (cs === 'denied') buffer = [];
  });
})();
