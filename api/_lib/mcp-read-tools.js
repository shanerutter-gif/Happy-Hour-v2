// Read-only tools for the Spotd admin MCP (api/mcp.js) — phase 1.
//
// Every tool here only READS. Nothing in this file inserts, updates, deletes,
// sends or posts (the audit-log insert lives in api/mcp.js). Draft and send
// tools come in later phases, behind their own key and a confirm step.
//
// Each tool = { name, title, description, inputSchema, run(args, db) }.
// run() returns a plain object; api/mcp.js turns it into MCP content.

import { ToolError } from './mcp-db.js';

const TZ = 'America/Los_Angeles';
const DAY_MS = 86400000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ── Small helpers ───────────────────────────────────────────────────────────

function int(v, def, min, max) {
  if (v === undefined || v === null || v === '') return def;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) throw new ToolError(`Expected a whole number, got ${JSON.stringify(v)}`);
  return Math.min(max, Math.max(min, n));
}

function oneOf(v, allowed, def, name) {
  if (v === undefined || v === null || v === '') return def;
  if (!allowed.includes(v)) throw new ToolError(`${name} must be one of: ${allowed.join(', ')}`);
  return v;
}

function str(v, max, name) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new ToolError(`${name} must be text`);
  return v.trim().slice(0, max);
}

function bool(v, def) {
  if (v === undefined || v === null) return def;
  return v === true || v === 'true';
}

// Text safe to drop inside a PostgREST ilike/eq value (no filter syntax).
function filterText(v) {
  return v.replace(/[*,()%"\\]/g, ' ').replace(/\s+/g, ' ').trim();
}

const enc = encodeURIComponent;

// Minutes east of UTC for the Pacific zone at a given instant (-480 or -420).
function ptOffsetMinutes(date) {
  const part = new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'shortOffset' })
    .formatToParts(date).find(p => p.type === 'timeZoneName');
  const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(part ? part.value : '');
  if (!m) return 0;
  const mins = Number(m[2]) * 60 + Number(m[3] || 0);
  return m[1] === '-' ? -mins : mins;
}

// 'YYYY-MM-DD' → the UTC instant of midnight in Pacific time on that day.
export function ptMidnight(day) {
  const [y, mo, d] = day.split('-').map(Number);
  const noonUtc = new Date(Date.UTC(y, mo - 1, d, 12));
  return new Date(Date.UTC(y, mo - 1, d) - ptOffsetMinutes(noonUtc) * 60000);
}

// Instant → 'YYYY-MM-DD' in Pacific time.
export function ptDay(date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function parseInstant(v, name, endOfDay) {
  if (DATE_RE.test(v)) {
    const start = ptMidnight(v);
    return endOfDay ? new Date(ptMidnight(ptDay(new Date(start.getTime() + 36 * 3600000))).getTime()) : start;
  }
  const t = Date.parse(v);
  if (!Number.isFinite(t)) throw new ToolError(`${name} must be a date like 2026-12-01 or an ISO time`);
  return new Date(t);
}

// Date range from { days } or { from, to }. Plain dates are Pacific days and
// `to` is inclusive (to=2026-12-07 covers all of Dec 7).
export function resolveRange(args = {}, defaultDays = 7, now = new Date()) {
  let from, to;
  const hasFrom = typeof args.from === 'string' && args.from.trim();
  const hasTo = typeof args.to === 'string' && args.to.trim();
  if (hasFrom) {
    from = parseInstant(args.from.trim(), 'from', false);
    to = hasTo ? parseInstant(args.to.trim(), 'to', true) : now;
  } else {
    const days = int(args.days, defaultDays, 1, 366);
    to = hasTo ? parseInstant(args.to.trim(), 'to', true) : now;
    from = new Date(to.getTime() - days * DAY_MS);
  }
  if (!(from < to)) throw new ToolError('from must be before to');
  if (to - from > 367 * DAY_MS) throw new ToolError('Ranges are limited to one year');
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    from_day: ptDay(from),
    to_day: ptDay(new Date(to.getTime() - 1)),
    timezone: TZ,
    bucket: to - from <= 2 * DAY_MS ? 'hour' : 'day',
  };
}

const RANGE_PROPS = {
  days: { type: 'integer', minimum: 1, maximum: 366, description: 'Look back this many days from now. Ignored when "from" is given.' },
  from: { type: 'string', description: 'Start date (YYYY-MM-DD, Pacific time) or ISO time.' },
  to: { type: 'string', description: 'End date, inclusive (YYYY-MM-DD, Pacific time) or ISO time. Defaults to now.' },
};

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function rate(part, whole) {
  return whole ? Math.round((part / whole) * 1000) / 10 : null;
}

const AI_SOURCE_RE = /chatgpt|openai|perplexity|claude\.ai|anthropic|gemini\.google|bard\.google|copilot|you\.com|phind|deepseek|meta\.ai|grok/i;

// ── Tools ───────────────────────────────────────────────────────────────────

const metrics_overview = {
  name: 'metrics_overview',
  title: 'App metrics overview',
  description:
    'Spotd app health for a date range: total users, new signups, users seen, check-ins, app events (bots and suspected automation excluded), top events and an events-over-time series. Default: last 7 days.',
  inputSchema: { type: 'object', properties: { ...RANGE_PROPS }, additionalProperties: false },
  annotations: READ_ONLY,
  async run(args, db) {
    const range = resolveRange(args, 7);
    await db.assertAdminAccess();
    const span = `created_at=gte.${enc(range.from)}&created_at=lt.${enc(range.to)}`;
    const [kpis, series, top, totalUsers, signups, seen, checkins] = await Promise.all([
      db.rpc('ae_kpis', { p_from: range.from, p_to: range.to }),
      db.rpc('ae_timeseries', { p_from: range.from, p_to: range.to, p_bucket: range.bucket }),
      db.rpc('ae_top_events', { p_from: range.from, p_to: range.to, p_limit: 10 }),
      db.count('profiles'),
      db.count('profiles', span),
      db.count('profiles', `last_seen=gte.${enc(range.from)}&last_seen=lt.${enc(range.to)}`),
      db.count('check_ins', span),
    ]);
    return {
      range,
      users: {
        total: totalUsers,
        new_signups: signups,
        seen_in_range: seen,
        signed_in_users_with_events: kpis ? kpis.unique_users : null,
      },
      check_ins: checkins,
      app_events: kpis,
      top_events: top,
      series,
      notes: [
        'new_signups and total count every profile, test accounts included.',
        'seen_in_range uses profiles.last_seen (updated at most hourly per user).',
      ],
    };
  },
};

const TRAFFIC_DIMS = ['source', 'page', 'referrer', 'device', 'country', 'platform'];

const site_traffic = {
  name: 'site_traffic',
  title: 'Site traffic',
  description:
    'Pageviews, sessions and visitors with top sources, pages, referrers, devices and countries, plus visits sent by AI assistants (ChatGPT, Perplexity, Claude, Gemini, Copilot). surface: "site" (the website, default), "app" or "all". Default: last 7 days.',
  inputSchema: {
    type: 'object',
    properties: {
      ...RANGE_PROPS,
      surface: { type: 'string', enum: ['site', 'app', 'all'], description: 'Default "site".' },
      breakdowns: { type: 'array', items: { type: 'string', enum: TRAFFIC_DIMS }, description: 'Which breakdowns to include. Default: source, page, referrer, device, country.' },
      limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Rows per breakdown. Default 10.' },
    },
    additionalProperties: false,
  },
  annotations: READ_ONLY,
  async run(args, db) {
    const range = resolveRange(args, 7);
    const surface = oneOf(args.surface, ['site', 'app', 'all'], 'site', 'surface');
    const limit = int(args.limit, 10, 1, 50);
    let dims = Array.isArray(args.breakdowns) && args.breakdowns.length ? args.breakdowns : ['source', 'page', 'referrer', 'device', 'country'];
    dims = [...new Set(dims)];
    for (const d of dims) oneOf(d, TRAFFIC_DIMS, null, 'breakdowns');
    await db.assertAdminAccess();
    const base = { p_from: range.from, p_to: range.to, p_surface: surface };
    const otherDims = dims.filter(d => d !== 'source');
    const [kpis, series, sources, ...rest] = await Promise.all([
      db.rpc('ae_traffic_kpis', base),
      db.rpc('ae_traffic_timeseries', { ...base, p_bucket: range.bucket }),
      db.rpc('ae_traffic_breakdown', { ...base, p_dim: 'source', p_limit: 200 }),
      ...otherDims.map(d => db.rpc('ae_traffic_breakdown', { ...base, p_dim: d, p_limit: limit })),
    ]);
    const breakdowns = {};
    if (dims.includes('source')) breakdowns.source = (sources || []).slice(0, limit);
    otherDims.forEach((d, i) => { breakdowns[d] = rest[i]; });
    const ai = (sources || []).filter(r => AI_SOURCE_RE.test(r.value || ''));
    return {
      range,
      surface,
      kpis,
      ai_referrals: {
        sessions: ai.reduce((s, r) => s + Number(r.sessions || 0), 0),
        pageviews: ai.reduce((s, r) => s + Number(r.pageviews || 0), 0),
        by_source: ai,
      },
      breakdowns,
      series,
    };
  },
};

const visitor_journeys = {
  name: 'visitor_journeys',
  title: 'Visitor journeys',
  description:
    'Recent visitor sessions with where they came from, entry and exit pages, pageviews and whether they signed up. Pass session_id to replay one session step by step. Default: last 7 days on the website.',
  inputSchema: {
    type: 'object',
    properties: {
      ...RANGE_PROPS,
      session_id: { type: 'string', description: 'Replay this one session instead of listing sessions.' },
      surface: { type: 'string', enum: ['site', 'app', 'all'], description: 'Default "site".' },
      source: { type: 'string', description: 'Only sessions whose source contains this text, e.g. "chatgpt" or "google".' },
      signed_up_only: { type: 'boolean', description: 'Only sessions that ended in a signup.' },
      limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Default 20.' },
    },
    additionalProperties: false,
  },
  annotations: READ_ONLY,
  async run(args, db) {
    await db.assertAdminAccess();
    const sessionId = str(args.session_id, 120, 'session_id');
    if (sessionId) {
      const steps = await db.rpc('ae_journey', { p_session: sessionId, p_limit: 300 });
      if (!steps || !steps.length) throw new ToolError('No events found for that session_id');
      const t0 = Date.parse(steps[0].created_at);
      return {
        session_id: sessionId,
        steps: steps.map(s => ({
          at: s.created_at,
          seconds_in: Math.round((Date.parse(s.created_at) - t0) / 1000),
          event: s.event_name,
          path: s.path,
          title: s.props && s.props.title ? String(s.props.title).slice(0, 160) : undefined,
          href: s.props && s.props.href ? String(s.props.href).slice(0, 300) : undefined,
          referrer: s.props && s.props.referrer ? String(s.props.referrer).slice(0, 300) : undefined,
          platform: s.platform,
          signed_in: !!s.user_id,
        })),
      };
    }
    const range = resolveRange(args, 7);
    const surface = oneOf(args.surface, ['site', 'app', 'all'], 'site', 'surface');
    const limit = int(args.limit, 20, 1, 100);
    const source = str(args.source, 60, 'source').toLowerCase();
    const signedUpOnly = bool(args.signed_up_only, false);
    const filtering = !!source || signedUpOnly;
    const rows = await db.rpc('ae_recent_journeys', {
      p_from: range.from, p_to: range.to, p_surface: surface, p_limit: filtering ? 500 : limit,
    });
    let list = rows || [];
    if (source) list = list.filter(r => String(r.source || '').toLowerCase().includes(source) || String(r.referrer || '').toLowerCase().includes(source));
    if (signedUpOnly) list = list.filter(r => r.signed_up);
    return { range, surface, count: Math.min(list.length, limit), sessions: list.slice(0, limit) };
  },
};

const venue_performance = {
  name: 'venue_performance',
  title: 'Venue performance',
  description:
    'How often venue listings were seen and opened (app and website, bots excluded), ranked by impressions. Filter by city or name, or pass venue_id for one venue\'s trend over time. Default: last 30 days.',
  inputSchema: {
    type: 'object',
    properties: {
      ...RANGE_PROPS,
      venue_id: { type: 'string', description: 'One venue\'s id for its trend over time.' },
      city: { type: 'string', description: 'City slug, e.g. "san-diego", "austin".' },
      q: { type: 'string', description: 'Venue name contains this text.' },
      surface: { type: 'string', enum: ['all', 'app', 'site'], description: 'Default "all".' },
      limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Default 20.' },
    },
    additionalProperties: false,
  },
  annotations: READ_ONLY,
  async run(args, db) {
    const range = resolveRange(args, 30);
    const surface = oneOf(args.surface, ['all', 'app', 'site'], 'all', 'surface');
    await db.assertAdminAccess();
    const venueId = str(args.venue_id, 40, 'venue_id');
    if (venueId) {
      if (!UUID_RE.test(venueId)) throw new ToolError('venue_id must be a venue uuid (use venue_lookup to find it)');
      const [venue, series] = await Promise.all([
        db.select(`venues?id=eq.${venueId}&select=id,name,city_slug,neighborhood,active`),
        db.rpc('ae_venue_impression_series', { p_venue: venueId, p_from: range.from, p_to: range.to, p_bucket: range.bucket, p_surface: surface }),
      ]);
      if (!venue.length) throw new ToolError('No venue with that id');
      const impressions = (series || []).reduce((s, r) => s + Number(r.impressions || 0), 0);
      const views = (series || []).reduce((s, r) => s + Number(r.detail_views || 0), 0);
      return { range, surface, venue: venue[0], totals: { impressions, detail_views: views }, series };
    }
    const city = str(args.city, 40, 'city');
    if (city && !/^[a-z-]{2,40}$/.test(city)) throw new ToolError('city must be a slug like "san-diego"');
    const q = filterText(str(args.q, 80, 'q'));
    const rows = await db.rpc('ae_venue_impressions', {
      p_from: range.from, p_to: range.to, p_surface: surface,
      p_city: city || null, p_q: q || null, p_limit: int(args.limit, 20, 1, 100),
    });
    return {
      range, surface, city: city || null, q: q || null, venues: rows,
      notes: ['viewers = distinct visitor-days; detail_views = full listing opens (app venue sheet or /spots page).'],
    };
  },
};

const social_metrics = {
  name: 'social_metrics',
  title: 'Social metrics',
  description:
    'Instagram and TikTok (@spotdtoday) followers, views, reach and interactions by day, plus the top posts in the range. Default: last 30 days.',
  inputSchema: {
    type: 'object',
    properties: {
      ...RANGE_PROPS,
      platform: { type: 'string', enum: ['instagram', 'tiktok'], description: 'Default: both.' },
      limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Top posts to return. Default 10.' },
    },
    additionalProperties: false,
  },
  annotations: READ_ONLY,
  async run(args, db) {
    const range = resolveRange(args, 30);
    const platform = oneOf(args.platform, ['instagram', 'tiktok'], '', 'platform');
    const limit = int(args.limit, 10, 1, 50);
    const pf = platform ? `&platform=eq.${platform}` : '';
    const [daily, posts] = await Promise.all([
      db.select(`social_daily_metrics?select=day,platform,followers,views,reach,interactions,profile_visits,posts_published&day=gte.${range.from_day}&day=lte.${range.to_day}${pf}&order=day.asc`),
      db.select(`social_post_metrics?select=platform,post_id,posted_at,url,caption_snippet,views,likes,comments,shares&posted_at=gte.${enc(range.from)}&posted_at=lt.${enc(range.to)}${pf}&order=views.desc.nullslast&limit=${limit}`),
    ]);
    const byPlatform = {};
    for (const r of daily) {
      const p = (byPlatform[r.platform] ||= { days: 0, followers_start: null, followers_end: null, views: 0, reach: 0, interactions: 0, profile_visits: 0, posts_published: 0 });
      p.days++;
      if (r.followers != null) {
        if (p.followers_start == null) p.followers_start = r.followers;
        p.followers_end = r.followers;
      }
      for (const k of ['views', 'reach', 'interactions', 'profile_visits', 'posts_published']) p[k] += Number(r[k] || 0);
    }
    for (const p of Object.values(byPlatform)) {
      p.followers_change = p.followers_start != null && p.followers_end != null ? p.followers_end - p.followers_start : null;
    }
    return { range, totals: byPlatform, daily, top_posts: posts };
  },
};

const email_metrics = {
  name: 'email_metrics',
  title: 'Email metrics',
  description:
    'Loops email sends, opens, clicks, unsubscribes and bounces by workflow (daily deals, weekly digest, onboarding and so on) and by campaign, with open and click rates. Default: last 30 days.',
  inputSchema: {
    type: 'object',
    properties: {
      ...RANGE_PROPS,
      workflow: { type: 'string', description: 'Only this workflow name.' },
    },
    additionalProperties: false,
  },
  annotations: READ_ONLY,
  async run(args, db) {
    const range = resolveRange(args, 30);
    const workflow = filterText(str(args.workflow, 80, 'workflow'));
    const wf = workflow ? `&workflow=eq.${enc(workflow)}` : '';
    const [daily, campaigns] = await Promise.all([
      db.select(`email_daily_metrics?select=day,workflow,sends,opens,clicks,unsubscribes,bounces&day=gte.${range.from_day}&day=lte.${range.to_day}${wf}&order=day.asc`),
      db.select(`email_campaigns?select=provider_id,name,subject,sent_at,sends,opens,clicks,unsubscribes,bounces&sent_at=gte.${enc(range.from)}&sent_at=lt.${enc(range.to)}&order=sent_at.desc&limit=25`),
    ]);
    const byWorkflow = {};
    for (const r of daily) {
      const w = (byWorkflow[r.workflow] ||= { sends: 0, opens: 0, clicks: 0, unsubscribes: 0, bounces: 0 });
      for (const k of Object.keys(w)) w[k] += Number(r[k] || 0);
    }
    for (const w of Object.values(byWorkflow)) {
      w.open_rate_pct = rate(w.opens, w.sends);
      w.click_rate_pct = rate(w.clicks, w.sends);
    }
    return {
      range,
      by_workflow: byWorkflow,
      campaigns: campaigns.map(c => ({ ...c, open_rate_pct: rate(c.opens, c.sends), click_rate_pct: rate(c.clicks, c.sends) })),
      daily,
    };
  },
};

const referral_stats = {
  name: 'referral_stats',
  title: 'Referral stats',
  description:
    'Referral program totals (codes, confirmed referred signups, Spotd Originals, raffle entries), the top referrers, and one month\'s raffle entries when period is given.',
  inputSchema: {
    type: 'object',
    properties: {
      period: { type: 'string', description: 'Raffle month as YYYY-MM (Pacific). Lists that month\'s entries.' },
      include_users: { type: 'boolean', description: 'Include the top referrers. Default true.' },
      limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Top referrers to return. Default 20.' },
    },
    additionalProperties: false,
  },
  annotations: READ_ONLY,
  async run(args, db) {
    const period = str(args.period, 7, 'period');
    if (period && !/^\d{4}-\d{2}$/.test(period)) throw new ToolError('period must look like 2026-12');
    const includeUsers = bool(args.include_users, true);
    const limit = int(args.limit, 20, 1, 100);
    await db.assertAdminAccess();
    const [summary, periods, users, entries] = await Promise.all([
      db.rpc('admin_referral_summary', {}),
      db.rpc('admin_referral_raffle_periods', {}),
      includeUsers ? db.rpc('admin_referral_users', {}) : Promise.resolve(null),
      period ? db.rpc('admin_referral_raffle_entries', { p_period: period }) : Promise.resolve(null),
    ]);
    const top = users
      ? users.filter(u => Number(u.referred_signups) > 0)
          .sort((a, b) => Number(b.referred_signups) - Number(a.referred_signups))
          .slice(0, limit)
      : undefined;
    return { summary, raffle_periods: periods, top_referrers: top, raffle_entries: entries || undefined };
  },
};

const review_queue = {
  name: 'review_queue',
  title: 'Review queue',
  description:
    'What is waiting for review: pending venue requests, business claims and listing edits, plus recent user feedback.',
  inputSchema: {
    type: 'object',
    properties: {
      limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Rows per list. Default 20.' },
      feedback_days: { type: 'integer', minimum: 1, maximum: 90, description: 'Feedback from the last N days. Default 14.' },
    },
    additionalProperties: false,
  },
  annotations: READ_ONLY,
  async run(args, db) {
    const limit = int(args.limit, 20, 1, 50);
    const fbDays = int(args.feedback_days, 14, 1, 90);
    const pending = 'or=(status.eq.pending,status.is.null)';
    const since = new Date(Date.now() - fbDays * DAY_MS).toISOString();
    const [requests, claims, edits, feedback, nReq, nClaims, nEdits] = await Promise.all([
      db.select(`venue_requests?select=id,created_at,venue_name,neighborhood,city_slug,reason,source,user_email,venue_id&${pending}&order=created_at.desc&limit=${limit}`),
      db.select(`venue_claims?select=id,created_at,venue_id,business_name,contact_name,contact_email,notes,status&${pending}&order=created_at.desc&limit=${limit}`),
      db.select(`venue_edit_proposals?select=id,created_at,venue_id,section,changes,status&${pending}&order=created_at.desc&limit=${limit}`),
      db.select(`feedback?select=id,created_at,type,text,url&created_at=gte.${enc(since)}&order=created_at.desc&limit=${limit}`),
      db.count('venue_requests', pending),
      db.count('venue_claims', pending),
      db.count('venue_edit_proposals', pending),
    ]);
    const ids = [...new Set([...claims, ...edits].map(r => r.venue_id).filter(id => UUID_RE.test(id || '')))];
    const names = {};
    if (ids.length) {
      const vs = await db.select(`venues?id=in.(${ids.join(',')})&select=id,name,city_slug,neighborhood`);
      for (const v of vs) names[v.id] = v;
    }
    const withVenue = r => ({ ...r, venue: names[r.venue_id] || null });
    return {
      pending_counts: { venue_requests: nReq, venue_claims: nClaims, listing_edits: nEdits },
      venue_requests: requests,
      venue_claims: claims.map(withVenue),
      listing_edits: edits.map(withVenue),
      recent_feedback: feedback,
      feedback_days: fbDays,
    };
  },
};

const VENUE_COLS = 'id,name,city_slug,neighborhood,address,hours,days,deals,cuisine,description,photo_url,google_rating,yelp_rating,yelp_review_count,price_level,active,featured,is_hero,has_happy_hour,url,phone,instagram,promo_code,promo_description,subscription_tier,owner_verified,last_verified_at,updated_at';

const venue_lookup = {
  name: 'venue_lookup',
  title: 'Venue lookup',
  description:
    'Find venues by name and/or city and see their deals, hours, happy-hour days, photo, ratings and listing status. Pass id for one venue.',
  inputSchema: {
    type: 'object',
    properties: {
      q: { type: 'string', description: 'Venue name contains this text.' },
      city: { type: 'string', description: 'City slug, e.g. "san-diego", "orange-county", "austin".' },
      neighborhood: { type: 'string', description: 'Neighborhood contains this text.' },
      id: { type: 'string', description: 'One venue id.' },
      include_inactive: { type: 'boolean', description: 'Include hidden (inactive) venues. Default false.' },
      limit: { type: 'integer', minimum: 1, maximum: 25, description: 'Default 10.' },
    },
    additionalProperties: false,
  },
  annotations: READ_ONLY,
  async run(args, db) {
    const id = str(args.id, 40, 'id');
    if (id) {
      if (!UUID_RE.test(id)) throw new ToolError('id must be a venue uuid');
      const rows = await db.select(`venues?id=eq.${id}&select=${VENUE_COLS}`);
      if (!rows.length) throw new ToolError('No venue with that id');
      return { venue: rows[0] };
    }
    const q = filterText(str(args.q, 80, 'q'));
    const city = str(args.city, 40, 'city');
    const hood = filterText(str(args.neighborhood, 60, 'neighborhood'));
    if (city && !/^[a-z-]{2,40}$/.test(city)) throw new ToolError('city must be a slug like "san-diego"');
    if (!q && !city && !hood) throw new ToolError('Give at least one of q, city, neighborhood or id');
    const limit = int(args.limit, 10, 1, 25);
    const f = [`select=${VENUE_COLS}`];
    if (q) f.push(`name=ilike.${enc(`*${q}*`)}`);
    if (city) f.push(`city_slug=eq.${city}`);
    if (hood) f.push(`neighborhood=ilike.${enc(`*${hood}*`)}`);
    if (!bool(args.include_inactive, false)) f.push('active=eq.true');
    f.push('order=featured.desc.nullslast,google_rating.desc.nullslast,name.asc', `limit=${limit}`);
    const rows = await db.select(`venues?${f.join('&')}`);
    return { count: rows.length, venues: rows };
  },
};

const BOARDS = ['product', 'marketing', 'sales', 'operations', 'analytics', 'agents'];
const COLS = ['backlog', 'todo', 'inprogress', 'done', 'blocked'];

const board_list = {
  name: 'board_list',
  title: 'Project Board',
  description:
    'Project Board cards, filtered by board tab and column, with what is due soon. Done cards are left out unless asked for.',
  inputSchema: {
    type: 'object',
    properties: {
      board: { type: 'string', enum: BOARDS, description: 'Board tab. Default: all.' },
      col: { type: 'string', enum: COLS, description: 'Column. Default: everything except done.' },
      include_done: { type: 'boolean', description: 'Include done cards. Default false.' },
      due_within_days: { type: 'integer', minimum: 0, maximum: 365, description: 'Only cards due within N days (overdue included).' },
      q: { type: 'string', description: 'Title contains this text.' },
      limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Default 50.' },
    },
    additionalProperties: false,
  },
  annotations: READ_ONLY,
  async run(args, db) {
    const board = oneOf(args.board, BOARDS, '', 'board');
    const col = oneOf(args.col, COLS, '', 'col');
    const q = filterText(str(args.q, 80, 'q'));
    const limit = int(args.limit, 50, 1, 200);
    const f = ['select=id,board,col,type,priority,title,description,due_date,assignee,subtasks,updated_at'];
    if (board === 'product') f.push('or=(board.eq.product,board.is.null)');
    else if (board) f.push(`board=eq.${board}`);
    if (col) f.push(`col=eq.${col}`);
    else if (!bool(args.include_done, false)) f.push('col=neq.done');
    if (args.due_within_days !== undefined && args.due_within_days !== null) {
      const days = int(args.due_within_days, 7, 0, 365);
      f.push(`due_date=lte.${ptDay(new Date(Date.now() + days * DAY_MS))}`);
    }
    if (q) f.push(`title=ilike.${enc(`*${q}*`)}`);
    f.push('order=due_date.asc.nullslast,position.asc', `limit=${limit}`);
    const rows = await db.select(`board_cards?${f.join('&')}`);
    const today = ptDay(new Date());
    return {
      today,
      count: rows.length,
      cards: rows.map(r => ({
        ...r,
        board: r.board || 'product',
        description: r.description ? String(r.description).slice(0, 600) : r.description,
        overdue: !!(r.due_date && r.due_date < today && r.col !== 'done'),
      })),
    };
  },
};

const push_history = {
  name: 'push_history',
  title: 'Push history',
  description:
    'Push Center campaigns (scheduled, recurring and recently sent, with sent counts) and the behavior automations with how many pushes each sent in the range. Default: last 30 days.',
  inputSchema: {
    type: 'object',
    properties: {
      ...RANGE_PROPS,
      status: { type: 'string', enum: ['draft', 'scheduled', 'sent', 'canceled'], description: 'Only campaigns in this status.' },
      limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Default 25.' },
    },
    additionalProperties: false,
  },
  annotations: READ_ONLY,
  async run(args, db) {
    const range = resolveRange(args, 30);
    const status = oneOf(args.status, ['draft', 'scheduled', 'sent', 'canceled'], '', 'status');
    const limit = int(args.limit, 25, 1, 100);
    const cols = 'select=id,title,body,url,audience,status,send_at,recurrence,created_at,sent_at,result';
    const [scheduled, recent, automations] = await Promise.all([
      status && status !== 'scheduled' ? Promise.resolve([]) : db.select(`push_campaigns?${cols}&status=eq.scheduled&order=send_at.asc&limit=${limit}`),
      db.select(`push_campaigns?${cols}&created_at=gte.${enc(range.from)}&created_at=lt.${enc(range.to)}${status ? `&status=eq.${status}` : ''}&order=created_at.desc&limit=${limit}`),
      db.select('push_automations?select=id,name,enabled,trigger_type,trigger_config,template_title,template_body,url,cooldown_hours,created_at&order=created_at.asc&limit=50'),
    ]);
    const seen = new Set();
    const campaigns = [...scheduled, ...recent].filter(c => (seen.has(c.id) ? false : seen.add(c.id))).map(c => {
      const res = c.result && typeof c.result === 'object' ? c.result : null;
      return {
        ...c,
        // Per-device errors can hold push tokens: keep only the counts.
        result: res ? { sent: res.sent ?? null, total: res.total ?? null, errors: Array.isArray(res.errors) ? res.errors.length : (res.errors ?? null) } : null,
      };
    });
    const sends = await Promise.all(automations.slice(0, 20).map(a =>
      db.count('push_automation_log', `automation_id=eq.${a.id}&sent_at=gte.${enc(range.from)}&sent_at=lt.${enc(range.to)}`)));
    return {
      range,
      campaigns,
      automations: automations.map((a, i) => ({ ...a, sends_in_range: i < 20 ? sends[i] : null })),
    };
  },
};

export const READ_TOOLS = [
  metrics_overview,
  site_traffic,
  visitor_journeys,
  venue_performance,
  social_metrics,
  email_metrics,
  referral_stats,
  review_queue,
  venue_lookup,
  board_list,
  push_history,
];
