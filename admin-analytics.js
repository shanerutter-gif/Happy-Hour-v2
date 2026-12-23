/* admin-analytics.js
 * Injects a "🌐 Traffic Analytics" section into the admin portal — a dedicated,
 * trust-first analytics section over the ae_traffic_* RPCs (no more
 * devtools-console RPCs for headline traffic numbers).
 *
 * Panels (v1, roadmap item 13 — spec: hidden_files/priya-analytics-ui-spec-2026-09-29.md):
 *   E  Data-health banner  — rollup freshness, bot-skew flag, standing caveats.
 *   A  Traffic KPIs        — pageviews / sessions / visitors / signed-in / signups
 *                            / conversion, each with WoW delta vs the prior window.
 *   B  Timeseries          — pageviews + sessions per bucket, with a
 *                            "hide likely-bot days" toggle (day-level heuristic,
 *                            threshold labeled in-UI; v2 gets per-visitor scoring).
 *   C  Breakdowns          — top pages / sources / referrers / device / country /
 *                            platform via ae_traffic_breakdown + dimension select.
 *   D  Signup & activation — signups/day from profiles.created_at and
 *                            check-ins/day from check_ins.created_at (DB ground
 *                            truth, overlaid on the traffic shape) + inline
 *                            attribution summary reusing the Attribution RPCs.
 *   F  Bots vs humans      — three-bucket split (human / allowed crawlers /
 *                            blocked junk + unknown-UA) classified by the EXACT
 *                            edge-gate rules (api/_lib/botgate.js) via the
 *                            ae_bot_* RPCs (sql/analytics-bot-traffic.sql).
 *                            Human-only mode is the DEFAULT for Panel A KPIs;
 *                            one click includes bots. Rows captured before
 *                            user_agent existed are "unknown", never human.
 *
 * Read-only. Reuses the signed-in admin's user JWT + anon key (same pattern as
 * admin-activity.js / admin-attribution.js). Zero new tables, zero new RPCs,
 * zero schema changes. Failed reads render a SUSPECT chip — never zeros.
 *
 * Registered in api/admin-page.js SCRIPT_TAGS. Served from GitHub main at
 * request time, so the section appears as soon as the commit lands.
 */
(function () {
  'use strict';

  const SUPABASE_URL  = 'https://opcskuzbdfrlnyhraysk.supabase.co';
  const SUPABASE_ANON = 'sb_publishable_M97B-GmwsRF6xPVahp_ytw_49nI9igs';
  const LS_KEY        = 'spotd-admin-session';

  // ── auth helpers (verbatim pattern from admin-activity.js) ──
  function session() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch (e) { return {}; }
  }
  function saveSession(patch) {
    localStorage.setItem(LS_KEY, JSON.stringify({ ...session(), ...patch }));
  }
  function hdrs() {
    const s = session();
    return {
      'Content-Type':  'application/json',
      'apikey':        SUPABASE_ANON,
      'Authorization': 'Bearer ' + (s.token || SUPABASE_ANON),
    };
  }
  let _refreshInFlight = null;
  async function tryRefreshSession() {
    if (_refreshInFlight) return _refreshInFlight;
    const s = session();
    if (!s.refresh_token) return false;
    _refreshInFlight = (async () => {
      try {
        const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
          method:  'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON },
          body:    JSON.stringify({ refresh_token: s.refresh_token }),
        });
        const data = await r.json();
        if (!r.ok || !data.access_token) {
          saveSession({ token: null, refresh_token: null, expires_at: null });
          return false;
        }
        saveSession({
          token:         data.access_token,
          refresh_token: data.refresh_token || s.refresh_token,
          expires_at:    data.expires_at    || null,
          user:          data.user || s.user,
        });
        return true;
      } catch (e) { return false; }
      finally { _refreshInFlight = null; }
    })();
    return _refreshInFlight;
  }
  function isJwtExpiredError(payload) {
    if (!payload) return false;
    const msg = (payload.message || payload.error || payload.code || '').toString().toLowerCase();
    return msg.includes('jwt expired') || msg.includes('jwt_expired') || payload.code === 'PGRST301';
  }
  async function rpc(name, body) {
    const send = () => fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
      method: 'POST', headers: hdrs(), body: JSON.stringify(body || {}),
    });
    let r = await send();
    let text = await r.text();
    let data; try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
    if ((r.status === 401 || r.status === 403) && isJwtExpiredError(data)) {
      if (await tryRefreshSession()) {
        r = await send();
        text = await r.text();
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
      } else {
        throw new Error('Session expired — please refresh the page and sign in again.');
      }
    }
    if (!r.ok) throw new Error((data && (data.message || data.error)) || `HTTP ${r.status}`);
    return data;
  }
  // Read-only PostgREST GET for table reads (profiles, check_ins, analytics_daily,
  // analytics_events). Same admin-JWT auth; one refresh retry on JWT expiry.
  async function pg(path, extraHeaders) {
    const send = () => fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      headers: { ...hdrs(), ...(extraHeaders || {}) },
    });
    let r = await send();
    if ((r.status === 401 || r.status === 403)) {
      let data; try { data = await r.clone().json(); } catch (e) { data = null; }
      if (isJwtExpiredError(data) && await tryRefreshSession()) r = await send();
    }
    if (!r.ok) {
      let msg = `HTTP ${r.status}`;
      try { const d = await r.json(); msg = d.message || d.error || msg; } catch (e) {}
      throw new Error(msg);
    }
    return r;
  }

  // ── utils ──────────────────────────────────────────
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmtNum(n) { return (n == null ? 0 : Number(n)).toLocaleString('en-US'); }
  function relTime(iso) {
    if (!iso) return '—';
    const diff = Date.now() - new Date(iso).getTime();
    if (diff < 0) return 'just now';
    const m = Math.floor(diff / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + 'm ago';
    const h = Math.floor(m / 60);
    if (h < 24) return h + 'h ago';
    const d = Math.floor(h / 24);
    return d + 'd ago';
  }
  function fmtBucket(iso, bucket) {
    const d = new Date(iso);
    if (bucket === 'hour') return d.toLocaleTimeString('en-US', { hour: 'numeric' });
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  function deltaHTML(cur, prev) {
    if (prev == null || +prev === 0) return '<span style="color:var(--muted)">—</span>';
    const pct = ((+cur - +prev) / +prev) * 100;
    if (Math.abs(pct) < 0.05) return '<span style="color:var(--muted)">±0%</span>';
    const up = pct > 0;
    return `<span style="color:${up ? '#22C55E' : 'var(--coral)'};font-weight:700">${up ? '▲' : '▼'} ${Math.abs(pct).toFixed(1)}%</span>`;
  }
  // Duplicated from admin-attribution.js: the IIFE scopes its map, so the
  // strip re-declares it rather than reaching across. One static map, no logic.
  const SOURCE_LABELS = {
    instagram: '📸 Instagram', tiktok: '🎵 TikTok', twitter: '𝕏 X / Twitter',
    facebook: '📘 Facebook', google: '🔎 Google search', email: '📧 Email / Newsletter',
    reddit: '👽 Reddit', podcast: '🎙️ Podcast', press: '📰 Press / blog',
    event: '🎟️ In-person event', app_store: '📱 App Store', friend: '🫶 A cool friend',
    other: '✨ Somewhere else',
  };
  const sourceLabel = (s) => SOURCE_LABELS[s] || esc(s || 'unknown');

  // ── state ──────────────────────────────────────────
  const state = {
    preset: '7d', customFrom: '', customTo: '', surface: 'site',
    tdSel: 'sources', team: 'exclude', hideBots: false,
    includeBots: false, // Panel F — human-only is the default for growth KPIs
  };
  // Per-panel health: { status: 'fresh'|'stale'|'suspect'|'loading', at: iso, note }
  const health = {
    rollup: { status: 'loading', at: null, note: '' },
    bot:    { status: 'loading', at: null, note: '' },
    kpis:   { status: 'loading', at: null, note: '' },
    series: { status: 'loading', at: null, note: '' },
    break:  { status: 'loading', at: null, note: '' },
    funnel: { status: 'loading', at: null, note: '' },
    attr:   { status: 'loading', at: null, note: '' },
    botf:   { status: 'loading', at: null, note: '' },
  };
  const data = {
    kpis: {}, kpisPrev: {}, series: [], breakdown: [],
    funnel: [],            // [{bucket, signups, checkins}]
    botKpis: null,         // Panel F — ae_bot_kpis json (null until loaded)
    botSeries: [],         // Panel F — [{bucket, human, bots, blocked, unknown}]
    botByName: [], botByPattern: [], botByGeo: [],
    botDays: 0,           // count of likely-bot days in the window
    attrCoverage: null, attrTop: [],
    parity: [],           // [{panel, rpc, params}] — reviewer parity gate
  };
  const BOT_PV_PER_VISITOR = 25; // day-level bot heuristic threshold (labeled in-UI)

  function rangeBounds() {
    const now = new Date();
    let from, to = new Date(now.getTime() + 60000);
    if (state.preset === 'today')      { from = new Date(now); from.setHours(0, 0, 0, 0); }
    else if (state.preset === '7d')    { from = new Date(now.getTime() - 7 * 864e5); }
    else if (state.preset === '30d')   { from = new Date(now.getTime() - 30 * 864e5); }
    else if (state.preset === '90d')   { from = new Date(now.getTime() - 90 * 864e5); }
    else { // custom
      from = state.customFrom ? new Date(state.customFrom + 'T00:00:00') : new Date(now.getTime() - 7 * 864e5);
      to   = state.customTo   ? new Date(state.customTo   + 'T23:59:59') : to;
    }
    const spanDays = (to - from) / 864e5;
    return { from: from.toISOString(), to: to.toISOString(), bucket: spanDays <= 2 ? 'hour' : 'day' };
  }

  function mark(key, status, note) {
    health[key] = { status, at: new Date().toISOString(), note: note || '' };
  }

  function chip(key, label) {
    const h = health[key] || { status: 'loading' };
    const map = {
      loading: ['#9CA3AF', '⏳'],
      fresh:   ['#22C55E', '●'],
      stale:   ['#F59E0B', '●'],
      suspect: ['#EF4444', '●'],
    };
    const [color, dot] = map[h.status] || map.loading;
    const words = { loading: 'LOADING', fresh: 'FRESH', stale: 'STALE', suspect: 'SUSPECT' };
    const title = `Last refreshed: ${h.at ? relTime(h.at) : '—'}${h.note ? ' — ' + h.note : ''}`;
    return `<span title="${esc(title)}" style="display:inline-flex;align-items:center;gap:5px;font-size:10px;font-weight:800;letter-spacing:.6px;color:${color};background:rgba(0,0,0,.04);border:1px solid var(--border);border-radius:999px;padding:3px 10px;white-space:nowrap">${dot} ${words[h.status] || h.status}${label ? ' · ' + esc(label) : ''}</span>`;
  }

  // ── data loads ─────────────────────────────────────
  async function loadAll() {
    setLoading();
    await Promise.allSettled([
      loadHealth(),
      loadKpis(),
      loadBot(),
      loadSeries(),
      loadPages(),
      loadBreakdown(),
      loadFunnel(),
      loadAttribution(),
    ]);
    render();
  }

  // Panel E — data health. Rollup freshness + today's bot-skew.
  async function loadHealth() {
    try {
      const r = await pg('analytics_daily?select=day,updated_at&order=day.desc&limit=1');
      const rows = await r.json();
      const latest = rows && rows[0];
      if (!latest) {
        mark('rollup', 'suspect', 'analytics_daily is empty — rollup may not have run yet');
      } else {
        const ageH = (Date.now() - new Date(latest.updated_at).getTime()) / 36e5;
        mark('rollup', ageH > 30 ? 'stale' : 'fresh', `rolled through ${latest.day}, updated ${relTime(latest.updated_at)}`);
      }
    } catch (e) { mark('rollup', 'suspect', 'read failed: ' + e.message); }

    try {
      // Today's pageviews, one row per view — count exact so we know if we hit the cap.
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const r = await pg(
        `analytics_events?select=visitor_id&event_name=eq.page_view&created_at=gte.${today.toISOString()}&limit=5000`,
        { 'Prefer': 'count=exact' }
      );
      const rows = await r.json();
      const totalHdr = r.headers.get('content-range');
      const total = totalHdr && totalHdr.split('/')[1] ? +totalHdr.split('/')[1] : rows.length;
      if (rows.length === 0) { mark('bot', 'fresh', 'no pageviews today yet'); return; }
      const byVisitor = {};
      rows.forEach(x => { const v = x.visitor_id || '(unknown)'; byVisitor[v] = (byVisitor[v] || 0) + 1; });
      const top = Math.max(...Object.values(byVisitor));
      const share = total > 0 ? (top / total) * 100 : 0;
      const sampled = total > rows.length;
      const note = `top visitor: ${fmtNum(top)} of ${fmtNum(total)} views (${share.toFixed(0)}%)${sampled ? ' — sampled from 5,000' : ''}`;
      mark('bot', share > 50 ? 'suspect' : 'fresh', note);
    } catch (e) { mark('bot', 'suspect', 'bot-skew check failed: ' + e.message); }
  }

  // Panel A — KPIs + prior-window KPIs for WoW deltas.
  async function loadKpis() {
    const { from, to } = rangeBounds();
    const span = new Date(to) - new Date(from);
    const pTo = new Date(from).toISOString();
    const pFrom = new Date(new Date(from) - span).toISOString();
    try {
      const params = { p_from: from, p_to: to, p_surface: state.surface };
      const [k, kp, su, sup] = await Promise.all([
        rpc('ae_traffic_kpis', params),
        rpc('ae_traffic_kpis', { p_from: pFrom, p_to: pTo, p_surface: state.surface }),
        countSignups(from, to).catch(() => null),
        countSignups(pFrom, pTo).catch(() => null),
      ]);
      data.kpis = (k && typeof k === 'object') ? k : {};
      data.kpisPrev = (kp && typeof kp === 'object') ? kp : {};
      // Signups = new accounts (profiles.created_at in the window), the same
      // source as Panel D. ae_traffic_kpis.signups counts visitors who fired a
      // signup EVENT on the selected surface, which reads 0 on "Website"
      // because signups happen in the app shell (Item 14, step 2).
      data.kpis.signups = su;
      data.kpisPrev.signups = sup;
      data.parity.push({ panel: 'A (KPIs)', rpc: 'ae_traffic_kpis', params });
      mark('kpis', 'fresh', '');
    } catch (e) { mark('kpis', 'suspect', e.message); }
  }

  // Exact count of new accounts (profiles) created in [from, to). Same rows as
  // Panel D's signup line, counted server-side so it isn't capped.
  async function countSignups(from, to) {
    const r = await pg(
      `profiles?select=id&created_at=gte.${encodeURIComponent(from)}&created_at=lt.${encodeURIComponent(to)}`,
      { 'Prefer': 'count=exact', 'Range-Unit': 'items', 'Range': '0-0' }
    );
    const cr = r.headers.get('content-range') || '';
    const n = +(cr.split('/')[1] || NaN);
    if (!Number.isFinite(n)) throw new Error('signup count unavailable');
    return n;
  }

  // Panel F — bot-vs-human split via the ae_bot_* RPCs (gate-mirrored rules).
  // If sql/analytics-bot-traffic.sql hasn't been applied yet the RPCs 404 and
  // the panel renders SUSPECT — Panel A then falls back to raw KPIs.
  async function loadBot() {
    const { from, to, bucket } = rangeBounds();
    const params = { p_from: from, p_to: to, p_surface: state.surface };
    try {
      const [k, ts, bn, bp, bg] = await Promise.all([
        rpc('ae_bot_kpis', params),
        rpc('ae_bot_timeseries', { ...params, p_bucket: bucket }),
        rpc('ae_bot_breakdown', { p_dim: 'bot_name', ...params, p_limit: 10 }),
        rpc('ae_bot_breakdown', { p_dim: 'blocked_pattern', ...params, p_limit: 10 }),
        rpc('ae_bot_breakdown', { p_dim: 'country', ...params, p_limit: 10 }),
      ]);
      data.botKpis = (k && typeof k === 'object') ? k : null;
      data.botSeries = Array.isArray(ts) ? ts : [];
      data.botByName = Array.isArray(bn) ? bn : [];
      data.botByPattern = Array.isArray(bp) ? bp : [];
      data.botByGeo = Array.isArray(bg) ? bg : [];
      data.parity.push({ panel: 'F (bots)', rpc: 'ae_bot_kpis', params });
      mark('botf', data.botKpis ? 'fresh' : 'stale', data.botKpis ? '' : 'no bot data in range');
    } catch (e) {
      data.botKpis = null;
      mark('botf', 'suspect', e.message);
    }
  }

  // Panel B — timeseries; flags likely-bot days (pageviews/visitor ratio).
  async function loadSeries() {
    const { from, to, bucket } = rangeBounds();
    state.bucket = bucket;
    try {
      const params = { p_from: from, p_to: to, p_bucket: bucket, p_surface: state.surface };
      const ts = await rpc('ae_traffic_timeseries', params);
      data.series = Array.isArray(ts) ? ts : [];
      data.botDays = data.series.filter(r => (+r.visitors || 0) > 0 && (+r.pageviews / +r.visitors) > BOT_PV_PER_VISITOR).length;
      data.parity.push({ panel: 'B (timeseries)', rpc: 'ae_traffic_timeseries', params });
      mark('series', data.series.length ? 'fresh' : 'stale', data.series.length ? `${data.series.length} buckets` : 'no rows in range');
    } catch (e) { mark('series', 'suspect', e.message); }
  }

  // Panel C (top pages) — same RPC, p_dim:'page'.
  async function loadPages() {
    const { from, to } = rangeBounds();
    try {
      const rows = await rpc('ae_traffic_breakdown', { p_dim: 'page', p_from: from, p_to: to, p_limit: 20, p_surface: state.surface });
      data.pages = Array.isArray(rows) ? rows : [];
    } catch (e) { data.pages = []; }
    renderPages();
  }

  // Panel C — switchable dimension breakdown.
  async function loadBreakdown() {
    const { from, to } = rangeBounds();
    try {
      // 'sources' = session-level landing source with (direct) split and the
      // AI / team buckets (ae_traffic_sources, Item 14 step 4).
      const isSrc = state.tdSel === 'sources';
      const params = isSrc
        // High limit on purpose: a cut-off tail made these rows add up to fewer
        // sessions than the Sessions card.
        ? { p_from: from, p_to: to, p_surface: state.surface, p_team: state.team, p_limit: 1000 }
        : { p_dim: state.tdSel, p_from: from, p_to: to, p_limit: 15, p_surface: state.surface };
      const rows = await rpc(isSrc ? 'ae_traffic_sources' : 'ae_traffic_breakdown', params);
      data.breakdown = Array.isArray(rows) ? rows : [];
      data.parity.push({ panel: 'C (breakdown)', rpc: 'ae_traffic_breakdown', params });
      mark('break', data.breakdown.length ? 'fresh' : 'stale', data.breakdown.length ? `${data.breakdown.length} rows` : 'no rows in range');
    } catch (e) { mark('break', 'suspect', e.message); }
  }

  // Panel D — DB ground truth: signups/day (profiles) + check-ins/day (check_ins).
  async function loadFunnel() {
    const { from, to, bucket } = rangeBounds();
    try {
      const q = `created_at=gte.${encodeURIComponent(from)}&created_at=lt.${encodeURIComponent(to)}&order=created_at.asc&limit=2000`;
      const [pr, cr] = await Promise.all([
        pg(`profiles?select=created_at&${q}`),
        pg(`check_ins?select=created_at&${q}`),
      ]);
      const [prows, crows] = [await pr.json(), await cr.json()];
      const key = bucket === 'hour'
        ? d => new Date(d).toISOString().slice(0, 13) + ':00'
        : d => new Date(d).toISOString().slice(0, 10);
      const map = {};
      (Array.isArray(prows) ? prows : []).forEach(x => { const k = key(x.created_at); (map[k] = map[k] || { signups: 0, checkins: 0 }).signups++; });
      (Array.isArray(crows) ? crows : []).forEach(x => { const k = key(x.created_at); (map[k] = map[k] || { signups: 0, checkins: 0 }).checkins++; });
      data.funnel = Object.keys(map).sort().map(k => ({ bucket: bucket === 'hour' ? k + ':00Z' : k + 'T00:00:00Z', signups: map[k].signups, checkins: map[k].checkins }));
      mark('funnel', 'fresh', `${fmtNum((prows || []).length)} signups · ${fmtNum((crows || []).length)} check-ins in window`);
    } catch (e) { mark('funnel', 'suspect', e.message); }
  }

  // Panel D (inline) — attribution summary, reusing the Attribution RPCs.
  async function loadAttribution() {
    // Same [from, to) window for the total and the sources. A rounded p_days
    // ("today" became a rolling 24h) made the two halves count different people.
    const { from, to } = rangeBounds();
    try {
      const [cov, bd] = await Promise.all([
        rpc('admin_attribution_coverage', { p_since: from, p_until: to }),
        rpc('admin_attribution_breakdown', { p_since: from, p_until: to }),
      ]);
      data.attrCoverage = (Array.isArray(cov) && cov[0]) || null;
      data.attrTop = (Array.isArray(bd) ? bd : []).sort((a, b) => (+b.signups || 0) - (+a.signups || 0)).slice(0, 3);
      mark('attr', 'fresh', '');
    } catch (e) { mark('attr', 'suspect', e.message); }
  }

  // ── rendering ──────────────────────────────────────
  function setLoading() {
    const wrap = document.getElementById('analytics-content');
    if (wrap) wrap.innerHTML = '<div style="padding:48px;text-align:center;color:var(--muted)">Loading analytics…</div>';
  }

  function kpiCard(label, value, sub) {
    return `<div class="kpi-card" style="cursor:default;min-width:130px">
      <div class="kpi-label">${esc(label)}</div>
      <div class="kpi-value">${esc(value)}</div>
      ${sub ? `<div class="kpi-sub">${sub}</div>` : ''}
    </div>`;
  }

  // Two-series SVG chart (main = solid coral, secondary = dashed blue).
  // rows: [{bucket, main, sub}] — already normalized by the caller.
  function chartSVG(rows, bucket, mainLabel, subLabel) {
    if (!rows.length) {
      return '<div style="padding:48px;text-align:center;color:var(--muted)">No data in this range yet.</div>';
    }
    const W = 1000, H = 260, padL = 46, padR = 16, padT = 14, padB = 26;
    const innerW = W - padL - padR, innerH = H - padT - padB;
    const maxV = Math.max(1, ...rows.map(r => Math.max(+r.main || 0, +r.sub || 0)));
    const n = rows.length;
    const x = i => padL + (n === 1 ? innerW / 2 : (i / (n - 1)) * innerW);
    const y = v => padT + innerH - (v / maxV) * innerH;
    const pts = k => rows.map((r, i) => `${x(i).toFixed(1)},${y(+r[k] || 0).toFixed(1)}`).join(' ');
    const area = `${padL},${padT + innerH} ${pts('main')} ${x(n - 1).toFixed(1)},${padT + innerH}`;
    const grid = [0, 0.25, 0.5, 0.75, 1].map(f => {
      const yy = (padT + innerH - f * innerH).toFixed(1);
      return `<line x1="${padL}" y1="${yy}" x2="${W - padR}" y2="${yy}" stroke="var(--border)" stroke-width="1" vector-effect="non-scaling-stroke"/>`
           + `<text x="${padL - 8}" y="${(+yy + 4)}" text-anchor="end" font-size="11" fill="var(--muted)" font-family="DM Mono,monospace">${fmtNum(Math.round(maxV * f))}</text>`;
    }).join('');
    const step = Math.max(1, Math.ceil(n / 7));
    let xlabels = '';
    for (let i = 0; i < n; i += step) {
      xlabels += `<text x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="var(--muted)" font-family="DM Mono,monospace">${esc(fmtBucket(rows[i].bucket, bucket))}</text>`;
    }
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" height="260" preserveAspectRatio="none" style="display:block">
      <defs><linearGradient id="anaArea" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#FF6B4A" stop-opacity="0.30"/>
        <stop offset="100%" stop-color="#FF6B4A" stop-opacity="0"/>
      </linearGradient></defs>
      ${grid}
      <polygon points="${area}" fill="url(#anaArea)"/>
      <polyline points="${pts('sub')}" fill="none" stroke="#3B82F6" stroke-width="1.5" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"/>
      <polyline points="${pts('main')}" fill="none" stroke="#FF6B4A" stroke-width="2.25" vector-effect="non-scaling-stroke"/>
      ${xlabels}
    </svg>`;
  }

  // Panel F — stacked area chart: human (coral) + allowed bots (blue) +
  // blocked junk (red) + unknown UA (gray), with a vertical marker at the
  // Oct 9, 2026 edge bot-gate deployment when it falls inside the window.
  const GATE_DATE = Date.UTC(2026, 9, 9); // 2026-10-09
  function stackedSVG(rows, bucket) {
    if (!rows.length) {
      return '<div style="padding:48px;text-align:center;color:var(--muted)">No data in this range yet.</div>';
    }
    const W = 1000, H = 260, padL = 46, padR = 16, padT = 14, padB = 26;
    const innerW = W - padL - padR, innerH = H - padT - padB;
    const layers = [
      ['human',   '#FF6B4A'],
      ['bots',    '#3B82F6'],
      ['blocked', '#EF4444'],
      ['unknown', '#9CA3AF'],
    ];
    const totals = rows.map(r => layers.reduce((s, [k]) => s + (+r[k] || 0), 0));
    const maxV = Math.max(1, ...totals);
    const n = rows.length;
    const x = i => padL + (n === 1 ? innerW / 2 : (i / (n - 1)) * innerW);
    const y = v => padT + innerH - (v / maxV) * innerH;
    // Cumulative stacks, drawn top layer first so lower layers paint over.
    const cum = rows.map(r => {
      let acc = 0;
      return layers.map(([k]) => { acc += (+r[k] || 0); return acc; });
    });
    let polys = '';
    for (let li = layers.length - 1; li >= 0; li--) {
      const top = rows.map((r, i) => `${x(i).toFixed(1)},${y(cum[i][li]).toFixed(1)}`);
      const bot = rows.map((r, i) => `${x(i).toFixed(1)},${y(li === 0 ? 0 : cum[i][li - 1]).toFixed(1)}`).reverse();
      polys += `<polygon points="${top.join(' ')} ${bot.join(' ')}" fill="${layers[li][1]}" fill-opacity="${li === 3 ? 0.45 : 0.75}"/>`;
    }
    const grid = [0, 0.25, 0.5, 0.75, 1].map(f => {
      const yy = (padT + innerH - f * innerH).toFixed(1);
      return `<line x1="${padL}" y1="${yy}" x2="${W - padR}" y2="${yy}" stroke="var(--border)" stroke-width="1" vector-effect="non-scaling-stroke"/>`
           + `<text x="${padL - 8}" y="${(+yy + 4)}" text-anchor="end" font-size="11" fill="var(--muted)" font-family="DM Mono,monospace">${fmtNum(Math.round(maxV * f))}</text>`;
    }).join('');
    const step = Math.max(1, Math.ceil(n / 7));
    let xlabels = '';
    for (let i = 0; i < n; i += step) {
      xlabels += `<text x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="var(--muted)" font-family="DM Mono,monospace">${esc(fmtBucket(rows[i].bucket, bucket))}</text>`;
    }
    let marker = '';
    if (bucket !== 'hour') {
      const gi = rows.findIndex(r => new Date(r.bucket).getTime() >= GATE_DATE);
      if (gi > 0) {
        const mx = x(gi).toFixed(1);
        marker = `<line x1="${mx}" y1="${padT}" x2="${mx}" y2="${padT + innerH}" stroke="#111827" stroke-width="1.5" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>`
               + `<text x="${(+mx) + 5}" y="${padT + 12}" font-size="11" font-weight="700" fill="var(--text)" font-family="DM Mono,monospace">⚑ Bot gate deployed · Oct 9</text>`;
      }
    }
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" height="260" preserveAspectRatio="none" style="display:block">
      ${grid}${polys}${marker}${xlabels}
    </svg>`;
  }

  function controlsBarHTML() {
    const presets = [['today', 'Today'], ['7d', '7 days'], ['30d', '30 days'], ['90d', '90 days']];
    const surfaces = [['site', 'Website'], ['app', 'App'], ['all', 'All']];
    return `
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:16px">
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          ${presets.map(([id, lbl]) => `
            <button class="ana-preset" data-preset="${id}"
              style="padding:7px 14px;border-radius:999px;border:1px solid var(--border);font-weight:600;font-size:13px;cursor:pointer;background:${state.preset === id ? 'var(--coral)' : 'var(--card)'};color:${state.preset === id ? '#fff' : 'var(--text)'}">${lbl}</button>`).join('')}
        </div>
        <div style="display:inline-flex;background:var(--bg2);border-radius:999px;padding:3px;gap:2px">
          ${surfaces.map(([id, lbl]) => `
            <button class="ana-surface" data-surface="${id}"
              style="padding:6px 14px;border-radius:999px;border:none;font-weight:600;font-size:13px;cursor:pointer;background:${state.surface === id ? 'var(--coral)' : 'transparent'};color:${state.surface === id ? '#fff' : 'var(--text)'}">${lbl}</button>`).join('')}
        </div>
        <div style="display:flex;gap:6px;align-items:center;margin-left:auto;flex-wrap:wrap">
          <input type="date" id="ana-from" value="${esc(state.customFrom)}" style="padding:6px 8px;border-radius:8px;border:1px solid var(--border);background:var(--card);color:var(--text);font-size:13px">
          <span style="color:var(--muted);font-size:13px">→</span>
          <input type="date" id="ana-to" value="${esc(state.customTo)}" style="padding:6px 8px;border-radius:8px;border:1px solid var(--border);background:var(--card);color:var(--text);font-size:13px">
          <button id="ana-refresh" style="padding:7px 14px;border-radius:999px;border:1px solid var(--border);background:var(--card);color:var(--text);font-weight:600;font-size:13px;cursor:pointer">↻ Refresh</button>
        </div>
      </div>
      <div style="font-size:12px;color:var(--muted);margin:-8px 0 16px">${state.surface === 'site' ? 'Website pages only (the app shell is excluded)' : state.surface === 'app' ? 'The web + iOS app only' : 'Website + app combined'}</div>`;
  }

  function barList(rows, valueKey, countKey, subKey, aiBadge) {
    const max = rows.reduce((m, r) => Math.max(m, +r[countKey] || 0), 0);
    return rows.length === 0
      ? `<div style="padding:18px;text-align:center;color:var(--muted)">No data for this dimension yet.</div>`
      : rows.map(r => {
          const w = max > 0 ? Math.round((+r[countKey] / max) * 100) : 0;
          const sub = subKey && r[subKey] != null ? ` <span style="color:var(--muted)">· ${fmtNum(r[subKey])}s</span>` : '';
          return `<div style="padding:7px 0">
            <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:3px;gap:10px">
              <span style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${aiBadge && /chatgpt|perplexity|claude|openai|gemini|copilot/i.test(r[valueKey] || '') ? '🤖 ' : ''}${esc(r[valueKey])}</span>
              <span style="font-family:'DM Mono',monospace;color:var(--text)"><strong>${fmtNum(r[countKey])}</strong>${sub}</span>
            </div>
            <div style="background:var(--bg2);border-radius:5px;height:8px;overflow:hidden"><div style="background:linear-gradient(90deg,#3B82F6,#60A5FA);height:100%;width:${w}%;border-radius:5px"></div></div>
          </div>`;
        }).join('');
  }

  function render() {
    const wrap = document.getElementById('analytics-content');
    if (!wrap) return;
    const k = data.kpis || {};
    const kp = data.kpisPrev || {};
    const pageviews = +k.pageviews || 0;
    const visitors = +k.visitors || 0;
    const signups = k.signups == null ? null : (+k.signups || 0); // null = count failed

    // Panel F drives Panel A: human-only is the default for growth KPIs.
    // Falls back to raw ae_traffic_kpis numbers if the bot RPCs failed.
    const bk = data.botKpis;
    const humanOnly = !state.includeBots && !!bk && health.botf.status !== 'suspect';
    const dispPv       = humanOnly ? (+bk.human_pageviews || 0) : pageviews;
    const dispSessions = humanOnly ? (+bk.human_sessions || 0) : (+k.sessions || 0);
    const dispVisitors = humanOnly ? (+bk.human_visitors || 0) : visitors;
    const conv = signups == null ? '—' : dispVisitors ? ((signups / dispVisitors) * 100).toFixed(1) + '%' : '0%';
    const botsToggle = `<button class="ana-bots-toggle" style="padding:6px 12px;border-radius:999px;border:1px solid var(--border);font-weight:700;font-size:12px;cursor:pointer;background:${state.includeBots ? 'var(--card)' : 'var(--coral)'};color:${state.includeBots ? 'var(--text)' : '#fff'}">${state.includeBots ? '🤖 Bots included' : '🧑 Human-only'}</button>`;
    const geoRows = (data.botByGeo || []).map(r => ({
      ...r,
      value: ['CN', 'HK', 'SG'].includes(r.value) ? r.value + ' ⚠️ crawl-wave geo' : r.value,
    }));

    // Panel B rows: flag likely-bot days, optionally hide them.
    const flagged = new Set();
    const seriesRows = (data.series || []).map((r, i) => {
      const isBot = (+r.visitors || 0) > 0 && (+r.pageviews / +r.visitors) > BOT_PV_PER_VISITOR;
      if (isBot) flagged.add(i);
      return { bucket: r.bucket, main: +r.pageviews || 0, sub: +r.sessions || 0 };
    });
    const shownRows = state.hideBots ? seriesRows.filter((_, i) => !flagged.has(i)) : seriesRows;

    const funnelRows = (data.funnel || []).map(r => ({ bucket: r.bucket, main: r.signups, sub: r.checkins }));

    const cov = data.attrCoverage || {};
    const hBot = health.bot;

    wrap.innerHTML = `
      ${controlsBarHTML()}

      <!-- Panel E — Data-health banner -->
      <div style="background:var(--card);border:1px solid var(--border);border-radius:12px;margin-bottom:18px;overflow:hidden">
        <div style="padding:12px 16px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
          <div style="font-family:'Cabinet Grotesk',sans-serif;font-size:15px;font-weight:700">Data health</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            ${chip('rollup', 'rollup')}
            ${chip('bot', 'bot-skew')}
          </div>
        </div>
        <div style="padding:12px 16px;font-size:13px;color:var(--muted);display:flex;flex-direction:column;gap:6px">
          <div>🕒 <strong style="color:var(--text)">analytics_daily</strong> rollup ${health.rollup.note ? esc(health.rollup.note) : '— checking…'}</div>
          <div>🤖 Bot-skew: ${hBot.note ? esc(hBot.note) : '— checking…'} ${health.bot.status === 'suspect' ? '— traffic today is bot-dominated, treat KPIs with caution.' : ''}</div>
          <div>🧑‍💻 Founder traffic is excluded at ingest (spotd staff + shanerutter@gmail.com), so these numbers are public traffic only.</div>
          <div>📸 Check-in counts below exclude photo check-ins.</div>
          <div>✅ Venue counts reconciled 2026-10-19 (AP1): Dashboard, All Venues and City Breakdown all read the same DB active=true count — the old dashboard figure was the 1,000-row response cap, not a venue count.</div>
        </div>
      </div>

      <!-- Panel A — Traffic KPIs -->
      <div style="background:var(--card);border:1px solid var(--border);border-radius:12px;margin-bottom:18px;overflow:hidden">
        <div style="padding:14px 16px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
          <div style="font-family:'Cabinet Grotesk',sans-serif;font-size:16px;font-weight:700">Traffic KPIs</div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${botsToggle}${chip('kpis')}<span style="font-size:11px;color:var(--muted)">vs prior ${esc(state.preset === 'custom' ? 'window' : state.preset)}</span></div>
        </div>
        ${humanOnly ? `<div style="padding:10px 16px 0;font-size:12px;color:var(--muted)">🧑 Human-only mode (default): pageviews / sessions / visitors count only traffic the edge-gate rules classify as human. Unknown-UA rows are excluded, not assumed human. Signups + conversion are DB truth. Click "Human-only" above to include bots.</div>` : ''}
        ${health.kpis.status === 'suspect'
          ? `<div style="padding:24px;text-align:center;color:var(--coral)">Couldn't load KPIs: ${esc(health.kpis.note)}<br><span style="color:var(--muted);font-size:12px">Showing nothing rather than zeros.</span></div>`
          : `<div class="kpi-row" style="display:flex;gap:12px;flex-wrap:wrap;padding:16px">
              ${kpiCard('Pageviews', fmtNum(dispPv), humanOnly ? '<span style="color:var(--muted)">human-only</span>' : deltaHTML(pageviews, kp.pageviews))}
              ${kpiCard('Sessions', fmtNum(dispSessions), humanOnly ? '<span style="color:var(--muted)">human-only</span>' : deltaHTML(k.sessions, kp.sessions))}
              ${kpiCard('Visitors', fmtNum(dispVisitors), humanOnly ? '<span style="color:var(--muted)">human-only</span>' : deltaHTML(visitors, kp.visitors))}
              ${kpiCard('Signed-in', fmtNum(k.signed_in_users), deltaHTML(k.signed_in_users, kp.signed_in_users))}
              ${kpiCard('Signups', signups == null ? '—' : fmtNum(signups), signups == null ? 'count unavailable' : deltaHTML(signups, kp.signups) + '<div>new accounts · all surfaces</div>')}
              ${kpiCard('Conversion', conv, 'signups / visitors')}
            </div>
            ${k.team_sessions == null ? '' : `<div style="padding:0 16px 12px;font-size:12px;color:var(--muted)">🧪 ${fmtNum(k.team_sessions)} team / QA session${+k.team_sessions === 1 ? '' : 's'} (${fmtNum(k.team_pageviews)} pageviews) excluded from these numbers.</div>`}
            <div style="padding:0 16px 14px;font-size:12px;color:var(--muted)">${TRAFFIC_DEFS}</div>`}
      </div>

      <!-- Panel F — Bots vs humans -->
      <div style="background:var(--card);border:1px solid var(--border);border-radius:12px;margin-bottom:18px;overflow:hidden">
        <div style="padding:14px 16px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
          <div>
            <div style="font-family:'Cabinet Grotesk',sans-serif;font-size:16px;font-weight:700">🤖 Bots vs humans</div>
            <div style="font-size:12px;color:var(--muted);margin-top:2px">Classified by the exact edge bot-gate rules — so "what share of traffic was bots?" answers itself</div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${botsToggle}${chip('botf')}</div>
        </div>
        ${health.botf.status === 'suspect'
          ? `<div style="padding:24px;text-align:center;color:var(--coral)">Couldn't load the bot split: ${esc(health.botf.note)}<br><span style="color:var(--muted);font-size:12px">If this says the function doesn't exist, sql/analytics-bot-traffic.sql hasn't been applied to Supabase yet. KPIs above are showing raw totals meanwhile.</span></div>`
          : bk ? `
        <div class="kpi-row" style="display:flex;gap:12px;flex-wrap:wrap;padding:16px 16px 4px">
          <div class="kpi-card" style="cursor:default;min-width:150px;border:2px solid var(--coral)">
            <div class="kpi-label">Human share</div>
            <div class="kpi-value">${bk.human_share == null ? '—' : esc(bk.human_share) + '%'}</div>
            <div class="kpi-sub"><span style="color:var(--muted)">of all counted traffic</span></div>
          </div>
          ${kpiCard('Total', fmtNum(bk.total_pageviews), '<span style="color:var(--muted)">pageviews + bot hits</span>')}
          ${kpiCard('🧑 Human', fmtNum(bk.human_pageviews), deltaHTML(bk.human_pageviews, null))}
          ${kpiCard('🤖 Allowed bots', fmtNum(bk.bot_pageviews), '<span style="color:var(--muted)">Googlebot, GPTBot, Claude…</span>')}
          ${kpiCard('🚫 Blocked junk', fmtNum(bk.blocked_pageviews), '<span style="color:var(--muted)">scraper signatures at ingest</span>')}
          ${kpiCard('❔ Unknown UA', fmtNum(bk.unknown_pageviews), '<span style="color:var(--muted)">pre-UA-capture rows</span>')}
        </div>
        <div style="display:flex;gap:14px;font-size:12px;color:var(--muted);padding:10px 16px 0;flex-wrap:wrap">
          <span><span style="display:inline-block;width:14px;height:8px;background:#FF6B4A;vertical-align:middle;border-radius:2px"></span> Human</span>
          <span><span style="display:inline-block;width:14px;height:8px;background:#3B82F6;vertical-align:middle;border-radius:2px"></span> Allowed bots</span>
          <span><span style="display:inline-block;width:14px;height:8px;background:#EF4444;vertical-align:middle;border-radius:2px"></span> Blocked junk</span>
          <span><span style="display:inline-block;width:14px;height:8px;background:#9CA3AF;vertical-align:middle;border-radius:2px"></span> Unknown UA</span>
        </div>
        <div style="padding:10px 10px 6px">${stackedSVG((data.botSeries || []).map(r => ({ bucket: r.bucket, human: +r.human || 0, bots: +r.bots || 0, blocked: +r.blocked || 0, unknown: +r.unknown || 0 })), state.bucket)}</div>
        <div style="padding:4px 16px 12px;font-size:12px;color:var(--muted);display:flex;flex-direction:column;gap:4px">
          <div>⚑ The Oct 9 marker is the edge bot-gate deploy. The post-gate "cliff" is blocked bots disappearing, not lost visitors — read the human (coral) band across it.</div>
          <div>Rows captured before user-agent storage shipped have no UA and land in <strong>Unknown</strong> — never folded into Human. Missing days show as gaps, not invented zeros.</div>
          <div>Blocked page hits at the gate itself return 404 before any analytics loads, so they live in Vercel logs ("[botgate] blocked"); Blocked here counts gate-signature requests recorded at the analytics ingest plus blocked-UA page views.</div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:0;border-top:1px solid var(--border)">
          <div style="padding:12px 16px 16px">
            <div style="font-weight:700;font-size:13px;margin-bottom:6px">Allowed bots, by crawler</div>
            ${barList(data.botByName || [], 'value', 'pageviews', 'sessions', false)}
          </div>
          <div style="padding:12px 16px 16px">
            <div style="font-weight:700;font-size:13px;margin-bottom:6px">Blocked junk, by signature</div>
            ${barList(data.botByPattern || [], 'value', 'pageviews', 'sessions', false)}
          </div>
          <div style="padding:12px 16px 16px">
            <div style="font-weight:700;font-size:13px;margin-bottom:6px">Non-human traffic, by country</div>
            ${barList(geoRows, 'value', 'pageviews', 'sessions', false)}
          </div>
        </div>` : `<div style="padding:24px;text-align:center;color:var(--muted)">Loading bot split…</div>`}
      </div>

      <!-- Panel B — Timeseries -->
      <div style="background:var(--card);border:1px solid var(--border);border-radius:12px;margin-bottom:18px;overflow:hidden">
        <div style="padding:14px 16px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <div style="font-family:'Cabinet Grotesk',sans-serif;font-size:16px;font-weight:700">Traffic over time</div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            ${chip('series')}
            <label style="font-size:12px;color:var(--muted);display:inline-flex;align-items:center;gap:6px;cursor:pointer">
              <input type="checkbox" id="ana-hide-bots" ${state.hideBots ? 'checked' : ''}>
              Hide likely-bot days (>${BOT_PV_PER_VISITOR} views/visitor)
            </label>
          </div>
        </div>
        <div style="display:flex;gap:14px;font-size:12px;color:var(--muted);padding:10px 16px 0">
          <span><span style="display:inline-block;width:14px;height:3px;background:#FF6B4A;vertical-align:middle;border-radius:2px"></span> Pageviews</span>
          <span><span style="display:inline-block;width:14px;height:0;border-top:2px dashed #3B82F6;vertical-align:middle"></span> Sessions</span>
          <span style="font-family:'DM Mono',monospace">${state.bucket === 'hour' ? 'hourly' : 'daily'}</span>
          ${data.botDays ? `<span style="color:#F59E0B;font-weight:700">⚠ ${data.botDays} likely-bot day${data.botDays === 1 ? '' : 's'}</span>` : ''}
        </div>
        <div style="padding:10px 10px 6px">${health.series.status === 'suspect' ? `<div style="padding:24px;text-align:center;color:var(--coral)">Couldn't load timeseries: ${esc(health.series.note)}</div>` : chartSVG(shownRows, state.bucket)}</div>
      </div>

      <!-- Panel C — Breakdowns -->
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px;margin-bottom:18px">
        <div style="background:var(--card);border:1px solid var(--border);border-radius:12px;overflow:hidden">
          <div style="padding:14px 16px;border-bottom:1px solid var(--border);font-family:'Cabinet Grotesk',sans-serif;font-size:16px;font-weight:700">Top pages</div>
          <div style="padding:8px 16px 14px" id="ana-pages-body"></div>
        </div>
        <div style="background:var(--card);border:1px solid var(--border);border-radius:12px;overflow:hidden">
          <div style="padding:14px 16px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <span style="font-family:'Cabinet Grotesk',sans-serif;font-size:16px;font-weight:700">Breakdown</span>
            <div style="display:flex;gap:8px;align-items:center">
              ${chip('break')}
              <select id="ana-dim-select" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--card);color:var(--text);font-size:13px;font-weight:600;cursor:pointer">
                ${[['sources', 'Sources (by session)'], ['source', 'Top sources (per pageview)'], ['referrer', 'Referrers'], ['device', 'Device'], ['country', 'Country'], ['platform', 'Platform']].map(([id, lbl]) => `<option value="${id}"${id === state.tdSel ? ' selected' : ''}>${lbl}</option>`).join('')}
              </select>
              <select id="ana-team-select" title="Team / QA sessions: known QA accounts, test aliases, emulator and test-harness browsers" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--card);color:var(--text);font-size:13px;font-weight:600;cursor:pointer;${state.tdSel === 'sources' ? '' : 'display:none'}">
                ${[['exclude', 'Team/QA excluded'], ['label', 'Team/QA labelled'], ['only', 'Team/QA only']].map(([v, l]) => `<option value="${v}"${state.team === v ? ' selected' : ''}>${l}</option>`).join('')}
              </select>
            </div>
          </div>
          <div style="padding:8px 16px 14px" id="ana-breakdown-body"></div>
        </div>
      </div>

      <!-- Panel D — Signup & activation strip -->
      <div style="background:var(--card);border:1px solid var(--border);border-radius:12px;margin-bottom:18px;overflow:hidden">
        <div style="padding:14px 16px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <div>
            <div style="font-family:'Cabinet Grotesk',sans-serif;font-size:16px;font-weight:700">Signup & activation</div>
            <div style="font-size:12px;color:var(--muted);margin-top:2px">DB ground truth (profiles + check_ins) — keeps traffic numbers honest</div>
          </div>
          ${chip('funnel')}
        </div>
        <div style="display:flex;gap:14px;font-size:12px;color:var(--muted);padding:10px 16px 0">
          <span><span style="display:inline-block;width:14px;height:3px;background:#FF6B4A;vertical-align:middle;border-radius:2px"></span> Signups / day</span>
          <span><span style="display:inline-block;width:14px;height:0;border-top:2px dashed #3B82F6;vertical-align:middle"></span> Check-ins / day</span>
        </div>
        <div style="padding:10px 10px 6px">${health.funnel.status === 'suspect' ? `<div style="padding:24px;text-align:center;color:var(--coral)">Couldn't load funnel data: ${esc(health.funnel.note)}</div>` : chartSVG(funnelRows, state.bucket)}</div>
        <div style="padding:12px 16px 16px;border-top:1px solid var(--border);display:flex;gap:12px;flex-wrap:wrap;align-items:center">
          ${chip('attr')}
          ${health.attr.status === 'suspect'
            ? `<span style="font-size:13px;color:var(--coral)">Attribution summary unavailable: ${esc(health.attr.note)}</span>`
            : `<span style="font-size:13px"><strong>${fmtNum(cov.total_signups)}</strong> signups in window · <strong>${cov.pct_covered || 0}%</strong> with attribution${(data.attrTop || []).length ? ' · top: ' + data.attrTop.map(t => `${sourceLabel(t.source)} (${fmtNum(t.signups)})`).join(', ') : ''}</span>`}
          <a href="#" id="ana-goto-attr" style="font-size:13px;color:var(--coral);font-weight:600">Open Attribution →</a>
          <div style="flex-basis:100%;font-size:12px;color:var(--muted)">Accounts created in the date range picked above, demo accounts left out. The Attribution tab counts the same way over its own 7, 30 or 90 days, so the two match only when the ranges do.</div>
        </div>
      </div>

      <!-- Reviewer parity gate -->
      <details style="background:var(--card);border:1px solid var(--border);border-radius:12px;margin-bottom:18px;padding:12px 16px">
        <summary style="font-size:13px;font-weight:700;cursor:pointer">🔍 Reviewer parity gate — exact RPC calls behind this render</summary>
        <div style="font-size:12px;color:var(--muted);margin:8px 0">Run these in the devtools console with the admin session and compare numbers before the live ship.</div>
        <pre style="font-family:'DM Mono',monospace;font-size:11px;background:var(--bg2);border-radius:8px;padding:12px;overflow-x:auto;white-space:pre-wrap">${esc(JSON.stringify(data.parity, null, 2) || '[]')}</pre>
      </details>
    `;

    renderPages();
    renderBreakdown();
    wireControls();
  }

  function renderPages() {
    const body = document.getElementById('ana-pages-body');
    if (!body) return;
    body.innerHTML = barList(data.pages || [], 'value', 'pageviews', 'sessions', false);
  }

  function renderBreakdown() {
    const body = document.getElementById('ana-breakdown-body');
    if (!body) return;
    if (health.break.status === 'suspect') {
      body.innerHTML = `<div style="padding:18px;text-align:center;color:var(--coral)">Couldn't load: ${esc(health.break.note)}</div>`;
      return;
    }
    if (state.tdSel === 'sources') { body.innerHTML = sourcesHTML(data.breakdown || []); return; }
    body.innerHTML = barList(data.breakdown || [], 'value', 'pageviews', 'sessions', true);
  }

  // Session-level sources grouped by bucket, so "(direct)" reads as its parts
  // (typed/bookmark, in-app browser, same-site, app open, AI agent, suspected
  // automated). Same renderer as admin-activity.js (each IIFE has its own).
  const SOURCE_BUCKETS = [
    ['Search', '🔎'], ['AI assistant', '🤖'], ['Social', '📱'], ['Campaign', '📣'],
    ['Referral', '🔗'], ['Direct', '⌨️'], ['Team / QA', '🧪'],
  ];
  // One wording for what a session and a visitor are, on both dashboards
  // (the SQL is sql/reconcile-dashboard-definitions-20261223.sql).
  const TRAFFIC_DEFS = 'A session is a visit with at least one page view by a person. A visitor is one browser, counted once per day if they haven\'t accepted analytics. Bots, team and QA visits are left out. Site Traffic under Users → Activity uses the same count, so equal date ranges give equal numbers.';
  function sourcesHTML(rows) {
    if (!rows.length) return '<div style="padding:18px;text-align:center;color:var(--muted)">No sessions in this range yet.</div>';
    const total = rows.reduce((a, r) => a + (+r.sessions || 0), 0);
    const max = rows.reduce((m, r) => Math.max(m, +r.sessions || 0), 0);
    const groups = SOURCE_BUCKETS
      .map(([name, icon]) => ({ name, icon, rows: rows.filter(r => r.bucket === name) }))
      .concat([{ name: 'Other', icon: '•', rows: rows.filter(r => !SOURCE_BUCKETS.some(([n]) => n === r.bucket)) }])
      .filter(g => g.rows.length);
    const totalLine = `<div style="font-size:12px;color:var(--muted);padding:6px 0 2px"><strong style="color:var(--text)">${fmtNum(total)}</strong> session${total === 1 ? '' : 's'}, each counted once by where it landed from${state.team === 'exclude' ? '. Adds up to the Sessions card.' : state.team === 'only' ? '. Team and QA only, which the Sessions card leaves out.' : '. Includes team and QA, which the Sessions card leaves out.'}</div>`;
    return totalLine + groups.map(g => {
      const gs = g.rows.reduce((a, r) => a + (+r.sessions || 0), 0);
      return `<div style="padding:8px 0 4px">
        <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);margin-bottom:2px">
          <span>${g.icon} ${esc(g.name)}</span><span style="font-family:'DM Mono',monospace">${fmtNum(gs)} · ${total ? Math.round((gs / total) * 100) : 0}%</span>
        </div>
        ${g.rows.map(r => {
          const w = max > 0 ? Math.round((+r.sessions / max) * 100) : 0;
          return `<div style="padding:5px 0 5px 10px">
            <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:3px;gap:10px">
              <span style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.source)}</span>
              <span style="font-family:'DM Mono',monospace"><strong>${fmtNum(r.sessions)}</strong> <span style="color:var(--muted)">sessions · ${fmtNum(r.pageviews)} pv</span></span>
            </div>
            <div style="background:var(--bg2);border-radius:5px;height:6px;overflow:hidden"><div style="background:linear-gradient(90deg,#3B82F6,#60A5FA);height:100%;width:${w}%;border-radius:5px"></div></div>
          </div>`;
        }).join('')}
      </div>`;
    }).join('');
  }

  function wireControls() {
    const wrap = document.getElementById('analytics-content');
    if (!wrap) return;
    wrap.querySelectorAll('.ana-preset').forEach(b => {
      b.addEventListener('click', () => {
        if (state.preset === b.dataset.preset) return;
        state.preset = b.dataset.preset; state.customFrom = ''; state.customTo = '';
        loadAll();
      });
    });
    wrap.querySelectorAll('.ana-surface').forEach(b => {
      b.addEventListener('click', () => {
        if (state.surface === b.dataset.surface) return;
        state.surface = b.dataset.surface;
        loadAll();
      });
    });
    const from = document.getElementById('ana-from');
    const to   = document.getElementById('ana-to');
    const onCustom = () => {
      state.customFrom = from ? from.value : '';
      state.customTo   = to ? to.value : '';
      if (state.customFrom || state.customTo) { state.preset = 'custom'; loadAll(); }
    };
    if (from) from.addEventListener('change', onCustom);
    if (to)   to.addEventListener('change', onCustom);
    document.getElementById('ana-refresh')?.addEventListener('click', loadAll);
    wrap.querySelectorAll('.ana-bots-toggle').forEach(b => {
      b.addEventListener('click', () => {
        state.includeBots = !state.includeBots;
        render(); // values already loaded — the toggle only re-slices Panel A
      });
    });
    document.getElementById('ana-hide-bots')?.addEventListener('change', e => {
      state.hideBots = e.target.checked;
      render();
    });
    document.getElementById('ana-dim-select')?.addEventListener('change', e => {
      state.tdSel = e.target.value;
      const ts = document.getElementById('ana-team-select');
      if (ts) ts.style.display = state.tdSel === 'sources' ? '' : 'none';
      loadBreakdown().then(renderBreakdown);
    });
    document.getElementById('ana-team-select')?.addEventListener('change', e => {
      state.team = e.target.value;
      loadBreakdown().then(renderBreakdown);
    });
    document.getElementById('ana-goto-attr')?.addEventListener('click', e => {
      e.preventDefault();
      // Route through the Attribution tab's own nav handler so its loader runs.
      const nav = document.getElementById('nav-attribution');
      if (nav) { nav.click(); return; }
      document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
      document.querySelectorAll('.sidebar-item').forEach(i => i.classList.remove('active'));
      document.querySelectorAll('.drawer-item').forEach(i => i.classList.remove('active'));
      document.getElementById('page-attribution')?.classList.add('active');
      document.getElementById('mob-nav-attribution')?.classList.add('active');
      const title = document.getElementById('mobilePageTitle');
      if (title) title.textContent = 'Attribution';
      window.scrollTo(0, 0);
    });
  }

  // ── navigation ─────────────────────────────────────
  function switchTo() {
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    document.querySelectorAll('.sidebar-item').forEach(i => i.classList.remove('active'));
    document.querySelectorAll('.drawer-item').forEach(i => i.classList.remove('active'));
    document.getElementById('page-analytics')?.classList.add('active');
    document.getElementById('nav-analytics')?.classList.add('active');
    document.getElementById('mob-nav-analytics')?.classList.add('active');
    const title = document.getElementById('mobilePageTitle');
    if (title) title.textContent = 'Traffic Analytics';
    window.scrollTo(0, 0);
    loadAll();
  }
  window.showAnalyticsPage = switchTo;

  // ── DOM injection ──────────────────────────────────
  function inject() {
    // Sidebar — sit next to Attribution (both are analytics surfaces)
    const sidebar = document.querySelector('.sidebar');
    if (sidebar && !document.getElementById('nav-analytics')) {
      const item = document.createElement('div');
      item.className = 'sidebar-item';
      item.id = 'nav-analytics';
      item.style.cursor = 'pointer';
      item.innerHTML = `🌐 Traffic Analytics`;
      item.addEventListener('click', switchTo);
      const attr = document.getElementById('nav-attribution');
      if (attr && attr.parentNode) {
        attr.parentNode.insertBefore(item, attr.nextSibling);
      } else {
        sidebar.appendChild(item);
      }
    }

    // Mobile drawer
    const drawer = document.getElementById('mobileDrawer');
    if (drawer && !document.getElementById('mob-nav-analytics')) {
      const btn = document.createElement('button');
      btn.className = 'drawer-item';
      btn.id = 'mob-nav-analytics';
      btn.innerHTML = `🌐 Traffic Analytics`;
      btn.addEventListener('click', () => {
        switchTo();
        if (typeof window.closeMobileMenu === 'function') window.closeMobileMenu();
      });
      const attrMob = document.getElementById('mob-nav-attribution');
      if (attrMob && attrMob.parentNode) {
        attrMob.parentNode.insertBefore(btn, attrMob.nextSibling);
      } else {
        const footer = drawer.querySelector('.drawer-footer');
        if (footer) drawer.insertBefore(btn, footer);
        else drawer.appendChild(btn);
      }
    }

    // Page
    const main = document.querySelector('.main-content');
    if (main && !document.getElementById('page-analytics')) {
      const page = document.createElement('div');
      page.className = 'page';
      page.id = 'page-analytics';
      page.innerHTML = `
        <div class="page-title">🌐 Traffic Analytics</div>
        <div class="page-sub">
          Traffic KPIs, timeseries, breakdowns, and the signup funnel — no console
          RPCs needed. Every number carries a freshness chip; failures show up as
          <strong>SUSPECT</strong>, never as zeros.
        </div>
        <div id="analytics-content"></div>
      `;
      main.appendChild(page);
    }
  }

  // ── bootstrap ──────────────────────────────────────
  function init() {
    // Small delay so admin.html's own sidebar has rendered first
    // (and admin-attribution.js has injected its nav item for siting).
    setTimeout(inject, 400);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
