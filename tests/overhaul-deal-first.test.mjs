// Guard: deal-first venue cards (design overhaul item 1, 2026-12-08).
// The card headline is shortened from deals[] as stored; venues whose deals
// say "no happy hour" or are only menu notes get NO deal headline (never an
// invented one), and status chips come only from hhActive / the next window
// today / an events row today.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(ROOT, 'js/app.js'), 'utf8');
let passed = 0, failed = 0; const failures = [];
function check(n, c) { if (c) passed++; else { failed++; failures.push(n); } }

const start = app.indexOf('const _DEAL_PRICE_RE');
const end = app.indexOf('// Earliest happy-hour start still ahead TODAY');
check('deal helpers present', start > 0 && end > start);
const ctx = {}; vm.createContext(ctx);
vm.runInContext(app.slice(start, end) + '\nthis.cardDealText = cardDealText;', ctx);
const d = (deals) => ctx.cardDealText({ deals });

check('plain price line', d(['$6 draft beer']) === '$6 draft beer');
check('strips HH prefix', d(['Happy Hour Mon-Fri 3-6pm: $5 Sapporo, $6 sake shots']) === '$5 Sapporo, $6 sake shots');
check('strips day/time text', d(['Happy hour Mon-Thu 3pm-5pm', '50% off drinks Mon-Thu 3-5pm']) === '50% off drinks');
check('strips parentheticals', !/\(/.test(d(['$5 wells (bar only)'])));
check('"no happy hour" venue gets no deal', d(['Cocktail bar — no happy hour', '$15-$20 craft cocktails']) === '');
check('menu notes get no deal', d(['Hand stretched pies', 'Rotating craft beer list']) === '');
check('window-only HH line -> "Happy hour"', d(['Happy Hour daily 3-6pm (dine-in only)']) === 'Happy hour');
check('cover charge is not a deal', d(['$20 cover Fri-Sat']) === '');
check('no stray space before comma / leading HH phrase', d(['Happy hour Mon-Fri 4pm-6pm, 2-for-1 on all regular-priced drinks']) === '2-for-1 on all regular-priced drinks');
check('long lines truncated', d(['$5 ' + 'x '.repeat(80)]).length <= 64);

check('standard card leads with status + headline', /cardStatusChipsHTML\(v\)\}\s*\$\{cardHeadlineHTML\(v, 'card-std-headline'\)\}\s*<div class="card-std-name/.test(app));
check('live chip is ticker-driven', app.includes(".st-chip--live[data-vid]"));
check('no fabricated counts in chips', !/cardStatusChipsHTML[\s\S]{0,1500}goingCounts/.test(app.slice(app.indexOf('function cardStatusChipsHTML'), app.indexOf('function cardStatusChipsHTML') + 1500)));

console.log(`overhaul-deal-first: ${passed} passed, ${failed} failed`);
if (failed) { failures.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
