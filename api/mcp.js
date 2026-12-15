// api/mcp.js — the Spotd admin MCP server: read tools (phase 1) plus the
// Asset Generator / Email Builder draft tools.
//
// A remote MCP server Shane connects from his own Claude Code, so Claude can
// answer questions from Spotd's live numbers ("how did the Austin pages do
// this week?"). Plan: the "Spotd admin MCP plan" doc (Dec 15, 2026).
//
// Transport: MCP Streamable HTTP, stateless. Each POST carries one JSON-RPC
// message (or a batch) and gets a plain JSON answer. No SSE stream, no
// sessions: GET answers 405, as the spec allows.
//
// Auth: `Authorization: Bearer <MCP_ADMIN_KEY>`, compared in constant time
// (SHA-256 of both sides, so length doesn't leak). Single user, no OAuth.
// The key can read and make drafts (stored slide images, uploaded slide
// backgrounds, Email Builder templates). No tool here sends email or pushes or
// posts anywhere. Send tools will need a separate MCP_SEND_KEY (phase 3).
//
// Audit: every tools/call writes a row to public.mcp_audit_log (tool, args,
// ok/error, size, duration; long values such as base64 images are cut to a
// size note). If the table isn't there yet the call still answers and the
// failure is logged to the console. Send tools must NOT keep that fail-open
// behaviour.
//
// Slide and email-preview rendering runs in api/render-asset.js (Node,
// headless Chromium), which this calls on the same deployment with the same key.
//
// Env: MCP_ADMIN_KEY (≥ 32 chars), SUPABASE_URL + SUPABASE_SERVICE_KEY
// (or the NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY pair).
// DB: sql/mcp-admin-20261215.sql (audit table + lets the service key pass
// is_giveaway_admin() so the analytics RPCs answer).

export const config = { runtime: 'edge' };

import { makeDb, supabaseEnv, ToolError } from './_lib/mcp-db.js';
import { READ_TOOLS } from './_lib/mcp-read-tools.js';
import { DRAFT_TOOLS } from './_lib/mcp-draft-tools.js';
import { keyMatches, MIN_KEY_LENGTH } from './_lib/mcp-auth.js';

export { keyMatches };

export const SERVER_INFO = { name: 'spotd-admin', title: 'Spotd admin', version: '0.2.0' };
export const ALL_TOOLS = [...READ_TOOLS, ...DRAFT_TOOLS];
export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
// Vercel caps an Edge request body at 4.5 MB; base64 image uploads need room.
const MAX_BODY_BYTES = 4400 * 1024;
const MAX_RESULT_CHARS = 200 * 1024;

const INSTRUCTIONS =
  'Spotd admin data and drafts. Read: app metrics, website traffic and AI referrals, visitor journeys, ' +
  'venue impressions, Instagram/TikTok and email numbers, referrals, the review queue, venues, the Project Board ' +
  'and push history (dates are Pacific time). Drafts: render Asset Generator slides to finished images ' +
  '(asset_templates, asset_image_upload for backgrounds, asset_render) and save Email Builder templates ' +
  '(email_template_list, email_template_get, email_draft). Nothing here sends email or pushes or posts to social ' +
  'media. Every call is recorded in the audit log.';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept, Mcp-Protocol-Version, Mcp-Session-Id',
};

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS, ...extra },
  });
}

function bearer(req) {
  const h = req.headers.get('authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m ? m[1].trim() : '';
}

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });

export function toolList(tools = ALL_TOOLS) {
  return tools.map(t => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { title: t.title, ...t.annotations },
  }));
}

// Arguments as logged: long strings (base64 images) become a size note.
export function argsForAudit(args) {
  const cut = v => {
    if (typeof v === 'string') return v.length > 1000 ? `[${v.length} chars]` : v;
    if (Array.isArray(v)) return v.slice(0, 20).map(cut);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).slice(0, 40).map(([k, x]) => [k, cut(x)]));
    return v;
  };
  try {
    const out = cut(args);
    return JSON.stringify(out).length > 8000 ? { truncated: true } : out;
  } catch { return null; }
}

async function audit(db, row) {
  if (!db) return;
  try {
    await db.insert('mcp_audit_log', row);
  } catch (e) {
    console.warn('[mcp] audit log write failed:', e && e.message);
  }
}

async function callTool(params, ctx) {
  const name = params && params.name;
  const tool = ctx.tools.find(t => t.name === name);
  if (!tool) return { protocolError: { code: -32602, message: `Unknown tool: ${String(name).slice(0, 80)}` } };
  const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {};

  const started = Date.now();
  let result, ok = true, error = null, text;
  try {
    if (!ctx.db) throw new ToolError('Server is missing its Supabase settings');
    const data = await tool.run(args, ctx.db, ctx);
    // A tool can add content blocks (preview images) next to its JSON summary.
    const extra = data && Array.isArray(data.__content) ? data.__content : [];
    text = JSON.stringify(data && data.__content ? data.__summary : data, null, 1);
    if (text.length > MAX_RESULT_CHARS) {
      text = text.slice(0, MAX_RESULT_CHARS) + '\n…(cut: ask for a narrower range or a lower limit)';
    }
    result = { content: [{ type: 'text', text }, ...extra] };
  } catch (e) {
    ok = false;
    error = e instanceof ToolError ? e.message : 'Unexpected error';
    if (!(e instanceof ToolError)) console.error(`[mcp] ${name} failed:`, e);
    result = { content: [{ type: 'text', text: error }], isError: true };
  }

  await audit(ctx.db, {
    actor: 'shane',
    scope: tool.scope || 'read',
    tool: name,
    args: argsForAudit(args),
    ok,
    error: error ? error.slice(0, 500) : null,
    result_bytes: text ? text.length : 0,
    duration_ms: Date.now() - started,
    user_agent: (ctx.userAgent || '').slice(0, 200) || null,
  });
  return { result };
}

// Handle one JSON-RPC message. Returns a response object, or null for a
// notification (no id).
export async function handleMessage(msg, ctx) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(msg && msg.id, -32600, 'Invalid request');
  }
  const isNotification = !('id' in msg) || msg.id === null;
  if (isNotification) return null;
  const { id, method, params } = msg;

  switch (method) {
    case 'initialize': {
      const asked = params && params.protocolVersion;
      return rpcResult(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, { tools: toolList(ctx.tools) });
    case 'tools/call': {
      const out = await callTool(params, ctx);
      return out.protocolError ? rpcError(id, out.protocolError.code, out.protocolError.message) : rpcResult(id, out.result);
    }
    case 'resources/list':
      return rpcResult(id, { resources: [] });
    case 'prompts/list':
      return rpcResult(id, { prompts: [] });
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

// Calls api/render-asset.js on this same deployment with the same key.
function renderer(origin, key) {
  return async body => {
    let r;
    try {
      r = await fetch(`${origin}/api/render-asset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
      });
    } catch {
      throw new ToolError('The renderer could not be reached');
    }
    let out = null;
    try { out = await r.json(); } catch {}
    if (!r.ok) throw new ToolError((out && out.error) || `Renderer failed (HTTP ${r.status})`);
    return out;
  };
}

export default async function handler(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 200, headers: CORS });

  const expected = process.env.MCP_ADMIN_KEY || '';
  if (expected.length < MIN_KEY_LENGTH) {
    // Fail closed: no key (or a weak one) configured means no access at all.
    return json({ error: 'MCP is not configured' }, 503);
  }
  if (!(await keyMatches(bearer(req), expected))) {
    return json({ error: 'Unauthorized' }, 401);
  }

  if (req.method === 'GET' || req.method === 'DELETE') {
    return json({ error: 'This MCP server is stateless: POST JSON-RPC messages only' }, 405, { Allow: 'POST, OPTIONS' });
  }
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, { Allow: 'POST, OPTIONS' });

  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return json(rpcError(null, -32600, 'Request too large'), 413);
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(rpcError(null, -32700, 'Parse error'), 400);
  }

  const env = supabaseEnv();
  const ctx = {
    db: env ? makeDb(env) : null,
    tools: ALL_TOOLS,
    userAgent: req.headers.get('user-agent') || '',
    render: renderer(new URL(req.url).origin, expected),
  };

  if (Array.isArray(body)) {
    if (!body.length) return json(rpcError(null, -32600, 'Empty batch'), 400);
    if (body.length > 20) return json(rpcError(null, -32600, 'Batch too large'), 400);
    const out = (await Promise.all(body.map(m => handleMessage(m, ctx)))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
  }

  const out = await handleMessage(body, ctx);
  return out ? json(out) : new Response(null, { status: 202, headers: CORS });
}
