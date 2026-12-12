// Guard: Share-tab people discovery (item 10). Search bar above the feed,
// suggestions, honest states (no-results vs error vs nobody-to-suggest),
// optimistic follow through the existing follow system.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { appCss } from './_app-css.mjs';

const root = new URL('../', import.meta.url);
const html = readFileSync(new URL('index.html', root), 'utf8');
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

// 1. Markup: search bar sits above the sub-tabs and feed in the Share tab.
const tab = html.slice(html.indexOf('id="socialTab"'), html.indexOf('id="socialFeedContent"'));
ok(tab.includes('id="sfPeopleInput"') && tab.indexOf('sfPeopleBar') < tab.indexOf('socialSubTabs'), 'people search above sub-tabs + feed');
ok(/id="sfPeopleInput"[^>]*oninput="sfPeopleInput\(this\.value\)"/.test(tab), 'search runs as you type');
ok(tab.includes('id="sfPeoplePanel"') && tab.includes('aria-label="Search people by name"'), 'panel + accessible label');

// 2. Search: debounced, name + username, sanitised, tri-state.
ok(/SFP_DEBOUNCE_MS\s*=\s*\d+/.test(app) && /setTimeout\(\(\) => _sfpRunSearch/.test(app), 'search is debounced');
const sp = fn(data, 'searchPeople');
ok(/display_name\.ilike/.test(sp) && /username\.ilike/.test(sp), 'searches display name and username');
ok(/replace\(\/\[%_,\(\)\*"\\\\\]\/g/.test(sp), 'user input stripped of filter syntax');
ok(/return null/.test(sp) && /if \(error\) throw error/.test(sp), 'searchPeople returns null on failure');

// 3. Suggestions ranking + exclusions.
const fs = fn(data, 'fetchPeopleSuggestions');
ok(/x\.id !== viewerId && !mine\.has\(x\.id\) && x\.is_public !== false/.test(fs), 'excludes self, followed, private');
ok(/mutual_names\.length - a\.mutual_names\.length[\s\S]*follower_count - a\.follower_count[\s\S]*recent_checkins - a\.recent_checkins/.test(fs), 'ranked friends-of-friends, then followers, then check-ins');
ok(!/follower_count'\)|select\([^)]*follower_count/.test(fs), 'never reads the drifting profiles.follower_count column');
ok(/return null/.test(fs), 'fetchPeopleSuggestions returns null on failure');

// 4. Run the real suggestion ranking on fake data.
function fakeDb(tables, fail) {
  const q = (t) => {
    const b = { _t: t };
    ['select', 'not', 'gte', 'limit', 'in', 'or', 'order', 'eq'].forEach(m => { b[m] = () => b; });
    b.then = (res) => res(fail ? { data: null, error: { message: 'down' } } : { data: tables[t], error: null });
    return b;
  };
  return { from: q };
}
const ctx = {
  console: { warn() {} }, Date, Promise, Set, Object, String, Number,
  db: fakeDb({
    user_follows: [
      { follower_id: 'me', following_id: 'a' },
      { follower_id: 'a', following_id: 'c' },
      { follower_id: 'x', following_id: 'b' }, { follower_id: 'y', following_id: 'b' },
      { follower_id: 'x', following_id: 'me' },
    ],
    check_ins: [{ user_id: 'd', created_at: '2026-12-11T00:00:00Z' }],
    profiles: [
      { id: 'me', display_name: 'Me' }, { id: 'a', display_name: 'Ann Lee' },
      { id: 'b', display_name: 'Bo' }, { id: 'c', display_name: 'Cy' },
      { id: 'd', display_name: 'Di' }, { id: 'e', display_name: 'Ed' },
      { id: 'p', display_name: 'Priv', is_public: false },
    ],
  }),
};
vm.createContext(ctx);
vm.runInContext(fs, ctx);
const res = await ctx.fetchPeopleSuggestions('me', 12);
ok(JSON.stringify(res.items.map(i => i.id)) === '["c","b","d"]', `ranking c (via friend), b (2 followers), d (check-in): ${res.items.map(i => i.id)}`);
ok(res.items[0].mutual_names[0] === 'Ann Lee', 'friends-of-friends names carried for "Followed by"');
ok(!res.items.some(i => ['me', 'a', 'e', 'p'].includes(i.id)), 'no self, followed, zero-signal or private');
ctx.db = fakeDb({}, true);
ok(await ctx.fetchPeopleSuggestions('me') === null, 'failed read → null, not []');

// 5. Honest states in the UI.
ok(/rows === null \|\| !following\)[\s\S]{0,120}Couldn't search right now/.test(fn(app, '_sfpRunSearch')), 'search error state is distinct');
ok(/No one found for/.test(fn(app, '_sfpRunSearch')), 'search no-results state');
const rs = fn(app, '_sfpRenderSuggested');
ok(/Couldn't load suggestions/.test(rs) && /No suggestions right now/.test(rs), 'suggestion error + empty states');

// 6. Follow: optimistic, existing follow system, rollback.
const tf = fn(app, 'toggleFollowFromSearch');
ok(tf.indexOf('_setFollowUI(userId, want') < tf.indexOf('await followUser'), 'UI flips before the write');
ok(/followUser\(currentUser\.id, userId\)/.test(tf) && /unfollowUser\(currentUser\.id, userId\)/.test(tf), 'uses the existing follow system');
ok(/_setFollowUI\(userId, confirmed, btn\)[\s\S]*Could not/.test(tf), 'failure rolls back with a toast');
ok(/data-fc-uid/.test(fn(app, '_setFollowUI')), 'follower counts update with the button');
ok(/openPublicProfile\(/.test(fn(app, '_sfpRowHTML')), 'profile taps use the privacy-checked profile path');

// 7. Feed row + style.
ok(/_outTonightStripHTML\(\) \+ _sfpFeedRowHTML\(\)/.test(app), 'suggested row at the top of the feed');
const block = css.slice(css.indexOf('SHARE PEOPLE DISCOVERY'), css.indexOf('.sfp-card .people-follow-btn'));
ok(block.length > 100 && /\.social-tab--people #socialFeedContent \{ display: none; \}|#socialFeedContent \{ display: none; \}/.test(block), 'panel replaces the feed while open');
ok(!/backdrop-filter/.test(block) && /var\(--clay-sm\)/.test(block), 'no blur on cards; soft centred shadow token');
ok(!/box-shadow:[^;]*-?\d+px -?\d+px[^;]*,[^;]*inset/.test(block), 'no stacked/inset layered shadows');

console.log(`share-people-discovery: ${n} checks passed`);
