// Item 18 — one venue's freshness check, shared by the cron
// (api/freshness-check.js) and the baseline/measurement scripts.
//   1. conditional GET of each tracked page (ETag / Last-Modified); 304 → unchanged
//   2. hash the normalised visible text; same hash → unchanged
//   3. changed → run the platform parser + extractor, compare with stored deals
// Shell fetch only (no browser). Never writes anything itself.
import { fingerprint, isThirdParty } from './platform.js';
import { parsePage, discoverPages } from './parsers.js';
import { extractVenue, compareWithDb, windowsFromDeals } from './extract.js';
import { normalizedText } from './html.js';
import { sha256Hex } from './freshness.js';
import { parseHHWindows } from '../hh-live.js';

// A browser UA: many venue sites sit behind bot rules that refuse unknown agents.
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

async function get(url, prev = {}, fetchImpl = fetch, timeoutMs = 8000) {
  const headers = { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' };
  if (prev.etag) headers['If-None-Match'] = prev.etag;
  if (prev.last_modified) headers['If-Modified-Since'] = prev.last_modified;
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetchImpl(url, { headers, redirect: 'follow', signal: ctl.signal });
    if (r.status === 304) return { status: 304 };
    const ct = r.headers.get('content-type') || '';
    const html = /html|xml|text/.test(ct) || !ct ? (await r.text()).slice(0, 1500000) : '';
    const hdr = [...r.headers.entries()].map(([k, v]) => `${k}:${v}`).join(' ');
    return { status: r.status, html, url: r.url || url, etag: r.headers.get('etag'), last_modified: r.headers.get('last-modified'), headers: hdr };
  } catch (e) {
    return { status: 0, error: e.name === 'AbortError' ? 'timeout' : (e.cause?.code || e.message || 'fetch_failed').slice(0, 60) };
  } finally { clearTimeout(t); }
}

// venue: {id, url, deals, days}; source: venue_sources row (or null for first run)
// → { source (updated fields), changed, extracted, verdict, reason, error }
export async function checkVenue(venue, source, { fetchImpl = fetch, maxPages = 4, force = false } = {}) {
  const now = new Date().toISOString();
  const out = { source: { venue_id: venue.id, last_checked_at: now }, changed: false, verdict: null, reason: null };
  const site = (source && source.site_url) || venue.url;
  if (!site || !/^https?:/.test(site)) return { ...out, source: { ...out.source, platform: 'no_site' }, reason: 'no_site' };
  if (isThirdParty(site)) return { ...out, source: { ...out.source, platform: 'third_party', site_url: site }, reason: 'third_party' };

  const prevPages = Object.fromEntries(((source && source.pages) || []).map(p => [p.url, p]));
  const home = await get(site, force ? {} : prevPages[site] || {}, fetchImpl);
  if (home.status === 0 || home.status >= 400) {
    const fails = ((source && source.fail_count) || 0) + 1;
    return { ...out, source: { ...out.source, site_url: site, fail_count: fails, last_error: home.error || `http_${home.status}`, platform: source?.platform || (home.status === 403 || home.status === 429 ? 'blocked' : 'unreachable') }, reason: fails >= 3 ? 'site_down' : null, error: home.error || home.status };
  }
  let platform = source?.platform, variant = source?.platform_variant, embeds = source?.embeds;
  let urls = ((source && source.pages) || []).map(p => p.url).filter(u => u !== site);
  let pdfs = (source && source.pdfs) || [];
  if (home.status !== 304) {
    const fp = fingerprint(home.html, home.headers, normalizedText(home.html).length);
    ({ platform, variant, embeds } = { platform: fp.platform, variant: fp.variant, embeds: fp.embeds });
    if (!urls.length || force) ({ pages: urls, pdfs } = discoverPages(home.html, home.url || site, platform, maxPages));
  }
  const fetched = [{ url: site, res: home }];
  for (const u of urls.slice(0, maxPages)) fetched.push({ url: u, res: await get(u, force ? {} : prevPages[u] || {}, fetchImpl) });

  const pages = [], parsedPages = [];
  let changed = !source || force;
  for (const { url, res } of fetched) {
    const prev = prevPages[url] || {};
    if (res.status === 304) { pages.push({ ...prev, url, checked_at: now }); continue; }
    if (res.status === 0 || res.status >= 400) { if (prev.url) pages.push({ ...prev, url, error: res.error || res.status }); continue; }
    const hash = await sha256Hex(normalizedText(res.html));
    if (hash !== prev.hash) changed = true;
    pages.push({ url, hash, etag: res.etag || null, last_modified: res.last_modified || null, checked_at: now, changed_at: hash !== prev.hash ? now : prev.changed_at || now });
    parsedPages.push({ url, parsed: parsePage(res.html, platform) });
  }
  out.source = { ...out.source, site_url: site, platform, platform_variant: variant || null, embeds: embeds || [], pages, pdfs, fail_count: 0, last_error: null, ...(changed ? { last_changed_at: now } : {}) };
  out.changed = changed;
  if (!changed) return out;

  const ev = extractVenue(parsedPages);
  const dbW = parseHHWindows({ deals: venue.deals || [], days: venue.days || [] });
  out.extracted = ev;
  out.verdict = compareWithDb(ev, dbW, windowsFromDeals(venue.deals));
  out.reason = { match: null, mismatch: 'mismatch', db_format: 'mismatch', missing_in_db: 'missing_in_db', none_on_site: 'none_on_site', unknown: pdfs.length ? 'pdf_menu' : 'needs_ai' }[out.verdict];
  return out;
}
