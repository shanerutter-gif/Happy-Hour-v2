// Map functional upgrades (Phase 7, 2026-12-08): deal-flag pins + live
// cluster badges, a viewport-synced bottom sheet with an "N on now" header,
// Beer / Wine / Cocktails / Food chips on the existing type filter, and a
// recenter control that respects the tab bar + Concierge bubble.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let passed = 0, failed = 0;
function check(name, ok) { if (ok) passed++; else { failed++; console.error('FAIL:', name); } }

const html = readFileSync('index.html', 'utf8');
const app = readFileSync('js/app.js', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const css = ov.slice(ov.indexOf('MAP — Phase 7 (2026-12-08)'), ov.indexOf('REFERRAL PROGRAM — Phase 8') > 0 ? ov.indexOf('REFERRAL PROGRAM — Phase 8') : undefined).replace(/\/\*[\s\S]*?\*\//g, '');

// ── Pins + clusters ──
check('pins carry the lead deal (cardDealText) with live/soon status', /function _mapFlagHTML\(v, st\)[\s\S]*?cardDealText\(v\)/.test(app) && /map-pin--\$\{kind\}/.test(app));
check('flags only at street zoom', /const MAP_STREET_ZOOM = 15;/.test(app) && /#map\.map--street \.map-flag \{ display: flex; \}/.test(css) && /\.map-flag \{[^}]*display: none;/.test(css));
check('zoom class kept in sync', /map\.on\('zoomend', _mapZoomClass\);/.test(app));
check('cluster icon: count + live badge', /iconCreateFunction: _mapClusterIcon/.test(app) && /map-cluster-live" aria-label="\$\{live\} on now"/.test(app));
check('live pins sit on top', /zIndexOffset: kind === 'live' \? 1000/.test(app));

// ── Sheet ──
check('sheet markup: header with N on now + list', html.includes('id="mapSheet"') && html.includes('id="msCount"') && html.includes('id="msList"'));
check('count computed from deal windows (cardStatus → hhActive)', /const live = rows\.filter\(r => r\.st && r\.st\.kind === 'live'\)\.length;/.test(app) && /countEl\.textContent = `\$\{live\} on now`/.test(app));
check('list synced to the viewport', /map\.on\('moveend', _msSchedule\);/.test(app) && /b\.contains\(\[v\.lat, v\.lng\]\)/.test(app));
check('cards show deal + "until <time>"', /until \$\{_fmtHHClock\(st\.end % 1440\)\}/.test(app) && /cardDealText\(v\)/.test(app));
check('sheet slides on transform (clip box), not height', /\.ms-panel \{[^}]*transform: translate3d\(0, calc\(100% - var\(--ms-peek\)\), 0\)/.test(css) && /#mapView \.map-sheet \{[^}]*overflow: hidden/.test(css));

// Run the sort on fake rows: live by end time, then soon by start, then nearest.
{
  const src = app.slice(app.indexOf('function _msSorted('), app.indexOf('function _msWhen('));
  const ctx = {
    state: { map: { getCenter: () => ({ lat: 0, lng: 0 }) } },
    haversine: (a, b, c, d) => Math.hypot(c - a, d - b),
    cardStatus: v => v.st,
    list: [
      { id: 'far', lat: 5, lng: 0, st: null },
      { id: 'soon2', lat: 1, lng: 0, st: { kind: 'soon', start: 1080 } },
      { id: 'live-late', lat: 1, lng: 0, st: { kind: 'live', end: 1140 } },
      { id: 'near', lat: 1, lng: 0, st: null },
      { id: 'soon1', lat: 1, lng: 0, st: { kind: 'soon', start: 1020 } },
      { id: 'live-early', lat: 1, lng: 0, st: { kind: 'live', end: 1050 } },
    ],
  };
  vm.runInNewContext(src + '\nvar out = _msSorted(list).map(r => r.v.id);', ctx);
  check('sorted: live by end time, then soon by start, then nearest',
    ctx.out.join() === 'live-early,live-late,soon1,soon2,near,far');
}

// ── Category chips on the existing type filter ──
check('four chips', ['beer', 'wine', 'cocktails', 'food'].every(k => html.includes(`data-cat="${k}"`)));
check('chips set state.filters.type and re-run the filters', /state\.filters\.type = \(state\.filters\.type === c\.label\) \? null : c\.label;/.test(app) && /applyFilters\(\); updateChips\(\); updateDot\(\); updateClearBtn\(\);/.test(app));
check('type filter knows the categories (deal lines + cuisine)', /const cat = MAP_CATEGORIES\[t\];/.test(app) && /cat\.re\.test\(\[v\.cuisine, \.\.\.\(v\.deals \|\| \[\]\)\]\.join\(' '\)\)/.test(app));
check('chip state follows every filter path', /_mapCatsSync\(\);/.test(app.slice(app.indexOf('function syncFilterControls'))));
{
  const m = app.match(/const MAP_CATEGORIES = \{[\s\S]*?\n\};/);
  const C = vm.runInNewContext('(' + m[0].replace('const MAP_CATEGORIES = ', '').replace(/;$/, '') + ')');
  check('Beer matches beer deals only', C.beer.re.test('$2 off draft beers') && !C.beer.re.test('$8 house wine'));
  check('Wine matches wine deals', C.wine.re.test('$8 house wine') && C.wine.re.test('half-off bottles of prosecco'));
  check('Cocktails matches cocktails/wells', C.cocktails.re.test('$6 margs') && C.cocktails.re.test('$5 wells'));
  check('Food matches food deals', C.food.re.test('half-off apps') && C.food.re.test('$3 tacos') && !C.food.re.test('$5 pints'));
}

// ── Recenter control ──
check('recenter keeps .map-locate-fab (Concierge stacks above it)', /class="map-locate-fab map-recenter"[^>]*onclick="mapRecenter\(this\)"/.test(html));
check('recenter: user location, else ask, else city', /function mapRecenter\(btn\)[\s\S]*?state\.userLat != null[\s\S]*?mapLocateMe\(btn, \(\) => state\.map\.flyTo\(getCityCenter/.test(app));
check('sits above the sheet peek (which sits above the tab bar)', /#mapView \.map-recenter \{[^}]*bottom: calc\(var\(--ms-bottom\) \+ var\(--ms-peek\) \+ var\(--space-3\)\)/.test(css) && /clear = Math\.max\(12, Math\.round\(mr\.bottom - nr\.top \+ 8\)\)/.test(app));
check('re-runs the Concierge placement after layout', /if \(typeof _ccSync === 'function'\) _ccSync\(\);/.test(app.slice(app.indexOf('function _msLayout'))));
check('desktop: stacked above the Concierge bubble', /#mapView \.map-recenter \{ right: calc\(var\(--space-6\) \+ 6px\); bottom: calc\(var\(--space-6\) \+ 56px \+ var\(--space-3\)\); \}/.test(css));

// ── Glass + tokens ──
check('no hard-coded colours or radii', !/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(css)
  && [...css.matchAll(/border(?:-[a-z]+)*-radius\s*:\s*([^;]+);/g)].every(m => /^(0|var\(--r-[a-z]+\))$/.test(m[1].trim())));
const blurred = [...css.matchAll(/([^{}]+)\{[^}]*backdrop-filter:\s*var\(--glass-blur\)/g)].map(m => m[1].trim());
check('blur only on sheet, chips (4) and recenter — never pins/cards', blurred.length === 3 && blurred.every(s => /ms-panel|map-cat|map-recenter/.test(s)));

console.log(`map-phase7: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
