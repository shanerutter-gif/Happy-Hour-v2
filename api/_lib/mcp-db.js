// Server-side Supabase access for the admin MCP (api/mcp.js).
//
// Raw PostgREST over fetch() with the service key — no SDK (edge runtime rule).
// Never import this from browser code: it carries the service key.

export class ToolError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ToolError';
  }
}

export function supabaseEnv() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? { url: url.replace(/\/+$/, ''), key } : null;
}

// Hint shown when the analytics RPCs refuse the service key.
export const MIGRATION_HINT =
  'The analytics functions still refuse server calls. Apply sql/mcp-admin-20261215.sql in the Supabase SQL editor, then try again.';

export function makeDb(env, fetchImpl = (...a) => fetch(...a)) {
  const base = {
    apikey: env.key,
    Authorization: `Bearer ${env.key}`,
  };

  async function upstreamError(r, what) {
    let detail = '';
    try { detail = (await r.text()).slice(0, 300); } catch {}
    if (/admin only/i.test(detail)) return new ToolError(MIGRATION_HINT);
    return new ToolError(`${what} failed (HTTP ${r.status})${detail ? `: ${detail}` : ''}`);
  }

  // GET /rest/v1/<path> → parsed rows.
  async function select(path, what = 'Read') {
    const r = await fetchImpl(`${env.url}/rest/v1/${path}`, { headers: base });
    if (!r.ok) throw await upstreamError(r, what);
    return r.json();
  }

  // Exact row count for a filter, without pulling rows.
  async function count(table, filter = '') {
    const q = `${env.url}/rest/v1/${table}?select=*${filter ? `&${filter}` : ''}`;
    const r = await fetchImpl(q, {
      method: 'HEAD',
      headers: { ...base, Prefer: 'count=exact', Range: '0-0' },
    });
    if (!r.ok && r.status !== 206) throw await upstreamError(r, `Count of ${table}`);
    const cr = r.headers.get('content-range') || '';
    const total = Number(cr.split('/')[1]);
    return Number.isFinite(total) ? total : null;
  }

  // POST /rest/v1/rpc/<fn>.
  async function rpc(fn, args = {}) {
    const r = await fetchImpl(`${env.url}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { ...base, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!r.ok) throw await upstreamError(r, fn);
    const text = await r.text();
    return text ? JSON.parse(text) : null;
  }

  // The ae_* functions quietly return nothing (instead of an error) when the
  // caller isn't the admin, so check the gate once before trusting an empty
  // answer.
  let adminChecked = null;
  async function assertAdminAccess() {
    if (adminChecked === null) {
      const ok = await rpc('is_giveaway_admin', {});
      adminChecked = ok === true;
    }
    if (!adminChecked) throw new ToolError(MIGRATION_HINT);
  }

  async function insert(table, row) {
    const r = await fetchImpl(`${env.url}/rest/v1/${table}`, {
      method: 'POST',
      headers: { ...base, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify(row),
    });
    if (!r.ok) throw await upstreamError(r, `Insert into ${table}`);
  }

  // INSERT/PATCH returning the written rows.
  async function write(method, path, body, what = 'Write') {
    const r = await fetchImpl(`${env.url}/rest/v1/${path}`, {
      method,
      headers: { ...base, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw await upstreamError(r, what);
    return r.json();
  }

  // Storage upload (never overwrites) → public URL.
  async function uploadObject(bucket, path, bytes, contentType) {
    const r = await fetchImpl(`${env.url}/storage/v1/object/${bucket}/${path}`, {
      method: 'POST',
      headers: { ...base, 'Content-Type': contentType, 'x-upsert': 'false', 'cache-control': '3600' },
      body: bytes,
    });
    if (!r.ok) throw await upstreamError(r, 'Upload');
    return `${env.url}/storage/v1/object/public/${bucket}/${path}`;
  }

  return { select, count, rpc, insert, write, uploadObject, assertAdminAccess, url: env.url, fetch: fetchImpl };
}
