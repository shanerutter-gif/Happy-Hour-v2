// Guards the venue-sheet hero when stored photos are dead (2026-12-10, found
// verifying #361 on Far Corner: its 3 stored URLs 301 to an HTML page, so the
// sheet showed a 3-slide carousel of identical placeholders with dots).
// A photo that fails for good drops its slide + dot; with none left the hero
// becomes the single designed no-photo hero.
// Run: node tests/hero-photo-fail.test.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };
const app = readFileSync('js/app.js', 'utf8');
const fn = name => { const i = app.indexOf(`function ${name}(`); return i < 0 ? '' : app.slice(i, app.indexOf('\n}\n', i) + 2); };

check('carousel slides fail through _heroImgFailed (after the raw-URL retry)', /onerror="\$\{IMG_FALLBACK\}_heroImgFailed\(this\)"><\/div>`\)\.join\(''\)\}/.test(app));
check('single hero photo fails through _heroImgFailed too', /onload="_heroImgLoaded\(this,true\)" onerror="\$\{IMG_FALLBACK\}_heroImgFailed\(this\)">/.test(app));

// Behaviour: run the real function on a minimal fake DOM.
function mk(nSlides) {
  const mkEl = (cls) => { const e = { classList: new Set(cls.split(' ').filter(Boolean)), children: [], parentElement: null, attrs: { onclick: '1' }, removed: false,
    remove() { this.removed = true; if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(x => x !== this); } }; 
    e.classList.add = e.classList.add.bind(e.classList); return e; };
  const wrap = mkEl('modal-hero-wrap modal-hero-carousel'); const track = mkEl('modal-hero-track'); const dotsEl = mkEl('modal-hero-dots');
  const dots = []; const imgs = [];
  for (let i = 0; i < nSlides; i++) { const s = mkEl('modal-hero-slide'); s.parentElement = track; track.children.push(s); const img = mkEl(''); img._slide = s; imgs.push(img); const d = mkEl('modal-hero-dot'); d.parentElement = dotsEl; dotsEl.children.push(d); dots.push(d); }
  wrap.classList.contains = wrap.classList.has.bind(wrap.classList);
  const wrapApi = Object.assign(wrap, {
    classList: Object.assign(wrap.classList, { contains: (c) => wrap.classList.has(c), remove: (c) => wrap.classList.delete(c) }),
    querySelectorAll: (sel) => sel === '.modal-hero-dot' ? dotsEl.children.slice() : [],
    querySelector: (sel) => sel === '.modal-hero-dots' && !dotsEl.removed ? dotsEl : null,
    removeAttribute: (a) => { delete wrap.attrs[a]; },
  });
  Object.assign(track, { querySelectorAll: () => track.children.slice() });
  for (const img of imgs) img.closest = (sel) => sel === '.modal-hero-wrap' ? wrapApi : sel === '.modal-hero-slide' ? img._slide : null;
  return { wrap: wrapApi, track, dotsEl, imgs };
}
const ctx = { _syncModalDots: () => {} };
vm.createContext(ctx); vm.runInContext(fn('_heroImgFailed'), ctx);

let t = mk(3);
t.imgs.forEach(i => ctx._heroImgFailed(i));
check('all 3 photos dead → no slides, no dots, no carousel, no lightbox tap', t.track.removed && t.dotsEl.removed && !t.wrap.classList.has('modal-hero-carousel') && t.wrap.classList.has('modal-hero-wrap--nophoto') && !('onclick' in t.wrap.attrs));
t = mk(3);
ctx._heroImgFailed(t.imgs[1]);
check('1 of 3 dead → its slide + dot removed, 2 remain, still a carousel', t.track.children.length === 2 && t.dotsEl.children.length === 2 && !t.dotsEl.removed && t.wrap.classList.has('modal-hero-carousel'));
t = mk(2);
ctx._heroImgFailed(t.imgs[0]);
check('2 → 1 left → dots removed (nothing to page through)', t.track.children.length === 1 && t.dotsEl.removed && t.wrap.classList.has('modal-hero-carousel'));

console.log(`hero-photo-fail: ${passed} passed, ${failed} failed`);
if (failed) { failures.forEach(f => console.log('  FAIL ' + f)); process.exit(1); }
