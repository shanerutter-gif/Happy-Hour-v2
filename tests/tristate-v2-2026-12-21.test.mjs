// Tri-state v2 guard (node) — Build Desk brief 2026-12-21.
// Run: node tests/tristate-v2-2026-12-21.test.mjs
// The rule: a read that FAILED returns null (PostgREST reports failures in
// `error`, it does not throw), an empty result returns [], and no surface
// paints an empty state — or credits a post to "Someone" — for a failure.
// Stale beats blank: a surface that already holds rows keeps them, with a note.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFileSync(join(ROOT, p), 'utf8');
const dataSrc = read('js/db.js'), appSrc = read('js/app.js'), obSrc = read('js/onboarding.js'), html = read('index.html');

let passed = 0, failed = 0; const failures = [];
function check(name, cond, detail) {
  if (cond) passed++; else { failed++; failures.push(name + (detail !== undefined ? ' — ' + JSON.stringify(detail) : '')); }
}
// Top-level functions in these files close with a brace in column 0.
function fn(src, name) {
  const m = src.match(new RegExp(`^(?:async )?function ${name}\\(.*$`, 'm'));
  if (!m) throw new Error('missing function ' + name);
  if (/\}\s*$/.test(m[0])) return m[0] + '\n'; // one-liner
  return src.slice(m.index, src.indexOf('\n}', m.index) + 2) + '\n';
}

// ── 1. Data layer ────────────────────────────────────────────────────
const OK = data => ({ data, error: null });
const BAD = { data: null, count: null, error: { message: 'boom' } };
function fakeDb(results) {
  const q = table => new Proxy({}, { get(_, k) {
    if (k === 'then') { const v = results[table] || OK([]); return (a, b) => Promise.resolve(v).then(a, b); }
    return () => q(table);
  } });
  return { from: t => q(t), rpc: async () => OK([]) };
}
const DATA_FNS = ['localDateKey', '_attachCheckinProfiles', 'fetchTodayCheckInsWithProfiles', 'fetchListsContainingVenue', 'fetchCheckinPhotos',
  'fetchComments', 'fetchCommentCountsBulk', 'fetchLikesBulk', 'fetchMySavesBulk', '_hydratePostExtras', 'fetchPostById',
  'fetchMyNotifications', 'fetchUnreadNotificationCount', 'fetchActivityFeed', 'fetchMySavedPosts', 'fetchSocialFeed'];
const dataCode = DATA_FNS.map(n => fn(dataSrc, n)).join('\n');
async function run(name, args, results, user = { id: 'me' }) {
  const ctx = vm.createContext({ console: { warn() {}, error() {}, log() {} }, currentUser: user, db: fakeDb(results) });
  vm.runInContext(dataCode, ctx);
  return ctx[name](...args);
}
const T = '2026-12-21T20:00:00Z';
const post = { id: 'p1', user_id: 'u1', venue_id: 'v1', post_type: 'photo', photo_url: 'x.jpg', media_urls: ['x.jpg'], caption: 'hi', city_slug: 'san-diego', created_at: T };
const prof = { id: 'u1', display_name: 'Ann', is_public: true };
const ci = { id: 'c1', user_id: 'u1', venue_id: 'v1', city_slug: 'san-diego', created_at: T, date: '2026-12-21' };
const isEmptyList = r => Array.isArray(r) && r.length === 0;

{ // tonight's check-ins
  check('check-ins: failed read is null', await run('fetchTodayCheckInsWithProfiles', ['san-diego'], { check_ins: BAD }) === null);
  check('check-ins: quiet night is []', isEmptyList(await run('fetchTodayCheckInsWithProfiles', ['san-diego'], { check_ins: OK([]) })));
  const ok = await run('fetchTodayCheckInsWithProfiles', ['san-diego'], { check_ins: OK([ci]), profiles: OK([prof]) });
  check('check-ins: rows come through', ok?.length === 1 && ok[0].profiles?.display_name === 'Ann', ok);
  check('check-ins: the old catch → [] is gone', !/fetchTodayCheckInsWithProfiles error', e\); return \[\]/.test(dataSrc));
}
{ // add-to-list
  const l = { id: 'l1', title: 'Date night' };
  check('lists: failed list read is null', await run('fetchListsContainingVenue', ['v1'], { user_lists: BAD }) === null);
  check('lists: failed membership read is null', await run('fetchListsContainingVenue', ['v1'], { user_lists: OK([l]), list_items: BAD }) === null);
  check('lists: no lists is []', isEmptyList(await run('fetchListsContainingVenue', ['v1'], { user_lists: OK([]) })));
  const ok = await run('fetchListsContainingVenue', ['v1'], { user_lists: OK([l]), list_items: OK([{ list_id: 'l1' }]) });
  check('lists: membership is marked', ok?.[0]?.hasVenue === true, ok);
}
{ // venue photos
  check('photos: failed author lookup is null, not "Someone"', await run('fetchCheckinPhotos', ['v1'], { checkin_photos: OK([post]), profiles: BAD }) === null);
  check('photos: failed read is null', await run('fetchCheckinPhotos', ['v1'], { checkin_photos: BAD }) === null);
  const ok = await run('fetchCheckinPhotos', ['v1'], { checkin_photos: OK([post]), profiles: OK([prof]) });
  check('photos: author attached', ok?.[0]?.profile?.display_name === 'Ann', ok);
}
{ // feed
  const feed = r => run('fetchSocialFeed', ['san-diego', ['u1'], 60], r);
  check('feed: failed posts read is null', await feed({ checkin_photos: BAD }) === null);
  check('feed: nothing to show + failed activity read is null', await feed({ checkin_photos: OK([]), activity_feed: BAD, check_ins: OK([]) }) === null);
  check('feed: nothing to show + failed check-ins read is null', await feed({ checkin_photos: OK([]), activity_feed: OK([]), check_ins: BAD }) === null);
  check('feed: failed author lookup is null, not "Someone"', await feed({ checkin_photos: OK([post]), profiles: BAD }) === null);
  check('feed: genuinely quiet city is []', isEmptyList(await feed({ checkin_photos: OK([]), activity_feed: OK([]), check_ins: OK([]) })));
  const partial = await feed({ checkin_photos: OK([post]), activity_feed: BAD, check_ins: BAD, profiles: OK([prof]), venues: OK([{ id: 'v1', name: 'Bar' }]) });
  check('feed: posts still show when only the extras fail', partial?.length === 1 && partial[0].profile?.display_name === 'Ann', partial);
}
{ // comments, counts, saves
  check('comments: failed read is null', await run('fetchComments', ['photo-p1', 'photo'], { social_comments: BAD }) === null);
  check('comments: failed author lookup is null', await run('fetchComments', ['photo-p1', 'photo'], { social_comments: OK([{ id: 'k', user_id: 'u1' }]), profiles: BAD }) === null);
  check('comments: none is []', isEmptyList(await run('fetchComments', ['photo-p1', 'photo'], { social_comments: OK([]) })));
  for (const [f, t] of [['fetchCommentCountsBulk', 'social_comments'], ['fetchLikesBulk', 'social_likes'], ['fetchMySavesBulk', 'post_saves']]) {
    check(`${f}: failed read is null`, await run(f, [['photo-p1']], { [t]: BAD }) === null);
    check(`${f}: success is not null`, await run(f, [['photo-p1']], { [t]: OK([]) }) !== null);
  }
}
{ // one post, notifications, activity, saved
  check('post: failed read is null', await run('fetchPostById', ['photo-p1', 'photo'], { checkin_photos: BAD }) === null);
  check('post: deleted is false', await run('fetchPostById', ['photo-p1', 'photo'], { checkin_photos: OK(null) }) === false);
  check('post: failed author lookup is null', await run('fetchPostById', ['photo-p1', 'photo'], { checkin_photos: OK(post), profiles: BAD }) === null);
  check('notifications: failed read is null', await run('fetchMyNotifications', [], { notifications: BAD }) === null);
  check('notifications: failed actor lookup is null', await run('fetchMyNotifications', [], { notifications: OK([{ id: 'n', actor_id: 'u1' }]), profiles: BAD }) === null);
  check('notifications: none is []', isEmptyList(await run('fetchMyNotifications', [], { notifications: OK([]) })));
  check('unread count: failed read is null, not 0', await run('fetchUnreadNotificationCount', [], { notifications: BAD }) === null);
  check('unread count: none is 0', await run('fetchUnreadNotificationCount', [], { notifications: { count: 0, error: null } }) === 0);
  check('activity: failed author lookup is null', await run('fetchActivityFeed', [['u1']], { activity_feed: OK([{ id: 'a', user_id: 'u1' }]), profiles: BAD }) === null);
  check('saved posts: failed post read is null', await run('fetchMySavedPosts', [60], { post_saves: OK([{ post_id: 'photo-p1', post_type: 'photo' }]), checkin_photos: BAD }) === null);
}

// ── 2. Share feed: stale rows survive a failed refresh ───────────────
const feedCode = [
  "let _socialLoading=false,_socialItems=[],_socialActiveTab='public',_socialPinnedIds=new Set(),_socialStories=[],_socialFeedLoadedAt=0,_socialFeedCity=null,_socialFeedUser=null,_socialStale=false,_outTonight=null;const SOCIAL_FEED_TTL_MS=60000;",
  'let _vsCheckinsCache=null;',
  ...['_staleNoteHTML', 'loadSocialFeed', 'renderSocialTab', '_outTonightTiles', '_outTileLabel', '_outTonightStripHTML', '_vsResetCheckinsCache', '_vsCityCheckins', '_vsStaleCheckins'].map(n => fn(appSrc, n)),
  'globalThis.isStale=()=>_socialStale;',
].join('\n');
function feedWorld() {
  const container = { innerHTML: '' };
  const w = {
    container, day: '2026-12-21', reply: { feed: [], following: [], outs: [], likes: {}, comments: {}, saves: new Set() },
    console: { error() {}, warn() {}, log() {} },
    state: { city: { slug: 'san-diego', name: 'San Diego' }, venues: [{ id: 'v1', name: 'Bar One' }] }, currentUser: { id: 'me' },
    document: { getElementById: id => id === 'socialFeedContent' ? container : null },
    esc: s => String(s), icn: () => '', optImg: u => u, IMG_FALLBACK: '', initialsAvatar: () => '', officialBadge: () => '',
    localDateKey: () => w.day, _getVenueLookup: () => new Map(w.state.venues.map(v => [v.id, v])),
    _sfpFeedRowHTML: () => '', _socialFeedSkeletonHTML: () => 'SKELETON', _feedEnter() {}, observeFeedVideos() {},
    renderSocialItem: i => `[post ${i.id} likes=${i._likeCount} saved=${i._saved}]`,
    getFollowing: async () => w.reply.following, fetchSocialFeed: async () => w.reply.feed, fetchPinnedEditorialPosts: async () => [], fetchActiveStories: async () => [],
    fetchTodayCheckInsWithProfiles: async () => w.reply.outs, fetchTagsForPosts: async () => ({}),
    fetchLikesBulk: async () => w.reply.likes, fetchCommentCountsBulk: async () => w.reply.comments, fetchMySavesBulk: async () => w.reply.saves,
  };
  vm.createContext(w); vm.runInContext(feedCode, w);
  return w;
}
const item = () => ({ id: 'photo-p1', type: 'photo', post_id_raw: 'p1', isFollowing: false, media_urls: ['x'], created_at: T });
{
  const w = feedWorld(), shown = () => w.container.innerHTML;
  w.reply.feed = [item()]; w.reply.likes = { 'photo-p1': ['a', 'b'] }; w.reply.saves = new Set(['photo-p1']); w.reply.outs = [{ user_id: 'u1', venue_id: 'v1' }];
  await w.loadSocialFeed();
  check('feed ok: post shows, no stale note', /post photo-p1 likes=2 saved=true/.test(shown()) && !/stale-note/.test(shown()), shown());
  Object.assign(w.reply, { feed: null, outs: null });
  await w.loadSocialFeed({ force: true });
  check('failed refresh keeps the posts with a note + retry', /post photo-p1 likes=2/.test(shown()) && /stale-note/.test(shown()) && /Couldn't refresh/.test(shown()) && /Try again/.test(shown()), shown());
  check("failed refresh keeps tonight's check-ins, marked", /Bar One/.test(shown()) && /couldn't refresh/.test(shown()), shown());
  Object.assign(w.reply, { feed: [item()], following: null });
  await w.loadSocialFeed({ force: true });
  check('failed follows read also keeps the posts', /post photo-p1/.test(shown()) && /stale-note/.test(shown()));
  Object.assign(w.reply, { following: [], likes: null, saves: null, comments: null, outs: [] });
  await w.loadSocialFeed();
  check('a stale feed is re-read on the next open, not served from cache', w.isStale() === false && !/stale-note/.test(shown()));
  check('failed like/save reads keep the last known state', /likes=2 saved=true/.test(shown()), shown());
  w.currentUser = { id: 'someone-else' }; w.reply.feed = null;
  await w.loadSocialFeed();
  check("another viewer never sees the previous viewer's cached feed", !/post photo-p1/.test(shown()) && /Failed to load/.test(shown()), shown());
  w.currentUser = { id: 'me' }; w.state.city = { slug: 'austin', name: 'Austin' };
  await w.loadSocialFeed({ force: true });
  check("another city never shows this city's cached feed", !/post photo-p1/.test(shown()) && /Failed to load/.test(shown()));
}
{
  const w = feedWorld(), shown = () => w.container.innerHTML;
  // Check-ins fail from the start: a good answer from under a minute ago is
  // still true, and is meant to be reused.
  Object.assign(w.reply, { feed: null, outs: null });
  await w.loadSocialFeed();
  check('first load failing is an error, not "Be the first"', /Failed to load/.test(shown()) && !/Be the first/.test(shown()));
  w.reply.feed = [item()];
  await w.loadSocialFeed();
  check('failed check-ins read is not "No check-ins"', /Couldn't load tonight's check-ins/.test(shown()) && !/No check-ins in/.test(shown()), shown());
  w.reply.outs = [];
  await w.loadSocialFeed({ force: true });
  check('a quiet night still says so', /No check-ins in San Diego yet tonight/.test(shown()) && !/Couldn't/.test(shown()));
}

// ── 3. Venue sheet: who's here tonight ───────────────────────────────
function peopleWorld() {
  const mk = () => ({ innerHTML: '', _btn: {}, classList: { add() {}, toggle() {} },
    set textContent(v) { this.innerHTML = String(v); }, get textContent() { return this.innerHTML; },
    insertAdjacentHTML(_, h) { this.innerHTML += h; }, querySelector() { return this._btn; } });
  const count = mk(), friends = mk();
  const w = { count, friends, reply: [], day: '2026-12-21', console,
    state: { city: { slug: 'san-diego' }, goingByMe: new Set() }, currentUser: { id: 'me' }, getFollowing: async () => ['u1'],
    document: { querySelector: () => count, getElementById: () => friends, body: { contains: () => true } },
    fetchTodayCheckInsWithProfiles: async () => w.reply, localDateKey: () => w.day, esc: s => String(s), initialsAvatar: () => '' };
  vm.createContext(w);
  vm.runInContext('let _vsCheckinsCache=null;' + ['_vsResetCheckinsCache', '_vsCityCheckins', '_vsStaleCheckins', '_vsPeopleCountText', '_vsLoadPeople'].map(n => fn(appSrc, n)).join('\n'), w);
  return w;
}
{
  const v = { id: 'v1', city_slug: 'san-diego' };
  const w = peopleWorld();
  w.reply = null; await w._vsLoadPeople(v);
  check('sheet: failed read is not "No one has checked in"', /Couldn't load who's here/.test(w.count.innerHTML) && /Try again/.test(w.count.innerHTML) && !/No one/.test(w.count.innerHTML), w.count.innerHTML);
  check('sheet: failed read makes no claim about friends', w.friends.innerHTML === '', w.friends.innerHTML);
  w.reply = [{ user_id: 'u1', venue_id: 'v1', profiles: { display_name: 'Ann' } }, { user_id: 'u2', venue_id: 'v1' }];
  await w._vsLoadPeople(v);
  check('sheet: a failure is not cached — the next read recovers', w.count.innerHTML === '2 people have checked in tonight', w.count.innerHTML);
  w._vsResetCheckinsCache(); w.reply = null; w.state.goingByMe.add('v1');
  await w._vsLoadPeople(v);
  check('sheet: failed refresh keeps the last rows + your own check-in', /You and 2 others checked in tonight/.test(w.count.innerHTML) && /couldn't refresh/.test(w.count.innerHTML), w.count.innerHTML);
  check('sheet: friends from the last rows stay', /Ann is here/.test(w.friends.innerHTML), w.friends.innerHTML);
  w.state.goingByMe.clear(); w.day = '2026-12-22'; w._vsResetCheckinsCache();
  await w._vsLoadPeople(v);
  check("sheet: yesterday's rows are never reused", /Couldn't load/.test(w.count.innerHTML), w.count.innerHTML);
  w._vsResetCheckinsCache(); w.reply = [];
  await w._vsLoadPeople(v);
  check('sheet: an empty night is unchanged', w.count.innerHTML === 'No one has checked in here tonight yet', w.count.innerHTML);
}

// ── 4. City venues ───────────────────────────────────────────────────
function cityWorld() {
  const els = {}, noop = () => {};
  const el = id => (els[id] ||= { id, innerHTML: '', textContent: '', value: '', style: {}, classList: { add: noop, remove: noop, toggle: noop, contains: () => false } });
  const w = { els, venues: [], events: [], applied: 0, picks: 0, console,
    state: { venues: [], events: [], filtered: [], filters: {}, _venuesCity: null, _venuesFailed: null, userLat: null },
    document: { getElementById: el, querySelectorAll: () => [], title: '' }, localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: {}, currentUser: null, ICN: {}, setTimeout: noop,
    fetchVenues: async () => w.venues, fetchEvents: async () => w.events, loadSavingsAverages: async () => {}, normDaysAbbrev: d => d, _indexEventsByVenueId: () => ({}),
    applyFilters: () => { w.applied++; }, obApplyPicksToFeed: () => { w.picks++; }, esc: s => String(s), _isCapacitorNative: () => false };
  for (const n of ['renderNav', 'track', 'resetHappeningNow', '_ccClose', '_ccSync', '_closeFilterSheet', 'spotdLoaderHTML', 'loadGoingTonight', 'loadReviewAverages', 'buildFilterPills', 'renderSuggestions', 'initMap', 'syncTwoPaneMap', '_mapMarkersStale', 'openLocationPrime', '_getCurrentPosition']) w[n] = noop;
  w.window = w;
  vm.createContext(w); vm.runInContext(fn(appSrc, '_staleNoteHTML') + fn(appSrc, 'enterCity'), w);
  return w;
}
{
  const w = cityWorld();
  const sd = () => w.enterCity('san-diego', 'San Diego', 'CA');
  w.venues = [{ id: 'v1', name: 'Bar One' }]; w.events = [{ id: 'e1' }];
  await sd();
  check('city: loaded rows are stamped with their city', w.state._venuesCity === 'san-diego' && w.state._venuesFailed === null && w.applied === 1);
  check('city: no note after a good load', !w.els.feedStaleNote.innerHTML);
  w.venues = null; w.events = null;
  await sd();
  check('city: failed re-load keeps the spots with a note + retry', w.state.venues.length === 1 && w.applied === 2 && /stale-note/.test(w.els.feedStaleNote.innerHTML) && /enterCity\('san-diego'/.test(w.els.feedStaleNote.innerHTML) && !/Couldn't load spots/.test(w.els.cardsGrid.innerHTML), w.els.feedStaleNote.innerHTML);
  check('city: failed re-load keeps the events too', w.state.events.length === 1);
  await w.enterCity('austin', 'Austin', 'TX');
  check("city: a different city failing shows the error, never the old city's spots", /Couldn't load spots/.test(w.els.cardsGrid.innerHTML) && w.state.venues.length === 0 && w.state._venuesFailed === 'austin' && w.applied === 2);
  w._obPicksPending = 'austin'; w.venues = [{ id: 'v9', name: 'Bar Nine' }]; w.events = [];
  await w.enterCity('austin', 'Austin', 'TX');
  check('city: a waiting onboarding pick is applied once the city loads', w.picks === 1 && w.state._venuesFailed === null);
  // A slow city's reply lands after the user has moved on.
  let release; const slow = new Promise(r => { release = r; });
  w.fetchVenues = async s => s === 'miami' ? slow : [{ id: 'vC', name: 'Chi Bar' }];
  const a = w.enterCity('miami', 'Miami', 'FL'); await w.enterCity('chicago', 'Chicago', 'IL');
  release([{ id: 'vM', name: 'Miami Bar' }]); await a;
  check("city: a late reply can't put another city's spots on screen", w.state._venuesCity === 'chicago' && w.state.venues[0].id === 'vC', w.state.venues);
}
const gate = /if \(state\.city && state\._venuesCity !== state\.city\.slug\) return;/;
check('filters leave the loader/error alone until the city is loaded', gate.test(fn(appSrc, 'applyFilters')) && gate.test(fn(appSrc, '_renderCardsNow')));
check('the note has a home above the cards', /<div id="feedStaleNote"><\/div>\s*<div class="cards-grid" id="cardsGrid">/.test(html));

// ── 5. Other surfaces ────────────────────────────────────────────────
{
  const add = fn(appSrc, 'openAddToList');
  check('add-to-list: failure is an error with retry', /lists === null \? _pfErrorHTML\('your lists'/.test(add) && add.indexOf('lists === null') < add.lastIndexOf('No lists yet'));
  const com = fn(appSrc, '_loadCommentsInto');
  check('comments: failure is an error with retry', /comments === null/.test(com) && /Couldn't load comments/.test(com) && com.indexOf('comments === null') < com.lastIndexOf('No comments yet'));
  const notif = fn(appSrc, 'openSocialNotifications');
  check('activity: failure is an error and marks nothing read', /items === null/.test(notif) && notif.indexOf('items === null') < notif.indexOf('markAllNotificationsRead()'));
  check('bell: failed count keeps the badge', /if \(count === null\) return;/.test(fn(appSrc, 'checkSocialNotifications')));
  check('post links: failure is not "no longer available"', /item === null/.test(fn(appSrc, 'openPostFromNotification')) && /item === null/.test(fn(appSrc, 'openTaggedPhoto')));
  check('trending: failed author lookup is an error', /if \(pRes\.error\) throw pRes\.error/.test(fn(appSrc, 'renderTrendingTab')));
}

// ── 6. Onboarding ────────────────────────────────────────────────────
function obWorld() {
  const cls = new Set();
  const box = { innerHTML: '', cls, classList: { add(...c) { c.forEach(x => cls.add(x)); }, remove(...c) { c.forEach(x => cls.delete(x)); } } };
  const timers = [];
  const store = () => { const m = {}; return { getItem: k => m[k] ?? null, setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } }; };
  const area = { value: '', options: [] };
  const w = { box, timers, area, entered: [], tracked: [], console, localStorage: store(), sessionStorage: store(),
    document: { getElementById: id => id === 'obLiveDeals' ? box : id === 'areaFilters' ? area : { style: {}, classList: { add() {}, remove() {}, toggle() {} }, dataset: {} }, querySelectorAll: () => [] },
    setTimeout: f => { timers.push(f); return 0; }, setInterval: () => 0, clearInterval() {},
    state: { city: null, venues: [], filters: {}, _venuesCity: null, _venuesFailed: null },
    track: e => w.tracked.push(e), enterCity: async s => { w.entered.push(s); w.state.city = { slug: s, name: s }; } };
  w.window = w;
  vm.createContext(w); vm.runInContext(obSrc, w, { filename: 'js/onboarding.js' });
  return w;
}
{
  const w = obWorld();
  vm.runInContext("obState.citySlug='san-diego';", w);
  w.state.venues = [{ id: 'old' }]; w.state._venuesCity = 'austin';
  w._obOpenOverLiveCity();
  check("opener: waits instead of showing the previous city's deals", w.entered.join() === 'san-diego' && w.timers.length === 1 && /ob-ld-skel/.test(w.box.innerHTML));
  w.state._venuesFailed = 'san-diego'; w.timers.shift()();
  check('opener: failed load says so, with a retry', /Couldn't load tonight's deals/.test(w.box.innerHTML) && /_obOpenOverLiveCity\(\)/.test(w.box.innerHTML) && !w.box.cls.has('ob-ld--empty'), w.box.innerHTML);
  w._obOpenOverLiveCity();
  check('opener: retry re-loads the city', w.entered.length === 2);
}
{
  const w = obWorld();
  vm.runInContext("obState.citySlug='austin'; obState._cityPicked=true; obState.selectedNeighborhood={name:'East Austin'};", w);
  await w.obApplyPicksToFeed();
  check('picks: a failed city load is not a hood miss', !w.tracked.includes('onboarding_hood_missed') && w._obPicksPending === 'austin' && w.sessionStorage.getItem('spotd-ob-picks-applied') === null, w.tracked);
  w.state._venuesCity = 'austin'; w.area.options = [{ value: '' }, { value: 'East Austin' }];
  await w.obApplyPicksToFeed();
  check('picks: applied once the city is in', w.state.filters.area === 'East Austin' && w._obPicksPending === null && w.tracked.includes('onboarding_hood_applied'));
}

console.log(`tristate-v2-2026-12-21: ${passed} passed, ${failed} failed`);
if (failures.length) { console.log(failures.map(f => '  FAIL: ' + f).join('\n')); process.exitCode = 1; }
