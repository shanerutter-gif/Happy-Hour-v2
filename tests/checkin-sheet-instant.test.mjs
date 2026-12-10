// Guards Item 6 (2026-12-10): the post-check-in sheet appears on the tap
// (optimistic: no await-the-write and no 600ms delay before presenting), a
// failed write rolls back into an inline retry inside the sheet, Post waits
// for the write, and the layout fixes (caption never clips, photo row not
// nested in the composer card, roomier sections). No new motion.
// Run: node tests/checkin-sheet-instant.test.mjs
import { readFileSync } from 'node:fs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const app = readFileSync('js/app.js', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const fn = n => { const i = app.indexOf('function ' + n); return i < 0 ? '' : app.slice(i, app.indexOf('\n}\n', i)); };
const go = fn('doGoingTonight');
const addPath = go.slice(go.indexOf('CHECK_IN_DAILY_LIMIT'));

// Instant, optimistic presentation
check('sheet opens before the write is awaited', addPath.indexOf('maybeOpenPhotoCheckin(venueId);') > -1 && addPath.indexOf('maybeOpenPhotoCheckin(venueId);') < addPath.indexOf('await _ckWrite('));
check('no 600ms (or any) timer before presenting', !/setTimeout\([^)]*maybeOpenPhotoCheckin/.test(go) && !/setTimeout\(\(\) => \{ if \(state\.goingByMe\.has\(venueId\)\) maybeOpenPhotoCheckin/.test(app));
check('no awaited addCheckIn left in doGoingTonight', !/await addCheckIn\(/.test(go));
check('maybeOpenPhotoCheckin + presentOverlay stay synchronous (no awaits)', !/await /.test(fn('maybeOpenPhotoCheckin')) && !/await /.test(fn('openPhotoCheckinPrompt')) && !/setTimeout/.test(fn('presentOverlay')));
// Background write: confirm, or roll back + retry in the sheet
const w = fn('_ckWrite');
check('write confirms in the background (row check kept)', /await addCheckIn\(/.test(w) && /_checkInRowExists\(currentUser\.id, venueId, today\)/.test(w));
check('failure rolls back and shows the in-sheet retry', /_rollbackCheckIn\(venueId, btn\);\s*_ckSetState\(venueId, 'failed'\);/.test(w));
check('retry state: message + Try again, Post blocked', /Couldn't save your check-in/.test(fn('_ckSetState')) && /_ckRetry\(/.test(fn('_ckSetState')) && /post\.disabled = true/.test(fn('_ckSetState')));
check('retry re-applies the optimistic state and writes again', /state\.goingByMe\.add\(venueId\)/.test(fn('_ckRetry')) && /_ckWrite\(venueId, null\)/.test(fn('_ckRetry')) && /CHECK_IN_DAILY_LIMIT/.test(fn('_ckRetry')));
check('Post waits for the pending write and refuses on failure', /const saved = await w\.p;/.test(fn('submitCheckin')) && /if \(!saved\)/.test(fn('submitCheckin')));
check('sheet is tagged with its venue so states land on the right sheet', /overlay\.dataset\.venue = String\(venueId\);/.test(fn('openPhotoCheckinPrompt')));
// Layout
const p = fn('openPhotoCheckinPrompt');
check('caption opens at 3 lines and is sized to its text on open', /id="photoCaptionField" maxlength="500" rows="3"/.test(p) && /_ckAutoGrow\(cap\)/.test(p));
check('photo row is its own section, not inside the composer card', /<\/div>\s*<\/div>\s*<div class="ck-photo">\s*<label class="ck-photo-pick" id="photoUploadArea">/.test(p));
check('every element kept: photo input, preview, friends, Skip, Done, close', ['id="photoFileInput"', 'id="checkinPhotoPreview"', 'id="tagFriendsGridInline"', 'id="checkinSkipLink"', 'id="checkinShareBtn"', 'id="checkinSkipBtn"'].every(s => p.includes(s)));
const start = ov.lastIndexOf('/*', ov.indexOf('POST-CHECK-IN SHEET LAYOUT (Item 6'));
const next = ov.indexOf('\n/* ════', start + 10);
const css = ov.slice(start, next > 0 ? next : undefined).replace(/\/\*[\s\S]*?\*\//g, '');
check('caption min-height fits 3 lines', /\.ck-caption \{ min-height: calc\(1\.4em \* 3 \+ 16px\)/.test(css));
check('photo row solid (not dashed)', /\.ck-photo \.ck-photo-pick \{[^}]*border: 1px solid var\(--glass-border\)/.test(css) && !/dashed/.test(css));
check('sections spaced on tokens', /\.ck-venue \{ margin: 0 0 var\(--space-5\)/.test(css) && /\.ck-label \{ margin: var\(--space-6\)/.test(css));
check('status line wraps instead of clipping', /\.ck-venue-sub \{ flex-wrap: wrap; white-space: normal;/.test(css));
check('no new motion in the block', !/@keyframes|animation\s*:|transition\s*:/.test(css));

console.log(`checkin-sheet-instant: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
