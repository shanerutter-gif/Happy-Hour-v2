export const config = { runtime: 'edge' };

// POST /api/email-signup — the sitewide email capture (js/email-capture.js).
//   { email, source_type, venue_id?, neighborhood? (slug), city?, placement, path }
// Stores one newsletter_subscribers row per email + thing watched, then copies
// the contact to Loops after the response (api/_lib/loops-capture.js). It
// sends no email and fires no Loops event.
//
// The venue, neighborhood and city saved are looked up here from what the page
// sent, never copied from it: this text ends up in email people receive.
// Answers { ok, saved: { venue, neighborhood, city } }, the names actually
// stored. A failed read or write is a 503, never a false success.
//
// GET (hourly cron, or ?key=<service role>) sends Loops the rows that haven't
// reached it, 25 a call. While a workflow is in the way it changes nothing and
// says which.

import capture from '../js/email-capture.js';
import { canonicalHood } from './_lib/seo.js';
import { botVerdict } from './_lib/botgate.js';
import { fetchAllRowsCached } from './_lib/fetch-all-rows.js';
import { syncContact, blockingWorkflows } from './_lib/loops-capture.js';

const { CITY_NAMES } = capture;
const TABLE = 'newsletter_subscribers';
const PER_HOUR = 20; // signups from one address
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@<>()",;:\\]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i;
// QA addresses (same rule as sql/analytics-sources-team-20261215.sql): stored
// with status 'test' and never sent to Loops.
const TEST_EMAIL = /^spotd-qa-|@([a-z0-9-]+\.)*example\.(com|org|net)$/i;

const env = () => ({
  url: process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL,
  key: process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY,
  loops: process.env.LOOPS_API_KEY,
  cron: process.env.CRON_SECRET,
});

export default async function handler(req, ctx) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 200, headers: cors() });
  const e = env();
  if (!e.url || !e.key) return json({ error: 'Not configured' }, 503);
  if (req.method === 'GET') return resync(req, e);
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if (botVerdict(req) === 'block') return json({ error: 'Forbidden' }, 403);

  let body;
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  if (!body || typeof body !== 'object') return json({ error: 'Invalid JSON' }, 400);
  // A filled hidden field is a form bot. Say yes, store nothing.
  if (body.hp) return json({ ok: true, saved: {} });

  const email = String(body.email || '').trim().toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) return json({ error: 'Invalid email' }, 400);

  try {
    const ipHash = await hashIp(req, e);
    if (await overLimit(e, ipHash)) return json({ error: 'Too many signups' }, 429);

    const where = await resolve(e, body);
    const row = {
      email,
      signup_key: where.key,
      source: String(body.path || '').replace(/[^\w\-./]/g, '').slice(0, 200) || null,
      source_type: ['venue', 'neighborhood', 'city', 'other'].includes(body.source_type) ? body.source_type : 'other',
      placement: ['inline', 'sticky', 'exit'].includes(body.placement) ? body.placement : null,
      venue_id: where.venue ? where.venue.id : null,
      venue_name: where.venue ? where.venue.name : null,
      neighborhood: where.hood ? where.hood.name : null,
      neighborhood_slug: where.hood ? where.hood.slug : null,
      city_slug: where.city,
      topics: where.venue ? ['friday_drop', 'venue_alerts'] : ['friday_drop'],
      status: TEST_EMAIL.test(email) ? 'test' : 'active',
      loops_status: TEST_EMAIL.test(email) ? 'skipped' : 'pending',
      loops_error: null,
      ip_hash: ipHash,
      updated_at: new Date().toISOString(),
    };
    // Same email, same page: refresh the row and keep the first subscribed_at.
    const r = await rest(e, `${TABLE}?on_conflict=email,signup_key&select=id`, {
      method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify(row),
    });
    if (!r.ok) throw new Error(`store ${r.status} ${(await r.text()).slice(0, 200)}`);
    const [saved] = await r.json();

    if (row.loops_status === 'pending') {
      const job = pushToLoops(e, { ...row, id: saved.id });
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job); else await job;
    }
    return json({ ok: true, saved: { venue: row.venue_name, neighborhood: row.neighborhood, city: CITY_NAMES[row.city_slug] } });
  } catch (err) {
    console.error('[email-signup]', err.message);
    return json({ error: 'Could not save' }, 503);
  }
}

// What this signup is for. A venue decides its own neighborhood and city; a
// neighborhood has to be one its city really has; anything else is the city.
async function resolve(e, body) {
  let city = Object.hasOwn(CITY_NAMES, body.city) ? body.city : 'san-diego';
  if (UUID.test(body.venue_id || '')) {
    const r = await rest(e, `venues?id=eq.${body.venue_id}&select=id,name,neighborhood,city_slug&limit=1`);
    if (!r.ok) throw new Error(`venue ${r.status}`);
    const [venue] = await r.json();
    if (venue) {
      const hood = canonicalHood(venue.neighborhood);
      return { key: `venue:${venue.id}`, venue, hood, city: Object.hasOwn(CITY_NAMES, venue.city_slug) ? venue.city_slug : city };
    }
  }
  const slug = String(body.neighborhood || '').toLowerCase();
  if (/^[a-z0-9-]{1,80}$/.test(slug)) {
    const rows = await fetchAllRowsCached(`${e.url}/rest/v1/venues?active=eq.true&city_slug=eq.${city}&select=neighborhood`, headers(e));
    for (const v of rows) {
      const hood = canonicalHood(v.neighborhood);
      if (hood && hood.slug === slug) return { key: `hood:${city}/${slug}`, hood, city };
    }
  }
  return { key: `city:${city}`, city };
}

async function pushToLoops(e, row) {
  const out = await syncContact(row, { key: e.loops, cityName: CITY_NAMES[row.city_slug] });
  if (out.loops_status !== 'synced') console.error('[email-signup] loops', out.loops_status, out.loops_error);
  const r = await rest(e, `${TABLE}?id=eq.${row.id}`, {
    method: 'PATCH', headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ ...out, loops_synced_at: out.loops_status === 'synced' ? new Date().toISOString() : null }),
  });
  if (!r.ok) console.error('[email-signup] loops status not saved:', r.status);
  return out.loops_status;
}

async function resync(req, e) {
  const manual = new URL(req.url).searchParams.get('key');
  if (!((e.cron && req.headers.get('authorization') === `Bearer ${e.cron}`) || (manual && manual === e.key))) return json({ error: 'Unauthorized' }, 401);
  if (!e.loops) return json({ error: 'LOOPS_API_KEY is not set' }, 503);
  let hits;
  try { hits = await blockingWorkflows(e.loops); }
  catch (err) { console.error('[email-signup] resync', err.message); return json({ error: `could not check workflows: ${err.message}` }, 502); }
  if (hits.length) return json({ ok: true, tried: 0, waiting_on: hits });
  // A row Loops keeps refusing drops out after three days, so it can't block the queue.
  const recent = new Date(Date.now() - 3 * 864e5).toISOString();
  const r = await rest(e, `${TABLE}?status=eq.active&or=(loops_status.in.(pending,held),and(loops_status.eq.failed,subscribed_at.gt.${recent}))&select=*&order=subscribed_at.asc&limit=25`);
  if (!r.ok) return json({ error: `read ${r.status}` }, 502);
  const rows = await r.json(), counts = {};
  for (const row of rows) { const s = await pushToLoops(e, row); counts[s] = (counts[s] || 0) + 1; }
  return json({ ok: true, tried: rows.length, ...counts });
}

async function overLimit(e, ipHash) {
  if (!ipHash) return false;
  const since = new Date(Date.now() - 3600e3).toISOString();
  const r = await rest(e, `${TABLE}?ip_hash=eq.${ipHash}&updated_at=gte.${since}&select=id&limit=${PER_HOUR}`);
  if (!r.ok) throw new Error(`limit ${r.status}`);
  return (await r.json()).length >= PER_HOUR;
}

// One-way and different every day, like the anonymous visitor id in
// api/track-event.js: enough to slow a script, useless for tracking anyone.
async function hashIp(req, e) {
  const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  if (!ip) return null;
  const data = new TextEncoder().encode(`${e.cron || e.key}|${new Date().toISOString().slice(0, 10)}|${ip}`);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
}

const headers = e => ({ apikey: e.key, Authorization: `Bearer ${e.key}` });
const rest = (e, path, init = {}) => fetch(`${e.url}/rest/v1/${path}`, {
  ...init, headers: { ...headers(e), 'Content-Type': 'application/json', ...(init.headers || {}) },
});
const cors = () => ({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
});
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors() },
});
