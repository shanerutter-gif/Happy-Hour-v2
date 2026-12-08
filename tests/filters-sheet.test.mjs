// Filters overhaul (2026-12-08): the Discover Filters panel is a slide-up
// bottom sheet with wrapping chip rows (no truncating <select>s), a sticky
// header and a real-count apply button. Guards that every existing filter
// control and behaviour survived the rebuild.
import { readFileSync } from 'node:fs';
import { appCss } from './_app-css.mjs';

const js = readFileSync('js/app.js', 'utf8');
const css = appCss();
const html = readFileSync('index.html', 'utf8');
const ob = readFileSync('js/onboarding.js', 'utf8');

let pass = 0, fail = 0; const failures = [];
const check = (name, ok) => { if (ok) pass++; else { fail++; failures.push(name); } };

const sheetStart = html.indexOf('id="filterOverlay"');
const sheet = html.slice(sheetStart, html.indexOf('<main>', sheetStart));
check('filter sheet is an .ovl-slide overlay with a .sheet', /class="overlay ovl-slide filter-overlay" id="filterOverlay"/.test(html) && /class="sheet sheet--no-x fsheet" id="filterPanel"/.test(sheet));
check('sheet lives outside .controls (no backdrop-filter containing block)', html.indexOf('id="filterOverlay"') > html.indexOf('id="chipsRow"') && !/class="filter-panel"/.test(html));
check('no <select> left in the filters', !/<select/.test(sheet));
for (const id of ['happeningToggle', 'planNightCta', 'sortFilters', 'sort-name', 'sort-distance', 'sort-default', 'dayFilters', 'areaFilters', 'typeFilters', 'amenityFilters', 'favFilterGroup', 'favFilterBtn', 'fsApply'])
  check(`control #${id} kept`, sheet.includes(`id="${id}"`));
check('header has Reset, title and Done', /fs-reset[^>]*onclick="clearAllFilters\(\)"/.test(sheet) && /id="fsTitle">Filters</.test(sheet) && /fs-done[^>]*onclick="closeFilters\(\)"/.test(sheet));
check('header + footer are sticky inside the scrolling sheet', /\.fs-head\{position:sticky;top:0/.test(css) && /\.fs-foot\{position:sticky;bottom:0/.test(css));
check('chips wrap (never truncate)', /\.fs-chips\{display:flex;flex-wrap:wrap/.test(css) && !/\.fsheet[^{]*\{[^}]*text-overflow:ellipsis/.test(css));
check('sheet motion comes from the shared .ovl-slide tokens', /\.overlay\.ovl-slide\.open \.sheet \{ transform: translate3d\(0,0,0\); transition: transform var\(--dur-sheet\) var\(--ease-out\)/.test(css));
check('Plan my night closes the sheet then opens the planner', /onclick="closeFilters\(\);openNightPlanner\(\)"/.test(sheet));

check('day/area/type chips set the same state keys', /function setFilterChip\(key, btn\)[\s\S]*?state\.filters\[key\] = state\.filters\[key\] === val \? null : val;[\s\S]*?applyFilters\(\); updateChips\(\); updateDot\(\);/.test(js));
check('controls sync from state on every change (updateDot)', /function updateDot\(\)[\s\S]*?syncFilterControls\(\);/.test(js));
check('amenity chips keep .amenity-card + data-key', /btn\.className = 'pill amenity-card'/.test(js) && /btn\.dataset\.key = a\.key;/.test(js) && /toggleAmenityFilter\(a\.key, btn\)/.test(js));
check('every amenity still rendered from AMENITIES', /AMENITIES\.forEach\(a => \{\s*const btn/.test(js));
check('apply count is the real applyFilters result', /function _fsUpdateCount\(\)[\s\S]*?state\.filtered\.length/.test(js) && /renderCards\(\);\n  _fsUpdateCount\(\);/.test(js));
check('no count before venues load (plain Done)', /if \(!state\.venues \|\| !state\.venues\.length\) \{ btn\.textContent = 'Done'; return; \}/.test(js));
check('enterCity closes the sheet', /_closeFilterSheet\(true\);\n  document\.getElementById\('filterDot'\)/.test(js));
check('onboarding area shim exposes options + value', /Object\.defineProperty\(af, 'options'/.test(js) && /Object\.defineProperty\(af, 'value'/.test(js) && ob.includes('af.options'));

console.log(`filters-sheet: ${pass} passed, ${fail} failed`);
if (fail) { failures.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
