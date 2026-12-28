export const config = { runtime: 'edge' };

// GET /api/friday-drop?city=san-diego&neighborhood=north-park
// Shows the Friday Drop email for one neighborhood (or a whole city), built
// from the venues table as it is now. A preview only: there is no recipient
// lookup and no send in this route.
//   &format=html (default) | json (event properties for Loops) | mjml
//   ?template=1&format=…   the reusable template with its Loops tags
import { fetchAllRowsCached, serviceUnavailableResponse } from './_lib/fetch-all-rows.js';
import { buildEmailMjml, buildEmailPreviewHtml, escHtml } from './_lib/email-builder.js';
import { buildDrop, TEMPLATE, EVENT_PROPERTIES } from './_lib/friday-drop.js';
import { canonicalHood, hasHappyHourSignal } from './_lib/seo.js';
import { cityName } from './_lib/savings-data.js';
import { botGate } from './_lib/botgate.js';

export default async function handler(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 200, headers: cors() });
  if (req.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
  const blocked = botGate(req);
  if (blocked) return blocked;

  const q = new URL(req.url).searchParams;
  const format = q.get('format') || 'html';
  if (q.get('template')) return render({ payload: TEMPLATE, subject: TEMPLATE.fields['eb-subject'], eventProperties: EVENT_PROPERTIES }, format);

  const city = (q.get('city') || 'san-diego').toLowerCase();
  if (!cityName(city)) return json({ error: 'Unknown city' }, 404);
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return json({ error: 'Not configured' }, 503);

  let venues;
  try {
    venues = await fetchAllRowsCached(
      `${url}/rest/v1/venues?active=eq.true&city_slug=eq.${city}&select=id,name,neighborhood,deals,days,hours,has_happy_hour&order=name.asc`,
      { apikey: key, Authorization: `Bearer ${key}` });
  } catch (e) {
    console.error('[friday-drop]', e.message);
    return serviceUnavailableResponse();
  }
  venues = venues.filter(hasHappyHourSignal);

  const asked = (q.get('neighborhood') || '').toLowerCase();
  let hood = null;
  if (asked) {
    hood = venues.map(v => canonicalHood(v.neighborhood)).find(h => h && h.slug === asked);
    if (!hood) return json({ error: 'Unknown neighborhood' }, 404);
  }
  const drop = buildDrop(venues, { city, hoodSlug: hood ? hood.slug : '', hoodName: hood ? hood.name : '' });
  if (!drop) return json({ error: 'Fewer than five weekend happy hours with prices here' }, 404);
  return render(drop, format);
}

function render(drop, format) {
  if (format === 'json') { const { payload, ...rest } = drop; return json(rest, 200, true); }
  if (format === 'mjml') return new Response(buildEmailMjml(drop.payload), { headers: head('text/plain; charset=utf-8', true) });
  return new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escHtml(drop.subject)}</title></head><body style="margin:0;background:#EDE7DD"><div style="max-width:600px;margin:0 auto">${buildEmailPreviewHtml(drop.payload)}</div></body></html>`,
    { headers: head('text/html; charset=utf-8', true) });
}

const cors = () => ({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
const head = (type, cache) => ({ 'Content-Type': type, 'X-Robots-Tag': 'noindex', 'Cache-Control': cache ? 'public, s-maxage=600' : 'no-store', ...cors() });
const json = (data, status = 200, cache = false) => new Response(JSON.stringify(data), { status, headers: head('application/json; charset=utf-8', cache) });
