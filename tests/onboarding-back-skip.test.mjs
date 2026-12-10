// Guard: onboarding Back walks back over permission steps that don't apply
// (Sofia audit 2026-12-10). Before the fix, Back from account (9) on web and
// from alerts (8) natively did nothing: obBack targeted a non-applicable step
// and obGoTo's forward auto-skip bounced straight back.
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const src = readFileSync(new URL('../js/onboarding.js', import.meta.url), 'utf8');

function fn(code, name) {
  const start = code.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'missing ' + name);
  let i = code.indexOf('{', start), depth = 0;
  for (; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}' && --depth === 0) return code.slice(start, i + 1);
  }
  throw new Error('unbalanced ' + name);
}
function stepConst(code) {
  const m = code.match(/const OB_STEP = \{[^}]*\};/);
  assert.ok(m, 'OB_STEP missing');
  return m[0].replace('const ', 'var ');
}

// Run obBack from `from` in a fake world; return the screen it lands on.
function backFrom(code, from, { native }) {
  const store = {};
  const ctx = {
    obState: { screen: from, totalScreens: 10 },
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } },
    navigator: { geolocation: {} },
    document: { querySelectorAll: () => [] },
    isNative: () => native,
    _isCapacitorNative: () => native,
    obFinishFlow() {}, _obTrackStepChange() {}, obUpdateProgress() {},
    obRenderNeighborhoods() {}, _obRenderAlertToggles() {}, track() {}, haptic() {},
  };
  // Native: location already decided by the time you reach alerts.
  if (native) ctx.obState._geoPerm = 'granted';
  vm.createContext(ctx);
  vm.runInContext([stepConst(code), fn(code, '_obLocationStepApplies'), fn(code, '_obAlertsStepApplies'),
    fn(code, 'obGoTo'), fn(code, 'obBack')].join('\n'), ctx);
  ctx.obBack();
  return ctx.obState.screen;
}

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };

// Patched code.
ok(backFrom(src, 9, { native: false }) === 7, 'web: Back from account lands on location (7)');
ok(backFrom(src, 8, { native: true }) === 6, 'native: Back from alerts lands on social (6)');
ok(backFrom(src, 7, { native: false }) === 6, 'web: Back from location lands on social');
ok(backFrom(src, 3, { native: false }) === 2, 'ordinary step goes back one');
ok(backFrom(src, 0, { native: false }) === 0, 'opener stays at 0');
ok(/function obBack\(\)[\s\S]*?_obAlertsStepApplies\(\)[\s\S]*?_obLocationStepApplies\(\)/.test(src),
  'obBack uses the same gates obGoTo uses forward');

// Pristine code (before the fix) was stuck, proving the test catches the bug.
let pristine = null;
try { pristine = execSync('git show bfa271e:js/onboarding.js', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) {}
if (pristine) {
  ok(backFrom(pristine, 9, { native: false }) === 9, 'pristine: web stuck at 9');
  ok(backFrom(pristine, 8, { native: true }) === 8, 'pristine: native stuck at 8');
}

// Cache bumped so phones pick up the fix.
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const v = (html.match(/js\/onboarding\.js\?v=(\d+[a-z]?)/) || [])[1];
ok(v && v >= '20261210k', 'onboarding.js cache bumped');

console.log(`onboarding-back-skip: ${n} checks passed`);
