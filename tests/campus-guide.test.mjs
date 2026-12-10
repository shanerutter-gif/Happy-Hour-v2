// Guards the Campus Guide v1 "Near SDSU" (Item 4, 2026-12-10): config-driven
// campuses, entry card on the Tonight home (no new nav tab), three sections
// built from existing data, a bounded schedule read, no new animation.
// Run: node tests/campus-guide.test.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const app = readFileSync('js/app.js', 'utf8');
const db = readFileSync('js/db.js', 'utf8');
const html = readFileSync('index.html', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const start = ov.lastIndexOf('/*', ov.indexOf('CAMPUS GUIDE (Item 4'));
const next = ov.indexOf('\n/* ════', start + 10);
const css = ov.slice(start, next > 0 ? next : undefined).replace(/\/\*[\s\S]*?\*\//g, '');
const fn = n => { const i = app.indexOf('function ' + n); return i < 0 ? '' : app.slice(i, app.indexOf('\n}\n', i)); };

// Config
check('SDSU campus config: anchor 32.7757,-117.0719, radius 3, San Diego', /\{ slug: 'sdsu', name: 'SDSU', full: 'San Diego State', city: 'san-diego', lat: 32\.7757, lng: -117\.0719, radius: 3 \}/.test(app));
check('screen + entry are driven by CAMPUSES (no hardcoded SDSU in render)', !/SDSU/.test(fn('renderCampusGuide')) && !/SDSU/.test(fn('campusEntryHTML')) && /CAMPUSES\.map/.test(fn('renderCampusGuide')));
// Entry, not a tab
check('entry card is on the Tonight home', /h \+= campusEntryHTML\(\);/.test(fn('_tonightHomeHTML')));
check('entry only where a campus has spots in range', /campusForCity\(state\.city\.slug\)/.test(fn('campusEntryHTML')) && /if \(!near\.length\) return '';/.test(fn('campusEntryHTML')));
check('no fifth bottom-nav tab', (app.match(/class="bottom-nav-btn/g) || []).length === 3 && !/campus/i.test(app.slice(app.indexOf("bar.id = 'bottomNav'"), app.indexOf('document.body.appendChild(bar);'))));
// Sections
const r = fn('renderCampusGuide');
check('three sections: Tonight / Bars / This week', /Tonight near \$\{esc\(c\.name\)\}/.test(r) && /Bars near \$\{esc\(c\.name\)\}/.test(r) && />This week</.test(r));
check("tonight = today's nights + happy hours on now, ending soonest first", /it\.day === day/.test(r) && /hhActive\(x\.v\)/.test(r) && /a\.a\.remaining - b\.a\.remaining/.test(r));
check('bars = alcohol venues within radius, nearest first', /campusServesAlcohol\(x\.v\)/.test(r) && /a\.mi - b\.mi/.test(fn('campusVenues')) && /x\.mi <= c\.radius/.test(fn('campusVenues')));
check('this week = next 7 days, grouped by day', /for \(let off = 1; off <= 7; off\+\+\)/.test(r) && /cg-day-h/.test(r));
check('bars use the existing venue card', /standardCardHTML\(v, false\)/.test(fn('_cgCardsHTML')));
check('sparse + empty states are designed, never blank', /More spots around campus are on the way/.test(r) && /Nothing on near campus right now/.test(r) && /No trivia, music or karaoke nights listed near campus this week yet/.test(r) && /couldn't be loaded/.test(r));
// Data
check('schedules come from one bounded read (bounding box, active, city)', /async function fetchCampusVenueSchedules\(citySlug, box\)/.test(db) && /\.gte\('lat', box\.minLat\)\.lte\('lat', box\.maxLat\)/.test(db));
check('schedule read selects only real venue columns', ['trivia_days', 'trivia_time', 'live_music_days', 'live_music_time', 'karaoke_days', 'karaoke_time', 'bingo_days', 'bingo_time'].every(c => db.includes(`'${c}'`)));
check('main venue load unchanged (no schedule columns added)', !/'trivia_days'/.test(db.slice(db.indexOf('async function fetchVenues'), db.indexOf('async function fetchDbBlogPosts'))));
check('events rows in range are included too', /state\.events \|\| \[\]/.test(fn('campusScheduleItems')));
// Pure helper
const sb = {}; vm.createContext(sb);
vm.runInContext(app.slice(app.indexOf('const CG_BAR_RE'), app.indexOf('// Start time')) + ';this.f=campusServesAlcohol;', sb);
check('bar detection: bars in, coffee shops out', sb.f({ name: 'The Ould Sod', deals: ['Super Happy Hour 2-6pm weekdays'] }) && sb.f({ name: 'Eureka! SDSU', deals: ['$4 Coors, Modelo & Michelob Ultra', 'Happy hour Mon–Fri 3pm–6pm'] }) && !sb.f({ name: 'Cafeina Cafe', cuisine: 'Tijuana-style coffee and dessert shop', deals: [] }));
// Design + motion
check('no new animation or transition in the block', !/@keyframes|animation\s*:|transition\s*:/.test(css));
check('no backdrop-filter on repeated rows', !/backdrop-filter/.test(css));
check('static surfaces use the glass tokens', /var\(--glass-tint\)/.test(css) && /var\(--glass-highlight\)/.test(css));
const ver = f => ((html.match(new RegExp(f + '\\?v=(\\d{8}[a-z])')) || [])[1] || '');
check('cache bumped for the campus guide (or later)', ver('js/app\\.js') >= '20261210f' && ver('js/db\\.js') >= '20261210f');

console.log(`campus-guide: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
