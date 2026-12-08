// Guards the removal of the automatic post-signup referral popup (2026-12-08).
// The manual code-entry modal (openReferralCodeEntry) must stay byte-for-byte.
// Run: node tests/referral-popup-removed.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFileSync(join(ROOT, p), 'utf8');
let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const app = read('js/app.js');
const jsNames = readdirSync(join(ROOT, 'js')).filter(f => f.endsWith('.js'));
const all = jsNames.map(f => read('js/' + f)).join('\n');

check('no maybeShowPostSignupReferralModal anywhere in js/', !all.includes('maybeShowPostSignupReferralModal'));
check('no timer opens a referral prompt', !/setTimeout\([^;]*(open|show)\w*Referral/i.test(all));
check('nothing opens the code-entry modal as a first-time prompt', !/openReferralCodeEntry\(\s*\{\s*firstTime:\s*true/.test(all));
check('nothing queues a referral prompt behind the welcome tour', !/spotdAfterWelcome\([^)]*[Rr]eferral/.test(all));

// openReferralCodeEntry is unchanged — hash of the function as it was on main
// (3508bdb) when the automatic popup was removed.
const i = app.indexOf('function openReferralCodeEntry(opts) {');
const j = app.indexOf('function closeReferralCodeEntry', i);
const hash = i < 0 || j < 0 ? '' : createHash('sha256').update(app.slice(i, j)).digest('hex');
check('openReferralCodeEntry still exists', i >= 0);
check('manual code-entry modal is byte-identical', hash === '07ea9e0c960a5f06e41059b6c9f9a77e894040778649aeda667186cbbfec6176');
check('close/submit handlers still exist', app.includes('function closeReferralCodeEntry()') && app.includes('async function submitReferralCodeEntry()'));
check('the manual modal is still reachable by a tap on the profile', /onclick="[^"]*openReferralCodeEntry\(\)"/.test(app));

console.log(`referral-popup-removed: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
