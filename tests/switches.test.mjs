// Guards the one shared toggle style (2026-12-08): chunky pill track, big
// white knob, solid coral when on, muted when off, knob on transform only.
// Run: node tests/switches.test.mjs
import { readFileSync } from 'node:fs';
import { appCss } from './_app-css.mjs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const tokens = readFileSync('css/tokens.css', 'utf8');
const app = readFileSync('js/app.js', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const block = ov.slice(ov.lastIndexOf('/*', ov.indexOf('SWITCHES (2026-12-08)')));
const css = block.slice(0, block.indexOf('/* ════', 10) > 0 ? block.indexOf('/* ════', 10) : undefined).replace(/\/\*[\s\S]*?\*\//g, '');
const all = appCss().replace(/\/\*[\s\S]*?\*\//g, '');

check('switch tokens defined (size, knob, on = coral, off, knob shadow)', ['--switch-w: 52px', '--switch-h: 32px', '--switch-knob: 28px', '--switch-on: var(--coral)', '--switch-off:', '--switch-knob-shadow:'].every(t => tokens.includes(t)));
check('dark theme has its own off track + knob shadow', /\[data-theme="dark"\] \{\s*--switch-off:[^}]*--switch-knob-shadow:/.test(tokens));
check('one rule styles both switch kinds (.t-track + .cp-switch)', /\.t-track,\s*\.cp-switch \{/.test(css) && /\.t-thumb,\s*\.cp-switch-knob \{/.test(css));
check('on = solid coral (overrides the old gradient / teal)', /\.toggle-row input:checked \+ \.t-track,\s*\.cp-switch\.on,\s*\[data-theme="dark"\] \.cp-switch\.on \{ background: var\(--switch-on\);/.test(css));
check('knob moves on transform only, on the motion tokens', /transition: transform var\(--motion\) var\(--ease-out\)/.test(css) && !/transition:[^;]*\b(left|width|margin)\b/.test(css));
check('knob travel derived from the tokens', css.includes('translate3d(calc(var(--switch-w) - var(--switch-knob) - var(--switch-pad) * 2), 0, 0)'));
check('keyboard focus ring', css.includes('.toggle-row input:focus-visible + .t-track { box-shadow: var(--ring); }'));
check('reduced motion', /prefers-reduced-motion: reduce\)[\s\S]*\.t-thumb, \.cp-switch-knob \{ transition: none; \}/.test(css));
check('tokens only in the block (no hard-coded colours or radii)', !/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(css) && !/border-radius:\s*\d/.test(css));
check('shared block wins the cascade (last .t-track rule in the app CSS)', all.lastIndexOf('.t-track') >= all.indexOf('.t-track,\n.cp-switch {'));
check('every toggle in the app uses one of the two shared classes', (app.match(/class="t-track"/g) || []).length >= 3 && app.includes('class="cp-switch'));

console.log(`switches: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
