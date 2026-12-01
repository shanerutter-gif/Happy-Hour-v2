// Feed guard (node) — Sofia 2026-12-01 feed audit.
// Run: node <this file>   (SPOTD_ROOT env or default clone below)
// Guards:
//  (1) loadSocialFeed: getFollowing() returns null on a failed follows read
//      (db.js tri-state, Sofia 2026-11-24). Every other caller gates on
//      null; loadSocialFeed passed it into fetchSocialFeed, where
//      new Set(null) is an empty followSet — friends-only posts hidden,
//      Following tab fake-empty ("Follow people to see their activity"),
//      and the result stamped into the 60s feed cache. Fix: paint the
//      existing failure state, do not call fetchSocialFeed, do not stamp.
//  (2) renderTrendingTab: the checkin_photos hydration read destructured
//      only `data`. A PostgREST failure resolves { data: null, error },
//      so items became [] and the tab rendered only the "Top posts..."
//      divider — no cards, no empty state, no error. Fix: throw on
//      postsError so the catch paints "Could not load trending".
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const _rel = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = process.env.SPOTD_ROOT || (existsSync(join(_rel, 'js/app.js')) ? _rel : '/home/hatch/workspace/happy-hour-v2');
const appSrc = readFileSync(ROOT + '/js/app.js', 'utf8');

let passed = 0, failed = 0; const failures = [];
function check(name, cond, detail) {
  if (cond) passed++; else { failed++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function sliceFn(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker); if (a < 0) return '';
  const b = src.indexOf(endMarker, a); if (b < 0) return '';
  return src.slice(a, b);
}

// ── (1) loadSocialFeed following gate ───────────────────────────────
async function runLoadSocial(getFollowingResult) {
  const fnSrc = sliceFn(appSrc, 'async function loadSocialFeed(opts = {})', '// ── Pull-to-refresh');
  check('loadSocialFeed found', !!fnSrc);
  const container = { innerHTML: '' };
  const calls = { fetchSocialFeed: 0, render: 0 };
  const sandbox = {
    console,
    _socialLoading: false, _socialItems: [], _socialFeedCity: '', _socialFeedLoadedAt: 0,
    _socialStories: [], _socialPinnedIds: null, _socialActiveTab: 'public',
    SOCIAL_FEED_TTL_MS: 60000,
    state: { city: { slug: 'san-diego' } },
    currentUser: { id: 'me' },
    document: { getElementById: (id) => id === 'socialFeedContent' ? container : null },
    _socialFeedSkeletonHTML: () => '<div>SKELETON</div>',
    getFollowing: async () => getFollowingResult,
    fetchSocialFeed: async () => { calls.fetchSocialFeed++; return [{ id: 'photo-1', type: 'photo', post_id_raw: 'p1' }]; },
    fetchPinnedEditorialPosts: async () => [],
    fetchActiveStories: async () => [],
    fetchLikesBulk: async () => ({}), fetchCommentCountsBulk: async () => ({}),
    fetchMySavesBulk: async () => new Set(), fetchTagsForPosts: async () => ({}),
    renderSocialTab: () => { calls.render++; },
  };
  vm.createContext(sandbox);
  vm.runInContext(fnSrc, sandbox);
  await sandbox.loadSocialFeed({ force: true });
  return { container, calls, sandbox };
}
{
  const bad = await runLoadSocial(null);
  check('failed follows read does NOT call fetchSocialFeed', bad.calls.fetchSocialFeed === 0, `calls=${bad.calls.fetchSocialFeed}`);
  check('failed follows read paints the failure state', bad.container.innerHTML.includes('Failed to load'), `html=${bad.container.innerHTML.slice(0, 80)}`);
  check('failed follows read does NOT stamp the feed cache', bad.sandbox._socialFeedLoadedAt === 0, `loadedAt=${bad.sandbox._socialFeedLoadedAt}`);
  const ok = await runLoadSocial(['u2']);
  check('control: good follows read loads the feed and stamps cache', ok.calls.fetchSocialFeed === 1 && ok.sandbox._socialFeedLoadedAt > 0 && ok.calls.render === 1);
  const guest = await runLoadSocial([]);
  check('control: empty follows list is a genuine load (not a failure)', guest.calls.fetchSocialFeed === 1 && guest.sandbox._socialFeedLoadedAt > 0);
}

// ── (2) renderTrendingTab hydration gate ────────────────────────────
async function runTrending(postsResult) {
  const fnSrc = sliceFn(appSrc, 'async function renderTrendingTab()', '// Re-trigger the feed');
  check('renderTrendingTab found', !!fnSrc);
  const container = { innerHTML: '', classList: { remove() {}, add() {} }, offsetWidth: 0 };
  const rows = [{ post_id: 'photo-p1', likes: 3, comments: 1, score: 5 }];
  const post = { id: 'p1', user_id: 'u1', venue_id: 'v1', photo_url: 'x.jpg', media_urls: ['x.jpg'], caption: 'hi', post_type: 'photo', created_at: '2026-11-30T00:00:00Z' };
  const q = (result) => ({ select() { return this; }, in() { return Promise.resolve(result); } });
  const sandbox = {
    console,
    state: { city: { slug: 'san-diego' } },
    currentUser: { id: 'me' },
    document: { getElementById: (id) => id === 'socialFeedContent' ? container : null },
    _socialFeedSkeletonHTML: () => '<div>SKELETON</div>',
    _feedEnter: () => {}, observeFeedVideos: () => {},
    renderSocialItem: () => '<div>ITEM</div>',
    fetchLikesBulk: async () => ({}), fetchMySavesBulk: async () => new Set(), fetchTagsForPosts: async () => ({}),
    db: {
      rpc: async () => ({ data: rows, error: null }),
      from: (table) => table === 'checkin_photos' ? q(postsResult) : q({ data: [], error: null }),
    },
  };
  // renderTrendingTab maps the post only when the hydration read returns it.
  if (postsResult.data) postsResult = { data: [post], error: null };
  sandbox.db.from = (table) => table === 'checkin_photos' ? q(postsResult) : q({ data: [], error: null });
  vm.createContext(sandbox);
  vm.runInContext(fnSrc, sandbox);
  await sandbox.renderTrendingTab();
  return container;
}
{
  const bad = await runTrending({ data: null, error: new Error('boom') });
  check('failed hydration paints "Could not load trending"', bad.innerHTML.includes('Could not load trending'), `html=${bad.innerHTML.slice(0, 100)}`);
  check('failed hydration does NOT leave a bare divider', !bad.innerHTML.includes('sf-feed-divider'), `html=${bad.innerHTML.slice(0, 100)}`);
  const ok = await runTrending({ data: ['placeholder'], error: null });
  check('control: good hydration renders the trending card', ok.innerHTML.includes('ITEM') && ok.innerHTML.includes('sf-feed-divider'), `html=${ok.innerHTML.slice(0, 100)}`);
}

console.log(`sofia-feed-guard-2026-12-01: ${passed} passed / ${failed} failed`);
if (failures.length) { console.log(failures.map(f => '  FAIL: ' + f).join('\n')); process.exit(1); }
