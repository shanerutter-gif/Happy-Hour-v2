// Headless-Chromium rendering for the admin MCP (Node only; used by
// api/render-asset.js). Loads the Asset Generator page that
// api/_lib/asset-page.js cuts out of admin.html, fills its inputs the way a
// person would, and screenshots the 1080×1350 canvas.
//
// `launch` is injected so tests can start a local Chromium.

import { ASSET_SIZE } from './asset-page.js';

const SETTLE_MS = 15000;

// Only https, data: and about: requests may leave the page.
async function lockNetwork(page) {
  await page.setRequestInterception(true);
  page.on('request', r => {
    const u = r.url();
    if (u.startsWith('https://') || u.startsWith('data:') || u.startsWith('about:')) r.continue();
    else r.abort();
  });
}

// Runs in the page: reset every input to its default, then fill this slide.
function applySlide(s) {
  /* global switchAssetType, updateAssetPreview, _agImgData */
  if (!window.__agDefaults) {
    window.__agDefaults = {};
    document.querySelectorAll('#page-assets input, #page-assets textarea, #page-assets select').forEach(el => {
      if (el.id && el.type !== 'file') window.__agDefaults[el.id] = el.value;
    });
  }
  for (const [id, v] of Object.entries(window.__agDefaults)) {
    const el = document.getElementById(id);
    if (el) el.value = v;
  }
  const type = document.getElementById('ag-type');
  type.value = s.template;
  switchAssetType(); // also resets the tag to this template's default
  for (const [id, v] of Object.entries(s.values)) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (el.tagName === 'SELECT' && ![...el.options].some(o => o.value === v)) {
      const o = document.createElement('option');
      o.value = v; o.textContent = v;
      el.appendChild(o);
    }
    el.value = v;
  }
  for (const k of [1, 2, 'event', 'carousel']) _agImgData[k] = s.images[k] || null;
  updateAssetPreview();
  return Object.values(s.images);
}

// Runs in the page: wait for fonts, images (incl. CSS backgrounds) and, on a
// dark theme, the white logo the admin JS builds from the coral one.
async function settle(args) {
  const { urls, wantWhiteLogo, timeoutMs } = args;
  const deadline = Date.now() + timeoutMs;
  const failed = [];
  await document.fonts.ready;
  await Promise.all(urls.map(u => new Promise(res => {
    const im = new Image();
    im.onload = () => res();
    im.onerror = () => { failed.push(u); res(); };
    im.src = u;
  })));
  if (wantWhiteLogo) {
    // eslint-disable-next-line no-undef
    while (typeof _agWhiteLogoSrc === 'undefined' || !_agWhiteLogoSrc) {
      if (Date.now() > deadline) break;
      await new Promise(r => setTimeout(r, 100));
    }
    updateAssetPreview(); // eslint-disable-line no-undef
  }
  // Lay out again with the real fonts so the event-details fit measures true.
  updateAssetPreview(); // eslint-disable-line no-undef
  const imgs = [...document.querySelectorAll('#ag-canvas img')].filter(i => i.offsetParent !== null && i.getAttribute('src'));
  await Promise.all(imgs.map(i => (i.complete ? null : new Promise(r => { i.onload = i.onerror = r; }))));
  await document.fonts.ready;
  return { failed, fit: window.__agFit || null };
}

export async function renderSlides({ doc, slides, format = 'png', previewScale = 0.3, launch }) {
  const browser = await launch();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 1500, deviceScaleFactor: 1 });
    await lockNetwork(page);
    await page.setContent(doc, { waitUntil: 'networkidle0', timeout: SETTLE_MS });
    await page.waitForFunction(() => window.__agReady === true && typeof window.updateAssetPreview === 'function', { timeout: SETTLE_MS });

    const out = [];
    for (const s of slides) {
      const urls = await page.evaluate(applySlide, s);
      const dark = (s.theme === 'charcoal' || s.theme === 'coral') && s.template !== 'event-big';
      const { failed, fit } = await page.evaluate(settle, { urls, wantWhiteLogo: dark, timeoutMs: 5000 });
      const el = await page.$('#ag-canvas');
      const box = await el.boundingBox();
      if (!box || Math.round(box.width) !== ASSET_SIZE.width || Math.round(box.height) !== ASSET_SIZE.height) {
        throw new Error(`Canvas is ${box && Math.round(box.width)}×${box && Math.round(box.height)}, expected ${ASSET_SIZE.width}×${ASSET_SIZE.height}`);
      }
      const image = await el.screenshot(format === 'jpeg' ? { type: 'jpeg', quality: 92 } : { type: 'png' });
      const preview = await page.screenshot({ type: 'jpeg', quality: 70, clip: { x: box.x, y: box.y, width: box.width, height: box.height, scale: previewScale } });
      out.push({ image: Buffer.from(image), preview: Buffer.from(preview), failed_images: failed, fit });
    }
    return out;
  } finally {
    await browser.close().catch(() => {});
  }
}

// Screenshot an email preview (the Email Builder's preview HTML) at 600px.
export async function renderEmailPreview({ html, launch, previewScale = 0.6 }) {
  const browser = await launch();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 600, height: 900, deviceScaleFactor: 1 });
    await lockNetwork(page);
    const doc = `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;700&display=swap" rel="stylesheet">
<style>body{margin:0;background:#EDE7DD}#frame{width:600px;margin:0 auto;background:#fff}</style></head>
<body><div id="frame">${html}</div></body></html>`;
    await page.setContent(doc, { waitUntil: 'networkidle0', timeout: SETTLE_MS });
    await page.evaluate(async () => { await document.fonts.ready; });
    const el = await page.$('#frame');
    const box = await el.boundingBox();
    const height = Math.min(box.height, 4000);
    const shot = await page.screenshot({ type: 'jpeg', quality: 70, clip: { x: box.x, y: box.y, width: box.width, height, scale: previewScale } });
    return Buffer.from(shot);
  } finally {
    await browser.close().catch(() => {});
  }
}
