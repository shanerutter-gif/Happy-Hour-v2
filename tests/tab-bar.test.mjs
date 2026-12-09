// Guards the floating glass tab bar (2026-12-08): inset pill with stronger
// elevation, icon + label per tab, the active tab as a filled soft coral
// capsule. Same tabs, behaviour and routing.
// Run: node tests/tab-bar.test.mjs
import { readFileSync } from 'node:fs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const app = readFileSync('js/app.js', 'utf8');
const tokens = readFileSync('css/tokens.css', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const start = ov.lastIndexOf('/*', ov.indexOf('TAB BAR (2026-12-08)'));
const next = ov.indexOf('\n/* ════', start + 10);
const css = ov.slice(start, next > 0 ? next : undefined).replace(/\/\*[\s\S]*?\*\//g, '');

check('tab bar tokens (height, inset, lift, max width, elevation, active capsule)', ['--tabbar-h: 68px', '--tabbar-inset: 16px', '--tabbar-lift: 12px', '--tabbar-max:', '--tabbar-shadow:', '--tabbar-active:'].every(t => tokens.includes(t)));
check('dark theme has its own elevation + capsule', /\[data-theme="dark"\] \{\s*--tabbar-shadow:[^}]*--tabbar-active:/.test(tokens));
check('lists clear the new bar (--nav-clear follows the tab bar tokens)', /--nav-clear:calc\(var\(--tabbar-h, 68px\) \+ var\(--tabbar-lift, 12px\)/.test(tokens));
check('floating pill inset from the edges, lifted, centred', /left: var\(--tabbar-inset\); right: var\(--tabbar-inset\);/.test(css) && /max-width: var\(--tabbar-max\); margin: 0 auto;/.test(css) && /bottom: calc\(var\(--tabbar-lift\) \+ env\(safe-area-inset-bottom/.test(css));
check('glass material + stronger elevation', /background: var\(--glass-fill-strong\)/.test(css) && /backdrop-filter: var\(--glass-blur\)/.test(css) && /box-shadow: var\(--glass-highlight\), var\(--tabbar-shadow\)/.test(css));
check('active tab = filled soft coral capsule, coral icon + label', /\.bn-pill,\s*\[data-theme="dark"\] \.bn-pill \{[^}]*background: var\(--tabbar-active\)/.test(css) && /\.bottom-nav-btn\.active,\s*\.bottom-nav-btn\.active svg \{ color: var\(--coral\)/.test(css));
check('capsule glides on transform only (motion tokens)', /transition: transform var\(--motion-slow\) var\(--ease-out\), opacity var\(--motion\) var\(--ease-out\)/.test(css));
check('capsule measured from the padding box (no 1px offset)', app.includes('r.left - barRect.left - bar.clientLeft') && app.includes('r.top - barRect.top - bar.clientTop'));
check('website banner still lifts the bar', /body\.has-app-banner \.bottom-nav \{ bottom: calc\(var\(--tabbar-lift\)/.test(css));
check('same four tabs, same handlers', ['id="bnFeed" onclick="bottomNavFeed(this)"', 'id="bnSocial" onclick="bottomNavSocial(this)"', 'id="bnPost" onclick="openCheckinStart()"', 'id="bnProfile" onclick="bottomNavProfile(this)"'].every(s => app.includes(s)));
check('tokens only in the block', !/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(css) && !/border-radius:\s*\d/.test(css));
check('reduced motion', /prefers-reduced-motion: reduce\)[\s\S]*\.bn-pill/.test(css));

console.log(`tab-bar: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
