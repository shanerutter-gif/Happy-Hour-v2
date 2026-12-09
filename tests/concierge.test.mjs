// Concierge Stage 1 (2026-12-08): header search → floating spyglass bubble +
// slide-up search sheet (same #searchBox, so results match the old search 1:1),
// quick chips as filters, every query logged as `concierge_query`, Liquid Glass
// from tokens.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let passed = 0, failed = 0;
function check(name, ok) { if (ok) passed++; else { failed++; console.error('FAIL:', name); } }

const html = readFileSync('index.html', 'utf8');
const app = readFileSync('js/app.js', 'utf8');
const tokens = readFileSync('css/tokens.css', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const tt = readFileSync('js/tooltips.js', 'utf8');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '');
const _cs = ov.indexOf('CONCIERGE — Stage 1 (2026-12-08)'), _ce = ov.indexOf('ONBOARDING v2 — Phase 6', _cs);
const block = strip(ov.slice(_cs, _ce > 0 ? _ce : undefined));

// ── Header search removed; the sheet owns #searchBox ──
const controls = html.slice(html.indexOf('<div class="controls" id="controls">'), html.indexOf('<div class="chips-row" id="chipsRow">'));
check('header has no search bar', !/searchBox|search-wrap|search-box/.test(controls));
check('exactly one #searchBox, inside the concierge sheet', (html.match(/id="searchBox"/g) || []).length === 1
  && html.indexOf('id="searchBox"') > html.indexOf('id="ccSheet"'));
check('sheet input wired to the existing debounced search', /id="searchBox"[^>]*oninput="ccOnInput\(\)"/.test(html) && /function ccOnInput\(\) \{\s*debounceSearch\(\);/.test(app));
check('search input is 16px (no iOS zoom)', /\.cc-input \{[^}]*font-size: 16px/.test(block));
check('prompt line', html.includes('What are you looking for tonight?'));

// ── Bubble ──
check('bubble markup', /<button[^>]*class="cc-bubble" id="ccBubble"[^>]*onclick="openConcierge\('bubble'\)"/.test(html));
check('bubble sits above the tab bar, bottom-right', /\.cc-bubble \{[^}]*right: var\(--space-4\); bottom: var\(--nav-clear\)/.test(block));
check('bubble below every tab (z < 498) so other tabs cover it', /\.cc-bubble \{[^}]*z-index: 490/.test(block));
check('bubble only on Discover/Tonight (synced on city enter, home, view toggle)',
  /function _ccSync\(\)/.test(app) && (app.match(/_ccSync\(\);/g) || []).length >= 3);
check('bubble docks beside the map recenter button (Phase 7b) and clears the app banner', /_msPlaceControls\(false\)/.test(app.slice(app.indexOf('function _ccSync'))) && /bubble\.style\.right = Math\.round\(window\.innerWidth - \(mr\.left \+ fab\.offsetLeft\) \+ 12\)/.test(app) && /body\.has-app-banner \.cc-bubble/.test(block));

// ── Sheet: slide-up on the shared motion tokens ──
check('sheet is a .sheet in an .overlay (16-motion slide)', /<div class="overlay ovl-slide cc-overlay" id="ccOverlay"[^>]*>\s*<div class="sheet sheet--no-x cc-sheet"/.test(html));
check('opened via openOverlay, closed via closeOverlay', /openOverlay\('ccOverlay'\)/.test(app) && /closeOverlay\('ccOverlay'\)/.test(app));
check('swipe/backdrop close also flushes the log', /if \(id === 'ccOverlay' && _cc\.open\) \{ _ccFlushLog\(\); _cc\.open = false; \}/.test(app));

// ── Pin character: CSS, transform/opacity only, reduced motion ──
check('pin character markup', /class="cc-pin"[\s\S]*class="cc-pin-body"[\s\S]*class="cc-pin-eyes"/.test(html));
const kf = [...block.matchAll(/@keyframes ccPin\w+ \{([\s\S]*?)\}\s*\}/g)].map(m => m[1]);
check('pin keyframes animate transform/opacity only', kf.length === 3 && kf.every(k => !/(?:^|[;{\s])(?!transform|opacity)[a-z-]+\s*:/.test(k.replace(/\d+%(,\s*\d+%)*\s*\{/g, '').replace(/[{}]/g, ';'))));
check('reduced motion stops the pin', /@media \(prefers-reduced-motion: reduce\) \{[^]*?\.cc-pin-body, \.cc-pin-eyes, \.cc-pin-shadow \{ animation: none; \}/.test(block));
check('pin idles only while open', /\.cc-overlay:not\(\.open\) \.cc-pin-body/.test(block));

// ── Quick chips run as filters ──
const chipsSrc = app.slice(app.indexOf('const CC_CHIPS = ['), app.indexOf('];', app.indexOf('const CC_CHIPS = [')) + 2);
const labels = [...chipsSrc.matchAll(/label: '([^']+)'/g)].map(m => m[1]);
check('five chips in order', JSON.stringify(labels) === JSON.stringify(['Happy hour now', 'Ending soon', 'Rooftop', 'Live music', 'Bar crawl']));
check('Ending soon = HH live and ends within the hour', /if \(state\.endingSoon && live\.remaining > CC_ENDING_SOON_MIN\) return false;/.test(app) && /const CC_ENDING_SOON_MIN = 60;/.test(app));
check('endingSoon reset with Happening now', /function resetHappeningNow\(\) \{\s*state\.happeningNow = false;\s*state\.endingSoon = false;/.test(app));
check('bar crawl is a search concept (typed = chip)', /crawl:\s*\{ aliases:\['bar crawl','pub crawl'/.test(app));

// ── Logging ──
check('every query logged as concierge_query with raw text, surface, results', /captureEvent\('concierge_query', props\)/.test(app)
  && /tag: 'concierge'/.test(app) && /q: String\(q \|\| ''\)\.slice\(0, 200\)/.test(app) && /surface: _cc\.surface/.test(app) && /results: \(state\.filtered \|\| \[\]\)\.length/.test(app));
check('raw text never sent to GA (captureEvent, not track)', !/track\('concierge_query'/.test(app));
check('typed queries logged on pause, not per keystroke', /const CC_LOG_IDLE_MS = 1200;/.test(app) && /_cc\.logTimer = setTimeout\(_ccFlushLog, CC_LOG_IDLE_MS\)/.test(app));

// Run the logger in a sandbox: dedupes repeated typed text, logs chips.
{
  const src = app.slice(app.indexOf('const CC_ENDING_SOON_MIN'), app.indexOf('function ccClearQuery()'));
  const logged = [];
  const input = { value: '' };
  const ctx = {
    state: { filtered: [1, 2, 3], filters: { search: '' }, city: { slug: 'san-diego' } },
    document: { getElementById: id => id === 'searchBox' ? input : null },
    captureEvent: (n, p) => logged.push([n, p]),
    applyFilters() { ctx.state.filters.search = input.value.toLowerCase(); }, updateChips() {}, updateDot() {},
    _searchTimer: null, clearTimeout() {}, setTimeout() {},
    isTwoPane: () => false, _isTonightHomeView: () => true,
  };
  vm.runInNewContext(src + `
    _cc.surface = _ccSurface();
    document.getElementById('searchBox').value = 'tacos'; _ccFlushLog(); _ccFlushLog();
    document.getElementById('searchBox').value = 'x'; _ccFlushLog();
    _ccLog('Happy hour now', 'chip', 'hh_now');`, ctx);
  check('logger: one entry per distinct typed query, chips logged, short text skipped',
    logged.length === 2 && logged[0][1].q === 'tacos' && logged[0][1].source === 'typed' && logged[0][1].results === 3
    && logged[0][1].surface === 'tonight' && logged[1][1].chip === 'hh_now');
}

// ── Liquid Glass from tokens ──
check('glass tokens (light + dark)', ['--glass-fill', '--glass-fill-strong', '--glass-tint', '--glass-blur', '--glass-border', '--glass-highlight', '--glass-shadow']
  .every(t => (tokens.match(new RegExp(t + ':', 'g')) || []).length === 2));
check('bubble + sheet blur via the token', /\.cc-bubble \{[^}]*backdrop-filter: var\(--glass-blur\)/.test(block) && /\.cc-sheet,[^{]*\{[^}]*backdrop-filter: var\(--glass-blur\)/.test(block));
const blurred = [...block.matchAll(/([^{}]+)\{[^}]*backdrop-filter:\s*var\(--glass-blur\)/g)].map(m => m[1].trim());
check('blur only on the bubble and the sheet (not chips/rows)', blurred.length === 2 && blurred.every(s => /cc-bubble|cc-sheet/.test(s)));
check('no hard-coded colours or radii in the concierge CSS', !/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(block)
  && [...block.matchAll(/border(?:-[a-z]+)*-radius\s*:\s*([^;]+);/g)].every(m => /^(0|var\(--r-[a-z]+\)( var\(--r-[a-z]+\) 0 0)?)$/.test(m[1].trim())));
check('no ad-hoc press transforms', !/:active[^{]*\{[^}]*transform\s*:\s*scale/.test(block));

// ── Tour points at the bubble ──
check('tooltip tour step 1 targets the bubble', /target: '#ccBubble'/.test(tt) && !/target: '#searchBox'/.test(tt));

console.log(`concierge: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
