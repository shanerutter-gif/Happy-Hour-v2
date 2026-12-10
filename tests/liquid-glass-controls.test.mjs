// Guards the Liquid Glass controls pass (Item 3 Tier 1, 2026-12-10):
// List/Map as a lens seg slider, seg-pill travel + landing glow, chip
// landing glow, primary-button press swell, switch knob swell.
// Run: node tests/liquid-glass-controls.test.mjs
import { readFileSync } from 'node:fs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const app = readFileSync('js/app.js', 'utf8');
const html = readFileSync('index.html', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const start = ov.indexOf('LIQUID GLASS — CONTROLS');
const next = ov.indexOf('\n/* ════', start + 10);
const css = ov.slice(start, next > 0 ? next : undefined).replace(/\/\*[\s\S]*?\*\//g, '');
const fn = n => { const i = app.indexOf('function ' + n); return i < 0 ? '' : app.slice(i, app.indexOf('\n}\n', i)); };

check('List/Map toggle is a seg slider', /SEG_SELECTORS = '[^']*#viewToggle'/.test(app));
check('List starts active; toggleView keeps the active half in sync', /class="vs-btn vs-list active"/.test(html) && /\.vs-list'\)\?\.classList\.toggle\('active', state\.view !== 'map'\)/.test(app) && /\.vs-map'\)\?\.classList\.toggle\('active', state\.view === 'map'\)/.test(app));
check('List/Map handlers unchanged', /onclick="setView\('list'\)"/.test(html) && /onclick="setView\('map'\)"/.test(html));
check('seg pill travels as a lens only on a real animated move', /else if \(!isNaN\(fromX\) && Math\.abs\(active\.offsetLeft - fromX\) > 2\) _lgPillTravel\(pill\)/.test(app));
check('seg travel respects reduced motion', /_lgReduced\(\)\) return;/.test(fn('_lgPillTravel')));
check('controls wired once at boot, guarded', /try \{ initLiquidControls\(\); \} catch/.test(app) && /window\._lgControls = true/.test(fn('initLiquidControls')));
check('primary = the --grad-primary coral gradient', /linear-gradient/.test(fn('_lgIsPrimary')) && /rgb\(255, 107, 74\)/.test(fn('_lgIsPrimary')));
check('listeners are passive (no scroll cost)', (fn('initLiquidControls').match(/passive: true/g) || []).length >= 4);
check('chip glow reads the state after the app handler runs', /setTimeout\(\(\) => \{[\s\S]*_lgSelected\(chip\)/.test(fn('initLiquidControls')));
check('glow ring is a removed-after overlay', /lg-glow-ring/.test(fn('_lgGlowRing')) && /g\.remove\(\)/.test(fn('_lgGlowRing')));
check('the nav keeps its own lens (excluded from button swell)', /b\.closest\('#bottomNav'\)/.test(fn('initLiquidControls')));
check('landing glow reuses the 75ms/700ms keyframe', /\.lg-glow-ring \{[^}]*animation: lgLandGlow 700ms/.test(css) && /\.seg-pill\.lg-land::after \{ animation: lgLandGlow 700ms/.test(css));
check('press swell + spring settle on scale', /\.lg-press,\s*\.lg-press:active \{\s*scale: 1\.05/.test(css) && /@keyframes lgSettle/.test(css));
check('switch knob swell: clear glass mid-travel, settles white', /@keyframes lgKnobSwell[\s\S]*40%\s+\{ scale: 1\.3 1\.12;\s+opacity: \.55; \}[\s\S]*100%\s+\{ scale: 1 1;\s+opacity: 1; \}/.test(css));
check('keyframes are transform/opacity only', !/@keyframes lg\w+ \{[^@]*?(width|height|left|top|box-shadow|filter|background)\s*:/.test(css));
check('nothing infinite, no new backdrop-filter', !/infinite/.test(css) && !/backdrop-filter/.test(css));
check('reduced motion turns all of it off', /prefers-reduced-motion: reduce\)[\s\S]*\.lg-swell[\s\S]*animation: none/.test(css) && /\.lg-press, \.lg-press:active \{ scale: 1 !important; \}/.test(css));

console.log(`liquid-glass-controls: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
