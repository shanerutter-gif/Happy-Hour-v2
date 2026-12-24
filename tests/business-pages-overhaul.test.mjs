// Design overhaul item 10 (2026-12-08): business landing + portal aligned to
// the app's design system, and the owner-facing "Your listing was seen N
// times" panel backed by /api/venue-stats. Guards the hard rule: every number
// is a real count of recorded events — never estimated, rounded or invented.
import { readFileSync } from 'node:fs';

const portal = readFileSync('business-portal.html', 'utf8');
const landing = readFileSync('business-landing.html', 'utf8');
const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));
const apiSrc = readFileSync('api/venue-stats.js', 'utf8');

let pass = 0, fail = 0; const failures = [];
const check = (name, ok) => { if (ok) pass++; else { fail++; failures.push(name); } };

// ── /api/venue-stats ──
check('edge runtime', /^export const config = \{ runtime: 'edge' \};/m.test(apiSrc));
check('route wired in vercel.json', vercel.routes.some(r => r.src === '/api/venue-stats' && r.dest === '/api/venue-stats.js'));
check('CORS + OPTIONS', /Access-Control-Allow-Origin': '\*'/.test(apiSrc) && /req\.method === 'OPTIONS'/.test(apiSrc));
check('reads every row via Range pagination (no capped sample)', /Range: `\$\{off\}-\$\{off \+ 999\}`/.test(apiSrc));
check('no email allow-list in the endpoint', !/@gmail\.com/.test(apiSrc));

const mod = await import('../api/venue-stats.js');
const { summarize, isHumanUA, default: handler } = mod;
const V = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
check('bot UA excluded', !isHumanUA('Mozilla/5.0 (compatible; Googlebot/2.1)') && !isHumanUA('curl/8.0') && !isHumanUA('') && !isHumanUA(null));
check('real browser UA counted', isHumanUA(UA));

const from = '2026-11-08T00:00:00.000Z', to = '2026-12-08T12:00:00.000Z';
const rows = [
  { event_name: 'venue_impressions', user_agent: UA, session_id: 'a', created_at: '2026-11-10T10:00:00.000Z', props: { ids: [V, OTHER], src: 'app_feed' } },
  { event_name: 'venue_impressions', user_agent: UA, session_id: 'a', created_at: '2026-11-10T11:00:00.000Z', props: { ids: [V], src: 'site_hub' } },
  { event_name: 'venue_impressions', user_agent: UA, session_id: 'b', created_at: '2026-12-01T10:00:00.000Z', props: { ids: [V], src: 'site_directory' } },
  { event_name: 'venue_impressions', user_agent: 'Googlebot/2.1', session_id: 'c', created_at: '2026-12-01T10:00:00.000Z', props: { ids: [V], src: 'site_hub' } },
  { event_name: 'venue_impressions', user_agent: UA, session_id: 'd', created_at: '2026-12-01T10:00:00.000Z', props: { ids: [OTHER], src: 'app_feed' } },
  { event_name: 'venue_impressions', user_agent: UA, session_id: 'e', created_at: '2026-11-01T10:00:00.000Z', props: { ids: [V], src: 'app_feed' } },
  { event_name: 'venue_view', user_agent: UA, session_id: 'a', created_at: '2026-11-10T12:00:00.000Z', props: { id: V, src: 'app_modal' } },
  { event_name: 'venue_view', user_agent: UA, session_id: 'f', created_at: '2026-11-11T12:00:00.000Z', props: { id: OTHER, src: 'site_page' } },
];
const s = summarize(rows, V, from, to);
check(`seen counts only this venue's human, in-window rows (got ${s.seen})`, s.seen === 3);
check('people = distinct visitor-days', s.seen_people === 2);
check('app / site split', s.seen_app === 1 && s.seen_site === 2);
check('opened = venue_view rows for this venue only', s.opened === 1 && s.opened_people === 1);
check('daily series covers the window and sums to seen', s.daily.length === 31 && s.daily.reduce((a, d) => a + d.seen, 0) === s.seen);
check('zero rows → zeros, never a guess', (() => { const z = summarize([], V, from, to); return z.seen === 0 && z.opened === 0 && z.daily.every(d => d.seen === 0); })());

// Handler with a mocked Supabase.
process.env.SUPABASE_URL = 'https://sb.test'; process.env.SUPABASE_SERVICE_KEY = 'svc';
const USER = '33333333-3333-4333-8333-333333333333';
const mkFetch = ({ owner = null, claim = false, admin = false, user = true } = {}) => async (url, opts = {}) => {
  const u = String(url);
  const J = (b, st = 200) => new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } });
  if (u.endsWith('/auth/v1/user')) return user ? J({ id: USER }) : J({ msg: 'bad' }, 401);
  if (u.includes('/rest/v1/venues?')) return J([{ id: V, owner_id: owner, active: true, subscription_tier: 'free' }]);
  if (u.includes('/rest/v1/venue_claims?')) return J(claim ? [{ id: 'c' }] : []);
  if (u.includes('/rest/v1/rpc/is_giveaway_admin')) return J(admin);
  if (u.includes('/rest/v1/analytics_events?')) {
    if (!/or=\(props->>id\.eq\./.test(u) || !/props->ids\.cs\./.test(u)) return J({ message: 'bad filter' }, 400);
    const now = Date.now();
    return J(rows.slice(0, 3).map((r, i) => ({ ...r, created_at: new Date(now - (i + 1) * 3600e3).toISOString() })));
  }
  return J({}, 404);
};
const call = async (q, auth, f) => { globalThis.fetch = f; const r = await handler(new Request('https://x.test/api/venue-stats' + q, { headers: auth ? { Authorization: 'Bearer tok' } : {} })); return { status: r.status, body: await r.json().catch(() => null) }; };
check('400 without a valid venue id', (await call('?venue=nope', true, mkFetch())).status === 400);
check('401 without a token', (await call(`?venue=${V}`, false, mkFetch())).status === 401);
check('401 with an invalid token', (await call(`?venue=${V}`, true, mkFetch({ user: false }))).status === 401);
check('403 for a signed-in non-owner', (await call(`?venue=${V}`, true, mkFetch())).status === 403);
const ok = await call(`?venue=${V}`, true, mkFetch({ claim: true }));
check('200 for an approved claimant, with real counts', ok.status === 200 && ok.body.seen === 3 && ok.body.opened === 0 && ok.body.window_days === 30);
check('200 for venues.owner_id', (await call(`?venue=${V}`, true, mkFetch({ owner: USER }))).status === 200);
check('200 for an admin (is_giveaway_admin RPC)', (await call(`?venue=${V}`, true, mkFetch({ admin: true }))).status === 200);
check('window never reaches before tracking began', new Date(ok.body.from) >= new Date(mod.TRACKING_START));

// ── Portal panel ──
check('panel on approved dashboard cards', /data-seen-venue="\$\{esc\(c\.venue_id\)\}"/.test(portal) && /loadSeenPanel\(el, el\.dataset\.seenVenue\)/.test(portal));
check('panel on the edit page', /id="edit-seen-panel"/.test(portal) && /loadSeenPanel\(seenEl, venueId\)/.test(portal));
check('panel calls the owner endpoint with the user token', /fetch\(`\/api\/venue-stats\?venue=\$\{encodeURIComponent\(venueId\)\}`/.test(portal) && /'Authorization': `Bearer \$\{getToken\(\)\}`/.test(portal));
check('failed load shows no number', /couldn't be loaded right now/.test(portal) && /if \(!d\) \{[\s\S]{0,260}return;\s*\}/.test(portal));
check('window labelled (last 30 days / since tracking started)', /Last \$\{d\.window_days\} days/.test(portal) && /since view tracking started/.test(portal));
check('explains exactly what is counted', /What do these numbers count\?/.test(portal) && /at least half on screen for at least one second/.test(portal) && /nothing is estimated/.test(portal));
check('hidden-listing state is explained, not faked', /Your listing is currently hidden on Spotd/.test(portal));
check('the panel points free venues to the plans; Pro is no longer switched on for everyone', !/SPOTD_PRO_FREE/.test(portal) && /onclick="showPlan\(/.test(portal));
check('no service key in the portal', !/service_role|SUPABASE_SERVICE/.test(portal));

const pBlock = portal.slice(portal.indexOf('APP LOOK — design overhaul item 10'));
check('portal app-look block present', pBlock.length > 100 && portal.indexOf('APP LOOK — design overhaul item 10') < portal.indexOf('</style>'));
const pKfs = [...pBlock.slice(0, pBlock.indexOf('</style>')).matchAll(/@keyframes\s+[\w-]+\s*\{([\s\S]*?\})\s*\}/g)].map(m => m[1]);
check('portal keyframes are transform/opacity only', pKfs.length >= 2 && pKfs.every(k => [...k.matchAll(/([a-z-]+)\s*:/g)].every(m => m[1] === 'transform' || m[1] === 'opacity')));
check('portal has a reduced-motion fallback', /prefers-reduced-motion: reduce\) \{\s*\.screen\.active, \.seen-panel, \.seen-bar \{ animation: none; \}/.test(pBlock));
check('portal inputs stay 16px (iOS zoom rule)', /input\[type=time\], textarea, select \{\s*border-radius: var\(--r-ctl\);[^}]*font-size: 16px;/.test(pBlock));

// ── Landing ──
const lBlock = landing.slice(landing.indexOf('APP LOOK — design overhaul item 10'), landing.indexOf('</style>'));
check('landing app-look block present', lBlock.length > 100);
check('landing: FAQ no longer animates max-height', /\.faq-a \{ transition: none; \}/.test(lBlock));
const lKfs = [...lBlock.matchAll(/@keyframes\s+[\w-]+\s*\{([\s\S]*?\})\s*\}/g)].map(m => m[1]);
check('landing keyframes are transform/opacity only', lKfs.length >= 2 && lKfs.every(k => [...k.matchAll(/([a-z-]+)\s*:/g)].every(m => m[1] === 'transform' || m[1] === 'opacity')));
check('landing reduced-motion fallback', /prefers-reduced-motion: reduce\)/.test(lBlock));
check('landing SEO head intact', /<link rel="canonical" href="https:\/\/www\.spotd\.biz\/business-landing\.html">/.test(landing) && (landing.match(/<h[1-6][\s>]/g) || []).length === 12 && /<h1[\s>]/.test(landing));
check('live stats are exact counts with a true static fallback', /Prefer: 'count=exact'/.test(landing) && /Number\.isInteger\(sd\) && sd > 0/.test(landing) && /id="bizStatCities">7</.test(landing));
check('stale "only San Diego is live" FAQ fixed', !/San Diego is fully live/.test(landing) && /Spotd is live in San Diego, Orange County, Los Angeles, New York, Chicago, Austin, and Miami/.test(landing));

console.log(`business-pages-overhaul: ${pass} passed, ${fail} failed`);
if (fail) { failures.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
