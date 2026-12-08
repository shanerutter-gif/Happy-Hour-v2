// Design overhaul item 8 — the signed-out "/" landing is a real marketing
// homepage whose proof comes from live data only. Guards: no invented people
// or numbers, routing/deep links untouched, motion rules respected.
import { readFileSync } from 'node:fs';
import { appCss } from './_app-css.mjs';

const html = readFileSync('index.html', 'utf8');
const app = readFileSync('js/app.js', 'utf8');
const css = appCss();
const home = html.slice(html.indexOf('<div id="homePage"'), html.indexOf('<!-- /homePage -->'));

let pass = 0, fail = 0; const failures = [];
const check = (name, ok) => { if (ok) pass++; else { fail++; failures.push(name); } };

// ── Copy says what Spotd is ───────────────────────────────────────────────
check('hero says tonight + happy hours + your city', /Tonight's happy hours/.test(home) && /in your city/.test(home));
check('primary CTA into the app (city picker)', home.includes('onclick="mhPickCity()"'));
check('CTA to the business page', home.includes('href="/business-landing.html"'));

// ── Nothing invented ──────────────────────────────────────────────────────
for (const fake of ['Jordan K.', 'Taylor M.', 'Morgan L.', 'btf-feed-preview'])
  check(`fabricated feed preview removed (${fake})`, !home.includes(fake));
check('no hardcoded "700+" venue claim', !home.includes('700+'));
check('venue proof number starts empty (filled from live counts)', /id="mhProofVenues">&nbsp;</.test(home));
check('counts are exact PostgREST counts of active venues',
  /select\('id', \{ count: 'exact', head: true \}\)[\s\S]{0,80}\.eq\('active', true\)/.test(app));
check('partial count failure → no total claimed', app.includes("if (res.some(n => n === null)) return null"));
check('failed counts drop the figure, never guess', app.includes("getElementById('mhProofVenues')?.parentElement?.remove()"));
check('deal cards use the app\'s real deal/HH rules', /cardDealText\(v\)[\s\S]{0,40}/.test(app) && app.includes('const left = hhActive(v)') && app.includes('hhNextStartToday(v)'));
check('only venues with a real deal headline are shown', app.includes('.filter(r => r.deal)'));
check('honest empty state when today\'s happy hours are over', app.includes("happy hours in ${esc(city.name)} are over"));
check('honest error state when the load fails', app.includes("couldn't load ${esc(city.name)}'s deals"));
check('hhNow honours the homepage city timezone override', app.includes('const slug = _hhTzSlug || (state.city && state.city.slug)'));
check('tz override is always reset', /finally \{ _hhTzSlug = null; \}/.test(app));

// ── Routing / deep links / onboarding untouched ───────────────────────────
check('landing data only loads when the landing is on screen', app.includes("hp.style.display !== 'none' && !state.city"));
check('skips while a stored session is restoring', app.includes("k.startsWith('sb-') && k.endsWith('-auth-token')) return;"));
check('signed-in auto-enter still in boot', app.includes("// Auto-enter last city (or default San Diego) if user is signed in"));
for (const dl of ["deepParams.get('list')", "deepParams.get('spot')", "deepParams.get('happening') === '1'", "orgParams.get('signup') === '1'"])
  check(`deep link still handled: ${dl}`, app.includes(dl));
check('obInit still called at boot', app.includes("if (typeof obInit === 'function') obInit();"));
check('SEO hub links still in the landing footer', home.includes('href="/spots"') && home.includes('href="/happy-hour/san-diego"'));

// ── Motion rules ──────────────────────────────────────────────────────────
const block = css.slice(css.indexOf('MARKETING HOME (design overhaul item 8)'));
check('marketing CSS block exists', block.length > 100);
check('entrance animates transform/opacity only', /@keyframes mhRise\{from\{opacity:0;transform:translate3d\(0,8px,0\)\}to\{opacity:1;transform:none\}\}/.test(block));
check('uses motion tokens', block.includes('var(--dur-base) var(--ease-out)') && block.includes('var(--dur-fast)'));
check('reduced-motion fallback', block.includes('prefers-reduced-motion:reduce'));
check('no backdrop-filter on the repeated cards', !/\.mh-deal[^{]*\{[^}]*backdrop-filter/.test(block));
// At least the item-8 bump (later fixes bump further).
const ver = f => (html.match(new RegExp(f.replace('.', '\\.') + '\\?v=(\\d{8}[a-z])')) || [])[1] || '';
check('cache bumped', ver('app.js') >= '20261208g' && ver('tokens.css') >= '20261208g');

console.log(`overhaul-marketing-home: ${pass} passed, ${fail} failed`);
if (fail) { console.log('FAILURES:\n - ' + failures.join('\n - ')); process.exit(1); }
