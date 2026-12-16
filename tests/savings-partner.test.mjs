// Guards Item 16 layer 3: the business portal's "Spotd showed your guests ~$X
// in savings this month" line. Estimated from this month's user check-ins ×
// the venue's own stated per-drink saving × 2 drinks; omitted (never $0) when
// it can't be computed. Run: node tests/savings-partner.test.mjs
import { readFileSync } from 'node:fs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

process.env.SUPABASE_URL = 'https://sb.test'; process.env.SUPABASE_SERVICE_KEY = 'svc';
const { default: handler } = await import('../api/venue-stats.js');
const V = '11111111-1111-4111-8111-111111111111', USER = '33333333-3333-4333-8333-333333333333';

function mock({ deals, checkIns, ciFails = false }) {
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = String(url); calls.push(u);
    const J = (b, st = 200) => new Response(JSON.stringify(b), { status: st });
    if (u.endsWith('/auth/v1/user')) return J({ id: USER });
    if (u.includes('/rest/v1/venues?')) return J([{ id: V, owner_id: USER, active: true, subscription_tier: 'free', city_slug: 'san-diego', deals, days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], hours: 'Mon–Sun 11am–11pm' }]);
    if (u.includes('/rest/v1/check_ins?')) return ciFails ? J({ message: 'x' }, 500) : J(checkIns);
    if (u.includes('/rest/v1/analytics_events?')) return J([]);
    return J([], 200);
  };
  return calls;
}
const get = async () => (await handler(new Request(`https://www.spotd.biz/api/venue-stats?venue=${V}`, { headers: { Authorization: 'Bearer t' } }))).json();

{
  // 2026-12-14 is a Monday; 2026-12-12 a Saturday.
  const calls = mock({ deals: ['Happy hour Mon–Fri 3–6pm', '$2 off drafts', 'Wednesday: $4 off whiskey'], checkIns: [{ date: '2026-12-14' }, { date: '2026-12-14' }, { date: '2026-12-16' }, { date: '2026-12-12' }] });
  const j = await get();
  const sv = j.savings_shown;
  check('line computed from check-ins × day-aware listed saving × 3-drink basket; Saturday (no happy hour) not counted', sv && sv.amount === (2 * 3) + (2 * 3) + (4 * 3) && sv.check_ins === 3 && sv.drinks === 3 && sv.tier === 'listed' && sv.estimate === true);
  check('reports the largest per-drink saving and the month', sv && sv.per_drink === 4 && typeof sv.month === 'string' && /^\d{4}-\d{2}-01$/.test(sv.from));
  const ci = calls.find(u => u.includes('/rest/v1/check_ins?'));
  check('counts only real user check-ins at this venue, this month', ci && ci.includes(`venue_id=eq.${V}`) && ci.includes('user_id=not.is.null') && /date=gte\.\d{4}-\d{2}-01/.test(ci));
}
{
  mock({ deals: ['Happy hour 3–6pm', '$5 drafts', 'Half off wine'], checkIns: [{ date: '2026-12-14' }] });
  check('no stated saving → line omitted (null), never estimated from typical prices', (await get()).savings_shown === null);
}
{
  mock({ deals: ['$2 off drafts'], checkIns: [] });
  check('no check-ins → line omitted, never $0', (await get()).savings_shown === null);
}
{
  mock({ deals: ['$2 off drafts'], checkIns: [], ciFails: true });
  const j = await get();
  check('check-in read failure → line omitted, panel still served', j.savings_shown === null && typeof j.seen === 'number');
}

const portal = readFileSync('business-portal.html', 'utf8');
check('portal line copy', /Spotd showed your guests <b>~\$\$\{Math\.round\(sv\.amount\)/.test(portal) && /in savings this month/.test(portal));
check('portal labels it as an estimate and explains the math', /Estimate: \$\{sv\.check_ins\} Spotd/.test(portal) && /Savings shown<\/strong> is the one estimate/.test(portal));
check('portal omits the line unless amount and check-ins are positive', /\(sv && sv\.amount > 0 && sv\.check_ins > 0\) \?/.test(portal));
check('the views copy no longer claims the whole panel is unestimated', /Every view number is a count of recorded events/.test(portal));
const api = readFileSync('api/venue-stats.js', 'utf8');
check('uses the shared savings parser, never typical prices', /from '\.\.\/js\/savings\.js'/.test(api) && !/drink-math|PRICES/.test(api));

console.log(`savings-partner: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
