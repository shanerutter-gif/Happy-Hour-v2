// Guards Item 17: the standard-visit basket (js/savings.js venueBasket), its
// three tiers (verified menu prices → listed deal text → city average), the
// "never present an estimate as a venue price" labels, and the disclaimer.
// Run: node tests/savings-basket.test.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const FRESH = new Date().toISOString(); // Item 18: profiles decay, so fixtures are verified "now"
const S = createRequire(import.meta.url)('../js/savings.js');

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const AVG = S.avgMap([
  { city_slug: 'san-diego', category: 'drink', avg_saving: '2.10' },
  { city_slug: 'san-diego', category: 'food', avg_saving: 3 },
  { city_slug: 'austin', category: 'drink', avg_saving: 9 },
], 'san-diego');
check('avgMap keeps only the city, numbers', AVG.drink === 2.1 && AVG.food === 3 && Object.keys(AVG).length === 2);
check('basket = 3 drinks + 1 appetizer', S.BASKET_DRINKS === 3 && S.BASKET_FOOD === 1);

const verified = S.venueBasket({ deals: ['$1 off drafts'], savings_profile: { checked_at: FRESH, v: 1, per_drink: 2.5, per: { beer: 2, wine: 3, food: 4 }, source_url: 'https://v.test/menu' } }, 2, AVG);
check('verified profile wins over listed text', verified.tier === 'verified' && verified.per_drink === 2.5 && verified.food === 4 && verified.food_tier === 'verified' && verified.amount === 11.5 && verified.source_url === 'https://v.test/menu');

const verifiedNoFood = S.venueBasket({ savings_profile: { checked_at: FRESH, per_drink: 2, per: { beer: 2 }, food_discount: false } }, 2, AVG);
check('no appetizer when the venue does not discount food', verifiedNoFood.food === 0 && verifiedNoFood.amount === 6);
const verifiedFoodAvg = S.venueBasket({ savings_profile: { checked_at: FRESH, per_drink: 2, per: { beer: 2 }, food_discount: true } }, 2, AVG);
check('discounted food without verified food prices → city food average, tier says so', verifiedFoodAvg.food === 3 && verifiedFoodAvg.food_tier === 'estimate' && verifiedFoodAvg.tier === 'verified');

const listed = S.venueBasket({ deals: ['Happy hour 3-6pm', '$2 off drafts'] }, 2, AVG);
check('listed deal text → tier listed, 3 drinks', listed.tier === 'listed' && listed.per_drink === 2 && listed.amount === 6 && listed.line === '$2 off drafts');

const est = S.venueBasket({ deals: ['Happy hour 3-6pm', '$5 drafts'] }, 2, AVG);
check('no venue saving → city average, tier estimate', est.tier === 'estimate' && est.per_drink === 2.1 && est.amount === 6.3 && est.item === null);
check('no venue saving and no average → null', S.venueBasket({ deals: ['$5 drafts'] }, 2, {}) === null);
check('every basket is flagged an estimate', [verified, listed, est].every(b => b.estimate === true));
const pct = S.venueBasket({ deals: ['Happy hour 3-6pm'], savings_profile: { checked_at: FRESH, per_est: { cocktail: 4.5, food: 3 }, per_drink_est: 4.5 } }, 2, AVG);
check('percentage offer on the venue menu → estimate (basis venue), never verified', pct.tier === 'estimate' && pct.basis === 'venue' && pct.per_drink === 4.5 && pct.food === 3 && pct.food_tier === 'estimate');
check('city average estimate has basis city', est.basis === 'city');
check('listed deal text still beats a percentage estimate', S.venueBasket({ deals: ['$2 off drafts'], savings_profile: { checked_at: FRESH, per_drink_est: 4.5 } }, 2, AVG).tier === 'listed');
check('a bad profile never claims verified', S.venueBasket({ deals: [], savings_profile: { checked_at: FRESH, per_drink: 0 } }, 2, AVG).tier === 'estimate');

/* ── App labels ─────────────────────────────────────────────────── */
const app = readFileSync('js/app.js', 'utf8');
const fn = n => { const i = app.indexOf('function ' + n + '('); return i < 0 ? '' : app.slice(i, app.indexOf('\n}\n', i)); };
check('estimate chip is labelled "Est." and styled differently', /f\.tier === 'estimate' \? `Est\./.test(fn('savingsFlagText')) && /st-chip--est/.test(fn('savingsChipHTML')));
check('sheet says where the number comes from, per tier', /own menu prices/.test(fn('_vsSavingsHTML')) && /listed deal/.test(fn('_vsSavingsHTML')) && /_savingsTierNote/.test(fn('_vsSavingsHTML')) && /hasn't published its prices/.test(fn('_savingsTierNote')));
check('sheet shows the standard visit as an estimate', /A typical visit \(\$\{visit\}\): about \$\{fmt\(f\.basket\)\} saved\. Estimate\./.test(fn('_vsSavingsHTML')));
check('city averages load per city from savings_city_averages', /savings_city_averages/.test(fn('loadSavingsAverages')) && /loadSavingsAverages\(slug\)/.test(app));
check('estimates rank after venue-specific savings', /est\(a\[1\]\) - est\(b\[1\]\)/.test(app));
check('venue select carries savings_profile', /'savings_profile'/.test(readFileSync('js/db.js', 'utf8')));

/* ── Server + disclaimer ────────────────────────────────────────── */
for (const f of ['api/savings-credit.js', 'api/venue-stats.js']) {
  const src = readFileSync(f, 'utf8');
  check(`${f} uses venueBasket + city averages + savings_profile`, /venueBasket\(/.test(src) && /savings_city_averages/.test(src) && /savings_profile/.test(src));
}
const DISC = 'Savings figures are estimates based on price data from the businesses themselves, and that data is refreshed periodically.';
for (const f of ['terms.html', 'index.html', 'drink-math.html']) check(`disclaimer on ${f}`, readFileSync(f, 'utf8').includes(DISC));
check('terms explain the method', /<h3>Savings Estimates<\/h3>/.test(readFileSync('terms.html', 'utf8')) && /3 drinks, plus one appetizer/.test(readFileSync('terms.html', 'utf8')));
check('migration defines the pairs / checks / averages tables + profile column', (() => { const m = readFileSync('sql/venue-savings-verification-20261216.sql', 'utf8'); return /create table if not exists public\.venue_price_pairs/.test(m) && /venue_price_checks/.test(m) && /savings_city_averages/.test(m) && /add column if not exists savings_profile jsonb/.test(m) && /source_url\s+text not null/.test(m); })());

console.log(`savings-basket: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
