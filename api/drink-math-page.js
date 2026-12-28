export const config = { runtime: 'edge' };

// GET /drink-math and /drink-math/<city> — Item 19 Part B (Drink Math SEO).
// Serves the static calculator page (drink-math.html, same deploy) with the
// SEO layer filled in server-side from the verified savings dataset:
//   · search-shaped title/meta per edition ("happy hour savings calculator" + city)
//   · WebApplication + FAQPage + BreadcrumbList JSON-LD; the FAQ answers are
//     computed from savings_city_averages and mirrored in a visible FAQ
//   · an indexable "what our venue data shows" section with the city-averages
//     table and links OUT to each city's biggest verified savings (/spots/<slug>)
//   · links to the city editions, the Price Check game and the city hubs
//   · share links (?city&order&d&n) get an OG/Twitter image carrying the
//     visitor's own number (/api/share-card, computed server-side)
// If the dataset can't be read, the calculator still serves without the data
// sections (never invented numbers).
import { loadSavingsData, CITIES, cityName, yearlyFromAvg, esc } from './_lib/savings-data.js';
import DM from '../js/drink-math.js';

const SITE = 'https://www.spotd.biz';
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://opcskuzbdfrlnyhraysk.supabase.co';
const KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

let _tpl = null;
async function template(origin, fetchImpl) {
  if (_tpl) return _tpl;
  const r = await fetchImpl(`${origin}/drink-math.html`);
  if (!r.ok) throw new Error(`template ${r.status}`);
  _tpl = await r.text();
  return _tpl;
}
export function _resetTemplate() { _tpl = null; }

const d2 = n => '$' + Number(n).toFixed(2);

export function buildFaq(data, city) {
  const A = data.averages, cities = CITIES.filter(c => A[c.slug] && A[c.slug].drink);
  const faq = [];
  if (city && A[city] && A[city].drink) {
    const a = A[city].drink, name = cityName(city);
    const scope = a.scope === 'city' ? `across ${a.venues} ${name} venues whose own menus list both prices` : `across Spotd's verified venues in all cities (${name} has fewer than five verified venues so far)`;
    faq.push({ q: `How much do you save per drink at happy hour in ${name}?`, a: `About ${d2(a.avg)} per drink on average, ${scope}. That's from Spotd's verified data: happy-hour and regular prices taken from each venue's own website.` });
    faq.push({ q: `How much could happy hour save me in a year in ${name}?`, a: `At ${name}'s average of ${d2(a.avg)} saved per drink, two drinks a night, four nights a month comes to about $${yearlyFromAvg(a.avg)} a year. Put in your own drink, city and nights above for your number.` });
    const top = (data.topVenues[city] || []).slice(0, 3);
    if (top.length) faq.push({ q: `Which ${name} bars have the biggest verified happy-hour savings?`, a: `On Spotd's verified data right now: ${top.map(t => `${t.name} (about ${d2(t.per_drink)} off a drink)`).join(', ')}. Times and prices are on each venue's Spotd page.` });
  } else if (cities.length) {
    const sorted = [...cities].sort((x, y) => A[y.slug].drink.avg - A[x.slug].drink.avg);
    faq.push({ q: 'How much do you save per drink at happy hour?', a: `On Spotd's verified data, the average happy-hour saving per drink runs from ${d2(A[sorted[sorted.length - 1].slug].drink.avg)} in ${sorted[sorted.length - 1].name} to ${d2(A[sorted[0].slug].drink.avg)} in ${sorted[0].name}. Each figure comes from venues whose own websites list both the happy-hour and the regular price.` });
    const sd = A['san-diego'] && A['san-diego'].drink;
    if (sd) faq.push({ q: 'How much can happy hour save in a year?', a: `In San Diego, at the average ${d2(sd.avg)} saved per drink, two drinks a night and four nights a month is about $${yearlyFromAvg(sd.avg)} a year. The calculator above works it out for your city, drink and habits.` });
  }
  faq.push({ q: 'Where do these savings numbers come from?', a: `The averages come from ${data.total} verified happy-hour-vs-regular price pairs at ${data.venuesWithPairs} venues, read from the venues' own websites and refreshed periodically. The calculator itself uses typical city prices, labelled as estimates. Savings figures are estimates based on price data from the businesses themselves.` });
  return faq;
}

export function dataSectionHtml(data, city) {
  const A = data.averages;
  const rows = CITIES.filter(c => A[c.slug] && A[c.slug].drink).map(c => {
    const a = A[c.slug], cell = k => (a[k] ? `${d2(a[k].avg)}${a[k].scope === 'city' ? '' : '*'}` : '—');
    return `<tr${c.slug === city ? ' class="dm-row-on"' : ''}><td><a href="/drink-math/${c.slug}">${esc(c.name)}</a></td><td>${cell('drink')}</td><td>${cell('cocktail')}</td><td>${cell('beer')}</td><td>${cell('wine')}</td><td>${a.drink.scope === 'city' ? a.drink.venues : '—'}</td></tr>`;
  }).join('');
  const tops = (city ? [city] : CITIES.map(c => c.slug)).map(slug => {
    const list = (data.topVenues[slug] || []).slice(0, city ? 8 : 3);
    if (!list.length) return '';
    return `<div class="dm-top"><h3>${city ? 'Biggest verified happy-hour savings' : esc(cityName(slug))}</h3><ul>${list.map(t => `<li><a href="/spots/${esc(t.slug)}">${esc(t.name)}</a>${t.hood ? ` <span>${esc(t.hood)}</span>` : ''} <b>~${d2(t.per_drink)} off a drink</b></li>`).join('')}</ul>${city ? '' : `<a class="dm-more" href="/drink-math/${slug}">${esc(cityName(slug))} savings calculator →</a>`}</div>`;
  }).join('');
  return `<section class="dm-data" aria-labelledby="dmDataH">
      <h2 id="dmDataH">What Spotd's venue data shows</h2>
      <p>Average happy-hour saving per drink, from verified pairs: venues whose own websites list both the happy-hour and the regular price (${data.total} pairs at ${data.venuesWithPairs} venues). * = fewer than five verified venues in that city, so the all-cities average is shown.</p>
      <div class="dm-tablewrap"><table class="dm-table dm-table--data" aria-label="Average happy-hour saving per drink by city"><thead><tr><th>City</th><th>Any drink</th><th>Cocktail</th><th>Beer</th><th>Wine</th><th>Venues</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="dm-tops">${tops}</div>
      <p class="dm-xlinks"><a href="/price-check${city && (data.pairCount[city] || 0) >= 30 ? '/' + city : ''}">Play Happy Hour Price Check: can you spot the happy-hour price? →</a>${city ? ` · <a href="/happy-hour/${city}">${esc(cityName(city))} happy hours tonight →</a>` : ''}</p>
    </section>`;
}

const STYLE = `<style>
  .dm-data, .dm-faq { margin: 8px 0 32px; }
  .dm-data h2, .dm-faq h2 { font-family: 'Cabinet Grotesk', sans-serif; font-size: 24px; margin: 0 0 10px; color: var(--text); }
  .dm-data p, .dm-faq p { color: var(--muted); line-height: 1.6; font-size: 15px; }
  .dm-tablewrap { overflow-x: auto; }
  .dm-table--data td a { color: var(--coral); font-weight: 600; text-decoration: none; }
  .dm-row-on td { background: rgba(255,107,74,0.08); }
  .dm-tops { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; margin-top: 16px; }
  .dm-top { background: var(--card); border: 1px solid var(--border2); border-radius: var(--r-md, 14px); padding: 14px 16px; }
  .dm-top h3 { font-size: 15px; margin: 0 0 8px; color: var(--text); }
  .dm-top ul { list-style: none; padding: 0; margin: 0; }
  .dm-top li { padding: 5px 0; font-size: 14px; border-top: 1px solid var(--border2); }
  .dm-top li:first-child { border-top: 0; }
  .dm-top li a { color: var(--text); font-weight: 600; text-decoration: none; }
  .dm-top li span { color: var(--muted); font-size: 12.5px; }
  .dm-top li b { display: block; color: var(--coral); font-size: 12.5px; font-weight: 700; }
  .dm-more, .dm-xlinks a { color: var(--coral); font-weight: 600; text-decoration: none; font-size: 14px; }
  .dm-more { display: inline-block; margin-top: 8px; }
  .dm-cities { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
  .dm-cities a { border: 1px solid var(--border2); border-radius: var(--r-pill, 999px); padding: 7px 13px; font-size: 13.5px; color: var(--text); text-decoration: none; background: var(--bg2); }
</style>`;

export function renderPage(tpl, { data, city, share, path }) {
  const name = city ? cityName(city) : null;
  const avg = data && city && data.averages[city] && data.averages[city].drink;
  const title = city ? `${name} Happy Hour Savings Calculator: What Full Price Costs You | Spotd` : 'Happy Hour Savings Calculator: What Full Price Costs You a Year | Spotd';
  const desc = city
    ? `Free happy hour savings calculator for ${name}. Pick your drink and nights out to see what full price costs you a year${avg ? `; ${name} venues on Spotd save about $${avg.avg.toFixed(2)} a drink at happy hour` : ''}.`
    : 'Free happy hour savings calculator: pick your city, drink and nights out to see what full price costs you a year, with real happy-hour savings from venues in 7 cities.';
  const canon = `${SITE}${path}`;
  let ogTitle = city ? `${name} happy hour savings calculator` : 'Happy hour savings calculator';
  let ogDesc = desc;
  let img = `${SITE}/api/share-card?kind=drink-math${city ? '&city=' + city : ''}`;
  if (share) {
    const r = DM.compute(share.city, share.order, share.d, share.n);
    ogTitle = `I'd keep $${Math.round(r.perYear).toLocaleString('en-US')} a year by going out at happy hour`;
    ogDesc = `${share.d} ${share.d === 1 ? 'drink' : 'drinks'}, ${share.n} nights a month in ${cityName(share.city)}. Work out yours.`;
    img = `${SITE}/api/share-card?kind=drink-math&city=${share.city}&order=${share.order}&d=${share.d}&n=${share.n}`;
  }
  const faq = data ? buildFaq(data, city) : [];
  const ld = [
    { '@context': 'https://schema.org', '@type': 'WebApplication', name: city ? `Spotd ${name} Happy Hour Savings Calculator` : 'Spotd Happy Hour Savings Calculator', url: canon,
      applicationCategory: 'LifestyleApplication', operatingSystem: 'Any', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      description: desc, publisher: { '@type': 'Organization', name: 'Spotd', url: SITE } },
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Spotd', item: SITE + '/' },
      { '@type': 'ListItem', position: 2, name: 'Happy Hour Savings Calculator', item: SITE + '/drink-math' },
      ...(city ? [{ '@type': 'ListItem', position: 3, name, item: canon }] : [])] },
  ];
  if (faq.length) ld.push({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faq.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) });
  const head = `<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${canon}">
<meta property="og:type" content="website">
<meta property="og:url" content="${canon}">
<meta property="og:title" content="${esc(ogTitle)}">
<meta property="og:description" content="${esc(ogDesc)}">
<meta property="og:image" content="${esc(img)}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(ogTitle)}">
<meta name="twitter:description" content="${esc(ogDesc)}">
<meta name="twitter:image" content="${esc(img)}">
${ld.map(o => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`).join('\n')}
${STYLE}`;
  let html = tpl
    .replace(/<title>[\s\S]*?<\/title>/, '')
    .replace(/<meta name="description"[^>]*>/, '')
    .replace(/<link rel="canonical"[^>]*>/, '')
    .replace(/<meta (?:property|name)="(?:og|twitter):[^"]+"[^>]*>\n?/g, '')
    .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, '')
    .replace('<meta charset="UTF-8">', '<meta charset="UTF-8">\n' + head);
  if (city) {
    html = html.replace(/<h1 class="dm-title">[\s\S]*?<\/h1>/, `<h1 class="dm-title">What does full price <em>cost you</em> in ${esc(name)}?</h1>`)
      .replace('data-ec-type="other" data-ec-city=""', `data-ec-type="other" data-ec-city="${city}"`)
      .replace('<script src="/js/drink-math.js', `<script>window.__dmCity=${JSON.stringify(city)};</script>\n<script src="/js/drink-math.js`);
  }
  const cityLinks = `<div class="dm-cities" aria-label="Savings calculator by city">${CITIES.filter(c => c.slug !== city).map(c => `<a href="/drink-math/${c.slug}">${esc(c.name)}</a>`).join('')}</div>`;
  const faqHtml = faq.length ? `<section class="dm-faq" aria-labelledby="dmFaqH"><h2 id="dmFaqH">Frequently asked questions</h2><div class="blog-faq">${faq.map(f => `<div class="blog-faq-item"><h3 class="blog-faq-q">${esc(f.q)}</h3><p class="blog-faq-a">${esc(f.a)}</p></div>`).join('')}</div>${cityLinks}</section>` : `<section class="dm-faq">${cityLinks}</section>`;
  const extra = (data ? dataSectionHtml(data, city) : '') + faqHtml;
  html = html.replace(/(<section class="dm-method"[\s\S]*?<\/section>)/, `$1\n    ${extra}`);
  html = html.replace('<a href="/blog.html">Blog</a>', `<a href="/price-check">Price Check game</a>\n      <a href="/blog.html">Blog</a>`);
  return html;
}

function shareParams(q) {
  const city = q.get('city'), order = q.get('order');
  if (!DM.PRICES[city] || !['cocktail', 'beer', 'wine'].includes(order)) return null;
  const d = Math.min(10, Math.max(1, parseInt(q.get('d'), 10) || 0)), n = Math.min(20, Math.max(1, parseInt(q.get('n'), 10) || 0));
  if (!q.get('d') || !q.get('n')) return null;
  return { city, order, d, n };
}

export default async function handler(req, { fetchImpl = fetch } = {}) {
  const url = new URL(req.url);
  const city = (url.searchParams.get('c') || '').toLowerCase() || null;
  if (city && !cityName(city)) return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
  const path = city ? `/drink-math/${city}` : '/drink-math';
  let tpl;
  try { tpl = await template(url.origin, fetchImpl); }
  catch (e) { console.error('[drink-math-page] template', e); return Response.redirect(`${url.origin}/drink-math.html${url.search}`, 302); }
  let data = null;
  if (KEY) { try { data = await loadSavingsData({ url: SUPABASE_URL, key: KEY, fetchImpl }); } catch (e) { console.error('[drink-math-page] data', e); } }
  const html = renderPage(tpl, { data, city, share: shareParams(url.searchParams), path });
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400' } });
}
