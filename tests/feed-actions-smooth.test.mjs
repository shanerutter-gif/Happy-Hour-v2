// Guards Item 7 (2026-12-10): the feed action bar follows the Threads /
// Instagram pattern (like · comment · ··· with save alone at the right; bare
// outline icons, no chrome; the liked heart is the only saturated colour),
// and likes/saves are optimistic (same-tap state + count, background write,
// rollback on failure, latest intent wins) with a spring pop on like only.
// Run: node tests/feed-actions-smooth.test.mjs
import { readFileSync } from 'node:fs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const app = readFileSync('js/app.js', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const fn = n => { const m = app.match(new RegExp(`(?:async )?function ${n}\\([\\s\\S]*?\\n\\}\\n`)); return m ? m[0] : ''; };
const start = ov.lastIndexOf('/*', ov.indexOf('FEED ACTION BAR (Item 7'));
const next = ov.indexOf('\n/* ════', start + 10);
const css = ov.slice(start, next > 0 ? next : undefined).replace(/\/\*[\s\S]*?\*\//g, '');

// Layout
const row = app.slice(app.indexOf('<div class="sf-actions">'), app.indexOf('</div>`;', app.indexOf('<div class="sf-actions">')));
const order = ['sf-action-like', 'sf-action-comment', 'sf-more', 'sf-action-save'].map(c => row.indexOf(c));
check('order: like · comment · ··· · save', order.every(i => i > -1) && order.every((v, i) => !i || v > order[i - 1]));
check('save sits alone at the right end', /\.sf-actions \.sf-action-save \{ margin-left: auto; \}/.test(css));
check('count spans always present (no shift on 0 ↔ 1)', /<span class="sf-count">\$\{likeCount \|\| ''\}<\/span>/.test(row) && /\.sf-action-like \.sf-count \{ min-width: 1ch; \}/.test(css));
check('no chrome: transparent, no border, no shadow', /background: transparent !important; border: 0 !important; box-shadow: none !important;/.test(css));
check('24px outline icons, 44px tap targets from padding', /width: 24px; height: 24px; stroke-width: 1\.9/.test(css) && /min-width: 44px; min-height: 44px;/.test(css));
check('liked heart is the only saturated colour (coral); save stays neutral', /\.sf-action-like\.sf-liked svg \{ color: var\(--coral\); \}/.test(css) && /\.sf-action-save\.sf-saved \{ color: var\(--text\) !important; \}/.test(css));
// Motion
check('press squash on the icon, existing tokens', /\.sf-action-btn\.is-pressed svg \{ scale: \.86; \}/.test(css) && /transition: scale var\(--motion-fast\) var\(--ease-out\)/.test(css));
check('like pop springs to 1.3 and settles, on --ease-spring', /@keyframes sfLikePop \{\s*0%\s*\{ transform: scale\(\.86\); \}\s*45%\s*\{ transform: scale\(1\.3\); \}\s*100% \{ transform: scale\(1\); \}/.test(css) && /sfLikePop calc\(var\(--motion-slow\) \+ var\(--motion\)\) var\(--ease-spring\)/.test(css));
check('count ticks with the like', /sfCountTick var\(--motion\)/.test(css) && /_restartClass\(countEl, 'sf-count--tick'\)/.test(fn('_setLikeUI')));
check('keyframes are transform/opacity only', !/@keyframes \w+ \{[^@]*?(width|height|left|top|box-shadow|filter|background|color)\s*:/.test(css));
check('save never pops', /\.sf-action-save svg \{ width: 22px; height: 22px; animation: none !important; \}/.test(css));
check('reduced motion respected', /prefers-reduced-motion: reduce\)[\s\S]*heart-bounce svg[\s\S]*animation: none/.test(css));
// Behaviour
const like = fn('doToggleLike');
check('like: UI set before the write is awaited', like.indexOf('_setLikeUI(postId, want, btn)') > -1 && like.indexOf('_setLikeUI(postId, want, btn)') < like.indexOf('await toggleLike('));
check('like: pop only on liking the tapped button (unlike quiet)', /b\.classList\.remove\('heart-bounce'\);\s*if \(liked\) _restartClass\(b, 'heart-bounce'\);/.test(fn('_setLikeUI')));
check('like: latest intent wins, no dead taps', /_likeWant\.set\(key, want\)/.test(like) && /if \(_likeInFlight\.has\(key\)\) return;/.test(like) && /_likeWant\.get\(key\) !== server/.test(like));
check('like: in-place update (icon + count), not innerHTML', /svg\.outerHTML = liked \? ICN\.heartFill : ICN\.heart/.test(fn('_setLikeUI')) && !/b\.innerHTML =/.test(fn('_setLikeUI')));
const save = fn('doToggleSave');
check('save: optimistic with rollback', save.indexOf('_setSaveUI(postId, want)') > -1 && save.indexOf('_setSaveUI(postId, want)') < save.indexOf('await toggleSavePost(') && /_setSaveUI\(postId, server\); showToast\('Could not save/.test(save));
check('comment / ··· handlers unchanged', /onclick="event\.stopPropagation\(\);openCommentsSheet\('\$\{postId\}','\$\{postType\}'\)"/.test(row) && /openReportMenu\('\$\{postType\}','\$\{postId\}','\$\{item\.user_id\}',\$\{isMe\}\)/.test(row));

console.log(`feed-actions-smooth: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
