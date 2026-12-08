// Guard: venue sheet "is it worth going now?" block + slide-up motion
// (design overhaul item 3, 2026-12-08).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(ROOT, 'js/app.js'), 'utf8');
const css = readFileSync(join(ROOT, 'css/style.css'), 'utf8');
let passed = 0, failed = 0; const failures = [];
function check(n, c) { if (c) passed++; else { failed++; failures.push(n); } }
function fnText(name) {
  let start = app.indexOf(`function ${name}(`); if (start < 0) return '';
  let i = app.indexOf('{', start), d = 0;
  for (; i < app.length; i++) { if (app[i] === '{') d++; else if (app[i] === '}' && --d === 0) return app.slice(start, i + 1); }
  return '';
}
const block = fnText('_vsNowBlockHTML'), people = fnText('_vsLoadPeople'), render = fnText('renderModal');
check('block rendered first for venues', /\$\{isVenue \? _vsNowBlockHTML\(v, isMeIn, checkInCount\) : ''\}/.test(render)
  && render.indexOf('_vsNowBlockHTML') < render.indexOf('modal-actions-grid'));
check('one Check-in + one Directions in the block', (block.match(/<button/g) || []).length === 2 && /doGoingTonight/.test(block) && /getDirections/.test(block));
check('venue actions grid has no second Directions', /isVenue \? '' : `<button type="button" class="modal-action primary" onclick="getDirections/.test(render));
check('status uses hhActive', /hhActive\(v\)/.test(fnText('_vsStatusHTML')));
check("today's deals honour days[]", /venueDays/.test(fnText('_vsDealsByDay')));
check('people counts only user-attributed rows', /r\.user_id/.test(people) && /fetchTodayCheckInsWithProfiles/.test(fnText('_vsCityCheckins')));
check('honest zero state', fnText('_vsPeopleCountText').includes('No one has checked in here tonight yet'));
check('failed follow load shows nothing, not "none"', /following === null/.test(people));
check('no Math.random in sheet helpers', !/Math\.random/.test(block + people));
check('motion tokens defined', /--dur-sheet:/.test(css) && /--ease-out:/.test(css) && /--dur-exit:/.test(css));
check('venue overlay does not fade the sheet', /#modalOverlay\{[^}]*opacity:1/.test(css) && /#modalOverlay::before\{[^}]*opacity:0/.test(css));
check('venue sheet slides on transform with tokens', /#modalOverlay\.open \.sheet\{transform:translate3d\(0,0,0\);transition:transform var\(--dur-sheet\) var\(--ease-out\)\}/.test(css));
console.log(`overhaul-venue-sheet: ${passed} passed, ${failed} failed`);
if (failed) { failures.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
