// Guards Item 16 layer 2 (+ Item 17 basket): /api/savings-credit credits ONLY a
// real check-in made during the venue's happy hour; the amount is the venue's
// standard-visit basket (3 drinks) from its verified prices, else its listed
// deal, else the city average; the profile counter is labelled as an estimate.
// Run: node tests/savings-credit.test.mjs
import { readFileSync } from 'node:fs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

process.env.SUPABASE_URL = 'https://x.supabase.co';
process.env.SUPABASE_SERVICE_KEY = 'svc';
const { default: handler } = await import('../api/savings-credit.js');

const VID = '11111111-1111-4111-8111-111111111111';
const UID = '22222222-2222-4222-8222-222222222222';
// Tue 15 Dec 2026, 16:00 in San Diego (00:00 UTC Wed) — inside a 3–6pm happy hour.
const DURING = '2026-12-16T00:00:00Z';
const BEFORE = '2026-12-15T20:00:00Z'; // noon PT, before happy hour
const NOW = Date.parse('2026-12-16T00:05:00Z');
const realNow = Date.now; Date.now = () => NOW;

function mock({ user = { id: UID }, checkin = { id: 'ci-1', created_at: DURING, date: '2026-12-15' }, venue, avg = [] }) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, init });
    const J = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
    if (url.includes('/auth/v1/user')) return user ? J(user) : J({}, 401);
    if (url.includes('/rest/v1/check_ins')) return J(checkin ? [checkin] : []);
    if (url.includes('/rest/v1/venues')) return J(venue ? [venue] : []);
    if (url.includes('/rest/v1/savings_city_averages')) return J(avg);
    if (url.includes('/rest/v1/savings_credits')) return new Response(null, { status: 201 });
    return J({}, 404);
  };
  return calls;
}
const req = (body, auth = 'Bearer user-jwt') => new Request('https://www.spotd.biz/api/savings-credit', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) }, body: JSON.stringify(body),
});
const SAVE_VENUE = { id: VID, city_slug: 'san-diego', hours: 'Mon–Sun 11am–11pm', days: [], deals: ['Happy hour daily 3pm-6pm', '$2 off drafts, $3 off cocktails'] };
const body = { venue_id: VID, date: '2026-12-15' };

{
  const calls = mock({ venue: SAVE_VENUE });
  const r = await handler(req(body)); const j = await r.json();
  check('during happy hour at a venue with a stated saving → credited', r.status === 200 && j.credited === true);
  check('amount = largest listed per-drink saving × 3 drinks (basket)', j.per_drink === 3 && j.drinks === 3 && j.amount === 9 && j.tier === 'listed');
  const ins = calls.find(c => c.url.includes('/rest/v1/savings_credits'));
  check('insert is idempotent per check-in', ins && /on_conflict=check_in_id/.test(ins.url) && /resolution=ignore-duplicates/.test(ins.init.headers.Prefer));
  const row = ins && JSON.parse(ins.init.body);
  check('row carries the user from the JWT, never the body', row && row.user_id === UID && row.check_in_id === 'ci-1' && row.amount === 9 && row.tier === 'listed');
  check('check-in lookup is scoped to that user + venue + date', calls.some(c => c.url.includes('/rest/v1/check_ins') && c.url.includes(`user_id=eq.${UID}`) && c.url.includes(`venue_id=eq.${VID}`) && c.url.includes('date=eq.2026-12-15')));
}
{
  const calls = mock({ venue: SAVE_VENUE, checkin: { id: 'ci-2', created_at: BEFORE, date: '2026-12-15' } });
  const j = await (await handler(req(body))).json();
  check('check-in outside the happy hour → no credit', j.credited === false && j.reason === 'outside_happy_hour' && !calls.some(c => c.url.includes('savings_credits')));
}
{
  mock({ venue: { ...SAVE_VENUE, deals: ['Happy hour daily 3pm-6pm', '$5 drafts', 'Half off wine'] } });
  const j = await (await handler(req(body))).json();
  check('no stated saving and no city average → no credit', j.credited === false && j.reason === 'no_saving_data');
}
{
  const calls = mock({ venue: { ...SAVE_VENUE, deals: ['Happy hour daily 3pm-6pm', '$5 drafts'] }, avg: [{ city_slug: 'san-diego', category: 'drink', avg_saving: 2.1 }] });
  const j = await (await handler(req(body))).json();
  const row = JSON.parse(calls.find(c => c.url.includes('/rest/v1/savings_credits')).init.body);
  check('no stated saving → city-average estimate basket, tier recorded', j.credited === true && j.tier === 'estimate' && j.amount === 6.3 && row.tier === 'estimate');
}
{
  const calls = mock({ venue: { ...SAVE_VENUE, savings_profile: { checked_at: '2026-12-15T00:00:00Z', v: 1, per_drink: 2.5, per: { beer: 2, cocktail: 3, food: 3 }, food_discount: true, source_url: 'https://x.test/hh' } }, avg: [{ city_slug: 'san-diego', category: 'drink', avg_saving: 2.1 }] });
  const j = await (await handler(req(body))).json();
  check('verified menu prices win over listed text and averages (3 drinks + appetizer)', j.credited === true && j.tier === 'verified' && j.amount === 10.5 && j.food === 3);
}
{
  mock({ venue: SAVE_VENUE, checkin: null });
  const j = await (await handler(req(body))).json();
  check('no matching check-in → no credit', j.credited === false && j.reason === 'no_check_in');
}
{
  mock({ venue: SAVE_VENUE, checkin: { id: 'ci-3', created_at: '2026-12-13T00:00:00Z', date: '2026-12-12' } });
  const j = await (await handler(req({ venue_id: VID, date: '2026-12-12' }))).json();
  check('check-in older than 24h → no credit', j.credited === false && j.reason === 'too_old');
}
{
  mock({ venue: SAVE_VENUE, user: null });
  check('invalid session → 401', (await handler(req(body))).status === 401);
  mock({ venue: SAVE_VENUE });
  check('no token → 401', (await handler(req(body, null))).status === 401);
  check('bad venue id / date → 400', (await handler(req({ venue_id: 'x', date: '2026-12-15' }))).status === 400 && (await handler(req({ venue_id: VID, date: 'today' }))).status === 400);
}
{
  globalThis.fetch = async () => { throw new Error('down'); };
  check('upstream failure → 503, nothing claimed', (await handler(req(body))).status === 503);
}
Date.now = realNow;

const src = readFileSync('api/savings-credit.js', 'utf8');
check('edge runtime', /^export const config = \{ runtime: 'edge' \};/.test(src));
check('uses the shared parser + hh-live copy', /from '\.\.\/js\/savings\.js'/.test(src) && /from '\.\/_lib\/hh-live\.js'/.test(src));

const sql = readFileSync('sql/savings-credits-20261216.sql', 'utf8');
check('one credit per check-in (unique check_in_id, cascades)', /check_in_id\s+uuid not null unique references public\.check_ins\(id\) on delete cascade/.test(sql));
check('RLS: users read only their own rows; no client writes', /enable row level security/.test(sql) && /using \(user_id = auth\.uid\(\)\)/.test(sql) && !/for (insert|update|delete)/i.test(sql));
check('my_savings: this-year + all-time totals, invoker, authenticated only', /security invoker/.test(sql) && /'year_total'/.test(sql) && /'all_total'/.test(sql) && /grant execute on function public\.my_savings\(\) to authenticated/.test(sql));

const app = readFileSync('js/app.js', 'utf8');
const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));
const fn = n => { const i = app.indexOf('function ' + n + '('); return i < 0 ? '' : app.slice(i, app.indexOf('\n}\n', i)); };
check('route wired', vercel.routes.some(r => r.src === '/api/savings-credit'));
check('credit is requested only after the check-in write is confirmed', /_ckSetState\(venueId, 'saved'\);\n\s+creditCheckinSavings\(venueId, today\);/.test(app));
check('credit call sends the user token, venue and date only', /Authorization: `Bearer \$\{tok\}`/.test(fn('creditCheckinSavings')) && /JSON\.stringify\(\{ venue_id: venueId, date \}\)/.test(fn('creditCheckinSavings')));
check('profile card sits on the own profile', /\$\{_savingsCardHTML\(\)\}/.test(app) && /renderSavingsTile\(\)\.catch/.test(app));
check('counter copy: "You\'ve saved ~$X with Spotd this year"', /You've saved ~\$\{fmt\(yr\)\} with Spotd this year/.test(fn('renderSavingsTile')));
check('labelled as an estimate, with the 3-drink visit + city-average fallback', /Estimated\. Each check-in during a spot's happy hour counts a typical visit: 3 drinks, plus an appetizer where the spot discounts food\./.test(fn('_savingsCardHTML')) && /city's average happy-hour saving/.test(fn('_savingsCardHTML')));
check('failed read shows no number', /Couldn\\'t load your savings right now/.test(fn('renderSavingsTile')));
check('shareable through the existing share surfaces', /Plugins\?\.Share/.test(fn('shareSavings')) && /navigator\.share/.test(fn('shareSavings')) && /clipboard/.test(fn('shareSavings')) && /track\('savings_shared'/.test(fn('shareSavings')));

console.log(`savings-credit: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
