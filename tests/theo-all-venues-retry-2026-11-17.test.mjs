// Guard: All Venues per-page retry + authFetch (Theo 2026-11-17)
// The 2026-11-03 load-state fix shipped (_venuesLoadPromise is live at
// HEAD 33c0a06), yet Ravi's 2026-11-17 triage saw the All Venues load
// fail 2 of 3 first attempts before succeeding — the honest error state
// fired as designed, but the load itself had no resilience: loadVenues
// paged with raw fetch() + svcHeaders(), so (a) one transient network
// error or 5xx on any of the ~5 sequential pages killed the whole load,
// and (b) an expired admin JWT 401'd with no refresh, unlike every
// other portal section that routes through authFetch.
// This guard pins: pages go through authFetch, each page gets exactly
// one retry on network error / 5xx (with a short backoff), 4xx is NOT
// retried, and the shipped load-state semantics are unchanged.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const admin = readFileSync(join(ROOT, 'admin.html'), 'utf8');

let passed = 0, failed = 0;
const failures = [];
function check(name, cond) { if (cond) passed++; else { failed++; failures.push(name); } }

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

const loadSrc = fnText('loadVenues', admin);
const renderSrc = fnText('renderVenueList', admin);

// ── Static checks ──────────────────────────────────────────────────────
check('loadVenues exists', loadSrc.length > 0);
check('paged fetch goes through authFetch, not raw fetch',
  loadSrc.includes('r = await authFetch(`${SUPABASE_URL}/rest/v1/venues?select=*&order=name.asc&limit=${PAGE}&offset=${offset}`') &&
  !loadSrc.includes('const r = await fetch(`${SUPABASE_URL}/rest/v1/venues?'));
check('exactly one retry per page (2 attempts)', loadSrc.includes('for (let attempt = 0; attempt < 2; attempt++)'));
check('network throw is captured, not propagated', loadSrc.includes('} catch (e) { r = null; }'));
check('5xx is retried, 4xx breaks out', loadSrc.includes('if (r && r.status < 500) break'));
check('success breaks out immediately', loadSrc.includes('if (r && r.ok) break'));
check('short backoff before the retry', loadSrc.includes('setTimeout(res, 500)'));
check('network failure still throws fail-loud', loadSrc.includes("if (!r) throw new Error('Venues fetch failed (network error)')"));
check('HTTP failure still throws fail-loud (2026-11-03 guard string kept)', loadSrc.includes('if (!r.ok) throw new Error'));
check('load-state semantics kept: single in-flight + complete-load cache',
  loadSrc.includes('if (_venuesLoadPromise) return _venuesLoadPromise') && loadSrc.includes('if (_venuesLoaded) return'));

// ── Behaviour harness ──────────────────────────────────────────────────
function makeVenue(i) {
  return { id: 'id-' + i, name: 'Venue ' + String(i).padStart(4, '0'), city_slug: 'san-diego', neighborhood: 'North Park', address: '', cuisine: '', hours: '4-6pm', active: true };
}
const PAGE1 = Array.from({ length: 1000 }, (_, i) => makeVenue(i));
const PAGE2 = [makeVenue(1000)];
const okRes = (rows) => ({ ok: true, status: 200, json: async () => rows });
const errRes = (status) => ({ ok: false, status, json: async () => ({ message: 'boom' }) });

function makeContext(authFetchImpl) {
  const els = {
    'venues-list': { innerHTML: '' },
    'venues-list-count': { textContent: '' },
    'venue-search-input': { value: '' },
    'venue-city-filter': { value: '' },
    'venue-status-filter': { value: '' },
  };
  const ctx = {
    console,
    document: { getElementById: (id) => els[id] || null },
    SUPABASE_URL: 'https://example.test',
    svcHeaders: () => ({}),
    activeVenueCount: async () => 3824,
    esc: (s) => String(s ?? ''),
    authFetch: authFetchImpl,
    setTimeout,
    allVenues: [],
    _activeVenueCount: null,
    _venuesLoadPromise: null,
    _venuesLoaded: false,
    __els: els,
  };
  vm.createContext(ctx);
  vm.runInContext(`${loadSrc}\n${renderSrc}\nthis.__loadVenues = loadVenues;`, ctx);
  return ctx;
}
const offsetOf = (url) => Number(new URL(url).searchParams.get('offset') || 0);
const pageFor = (url) => okRes(offsetOf(url) === 0 ? PAGE1 : PAGE2);

// 1. One transient 500 on page 1 heals via the retry; load completes
{
  let n = 0;
  const ctx = makeContext(async (url) => { n++; if (n === 1) return errRes(500); return pageFor(url); });
  await ctx.__loadVenues();
  check('transient 500 on page 1 is retried and the load completes', ctx._venuesLoaded === true && ctx.allVenues.length === 1001);
  check('transient 500 costs exactly one extra fetch', n === 3);
}

// 2. One network throw on page 2 heals via the retry
{
  let thrown = false;
  const ctx = makeContext(async (url) => {
    if (offsetOf(url) === 1000 && !thrown) { thrown = true; throw new Error('socket reset'); }
    return pageFor(url);
  });
  await ctx.__loadVenues();
  check('network throw on page 2 is retried and the load completes', ctx._venuesLoaded === true && ctx.allVenues.length === 1001);
}

// 3. Persistent 500 still fails loud after exactly 2 attempts on page 1
{
  let n = 0;
  const ctx = makeContext(async () => { n++; return errRes(500); });
  await ctx.__loadVenues();
  check('persistent 500 gives up after 2 attempts', n === 2);
  check('persistent 500 leaves no partial list and shows the error state',
    ctx._venuesLoaded === false && ctx.allVenues.length === 0 && ctx.__els['venues-list'].innerHTML.includes("Couldn't load venues"));
}

// 4. A 401/4xx is NOT retried (authFetch owns session refresh; retrying cannot heal it)
{
  let n = 0;
  const ctx = makeContext(async () => { n++; return errRes(401); });
  await ctx.__loadVenues();
  check('401 is not retried', n === 1);
  check('401 still fails loud with the error state', ctx._venuesLoaded === false && ctx.__els['venues-list'].innerHTML.includes("Couldn't load venues"));
}

console.log(`theo-all-venues-retry: ${passed} passed, ${failed} failed`);
if (failures.length) { console.log('FAILURES:\n - ' + failures.join('\n - ')); process.exitCode = 1; }
