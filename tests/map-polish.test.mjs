// Map polish (Phase 7b, 2026-12-08): Liquid Glass popup, label collision
// handling, floating controls docked on the sheet, and a three-snap sheet that
// follows the finger. Nothing functional removed (chips, clusters, "N on now",
// the viewport sheet, recenter and the Concierge bubble all stay).
// Run: node tests/map-polish.test.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const app = readFileSync('js/app.js', 'utf8');
const html = readFileSync('index.html', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const css = ov.slice(ov.lastIndexOf('/*', ov.indexOf('MAP POLISH — Phase 7b')), ov.lastIndexOf('/*', ov.indexOf('REFERRAL PROGRAM — Phase 8'))).replace(/\/\*[\s\S]*?\*\//g, '');
const fn = (name, end = '\n}\n') => { const i = app.indexOf(name); return i < 0 ? '' : app.slice(i, app.indexOf(end, i) + end.length); };

// ── Nothing removed ──
check('chips, sheet, count, recenter and Concierge still present', ['data-cat="beer"', 'id="mapSheet"', 'id="msCount"', 'map-recenter', 'id="ccBubble"'].every(s => html.includes(s)));
check('cluster live badges + viewport sync still wired', app.includes('iconCreateFunction: _mapClusterIcon') && app.includes("map.on('moveend', _msSchedule);"));

// ── 1. Popup ──
const pop = fn('function popupHTML(v) {');
check('popup keeps name, neighborhood + hours, HH window, deal', pop.includes('mp-name') && pop.includes('getTodayHours(v)') && pop.includes('_mpWindow(v, st)') && pop.includes('mp-deal'));
check('popup keeps Details / Directions / Share', /openModal\(/.test(pop) && /getDirections\(/.test(pop) && /shareItem\(/.test(pop) && />Details</.test(pop) && />Directions</.test(pop) && />Share</.test(pop));
check('venue name passed via data-* (no quote breakage in inline JS)', pop.includes('data-name="${esc(v.name)}"') && pop.includes('this.dataset.name'));
check('popup styled with glass tokens (one surface → blur allowed)', /\.mp-popup \.leaflet-popup-content-wrapper \{[^}]*var\(--glass-fill-strong\)[^}]*backdrop-filter: var\(--glass-blur\)/.test(css));

// ── 2. Declutter ──
check('labels cut at a word boundary', /const sp = cut\.lastIndexOf\(' '\);/.test(app) && /sp > 0 \? cut\.slice\(0, sp\)/.test(app));
{
  const ctx = {}; vm.createContext(ctx);
  vm.runInContext(app.slice(app.indexOf('const MAP_FLAG_MAX'), app.indexOf('// Label collision handling')), ctx);
  const L = s => vm.runInContext(`_mapFlagLabel(${JSON.stringify(s)})`, ctx);
  const cases = ['Half off traditional wings', '$9 house margaritas, $8 sangria', '$2 Off Drafts & Well drinks all day', '$5 beers'];
  check('cut labels never end mid-word', cases.every(t => { const l = L(t); if (!l.endsWith('…')) return l === t; const b = l.slice(0, -1); return t.startsWith(b) && !/\w/.test(t.charAt(b.length)); }));
  check('short labels unchanged', L('$5 beers') === '$5 beers');
}
const dec = fn('function _mapDeclutter() {');
check('collision: priority order live → soon → nearest centre', /a\.k - b\.k \|\| a\.d - b\.d/.test(dec));
check('collision: hidden if overlapping a placed label, the popup, chips, controls, sheet or a cluster', dec.includes(".leaflet-popup") && dec.includes('.map-cat, .map-recenter, #mapSheet .ms-panel') && dec.includes("'ccBubble'") && dec.includes('.map-cluster') && dec.includes('map-flag--hidden'));
check('collision re-runs on zoom/move/popup + cluster animation', app.includes("map.on('zoomend moveend popupopen popupclose', _mapDeclutterSoon);") && app.includes("on('animationend spiderfied unspiderfied', _mapDeclutterSoon)"));
check('no CSS mid-word ellipsis on flags', /\.map-flag-deal \{ overflow: visible; text-overflow: clip; \}/.test(css));
check('popup pans clear of chips (top) and the sheet (bottom)', app.includes("Object.defineProperty(popup.options, 'autoPanPaddingTopLeft'") && app.includes("Object.defineProperty(popup.options, 'autoPanPaddingBottomRight'"));
check('sheet tucks to its header while a popup is open', /function _msTuckForPopup\(open, popup\)/.test(app) && app.includes('_msTuckForPopup(open, e.popup);'));

// ── 3. Controls ──
const place = fn('function _msPlaceControls(anim, dur) {');
check('controls ride on the sheet (transform follows the sheet top)', place.includes('const lift = _ms.y - _ms.snaps.peek;') && place.includes('fab.style.transform = `translate3d(0, ${Math.round(lift)}px, 0)`'));
check('Concierge bubble docked beside recenter, same baseline', place.includes("bubble.style.right = Math.round(window.innerWidth - (mr.left + fab.offsetLeft) + 12) + 'px'"));
check('controls fade when there is no room under the chips', place.includes('const hide = ctlTop < chipsBottom + 8;') && /map-ctl--hidden \{ opacity: 0 !important; pointer-events: none !important; \}/.test(css.replace(/\s+/g, ' ')) || /map-ctl--hidden[\s\S]*?opacity: 0 !important/.test(css));
check('_ccSync docks the bubble on the map instead of stacking it', /_msPlaceControls\(false\)/.test(fn('function _ccSync() {')));

// ── 4. Sheet gestures ──
check('three snaps: full / half / peek', /_ms\.snaps = \{ full: 0, half, peek \};/.test(app));
const wire = fn('function _msWireDrag() {');
check('1:1 drag on transform (no threshold jump)', wire.includes('let ny = g.py0 + (y - g.y0);') && !/g\.y0 = y;/.test(wire));
check('momentum: flick → next snap in the direction of travel', wire.includes('Math.abs(v) > 0.45') && wire.includes('v * 160'));
check('list scrolls only when full; pull-down at the top drags the sheet', wire.includes("const listOwns = g.fromList && _ms.snap === 'full';") && wire.includes('list.scrollTop <= 0 && dy > 0'));
check('touchmove non-passive so the drag can claim the gesture', wire.includes("addEventListener('touchmove'") && wire.includes('{ passive: false }'));
check('CSS: list overflow hidden until full', /#mapView \.ms-list \{ overflow-y: hidden; \}/.test(css) && /#mapView \.map-sheet--full \.ms-list \{ overflow-y: auto; touch-action: pan-y; \}/.test(css));
check('CSS: panel transition only for snaps (none while dragging)', /\.ms-panel\.ms-panel--anim \{ transition: transform var\(--ms-dur/.test(css) && /touch-action: none/.test(css));
check('sheet lives outside the Leaflet container (gestures never reach the map)', html.indexOf('id="mapSheet"') > html.indexOf('<div id="map"></div>') && !/<div id="map">[\s\S]*id="mapSheet"[\s\S]*<\/div>\s*<!-- Map category/.test(html));
check('reduced motion respected', /prefers-reduced-motion: reduce[\s\S]*ms-panel--anim \{ transition: none; \}/.test(css));

console.log(`map-polish: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
