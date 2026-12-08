// Guards the in-card check-in button styles (2026-12-08 fix).
// The rules were deleted by accident in #340, when a range-based removal of
// the old .ref-tile CSS also cut the check-in block sitting between two
// .ref-tile blocks. Without them the Discover card's button stretched
// full-width in the flex column and fell back to the native gray button.
// Run: node tests/checkin-button-style.test.mjs
import { readFileSync } from 'node:fs';
import { appCss } from './_app-css.mjs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const css = appCss().replace(/\/\*[\s\S]*?\*\//g, '');
const app = readFileSync('js/app.js', 'utf8');
const html = readFileSync('index.html', 'utf8');
const rule = sel => {
  const out = [];
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (m[1].split(',').map(s => s.trim()).includes(sel)) out.push(m[2]);
  }
  return out.join(';');
};

const base = rule('.card-std-checkin');
check('Discover card still renders .card-std-checkin', app.includes('class="card-std-checkin'));
check('compact pill: hugs its text (align-self:flex-start)', /align-self:\s*flex-start/.test(base));
check('coral→amber gradient background', /background:\s*linear-gradient\(135deg,\s*#FF6B4A[^;]*#E8943A/i.test(base));
check('white text, no native border', /color:\s*#FFFFFF/i.test(base) && /border:\s*none/.test(base));
check('pill radius', /border-radius:\s*999px/.test(base));
check('joined = charcoal "Checked In" state', /background:\s*#2A1F14/i.test(rule('.card-std-checkin.joined')));
check('hero check-in shares the pill', /linear-gradient/.test(rule('.card-hero-going-btn')));
check('44px hit area expander kept', /inset:\s*-10px -12px/.test(rule('.card-std-checkin::before')));
check('every app CSS link is cache-busted with ?v=', [...html.matchAll(/<link rel="stylesheet" href="(css\/[^"]+)"/g)].every(m => /\?v=\d{8}[a-z]$/.test(m[1])));
check('one shared ?v= across tokens + all part files', new Set([...html.matchAll(/href="css\/(?:tokens|app\/[^"?]+)\.css\?v=([^"]+)"/g)].map(m => m[1])).size === 1);

console.log(`checkin-button-style: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
