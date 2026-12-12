// Guard: people on the map (item 11). Recent check-ins of people you follow
// as avatar markers; private profiles never shown to others; guests see none;
// no live location without an opt-in (none exists yet).
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { appCss } from './_app-css.mjs';

const root = new URL('../', import.meta.url);
const app = readFileSync(new URL('js/app.js', root), 'utf8');
const data = readFileSync(new URL('js/db.js', root), 'utf8');
const css = appCss();

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
function fn(code, name) {
  const start = code.search(new RegExp(`(async )?function ${name}\\(`));
  assert.ok(start >= 0, 'missing ' + name);
  let i = code.indexOf('{', code.indexOf(')', start)), depth = 0;
  for (; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}' && --depth === 0) return code.slice(start, i + 1);
  }
  throw new Error('unbalanced ' + name);
}

// 1. Data: recent window, user-attributed rows only, newest first, tri-state.
const fm = fn(data, 'fetchMapCheckIns');
ok(/\.gte\('created_at', sinceIso\)/.test(fm) && /\.not\('user_id', 'is', null\)/.test(fm), 'recent, user-attributed check-ins only');
ok(/order\('created_at', \{ ascending: false \}\)/.test(fm), 'newest first');
ok(/_attachCheckinProfiles\(data/.test(fm) && /return null/.test(fm), 'profiles attached by a second query; null on failure');
ok(!/profiles\(/.test(fm), 'no embedded profiles(...) select (check_ins has no FK to profiles → PGRST200)');
const at = fn(data, '_attachCheckinProfiles');
ok(/select\('id, display_name, avatar_url, avatar_emoji, is_public'\)/.test(at) && /if \(error\) throw error/.test(at), 'attach reads the privacy flag and surfaces errors');
const ft = fn(data, 'fetchTodayCheckInsWithProfiles');
ok(!/profiles\(/.test(ft) && /if \(error\) throw error/.test(ft), 'tonight helper fixed: no embed, reads errors');
ok(/r\.user_id === me \|\| \(r\.profiles && r\.profiles\.is_public !== false\)/.test(ft), 'tonight helper drops private profiles (unless you)');
ok(/const MAP_PEOPLE_HOURS = 4;/.test(app), 'window = last 4 hours');

// 2. The real visibility filter.
const ctx = { Set, Array };
vm.createContext(ctx);
vm.runInContext(fn(app, 'mapPeopleVisible'), ctx);
const rows = [
  { user_id: 'a', venue_id: 'v2', profiles: { is_public: true } },   // newest for a
  { user_id: 'a', venue_id: 'v1', profiles: { is_public: true } },   // older for a
  { user_id: 'p', venue_id: 'v1', profiles: { is_public: false } },  // followed but private
  { user_id: 's', venue_id: 'v3', profiles: { is_public: true } },   // stranger
  { user_id: 'me', venue_id: 'v4', profiles: { is_public: false } }, // me, private
  { user_id: 'x', venue_id: 'v5', profiles: null },                  // followed, no profile row
];
const following = new Set(['a', 'p', 'x']);
const vis = ctx.mapPeopleVisible(rows, 'me', following);
const ids = vis.map(r => r.user_id + '@' + r.venue_id).join(',');
ok(ids === 'a@v2,me@v4', `followed + self, newest check-in only, private hidden: ${ids}`);
ok(!vis.some(r => r.user_id === 'p'), 'a private profile is never shown to others, even when followed');
ok(!vis.some(r => r.user_id === 's'), 'people you do not follow are not shown');
ok(ctx.mapPeopleVisible(rows, null, following).length === 0, 'guests see no people');
ok(ctx.mapPeopleVisible(rows, 'me', null).map(r => r.user_id).join() === 'me', 'follow list failed → only you');

// 3. Loader + marker.
const lm = fn(app, 'loadMapCheckIns');
ok(/if \(!currentUser\) \{ _mapPeopleClear\(\); return; \}/.test(lm), 'signed out clears the people layer');
ok(/if \(rows === null\) return;/.test(lm), 'a failed read never paints');
ok(/mapPeopleVisible\(rows, currentUser\.id, following\)/.test(lm), 'loader goes through the visibility filter');
ok(!/fetchTodayCheckInsWithProfiles/.test(lm), 'old unfiltered city-wide layer is gone');
const mk = fn(app, '_mapPersonMarker');
ok(/initialsAvatar\(/.test(mk) && /class="mpp-av"/.test(mk), 'avatar markers, not generic pins');
const pop = fn(app, '_mapPersonPopupHTML');
ok(/esc\(_mapPersonName\(r\)\)/.test(pop) && /at \$\{esc\(venue\.name\)\}/.test(pop) && /_agoShort\(r\.created_at\)/.test(pop), 'popup: name at venue · time ago, escaped');
ok(/openPublicProfile\(/.test(pop), 'tap a person → privacy-checked profile');

// 4. time-ago helper.
const c2 = { Date, Math, isFinite };
vm.createContext(c2);
vm.runInContext(fn(app, '_agoShort'), c2);
const ago = mins => c2._agoShort(new Date(Date.now() - mins * 60000).toISOString());
ok(ago(0) === 'just now' && ago(24) === '24m ago' && ago(130) === '2h 10m ago' && ago(120) === '2h ago', 'time-ago text');

// 5. No live location yet.
ok(!/navigator\.geolocation[\s\S]{0,200}(user_locations|share_location)/.test(app) && !/user_locations/.test(data), 'no live-location sharing shipped without an opt-in');

// 6. Style.
const block = css.slice(css.indexOf('PEOPLE ON THE MAP'), css.indexOf('@media (prefers-reduced-motion: reduce) { .mpp'));
ok(block.length > 200 && !/backdrop-filter/.test(block), 'no blur on repeated markers');
ok(/\.mpp-av \{[\s\S]*?width: 34px; height: 34px;[\s\S]*?overflow: hidden;/.test(block), 'avatars in fixed-size frames');

console.log(`map-people: ${n} checks passed`);
