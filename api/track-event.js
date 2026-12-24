// api/track-event.js — batched per-user event ingest for the admin User Activity
// dashboard. The browser tees every track() event here (see captureEvent() in
// js/db.js) in small batches. We insert with the service role key so RLS on
// analytics_events does not block the write.
//
// User attribution is derived SERVER-SIDE from the caller's access token (when
// present) — we never trust a client-supplied user_id, so events can't be
// spoofed onto another account. Guests (no token) are stored with a session_id
// only. Analytics must never disrupt the app: every failure path is swallowed.
//
// ANONYMOUS PINGS (body.anon === true, sent by js/consent.js): a cookieless,
// consent-exempt page_view count for visitors who haven't accepted the consent
// banner (or whose tracker script an ad blocker killed). The client sends NO
// ids and stores nothing; we derive a Plausible-style visitor id server-side —
// sha256(salt | UTC date | IP | UA) — so unique-visitor/session counts still
// work while the id is irreversible and rotates daily. The raw IP is never
// stored. These rows carry props.anon = true and are never identity-stitched.

export const config = { runtime: 'edge' };

const SUPABASE_URL =
  process.env.SUPABASE_URL ||
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  'https://opcskuzbdfrlnyhraysk.supabase.co';
const SERVICE_KEY =
  process.env.SUPABASE_SERVICE_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY;

const MAX_EVENTS = 50; // hard cap per batch

// Internal/founder accounts whose traffic is excluded from analytics entirely
// (GA-style "internal traffic" exclusion) — they test the app constantly and
// would otherwise dominate the dashboard. Their events are never stored.
const INTERNAL_EMAILS = ['shanerutter@gmail.com'];
// Plus-address aliases of internal accounts (shanerutter+qa@gmail.com etc.)
// are test accounts — excluded the same way.
function isInternalEmail(email) {
  if (!email) return false;
  const base = email.replace(/\+[^@]*@/, '@');
  return INTERNAL_EMAILS.includes(email) || INTERNAL_EMAILS.includes(base);
}

// Crawlers / bots / link-preview fetchers — never stored as page_views (they'd
// swamp the site-wide pageview counts). Client-side site-analytics.js also
// self-filters, but Googlebot renders JS, so we filter here too as the
// reliable backstop. Requests dropped here that match the EDGE GATE's lists
// (api/_lib/botgate.js — kept in lockstep) are recorded as a single minimal
// 'bot_hit' row instead, so the admin Bot-vs-Human panel can count blocked
// junk and JS-rendering crawlers without polluting pageview KPIs.
const BOT_RE = /bot|crawl|spider|slurp|mediapartners|googlebot|bingpreview|adsbot|headless|lighthouse|pagespeed|gtmetrix|pingdom|uptime|facebookexternalhit|embedly|quora|whatsapp|telegram|slackbot|discordbot|preview|scrapy|python-requests|axios|node-fetch|go-http|curl|wget|phantomjs/i;

// Mirror of api/_lib/botgate.js ALLOW / BLOCK (same patterns, same order).
const GATE_ALLOW_RE = /(googlebot|bingbot|slurp|duckduckbot|baiduspider|yandexbot|sogou|exabot|oai-searchbot|chatgpt-user|gptbot|perplexitybot|perplexity-user|claudebot|claude-searchbot|claude-user|google-extended|applebot-extended|applebot)/i;
const GATE_BLOCK_RE = /(python-requests|scrapy|aiohttp|httpx\/|wget|curl|go-http-client|\bjava\/\b|libwww-perl|httpunit|nutch|mj12bot|ahrefsbot|semrushbot|dotbot|petalbot|bytespider|serpstat|dataforseo)/i;

// One minimal row per dropped bot batch. Best-effort: any failure is
// swallowed — analytics must never disrupt the app.
async function recordBotHit(req, body, events, ua) {
  try {
    const first = Array.isArray(events) ? events.find(e => e && typeof e.path === 'string') : null;
    const path = first ? first.path.slice(0, 200) : null;
    const plat = typeof body.platform === 'string' ? body.platform.slice(0, 16) : null;
    const row = {
      user_id:    null,
      session_id: null,
      visitor_id: null,
      event_name: 'bot_hit',
      props:      {},
      path,
      platform:   plat,
      device:     typeof body.device === 'string' ? body.device.slice(0, 16) : null,
      surface:    (body.surface === 'app' || body.surface === 'site') ? body.surface
                    : (plat === 'ios_app' || !path || path === '/') ? 'app' : 'site',
      country:    req.headers.get('x-vercel-ip-country') || null,
      user_agent: String(ua || '').slice(0, 300),
      created_at: new Date().toISOString(),
    };
    await fetch(`${SUPABASE_URL}/rest/v1/analytics_events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(row),
    });
  } catch (e) { /* best-effort */ }
}

export default async function handler(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 200, headers: cors() });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if (!SERVICE_KEY) return json({ error: 'Missing service key' }, 500);

  const ua = req.headers.get('user-agent') || '';

  let body;
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }

  // Drop crawler/bot traffic as page_views — but record gate-relevant drops
  // (empty UA, gate blocklist signatures, gate allowlist crawlers) as one
  // bot_hit row so the Bot-vs-Human dashboard can count them.
  if (BOT_RE.test(ua)) {
    if (!ua.trim() || GATE_ALLOW_RE.test(ua) || GATE_BLOCK_RE.test(ua)) {
      await recordBotHit(req, body, Array.isArray(body.events) ? body.events : [], ua);
    }
    return json({ ok: true, bot: true, inserted: 0 });
  }

  const events = Array.isArray(body.events) ? body.events : [];
  if (!events.length) return json({ ok: true, inserted: 0 });

  // ── Anonymous cookieless ping (consent-exempt aggregate counting) ──
  if (body.anon === true) return handleAnonPing(req, body, events, ua);

  // Trusted user id from the bearer token (if any). Never from the body.
  let userId = null, userEmail = null;
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (token) {
    try {
      const u = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${token}` },
      });
      if (u.ok) {
        const j = await u.json();
        userId    = j && j.id ? j.id : null;
        userEmail = j && j.email ? String(j.email).toLowerCase() : null;
      }
    } catch { /* treat as guest */ }
  }

  // Drop internal/founder traffic — don't even store it.
  if (isInternalEmail(userEmail)) {
    // Rows this internal user sent earlier WITHOUT an accepted token (stored
    // unidentified, hint = their id) are internal too: remove them rather
    // than leave them counted as guest traffic (Item 14, step 3).
    if (userId) {
      try {
        await fetch(`${SUPABASE_URL}/rest/v1/analytics_events?user_id=is.null&props->>_auth_uid=eq.${encodeURIComponent(userId)}`, {
          method: 'DELETE',
          headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Prefer: 'return=minimal' },
        });
      } catch (e) { /* best-effort */ }
    }
    return json({ ok: true, excluded: true, inserted: 0 });
  }

  const sid  = typeof body.session_id === 'string' ? body.session_id.slice(0, 64) : null;
  const vid  = typeof body.visitor_id === 'string' ? body.visitor_id.slice(0, 64) : null;
  const plat = typeof body.platform === 'string' ? body.platform.slice(0, 16) : null;
  const dev  = typeof body.device === 'string' ? body.device.slice(0, 16) : null;
  const surf = (body.surface === 'app' || body.surface === 'site') ? body.surface : null;
  // Geo from Vercel's edge request headers (free, no IP stored).
  const country = req.headers.get('x-vercel-ip-country') || null;
  const now  = Date.now();

  // "Signed in but unidentified" (Item 14, step 3). The client says whether it
  // holds a session (body.auth) and which user it believes that is
  // (body.auth_uid). Neither is ever trusted to SET user_id. When the batch
  // isn't attributed, the rows are marked so the dashboard can tell
  // "nobody signed in" from "signed in, token missing/rejected", and the
  // claimed id is kept as a match hint for the backfill below.
  let authMark = null, authHint = null;
  if (!userId) {
    if (token) authMark = 'token_rejected';
    else if (body.auth === 'signed_in') authMark = 'no_token';
    if (authMark && typeof body.auth_uid === 'string' && UUID_RE.test(body.auth_uid)) authHint = body.auth_uid.toLowerCase();
  }

  const rows = events.slice(0, MAX_EVENTS).map(e => ({
    user_id:    userId,
    session_id: sid,
    visitor_id: vid,
    event_name: String((e && (e.n || e.event_name)) || '').slice(0, 60),
    props:      withAuthMark((e && e.p && typeof e.p === 'object') ? e.p : {}, authMark, authHint),
    path:       (e && typeof e.path === 'string') ? e.path.slice(0, 200) : null,
    platform:   plat,
    device:     dev,
    surface:    surf,
    country:    country,
    user_agent: ua.slice(0, 300),
    created_at: new Date((e && typeof e.t === 'number') ? e.t : now).toISOString(),
  })).filter(r => r.event_name);

  if (!rows.length) return json({ ok: true, inserted: 0 });

  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/analytics_events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(rows),
    });
    if (!r.ok) {
      const t = await r.text();
      console.error('[track-event] insert failed', r.status, t.slice(0, 300));
      return json({ error: 'insert failed' }, r.status);
    }

    // Identity stitching: whenever an AUTHENTICATED batch arrives with a
    // visitor_id, backfill that visitor's earlier ANONYMOUS rows (same
    // visitor_id, no user_id) onto their account so the full pre-signup journey
    // is attributed. Triggering on any attributed batch (not a specific
    // "identify" event) makes this robust to client token-timing — the first
    // batch sent after auth completes does the stitch. Idempotent (only touches
    // null-user rows) and bounded to 30 days (avoids a long-shared device's history).
    if (userId && vid) {
      try {
        const since = new Date(now - 30 * 864e5).toISOString();
        await fetch(`${SUPABASE_URL}/rest/v1/analytics_events?visitor_id=eq.${encodeURIComponent(vid)}&user_id=is.null&created_at=gte.${since}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            apikey: SERVICE_KEY,
            Authorization: `Bearer ${SERVICE_KEY}`,
            Prefer: 'return=minimal',
          },
          body: JSON.stringify({ user_id: userId }),
        });
      } catch (e) { /* best-effort stitch */ }
    }

    // Adopt this user's own unidentified rows: rows a signed-in client sent
    // without an accepted token (expired at launch, SEO pages, page hidden
    // mid-refresh) that named THIS user as the hint. The assignment is driven
    // by the validated token above, never by the hint, so a row claiming
    // someone else can only be adopted by that person. 30-day bound.
    if (userId) {
      try {
        const since = new Date(now - 30 * 864e5).toISOString();
        await fetch(`${SUPABASE_URL}/rest/v1/analytics_events?user_id=is.null&props->>_auth_uid=eq.${encodeURIComponent(userId)}&created_at=gte.${since}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            apikey: SERVICE_KEY,
            Authorization: `Bearer ${SERVICE_KEY}`,
            Prefer: 'return=minimal',
          },
          body: JSON.stringify({ user_id: userId }),
        });
      } catch (e) { /* best-effort adopt */ }
    }

    return json({ ok: true, inserted: rows.length });
  } catch (e) {
    console.error('[track-event] error', e && e.message);
    return json({ error: e && e.message }, 500);
  }
}

// Adds the unidentified-sign-in marker to one event's props (no-op when the
// batch was attributed or the client claimed no session).
function withAuthMark(p, mark, hint) {
  if (!mark) return p;
  const out = { ...p, _auth: mark };
  if (hint) out._auth_uid = hint;
  return out;
}

// Anonymous ping insert: no client ids, no auth, no stitching. Visitor identity
// is a daily-rotating salted hash of IP+UA (computed here, raw IP discarded) —
// enough for distinct-visitor/session KPIs, useless for tracking an individual.
const ANON_MAX_EVENTS = 10;
const ANON_ALLOWED = new Set(['page_view', 'outbound_click', 'cta_click', 'app_store_click', 'venue_impressions', 'venue_view', 'venue_directions']);

// Venue impression / detail-view props (js/impressions.js) are rebuilt from a
// strict shape so the anonymous path can't be used to stuff arbitrary JSON.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function venueProps(name, p) {
  p = (p && typeof p === 'object') ? p : {};
  const src = typeof p.src === 'string' ? p.src.slice(0, 24) : null;
  const city = typeof p.city === 'string' ? p.city.slice(0, 40) : null;
  const out = {};
  if (src) out.src = src;
  if (city) out.city = city;
  if (name === 'venue_impressions') {
    const ids = Array.isArray(p.ids) ? [...new Set(p.ids.filter(x => typeof x === 'string' && UUID_RE.test(x)))].slice(0, 40) : [];
    if (!ids.length) return null;
    out.ids = ids;
  } else {
    if (typeof p.id !== 'string' || !UUID_RE.test(p.id)) return null;
    out.id = p.id;
  }
  return out;
}

async function handleAnonPing(req, body, events, ua) {
  const ip =
    req.headers.get('x-real-ip') ||
    (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() ||
    '0.0.0.0';
  const salt = process.env.CRON_SECRET || process.env.PUSH_API_KEY || 'spotd-anon-salt';
  const day = new Date().toISOString().slice(0, 10); // UTC date → hash rotates daily
  let anonId = null;
  try {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(`${salt}|${day}|${ip}|${ua}`)
    );
    anonId = 'anon_' + [...new Uint8Array(digest)].slice(0, 12)
      .map(b => b.toString(16).padStart(2, '0')).join('');
  } catch { anonId = 'anon_unhashed'; }

  const dev = typeof body.device === 'string' ? body.device.slice(0, 16) : null;
  const plat = typeof body.platform === 'string' ? body.platform.slice(0, 16) : 'web';
  const country = req.headers.get('x-vercel-ip-country') || null;
  const now = Date.now();

  const rows = events.slice(0, ANON_MAX_EVENTS).map(e => {
    const name = String((e && (e.n || e.event_name)) || '').slice(0, 60);
    const path = (e && typeof e.path === 'string') ? e.path.slice(0, 200) : null;
    let props = (e && e.p && typeof e.p === 'object') ? e.p : {};
    if (name === 'venue_impressions' || name === 'venue_view' || name === 'venue_directions') {
      props = venueProps(name, props);
      if (!props) return null;
    }
    return {
      user_id:    null,
      session_id: anonId,
      visitor_id: anonId,
      event_name: name,
      props:      { ...props, anon: true },
      path,
      platform:   plat,
      device:     dev,
      // Mirror _ae_surface(): the SPA shell at '/' is the app; real paths are the site.
      surface:    (plat === 'ios_app' || path === '/' || !path) ? 'app' : 'site',
      country,
      user_agent: String(ua || '').slice(0, 300),
      created_at: new Date((e && typeof e.t === 'number') ? e.t : now).toISOString(),
    };
  }).filter(r => r && r.event_name && ANON_ALLOWED.has(r.event_name));

  if (!rows.length) return json({ ok: true, inserted: 0 });

  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/analytics_events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(rows),
    });
    if (!r.ok) {
      const t = await r.text();
      console.error('[track-event] anon insert failed', r.status, t.slice(0, 300));
      return json({ error: 'insert failed' }, r.status);
    }
    return json({ ok: true, inserted: rows.length, anon: true });
  } catch (e) {
    console.error('[track-event] anon error', e && e.message);
    return json({ error: e && e.message }, 500);
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...cors() },
  });
}

function cors() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}
