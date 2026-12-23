// Guard (Build Desk brief 2026-12-21, batch 2): one definition per dashboard
// number. The same session count is behind the traffic cards, the bot split and
// the source rows; the attribution total and its sources cover the same people.
// (tests/dashboard-definitions-traffic.test.mjs covers admin-analytics.js.)
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = p => readFileSync(new URL(p, root), 'utf8');
let pass = 0, fail = 0;
const check = (n, ok) => { if (ok) pass++; else { fail++; console.error('FAIL:', n); } };

const sql = read('sql/reconcile-dashboard-definitions-20261223.sql');
const fn = name => {
  const i = sql.indexOf(`create or replace function public.${name}(`);
  return i < 0 ? '' : sql.slice(i, sql.indexOf('$function$;', i));
};

for (const n of ['ae_traffic_kpis', 'ae_traffic_timeseries', 'ae_bot_kpis', 'ae_bot_timeseries'])
  check(`sql: ${n} leaves team / QA sessions out of the people count`, /_ae_team_sessions\(p_from, p_to\)/.test(fn(n)));
const kpis = fn('ae_traffic_kpis');
check('sql: a session needs a page view', /'sessions',\s+count\(distinct session_id\) filter \(where event_name = 'page_view' and not is_team\)/.test(kpis));
check('sql: so does a visitor', /'visitors',\s+count\(distinct visitor_id\) filter \(where event_name = 'page_view' and not is_team\)/.test(kpis));
check('sql: the daily series counts page views too', /e\.event_name = 'page_view'/.test(fn('ae_traffic_timeseries')));
check('sql: coverage takes an exact window', /admin_attribution_coverage\(p_since timestamp with time zone, p_until timestamp with time zone\)/.test(sql));
check('sql: attribution leaves the demo accounts out', (sql.match(/_demo_ids\(\)|demo_users/g) || []).length >= 2);
check('sql: every function is admin-gated', (sql.match(/is_giveaway_admin\(\)/g) || []).length >= 6);
check('sql: ends by checking the pairs agree', /do \$/.test(sql.toLowerCase()) && /raise exception/i.test(sql));

const activity = read('admin-activity.js');
check('activity: source rows are not cut off', /ae_traffic_sources'[^\n]*p_limit: 1000/.test(activity));
check('activity: says what a session and a visitor are', /TRAFFIC_DEFS\}/.test(activity) && /at least one page view/.test(activity));
check('activity: source rows show their total', /Adds up to the Sessions card/.test(activity));

const attribution = read('admin-attribution.js');
check('attribution: total and sources use the same window',
  /admin_attribution_coverage',\s*\{ p_since: since, p_until: until \}/.test(attribution)
  && /admin_attribution_breakdown',\s*\{ p_since: since, p_until: until \}/.test(attribution));
check('attribution: says who is counted', /Accounts created in the last \$\{days\} days, demo accounts left out/.test(attribution));
check('attribution: the recent list says it is not windowed', /latest 50 answers of all time/.test(attribution));

console.log(`dashboard-definitions: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
