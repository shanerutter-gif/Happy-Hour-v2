// Profile redesign (2026-12-08): one header layout for own + public profiles,
// venue-photo rows, one button system, badges capped to one row, and
// tri-state Tagged / Lists / Saved-posts tabs (a failed read is never "empty").
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { appCss } from './_app-css.mjs';

let passed = 0, failed = 0;
function check(name, ok) { if (ok) passed++; else { failed++; console.error('FAIL:', name); } }

const app = readFileSync('js/app.js', 'utf8');
const dbSrc = readFileSync('js/db.js', 'utf8');
const css = appCss();
const fnBody = (src, name) => {
  const i = src.indexOf(`function ${name}(`);
  if (i < 0) return '';
  let d = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}' && --d === 0) return src.slice(i, k + 1); }
  return '';
};

// ── Shared header ──
const own = fnBody(app, 'renderProfile');
const pub = fnBody(app, 'renderPublicProfile');
check('own profile uses the shared header', /_pfHeaderHTML\(\{\s*own: true/.test(own));
check('public profile uses the shared header', /_pfHeaderHTML\(\{\s*own: false/.test(pub));
check('old banner/card/stats markup gone from both', !/class="pf-banner|class="pf-card|class="pf-stats"/.test(own + pub));
const hdr = fnBody(app, '_pfHeaderHTML');
check('header: cover, overlapping avatar, name, bio', /pf2-cover/.test(hdr) && /pf2-avatar/.test(hdr) && /pf2-name/.test(hdr) && /pf2-bio/.test(hdr));
check('header: single inline stats row with 4 stats', /pf2-stats/.test(hdr) && (hdr.match(/\$\{stat\(/g) || []).length === 4);
check('own stat ids kept for refreshFollowStats', /stat-following/.test(hdr) && /stat-followers/.test(hdr));
check('badges capped to one row with View all', /pf2-badges-more/.test(hdr) && /View all/.test(hdr) && /max-height:\s*32px/.test(css));
check('action row is the only per-profile difference', /pf2-actions/.test(hdr) && /actionsHTML/.test(hdr));

// ── Buttons ──
check('Follow is primary, Message is secondary', /class="pfb pfb--primary pub-follow-btn/.test(pub) && /class="pfb pfb--secondary" onclick="dmOpenFromProfile/.test(pub));
check('Following state restyles as secondary', /\.pfb\.pub-follow-btn\.following\s*\{[^}]*background:\s*transparent/.test(css));
check('one height + radius for every button', /\.pfb\s*\{[^}]*height:\s*40px[^}]*border-radius:\s*var\(--r-pill\)/.test(css));
check('primary = brand gradient filled', /\.pfb--primary\s*\{[^}]*background:\s*var\(--grad-primary\)/.test(css));
check('secondary = ghost', /\.pfb--secondary\s*\{[^}]*background:\s*transparent/.test(css));
check('own profile: Edit profile opens settings', /class="pfb pfb--secondary" onclick="openProfileSettings\(\)"/.test(own));
check('pub-follow-btn id kept', /id="pub-follow-btn"/.test(pub));

// ── Venue photo rows ──
check('check-in rows show the venue photo (own + public)', (own.match(/_pfThumbHTML\(c\.venue_id/g) || []).length === 1 && (pub.match(/_pfThumbHTML\(c\.venue_id/g) || []).length === 1);
check('review rows show the venue photo (own + public)', /_pfThumbHTML\(r\.venue_id/.test(own) && /_pfThumbHTML\(r\.venue_id/.test(pub));
check('no pin-icon-only rows left', !/class="pf-row-icon"/.test(own + pub));
check('thumbs for other-city venues are hydrated', /_pfHydrateThumbs\(_pfRoot\)/.test(own) && /_pfHydrateThumbs\(_pubRoot\)/.test(pub));
check('thumb image never breaks the row', /onerror="\$\{IMG_FALLBACK\}this\.remove\(\)"/.test(fnBody(app, '_pfThumbHTML')));

// ── Tri-state tabs ──
for (const [fn, v] of [['loadMyTaggedPosts', 'rows'], ['loadPubTaggedPosts', 'rows'], ['loadMyLists', 'lists'], ['renderSavedPosts', 'items']]) {
  const b = fnBody(app, fn);
  const iNull = b.indexOf(`${v} === null`), iEmpty = b.indexOf(`!${v}.length`);
  check(`${fn}: error branch before the empty branch`, iNull > 0 && iEmpty > iNull);
  check(`${fn}: error shows a retry`, /_pfErrorHTML\(/.test(b));
  check(`${fn}: loading skeleton first`, /Skeleton(HTML)?\(/.test(b));
}
const tagged = fnBody(dbSrc, 'fetchTaggedPostsForUser');
check('fetchTaggedPostsForUser: failed read → null', /return null;/.test(tagged) && !/error\); return \[\]/.test(tagged));
const lists = fnBody(dbSrc, 'fetchUserLists');
check('fetchUserLists: failed read → null', /if \(error\)[^\n]*return null/.test(lists) && /catch\(e\)[^\n]*return null/.test(lists));
const saved = fnBody(dbSrc, 'fetchMySavedPosts');
check('fetchMySavedPosts: failed read → null', /savesErr[^\n]*return null/.test(saved) && /catch\(e\)[^\n]*return null/.test(saved));

// Runtime: the helpers really render all three states
const sandbox = {
  esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
  optImg: (u) => u, IMG_FALLBACK: '', icn: () => '<svg></svg>', initialsAvatar: n => `<span class="initials-avatar">${n[0]}</span>`,
  officialBadge: () => '', BADGE_DEFS: { first: { label: 'First check-in', icon: 'pin' } }, ICN: { comment: '' },
};
vm.createContext(sandbox);
for (const n of ['_pfVenuePhoto', '_pfThumbHTML', '_pfHeaderHTML', '_pfErrorHTML']) vm.runInContext(fnBody(app, n), sandbox);
vm.runInContext(app.match(/const _PF_PIN = [^\n]+/)[0].replace('const ', 'var '), sandbox);
const withPhoto = vm.runInContext(`_pfThumbHTML('v1', { photo_url: 'https://x/p.jpg' }, _PF_PIN)`, sandbox);
check('thumb renders the photo', /<img src="https:\/\/x\/p\.jpg"/.test(withPhoto) && !/data-pf-thumb/.test(withPhoto));
const noPhoto = vm.runInContext(`_pfThumbHTML('v2', null, _PF_PIN)`, sandbox);
check('thumb without photo queues hydration', /data-pf-thumb="v2"/.test(noPhoto) && !/<img/.test(noPhoto));
const err = vm.runInContext(`_pfErrorHTML('your lists', 'loadMyLists()')`, sandbox);
check('error state names the tab and offers Try again', /Couldn't load your lists/.test(err) && /onclick="loadMyLists\(\)"/.test(err));
const h = vm.runInContext(`_pfHeaderHTML({ own: false, profile: { bio: 'hi' }, displayName: 'Ana', stats: { checkins: 1, reviews: 2, following: 3, followers: 1 }, badges: [{ badge_key: 'first' }], actionsHTML: '<b>x</b>' })`, sandbox);
check('public header: no edit affordances', !/pickHeaderPhoto|pickProfilePhoto|Add a bio/.test(h));
check('public header: stats read 1 check-in / 1 follower', /<b>1<\/b> check-in</.test(h) && /<b>1<\/b> follower</.test(h));

console.log(`profile-redesign: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
