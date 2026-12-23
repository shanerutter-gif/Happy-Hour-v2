// Editorial intros guard (node) — Build Desk brief 2026-12-21, batch 3.
// Run: node tests/hood-editorial-intros.test.mjs
// North Park + Gaslamp Quarter carry their own intro. It must be computed from
// the venues on the page (no hardcoded facts), and nothing else may move:
// title, meta, canonical, JSON-LD, ?day= views and every other page.
import handler from '../api/happy-hour.js';

let passed = 0, failed = 0; const failures = [];
const check = (n, c, d) => { if (c) passed++; else { failed++; failures.push(n + (d !== undefined ? ' — ' + JSON.stringify(d).slice(0, 700) : '')); } };

process.env.SUPABASE_URL = 'https://db.test'; process.env.SUPABASE_SERVICE_KEY = 'k';
const WK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], ALL = [...WK, 'Sat', 'Sun'];
const v = (neighborhood, name, cuisine, days, deals) => ({ id: name, neighborhood, name, cuisine, days, deals, photo_url: 'https://p.test/x.jpg', has_happy_hour: true, last_verified_at: '2026-12-16' });
const NP = [
  v('North Park', 'Air Conditioned Lounge', 'Lounge', ['Wed', 'Thu', 'Fri', 'Sat', 'Sun'], ['Happy Hour Wed–Sun 5pm–8pm']),
  v('North Park', 'Botanica Art & Cocktail Bar', 'Cocktail Bar', ['Tue', 'Sat', 'Sun'], ['Happy Hour Tue–Sun 5pm–7pm']),
  v('North Park', 'North Park Beer Company', 'Bar', WK, ['Happy hour Mon–Fri 3-6pm']),
  v('North Park', 'Fall Brewing North Park', 'Brewery', ALL, ['Pints from $6']),
  v('North Park', 'Part Time Lover', 'Cocktail bar and listening bar', [], ['No traditional happy hour', 'Glasses $12']),
  v('North Park', 'Shank & Bone', 'Vietnamese', WK, ['Happy Hour Mon–Fri 3pm–6pm']),
  v('North Park', 'Mabel\'s', 'Seafood', WK, ['Happy hour Mon-Fri 3pm-5pm']),
  v('North Park', 'West Coast Tavern', 'Gastropub', WK, ['Late night HH 11pm-12am']),
  v('North Park', 'Siamo Napoli', 'Italian', ALL, ['Happy hour daily 4–6pm · Fri–Sat late night 9–11pm']),
];
const GL = [
  ...['Fleming’s Prime Steakhouse & Wine Bar', 'Morton\'s The Steakhouse', 'STK Steakhouse'].map(n => v('Gaslamp Quarter', n, 'Bar', ALL, ['Happy hour daily 4pm-6:30pm, bar only'])),
  v('Gaslamp', 'Sunbird Rooftop', 'American', ALL, ['Happy hour 4pm-6pm']),
  ...Array.from({ length: 8 }, (_, i) => v('Gaslamp Quarter', `Bar ${i}`, 'Bar', WK, ['Happy hour Mon-Fri 3pm-6pm'])),
];
const HC = [v('Hillcrest', 'Hill Bar', 'Bar', WK, ['Happy hour Mon-Fri 3pm-6pm'])];
async function page(rows, q) {
  globalThis.fetch = async () => new Response(JSON.stringify(rows), { status: 200 });
  const r = await handler(new Request(`https://www.spotd.biz/api/happy-hour?${q}`, { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0 Safari/537.36' } }));
  const html = await r.text();
  return { status: r.status, html, intro: (html.match(/<div class="hh-intro">([\s\S]*?)<\/div>/) || [])[1] || '' };
}
const text = s => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const TEMPLATE = /from dive-bar well drinks to half-price oysters/;
const rows = [...NP, ...GL, ...HC];

const np = await page(rows, 'city=san-diego&neighborhood=north-park');
check('North Park renders', np.status === 200, np.status);
check('North Park no longer uses the template line', !TEMPLATE.test(np.html));
check('North Park: count and rank come from the data', /North Park has 9 happy hour spots on Spotd right now, the second-most of any San Diego neighborhood\./.test(text(np.intro)), text(np.intro));
check('North Park: breweries counted and named', /2 are breweries: North Park Beer Company and Fall Brewing North Park\./.test(text(np.intro)), text(np.intro));
check('a spot with no happy hour is never named', !/Part Time Lover/.test(np.intro), text(np.intro));
check('times are counted from the listed windows', /Of the 6 that list a happy hour time, 3 start in the 3pm hour and 5 are still going after 5pm\./.test(text(np.intro)), text(np.intro));
check('weekend counts come from the days listed', /4 run one on Saturday and 4 on Sunday\./.test(text(np.intro)), text(np.intro));
check('late-night line names only late-night happy hours', /Look at West Coast Tavern and Siamo Napoli, which list a late-night happy hour\./.test(text(np.intro)), text(np.intro));
check('verify-with-the-venue line stays', /always verify directly with the venue/.test(np.intro));

const gl = await page(rows, 'city=san-diego&neighborhood=gaslamp-quarter');
check('Gaslamp has its own intro', !TEMPLATE.test(gl.html) && /3 are steakhouses: Fleming’s Prime Steakhouse &amp; Wine Bar, Morton's The Steakhouse and STK Steakhouse\. One is a rooftop: Sunbird Rooftop\./.test(text(gl.intro)), text(gl.intro));
check('Gaslamp: most of any neighborhood', /has 12 happy hour spots on Spotd right now, the most of any San Diego neighborhood/.test(text(gl.intro)), text(gl.intro));
check('Gaslamp: bar-only deals are flagged', /the deal is for the bar area/.test(gl.intro), text(gl.intro));

// Take the breweries out of the data: the sentence goes with them.
const dry = await page(rows.filter(r => !/beer|brew/i.test(r.name)), 'city=san-diego&neighborhood=north-park');
check('a fact that leaves the data leaves the copy', !/brewer/i.test(dry.intro) && /7 happy hour spots/.test(text(dry.intro)), text(dry.intro));
const tie = await page([...NP, ...NP.map(r => ({ ...r, id: r.id + 'x', neighborhood: 'Hillcrest' }))], 'city=san-diego&neighborhood=north-park');
check('no rank is claimed on a tie', !/of any San Diego neighborhood/.test(tie.intro), text(tie.intro));

for (const [name, q] of [['Hillcrest', 'city=san-diego&neighborhood=hillcrest'], ['city page', 'city=san-diego'], ['same slug, other city', 'city=austin&neighborhood=north-park']]) {
  check(`${name}: template unchanged`, TEMPLATE.test((await page(rows, q)).intro));
}
const day = await page(rows, 'city=san-diego&neighborhood=north-park&day=tuesday');
check('?day= views are unchanged', /known to run happy hour on <strong>Tuesday<\/strong> in North Park, San Diego/.test(day.intro), text(day.intro));

// Everything search engines read outside the intro is what the template page has.
check('title unchanged', np.html.includes('<title>The Best Happy Hours in North Park, San Diego (2026) | Spotd</title>'));
check('meta description unchanged', np.html.includes(`<meta name="description" content="9 happy hour spots in North Park, San Diego. Deals, hours, maps and reviews — find tonight's spot on Spotd.">`));
check('canonical unchanged', np.html.includes('<link rel="canonical" href="https://www.spotd.biz/happy-hour/san-diego/north-park">'));
// The same venues under another city get the template intro: head + JSON-LD must match.
const head = h => h.slice(0, h.indexOf('</head>'));
const asTemplate = await page(rows, 'city=austin&neighborhood=north-park');
const norm = h => head(h).replaceAll('San Diego', 'CITY').replaceAll('Austin', 'CITY').replaceAll('san-diego', 'city').replaceAll('austin', 'city');
check('head + JSON-LD match a template page exactly', TEMPLATE.test(asTemplate.intro) && /application\/ld\+json/.test(head(np.html)) && norm(np.html) === norm(asTemplate.html));

console.log(`hood-editorial-intros: ${passed} passed, ${failed} failed`);
if (failures.length) { console.log(failures.map(f => '  FAIL: ' + f).join('\n')); process.exitCode = 1; }
