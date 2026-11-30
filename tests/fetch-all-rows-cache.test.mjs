// Guard: fetchAllRowsCached (2026-11-03 egress fix)
// - second call within TTL makes NO new network requests and returns equal rows
// - callers cannot corrupt the cache by mutating the returned array
// - after TTL expiry the result is refetched
// - a failed (incomplete) fetch is NOT cached — the next call retries
import { fetchAllRowsCached, _clearRowsCache, IncompleteFetchError } from '../api/_lib/fetch-all-rows.js';

let passed = 0, failed = 0;
const failures = [];
function check(name, cond) { if (cond) passed++; else { failed++; failures.push(name); } }

const URL = 'https://example.test/rest/v1/venues?active=eq.true&select=id,name';
const HDRS = { apikey: 'k', Authorization: 'Bearer k' };

function makeImpl(rows) {
  let calls = 0;
  const impl = async () => {
    calls++;
    return {
      ok: true,
      headers: { get: (h) => (h === 'content-range' ? `0-${rows.length - 1}/${rows.length}` : null) },
      json: async () => rows,
    };
  };
  impl.calls = () => calls;
  return impl;
}

const rows = [{ id: 1, name: 'A' }, { id: 2, name: 'B' }];

// 1. Cache hit: one network fetch for two calls
_clearRowsCache();
{
  const impl = makeImpl(rows);
  let t = 1_000_000;
  const now = () => t;
  const a = await fetchAllRowsCached(URL, HDRS, { fetchImpl: impl, now, ttlMs: 600_000 });
  const b = await fetchAllRowsCached(URL, HDRS, { fetchImpl: impl, now, ttlMs: 600_000 });
  check('first call returns all rows', a.length === 2);
  check('second call returns all rows', b.length === 2);
  check('second call made no network requests', impl.calls() === 1);

  // 2. Mutation isolation
  a.push({ id: 99, name: 'EVIL' });
  const c = await fetchAllRowsCached(URL, HDRS, { fetchImpl: impl, now, ttlMs: 600_000 });
  check('caller mutation does not corrupt cache', c.length === 2 && impl.calls() === 1);

  // 3. TTL expiry refetches
  t += 600_001;
  const d = await fetchAllRowsCached(URL, HDRS, { fetchImpl: impl, now, ttlMs: 600_000 });
  check('expired entry refetches', d.length === 2 && impl.calls() === 2);
}

// 4. Failures are not cached
_clearRowsCache();
{
  let calls = 0;
  const badImpl = async () => { calls++; return { ok: false, headers: { get: () => null }, json: async () => [] }; };
  let err = null;
  try { await fetchAllRowsCached(URL, HDRS, { fetchImpl: badImpl, now: () => 0 }); } catch (e) { err = e; }
  check('failed fetch throws IncompleteFetchError', err instanceof IncompleteFetchError);
  const good = makeImpl(rows);
  const out = await fetchAllRowsCached(URL, HDRS, { fetchImpl: good, now: () => 0 });
  check('call after failure retries and succeeds', out.length === 2 && good.calls() === 1);
}

console.log(`fetch-all-rows-cache: ${passed} passed, ${failed} failed`);
if (failures.length) { console.log('FAILURES:\n - ' + failures.join('\n - ')); process.exitCode = 1; }
