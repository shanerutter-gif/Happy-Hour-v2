// Item 20: the demo account + demo cohort (public.demo_users).
//
// RLS hides demo rows from every real viewer ("Demo cohort scope" policies),
// but server code that reads social rows with the SERVICE key bypasses RLS.
// Those readers (venue-page reviews, the partner savings line, the weekly
// digest ranking) drop demo rows with these helpers.
//
// Fail-closed: if the id list can't be read, dropDemo() returns no rows for
// tables where a demo leak would be public (pass failClosed = true).

let cache = null;
let cachedAt = 0;
const TTL_MS = 10 * 60 * 1000;

export async function demoIds(url, key) {
  if (cache && Date.now() - cachedAt < TTL_MS) return cache;
  try {
    const r = await fetch(`${url}/rest/v1/rpc/_demo_ids`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!r.ok) return null;
    const v = await r.json();
    cache = Array.isArray(v) ? v : [];
    cachedAt = Date.now();
    return cache;
  } catch {
    return null;
  }
}

// rows: array of objects; col: the user column; ids: result of demoIds()
// (null = lookup failed).
export function dropDemo(rows, col, ids, failClosed = false) {
  if (!Array.isArray(rows)) return [];
  if (ids == null) return failClosed ? [] : rows;
  if (!ids.length) return rows;
  const s = new Set(ids);
  return rows.filter(r => !s.has(r && r[col]));
}

export function _resetDemoCache() { cache = null; cachedAt = 0; }
