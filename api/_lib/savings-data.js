// api/_lib/savings-data.js — the verified savings dataset, server side.
// Read by the SEO renderers (Drink Math /drink-math, the Price Check game
// /price-check) so every number they print comes from the database:
//   savings_city_averages   per-city average HH saving per drink/category
//   venue_price_pairs       verified HH-vs-regular pairs from venues' own sites.
//                           Game rounds use ONLY kinds 'same_item' / 'explicit':
//                           a named item with both of its real prices. 'off_menu'
//                           rows are medians across a menu, 'stated_off' rows
//                           carry no prices, 'pct_menu' is an estimate.
//   venues                  names + canonical /spots/<slug> URLs (seo.js rules)
// Edge-safe; results are cached per isolate for 10 minutes.
import { canonicalVenueSlugs } from './seo.js';
import { fetchAllRows } from './fetch-all-rows.js';

export const CITIES = [
  { slug: 'san-diego', name: 'San Diego' }, { slug: 'orange-county', name: 'Orange County' },
  { slug: 'los-angeles', name: 'Los Angeles' }, { slug: 'new-york', name: 'New York' },
  { slug: 'chicago', name: 'Chicago' }, { slug: 'austin', name: 'Austin' }, { slug: 'miami', name: 'Miami' },
];
export const cityName = slug => (CITIES.find(c => c.slug === slug) || {}).name || null;
export const MIN_EDITION_PAIRS = 30;   // a city edition of the game needs this many verified pairs

let _cache = null, _at = 0;
export function _clearSavingsCache() { _cache = null; _at = 0; }

export async function loadSavingsData({ url, key, fetchImpl = fetch, now = Date.now() } = {}) {
  if (_cache && now - _at < 10 * 60e3) return _cache;
  const H = { apikey: key, Authorization: `Bearer ${key}` };
  const get = async path => { const r = await fetchImpl(`${url}/rest/v1/${path}`, { headers: H }); if (!r.ok) throw new Error(`${path.split('?')[0]} ${r.status}`); return r.json(); };
  const [avgRows, pairRows, venues] = await Promise.all([
    get('savings_city_averages?select=city_slug,category,avg_saving,n_venues,n_pairs,scope'),
    get('venue_price_pairs?select=venue_id,city_slug,category,item,regular_price,hh_price,saving,kind,source_url&kind=in.(same_item,explicit)&regular_price=not.is.null&hh_price=not.is.null&limit=5000'),
    // Same query (and physical order) as the sitemap, so canonical slugs agree.
    fetchAllRows(`${url}/rest/v1/venues?active=eq.true&select=id,name,city_slug,neighborhood,savings_profile`, H, fetchImpl),
  ]);
  const { byId } = canonicalVenueSlugs(venues);
  const vById = new Map(venues.map(v => [v.id, v]));
  const averages = {};
  for (const r of avgRows) {
    (averages[r.city_slug] ||= {})[r.category] = { avg: Number(r.avg_saving), venues: r.n_venues, pairs: r.n_pairs, scope: r.scope };
  }
  const pairs = [];
  for (const p of pairRows) {
    const v = vById.get(p.venue_id);
    if (!v || !byId.get(v.id)) continue;                       // inactive venue → not playable
    const hh = Number(p.hh_price), reg = Number(p.regular_price);
    if (!(hh > 0 && reg > hh)) continue;
    pairs.push({ venue: v.name, slug: byId.get(v.id), hood: v.neighborhood || '', city: v.city_slug, category: p.category,
      item: cleanItem(p.item, p.category), hh, regular: reg, saving: Math.round((reg - hh) * 100) / 100, kind: p.kind });
  }
  const topVenues = {};
  for (const v of venues) {
    const pd = v.savings_profile && Number(v.savings_profile.per_drink);
    if (!(pd > 0)) continue;
    (topVenues[v.city_slug] ||= []).push({ name: v.name, slug: byId.get(v.id), hood: v.neighborhood || '', per_drink: pd });
  }
  for (const k of Object.keys(topVenues)) topVenues[k].sort((a, b) => b.per_drink - a.per_drink || a.name.localeCompare(b.name));
  const pairCount = {};
  for (const p of pairs) pairCount[p.city] = (pairCount[p.city] || 0) + 1;
  _cache = { averages, pairs, topVenues, pairCount, total: pairs.length, venuesWithPairs: new Set(pairs.map(p => p.slug)).size };
  _at = now;
  return _cache;
}

// Pair item text is a menu snippet ("Margarita (house)", "$2 off drafts").
// Turn it into a short noun phrase for a game round; fall back to the category.
const CAT_LABEL = { cocktail: 'a cocktail', beer: 'a draft beer', wine: 'a glass of wine', food: 'an appetizer' };
export function cleanItem(item, category) {
  let s = String(item || '').replace(/\$\s?\d+(?:\.\d+)?/g, '').replace(/\b(off|reg(?:ular)?|normally|happy hour|hh)\b/gi, '')
    .replace(/[()[\]{}|:;*]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length < 3 || s.length > 48 || /^\d/.test(s) || /median|stated saving|listed/i.test(s)) return CAT_LABEL[category] || 'a drink';
  const small = new Set(['and', 'or', 'of', 'the', 'with', 'on', 'a', 'de', 'di', 'la', 'el']);
  return s.toLowerCase().split(' ').map((w, i) => (i && small.has(w)) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

// Typical night: 2 drinks, 4 nights a month (the same assumption the FAQ states).
export function yearlyFromAvg(perDrink, drinks = 2, nights = 4) { return Math.round(perDrink * drinks * nights * 12); }
export const money = n => '$' + (Math.round(n * 100) / 100).toFixed(Number.isInteger(Math.round(n * 100) / 100) ? 0 : 2);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
