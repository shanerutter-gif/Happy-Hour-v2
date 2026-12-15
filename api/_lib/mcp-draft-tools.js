// Asset Generator + Email Builder tools for the admin MCP (api/mcp.js).
//
// These make drafts only. Nothing here sends an email, sends a push or posts
// to social media:
//   - asset_image_upload stores a background photo in the spotd-content bucket;
//   - asset_render draws Asset Generator slides to finished images (same
//     templates as the portal, via api/render-asset.js) and stores them;
//   - email_draft saves an Email Builder template (public.email_templates)
//     that opens in the builder with Load; Loops uploads stay manual.
// Each tool carries scope 'read' or 'draft' for the audit log.

import { ToolError } from './mcp-db.js';
import { slideToInputs, templateCatalog, SlideError, THEMES, HEADLINE_SIZES, FONT_COLORS, isHttpsUrl, ASSET_SIZE } from './asset-page.js';
import { buildEmailMjml, buildEmailPreviewHtml, EB_DEFAULT_FIELDS, EB_DEFAULT_SECTIONS, EB_FIELD_IDS } from './email-builder.js';

const BUCKET = 'spotd-content';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SLIDES = 10;
const MAX_URL_IMAGE = 8 * 1024 * 1024;
const MAX_B64_IMAGE = 3 * 1024 * 1024;
const MAX_SECTIONS = 8;
const enc = encodeURIComponent;

const WRITE_DRAFT = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function str(v, max, name) {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' && typeof v !== 'number') throw new ToolError(`${name} must be text`);
  return String(v).slice(0, max);
}

function pacificDay(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

function slug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

// ── Image checks ────────────────────────────────────────────────────────────

export function sniffImage(bytes) {
  const b = bytes;
  if (b.length >= 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return { type: 'image/jpeg', ext: 'jpg' };
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return { type: 'image/png', ext: 'png' };
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return { type: 'image/webp', ext: 'webp' };
  return null;
}

// https only, and never a bare IP or a local name.
export function safeRemoteUrl(v) {
  if (!isHttpsUrl(v)) return false;
  const h = new URL(v).hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':') || h.startsWith('[')) return false;
  return true;
}

async function fetchImage(db, url) {
  if (!safeRemoteUrl(url)) throw new ToolError('url must be a public https address');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  let r;
  try {
    r = await db.fetch(url, { signal: ac.signal, redirect: 'follow', headers: { Accept: 'image/*', 'User-Agent': 'spotd-admin-mcp' } });
  } catch {
    throw new ToolError('Could not download that image');
  } finally { clearTimeout(timer); }
  if (!r.ok) throw new ToolError(`Could not download that image (HTTP ${r.status})`);
  const len = Number(r.headers.get('content-length') || 0);
  if (len > MAX_URL_IMAGE) throw new ToolError(`That image is over ${MAX_URL_IMAGE / 1048576} MB`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes.length > MAX_URL_IMAGE) throw new ToolError(`That image is over ${MAX_URL_IMAGE / 1048576} MB`);
  return bytes;
}

function decodeBase64(v) {
  const clean = String(v).replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) throw new ToolError('base64 is not valid base64');
  if (clean.length * 0.75 > MAX_B64_IMAGE + 4) throw new ToolError(`base64 images are limited to ${MAX_B64_IMAGE / 1048576} MB; give a url instead`);
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ── Asset tools ─────────────────────────────────────────────────────────────

const asset_templates = {
  name: 'asset_templates',
  title: 'Asset Generator templates',
  description:
    'Lists the Asset Generator templates (the same ones as the admin Asset Generator tab), the fields each one takes, and the theme, size and font colour choices. Read this before asset_render.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: READ_ONLY,
  scope: 'read',
  async run() {
    return {
      size: `${ASSET_SIZE.width}×${ASSET_SIZE.height}`,
      templates: templateCatalog(),
      common_fields: {
        tag: 'small caps line at the top (templates without it ignore it)',
        theme: THEMES,
        size: `headline size in px, one of ${HEADLINE_SIZES.join(', ')} (default 140)`,
        font_color: Object.keys(FONT_COLORS),
      },
      backgrounds: 'Photo slots (image_url, image1_url, image2_url) take an https image URL. Upload a photo first with asset_image_upload and pass the image_url it returns: hotlinked photos can disappear.',
      notes: [
        'headline and carousel main keep line breaks (\\n).',
        'asset_render stores the finished images; it never posts them.',
      ],
    };
  },
};

const asset_image_upload = {
  name: 'asset_image_upload',
  title: 'Upload a slide background',
  description:
    'Stores a photo in Spotd storage so asset_render can use it as a slide background or This-or-That photo. Give exactly one of: url (a public https image), base64 (up to 3 MB) or venue_id (copies that venue\'s listing photo). JPEG, PNG or WebP. Returns image_url to pass to asset_render.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Public https image URL to copy (up to 8 MB).' },
      base64: { type: 'string', description: 'Image bytes as base64 (a data: URL prefix is fine), up to 3 MB.' },
      venue_id: { type: 'string', description: 'Copy this venue\'s photo (use venue_lookup for the id).' },
      name: { type: 'string', description: 'Short label used in the file name, e.g. "north-park-crawl".' },
    },
    additionalProperties: false,
  },
  annotations: WRITE_DRAFT,
  scope: 'draft',
  async run(args, db) {
    const given = ['url', 'base64', 'venue_id'].filter(k => args[k] !== undefined && args[k] !== null && args[k] !== '');
    if (given.length !== 1) throw new ToolError('Give exactly one of url, base64 or venue_id');
    let bytes, source;
    if (args.url) {
      bytes = await fetchImage(db, str(args.url, 2000, 'url'));
      source = { url: args.url };
    } else if (args.base64) {
      bytes = decodeBase64(args.base64);
      source = { base64: true };
    } else {
      const id = str(args.venue_id, 40, 'venue_id');
      if (!UUID_RE.test(id)) throw new ToolError('venue_id must be a venue uuid');
      const rows = await db.select(`venues?id=eq.${id}&select=id,name,photo_url`);
      if (!rows.length) throw new ToolError('No venue with that id');
      if (!rows[0].photo_url) throw new ToolError(`${rows[0].name} has no listing photo`);
      bytes = await fetchImage(db, rows[0].photo_url);
      source = { venue_id: id, venue: rows[0].name };
    }
    if (bytes.length < 100) throw new ToolError('That file is too small to be an image');
    const kind = sniffImage(bytes);
    if (!kind) throw new ToolError('That file is not a JPEG, PNG or WebP image');
    const label = slug(args.name || source.venue || '') || 'bg';
    const path = `asset-backgrounds/${pacificDay()}/${crypto.randomUUID().slice(0, 8)}-${label}.${kind.ext}`;
    const image_url = await db.uploadObject(BUCKET, path, bytes, kind.type);
    return { image_url, path, content_type: kind.type, bytes: bytes.length, source, next: 'Pass image_url to asset_render as image_url (or image1_url / image2_url).' };
  },
};

const asset_render = {
  name: 'asset_render',
  title: 'Render Asset Generator slides',
  description:
    'Draws 1 to 10 Asset Generator slides to finished 1080×1350 images, using the same templates as the admin Asset Generator, stores them in Spotd storage and returns their URLs with small previews. Each slide is { template, …fields } as listed by asset_templates. It does not post anything.',
  inputSchema: {
    type: 'object',
    properties: {
      slides: {
        type: 'array', minItems: 1, maxItems: MAX_SLIDES,
        items: { type: 'object', description: 'One slide: { template, tag?, theme?, size?, font_color?, …template fields, image_url? }' },
      },
      format: { type: 'string', enum: ['png', 'jpeg'], description: 'Default png. Use jpeg for Instagram.' },
      include_previews: { type: 'boolean', description: 'Return small previews you can look at. Default true.' },
    },
    required: ['slides'],
    additionalProperties: false,
  },
  annotations: WRITE_DRAFT,
  scope: 'draft',
  async run(args, db, ctx) {
    if (!Array.isArray(args.slides) || !args.slides.length) throw new ToolError('slides must be a list of 1 to 10 slides');
    if (args.slides.length > MAX_SLIDES) throw new ToolError(`At most ${MAX_SLIDES} slides per call`);
    args.slides.forEach((s, i) => {
      try { slideToInputs(s); } catch (e) {
        if (e instanceof SlideError) throw new ToolError(`Slide ${i + 1}: ${e.message}`);
        throw e;
      }
    });
    const format = args.format === 'jpeg' ? 'jpeg' : 'png';
    const out = await ctx.render({ slides: args.slides, format });
    const images = (out.images || []).map((im, i) => {
      const warnings = [];
      if (im.failed_images && im.failed_images.length) warnings.push(`These images didn't load, so the slide shows the plain background: ${im.failed_images.join(', ')}`);
      const fit = im.fit;
      if (fit && fit.clipped) warnings.push(`The details were too long to fit even at ${fit.details_px}px, so their end is cut off with "…". Shorten the details and render again.`);
      else if (fit && fit.shrunk) warnings.push(`The details were shrunk from ${fit.requested_px}px to ${fit.details_px}px (${fit.lines} lines) so all of it fits.`);
      return {
        slide: i + 1, url: im.url, width: im.width, height: im.height, format: im.format, bytes: im.bytes,
        ...(fit ? { details_fit: { px: fit.details_px, lines: fit.lines, shrunk: fit.shrunk, clipped: fit.clipped } } : {}),
        ...(warnings.length ? { warning: warnings.join(' ') } : {}),
      };
    });
    const previews = args.include_previews === false ? [] : (out.images || []).map(im => im.preview_jpeg_base64).filter(Boolean);
    return {
      __summary: { images, stored_in: 'spotd-content/social/', note: 'Stored only. Nothing was posted.' },
      __content: previews.map(data => ({ type: 'image', data, mimeType: 'image/jpeg' })),
    };
  },
};

// ── Email tools ─────────────────────────────────────────────────────────────

// Friendly argument → builder field id.
const EMAIL_FIELDS = {
  subject: 'eb-subject', preview_text: 'eb-preview', badge: 'eb-badge',
  logo_url: 'eb-logo-url', logo_height: 'eb-logo-height', logo_width: 'eb-logo-width',
  hero_eyebrow: 'eb-hero-eyebrow', hero_headline: 'eb-hero-headline', hero_body: 'eb-hero-body', hero_image_url: 'eb-hero-img',
  cta_headline: 'eb-cta-headline', cta_button: 'eb-cta-btn', cta_url: 'eb-cta-url',
  footer_text: 'eb-footer-text', footer_company: 'eb-footer-company', footer_tagline: 'eb-footer-tagline',
};
const URL_FIELDS = new Set(['logo_url', 'hero_image_url', 'cta_url']);
const SECTION_KEYS = { label: 'label', title: 'title', meta: 'meta', body: 'body', image_url: 'imageUrl', emoji1: 'emoji1', deal1: 'deal1', emoji2: 'emoji2', deal2: 'deal2' };

// '' clears; otherwise https or a Loops merge tag like {{venue1_photo}}.
function emailUrl(v, name) {
  const s = str(v, 2000, name);
  if (s === undefined || s === '') return s;
  if (/^\{\{[a-zA-Z0-9_]+\}\}$/.test(s) || isHttpsUrl(s)) return s;
  throw new ToolError(`${name} must be an https URL or a {{merge_tag}}`);
}

function toFriendly(payload) {
  const fields = (payload && payload.fields) || {};
  const out = {};
  for (const [k, id] of Object.entries(EMAIL_FIELDS)) out[k] = fields[id] ?? '';
  out.sections = ((payload && payload.sections) || []).map(s => {
    const o = {};
    for (const [k, src] of Object.entries(SECTION_KEYS)) o[k] = s[src] ?? '';
    return o;
  });
  return out;
}

function cityName(slugStr) {
  return String(slugStr || '').split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

async function sectionsFromVenues(db, ids) {
  if (!Array.isArray(ids) || !ids.length) throw new ToolError('venue_ids must be a list of venue ids');
  if (ids.length > MAX_SECTIONS) throw new ToolError(`At most ${MAX_SECTIONS} venues`);
  ids.forEach(id => { if (!UUID_RE.test(String(id))) throw new ToolError(`${id} is not a venue id`); });
  const rows = await db.select(`venues?id=in.(${ids.join(',')})&select=id,name,neighborhood,city_slug,deals,photo_url`);
  const byId = new Map(rows.map(r => [r.id, r]));
  const missing = ids.filter(id => !byId.has(id));
  if (missing.length) throw new ToolError(`No venue with id ${missing.join(', ')}`);
  return ids.map((id, i) => {
    const v = byId.get(id);
    const deals = Array.isArray(v.deals) ? v.deals.filter(Boolean) : [];
    return {
      label: `Spot #${i + 1}`,
      title: v.name || '',
      meta: [v.neighborhood, cityName(v.city_slug)].filter(Boolean).join(' · '),
      body: '',
      imageUrl: v.photo_url || '',
      emoji1: '🍺', deal1: deals[0] || '',
      emoji2: '🍴', deal2: deals[1] || '',
    };
  });
}

function sectionsFromArgs(list) {
  if (!Array.isArray(list)) throw new ToolError('sections must be a list');
  if (list.length > MAX_SECTIONS) throw new ToolError(`At most ${MAX_SECTIONS} sections`);
  return list.map((s, i) => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new ToolError(`sections[${i}] must be an object`);
    const unknown = Object.keys(s).filter(k => !(k in SECTION_KEYS));
    if (unknown.length) throw new ToolError(`sections[${i}] doesn't take ${unknown.join(', ')}. It takes: ${Object.keys(SECTION_KEYS).join(', ')}`);
    const o = { label: `Spot #${i + 1}`, title: '', meta: '', body: '', imageUrl: '', emoji1: '', deal1: '', emoji2: '', deal2: '' };
    for (const [k, dst] of Object.entries(SECTION_KEYS)) {
      if (s[k] === undefined || s[k] === null) continue;
      o[dst] = k === 'image_url' ? emailUrl(s[k], `sections[${i}].image_url`) : str(s[k], k === 'body' ? 1500 : 300, `sections[${i}].${k}`);
    }
    return o;
  });
}

async function listTemplates(db) {
  return db.select('email_templates?select=id,name,description,updated_at,last_used_at,source:payload->>source&order=updated_at.desc&limit=500');
}

async function findTemplate(db, ref) {
  const r = str(ref, 200, 'template');
  if (!r) throw new ToolError('Give a template id or name');
  if (UUID_RE.test(r)) {
    const rows = await db.select(`email_templates?id=eq.${r}&select=id,name,description,payload,updated_at`);
    if (!rows.length) throw new ToolError('No email template with that id');
    return rows[0];
  }
  const all = await listTemplates(db);
  const hit = all.find(t => String(t.name).toLowerCase() === r.toLowerCase());
  if (!hit) throw new ToolError(`No email template named "${r}". Saved: ${all.map(t => t.name).join(', ') || 'none'}`);
  const rows = await db.select(`email_templates?id=eq.${hit.id}&select=id,name,description,payload,updated_at`);
  return rows[0];
}

async function emailPreview(ctx, payload) {
  try {
    const out = await ctx.render({ email_html: buildEmailPreviewHtml(payload) });
    return out && out.preview_jpeg_base64 ? [{ type: 'image', data: out.preview_jpeg_base64, mimeType: 'image/jpeg' }] : [];
  } catch (e) {
    return [{ type: 'text', text: `Preview image unavailable: ${(e && e.message) || e}` }];
  }
}

const email_template_list = {
  name: 'email_template_list',
  title: 'Email Builder templates',
  description: 'Lists the templates saved in the admin Email Builder (name, last edit, and whether this MCP made it).',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: READ_ONLY,
  scope: 'read',
  async run(args, db) {
    const rows = await listTemplates(db);
    return { count: rows.length, templates: rows.map(t => ({ id: t.id, name: t.name, description: t.description, updated_at: t.updated_at, last_used_at: t.last_used_at, made_by_mcp: t.source === 'mcp' })) };
  },
};

const email_template_get = {
  name: 'email_template_get',
  title: 'Open an Email Builder template',
  description: 'Returns one saved Email Builder template as plain fields and sections, plus its Loops-ready MJML. Optionally a preview image.',
  inputSchema: {
    type: 'object',
    properties: {
      template: { type: 'string', description: 'Template id or exact name.' },
      include_mjml: { type: 'boolean', description: 'Default true.' },
      include_preview: { type: 'boolean', description: 'Return a preview image. Default false.' },
    },
    required: ['template'],
    additionalProperties: false,
  },
  annotations: READ_ONLY,
  scope: 'read',
  async run(args, db, ctx) {
    const t = await findTemplate(db, args.template);
    const summary = {
      id: t.id, name: t.name, description: t.description, updated_at: t.updated_at,
      made_by_mcp: !!(t.payload && t.payload.source === 'mcp'),
      ...toFriendly(t.payload),
      ...(args.include_mjml === false ? {} : { mjml: buildEmailMjml(t.payload) }),
    };
    if (!args.include_preview) return summary;
    return { __summary: summary, __content: await emailPreview(ctx, t.payload) };
  },
};

const emailProps = Object.fromEntries(Object.keys(EMAIL_FIELDS).map(k => [k, { type: 'string' }]));

const email_draft = {
  name: 'email_draft',
  title: 'Draft an email in the Email Builder',
  description:
    'Saves a draft email as an Email Builder template, so it opens in Admin → Email Builder → Saved Templates → Load, ready to export for Loops. Start from base_template (an existing template) or the builder\'s defaults, then set any fields. Sections: pass sections, or venue_ids to fill one section per venue from its listing (name, area, first two deals, photo). Returns the MJML and a preview image. It never sends anything; it only overwrites templates this MCP made.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Template name, as it will show in the builder.' },
      description: { type: 'string' },
      base_template: { type: 'string', description: 'Start from this saved template (id or name). It is copied, not changed.' },
      ...emailProps,
      sections: {
        type: 'array', maxItems: MAX_SECTIONS,
        items: { type: 'object', description: '{ label, title, meta, body, image_url, emoji1, deal1, emoji2, deal2 }' },
      },
      venue_ids: { type: 'array', maxItems: MAX_SECTIONS, items: { type: 'string' }, description: 'One section per venue, in this order.' },
      include_preview: { type: 'boolean', description: 'Default true.' },
    },
    required: ['name'],
    additionalProperties: false,
  },
  annotations: WRITE_DRAFT,
  scope: 'draft',
  async run(args, db, ctx) {
    const name = str(args.name, 120, 'name');
    if (!name || !name.trim()) throw new ToolError('name is required');
    if (args.sections && args.venue_ids) throw new ToolError('Give sections or venue_ids, not both');

    let fields = { ...EB_DEFAULT_FIELDS };
    let sections = EB_DEFAULT_SECTIONS.map(s => ({ ...s }));
    let baseName = null;
    if (args.base_template) {
      const base = await findTemplate(db, args.base_template);
      baseName = base.name;
      fields = { ...EB_DEFAULT_FIELDS, ...((base.payload && base.payload.fields) || {}) };
      sections = Array.isArray(base.payload && base.payload.sections) ? base.payload.sections.map(s => ({ ...s })) : [];
    }
    for (const [k, id] of Object.entries(EMAIL_FIELDS)) {
      if (args[k] === undefined || args[k] === null) continue;
      fields[id] = URL_FIELDS.has(k) ? emailUrl(args[k], k) : str(args[k], k === 'hero_body' ? 2000 : 300, k);
    }
    if (args.sections) sections = sectionsFromArgs(args.sections);
    if (args.venue_ids) sections = await sectionsFromVenues(db, args.venue_ids);

    // Keep the builder's own field set and order.
    const ordered = {};
    for (const id of EB_FIELD_IDS) ordered[id] = fields[id] ?? '';
    const payload = { version: 1, fields: ordered, sections, source: 'mcp', drafted_at: new Date().toISOString() };

    const all = await listTemplates(db);
    const clash = all.find(t => String(t.name).toLowerCase() === name.trim().toLowerCase());
    let row, action;
    if (clash) {
      if (clash.source !== 'mcp') {
        throw new ToolError(`"${clash.name}" was saved in the Email Builder, so I won't overwrite it. Pick another name, or pass base_template: "${clash.name}" to start from a copy.`);
      }
      [row] = await db.write('PATCH', `email_templates?id=eq.${clash.id}`, {
        name: name.trim(), description: str(args.description, 300, 'description') ?? clash.description ?? null,
        payload, updated_at: new Date().toISOString(),
      }, 'Template update');
      action = 'updated';
    } else {
      [row] = await db.write('POST', 'email_templates', {
        name: name.trim(), description: str(args.description, 300, 'description') ?? null, payload,
      }, 'Template save');
      action = 'created';
    }

    const summary = {
      template_id: row && row.id, name: name.trim(), action,
      started_from: baseName || 'builder defaults',
      subject: payload.fields['eb-subject'],
      sections: sections.map(s => s.title),
      open_in_builder: `Admin → Tools → Email Builder → Saved Templates → "${name.trim()}" → Load. Then Export MJML (.zip) and upload it in Loops.`,
      mjml: buildEmailMjml(payload),
      note: 'Saved as a draft template only. Nothing was sent.',
    };
    if (args.include_preview === false) return summary;
    return { __summary: summary, __content: await emailPreview(ctx, payload) };
  },
};

export const DRAFT_TOOLS = [
  asset_templates,
  asset_image_upload,
  asset_render,
  email_template_list,
  email_template_get,
  email_draft,
];
