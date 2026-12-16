// Item 18 — confidence + decay for verified venue fields.
// A field verified at time t from method m starts at METHOD_BASE[m] and
// halves every half-life. Half-lives are per segment and come from MEASURED
// stale rates: if a share s of a segment's verified facts turns out wrong
// after an interval of D days, the facts decay as (1-s)^(t/D), so the
// half-life is D·ln2 / -ln(1-s). Dec 15 crew pass: ~20% stale on data whose
// last verification was a median 105 days old (p25 82, p75 129), i.e. an
// overall half-life of ~326 days; chains are seeded slower, independents faster.
// The defaults below are re-fit weekly from change detection
// (freshness_segments, refit by refit_freshness_segments()).

export const METHOD_BASE = { venue_claimed: 0.95, crew: 0.9, parser: 0.85, ai: 0.75, parser_text: 0.7, listed: 0.6 };
export const CONFIDENCE_BAR = 0.6;          // savings use verified data only above this
export const DEFAULT_SEGMENTS = {
  // stale share per observed interval → half-life; chains change menus centrally and slower.
  chain:       { stale_rate: 0.10, interval_days: 105, check_hours: 168 },
  independent: { stale_rate: 0.22, interval_days: 105, check_hours: 72 },
};
export function halfLifeDays(seg) {
  const s = Math.min(0.95, Math.max(0.01, seg.stale_rate));
  return (seg.interval_days * Math.LN2) / -Math.log(1 - s);
}
export function confidence(method, verifiedAt, seg, now = Date.now()) {
  if (!verifiedAt) return 0;
  const base = METHOD_BASE[method] ?? 0.5;
  const age = Math.max(0, (now - Date.parse(verifiedAt)) / 86400000);
  return +(base * Math.pow(0.5, age / halfLifeDays(seg))).toFixed(3);
}
// When a fact drops below the bar: solve base·0.5^(t/h) = bar for t.
export function reverifyAt(method, verifiedAt, seg) {
  const base = METHOD_BASE[method] ?? 0.5;
  if (base <= CONFIDENCE_BAR) return new Date(Date.parse(verifiedAt)).toISOString();
  const days = halfLifeDays(seg) * Math.log2(base / CONFIDENCE_BAR);
  return new Date(Date.parse(verifiedAt) + days * 86400000).toISOString();
}

// AI-queue priority: demand first (people looking at and visiting the venue),
// staleness second. impressions/views over 30 days, check-ins over 30 days.
export function priority({ impressions = 0, views = 0, checkins = 0, confidence: c = 0, reason = 'stale' }) {
  const demand = Math.log1p(impressions) + 3 * Math.log1p(views) + 6 * Math.log1p(checkins);
  const stale = (1 - Math.min(1, c)) * 4;
  const boost = { changed: 3, mismatch: 4, missing_in_db: 3, none_on_site: 4, new: 1, stale: 0, low_confidence: 1 }[reason] ?? 0;
  return +(demand + stale + boost).toFixed(3);
}

// Change detection: SHA-256 of the page's normalised visible text.
export async function sha256Hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}
