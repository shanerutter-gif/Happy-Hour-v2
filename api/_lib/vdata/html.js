// Item 18 — tiny, dependency-free HTML helpers for the venue-data parsers.
// Edge runtime has no DOM, so parsers work on strings. Everything here is
// deterministic and side-effect free (unit-tested in tests/venue-data-*.test.mjs).

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…', eacute: 'é', egrave: 'è', ntilde: 'ñ', zwj: '', zwnj: '' };
export function decode(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => (n.toLowerCase() in ENT ? ENT[n.toLowerCase()] : m))
    .replace(/[​-‍﻿]/g, '');
}

export function stripNoise(html) {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, ' ');
}

const BLOCK = /<\/?(?:p|div|section|article|header|footer|main|aside|nav|li|ul|ol|tr|td|th|table|h[1-6]|br|hr|dt|dd|dl|figure|figcaption|blockquote|button|label)\b[^>]*>/gi;
// HTML → visible text lines (block boundaries become line breaks).
export function textLines(html) {
  const t = decode(stripNoise(html).replace(BLOCK, '\n').replace(/<[^>]+>/g, ' '));
  return t.split('\n').map(l => l.replace(/[ \t\r\f\v ]+/g, ' ').trim()).filter(Boolean);
}
export const plain = html => textLines(html).join(' ');

// Visible text normalised for change detection: lowercased, no digits-only
// noise like cache-busters, collapsed whitespace.
export function normalizedText(html) {
  return textLines(html).join('\n').toLowerCase()
    .replace(/\b(?:v|ver|cb)=?\d{6,}\b/g, '')
    .replace(/©\s*\d{4}/g, '©')
    .replace(/[ \t]+/g, ' ');
}

// Elements whose class list contains `cls` → their inner HTML (balanced for
// the same tag name). Good enough for builder markup; never throws.
export function byClass(html, cls, max = 2000) {
  const out = [];
  const re = new RegExp('<([a-z0-9]+)\\b[^>]*\\bclass="[^"]*(?<![\\w-])' + cls.replace(/[-]/g, '\\-') + '(?![\\w-])[^"]*"[^>]*>', 'gi');
  let m;
  while ((m = re.exec(html)) && out.length < max) {
    const tag = m[1].toLowerCase(), start = m.index + m[0].length;
    const open = new RegExp('<' + tag + '\\b', 'gi'), close = new RegExp('</' + tag + '\\s*>', 'gi');
    let depth = 1, pos = start, end = -1;
    while (depth > 0) {
      open.lastIndex = pos; close.lastIndex = pos;
      const o = open.exec(html), c = close.exec(html);
      if (!c) break;
      if (o && o.index < c.index) { depth++; pos = o.index + 1; }
      else { depth--; pos = c.index + c[0].length; if (!depth) end = c.index; }
    }
    if (end < 0) end = Math.min(html.length, start + 4000);
    out.push({ open: m[0], inner: html.slice(start, end), index: m.index });
  }
  return out;
}
export const firstText = (html, cls) => { const e = byClass(html, cls, 1)[0]; return e ? plain(e.inner) : ''; };

// Prices in a string → numbers. "$12", "12.50", "12 | 16" (price cells only).
export function prices(s, { bare = false } = {}) {
  const t = String(s || '');
  const out = [];
  const re = bare ? /\$?\s?(\d{1,3}(?:\.\d{1,2})?)(?!\s*(?:oz|ml|%|pm|am|pc|pcs|piece))/gi : /\$\s?(\d{1,3}(?:\.\d{1,2})?)/g;
  let m; while ((m = re.exec(t))) { const n = +m[1]; if (n > 0 && n < 500) out.push(n); }
  return out;
}

export function links(html, base) {
  const out = [];
  const re = /<a\b[^>]*href="([^"#]+)(?:#[^"]*)?"[^>]*>([\s\S]{0,400}?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    let u; try { u = new URL(decode(m[1]), base); } catch { continue; }
    if (!/^https?:$/.test(u.protocol)) continue;
    out.push({ url: u.href, text: plain(m[2]).slice(0, 80) });
  }
  return out;
}
