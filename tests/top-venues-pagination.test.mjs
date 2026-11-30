// Top Venues pagination regression tests (node).
// Run: node tests/top-venues-pagination.test.mjs
// Guards the Ravi 2026-10-20 finding — the last capped venues fetch left
// in admin.html after AP1 (2026-10-19):
//  loadTopVenues() fetched venues with sb.get(...&limit=1000). sb.get
//  appends order=created_at.desc and PostgREST caps any single response
//  at 1,000 rows, so the Top Venues / Highest Rated / Most Saved rankings
//  were computed over only the newest ~1,000 of 4,500+ venues. An older
//  venue with the most check-ins on the platform could not appear in the
//  top 25 at all. AP1 fixed this exact cap on the Dashboard KPI and City
//  Breakdown (sbCount / sbFetchAll); the AP1 ship note flagged this
//  surface as the follow-up. The fix paginates venues via sbFetchAll
//  with a stable id ordering, like loadCities does.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const admin = readFileSync(join(ROOT, 'admin.html'), 'utf8');

let passed = 0, failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; }
  else { failed++; failures.push(`${name}${detail ? ' — ' + detail : ''}`); }
}

// Full source text of a top-level `function name(...) { ... }` declaration
// (including a leading `async` when present).
function fnText(name, src) {
  let start = src.indexOf(`function ${name}(`);
  if (start === -1) return '';
  if (src.slice(Math.max(0, start - 6), start) === 'async ') start -= 6;
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  return '';
}

const top = fnText('loadTopVenues', admin);
check('loadTopVenues exists', top.length > 0);
check('loadTopVenues paginates ALL venue rows (sbFetchAll)',
  top.includes("sbFetchAll('venues', 'select=id,name,city_slug,neighborhood,active&order=id.asc')"));
check('loadTopVenues no longer uses the capped limit=1000 venue fetch',
  !top.includes("sb.get('venues'") && !top.includes('&limit=1000'));
check('sbFetchAll helper exists in admin.html',
  fnText('sbFetchAll', admin).length > 0);

// sbFetchAll behavior: pages until a short page, so a 4,525-row table
// yields all 4,525 rows instead of the first 1,000.
{
  const TOTAL = 4525;
  const ctx = {
    SUPABASE_URL: 'https://example.test',
    svcHeaders: () => ({}),
    authFetch: async (url) => {
      const u = new URL(url);
      const limit = parseInt(u.searchParams.get('limit'), 10);
      const offset = parseInt(u.searchParams.get('offset'), 10);
      const n = Math.max(0, Math.min(limit, TOTAL - offset));
      const rows = Array.from({ length: n }, (_, i) => ({ id: offset + i }));
      return { ok: true, json: async () => rows };
    },
  };
  vm.createContext(ctx);
  vm.runInContext(fnText('sbFetchAll', admin), ctx);
  const rows = await ctx.sbFetchAll('venues', 'select=id&order=id.asc');
  check('sbFetchAll returns every row across pages (4525, not 1000)',
    rows.length === TOTAL, `got ${rows.length}`);
  check('sbFetchAll preserves row order across pages',
    rows[0].id === 0 && rows[1000].id === 1000 && rows[TOTAL - 1].id === TOTAL - 1);
}

console.log(`\ntop-venues-pagination: ${passed} passed, ${failed} failed`);
if (failures.length) { console.log('FAILURES:\n - ' + failures.join('\n - ')); process.exit(1); }
