// Live happy-hour verdicts for edge functions (Item 15, /drink-math).
//
// A COPY of the app's "Happening now" logic in js/app.js: parseHHDays,
// parseHHWindow, parseHHWindows, venueOpenWindow, hhActive and
// getTodayHours, with the app's global clock (hhNow(), which reads
// state.city) replaced by an explicit { day, min } for one city. The
// function bodies are otherwise unchanged, so the counts the page shows
// are the same counts the app's "Happening now" filter shows.
//
// tests/drink-math.test.mjs runs the app.js originals and these copies
// side by side on the same venues at fixed instants and fails on any
// difference. CHANGE BOTH TOGETHER.

import schedule from '../../js/schedule.js';
const { parseVenueHours, normDaysAbbrev, schedNormDay, schedFmt, zonedNow } = schedule;

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HH_DAY_IDX = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const HH_TIME_RE = /(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?\s*(?:[-–—]|to)\s*(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)/i;

function _hhDayName(tok) {
  const t = String(tok).slice(0, 3).toLowerCase();
  return (t in HH_DAY_IDX) ? HH_DAY_IDX[t] : -1;
}
function _hhDayRange(a, b) {
  const out = []; let i = a;
  for (let n = 0; n < 7; n++) { out.push(i); if (i === b) break; i = (i + 1) % 7; }
  return out;
}
export function parseHHDays(text) {
  const s = text.toLowerCase();
  if (/\b(daily|every\s?day|everyday|all\s?week|7\s?days)\b/.test(s)) return new Set([0,1,2,3,4,5,6]);
  const days = new Set();
  const NAME = '(sun|mon|tue|wed|thu|fri|sat)[a-z]*';
  const rangeRe = new RegExp(NAME + '\\s*(?:[-–—]|to)\\s*' + NAME, 'g');
  let m, matchedRange = false;
  while ((m = rangeRe.exec(s))) {
    const a = _hhDayName(m[1]), b = _hhDayName(m[2]);
    if (a >= 0 && b >= 0) { _hhDayRange(a, b).forEach(d => days.add(d)); matchedRange = true; }
  }
  if (!matchedRange) {
    const oneRe = new RegExp('\\b' + NAME + '\\b', 'g');
    while ((m = oneRe.exec(s))) { const d = _hhDayName(m[1]); if (d >= 0) days.add(d); }
  }
  return days.size ? days : null;
}
function _hhTo24(h, min, mer) { h = h % 12; if (mer === 'p') h += 12; return h * 60 + min; }
export function parseHHWindow(line) {
  const m = line.match(HH_TIME_RE);
  if (!m) return null;
  const sh = +m[1], sm = m[2] ? +m[2] : 0, smer = m[3] ? m[3][0].toLowerCase() : null;
  const eh = +m[4], em = m[5] ? +m[5] : 0, emer = m[6][0].toLowerCase();
  if (sh < 1 || sh > 12 || eh < 1 || eh > 12) return null;
  const end = _hhTo24(eh, em, emer);
  let start;
  if (smer) {
    start = _hhTo24(sh, sm, smer);
  } else {
    start = _hhTo24(sh, sm, emer);
    if (start >= end) start = _hhTo24(sh, sm, emer === 'p' ? 'a' : 'p');
  }
  let e = end;
  if (e <= start) e += 1440;
  return { start, end: e };
}
export function parseHHWindows(v) {
  if (v._hhWindows) return v._hhWindows;
  const out = [];
  const venueDays = (v.days || []).map(_hhDayName).filter(d => d >= 0);
  for (const line of (v.deals || [])) {
    if (typeof line !== 'string') continue;
    if (/\bno\b.{0,18}happy\s?hour/i.test(line)) continue;
    const w = parseHHWindow(line);
    if (!w) continue;
    const days = parseHHDays(line) || (venueDays.length ? new Set(venueDays) : new Set([0,1,2,3,4,5,6]));
    out.push({ days, start: w.start, end: w.end });
  }
  v._hhWindows = out;
  return out;
}

export function getTodayHours(v, dayName) {
  if (!v.hours) return '';
  try {
    const parsed = parseVenueHours(v.hours, normDaysAbbrev(v.days));
    if (parsed && parsed.ok) {
      const t = parsed.days[dayName];
      if (t && t.open != null) return schedFmt(t.open) + ' – ' + schedFmt(t.close);
      if (t === null) return 'Not open today';
    }
  } catch (e) { /* fall through to the legacy parse */ }
  const dayOrder = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  const todayIdx = dayOrder.indexOf(dayName);
  if (todayIdx === -1) return v.hours;
  const segments = v.hours.split(/\s·\s|,\s*/);
  for (const seg of segments) {
    const trimmed = seg.trim();
    let startDay, endDay, time;
    const m1 = trimmed.match(/^([A-Z][a-z]+)(?:–([A-Z][a-z]+))?\s+(.+)$/);
    const m2 = trimmed.match(/^(.+?)\s+([A-Z][a-z]+)(?:–([A-Z][a-z]+))?$/);
    if (m1) {
      startDay = schedNormDay(m1[1]); endDay = m1[2] ? schedNormDay(m1[2]) : null; time = m1[3];
    } else if (m2) {
      time = m2[1]; startDay = schedNormDay(m2[2]); endDay = m2[3] ? schedNormDay(m2[3]) : null;
    } else {
      continue;
    }
    const startIdx = startDay ? dayOrder.indexOf(startDay) : -1;
    const endIdx   = endDay ? dayOrder.indexOf(endDay) : startIdx;
    if (startIdx === -1 || endIdx === -1) continue;
    let inRange = false;
    if (endIdx >= startIdx) {
      inRange = todayIdx >= startIdx && todayIdx <= endIdx;
    } else {
      inRange = todayIdx >= startIdx || todayIdx <= endIdx;
    }
    if (inRange) return time;
  }
  return v.hours;
}

// now = { day: 0-6 (Sun=0), min: minutes since midnight } in the venue's city.
export function venueOpenWindow(v, now) {
  const { day } = now;
  const todayH = getTodayHours(v, DAYS[day]);
  if (todayH === 'Not open today') return 'closed';
  if (!todayH) return null;
  return parseHHWindow(todayH) || null;
}

export function hhActive(v, now) {
  const windows = parseHHWindows(v);
  if (!windows.length) return null;
  const { day, min } = now;
  const open = venueOpenWindow(v, now);
  if (open === 'closed') return null;
  if (open) {
    const isOpen = (min >= open.start && min < open.end) || (min + 1440 >= open.start && min + 1440 < open.end);
    if (!isOpen) return null;
  }
  let best = null;
  const openLen = open ? open.end - open.start : 0;
  for (const w of windows) {
    if (open && openLen >= 8 * 60) {
      const overlap = Math.min(w.end, open.end) - Math.max(w.start, open.start);
      if (overlap >= 0.9 * openLen) continue;
    }
    if (!(open && w.start < open.start)) {
      const todayEnd = open ? Math.min(w.end, 1440, open.end) : Math.min(w.end, 1440);
      if (w.days.has(day) && min >= w.start && min < todayEnd) {
        const rem = todayEnd - min;
        if (!best || rem < best.remaining) best = { remaining: rem };
      }
    }
    if (w.end > 1440) {
      const tail = w.end - 1440;
      if (w.days.has((day + 6) % 7) && min < tail) {
        const rem = tail - min;
        if (!best || rem < best.remaining) best = { remaining: rem };
      }
    }
  }
  return best;
}

// City clock → { day, min, tz } or null for an unmapped city.
export function cityNow(citySlug, at) {
  const z = zonedNow(citySlug, at);
  if (!z) return null;
  return { day: DAYS.indexOf(z.dayName), min: z.mins, tz: z.tz };
}

// The city's most common happy-hour window today, from the same trusted
// windows hhActive would consider (skips closed venues, windows that start
// before opening, and all-day "happy hours" that are really opening hours).
// Returns { start, end, venues } in minutes, or null when nothing runs today.
function typicalWindow(venues, now) {
  const starts = new Map(), ends = new Map();
  let n = 0;
  for (const v of venues) {
    const open = venueOpenWindow(v, now);
    if (open === 'closed') continue;
    const openLen = open ? open.end - open.start : 0;
    let counted = false;
    for (const w of parseHHWindows(v)) {
      if (!w.days.has(now.day)) continue;
      if (open && w.start < open.start) continue;
      if (open && openLen >= 8 * 60 && (Math.min(w.end, open.end) - Math.max(w.start, open.start)) >= 0.9 * openLen) continue;
      if (w.start < 11 * 60 || w.start >= 21 * 60) continue; // late-night specials are not "the" window
      starts.set(w.start, (starts.get(w.start) || 0) + 1);
      ends.set(w.end, (ends.get(w.end) || 0) + 1);
      if (!counted) { n++; counted = true; }
      break;
    }
  }
  if (!n) return null;
  const mode = m => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  const start = mode(starts), end = mode(ends);
  if (end <= start) return null;
  return { start, end, venues: n };
}

// Counts for one city at one instant.
export function liveCounts(venues, citySlug, at) {
  const now = cityNow(citySlug, at);
  if (!now) return null;
  let onNow = 0, endingSoon = 0;
  for (const v of venues) {
    const a = hhActive(v, now);
    if (!a) continue;
    onNow++;
    if (a.remaining <= 60) endingSoon++;
  }
  return { now, venues: venues.length, onNow, endingSoon, window: typicalWindow(venues, now) };
}
