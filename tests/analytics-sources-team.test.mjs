// Guard (Item 14, step 4): Site Traffic splits "(direct)", has an AI bucket,
// and tags team/QA sessions (excluded from the headline, labelled on demand).
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const read = p => readFileSync(new URL(p, root), 'utf8');
let pass = 0, fail = 0;
const check = (n, ok) => { if (ok) pass++; else { fail++; console.error('FAIL:', n); } };

// ── SQL ────────────────────────────────────────────────────────────────
const sql = read('sql/analytics-sources-team-20261215.sql');
const direct = ['(direct) · typed / bookmark', '(direct) · in-app browser', '(direct) · same-site',
  '(direct) · app open', '(direct) · AI agent', '(direct) · suspected automated'];
for (const d of direct) check(`sql: direct split "${d}"`, sql.includes(`'${d}'`));
for (const b of ['AI assistant', 'Search', 'Social', 'Campaign', 'Referral', 'Direct', 'Team / QA'])
  check(`sql: bucket "${b}"`, sql.includes(`'${b}'`));
check('sql: AI hosts include chatgpt / perplexity / claude', /chatgpt\\\.com/.test(sql) && /perplexity\\\.ai/.test(sql) && /claude\\\.ai/.test(sql));
check('sql: suspected automated = single page, <=2s, multi-country burst',
  /pageviews <= 1 and dur_s <= 2/.test(sql) && /having count\(distinct country\) >= 3/.test(sql));
check('sql: sources are session-level from the landing page_view', /distinct on \(e\.session_id\)/.test(sql) && /order by e\.session_id, e\.created_at/.test(sql));
check('sql: own-site referrer is not an external source', /spotd\\\.biz\$' then null else l\.ref_host/.test(sql));
check('sql: team = QA accounts, example domains, own-account +aliases, test UAs',
  /ilike 'spotd-qa-%'/.test(sql) && /@example\\\.\(com\|org\|net\)\$/.test(sql)
  && /regexp_replace\(a\.email, '\\\+\[\^@\]\*@', '@'\)/.test(sql) && /_ae_test_ua\(e\.user_agent\)/.test(sql));
check('sql: no email address is hard-coded', !/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[a-z]{2,}/.test(sql.replace(/@example\\\.\(com\|org\|net\)/g, '')));
check('sql: team helpers revoked from client roles',
  /revoke execute on function public\._ae_team_user_ids\(\) from public, anon, authenticated/.test(sql)
  && /revoke execute on function public\._ae_team_sessions\(timestamptz, timestamptz\) from public, anon, authenticated/.test(sql));
check('sql: headline RPC signatures unchanged',
  /ae_traffic_kpis\(p_from timestamptz, p_to timestamptz, p_surface text default 'all'\)/.test(sql)
  && /ae_traffic_timeseries\(p_from timestamptz, p_to timestamptz, p_bucket text, p_surface text default 'all'\)/.test(sql)
  && /ae_traffic_breakdown\(p_dim text, p_from timestamptz, p_to timestamptz, p_limit integer, p_surface text default 'all'\)/.test(sql));
check('sql: headline excludes team and reports what it excluded',
  /'team_sessions'/.test(sql) && /'team_pageviews'/.test(sql) && (sql.match(/not exists \(select 1 from team t where t\.session_id = e\.session_id\)/g) || []).length >= 2);
check('sql: team mode exclude (default) / label / only', /p_team text default 'exclude'/.test(sql) && /when 'only'\s+then is_team/.test(sql) && /when 'label' then true/.test(sql));
check('sql: every RPC admin-gated', (sql.match(/is_giveaway_admin\(\)/g) || []).length >= 4);

// ── dashboards: run the real renderers ─────────────────────────────────
const rows = [
  { bucket: 'Search', source: 'google.com', sessions: 208, pageviews: 251 },
  { bucket: 'Direct', source: '(direct) · typed / bookmark', sessions: 152, pageviews: 172 },
  { bucket: 'Direct', source: '(direct) · same-site', sessions: 22, pageviews: 37 },
  { bucket: 'AI assistant', source: 'chatgpt.com', sessions: 6, pageviews: 7 },
  { bucket: 'AI assistant', source: '(direct) · AI agent', sessions: 3, pageviews: 8 },
  { bucket: 'Team / QA', source: 'team / QA session', sessions: 4, pageviews: 4 },
  { bucket: 'Direct', source: '(direct) · suspected automated', sessions: 3, pageviews: 3 },
];
function renderFrom(file) {
  const src = read(file);
  const start = src.indexOf('  const SOURCE_BUCKETS = [');
  const end = src.indexOf('\n  }', src.indexOf('function sourcesHTML(')) + 4;
  const body = src.slice(start, end);
  const ctx = {
    esc: s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    fmtNum: n => Number(n || 0).toLocaleString('en-US'),
    state: { tdSel: 'sources', team: 'exclude' },
  };
  vm.createContext(ctx);
  vm.runInContext(body.replace(/function teamSelectHTML[\s\S]*?\n  }\n/, '') + '\nthis.sourcesHTML = sourcesHTML;', ctx);
  return ctx.sourcesHTML(rows);
}
for (const f of ['admin-activity.js', 'admin-analytics.js']) {
  const html = renderFrom(f);
  const order = ['Search', 'AI assistant', 'Direct', 'Team / QA'].map(b => html.indexOf(b));
  check(`${f}: groups render in bucket order`, order.every((p, i) => p > -1 && (i === 0 || p > order[i - 1])));
  check(`${f}: AI bucket shows chatgpt + AI agent`, /🤖 AI assistant/.test(html) && html.includes('chatgpt.com') && html.includes('(direct) · AI agent'));
  check(`${f}: Direct group shows its split`, html.includes('(direct) · typed / bookmark') && html.includes('(direct) · suspected automated'));
  check(`${f}: group totals + share`, /AI assistant<\/span><span[^>]*>9 · 2%/.test(html));
  check(`${f}: empty state`, /No sessions in this range yet/.test(renderFromEmpty(f)));
  const s = read(f);
  check(`${f}: "Sources (by session)" is the default breakdown`, /tdSel: 'sources'/.test(s) && /Sources \(by session\)/.test(s));
  check(`${f}: team mode selector`, /Team\/QA excluded/.test(s) && /Team\/QA labelled/.test(s) && /Team\/QA only/.test(s));
  check(`${f}: calls ae_traffic_sources with p_team`, /ae_traffic_sources/.test(s) && /p_team: state\.team/.test(s));
  check(`${f}: KPI row says how many team sessions were excluded`, /team \/ QA session/.test(s) && /excluded from these numbers/.test(s));
}
function renderFromEmpty(file) {
  const src = read(file);
  const start = src.indexOf('  const SOURCE_BUCKETS = [');
  const end = src.indexOf('\n  }', src.indexOf('function sourcesHTML(')) + 4;
  const ctx = { esc: s => String(s), fmtNum: n => String(n), state: { tdSel: 'sources', team: 'exclude' } };
  vm.createContext(ctx);
  vm.runInContext(src.slice(start, end).replace(/function teamSelectHTML[\s\S]*?\n  }\n/, '') + '\nthis.f = sourcesHTML;', ctx);
  return ctx.f([]);
}

console.log(`analytics-sources-team: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
