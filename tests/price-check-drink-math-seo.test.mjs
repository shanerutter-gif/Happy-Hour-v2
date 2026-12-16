// Guards Item 19: the Happy Hour Price Check game (/price-check) and the Drink
// Math SEO pass (/drink-math). Renders both edge handlers against a mocked
// Supabase + the real drink-math.html template, runs the game's pure helpers,
// and checks the data-honesty rules (verified pairs only; decoys never in HTML).
// Run: node tests/price-check-drink-math-seo.test.mjs
import { readFileSync } from 'node:fs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

process.env.SUPABASE_URL = 'https://x.supabase.co'; process.env.SUPABASE_SERVICE_KEY = 'svc';
const TPL = readFileSync('drink-math.html', 'utf8');
const CITIES = ['san-diego', 'orange-county', 'los-angeles', 'new-york', 'chicago', 'austin', 'miami'];
const avg = CITIES.flatMap(c => ['drink', 'cocktail', 'beer', 'wine', 'food'].map(k => ({ city_slug: c, category: k, avg_saving: c === 'san-diego' ? 2.56 : 3, n_venues: 12, n_pairs: 40, scope: c === 'miami' && k === 'wine' ? 'all_cities' : 'city' })));
const venues = [], pairs = [];
for (let i = 0; i < 44; i++) {
  const c = i < 34 ? 'san-diego' : 'miami';
  venues.push({ id: 'v' + i, name: i === 0 ? 'The <Script> Bar' : 'Bar ' + i, city_slug: c, neighborhood: 'Gaslamp', savings_profile: { per_drink: 1 + i / 10 } });
  pairs.push({ venue_id: 'v' + i, city_slug: c, category: 'cocktail', item: 'house margarita', regular_price: 12, hh_price: 8, saving: 4, kind: 'same_item' });
}
const seen = [];
globalThis.fetch = async (u) => {
  u = String(u); seen.push(u);
  if (u.endsWith('/drink-math.html')) return new Response(TPL);
  if (u.includes('savings_city_averages')) return new Response(JSON.stringify(avg));
  if (u.includes('venue_price_pairs')) return new Response(JSON.stringify(pairs));
  if (u.includes('/rest/v1/venues')) return new Response(JSON.stringify(venues), { headers: { 'content-range': `0-${venues.length - 1}/${venues.length}` } });
  return new Response('[]');
};
const PC = (await import('../api/price-check.js')).default;
const DMP = (await import('../api/drink-math-page.js')).default;
const get = async (h, u) => { const r = await h(new Request(u)); return { status: r.status, t: await r.text(), cc: r.headers.get('cache-control') }; };
const ld = t => [...t.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => JSON.parse(m[1]));

// ── Data source ─────────────────────────────────────────────────────────────
await get(PC, 'https://www.spotd.biz/price-check');
const pq = seen.find(u => u.includes('venue_price_pairs'));
check('pairs query: kind in (same_item, explicit), prices not null — no pct_menu/off_menu/stated_off', /kind=in\.\(same_item,explicit\)/.test(pq) && /regular_price=not\.is\.null/.test(pq) && /hh_price=not\.is\.null/.test(pq));

// ── /price-check ────────────────────────────────────────────────────────────
const nat = await get(PC, 'https://www.spotd.biz/price-check');
const sd = await get(PC, 'https://www.spotd.biz/price-check?c=san-diego');
const mia = await get(PC, 'https://www.spotd.biz/price-check?c=miami');
const shared = await get(PC, 'https://www.spotd.biz/price-check?c=san-diego&s=7&saved=40');
const pool = t => JSON.parse(t.match(/<script type="application\/json" id="pcData">([\s\S]*?)<\/script>/)[1]);
check('national + city edition render, cached at the edge', nat.status === 200 && sd.status === 200 && /s-maxage=3600/.test(sd.cc));
check('unique search-shaped titles per edition ("happy hour game" / "quiz" + city)', /Happy Hour Game: Price Check Quiz/.test(nat.t) && /<title>San Diego Happy Hour Game: Price Check Quiz/.test(sd.t) && /<h1 class="pc-title">Happy Hour Price Check: <em>San Diego<\/em><\/h1>/.test(sd.t));
check('city edition pool = that city only; national = all', pool(sd.t).length === 34 && pool(sd.t).every(p => p.c === 'san-diego') && pool(nat.t).length === 44);
check('city below 30 pairs → national pool, labelled, noindex + canonical to /price-check', pool(mia.t).length === 44 && /national edition/.test(mia.t) && /noindex/.test(mia.t) && /rel="canonical" href="https:\/\/www\.spotd\.biz\/price-check"/.test(mia.t));
check('Game + FAQPage + BreadcrumbList JSON-LD; FAQ mirrored visibly', (() => {
  const j = ld(sd.t); const faq = j.find(x => x['@type'] === 'FAQPage');
  return j.some(x => x['@type'] === 'Game') && j.some(x => x['@type'] === 'BreadcrumbList') && faq && faq.mainEntity.length >= 3 &&
    faq.mainEntity.every(q => sd.t.includes(`<h3 class="blog-faq-q">${q.name.replace(/&/g, '&amp;').replace(/'/g, '&#39;')}</h3>`));
})());
check('FAQ answers use the real city average', ld(sd.t).find(x => x['@type'] === 'FAQPage').mainEntity.some(q => /\$2\.56 per drink/.test(q.acceptedAnswer.text)));
check('every venue in the edition links to its /spots/ page', (sd.t.match(/<ul class="pc-venues">([\s\S]*?)<\/ul>/)[1].match(/href="\/spots\//g) || []).length === 34);
check('city-averages table is in the indexable explainer', /Average happy-hour saving per drink/.test(sd.t) && /<td>\$2\.56<\/td>/.test(sd.t));
check('decoys are never in the HTML: the only prices are the real pairs', (() => {
  const p = pool(sd.t); return p.every(x => x.p === 8 && x.r === 12) && !/decoy/i.test(sd.t.replace(/<script src[^>]*><\/script>/g, '').replace(/two wrong answers[^.]*\./gi, ''));
})());
check('venue names are escaped (no HTML injection from data)', !/<Script> Bar/.test(sd.t) && /The &lt;Script&gt; Bar/.test(sd.t) && !/<\/script> Bar/i.test(sd.t));
check('OG/Twitter share image; a shared score link carries the score', /twitter:card" content="summary_large_image"/.test(sd.t) && /og:image" content="https:\/\/www\.spotd\.biz\/api\/share-card\?kind=price-check&amp;city=san-diego"/.test(sd.t) &&
  /og:image" content="[^"]*s=7&amp;saved=40"/.test(shared.t) && /I scored 7\/10/.test(shared.t));
check('links to Drink Math + city hub; unknown city 404s', /href="\/drink-math\/san-diego"/.test(sd.t) && /href="\/happy-hour\/san-diego"/.test(sd.t) && (await PC(new Request('https://www.spotd.biz/price-check?c=atlantis'))).status === 404);

// ── Game helpers ────────────────────────────────────────────────────────────
const G = (await import('../js/price-check.js')).default || globalThis.PriceCheck;
let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
check('10 rounds, one per venue first', (() => { const r = G.pickRounds(pool(sd.t).map(p => ({ ...p })), rnd); return r.length === 10 && new Set(r.map(x => x.s)).size === 10; })());
check('decoys: 2, below regular, > 0, ≥ $0.75 from the real price and each other, menu-rounded', (() => {
  for (const [reg, hh] of [[12, 8], [7, 5], [16, 8], [5, 3], [14.5, 9.5], [9, 8], [24, 16], [4, 2]]) {
    for (let k = 0; k < 40; k++) {
      const d = G.decoys(reg, hh, rnd);
      if (d.length !== 2) return false;
      if (!d.every(x => x > 0 && x < reg && Math.abs(x - hh) >= 0.75)) return false;
      if (Math.abs(d[0] - d[1]) < 0.75) return false;
      if (Number.isInteger(reg) && Number.isInteger(hh) && !d.every(Number.isInteger)) return false;
    }
  }
  return true;
})());
check('found savings = sum of (regular − HH) over correct rounds', G.foundSavings([{ r: 12, p: 8 }, { r: 10, p: 7 }, { r: 9, p: 5 }], [true, false, true]) === 8);
const JS = readFileSync('js/price-check.js', 'utf8');
check('fail state "Full Price!" + end-screen CTAs (venue pages, Drink Math, app) + share', /Full Price!/.test(JS) && /See your real number: Drink Math/.test(JS) && /href="\/spots\/'/.test(JS) && /apps\.apple\.com/.test(JS) && /navigator\.share/.test(JS));

// ── /drink-math ─────────────────────────────────────────────────────────────
const dm = await get(DMP, 'https://www.spotd.biz/drink-math');
const dmc = await get(DMP, 'https://www.spotd.biz/drink-math?c=san-diego');
const dms = await get(DMP, 'https://www.spotd.biz/drink-math?city=austin&order=beer&d=2&n=6');
check('search-shaped titles ("happy hour savings calculator" + city variant), one title/canonical each', /<title>Happy Hour Savings Calculator/.test(dm.t) && /<title>San Diego Happy Hour Savings Calculator/.test(dmc.t) &&
  (dmc.t.match(/<title>/g) || []).length === 1 && (dmc.t.match(/rel="canonical"/g) || []).length === 1 && /rel="canonical" href="https:\/\/www\.spotd\.biz\/drink-math\/san-diego"/.test(dmc.t));
check('WebApplication + FAQPage + BreadcrumbList, FAQ from real averages', (() => { const j = ld(dmc.t); const f = j.find(x => x['@type'] === 'FAQPage'); return j.some(x => x['@type'] === 'WebApplication') && j.some(x => x['@type'] === 'BreadcrumbList') && f && f.mainEntity.some(q => /\$2\.56 per drink/.test(q.acceptedAnswer.text)); })());
check('indexable city-averages table + top-savings venue links OUT', /What Spotd's venue data shows/.test(dmc.t) && /<table class="dm-table dm-table--data"/.test(dmc.t) && (dmc.t.match(/<div class="dm-top">[\s\S]*?<\/div>/)[0].match(/href="\/spots\//g) || []).length === 8);
check('city edition preselects the city + localised H1; national keeps the original H1', /window\.__dmCity="san-diego"/.test(dmc.t) && /cost you<\/em> in San Diego\?/.test(dmc.t) && /cost you<\/em> a year\?/.test(dm.t));
check('share link → OG image with the visitor\'s own number (server-computed)', /og:image" content="https:\/\/www\.spotd\.biz\/api\/share-card\?kind=drink-math&amp;city=austin&amp;order=beer&amp;d=2&amp;n=6"/.test(dms.t) && /I&#39;d keep \$\d/.test(dms.t));
check('links to the game and city editions', /href="\/price-check\/san-diego"/.test(dmc.t) && /href="\/drink-math\/chicago"/.test(dmc.t));
const DMJS = readFileSync('js/drink-math.js', 'utf8');
check('calculator reads window.__dmCity for city editions', /window\.__dmCity/.test(DMJS));

// ── Share card ──────────────────────────────────────────────────────────────
const { cardFor } = await import('../api/share-card.js');
check('share card: numbers computed/bounded server-side; junk → 400', (() => {
  const a = cardFor(new URLSearchParams('kind=drink-math&city=san-diego&order=cocktail&d=3&n=4'));
  const b = cardFor(new URLSearchParams('kind=price-check&s=99&saved=5000'));
  return /^\$[\d,]+$/.test(a.big) && b.big === '10/10' && /\$999 /.test(b.sub) && cardFor(new URLSearchParams('kind=evil')) === null &&
    !JSON.stringify(cardFor(new URLSearchParams('kind=drink-math&city=<x>&order=cocktail&d=3&n=4'))).includes('<x>');
})());

// ── Wiring ──────────────────────────────────────────────────────────────────
const VC = JSON.parse(readFileSync('vercel.json', 'utf8'));
check('routes: /drink-math(+city), /price-check(+city), share card (Node, Chromium bundled)',
  ['/drink-math', '/drink-math/([a-z-]+)', '/price-check', '/price-check/([a-z-]+)', '/api/share-card'].every(s => VC.routes.some(r => r.src === s)) && /chromium/.test(VC.functions['api/share-card.js'].includeFiles));
const SM = readFileSync('sitemap-pages.xml', 'utf8');
check('sitemap: game + editions + calculator city pages', ['/price-check<', '/price-check/san-diego<', '/drink-math/miami<'].every(s => SM.includes('https://www.spotd.biz' + s)));
check('linked from homepage, city pages and the app', /href="\/price-check"/.test(readFileSync('index.html', 'utf8')) && /href="\/drink-math"/.test(readFileSync('index.html', 'utf8')) &&
  /href="\/price-check\$\{/.test(readFileSync('api/happy-hour.js', 'utf8')) && /priceCheckEntryHTML\(\)/.test(readFileSync('js/app.js', 'utf8')));

console.log(failures.map(f => '  ✗ ' + f).join('\n'));
console.log(`price-check-drink-math-seo: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
