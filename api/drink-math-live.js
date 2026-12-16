export const config = { runtime: 'edge' };

// GET /api/drink-math-live?city=<slug> — the live strip on /drink-math
// (Item 15). Counts the city's venues whose happy hour is on right now and
// those ending within the hour, from the real venues table, with the same
// verdict logic as the app's "Happening now" filter (api/_lib/hh-live.js,
// a parity-tested copy of js/app.js). Also returns the city's local time and
// its most common happy-hour window today. Cached 60s at the edge.
//
// Venue set = the app's: active venues in the city (no photo filter).

import schedule from '../js/schedule.js';
import { fetchAllRows } from './_lib/fetch-all-rows.js';
import { liveCounts } from './_lib/hh-live.js';

const { normDaysAbbrev, CITY_TZ } = schedule;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS, ...extra },
  });
}

export default async function handler(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 200, headers: CORS });
  if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405);

  const city = new URL(req.url).searchParams.get('city') || '';
  if (!Object.prototype.hasOwnProperty.call(CITY_TZ, city)) return json({ error: 'unknown city' }, 400);

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_KEY;
  if (!supabaseUrl || !serviceKey) return json({ error: 'not configured' }, 503);

  try {
    const url = `${supabaseUrl}/rest/v1/venues?select=id,deals,days,hours&active=eq.true&city_slug=eq.${encodeURIComponent(city)}`;
    const rows = await fetchAllRows(url, { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` });
    const venues = rows.map(v => ({ ...v, days: normDaysAbbrev(v.days) }));
    const c = liveCounts(venues, city);
    if (!c) return json({ error: 'clock unavailable' }, 503);
    return json({
      city,
      tz: c.now.tz,
      day: c.now.day,
      minutes: c.now.min,
      venues: c.venues,
      on_now: c.onNow,
      ending_within_hour: c.endingSoon,
      window: c.window,             // { start, end, venues } minutes, or null
      computed_at: new Date().toISOString(),
    }, 200, { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120' });
  } catch (e) {
    console.error('drink-math-live', city, e && e.message);
    return json({ error: 'unavailable' }, 503, { 'Cache-Control': 'no-store' });
  }
}
