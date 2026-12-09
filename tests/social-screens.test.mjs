// Social screens v2 (2026-12-08): Messages inbox, DM thread, Find People rebuilt
// on the design tokens. Presentation only — no data/logic changes.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let passed = 0, failed = 0;
function check(name, ok) { if (ok) passed++; else { failed++; console.error('FAIL:', name); } }

const app = readFileSync('js/app.js', 'utf8');
const tokens = readFileSync('css/tokens.css', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const start = ov.indexOf('SOCIAL SCREENS v2 (2026-12-08)');
check('social screens block exists', start > 0);
const end = ov.indexOf('CONCIERGE — Stage 1', start);
const block = ov.slice(start, end > 0 ? end : undefined).replace(/\/\*[\s\S]*?\*\//g, '');

// ── Tokens only ──
check('new tokens live in tokens.css', /--r-xs:4px/.test(tokens) && /--nav-clear:calc\(var\(--tabbar-h, 68px\) \+ var\(--tabbar-lift, 12px\) \+ env\(safe-area-inset-bottom/.test(tokens)
  && /--on-accent:#fff/.test(tokens) && (tokens.match(/--ink-18:/g) || []).length === 2);
const radii = [...block.matchAll(/border(?:-[a-z]+)*-radius\s*:\s*([^;]+);/g)].map(m => m[1].trim());
check('every radius is a token (or 0)', radii.length > 5 && radii.every(v => /^(0|var\(--r-[a-z]+\))$/.test(v)));
check('no hard-coded colours', !/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(block));
check('no backdrop-filter on rows (only resets)', [...block.matchAll(/backdrop-filter\s*:\s*([^;]+);/g)].every(m => m[1].trim() === 'none'));
check('no ad-hoc press transform', !/:active[^{]*\{[^}]*transform\s*:\s*scale/.test(block));

// ── DM thread ──
check('bubble radius is modest (r-md), never pill', /\.dm-bubble,\s*\.sheet \.dm-bubble \{[^}]*border-radius: var\(--r-md\)/.test(block));
check('grouped corners join with r-xs', /\.dm-msg--mine:not\(\.dm-msg--last\) \.dm-bubble\s*\{ border-bottom-right-radius: var\(--r-xs\)/.test(block)
  && /\.dm-msg--theirs:not\(\.dm-msg--first\) \.dm-bubble \{ border-top-left-radius: var\(--r-xs\)/.test(block));
check('one quiet timestamp per group', /\.dm-msg:not\(\.dm-msg--last\) \.dm-msg-time \{ display: none; \}/.test(block) && /\.dm-msg-time \{[^}]*var\(--fs-meta\)[^}]*var\(--muted\)/.test(block));
check('messages carry sender + time for grouping', /data-sender="\$\{esc\(String\(m\.sender_id/.test(app) && /tmp\.dataset\.sender = currentUser\.id/.test(app));
check('grouping runs on load, live insert and send', (app.match(/_dmGroupMsgs\(el\)/g) || []).length >= 3);
check('venue card uses the profile photo thumb', /_pfThumbHTML\(m\.venue_id, v, _PF_PIN\)/.test(app) && (app.match(/_pfHydrateThumbs\(el\)/g) || []).length >= 2);
check('venue meta on one line', /\.dm-venue-meta \{[^}]*white-space: nowrap/.test(block));
check('header shows avatar + name', /_dmSetConvoHeader\(convoId, name, isGroup\)/.test(app) && /dm-title-avatar/.test(app) && /\.dm-title-avatar \{[^}]*width: 32px/.test(block));

// Run the grouping helper against a fake DOM
{
  const fn = app.slice(app.indexOf('const DM_GROUP_GAP_MS'), app.indexOf('async function dmOpenConvo('));
  const mk = (sender, t) => { const c = new Set(); return { dataset: { sender, t: String(t) }, classList: { toggle: (k, on) => on ? c.add(k) : c.delete(k) }, c }; };
  const msgs = [mk('a', 0), mk('a', 60e3), mk('a', 90e3), mk('b', 100e3), mk('a', 120e3), mk('a', 20 * 60e3)];
  const ctx = { el: { querySelectorAll: () => msgs } };
  vm.runInNewContext(fn + '\n_dmGroupMsgs(el);', ctx);
  const cls = msgs.map(m => [...m.c].sort().join(' '));
  check('grouping: first / mid / last within 5 min of one sender',
    cls[0] === 'dm-msg--first' && cls[1] === 'dm-msg--mid' && cls[2] === 'dm-msg--last'
    && cls[3] === 'dm-msg--first dm-msg--last' && cls[4] === 'dm-msg--first dm-msg--last' && cls[5] === 'dm-msg--first dm-msg--last');
}

// ── Inbox ──
check('inbox clears the tab bar', /#dmThreadList \{ padding: var\(--space-1\) 0 var\(--nav-clear\)/.test(block));
check('inbox rows have hairline separators', /#dmThreadList \.dm-thread-main::after \{[^}]*height: 1px; background: var\(--cp-glass-brd\)/.test(block));
check('inbox avatars 44px on a neutral disc', /#dmThreadList \.dm-thread-avatar \{[^}]*width: 44px; height: 44px[^}]*background: var\(--bg2\)/.test(block));
check('unread = dot + semibold', /\.dm-unread-dot \{[^}]*width: 10px; height: 10px/.test(block) && /--unread \.dm-thread-name \{ font-weight: 800/.test(block) && /aria-label="\$\{unread\} unread"/.test(app));
check('quiet short timestamps', /_dmShortTime\(last\.created_at\)/.test(app) && /#dmThreadList \.dm-thread-time \{[^}]*var\(--fs-meta\)/.test(block));

// ── Find People ──
check('find people clears the tab bar', /#findPeopleContent \{ padding: var\(--space-3\) 0 var\(--nav-clear\)/.test(block));
check('search uses the system pill input (16px, no iOS zoom)', /class="pp-search"/.test(app) && /\.pp-search \{[^}]*border-radius: var\(--r-pill\)/.test(block) && /\.pp-search-input \{[^}]*font-size: 16px/.test(block));
check('search keeps its id + debounce', /id="peopleSearch"[\s\S]{0,200}debouncePeopleSearch\(this\.value\)/.test(app));
check('slim rows, no card', /\.people-row,\s*\[data-theme="dark"\] \.people-row \{[^}]*background: transparent; border: 0; border-radius: 0; box-shadow: none/.test(block));
check('40px avatar', /\.people-avatar \{[^}]*width: 40px; height: 40px/.test(block) && /class="people-avatar"/.test(app));
check('one follow-button size', /\.people-follow-btn,\s*\.people-follow-btn:not\(\.following\),\s*\.people-follow-btn\.following \{[^}]*width: 104px; height: 32px/.test(block));
check('follow toggle unchanged', /btn\.textContent = '✓ Following'/.test(app) && /toggleFollowFromSearch\('\$\{p\.id\}',this\)/.test(app));

console.log(`social-screens: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
