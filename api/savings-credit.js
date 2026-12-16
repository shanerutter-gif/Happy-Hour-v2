export const config = { runtime: 'edge' };

// POST /api/savings-credit  { venue_id, date }   (Item 16 layer 2)
//
// Credits the signed-in caller's estimated happy-hour savings for ONE
// check-in. Everything is decided server-side:
//   · the caller comes from their own JWT (/auth/v1/user), never the body;
//   · the check-in must exist for that user + venue + date and be < 24h old;
//   · it must have been made DURING the venue's happy hour, judged at the
//     check-in's own timestamp in the venue's city (api/_lib/hh-live.js, the
//     parity-tested copy of the app's hhActive);
//   · amount = the venue's standard-visit basket (Item 17, js/savings.js
//     venueBasket): 3 drinks + 1 appetizer where the venue discounts food.
//     Per-drink saving from its verified menu prices (venues.savings_profile),
//     else its listed deal text for that weekday, else the city average from
//     the verified set (savings_city_averages). The tier is stored with the
//     credit; every credit is labelled an estimate in the app.
// Idempotent per check-in.

import schedule from '../js/schedule.js';
import savings from '../js/savings.js';
import { cityNow, hhActive } from './_lib/hh-live.js';

const { normDaysAbbrev } = schedule;
const { venueBasket, avgMap } = savings;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_AGE_MS = 24 * 3600 * 1000;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS } });
}

export default async function handler(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 200, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) return json({ error: 'not configured' }, 503);
  const svc = { apikey: key, Authorization: `Bearer ${key}` };

  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return json({ error: 'sign in required' }, 401);
  let body = {};
  try { body = await req.json(); } catch (e) { return json({ error: 'bad request' }, 400); }
  const venueId = String(body.venue_id || ''), date = String(body.date || '');
  if (!UUID_RE.test(venueId) || !DATE_RE.test(date)) return json({ error: 'bad request' }, 400);

  try {
    const ures = await fetch(`${url}/auth/v1/user`, { headers: { apikey: key, Authorization: `Bearer ${jwt}` } });
    if (!ures.ok) return json({ error: 'invalid session' }, 401);
    const user = await ures.json();
    if (!user || !user.id) return json({ error: 'invalid session' }, 401);

    const cres = await fetch(`${url}/rest/v1/check_ins?select=id,created_at,date&user_id=eq.${user.id}&venue_id=eq.${venueId}&date=eq.${date}&limit=1`, { headers: svc });
    if (!cres.ok) throw new Error('check_ins ' + cres.status);
    const ci = (await cres.json())[0];
    if (!ci) return json({ credited: false, reason: 'no_check_in' });
    const at = new Date(ci.created_at);
    if (!(at.getTime() > Date.now() - MAX_AGE_MS)) return json({ credited: false, reason: 'too_old' });

    const vres = await fetch(`${url}/rest/v1/venues?select=id,city_slug,deals,days,hours,savings_profile&id=eq.${venueId}&limit=1`, { headers: svc });
    if (!vres.ok) throw new Error('venues ' + vres.status);
    const v = (await vres.json())[0];
    if (!v) return json({ credited: false, reason: 'no_venue' });
    v.days = normDaysAbbrev(v.days);

    const now = cityNow(v.city_slug, at);
    if (!now) return json({ credited: false, reason: 'unknown_city' });
    if (!hhActive(v, now)) return json({ credited: false, reason: 'outside_happy_hour' });
    let avg = {};
    const ares = await fetch(`${url}/rest/v1/savings_city_averages?select=city_slug,category,avg_saving&city_slug=eq.${encodeURIComponent(v.city_slug)}`, { headers: svc });
    if (ares.ok) avg = avgMap(await ares.json(), v.city_slug);
    const b = venueBasket(v, now.day, avg);
    if (!b || !(b.amount > 0)) return json({ credited: false, reason: 'no_saving_data' });

    const row = {
      user_id: user.id, venue_id: venueId, check_in_id: ci.id, check_in_date: ci.date,
      city_slug: v.city_slug, per_drink: b.per_drink, drinks: b.drinks, food: b.food,
      amount: b.amount, tier: b.tier,
      item: b.item, deal_line: b.line ? String(b.line).slice(0, 300) : (b.source_url ? String(b.source_url).slice(0, 300) : null),
    };
    const ires = await fetch(`${url}/rest/v1/savings_credits?on_conflict=check_in_id`, {
      method: 'POST',
      headers: { ...svc, 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify(row),
    });
    if (!ires.ok) throw new Error('insert ' + ires.status + ' ' + (await ires.text()).slice(0, 200));
    return json({ credited: true, amount: row.amount, per_drink: row.per_drink, drinks: row.drinks, food: row.food, tier: row.tier, item: row.item });
  } catch (e) {
    console.error('savings-credit', e && e.message);
    return json({ error: 'unavailable' }, 503);
  }
}
