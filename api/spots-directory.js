export const config = { runtime: 'edge' };

import { canonicalVenueSlugs } from './_lib/seo.js';
import { botGate } from './_lib/botgate.js';
import { fetchAllRowsCached, IncompleteFetchError, serviceUnavailableResponse } from './_lib/fetch-all-rows.js';
import capture from '../js/email-capture.js';

// Canonical host — www serves 200, the apex redirects. Keep canonical / og:url /
// JSON-LD on www so Google indexes the served URL rather than the redirect.
const SITE_URL = 'https://www.spotd.biz';

/* ── helpers ─────────────────────────────────────── */

// slugify lives in _lib/seo.js (used internally by canonicalVenueSlugs).

function esc(s) {
  if (!s) return '';
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function cityName(slug) {
  return (slug || '').replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function teaser(deals) {
  if (!deals || !deals.length) return '';
  const d = String(deals[0]);
  return d.length > 70 ? d.slice(0, 67).trimEnd() + '…' : d;
}

/* ── Supabase fetch ──────────────────────────────── */

// fetchAllRows lives in _lib/fetch-all-rows.js: it pages past PostgREST's
// 1,000-row cap via Range headers, verifies completeness against the
// count=exact total, and THROWS IncompleteFetchError on failure — a partial
// result must never render as the full directory (without paging at all,
// order exhausted the 1,000-row budget at Austin→NY, so San Diego + Orange
// County (851 venues) were absent from /spots). The handler answers 503.

async function fetchVenues(supabaseUrl, serviceKey) {
  // Mirror the sitemap: only venues with a real photo are indexable. Photoless
  // venues render as grey placeholders and stay out of Google's index.
  // NOTE: no order= param here. Rows arrive in PostgREST default (physical)
  // order — the same relative order api/spots.js sees — so the canonical slug
  // map below assigns plain slugs to the same "first" venues /spots/<slug>
  // resolves to. Display sorting happens in JS after the map is built, so the
  // page order is unchanged. id is needed for the slug lookup.
  // Cached (10-min in-isolate TTL, see _lib/fetch-all-rows.js) — same
  // egress rationale as api/spots.js's venue index.
  return fetchAllRowsCached(
    `${supabaseUrl}/rest/v1/venues?active=eq.true&select=id,name,neighborhood,city_slug,deals`,
    { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }
  );
}

/* ── Handler ─────────────────────────────────────── */

export default async function handler(req) {
  const blocked = botGate(req);
  if (blocked) return blocked;
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey  = process.env.SUPABASE_SERVICE_KEY;

  if (!supabaseUrl || !serviceKey) {
    return new Response('Server configuration error', { status: 500 });
  }

  try {
    const venues = await fetchVenues(supabaseUrl, serviceKey);

    // Canonical slugs for cross-city name collisions (winners keep the plain
    // slug, losers get `<slug>-<city_slug>`). Computed over physical fetch
    // order so winners match /spots/<slug> resolution.
    const { byId: slugById } = canonicalVenueSlugs(venues);
    const canonSlug = (v) => slugById.get(v.id) || v.name;

    // Display order (previously done in SQL): city, then name.
    venues.sort((a, b) => {
      const ca = a.city_slug || 'other', cb = b.city_slug || 'other';
      if (ca !== cb) return ca < cb ? -1 : 1;
      return (a.name || '').localeCompare(b.name || '');
    });

    // Group by city, ordered by size (launched markets — SD, OC — surface first).
    const byCity = {};
    for (const v of venues) {
      const c = v.city_slug || 'other';
      (byCity[c] = byCity[c] || []).push(v);
    }
    const cities = Object.keys(byCity).sort((a, b) => byCity[b].length - byCity[a].length);

    const total = venues.length;

    // ItemList JSON-LD over every venue URL.
    const itemListLd = {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: 'Happy Hour Spots on Spotd',
      numberOfItems: total,
      itemListElement: venues.map((v, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        url: `${SITE_URL}/spots/${canonSlug(v)}`,
        name: v.name
      }))
    };

    const breadcrumbLd = {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: SITE_URL },
        { '@type': 'ListItem', position: 2, name: 'All Spots', item: `${SITE_URL}/spots` }
      ]
    };

    const jumpNav = cities.map(c =>
      `<a class="dir-jump" href="#city-${c}">${esc(cityName(c))} <span>(${byCity[c].length})</span></a>`
    ).join('');

    const sections = cities.map(c => {
      const list = byCity[c].map(v => {
        const slug = canonSlug(v);
        const t = teaser(v.deals);
        return `<li class="dir-item" data-vid="${esc(String(v.id || ''))}" data-imp-src="site_directory">
          <a class="dir-link" href="/spots/${slug}">${esc(v.name)}</a>
          <span class="dir-meta">${esc(v.neighborhood || '')}${t ? ` · ${esc(t)}` : ''}</span>
        </li>`;
      }).join('');
      return `<section class="dir-section" id="city-${c}">
        <h2 class="dir-city">${esc(cityName(c))} <span class="dir-city-count">${byCity[c].length} spots</span></h2>
        <ul class="dir-list">${list}</ul>
      </section>`;
    }).join('');

    // Title/meta CTR test (2026-12-07, Shane's daily-SEO directive; drafts in
    // goals/grow-and-monetize-spotd/hidden_files/seo-meta-drafts-2026-11-22.md
    // §2). The count is the page's own live total, per the draft's apply-time
    // instruction — never a hard-coded number. Kill rule: <5 clicks by day 14
    // (2026-12-21) at >=400 impressions in that window -> revert.
    const title = `Happy Hour Spots by City — ${total} Bars & Restaurants | Spotd`;
    const metaDesc = `Browse ${total} happy hour spots by city on Spotd — San Diego, LA, Chicago, NYC, Austin, Miami & Orange County. Deals, times & maps for tonight, all in one place.`;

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
<title>${title}</title>
<meta name="description" content="${esc(metaDesc)}">
<link rel="canonical" href="${SITE_URL}/spots">
<meta property="og:type" content="website">
<meta property="og:url" content="${SITE_URL}/spots">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${esc(metaDesc)}">
<meta property="og:image" content="${SITE_URL}/icons/icon-512.png">
<meta property="og:site_name" content="Spotd">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:url" content="${SITE_URL}/spots">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${esc(metaDesc)}">
<meta name="robots" content="index, follow">

<script type="application/ld+json">${JSON.stringify(itemListLd)}</script>
<script type="application/ld+json">${JSON.stringify(breadcrumbLd)}</script>

<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Cabinet+Grotesk:wght@400;500;700;800;900&family=DM+Sans:ital,wght@0,300;0,400;0,500;0,600;1,400&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/css/style.css">
<link rel="stylesheet" href="/css/blog.css">
<style>
  body { background: var(--bg); color: var(--text); margin: 0; font-family: 'DM Sans', sans-serif; }
  .dir-wrap { max-width: 880px; margin: 0 auto; padding: 0 16px 80px; }
  .dir-head { padding: 28px 0 12px; }
  .dir-h1 { font-family: 'Cabinet Grotesk', sans-serif; font-weight: 900; font-size: 30px; color: var(--ink); letter-spacing: -.5px; line-height: 1.15; margin: 0 0 8px; }
  .dir-intro { font-size: 15px; color: var(--muted); line-height: 1.55; max-width: 640px; }
  .dir-jumps { display: flex; flex-wrap: wrap; gap: 8px; margin: 18px 0 6px; }
  .dir-jump { font-size: 13px; font-weight: 600; text-decoration: none; color: var(--coral); background: var(--coral-dim); border: 1px solid rgba(255,107,74,0.15); padding: 6px 12px; border-radius: 50px; }
  .dir-jump span { color: var(--muted); font-weight: 500; }
  .dir-section { margin-top: 28px; scroll-margin-top: 16px; }
  .dir-city { font-family: 'Cabinet Grotesk', sans-serif; font-weight: 800; font-size: 22px; color: var(--ink); margin: 0 0 12px; display: flex; align-items: baseline; gap: 10px; }
  .dir-city-count { font-size: 13px; font-weight: 600; color: var(--muted); }
  .dir-list { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 4px 24px; }
  .dir-item { padding: 9px 0; border-bottom: 1px solid var(--border2); }
  .dir-link { font-weight: 700; font-size: 15px; color: var(--ink); text-decoration: none; }
  .dir-link:hover { color: var(--coral); }
  .dir-meta { display: block; font-size: 12px; color: var(--muted); margin-top: 2px; line-height: 1.4; }
  @media (max-width: 640px) { .dir-list { grid-template-columns: 1fr; } .dir-h1 { font-size: 25px; } }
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
    <a href="/blog.html" class="blog-nav-link">Blog</a>
    <a href="/" class="blog-nav-cta">Open Spotd</a>
  </div>
</nav>

<main class="dir-wrap">
  <div class="dir-head">
    <h1 class="dir-h1">Every Happy Hour Spot on Spotd</h1>
    <p class="dir-intro">Browse all ${total} happy hour bars and restaurants on Spotd, organised by city. Tap any spot for its deals, hours, reviews and map. Looking for a specific area? Try our <a href="/happy-hour/san-diego">San Diego happy hour guide</a>.</p>
    <nav class="dir-jumps">${jumpNav}</nav>
  </div>
  ${capture.block({ type: 'other' })}
  ${sections}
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
      <a href="/blog.html">Blog</a>
      <a href="/about.html">About</a>
      <a href="/business-landing.html">For Business</a>
    </div>
  </div>
</footer>

<script defer src="/js/consent.js?v=20261215a"></script>
<script defer src="/js/site-analytics.js?v=20261215a"></script>
<script defer src="/js/email-capture.js?v=20261228b"></script>
<script defer src="/js/impressions.js?v=20261224a"></script>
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
    if (err instanceof IncompleteFetchError) {
      // Venue list could not be assembled completely — 503 (retryable)
      // instead of rendering a silently truncated directory.
      console.error('[spots-directory] venue fetch incomplete:', err.message);
      return serviceUnavailableResponse();
    }
    return new Response('Internal server error', { status: 500 });
  }
}
