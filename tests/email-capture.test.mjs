// Sitewide email capture guard (node). Run: node tests/email-capture.test.mjs
// One module on every public page with a hook built from the page, signups
// stored with their context, contacts copied to Loops without starting
// anything, and a Friday Drop template that nothing sends.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { join } from 'node:path';
import capture from '../js/email-capture.js';
import signup from '../api/email-signup.js';
import drop from '../api/friday-drop.js';
import spots from '../api/spots.js';
import happyHour from '../api/happy-hour.js';
import directory from '../api/spots-directory.js';
import blogPost from '../api/blog-post.js';
import { _resetGuard } from '../api/_lib/loops-capture.js';
import { buildDrop, weekendList, TEMPLATE, EVENT_PROPERTIES } from '../api/_lib/friday-drop.js';
import { buildEmailMjml, EB_FIELD_IDS } from '../api/_lib/email-builder.js';
import { _clearRowsCache } from '../api/_lib/fetch-all-rows.js';

let passed = 0, failed = 0; const failures = [];
const check = (n, c, d) => { if (c) passed++; else { failed++; failures.push(n + (d !== undefined ? ' — ' + JSON.stringify(d).slice(0, 500) : '')); } };
const read = f => readFileSync(f, 'utf8');
const strip = h => h.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"');
const J = (b, status = 200, headers = {}) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const quiet = async fn => { const o = [console.log, console.error, console.warn]; const errs = []; console.log = console.warn = () => {}; console.error = (...a) => errs.push(a.join(' ')); try { return [await fn(), errs]; } finally { [console.log, console.error, console.warn] = o; } };

// ── Hooks, one per page type ──
const V = { type: 'venue', venueId: 'x', venueName: 'Encore', hood: 'Gaslamp Quarter', hoodSlug: 'gaslamp', city: 'san-diego' };
const hook = c => capture.hook(c).text;
check('venue hook', hook(V) === "Prices change. Get told when Encore's happy hour changes, plus the best of Gaslamp Quarter every Friday.", hook(V));
check('names that already end in s', hook({ ...V, venueName: "Bub's" }).includes("when Bub's happy hour") && hook({ ...V, venueName: 'Regal Beagles' }).includes("when Regal Beagles' happy hour"));
check('a venue with no happy hour listed is never said to have one', !/'s happy hour|happy hour changes/i.test(hook({ ...V, hasHH: false })) && /if Encore adds one/.test(hook({ ...V, hasHH: false })), hook({ ...V, hasHH: false }));
check('venue without a neighborhood uses the city', /best of San Diego every Friday/.test(hook({ ...V, hood: '', hoodSlug: '' })));
const N = { type: 'neighborhood', hood: 'North Park', hoodSlug: 'north-park', spots: 35, city: 'san-diego' };
check('neighborhood hook', hook(N) === 'The 5 best happy hours in North Park this weekend. Every Friday at 4.', hook(N));
check('an area with fewer than five does not promise five', hook({ ...N, spots: 3 }) === 'The best happy hours in North Park this weekend. Every Friday at 4.');
check('city hook', hook({ type: 'city', city: 'chicago' }) === 'The 5 best happy hours in Chicago this weekend. Every Friday at 4.');
check('unknown city falls back to San Diego', /in San Diego this/.test(hook({ type: 'other' })) && /in San Diego this/.test(hook({ type: 'other', city: 'atlantis' })));
check('success names the venue and the neighborhood saved', /watching Encore/.test(capture.done({ venue: 'Encore', neighborhood: 'Gaslamp Quarter', city: 'San Diego' }, V).title) && /Gaslamp Quarter on Fridays/.test(capture.done({ venue: 'Encore', neighborhood: 'Gaslamp Quarter' }, V).text));
check('success names the neighborhood', capture.done({ neighborhood: 'North Park', city: 'San Diego' }, N).title === "You're on the North Park list.");
const block = capture.block({ ...V, venueName: 'A"><script>x</script>' });
check('names are escaped', !block.includes('<script>'));
check('without the script the form does nothing, so no address lands in the URL', /<form [^>]*onsubmit="return false"/.test(block));
check('block: one email field, one button, no headings, kept out of snippets', (block.match(/type="email"/g) || []).length === 1 && (block.match(/<button/g) || []).length === 1 && !/<h\d/.test(block) && block.includes('data-nosnippet'));
const app = read('js/app.js');
const live = Object.fromEntries([...app.slice(app.indexOf('const CITIES'), app.indexOf('];', app.indexOf('const CITIES'))).matchAll(/slug:\s*'([^']+)'[^}]*?name:\s*'([^']+)'[^}]*?active:\s*true/g)].map(m => [m[1], m[2]]));
check('city list matches the live CITIES in js/app.js', Object.keys(live).length === 7 && JSON.stringify(Object.entries(live).sort()) === JSON.stringify(Object.entries(capture.CITY_NAMES).sort()), [live, capture.CITY_NAMES]);
const module_ = read('js/email-capture.js'), css = read('css/email-capture.css');
const everything = module_ + css + read('api/email-signup.js') + read('api/_lib/friday-drop.js');
check('no giveaway, prize or discount copy', !/giveaway|\bprize|discount|\bwin\b|free drink|promo code|coupon/i.test(everything));

// ── It is on every public page, and nowhere twice ──
const V_ = '20261228b', TAG = `/js/email-capture.js?v=${V_}`;
const posts = readdirSync('blog').filter(f => f.endsWith('.html')).map(f => 'blog/' + f);
const statics = [...posts, 'blog.html', 'about.html', 'drink-math.html'];
const missing = statics.filter(f => { const s = read(f); return (s.match(/data-email-capture/g) || []).length !== 1 || (s.match(/email-capture\.js\?v=/g) || []).length !== 1 || !s.includes(TAG) || !s.includes(capture.CSS_HREF); });
check('static pages carry one block and one script', posts.length >= 26 && missing.length === 0, missing);
const home = read('index.html'), at = home.indexOf('data-email-capture');
check('homepage block sits in the landing page, before the footer', at > home.indexOf('id="homePage"') && at < home.indexOf('/homePage') && home.includes(`js/email-capture.js?v=${V_}`));
const ssr = ['api/spots.js', 'api/happy-hour.js', 'api/spots-directory.js', 'api/blog-post.js', 'api/price-check.js'];
check('rendered pages import the module and load the script', ssr.every(f => read(f).includes("from '../js/email-capture.js'") && read(f).includes('capture.block(') && read(f).includes(TAG)));
const old = [...statics, 'api/blog-post.js'].filter(f => /blogNewsletterSubmit|class="blog-newsletter"|rest\/v1\/newsletter_subscribers/.test(read(f)));
check('the old blog forms are gone', old.length === 0, old);
const OC = /costa-mesa|fullerton|huntington-beach|irvine|laguna-beach|newport-beach|orange-county/;
check('Orange County posts sign people up for Orange County', posts.every(f => read(f).includes(`data-ec-city="orange-county"`) === OC.test(f)));

// ── Rendered pages, with the real names ──
process.env.SUPABASE_URL = 'https://db.test'; process.env.SUPABASE_SERVICE_KEY = 'svc'; delete process.env.LOOPS_API_KEY; delete process.env.CRON_SECRET;
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const venue = (n, name, neighborhood, deals, extra = {}) => ({ id: id(n), name, neighborhood, city_slug: 'san-diego', active: true, photo_url: 'https://x/y.jpg', deals, days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], hours: 'Mon–Sun 11am–11pm', has_happy_hour: true, plan_tier: 'free', cuisine: 'Bar', ...extra });
const venues = [
  venue(1, "Bub's Corner", 'North Park', ['Happy hour Mon–Fri 3pm–6pm', '$4 drafts', '$6 wells']),
  venue(2, 'Quiet Table', 'North Park', [], { has_happy_hour: false, days: [] }),
  venue(3, 'Oak & Ash', 'North Park', ['Happy Hour Fri-Sun 4-7pm: $5 beers', '$8 wine']),
  venue(4, 'Third Rail', 'Hillcrest', ['Happy hour daily 2pm–6pm', '$3 shots', '$5 cans', '$7 cocktails']),
  venue(5, 'The Annex', 'Hillcrest', ['Happy hour Fri 5pm–7pm', '$11 off bottles of wine', '$9 spritz']),
  venue(6, 'Low Tide', 'Pacific Beach', ['Happy hour Mon-Fri 4:30pm to 6:30pm and all day Sunday: $8 mules']),
  venue(7, 'Paper Moon', 'Pacific Beach', ['Happy hour Mon–Sun 3pm–5pm', "'$2 off drafts'"]),
];
const post = { slug: 'p', title: 'T', status: 'published', city_slug: 'chicago', content: '## One\n\na\n\n## Two\n\nb\n\n## Three\n\nc', author: 'A', published_at: '2026-12-01', created_at: '2026-12-01' };
const rows = r => J(r, 200, { 'Content-Range': `0-${Math.max(r.length - 1, 0)}/${r.length}` });
const pages = async u => { u = String(u.url || u); if (/\/venues\?/.test(u)) { const m = u.match(/[?&]id=eq\.([0-9a-f-]+)/); return rows(m ? venues.filter(v => v.id === m[1]) : /city_slug=eq\.(?!san-diego)/.test(u) ? [] : venues); } if (/blog_posts/.test(u)) return rows([post]); return rows([]); };
const get = async (h, path) => { _clearRowsCache(); globalThis.fetch = pages; const [r] = await quiet(() => h(new Request('https://www.spotd.biz' + path, { headers: { 'user-agent': UA } }))); return r.text(); };
const blockOf = html => { const m = html.match(/<section class="ec-block"[\s\S]*?<\/section>/g) || []; return m.length === 1 ? m[0] : ''; };

let html = await get(spots, '/spots/x?slug=bub-s-corner'); if (!blockOf(html)) html = await get(spots, '/spots/x?slug=bubs-corner');
let b = blockOf(html);
check('venue page: its own name, neighborhood and id', strip(b).includes("Bub's Corner happy hour changes, plus the best of North Park every Friday.") || strip(b).includes("Bub's Corner's happy hour changes, plus the best of North Park every Friday."), strip(b));
check('venue page: the form knows which venue', b.includes(`data-ec-venue="${id(1)}"`) && b.includes('data-ec-hood-slug="north-park"') && b.includes('data-ec-city="san-diego"'));
check('venue page: nothing is held back', html.includes('$4 drafts') && html.includes('$6 wells') && html.indexOf('$6 wells') < html.indexOf('ec-block') && html.includes('Details'));
b = blockOf(await get(spots, '/spots/x?slug=quiet-table'));
check('venue page without a happy hour says so in the hook', /Get told if Quiet Table adds one/.test(strip(b)), strip(b));
b = blockOf(html = await get(happyHour, '/happy-hour/x?city=san-diego&neighborhood=north-park'));
check('neighborhood page: its own name', /best happy hours in North Park this weekend/.test(strip(b)) && b.includes('data-ec-type="neighborhood"'), strip(b));
check('neighborhood page: every venue still listed', html.includes('Oak &amp; Ash') && html.includes('Corner'));
b = blockOf(await get(happyHour, '/happy-hour/x?city=san-diego'));
check('city page', strip(b).startsWith('The 5 best happy hours in San Diego this weekend.') && b.includes('data-ec-type="city"'), strip(b));
b = blockOf(await get(directory, '/spots')); check('directory page', b.includes('data-ec-type="other"') && b.includes('data-ec-city=""'));
html = await get(blogPost, '/blog/p?slug=p'); b = blockOf(html);
check('database blog post: its city, before the middle section', /in Chicago this/.test(strip(b)) && html.indexOf('>One<') < html.indexOf('ec-block') && html.indexOf('ec-block') < html.lastIndexOf('>Two<'), strip(b));

// ── The signup endpoint ──
let db, loops, calls;
const contactId = 'abcdefghijklmnop';
const wf = (name, status, trigger) => ({ name, status, rootNodeId: 'r', nodes: { r: trigger } });
const world = ({ stored = [], dbFail = null, workflows = [], loopsFail = null, exists = false } = {}) => {
  db = [...stored]; loops = []; calls = [];
  globalThis.fetch = async (u, i = {}) => {
    u = String(u.url || u); const method = i.method || 'GET'; calls.push(`${method} ${u}`);
    if (u.startsWith('https://app.loops.so')) {
      const p = u.replace('https://app.loops.so/api/v1', '');
      if (p.startsWith('/workflows?')) return loopsFail === 'workflows' ? J({}, 403) : J({ data: workflows.map((w, n) => ({ id: contactId + n, name: w.name })), pagination: {} });
      if (p.startsWith('/workflows/')) return J(workflows[+p.slice(-1)]);
      loops.push({ method, path: p, body: JSON.parse(i.body) });
      if (loopsFail === 'contacts') return new Response('nope', { status: 500 });
      return p === '/contacts/create' && exists ? J({ message: 'exists' }, 409) : J({ success: true });
    }
    if (u.includes('/newsletter_subscribers')) {
      if (dbFail === method) return new Response('down', { status: 500 });
      if (method === 'POST') { const row = { id: 'row1', ...JSON.parse(i.body) }; db.push(row); return J([row], 201); }
      if (method === 'PATCH') { Object.assign(db[db.length - 1], JSON.parse(i.body)); return new Response(null, { status: 204 }); }
      return J(u.includes('ip_hash=') ? db.filter(r => r.ip_hash && u.includes(r.ip_hash)) : db);
    }
    if (dbFail === 'venues' && /venues\?/.test(u)) return new Response('down', { status: 500 });
    return pages(u);
  };
  _resetGuard(); _clearRowsCache();
};
const send = async (body, headers = {}) => { const [r, errs] = await quiet(() => signup(new Request('https://www.spotd.biz/api/email-signup', { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': UA, ...headers }, body: JSON.stringify(body) }))); return { status: r.status, body: await r.json(), errs }; };

world(); let r = await send({ email: ' Person@Gmail.com ', source_type: 'venue', venue_id: id(3), neighborhood: 'lies', city: 'chicago', placement: 'inline', path: '/spots/oak-ash' });
let row = db[0];
check('venue signup is stored with venue, neighborhood, city and page', r.status === 200 && row.email === 'person@gmail.com' && row.venue_id === id(3) && row.venue_name === 'Oak & Ash' && row.neighborhood === 'North Park' && row.neighborhood_slug === 'north-park' && row.city_slug === 'san-diego' && row.source_type === 'venue' && row.placement === 'inline' && row.source === '/spots/oak-ash' && row.status === 'active', row);
check('venue signup records the follow', row.signup_key === `venue:${id(3)}` && JSON.stringify(row.topics) === '["friday_drop","venue_alerts"]');
check('the page is told what was saved', JSON.stringify(r.body) === JSON.stringify({ ok: true, saved: { venue: 'Oak & Ash', neighborhood: 'North Park', city: 'San Diego' } }), r.body);
check('no Loops key: stored, and says what is missing', row.loops_status === 'held' && /LOOPS_API_KEY/.test(row.loops_error));
world(); r = await send({ email: 'a@b.co', source_type: 'neighborhood', neighborhood: 'hillcrest', city: 'san-diego', placement: 'sticky' }); row = db[0];
check('neighborhood signup', row.signup_key === 'hood:san-diego/hillcrest' && row.neighborhood === 'Hillcrest' && row.venue_id === null && JSON.stringify(row.topics) === '["friday_drop"]' && row.placement === 'sticky', row);
world(); await send({ email: 'a@b.co', source_type: 'neighborhood', neighborhood: 'made-up-place', city: 'san-diego' }); check('a neighborhood we do not have becomes the city', db[0].signup_key === 'city:san-diego' && db[0].neighborhood === null);
world(); await send({ email: 'a@b.co', source_type: 'city', city: 'miami', placement: 'exit' }); check('city signup', db[0].signup_key === 'city:miami' && db[0].city_slug === 'miami' && db[0].placement === 'exit');
world(); await send({ email: 'a@b.co', source_type: '<b>', placement: 'x', city: '__proto__', path: '/a?email=x<y>' }); check('odd input is cleaned', db[0].source_type === 'other' && db[0].placement === null && db[0].city_slug === 'san-diego' && !/[?<>]/.test(db[0].source), db[0]);
for (const bad of ['', 'nope', 'a@b', 'a b@c.com', '<x>@c.com', 'a@b.com, c@d.com', 'x'.repeat(250) + '@a.com']) { world(); r = await send({ email: bad }); check(`refuses ${bad.slice(0, 20) || 'empty'}`, r.status === 400 && db.length === 0); }
world(); r = await send({ email: 'a@b.co', hp: 'spam' }); check('form bots store nothing', r.status === 200 && db.length === 0);
world({ dbFail: 'POST' }); r = await send({ email: 'a@b.co' }); check('a failed save is not a success', r.status === 503 && !r.body.ok);
world({ dbFail: 'venues' }); r = await send({ email: 'a@b.co', source_type: 'venue', venue_id: id(3) }); check('a failed venue read is not saved as a city signup', r.status === 503 && db.length === 0);
world(); await send({ email: 'a@b.co' }, { 'x-forwarded-for': '1.2.3.4' }); const ip = db[0].ip_hash;
check('the address is hashed', /^[0-9a-f]{24}$/.test(ip) && !JSON.stringify(db).includes('1.2.3.4'));
world({ stored: Array.from({ length: 20 }, () => ({ ip_hash: ip })) }); r = await send({ email: 'a@b.co' }, { 'x-forwarded-for': '1.2.3.4' }); check('20 an hour from one address, then stop', r.status === 429 && db.length === 20);

// ── Loops: contact properties only, and nothing gets started ──
process.env.LOOPS_API_KEY = 'k';
world({ workflows: [wf('Welcome', 'Active', { typeName: 'EventTrigger' }), wf('Old welcome', 'Paused', { typeName: 'SignupTrigger' })] });
await send({ email: 'a@b.co', source_type: 'venue', venue_id: id(3) });
check('contact carries neighborhood and city', loops.length === 1 && loops[0].path === '/contacts/create' && loops[0].body.neighborhood === 'North Park' && loops[0].body.city_slug === 'san-diego' && loops[0].body.cityName === 'San Diego' && loops[0].body.fridayDrop === true && db[0].loops_status === 'synced', loops);
check('never sends an event or an email', !calls.some(c => /events|transactional|campaigns/.test(c)) && !/events\/send|transactional/.test(read('api/_lib/loops-capture.js') + read('api/email-signup.js')));
world({ exists: true }); await send({ email: 'a@b.co' }); check('an existing contact keeps its source, group and subscribed state', loops.length === 2 && loops[1].method === 'PUT' && loops[1].path === '/contacts/update' && !['source', 'userGroup', 'subscribed'].some(k => k in loops[1].body) && db[0].loops_status === 'synced', loops);
for (const [n, t] of [['new contact', { typeName: 'SignupTrigger' }], ['changed property', { typeName: 'ContactPropertyTrigger', contactPropertyQuery: { key: 'city_slug' } }]]) {
  world({ workflows: [wf('Drip', 'Active', t)] }); await send({ email: 'a@b.co' });
  check(`held when a running workflow starts on a ${n}`, loops.length === 0 && db[0].loops_status === 'held' && /Drip/.test(db[0].loops_error), db[0]);
}
world({ loopsFail: 'workflows' }); r = await send({ email: 'a@b.co' }); check('held when the workflows cannot be checked; the signup still counts', r.status === 200 && loops.length === 0 && db[0].loops_status === 'held', db[0]);
world({ loopsFail: 'contacts' }); r = await send({ email: 'a@b.co' }); check('a Loops failure is recorded, not hidden', r.status === 200 && db[0].loops_status === 'failed' && /500/.test(db[0].loops_error));
for (const qa of ['spotd-qa-1@gmail.com', 'x@example.com']) { world(); await send({ email: qa }); check(`test address ${qa} stays out of Loops`, db[0].status === 'test' && db[0].loops_status === 'skipped' && loops.length === 0); }
world({ stored: [{ id: 'row1', email: 'a@b.co', city_slug: 'san-diego', loops_status: 'held' }] });
const retry = key => quiet(() => signup(new Request(`https://www.spotd.biz/api/email-signup${key ? '?key=' + key : ''}`))).then(x => x[0]);
check('retry needs the service key', (await retry('')).status === 401 && (await retry('wrong')).status === 401 && loops.length === 0);
check('retry pushes what was held', (await (await retry('svc')).json()).synced === 1 && db[0].loops_status === 'synced');
check('retry is bounded and drops rows Loops keeps refusing', calls.some(c => /loops_status\.in\.\(pending,held\),and\(loops_status\.eq\.failed,subscribed_at\.gt\./.test(c) && /limit=25/.test(c)));
world({ stored: [{ id: 'row1', email: 'a@b.co', city_slug: 'san-diego', loops_status: 'held' }], workflows: [wf('Drip', 'Active', { typeName: 'SignupTrigger' })] });
const waiting = await (await retry('svc')).json();
check('retry touches nothing while a workflow is in the way, and names it', waiting.tried === 0 && waiting.waiting_on[0] === 'Drip (starts on every new contact)' && loops.length === 0 && !calls.some(c => c.startsWith('PATCH')), waiting);
delete process.env.LOOPS_API_KEY;

// ── The table ──
const sql = read('sql/email-capture-20261228.sql');
check('RLS on, admins read, nobody else', /enable row level security/.test(sql) && /for select to authenticated using \(public\.is_giveaway_admin\(\)\)/.test(sql) && /revoke all on public\.newsletter_subscribers from anon, authenticated/.test(sql) && /drop policy if exists "Anyone can subscribe"/.test(sql));
check('nothing is granted to anon, and no client can write', !/to anon|for insert|for update|for all|grant (?!select)/i.test(sql.replace(/--.*$/gm, '')));

// ── The Friday Drop ──
const d = buildDrop(venues.filter(v => v.has_happy_hour), { city: 'san-diego', hoodSlug: 'north-park', hoodName: 'North Park' });
check('five picks, the neighborhood first', d && d.spots.length === 5 && d.spots.slice(0, 2).every(s => s.where === 'North Park') && d.spots.slice(2).every(s => s.where !== 'North Park'), d && d.spots);
check('says how many are really local', /^Two in North Park, and three elsewhere in San Diego\./.test(d.lead), d.lead);
const spot = n => d.spots.find(s => s.name === n) || (buildDrop(venues.filter(v => v.has_happy_hour), { city: 'san-diego' }) || { spots: [] }).spots.find(s => s.name === n) || {};
check('window and offers are the listing\'s own', spot('Oak & Ash').window === 'Fri–Sun, 4–7pm' && spot('Oak & Ash').deal === '$5 beers. $8 wine', spot('Oak & Ash'));
check('a weekday-only happy hour is only on for Friday', spot("Bub's Corner").window === 'Friday, 3–6pm', spot("Bub's Corner"));
const one = v => weekendList([v])[0];
check('a time in the lead-in is not where the offer starts', one(venues[5]).best.offers[0] === '$8 mules', one(venues[5]).best);
check('stray quotes are dropped', one(venues[6]).best.offers[0] === '$2 off drafts', one(venues[6]).best);
check('"$11 off" is not a price', one(venues[4]).best.lowest === 9, one(venues[4]).best);
check('fewer than five: no email', buildDrop(venues.slice(0, 3), { city: 'san-diego' }) === null);
check('no hype', !/amazing|incredible|best-kept|don't miss|unforgettable|vibe|!/i.test(d.subject + d.preview + d.lead + JSON.stringify(TEMPLATE)));
check('every template field is one the Email Builder has', Object.keys(TEMPLATE.fields).every(k => EB_FIELD_IDS.includes(k)), Object.keys(TEMPLATE.fields).filter(k => !EB_FIELD_IDS.includes(k)));
const mjml = buildEmailMjml(TEMPLATE), tags = [...new Set([...mjml.matchAll(/\{EVENT_PROPERTY:(\w+)\}/g)].map(m => m[1]))];
check('the template and the data use the same names', tags.length > 15 && tags.every(t => d.eventProperties[t]) && EVENT_PROPERTIES.every(t => d.eventProperties[t]), tags.filter(t => !d.eventProperties[t]));
check('emails/friday-drop.mjml is the template', read('emails/friday-drop.mjml') === mjml);
check('unsubscribe link', mjml.includes('{unsubscribe_link}'));
globalThis.fetch = pages; _clearRowsCache();
const [prev] = await quiet(() => drop(new Request('https://www.spotd.biz/api/friday-drop?city=san-diego&neighborhood=north-park', { headers: { 'user-agent': UA } })));
const prevHtml = await prev.text(); check('preview renders and stays out of search', prev.status === 200 && prevHtml.includes('North Park, this weekend') && prev.headers.get('x-robots-tag') === 'noindex');
const sender = read('api/friday-drop.js') + read('api/_lib/friday-drop.js');
check('nothing sends it', !/loops\.so|events\/send|newsletter_subscribers|transactional/i.test(sender) && !JSON.parse(read('vercel.json')).crons.some(c => /friday/.test(c.path)));
check('held signups are retried on a schedule', JSON.parse(read('vercel.json')).crons.some(c => c.path === '/api/email-signup'));
check('routes are wired', ['/api/email-signup', '/api/friday-drop'].every(s => JSON.parse(read('vercel.json')).routes.some(x => x.src === s && existsSync('.' + x.dest))));

// ── In a browser: once, and never after signing up ──
let chromium = null;
try { chromium = createRequire(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'noop.js'))('playwright').chromium; } catch { /* not installed: skip */ }
if (chromium) {
  const browser = await chromium.launch();
  const page = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div style="height:900px">top</div>${capture.block(N)}<div style="height:3000px">rest</div><script src="/js/email-capture.js"></script></body></html>`;
  const open = async phone => {
    const c = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1200, height: 800 }, hasTouch: phone, isMobile: phone });
    await c.route('**/*', x => { const u = new URL(x.request().url());
      if (u.pathname === '/api/email-signup') return x.fulfill({ json: { ok: true, saved: { neighborhood: 'North Park', city: 'San Diego' } } });
      const f = { '/js/email-capture.js': module_, '/css/email-capture.css': read('css/tokens.css') + css }[u.pathname];
      return f ? x.fulfill({ body: f, contentType: u.pathname.endsWith('.js') ? 'text/javascript' : 'text/css' }) : x.fulfill({ body: page, contentType: 'text/html' }); });
    const p = await c.newPage(); p.setDefaultTimeout(5000); await p.goto('https://t.test/'); return [c, p];
  };
  const leave = p => p.evaluate(() => { document.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, clientX: 300, clientY: -1 })); return document.querySelectorAll('dialog.ec-dialog[open]').length; });
  const past = async p => { await p.evaluate(() => scrollTo(0, 2000)); await p.waitForTimeout(250); return p.locator('.ec-bar.is-on').count(); };
  await Promise.all([
    (async () => { const [c, p] = await open(false);
      check('desktop: the dialog opens on the way out', await leave(p) === 1);
      await p.keyboard.press('Escape'); check('only once on the page', await leave(p) === 0);
      await p.reload(); check('only once per visitor', await leave(p) === 0);
      await p.evaluate(() => localStorage.clear()); await p.reload(); check('the cookie remembers too', await leave(p) === 0); await c.close(); })(),
    (async () => { const [c, p] = await open(false);
      await p.fill('.ec-block .ec-input', 'a@b.co'); await p.click('.ec-block .ec-btn'); await p.waitForSelector('.ec-block .ec-done');
      check('success names the neighborhood', /North Park list/.test(await p.textContent('.ec-block')));
      check('no dialog after signing up', await leave(p) === 0); await p.reload(); check('nor on the next page', await leave(p) === 0); await c.close(); })(),
    (async () => { const [c, p] = await open(true);
      check('phone: no bar at the top', await p.locator('.ec-bar.is-on').count() === 0); check('bar once the block has gone by', await past(p) === 1);
      await p.click('.ec-x'); await p.reload(); check('bar shows once per visitor', await past(p) === 0); await c.close(); })(),
    (async () => { const [c, p] = await open(true);
      await p.fill('.ec-block .ec-input', 'a@b.co'); await p.click('.ec-block .ec-btn'); await p.waitForSelector('.ec-block .ec-done');
      check('no bar after signing up', await past(p) === 0); await p.reload(); check('nor later', await past(p) === 0); await c.close(); })(),
    (async () => { const [c, p] = await open(true);
      await p.evaluate(() => document.body.classList.add('has-app-banner')); check('the bar waits for the app banner', await past(p) === 0);
      await p.evaluate(() => document.body.classList.remove('has-app-banner')); await p.waitForTimeout(100); check('then shows', await p.locator('.ec-bar.is-on').count() === 1); await c.close(); })(),
  ]);
  await browser.close();
}

console.log(`${passed} passed, ${failed} failed${chromium ? '' : ' (browser checks skipped: no playwright)'}`);
if (failed) { console.log(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
