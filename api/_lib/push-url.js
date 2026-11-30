// api/_lib/push-url.js — UTM tagging for push-notification landing URLs.
//
// Why (2026-11-30): push has had zero attribution since launch — the daily
// "Happy hour is starting" push landed users on an untagged URL, so no
// session or signup could ever be credited to it (asked for since Oct 14).
// The analytics pipeline already captures utm_source / utm_medium /
// utm_campaign from the landing URL (js/site-analytics.js, js/db.js), so
// tagging the URL at send time is the whole fix.
//
// Idempotent by design: a URL that already carries a utm_source is returned
// untouched, so a campaign whose stored URL is tagged by hand (or a driver
// whose payload is already tagged) is never double-tagged.
//
// Only for campaign/daily-blast pushes. Per-user social pushes (likes,
// tags, comments) must NOT go through here — they are not campaign traffic.

export function tagPushUrl(rawUrl, campaign) {
  const url = rawUrl || '/';
  if (/[?&]utm_source=/.test(url)) return url;
  const sep = url.includes('?') ? '&' : '?';
  const name = encodeURIComponent(campaign || 'daily');
  return `${url}${sep}utm_source=push&utm_medium=push&utm_campaign=${name}`;
}
