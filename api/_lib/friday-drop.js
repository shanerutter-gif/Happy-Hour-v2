// The Friday Drop: one short email per neighborhood with the 5 best happy
// hours this weekend, from the live venues table. This file only builds the
// email. Nothing here (or in api/friday-drop.js) sends anything.
//
//   weekendList(venues, { city, hoodSlug })  the picks
//   buildDrop(...)                           subject, copy, Loops event
//                                            properties and an Email Builder
//                                            payload with the real values in it
//   TEMPLATE                                 the same payload with Loops tags,
//                                            saved as "Friday Drop" in the
//                                            Email Builder and exported from
//                                            there (emails/friday-drop.mjml)
//
// Every name, price and time is the venue's own listing text. A venue is only
// picked when its happy hour names its days, so nothing is claimed for a
// weekend it may not run.
import { getTodayHours, parseHHWindow } from './hh-live.js';
import { windowsFromDeals } from './vdata/extract.js';
import { canonicalHood } from './seo.js';
import { cityName } from './savings-data.js';
import { EB_DEFAULT_FIELDS } from './email-builder.js';

const SITE_URL = 'https://www.spotd.biz';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKEND = [5, 6, 0];
const SEND_MIN = 16 * 60; // the email goes out at 4 on Friday
export const PICKS = 5;
const SHOWN = 2; // offers printed per venue

const HH = /happy\s*hour|\bhh\b/i;
const DEAL = /\$\s?\d|\d+\s?%\s?off|half[- ]?(?:off|price)|(?:2|two)[- ]for[- ](?:1|one)|bogo/i;
const NOT_DEAL = /\bcover\b|bottle service|reservation|prix fixe|tasting menu|omakase|per person|\/person|open bar|brunch|industry|members?\b|gift card/i;
const DAY_WORD = /\b(sun|mon|tue|wed|thu|fri|sat)(?:s|rs|urs|sday|nesday|rsday|ursday|day|urday)?s?\b/gi;

const clock = m => { m %= 1440; const h = Math.floor(m / 60), mm = m % 60; return `${((h + 11) % 12) + 1}${mm ? ':' + String(mm).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`; };
export const span = w => {
  const a = clock(w.start), b = clock(w.end);
  return `${a.slice(-2) === b.slice(-2) ? a.slice(0, -2) : a}–${b}`;
};

// Days a line names itself ("Wing Night: Monday"), or null when it names none.
function lineDays(line) {
  if (/\b(daily|every\s?day)\b/i.test(line)) return null;
  const s = line.replace(/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\s*(?:-|–|—|to|through|thru)\s*(sun|mon|tue|wed|thu|fri|sat)[a-z]*/gi, (_, a, b) => {
    const i = d => DAYS.findIndex(x => x.toLowerCase() === d.toLowerCase());
    const out = []; for (let k = i(a), n = 0; n < 7; n++, k = (k + 1) % 7) { out.push(DAYS[k]); if (k === i(b)) break; }
    return out.join(' ');
  });
  const found = [...s.matchAll(DAY_WORD)].map(m => DAYS.findIndex(x => x.toLowerCase() === m[1].toLowerCase()));
  return found.length ? new Set(found) : null;
}

// The offer on its own: "Happy Hour Mon-Fri 3-6pm: $4 beers" → "$4 beers".
function offerText(line) {
  let s = String(line).replace(/\s+/g, ' ').trim().replace(/^['"](.*)['"]$/, '$1');
  // The colon that ends the lead-in has a space after it; "6:30pm" doesn't.
  const lead = s.match(/^[^$]*?happy\s?hour[^$]*?:\s+(.+)$/i) || s.match(/^happy\s?hour[^,$]*,\s*(\$.+)$/i);
  if (lead && DEAL.test(lead[1])) s = lead[1];
  s = s.replace(/\s+(?:during|at)\s+(?:happy\s?hour|hh)\b/i, '').replace(/[\s.,;:]+$/, '');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// This venue's happy hour on one weekend day: the longest window it lists for
// that day while it's open, and the offers that apply. Null when it has none.
function onDay(v, day) {
  const today = getTodayHours(v, DAYS[day]);
  if (today === 'Not open today') return null;
  const open = today ? parseHHWindow(today) : null;
  const named = (v.days || []).map(d => DAYS.findIndex(x => x.toLowerCase() === String(d).slice(0, 3).toLowerCase())).filter(i => i >= 0);
  const windows = windowsFromDeals((v.deals || []).filter(l => typeof l === 'string' && HH.test(l)))
    .filter(w => { const d = w.days || (named.length ? named : null); return d && d.includes(day); })
    .filter(w => w.start >= 660 && w.end - w.start <= 480)              // not opening hours
    .filter(w => !open || (w.start >= open.start && w.start < open.end)) // doors are open
    .filter(w => day !== 5 || w.end >= SEND_MIN + 60);                   // still worth an email at 4
  if (!windows.length) return null;
  const w = windows.sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
  const offers = (v.deals || []).filter(l => typeof l === 'string' && DEAL.test(l) && !NOT_DEAL.test(l))
    .filter(l => { const d = lineDays(l); return !d || d.has(day); });
  const texts = offers.map(offerText);
  return { day, start: w.start, end: w.end, offers: texts, lowest: lowestPrice(texts.slice(0, SHOWN)) };
}

// Lowest price in the offers the email prints ("$2 off" isn't a price).
function lowestPrice(texts) {
  const n = texts.flatMap(t => [...t.matchAll(/\$\s?(\d+(?:\.\d{1,2})?)(?![\d.]*\d|\s*off\b)/gi)].map(m => +m[1])).filter(x => x > 0);
  return n.length ? Math.min(...n) : null;
}

function pick(v) {
  if ((v.deals || []).some(l => /\bno\b.{0,18}happy\s?hour/i.test(String(l)))) return null;
  const days = WEEKEND.map(d => onDay(v, d)).filter(Boolean);
  const best = days[0];
  if (!best || !best.offers.length) return null;
  const same = days.filter(d => d.start === best.start && d.end === best.end).map(d => d.day);
  return { venue: v, best, days: same, allDays: days.map(d => d.day), score: best.offers.length, length: best.end - best.start };
}

// Most offers listed, then longest window, then lowest price: the order the
// neighborhood pages use for "Best happy hours". Plan tier is never read.
const byBest = (a, b) => b.score - a.score || b.length - a.length ||
  (a.best.lowest ?? Infinity) - (b.best.lowest ?? Infinity) || a.venue.name.localeCompare(b.venue.name);

export function weekendList(venues, { hoodSlug } = {}) {
  const all = venues.map(pick).filter(Boolean).sort(byBest);
  const local = hoodSlug ? all.filter(p => (canonicalHood(p.venue.neighborhood) || {}).slug === hoodSlug) : all;
  const picks = local.slice(0, PICKS).map(p => ({ ...p, local: true }));
  // A small neighborhood is topped up from the rest of the city, and says so.
  if (hoodSlug && picks.length < PICKS) {
    const have = new Set(picks.map(p => p.venue.id));
    picks.push(...all.filter(p => !have.has(p.venue.id)).slice(0, PICKS - picks.length).map(p => ({ ...p, local: false })));
  }
  return picks;
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five'];
const cut = (s, n) => (s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, '').replace(/[\s,;:.]+$/, '') + '…');
const only = (arr, test) => { const hit = arr.filter(test); return hit.length === 1 ? hit[0] : null; };
const dayLabel = d => (d.length === 1 ? DAY_LONG[d[0]] : d.length === 3 ? 'Fri–Sun' : d.map(i => DAYS[i]).join(' & '));
const list = names => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

export function buildDrop(venues, { city, hoodSlug = '', hoodName = '' }) {
  const picks = weekendList(venues, { hoodSlug });
  if (picks.length < PICKS) return null; // no email rather than a thin one
  const cityLabel = cityName(city);
  const area = hoodSlug ? hoodName : cityLabel;
  const local = picks.filter(p => p.local).length;

  const spots = picks.map(p => ({
    name: p.venue.name,
    where: (canonicalHood(p.venue.neighborhood) || {}).name || cityLabel,
    window: `${dayLabel(p.days)}, ${span(p.best)}`,
    deal: cut(p.best.offers.slice(0, SHOWN).join('. '), 150),
    local: p.local,
  }));

  // Night Desk: what's on, when, for how much. Facts from the five below.
  // A tie names nobody.
  const longest = only(picks, p => p.length === Math.max(...picks.map(x => x.length)));
  const low = Math.min(...picks.map(p => p.best.lowest ?? Infinity));
  const cheap = only(picks, p => p.best.lowest === low);
  const weekendToo = picks.filter(p => p.allDays.includes(6) || p.allDays.includes(0)).length;
  const lead = [
    local === PICKS ? `Five places in ${area} with a happy hour between now and Sunday.`
      : `${WORDS[local]} in ${area}${local ? `, and ${WORDS[PICKS - local].toLowerCase()} elsewhere in ${cityLabel}` : `. These five are elsewhere in ${cityLabel}`}.`,
    longest ? `${longest.venue.name} runs longest, ${span(longest.best)}.` : '',
    low < Infinity ? `The lowest price below is $${Number.isInteger(low) ? low : low.toFixed(2)}${cheap ? `, at ${cheap.venue.name}` : ''}.` : '',
    weekendToo ? `${weekendToo === PICKS ? 'All five' : WORDS[weekendToo]} ${weekendToo === 1 ? 'runs' : 'run'} on Saturday or Sunday too.` : '',
  ].filter(Boolean).join(' ');

  const top = picks[0];
  const headline = `${area}, this weekend`;
  const subject = cut(`${area}: ${top.venue.name}, ${span(top.best)}, and four more`, 78);
  const preview = `Also ${list(picks.slice(1, 4).map(p => p.venue.name))}. Times and prices inside.`;
  const listUrl = `${SITE_URL}/happy-hour/${city}${hoodSlug ? `/${hoodSlug}` : ''}?utm_source=friday-drop&utm_medium=email`;

  const props = { area, subjectLine: subject, previewLine: preview, headline, lead, listUrl };
  spots.forEach((s, i) => {
    props[`spot${i + 1}Name`] = s.name;
    props[`spot${i + 1}When`] = `${s.where} · ${s.window}`;
    props[`spot${i + 1}Deal`] = s.deal;
  });
  return { city, area, subject, preview, headline, lead, listUrl, spots, eventProperties: props, payload: payloadFrom(props) };
}

// Email Builder payload. `props` are either real values or Loops tags, so the
// preview and the exported template can't drift apart.
export function payloadFrom(props) {
  return {
    version: 1,
    source: 'friday-drop',
    fields: {
      ...EB_DEFAULT_FIELDS,
      'eb-subject': props.subjectLine,
      'eb-preview': props.previewLine,
      'eb-badge': 'The Friday Drop',
      'eb-hero-eyebrow': 'Fridays at 4',
      'eb-hero-headline': props.headline,
      'eb-hero-body': props.lead,
      'eb-hero-img': '',
      'eb-cta-headline': `Every happy hour we have in ${props.area}, by day.`,
      'eb-cta-btn': 'See the full list',
      'eb-cta-url': props.listUrl,
      'eb-footer-text': `You asked Spotd for the Friday Drop for ${props.area}. Times change, so check with the venue before you go.`,
      'eb-footer-tagline': 'We watch happy hours so you don\'t have to.',
    },
    sections: Array.from({ length: PICKS }, (_, i) => ({
      label: `No. ${i + 1}`,
      title: props[`spot${i + 1}Name`],
      meta: props[`spot${i + 1}When`],
      body: '', imageUrl: '', emoji1: '',
      deal1: props[`spot${i + 1}Deal`],
      emoji2: '', deal2: '',
    })),
  };
}

const TAGS = ['area', 'subjectLine', 'previewLine', 'headline', 'lead', 'listUrl',
  ...Array.from({ length: PICKS }, (_, i) => ['Name', 'When', 'Deal'].map(k => `spot${i + 1}${k}`)).flat()];
export const TEMPLATE = payloadFrom(Object.fromEntries(TAGS.map(t => [t, `{EVENT_PROPERTY:${t}}`])));
export const EVENT_PROPERTIES = TAGS;
