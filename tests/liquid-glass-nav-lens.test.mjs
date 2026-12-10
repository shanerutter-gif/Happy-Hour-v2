// Guards the Liquid Glass nav lens (Item 3 Tier 1, 2026-12-10): the bottom-nav
// capsule travels as a lens, bends the tabs it passes, lands with a brief
// glow, and supports press-hold + drag-to-select. Transform/opacity only,
// nothing at rest, reduced motion respected, tabs unchanged.
// Run: node tests/liquid-glass-nav-lens.test.mjs
import { readFileSync, existsSync } from 'node:fs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const app = readFileSync('js/app.js', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const start = ov.indexOf('LIQUID GLASS — NAV LENS');
const next = ov.indexOf('\n/* ════', start + 10);
const css = ov.slice(start, next > 0 ? next : undefined).replace(/\/\*[\s\S]*?\*\//g, '');
const fn = n => { const i = app.indexOf('function ' + n); return i < 0 ? '' : app.slice(i, app.indexOf('\n}\n', i)); };

check('feasibility note exists (engine size, license, kill criteria, sweep)', existsSync('docs/liquid-glass-feasibility.md') && (() => { const d = readFileSync('docs/liquid-glass-feasibility.md', 'utf8'); return /MIT/.test(d) && /25 KB gzipped/.test(d) && /Kill criteria/i.test(d) && /Sweep/.test(d); })());
check('glide triggers the lens only on an animated move that actually travels', /else if \(!isNaN\(fromX\) && Math\.abs\(x - fromX\) > 2\) _navLensTravel\(/.test(app));
check('lens timings: 320ms travel, 700ms glow, 180ms hold', /LG_TRAVEL_MS = 320/.test(app) && /LG_GLOW_MS\s+= 700/.test(app) && /LG_HOLD_MS\s+= 180/.test(app));
check('reduced motion skips the travel effects', /_lgReduced\(\)\) return;/.test(fn('_navLensTravel')));
check('only tabs the lens crosses bend, staggered by distance', /--lg-delay/.test(fn('_navLensTravel')) && /f <= 0\.05 \|\| f > 1\.05/.test(fn('_navLensTravel')));
check('press-hold wired once per bar', /_initNavLensHold\(bar\);/.test(app) && /bar\._lgHold = true/.test(fn('_initNavLensHold')));
check('drag release selects via the tab\'s own click', /t\.click\(\)/.test(fn('_initNavLensHold')));
check('the trusted click after a hold is suppressed', /suppressClick && e\.isTrusted/.test(app));
check('hold cancels cleanly', /pointercancel/.test(fn('_initNavLensHold')) && /lostpointercapture/.test(fn('_initNavLensHold')));
check('landing glow peaks at ~75ms of 700ms', /lgLandGlow 700ms/.test(css) && /10\.7% \{ opacity: 1; \}/.test(css));
check('lens stretch + bend use the individual scale property', /@keyframes lgLensTravel[\s\S]*scale: 1\.16 \.9/.test(css) && /@keyframes lgBend[\s\S]*scale: 1\.14 \.94/.test(css));
check('animations are transform/opacity only', !/@keyframes lg\w+ \{[^@]*?(width|height|left|top|box-shadow|filter|background)\s*:/.test(css));
check('no infinite animation (free at rest)', !/infinite/.test(css));
check('no backdrop-filter added', !/backdrop-filter/.test(css));
check('reduced-motion block disables the lens', /prefers-reduced-motion: reduce\)[\s\S]*\.bn-pill--travel[\s\S]*animation: none/.test(css));
check('tabs + handlers unchanged', ['id="bnFeed" onclick="bottomNavFeed(this)"', 'id="bnSocial" onclick="bottomNavSocial(this)"', 'id="bnPost" onclick="openCheckinStart()"', 'id="bnProfile" onclick="bottomNavProfile(this)"'].every(s => app.includes(s)));

console.log(`liquid-glass-nav-lens: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
