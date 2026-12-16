// Guards Item 16 layer 1: per-drink savings come only from the venue's own
// deal text (js/savings.js), and the app shows them as a flag + sort.
// Run: node tests/savings.test.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const S = require('../js/savings.js');
let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };
const amt = line => { const r = S.lineSavings(line); return r.length ? Math.max(...r.map(x => x.amount)) : null; };

/* ── Data rule: stated savings on drinks only ─────────────────────── */
check('"$2 off drafts" → $2', amt('$2 off drafts') === 2);
check('"$2 Off All Drafts, House Wines & Well Drinks" → $2', amt('$2 Off All Drafts, House Wines & Well Drinks') === 2);
check('range read low: "$2-3 off select beers" → $2', amt('$1 off shots, $2-3 off select beers') === 2);
check('both prices: "Casa Margarita $10 (regular $15)" → $5', amt('Onda Hour Mon-Fri 4-6pm: Casa Margarita $10 (regular $15), Onda Nachos $9 (regular $13)') === 5);
check('both prices, regular range read low → $6', amt('$8 espresso martinis during happy hour (regular price $14-20)') === 6);
check('"normally $14 drops to $9" → $5', amt('$6-$7 cocktails (Mai Tai normally $14 drops to $9)') === 5);
check('single price gives nothing', amt('$5 drafts') === null && amt('$7 wine, $9 cocktails') === null);
check('percent off gives nothing', amt('Half off wine') === null && amt('50% off cocktails') === null);
check('food savings give nothing', amt('$3 off appetizers') === null && amt('$4 Off All Shareables (Reg. Price $12 - $20): Guacamole') === null);
check('"$2 off bar menu (reg. $11-$18)" is not a $9 drink saving', amt('$2 off bar menu (reg. $11-$18) including S&W Fries') === null);
check('food reg price never borrows a nearby drink word', amt('$2 Off All Drafts, House Wines & Well Drinks $2 Off All Small Plates (Reg. Price $6 - $17): Fries') === 2);
check('pitchers / liters / bottles are not one drink', amt('$4 Off All Beer Pitchers') === null && amt('$10 off liter of sangria') === null && amt('$10 wine glasses, $10 off bottles') === null);
check('a drink NAMED "Off the Clock" is not a saving', amt('$9 Off the Clock Old Fashioned') === null);
check('"off-menu" is not a saving', amt('$7 off-menu cocktail specials') === null);
check('conditional deals are not happy-hour savings', amt('Friday: wear a sports jersey for $1 off beer') === null);
check('"no happy hour" lines give nothing', amt('No happy hour, $2 off drafts on Sunday') === null);

/* ── Largest saving, day-aware ───────────────────────────────────── */
const v = { deals: ['$1 off beer', 'Wednesday: $4 off whiskey', '$5 drafts'] };
check('largest saving across lines', S.venueSaving(v).amount === 4);
check('a day-specific line only counts on its day', S.venueSaving(v, 3).amount === 4 && S.venueSaving(v, 1).amount === 1);
check('venue with no stated saving → null', S.venueSaving({ deals: ['$5 drafts', 'Half off wine'] }) === null);
check('fmtSave', S.fmtSave(2) === '$2' && S.fmtSave(1.5) === '$1.50');
check('drinks assumption is 2', S.SAVINGS_DRINKS === 2);
check('module never estimates from typical prices', !/drink-math|PRICES|typical/i.test(readFileSync('js/savings.js', 'utf8').replace(/\/\*[\s\S]*?\*\//, '')));

/* ── App wiring ──────────────────────────────────────────────────── */
const app = readFileSync('js/app.js', 'utf8');
const html = readFileSync('index.html', 'utf8');
const css = readFileSync('css/app/15-overhaul.css', 'utf8');
const fn = n => { const i = app.indexOf('function ' + n + '('); return i < 0 ? '' : app.slice(i, app.indexOf('\n}\n', i)); };
check('savings.js loads before app.js', html.indexOf('js/savings.js') > 0 && html.indexOf('js/savings.js') < html.indexOf('js/app.js'));
check('flag needs a happy-hour window today AND basket data (Item 17)', /_hhWindowToday\(v\)/.test(fn('savingsFlag')) && /venueBasket\(v, hhNow\(\)\.day, _savingsAvg\)/.test(fn('savingsFlag')) && /if \(!b\) return null/.test(fn('savingsFlag')));
check('flag text: "Save ~$X a drink · 4–6 PM"; estimates say "Est."', /Save ~\$\{amt\} a drink/.test(fn('savingsFlagText')) && /Est\. ~\$\{amt\} off a drink/.test(fn('savingsFlagText')) && /_fmtWindow/.test(fn('savingsFlagText')));
check('flag rides the card status chips', /savingsChipHTML\(v\)/.test(fn('cardStatusChipsHTML')));
check('venue sheet shows the flag + the deal line it came from', /_vsSavingsHTML\(v\)/.test(fn('_vsNowBlockHTML')) && /From the venue's listed deal/.test(fn('_vsSavingsHTML')));
check('"Biggest savings" sort pill', /id="sort-savings" onclick="setSort\('savings',this\)">Biggest savings</.test(html));
check('savings sort ranks only venues with a flag, largest first', /state\.sort === 'savings'/.test(app) && /const f = savingsFlag\(v\); if \(f\) ranked\.push/.test(app) && /b\[1\]\.basket - a\[1\]\.basket/.test(app) && /est\(a\[1\]\) - est\(b\[1\]\)/.test(app));
check('savings sort renders a flat list (not the Tonight home)', /state\.sort !== 'savings'/.test(fn('_isTonightHomeView')));
check('honest empty state for the savings sort', /No happy-hour savings left tonight/.test(app));
check('window format', (() => { const src = fn('_fmtWindow'); const f = new Function(src + '}\n;return _fmtWindow;')(); return f(960, 1080) === '4–6 PM' && f(660, 840) === '11 AM–2 PM' && f(990, 1080) === '4:30–6 PM'; })());
check('chip styled, no blur / animation on the repeated chip', /\.st-chip--save\{/.test(css) && !/backdrop-filter|animation/.test((() => { const a = css.lastIndexOf('/*', css.indexOf('SAVINGS FLAG (Item 16)')); const b = css.indexOf('PRICE CHECK — GAME ENTRY', a); return css.slice(a, b > a ? css.lastIndexOf('/*', b) : undefined); })().replace(/\/\*[\s\S]*?\*\//g, '')));

console.log(`savings: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
