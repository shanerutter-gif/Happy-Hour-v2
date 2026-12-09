// Guards the swipe-to-dismiss sheet drag (2026-12-08 fix for the venue sheet
// on iOS: a white gap opened above the hero photo and text double-rendered
// mid-pull). Root causes: (1) a gesture could end up with TWO movers — iOS
// committed to native scrolling (first move not cancelled) while our
// transform also moved the sheet; (2) `.sheet` allowed iOS's rubber-band
// bounce, which pulled the content (hero included) down inside the sheet.
// Runs the real attachSwipeDismiss against a fake sheet with the iOS
// sequences Chromium can't emulate.
// Run: node tests/sheet-drag.test.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { appCss } from './_app-css.mjs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const app = readFileSync('js/app.js', 'utf8');
const i = app.indexOf('function attachSwipeDismiss(sheet, overlayId) {');
const src = app.slice(i, app.indexOf('\n}\n', i) + 3);

function makeSheet(scrollTop = 0) {
  const listeners = {};
  const classes = new Set();
  return {
    scrollTop, style: {}, listeners,
    classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) },
    addEventListener(t, fn) { (listeners[t] = listeners[t] || new Set()).add(fn); },
    removeEventListener(t, fn) { listeners[t] && listeners[t].delete(fn); },
    fire(t, ev) { [...(listeners[t] || [])].forEach(fn => fn(ev)); },
  };
}
const ev = (y, cancelable = true) => {
  const e = { touches: y == null ? [] : [{ clientY: y }], cancelable, defaultPrevented: false, target: { closest: () => null } };
  e.preventDefault = () => { if (e.cancelable) e.defaultPrevented = true; };
  return e;
};
const ty = s => { const m = /,\s*(-?[\d.]+)px/.exec(s.style.transform || ''); return m ? +m[1] : 0; };

function run(sheet, steps) {
  const closed = [];
  const ctx = { closeOverlay: id => closed.push(id), dismissOverlay: o => closed.push(o), setTimeout: fn => fn() };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  ctx.attachSwipeDismiss(sheet, 'modalOverlay');
  const log = [];
  for (const [type, y, cancelable] of steps) {
    const e = ev(y, cancelable);
    sheet.fire(type, e);
    if (type === 'touchmove') log.push({ y, prevented: e.defaultPrevented, ty: ty(sheet) });
  }
  return { log, closed };
}

// 1. Clean pull from the top: we own it, every move cancelled, sheet follows.
{
  const s = makeSheet(0);
  const { log } = run(s, [['touchstart', 100], ['touchmove', 110], ['touchmove', 140], ['touchmove', 180], ['touchend']]);
  check('clean pull: sheet follows the finger', log.map(l => l.ty).join() === '10,40,80');
  check('clean pull: every move cancelled (browser never scrolls underneath)', log.every(l => l.prevented));
  check('short pull snaps back on release', ty(s) === 0);
}
// 2. iOS jitter: first move UP → native owns the gesture; a later pull down must NOT move the sheet.
{
  const s = makeSheet(0);
  const { log } = run(s, [['touchstart', 300], ['touchmove', 297], ['touchmove', 320], ['touchmove', 360], ['touchend']]);
  check('jitter-then-pull: sheet never moves (no two movers)', log.every(l => l.ty === 0));
  check('jitter-then-pull: the listener stays armed at the top, so the next pull works', !!(s.listeners.touchmove && s.listeners.touchmove.size));
}
// 3. First move not cancelable (browser already scrolling) → stand down.
{
  const s = makeSheet(0);
  const { log } = run(s, [['touchstart', 100], ['touchmove', 120, false], ['touchmove', 160], ['touchend']]);
  check('uncancelable first move: sheet never moves', log.every(l => l.ty === 0));
}
// 4. Gesture starting below the top (scrollTop > 0) never drags.
{
  const s = makeSheet(3);
  const { log } = run(s, [['touchstart', 100], ['touchmove', 140], ['touchmove', 200], ['touchend']]);
  check('content scrolled a few px: no sheet drag', log.every(l => l.ty === 0));
}
// 5. Once we own it, moving back up never hands the gesture to the browser.
{
  const s = makeSheet(0);
  const { log } = run(s, [['touchstart', 100], ['touchmove', 150], ['touchmove', 90], ['touchmove', 130], ['touchend']]);
  check('owned drag: upward moves stay cancelled and clamp at 0', log.every(l => l.prevented) && log.map(l => l.ty).join() === '50,0,30');
}
// 6. Long pull dismisses.
{
  const s = makeSheet(0);
  const { closed } = run(s, [['touchstart', 100], ['touchmove', 160], ['touchmove', 240], ['touchend']]);
  check('long pull dismisses', closed.length === 1);
}
// 7. Dragging class for the composited layer, removed on release.
{
  const s = makeSheet(0);
  run(s, [['touchstart', 100], ['touchmove', 130]]);
  const on = s.classList.contains('sheet--dragging');
  s.fire('touchend', ev(null));
  check('sheet--dragging only during the drag', on && !s.classList.contains('sheet--dragging'));
}

// 8. REGRESSION GUARD (2026-12-08): iOS decides at touch-down whether
// touchmoves are cancelable, from the listeners that exist THEN. The
// non-passive move listener must be registered before the finger lands.
{
  const s = makeSheet(0);
  run(s, []);
  check('non-passive touchmove listener armed BEFORE any touch (sheet at top)', !!(s.listeners.touchmove && s.listeners.touchmove.size));
  s.scrollTop = 200; s.fire('scroll', {});
  check('disarmed while the content is scrolled (scrolling keeps the fast path)', !(s.listeners.touchmove && s.listeners.touchmove.size));
  s.scrollTop = 0; s.fire('scroll', {});
  check('re-armed when scrolled back to the top', !!(s.listeners.touchmove && s.listeners.touchmove.size));
}
// 9. Reliable: five pulls in a row on the same sheet all drag (any grab point).
{
  const s = makeSheet(0);
  const steps = [];
  for (const y0 of [120, 260, 400, 560, 700]) steps.push(['touchstart', y0], ['touchmove', y0 + 20], ['touchmove', y0 + 60], ['touchend']);
  const { log } = run(s, steps);
  const peaks = []; for (let k = 1; k < log.length; k += 2) peaks.push(log[k].ty);
  check('repeated pulls from different grab points all drag', peaks.length === 5 && peaks.every(v => v === 60));
}
// 10. Scrolled content → handoff: no drag mid-content; at the top again → drag works.
{
  const s = makeSheet(0);
  run(s, []);
  s.scrollTop = 300; s.fire('scroll', {});
  s.fire('touchstart', ev(400)); s.fire('touchmove', ev(450)); s.fire('touchend', ev(null));
  const midTy = ty(s);
  s.scrollTop = 0; s.fire('scroll', {});
  const e1 = ev(500); s.fire('touchstart', ev(450)); s.fire('touchmove', e1);
  check('scrolled: no sheet drag; back at the top: the next pull drags', midTy === 0 && ty(s) === 50 && e1.defaultPrevented);
}

// CSS: sheets can't rubber-band (the white gap above the hero).
const css = appCss().replace(/\/\*[\s\S]*?\*\//g, '');
check('.sheet has overscroll-behavior-y: none', /\.sheet\s*\{\s*overscroll-behavior-y:\s*none;\s*\}/.test(css));
check('the none rule comes after the older `contain` rule', css.lastIndexOf('overscroll-behavior-y: none') > css.lastIndexOf('.sheet { will-change: auto; overscroll-behavior: contain; }'));

console.log(`sheet-drag: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
