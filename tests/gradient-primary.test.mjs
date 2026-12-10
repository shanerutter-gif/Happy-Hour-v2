// Guards the primary-gradient sweep (2026-12-09).
// Shane flagged flat-coral buttons sitting next to gradient ones (profile
// "Invite friends" flat vs the referral "Share" gradient). The sweep made
// --grad-primary (tokens.css) THE fill for primary buttons, submit buttons,
// follow buttons and selected chips/pills/tabs. A flat `background: var(--coral)`
// (or #FF6B4A) on any of those surfaces is a regression.
// Run: node tests/gradient-primary.test.mjs
import { readFileSync } from 'node:fs';
import { appCss } from './_app-css.mjs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const tokens = readFileSync('css/tokens.css', 'utf8');
const css = (tokens + '\n' + appCss()).replace(/\/\*[\s\S]*?\*\//g, '');
const html = readFileSync('index.html', 'utf8');
const push = readFileSync('js/push.js', 'utf8');

const rule = sel => {
  const out = [];
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (m[1].split(',').map(s => s.trim()).includes(sel)) out.push(m[2]);
  }
  return out.join(';');
};
const GRAD = /background:\s*var\(--grad-primary\)/;

check('token --grad-primary is the canonical coral→amber gradient',
  /--grad-primary:\s*linear-gradient\(135deg,\s*var\(--coral\),\s*var\(--amber\)\)/.test(tokens));

// The surfaces Shane screenshotted + the rest of the swept primaries.
for (const sel of [
  '.pfb--primary',            // profile "Invite friends"
  '.pf2-avatar-cam',          // profile avatar camera badge (a button)
  '.map-cat--on',             // map Beer/Wine/Cocktails/Food selected chip
  '.btn-submit',              // venue sheet "Post Review" (+ auth submits)
  '.btn-primary',
  '.people-follow-btn:not(.following)',
  '.pfb.pub-follow-btn',
  '.feed-tab-btn.active',
  '.amenity-card.active',
  '.cc-chip--on',
  '.mp-btn--primary',
  '.gate-primary',
  '.popup-directions',
  '.s-act-primary',
]) {
  check(`${sel} uses var(--grad-primary)`, GRAD.test(rule(sel)));
}

check('the old coral→#FF8566 pseudo-gradient group is gone',
  !/linear-gradient\(135deg,\s*var\(--coral\) 0%,\s*#FF8566/.test(css));
check('push banner CTA uses the hex gradient inline',
  /background:linear-gradient\(135deg,#FF6B4A,#E8943A\)/.test(push));
check('suggestion chip selected state uses the gradient',
  /\.suggestion-chip--active\s*\{\s*background:\s*linear-gradient\(135deg,\s*var\(--coral\),\s*var\(--amber\)\)/.test(html));

// Deliberately left flat (indicators / signal colors / brand marks) — pin the
// decision so a future "helpful" sweep doesn't flatten the semantics.
check('map live flag stays flat coral (live=coral vs soon=amber signal)',
  /background:\s*var\(--coral\)/.test(rule('.map-flag--live')));
check('map cluster count pin stays flat coral',
  /background:\s*var\(--coral\)/.test(rule('.map-cluster')));
check('switch-on token stays solid coral (documented toggle design)',
  /--switch-on:\s*var\(--coral\)/.test(tokens));

console.log(`gradient-primary: ${passed} passed, ${failed} failed`);
if (failed) { console.error('FAILURES:', failures); process.exit(1); }
