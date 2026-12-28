export const config = { runtime: 'edge' };

import { slugify, canonicalVenueSlugs, canonicalHood, openingHoursSpec, hasHappyHourSignal } from './_lib/seo.js';
import { botGate } from './_lib/botgate.js';
import { demoIds, dropDemo } from './_lib/demo.js';
import { fetchAllRowsCached, IncompleteFetchError, serviceUnavailableResponse } from './_lib/fetch-all-rows.js';
// Canonical venue-hours parser, shared with the app (the one copy —
// js/schedule.js; fixtures in tests/schedule-ssr.test.mjs).
import schedule from '../js/schedule.js';
import { proBadge } from './_lib/plan-badge.js';
import capture from '../js/email-capture.js';
const { parseVenueHours, normDaysAbbrev, schedGroupRows, schedFmt } = schedule;

// Canonical host. The apex (spotd.biz) 301s to www, so every canonical / og:url
// / sitemap URL must use www — the host that returns 200 — or Google treats the
// page as "Alternate page with proper canonical tag" and won't index it.
const SITE_URL = 'https://www.spotd.biz';

// SEO title/meta test overrides (2026-12-07, Shane's daily-SEO directive).
// Per-slug rewrites for the controlled CTR test on the top zero-click venue
// pages. Sources: goals/grow-and-monetize-spotd/hidden_files/
// seo-meta-drafts-2026-11-22.md and seo-bondst-check-2026-11-21.md; facts are
// the venues' own verified record data only (deals/hours as stored). Kill
// rule: a page under <5 clicks by day 14 (2026-12-21) at >=400 impressions in
// that window gets reverted. Every other venue keeps the template title/meta.
const TITLE_META_OVERRIDES = {
  'main-event-brea': {
    title: 'Main Event Brea Happy Hour — $12.99 Monday Night Madness, $19.99 Food + Fun Combos | Spotd',
    meta: 'Main Event Brea happy hour in Brea, Orange County: Food + Fun Combos from $19.99 daily, and Monday Night Madness — all-you-can-play activities or games $12.99 per person after 4pm on Mondays. Hours, deals & check-ins on Spotd.'
  },
  'bondst': {
    title: 'BondST NoHo NYC: Sushi & Japanese Restaurant at 6 Bond St | Spotd',
    meta: 'BondST in NoHo, New York — the original Bond Street sushi spot at 6 Bond St. Dinner & lounge nightly from 5:30pm: sushi, sashimi & cocktails in a NoHo townhouse. Hours, reviews & check-ins on Spotd.'
  },
  // Added 2026-12-08 (next page in the queue: highest-impression zero-click
  // venue pages, one at a time). Facts verified 2026-12-08 against the
  // venue's own site (bythesea.co): 1300 Orange Ave, Coronado; Mediterranean-
  // inspired seafood; open Wed–Mon from 4pm, closed Tue. The venue publishes
  // no happy hour and its record has has_happy_hour: false — no HH claim.
  // Kill rule: <5 clicks by day 14 (2026-12-22) at >=400 impressions in that
  // window gets reverted.
  'by-the-sea': {
    title: 'By The Sea Coronado: Mediterranean Seafood at 1300 Orange Ave | Spotd',
    meta: 'By The Sea in Coronado, San Diego — Mediterranean-inspired seafood & coastal dining at 1300 Orange Ave. Open Wed–Mon from 4pm, closed Tue, full bar. Hours, reviews & check-ins on Spotd.'
  },
  // Added 2026-12-09 (queue item 3, next highest-impression zero-click
  // venue page). Draft: seo-meta-drafts-2026-11-22.md §1. Facts re-verified
  // 2026-12-09 against the venue's own site
  // (sushisanrestaurant.com/river-north/happenings/): happy hour Mon–Thu
  // 4–6pm & Fri–Sun 3–5pm; $6 Japanese Beer | $6 Sake | $6 Wine; $10
  // cocktails; $6 snacks & maki. The draft's "Verified Nov 2026" claim is
  // updated to Dec 2026 to match today's re-verification. Kill rule: <5
  // clicks by day 14 (2026-12-23) at >=400 impressions in that window gets
  // reverted.
  'sushi-san': {
    title: 'Sushi-San Happy Hour in River North: $6 Beer, Sake & Wine | Spotd',
    meta: 'Sushi-San happy hour in River North, Chicago: Mon-Thu 4-6pm, Fri-Sun 3-5pm. $6 Japanese beer, sake & wine, $10 cocktails, $6 snacks & maki. Verified Dec 2026 on Spotd.'
  },
  // Added 2026-12-10 (queue item 3, next: highest-impression zero-click
  // venue page — 1,714 imp / 0 clicks Dec 2–8, query "night hawk
  // coronado" 904 imp / 0 clicks). Facts verified 2026-12-10 against
  // the venue's own site (thebabygrandcoronado.com/night-hawk):
  // 1315 Orange Ave, Coronado, at the Baby Grand Hotel; open-air
  // live-fire Greek/Mediterranean; hours Mon–Thu 11am–10pm, Fri
  // 11am–11pm, Sat 10am–11pm, Sun 10am–10pm, weekend brunch 10am–2pm.
  // The venue publishes no happy hour and its record has
  // has_happy_hour: false — no HH claim (BondST/By The Sea pattern).
  // The same verification found the DB hours string WRONG (it read
  // "Mon–Fri 11:30am–10pm", rendering Sat–Sun as Closed); the hours
  // correction was applied to the DB in the same pass. Kill rule: <5
  // clicks by day 14 (2026-12-24) at >=400 impressions in that window
  // gets reverted.
  'night-hawk': {
    title: 'Night Hawk Coronado: Live-Fire Greek Restaurant at 1315 Orange Ave | Spotd',
    meta: 'Night Hawk in Coronado, San Diego — open-air live-fire Greek & Mediterranean dining at the Baby Grand Hotel, 1315 Orange Ave. Open daily: Mon–Thu 11am–10pm, Fri–Sat till 11pm, weekend brunch 10am–2pm. Hours, reviews & check-ins on Spotd.'
  },
  // Added 2026-12-11 (queue item 3, next: highest-impression zero-click
  // venue page — 419 imp / 0 clicks Dec 3–9). Facts verified 2026-12-11
  // against the venue's own site (yardhouse.com Brea location page +
  // Brea-selected happy-hour page): 160 S Brea Blvd, Brea; happy hour
  // Mon–Fri 3–6pm — half-off select apps & ALL pizzas, $2 off beer,
  // wine, spirits & cocktails, $3 off 9oz wine, $4 off half yards; late
  // night happy hour Sun–Wed 10pm–close (drink specials only). The same
  // verification found the DB record stale: deals read "$2 off pints"
  // (understates the drink discount, omits late night entirely) and
  // hours claimed Sun 11am open (official: Sun 10am–12am); both were
  // corrected in the DB in the same pass. Kill rule: <5 clicks by day
  // 14 (2026-12-25) at >=400 impressions in that window gets reverted.
  'yard-house-brea': {
    title: 'Yard House Brea Happy Hour — Half-Off Apps & Pizzas, $2 Off Drafts | Spotd',
    meta: 'Yard House Brea happy hour in Brea, Orange County: Mon-Fri 3-6pm — half-off select apps & all pizzas, $2 off beer, wine, spirits & cocktails. Late-night happy hour Sun-Wed 10pm-close. Hours, deals & check-ins on Spotd.'
  },
  // Added 2026-12-12 (queue item 3, next: highest-impression zero-click
  // venue page — 424 imp / 0 clicks Dec 4–10; query "miss ada" 317 imp /
  // 0 clicks at position 11.3). Facts verified 2026-12-12 against the
  // venue's own site (missadanyc.com): 184 DeKalb Ave, Brooklyn, NY
  // 11205, Fort Greene; Mediterranean; dinner Tue–Sun, weekend brunch,
  // closed Mon. The venue publishes no happy hour — no HH claim (BondST /
  // By The Sea pattern). NOTE: the official site's structured hours
  // snippet suggests later dinner closes (10:30pm/11:30pm) than the DB
  // record (10pm/10pm/9pm); flagged for the venue-verification lane —
  // the meta below carries no closing times. Kill rule: <5 clicks by
  // day 14 (2026-12-26) at >=400 impressions in that window gets
  // reverted.
  'miss-ada': {
    title: 'Miss Ada Fort Greene: Mediterranean Restaurant at 184 DeKalb Ave, Brooklyn | Spotd',
    meta: 'Miss Ada in Fort Greene, Brooklyn — Mediterranean dining at 184 DeKalb Ave. Dinner Tue–Sun, weekend brunch Sat–Sun 11am–2:30pm, closed Mon. Hours, reviews & check-ins on Spotd.'
  },
  // Added 2026-12-13 (queue item 3, next: highest-impression zero-click
  // venue page not already in test — 406 imp / 0 clicks Dec 5–11).
  // Facts verified 2026-12-13 against the venue's own site
  // (acebounce.com): 230 N Clark St, Chicago, IL 60601, The Loop;
  // ping pong / shuffleboard / beer pong bar; happy hour weekdays
  // (Tue–Fri) from open to 7pm, $10 martinis; hours Tue–Thu 4pm–10pm,
  // Fri 3pm–12am, Sat 12pm–12am, closed Sun–Mon — all match the DB
  // record exactly, so no DB correction was needed. Kill rule: <5
  // clicks by day 14 (2026-12-27) at >=400 impressions in that window
  // gets reverted.
  'acebounce': {
    title: 'AceBounce Chicago Happy Hour — $10 Martinis, Ping Pong in The Loop | Spotd',
    meta: 'AceBounce happy hour in The Loop, Chicago: Tue-Fri from open to 7pm — $10 martinis at the ping pong bar at 230 N Clark St. Shuffleboard & beer pong too. Hours, deals & check-ins on Spotd.'
  },
  // Added 2026-12-15 (queue item 3, next: highest-impression zero-click
  // LIVE venue page not already in test — 1,187 imp / 0 clicks Dec 7–13;
  // /spots/shamrock was higher at 1,229 imp but returns 404 / is absent
  // from the venue sitemap, so it is a dead-page problem, not a snippet
  // problem — flagged separately, no override). Facts verified
  // 2026-12-15: 3114 NW 17th Ave, Miami, FL 33142, Allapattah; fresh
  // fish market + fry counter — fresh-fried whole snapper, ceviche made
  // to order, conch salad, stone crab in season; hours Mon–Sat 8am–6pm,
  // Sun 8am–3pm — corroborated by the venue's own site
  // (plazaseafoodmarket.com) and multiple current listings, and matches
  // the DB record exactly, so no DB correction was needed. The venue
  // publishes no happy hour — NO happy-hour claim (BondST pattern).
  // Kill rule: <5 clicks by day 14 (2026-12-29) at >=400 impressions in
  // that window gets reverted.
  'plaza-seafood-market': {
    title: 'Plaza Seafood Market Miami: Fresh Fish & Fried Snapper at 3114 NW 17th Ave | Spotd',
    meta: 'Plaza Seafood Market in Allapattah, Miami — fresh fish market & fry counter at 3114 NW 17th Ave. Fried whole snapper, ceviche & conch made to order. Open Mon–Sat 8am–6pm, Sun 8am–3pm. Hours, reviews & check-ins on Spotd.'
  },
  // Added 2026-12-16 (queue item 3, next: highest-impression zero-click
  // venue page not already in test — 947 imp / 0 clicks Dec 7–13, still
  // 416 imp / 0 clicks at position 8.8 Dec 8–14, i.e. page 1, so the
  // snippet is the lever). Facts verified 2026-12-16 against the venue's
  // own site (frenzienyc.com): 129 Atlantic Ave, Brooklyn, NY 11201, on
  // the Brooklyn Heights / Cobble Hill border; walk-in-only New York-
  // style sourdough pizza + natural wine bar from the Confidant team
  // (Brendan Kelley & Daniel Grossman); hours Mon–Wed 5pm–12am, Thu
  // 5pm–2am, Fri 4pm–2am, Sat 12pm–2am, Sun 12pm–12am per the DB record
  // and the page's own FAQ. The venue publishes no happy hour — NO
  // happy-hour claim (BondST pattern). No DB correction needed. Kill
  // rule: <5 clicks by day 14 (2026-12-30) at >=400 impressions in that
  // window gets reverted.
  'frenzie': {
    title: 'Frenzie Brooklyn Heights: Pizza & Natural Wine Bar at 129 Atlantic Ave | Spotd',
    meta: 'Frenzie in Brooklyn Heights, Brooklyn — walk-in-only New York-style sourdough pizza & natural wine bar from the Confidant team at 129 Atlantic Ave. Open late Fri–Sat till 2am. Hours, reviews & check-ins on Spotd.'
  }
};

/* ── helpers ─────────────────────────────────────── */

function esc(s) {
  if (!s) return '';
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// PostalAddress parts from the freeform address. ~97% of venue
// addresses are "street, City, ST ZIP" — only then do we split them;
// anything else keeps the whole string as streetAddress (never guess).
// The split also fixes addressLocality for suburban venues (the
// market-slug city is the metro, not the venue's actual city).
function parseAddress(addr) {
  const m = String(addr || '').match(/^(.*),\s*([^,]+),\s*([A-Z]{2})\s+(\d{5})(?:-\d{4})?\s*$/);
  if (!m) return null;
  return { street: m[1], locality: m[2], region: m[3], zip: m[4] };
}

function starHTML(rating) {
  let s = '';
  for (let i = 1; i <= 5; i++) {
    s += i <= rating
      ? '<span style="color:var(--coral)">&#9733;</span>'
      : '<span style="color:var(--border2)">&#9733;</span>';
  }
  return s;
}

/* ── Supabase fetch helpers ──────────────────────── */

// fetchAllRows lives in _lib/fetch-all-rows.js (shared with the directory
// and sitemap functions): it pages past the 1,000-row default cap via Range
// headers, verifies the collected rows against the count=exact total, and
// THROWS IncompleteFetchError instead of returning a partial index. Since
// the 7-city launch pushed active venues past 1,000, an un-paged or
// silently-truncated fetch drops ~900 venues — and resolving slugs against
// a partial index 404s venues that exist. The handler turns the throw into
// a retryable 503, never a 404.

// Lightweight venue index: only the columns needed to match the slug from the
// URL and build the "nearby" list. Previously this fetched the entire
// 69-column venues table (select=*) on every page render — ~5-8 MB per hit —
// which blew through the Supabase egress quota when crawlers worked through
// the venue pages. The full row for the single requested venue is fetched
// separately by id below.
async function fetchVenueIndex(supabaseUrl, serviceKey) {
  // Cached (10-min in-isolate TTL, see _lib/fetch-all-rows.js): this index
  // was the #1 egress driver — every CDN miss re-downloaded all 3,824 rows.
  return fetchAllRowsCached(
    `${supabaseUrl}/rest/v1/venues?active=eq.true&select=id,name,neighborhood,hours,city_slug`,
    { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }
  );
}

// Full row for one venue, by id, after the slug has been matched against the
// lightweight index above. One row instead of 4,000+.
async function fetchVenueById(supabaseUrl, serviceKey, venueId) {
  const res = await fetch(
    `${supabaseUrl}/rest/v1/venues?id=eq.${venueId}&select=*&limit=1`,
    { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } }
  );
  if (!res.ok) return null;
  const rows = await res.json();
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function fetchReviews(supabaseUrl, serviceKey, venueId) {
  const res = await fetch(
    `${supabaseUrl}/rest/v1/reviews?venue_id=eq.${venueId}&select=*&order=created_at.desc&limit=20`,
    { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } }
  );
  if (!res.ok) return [];
  // Item 20: demo-cohort reviews never reach public pages (service key
  // bypasses RLS). Fail closed: no id list → no reviews rather than a leak.
  return dropDemo(await res.json(), 'user_id', await demoIds(supabaseUrl, serviceKey), true);
}

/* ── Build the page ──────────────────────────────── */

function buildPage(venue, reviews, allVenues, seo) {
  const { canonSlug, slugById } = seo;
  const name = esc(venue.name);
  const hood = esc(venue.neighborhood || '');
  const city = venue.city_slug ? venue.city_slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : '';
  const address = esc(venue.address || '');
  const hours = esc(venue.hours || '');
  const deals = venue.deals || [];
  const cuisine = esc(venue.cuisine || '');
  // Sanitized city slug for the "Open in Spotd" deep links — lets /?spot=
  // enter the venue's own city before opening its modal (js/app.js). Same
  // allow-list as window.__spotdOrganicCity below.
  const spotCitySlug = String(venue.city_slug || '').replace(/[^a-z0-9-]/gi, '');
  const url = venue.url || '';
  const photoUrl = venue.photo_url || venue.photo_urls?.[0] || '';
  const ogImage = photoUrl || `${SITE_URL}/icons/icon-512.png`;

  // Compute average rating (Spotd reviews first, Google rating as fallback)
  const avgRating = reviews.length
    ? (reviews.reduce((s, r) => s + r.rating, 0) / reviews.length).toFixed(1)
    : null;
  const ratingCount = reviews.length;
  const googleRating = venue.google_rating ? parseFloat(venue.google_rating) : null;

  // Only venues with real happy-hour data get happy-hour titles, FAQ answers
  // and offer markup (see hasHappyHourSignal in _lib/seo.js).
  const isHH = hasHappyHourSignal(venue);

  // "Verified {Mon YYYY}" trust label — last_verified_at is maintained by the
  // deal-verification workflow (3to6 shows per-venue checked dates; this is
  // Spotd's equivalent, fed by real data, never fabricated).
  const verifiedLabel = isHH && venue.last_verified_at
    ? new Date(venue.last_verified_at).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
    : '';

  // Build amenity tags
  const amenities = [];
  if (isHH) amenities.push('Happy Hour');
  if (venue.has_live_music) amenities.push('Live Music');
  if (venue.has_trivia) amenities.push('Trivia');
  if (venue.has_karaoke) amenities.push('Karaoke');
  if (venue.has_sports_tv) amenities.push('Sports TV');
  if (venue.is_dog_friendly) amenities.push('Dog Friendly');
  if (venue.has_bingo) amenities.push('Bingo');
  if (venue.has_comedy) amenities.push('Comedy');
  if (venue.serves_beer) amenities.push('Beer');
  if (venue.serves_wine) amenities.push('Wine');
  if (venue.serves_cocktails) amenities.push('Cocktails');
  if (venue.outdoor_seating) amenities.push('Outdoor Seating');
  if (venue.good_for_groups) amenities.push('Good for Groups');
  if (venue.reservable) amenities.push('Reservable');

  // Build meta description
  const dealText = deals.length ? ` ${isHH ? 'Deals' : 'Highlights'}: ${deals.slice(0, 2).join(', ')}.` : '';
  const metaDescTemplate = `${venue.name}${isHH ? ' happy hour' : ''}${hood ? ` in ${venue.neighborhood}` : ''}${city ? `, ${city}` : ''}.${dealText}${hours ? ` Hours: ${hours}.` : ''}${verifiedLabel ? ` Deal info verified ${verifiedLabel}.` : ''} See reviews, deals & check in on Spotd.`;

  // Title/meta test overrides (see TITLE_META_OVERRIDES above): only the
  // slugs in the controlled test get rewritten title/meta; all other venues
  // keep the template values byte-for-byte.
  const seoOverride = TITLE_META_OVERRIDES[canonSlug] || null;
  const metaDesc = seoOverride ? seoOverride.meta : metaDescTemplate;
  const pageTitle = seoOverride
    ? esc(seoOverride.title)
    : `${name}${isHH ? ' Happy Hour' : ''}${hood ? ` in ${esc(venue.neighborhood)}` : ''}${city ? `, ${esc(city)}` : ''} | Spotd`;

  // Canonical neighborhood (freeform variants like "Gaslamp" / "PB" collapse to
  // one slug so the hub link below always resolves to the canonical page).
  const hoodCanon = canonicalHood(venue.neighborhood);
  const hoodSlug = hoodCanon ? hoodCanon.slug : '';
  const hoodName = hoodCanon ? hoodCanon.name : '';

  // JSON-LD: LocalBusiness
  const parsedAddr = address ? parseAddress(venue.address) : null;
  const priceRange = ({ 1: '$', 2: '$$', 3: '$$$', 4: '$$$$' })[venue.price_level] || null;
  const jsonLd = {
    '@context': 'https://schema.org',
    // Most specific honest type: Restaurant when a cuisine is known,
    // BarOrPub for drink-led spots with no cuisine, else LocalBusiness.
    '@type': cuisine ? 'Restaurant'
      : (venue.serves_beer || venue.serves_wine || venue.serves_cocktails) ? 'BarOrPub'
      : 'LocalBusiness',
    name: venue.name,
    ...(address && {
      address: {
        '@type': 'PostalAddress',
        ...(parsedAddr
          ? { streetAddress: parsedAddr.street, addressLocality: parsedAddr.locality, addressRegion: parsedAddr.region, postalCode: parsedAddr.zip }
          : { streetAddress: venue.address, ...(city && { addressLocality: city }) }),
        addressCountry: 'US'
      }
    }),
    ...(venue.lat && venue.lng && { geo: { '@type': 'GeoCoordinates', latitude: venue.lat, longitude: venue.lng } }),
    ...(url && { url }),
    ...(photoUrl && { image: photoUrl }),
    ...(venue.phone && { telephone: venue.phone }),
    ...(priceRange && { priceRange }),
    ...(cuisine && { servesCuisine: venue.cuisine }),
    // Only Spotd's own reviews go in AggregateRating. The Google rating stays
    // visible on-page but never in markup: Google's review-snippet policy
    // forbids third-party ratings, and without a count it is invalid anyway.
    // The ratingCount > 0 guard is explicit (not just implied by avgRating)
    // because GSC's Review snippets report flags ANY aggregateRating lacking
    // ratingCount/reviewCount ('Either "ratingCount" or "reviewCount" should
    // be specified', first detected 2026-11-12): the count-less Google-rating
    // fallback block was removed 2026-11-06 (8ca8bce), and this guard keeps
    // the invariant structural so no future rating source can reintroduce a
    // count-less block. Never emit a rating without its real review count.
    ...(avgRating && ratingCount > 0 ? {
      aggregateRating: {
        '@type': 'AggregateRating',
        ratingValue: avgRating,
        reviewCount: ratingCount,
        bestRating: '5',
        worstRating: '1'
      }
    } : {}),
    ...(isHH && deals.length && {
      hasOfferCatalog: {
        '@type': 'OfferCatalog',
        name: 'Happy Hour Deals',
        itemListElement: deals.map(d => ({
          '@type': 'Offer',
          description: d
        }))
      }
    }),
    // openingHoursSpecification — only when days[] and the freeform hours
    // string are both unambiguous. Parsed conservatively (see _lib/seo.js);
    // the block is omitted entirely rather than emitting guessed hours.
    ...(() => {
      const ohs = openingHoursSpec(venue.days, venue.hours);
      return ohs ? {
        openingHoursSpecification: {
          '@type': 'OpeningHoursSpecification',
          dayOfWeek: ohs.dayOfWeek,
          opens: ohs.opens,
          closes: ohs.closes
        }
      } : {};
    })()
  };

  // BreadcrumbList JSON-LD
  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: SITE_URL },
      { '@type': 'ListItem', position: 2, name: 'Spots', item: `${SITE_URL}/spots` },
      { '@type': 'ListItem', position: 3, name: venue.name, item: `${SITE_URL}/spots/${canonSlug}` }
    ]
  };

  // Venue FAQ — every answer is built from this venue's own data (deals,
  // hours/days, address). No generic filler; the block is omitted when the
  // venue has none of the underlying data.
  const venueFaqs = [];
  if (isHH && deals.length) {
    venueFaqs.push({
      q: `Does ${venue.name} have happy hour?`,
      a: `Yes. Current deals at ${venue.name} include ${deals.slice(0, 2).join('; ')}${deals.length > 2 ? `, plus ${deals.length - 2} more listed on this page` : ''}.${verifiedLabel ? ` Deal information last verified ${verifiedLabel} — confirm with the venue before you go, as times change often.` : ''}`
    });
  }
  if (venue.hours) {
    // V11 follow-up: this block used to answer "When is happy hour?" with the
    // venue's GENERAL operating hours — the same field/label mismatch the
    // spot-info row had (now "Hours"). The hours field is not a happy-hour
    // time, and this copy feeds FAQPage JSON-LD that Google indexes verbatim
    // (e.g. "lists happy hour as Daily 11am–10pm" while the real deal was
    // Mon–Fri 2–6pm). Ask about hours; don't mislabel them as happy hour.
    // 2026-11-05 (qa-2026-11-04-ssr-faq-days): the answer used to append
    // the venue's days[] list after the hours — but days[] holds the
    // HAPPY-HOUR days, not the open days, so a 7-day venue with Mon–Fri
    // happy hour read as "open [Sat/Sun hours] on Monday…Friday" — i.e.
    // closed weekends — in
    // both the visible FAQ and the indexed FAQPage JSON-LD. Hours render
    // from `hours` alone; HH days live in the deals list.
    venueFaqs.push({
      q: `What are ${venue.name}'s hours?`,
      a: `${venue.name} is open ${venue.hours}.`
    });
  }
  if (venue.address) {
    venueFaqs.push({
      q: `Where is ${venue.name} located?`,
      a: `${venue.name} is at ${venue.address}${venue.neighborhood ? ` in the ${venue.neighborhood} neighborhood` : ''}${city ? `, ${city}` : ''}.${venue.phone ? ` Call ${venue.phone}.` : ''}`
    });
  }
  const venueFaqLd = venueFaqs.length ? {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: venueFaqs.map(f => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a }
    }))
  } : null;

  // Official social profiles (primary sources — the E-E-A-T mechanic the
  // teardown calls out: link to the venue's own properties, not Yelp).
  const socials = [];
  if (venue.instagram) socials.push(['Instagram', venue.instagram]);
  if (venue.facebook) socials.push(['Facebook', venue.facebook]);
  if (venue.twitter) socials.push(['Twitter', venue.twitter]);
  if (venue.tiktok) socials.push(['TikTok', venue.tiktok]);
  const phoneHref = venue.phone ? String(venue.phone).replace(/[^+\d]/g, '') : '';

  // Nearby venues (same neighborhood, max 6). Links use the canonical
  // (disambiguated) slug so same-named venues in other cities resolve correctly.
  const nearby = allVenues
    .filter(v => v.id !== venue.id && v.neighborhood === venue.neighborhood)
    .slice(0, 6);

  // Grouped schedule + open-status pill (2026-10-14, SSR proposal):
  // when the canonical parser fully resolves the venue's hours, render
  // the grouped schedule table server-side (time-invariant, so the
  // day-long edge cache stays correct) plus an empty pill placeholder
  // that js/spots-status.js hydrates at view time — a verdict is never
  // baked into cached HTML. When parsing fails, the Details row below
  // keeps the raw hours string, exactly the modal's fallback. Days are
  // normalized first (mixed "Mon"/"Monday" formats) or the parser's
  // safety check would silently disable itself.
  // SSR open-status (Phase-2 rebuild, 2026-10-14 — replaces ac90bea,
  // which was rolled back in c506fe4 within the hour): the grouped
  // schedule table is time-invariant, but the open/closed VERDICT is
  // never baked into this HTML — js/spots-status.js computes it at view
  // time from the venue's own city timezone via the shared parser, the
  // exact path the in-app modal uses (parse-normalized → zonedNow →
  // getOpenStatus). Grouping is the shared Mon-first partition, so the
  // table here and the modal's can never disagree or split a weekend.
  const SSR_OPEN_STATUS_ENABLED = true;
  const schedDaysNorm = normDaysAbbrev(venue.days);
  const schedParsed = venue.hours ? parseVenueHours(venue.hours, schedDaysNorm) : { ok: false };
  const schedHoursHTML = (SSR_OPEN_STATUS_ENABLED && schedParsed.ok) ? `
          <div class="sched-status" data-open-status data-hours="${esc(venue.hours)}" data-days="${esc((schedDaysNorm || []).join(','))}" data-city="${esc(venue.city_slug || '')}" style="display:none"></div>
          <div>${schedGroupRows(schedParsed).map(r => {
            const dayLabel = r.days.length > 1 ? `${r.days[0]} – ${r.days[r.days.length - 1]}` : r.days[0];
            const timeLabel = r.hours ? `${schedFmt(r.hours.open)} – ${schedFmt(r.hours.close)}` : 'Closed';
            return `<div class="sched-row${r.hours ? '' : ' sched-row--closed'}"><span class="sched-row-days">${dayLabel}</span><span class="sched-row-time">${timeLabel}</span></div>`;
          }).join('')}</div>` : null;

  return `<!DOCTYPE html>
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
<title>${pageTitle}</title>
<meta name="description" content="${esc(metaDesc)}">
<link rel="canonical" href="${SITE_URL}/spots/${canonSlug}">

<!-- Open Graph -->
<meta property="og:type" content="place">
<meta property="og:url" content="${SITE_URL}/spots/${canonSlug}">
<meta name="twitter:url" content="${SITE_URL}/spots/${canonSlug}">
<meta property="og:title" content="${name}${hood ? ` — ${esc(venue.neighborhood)}` : ''} | Spotd">
<meta property="og:description" content="${esc(metaDesc)}">
<meta property="og:image" content="${esc(ogImage)}">
<meta property="og:site_name" content="Spotd">
${venue.lat && venue.lng ? `<meta property="place:location:latitude" content="${venue.lat}">
<meta property="place:location:longitude" content="${venue.lng}">` : ''}

<!-- Twitter Card -->
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${name}${hood ? ` — ${esc(venue.neighborhood)}` : ''}">
<meta name="twitter:description" content="${esc(metaDesc)}">
<meta name="twitter:image" content="${esc(ogImage)}">

<meta name="robots" content="index, follow">
<meta name="keywords" content="${name}, happy hour ${hood || city}, ${hood ? hood + ' happy hour, ' : ''}${city} bar deals, ${cuisine ? cuisine + ' ' + city + ', ' : ''}drink specials${hood ? ' ' + hood : ''}">

<!-- Structured Data -->
<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
<script type="application/ld+json">${JSON.stringify(breadcrumbLd)}</script>
${venueFaqLd ? `<script type="application/ld+json">${JSON.stringify(venueFaqLd)}</script>` : ''}

<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Cabinet+Grotesk:wght@400;500;700;800;900&family=DM+Sans:ital,wght@0,300;0,400;0,500;0,600;1,400&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/css/style.css">
<link rel="stylesheet" href="/css/blog.css">
<style>
  body { background: var(--bg); color: var(--text); margin: 0; font-family: 'DM Sans', sans-serif; }
  .spot-wrap { max-width: 640px; margin: 0 auto; padding: 0 16px 80px; }

  .spot-hero { position: relative; border-radius: 18px; overflow: hidden; margin-bottom: 20px; aspect-ratio: 16/10; background: var(--bg2); }
  .spot-hero img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .spot-hero-empty { display: flex; align-items: center; justify-content: center; height: 100%; font-size: 48px; color: var(--muted); }

  .spot-header { margin-bottom: 16px; }
  .spot-name { font-family: 'Cabinet Grotesk', sans-serif; font-weight: 900; font-size: 28px; color: var(--ink); letter-spacing: -.5px; line-height: 1.2; margin-bottom: 6px; }
  .spot-header .pro-badge { margin: 0 0 8px; }
  .spot-meta { font-size: 14px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .spot-meta-sep { color: var(--border); }
  .spot-rating { display: flex; align-items: center; gap: 4px; font-weight: 600; color: var(--ink); }
  .spot-rating-stars { font-size: 16px; letter-spacing: 1px; }

  .spot-cta { display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; padding: 16px 24px; margin: 20px 0; border-radius: 14px; font-family: 'Cabinet Grotesk', sans-serif; font-weight: 800; font-size: 16px; background: var(--coral); color: #fff; border: none; cursor: pointer; text-decoration: none; box-shadow: 0 4px 16px rgba(255,107,74,0.3); transition: opacity .15s, transform .15s; }
  .spot-cta:active { opacity: .88; transform: scale(.98); }
  .spot-cta-sec { background: var(--card); color: var(--coral); border: 1.5px solid var(--border2); box-shadow: var(--shadow); margin-top: -8px; }

  .spot-section { margin-bottom: 20px; }
  .spot-section-title { font-family: 'Cabinet Grotesk', sans-serif; font-weight: 800; font-size: 18px; color: var(--ink); margin-bottom: 10px; }

  .spot-card { background: var(--card); border: 1px solid var(--border2); border-radius: 14px; padding: 16px; box-shadow: var(--shadow); }
  .spot-info-row { display: flex; align-items: flex-start; gap: 10px; padding: 10px 0; border-bottom: 1px solid var(--border2); }
  .spot-info-row:last-child { border-bottom: none; }
  .spot-info-icon { width: 20px; text-align: center; flex-shrink: 0; color: var(--coral); margin-top: 1px; }
  .spot-info-label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: .4px; font-weight: 600; margin-bottom: 2px; }
  .spot-info-value { font-size: 14px; color: var(--text); line-height: 1.4; }
  .spot-info-value a { color: var(--coral); text-decoration: none; }

  .spot-tags { display: flex; flex-wrap: wrap; gap: 6px; }
  .spot-tag { font-size: 12px; font-weight: 600; padding: 5px 12px; border-radius: 50px; background: var(--coral-dim); color: var(--coral); border: 1px solid rgba(255,107,74,0.15); }

  .spot-deal { display: flex; align-items: flex-start; gap: 10px; padding: 12px 14px; background: var(--card); border: 1px solid var(--border2); border-radius: 12px; margin-bottom: 6px; box-shadow: var(--shadow); }
  .spot-deal-icon { font-size: 16px; flex-shrink: 0; margin-top: 1px; }
  .spot-deal-text { font-size: 14px; color: var(--text); line-height: 1.4; }

  .spot-review { padding: 14px; background: var(--card); border: 1px solid var(--border2); border-radius: 14px; margin-bottom: 8px; box-shadow: var(--shadow); }
  .spot-review-header { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
  .spot-review-name { font-weight: 700; font-size: 14px; color: var(--ink); }
  .spot-review-date { font-size: 11px; color: var(--muted); }
  .spot-review-text { font-size: 14px; color: var(--text); line-height: 1.5; font-style: italic; }

  .spot-nearby { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .spot-nearby-card { display: block; background: var(--card); border: 1px solid var(--border2); border-radius: 14px; padding: 14px; text-decoration: none; box-shadow: var(--shadow); transition: transform .15s; }
  .spot-nearby-card:active { transform: scale(.97); }
  .spot-nearby-name { font-family: 'Cabinet Grotesk', sans-serif; font-weight: 700; font-size: 14px; color: var(--ink); margin-bottom: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .spot-nearby-meta { font-size: 11px; color: var(--muted); }

  .spot-footer { text-align: center; padding: 32px 0; border-top: 1px solid var(--border2); margin-top: 20px; }
  .spot-footer-text { font-size: 13px; color: var(--muted); margin-bottom: 12px; }

  .spot-promo { background: linear-gradient(135deg, var(--coral-dim), rgba(255,107,74,0.08)); border: 1px solid rgba(255,107,74,0.2); border-radius: 14px; padding: 16px; margin-bottom: 20px; }
  .spot-promo-code { font-family: 'Cabinet Grotesk', sans-serif; font-weight: 800; font-size: 18px; color: var(--coral); letter-spacing: 1px; }
  .spot-promo-desc { font-size: 13px; color: var(--text); margin-top: 4px; }

  @media (max-width: 480px) {
    .spot-nearby { grid-template-columns: 1fr; }
    .spot-name { font-size: 24px; }
  }
</style>

<script> /* Consent-gated Google Analytics: gtag.js loads only after the visitor explicitly accepts analytics (see js/consent.js). Until then gtag() is a harmless stub. */ window.dataLayer = window.dataLayer || []; function gtag(){ window.dataLayer.push(arguments); } function spotdLoadGA(){ if (window.__spotdGABooted) return; try { if (localStorage.getItem('spotd_disable_ga') || localStorage.getItem('spotd_internal')) return; } catch (e) {} window.__spotdGABooted = true; var s = document.createElement('script'); s.async = true; s.src = 'https://www.googletagmanager.com/gtag/js?id=G-5271Q2407Q'; document.head.appendChild(s); gtag('js', new Date()); gtag('config', 'G-5271Q2407Q'); } try { if (localStorage.getItem('spotd_consent') === 'granted') spotdLoadGA(); } catch (e) {} document.addEventListener('spotd:consent', function(){ if (window.__spotdConsent === 'granted') spotdLoadGA(); }); </script>
</head>
<body data-venue-view="${esc(String(venue.id))}" data-city="${spotCitySlug}">

<nav class="blog-nav">
  <a href="/" class="nav-brand">
    <img src="/spotd_logo_v5.png" alt="Spotd" class="nav-logo-img"
      onerror="this.style.display='none';this.nextElementSibling.style.display='inline'">
    <span style="display:none">Spotd</span>
  </a>
  <div class="blog-nav-links">
    <a href="/blog.html" class="blog-nav-link">Blog</a>
    <a href="/" class="blog-nav-cta">Open Spotd</a>
  </div>
</nav>

<main class="spot-wrap">

  <!-- Hero Image -->
  <div class="spot-hero">
    ${photoUrl
      ? `<img src="${esc(photoUrl)}" alt="${name} — ${hood || city}">`
      : `<div class="spot-hero-empty">📍</div>`}
  </div>

  <!-- Header -->
  <div class="spot-header">
    <h1 class="spot-name">${name}</h1>
    ${proBadge(venue)}
    <div class="spot-meta">
      ${hood ? `<span>${esc(venue.neighborhood)}</span><span class="spot-meta-sep">·</span>` : ''}
      ${city ? `<span>${esc(city)}</span>` : ''}
      ${avgRating ? `<span class="spot-meta-sep">·</span><span class="spot-rating"><span class="spot-rating-stars">${starHTML(Math.round(parseFloat(avgRating)))}</span> ${avgRating} (${ratingCount})</span>` : ''}
      ${!avgRating && googleRating ? `<span class="spot-meta-sep">·</span><span class="spot-rating"><span class="spot-rating-stars">${starHTML(Math.round(googleRating))}</span> ${googleRating.toFixed(1)} <span style="font-weight:400;color:var(--muted)">on Google</span></span>` : ''}
      ${avgRating && googleRating ? `<span class="spot-meta-sep">·</span><span style="color:var(--muted)">${googleRating.toFixed(1)} on Google</span>` : ''}
      ${venue.owner_verified ? '<span class="spot-meta-sep">·</span><span style="color:var(--coral);font-weight:600">✓ Verified</span>' : ''}
      ${verifiedLabel ? `<span class="spot-meta-sep">·</span><span style="color:var(--muted)" title="Deal information last checked">Deals verified ${verifiedLabel}</span>` : ''}
    </div>
  </div>

  ${venue.description ? `
  <!-- About — the venue's own editorial description (94% of venues have one).
       This is the single biggest thin-content fix on venue pages. -->
  <div class="spot-section">
    <h2 class="spot-section-title">About ${name}</h2>
    <div class="spot-card">
      <p style="font-size:14px;color:var(--text);line-height:1.6;margin:0">${esc(venue.description)}</p>
    </div>
  </div>` : ''}

  <!-- Primary CTA -->
  <a href="/?spot=${venue.id}&city=${spotCitySlug}" class="spot-cta">
    Open in Spotd — See Deals & Check In
  </a>

  ${venue.promo_code ? `
  <div class="spot-promo">
    <div class="spot-promo-code">${esc(venue.promo_code)}</div>
    ${venue.promo_description ? `<div class="spot-promo-desc">${esc(venue.promo_description)}</div>` : ''}
  </div>` : ''}

  <!-- Deals -->
  ${deals.length ? `
  <div class="spot-section">
    <h2 class="spot-section-title">${isHH ? 'Happy Hour Deals' : 'Highlights'}</h2>
    ${deals.map(d => `
    <div class="spot-deal">
      <div class="spot-deal-icon">🍹</div>
      <div class="spot-deal-text">${esc(d)}</div>
    </div>`).join('')}
  </div>` : ''}

  ${capture.block({ type: 'venue', venueId: venue.id, venueName: venue.name, hasHH: isHH, hood: hoodName, hoodSlug, city: venue.city_slug })}

  <!-- Details Card -->
  <div class="spot-section">
    <h2 class="spot-section-title">Details</h2>
    <div class="spot-card">
      ${address ? `
      <div class="spot-info-row">
        <div class="spot-info-icon">📍</div>
        <div>
          <div class="spot-info-label">Address</div>
          <div class="spot-info-value">${esc(venue.address)}</div>
        </div>
      </div>` : ''}
      ${hours ? `
      <div class="spot-info-row">
        <div class="spot-info-icon">🕐</div>
        <div>
          <div class="spot-info-label">Hours</div>
          <div class="spot-info-value">${schedHoursHTML || `${hours}`}</div>
        </div>
      </div>` : ''}
      ${cuisine ? `
      <div class="spot-info-row">
        <div class="spot-info-icon">🍽️</div>
        <div>
          <div class="spot-info-label">Cuisine</div>
          <div class="spot-info-value">${cuisine}</div>
        </div>
      </div>` : ''}
      ${venue.phone ? `
      <div class="spot-info-row">
        <div class="spot-info-icon">📞</div>
        <div>
          <div class="spot-info-label">Phone</div>
          <div class="spot-info-value"><a href="tel:${esc(phoneHref)}">${esc(venue.phone)}</a></div>
        </div>
      </div>` : ''}
      ${url ? `
      <div class="spot-info-row">
        <div class="spot-info-icon">🔗</div>
        <div>
          <div class="spot-info-label">Website</div>
          <div class="spot-info-value"><a href="${esc(url)}" target="_blank" rel="noopener">${esc(url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</a></div>
        </div>
      </div>` : ''}
      ${socials.length ? `
      <div class="spot-info-row">
        <div class="spot-info-icon">📣</div>
        <div>
          <div class="spot-info-label">Follow</div>
          <div class="spot-info-value">${socials.map(([label, href]) => `<a href="${esc(href)}" target="_blank" rel="noopener" style="margin-right:10px">${label}</a>`).join('')}</div>
        </div>
      </div>` : ''}
    </div>
  </div>

  <!-- Amenity Tags -->
  ${amenities.length ? `
  <div class="spot-section">
    <h2 class="spot-section-title">What's Here</h2>
    <div class="spot-tags">
      ${amenities.map(a => `<span class="spot-tag">${esc(a)}</span>`).join('')}
    </div>
  </div>` : ''}

  <!-- Reviews -->
  ${reviews.length ? `
  <div class="spot-section">
    <h2 class="spot-section-title">Reviews (${ratingCount})</h2>
    ${reviews.slice(0, 10).map(r => `
    <div class="spot-review">
      <div class="spot-review-header">
        <span class="spot-review-name">${esc(r.name || 'Spotd User')}</span>
        <span style="font-size:14px">${starHTML(r.rating)}</span>
        <span class="spot-review-date">${new Date(r.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span>
      </div>
      ${r.text ? `<div class="spot-review-text">"${esc(r.text)}"</div>` : ''}
    </div>`).join('')}
    ${ratingCount > 10 ? `<p style="font-size:13px;color:var(--muted);text-align:center;margin-top:12px">+ ${ratingCount - 10} more reviews — <a href="/?spot=${venue.id}&city=${spotCitySlug}" style="color:var(--coral);text-decoration:none;font-weight:600">see all in Spotd</a></p>` : ''}
  </div>` : ''}

  <!-- Secondary CTA -->
  <a href="/?spot=${venue.id}&city=${spotCitySlug}" class="spot-cta spot-cta-sec">
    See More on Spotd
  </a>

  ${venueFaqs.length ? `
  <!-- Venue FAQ — answers built from this venue's own data -->
  <div class="spot-section">
    <h2 class="spot-section-title">${name} FAQs</h2>
    <div class="spot-card" style="padding:6px 16px">
      ${venueFaqs.map((f, i) => `
      <div style="padding:12px 0${i < venueFaqs.length - 1 ? ';border-bottom:1px solid var(--border2)' : ''}">
        <div style="font-weight:700;font-size:14px;color:var(--ink);margin-bottom:4px">${esc(f.q)}</div>
        <div style="font-size:14px;color:var(--text);line-height:1.5">${esc(f.a)}</div>
      </div>`).join('')}
    </div>
  </div>` : ''}

  <!-- Nearby Spots -->
  ${nearby.length ? `
  <div class="spot-section">
    <h2 class="spot-section-title">More in ${esc(venue.neighborhood)}</h2>
    <div class="spot-nearby">
      ${nearby.map(v => `
      <a href="/spots/${slugById.get(v.id) || slugify(v.name)}" class="spot-nearby-card" data-vid="${esc(String(v.id))}" data-imp-src="site_nearby">
        <div class="spot-nearby-name">${esc(v.name)}</div>
        <div class="spot-nearby-meta">${esc(v.neighborhood || '')}${v.hours ? ` · ${esc(v.hours)}` : ''}</div>
      </a>`).join('')}
    </div>
  </div>` : ''}

  <!-- Neighborhood happy-hour hub (internal linking: venue -> canonical hood page) -->
  ${hoodSlug && venue.city_slug ? `
  <div class="spot-section">
    <h2 class="spot-section-title">More happy hours in ${esc(hoodName)}</h2>
    <a href="/happy-hour/${esc(venue.city_slug)}/${hoodSlug}" class="spot-cta spot-cta-sec" style="margin-top:0">
      Browse ${esc(hoodName)} happy hours &rarr;
    </a>
  </div>` : ''}

  <!-- Footer -->
  <div class="spot-footer">
    <div class="spot-footer-text">Find the best happy hours, trivia, live music & events near you.</div>
    <a href="/" class="spot-cta" style="display:inline-flex;width:auto;padding:14px 32px;font-size:15px">
      Explore Spotd
    </a>
    <div style="margin-top:18px;font-size:13px;line-height:1.9">
      ${city ? `<a href="${SITE_URL}/happy-hour/${esc(venue.city_slug)}" style="color:var(--coral);text-decoration:none;font-weight:600">More ${esc(city)} happy hours</a> · ` : ''}<a href="${SITE_URL}/spots" style="color:var(--coral);text-decoration:none;font-weight:600">All spots</a> · <a href="/blog.html" style="color:var(--coral);text-decoration:none;font-weight:600">Blog</a> · <a href="/about.html" style="color:var(--coral);text-decoration:none;font-weight:600">About</a>
    </div>
  </div>

</main>

<script defer src="/js/consent.js?v=20261215a"></script>
<script defer src="/js/site-analytics.js?v=20261215a"></script>
<script defer src="/js/email-capture.js?v=20261228b"></script>
<script defer src="/js/impressions.js?v=20261224a"></script>
<script>window.__spotdOrganicCity='${String(venue.city_slug || '').replace(/[^a-z0-9-]/gi, '')}';</script>
<script defer src="/js/organic-cta.js?v=20261228a"></script>
${schedHoursHTML ? `<script defer src="/js/schedule.js?v=20261017a"></script>
<script defer src="/js/spots-status.js?v=20261014a"></script>` : ''}
</body>
</html>`;
}

/* ── Handler ──────────────────────────────────────── */

export default async function handler(req) {
  const blocked = botGate(req);
  if (blocked) return blocked;
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey  = process.env.SUPABASE_SERVICE_KEY;

  if (!supabaseUrl || !serviceKey) {
    return new Response('Server configuration error', { status: 500 });
  }

  const reqUrl = new URL(req.url);
  const slug = (reqUrl.searchParams.get('slug') || '').replace(/^\/+|\/+$/g, '').toLowerCase();

  if (!slug) {
    return new Response('Not found', { status: 404 });
  }

  try {
    const venueIndex = await fetchVenueIndex(supabaseUrl, serviceKey);
    // Canonical slug map (two-pass: winners keep their natural slug, losers
    // get `<slug>-<city_slug>`). Pass rows in fetch order so "first" matches
    // the historical .find() resolution — currently-indexed URLs never change.
    const { byId: slugById, bySlug } = canonicalVenueSlugs(venueIndex);
    const match = bySlug.get(slug);
    const venue = match ? await fetchVenueById(supabaseUrl, serviceKey, match.id) : null;

    if (!venue) {
      // 404 page
      return new Response(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Spot Not Found — Spotd</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/style.css"><link rel="stylesheet" href="/css/blog.css"><link href="https://fonts.googleapis.com/css2?family=Cabinet+Grotesk:wght@400;700;800;900&family=DM+Sans:wght@400;500;600&display=swap" rel="stylesheet"></head><body style="background:var(--bg);display:flex;flex-direction:column;min-height:100vh"><nav class="blog-nav"><a href="/" class="nav-brand"><img src="/spotd_logo_v5.png" alt="Spotd" class="nav-logo-img" onerror="this.style.display='none'"></a><div class="blog-nav-links"><a href="/" class="blog-nav-cta">Open Spotd</a></div></nav><div style="flex:1;display:flex;align-items:center;justify-content:center;text-align:center;padding:40px"><div><div style="font-size:48px;margin-bottom:16px">🍹</div><h1 style="font-family:'Cabinet Grotesk',sans-serif;font-size:24px;color:var(--ink);margin-bottom:8px">Spot not found</h1><p style="color:var(--muted);margin-bottom:20px">This venue doesn't exist or has been removed.</p><a href="/" style="color:var(--coral);font-weight:600;text-decoration:none">Browse all spots on Spotd →</a></div></div></body></html>`, {
        status: 404,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
      });
    }

    const reviews = await fetchReviews(supabaseUrl, serviceKey, venue.id);
    const canonSlug = slugById.get(venue.id) || slugify(venue.name);
    const html = buildPage(venue, reviews, venueIndex, { canonSlug, slugById });

    // Cache policy (tightened 2026-10-14, Phase-2 SSR status fix): the
    // ac90bea day-fresh + week-long SWR window let edited venue hours
    // serve stale for days. One hour fresh / one day SWR bounds hours
    // staleness to ~1h while keeping most crawler traffic off the DB.
    // The open/closed verdict itself is computed client-side at view
    // time (js/spots-status.js), so it is never frozen by this cache.
    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400'
      }
    });
  } catch (err) {
    if (err instanceof IncompleteFetchError) {
      // Venue index could not be assembled completely — fail loud with a
      // retryable 503 rather than resolving this slug against partial data
      // (a partial index is what 404'd existing venues in Oct 2026).
      console.error('[spots] venue index fetch incomplete:', err.message);
      return serviceUnavailableResponse();
    }
    return new Response('Internal server error', { status: 500 });
  }
}
