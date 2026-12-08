// Guard: "Tonight" home (design overhaul item 2, 2026-12-08).
// Rows are built from venue/event data and REAL check-in counts only; the
// people row must be omitted when nobody has checked in (no placeholder
// activity), and filters/search fall back to a flat list.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(ROOT, 'js/app.js'), 'utf8');
let passed = 0, failed = 0; const failures = [];
function check(n, c) { if (c) passed++; else { failed++; failures.push(n); } }
function fnText(name) {
  const start = app.indexOf(`function ${name}(`); if (start < 0) return '';
  let i = app.indexOf('{', start), d = 0;
  for (; i < app.length; i++) { if (app[i] === '{') d++; else if (app[i] === '}' && --d === 0) return app.slice(start, i + 1); }
  return '';
}
const home = fnText('_tonightHomeHTML');
const gate = fnText('_isTonightHomeView');
check('home renderer exists', home.length > 0);
for (const k of ["'live'", "'soon'", "'events'", "'near'", "'saved'", "'checkins'"]) check(`row ${k}`, home.includes(`_homeRowHTML(${k}`));
check('people row gated on real count > 0', /goingCounts\[v\.id\] \|\| 0\) > 0/.test(home) && /if \(busy\.length\) h \+= _homeRowHTML\('checkins'/.test(home));
check('no invented numbers (no Math.random in home)', !/Math\.random/.test(home));
check('live row uses hhActive', /hhActive\(v\)/.test(home));
check('events row uses tonightEvent', /tonightEvent\(v\)/.test(home));
check('home only in unfiltered mobile view', /!isTwoPane\(\)/.test(gate) && /state\.happeningNow/.test(gate) && /f\.search/.test(gate) && /amenities/.test(gate) && /favFilterOn/.test(gate));
check('render pipeline routes to home', /else if \(_isTonightHomeView\(\)\)\s*\{[\s\S]{0,200}_tonightHomeHTML\(venues, nextDelay\)/.test(app));
check('"Show more" batches append to All spots, not a row', app.includes("grid.querySelector('.card-std-row--all') || grid.querySelector('.card-std-row')"));
check('old misleading "Hot right now" tier removed from feed', !/Hot right now <span/.test(fnText('_renderCardsNow')));
console.log(`overhaul-tonight-home: ${passed} passed, ${failed} failed`);
if (failed) { failures.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
