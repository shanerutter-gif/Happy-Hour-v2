// Motion pass (2026-12-08): one press (scale .98 on the shared easing), view
// transitions on the motion tokens, every .sheet overlay slides up, DM thread
// open/back + send animations. Transform/opacity/scale only.
import { readFileSync } from 'node:fs';
import { appCss, appCssFiles } from './_app-css.mjs';

let passed = 0, failed = 0;
function check(name, ok) { if (ok) passed++; else { failed++; console.error('FAIL:', name); } }

const css = appCss();
const motion = readFileSync('css/app/16-motion.css', 'utf8');
const uplevel = readFileSync('css/uplevel.css', 'utf8');
const app = readFileSync('js/app.js', 'utf8');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '');

check('motion file loads last', appCssFiles().at(-1) === 'css/app/16-motion.css');

// ── Press ──
const activeRules = [...strip(css + uplevel).matchAll(/([^{}]*:active[^{}]*)\{([^{}]*)\}/g)];
const oddPress = activeRules.filter(([, sel, body]) =>
  /:active(?::not\([^()]*\))*\s*$/.test(sel.split(',').pop().trim()) &&
  /(?<![\w-])transform\s*:\s*scale\(\s*0?\.(8|9)\d*\s*\)/.test(body));
check('no element-level press uses an ad-hoc transform scale', oddPress.length === 0);
check('press rules use the shared scale .98', activeRules.filter(([, , b]) => /scale:\s*\.98/.test(b)).length > 100);
check('generic press for anything tappable', /:where\(button, \[role="button"\][\s\S]*?\):not\(:disabled\):active\s*\{\s*scale:\s*\.98/.test(motion));
check('press animates on the shared easing', /transition:\s*scale var\(--motion-fast\) var\(--ease-out\)/.test(motion));
check('press transitions appended to existing rules', (css.match(/scale var\(--motion-fast\) var\(--ease-out\)/g) || []).length > 100);
check('social feed posts keep no press-down (owner request)', /\.sf-hero:active, \.sf-wide:active, \.sf-editorial:active \{ scale: none; \}/.test(motion));

// ── Sheets ──
check('every sheet overlay slides (no fade, no scale pop)',
  /\.overlay:has\(> \.sheet\):not\(#modalOverlay\) > \.sheet \{[^}]*translate3d\(0,100%,0\)/.test(motion) &&
  /\.overlay\.open:has\(> \.sheet\):not\(#modalOverlay\) > \.sheet \{[^}]*translate3d\(0,0,0\)[^}]*var\(--dur-sheet\) var\(--ease-out\)/.test(motion));
check('sheet overlay never fades or blurs; scrim does', /\.overlay:has\(> \.sheet\):not\(#modalOverlay\) \{[^}]*backdrop-filter: none;[^}]*opacity: 1/.test(motion) && /::before \{[^}]*var\(--scrim\)/.test(motion));

// ── View transitions on tokens ──
check('profile page rises on tokens', /\.profile-page--open \{[^}]*var\(--motion-slow\) var\(--ease-out\)/.test(motion) && /\.profile-page \{[^}]*translate3d\(0,24px,0\)[^}]*var\(--motion\) var\(--ease-in\)/.test(motion));
check('sub-pages slide on tokens', /\.sub-page \{ transition: transform var\(--motion\) var\(--ease-in\)/.test(motion) && /\.sub-page--open \{ transition: transform var\(--motion-slow\) var\(--ease-out\)/.test(motion));
check('closeSubPage waits for the exit', /setTimeout\(\(\) => \{ page\.style\.display = 'none'; \}, 300\)/.test(app));
check('DM tab opens/closes with motion (no instant cut)', /\.dm-tab\.tab-open \{[^}]*opacity: 1; transform: none/.test(motion) && /\.dm-tab \{[^}]*opacity: 0/.test(motion));
check('DM thread slides in, inbox slides back', /#dmScreenConvo \{ animation: dmThreadIn/.test(motion) && /data-dm-from="convo"\] #dmScreenInbox,[^{]*\{ animation: dmInboxBack/.test(motion));
check('dmShowScreen records the previous screen', /dataset\.dmFrom = dmState\.screen/.test(app));
check('send animation on the optimistic bubble', /dm-msg--sending dm-msg--pending/.test(app) && /\.dm-msg--sending \{ animation: dmSendIn/.test(motion) && /classList\.remove\('dm-msg--pending'\)/.test(app));

// ── Discipline ──
const kf = [...strip(motion).matchAll(/@keyframes[^{]+\{([\s\S]*?)\}\s*\}/g)].map(m => m[1]).join('');
check('keyframes animate transform/opacity only', !/(width|height|top|left|margin|padding)\s*:/.test(kf));
check('reduced motion respected', /prefers-reduced-motion: reduce[\s\S]*\*:active \{ scale: none !important; \}/.test(motion));

console.log(`motion-pass: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
