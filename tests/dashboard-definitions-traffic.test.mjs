// Guard (Build Desk brief 2026-12-21, batch 2): the Traffic page asks for the
// same windows and says what it counts. See tests/dashboard-definitions.test.mjs.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../admin-analytics.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const check = (n, ok) => { if (ok) pass++; else { fail++; console.error('FAIL:', n); } };

let parses = true;
try { new vm.Script(src); } catch (e) { parses = false; console.error(e.message); }
check('the script parses', parses);
check('attribution total and sources use the same window',
  /admin_attribution_coverage', \{ p_since: from, p_until: to \}/.test(src) && /admin_attribution_breakdown', \{ p_since: from, p_until: to \}/.test(src));
check('no rounded day count left', !/p_days:/.test(src));
check('source rows are not cut off', /p_team: state\.team, p_limit: 1000/.test(src));
check('says what a session and a visitor are', /\$\{TRAFFIC_DEFS\}/.test(src) && /at least one page view/.test(src));
check('source rows show their total', /Adds up to the Sessions card/.test(src));
check('attribution line says who is counted', /Accounts created in the date range picked above, demo accounts left out/.test(src));

console.log(`dashboard-definitions-traffic: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
