// Guard: Share feed simplification (design overhaul item 6, 2026-12-08) —
// slim header, "Out tonight" strip from real user check-ins only, the +
// button starts with a check-in, composer/post page slide up as sheets,
// and check-in counts exclude rows with no user_id.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { appCss } from './_app-css.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFileSync(join(ROOT, p), 'utf8');
const app = read('js/app.js'), css = appCss(), html = read('index.html'), dataLayer = read(['js', 'db.js'].join('/'));
let passed = 0, failed = 0; const failures = [];
function check(n, c) { if (c) passed++; else { failed++; failures.push(n); } }
function fnText(name) {
  const start = app.indexOf(`function ${name}(`); if (start < 0) return '';
  let i = app.indexOf('{', start), d = 0;
  for (; i < app.length; i++) { if (app[i] === '{') d++; else if (app[i] === '}' && --d === 0) return app.slice(start, i + 1); }
  return '';
}

// Rider: counts are user-attributed only.
const counts = dataLayer.slice(dataLayer.indexOf('async function fetchCheckInCounts'), dataLayer.indexOf('async function fetchMyCheckIns'));
check('fetchCheckInCounts excludes rows with no user_id', /\.not\('user_id', 'is', null\)/.test(counts));

// Header chrome.
const header = html.slice(html.indexOf('<div class="social-header">'), html.indexOf('<div class="social-sub-tabs"'));
check('share header has no find-people button', !header.includes('openFindPeople'));
check('share header keeps guides (founder request)', header.includes('class="social-guides-btn"'));
check('share header: guides + messages + notifications only', (header.match(/<button/g) || []).length === 3);
check('trending tab label has no emoji', html.includes(`onclick="switchSocialTab('trending')">Trending</button>`));
check('nudge banner retired', !app.includes('function maybeShowSocialNudge'));

// + button starts from a check-in.
check('bottom-nav + opens the check-in sheet', /id="bnPost" onclick="openCheckinStart\(\)"/.test(app) && /<span>Check in<\/span>/.test(app));
check('desktop + opens the check-in sheet', html.includes('class="desktop-nav-post" onclick="openCheckinStart()"'));
const start = fnText('openCheckinStart');
check('sheet asks "Where are you?"', start.includes('Where are you?'));
check('sheet keeps a plain-post escape hatch', start.includes('_ckwJustPost') && fnText('_ckwJustPost').includes('openComposer'));
check('picking a venue checks in (then post page)', /doGoingTonight\(v\.id, null\)/.test(fnText('_ckwPick')) && /openPhotoCheckinPrompt/.test(fnText('_ckwPick')));
check('daily limit respected', /CHECK_IN_DAILY_LIMIT/.test(fnText('_ckwPick')));

// Out tonight strip — run the real code.
const a = app.indexOf('let _outTonight = null;'), b = app.indexOf('// The + button: start from a check-in');
const ctx = {
  state: { city: { slug: 'sd', name: 'San Diego' } }, currentUser: { id: 'me' }, _socialStories: [],
  esc: s => String(s), optImg: u => u, IMG_FALLBACK: '', icn: () => '', initialsAvatar: () => '', officialBadge: () => '',
};
const venues = new Map([['v1', { id: 'v1', name: 'Werewolf', photo_url: 'x' }], ['v2', { id: 'v2', name: 'Bar Two' }], ['v3', { id: 'v3', name: 'Bar Three' }]]);
ctx._getVenueLookup = () => venues;
vm.createContext(ctx);
vm.runInContext(app.slice(a, b) + '\nthis._set = o => { _outTonight = o; };', ctx);
ctx._set({ city: 'sd', following: [], rows: [] });
const empty = ctx._outTonightStripHTML();
check('empty: honest line, no counts', empty.includes('No check-ins in San Diego yet tonight') && !/\d+ (here|friend)/.test(empty));
ctx._set({ city: 'sd', following: ['f1', 'f2', 'f3'], rows: [
  { venue_id: 'v2', user_id: 'a' }, { venue_id: 'v2', user_id: 'b' }, { venue_id: 'v2', user_id: 'c' }, { venue_id: 'v2', user_id: 'd' },
  { venue_id: 'v1', user_id: 'f1' }, { venue_id: 'v1', user_id: 'f2' }, { venue_id: 'v1', user_id: 'f3' },
  { venue_id: 'v3', user_id: null }, { venue_id: 'v3', user_id: null },
  { venue_id: 'v2', user_id: 'a' },
] });
const tiles = ctx._outTonightTiles();
check('rows with no user_id never make a tile', !tiles.some(t => t.v.id === 'v3'));
check('friends first', tiles[0].v.id === 'v1' && tiles[0].friends.length === 3);
check('distinct users counted once', tiles.find(t => t.v.id === 'v2').n === 4);
const strip = ctx._outTonightStripHTML();
check('headline names friends + venue', strip.includes('3 friends at Werewolf tonight'));
check('non-friend tile says "N here"', strip.includes('4 here'));
check('strip tap opens the venue', strip.includes(`openModal('v1','venue')`));
ctx._set({ city: 'oc', following: [], rows: [{ venue_id: 'v1', user_id: 'x' }] });
check('stale city data ignored', ctx._outTonightTiles().length === 0);

// Slide-up sheets.
check('composer wired as slide sheet', app.includes("_wireSlideSheet(document.getElementById('composerOverlay'), closeComposer);\n  openOverlay('composerOverlay');"));
check('post-check-in page wired as slide sheet', /_wireSlideSheet\(overlay, bail\)/.test(app));
check('composer overlay never fades/blurs', /#composerOverlay, \.ck-overlay, \.overlay\.ovl-slide \{[^}]*backdrop-filter: none;[^}]*opacity: 1;/.test(css));
check('composer slides with motion tokens', /#composerOverlay\.open \.cp--full, \.ck-overlay\.open \.cp--full \{[^}]*translate3d\(0,0,0\)[^}]*var\(--dur-sheet\) var\(--ease-out\)/.test(css));
check('reduced motion fallback', /prefers-reduced-motion[^{]*\{\s*#composerOverlay \.cp--full/.test(css));

console.log(`overhaul-share-feed: ${passed} passed, ${failed} failed`);
if (failed) { console.log('FAILURES:\n  - ' + failures.join('\n  - ')); process.exit(1); }
