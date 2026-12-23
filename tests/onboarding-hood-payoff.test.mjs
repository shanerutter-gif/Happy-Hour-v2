// Onboarding hood-payoff regression tests (node).
// Refreshed 2026-11-10 (Theo) onto b8f1b3e: original 2026-10-27 guard plus
// case E for the shipped stale-hood invalidation it now composes with.
// Run: node tests/onboarding-hood-payoff.test.mjs
// Guards the Sofia 2026-10-24 onboarding finding: onboarding asked for a
// city and a neighborhood, then visibly honored neither — a guest who
// picked Austin + East Austin and skipped the auth wall landed on the
// generic homepage city picker with the feed unfiltered; the picks only
// ever reached Loops. The finalize path must now enter the picked city
// and apply the picked neighborhood as the Area filter, but ONLY when
// something was actually picked, ONLY with a hood that exists among the
// entered city's real Area options, and only once per picks signature.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const obSrc = readFileSync(join(ROOT, 'js/onboarding.js'), 'utf8');
const appSrc = readFileSync(join(ROOT, 'js/app.js'), 'utf8');

let passed = 0, failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; }
  else { failed++; failures.push(`${name}${detail ? ' — ' + detail : ''}`); }
}

// ── Wiring (source) checks ────────────────────────────────────────────
check('W1: onboarding.js defines obApplyPicksToFeed', /function obApplyPicksToFeed\(\)/.test(obSrc) || /async function obApplyPicksToFeed/.test(obSrc));
check('W2: _obFinalize invokes the picks payoff', /function _obFinalize\(\) \{[\s\S]*?obApplyPicksToFeed\(\)/.test(obSrc));
check('W3: picks stash carries cityPicked (survives OAuth redirect)', obSrc.includes('cityPicked: !!obState._cityPicked'));
check('W4: app.js signed-in init invokes the payoff (OAuth return path)', appSrc.includes('obApplyPicksToFeed'));
check('W5: payoff validates the hood against real Area options before filtering', obSrc.includes('af.options') && obSrc.includes('onboarding_hood_missed'));

// ── Behavioral harness ────────────────────────────────────────────────
function makeWorld({ stash = null, areaOptions = ['', 'East Austin', 'Downtown'] } = {}) {
  const calls = { enterCity: [], applyFilters: 0, updateChips: 0, updateDot: 0, track: [] };
  const areaEl = { value: '', options: areaOptions.map(v => ({ value: v })) };
  const els = {};
  const elFor = (id) => {
    if (id === 'areaFilters') return areaEl;
    if (!els[id]) els[id] = { textContent: '', innerHTML: '', dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} } };
    return els[id];
  };
  const store = () => ({ _m: {}, getItem(k) { return this._m[k] ?? null; }, setItem(k, v) { this._m[k] = String(v); }, removeItem(k) { delete this._m[k]; }, key() { return null; }, length: 0 });
  const sandbox = {
    console,
    localStorage: store(),
    sessionStorage: store(),
    document: { getElementById: (id) => elFor(id), querySelectorAll: () => [] },
    setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0,
    state: { city: null, filters: { day: null, area: null, type: null, search: '', amenities: [] } },
    track: (ev, props) => { calls.track.push([ev, props]); },
    applyFilters: () => { calls.applyFilters++; },
    updateChips: () => { calls.updateChips++; },
    updateDot: () => { calls.updateDot++; },
    // Simulates the real enterCity contract: records the entry, marks the
    // city current, and RESETS all filters (as js/app.js enterCity does).
    enterCity: async (slug, name, st) => {
      calls.enterCity.push([slug, name, st]);
      sandbox.state.city = { slug, name, stateCode: st };
      sandbox.state.filters = { day: null, area: null, type: null, search: '', amenities: [] };
      sandbox.state._venuesCity = slug; // the real one stamps this once the city's venues are in
    },
  };
  sandbox.window = sandbox;
  if (stash) sandbox.sessionStorage.setItem('spotd-ob-picks', JSON.stringify(stash));
  vm.createContext(sandbox);
  vm.runInContext(obSrc, sandbox, { filename: 'js/onboarding.js' });
  return { sandbox, calls, areaEl };
}
const flush = () => new Promise(r => setTimeout(r, 20));

// A: guest picks Austin + East Austin, skips at the auth wall.
{
  const w = makeWorld();
  vm.runInContext("obState.citySlug='austin'; obState._cityPicked=true; obState.selectedNeighborhood={name:'East Austin',deals:21}; obSkip();", w.sandbox);
  await flush();
  check('A1: finalize enters the picked city', w.calls.enterCity.length === 1 && w.calls.enterCity[0][0] === 'austin' && w.calls.enterCity[0][1] === 'Austin' && w.calls.enterCity[0][2] === 'TX', JSON.stringify(w.calls.enterCity));
  check('A2: picked hood becomes the Area filter', w.sandbox.state.filters.area === 'East Austin' && w.areaEl.value === 'East Austin');
  check('A3: filter is rendered (applyFilters + chips)', w.calls.applyFilters >= 1 && w.calls.updateChips >= 1);
  check('A4: application is measured', w.calls.track.some(([e]) => e === 'onboarding_hood_applied'));
  // A second payoff call with the same picks must not re-impose anything.
  const before = w.calls.track.filter(([e]) => e === 'onboarding_hood_applied').length;
  vm.runInContext("typeof obApplyPicksToFeed === 'function' && obApplyPicksToFeed();", w.sandbox);
  await flush();
  check('A5: same picks are not applied twice', w.calls.track.filter(([e]) => e === 'onboarding_hood_applied').length === before && w.calls.enterCity.length === 1);
}

// B: entry-screen skip — nothing picked, nothing forced.
{
  const w = makeWorld();
  vm.runInContext("obSkip();", w.sandbox);
  await flush();
  check('B1: no picks → no forced city entry', w.calls.enterCity.length === 0);
  check('B2: no picks → no Area filter', w.sandbox.state.filters.area === null);
}

// C: picked hood has no matching Area option — land in the city, unfiltered.
{
  const w = makeWorld({ areaOptions: ['', 'Downtown'] });
  vm.runInContext("obState.citySlug='austin'; obState._cityPicked=true; obState.selectedNeighborhood={name:'East Austin',deals:21}; obSkip();", w.sandbox);
  await flush();
  check('C1: city is still entered on a hood miss', w.calls.enterCity.length === 1);
  check('C2: unmatched hood is NOT forced as a filter', w.sandbox.state.filters.area === null && w.areaEl.value === '');
  check('C3: the miss is measured', w.calls.track.some(([e]) => e === 'onboarding_hood_missed'));
}

// D: OAuth return — obState reset, picks only in the sessionStorage stash.
{
  const w = makeWorld({ stash: { citySlug: 'austin', cityPicked: true, vibes: [], neighborhood: 'East Austin' } });
  vm.runInContext("typeof obApplyPicksToFeed === 'function' && obApplyPicksToFeed();", w.sandbox);
  await flush();
  check('D1: stashed picks enter the picked city after OAuth return', w.calls.enterCity.length === 1 && w.calls.enterCity[0][0] === 'austin', JSON.stringify(w.calls.enterCity));
  check('D2: stashed hood is applied after OAuth return', w.sandbox.state.filters.area === 'East Austin');
}


// E: city switch after a hood pick (Sofia stale-hood fix, shipped in
// 356e09d) — the old hood must NOT follow the user into the new city.
{
  const w = makeWorld();
  vm.runInContext("obState.citySlug='san-diego'; obState._cityPicked=true; obState.selectedNeighborhood={name:'North Park',deals:8}; obSelectCity('austin', null); obSkip();", w.sandbox);
  await flush();
  check('E1: city switch enters the NEW city', w.calls.enterCity.length === 1 && w.calls.enterCity[0][0] === 'austin', JSON.stringify(w.calls.enterCity));
  check('E2: stale hood is NOT applied in the new city', w.sandbox.state.filters.area === null && !w.calls.track.some(([e, p]) => e === 'onboarding_hood_applied' && p && p.neighborhood === 'North Park'));
  check('E3: stash no longer carries the stale hood', !(JSON.parse(w.sandbox.sessionStorage.getItem('spotd-ob-picks') || '{}').neighborhood === 'North Park'));
}

console.log(`onboarding-hood-payoff: ${passed} passed, ${failed} failed`);
if (failures.length) {
  console.log('FAILURES:\n - ' + failures.join('\n - '));
  process.exitCode = 1;
}
