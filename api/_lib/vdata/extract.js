// Item 18 — shared extractor: parser output → happy-hour facts.
//   window(s)  "Happy hour Mon–Thu 3pm–5pm" read with the SAME parser the app
//              uses (api/_lib/hh-live.js), so what we store is what we show
//   offers     "$2 off drafts" (stated), "50% off cocktails" (pct → estimate)
//   pairs      an item's HH price next to its regular price on the venue's
//              own menu (same name), or both prices on one line
// Rules carried over from Item 17: drinks only for per-drink savings; pitchers,
// bottles, brunch/member/event offers ignored; percentage offers are a
// venue-based ESTIMATE, never "verified".
import { parseHHWindow, parseHHDays } from '../hh-live.js';
import { prices } from './html.js';

export const HH_RE = /happy\s*hours?|\bhh\b|aperitivo|social\s+hour|golden\s+hour|power\s+hour|early\s+bird|reverse\s+happy|late[- ]night\s+happy/i;
const NOT_HH = /\b(brunch|game ?day|trivia|karaoke|bingo|members?|membership|students?|industry|military|veterans?|birthday|loyalty|first responders?|bottles?|growlers?|crowlers?|six[- ]?packs?|to[- ]go|retail|pitchers?|liters?|buckets?|towers?|flights?|carafes?|gift cards?|holiday|new year|christmas|thanksgiving|valentine)\b/i;
const NO_HH = /\bno\b.{0,18}happy\s?hour|happy hour (?:is )?(?:not available|suspended|cancel+ed)/i;
const CATS = [
  ['cocktail', /cocktails?|margaritas?|margs?|martinis?|mojitos?|mules?|spritz|old fashioned|negronis?|mai tais?|palomas?|wells?|well drinks?|highballs?|spirits?|liquor|tequila|mezcal|vodka|whiske?y|bourbon|rum\b|gin\b|sake|soju|shots?/i],
  ['beer', /beers?|drafts?|draughts?|pints?|ipas?|lagers?|ales?\b|domestics?|imports?|seltzers?|ciders?|brews?|tall ?boys?|cans?\b/i],
  ['wine', /wines?|vino|ros[eé]|prosecco|champagne|cava|sangria|bubbles|cabernet|chardonnay|pinot|sauvignon|merlot|malbec/i],
  ['food', /appetizers?|apps\b|bites|plates?|shareables|tacos?|wings?|fries|sliders?|burgers?|pizzas?|flatbreads?|nachos|oysters?|sushi|rolls?|tapas|dumplings?|quesadillas?|hummus|bruschetta|calamari|food|snacks?|menu items/i],
];
export function category(s) { const c = CATS.find(([, re]) => re.test(s)); return c ? c[0] : null; }

const DAYN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const fmtT = m => { m %= 1440; const h = Math.floor(m / 60), mm = m % 60, h12 = ((h + 11) % 12) + 1; return h12 + (mm ? ':' + String(mm).padStart(2, '0') : '') + (h < 12 ? 'am' : 'pm'); };
export function fmtDays(days) {
  if (!days) return '';
  const a = [...days].sort((x, y) => x - y);
  if (a.length === 7) return 'Daily';
  // contiguous run (allowing wrap) → "Mon–Fri"
  for (let s = 0; s < a.length; s++) {
    const run = a.slice(s).concat(a.slice(0, s));
    if (run.every((d, i) => i === 0 || d === (run[i - 1] + 1) % 7) && run.length >= 3) return DAYN[run[0]] + '–' + DAYN[run[run.length - 1]];
  }
  return a.map(d => DAYN[d]).join(', ');
}
export function dealLine(w) { const d = fmtDays(w.days); return `Happy hour ${d ? d + ' ' : ''}${fmtT(w.start)}–${fmtT(w.end)}`; }

const norm = s => String(s || '').toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(the|our|house|hh|happy hour)\b/g, ' ').replace(/\s+/g, ' ').trim();
const isHH = b => HH_RE.test(`${b.menu} ${b.section} ${b.note}`);

// Lines around each happy-hour mention (the mention + the next few lines,
// stopping at the next mention of a different menu).
// Window lines are taken only from the mention itself or the 3 lines after it
// (the days may sit on the line above the time, inside that run); offers
// from the next 8 lines.
function hhContexts(lines) {
  const out = [];
  lines.forEach((l, i) => {
    if (!HH_RE.test(l) || NO_HH.test(l) || l.length > 400) return;
    // Walk forward from the mention; a bare heading ("DINNER", "Gallery")
    // means the happy-hour copy has ended (nav menus, footers).
    const near = [l];
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
      const x = lines[j];
      if (x.length <= 30 && !/\d|\$/.test(x) && !HH_RE.test(x) && !/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b|daily|every\s?day/i.test(x)) break;
      near.push(x);
    }
    out.push({ near, wide: lines.slice(i, i + 9) });
  });
  return out;
}
const OPEN_HOURS = /\b(open|hours|kitchen|closed|brunch|lunch|dinner|breakfast|served|delivery|pickup|takeout|reservations?)\b/i;

// "Wednesday through Sunday" / "Mon thru Fri" -> "Wednesday - Sunday" (the app's day reader knows "-" and "to").
const DAYW = '(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*';
const THRU_RE = new RegExp('(' + DAYW + ')\\s+(?:through|thru|until|till)\\s+(' + DAYW + ')', 'gi');
export const normDays = t => String(t).replace(THRU_RE, '$1 - $2');
function windowsFrom(rawLines) {
  const ws = [];
  const textLines = rawLines.map(normDays);
  textLines.forEach((l, i) => {
    if ((NOT_HH.test(l) || OPEN_HOURS.test(l)) && !HH_RE.test(l)) return;
    // One line can carry several clauses ("Mon-Fri 3-7pm, every day 9:30-close"):
    // read each clause's window with that clause's own days.
    const clauses = l.split(/[;,|•·]|\s+&\s+(?=[a-z]+day)/i);
    let found = false;
    clauses.forEach((c, ci) => {
      const w = parseHHWindow(c);
      if (!w) return;
      if (OPEN_HOURS.test(c) && !HH_RE.test(c)) return;   // "Open Daily 4pm - 2am | Happy Hour til 8pm" 
      // A "happy hour" before 10am is almost always opening hours read by mistake.
      if (w.start < 600 && !HH_RE.test(l)) return;
      found = true;
      // Days: this clause, a day-only clause before it, the whole line, else
      // the line above (BentoBox "Offered Monday to Thursday" / "3PM - 5PM").
      // Day-only clauses right before this one belong to it ("Mon, Tue, Thu 4-6pm").
      let lead = null;
      for (let k = ci - 1; k >= 0 && !parseHHWindow(clauses[k]); k--) {
        const d = parseHHDays(clauses[k]); if (!d) break;
        lead = new Set([...(lead || []), ...d]);
      }
      const own = parseHHDays(c);
      const merged = own || lead ? new Set([...(own || []), ...(lead || [])]) : null;
      const days = merged ||
        (clauses.filter(x => parseHHWindow(x)).length === 1 ? parseHHDays(l) : null) ||
        (i > 0 && !parseHHWindow(textLines[i - 1]) ? parseHHDays(textLines[i - 1]) : null);
      ws.push({ days: days ? [...days].sort() : null, start: w.start, end: w.end, text: l.slice(0, 160) });
    });
    if (!found) return;
  });
  return ws;
}

const OFF_RE = /\$\s?(\d{1,2}(?:\.\d{1,2})?)\s*off\s+(?:all\s+|any\s+|select\s+|our\s+)?([a-z][a-z &'-]{2,40})/gi;
const PCT_RE = /(\d{2})\s?%\s*off\s+(?:all\s+|any\s+|select\s+|our\s+)?([a-z][a-z &'-]{2,40})|\b(half|1\/2)\s*(?:off|price)\s+(?:on\s+)?(?:all\s+|any\s+|select\s+)?([a-z][a-z &'-]{2,40})/gi;
const PAIR_RE = /\$\s?(\d{1,3}(?:\.\d{1,2})?)\s*\(?\s*(?:reg(?:ular|\.)?|normally|orig(?:inal|\.)?|usually|was)\s*\$?\s?(\d{1,3}(?:\.\d{1,2})?)/i;

function offersFrom(lines) {
  const offers = [];
  for (const l of lines) {
    if (NOT_HH.test(l)) continue;
    for (const m of l.matchAll(OFF_RE)) { const c = category(m[2]); if (c) offers.push({ kind: 'stated_off', category: c, amount: +m[1], text: l.slice(0, 160) }); }
    for (const m of l.matchAll(PCT_RE)) { const what = m[2] || m[4]; const pct = m[1] ? +m[1] : 50; const c = category(what); if (c && pct >= 10 && pct <= 75) offers.push({ kind: 'pct_off', category: c, pct, text: l.slice(0, 160) }); }
    const p = l.match(PAIR_RE);
    if (p && +p[1] < +p[2]) { const c = category(l); if (c) offers.push({ kind: 'explicit_pair', category: c, hh: +p[1], regular: +p[2], text: l.slice(0, 160) }); }
  }
  return offers;
}

// pages: [{ url, parsed: {parser, blocks, lines} }]  →  facts for one venue.
export function extractVenue(pages) {
  const ev = { windows: [], offers: [], pairs: [], hh_items: [], sources: new Set(), parsers: new Set(), hh_found: false, no_hh_stated: false };
  const regular = new Map(); // norm(name) → {price, url, name}
  const hhItems = [];
  for (const { url, parsed } of pages) {
    if (!parsed) continue;
    ev.parsers.add(parsed.parser);
    if (parsed.lines.some(l => NO_HH.test(l))) ev.no_hh_stated = true;
    for (const b of parsed.blocks) {
      const hh = isHH(b) || (b.lines || []).some(l => HH_RE.test(l));
      const secPrice = prices(b.section)[0];
      if (hh) {
        ev.hh_found = true; ev.sources.add(url);
        const ctx = [b.menu, b.section, b.note, ...(b.lines || [])].filter(Boolean).flatMap(s => String(s).split(/\n/));
        ev.windows.push(...windowsFrom(ctx).map(w => ({ ...w, source_url: url, method: 'parser' })));
        ev.offers.push(...offersFrom(ctx).map(o => ({ ...o, source_url: url })));
        for (const it of b.items) {
          const p = it.prices.length ? Math.min(...it.prices) : secPrice;
          const c = category(`${b.section} ${it.name} ${it.desc}`);
          if (p && !NOT_HH.test(it.name)) hhItems.push({ name: it.name, price: p, category: c, source_url: url });
        }
      } else {
        for (const it of b.items) {
          if (!it.prices.length) continue;
          const k = norm(it.name); if (!k || k.length < 3) continue;
          const p = Math.min(...it.prices);
          if (!regular.has(k) || regular.get(k).price > p) regular.set(k, { price: p, url, name: it.name, category: category(`${b.menu} ${b.section} ${it.name} ${it.desc}`) });
        }
      }
    }
    // Free text around "happy hour" mentions (all platforms).
    const structured = ev.windows.some(w => w.source_url === url && w.method === 'parser');
    for (const ctx of hhContexts(parsed.lines)) {
      ev.hh_found = true; ev.sources.add(url);
      if (!structured) ev.windows.push(...windowsFrom(ctx.near).map(w => ({ ...w, source_url: url, method: 'parser_text' })));
      ev.offers.push(...offersFrom(ctx.wide).map(o => ({ ...o, source_url: url })));
    }
  }
  // Same-item pairs: HH price vs the regular menu price for the same name.
  for (const h of hhItems) {
    const r = regular.get(norm(h.name));
    // "House Red" on the HH menu takes its category from the regular menu section ("Wine").
    if (!h.category && r) h.category = r.category;
    if (!h.category) continue;
    if (r && r.price > h.price && r.price <= h.price * 3 && h.category !== 'food') ev.pairs.push({ kind: 'same_item', category: h.category, item: h.name, hh: h.price, regular: r.price, saving: +(r.price - h.price).toFixed(2), source_url: h.source_url, regular_url: r.url });
    else if (r && r.price > h.price && h.category === 'food') ev.pairs.push({ kind: 'same_item', category: 'food', item: h.name, hh: h.price, regular: r.price, saving: +(r.price - h.price).toFixed(2), source_url: h.source_url, regular_url: r.url });
  }
  for (const o of ev.offers) if (o.kind === 'explicit_pair') ev.pairs.push({ kind: 'explicit', category: o.category, item: o.text, hh: o.hh, regular: o.regular, saving: +(o.regular - o.hh).toFixed(2), source_url: o.source_url });
  ev.hh_items = hhItems.filter(h => h.category);
  // Merge duplicates: same times + same days collapse; a window with no stated
  // days folds into one with the same times that has them. Different day sets
  // stay separate (never union days read from different lines).
  const byTime = new Map();
  const dk = w => (w.days ? w.days.join('') : '');
  for (const w of ev.windows.filter(w => w.days)) {
    const k = `${w.start}-${w.end}-${dk(w)}`, cur = byTime.get(k);
    if (!cur || (cur.method !== 'parser' && w.method === 'parser')) byTime.set(k, { ...w });
  }
  for (const w of ev.windows.filter(w => !w.days)) {
    if ([...byTime.values()].some(x => x.start === w.start && x.end === w.end)) continue;
    const k = `${w.start}-${w.end}-`;
    if (!byTime.has(k) || (byTime.get(k).method !== 'parser' && w.method === 'parser')) byTime.set(k, { ...w });
  }
  ev.windows = [...byTime.values()];
  // Offers: one per kind/category/amount.
  const ok = new Set(); ev.offers = ev.offers.filter(o => { const k = `${o.kind}|${o.category}|${o.amount || o.pct || o.hh}`; if (ok.has(k)) return false; ok.add(k); return true; });
  ev.deal_lines = ev.windows.map(dealLine);
  ev.sources = [...ev.sources]; ev.parsers = [...ev.parsers];
  return ev;
}

// Compare parsed windows with the stored deal lines (venue.deals) using the
// app's own window reader. 'match' = one site window has the same times AND
// the same days as the app shows. → match | mismatch | missing_in_db | none_on_site | unknown
// Clause-aware read of stored deal lines (what the line MEANS, vs what the
// app's one-window-per-line reader shows).
export function windowsFromDeals(deals) { return windowsFrom((deals || []).filter(l => typeof l === 'string' && !/\bno\b.{0,18}happy\s?hour/i.test(l))); }

// dbClause (optional): windowsFromDeals(venue.deals). When the site matches
// that but not the app's read, the data is right but packed into one line the
// app misreads → 'db_format' (fix: one schedule per deal line).
export function compareWithDb(ev, dbWindows, dbClause = null) {
  if (!ev.windows.length) return ev.no_hh_stated ? 'none_on_site' : 'unknown';
  if (!dbWindows.length) return 'missing_in_db';
  const v = slotCompare(ev.windows, dbWindows);
  if (v === 'mismatch' && dbClause && dbClause.length > dbWindows.length && slotCompare(ev.windows, dbClause) === 'match') return 'db_format';
  return v;
}
function slotCompare(siteWs, dbWindows) {
  const key = w => `${w.start % 1440}-${w.end % 1440}`;
  // Days per time slot, unioned across lines on each side.
  const slots = list => { const m = new Map(); for (const w of list) { const k = key(w); if (!m.has(k)) m.set(k, new Set()); if (w.days) [...w.days].forEach(d => m.get(k).add(d)); } return m; };
  const db = slots(dbWindows), site = slots(siteWs);
  for (const [k, days] of site) {
    if (!db.has(k)) continue;
    if (!days.size) return 'match';                       // site states the time only
    const dd = db.get(k);
    if (days.size === dd.size && [...days].every(d => dd.has(d))) return 'match';
  }
  return 'mismatch';
}
