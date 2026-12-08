// Fix A (branded first-load loader) + fix B (venue-sheet hero photo persists
// across scrolling; Check-in CTA matches Directions), 2026-12-08.
import { readFileSync } from 'node:fs';
import { appCss } from './_app-css.mjs';

const js = readFileSync('js/app.js', 'utf8');
const css = appCss();
const html = readFileSync('index.html', 'utf8');

let pass = 0, fail = 0; const failures = [];
const check = (name, ok) => { if (ok) pass++; else { fail++; failures.push(name); } };

// ── Fix A ──
check('enterCity paints the branded loader', /getElementById\('cardsGrid'\)\.innerHTML = spotdLoaderHTML\(/.test(js));
check('no feed-shaped skeleton blocks left in app.js', !/skel-hero|skel-compact|skel-std|skel-wrap/.test(js));
check('dead renderFeedSkeleton removed', !/function renderFeedSkeleton/.test(js));
check('spotdLoaderHTML defined with role=status', /function spotdLoaderHTML\(/.test(js) && /class="spotd-loader" role="status" aria-live="polite"/.test(js));
const lStart = css.indexOf('BRANDED LOADER (fix A');
const lEnd = css.indexOf('VENUE SHEET HERO PERSISTENCE');
const loader = css.slice(lStart, lEnd);
check('loader CSS block exists', lStart > 0 && lEnd > lStart);
const kfs = [...loader.matchAll(/@keyframes\s+[\w-]+\s*\{([\s\S]*?\})\s*\}/g)].map(m => m[1]);
check('loader keyframes animate transform/opacity only', kfs.length >= 5 && kfs.every(k => {
  const props = [...k.matchAll(/([a-z-]+)\s*:/g)].map(m => m[1]);
  return props.every(p => p === 'transform' || p === 'opacity');
}));
check('loader uses motion tokens', /var\(--dur-base\)/.test(loader) && /var\(--ease-out\)/.test(loader) && /var\(--ease-standard\)/.test(loader));
check('loader has a reduced-motion fallback', /prefers-reduced-motion:reduce\)\{[\s\S]*\.spotd-loader-pin[^}]*animation:none/.test(loader));

// ── Fix B ──
check('_heroImgLoaded helper defined', /function _heroImgLoaded\(img, primary\)/.test(js));
check('hero images use _heroImgLoaded (carousel + single)', (js.match(/onload="_heroImgLoaded\(this,/g) || []).length === 2);
check('primary hero image decodes sync', /fetchpriority="high" decoding="sync"/.test(js));
check('placeholder removed once the photo has loaded', /\.modal-hero-wrap\.has-photo \.modal-hero-empty\{display:none\}/.test(css));
check('loaded photo also painted as background', /\.modal-hero-wrap\.hero-bg,\.modal-hero-slide\.hero-bg\{background-size:cover/.test(css));
check('hero img filter dropped (beats uplevel.css)', /#modalContent \.modal-hero-wrap img\{filter:none\}/.test(css));
check('check-in CTA centred, 16px radius, 15px like Directions',
  /\.vs-ctas \.modal-checkin-cta\{justify-content:center;[^}]*border-radius:16px;[^}]*font-size:15px;/.test(css)
  && /\.vs-directions\{[^}]*border-radius:16px;[^}]*font-size:15px;/.test(css));
check('check-in CTA icon matches Directions icon size', /\.vs-ctas \.modal-checkin-cta \.icn\{width:18px;height:18px/.test(css));

// ── Cache ──
const ver = f => (html.match(new RegExp(f.replace('.', '\\.') + '\\?v=(\\d{8}[a-z])')) || [])[1] || '';
check('style.css cache bumped', ver('tokens.css') >= '20261208h');
check('app.js cache bumped', ver('app.js') >= '20261208h');

console.log(`loader-and-sheet-photo: ${pass} passed, ${fail} failed`);
if (fail) { failures.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
