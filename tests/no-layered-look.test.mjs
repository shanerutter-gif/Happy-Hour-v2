// Guards Item 5 (2026-12-10): no "layered" button look anywhere.
// Shared fixes: backgrounds sized to the border box (no repeated gradient tile
// under a transparent border), the --clay-* shadow tokens are soft centred
// elevation (no directional offsets, white ghosts or inset lines), gradient
// controls share --elev-primary (flat in dark), and nothing stacks a hard
// ring/outline outside a border as decoration.
// Run: node tests/no-layered-look.test.mjs
import { readFileSync, readdirSync } from 'node:fs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const tokens = readFileSync('css/tokens.css', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const core = readFileSync('css/app/02-core.css', 'utf8');
const base = readFileSync('css/app/01-base.css', 'utf8');
const start = ov.lastIndexOf('/*', ov.indexOf('DEPTH — NO LAYERED LOOK'));
const next = ov.indexOf('\n/* ════', start + 10);
const block = ov.slice(start, next > 0 ? next : undefined).replace(/\/\*[\s\S]*?\*\//g, '');

const shadows = v => v.split(/,(?![^(]*\))/).map(s => s.trim());
// First whitespace-separated lengths, after dropping colours/keywords (unitless 0 counts).
const offsets = s => s.replace(/rgba?\([^)]*\)|#[0-9a-f]{3,8}|\binset\b|!important|transparent|[a-z-]+\([^)]*\)/gi, ' ')
  .trim().split(/\s+/).filter(t => /^-?[\d.]+(px)?$/.test(t)).map(parseFloat);
const clay = [...tokens.matchAll(/--clay-[a-z]+:([^;]+);/g)].map(m => m[1]);
check('all --clay-* tokens found (light + dark)', clay.length === 16);
check('no directional offsets in --clay-* (x = 0)', clay.every(v => shadows(v).every(s => (offsets(s)[0] || 0) === 0)));
check('no white ghost or white inset line in --clay-*', clay.every(v => !/rgba\(255,\s*(255|200)/.test(v)));
check('--elev-primary: soft lift in light, flat in dark', /--elev-primary:0 1px 2px rgba\(42,31,20,0\.10\), 0 6px 16px -6px rgba\(232,110,60,0\.45\);/.test(tokens) && /--elev-primary:none;/.test(tokens));
check('every background sized to the border box (no gradient seam)', /:where\(\*, \*::before, \*::after\) \{ background-origin: border-box !important; \}/.test(block));
const ctrl = ['.cg-campus.active', '.map-cat--on', '.pill.active', '.fs-apply', '.modal-checkin-cta', '.bn-post-ic', '.pfb--primary', '.cc-chip--on', '.amenity-card.active', '.mp-btn--primary', '.btn-primary'];
check('primary controls share --elev-primary in one rule', ctrl.every(sel => block.includes(sel)) && /\{\s*box-shadow: var\(--elev-primary\) !important;\s*\}/.test(block));
check('sheet: no white side-ghost, no inset line', !/-6px 0 18px rgba\(255,255,255/.test(core) && !/\.sheet\{[^}]*inset 0 2px 0 rgba\(255,255,255/.test(core));
check('toast: no neumorphic stack', !/6px 6px 18px rgba\(26,18,8/.test(core));
check('filter toggle active: no focus ring used as a double outline', !/\.filter-toggle\.active,\.view-toggle\.map-active\{[^}]*var\(--ring\)/.test(base));
// No hard-coded directional box-shadow anywhere in the app CSS.
const dir = [];
for (const f of readdirSync('css/app')) {
  const css = readFileSync('css/app/' + f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of css.matchAll(/box-shadow\s*:([^;}]+)/g)) {
    for (const s of shadows(m[1])) { if (/var\(/.test(s) || /inset/.test(s)) continue; const x = offsets(s)[0] || 0; if (x !== 0) dir.push(f + ': ' + s.trim()); }
  }
}
check('no directional (x-offset) box-shadows in css/app', dir.length === 0);
if (dir.length) console.error(dir.slice(0, 10).join('\n'));

console.log(`no-layered-look: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
