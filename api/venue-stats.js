// api/venue-stats.js — owner-facing listing stats for the business portal
// ("Your listing was seen N times"), design overhaul item 10, 2026-12-08.
//
// GET /api/venue-stats?venue=<uuid>   Authorization: Bearer <user access token>
//
// Every number is a COUNT of real rows in analytics_events — nothing is
// estimated, rounded or projected:
//   seen   = venue_impressions rows whose props.ids contains the venue: the
//            listing card/link was ≥50% on screen for ≥1s in the Spotd app
//            feed or on a spotd.biz page (js/impressions.js), counted at most
//            once per page load per placement.
//   opened = venue_view rows for the venue: the full listing was opened (the
//            app's venue sheet, or the /spots/<slug> page).
//   people = distinct visitor-days behind those rows (session_id is the
//            server's daily-rotating anonymous hash, so one person on three
//            days counts three times — labelled as such in the portal).
// Bot / blocked user agents are excluded with the same patterns as the
// admin-side _ae_bot_bucket() SQL function, so these match the admin
// Venues report. Window: the last 30 days, clamped to when tracking began.
//
// Plans: the view counts above are free for every claimed listing. Pro and
// Managed venues also get `full` (saves, directions taps, check-ins in the same
// window). The plan is read here, server-side: a free venue's response says
// full: null and none of those rows are read.
//   saves      = favorites rows for the venue added in the window (+ total now)
//   directions = venue_directions rows: someone tapped Directions in the app
//   check_ins  = check_ins rows with a user behind them
//
// Auth: the owner, an approved claimant or the admin (api/_lib/venue-access.js).
// Reads use the service key server-side only — never sent to the browser.
//
// The ONE estimated figure (Items 16–17) is `savings_shown`: this calendar
// month's user check-ins at the venue on its happy-hour days × the venue's
// standard-visit basket for that weekday (js/savings.js venueBasket: 3 drinks
// + 1 appetizer where food is discounted). The per-drink number comes from the
// venue's verified menu prices, else its listed deal, else the city average
// (`tier` says which, so the portal can say so). Null — and the portal omits
// the line — when there are no check-ins or no saving data at all.

export const config = { runtime: 'edge' };

import schedule from '../js/schedule.js';
import savings from '../js/savings.js';
import plans from '../js/plans.js';
import { demoIds, dropDemo } from './_lib/demo.js';
import { UUID_RE, userFromToken, canManageVenue } from './_lib/venue-access.js';
const { CITY_TZ, normDaysAbbrev } = schedule;
const { venueBasket, avgMap, BASKET_DRINKS } = savings;
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Calendar month to date in the venue's city: { first: 'YYYY-MM-01', label }.
function cityMonth(citySlug, now) {
  const tz = CITY_TZ[citySlug] || 'America/Los_Angeles';
  const parts = {};
  new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit' }).formatToParts(now).forEach(p => { parts[p.type] = p.value; });
  const label = new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'long' }).format(now);
  return { first: `${parts.year}-${parts.month}-01`, label };
}

// savings_shown for a venue, or null when it can't honestly be computed.
function savingsShown(venue, checkIns, now, avg) {
  if (!venue || !Array.isArray(checkIns) || !checkIns.length) return null;
  const v = { ...venue, days: normDaysAbbrev(venue.days) };
  let total = 0, counted = 0, best = 0, tier = null, food = 0;
  const RANK = { verified: 3, listed: 2, estimate: 1 };
  for (const ci of checkIns) {
    const d = new Date(String(ci.date) + 'T12:00:00Z');
    if (isNaN(d)) continue;
    // Only days the venue's happy hour runs (days[]), when it lists them.
    if (v.days && v.days.length && !v.days.includes(DOW[d.getUTCDay()])) continue;
    const b = venueBasket(v, d.getUTCDay(), avg);
    if (!b) continue;
    total += b.amount;
    counted++;
    if (b.per_drink > best) best = b.per_drink;
    if (b.food > food) food = b.food;
    if (!tier || RANK[b.tier] < RANK[tier]) tier = b.tier; // report the weakest source used
  }
  if (!counted || !(total > 0)) return null;
  const m = cityMonth(venue.city_slug, now);
  return { amount: Math.round(total * 100) / 100, check_ins: counted, per_drink: best, drinks: BASKET_DRINKS, food, tier, month: m.label, from: m.first, estimate: true };
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};
// First venue_impressions / venue_view row ever recorded (js/impressions.js
// shipped 2026-11-07). Windows never reach back before real data exists.
export const TRACKING_START = '2026-11-07T17:35:00Z';
export const WINDOW_DAYS = 30;
const BOT_RE = /(googlebot|bingbot|slurp|duckduckbot|baiduspider|yandexbot|sogou|exabot|oai-searchbot|chatgpt-user|gptbot|perplexitybot|perplexity-user|claudebot|claude-searchbot|claude-user|google-extended|applebot-extended|applebot)/i;
const BLOCKED_RE = /(python-requests|scrapy|aiohttp|httpx\/|wget|curl|go-http-client|\bjava\/\b|libwww-perl|httpunit|nutch|mj12bot|ahrefsbot|semrushbot|dotbot|petalbot|bytespider|serpstat|dataforseo)/i;

// Mirror of public._ae_bot_bucket(): only 'human' rows count.
export function isHumanUA(ua) {
  if (ua == null) return false;
  if (!String(ua).trim()) return false;
  if (BOT_RE.test(ua) || BLOCKED_RE.test(ua)) return false;
  return true;
}

// Pure aggregation over fetched rows (exported for tests).
export function summarize(rows, venueId, fromIso, toIso) {
  const out = { seen: 0, seen_people: 0, seen_app: 0, seen_site: 0, opened: 0, opened_people: 0, directions: 0, daily: [] };
  const seenP = new Set(), openP = new Set(), days = new Map();
  const from = new Date(fromIso), to = new Date(toIso);
  for (let d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate())); d <= to; d = new Date(d.getTime() + 86400000)) {
    const k = d.toISOString().slice(0, 10);
    days.set(k, { date: k, seen: 0, opened: 0 });
  }
  for (const r of rows || []) {
    if (!isHumanUA(r.user_agent)) continue;
    const t = new Date(r.created_at);
    if (!(t >= from && t < to)) continue;
    const p = r.props || {};
    const day = days.get(t.toISOString().slice(0, 10));
    if (r.event_name === 'venue_impressions') {
      if (!Array.isArray(p.ids) || !p.ids.includes(venueId)) continue;
      out.seen++;
      if (r.session_id) seenP.add(r.session_id);
      if (String(p.src || '').startsWith('app')) out.seen_app++; else out.seen_site++;
      if (day) day.seen++;
    } else if (r.event_name === 'venue_view') {
      if (p.id !== venueId) continue;
      out.opened++;
      if (r.session_id) openP.add(r.session_id);
      if (day) day.opened++;
    } else if (r.event_name === 'venue_directions') {
      if (p.id === venueId) out.directions++;
    }
  }
  out.seen_people = seenP.size;
  out.opened_people = openP.size;
  out.daily = [...days.values()];
  return out;
}

export default async function handler(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 200, headers: CORS });
  if (req.method !== 'GET') return json({ error: 'Method not allowed' }, 405);

  const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const SERVICE = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SUPABASE_URL || !SERVICE) {
    console.error('[venue-stats] missing SUPABASE_URL / SUPABASE_SERVICE_KEY');
    return json({ error: 'Missing server configuration' }, 500);
  }

  const venueId = new URL(req.url).searchParams.get('venue') || '';
  if (!UUID_RE.test(venueId)) return json({ error: 'venue (uuid) required' }, 400);

  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return json({ error: 'Unauthorized' }, 401);
  const user = await userFromToken(SUPABASE_URL, SERVICE, token);
  if (!user) return json({ error: 'Unauthorized' }, 401);

  const svc = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` };
  const vRes = await fetch(`${SUPABASE_URL}/rest/v1/venues?id=eq.${venueId}&select=id,name,owner_id,active,plan_tier,city_slug,deals,days,hours,savings_profile`, { headers: svc });
  const venue = vRes.ok ? (await vRes.json())[0] : null;
  if (!venue) return json({ error: 'Venue not found' }, 404);

  if (!(await canManageVenue(SUPABASE_URL, SERVICE, token, user, venue))) return json({ error: 'Forbidden' }, 403);
  const paid = plans.isPaid(venue);

  const now = new Date();
  const windowStart = new Date(now.getTime() - WINDOW_DAYS * 86400000);
  const from = windowStart < new Date(TRACKING_START) ? new Date(TRACKING_START) : windowStart;
  const fromIso = from.toISOString(), toIso = now.toISOString();

  // Page through every matching row (Range, 1000/page) — never a capped sample.
  const filter = `event_name=in.(venue_impressions,venue_view${paid ? ',venue_directions' : ''})` +
    `&created_at=gte.${encodeURIComponent(fromIso)}&created_at=lt.${encodeURIComponent(toIso)}` +
    `&or=(props->>id.eq.${venueId},props->ids.cs.${encodeURIComponent(`["${venueId}"]`)})`;
  const rows = [];
  for (let off = 0; ; off += 1000) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/analytics_events?select=event_name,user_agent,session_id,created_at,props&${filter}&order=created_at.asc`,
      { headers: { ...svc, Range: `${off}-${off + 999}`, 'Range-Unit': 'items' } });
    if (!r.ok) {
      console.error('[venue-stats] analytics_events read failed', r.status, await r.text().catch(() => ''));
      return json({ error: 'Stats unavailable' }, 502);
    }
    const page = await r.json();
    rows.push(...page);
    if (page.length < 1000) break;
    if (off > 200000) break; // hard safety stop; far above any venue's volume
  }

  const { directions, ...s } = summarize(rows, venueId, fromIso, toIso);

  // Full analytics (Pro + Managed). A failed read makes that one figure null,
  // which the portal shows as "couldn't load", never as 0.
  let full = null;
  if (paid) {
    // Every row, 1000 at a time; null if any page fails.
    const read = async path => {
      const all = [];
      try {
        for (let off = 0; ; off += 1000) {
          const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}&order=id.asc`, { headers: { ...svc, Range: `${off}-${off + 999}`, 'Range-Unit': 'items' } });
          if (!r.ok) return null;
          const page = await r.json();
          all.push(...page);
          if (page.length < 1000) return all;
        }
      } catch { return null; }
    };
    const [favs, cis, demo] = await Promise.all([
      read(`favorites?item_type=eq.venue&item_id=eq.${venueId}&select=user_id,created_at`),
      read(`check_ins?venue_id=eq.${venueId}&user_id=not.is.null&created_at=gte.${encodeURIComponent(fromIso)}&select=user_id`),
      demoIds(SUPABASE_URL, SERVICE),
    ]);
    const real = rows => (rows && demo ? dropDemo(rows, 'user_id', demo, true) : null);
    const saved = real(favs), checked = real(cis);
    full = {
      saves: saved ? saved.filter(f => new Date(f.created_at) >= from).length : null,
      saves_total: saved ? saved.length : null,
      directions,
      check_ins: checked ? checked.length : null,
    };
  }

  // Item 16 layer 3: estimated savings shown to this venue's guests this month.
  // Any failure omits the line rather than failing the panel.
  let savings_shown = null;
  try {
    const month = cityMonth(venue.city_slug, now);
    const ciRes = await fetch(`${SUPABASE_URL}/rest/v1/check_ins?venue_id=eq.${venueId}&user_id=not.is.null&date=gte.${month.first}&select=date,user_id&limit=5000`, { headers: svc });
    let avg = {};
    const aRes = await fetch(`${SUPABASE_URL}/rest/v1/savings_city_averages?select=city_slug,category,avg_saving&city_slug=eq.${encodeURIComponent(venue.city_slug)}`, { headers: svc });
    if (aRes.ok) avg = avgMap(await aRes.json(), venue.city_slug);
    if (ciRes.ok) savings_shown = savingsShown(venue, dropDemo(await ciRes.json(), 'user_id', await demoIds(SUPABASE_URL, SERVICE), true), now, avg);
  } catch (e) { console.error('[venue-stats] savings_shown failed', e && e.message); }

  return json({
    savings_shown,
    venue_id: venueId,
    venue_active: venue.active !== false,
    plan_tier: plans.tierOf(venue),
    full,
    window_days: WINDOW_DAYS,
    from: fromIso,
    to: toIso,
    clamped_to_tracking_start: from.getTime() !== windowStart.getTime(),
    ...s,
  }, 200, { 'Cache-Control': 'private, no-store' });
}

function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', ...CORS, ...extra } });
}
