// api/freshness-check.js — Item 18 venue-data freshness: change detection.
//
// Run by Jeff via scripts/venue-data/run.mjs (owner rule Dec 15: no scheduled
// crawling, no Claude-session crawling). It takes the venues whose next check is due
// (venue_sources.next_check_at), re-fetches their tracked pages (conditional
// GET + SHA-256 of the visible text), and only when a page CHANGED runs the
// site's platform parser (api/_lib/vdata). Then:
//   match       → a parser verification row (field hh_window) + last_verified_at
//   mismatch / missing_in_db / none_on_site / needs_ai / pdf_menu / site_down
//               → verification_queue (the daily lane works it, fix-the-data rule)
// It never edits venue deals itself.
//
// ?mode=daily (the only Vercel cron, 10:15 UTC; fetches no venue sites): re-queue venues whose verified facts decayed
// below the confidence bar, re-rank the queue by demand, snapshot verified-
// fresh %, and on Mondays re-fit the per-segment stale rates.
//
// Auth (mirrors the other crons): Bearer ${CRON_SECRET} OR ?key=<service key>.
export const config = { runtime: 'edge' };

import { checkVenue } from './_lib/vdata/pipeline.js';
import { METHOD_BASE } from './_lib/vdata/freshness.js';

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://opcskuzbdfrlnyhraysk.supabase.co';
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const CRON_SECRET = process.env.CRON_SECRET;

const BATCH = 40;            // default venues per HTTP call (the runner passes its own)
const PARALLEL = 16;
const BUDGET_MS = 12000;     // stop starting new venues after this
const DEADLINE_MS = 19000;   // abandon unfinished checks (edge must answer within 25s); they stay due
const BOOST = { mismatch: 4, missing_in_db: 3, none_on_site: 4, needs_ai: 1, pdf_menu: 1, site_down: 0.5 };

const H = () => ({ apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' });
async function rest(path, init = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { ...H(), ...(init.headers || {}) } });
  if (!r.ok) throw new Error(`${path.split('?')[0]} ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const t = await r.text(); return t ? JSON.parse(t) : null;
}
const rpc = (fn, body = {}) => rest(`rpc/${fn}`, { method: 'POST', body: JSON.stringify(body) });

export async function runChecks({ now = Date.now(), batch = BATCH, fetchImpl = fetch, budgetMs = BUDGET_MS, deadlineMs = DEADLINE_MS, parallel = PARALLEL, maxPages = 3, write = true, onResult = null } = {}) {
  const iso = new Date(now).toISOString();
  const segs = Object.fromEntries((await rest('freshness_segments?select=segment,check_hours')).map(s => [s.segment, s.check_hours]));
  const due = await rest(`venue_sources?select=*,venue:venues(id,url,deals,days,active)&next_check_at=lte.${encodeURIComponent(iso)}&order=next_check_at.asc&limit=${batch}`);
  const started = Date.now();
  const results = [];
  let i = 0;
  async function worker() {
    while (i < due.length && Date.now() - started < budgetMs) {
      const src = due[i++];
      if (!src.venue || !src.venue.active) { results.push({ src, skip: true }); continue; }
      const left = deadlineMs - (Date.now() - started);
      let timer;
      const late = new Promise(res => { timer = setTimeout(() => res('late'), Math.max(0, left)); });
      try {
        const r = await Promise.race([checkVenue(src.venue, src, { fetchImpl, maxPages }), late]);
        if (r !== 'late') { results.push({ src, r }); if (onResult) onResult(src, r); }     // late → not written, still due next run
      } catch (e) { results.push({ src, err: String(e.message || e).slice(0, 120) }); }
      finally { clearTimeout(timer); }
    }
  }
  await Promise.all(Array.from({ length: parallel }, worker));

  const upserts = [], events = [], verifs = [], queue = [], verifiedIds = [];
  for (const { src, r, skip, err } of results) {
    const hours = segs[src.segment] || 72;
    // Jitter ±10% so checks spread across the day.
    const next = new Date(now + hours * 3600e3 * (0.9 + Math.random() * 0.2)).toISOString();
    if (skip || err) { upserts.push({ venue_id: src.venue_id, next_check_at: next, last_checked_at: iso, last_error: err || 'inactive', updated_at: iso }); continue; }
    const s = r.source;
    upserts.push({
      venue_id: src.venue_id, site_url: s.site_url ?? src.site_url, platform: s.platform ?? src.platform,
      platform_variant: s.platform_variant ?? src.platform_variant, embeds: s.embeds ?? src.embeds ?? [],
      pages: s.pages ?? src.pages ?? [], pdfs: s.pdfs ?? src.pdfs ?? [],
      last_checked_at: iso, last_changed_at: r.changed ? iso : src.last_changed_at, next_check_at: next,
      fail_count: s.fail_count ?? 0, last_error: s.last_error ?? null,
      last_verdict: r.verdict ?? src.last_verdict, last_parser: r.extracted ? r.extracted.parsers.join(',') : src.last_parser, updated_at: iso,
    });
    events.push({ venue_id: src.venue_id, checked_at: iso, segment: src.segment, platform: s.platform ?? src.platform, changed: !!r.changed, verdict: r.verdict, parser: r.extracted ? r.extracted.parsers.join(',') : null });
    const ex = r.extracted;
    if (r.verdict === 'match') {
      const w = ex.windows.find(x => x.days) || ex.windows[0];
      const method = w && w.method === 'parser' ? 'parser' : 'parser_text';
      verifs.push({ venue_id: src.venue_id, field: 'hh_window', value: { deal_lines: ex.deal_lines }, source_url: (w && w.source_url) || s.site_url, verified_at: iso, method, confidence: METHOD_BASE[method] });
      verifiedIds.push(src.venue_id);
    }
    if (r.reason && BOOST[r.reason] != null) {
      queue.push({ p_venue: src.venue_id, p_reason: r.reason, p_priority: BOOST[r.reason], p_method: 'ai',
        p_evidence: { verdict: r.verdict, site_deal_lines: ex ? ex.deal_lines : [], windows: ex ? ex.windows.slice(0, 6) : [], offers: ex ? ex.offers.slice(0, 8) : [], pairs: ex ? ex.pairs.slice(0, 12) : [], sources: ex ? ex.sources : [], pdfs: s.pdfs || [], platform: s.platform, error: s.last_error || null } });
    }
  }
  if (!write) return { due: due.length, checked: results.length, dry_run: true, verdicts: events.reduce((a, e) => { if (e.verdict) a[e.verdict] = (a[e.verdict] || 0) + 1; return a; }, {}), queued: queue.length, verified: verifs.length };
  if (upserts.length) await rest('venue_sources?on_conflict=venue_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(upserts) });
  if (events.length) await rest('venue_check_events', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(events) });
  if (verifs.length) await rest('venue_field_verifications', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(verifs) });
  if (verifiedIds.length) await rest(`venues?id=in.(${verifiedIds.join(',')})`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ last_verified_at: iso }) });
  for (const q of queue) await rpc('enqueue_verification', q);
  return { due: due.length, checked: results.length, changed: events.filter(e => e.changed).length, verified: verifs.length, queued: queue.length,
    verdicts: events.reduce((a, e) => { if (e.verdict) a[e.verdict] = (a[e.verdict] || 0) + 1; return a; }, {}) };
}

export async function runDaily({ now = Date.now() } = {}) {
  const out = {};
  out.requeued = await rpc('refresh_verification_queue', { p_bar: 0.6, p_limit: 400 });
  out.reprioritized = await rpc('reprioritize_verification_queue');
  if (new Date(now).getUTCDay() === 1) out.refit = await rpc('refit_freshness_segments', { p_days: 28 });
  await rpc('snapshot_freshness', { p_bar: 0.6 });
  return out;
}

export default async function handler(req) {
  const url = new URL(req.url);
  const auth = req.headers.get('authorization') || '';
  const okCron = CRON_SECRET && auth === `Bearer ${CRON_SECRET}`;
  const okKey = SERVICE_KEY && url.searchParams.get('key') === SERVICE_KEY;
  if (!okCron && !okKey) return json({ error: 'Unauthorized' }, 401);
  if (!SERVICE_KEY) { console.error('[freshness-check] SUPABASE_SERVICE_KEY / SUPABASE_SERVICE_ROLE_KEY missing'); return json({ error: 'Missing service key' }, 500); }
  try {
    const res = url.searchParams.get('mode') === 'daily' ? await runDaily() : await runChecks();
    return json({ ok: true, ...res });
  } catch (e) {
    console.error('[freshness-check]', e);
    return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 500);
  }
}
const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
