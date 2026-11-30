// Guard: tagPushUrl (2026-11-30 push attribution fix)
// - the daily push deep link gains utm_source/medium/campaign
// - a bare '/' default is tagged with a '?' separator
// - existing query strings get '&', never a second '?'
// - an already-tagged URL passes through untouched (no double-tagging)
// - null/undefined fall back to the tagged root URL
// - a one-off campaign label is honoured (Push Center one-offs)
import { tagPushUrl } from '../api/_lib/push-url.js';

let passed = 0, failed = 0;
const failures = [];
function check(name, cond) { if (cond) passed++; else { failed++; failures.push(name); } }

check('daily deep link tagged',
  tagPushUrl('/?happening=1', 'daily') === '/?happening=1&utm_source=push&utm_medium=push&utm_campaign=daily');
check('bare root tagged with ? separator',
  tagPushUrl('/', 'daily') === '/?utm_source=push&utm_medium=push&utm_campaign=daily');
check('empty url falls back to tagged root',
  tagPushUrl('', 'daily') === '/?utm_source=push&utm_medium=push&utm_campaign=daily');
check('null url falls back to tagged root',
  tagPushUrl(null, 'daily') === '/?utm_source=push&utm_medium=push&utm_campaign=daily');
check('undefined url falls back to tagged root',
  tagPushUrl(undefined, 'daily') === '/?utm_source=push&utm_medium=push&utm_campaign=daily');
check('already-tagged URL untouched',
  tagPushUrl('/?happening=1&utm_source=push&utm_medium=push&utm_campaign=daily', 'daily') === '/?happening=1&utm_source=push&utm_medium=push&utm_campaign=daily');
check('URL tagged by another source untouched',
  tagPushUrl('/?utm_source=chatgpt.com', 'daily') === '/?utm_source=chatgpt.com');
check('one-off campaign label honoured',
  tagPushUrl('/', 'campaign') === '/?utm_source=push&utm_medium=push&utm_campaign=campaign');
check('default campaign label is daily',
  tagPushUrl('/') === '/?utm_source=push&utm_medium=push&utm_campaign=daily');
check('happening param survives for the deep-link handler',
  tagPushUrl('/?happening=1', 'daily').includes('happening=1'));

console.log(`push-url-tagging: ${passed} passed, ${failed} failed`);
if (failures.length) { console.log('FAILURES:\n - ' + failures.join('\n - ')); process.exitCode = 1; }
