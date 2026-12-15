// api/render-asset.js — Node serverless function (NOT Edge): headless Chromium
// can't run on the Edge runtime.
//
// Renders Asset Generator slides to finished 1080×1350 images for the admin
// MCP (api/mcp.js → asset_render), and email previews for email_draft.
// Only the MCP calls it.
//
// POST /api/render-asset
//   { slides: [<slide>, …], format: 'png'|'jpeg' }   → uploads each image to
//       the spotd-content bucket under social/<date>/ and returns
//       { images: [{ url, path, width, height, bytes, format, preview_jpeg_base64, failed_images }] }
//   { email_html: '<…>' }                              → { preview_jpeg_base64 }
//
// Slides use the friendly fields from api/_lib/asset-page.js and are checked
// again here. The templates come from admin.html itself (same deploy), so a
// server render matches the portal's Download PNG.
//
// Auth: Authorization: Bearer ${MCP_ADMIN_KEY}, constant time.
// Env: MCP_ADMIN_KEY, SUPABASE_URL + SUPABASE_SERVICE_KEY (or the _ROLE_ pair).
// Uses @sparticuz/chromium + puppeteer-core (approved by Shane, Dec 15 2026).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildRenderDocument, slideToInputs, SlideError, ASSET_SIZE } from './_lib/asset-page.js';
import { renderSlides, renderEmailPreview } from './_lib/asset-render.js';
import { keyMatches, MIN_KEY_LENGTH } from './_lib/mcp-auth.js';

const MAX_SLIDES = 10;
const ADMIN_SOURCE = 'https://api.github.com/repos/shanerutter-gif/Happy-Hour-v2/contents/admin.html?ref=main';
const BUCKET = 'spotd-content';

let _doc = null;
let _docAt = 0;

async function renderDocument() {
  if (_doc && Date.now() - _docAt < 10 * 60 * 1000) return _doc;
  let html = null;
  // Prefer the admin.html shipped with this deploy (vercel.json includeFiles).
  for (const p of [join(process.cwd(), 'admin.html')]) {
    try { html = readFileSync(p, 'utf8'); break; } catch {}
  }
  if (!html) {
    const r = await fetch(ADMIN_SOURCE, { headers: { Accept: 'application/vnd.github.raw', 'User-Agent': 'spotd-render-asset' } });
    if (!r.ok) throw new Error(`admin.html unavailable (HTTP ${r.status})`);
    html = await r.text();
  }
  _doc = buildRenderDocument(html);
  _docAt = Date.now();
  return _doc;
}

async function launchChromium() {
  const [{ default: chromium }, { default: puppeteer }] = await Promise.all([
    import('@sparticuz/chromium'),
    import('puppeteer-core'),
  ]);
  return puppeteer.launch({
    args: chromium.args,
    executablePath: await chromium.executablePath(),
    headless: true,
  });
}

function pacificDay(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

async function upload(env, path, buf, contentType) {
  const r = await fetch(`${env.url}/storage/v1/object/${BUCKET}/${path}`, {
    method: 'POST',
    headers: { apikey: env.key, Authorization: `Bearer ${env.key}`, 'Content-Type': contentType, 'x-upsert': 'false', 'cache-control': '3600' },
    body: buf,
  });
  if (!r.ok) {
    let t = '';
    try { t = (await r.text()).slice(0, 200); } catch {}
    throw new Error(`Image upload failed (HTTP ${r.status}) ${t}`);
  }
  return `${env.url}/storage/v1/object/public/${BUCKET}/${path}`;
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

export default async function handler(req, res, deps = {}) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const expected = process.env.MCP_ADMIN_KEY || '';
  if (expected.length < MIN_KEY_LENGTH) return res.status(503).json({ error: 'Renderer is not configured' });
  const auth = String(req.headers.authorization || '');
  const presented = auth.replace(/^Bearer\s+/i, '').trim();
  if (!(await keyMatches(presented, expected))) return res.status(401).json({ error: 'Unauthorized' });

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { return res.status(400).json({ error: 'Invalid JSON' }); }
  }
  if (!body || typeof body !== 'object') return res.status(400).json({ error: 'Invalid JSON' });

  const launch = deps.launch || launchChromium;

  try {
    if (typeof body.email_html === 'string') {
      if (body.email_html.length > 200000) return res.status(400).json({ error: 'email_html too large' });
      const shot = await (deps.renderEmailPreview || renderEmailPreview)({ html: body.email_html, launch });
      return res.status(200).json({ preview_jpeg_base64: shot.toString('base64') });
    }

    if (!Array.isArray(body.slides) || !body.slides.length) return res.status(400).json({ error: 'slides is required' });
    if (body.slides.length > MAX_SLIDES) return res.status(400).json({ error: `At most ${MAX_SLIDES} slides per call` });
    const format = body.format === 'jpeg' ? 'jpeg' : 'png';
    let slides;
    try { slides = body.slides.map(slideToInputs); } catch (e) {
      if (e instanceof SlideError) return res.status(400).json({ error: e.message });
      throw e;
    }

    const env = deps.env || (() => {
      const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
      const key = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
      return url && key ? { url: url.replace(/\/+$/, ''), key } : null;
    })();
    if (!env) return res.status(500).json({ error: 'Missing Supabase env vars' });

    const doc = deps.doc || await renderDocument();
    const shots = await (deps.renderSlides || renderSlides)({ doc, slides, format, launch });

    const day = pacificDay();
    const batch = crypto.randomUUID().slice(0, 8);
    const ext = format === 'jpeg' ? 'jpg' : 'png';
    const put = deps.upload || upload;
    const images = [];
    for (let i = 0; i < shots.length; i++) {
      const path = `social/${day}/${batch}-${String(i + 1).padStart(2, '0')}-${slides[i].template}.${ext}`;
      const url = await put(env, path, shots[i].image, format === 'jpeg' ? 'image/jpeg' : 'image/png');
      images.push({
        url, path, format,
        width: ASSET_SIZE.width, height: ASSET_SIZE.height,
        bytes: shots[i].image.length,
        failed_images: shots[i].failed_images,
        ...(shots[i].fit ? { fit: shots[i].fit } : {}),
        preview_jpeg_base64: shots[i].preview.toString('base64'),
      });
    }
    return res.status(200).json({ images });
  } catch (e) {
    console.error('[render-asset]', e);
    return res.status(500).json({ error: 'Render failed: ' + String((e && e.message) || e).slice(0, 300) });
  }
}
