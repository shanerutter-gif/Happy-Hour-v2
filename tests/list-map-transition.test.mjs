// Guards the List → Map transition fix (2026-12-09). Cause of the lag: every
// switch ran updateMapMarkers() (popup HTML for ~680 pins + statuses + cluster
// clear/add) and buildMapSidebar() for an invisible sidebar in one long task,
// ~100ms into the switch. Now: pins rebuilt only when the list changed, in idle
// time on a sized-but-invisible map; lazy popups; the slide is transform-only.
// Run: node tests/list-map-transition.test.mjs
import { readFileSync } from 'node:fs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const app = readFileSync('js/app.js', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const start = ov.lastIndexOf('/*', ov.indexOf('LIST → MAP TRANSITION'));
const next = ov.indexOf('\n/* ════', start + 10);
const css = ov.slice(start, next > 0 ? next : undefined).replace(/\/\*[\s\S]*?\*\//g, '');
const fn = name => { const i = app.indexOf(`function ${name}(`); return i < 0 ? '' : app.slice(i, app.indexOf('\n}\n', i) + 2); };
const tv = fn('toggleView'), upd = fn('updateMapMarkers'), stale = fn('_mapMarkersStale');

check('toggleView defers the heavy map work until after the slide', /setTimeout\(\(\) => \{[\s\S]*updateMapMarkers\(\)[\s\S]*\}, MAP_SLIDE_MS \+ 20\)/.test(tv) && /const MAP_SLIDE_MS = 320;/.test(app));
check('pins rebuilt only when the list changed (dirty flag)', /state\._markersDirty !== false \|\| !state\._markersBuiltAt\) updateMapMarkers\(\);\s*else _msSchedule\(\);/.test(tv) && /state\._markersDirty = false;/.test(upd));
check('legacy sidebar only built when it is actually visible', /getElementById\('mapSidebar'\)\?\.offsetParent\) buildMapSidebar\(\)/.test(tv));
check('no forced reflow after the view swap (toggle pop restarted first)', tv.indexOf("void vt.offsetWidth") > -1 && tv.indexOf("void vt.offsetWidth") < tv.indexOf("classList.toggle('active', state.view === 'list')"));
check('popups built lazily, on open', /marker\.bindPopup\(\(\) => popupHTML\(v\)/.test(upd));
check('filters mark the hidden map stale', /else _mapMarkersStale\(\);/.test(fn('applyFilters')));
check('entering a city schedules the prewarm', /syncTwoPaneMap\(\);[\s\S]{0,200}_mapMarkersStale\(\);/.test(fn('enterCity')));
check('prewarm runs in idle time on a sized, invisible map', /requestIdleCallback/.test(stale) && /map-view--prewarm/.test(stale) && /invalidateSize[\s\S]*updateMapMarkers\(\)[\s\S]*_msLayout\(\)[\s\S]*_msRender\(\)/.test(stale));
check('a switch ends the prewarm immediately', /_mapPrewarmEnd\(\);/.test(tv) && /classList\.remove\('map-view--prewarm'\)/.test(fn('_mapPrewarmEnd')));
check('prewarm map is invisible and untouchable', /\.map-view--prewarm:not\(\.active\) \{[^}]*visibility: hidden;[^}]*pointer-events: none;[^}]*animation: none/.test(css));
check('map slides in on transform + opacity only, motion tokens', /#mapView\.map-view \{ animation: mapSlideIn var\(--motion-slow\) var\(--ease-out\) both; \}/.test(css) && /@keyframes mapSlideIn \{\s*from \{ opacity: 0; transform: translate3d\([^)]*\); \}\s*to\s+\{ opacity: 1; transform: none; \}\s*\}/.test(css));
check('slide length matches --motion-slow', /--motion-slow:\s*320ms/.test(readFileSync('css/tokens.css', 'utf8')));
check('no slide in the desktop two-pane', /min-width: 1200px\) \{ #mapView\.map-view \{ animation: none; \} \}/.test(css));
check('reduced motion: a quick fade instead', /prefers-reduced-motion: reduce\) \{\s*#mapView\.map-view \{ animation: viewFadeIn/.test(css));

console.log(`list-map-transition: ${passed} passed, ${failed} failed`);
if (failed) { failures.forEach(f => console.log('  FAIL ' + f)); process.exit(1); }
