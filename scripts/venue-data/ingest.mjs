#!/usr/bin/env node
// Item 18 — apply a crew data file to the database (verified pairs, deal
// corrections, additions, removals, venue status) and record it as a lane run.
//
//   SUPABASE_URL=… SUPABASE_SERVICE_KEY=… node scripts/venue-data/ingest.mjs batch.json [--dry-run]
//
// File format (JSON; see scripts/venue-data/README.md):
// { "batch": "sd-batch-5", "lane": "crew",
//   "pairs":       [{ "venue": <id or {name, city}>, "category": "cocktail|beer|wine|food", "item": "Margarita",
//                     "hh_price": 8, "regular_price": 12, "kind": "explicit|same_item|stated_off|pct_menu",
//                     "source_url": "https://venue.com/happy-hour", "regular_source_url": "…", "snippet": "…" }],
//   "corrections": [{ "venue": …, "deals": ["Happy hour Mon–Fri 3pm–6pm", "…"], "days": ["Mon",…], "source_url": "…", "note": "…" }],
//   "additions":   [same shape as corrections — deals are APPENDED, not replaced],
//   "removals":    [{ "venue": …, "source_url": "…", "note": "no happy hour on its official site" }],
//   "status":      [{ "venue": …, "closing_on": "2026-12-18", "note": "…" }] }
// Rules enforced here: prices must come from the venue's own site (source_url
// host must not be a listing site); hh < regular; pct_menu pairs stay estimates;
// a deal line may hold one time range (the app reads one window per line).
import { readFileSync } from 'node:fs';
import { parseHHWindow } from '../../api/_lib/hh-live.js';
import { isThirdParty } from '../../api/_lib/vdata/platform.js';

const file = process.argv[2]; const dry = process.argv.includes('--dry-run');
const URL_ = process.env.SUPABASE_URL, KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
async function rest(path, init = {}) {
  const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
  const r = await fetch(`${URL_}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init.headers || {}) } });
  if (!r.ok) throw new Error(`${path.split('?')[0]} ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const t = await r.text(); return t ? JSON.parse(t) : null;
}
const rpc = (fn, body) => rest(`rpc/${fn}`, { method: 'POST', body: JSON.stringify(body) });

export function validateFile(d) {
  const errs = [];
  for (const [i, p] of (d.pairs || []).entries()) {
    if (!(p.hh_price > 0 && p.regular_price > p.hh_price)) errs.push(`pairs[${i}]: hh_price must be > 0 and below regular_price`);
    if (!['cocktail', 'beer', 'wine', 'food'].includes(p.category)) errs.push(`pairs[${i}]: category`);
    if (!p.source_url || isThirdParty(p.source_url)) errs.push(`pairs[${i}]: source_url must be the venue's own site`);
  }
  for (const k of ['corrections', 'additions']) for (const [i, c] of (d[k] || []).entries()) {
    if (!Array.isArray(c.deals) || !c.deals.length) errs.push(`${k}[${i}]: deals[] required`);
    for (const l of c.deals || []) if ((String(l).match(/\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?\s*(?:[-–—]|to)\s*\d{1,2}(?::\d{2})?\s*[ap]\.?m/gi) || []).length > 1)
      errs.push(`${k}[${i}]: "${l}" holds two time ranges; one schedule per line`);
  }
  return errs;
}

async function venueId(v, cache) {
  if (typeof v === 'string' && /^[0-9a-f-]{36}$/.test(v)) return v;
  const key = JSON.stringify(v); if (cache.has(key)) return cache.get(key);
  const rows = await rest(`venues?select=id,name,city_slug&active=eq.true&name=ilike.${encodeURIComponent(v.name)}${v.city ? `&city_slug=eq.${encodeURIComponent(v.city)}` : ''}`);
  if (rows.length !== 1) throw new Error(`venue ${key}: ${rows.length} matches — use the venue id`);
  cache.set(key, rows[0].id); return rows[0].id;
}

async function main() {
  if (!file) { console.error('usage: ingest.mjs <file.json> [--dry-run]'); process.exit(1); }
  if (!URL_ || !KEY) { console.error('Set SUPABASE_URL and SUPABASE_SERVICE_KEY'); process.exit(1); }
  const d = JSON.parse(readFileSync(file, 'utf8'));
  const errs = validateFile(d);
  if (errs.length) { console.error(errs.join('\n')); process.exit(1); }
  const cache = new Map(), now = new Date().toISOString();
  const run = dry ? [{ id: null }] : await rest('verification_lane_runs', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ lane: d.lane || 'crew', notes: d.batch || file }) });
  const runId = run[0].id; const touched = new Set(); const log = { corrections: [], additions: [], removals: [] }; const verifs = [];
  const venues = {};
  const getVenue = async id => venues[id] || (venues[id] = (await rest(`venues?select=id,city_slug,deals,days,url&id=eq.${id}`))[0]);

  const pairRows = [];
  for (const p of d.pairs || []) {
    const id = await venueId(p.venue, cache); const v = await getVenue(id); touched.add(id);
    pairRows.push({ venue_id: id, city_slug: v.city_slug, category: p.category, item: p.item || null, regular_price: p.regular_price, hh_price: p.hh_price,
      saving: Math.round((p.regular_price - p.hh_price) * 100) / 100, kind: p.kind || 'explicit', source_url: p.source_url, regular_source_url: p.regular_source_url || null,
      fetched_at: p.fetched_at || now, snippet: (p.snippet || '').slice(0, 300) });
  }
  for (const k of ['corrections', 'additions']) for (const c of d[k] || []) {
    const id = await venueId(c.venue, cache); const v = await getVenue(id);
    const deals = k === 'corrections' ? c.deals : [...(v.deals || []), ...c.deals];
    const patch = { deals, has_happy_hour: deals.some(l => /happy|hh\b/i.test(l) && parseHHWindow(l)) || undefined, ...(c.days ? { days: c.days } : {}), last_verified_at: now };
    log[k].push({ venue_id: id, before: { deals: v.deals, days: v.days }, after: { deals, days: c.days || v.days }, source_url: c.source_url, note: c.note });
    if (!dry) await rest(`venues?id=eq.${id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(patch) });
    verifs.push({ venue_id: id, field: 'hh_window', value: { deal_lines: deals.filter(l => parseHHWindow(l)) }, source_url: c.source_url || v.url, method: 'crew', confidence: 0.9, lane_run_id: runId, note: c.note || null });
  }
  for (const r of d.removals || []) {
    const id = await venueId(r.venue, cache); const v = await getVenue(id);
    const deals = (v.deals || []).filter(l => !/happy|hh\b|aperitivo/i.test(l));
    log.removals.push({ venue_id: id, before: { deals: v.deals }, after: { deals }, source_url: r.source_url, note: r.note });
    if (!dry) await rest(`venues?id=eq.${id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ deals, has_happy_hour: false, last_verified_at: now }) });
    verifs.push({ venue_id: id, field: 'no_happy_hour', value: { removed: v.deals }, source_url: r.source_url || v.url, method: 'crew', confidence: 0.9, lane_run_id: runId, note: r.note || null });
  }
  for (const s of d.status || []) {
    const id = await venueId(s.venue, cache);
    log.corrections.push({ venue_id: id, field: 'status', after: { closing_on: s.closing_on }, note: s.note });
    // Deactivation happens on the closing date (the lane/owner applies it); recorded here.
  }
  console.log(`${d.batch || file}: ${pairRows.length} pairs, ${log.corrections.length} corrections, ${log.additions.length} additions, ${log.removals.length} removals${dry ? ' (dry run)' : ''}`);
  if (dry) { console.log(JSON.stringify(log, null, 1).slice(0, 4000)); return; }
  if (pairRows.length) await rest('venue_price_pairs', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(pairRows) });
  if (verifs.length) await rest('venue_field_verifications', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(verifs) });
  for (const id of touched) await rpc('rebuild_savings_profile', { p_venue: id, p_method: 'crew' });
  if (touched.size) await rpc('rebuild_savings_city_averages', {});
  await rest(`verification_lane_runs?id=eq.${runId}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({
    finished_at: new Date().toISOString(), items: pairRows.length + verifs.length, confirmed: 0, corrections: log.corrections, additions: log.additions, removals: log.removals }) });
  console.log(`lane run ${runId} recorded; ${touched.size} savings profiles rebuilt`);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e.message); process.exit(1); });
