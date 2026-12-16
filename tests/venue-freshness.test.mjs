// Guards Item 18 — venue-data freshness: platform fingerprint, the per-platform
// parsers, the shared happy-hour extractor, comparison with stored deals,
// confidence/decay (JS ↔ savings.js ↔ SQL), and the change-detection cron.
// Fixtures are trimmed copies of real markup seen on venue sites (Dec 2026).
// Run: node tests/venue-freshness.test.mjs
import { readFileSync } from 'node:fs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const { fingerprint, isThirdParty } = await import('../api/_lib/vdata/platform.js');
const { parsePage, discoverPages, DEDICATED } = await import('../api/_lib/vdata/parsers.js');
const { extractVenue, compareWithDb, windowsFromDeals, dealLine } = await import('../api/_lib/vdata/extract.js');
const F = await import('../api/_lib/vdata/freshness.js');
const { parseHHWindows } = await import('../api/_lib/hh-live.js');
const S = (await import('../js/savings.js')).default || globalThis.SpotdSavings;

const lines = (...l) => extractVenue([{ url: 'https://v.test/', parsed: { parser: 'generic', blocks: [], lines: l } }]);

// ── fingerprint ──────────────────────────────────────────────────────────────
check('squarespace hosting beats a Toast order link', fingerprint('<img src="https://images.squarespace-cdn.com/x.jpg"><a href="https://order.toasttab.com/online/x">Order</a>').platform === 'squarespace');
check('Toast order link alone is not a Toast-hosted site', fingerprint('<a href="https://www.toasttab.com/x">Order</a>').platform === 'other');
check('spothopper detected from static.spotapps.co/web', fingerprint('<link href="https://static.spotapps.co/web/x--com/css/a.css">').platform === 'spothopper');
check('bentobox detected', fingerprint('<img src="https://images.getbento.com/a.jpg">').platform === 'bentobox');
check('wordpress + builder variant', (() => { const f = fingerprint('<link href="/wp-content/plugins/elementor/a.css">'); return f.platform === 'wordpress' && f.variant === 'elementor'; })());
check('wix detected', fingerprint('<img src="https://static.wixstatic.com/a.png">').platform === 'wix');
check('near-empty unknown page = js_shell', fingerprint('<div id="root"></div>', '', 12).platform === 'js_shell');
check('embeds recorded (toast order, opentable)', (() => { const e = fingerprint('<a href="https://www.toasttab.com/x"></a><a href="https://www.opentable.com/r/x"></a>').embeds; return e.includes('toast_order') && e.includes('opentable'); })());
check('third-party listing URLs are not venue sites', isThirdParty('https://www.yelp.com/biz/x') && !isThirdParty('https://www.thevenue.com/'));

// ── parsers ──────────────────────────────────────────────────────────────────
check('dedicated parsers for the top platforms', ['bentobox', 'spothopper', 'squarespace', 'wordpress', 'wix'].every(p => DEDICATED.includes(p)));

const BENTO = `<ul><li><a id="tab-drinks" class="btn btn-tabs" href="#drinks" aria-label="Drinks">Drinks</a></li>
<li><a id="tab-happy-hour" class="btn btn-tabs" href="#happy-hour" aria-label="Happy Hour">Happy Hour</a></li></ul>
<div class="tabs-content">
<section id="drinks" class="tabs-panel"><div class="menu-description container-sm"><p>Served all day</p></div>
 <section class="menu-section"><div class="menu-section__header"><h2>Cocktails</h2></div><ul>
  <li class="menu-item "><div class="menu-item__heading"><p class="menu-item__heading menu-item__heading--name">Margarita</p></div><p class="menu-item__details menu-item__details--price"><span class="menu-item__currency">$</span>15</p></li>
  <li class="menu-item "><div class="menu-item__heading"><p class="menu-item__heading menu-item__heading--name">Old Fashioned</p></div><p class="menu-item__details menu-item__details--price"><span class="menu-item__currency">$</span>17</p></li>
 </ul></section></section>
<section id="happy-hour" class="tabs-panel"><div class="menu-description container-sm"><p>Offered Monday to Thursday</p><p>3PM - 5PM</p></div>
 <section class="menu-section"><div class="menu-section__header"><h2>$10 Cocktails</h2></div><ul>
  <li class="menu-item "><div class="menu-item__heading"><p class="menu-item__heading menu-item__heading--name">Margarita</p></div><p class="menu-item__details--description">tequila, lime</p></li>
 </ul></section></section></div>`;
const bento = parsePage(BENTO, 'bentobox');
check('bentobox: tabs → menus, sections, items, prices', bento.parser === 'bentobox' && bento.blocks.some(b => b.menu === 'Happy Hour' && b.section === '$10 Cocktails') && bento.blocks.some(b => b.menu === 'Drinks' && b.items.some(i => i.name === 'Margarita' && i.prices[0] === 15)));
const bev = extractVenue([{ url: 'https://v.test/menus/', parsed: bento }]);
check('bentobox: window from the menu description (days on the line above)', bev.deal_lines.length === 1 && bev.deal_lines[0] === 'Happy hour Mon–Thu 3pm–5pm' && bev.windows[0].method === 'parser');
check('bentobox: section price ($10 Cocktails) + regular menu price → same-item pair', bev.pairs.some(p => p.kind === 'same_item' && p.item === 'Margarita' && p.hh === 10 && p.regular === 15 && p.saving === 5 && p.category === 'cocktail'));

const SH_MENU = `<a class="food-menu-nav-item menu_11_link custom-temp-btn" href="?menu_id=11"><span>Cocktails</span></a>
<a class="food-menu-nav-item menu_12_link custom-temp-btn" href="?menu_id=12"><span>Happy Hour</span></a>
<div class="menu_11 food-menu-grid drink-menu-grid"><div class="food-menu-grid-item"><section><h2 class="menu-section-name">Classics</h2><div class="food-menu-content">
 <div class="food-item-holder"><div class="food-item-title">Paloma</div><div class="food-price">$14</div><div class="food-item-description"><p>grapefruit</p></div></div></div></section></div></div>
<div class="menu_12 food-menu-grid drink-menu-grid"><div class="food-menu-grid-item"><section><h2 class="menu-section-name">Daily 3pm - 6pm</h2><div class="food-menu-content">
 <div class="food-item-holder"><div class="food-item-title">Paloma</div><div class="food-price">$9</div></div></div></section></div></div>`;
const sh = extractVenue([{ url: 'https://v.test/drink-menu', parsed: parsePage(SH_MENU, 'spothopper') }]);
check('spothopper menus: Happy Hour tab window + pair', sh.deal_lines.includes('Happy hour Daily 3pm–6pm') && sh.pairs.some(p => p.item === 'Paloma' && p.hh === 9 && p.regular === 14));

const day = (d, t, time) => `<section><div class="onespecial"><h2>${d} December 15th</h2><div class="row"><div class="col-sm-8"> ${t} </div><div class="col-sm-4 text-right"> ${time} </div></div></div></section>`;
const SH_SPECIALS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map(d => day(d, 'Happy Hour! 1/2 off all Draft Beers', '04:20 PM - 06:00 PM')).join('') + day('Saturday', 'Brunch bottomless mimosas', '10:00 AM - 02:00 PM');
const shs = extractVenue([{ url: 'https://v.test/happy-hours-specials', parsed: parsePage(SH_SPECIALS, 'spothopper') }]);
check('spothopper dated specials → weekday set + window', shs.deal_lines.length === 1 && shs.deal_lines[0] === 'Happy hour Mon–Fri 4:20pm–6pm');
check('spothopper specials: "1/2 off all Draft Beers" → pct offer on beer (estimate input)', shs.offers.some(o => o.kind === 'pct_off' && o.category === 'beer' && o.pct === 50));

const SQS = `<div class="menu-block"><div class="menu-select-item">Dinner</div><div class="menu-select-item">Happy Hour</div>
<div class="menu-menu"><div class="menu-section"><div class="menu-section-title">Wine</div><div class="menu-item"><div class="menu-item-title">House Red</div><div class="menu-item-price-top">13</div></div></div></div>
<div class="menu-menu"><div class="menu-section"><div class="menu-section-title">Tue - Fri 4-6pm</div><div class="menu-item"><div class="menu-item-title">House Red</div><div class="menu-item-price-top">8</div></div></div></div></div>
<div class="sqs-html-content"><h4>HAPPY HOUR</h4><p>Tue - Fri 4-6pm</p></div>`;
const sq = extractVenue([{ url: 'https://v.test/menu', parsed: parsePage(SQS, 'squarespace') }]);
check('squarespace menu block: window + wine pair', sq.deal_lines.includes('Happy hour Tue–Fri 4pm–6pm') && sq.pairs.some(p => p.category === 'wine' && p.hh === 8 && p.regular === 13));

const WP = `<div class="elementor-price-list-item"><span class="elementor-price-list-title">IPA Pint</span><span class="elementor-price-list-price">$9</span></div>
<h2>Happy Hour</h2><p>Monday – Friday: 4pm – 6 pm</p><p>$2 off all draft beers</p>`;
const wp = extractVenue([{ url: 'https://v.test/happy-hour/', parsed: parsePage(WP, 'wordpress') }]);
check('wordpress: Elementor price list parsed; text window + stated $ off offer', parsePage(WP, 'wordpress').blocks[0].items[0].prices[0] === 9 && wp.deal_lines.includes('Happy hour Mon–Fri 4pm–6pm') && wp.offers.some(o => o.kind === 'stated_off' && o.category === 'beer' && o.amount === 2));

const WIX = `<span data-hook="section.name">Happy Hour 3-6pm Daily</span><span data-hook="item.name">Draft Beer</span><span data-hook="item.price">$5</span>`;
check('wix restaurants: data-hook menus', (() => { const b = parsePage(WIX, 'wix').blocks; return b.length === 1 && b[0].items[0].name === 'Draft Beer' && b[0].items[0].prices[0] === 5; })());

check('discoverPages: own-host menu/HH links ranked, socials + ordering skipped, PDFs listed', (() => {
  const html = `<a href="/menu">Menu</a><a href="/happy-hour">Happy Hour</a><a href="https://www.instagram.com/x">IG</a><a href="/order-online">Order</a><a href="https://v.test/files/drinks.pdf">Drinks PDF</a><a href="https://other.com/menu">x</a>`;
  const d = discoverPages(html, 'https://v.test/', 'other');
  return d.pages[0] === 'https://v.test/happy-hour' && d.pages.includes('https://v.test/menu') && !d.pages.some(u => /instagram|order|other\.com/.test(u)) && d.pdfs[0] === 'https://v.test/files/drinks.pdf';
})());

// ── extractor rules ──────────────────────────────────────────────────────────
check('opening hours on a mixed line are not read as happy hour', JSON.stringify(lines('Happy Hour', 'Open Daily 4pm – 2am | Happy Hour 5-8pm').deal_lines) === '["Happy hour 5pm–8pm"]');
check('"Wednesday through Sunday" is read as a day range', lines('Happy hour is available Wednesday through Sunday, from 4:00 PM to 7:00 PM').deal_lines[0] === 'Happy hour Wed–Sun 4pm–7pm');
check('two schedules on one line stay separate', JSON.stringify(lines('Happy hour Monday-Friday 3-6pm; Saturday 2-4pm').deal_lines) === '["Happy hour Mon–Fri 3pm–6pm","Happy hour Sat 2pm–4pm"]');
check('a day list before the time belongs to it', lines('Happy Hour', 'Mon, Tue, Thu 4-6pm').deal_lines[0] === 'Happy hour Mon, Tue, Thu 4pm–6pm');
check('nav label followed by an unrelated heading gives no window', lines('Happy Hour', 'DINNER', 'Tuesday - Sunday 12:00PM - 9:00PM').windows.length === 0);
check('lines BEFORE the mention are never read (bar hours above "Happy Hour:")', JSON.stringify(lines('Bar:', 'Monday – Sunday 2pm – 12am', 'Happy Hour:', 'Monday – Friday: 4pm – 6 pm').deal_lines) === '["Happy hour Mon–Fri 4pm–6pm"]');
check('morning windows without a happy-hour word are dropped', lines('Happy Hour', 'Served daily 7AM - 11AM').windows.length === 0);
check('day sets from different lines are never unioned', lines('Happy hour Mon-Fri 2-6pm', 'x', 'y', 'z', 'Happy hour', 'Daily 2-6pm').deal_lines.length === 2);
check('pitchers / brunch / members offers ignored', lines('Happy Hour', '$5 off pitchers', 'Brunch: 50% off mimosas').offers.length === 0);
check('explicit "(reg $12)" pair', lines('Happy Hour 3-6pm', 'Margarita $8 (reg $12)').pairs.some(p => p.kind === 'explicit' && p.hh === 8 && p.regular === 12));
check('"no happy hour" is recorded', lines('Sorry, no happy hour on holidays').no_hh_stated === true);
check('deal lines are readable by the app parser', (() => { const w = parseHHWindows({ deals: [dealLine({ days: [1, 2, 3, 4, 5], start: 15 * 60, end: 18 * 60 })], days: [] }); return w.length === 1 && w[0].start === 900 && w[0].end === 1080 && [...w[0].days].sort().join('') === '12345'; })());

// ── comparison with stored deals ─────────────────────────────────────────────
const dbw = d => parseHHWindows({ deals: d, days: [] });
check('compare: same times + days → match', compareWithDb(lines('Happy hour Mon-Fri 3-6pm'), dbw(['Happy hour Mon-Fri 3pm-6pm'])) === 'match');
check('compare: different days → mismatch', compareWithDb(lines('Happy hour Mon-Fri 3-6pm'), dbw(['Happy hour daily 3pm-6pm'])) === 'mismatch');
check('compare: different times → mismatch', compareWithDb(lines('Happy hour Mon-Fri 3:30-7pm'), dbw(['Happy hour Mon-Fri 4-7pm'])) === 'mismatch');
check('compare: nothing stored → missing_in_db', compareWithDb(lines('Happy hour 3-6pm'), dbw(['$5 wells'])) === 'missing_in_db');
check('compare: nothing on site → unknown (AI queue)', compareWithDb(lines('Welcome'), dbw(['Happy hour 3-6pm'])) === 'unknown');
check('compare: two schedules packed into one stored line → db_format', (() => {
  const deals = ['Happy hour Mon-Fri 4pm-6:30pm, Sat-Sun 3pm-6pm'];
  return compareWithDb(lines('Happy Hour', 'Saturday - Sunday 3-6pm'), dbw(deals), windowsFromDeals(deals)) === 'db_format';
})());

// ── confidence + decay ───────────────────────────────────────────────────────
const IND = F.DEFAULT_SEGMENTS.independent, CHAIN = F.DEFAULT_SEGMENTS.chain;
check('half-life from the measured stale rate (22%/105d ≈ 293d; chains slower)', Math.abs(F.halfLifeDays(IND) - 292.9) < 0.5 && F.halfLifeDays(CHAIN) > F.halfLifeDays(IND));
const t0 = '2026-12-16T00:00:00Z', ms = Date.parse(t0);
check('fresh crew fact starts at 0.9; halves every half-life', F.confidence('crew', t0, IND, ms) === 0.9 && Math.abs(F.confidence('crew', t0, IND, ms + F.halfLifeDays(IND) * 864e5) - 0.45) < 0.001);
check('re-verify date = when confidence crosses the bar', (() => { const at = Date.parse(F.reverifyAt('parser', t0, IND)); return Math.abs(F.confidence('parser', t0, IND, at) - F.CONFIDENCE_BAR) < 0.002; })());
check('priority: demand outranks staleness, reasons add', F.priority({ impressions: 500, views: 40, checkins: 3, confidence: 0.9 }) > F.priority({ confidence: 0 }) && F.priority({ reason: 'mismatch' }) > F.priority({ reason: 'stale' }));
check('savings.js mirrors the decay (method bases, bar, default half-life)', (() => {
  const p = { checked_at: t0, method: 'parser' };
  return S.CONFIDENCE_BAR === F.CONFIDENCE_BAR && S.profileConfidence(p, ms) === 0.85 && Math.abs(S.profileConfidence(p, ms + 100 * 864e5) - F.confidence('parser', t0, IND, ms + 100 * 864e5)) < 0.001;
})());
check('stale savings profile is not used (falls back to listed text)', (() => {
  const v = { deals: ['$2 off drafts'], savings_profile: { checked_at: '2025-01-01T00:00:00Z', per_drink: 4, per: { beer: 4 } } };
  return S.venueBasket(v, 2, { drink: 2 }, ms).tier === 'listed';
})());
check('fresh savings profile still wins', S.venueBasket({ deals: ['$2 off drafts'], savings_profile: { checked_at: t0, per_drink: 4, per: { beer: 4 } } }, 2, {}, ms).tier === 'verified');
check('undated profile is never trusted', S.venueBasket({ deals: [], savings_profile: { per_drink: 4 } }, 2, { drink: 2 }, ms).basis === 'city');
const SQL = readFileSync('sql/venue-freshness-20261216.sql', 'utf8');
check('SQL confidence mirrors JS (method bases + half-life formula + seeds)',
  /'venue_claimed' then 0\.95 when 'crew' then 0\.9 when 'parser' then 0\.85\s+when 'ai' then 0\.75 when 'parser_text' then 0\.7/.test(SQL) &&
  /interval_days \* ln\(2\) \/ -ln\(1 - least\(0\.95, greatest\(0\.01, stale_rate\)\)\)/.test(SQL) &&
  /\('chain', 0\.10, 105, 168/.test(SQL) && /\('independent', 0\.22, 105, 72/.test(SQL));
check('migration: tables, queue claim with skip locked, report, admin-read RLS',
  ['venue_sources', 'venue_check_events', 'venue_field_verifications', 'verification_queue', 'verification_lane_runs', 'freshness_segments', 'freshness_snapshots'].every(t => new RegExp('create table if not exists public\\.' + t).test(SQL)) &&
  /for update skip locked/.test(SQL) && /function public\.freshness_report/.test(SQL) && /is_giveaway_admin\(\)/.test(SQL) &&
  /revoke all on function public\.enqueue_verification/.test(SQL));

// ── cron ─────────────────────────────────────────────────────────────────────
const VC = JSON.parse(readFileSync('vercel.json', 'utf8'));
check('vercel: route + daily maintenance only — no scheduled crawl (Jeff operates the scraper)', VC.routes.some(r => r.src === '/api/freshness-check' && r.dest === '/api/freshness-check.js') &&
  !VC.crons.some(c => c.path === '/api/freshness-check') && VC.crons.some(c => c.path === '/api/freshness-check?mode=daily'));
const SRC = readFileSync('api/freshness-check.js', 'utf8');
check('cron: edge runtime, CRON_SECRET or ?key auth, never PATCHes deals', /runtime: 'edge'/.test(SRC) && /CRON_SECRET/.test(SRC) && /searchParams\.get\('key'\)/.test(SRC) && !/deals:/.test(SRC.replace(/venues\(id,url,deals,days,active\)/, '')));

process.env.SUPABASE_URL = 'https://x.supabase.co'; process.env.SUPABASE_SERVICE_KEY = 'svc'; process.env.CRON_SECRET = 'cron';
const { default: handler, runChecks } = await import('../api/freshness-check.js');
check('cron rejects unauthenticated calls', (await handler(new Request('https://w/api/freshness-check'))).status === 401);

const VID = '11111111-1111-4111-8111-111111111111', VID2 = '22222222-2222-4222-8222-222222222222';
const SITE = '<html><body><a href="/happy-hour">Happy Hour</a><p>Welcome</p></body></html>';
const HH = '<h2>Happy Hour</h2><p>Monday - Friday 3pm - 6pm</p>';
const calls = [];
const sources = [
  { venue_id: VID, site_url: 'https://a.test/', segment: 'independent', platform: null, pages: [], venue: { id: VID, url: 'https://a.test/', deals: ['Happy hour Mon-Fri 3pm-6pm'], days: [], active: true } },
  { venue_id: VID2, site_url: 'https://b.test/', segment: 'chain', platform: null, pages: [], venue: { id: VID2, url: 'https://b.test/', deals: ['Happy hour daily 4pm-7pm'], days: [], active: true } },
];
globalThis.fetch = async (url, init = {}) => {
  url = String(url); calls.push({ url, init });
  const J = b => new Response(JSON.stringify(b), { status: 200 });
  if (url.includes('/rest/v1/freshness_segments')) return J([{ segment: 'independent', check_hours: 72 }, { segment: 'chain', check_hours: 168 }]);
  if (url.includes('/rest/v1/venue_sources?select')) return J(sources);
  if (url.includes('/rest/v1/')) return new Response('', { status: 201 });
  const page = url.endsWith('/happy-hour') ? HH : SITE;
  return new Response(page, { status: 200, headers: { 'content-type': 'text/html', etag: '"e1"' } });
};
const NOW = Date.parse('2026-12-16T12:00:00Z');
const res = await runChecks({ now: NOW });
const body = u => JSON.parse(calls.find(c => c.url.includes(u) && c.init.method === 'POST').init.body);
check('cron: both due venues checked, both changed on first run', res.checked === 2 && res.changed === 2);
check('cron: matching site → parser verification + last_verified_at', (() => { const v = body('/rest/v1/venue_field_verifications'); return v.length === 1 && v[0].venue_id === VID && v[0].field === 'hh_window' && v[0].method === 'parser_text' && v[0].source_url === 'https://a.test/happy-hour'; })() &&
  calls.some(c => c.init.method === 'PATCH' && c.url.includes(`venues?id=in.(${VID})`) && JSON.parse(c.init.body).last_verified_at));
check('cron: contradicting site → queued as mismatch with evidence', (() => { const q = calls.filter(c => c.url.includes('rpc/enqueue_verification')).map(c => JSON.parse(c.init.body)); return q.length === 1 && q[0].p_venue === VID2 && q[0].p_reason === 'mismatch' && q[0].p_evidence.site_deal_lines[0] === 'Happy hour Mon–Fri 3pm–6pm'; })());
check('cron: next check by segment cadence (independent ~72h, chain ~168h) + hashes stored', (() => {
  const u = body('/rest/v1/venue_sources?on_conflict'); const a = u.find(x => x.venue_id === VID), b = u.find(x => x.venue_id === VID2);
  const h = x => (Date.parse(x.next_check_at) - NOW) / 3600e3;
  return h(a) > 64 && h(a) < 80 && h(b) > 150 && h(b) < 185 && a.pages.length === 2 && a.pages.every(p => /^[0-9a-f]{32}$/.test(p.hash)) && a.last_verdict === 'match';
})());
check('cron: check events logged per venue', body('/rest/v1/venue_check_events').length === 2);

// Second run with the stored hashes: nothing changed → no parse, no queue.
const stored = body('/rest/v1/venue_sources?on_conflict');
sources[0] = { ...sources[0], ...stored.find(x => x.venue_id === VID) };
sources.splice(1, 1);
calls.length = 0;
const res2 = await runChecks({ now: NOW + 3 * 864e5 });
check('cron: unchanged pages → no re-parse, no queue, no verification', res2.checked === 1 && res2.changed === 0 && res2.verified === 0 && res2.queued === 0 && !calls.some(c => c.url.includes('venue_field_verifications')));

// JSON-LD menus (Toast Websites, Square Online, Popmenu…) on any platform
const LD = '<script type="application/ld+json">{"@type":"Restaurant","hasMenu":{"@type":"Menu","name":"Happy Hour","hasMenuSection":[{"@type":"MenuSection","name":"Mon-Fri 3-6pm","hasMenuItem":[{"@type":"MenuItem","name":"Margarita","offers":{"@type":"Offer","price":"8.00"}}]}]}}</script>';
check('toast + square parsers read JSON-LD menus; other platforms read them too', ['toast', 'square', 'wordpress', 'other'].every(p => { const b = parsePage(LD, p).blocks; return b.some(x => x.menu === 'Happy Hour' && x.items[0].name === 'Margarita' && x.items[0].prices[0] === 8); }) &&
  extractVenue([{ url: 'x', parsed: parsePage(LD, 'toast') }]).deal_lines[0] === 'Happy hour Mon–Fri 3pm–6pm');
check('build order follows the fingerprint report (Toast, Square, WordPress, SpotHopper, Wix first)', DEDICATED.slice(0, 5).join() === 'toast,square,wordpress,spothopper,wix');

// Operator tooling (Jeff runs it; no Claude-session crawling)
const { validateFile } = await import('../scripts/venue-data/ingest.mjs');
check('ingest: accepts a clean crew file', validateFile({ pairs: [{ venue: 'x', category: 'cocktail', hh_price: 8, regular_price: 12, source_url: 'https://bar.test/hh' }], corrections: [{ venue: 'x', deals: ['Happy hour Mon–Fri 3pm–6pm'] }] }).length === 0);
check('ingest: rejects listing-site prices, hh ≥ regular, and two time ranges on one line', (() => {
  const e = validateFile({ pairs: [{ category: 'beer', hh_price: 6, regular_price: 5, source_url: 'https://www.yelp.com/biz/x' }], additions: [{ deals: ['Happy hour Mon-Fri 3-6pm, Sat 2-4pm'] }] });
  return e.some(x => /below regular/.test(x)) && e.some(x => /own site/.test(x)) && e.some(x => /two time ranges/.test(x));
})());
check('runner + README exist and use the same pipeline', /runChecks/.test(readFileSync('scripts/venue-data/run.mjs', 'utf8')) && /operated by Jeff/.test(readFileSync('scripts/venue-data/README.md', 'utf8')));
const ING = readFileSync('sql/venue-data-ingest-20261216.sql', 'utf8');
check('ingest SQL: per-venue profile rebuild keeps pct_menu as estimate; averages from verified venues with ≥5 per city', /\(kind = 'pct_menu'\) est/.test(ING) && /per_drink_est/.test(ING) && /ca\.n >= 5/.test(ING) && /on conflict \(city_slug, category\)/.test(ING));

check('docs: lane playbook describes claim → fix → record', (() => { const d = readFileSync('docs/verification-lane.md', 'utf8'); return /claim_verification_items/.test(d) && /complete_verification_item/.test(d) && /verification_lane_runs/.test(d) && /fix the data/i.test(d); })());

console.log(failures.map(f => '  ✗ ' + f).join('\n'));
console.log(`venue-freshness: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
