// Spotd admin MCP (api/mcp.js), phase 1: key auth, the MCP handshake, the 11
// read-only tools and the audit log — run against a mocked Supabase.
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0; const failures = [];
const check = (name, ok) => { if (ok) pass++; else { fail++; failures.push(name); } };

const src = readFileSync('api/mcp.js', 'utf8');
const toolsSrc = readFileSync('api/_lib/mcp-read-tools.js', 'utf8');
const sql = readFileSync('sql/mcp-admin-20261215.sql', 'utf8');
const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));

// ── Static guards ──
check('edge runtime', /^export const config = \{ runtime: 'edge' \};/m.test(src));
check('route wired in vercel.json', vercel.routes.some(r => r.src === '/api/mcp' && r.dest === '/api/mcp.js'));
check('CORS + OPTIONS', /'Access-Control-Allow-Origin': '\*'/.test(src) && /req\.method === 'OPTIONS'/.test(src));
check('no vendor SDK', !/from '@/.test(src) && !/from '@/.test(toolsSrc) && !/supabase-js/.test(toolsSrc));
check('read tools never write', !/method: '(POST|PATCH|PUT|DELETE)'/.test(toolsSrc) && !/db\.insert/.test(toolsSrc));
check('migration adds the audit table with admin-only reads', /create table if not exists public\.mcp_audit_log/.test(sql) && /enable row level security/.test(sql) && /using \(public\.is_giveaway_admin\(\)\)/.test(sql));
check('migration lets only the service role through, keeps the email check', /auth\.role\(\), ''\) = 'service_role'/.test(sql) && /in \('shanerutter@gmail\.com'\)/.test(sql));

// ── Load with a mocked environment ──
const KEY = 'k'.repeat(40);
process.env.MCP_ADMIN_KEY = KEY;
process.env.SUPABASE_URL = 'https://db.test';
process.env.SUPABASE_SERVICE_KEY = 'svc';
const mod = await import('../api/mcp.js');
const { default: handler } = mod;
const { resolveRange, ptMidnight, READ_TOOLS } = await import('../api/_lib/mcp-read-tools.js');

// Mock Supabase. `routes` maps a URL test to a reply.
function mkFetch({ admin = true, auditFails = false, routes = [] } = {}) {
  const calls = [];
  const audits = [];
  const f = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    calls.push({ url: u, method, body: init.body });
    const reply = (body, status = 200, headers = {}) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
    if (u.endsWith('/rest/v1/mcp_audit_log') && method === 'POST') {
      if (auditFails) return reply({ message: 'relation does not exist' }, 404);
      audits.push(JSON.parse(init.body));
      return new Response(null, { status: 201 });
    }
    if (u.endsWith('/rpc/is_giveaway_admin')) return reply(admin);
    if (method === 'HEAD') return new Response(null, { status: 206, headers: { 'Content-Range': '0-0/42' } });
    for (const [test, body] of routes) if (test(u)) return reply(typeof body === 'function' ? body(u, init) : body);
    return reply([]);
  };
  f.calls = calls; f.audits = audits;
  return f;
}

const post = async (msg, { key = KEY, fetchImpl = mkFetch() } = {}) => {
  globalThis.fetch = fetchImpl;
  const r = await handler(new Request('https://www.spotd.biz/api/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: typeof msg === 'string' ? msg : JSON.stringify(msg),
  }));
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
};
const call = (name, args = {}, opts) => post({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } }, opts);
const payload = res => JSON.parse(res.body.result.content[0].text);

// ── Auth ──
check('401 without a key', (await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { key: '' })).status === 401);
check('401 with a wrong key', (await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { key: KEY + 'x' })).status === 401);
process.env.MCP_ADMIN_KEY = 'short';
check('503 (closed) when the configured key is too short', (await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { key: 'short' })).status === 503);
delete process.env.MCP_ADMIN_KEY;
check('503 (closed) when no key is configured', (await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { key: '' })).status === 503);
process.env.MCP_ADMIN_KEY = KEY;
check('OPTIONS preflight answers 200', (await handler(new Request('https://x.test/api/mcp', { method: 'OPTIONS' }))).status === 200);
check('GET answers 405 (no SSE stream)', (await handler(new Request('https://x.test/api/mcp', { headers: { Authorization: `Bearer ${KEY}` } }))).status === 405);

// ── Handshake ──
const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } } });
check('initialize answers', init.status === 200 && init.body.result.serverInfo.name === 'spotd-admin' && init.body.result.protocolVersion === '2025-06-18' && init.body.result.capabilities.tools);
const old = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
check('initialize echoes an older supported version', old.body.result.protocolVersion === '2024-11-05');
const odd = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
check('initialize falls back to the newest version', odd.body.result.protocolVersion === '2025-06-18');
check('notification → 202, no body', (await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status === 202);
check('ping', (await post({ jsonrpc: '2.0', id: 2, method: 'ping' })).body.result !== undefined);
check('parse error → -32700', (await post('{nope')).body.error.code === -32700);
check('unknown method → -32601', (await post({ jsonrpc: '2.0', id: 3, method: 'nope' })).body.error.code === -32601);
const batch = await post([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }]);
check('batch answers requests only', Array.isArray(batch.body) && batch.body.length === 2);

const list = await post({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
const names = list.body.result.tools.map(t => t.name).sort();
const PLAN = ['board_list', 'email_metrics', 'metrics_overview', 'push_history', 'referral_stats', 'review_queue', 'site_traffic', 'social_metrics', 'venue_lookup', 'venue_performance', 'visitor_journeys'];
check('all 11 planned read tools are there', PLAN.every(n => names.includes(n)));
check('read tools are marked read-only', list.body.result.tools.filter(t => PLAN.includes(t.name)).every(t => t.annotations.readOnlyHint === true));
check('no tool is destructive, every tool has a schema', list.body.result.tools.every(t => t.annotations.destructiveHint === false && t.inputSchema.type === 'object'));
check('no send/publish/post tool exposed', !names.some(n => /send|publish|post_|decide|trigger/.test(n)));
check('unknown tool → -32602', (await call('push_send')).body.error.code === -32602);

// ── Dates (Pacific, inclusive end) ──
const r1 = resolveRange({ from: '2026-12-01', to: '2026-12-07' });
check('winter range uses PST', r1.from === '2026-12-01T08:00:00.000Z' && r1.to === '2026-12-08T08:00:00.000Z' && r1.bucket === 'day');
check('summer midnight uses PDT', ptMidnight('2026-07-01').toISOString() === '2026-07-01T07:00:00.000Z');
const r2 = resolveRange({ days: 1 }, 7, new Date('2026-12-15T20:00:00Z'));
check('days=1 → hourly buckets', r2.bucket === 'hour' && r2.from === '2026-12-14T20:00:00.000Z');
let threw = false; try { resolveRange({ from: '2026-12-09', to: '2026-12-01' }); } catch { threw = true; }
check('reversed range refused', threw);

// ── Tools ──
{
  const f = mkFetch({ routes: [
    [u => u.includes('/rpc/ae_kpis'), { total_events: 500, unique_users: 30, sessions: 80 }],
    [u => u.includes('/rpc/ae_timeseries'), [{ bucket: '2026-12-10T00:00:00Z', events: 50, users: 9 }]],
    [u => u.includes('/rpc/ae_top_events'), [{ event_name: 'venue_view', events: 120, users: 20 }]],
  ] });
  const res = await call('metrics_overview', { days: 7 }, { fetchImpl: f });
  const d = payload(res);
  check('metrics_overview returns KPIs, counts and series', !res.body.result.isError && d.app_events.total_events === 500 && d.users.total === 42 && d.check_ins === 42 && d.series.length === 1);
  const a = f.audits[0];
  check('tool call is audited', f.audits.length === 1 && a.tool === 'metrics_overview' && a.ok === true && a.scope === 'read' && a.args.days === 7 && a.result_bytes > 0);
}
{
  const f = mkFetch({ admin: false });
  const res = await call('site_traffic', {}, { fetchImpl: f });
  check('analytics tools explain the missing migration', res.body.result.isError === true && /sql\/mcp-admin-20261215\.sql/.test(res.body.result.content[0].text));
  check('failed calls are audited as failed', f.audits.length === 1 && f.audits[0].ok === false && /mcp-admin/.test(f.audits[0].error));
}
{
  const f = mkFetch({ routes: [
    [u => u.includes('/rpc/ae_traffic_breakdown') , (u, init) => JSON.parse(init.body).p_dim === 'source'
      ? [{ value: 'google', sessions: 40, pageviews: 90 }, { value: 'chatgpt.com', sessions: 3, pageviews: 7 }, { value: 'perplexity.ai', sessions: 1, pageviews: 2 }]
      : [{ value: '/happy-hour/austin', sessions: 5, pageviews: 6 }]],
    [u => u.includes('/rpc/ae_traffic_kpis'), { pageviews: 100 }],
  ] });
  const d = payload(await call('site_traffic', { breakdowns: ['source', 'page'], limit: 2 }, { fetchImpl: f }));
  check('site_traffic picks out AI referrals', d.ai_referrals.sessions === 4 && d.ai_referrals.by_source.length === 2);
  check('site_traffic respects the row limit', d.breakdowns.source.length === 2 && d.breakdowns.page.length === 1 && d.surface === 'site');
  const bad = await call('site_traffic', { surface: 'moon' }, { fetchImpl: mkFetch() });
  check('bad enum is a tool error, not a crash', bad.body.result.isError === true && /surface must be one of/.test(bad.body.result.content[0].text));
}
{
  const f = mkFetch({ routes: [[u => u.includes('/rest/v1/venues?'), [{ id: 'v1', name: 'The Hills Pub' }]]] });
  const d = payload(await call('venue_lookup', { q: 'hills*),pub', city: 'san-diego' }, { fetchImpl: f }));
  const q = f.calls.find(c => c.url.includes('/rest/v1/venues?')).url;
  check('venue_lookup searches by name and city, active only', d.count === 1 && /name=ilike\.\*hills%20pub\*/.test(q) && /city_slug=eq\.san-diego/.test(q) && /active=eq\.true/.test(q));
  check('venue_lookup strips filter syntax from the search', !/\)|%2C|,pub/.test(q.split('name=ilike.')[1].split('&')[0]));
  const none = await call('venue_lookup', {}, { fetchImpl: mkFetch() });
  check('venue_lookup needs something to search by', none.body.result.isError === true);
  const badId = await call('venue_lookup', { id: "1' or 1=1" }, { fetchImpl: mkFetch() });
  check('venue_lookup rejects a bad id', badId.body.result.isError === true);
}
{
  const f = mkFetch({ routes: [
    [u => u.includes('push_campaigns?') && u.includes('status=eq.scheduled'), [{ id: 'c1', status: 'scheduled', result: null }]],
    [u => u.includes('push_campaigns?'), [{ id: 'c1', status: 'scheduled', result: null }, { id: 'c2', status: 'sent', result: { sent: 90, total: 100, errors: [{ token: 'secret-device-token', reason: 'BadDeviceToken' }] } }]],
    [u => u.includes('push_automations?'), [{ id: 'a1', name: 'Inactive 7d' }]],
  ] });
  const d = payload(await call('push_history', {}, { fetchImpl: f }));
  const text = JSON.stringify(d);
  check('push_history dedupes campaigns and counts automation sends', d.campaigns.length === 2 && d.automations[0].sends_in_range === 42);
  check('push_history never returns device tokens', !/secret-device-token/.test(text) && d.campaigns[1].result.errors === 1 && d.campaigns[1].result.sent === 90);
}
{
  const f = mkFetch({ routes: [
    [u => u.includes('venue_claims?'), [{ id: 'cl1', venue_id: '11111111-1111-4111-8111-111111111111', business_name: 'Bar' }]],
    [u => u.includes('/rest/v1/venues?id=in.'), [{ id: '11111111-1111-4111-8111-111111111111', name: 'Bar One' }]],
  ] });
  const d = payload(await call('review_queue', {}, { fetchImpl: f }));
  check('review_queue lists pending items with venue names', d.pending_counts.venue_claims === 42 && d.venue_claims[0].venue.name === 'Bar One');
}
{
  const f = mkFetch({ routes: [[u => u.includes('board_cards?'), [{ id: 1, title: 'Ship MCP', col: 'todo', board: null, due_date: '2020-01-01' }]]] });
  const d = payload(await call('board_list', { board: 'product' }, { fetchImpl: f }));
  const q = f.calls.find(c => c.url.includes('board_cards?')).url;
  check('board_list maps legacy rows to product and flags overdue', d.cards[0].board === 'product' && d.cards[0].overdue === true && /col=neq\.done/.test(q) && /board\.is\.null/.test(q));
}
{
  const f = mkFetch({ auditFails: true, routes: [[u => u.includes('social_daily_metrics'), [
    { day: '2026-12-01', platform: 'instagram', followers: 100, views: 10 },
    { day: '2026-12-02', platform: 'instagram', followers: 112, views: 15 },
  ]]] });
  const res = await call('social_metrics', { platform: 'instagram' }, { fetchImpl: f });
  const d = payload(res);
  check('reads still answer when the audit table is missing', !res.body.result.isError && d.totals.instagram.followers_change === 12 && d.totals.instagram.views === 25);
}
{
  const f = mkFetch({ routes: [[u => u.includes('email_daily_metrics'), [
    { day: '2026-12-01', workflow: 'daily_deals', sends: 200, opens: 50, clicks: 10 },
  ]]] });
  const d = payload(await call('email_metrics', {}, { fetchImpl: f }));
  check('email_metrics computes rates', d.by_workflow.daily_deals.open_rate_pct === 25 && d.by_workflow.daily_deals.click_rate_pct === 5);
}
{
  const f = mkFetch({ routes: [
    [u => u.includes('/rpc/admin_referral_users'), [{ user_id: 'u1', referred_signups: 0 }, { user_id: 'u2', referred_signups: 4 }]],
    [u => u.includes('/rpc/admin_referral_summary'), { codes: 10 }],
  ] });
  const d = payload(await call('referral_stats', {}, { fetchImpl: f }));
  check('referral_stats ranks people who referred someone', d.top_referrers.length === 1 && d.top_referrers[0].user_id === 'u2' && d.summary.codes === 10);
  const bad = await call('referral_stats', { period: 'december' }, { fetchImpl: mkFetch() });
  check('referral_stats checks the period format', bad.body.result.isError === true);
}
{
  const f = mkFetch({ routes: [[u => u.includes('/rpc/ae_recent_journeys'), [
    { session_id: 's1', source: 'chatgpt.com', signed_up: false }, { session_id: 's2', source: 'google', signed_up: true },
  ]]] });
  const d = payload(await call('visitor_journeys', { source: 'chatgpt' }, { fetchImpl: f }));
  check('visitor_journeys filters by source', d.sessions.length === 1 && d.sessions[0].session_id === 's1');
}
check('every tool has a run()', READ_TOOLS.every(t => typeof t.run === 'function'));

console.log(`admin-mcp: ${pass} passed, ${fail} failed`);
if (fail) { console.log('FAILED:\n - ' + failures.join('\n - ')); process.exit(1); }
