// Guards Item 15: the /drink-math calculator page, its live strip endpoint,
// and the parity between api/_lib/hh-live.js and the app's own "Happening
// now" logic in js/app.js (the counts must be the app's counts).
// Run: node tests/drink-math.test.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const app = readFileSync('js/app.js', 'utf8');
const sched = readFileSync('js/schedule.js', 'utf8');
const html = readFileSync('drink-math.html', 'utf8');
const pageJs = readFileSync('js/drink-math.js', 'utf8');
const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));
const S = require('../js/schedule.js');
const live = await import('../api/_lib/hh-live.js');

/* ── 1. Parity: app.js hhActive vs hh-live.js hhActive ───────────── */
const fnSrc = n => { const i = app.indexOf('function ' + n + '('); return app.slice(i, app.indexOf('\n}\n', i) + 2); };
const hhBlock = app.slice(app.indexOf('const HH_DAY_IDX'), app.indexOf('function fmtHHRemaining'));
check('app HH block found', hhBlock.includes('function hhActive(v)') && hhBlock.includes('function parseHHWindows(v)'));
const sb = { __AT: 0, console };
vm.createContext(sb);
vm.runInContext(`
  const RealDate = Date;
  Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(globalThis.__AT); } static now() { return globalThis.__AT; } };
  ${sched.replace(/if \(typeof module[^\n]*\n?/, '')}
  const DAYS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  let TODAY = 'Mon';
  const state = { city: null };
  ${fnSrc('getTodayHours')}
  ${hhBlock}
  this.appActive = (v, slug) => { state.city = { slug }; _hhNowAt = 0; _hhNowCache = null; const n = hhNow(); TODAY = DAYS[n.day]; return hhActive(v); };
`, sb);

const FIX = [
  { hours: 'Mon–Fri 11am–10pm · Sat–Sun 10am–11pm', days: ['Mon','Tue','Wed','Thu','Fri'], deals: ['Happy hour Mon–Fri 3pm–6pm', '$6 drafts, $8 wells'] },
  { hours: '4pm – 2am', days: ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'], deals: ['Happy Hour daily 4-7pm: $2 off', 'Late-night Fri-Sat 10pm-12am $5 shots'] },
  { hours: 'Mon–Sun 11am–11pm', days: [], deals: ['Happy hour 9am - 1pm'] },                    // starts before opening → ignored
  { hours: 'Mon–Sun 11am–10pm', days: ['Mon'], deals: ['Happy hour 11am-10pm'] },              // all-day = hours mis-filed
  { hours: '', days: ['Tue','Wed','Thu'], deals: ['3:00 PM - 6:00 PM', '$12 - $14 rolls'] },   // no hours → window only
  { hours: 'Tue–Sun 5pm–1am', days: ['Tue','Wed','Thu','Fri','Sat','Sun'], deals: ['Reverse happy hour 10pm-1am Thu-Sat'] },
  { hours: 'Mon–Fri 3pm–9pm', days: ['Mon','Tue','Wed','Thu','Fri'], deals: ['No traditional happy hour', '$5 beers 3-6pm'] },
  { hours: 'Wed–Sun 4pm–12am', days: ['Wednesday', 'Thursday'], deals: ['Happy hour 4 to 6pm Wed-Sun'] },
  { hours: 'Daily 12pm – 12am', days: ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'], deals: ['HH everyday 2:30-5:30pm', '$1 oysters'] },
  { hours: 'Mon–Thu 4–10pm, Fri–Sat 4pm–1am', days: ['Fri','Sat'], deals: ['Happy hour 4pm-7pm'] },
  { hours: 'Closed Mon · Tue–Sun 11am–9pm', days: ['Tue'], deals: ['Tuesday 3-6pm $5 margaritas'] },
  { hours: '11am-2am', days: [], deals: [] },
];
const CITIES = ['san-diego', 'new-york', 'chicago'];
const base = Date.UTC(2026, 11, 14, 8, 0); // Mon 14 Dec 2026, 08:00 UTC
let compared = 0, mismatches = 0, liveHits = 0; const mm = [];
for (const slug of CITIES) {
  for (let step = 0; step < 7 * 48; step++) {
    const at = base + step * 30 * 60000;
    sb.__AT = at;
    for (let i = 0; i < FIX.length; i++) {
      const days = S.normDaysAbbrev(FIX[i].days);
      const a = sb.appActive({ ...FIX[i], days }, slug);
      const now = live.cityNow(slug, new Date(at));
      const b = live.hhActive({ ...FIX[i], days }, now);
      compared++;
      const ar = a ? a.remaining : null, br = b ? b.remaining : null;
      if (ar !== br) { mismatches++; if (mm.length < 5) mm.push(`${slug} ${new Date(at).toISOString()} fixture ${i}: app ${ar} vs live ${br}`); }
      if (br !== null) liveHits++;
    }
  }
}
check(`hh-live matches app.js hhActive on ${compared} venue×instant checks` + (mm.length ? ' — ' + mm.join('; ') : ''), mismatches === 0);
check('fixtures actually exercise live verdicts', liveHits > 200 && liveHits < compared);

/* ── 2. liveCounts + the endpoint ───────────────────────────────── */
{
  // Tue 15 Dec 2026 16:30 in San Diego = 00:30 UTC Wed.
  const at = new Date(Date.UTC(2026, 11, 16, 0, 30));
  const vs = [
    { hours: 'Mon–Sun 11am–11pm', days: [], deals: ['Happy hour daily 3pm-6pm'] },   // on, 90 min left
    { hours: 'Mon–Sun 11am–11pm', days: [], deals: ['Happy hour daily 4pm-5pm'] },   // on, 30 min left
    { hours: 'Mon–Sun 11am–11pm', days: [], deals: ['Happy hour daily 5pm-7pm'] },   // later
    { hours: 'Mon–Sun 11am–11pm', days: [], deals: ['$5 beers'] },                   // no window
  ];
  const c = live.liveCounts(vs, 'san-diego', at);
  check('liveCounts: on now / ending within the hour', c.onNow === 2 && c.endingSoon === 1 && c.venues === 4);
  check('liveCounts: typical window = most common start/end', c.window && c.window.start === 15 * 60 && c.window.venues === 3);
  check('liveCounts: unknown city → null', live.liveCounts(vs, 'paris', at) === null);
}
{
  process.env.SUPABASE_URL = 'https://x.supabase.co';
  process.env.SUPABASE_SERVICE_KEY = 'svc';
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(url);
    const rows = [{ id: 'a', hours: 'Mon–Sun 12am–11:59pm', days: ['Monday'], deals: ['x'] }];
    return new Response(JSON.stringify(rows), { status: 200, headers: { 'Content-Range': '0-0/1' } });
  };
  const { default: handler } = await import('../api/drink-math-live.js');
  const bad = await handler(new Request('https://www.spotd.biz/api/drink-math-live?city=paris'));
  check('endpoint rejects unknown cities', bad.status === 400);
  const ok = await handler(new Request('https://www.spotd.biz/api/drink-math-live?city=chicago'));
  const j = await ok.json();
  check('endpoint returns counts + city clock', ok.status === 200 && j.city === 'chicago' && j.tz === 'America/Chicago' && typeof j.on_now === 'number' && typeof j.ending_within_hour === 'number' && j.venues === 1);
  check('endpoint reads active venues of that city only', /active=eq\.true/.test(calls[0]) && /city_slug=eq\.chicago/.test(calls[0]) && /select=id,deals,days,hours/.test(calls[0]));
  check('endpoint is edge-cached ~60s', /s-maxage=60/.test(ok.headers.get('Cache-Control') || ''));
  check('endpoint has CORS', ok.headers.get('Access-Control-Allow-Origin') === '*');
  globalThis.fetch = async () => { throw new Error('down'); };
  const down = await handler(new Request('https://www.spotd.biz/api/drink-math-live?city=miami'));
  check('endpoint fails honestly (503, no numbers)', down.status === 503);
  const src = readFileSync('api/drink-math-live.js', 'utf8');
  check('endpoint is edge runtime', /^export const config = \{ runtime: 'edge' \};/.test(src));
}

/* ── 3. Calculator math ─────────────────────────────────────────── */
const DM = require('../js/drink-math.js');
{
  const r = DM.compute('san-diego', 'cocktail', 3, 4);   // $15 → $9
  check('per night = drinks × (full − hh)', r.perNight === 18);
  check('per month / year / 10 years', r.perMonth === 72 && r.perYear === 864 && r.tenYears === 8640);
  check('free nights out = year ÷ a happy-hour night', r.freeNights === 32);   // 864 / 27
  check('free drinks = year ÷ hh price', r.freeDrinks === 96);
  check('full vs hh yearly totals', r.fullPerYear === 2160 && r.hhPerYear === 1296);
  check('every city has all three orders with full > hh', DM.CITIES.length === 7 && DM.CITIES.every(c => ['cocktail', 'beer', 'wine'].every(o => { const p = DM.PRICES[c.slug][o]; return p && p[0] > p[1] && p[1] > 0; })));
  check('city list matches the live cities', DM.CITIES.map(c => c.slug).sort().join() === Object.keys(S.CITY_TZ).sort().join());
  check('UTM helper tags Spotd links only', DM.withUtm('/', 'x') === 'https://www.spotd.biz/?utm_source=drink-math&utm_medium=tool&utm_campaign=drink-math&utm_content=x'
    && DM.withUtm('https://apps.apple.com/us/app/spotd/id6760452388') === 'https://apps.apple.com/us/app/spotd/id6760452388');
}

/* ── 4. Page structure ──────────────────────────────────────────── */
check('route /drink-math → page (Item 19: the SSR renderer serves the static template with the SEO layer)', vercel.routes.some(r => r.src === '/drink-math' && r.dest === '/api/drink-math-page.js'));
check('route for the live endpoint', vercel.routes.some(r => r.src === '/api/drink-math-live'));
check('canonical on www', /<link rel="canonical" href="https:\/\/www\.spotd\.biz\/drink-math">/.test(html));
check('in sitemap-pages', readFileSync('sitemap-pages.xml', 'utf8').includes('https://www.spotd.biz/drink-math'));
const iApp = html.indexOf('id="dmApp"'), iRes = html.indexOf('id="dmResult"'), iClose = html.indexOf('<section class="dm-app dm-app--close"');
check('mid-page app section comes right after the result', iRes > 0 && iApp > iRes && html.slice(iRes, iApp).split('<section').length === 2);
check('mid-page headline', html.includes("You don't need to go out less. You need to go out <em>at 4.</em>"));
check('closing app section repeats the CTA with the savings number', iClose > iApp && /Your <em id="dmCloseAmt">/.test(html) && /dmCloseAmt'\), 'close', r\.perYear/.test(pageJs));
check('App Store link (id 6760452388) in both app sections', (html.match(/apps\.apple\.com\/us\/app\/spotd\/id6760452388/g) || []).length === 2);
check('web-app link in both app sections', (html.match(/class="dm-weblink"/g) || []).length === 2);
check('promotion is not a dismissible banner', !/dismiss|close-btn|aria-label="Close/i.test(html.slice(iApp, html.indexOf('</main>'))));
check('prices labelled as typical estimates', /Prices are typical city prices, not prices from Spotd venue data/.test(html) && /Typical ' \+ cityName/.test(pageJs));
check('live strip reads the real endpoint', /\/api\/drink-math-live\?city=/.test(pageJs) && !/Math\.random/.test(pageJs));
check('live strip is honest when counts fail', /Live counts unavailable right now/.test(pageJs));
check('share: copy text + 1080×1350 PNG', /c\.width = W; c\.height = H/.test(pageJs) && /W = 1080, H = 1350/.test(pageJs) && /toBlob\(/.test(pageJs) && /clipboard/.test(pageJs));
check('share link + copy carry UTM', /utm_campaign=share/.test(pageJs) && /\+ UTM \+/.test(pageJs));
check('all page links get UTM tags', /function tagLinks/.test(pageJs) && /withUtm\(href/.test(pageJs));
check('analytics + consent loaded', /js\/consent\.js\?v=/.test(html) && /js\/site-analytics\.js\?v=/.test(html));
check('motion: transform/opacity only', !/transition:[^;]*(width|height|top|left|margin)/.test(html));
check('reduced-motion fallback', /prefers-reduced-motion: reduce/.test(html));

console.log(`drink-math: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
