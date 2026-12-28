export const config = { runtime: 'edge' };

// GET /price-check and /price-check/<city> — Item 19 Part A: the "Happy Hour
// Price Check" game. Server-rendered and indexable; the game itself runs in
// js/price-check.js on a pool of VERIFIED pairs embedded in the page.
//
// Data honesty (owner rule):
//   · rounds are verified pairs only: a named item at a named venue, both prices
//     read off the venue's own site (venue_price_pairs kind same_item/explicit)
//   · decoy prices are made in the browser at play time and never appear in
//     this HTML, the JSON-LD, the sitemap or any share text
//   · a city edition exists only with >= 30 verified pairs; below that the URL
//     serves the national pool, labelled as such, canonical to /price-check
import capture from '../js/email-capture.js';
import { loadSavingsData, CITIES, cityName, MIN_EDITION_PAIRS, yearlyFromAvg, esc } from './_lib/savings-data.js';

const SITE = 'https://www.spotd.biz';
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://opcskuzbdfrlnyhraysk.supabase.co';
const KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const d2 = n => '$' + Number(n).toFixed(2);

export function editions(data) {
  return CITIES.filter(c => (data.pairCount[c.slug] || 0) >= MIN_EDITION_PAIRS).map(c => ({ ...c, pairs: data.pairCount[c.slug] }));
}

export function buildFaq(data, city) {
  const A = data.averages, out = [];
  const name = city ? cityName(city) : null;
  out.push({ q: 'How does the Happy Hour Price Check game work?', a: `Ten rounds. Each round shows a real drink or bite at a real ${name || 'Spotd'} venue with its regular price, and three prices to pick from. One is the venue's actual happy-hour price; the other two are not. Pick the real one to keep your streak. Miss it and it's Full Price!` });
  out.push({ q: 'Are the prices in the game real?', a: `The item, the venue, the regular price and the correct happy-hour price are real: ${data.total} verified pairs read from ${data.venuesWithPairs} venues' own websites. The two wrong answers in each round are made up for the game and are never shown as a venue's price anywhere else. Prices change, so check the venue's Spotd page before you go.` });
  if (city && A[city] && A[city].drink) {
    const a = A[city].drink;
    out.push({ q: `How much do you save at happy hour in ${name}?`, a: `About ${d2(a.avg)} per drink on average${a.scope === 'city' ? ` across ${a.venues} ${name} venues with verified prices` : ' (all-cities average; not enough verified ' + name + ' venues yet)'}. Two drinks, four nights a month is about $${yearlyFromAvg(a.avg)} a year.` });
  } else {
    const list = CITIES.filter(c => A[c.slug] && A[c.slug].drink && A[c.slug].drink.scope === 'city').map(c => `${c.name} ${d2(A[c.slug].drink.avg)}`);
    if (list.length) out.push({ q: 'How much do you save per drink at happy hour?', a: `Average verified happy-hour saving per drink by city: ${list.join(', ')}. Figures come from venues whose own websites list both prices.` });
  }
  out.push({ q: 'Is there a version of the game for my city?', a: `City editions open once a city has at least ${MIN_EDITION_PAIRS} verified price pairs. Open now: ${editions(data).map(e => e.name).join(', ') || 'none yet'}. Every other city plays the national edition.` });
  return out;
}

// The app's full-screen game screen (js/app.js openPriceCheck) fetches the
// same pool as JSON (?format=json) and mounts the game in place, so it never
// navigates the WKWebView's main frame to a separate page.
export function gamePayload(data, requested) {
  const eds = editions(data);
  const live = requested && eds.some(e => e.slug === requested) ? requested : null;
  const pool = data.pairs.filter(p => !live || p.city === live);
  return {
    edition: { city: live, name: live ? cityName(live) : null, fallback: !!(requested && !live) },
    pool: pool.map(p => ({ v: p.venue, s: p.slug, h: p.hood, c: p.city, k: p.category, i: p.item, p: p.hh, r: p.regular })),
  };
}

export function renderPage(data, { requested, share }) {
  const eds = editions(data);
  const live = requested && eds.some(e => e.slug === requested) ? requested : null;
  const fallback = requested && !live;
  const name = live ? cityName(live) : null;
  const pool = data.pairs.filter(p => !live || p.city === live);
  const path = live ? `/price-check/${live}` : '/price-check';
  const canon = SITE + path;
  const title = live ? `${name} Happy Hour Game: Price Check Quiz | Spotd` : 'Happy Hour Game: Price Check Quiz with Real Bar Prices | Spotd';
  const desc = live
    ? `Play the ${name} happy hour quiz: 10 rounds of real ${name} bars and drinks. Can you pick the real happy-hour price? Free, no sign-up.`
    : `Play the happy hour quiz: 10 rounds of real bars and drinks from ${pool.length} verified prices. Can you pick the real happy-hour price? Free, no sign-up.`;
  let ogTitle = live ? `Happy Hour Price Check: ${name}` : 'Happy Hour Price Check';
  let img = `${SITE}/api/share-card?kind=price-check${live ? '&city=' + live : ''}`;
  if (share) { ogTitle = `I scored ${share.s}/10 on Happy Hour Price Check`; img = `${SITE}/api/share-card?kind=price-check${live ? '&city=' + live : ''}&s=${share.s}&saved=${share.saved}`; }
  const faq = buildFaq(data, live);
  const ld = [
    { '@context': 'https://schema.org', '@type': 'Game', name: live ? `Happy Hour Price Check: ${name}` : 'Happy Hour Price Check', url: canon, description: desc,
      genre: ['Quiz', 'Trivia'], numberOfPlayers: { '@type': 'QuantitativeValue', value: 1 }, isAccessibleForFree: true, inLanguage: 'en-US',
      publisher: { '@type': 'Organization', name: 'Spotd', url: SITE }, ...(live ? { about: { '@type': 'City', name } } : {}) },
    { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faq.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) },
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Spotd', item: SITE + '/' },
      { '@type': 'ListItem', position: 2, name: 'Happy Hour Price Check', item: SITE + '/price-check' },
      ...(live ? [{ '@type': 'ListItem', position: 3, name, item: canon }] : [])] },
  ];
  // The game pool: real pairs only (compact keys). Decoys are made client-side.
  const poolJson = JSON.stringify(pool.map(p => ({ v: p.venue, s: p.slug, h: p.hood, c: p.city, k: p.category, i: p.item, p: p.hh, r: p.regular })));
  const A = data.averages;
  const rows = CITIES.filter(c => A[c.slug] && A[c.slug].drink).map(c => `<tr${c.slug === live ? ' class="pc-row-on"' : ''}><td>${esc(c.name)}</td><td>${d2(A[c.slug].drink.avg)}${A[c.slug].drink.scope === 'city' ? '' : '*'}</td><td>${data.pairCount[c.slug] || 0}</td><td>${eds.some(e => e.slug === c.slug) ? `<a href="/price-check/${c.slug}">Play ${esc(c.name)}</a>` : 'National edition'}</td></tr>`).join('');
  const venues = [...new Map(pool.map(p => [p.slug, p])).values()].sort((a, b) => a.venue.localeCompare(b.venue));
  const venueList = venues.map(p => `<li><a href="/spots/${esc(p.slug)}">${esc(p.venue)}</a>${p.hood ? ` <span>${esc(p.hood)}${live ? '' : ' · ' + esc(cityName(p.city) || '')}</span>` : (live ? '' : ` <span>${esc(cityName(p.city) || '')}</span>`)}</li>`).join('');
  const edLinks = eds.filter(e => e.slug !== live).map(e => `<a href="/price-check/${e.slug}">${esc(e.name)}</a>`).join('') + (live ? '<a href="/price-check">National edition</a>' : '');
  const inapp = '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${canon}">
${fallback ? '<meta name="robots" content="noindex, follow">' : ''}
<meta property="og:type" content="website">
<meta property="og:url" content="${canon}">
<meta property="og:title" content="${esc(ogTitle)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(img)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(ogTitle)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${esc(img)}">
<script> window.dataLayer = window.dataLayer || []; function gtag(){ window.dataLayer.push(arguments); } function spotdLoadGA(){ if (window.__spotdGABooted) return; try { if (localStorage.getItem('spotd_disable_ga') || localStorage.getItem('spotd_internal')) return; } catch (e) {} window.__spotdGABooted = true; var s = document.createElement('script'); s.async = true; s.src = 'https://www.googletagmanager.com/gtag/js?id=G-5271Q2407Q'; document.head.appendChild(s); gtag('js', new Date()); gtag('config', 'G-5271Q2407Q'); } try { if (localStorage.getItem('spotd_consent') === 'granted') spotdLoadGA(); } catch (e) {} document.addEventListener('spotd:consent', function(){ if (window.__spotdConsent === 'granted') spotdLoadGA(); }); </script>
<link rel="icon" type="image/png" href="/icons/icon-192.png">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Cabinet+Grotesk:wght@700;800;900&family=DM+Sans:wght@400;500;600;700&display=swap" rel="stylesheet" media="print" onload="this.media='all'">
<link rel="stylesheet" href="/css/style.css"><link rel="stylesheet" href="/css/blog.css"><link rel="stylesheet" href="/css/price-check.css?v=20261216d">
${ld.map(o => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`).join('\n')}
</head>
<body class="pc-body">
<nav class="blog-nav"><a href="/" class="nav-brand"><img src="/spotd_logo_v5.png" alt="Spotd" class="nav-logo-img"></a>
<div class="blog-nav-links"><a href="/drink-math" class="blog-nav-link">Drink Math</a><a href="/spots" class="blog-nav-link">All Spots</a><a href="/" class="blog-nav-cta">Open Spotd</a></div>
<a href="/" class="blog-nav-back pc-back" id="pcBack">← Back to Spotd</a></nav>
<main class="pc-main">
  <section class="pc-stage" aria-label="Happy Hour Price Check game">
    <header class="pc-stage-head">
      <p class="pc-eyebrow">The happy hour game${live ? ` · ${esc(name)} edition` : ''}</p>
      <h1 class="pc-title">Happy Hour Price Check${live ? `: <em>${esc(name)}</em>` : ''}</h1>
      ${fallback ? `<p class="pc-note">${esc(cityName(requested) || 'This city')} doesn't have ${MIN_EDITION_PAIRS} verified prices yet, so you're playing the <b>national edition</b>.</p>` : ''}
    </header>
    <div class="pc-game" id="pcGame" aria-live="polite" data-city="${live || ''}">
      <noscript><p>The game needs JavaScript. The venues in it are listed below.</p></noscript>
    </div>
    <a class="pc-more" href="#pcHow">How it works <span aria-hidden="true">↓</span></a>
  </section>
  <p class="pc-lede">A real drink at a real bar, its regular price, three prices to pick from. Find the happy-hour price ten times. Miss one and it's <b>Full Price!</b></p>
  ${capture.block({ type: 'other', city: live || '' })}
  <section class="pc-explain" aria-labelledby="pcHow">
    <h2 id="pcHow">How it works</h2>
    <p>Every round is a verified pair from Spotd's data: one item at one venue, with the regular and happy-hour prices taken from the venue's own website. This edition has ${pool.length} of them at ${venues.length} venues. The two wrong answers in each round are made up for the game; they are not real prices.</p>
    <h2>Average happy-hour saving per drink</h2>
    <div class="pc-tablewrap"><table class="dm-table"><thead><tr><th>City</th><th>Per drink</th><th>Verified pairs</th><th>Edition</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="pc-small">* fewer than five verified venues, so the all-cities average is shown. Savings figures are estimates based on price data from the businesses themselves, and that data is refreshed periodically.</p>
    <h2>Venues in this edition</h2>
    <ul class="pc-venues">${venueList}</ul>
    <p class="pc-links">${edLinks}<a href="/drink-math${live ? '/' + live : ''}">Drink Math: what full price costs you a year</a>${live ? `<a href="/happy-hour/${live}">${esc(name)} happy hours tonight</a>` : ''}</p>
  </section>
  <section class="pc-faq" aria-labelledby="pcFaqH"><h2 id="pcFaqH">Frequently asked questions</h2><div class="blog-faq">${faq.map(f => `<div class="blog-faq-item"><h3 class="blog-faq-q">${esc(f.q)}</h3><p class="blog-faq-a">${esc(f.a)}</p></div>`).join('')}</div></section>
</main>
<footer class="blog-footer"><div class="blog-footer-inner"><p class="blog-footer-brand">Spotd</p>
<p class="blog-footer-copy">&copy; 2026 Spotd. Prices change; always check with the venue. Savings figures are estimates based on price data from the businesses themselves, and that data is refreshed periodically.</p>
<div class="blog-footer-links"><a href="/">Home</a><a href="/spots">All Spots</a><a href="/drink-math">Drink Math</a>${CITIES.map(c => `<a href="/happy-hour/${c.slug}">${esc(c.name)}</a>`).join('')}<a href="/about.html">About</a><a href="/terms.html">Terms</a></div></div></footer>
<script type="application/json" id="pcData">${poolJson.replace(/</g, '\\u003c')}</script>
<script>window.__pcEdition=${JSON.stringify({ city: live, name, fallback: !!fallback })};${inapp}</script>
<script src="/js/price-check.js?v=20261216c"></script>
<script defer src="/js/consent.js?v=20261215a"></script>
<script defer src="/js/site-analytics.js?v=20261215a"></script>
<script defer src="/js/email-capture.js?v=20261228b"></script>
</body>
</html>`;
}

export default async function handler(req, { fetchImpl = fetch } = {}) {
  const url = new URL(req.url);
  const requested = (url.searchParams.get('c') || '').toLowerCase() || null;
  if (requested && !cityName(requested)) return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
  if (!KEY) return new Response('Price Check is not configured', { status: 503 });
  let data;
  try { data = await loadSavingsData({ url: SUPABASE_URL, key: KEY, fetchImpl }); }
  catch (e) { console.error('[price-check]', e); return new Response('Price Check is temporarily unavailable. Please try again shortly.', { status: 503, headers: { 'Content-Type': 'text/plain', 'Retry-After': '60' } }); }
  if (url.searchParams.get('format') === 'json') {
    return new Response(JSON.stringify(gamePayload(data, requested)), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=86400', 'Access-Control-Allow-Origin': '*' } });
  }
  const s = parseInt(url.searchParams.get('s'), 10), saved = parseInt(url.searchParams.get('saved'), 10);
  const share = Number.isFinite(s) && s >= 0 && s <= 10 && Number.isFinite(saved) && saved >= 0 && saved <= 999 ? { s, saved } : null;
  return new Response(renderPage(data, { requested, share }), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400' } });
}
