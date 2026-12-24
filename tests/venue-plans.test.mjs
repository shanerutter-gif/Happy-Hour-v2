// Venue plans guard (node): Claim (free) / Spotd Pro / Spotd Managed.
// Run: node tests/venue-plans.test.mjs
// Prices and Stripe links live in one place (js/plans.js), a paid plan is only
// ever set by Stripe or the Spotd team, and a paid plan moves a venue up its
// neighborhood page and matching searches without changing anything else.
// (The directions-tap ingest is covered in tests/venue-impressions.test.mjs.)
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';
import plans from '../js/plans.js';
import webhook from '../api/stripe-webhook.js';
import billing from '../api/stripe-billing-portal.js';
import stats from '../api/venue-stats.js';
import happyHour from '../api/happy-hour.js';

let passed = 0, failed = 0; const failures = [];
const check = (n, c, d) => { if (c) passed++; else { failed++; failures.push(n + (d !== undefined ? ' — ' + JSON.stringify(d).slice(0, 600) : '')); } };
const read = f => readFileSync(f, 'utf8');
const landing = read('business-landing.html'), portal = read('business-portal.html'), app = read('js/app.js'), sql = read('sql/venue-plans-20261224.sql');
const J = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const quiet = async fn => { const l = console.log, e = console.error, errs = []; console.log = () => {}; console.error = (...a) => errs.push(a.join(' ')); try { return [await fn(), errs]; } finally { console.log = l; console.error = e; } };

// ── Config: names, prices and links in one spot ──
const by = Object.fromEntries(plans.PLANS.map(p => [p.id, p]));
check('three plans at the agreed prices', plans.PLANS.map(p => `${p.name} ${p.price}${p.per}`).join('|') === 'Claim Free|Spotd Pro $39/mo per venue|Spotd Managed $149/mo per venue', plans.PLANS.map(p => p.price));
check('charged amounts match the shown prices', by.pro.cents === 3900 && by.managed.cents === 14900);
const src = read('js/plans.js');
check('one config spot for both Stripe links', (src.match(/var STRIPE_LINK_(PRO|MANAGED) +=/g) || []).length === 2);
const elsewhere = ['business-landing.html', 'business-portal.html', 'js/app.js', 'api/stripe-webhook.js', 'api/stripe-billing-portal.js', 'api/venue-stats.js', 'api/happy-hour.js', 'api/spots.js'].filter(f => /buy\.stripe\.com|STRIPE_LINK_/.test(read(f)));
check('no Stripe payment link anywhere else', elsewhere.length === 0, elsewhere);
// Load the file as shipped, and with real links swapped in.
const load = (pro, managed) => { const w = {}; vm.runInNewContext(src.replace(/(var STRIPE_LINK_PRO +=) '[^']*'/, `$1 '${pro}'`).replace(/(var STRIPE_LINK_MANAGED +=) '[^']*'/, `$1 '${managed}'`), { window: w, encodeURIComponent }); return w.SpotdPlans; };
const ph = load('https://buy.stripe.com/STRIPE_LINK_PRO', 'https://buy.stripe.com/STRIPE_LINK_MANAGED');
check('a placeholder link is never used as a checkout', !ph.linkReady('pro') && !ph.linkReady('managed') && /^mailto:/.test(ph.checkoutHref('pro')) && /Spotd%20Pro/.test(ph.checkoutHref('pro')));
const V = '11111111-1111-4111-8111-111111111111', W = '22222222-2222-4222-8222-222222222222', U = '33333333-3333-4333-8333-333333333333';
const live = load('https://buy.stripe.com/abc123', 'https://buy.stripe.com/def456?locale=en');
check('swapping one line per plan is all it takes', live.linkReady('pro') && live.linkReady('managed') && live.checkoutHref('pro') === 'https://buy.stripe.com/abc123');
check('the venue rides along to Stripe', live.checkoutHref('pro', { venueId: V, email: 'a+b@x.test' }) === `https://buy.stripe.com/abc123?client_reference_id=${V}&prefilled_email=a%2Bb%40x.test` && /\?locale=en&client_reference_id=/.test(live.checkoutHref('managed', { venueId: V })));
check('unknown plan values read as free', plans.tierOf({ plan_tier: 'gold' }) === 'free' && plans.tierOf(null) === 'free' && !plans.isPaid({}) && plans.isPaid({ plan_tier: 'managed' }));
check('a payment maps to its plan by price, metadata wins', plans.tierForStripe({}, 3900, 'month') === 'pro' && plans.tierForStripe({}, 14900, 'month') === 'managed' && plans.tierForStripe({}, 39000, 'year') === 'pro' && plans.tierForStripe({ plan_tier: 'managed' }, 100, 'month') === 'managed');

// ── Landing page ──
const sect = landing.slice(landing.indexOf('<div class="section" id="pricing">'), landing.indexOf('<!-- FAQ -->'));
const dec = s => s.replace(/&amp;/g, '&').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const cards = sect.split('<div class="pricing-card').slice(2).map(c => ({
  name: dec((c.match(/pricing-name">([\s\S]*?)<\/div>/) || [])[1] || ''), price: dec((c.match(/pricing-price">([\s\S]*?)<\/div>/) || [])[1] || ''),
  blurb: dec((c.match(/pricing-desc">([\s\S]*?)<\/div>/) || [])[1] || ''), features: [...c.matchAll(/<li>([\s\S]*?)<\/li>/g)].map(m => dec(m[1])),
}));
check('landing cards say exactly what js/plans.js says', JSON.stringify(cards) === JSON.stringify(plans.PLANS.map(p => ({ name: p.name, price: p.price + p.per, blurb: p.blurb, features: p.features }))), cards);
check('claim button on Free, checkout buttons on Pro and Managed', /href="\/business-portal\.html" class="btn-pricing btn-pricing-primary">Claim your listing free/.test(sect) && /data-plan-link="pro"/.test(sect) && /data-plan-link="managed"/.test(sect) && /SpotdPlans\.wireLinks\(document\)/.test(landing));
check('portfolio note for 5+ locations', /Running 5 or more locations\?[\s\S]*portfolio pricing[\s\S]*Talk to us/.test(sect));
check('no dates in the pricing section', !/\b20\d\d\b|\b(January|February|March|April|June|July|August|September|October|November|December)\b/.test(sect.replace(/href="[^"]*"/g, '')));
check('no "coming soon" or old price left', !/coming soon/i.test(landing) && !/\$49/.test(landing + portal));

// ── Portal ──
check('"Your plan" page reachable from sidebar, mobile bar and dashboard', /id="page-plan"/.test(portal) && /id="mob-btn-plan"/.test(portal) && /showPage\('plan'\)/.test(portal) && /'See plans'/.test(portal));
check('claiming and editing are never locked', !/lock-overlay|section-locked|applyTierGating|startUpgrade|SPOTD_PRO_FREE/.test(portal));
check('portal and landing load the same config', [landing, portal].every(h => /<script src="\/js\/plans\.js\?v=\w+"><\/script>/.test(h)));
const fn = (s, name) => { const i = s.indexOf(`function ${name}(`); return s.slice(i, s.indexOf('\n  }\n', i) + 4); };
const render = (P, venues, pending, pick) => vm.runInNewContext(
  `const PLAN_CHECK=''; let _planVenueId=${JSON.stringify(pick || null)}; const currentUser={email:'o@x.test'}; const esc=s=>String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');
   ${['planChip', 'renderPlanPage', '_planBenefits', '_planCta'].map(n => fn(portal, n)).join('\n')}; renderPlanPage(venues, pending)`, { SpotdPlans: P, venues, pending });
const ven = (o = {}) => ({ id: V, name: 'Bar <One>', plan_tier: 'free', subscription_tier: 'free', ...o });
const free = render(live, [ven()], false);
check('free venue: says free, both upgrades link to Stripe with the venue id', /You're on the free plan/.test(free) && (free.match(new RegExp(`https://buy\\.stripe\\.com/[^"]*client_reference_id=${V}`, 'g')) || []).length === 2 && /There is nothing to pay/.test(free));
check('venue names are escaped', !/<One>/.test(free) && /Bar &lt;One>/.test(free));
const pend = render(ph, [ven()], false);
check('until the links are set the portal says checkout is not open', /Online checkout opens soon/.test(pend) && !/buy\.stripe\.com/.test(pend));
const pro = render(live, [ven({ plan_tier: 'pro', subscription_status: 'active', subscription_current_period_end: '2027-01-24T00:00:00Z' })], false);
check('paying Pro venue: plan, benefits, billing, and no second checkout', /You're on Spotd Pro/.test(pro) && /Full analytics/.test(pro) && /Manage billing/.test(pro) && !/buy\.stripe\.com/.test(pro) && /Ask us to switch you/.test(pro));
const man = render(live, [ven({ plan_tier: 'managed' })], false);
check('Managed venue: nothing left to buy', /You're on Spotd Managed/.test(man) && !/buy\.stripe\.com|Upgrade to|Move to/.test(man));
check('founding partner keeps Pro at no cost', /founding partner, so Spotd Pro is included at no cost/.test(render(live, [ven({ plan_tier: 'pro', subscription_tier: 'founding' })], false)));
check('failed payment is explained', /didn't go through/.test(render(live, [ven({ plan_tier: 'pro', subscription_status: 'past_due', subscription_current_period_end: '2027-01-24T00:00:00Z' })], false)));
const none = render(live, [], false);
check('no venue yet: claim first, for free, nothing to buy', /Claim your venue free/.test(none) && !/buy\.stripe\.com/.test(none));
check('claim being checked: says so', /Your claim is being checked/.test(render(live, [], true)));
const two = render(live, [ven(), ven({ id: W, name: 'Bar Two', plan_tier: 'managed' })], false, W);
check('several venues: each has its own plan', /You're on Spotd Managed/.test(two) && (two.match(/aria-pressed="true"/g) || []).length === 1);

// ── Database ──
check('venue_subscriptions ships with row security on, no client access', /alter table public\.venue_subscriptions enable row level security;/.test(sql) && /revoke all on table public\.venue_subscriptions from anon, authenticated;/.test(sql) && !/create policy[^;]*venue_subscriptions/i.test(sql));
check('plan_tier defaults to free; featured follows it', /plan_tier text not null default 'free'/.test(sql) && /is_featured boolean\s+generated always as \(plan_tier in \('pro', 'managed'\)\) stored/.test(sql));
check('owners cannot set their own plan', /new\.plan_tier := old\.plan_tier;/.test(sql) && /before insert or update on public\.venues/.test(sql));
check('a claim cannot be filed as already approved', /with check \(coalesce\(status, 'pending'\) = 'pending'\)/.test(sql));

// ── Stripe webhook ──
Object.assign(process.env, { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_KEY: 'svc', STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: 'whsec' });
const sign = async (body, secret = 'whsec', t = Math.floor(Date.now() / 1000)) => {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const m = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`${t}.${body}`));
  return `t=${t},v1=${[...new Uint8Array(m)].map(b => b.toString(16).padStart(2, '0')).join('')}`;
};
const END = 1800000000;
const subOf = (o = {}) => ({ id: 'sub_1', customer: 'cus_1', status: 'active', cancel_at_period_end: false, metadata: {}, items: { data: [{ current_period_end: END, price: { unit_amount: 3900, recurring: { interval: 'month' } } }] }, ...o });
async function hook(type, object, { sub = subOf(), claims = [], venues = [V], patched = 1, dbDown = false, sig } = {}) {
  const writes = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url), m = opts.method || 'GET';
    if (u.startsWith('https://api.stripe.com/v1/subscriptions/')) return J(sub);
    if (dbDown) return J({ message: 'down' }, 503);
    if (m !== 'GET') { writes.push({ m, table: u.split('/rest/v1/')[1].split('?')[0], q: u.split('?')[1], row: JSON.parse(opts.body) }); return m === 'PATCH' ? J(Array(patched).fill({})) : new Response(null, { status: 201 }); }
    if (u.includes('/venues?')) return J(venues.filter(id => u.includes(id)).map(id => ({ id })));
    if (u.includes('/venue_claims?')) return J(claims);
    throw new Error('unexpected ' + u);
  };
  const body = JSON.stringify({ type, data: { object } });
  const [res, errs] = await quiet(async () => webhook(new Request('https://x.test/api/stripe-webhook', { method: 'POST', body, headers: { 'stripe-signature': sig === undefined ? await sign(body) : sig } })));
  return { status: res.status, writes, errs };
}
const session = o => ({ id: 'cs_1', mode: 'subscription', subscription: 'sub_1', customer_details: { email: 'Owner_1@x.test' }, client_reference_id: null, metadata: {}, ...o });
let h = await hook('checkout.session.completed', session({ client_reference_id: V }), { sig: 't=1,v1=bad' });
check('unsigned or forged events are refused and write nothing', h.status === 400 && !h.writes.length && (await hook('checkout.session.completed', session(), { sig: '' })).status === 400);
h = await hook('checkout.session.completed', session({ client_reference_id: V }));
check('paid from the portal: recorded for that venue', h.status === 200 && h.writes.length === 1 && h.writes[0].table === 'venue_subscriptions' && h.writes[0].row.venue_id === V && h.writes[0].row.tier === 'pro' && h.writes[0].row.status === 'active' && h.writes[0].row.current_period_end === new Date(END * 1000).toISOString(), h.writes);
check('replays update the same row', /on_conflict=stripe_subscription_id/.test(h.writes[0].q));
h = await hook('checkout.session.completed', session({ client_reference_id: V }), { sub: subOf({ items: { data: [{ price: { unit_amount: 14900, recurring: { interval: 'month' } } }] }, current_period_end: END }) });
check('the $149 price is recorded as Managed', h.writes[0].row.tier === 'managed' && h.writes[0].row.current_period_end === new Date(END * 1000).toISOString());
h = await hook('checkout.session.completed', session(), { claims: [{ venue_id: W, contact_email: 'owner_1@X.test ' }, { venue_id: V, contact_email: 'ownerA1@x.test' }] });
check('paid from the landing page: matched by the exact email on an approved claim', h.writes[0].row.venue_id === W, h.writes);
h = await hook('checkout.session.completed', session(), { claims: [{ venue_id: W, contact_email: 'owner_1@x.test' }, { venue_id: V, contact_email: 'owner_1@x.test' }] });
check('two possible venues: kept and flagged, never guessed', h.status === 200 && h.writes.length === 1 && !('venue_id' in h.writes[0].row) && h.errs.some(e => /PAID BUT UNMATCHED/.test(e)), h);
h = await hook('checkout.session.completed', session({ client_reference_id: 'not-a-venue' }));
check('a payment with no venue is still recorded', h.writes.length === 1 && h.writes[0].row.customer_email === 'Owner_1@x.test' && h.errs.length === 1);
check('one-off payments are ignored', !(await hook('checkout.session.completed', session({ mode: 'payment' }))).writes.length);
h = await hook('customer.subscription.updated', subOf({ status: 'past_due', cancel_at_period_end: true }));
check('status changes sync', h.writes.length === 1 && h.writes[0].m === 'PATCH' && h.writes[0].row.status === 'past_due' && h.writes[0].row.cancel_at_period_end === true && !('venue_id' in h.writes[0].row));
check('an unknown subscription is not guessed onto a venue', (await hook('customer.subscription.updated', subOf(), { patched: 0 })).writes.length === 1);
h = await hook('customer.subscription.created', subOf({ metadata: { venue_id: V } }), { patched: 0 });
check('a subscription made in Stripe can name its venue', h.writes.length === 2 && h.writes[1].row.venue_id === V);
h = await hook('customer.subscription.deleted', subOf());
check('cancelling ends the plan', h.writes[0].row.status === 'canceled');
h = await hook('invoice.payment_failed', { parent: { subscription_details: { subscription: 'sub_1' } } });
check('a failed payment marks past due (new invoice shape)', h.writes[0].row.status === 'past_due' && /eq\.sub_1/.test(h.writes[0].q));
check('a renewal re-syncs', (await hook('invoice.payment_succeeded', { subscription: 'sub_1', billing_reason: 'subscription_cycle' })).writes[0].row.status === 'active');
check('a database failure returns 500 so Stripe retries', (await hook('checkout.session.completed', session({ client_reference_id: V }), { dbDown: true })).status === 500);
delete process.env.STRIPE_WEBHOOK_SECRET;
check('no webhook secret: refuses to run', (await hook('customer.subscription.deleted', subOf())).status === 500);
process.env.STRIPE_WEBHOOK_SECRET = 'whsec';
check('the old $49 checkout is gone', !readdirSync('api').includes('stripe-checkout.js') && !/stripe-checkout/.test(read('vercel.json')));

// ── Billing portal + analytics: owners only ──
const db = ({ owner = null, claim = false, admin = false, tier = 'free', favs = [], cis = [], events = [], favDown = false, customer = 'cus_9' } = {}) => {
  const seen = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url); seen.push(u);
    if (u.endsWith('/auth/v1/user')) return J({ id: U });
    if (u.includes('/rpc/is_giveaway_admin')) return J(admin);
    if (u.includes('/venue_claims?')) return J(claim ? [{ id: 'c' }] : []);
    if (u.includes('/venues?')) return J([{ id: V, owner_id: owner, active: true, plan_tier: tier, city_slug: 'san-diego' }]);
    if (u.includes('/venue_subscriptions?')) return J(customer ? [{ stripe_customer_id: customer }] : []);
    if (u.includes('/favorites?')) return favDown ? J({}, 500) : J(favs);
    if (u.includes('/check_ins?')) return J(cis);
    if (u.includes('/rpc/_demo_ids')) return J(['demo']);
    if (u.includes('/analytics_events?')) return J(events);
    if (u.includes('api.stripe.com')) return J({ url: 'https://billing.stripe.com/p/' + new URLSearchParams(opts.body).get('customer') });
    return J([]);
  };
  return seen;
};
const bill = async o => { const seen = db(o); const [r] = await quiet(() => billing(new Request('https://x.test/api/stripe-billing-portal', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ venueId: V }) }))); return { status: r.status, body: await r.json(), seen }; };
let b = await bill({});
check('someone else\'s billing is off limits', b.status === 403 && !b.seen.some(u => /stripe|venue_subscriptions/.test(u)), b);
b = await bill({ claim: true });
check('an approved owner gets their billing page', b.status === 200 && b.body.url === 'https://billing.stripe.com/p/cus_9', b);
check('no billing account yet: a clear answer', (await bill({ owner: U, customer: null })).status === 400);

const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
const ago = d => new Date(Date.now() - d * 86400000).toISOString();
const stat = async o => { const seen = db(o); const [r] = await quiet(() => stats(new Request(`https://x.test/api/venue-stats?venue=${V}`, { headers: { Authorization: 'Bearer t' } }))); return { status: r.status, body: await r.json(), seen }; };
const data = {
  owner: U,
  favs: [{ user_id: 'a', created_at: ago(0.1) }, { user_id: 'b', created_at: ago(200) }, { user_id: 'demo', created_at: ago(0.1) }],
  cis: [{ user_id: 'a', date: '2000-01-01' }, { user_id: 'b', date: '2000-01-01' }, { user_id: 'demo', date: '2000-01-01' }],
  events: [{ event_name: 'venue_directions', user_agent: PHONE, created_at: ago(0.1), props: { id: V } }, { event_name: 'venue_directions', user_agent: 'Googlebot/2.1', created_at: ago(0.1), props: { id: V } }, { event_name: 'venue_view', user_agent: PHONE, created_at: ago(0.1), props: { id: V } }],
};
let st = await stat({ ...data, tier: 'free' });
check('free plan: basic view counts only, the rest never leaves the server', st.status === 200 && st.body.plan_tier === 'free' && st.body.full === null && st.body.opened === 1 && !('directions' in st.body) && !st.seen.some(u => /favorites\?|venue_directions/.test(u)), st.body);
st = await stat({ ...data, tier: 'pro' });
check('Pro: saves, directions taps and check-ins, without bots or demo accounts', JSON.stringify(st.body.full) === JSON.stringify({ saves: 1, saves_total: 2, directions: 1, check_ins: 2 }), st.body.full);
st = await stat({ ...data, tier: 'managed', favDown: true });
check('a figure that failed to load is null, not 0', st.body.full.saves === null && st.body.full.check_ins === 2, st.body.full);
check('every Directions button says which venue', /getDirections\(\+this\.dataset\.lat, \+this\.dataset\.lng, this\.dataset\.name\$\{kind === 'venue'/.test(app) && /', '\$\{v\.id\}'\)">\$\{icn\('map',18\)\} Directions/.test(app));

// ── Neighborhood page ──
const DEALS = ['Happy hour Mon–Fri 3pm–6pm', '$5 drafts'], WK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
const spot = (name, neighborhood = 'Hillcrest', plan_tier = 'free') => ({ id: name, name, neighborhood, plan_tier, cuisine: 'Bar', deals: DEALS, days: WK, photo_url: 'https://p.test/x.jpg', has_happy_hour: true, last_verified_at: '2026-12-16' });
const base = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'];
const page = async (list, q) => { globalThis.fetch = async () => J(list); const r = await happyHour(new Request(`https://www.spotd.biz/api/happy-hour?${q}`, { headers: { 'user-agent': PHONE } })); const html = await r.text(); const rows = html.slice(html.lastIndexOf('<ul class="hh-list">')); return { html, names: [...rows.matchAll(/<li class="hh-venue[^>]*>\s*<a class="hh-venue-name"[^>]*>([^<]+)</g)].map(m => m[1]) }; };
const HOOD = 'city=san-diego&neighborhood=hillcrest';
const before = await page(base.map(n => spot(n)), HOOD);
const after = await page(base.map(n => spot(n, 'Hillcrest', n === 'Delta' ? 'pro' : n === 'Echo' ? 'managed' : 'free')), HOOD);
const FEAT = /<h2 class="hh-section-title">Featured in [\s\S]*?<\/ul>\n/;
check('nobody on a paid plan: same order as ever, no badge, no Featured block', before.names.join() === base.join() && !/<span class="pro-badge"/.test(before.html) && !FEAT.test(before.html), before.names);
check('paid venues lead their neighborhood, free venues keep their order', after.names.join() === 'Delta,Echo,Alpha,Bravo,Charlie', after.names);
const feat = (after.html.match(FEAT) || [''])[0];
check('paid venues are featured above everything else, and the page says it is paid', /These spots are on a paid Spotd plan/.test(feat) && [...feat.matchAll(/hh-venue-name"[^>]*>([^<]+)</g)].map(m => m[1]).join() === 'Delta,Echo' && after.html.indexOf('Featured in ') < after.html.indexOf('Best happy hours in Hillcrest'), feat);
check('one paid venue reads naturally', /This spot is on a paid Spotd plan, which puts it first here/.test((await page(base.map((n, i) => spot(n, 'Hillcrest', i ? 'free' : 'pro')), HOOD)).html));
const rest = s => { const t = s.replace(FEAT, ''), i = t.lastIndexOf('<ul class="hh-list">'); return (t.slice(0, i) + t.slice(t.indexOf('</ul>', i))).replace(/<span class="pro-badge"[\s\S]*?Pro<\/span>/g, '').replace(/"itemListElement":\[[\s\S]*?\]/g, '').replace(/\s+/g, ' '); };
check('nothing else on the page changes (title, copy, best list, FAQ)', rest(before.html) === rest(after.html));
const wed = await page([...base.map(n => spot(n)), { ...spot('Weekend Only', 'Hillcrest', 'pro'), days: ['Sat'] }], HOOD + '&day=wednesday');
check('a day view features only spots with a happy hour that day', !FEAT.test(wed.html) && !wed.names.includes('Weekend Only'), wed.names);
const cityPage = await page([...base.map(n => spot(n)), spot('Zulu', 'North Park', 'pro')], 'city=san-diego');
check('the city page keeps its order and still shows the badge', cityPage.names.at(-1) === 'Zulu' && /<span class="pro-badge"/.test(cityPage.html) && !FEAT.test(cityPage.html), cityPage.names);

// ── App: the real applyFilters + search scoring, run on small fixtures ──
const appFn = name => { const i = app.indexOf(`function ${name}(`); return app.slice(i, app.indexOf('\n}\n', i) + 2); };
const smart = app.slice(app.indexOf('// SMART SEARCH — context'), app.indexOf('function applyFilters()'));
const run = (venues, { q = '', area = '', sort = 'name' } = {}) => vm.runInNewContext(`
    const rc = { textContent: '', html: '', insertAdjacentHTML(p, h) { this.html += h; } };
    const document = { getElementById: id => id === 'searchBox' ? { value: q } : id === 'resultsCount' ? rc : null };
    const state = { venues, sort, filters: { area, amenities: [] }, userLat: null };
    const AMENITY_MAP = new Map(), MAP_CATEGORIES = {}, _cc = { open: false };
    const renderCards = () => {}, _fsUpdateCount = () => {}, _mapMarkersStale = () => {}, _syncResultsLive = () => {}, isTwoPane = () => false;
    const savingsFlag = v => v.save ? { tier: 'listed', basket: v.save, start: 0 } : null;
    ${smart}
    ${appFn('applyFilters')}
    ${app.slice(app.indexOf('function isProVenue('), app.indexOf('function proBadgeHTML('))}
    applyFilters();
    ({ names: state.filtered.map(v => v.name).join(), note: rc.html })`, { venues, q, area, sort });
const A = (name, o = {}) => ({ id: name, name, neighborhood: 'Hillcrest', cuisine: 'Bar', deals: [], days: [], ...o });
const pool = () => [A('Alpha'), A('Bravo', { cuisine: 'Taco shop' }), A('Taco Zone', { cuisine: 'Taco shop' }), A('Zed', { cuisine: 'Mexican', deals: ['$3 tacos'], plan_tier: 'pro' }), A('Yard', { plan_tier: 'managed', neighborhood: 'North Park' })];
const noPro = () => pool().map(v => ({ ...v, plan_tier: 'free' }));
check('app, no neighborhood picked: order untouched', run(pool()).names === run(noPro()).names && run(pool()).note === '');
const hood = run(pool(), { area: 'Hillcrest' });
check('app, a neighborhood: its Pro spot leads and the list says so', hood.names === 'Zed,Alpha,Bravo,Taco Zone' && /Pro spots lead/.test(hood.note), hood);
check('app, "biggest savings" stays a ranking of prices', run([A('A', { save: 9 }), A('B', { save: 2, plan_tier: 'pro' })], { area: 'Hillcrest', sort: 'savings' }).names === 'A,B');
const tacos = run(pool(), { q: 'tacos' });
check('app, search: the matching Pro spot leads', tacos.names.split(',')[0] === 'Zed' && /Pro spots lead/.test(tacos.note), [tacos, run(noPro(), { q: 'tacos' })]);
check('app, search: a Pro spot that does not match stays out', !tacos.names.includes('Yard'));
check('app, search by name: that spot still comes first', run(pool(), { q: 'taco zone' }).names.split(',')[0] === 'Taco Zone', run(pool(), { q: 'taco zone' }));
const hoodQ = run([...pool(), A('Hillcrest Brewing')], { q: 'hillcrest' });
check('app, search for a neighborhood by name: its Pro spot leads', hoodQ.names.split(',')[0] === 'Zed', hoodQ);
check('app shows the badge on cards, results, map and the venue sheet', (app.match(/\$\{proBadgeHTML\(v/g) || []).length === 5);

console.log(`venue-plans: ${passed} passed, ${failed} failed`);
if (failed) { failures.forEach(f => console.log('  FAIL ' + f)); process.exit(1); }
