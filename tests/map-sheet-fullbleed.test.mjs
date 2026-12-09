// Guards A5 (2026-12-09): the phone map sheet is one full-bleed surface that
// travels the whole screen height and passes BEHIND the floating tab bar.
// Extends A4 (three snaps, 1:1 drag, momentum, list-only-at-full).
// Run: node tests/map-sheet-fullbleed.test.mjs
import { readFileSync } from 'node:fs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const app = readFileSync('js/app.js', 'utf8');
const tokens = readFileSync('css/tokens.css', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const start = ov.lastIndexOf('/*', ov.indexOf('MAP SHEET FULL-BLEED (A5'));
const next = ov.indexOf('\n/* ════', start + 10);
const css = ov.slice(start, next > 0 ? next : undefined).replace(/\/\*[\s\S]*?\*\//g, '');
const fn = name => { const i = app.indexOf(`function ${name}(`); return i < 0 ? '' : app.slice(i, app.indexOf('\n}\n', i) + 2); };

check('tokens: large-moving-glass fill (light + dark) and the spring ease', /--glass-sheet-fill: rgba\([^)]*\);\s*--ease-spring: cubic-bezier\(/.test(tokens) && /\[data-theme="dark"\] \{\s*--glass-sheet-fill:/.test(tokens));
check('phone sheet box is full width and runs to the bottom of the screen', /left: 0; right: 0; max-width: none; margin: 0; padding: 0;\s*bottom: calc\(-1 \* var\(--ms-under\)\);/.test(css));
check('no live backdrop blur on the large moving panel (glass = fill + highlight + shadow)', /backdrop-filter: none;/.test(css) && /background: var\(--glass-sheet-fill\)/.test(css) && /box-shadow: var\(--glass-highlight\), var\(--glass-shadow\)/.test(css));
check('only the top corners are rounded (the surface meets the screen edge)', /border-radius: var\(--r-lg\) var\(--r-lg\) 0 0;/.test(css));
check('the spring overshoot never opens a gap at the screen edge', /\.ms-panel::after \{[^}]*top: 100%;[^}]*background: var\(--glass-sheet-fill\)/.test(css));
check('snaps settle on the spring ease (transform only)', /\.ms-panel\.ms-panel--anim \{\s*transition: transform var\(--ms-dur, var\(--dur-sheet\)\) var\(--ease-spring\);/.test(css));
check('at full the list is inset by the tab bar clearance', /#mapView \.ms-list \{ padding-bottom: calc\(var\(--ms-nav-clear\) \+ var\(--space-3\)\); \}/.test(css));
check('reduced motion: no snap transition', /prefers-reduced-motion: reduce\) \{\s*#mapView \.map-sheet \.ms-panel\.ms-panel--anim \{ transition: none; \}/.test(css));
check('tokens only in the block', !/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(css));

const layout = fn('_msLayout');
check('layout measures how far the screen runs past #mapView and the bar clearance', /under = Math\.max\(0, Math\.round\(window\.innerHeight - mr\.bottom\)\)/.test(layout) && /navClear = Math\.max\(12, Math\.round\(sheetBottom - nr\.top \+ 8\)\)/.test(layout) && /--ms-under/.test(layout) && /--ms-nav-clear/.test(layout));
const meas = fn('_msMeasure');
check('snaps are measured from above the tab bar (peek/half unchanged; full uses the whole height)', /const usable = Math\.max\(0, H - clear\);/.test(meas) && /const peek = Math\.max\(0, usable - MS_PEEK_PX\);/.test(meas) && /_ms\.snaps = \{ full: 0, half, peek \}/.test(meas));
check('popup tuck keeps the header above the bar', /_ms\.H - \(_ms\.navClear \|\| 0\) - MS_TUCK_PX/.test(app) && /_msTuckY\(\)/.test(fn('_msTuckForPopup')));
check('controls + popup padding use the real sheet top', /const sheetTop = _msSheetTop\(\);/.test(fn('_msPlaceControls')) && /_msSheetTop\(\)/.test(fn('_mpPadPopup')));
check('D3 prewarm lays the hidden map out where it will appear', /mv\.style\.top = Math\.round\(lv \? lv\.getBoundingClientRect\(\)\.top : 0\) \+ 'px';/.test(app) && /mv\.style\.top = '';/.test(fn('_mapPrewarmEnd')));
check('the switch re-measures only when the sheet geometry changed', /if \(!_ms\.H \|\| _msGeomChanged\(\)\) _msLayout\(\);/.test(fn('toggleView')));
check('A4 gestures kept: 1:1 drag, rubber band, flick to next snap, list owns the gesture only at full', /listOwns = g\.fromList && _ms\.snap === 'full'/.test(app) && /ny = ny \/ 3/.test(app) && /Math\.abs\(v\) > 0\.45/.test(app));

console.log(`map-sheet-fullbleed: ${passed} passed, ${failed} failed`);
if (failed) { failures.forEach(f => console.log('  FAIL ' + f)); process.exit(1); }
