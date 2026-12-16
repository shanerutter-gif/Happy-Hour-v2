// Item 21 guard: Price Check is unmistakably a game, opens as a full-screen
// in-app screen (never a main-frame navigation that can fall into the iOS
// Offline Mode list), and the page leads with an animated game stage.
import { readFileSync } from 'node:fs';
let pass = 0, fail = 0;
const check = (name, ok) => { if (ok) pass++; else { fail++; console.log('  ✗ ' + name); } };
const app = readFileSync('js/app.js', 'utf8');
const fn = name => { const i = app.indexOf('function ' + name + '('); return i < 0 ? '' : app.slice(i, app.indexOf('\n}\n', i) + 2); };
const css = readFileSync('css/app/15-overhaul.css', 'utf8');
const pcss = readFileSync('css/price-check.css', 'utf8');
const js = readFileSync('js/price-check.js', 'utf8');
const page = readFileSync('api/price-check.js', 'utf8');

// 1. Entry point reads as a game
const entry = fn('priceCheckEntryHTML');
check('entry is a button that opens the in-app game (no link to the page)', /<button type="button" class="pc-entry-card" onclick="openPriceCheck\('home_card'\)"/.test(entry) && !/href=/.test(entry));
check('entry has a Game badge, title, play affordance and an accessible game label', /pc-entry-badge">Game</.test(entry) && /Price Check</.test(entry) && /pc-entry-play/.test(entry) && /aria-label="Play Happy Hour Price Check, a game/.test(entry));

// 2. Open behaviour
const open = fn('openPriceCheck'), load = fn('_pcLoad');
check('open never navigates the main frame', !/location\.(href|assign|replace)|window\.open/.test(open + load));
check('game data comes from the JSON mode, mounted in place', /\?format=json/.test(load) && /PriceCheck\.mount\(box/.test(load));
check('failed load shows an in-game error with Try again (never the venue list)', /Couldn't load the game/.test(load) && /onclick="_pcLoad\(\)">Try again/.test(load));
check('close control + back gesture + Escape + tab switch all close the game', /class="pcs-close" onclick="closePriceCheck\(\)"/.test(open) && /history\.pushState\(\{ spotdPC: 1 \}/.test(open) && /popstate', \(\) => \{ if \(_pc\.open && !\(history\.state && history\.state\.spotdPC\)\)/.test(app) && /key === 'Escape' && _pc\.open/.test(app) && /function _navHideAll\(keep\) \{\n  if \(typeof closePriceCheck === 'function'\) closePriceCheck\(\);/.test(app));
check('screen sits below the tab bar so the bottom nav stays (z 590 < 600)', /\.pcs \{[^}]*z-index: 590/.test(css) && /padding: 4px 16px var\(--nav-clear\)/.test(css));
check('animated open on transform/opacity + reduced-motion fallback', /\.pcs\.pcs--open \{ opacity: 1; transform: none;/.test(css) && /@media \(prefers-reduced-motion: reduce\) \{\n  \.pc-entry-drinks span/.test(css));
check('Next button never hides behind the tab bar / app banner', /body\.has-app-banner \.pcs-body \{ padding-bottom: calc\(var\(--nav-clear\) \+ 100px\)/.test(css) && /scroll-padding-bottom/.test(css) && /#pcNext'\)\.scrollIntoView\(\{ block: 'nearest'/.test(js));
check('venue taps open the venue sheet over the game', /onVenue: id => openModal\(id, 'venue'\)/.test(load));

// 3. Game life
check('mount() exported for the app; page auto-mounts', /API\.mount = mount/.test(js) && /mount\(el, pool, window\.__pcEdition \|\| \{\}, \{\}\)/.test(js));
check('animated start state with a Play button', /pc-intro-logo/.test(js) && /class="pc-play"/.test(js) && /@keyframes pcLogoIn/.test(pcss) && /\.pc-play::after/.test(pcss));
check('animated round transitions + staggered options', /@keyframes pcCardIn/.test(pcss) && /animation-delay: calc\(200ms \+ var\(--k, 0\) \* 80ms\)/.test(pcss));
check('instant feedback: right pops, wrong shakes, savings float', /@keyframes pcRight/.test(pcss) && /@keyframes pcShake/.test(pcss) && /floatText\(btn/.test(js));
check('score/streak motion + celebratory results (count-up, confetti)', /pc-bump/.test(js) && /function countUp/.test(js) && /function confetti/.test(js) && /@keyframes pcConfetti/.test(pcss));
check('reduced motion: CSS kills the animations, JS skips count-up/confetti', /@media \(prefers-reduced-motion: reduce\) \{\n  \.pc-screen/.test(pcss) && /if \(reduced\(\)\) return;/.test(js));
check('only transform/opacity in the game keyframes', [...pcss.matchAll(/@keyframes \w+ \{([^@]*?)\}\s*(?=@keyframes|\n\n|@media)/g)].every(m => !/(width|height|top|left|margin|background|box-shadow)\s*:/.test(m[1].replace(/var\([^)]*\)/g, ''))));
check('page: the game stage is the first screen; SEO/FAQ content follows', page.indexOf('class="pc-stage"') > 0 && page.indexOf('class="pc-stage"') < page.indexOf('class="pc-explain"') && page.indexOf('class="pc-explain"') < page.indexOf('class="pc-faq"') && /<h1 class="pc-title">/.test(page));

// JSON mode
const { gamePayload } = await import('../api/price-check.js');
const fake = { pairs: Array.from({ length: 40 }, (_, i) => ({ venue: 'V' + i, slug: 'v' + i, hood: 'H', city: i < 35 ? 'san-diego' : 'miami', category: 'beer', item: 'IPA', hh: 5, regular: 8 })), pairCount: { 'san-diego': 35, miami: 5 }, averages: {} };
const sd = gamePayload(fake, 'san-diego'), mi = gamePayload(fake, 'miami');
check('JSON payload: edition pool + compact keys, national fallback labelled', sd.edition.city === 'san-diego' && sd.pool.length === 35 && sd.pool[0].p === 5 && sd.pool[0].r === 8 && mi.edition.city === null && mi.edition.fallback === true && mi.pool.length === 40);

console.log(`price-check-ingame: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
