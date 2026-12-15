// Guard (Item 14, step 2): the Traffic KPI row's Signups / Conversion must
// reconcile with the signup panel on the same page. Both now count new
// accounts (profiles.created_at in the window). Before, the KPI read
// ae_traffic_kpis.signups (visitors with a signup EVENT on the selected
// surface), which showed 0 on "Website" next to a panel showing 18.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const ana = readFileSync(new URL('admin-analytics.js', root), 'utf8');
const act = readFileSync(new URL('admin-activity.js', root), 'utf8');
let pass = 0, fail = 0;
const check = (n, ok) => { if (ok) pass++; else { fail++; console.error('FAIL:', n); } };

function slice(src, start, end) {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a + start.length);
  return a >= 0 && b > a ? src.slice(a, b) : '';
}

// ── Analytics → Traffic (admin-analytics.js) ──
const anaCount = slice(ana, '  async function countSignups(', '  // Panel F');
check('analytics: countSignups defined', !!anaCount);
check('analytics: counts profiles in [from, to)', /profiles\?select=id&created_at=gte\.\$\{encodeURIComponent\(from\)\}&created_at=lt\.\$\{encodeURIComponent\(to\)\}/.test(anaCount));
check('analytics: KPI signups come from the profile count', /data\.kpis\.signups = su;/.test(ana) && /data\.kpisPrev\.signups = sup;/.test(ana));
check('analytics: panel D counts the same table + bounds', /pg\(`profiles\?select=created_at&\$\{q\}`\)/.test(ana) && /created_at=gte\.\$\{encodeURIComponent\(from\)\}&created_at=lt\.\$\{encodeURIComponent\(to\)\}/.test(ana));
check('analytics: failed count shows — not 0', /signups == null \? '—'/.test(ana));

async function runAnaCount(contentRange) {
  const ctx = {
    pg: async () => ({ headers: { get: () => contentRange } }),
    encodeURIComponent, Number,
  };
  vm.createContext(ctx);
  vm.runInContext(anaCount + '\nthis.countSignups = countSignups;', ctx);
  return ctx.countSignups('2026-12-08T00:00:00Z', '2026-12-15T00:00:00Z');
}
check('analytics: reads 18 from content-range 0-0/18', (await runAnaCount('0-0/18')) === 18);
check('analytics: reads 0 from */0', (await runAnaCount('*/0')) === 0);
let threw = false; try { await runAnaCount(''); } catch { threw = true; }
check('analytics: missing count throws (shown as —)', threw);

// ── Users → Activity → Site Traffic (admin-activity.js) ──
const actCount = slice(act, '  async function countRows(', '  async function ');
check('activity: countRows + countSignups defined', !!actCount && /function countSignups\(from, to\)/.test(act));
check('activity: KPI signups come from the profile count', /data\.tKpis\.signups = su;/.test(act));
check('activity: failed count shows — not 0', /signups == null \? '—'/.test(act));

async function runActCount(status, contentRange) {
  const calls = [];
  const ctx = {
    SUPABASE_URL: 'https://x.supabase.co',
    hdrs: () => ({}),
    tryRefreshSession: async () => false,
    fetch: async (url, opts) => { calls.push({ url, opts }); return { ok: status < 300, status, headers: { get: () => contentRange } }; },
    encodeURIComponent, Number,
  };
  vm.createContext(ctx);
  vm.runInContext(slice(act, '  async function countRows(', '  // ── utils') + '\nthis.countSignups = countSignups;', ctx);
  const n = await ctx.countSignups('2026-11-15T00:00:00Z', '2026-12-15T00:00:00Z');
  return { n, calls };
}
const r1 = await runActCount(206, '0-0/41');
check('activity: reads 41 (30d window)', r1.n === 41);
check('activity: asks for an exact count of one row', r1.calls[0].opts.headers.Prefer === 'count=exact' && r1.calls[0].opts.headers.Range === '0-0');
check('activity: queries profiles in the window', /\/rest\/v1\/profiles\?select=id&created_at=gte\.2026-11-15/.test(r1.calls[0].url) && /created_at=lt\.2026-12-15/.test(r1.calls[0].url));

// Reconciliation: KPI and panel use the same window bounds (gte from, lt to)
// for both 7d and 30d presets, so they can't disagree.
for (const preset of ['7d', '30d']) {
  check(`analytics: rangeBounds has a ${preset} preset`, new RegExp(`state\\.preset === '${preset}'`).test(ana));
}

console.log(`traffic-kpi-signups: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
