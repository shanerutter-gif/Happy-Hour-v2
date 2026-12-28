export const config = { runtime: 'edge' };

import { slugify, canonicalHood, isHoodAlias, hasHappyHourSignal } from './_lib/seo.js';
import { botGate } from './_lib/botgate.js';
import { serviceUnavailableResponse } from './_lib/fetch-all-rows.js';
import { isPro, proBadge, featuredFirst } from './_lib/plan-badge.js';
import capture from '../js/email-capture.js';
// Canonical day/timezone helpers, shared with the app (js/schedule.js —
// the same module api/spots.js imports). venues.days arrives in mixed
// formats ("Mon", "Monday", lowercase), so every day comparison must go
// through normDaysAbbrev; raw includes() matching silently dropped ~half
// the venues from day-filtered views.
import schedule from '../js/schedule.js';
const { normDaysAbbrev, schedNormDay, zonedNow } = schedule;

// Canonical host — www serves 200, the apex redirects. Keep canonical / og:url /
// JSON-LD on www so Google indexes the served URL rather than the redirect.
const SITE_URL = 'https://www.spotd.biz';

/* ── helpers ─────────────────────────────────────── */

function esc(s) {
  if (!s) return '';
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function cityName(slug) {
  return (slug || '').replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function teaser(deals, max = 80) {
  if (!deals || !deals.length) return '';
  const d = String(deals[0]);
  return d.length > max ? d.slice(0, max - 3).trimEnd() + '…' : d;
}

const DAYS = [
  { q: 'monday',    abbr: 'Mon', label: 'Monday' },
  { q: 'tuesday',   abbr: 'Tue', label: 'Tuesday' },
  { q: 'wednesday', abbr: 'Wed', label: 'Wednesday' },
  { q: 'thursday',  abbr: 'Thu', label: 'Thursday' },
  { q: 'friday',    abbr: 'Fri', label: 'Friday' },
  { q: 'saturday',  abbr: 'Sat', label: 'Saturday' },
  { q: 'sunday',    abbr: 'Sun', label: 'Sunday' }
];

function hourLabel(h) {
  const ap = h >= 12 ? 'pm' : 'am';
  let hh = h % 12; if (hh === 0) hh = 12;
  return hh + ap;
}

/* ── Quick-answer stats (computed, never hardcoded) ──
   The block at the top of the city/neighborhood pages answers the three
   facts searchers (and AI answer engines) lift from competitor pages:
   how many spots run happy hour on the focus day, how many are still on
   after 5 PM, and the day's lowest listed deal price. Every number is
   computed from the venues already fetched for the page. Deal strings
   that name specific weekdays are only counted for those days — a
   Monday-only price must never headline Wednesday's block. */

const DAY_ABBRS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// Normalized happy-hour days for a venue: mixed stored formats collapse
// to Mon..Sun codes; a "daily" token expands to all seven days.
function venueDayAbbrs(v) {
  const raw = Array.isArray(v.days) ? v.days : [];
  if (raw.some(d => schedNormDay(d) === 'DAILY')) return DAY_ABBRS;
  return normDaysAbbrev(raw) || [];
}

const DAY_TOKEN_RE = /\b(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)s?\b/gi;
const DAY_RANGE_RE = /\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\s*(?:-|–|—)\s*(mon|tue|wed|thu|fri|sat|sun)[a-z]*/gi;

// Weekdays a single deal string explicitly names (ranges expanded), as a
// Set of Mon..Sun codes — or null when the string names no day, in which
// case it is treated as applying to every happy-hour day.
function dealDayAbbrs(s) {
  const str = String(s || '');
  if (/\bdaily\b|\bevery day\b/i.test(str)) return new Set(DAY_ABBRS);
  const found = new Set();
  const rest = str.replace(DAY_RANGE_RE, (full, a, b) => {
    let i = DAY_ABBRS.indexOf(a.charAt(0).toUpperCase() + a.slice(1, 3).toLowerCase());
    const end = DAY_ABBRS.indexOf(b.charAt(0).toUpperCase() + b.slice(1, 3).toLowerCase());
    if (i >= 0 && end >= 0) {
      for (let n = 0; n < 7; n++) { found.add(DAY_ABBRS[i]); if (i === end) break; i = (i + 1) % 7; }
    }
    return ' ';
  });
  for (const m of rest.matchAll(DAY_TOKEN_RE)) {
    const ab = schedNormDay(m[0]);
    if (ab && ab !== 'DAILY') found.add(ab);
  }
  return found.size ? found : null;
}

// A happy-hour window ("4–6pm", "5 PM – 7 PM") parsed to minutes since
// midnight. The end marker must carry its own am/pm; the start inherits
// it unless that yields an implausible duration, in which case the
// flipped marker is tried (late-night windows like "11–2am"). Returns
// { start, end, len } or null when no unambiguous range is present.
const HH_RANGE_RE = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|–|—|to)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i;
function toMins(h, min, ap) {
  h = parseInt(h, 10); min = min ? parseInt(min, 10) : 0;
  if (min > 59 || h < 1 || h > 12) return null;
  if (ap === 'pm' && h !== 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  return h * 60 + min;
}
function hhWindow(dealStr) {
  const m = String(dealStr || '').match(HH_RANGE_RE);
  if (!m) return null;
  const endAp = m[6].toLowerCase();
  const end = toMins(m[4], m[5], endAp);
  if (end === null) return null;
  const startAps = m[3] ? [m[3].toLowerCase()] : [endAp, endAp === 'pm' ? 'am' : 'pm'];
  for (const ap of startAps) {
    const start = toMins(m[1], m[2], ap);
    if (start === null) continue;
    let len = end - start;
    if (len <= 0) len += 24 * 60;
    if (len > 0 && len <= 8 * 60) return { start, end, len };
  }
  return { start: null, end, len: null };
}

const PRICE_RE = /\$\s?(\d+(?:\.\d{1,2})?)/g;

// All valid listed prices in one deal string (same guards as the
// quick-answer stat: "$X off" discounts and "$A–B" ranges are not
// prices, and neither is "save $X").
function dealPrices(s) {
  const out = [];
  for (const m of String(s || '').matchAll(PRICE_RE)) {
    const tail = s.slice(m.index + m[0].length, m.index + m[0].length + 8).toLowerCase();
    if (/^\s*(-\s*\$?\d|off\b)/.test(tail)) continue;
    const head = s.slice(Math.max(0, m.index - 6), m.index).toLowerCase();
    if (/save\s*$/.test(head)) continue;
    const val = parseFloat(m[1]);
    if (val > 0) out.push(val);
  }
  return out;
}

// One venue's happy-hour picture for one weekday, from its deal strings
// that apply to that day: window (longest parseable), lowest price,
// priced-deal count, and the window string to display.
function analyzeVenueDay(v, focusAbbr) {
  let win = null, winText = '', endMax = null, lowest = null, pricedCount = 0;
  for (const d of (v.deals || [])) {
    const s = String(d || '');
    const dd = dealDayAbbrs(s);
    if (dd && !dd.has(focusAbbr)) continue;
    if (/happy/i.test(s)) {
      const w = hhWindow(s);
      if (w) {
        if (endMax === null || w.end > endMax) endMax = w.end;
        if (win === null || (w.len || 0) > (win.len || 0)) { win = w; winText = s; }
      }
    }
    const prices = dealPrices(s);
    if (prices.length) {
      pricedCount++;
      const lp = Math.min(...prices);
      if (lowest === null || lp < lowest) lowest = lp;
    }
  }
  return { win, winText, endMax, lowest, pricedCount };
}

// Stats for one weekday over a venue pool. after5 counts only venues
// whose window end is actually parseable (a floor, never an estimate);
// lowest is the cheapest listed deal price that applies to the day.
function focusDayStats(focusPool, focusAbbr) {
  let after5 = 0;
  let lowest = null;
  for (const v of focusPool) {
    const a = analyzeVenueDay(v, focusAbbr);
    if (a.endMax !== null && a.endMax > 17 * 60) after5++;
    if (a.lowest !== null && (!lowest || a.lowest < lowest.price)) lowest = { price: a.lowest, venue: v };
  }
  return { total: focusPool.length, after5, lowest };
}

// "Mon, Tue, Wed, Thu, Fri" → "Mon–Fri"; non-consecutive days stay a list.
function daysLabel(abbrs) {
  if (!abbrs.length) return '';
  if (abbrs.length === 7) return 'Every day';
  const idx = abbrs.map(a => DAY_ABBRS.indexOf(a)).filter(i => i >= 0).sort((x, y) => x - y);
  const parts = [];
  let runStart = idx[0], prev = idx[0];
  const flush = () => {
    if (prev - runStart >= 2) parts.push(`${DAY_ABBRS[runStart]}–${DAY_ABBRS[prev]}`);
    else if (prev - runStart === 1) parts.push(DAY_ABBRS[runStart], DAY_ABBRS[prev]);
    else parts.push(DAY_ABBRS[runStart]);
  };
  for (let i = 1; i < idx.length; i++) {
    if (idx[i] === prev + 1) { prev = idx[i]; continue; }
    flush(); runStart = prev = idx[i];
  }
  flush();
  return parts.join(', ');
}

function priceLabel(p) {
  return Number.isInteger(p) ? `$${p}` : `$${p.toFixed(2)}`;
}

/* ── Editorial intros (2026-12-23) ───────────────────
   A page listed here swaps the shared template intro for one about its own
   mix of venues. Every number and name is computed from the venues the page
   lists, and a sentence whose facts aren't in the data is left out, so the
   copy can't go stale. Title, meta, canonical, JSON-LD and ?day= views are
   untouched. To revert a page, delete its key. Log changes in
   docs/seo-change-log.md. */
const EDITORIAL_INTROS = {
  'san-diego/north-park': [
    { is: 'is a brewery', are: 'are breweries', test: v => /brew|beer company/i.test(`${v.name} ${v.cuisine || ''}`) },
    { is: 'is a cocktail bar or lounge', are: 'are cocktail bars or lounges', test: v => /cocktail bar|lounge/i.test(v.cuisine || '') },
  ],
  'san-diego/gaslamp-quarter': [
    { is: 'is a steakhouse', are: 'are steakhouses', test: v => /steakhouse/i.test(v.name) },
    { is: 'is a rooftop', are: 'are rooftops', test: v => /rooftop/i.test(v.name) },
  ],
};

function joinNames(names) {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// Paragraphs (HTML) for a page in EDITORIAL_INTROS, or null to use the template.
function editorialIntro({ key, area, cityLabel, pool, rank }) {
  const groups = EDITORIAL_INTROS[key];
  if (!groups || !pool.length) return null;
  const lines = v => (v.deals || []).map(d => String(d || ''));
  // Never name a spot whose own listing says it has no happy hour.
  const nameable = pool.filter(v => !lines(v).some(d => /\bno (traditional )?happy hour/i.test(d)));
  const named = list => `${list.length > 4 ? 'including ' : ''}${joinNames(list.slice(0, list.length > 4 ? 3 : 4).map(v => esc(v.name)))}`;
  const out = [];

  let p1 = `${esc(area)} has <strong>${pool.length}</strong> happy hour ${pool.length === 1 ? 'spot' : 'spots'} on Spotd right now${rank ? `, the ${rank} of any ${esc(cityLabel)} neighborhood` : ''}.`;
  for (const g of groups) {
    const hits = nameable.filter(g.test);
    if (hits.length > 1) p1 += ` ${hits.length} ${g.are}${hits.length > 4 ? ', ' : ': '}${named(hits)}.`;
    else if (hits.length) p1 += ` One ${g.is}: ${esc(hits[0].name)}.`;
  }
  out.push(p1);

  // Times: only spots whose happy-hour line gives a window we can read.
  const windows = nameable
    .map(v => lines(v).filter(d => /happy/i.test(d)).map(hhWindow).filter(w => w && w.start !== null))
    .filter(ws => ws.length);
  if (windows.length >= 5) {
    const tally = {};
    windows.forEach(ws => { const h = Math.floor(Math.min(...ws.map(w => w.start)) / 60); tally[h] = (tally[h] || 0) + 1; });
    const top = Object.keys(tally).sort((a, b) => tally[b] - tally[a] || a - b)[0];
    const late = windows.filter(ws => ws.some(w => w.end > 17 * 60 || w.end < w.start)).length;
    const sat = pool.filter(v => venueDayAbbrs(v).includes('Sat')).length;
    const sun = pool.filter(v => venueDayAbbrs(v).includes('Sun')).length;
    out.push(`Of the ${windows.length} that list a happy hour time, ${tally[top]} start in the ${hourLabel(Number(top))} hour${late ? ` and ${late} ${late === 1 ? 'is' : 'are'} still going after 5pm` : ''}.${sat && sun ? ` It isn't only a weekday thing: ${sat} run one on Saturday and ${sun} on Sunday.` : ''}`);
  }

  const lateNight = nameable.filter(v => lines(v).some(d => /late[- ]night/i.test(d) && /happy hour|\bhh\b/i.test(d)));
  const barOnly = nameable.filter(v => lines(v).some(d => /\bbar only\b|\(bar & lounge\)/i.test(d)));
  const tips = [];
  if (lateNight.length > 1) tips.push(`Out later? Look at ${named(lateNight).replace(/^including /, '')}, which list a late-night happy hour.`);
  if (barOnly.length > 1) tips.push(`At ${named(barOnly).replace(/^including /, '')} the deal is for the bar area, so check before you take a table.`);
  if (tips.length) out.push(tips.join(' '));
  return out;
}

/* ── Supabase fetch ──────────────────────────────── */

// Fail loud (2026-10-17, SEO cliff fix): this used to return [] on any fetch
// failure, so a Supabase flake rendered a real city page with an empty venue
// list — HTTP 200 thin content, a soft-404 on the top impressions pages.
// Now: bounded retries, then THROW; the handler answers a retryable 503.
// An empty array from here therefore means the city genuinely has no
// photo'd venues, and only that renders the 404 page below.
async function fetchCityVenues(supabaseUrl, serviceKey, city) {
  const url = `${supabaseUrl}/rest/v1/venues?active=eq.true&photo_url=not.is.null&city_slug=eq.${encodeURIComponent(city)}&select=id,name,neighborhood,address,deals,hours,days,cuisine,photo_url,google_rating,last_verified_at,url,has_happy_hour,plan_tier&order=name.asc`;
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise(r => setTimeout(r, attempt === 1 ? 200 : 600));
    try {
      const res = await fetch(url, {
        headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }
      });
      if (!res.ok) { lastErr = new Error(`HTTP ${res.status}`); continue; }
      const rows = await res.json();
      if (!Array.isArray(rows)) { lastErr = new Error('response body was not a JSON array'); continue; }
      return rows;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`city venues fetch failed for ${city} after 3 attempts` + (lastErr ? `: ${lastErr.message}` : ''));
}

function notFound() {
  return new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Page Not Found — Spotd</title><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><link rel="stylesheet" href="/css/style.css"><link rel="stylesheet" href="/css/blog.css"></head><body style="background:var(--bg);display:flex;flex-direction:column;min-height:100vh"><nav class="blog-nav"><a href="/" class="nav-brand"><img src="/spotd_logo_v5.png" alt="Spotd" class="nav-logo-img" onerror="this.style.display='none'"></a><div class="blog-nav-links"><a href="/" class="blog-nav-cta">Open Spotd</a></div></nav><div style="flex:1;display:flex;align-items:center;justify-content:center;text-align:center;padding:40px"><div><div style="font-size:48px;margin-bottom:16px">🍹</div><h1 style="font-family:'Cabinet Grotesk',sans-serif;font-size:24px;color:var(--ink);margin-bottom:8px">Nothing here yet</h1><p style="color:var(--muted);margin-bottom:20px">We don't have a happy hour guide for this area yet.</p><a href="/spots" style="color:var(--coral);font-weight:600;text-decoration:none">Browse all spots →</a></div></div></body></html>`, {
    status: 404,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=60' }
  });
}

/* ── Handler ─────────────────────────────────────── */

export default async function handler(req) {
  const blocked = botGate(req);
  if (blocked) return blocked;
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey  = process.env.SUPABASE_SERVICE_KEY;
  if (!supabaseUrl || !serviceKey) return new Response('Server configuration error', { status: 500 });

  const reqUrl = new URL(req.url);
  const city = (reqUrl.searchParams.get('city') || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
  const hoodSlug = (reqUrl.searchParams.get('neighborhood') || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
  const dayParam = (reqUrl.searchParams.get('day') || '').toLowerCase();
  const activeDay = DAYS.find(d => d.q === dayParam) || null;

  if (!city) return notFound();

  try {
    let venues;
    try {
      venues = await fetchCityVenues(supabaseUrl, serviceKey, city);
    } catch (err) {
      // Fetch failure is NOT an empty city — answer 503 (retryable) rather
      // than rendering an empty page (soft-404) or a misleading 404.
      console.error('[happy-hour] venue fetch failed:', err.message);
      return serviceUnavailableResponse();
    }
    // Happy-hour hubs list only venues with real happy-hour data — the rest
    // (menu notes imported as "deals") would make every count and "Recent
    // deals" line here a false claim. sitemap-cities.js mirrors this filter.
    venues = venues.filter(hasHappyHourSignal);
    if (!venues.length) return notFound();

    const cityNameStr = cityName(city);

    // Distinct neighborhoods in this city, canonicalized: freeform variants
    // ("Gaslamp" vs "Gaslamp Quarter", "PB" vs "Pacific Beach") collapse to
    // one canonical slug so we never render duplicate thin neighborhood pages.
    // Unmapped variants are kept as-is (logged once per request) so no venue
    // data is silently dropped — admin can map them later in _lib/seo.js.
    const hoodMap = {};
    const loggedHoods = new Set();
    for (const v of venues) {
      const n = v.neighborhood;
      if (!n) continue;
      const canon = canonicalHood(n);
      if (!canon) continue;
      if (!canon.mapped && !loggedHoods.has(canon.slug)) {
        loggedHoods.add(canon.slug);
        console.log(`[seo-recovery] unmapped neighborhood variant: "${n}" (city: ${city})`);
      }
      if (!hoodMap[canon.slug]) hoodMap[canon.slug] = { name: canon.name, slug: canon.slug, count: 0 };
      hoodMap[canon.slug].count++;
    }
    const neighborhoods = Object.values(hoodMap).sort((a, b) => b.count - a.count);

    // Resolve neighborhood filter. Alias slugs (e.g. /gaslamp, /pb) 301 to the
    // canonical page (/gaslamp-quarter, /pacific-beach) so link equity
    // consolidates on one URL per neighborhood. ?day= is preserved.
    let target = null;
    if (hoodSlug) {
      if (isHoodAlias(hoodSlug)) {
        const canonSlug = canonicalHood(hoodSlug).slug;
        if (neighborhoods.some(x => x.slug === canonSlug)) {
          const dest = `${SITE_URL}/happy-hour/${city}/${canonSlug}${activeDay ? `?day=${activeDay.q}` : ''}`;
          return new Response(null, {
            status: 301,
            headers: { Location: dest, 'Cache-Control': 'public, s-maxage=86400' }
          });
        }
      }
      target = neighborhoods.find(n => n.slug === hoodSlug);
      if (!target) return notFound();
    }

    // Apply filters (neighborhood match is on the canonical slug).
    let pool = target
      ? venues.filter(v => { const c = canonicalHood(v.neighborhood); return c && c.slug === target.slug; })
      : venues;
    const dayPool = activeDay ? pool.filter(v => venueDayAbbrs(v).includes(activeDay.abbr)) : pool;
    const count = dayPool.length;
    // Spotd Pro / Managed venues get the Featured block at the top of their
    // neighborhood page (and its ?day= views) and lead its list; the city page
    // keeps its order. The intro, stats, "best" ranking and FAQ are still
    // computed from the plain pool, so a paid plan never changes what the page
    // says is best. With no paid venue the page is exactly as it was.
    const listPool = target ? featuredFirst(dayPool) : dayPool;
    const featured = target ? listPool.filter(isPro) : [];

    const displayArea = target ? `${target.name}, ${cityNameStr}` : cityNameStr;
    const shortArea = target ? target.name : cityNameStr;

    // URLs. `basePath` (absolute, www) backs the canonical/og tags; `basePathRel`
    // (relative) backs the on-page <a href> nav so every internal link is a plain
    // crawlable relative anchor that resolves to the current (www) host.
    const basePath = target ? `${SITE_URL}/happy-hour/${city}/${target.slug}` : `${SITE_URL}/happy-hour/${city}`;
    const basePathRel = target ? `/happy-hour/${city}/${target.slug}` : `/happy-hour/${city}`;
    const canonical = activeDay ? `${basePath}?day=${activeDay.q}` : basePath;

    // Headings / meta.
    const h1 = activeDay
      ? `${activeDay.label} Happy Hours in ${displayArea}`
      : `The Best Happy Hours in ${displayArea}`;
    const title = `${h1} (2026) | Spotd`;

    // ── Unique, data-driven intro copy ──
    const sampleNames = dayPool.slice(0, 4).map(v => v.name);
    const sampleDeals = dayPool.filter(v => v.deals && v.deals.length).slice(0, 3).map(v => `${v.deals[0]} at ${v.name}`);
    const ogImage = (dayPool.find(v => v.photo_url) || {}).photo_url || `${SITE_URL}/icons/icon-512.png`;

    const introP1 = activeDay
      ? `There ${count === 1 ? 'is' : 'are'} <strong>${count}</strong> ${count === 1 ? 'spot' : 'spots'} on Spotd known to run happy hour on <strong>${activeDay.label}</strong> in ${esc(displayArea)} right now${target ? '' : `, spread across ${neighborhoods.length} neighborhoods`}.`
      : `${shortArea} has <strong>${pool.length}</strong> happy hour ${pool.length === 1 ? 'spot' : 'spots'} on Spotd right now${target ? '' : `, across ${neighborhoods.length} neighborhoods`} — from dive-bar well drinks to half-price oysters.`;
    const introP2 = sampleNames.length
      ? `Standouts include ${sampleNames.map(n => esc(n)).join(', ')}${count > sampleNames.length ? ` and ${count - sampleNames.length} more` : ''}. ${sampleDeals.length ? `Recent deals: ${esc(sampleDeals[0])}${sampleDeals[1] ? `; ${esc(sampleDeals[1])}` : ''}.` : ''}`
      : '';
    // Two pages carry their own intro (EDITORIAL_INTROS); every other page,
    // and every ?day= view, keeps the template above.
    let editorial = null;
    if (target && !activeDay) {
      const tied = neighborhoods.filter(n => n.count === target.count).length > 1;
      const ahead = neighborhoods.filter(n => n.count > target.count).length;
      const rank = tied ? '' : (['most', 'second-most', 'third-most'][ahead] || '');
      editorial = editorialIntro({ key: `${city}/${target.slug}`, area: target.name, cityLabel: cityNameStr, pool, rank });
    }
    const introP3 = `Tap any spot below for its full deal list, hours, reviews and map. Happy hour times change often, so always verify directly with the venue before you head out.`;

    const metaDesc = `${count}${count >= 50 ? '+' : ''} ${activeDay ? activeDay.label + ' ' : ''}happy hour spots in ${displayArea}. Deals, hours, maps and reviews — find tonight's spot on Spotd.`;

    // ── Page-level freshness stamp ──
    // The most recent venue verification in the data behind this page
    // (venues.last_verified_at, maintained by the verification lane).
    // A real max from the data — never a fabricated "today".
    let verifiedStamp = '';
    const lvMax = pool.reduce((mx, v) => (v.last_verified_at && (!mx || v.last_verified_at > mx) ? v.last_verified_at : mx), null);
    if (lvMax) {
      const lvDate = new Date(lvMax).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      verifiedStamp = `<p class="hh-verified">Happy hour data verified as of ${esc(lvDate)} — Spotd checks deals against venues' own listings; each spot below shows its own verified date.</p>`;
    }

    // ── Quick-answer block ──
    // Focus day = the filtered day when one is selected, else TODAY in the
    // city's own timezone (zonedNow; the edge runs UTC, so a bare
    // new Date() would roll the day over hours early for US cities).
    const nowInfo = zonedNow(city);
    const todayAbbr = nowInfo ? nowInfo.dayName : null;
    const focusDay = activeDay || (todayAbbr ? DAYS.find(d => d.abbr === todayAbbr) : null);
    const focusPool = activeDay ? dayPool
      : (todayAbbr ? pool.filter(v => venueDayAbbrs(v).includes(todayAbbr)) : pool);
    let quickHtml = '';
    if (focusDay && focusPool.length) {
      const stats = focusDayStats(focusPool, focusDay.abbr);
      const isToday = todayAbbr !== null && focusDay.abbr === todayAbbr;
      const whenTitle = isToday ? `today (${focusDay.label})` : `on ${focusDay.label}s`;
      const whenInline = isToday ? 'today' : `on ${focusDay.label}s`;
      const lines = [
        `<li><strong>${stats.total} ${stats.total === 1 ? 'spot' : 'spots'}</strong> run happy hour ${whenInline} in ${esc(shortArea)}</li>`
      ];
      if (stats.after5 > 0) {
        lines.push(`<li><strong>${stats.after5}</strong> of them are still on after 5 PM</li>`);
      }
      if (stats.lowest) {
        lines.push(`<li>Lowest listed price ${whenInline}: <strong>${priceLabel(stats.lowest.price)}</strong> at <a href="/spots/${slugify(stats.lowest.venue.name)}">${esc(stats.lowest.venue.name)}</a></li>`);
      }
      quickHtml = `<div class="hh-quick"><div class="hh-quick-title">Happy hour in ${esc(displayArea)} — ${whenTitle}</div><ul class="hh-quick-list">${lines.join('')}</ul></div>`;
    }

    // ── Ranked lead module ──
    // "Best" here is data-generated, never editorial: most priced deals
    // for the focus day first, then longest window, then lowest price.
    // The full A–Z index stays below — this module is the answer-first
    // lead the listicles and 5ish win clicks with, and it gives the
    // strongest venue pages a prominent internal link from the hub.
    let bestHtml = '';
    if (focusDay && focusPool.length) {
      const ranked = focusPool
        .map(v => ({ v, a: analyzeVenueDay(v, focusDay.abbr) }))
        .filter(x => x.a.pricedCount > 0 || x.a.win)
        .sort((x, y) =>
          (y.a.pricedCount - x.a.pricedCount) ||
          ((y.a.win && y.a.win.len) || 0) - ((x.a.win && x.a.win.len) || 0) ||
          ((x.a.lowest === null ? Infinity : x.a.lowest) - (y.a.lowest === null ? Infinity : y.a.lowest)) ||
          x.v.name.localeCompare(y.v.name))
        .slice(0, 8);
      if (ranked.length >= 3) {
        const cards = ranked.map(({ v, a }) => {
          const slug = slugify(v.name);
          const metaBits = [];
          if (!target && v.neighborhood) metaBits.push(esc(v.neighborhood));
          const dl = daysLabel(venueDayAbbrs(v));
          if (dl) metaBits.push(esc(dl));
          const dealLine = a.winText ? teaser([a.winText]) : teaser(v.deals);
          const statBits = [];
          if (a.pricedCount) statBits.push(`${a.pricedCount} priced ${a.pricedCount === 1 ? 'deal' : 'deals'}${a.lowest !== null ? ` from ${priceLabel(a.lowest)}` : ''}`);
          if (a.win && a.win.len) {
            const hrs = a.win.len / 60;
            statBits.push(`${Number.isInteger(hrs) ? hrs : hrs.toFixed(1)}h window`);
          }
          return `<li class="hh-venue">
        <a class="hh-venue-name" href="/spots/${slug}">${esc(v.name)}</a>${proBadge(v)}
        ${metaBits.length ? `<span class="hh-venue-meta">${metaBits.join(' · ')}</span>` : ''}
        ${dealLine ? `<span class="hh-venue-deal">🍹 ${esc(dealLine)}</span>` : ''}
        ${statBits.length ? `<span class="hh-venue-verified">${statBits.join(' · ')}</span>` : ''}
      </li>`;
        }).join('');
        const whenInline2 = (todayAbbr !== null && focusDay.abbr === todayAbbr) ? 'today' : `on ${focusDay.label}s`;
        bestHtml = `<h2 class="hh-section-title">Best happy hours in ${esc(displayArea)} ${whenInline2}</h2>
  <p class="hh-best-note">Ranked from the data: most priced deals first, then longest windows and lowest prices.</p>
  <ol class="hh-list">${cards}</ol>`;
      }
    }

    // ── Day filter chips ──
    const dayChips = DAYS.map(d => {
      const href = `${basePathRel}?day=${d.q}`;
      const cls = activeDay && activeDay.q === d.q ? 'hh-chip hh-chip--on' : 'hh-chip';
      return `<a class="${cls}" href="${href}">${d.label}</a>`;
    }).join('');
    const allDaysChip = `<a class="hh-chip${activeDay ? '' : ' hh-chip--on'}" href="${basePathRel}">All days</a>`;

    // ── Neighborhood chips (city page only) ──
    const hoodChips = !target ? neighborhoods.map(n =>
      `<a class="hh-chip" href="/happy-hour/${city}/${n.slug}">${esc(n.name)} <span>(${n.count})</span></a>`
    ).join('') : '';

    // ── Venue list ──
    // Rows carry the trust signals competitors show: Google rating stars and
    // a per-venue "Verified {Mon YYYY}" label (both from real DB columns).
    const venueRow = v => {
      const slug = slugify(v.name);
      const t = teaser(v.deals);
      const metaBits = [];
      if (!target && v.neighborhood) metaBits.push(esc(v.neighborhood));
      if (v.cuisine) metaBits.push(esc(v.cuisine));
      if (v.hours) metaBits.push(esc(v.hours));
      const gRating = v.google_rating ? parseFloat(v.google_rating) : null;
      const verified = v.last_verified_at
        ? new Date(v.last_verified_at).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
        : '';
      return `<li class="hh-venue${target && isPro(v) ? ' hh-venue--pro' : ''}" data-vid="${esc(String(v.id || ''))}" data-imp-src="site_hub">
        <a class="hh-venue-name" href="/spots/${slug}">${esc(v.name)}</a>${proBadge(v)}
        ${gRating ? `<span class="hh-venue-rating">★ ${gRating.toFixed(1)} <span>on Google</span></span>` : ''}
        ${metaBits.length ? `<span class="hh-venue-meta">${metaBits.join(' · ')}</span>` : ''}
        ${t ? `<span class="hh-venue-deal">🍹 ${esc(t)}</span>` : ''}
        ${verified ? `<span class="hh-venue-verified">✓ Verified ${verified}</span>` : ''}
      </li>`;
    };
    const venueList = listPool.map(venueRow).join('');
    const featuredHtml = featured.length ? `<h2 class="hh-section-title">Featured in ${esc(displayArea)}</h2>
  <p class="hh-best-note">${featured.length === 1 ? 'This spot is' : 'These spots are'} on a paid Spotd plan, which puts ${featured.length === 1 ? 'it' : 'them'} first here and in the full list.</p>
  <ul class="hh-list hh-list--featured">${featured.map(venueRow).join('')}</ul>
` : '';

    // ── FAQ (visible + JSON-LD must mirror exactly) ──
    // Mode happy-hour START, parsed from the venues' own HH window
    // strings. This used to parse `hours` — general OPERATING hours —
    // whose mode is late morning, so the answer claimed happy hour
    // "starts around 11am" (earliest 6am, a café's opening time). The
    // window strings put the mode at 3pm, which is the real answer.
    const starts = [];
    for (const v of pool) {
      for (const d of (v.deals || [])) {
        const s = String(d || '');
        if (!/happy/i.test(s)) continue;
        const w = hhWindow(s);
        if (w && w.start !== null) starts.push(Math.floor(w.start / 60));
      }
    }
    let startAnswer;
    if (starts.length) {
      const freq = {};
      starts.forEach(h => { freq[h] = (freq[h] || 0) + 1; });
      const mode = Object.keys(freq).sort((a, b) => freq[b] - freq[a])[0];
      const earliest = Math.min(...starts);
      startAnswer = `Most happy hours in ${displayArea} start around ${hourLabel(parseInt(mode, 10))}, with some kicking off as early as ${hourLabel(earliest)}. Each spot's exact window is listed on its page.`;
    } else {
      startAnswer = `Happy hour in ${displayArea} typically starts between 3pm and 6pm, but times vary by venue — check each spot's page for its exact window.`;
    }

    const faqs = [];
    faqs.push({
      q: `How many happy hour spots are in ${displayArea}?`,
      a: `Spotd lists ${count} ${activeDay ? activeDay.label + ' ' : ''}happy hour ${count === 1 ? 'spot' : 'spots'} in ${displayArea} right now${!target && !activeDay ? `, across ${neighborhoods.length} neighborhoods` : ''}, each with up-to-date deals and hours.`
    });
    faqs.push({
      q: `What time is happy hour in ${displayArea}?`,
      a: startAnswer
    });
    if (activeDay) {
      faqs.push({
        q: `Which spots have ${activeDay.label} happy hour in ${displayArea}?`,
        a: count ? `${dayPool.slice(0, 5).map(v => v.name).join(', ')}${count > 5 ? ` and ${count - 5} more` : ''} all run a ${activeDay.label} happy hour in ${displayArea}.` : `We don't have any ${activeDay.label} happy hours listed for ${displayArea} yet — try another day or browse all spots.`
      });
    } else if (!target && neighborhoods.length) {
      const top = neighborhoods[0];
      const second = neighborhoods[1];
      faqs.push({
        q: `Which ${cityNameStr} neighborhood has the most happy hours?`,
        a: `${top.name} leads with ${top.count} happy hour ${top.count === 1 ? 'spot' : 'spots'} on Spotd${second ? `, followed by ${second.name} with ${second.count}` : ''}. Every neighborhood's full list is linked above.`
      });
    } else if (target) {
      const perDay = DAY_ABBRS.map((abbr, i) => ({
        label: DAYS[i].label,
        n: pool.filter(v => venueDayAbbrs(v).includes(abbr)).length
      })).sort((a, b) => b.n - a.n);
      const peak = perDay[0];
      faqs.push({
        q: `Which day has the most happy hours in ${displayArea}?`,
        a: peak && peak.n ? `${peak.label}s — ${peak.n} of the ${pool.length} spots listed in ${displayArea} run a happy hour then.` : `Happy hour days vary by spot in ${displayArea} — each spot's days are on its page.`
      });
    }
    const satCount = pool.filter(v => venueDayAbbrs(v).includes('Sat')).length;
    const sunCount = pool.filter(v => venueDayAbbrs(v).includes('Sun')).length;
    faqs.push({
      q: `Do happy hours run on weekends in ${displayArea}?`,
      a: (satCount || sunCount)
        ? `Yes. ${satCount} ${satCount === 1 ? 'spot runs' : 'spots run'} a Saturday happy hour in ${displayArea} and ${sunCount} run one on Sunday. Use the day filter above to see either list.`
        : `Happy hour in ${displayArea} is mostly a weekday thing — none of the spots listed here currently run one on Saturday or Sunday.`
    });
    const dealEx = pool.filter(v => v.deals && v.deals.length).slice(0, 3);
    faqs.push({
      q: `What are the best happy hour deals in ${displayArea}?`,
      a: dealEx.length ? `Popular picks include ${dealEx.map(v => `${v.deals[0]} at ${v.name}`).join('; ')}. Browse every deal on the spots below.` : `Browse the spots below for current happy hour deals in ${displayArea}.`
    });

    const faqHtml = faqs.map(f => `
      <div class="blog-faq-item">
        <div class="blog-faq-q">${esc(f.q)}</div>
        <div class="blog-faq-a">${esc(f.a)}</div>
      </div>`).join('');

    const faqLd = {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: faqs.map(f => ({
        '@type': 'Question',
        name: f.q,
        acceptedAnswer: { '@type': 'Answer', text: f.a }
      }))
    };

    const itemListLd = {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: h1,
      numberOfItems: count,
      itemListElement: listPool.map((v, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        url: `${SITE_URL}/spots/${slugify(v.name)}`,
        name: v.name
      }))
    };

    const breadcrumbItems = [
      { '@type': 'ListItem', position: 1, name: 'Home', item: SITE_URL },
      { '@type': 'ListItem', position: 2, name: `${cityNameStr} Happy Hour`, item: `${SITE_URL}/happy-hour/${city}` }
    ];
    if (target) breadcrumbItems.push({ '@type': 'ListItem', position: 3, name: target.name, item: basePath });
    const breadcrumbLd = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: breadcrumbItems };

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<script>
(function(){
  var t = localStorage.getItem('spotd-theme') || 'light';
  document.documentElement.setAttribute('data-theme', t);
})();
</script>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(metaDesc)}">
<link rel="canonical" href="${canonical}">
<meta property="og:type" content="website">
<meta property="og:url" content="${canonical}">
<meta property="og:title" content="${esc(h1)}">
<meta property="og:description" content="${esc(metaDesc)}">
<meta property="og:image" content="${esc(ogImage)}">
<meta property="og:site_name" content="Spotd">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:url" content="${canonical}">
<meta name="twitter:title" content="${esc(h1)}">
<meta name="twitter:description" content="${esc(metaDesc)}">
<meta name="twitter:image" content="${esc(ogImage)}">
<meta name="robots" content="index, follow">

<script type="application/ld+json">${JSON.stringify(itemListLd)}</script>
<script type="application/ld+json">${JSON.stringify(faqLd)}</script>
<script type="application/ld+json">${JSON.stringify(breadcrumbLd)}</script>

<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Cabinet+Grotesk:wght@400;500;700;800;900&family=DM+Sans:ital,wght@0,300;0,400;0,500;0,600;1,400&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/css/style.css">
<link rel="stylesheet" href="/css/blog.css">
<style>
  body { background: var(--bg); color: var(--text); margin: 0; font-family: 'DM Sans', sans-serif; }
  .hh-wrap { max-width: 860px; margin: 0 auto; padding: 0 16px 80px; }
  .hh-crumbs { font-size: 12px; color: var(--muted); padding: 18px 0 0; }
  .hh-crumbs a { color: var(--muted); text-decoration: none; }
  .hh-crumbs a:hover { color: var(--coral); }
  .hh-head { padding: 14px 0 8px; }
  .hh-h1 { font-family: 'Cabinet Grotesk', sans-serif; font-weight: 900; font-size: 32px; color: var(--ink); letter-spacing: -.6px; line-height: 1.12; margin: 0 0 12px; }
  .hh-intro p { font-size: 15px; color: var(--text); line-height: 1.6; margin: 0 0 10px; max-width: 680px; }
  .hh-intro strong { color: var(--ink); }
  .hh-quick { background: var(--card); border: 1px solid var(--border2); border-left: 4px solid var(--coral); border-radius: 14px; padding: 14px 18px; margin: 16px 0 4px; max-width: 680px; }
  .hh-quick-title { font-family: 'Cabinet Grotesk', sans-serif; font-weight: 800; font-size: 16px; color: var(--ink); margin-bottom: 6px; }
  .hh-quick-list { list-style: none; margin: 0; padding: 0; }
  .hh-quick-list li { font-size: 14px; color: var(--text); line-height: 1.55; padding: 2px 0; }
  .hh-quick-list strong { color: var(--ink); }
  .hh-quick-list a { color: var(--coral); font-weight: 700; text-decoration: none; }
  .hh-verified { font-size: 12px; color: var(--muted); margin: 12px 0 0; max-width: 680px; line-height: 1.5; }
  .hh-filters { margin: 18px 0 6px; }
  .hh-filter-label { font-size: 11px; text-transform: uppercase; letter-spacing: .5px; color: var(--muted); font-weight: 700; margin: 14px 0 8px; }
  .hh-chips { display: flex; flex-wrap: wrap; gap: 8px; }
  .hh-chip { font-size: 13px; font-weight: 600; text-decoration: none; color: var(--text); background: var(--card); border: 1px solid var(--border2); padding: 7px 13px; border-radius: 50px; }
  .hh-chip span { color: var(--muted); font-weight: 500; }
  .hh-chip--on { background: var(--coral); color: #fff; border-color: var(--coral); }
  .hh-chip--on span { color: rgba(255,255,255,.8); }
  .hh-best-note { font-size: 13px; color: var(--muted); margin: -8px 0 12px; }
  .hh-count { font-size: 13px; color: var(--muted); margin: 22px 0 10px; font-weight: 600; }
  .hh-list { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .hh-venue { background: var(--card); border: 1px solid var(--border2); border-radius: 14px; padding: 14px 16px; box-shadow: var(--shadow); display: flex; flex-direction: column; gap: 4px; }
  .hh-venue--pro { border-color: rgba(255,107,74,.45); }
  .hh-venue .pro-badge { align-self: flex-start; }
  .hh-list--featured { margin-bottom: 26px; }
  .hh-venue-name { font-family: 'Cabinet Grotesk', sans-serif; font-weight: 800; font-size: 16px; color: var(--ink); text-decoration: none; }
  .hh-venue-name:hover { color: var(--coral); }
  .hh-venue-meta { font-size: 12px; color: var(--muted); }
  .hh-venue-deal { font-size: 13px; color: var(--text); }
  .hh-venue-rating { font-size: 12px; font-weight: 700; color: var(--coral); }
  .hh-venue-rating span { color: var(--muted); font-weight: 400; }
  .hh-venue-verified { font-size: 11px; color: var(--muted); }
  .hh-section-title { font-family: 'Cabinet Grotesk', sans-serif; font-weight: 800; font-size: 22px; color: var(--ink); margin: 36px 0 14px; }
  .blog-faq { margin-top: 8px; }
  .hh-back { display: inline-block; margin: 28px 0 0; color: var(--coral); font-weight: 700; text-decoration: none; }
  @media (max-width: 640px) { .hh-list { grid-template-columns: 1fr; } .hh-h1 { font-size: 26px; } }
</style>

<script> /* Consent-gated Google Analytics: gtag.js loads only after the visitor explicitly accepts analytics (see js/consent.js). Until then gtag() is a harmless stub. */ window.dataLayer = window.dataLayer || []; function gtag(){ window.dataLayer.push(arguments); } function spotdLoadGA(){ if (window.__spotdGABooted) return; try { if (localStorage.getItem('spotd_disable_ga') || localStorage.getItem('spotd_internal')) return; } catch (e) {} window.__spotdGABooted = true; var s = document.createElement('script'); s.async = true; s.src = 'https://www.googletagmanager.com/gtag/js?id=G-5271Q2407Q'; document.head.appendChild(s); gtag('js', new Date()); gtag('config', 'G-5271Q2407Q'); } try { if (localStorage.getItem('spotd_consent') === 'granted') spotdLoadGA(); } catch (e) {} document.addEventListener('spotd:consent', function(){ if (window.__spotdConsent === 'granted') spotdLoadGA(); }); </script>
</head>
<body>

<nav class="blog-nav">
  <a href="/" class="nav-brand">
    <img src="/spotd_logo_v5.png" alt="Spotd" class="nav-logo-img"
      onerror="this.style.display='none';this.nextElementSibling.style.display='inline'">
    <span style="display:none">Spotd</span>
  </a>
  <div class="blog-nav-links">
    <a href="/spots" class="blog-nav-link">All Spots</a>
    <a href="/blog.html" class="blog-nav-link">Blog</a>
    <a href="/" class="blog-nav-cta">Open Spotd</a>
  </div>
</nav>

<main class="hh-wrap">
  <nav class="hh-crumbs">
    <a href="/">Home</a> › <a href="/happy-hour/${city}">${esc(cityNameStr)} Happy Hour</a>${target ? ` › <span>${esc(target.name)}</span>` : ''}
  </nav>

  <div class="hh-head">
    <h1 class="hh-h1">${esc(h1)}</h1>
    <div class="hh-intro">
      ${editorial ? editorial.map(p => `<p>${p}</p>`).join('\n      ') : `<p>${introP1}</p>
      ${introP2 ? `<p>${introP2}</p>` : ''}`}
      <p>${introP3}</p>
    </div>
    ${quickHtml}
    ${verifiedStamp}
  </div>

  <div class="hh-filters">
    <div class="hh-filter-label">Filter by day</div>
    <div class="hh-chips">${allDaysChip}${dayChips}</div>
    ${hoodChips ? `<div class="hh-filter-label">Browse by neighborhood</div><div class="hh-chips">${hoodChips}</div>` : ''}
  </div>

  ${featuredHtml}
  ${bestHtml}

  ${capture.block({ type: target ? 'neighborhood' : 'city', hood: target ? target.name : '', hoodSlug: target ? target.slug : '', spots: target ? pool.length : null, city })}

  <div class="hh-count">${count} ${count === 1 ? 'spot' : 'spots'}${activeDay ? ` with ${activeDay.label} happy hour` : ''} in ${esc(displayArea)}</div>
  <ul class="hh-list">${venueList}</ul>

  ${target ? `<a class="hh-back" href="/happy-hour/${city}">← All ${esc(cityNameStr)} happy hours</a>` : `<a class="hh-back" href="/spots">← Browse every spot on Spotd</a>`}

  <h2 class="hh-section-title">Frequently Asked Questions</h2>
  <div class="blog-faq">${faqHtml}</div>
</main>

<footer class="blog-footer">
  <div class="blog-footer-inner">
    <p class="blog-footer-brand">Spotd</p>
    <p class="blog-footer-copy">&copy; 2026 Spotd. Always verify times directly with venues.</p>
    <div class="blog-footer-links">
      <a href="/">Home</a>
      <a href="/spots">All Spots</a>
      <a href="/happy-hour/san-diego">San Diego</a>
      <a href="/happy-hour/orange-county">Orange County</a>
      <a href="/happy-hour/austin">Austin</a>
      <a href="/price-check${['san-diego','orange-county','los-angeles','chicago','austin'].includes(city) ? '/' + city : ''}">Happy Hour Price Check</a>
      <a href="/drink-math/${city}">${esc(cityNameStr)} savings calculator</a>
      <a href="/blog.html">Blog</a>
      <a href="/about.html">About</a>
    </div>
  </div>
</footer>

<script defer src="/js/consent.js?v=20261215a"></script>
<script defer src="/js/site-analytics.js?v=20261215a"></script>
<script defer src="/js/email-capture.js?v=20261228b"></script>
<script defer src="/js/impressions.js?v=20261224a"></script>
<script>window.__spotdOrganicCity='${String(city || '').replace(/[^a-z0-9-]/gi, '')}';</script>
<script defer src="/js/organic-cta.js?v=20261228a"></script>
</body>
</html>`;

    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400'
      }
    });
  } catch (err) {
    return new Response('Internal server error', { status: 500 });
  }
}
