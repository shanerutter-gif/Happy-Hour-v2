// Guards the slim Discover header (2026-12-10, Shane-approved): ONE header
// row on phones (logo left, List|Map + compact Filters right), the city picker
// moved into the Filters sheet as its top section, and the two meta lines
// merged into one. Nothing removed: same toggle, filters and sort.
// Run: node tests/slim-discover-header.test.mjs
import { readFileSync } from 'node:fs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const html = readFileSync('index.html', 'utf8');
const app = readFileSync('js/app.js', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const start = ov.lastIndexOf('/*', ov.indexOf('SLIM DISCOVER HEADER (2026-12-10'));
const next = ov.indexOf('\n/* ════', start + 10);
const css = ov.slice(start, next > 0 ? next : undefined).replace(/\/\*[\s\S]*?\*\//g, '');
const bar = html.slice(html.indexOf('<div class="city-bar" id="cityBar">'), html.indexOf('<div class="controls" id="controls">'));
const controls = html.slice(html.indexOf('<div class="controls" id="controls">'), html.indexOf('</div>\n\n', html.indexOf('<div class="controls" id="controls">')) + 6);
const fn = name => { const i = app.indexOf(`function ${name}(`); return i < 0 ? '' : app.slice(i, app.indexOf('\n}\n', i) + 2); };

check('List|Map + Filters live in the header row (same ids and handlers)', /<div class="cb-actions">[\s\S]*id="viewToggle"[\s\S]*onclick="setView\('list'\)"[\s\S]*onclick="setView\('map'\)"[\s\S]*id="filterToggle" onclick="toggleFilters\(\)"/.test(bar));
check('logo stays first; city pill kept (desktop)', bar.indexOf('city-back-logo') < bar.indexOf('cb-actions') && /id="cityPill" onclick="toggleCityDropdown\(\)"/.test(bar));
check('controls bar now only chips + Clear', /id="clearAllBtn"/.test(controls) && /id="chipsRow"/.test(controls) && !/viewToggle|filterToggle/.test(controls));
check('phones: one row, city pill hidden, actions pushed right', /@media \(max-width: 1023px\) \{[\s\S]*\.city-bar \{ flex-wrap: nowrap;[\s\S]*\.city-bar \.city-selector-wrap \{ display: none; \}[\s\S]*\.cb-actions \{ margin-left: auto; \}/.test(css));
check('empty controls bar takes no space; chips bar sticks under the 58px header', /\.controls:has\(> \.chips-row:empty\) \{ display: none; \}/.test(css) && /\.controls \{ top: 58px; \}/.test(css));
check('Filters keeps a 44px tap target on phones', /\.cb-actions \.filter-toggle \{ min-height: 44px;/.test(css));
check('City is the TOP section of the Filters sheet', /<div class="fs-body">\s*<section class="fs-sec fs-city" id="fsCitySec">[\s\S]*id="fsCityChips"/.test(html));
check('city chips rendered on open, current one checked', /_fsRenderCities\(\);/.test(fn('openFilters')) && /aria-checked="\$\{on\}"/.test(fn('_fsRenderCities')) && /fs-city-check/.test(fn('_fsRenderCities')));
check('picking a city goes through selectCity (same path as the pill)', /selectCity\(c\.slug, c\.name, c\.state_code\)/.test(fn('fsPickCity')) && /_closeFilterSheet\(true\)/.test(fn('fsPickCity')));
check('one meta line: "718 venues" unfiltered, "N of M" filtered', /n === pool\.length \? `\$\{n\} venue/.test(app) && /`\$\{n\} of \$\{pool\.length\} venues`/.test(app));
check('"● Live now" lead-in merged into the meta line on the Tonight home', /_isTonightHomeView\(\) && !!\(_homeRows\.live && _homeRows\.live\.length\)/.test(fn('_syncResultsLive')) && /Live now · <\/span>/.test(fn('_syncResultsLive')));
check('the live row label stays for screen readers', /merged: live\.length > 0,/.test(app) && /opts\.merged \? ' sr-only' : ''/.test(app));
check('synced after every render (renderCards is rAF-deferred)', /_homeRows = \{\};/.test(fn('_renderCardsNow')) && (app.match(/_syncResultsLive\(\)/g) || []).length >= 5 && /spotdImpScan\(\); \} catch \(e\) \{\}\n  _syncResultsLive\(\);/.test(app));
check('sort caption kept (nearest first / ending soonest)', /· nearest first/.test(app) && /· ending soonest/.test(app));
check('quiet sentence-case meta line', /#resultsCount \{[^}]*text-transform: none;[^}]*color: var\(--muted\);/.test(css));
check('no motion added', !/@keyframes|animation:|transition:/.test(css));

console.log(`slim-discover-header: ${passed} passed, ${failed} failed`);
if (failed) { failures.forEach(f => console.log('  FAIL ' + f)); process.exit(1); }
