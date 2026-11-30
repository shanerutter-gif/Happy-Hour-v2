// Reviews error-state tests (node).
// Run from repo root: node tests/sofia-reviews-error-state-2026-10-30.test.mjs
// Guards Sofia 2026-10-30 fix: fetchReviews (js/db.js) caught every failure
// and returned [], byte-identical to a venue with zero reviews, so a
// transient load failure rendered "No Spotd reviews yet — be the first" on
// venues that HAVE reviews — and getCachedReviews cached that [] for the
// whole CACHE_MS window. Same masquerade class as the loadFavorites wipe
// fixed 2026-10-27. Shape follows the repo's toggleFavorite precedent:
// null = load failed, array (possibly empty) = load succeeded.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const dbSrc = readFileSync(join(ROOT, 'js/db.js'), 'utf8');
const appSrc = readFileSync(join(ROOT, 'js/app.js'), 'utf8');

let passed = 0, failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; }
  else { failed++; failures.push(`${name}${detail ? ' — ' + detail : ''}`); }
}
function extract(src, name) {
  const m = src.match(new RegExp(`(?:async )?function ${name}[\\s\\S]*?\\n\\}\\n`));
  return m ? m[0] : '';
}
function sliceFn(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  if (a < 0) return '';
  const b = src.indexOf(endMarker, a);
  return b < 0 ? src.slice(a) : src.slice(a, b);
}

// ---- fetchReviews behaviour with a mocked PostgREST client ----
function reviewsCtx(reviewsResult, profilesResult) {
  const chain = {
    select() { return chain; }, eq() { return chain; }, in() { return chain; },
    order() { return Promise.resolve(reviewsResult); },
    then(res, rej) { return Promise.resolve(profilesResult).then(res, rej); },
  };
  const sandbox = {
    console,
    db: { from: (t) => chain },
  };
  // The profiles enrichment query awaits the chain directly (no .order),
  // so the chain is thenable and resolves to profilesResult there, while
  // .order() resolves to reviewsResult for the reviews query itself.
  vm.createContext(sandbox);
  vm.runInContext(extract(dbSrc, 'fetchReviews'), sandbox);
  return sandbox;
}

const fetchSrc = extract(dbSrc, 'fetchReviews');
check('fetchReviews found in js/db.js', !!fetchSrc);
check('fetchReviews failure path returns null, not []',
  /catch\s*\(e\)\s*\{\s*\/\/[\s\S]*?return null;/.test(fetchSrc) || /catch\s*\(e\)\s*\{[^}]*return null;/.test(fetchSrc));

{ // PostgREST error field -> null (distinguishable from empty)
  const s = reviewsCtx({ data: null, error: { message: 'network down' } }, { data: [], error: null });
  const r = await s.fetchReviews('v1', 'venue');
  check('rejected reviews load returns null', r === null, JSON.stringify(r));
}
{ // thrown failure (order() rejects) -> null
  const chain = {
    select() { return chain; }, eq() { return chain; },
    order() { return Promise.reject(new Error('offline')); },
  };
  const sandbox = { console, db: { from: () => chain } };
  vm.createContext(sandbox);
  vm.runInContext(fetchSrc, sandbox);
  const r = await sandbox.fetchReviews('v1', 'venue');
  check('thrown reviews load returns null', r === null, JSON.stringify(r));
}
{ // success with rows -> the rows (profiles enrichment skipped: no user_id)
  const rows = [{ id: 'r1', rating: 5, text: 'Great', user_id: null }];
  const s = reviewsCtx({ data: rows, error: null }, { data: [], error: null });
  const r = await s.fetchReviews('v1', 'venue');
  check('successful load returns the review rows', Array.isArray(r) && r.length === 1 && r[0].id === 'r1');
}
{ // success, genuinely empty -> [] (NOT null)
  const s = reviewsCtx({ data: [], error: null }, { data: [], error: null });
  const r = await s.fetchReviews('v1', 'venue');
  check('genuinely empty load returns [] (not null)', Array.isArray(r) && r.length === 0);
}

// ---- getCachedReviews: a failure is passed through and never cached ----
const gcSrc = extract(appSrc, 'getCachedReviews');
check('getCachedReviews found in js/app.js', !!gcSrc);
check('getCachedReviews guards the null failure before caching',
  /r === null/.test(gcSrc) && gcSrc.indexOf('r === null') < gcSrc.indexOf('state.reviewCache[key] = r'));
{
  const sandbox = {
    console, Date, CACHE_MS: 60000,
    state: { reviewCache: {}, reviewCacheTime: {} },
    fetchReviews: async () => null,
  };
  vm.createContext(sandbox);
  vm.runInContext(gcSrc, sandbox);
  const r = await sandbox.getCachedReviews('v1', 'venue');
  check('failed load passes null through getCachedReviews', r === null);
  check('failed load is NOT cached as an empty list',
    !('venue-v1' in sandbox.state.reviewCache), JSON.stringify(sandbox.state.reviewCache));
  sandbox.fetchReviews = async () => [];
  const r2 = await sandbox.getCachedReviews('v1', 'venue');
  check('empty success IS returned and cached', Array.isArray(r2) && r2.length === 0 && Array.isArray(sandbox.state.reviewCache['venue-v1']));
}

// ---- renderReviewList: error state is visibly distinct from empty state ----
const listSrc = sliceFn(appSrc, 'function renderReviewList', '\nfunction pickStar');
check('renderReviewList found in js/app.js', !!listSrc);
check('renderReviewList has a distinct load-error branch for null',
  /if \(!reviews\)/.test(listSrc) && /reviews-load-error/.test(listSrc) && /Could not load reviews/.test(listSrc));
check('renderReviewList keeps the genuine empty state',
  /No Spotd reviews yet/.test(listSrc));
{
  const sandbox = {
    console, currentUser: null,
    esc: (s) => String(s), starHTML: () => '', fmtDate: () => '',
  };
  vm.createContext(sandbox);
  vm.runInContext(listSrc, sandbox);
  let err = '', errThrew = false;
  try { err = sandbox.renderReviewList(null, 'v1', 'venue'); } catch (e) { errThrew = true; }
  check('null renders without throwing', !errThrew);
  check('null renders the load-error message', /Could not load reviews/.test(err), err);
  check('null does NOT render "no reviews yet"', !/No Spotd reviews yet/.test(err), err);
  const empty = sandbox.renderReviewList([], 'v1', 'venue');
  check('[] renders "no reviews yet"', /No Spotd reviews yet/.test(empty), empty);
  check('[] does NOT render the load-error message', !/Could not load reviews/.test(empty), empty);
}

// ---- avgHTML: null-safe (openModal/refreshReviews call it with the result) ----
const avgSrc = extract(appSrc, 'avgHTML');
check('avgHTML found in js/app.js', !!avgSrc);
check('avgHTML guards null before reading .length', /if \(!reviews \|\| !reviews\.length\)/.test(avgSrc));
{
  const sandbox = { console, avgFromList: () => 0, starHTML: () => '' };
  vm.createContext(sandbox);
  vm.runInContext(avgSrc, sandbox);
  let out, threw = false;
  try { out = sandbox.avgHTML(null); } catch (e) { threw = true; }
  check('avgHTML(null) returns "" without throwing', !threw && out === '');
}

// ---- refreshReviews: a failed reload keeps the cached list / card stars ----
const rrSrc = extract(appSrc, 'refreshReviews');
check('refreshReviews found in js/app.js', !!rrSrc);
check('refreshReviews only patches the card cache on a successful reload',
  /r !== null/.test(rrSrc));

console.log(`reviews-error-state: ${passed} passed, ${failed} failed`);
if (failures.length) { console.log(failures.join('\n')); process.exit(1); }
