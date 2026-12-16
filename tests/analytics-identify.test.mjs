// Guard (Item 14, step 3): signed-in activity is attributed on the main paths,
// "signed in but unidentified" is distinguishable from "nobody signed in",
// and first-touch UTMs survive to the signup that happens in a later session.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const read = p => readFileSync(new URL(p, root), 'utf8');
let pass = 0, fail = 0;
const check = (n, ok) => { if (ok) pass++; else { fail++; console.error('FAIL:', n); } };

const UID = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-8888-4777-8666-555555555555';

// ── 1. Ingest (the real handler, mocked Supabase) ─────────────────────────
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY = 'test-key';
const src = read('api/track-event.js');
// The internal address is read from the handler itself, so it never has to
// be written into this test.
const internalEmail = (src.match(/INTERNAL_EMAILS\s*=\s*\[\s*'([^']+)'/) || [])[1];
let calls = [];
let tokenUser = null;   // what /auth/v1/user returns for a token
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  calls.push({ url, method: init.method || 'GET', body: init.body });
  if (url.includes('/auth/v1/user')) {
    return tokenUser ? new Response(JSON.stringify(tokenUser), { status: 200 }) : new Response('{}', { status: 401 });
  }
  return new Response('[]', { status: 201 });
};
const { default: handler } = await import('../api/track-event.js');
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
async function send(body, token) {
  calls = [];
  const headers = { 'Content-Type': 'application/json', 'user-agent': UA };
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await handler(new Request('https://www.spotd.biz/api/vibe', { method: 'POST', headers, body: JSON.stringify(body) }));
  const ins = calls.find(c => c.method === 'POST' && c.url.endsWith('/rest/v1/analytics_events'));
  return { res, rows: ins ? JSON.parse(ins.body) : [], calls: calls.slice() };
}
const base = { session_id: 's1', visitor_id: 'v1', platform: 'web', device: 'mobile', surface: 'app',
  events: [{ n: 'page_view', p: { device: 'mobile' }, path: '/', t: Date.now() }] };

tokenUser = null;
let r = await send({ ...base, auth: 'signed_in', auth_uid: UID });
check('no token + signed-in claim → stored unidentified, marked no_token', r.rows[0] && r.rows[0].user_id === null && r.rows[0].props._auth === 'no_token' && r.rows[0].props._auth_uid === UID);

r = await send({ ...base, auth: 'signed_in', auth_uid: UID }, 'expired.jwt.token');
check('rejected token → marked token_rejected', r.rows[0] && r.rows[0].user_id === null && r.rows[0].props._auth === 'token_rejected');

r = await send({ ...base, auth: 'guest' });
check('guest → no marks (nobody signed in)', r.rows[0] && !('_auth' in r.rows[0].props) && !('_auth_uid' in r.rows[0].props));

r = await send({ ...base, auth: 'signed_in', auth_uid: 'not-a-uuid' });
check('malformed hint is dropped, mark kept', r.rows[0] && r.rows[0].props._auth === 'no_token' && !('_auth_uid' in r.rows[0].props));

r = await send({ ...base, auth: 'signed_in', auth_uid: OTHER, user_id: OTHER });
check('a client can never set user_id', r.rows[0] && r.rows[0].user_id === null);

tokenUser = { id: UID, email: 'person@test.invalid' };
r = await send({ ...base, auth: 'signed_in', auth_uid: OTHER }, 'good.jwt.token');
check('valid token → user_id from the token, not the hint', r.rows[0] && r.rows[0].user_id === UID && !('_auth' in r.rows[0].props));
const adopt = r.calls.find(c => c.method === 'PATCH' && c.url.includes('_auth_uid=eq.'));
check('valid batch adopts THIS user\'s unidentified rows', !!adopt && adopt.url.includes(`props->>_auth_uid=eq.${UID}`) && adopt.url.includes('user_id=is.null') && JSON.parse(adopt.body).user_id === UID);
check('adopt never targets the hint the client sent', !r.calls.some(c => c.url.includes(`_auth_uid=eq.${OTHER}`)));

check('internal address found in the handler', !!internalEmail);
tokenUser = { id: UID, email: internalEmail };
r = await send({ ...base, auth: 'signed_in', auth_uid: UID }, 'good.jwt.token');
check('internal user: nothing stored', r.rows.length === 0);
const del = r.calls.find(c => c.method === 'DELETE');
check('internal user: their earlier unidentified rows are removed', !!del && del.url.includes(`props->>_auth_uid=eq.${UID}`) && del.url.includes('user_id=is.null'));
tokenUser = null;

// ── 2. App tracker (js/db.js) ─────────────────────────────────────────────
const db = read('js/db.js');
check('db: hidden/pagehide flushes are forced (never wait for auth)',
  /visibilityState === 'hidden'\) _aeFlush\(true\)/.test(db) && /addEventListener\('pagehide', \(\) => _aeFlush\(true\)\)/.test(db));
check('db: a normal flush waits while signed in without a usable token',
  /if \(!force && _signedInUid && !_tokenOk\)/.test(db) && /AE_AUTH_WAIT_MS = 15000/.test(db));
check('db: the bearer is only sent while the token is usable', /if \(_tokenOk\) headers\['Authorization'\]/.test(db));
check('db: batch carries auth claim + uid hint', /auth:\s+_signedInUid \? 'signed_in' : 'guest'/.test(db) && /auth_uid:\s+_signedInUid \|\| undefined/.test(db));

// Token expiry parsing, run for real.
const tokFns = db.slice(db.indexOf('function _aeTokenExp('), db.indexOf('function _aeSignedInUserId('));
const ctx1 = { atob: s => Buffer.from(s, 'base64').toString('binary'), Date, JSON, _accessToken: null };
vm.createContext(ctx1);
vm.runInContext('var _accessToken = null;\n' + tokFns + '\nthis.exp = _aeTokenExp; this.usable = () => _aeTokenUsable(); this.set = t => { _accessToken = t; };', ctx1);
const jwt = exp => 'h.' + Buffer.from(JSON.stringify({ exp })).toString('base64url') + '.s';
const nowS = Math.floor(Date.now() / 1000);
check('db: reads exp from a JWT', ctx1.exp(jwt(nowS + 100)) === nowS + 100);
ctx1.set(jwt(nowS + 3600)); check('db: fresh token is usable', ctx1.usable() === true);
ctx1.set(jwt(nowS - 5)); check('db: expired token is not usable', ctx1.usable() === false);
ctx1.set(null); check('db: no token is not usable', ctx1.usable() === false);

// First-touch UTMs, run for real across two "sessions".
function storage() { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; }
const utmBlock = db.slice(db.indexOf("const PENDING_UTM_KEY = 'spotd_pending_utm';"), db.indexOf('// Run at script parse'));
function utmCtx(local, href, referrer) {
  const u = new URL(href);
  const c = { localStorage: local, sessionStorage: storage(), URLSearchParams, URL, JSON, Date,
    window: { location: { search: u.search, pathname: u.pathname, origin: u.origin } },
    document: { referrer: referrer || '' } };
  vm.createContext(c);
  vm.runInContext(utmBlock + '\nthis.capture = capturePendingUtm; this.read = _readPendingUtm;', c);
  return c;
}
const local = storage();
const s1 = utmCtx(local, 'https://www.spotd.biz/happy-hour/san-diego?utm_source=ig&utm_campaign=dec', 'https://l.instagram.com/');
s1.capture();
const s2 = utmCtx(local, 'https://www.spotd.biz/', '');   // days later, new tab, direct open
s2.capture();
const got = s2.read();
check('utm: a later session still sees the first-touch utm_source', got.utm_source === 'ig' && got.utm_campaign === 'dec');
check('utm: first-touch landing page + referrer kept', got.landing_page === '/happy-hour/san-diego' && /instagram/.test(got.referrer || ''));
const local2 = storage();
utmCtx(local2, 'https://www.spotd.biz/', '').capture();              // direct first
utmCtx(local2, 'https://www.spotd.biz/?utm_source=tiktok', '').capture(); // then a campaign
check('utm: a no-signal first touch is upgraded by a later campaign', JSON.parse(local2.getItem('spotd_first_touch')).utm_source === 'tiktok');
utmCtx(local2, 'https://www.spotd.biz/?utm_source=google', '').capture();
check('utm: a first touch with signal is never replaced', JSON.parse(local2.getItem('spotd_first_touch')).utm_source === 'tiktok');
const stale = storage();
stale.setItem('spotd_first_touch', JSON.stringify({ utm_source: 'old', at: Date.now() - 31 * 864e5 }));
check('utm: first touch older than 30 days is ignored', utmCtx(stale, 'https://www.spotd.biz/', '').read().utm_source === undefined);
check('db: attribution clears the first touch after writing', /localStorage\.removeItem\(FIRST_TOUCH_KEY\)/.test(db));

// ── 3. Site tracker (js/site-analytics.js), run for real ─────────────────
const site = read('js/site-analytics.js');
function runSite({ consent, session, search = '', referrer = '' }) {
  const local = storage(), sess = storage();
  if (session) local.setItem('sb-opcskuzbdfrlnyhraysk-auth-token', JSON.stringify(session));
  const sent = [];
  const listeners = {};
  const c = {
    localStorage: local, sessionStorage: sess, URLSearchParams, URL, JSON, Date, Math, String,
    navigator: { userAgent: UA, webdriver: false },
    location: { search, pathname: '/happy-hour/san-diego', origin: 'https://www.spotd.biz', host: 'www.spotd.biz' },
    document: { referrer, title: 'Happy hours', visibilityState: 'visible', addEventListener: (n, f) => { listeners[n] = f; } },
    window: { __spotdConsent: consent, addEventListener: (n, f) => { listeners[n] = f; } },
    setTimeout: () => 1, clearTimeout: () => {},
    fetch: (url, init) => { sent.push({ url, init }); return Promise.resolve(); },
    self: {}, crypto: { randomUUID: () => 'r-' + Math.random() },
  };
  c.window.addEventListener = (n, f) => { listeners[n] = f; };
  vm.createContext(c);
  vm.runInContext(site, c);
  listeners.pagehide && listeners.pagehide();
  return { sent, local, sess };
}
const fresh = { access_token: 'tok', expires_at: nowS + 3600, user: { id: UID } };
const expired = { access_token: 'tok', expires_at: nowS - 60, user: { id: UID } };

let s = runSite({ consent: 'granted', session: fresh });
let body = s.sent[0] && JSON.parse(s.sent[0].init.body);
check('site: signed-in visitor sends the bearer', s.sent[0] && s.sent[0].init.headers.Authorization === 'Bearer tok');
check('site: batch carries the signed-in claim + hint', body && body.auth === 'signed_in' && body.auth_uid === UID);

s = runSite({ consent: 'pending', session: fresh });
check('site: signed-in batch is sent while consent is pending (same rule as the app)', s.sent.length === 1);
check('site: pending consent never creates the persistent visitor id', !s.local.getItem('spotd_vid'));

s = runSite({ consent: 'pending', session: null });
check('site: guest batch still held while consent is pending', s.sent.length === 0);

s = runSite({ consent: 'granted', session: expired });
body = s.sent[0] && JSON.parse(s.sent[0].init.body);
check('site: expired token is not sent', s.sent[0] && !s.sent[0].init.headers.Authorization);
check('site: expired session still claims signed-in (so it can be adopted)', body && body.auth === 'signed_in' && body.auth_uid === UID);

s = runSite({ consent: 'granted', session: null, search: '?utm_source=ig&utm_medium=social', referrer: 'https://l.instagram.com/' });
const ft = JSON.parse(s.local.getItem('spotd_first_touch') || 'null');
check('site: SEO landing stashes the first-touch UTMs', ft && ft.utm_source === 'ig' && ft.landing_page === '/happy-hour/san-diego' && /instagram/.test(ft.referrer));
check('site: and the per-tab stash the app reads', JSON.parse(s.sess.getItem('spotd_pending_utm') || '{}').utm_medium === 'social');

// consent.js must not anonymously ping a signed-in visitor's view: the
// tracker sends it identified, and the ping's dedupe flag would make the
// tracker drop it.
const consent = read('js/consent.js');
check('consent: pending + signed-in → no anonymous ping (tracker-blocked fallback only)',
  /if \(hasStoredSession\(\)\) armBlockedTrackerFallback\(\);\s*else sendPing\(\);/.test(consent));
check('consent: reads the same session key as the trackers', consent.includes("'sb-opcskuzbdfrlnyhraysk-auth-token'"));
check('consent: signed-in clicks are left to the tracker while pending',
  /st === 'pending' && window\.__spotdPV && hasStoredSession\(\)\) \{ clickBuf = \[\]; return; \}/.test(consent));
for (const f of ['index.html']) {
  const h = read(f);
  check(`${f}: consent.js + db.js cache bumped`, /consent\.js\?v=20261215a/.test(h) && /db\.js\?v=(20261215b|2026121[6-9][a-z]|202612[2-3][0-9][a-z]|2027\d{4}[a-z])/.test(h));
}

// ── 4. Dashboard + RPC ────────────────────────────────────────────────────
const act = read('admin-activity.js');
check('dashboard: Active users sub-line reports both counts', /signed in, not identified/.test(act) && /guest session/.test(act) && /kpiCard\('Active users', fmtNum\(uniqUsers\), activeUsersSub\(k\)\)/.test(act));
const sql = read('sql/analytics-identify-20261215.sql');
check('rpc: ae_kpis keeps existing fields', ['total_events', 'unique_users', 'guest_events', 'signed_in_events', 'sessions', 'event_types'].every(f => sql.includes(`'${f}'`)));
check('rpc: ae_kpis adds the unidentified + guest counts', ['signed_in_unidentified_events', 'signed_in_unidentified_sessions', 'signed_in_unidentified_users', 'guest_sessions'].every(f => sql.includes(`'${f}'`)));
check('rpc: still admin-gated', /is_giveaway_admin\(\)/.test(sql));

console.log(`analytics-identify: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
