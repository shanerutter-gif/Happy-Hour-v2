// Design-system pass (2026-12-08): style.css is a manifest; the styles live in
// css/tokens.css + css/app/NN-area.css. Guards the structure, the token set,
// the manifest↔index.html sync, and that the deleted dead styles stay deleted.
import { readFileSync, existsSync } from 'node:fs';
import { appCssFiles, appCss } from './_app-css.mjs';

let passed = 0, failed = 0;
function check(name, ok) { if (ok) passed++; else { failed++; console.error('FAIL:', name); } }

const manifest = readFileSync('css/style.css', 'utf8');
const html = readFileSync('index.html', 'utf8');
const files = appCssFiles();
const tokens = readFileSync('css/tokens.css', 'utf8');
const css = appCss();

check('manifest lists tokens first', files[0] === 'css/tokens.css');
check('manifest lists the app parts', files.length >= 10 && files.slice(1).every(f => /^css\/app\/\d\d-[a-z-]+\.css$/.test(f)));
check('parts are in numeric order', files.slice(1).every((f, i, a) => i === 0 || f > a[i - 1]));
check('every manifest file exists', files.every(f => existsSync(f)));
check('manifest holds only imports + comments',
  manifest.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@import url\("[^"]+"\);/g, '').trim() === '');

const linked = [...html.matchAll(/<link rel="stylesheet" href="(css\/(?:tokens|app\/[^"?]+)\.css)\?v=(\w+)"/g)];
check('index.html links the same files in the same order', JSON.stringify(linked.map(m => m[1])) === JSON.stringify(files));
check('index.html no longer links the manifest', !/href="css\/style\.css/.test(html));
const mv = [...manifest.matchAll(/\?v=(\w+)"/g)].map(m => m[1]);
check('one cache version across manifest + index.html', new Set([...mv, ...linked.map(m => m[2])]).size === 1);

// Tokens
const has = (name, val) => new RegExp(name + '\\s*:\\s*' + val.replace(/[.()]/g, '\\$&') + '\\s*[;}]').test(tokens);
check('radius 10', has('--r-sm', '10px'));
check('radius 14', has('--r-md', '14px'));
check('radius 20', has('--r-lg', '20px') && has('--r-card', '20px'));
check('radius pill', has('--r-pill', '999px'));
check('motion fast 150ms', has('--motion-fast', '150ms'));
check('motion 220ms', has('--motion', '220ms'));
check('motion slow 320ms', has('--motion-slow', '320ms'));
check('spacing scale', ['4', '8', '12', '16', '20', '24', '32', '40'].every((v, i) => has('--space-' + (i + 1), v + 'px')));
check('colours live in tokens', has('--coral', '#FF6B4A') && /--bg:#F7F1EA/.test(tokens) && /--bg:#0E0B09/.test(tokens));
check('sheet motion tokens in tokens.css', /--dur-sheet:\s*420ms/.test(tokens) && /--ease-out:/.test(tokens));

// No token-only :root / [data-theme] blocks left in the area files
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '');
const parts = files.slice(1).map(f => strip(readFileSync(f, 'utf8'))).join('\n');
const tokenBlock = /(^|\})\s*((?::root|\[data-theme="(?:light|dark)"\])\s*,?\s*)+\{([^{}]*)\}/g;
const strays = [...parts.matchAll(tokenBlock)].filter(m => m[3].split(';').map(d => d.trim()).filter(Boolean).every(d => d.startsWith('--')));
check('no token blocks outside tokens.css', strays.length === 0);

// Dead styles stay deleted
const DEAD = ['\\.skel-(hero|compact|std)', '\\.filter-panel', '\\.fp-[a-z]', '\\.filter-select', '\\.checkin-sheet', '\\.checkin-foot',
  '\\.checkin-celebrate', '\\.tag-friend-chip', '\\.card-compact', '\\.sf-compact', '\\.cp-type-tab', '\\.cp-venue-row', '\\.cp-options-row',
  '\\.cp-tagsheet', '\\.sf-nudge', '\\.btf-feed', '\\.photo-submit-btn'];
for (const d of DEAD) {
  const live = strip(css).replace(/:not\([^()]*\)/g, '');
  check('dead style removed: ' + d, !new RegExp(d + '(?![\\w-])|' + d + '[\\w-]*').test(live));
}
check('generic .skel rule kept', /\.skel:not\(\.skel-hero\)/.test(css));
check('live overhaul rules still present', /\.fsheet/.test(css) && /\.ck-friend/.test(css) && /\.mh-/.test(css));

console.log(`design-system: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
