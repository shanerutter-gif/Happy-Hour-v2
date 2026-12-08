/* admin-referrals.js
 * Analytics hub → 🎁 Referrals tab. Built on the existing referral data:
 * referral_codes (codes issued), referrals (referred-by attribution),
 * profiles.spotd_original_at (badge) and referral_raffle_entries (monthly
 * draw). Counts are CONFIRMED SIGNUPS only — a referral recorded within 30
 * days of the new account (2026-12-08 correction). Shares are not counted.
 *
 * Every RPC is SECURITY DEFINER + is_giveaway_admin()-gated
 * (sql/admin-referrals-20261208.sql, sql/referral-program-20261208.sql).
 * Mirrors admin-attribution.js (session + JWT refresh). Registered as a tab
 * in admin-analytics-hub.js, which hides this script's own nav items.
 */
(function () {
  'use strict';

  const SUPABASE_URL  = 'https://opcskuzbdfrlnyhraysk.supabase.co';
  const SUPABASE_ANON = 'sb_publishable_M97B-GmwsRF6xPVahp_ytw_49nI9igs';
  const LS_KEY        = 'spotd-admin-session';

  // ── auth helpers (with token refresh, same as the other admin extension scripts) ──
  function session() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch (e) { return {}; }
  }
  function saveSession(patch) {
    const s = session();
    localStorage.setItem(LS_KEY, JSON.stringify({ ...s, ...patch }));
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
      const ok = await tryRefreshSession();
      if (ok) {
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

  // ── utils ──────────────────────────────────────────
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmtDate(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' · ' +
             d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    } catch (e) { return ''; }
  }

  function fmtDay(iso) {
    if (!iso) return '—';
    try { return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); } catch (e) { return '—'; }
  }
  function monthLabel(p) {
    const m = /^(\d{4})-(\d{2})$/.exec(p || '');
    if (!m) return p || '';
    return new Date(Date.UTC(+m[1], +m[2] - 1, 15)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  function shiftMonth(p, n) {
    const m = /^(\d{4})-(\d{2})$/.exec(p);
    const d = new Date(Date.UTC(+m[1], +m[2] - 1 + n, 15));
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
  }
  const isQa = r => /^spotd-qa-/i.test(r && r.email || '');

  // CSV: quote every field; neutralise spreadsheet formulas.
  function csvCell(v) {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function downloadCsv(name, header, rows) {
    const text = [header, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ── state ──────────────────────────────────────────
  let summary = null, users = [], entries = [], periods = [];
  let period = null, onlyActive = true, query = '', winner = null;

  async function loadAll() {
    setLoading();
    try {
      const [s, u, p] = await Promise.all([
        rpc('admin_referral_summary'),
        rpc('admin_referral_users'),
        rpc('admin_referral_raffle_periods'),
      ]);
      summary = s || {};
      users = Array.isArray(u) ? u : [];
      periods = Array.isArray(p) ? p : [];
      if (!period) period = summary.period;
      await loadEntries(false);
      render();
    } catch (e) {
      const wrap = document.getElementById('referrals-content');
      if (wrap) wrap.innerHTML = `<div style="padding:24px;color:var(--coral);text-align:center">Error: ${esc(e.message)}</div>`;
    }
  }
  async function loadEntries(rerender) {
    const r = await rpc('admin_referral_raffle_entries', { p_period: period });
    entries = Array.isArray(r) ? r : [];
    winner = null;
    if (rerender) render();
  }
  function setLoading() {
    const wrap = document.getElementById('referrals-content');
    if (wrap) wrap.innerHTML = '<div style="padding:32px;text-align:center;color:var(--muted)">Loading…</div>';
  }

  const TH = 'padding:10px 12px;font-family:\'Cabinet Grotesk\',sans-serif;font-size:11px;text-transform:uppercase;letter-spacing:0.5px;white-space:nowrap';
  const TD = 'padding:10px 12px';
  const CARD = 'background:var(--card);border:1px solid var(--border);border-radius:12px;overflow:hidden;margin-bottom:24px';
  const HEAD = 'padding:14px 16px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px';
  const BTN = 'padding:6px 12px;border-radius:999px;border:1px solid var(--border);background:var(--card);color:var(--text);font-weight:600;font-size:13px;cursor:pointer';

  function kpi(label, value, sub) {
    return `<div class="kpi-card" style="cursor:default"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${esc(value)}</div>${sub ? `<div class="kpi-sub">${esc(sub)}</div>` : ''}</div>`;
  }
  function filteredUsers() {
    const q = query.trim().toLowerCase();
    return users.filter(u => (!onlyActive || u.referred_signups > 0 || u.badge_earned || u.raffle_entries > 0)
      && (!q || [u.display_name, u.email, u.code].some(v => String(v || '').toLowerCase().includes(q))));
  }
  function qaTag(r) { return isQa(r) ? ' <span style="font-size:11px;padding:1px 6px;border-radius:999px;background:var(--bg2);color:var(--muted)">QA test</span>' : ''; }

  function render() {
    const wrap = document.getElementById('referrals-content');
    if (!wrap) return;
    const s = summary || {};
    const list = filteredUsers();
    const months = new Set([s.period, shiftMonth(s.period, -1), shiftMonth(s.period, -2), ...periods.map(p => p.period)]);
    const monthOpts = [...months].filter(Boolean).sort().reverse();

    wrap.innerHTML = `
      <div class="kpi-row" style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:16px">
        ${kpi('Codes issued', s.codes_issued ?? 0)}
        ${kpi('Referred signups', s.referred_signups_all ?? 0, 'all time')}
        ${kpi('Last 30 days', s.referred_signups_30d ?? 0, 'referred signups')}
        ${kpi('Referrers', s.referrers ?? 0, 'with 1+ signup')}
        ${kpi('Spotd Originals', s.originals ?? 0, '3+ referred signups')}
        ${kpi('Raffle entries', s.raffle_entries_month ?? 0, monthLabel(s.period))}
      </div>
      <div style="font-size:12px;color:var(--muted);margin:-4px 0 18px">
        A referred signup counts when the new account is attributed to a code or link within 30 days of signing up. Shares don't count.
        ${s.unconfirmed_referrals ? ` ${esc(s.unconfirmed_referrals)} referral${s.unconfirmed_referrals === 1 ? '' : 's'} recorded later than that ${s.unconfirmed_referrals === 1 ? 'is' : 'are'} excluded.` : ''}
      </div>

      <div style="${CARD}">
        <div style="${HEAD}">
          <div>
            <div style="font-family:'Cabinet Grotesk',sans-serif;font-size:16px;font-weight:700">🎟️ Monthly raffle — ${esc(monthLabel(period))}</div>
            <div style="font-size:12px;color:var(--muted);margin-top:2px">$100 gift card to a Spotd venue · entry = 5 referred signups in the month</div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
            <select id="ref-period" style="${BTN}">${monthOpts.map(p => `<option value="${esc(p)}"${p === period ? ' selected' : ''}>${esc(monthLabel(p))}</option>`).join('')}</select>
            <button type="button" id="ref-draw" style="${BTN}"${entries.length ? '' : ' disabled'}>🎲 Pick a winner</button>
            <button type="button" id="ref-entries-csv" style="${BTN}"${entries.length ? '' : ' disabled'}>⬇ CSV</button>
          </div>
        </div>
        ${winner ? `<div style="padding:12px 16px;border-bottom:1px solid var(--border);background:var(--bg2)">Random pick: <strong>${esc(winner.display_name || '(no name)')}</strong> · ${esc(winner.email || '')} <span style="color:var(--muted);font-size:12px">(not saved — record the winner yourself)</span></div>` : ''}
        ${entries.length === 0 ? `<div style="padding:24px;text-align:center;color:var(--muted)">No raffle entries for ${esc(monthLabel(period))} yet.</div>` : `
        <div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:14px">
          <thead><tr style="background:var(--bg2);text-align:left">
            <th style="${TH}">#</th><th style="${TH}">User</th><th style="${TH}">Email</th><th style="${TH}">Signups at entry</th><th style="${TH}">Entered</th>
          </tr></thead>
          <tbody>${entries.map((e, i) => `<tr style="border-bottom:1px solid var(--border)">
            <td style="${TD};font-family:'DM Mono',monospace;color:var(--muted)">${i + 1}</td>
            <td style="${TD};font-weight:600">${esc(e.display_name || '(no name)')}${qaTag(e)}</td>
            <td style="${TD};color:var(--muted);font-size:13px">${esc(e.email || '—')}</td>
            <td style="${TD};font-family:'DM Mono',monospace">${esc(e.signups_at_entry)}</td>
            <td style="${TD};color:var(--muted);font-size:13px;white-space:nowrap">${esc(fmtDay(e.entered_at))}</td>
          </tr>`).join('')}</tbody>
        </table></div>`}
      </div>

      <div style="${CARD}">
        <div style="${HEAD}">
          <div>
            <div style="font-family:'Cabinet Grotesk',sans-serif;font-size:16px;font-weight:700">Referrers</div>
            <div style="font-size:12px;color:var(--muted);margin-top:2px">${esc(list.length)} of ${esc(users.length)} code holders</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <input id="ref-q" type="search" placeholder="Search name, email, code" value="${esc(query)}" style="${BTN};min-width:200px;font-weight:500">
            <label style="font-size:13px;display:flex;gap:6px;align-items:center;cursor:pointer"><input type="checkbox" id="ref-active"${onlyActive ? ' checked' : ''}> Only with signups</label>
            <button type="button" id="ref-users-csv" style="${BTN}">⬇ CSV</button>
          </div>
        </div>
        ${list.length === 0 ? `<div style="padding:24px;text-align:center;color:var(--muted)">No matching users.</div>` : `
        <div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:14px">
          <thead><tr style="background:var(--bg2);text-align:left">
            <th style="${TH}">User</th><th style="${TH}">Code</th><th style="${TH}">Referred signups</th><th style="${TH}">This month</th><th style="${TH}">Spotd Original</th><th style="${TH}">Raffle entries</th><th style="${TH}">Last referral</th>
          </tr></thead>
          <tbody>${list.map(u => `<tr style="border-bottom:1px solid var(--border)">
            <td style="${TD}"><div style="font-weight:600">${esc(u.display_name || '(no name)')}${qaTag(u)}</div><div style="color:var(--muted);font-size:12px">${esc(u.email || '—')}</div></td>
            <td style="${TD};font-family:'DM Mono',monospace;letter-spacing:.08em">${esc(u.code)}</td>
            <td style="${TD};font-family:'DM Mono',monospace;font-weight:700">${esc(u.referred_signups)}</td>
            <td style="${TD};font-family:'DM Mono',monospace">${esc(u.referred_signups_month)}</td>
            <td style="${TD}">${u.badge_earned ? `<span style="color:var(--coral);font-weight:700">✓ Yes</span> <span style="color:var(--muted);font-size:12px">${esc(fmtDay(u.badge_at))}</span>` : '<span style="color:var(--muted)">No</span>'}</td>
            <td style="${TD};font-family:'DM Mono',monospace">${esc(u.raffle_entries)}</td>
            <td style="${TD};color:var(--muted);font-size:13px;white-space:nowrap">${esc(fmtDay(u.last_referral_at))}</td>
          </tr>`).join('')}</tbody>
        </table></div>`}
      </div>`;

    wrap.querySelector('#ref-period')?.addEventListener('change', async e => { period = e.target.value; await loadEntries(true); });
    wrap.querySelector('#ref-active')?.addEventListener('change', e => { onlyActive = e.target.checked; render(); });
    const q = wrap.querySelector('#ref-q');
    q?.addEventListener('input', e => {
      query = e.target.value;
      clearTimeout(q._t);
      q._t = setTimeout(() => { render(); const n = document.getElementById('ref-q'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 200);
    });
    wrap.querySelector('#ref-draw')?.addEventListener('click', () => {
      if (!entries.length) return;
      const a = new Uint32Array(1); crypto.getRandomValues(a);
      winner = entries[a[0] % entries.length];
      render();
    });
    wrap.querySelector('#ref-entries-csv')?.addEventListener('click', () => downloadCsv(`spotd-raffle-${period}.csv`,
      ['period', 'user_id', 'name', 'email', 'signups_at_entry', 'entered_at'],
      entries.map(e => [e.period, e.user_id, e.display_name, e.email, e.signups_at_entry, e.entered_at])));
    wrap.querySelector('#ref-users-csv')?.addEventListener('click', () => downloadCsv(`spotd-referrers-${new Date().toISOString().slice(0, 10)}.csv`,
      ['user_id', 'name', 'email', 'code', 'referred_signups', 'referred_signups_this_month', 'spotd_original', 'badge_at', 'raffle_entries', 'last_referral_at'],
      filteredUsers().map(u => [u.user_id, u.display_name, u.email, u.code, u.referred_signups, u.referred_signups_month, u.badge_earned ? 'yes' : 'no', u.badge_at, u.raffle_entries, u.last_referral_at])));
  }

  // ── navigation ─────────────────────────────────────
  function switchTo() {
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    document.querySelectorAll('.sidebar-item').forEach(i => i.classList.remove('active'));
    document.querySelectorAll('.drawer-item').forEach(i => i.classList.remove('active'));
    document.getElementById('page-referrals')?.classList.add('active');
    document.getElementById('nav-referrals')?.classList.add('active');
    document.getElementById('mob-nav-referrals')?.classList.add('active');
    const title = document.getElementById('mobilePageTitle');
    if (title) title.textContent = 'Referrals';
    loadAll();
  }
  window.showReferralsPage = switchTo;

  // ── DOM injection (nav items are hidden by the Analytics hub) ──
  function inject() {
    const sidebar = document.querySelector('.sidebar');
    if (sidebar && !document.getElementById('nav-referrals')) {
      const item = document.createElement('div');
      item.className = 'sidebar-item';
      item.id = 'nav-referrals';
      item.style.cursor = 'pointer';
      item.textContent = '🎁 Referrals';
      item.addEventListener('click', switchTo);
      sidebar.appendChild(item);
    }
    const drawer = document.getElementById('mobileDrawer');
    if (drawer && !document.getElementById('mob-nav-referrals')) {
      const btn = document.createElement('button');
      btn.className = 'drawer-item';
      btn.id = 'mob-nav-referrals';
      btn.textContent = '🎁 Referrals';
      btn.addEventListener('click', () => {
        switchTo();
        if (typeof window.closeMobileMenu === 'function') window.closeMobileMenu();
      });
      const footer = drawer.querySelector('.drawer-footer');
      if (footer) drawer.insertBefore(btn, footer); else drawer.appendChild(btn);
    }
    const main = document.querySelector('.main-content');
    if (main && !document.getElementById('page-referrals')) {
      const page = document.createElement('div');
      page.className = 'page';
      page.id = 'page-referrals';
      page.innerHTML = `
        <div class="page-title">🎁 Referrals</div>
        <div class="page-sub">Who's bringing friends to Spotd, Spotd Original badges, and the monthly raffle draw.</div>
        <div id="referrals-content"></div>`;
      main.appendChild(page);
    }
  }

  function init() { setTimeout(inject, 250); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
