// Item 18 — one deterministic extractor per top website platform.
// Every parser turns a page into the same shape:
//   { blocks: [{ menu, section, note, items: [{ name, desc, prices[] }] }],
//     lines:  [visible text lines] }
// extract.js then reads happy-hour windows, offers and price pairs out of it.
// Platform markup was taken from live venue sites (Dec 2026 fingerprint pass):
//   BentoBox    .tabs-panel > .menu-section > .menu-item (__heading--name, __details--price)
//   SpotHopper  .food-menu-grid.menu_<id> > .menu-section-name + .food-item-holder; /specials .onespecial
//   Squarespace menu block (.menu-section-title / .menu-item-title / .menu-item-price-top) + .sqs-html-content
//   WordPress   Elementor price list, Five Star Restaurant Menu (fdm-*), else page text
//   Wix         Wix Restaurants data-hook item.name / item.price, else rich text
// Anything else (and all text around the structured menus) falls back to lines.
import { byClass, firstText, plain, prices, textLines, decode, links } from './html.js';
import { hostOf } from './platform.js';

const item = (name, desc, priceText, bare = true) => ({ name: name.trim(), desc: (desc || '').trim(), prices: prices(priceText, { bare }) });

function bentobox(html) {
  const labels = {};
  for (const m of html.matchAll(/<a\b[^>]*id="tab-([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const al = m[0].match(/aria-label="([^"]+)"/i);
    labels[m[1]] = decode(al ? al[1] : plain(m[2]));
  }
  const panels = byClass(html, 'tabs-panel');
  const scopes = panels.length ? panels.map(p => ({ id: (p.open.match(/\bid="([^"]+)"/) || [])[1], inner: p.inner })) : [{ id: null, inner: html }];
  const blocks = [];
  for (const p of scopes) {
    const menu = (p.id && labels[p.id]) || (p.id ? p.id.replace(/-/g, ' ') : '');
    const note = firstText(p.inner, 'menu-description');
    const secs = byClass(p.inner, 'menu-section');
    if (!secs.length && note) blocks.push({ menu, section: '', note, items: [] });
    for (const s of secs) {
      const items = byClass(s.inner, 'menu-item').map(it => item(
        firstText(it.inner, 'menu-item__heading--name') || firstText(it.inner, 'menu-item__heading'),
        firstText(it.inner, 'menu-item__details--description'),
        byClass(it.inner, 'menu-item__details--price').map(x => plain(x.inner)).join(' | ')));
      blocks.push({ menu, section: firstText(s.inner, 'menu-section__header'), note, items: items.filter(i => i.name) });
    }
  }
  return blocks;
}

const WEEKDAY = /\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/i;
function spothopper(html) {
  const labels = {};
  for (const m of html.matchAll(/class="[^"]*\bmenu_(\d+)_link\b[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)) labels[m[1]] = plain(m[2]);
  const blocks = [];
  for (const g of byClass(html, 'food-menu-grid')) {
    const id = (g.open.match(/\bmenu_(\d+)\b/) || [])[1];
    const menu = labels[id] || '';
    // Sections: split the grid on section headings.
    const parts = g.inner.split(/(?=<h2[^>]*class="[^"]*menu-section-name)/i);
    for (const part of parts) {
      const section = firstText(part, 'menu-section-name');
      const items = byClass(part, 'food-item-holder').map(it => item(firstText(it.inner, 'food-item-title'), firstText(it.inner, 'food-item-description'), firstText(it.inner, 'food-price')));
      if (items.length || section) blocks.push({ menu, section, note: '', items: items.filter(i => i.name) });
    }
  }
  // Dated specials: "<h2>Tuesday December 15th</h2> … Happy Hour! 1/2 off … 04:20 PM - 06:00 PM".
  // Group by text + time and collect the weekdays they run on.
  const groups = new Map();
  for (const s of byClass(html, 'onespecial')) {
    const h2 = (s.inner.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i) || [])[1] || '';
    const dm = plain(h2).match(WEEKDAY);
    // One row per special: text column + time column.
    const rows = byClass(s.inner, 'row');
    for (const r of rows.length ? rows : [{ inner: s.inner.replace(/<h2[\s\S]*?<\/h2>/i, '') }]) {
      const body = textLines(r.inner);
      const time = body.find(l => /\d\s*(?:am|pm)/i.test(l) && /[-–]|to/.test(l)) || '';
      const text = body.filter(l => l !== time).join(' ');
      if (!text) continue;
      const key = text.toLowerCase() + '|' + time.toLowerCase();
      const g = groups.get(key) || { text, time, days: new Set() };
      if (dm) g.days.add(dm[1].slice(0, 1).toUpperCase() + dm[1].slice(1, 3).toLowerCase());
      groups.set(key, g);
    }
  }
  if (groups.size) {
    const order = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    blocks.push({ menu: 'Specials', section: '', note: '', items: [], lines: [...groups.values()].map(g => {
      const days = order.filter(d => g.days.has(d));
      // A full week shown means "daily"; otherwise list the days that appear.
      return `${g.text} ${days.length >= 7 ? 'Daily' : days.join(' ')} ${g.time}`.trim();
    }) });
  }
  return blocks;
}

function squarespace(html) {
  const blocks = [];
  for (const mb of byClass(html, 'menu-block')) {
    const tabs = byClass(mb.inner, 'menu-select-item').map(t => plain(t.inner));
    const menus = byClass(mb.inner, 'menu-menu');
    (menus.length ? menus : [{ inner: mb.inner }]).forEach((m, i) => {
      const menu = tabs[i] || firstText(m.inner, 'menu-title') || '';
      for (const s of byClass(m.inner, 'menu-section')) {
        const items = byClass(s.inner, 'menu-item').map(it => item(firstText(it.inner, 'menu-item-title'), firstText(it.inner, 'menu-item-description'),
          byClass(it.inner, 'menu-item-price-top').concat(byClass(it.inner, 'menu-item-price-bottom')).map(x => plain(x.inner)).join(' | ')));
        blocks.push({ menu, section: firstText(s.inner, 'menu-section-title'), note: firstText(s.inner, 'menu-section-description'), items: items.filter(i => i.name) });
      }
    });
  }
  return blocks;
}

function wordpress(html) {
  const blocks = [];
  const el = byClass(html, 'elementor-price-list-item');
  if (el.length) blocks.push({ menu: '', section: '', note: '', items: el.map(it => item(firstText(it.inner, 'elementor-price-list-title'), firstText(it.inner, 'elementor-price-list-description'), firstText(it.inner, 'elementor-price-list-price'))) });
  for (const s of byClass(html, 'fdm-section')) {
    const items = byClass(s.inner, 'fdm-item').map(it => item(firstText(it.inner, 'fdm-item-title'), firstText(it.inner, 'fdm-item-content'), firstText(it.inner, 'fdm-item-price')));
    blocks.push({ menu: '', section: firstText(s.inner, 'fdm-section-header'), note: '', items: items.filter(i => i.name) });
  }
  return blocks;
}

function wix(html) {
  const blocks = [];
  const hook = (h, name) => { const m = h.match(new RegExp('data-hook="' + name + '"[^>]*>([\\s\\S]*?)</', 'i')); return m ? plain(m[1]) : ''; };
  const parts = html.split(/(?=data-hook="section\.name")/i);
  for (const part of parts.slice(1)) {
    const section = hook(part, 'section.name');
    const items = part.split(/(?=data-hook="item\.name")/i).slice(1).map(p => item(hook(p, 'item.name'), hook(p, 'item.description'), hook(p, 'item.price')));
    blocks.push({ menu: '', section, note: '', items: items.filter(i => i.name) });
  }
  return blocks;
}

export const PARSERS = { bentobox, spothopper, squarespace, wordpress, wix };
export const DEDICATED = Object.keys(PARSERS);

// Page → { platform_parser, blocks, lines }. Structured blocks come from the
// platform's parser; the full visible text always rides along so the shared
// extractor can read happy-hour copy written outside the menu widgets.
export function parsePage(html, platform) {
  const fn = PARSERS[platform];
  let blocks = [];
  try { blocks = fn ? fn(html) : []; } catch { blocks = []; }
  return { parser: fn ? platform : 'generic', blocks, lines: textLines(html) };
}

// Pages worth tracking for a venue: menu / drinks / specials / happy-hour
// links on the venue's own host (+ platform-known paths). PDFs are listed
// separately: the edge runtime can't read them, so they go to the AI queue.
const WANT = /happy|hh\b|special|menu|drink|cocktail|bar\b|beer|wine|food|eat|aperitivo/i;
const SKIP = /instagram|facebook|order|cart|gift|career|job|reserv|event|press|privacy|terms|login|account|shop|merch|catering|private|parties|blog|news|contact|about|wp-content\/uploads\/.*\.(?:jpg|png)/i;
const KNOWN = {
  spothopper: ['/happy-hours-specials', '/specials', '/drink-menu', '/food-menu'],
  bentobox: ['/menus/', '/happy-hour/'],
  squarespace: ['/happy-hour', '/menu'],
  wordpress: ['/happy-hour/', '/menu/'],
};
export function discoverPages(html, baseUrl, platform, max = 5) {
  const host = hostOf(baseUrl);
  const score = u => (/happy|hh\b|aperitivo/i.test(u) ? 3 : /special/i.test(u) ? 2 : /drink|cocktail|bar\b|beer|wine/i.test(u) ? 1.5 : 1);
  const seen = new Map(), pdfs = new Set();
  for (const { url, text } of links(html, baseUrl)) {
    const h = hostOf(url);
    const same = h === host || (h && host && (h.endsWith('.' + host) || host.endsWith('.' + h)));
    const label = url + ' ' + text;
    if (/\.pdf(?:$|\?)/i.test(url)) { if (WANT.test(label) && (same || /squarespace|wix|getbento|spotapps|amazonaws|cdn/i.test(h))) pdfs.add(url); continue; }
    if (!same || !WANT.test(label) || SKIP.test(url)) continue;
    const clean = url.replace(/[?#].*$/, '');
    if (clean.replace(/\/$/, '') === baseUrl.replace(/[?#].*$/, '').replace(/\/$/, '')) continue;
    seen.set(clean, Math.max(seen.get(clean) || 0, score(label)));
  }
  for (const p of KNOWN[platform] || []) {
    try { const u = new URL(p, baseUrl).href; if (!seen.has(u) && !seen.has(u.replace(/\/$/, '')) && !seen.has(u + '/')) seen.set(u, 0.5); } catch {}
  }
  const pages = [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([u]) => u);
  return { pages, pdfs: [...pdfs].slice(0, 4) };
}
