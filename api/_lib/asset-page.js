// Asset Generator, server-side — the template catalog the admin MCP exposes,
// and the page the headless renderer (api/render-asset.js) loads.
//
// There is ONE copy of the Asset Generator: the "page-assets" tab in
// admin.html (markup, CSS and the updateAssetPreview() JS). The renderer does
// not re-implement the templates. buildRenderDocument() cuts that tab, its CSS
// and its JS out of admin.html and wraps them in a bare page, so a server
// render is the same canvas the portal's "Download PNG" captures. If those
// markers move, buildRenderDocument() throws and tests/admin-mcp-drafts
// fails — update the markers here.
//
// The catalog below maps friendly field names to the tab's input ids. The
// test checks it against admin.html (template list, select options).

const MARKERS = {
  pageStart: '<div class="page" id="page-assets">',
  pageEnd: '<!-- EMAIL BUILDER PAGE -->',
  jsStart: '// ── ASSET GENERATOR',
  jsEnd: '// Load html2canvas on demand',
};

export const ASSET_SIZE = { width: 1080, height: 1350 };

// Select options, as in admin.html.
export const THEMES = ['charcoal', 'cream', 'coral'];
export const HEADLINE_SIZES = ['80', '100', '120', '140', '160'];
export const TAG_SIZES = ['22', '28', '36', '44'];
export const OR_SIZES = ['28', '36', '48', '60'];
export const FACTS_SIZES = ['48', '54'];
export const FONT_COLORS = {
  auto: '', cream: '#F5EFE6', white: '#FFFFFF', charcoal: '#2A1F14',
  coral: '#FF6B4A', amber: '#E8943A', black: '#000000',
};

// Image slots map to keys of _agImgData in the admin JS.
// field name → { id, kind }. kind: text | html (rendered with innerHTML, so
// escaped first) | list (array → one per line) | select (value from options).
export const ASSET_TEMPLATES = {
  standard: {
    label: 'Standard',
    about: 'Tag, a big headline (line breaks allowed) and a subtitle.',
    fields: { headline: { id: 'ag-headline', kind: 'html' }, subtitle: { id: 'ag-subtitle' } },
    images: {},
    uses_size: true,
  },
  'this-or-that': {
    label: 'This or That',
    about: 'Two options side by side with a photo each and "OR" between them.',
    fields: {
      option1: { id: 'ag-tot-option1' }, option2: { id: 'ag-tot-option2' },
      tag_size: { id: 'ag-tag-size', kind: 'select', options: TAG_SIZES },
      or_size: { id: 'ag-or-size', kind: 'select', options: OR_SIZES },
    },
    images: { image1_url: 1, image2_url: 2 },
    uses_size: true,
  },
  top5: {
    label: 'Top 5',
    about: 'A list title and up to 10 numbered items.',
    fields: { list_title: { id: 'ag-list-title' }, items: { id: 'ag-list-items', kind: 'list' } },
    images: {},
  },
  quote: {
    label: 'Quote / Tip',
    about: 'A quote and its attribution.',
    fields: { quote: { id: 'ag-quote-text' }, attribution: { id: 'ag-quote-attr' } },
    images: {},
  },
  event: {
    label: 'Event Promo',
    about: 'Full-bleed photo, date badge, event title, venue line and details.',
    fields: {
      date: { id: 'ag-event-date' }, title: { id: 'ag-event-title' },
      venue: { id: 'ag-event-venue' }, details: { id: 'ag-event-detail' },
    },
    images: { image_url: 'event' },
    uses_size: true,
    no_tag: true,
  },
  'event-big': {
    label: 'Event Promo — Big Type',
    about: 'Like Event Promo with a kicker pill (the date field) and big 2-line details.',
    fields: {
      date: { id: 'ag-event-date' }, title: { id: 'ag-event-title' },
      venue: { id: 'ag-event-venue' }, details: { id: 'ag-event-detail' },
      facts_size: { id: 'ag-facts-size', kind: 'select', options: FACTS_SIZES },
    },
    images: { image_url: 'event' },
    uses_size: true,
    no_tag: true,
  },
  stat: {
    label: 'Stat / Did You Know',
    about: 'A big number, its label and one line of context.',
    fields: { number: { id: 'ag-stat-number' }, label: { id: 'ag-stat-label' }, context: { id: 'ag-stat-context' } },
    images: {},
  },
  carousel: {
    label: 'Carousel Cover',
    about: 'Photo background, a small line above, a big main title (line breaks allowed) and a call to action.',
    fields: { pre: { id: 'ag-carousel-pre' }, main: { id: 'ag-carousel-main', kind: 'html' }, cta: { id: 'ag-carousel-cta' } },
    images: { image_url: 'carousel' },
    uses_size: true,
    no_tag: true,
  },
};

const COMMON = ['template', 'tag', 'theme', 'size', 'font_color'];
const MAX_TEXT = 400;
const MAX_ITEMS = 10;

export class SlideError extends Error {}

function escHtmlText(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function text(v, name) {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' && typeof v !== 'number') throw new SlideError(`${name} must be text`);
  return String(v).slice(0, MAX_TEXT);
}

export function isHttpsUrl(v) {
  if (typeof v !== 'string' || v.length > 2000) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !!u.hostname;
  } catch { return false; }
}

// One slide (friendly fields) → { template, values: {inputId: value}, images: {key: url} }.
export function slideToInputs(slide) {
  if (!slide || typeof slide !== 'object' || Array.isArray(slide)) throw new SlideError('Each slide must be an object');
  const template = slide.template;
  const def = ASSET_TEMPLATES[template];
  if (!def) throw new SlideError(`template must be one of: ${Object.keys(ASSET_TEMPLATES).join(', ')}`);

  const allowed = new Set([...COMMON, ...Object.keys(def.fields), ...Object.keys(def.images)]);
  const unknown = Object.keys(slide).filter(k => !allowed.has(k));
  if (unknown.length) {
    throw new SlideError(`${template} doesn't take ${unknown.join(', ')}. It takes: ${[...allowed].filter(k => k !== 'template').join(', ')}`);
  }

  const values = {};
  if (slide.tag !== undefined) values['ag-tag'] = text(slide.tag, 'tag');
  if (slide.theme !== undefined) {
    if (!THEMES.includes(slide.theme)) throw new SlideError(`theme must be one of: ${THEMES.join(', ')}`);
    values['ag-bg'] = slide.theme;
  }
  if (slide.size !== undefined) {
    const s = String(slide.size);
    if (!HEADLINE_SIZES.includes(s)) throw new SlideError(`size must be one of: ${HEADLINE_SIZES.join(', ')}`);
    values['ag-size'] = s;
  }
  if (slide.font_color !== undefined) {
    const key = String(slide.font_color).toLowerCase();
    if (!(key in FONT_COLORS)) throw new SlideError(`font_color must be one of: ${Object.keys(FONT_COLORS).join(', ')}`);
    values['ag-font-color'] = FONT_COLORS[key];
  }

  for (const [name, f] of Object.entries(def.fields)) {
    const v = slide[name];
    if (v === undefined || v === null) continue;
    if (f.kind === 'list') {
      if (!Array.isArray(v)) throw new SlideError(`${name} must be a list`);
      if (v.length > MAX_ITEMS) throw new SlideError(`${name} takes at most ${MAX_ITEMS} items`);
      values[f.id] = v.map((x, i) => text(x, `${name}[${i}]`).replace(/\s*\n\s*/g, ' ')).join('\n');
    } else if (f.kind === 'select') {
      const s = String(v);
      if (!f.options.includes(s)) throw new SlideError(`${name} must be one of: ${f.options.join(', ')}`);
      values[f.id] = s;
    } else if (f.kind === 'html') {
      // These two fields go through innerHTML in admin.html (to turn line
      // breaks into <br>), so escape them here; the canvas shows the text as typed.
      values[f.id] = escHtmlText(text(v, name));
    } else {
      values[f.id] = text(v, name);
    }
  }

  const images = {};
  for (const [name, key] of Object.entries(def.images)) {
    const v = slide[name];
    if (v === undefined || v === null || v === '') continue;
    if (!isHttpsUrl(v)) throw new SlideError(`${name} must be an https image URL (upload one with asset_image_upload)`);
    // The admin JS writes url(<this>) without quotes, so these must be escaped.
    images[key] = v.replace(/[()'"\s]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
  }
  return { template, values, images, theme: values['ag-bg'] || 'cream' };
}

// Catalog for the asset_templates tool.
export function templateCatalog() {
  return Object.entries(ASSET_TEMPLATES).map(([key, d]) => ({
    template: key,
    label: d.label,
    about: d.about,
    fields: [
      ...(d.no_tag ? [] : ['tag']),
      ...Object.entries(d.fields).map(([n, f]) => (f.kind === 'select' ? `${n} (${f.options.join('|')})` : f.kind === 'list' ? `${n} (list of up to ${MAX_ITEMS})` : n)),
      ...Object.keys(d.images).map(n => `${n} (https image URL)`),
    ],
    uses_headline_size: !!d.uses_size,
  }));
}

function between(src, start, end, label) {
  const a = src.indexOf(start);
  const b = a < 0 ? -1 : src.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error(`Asset Generator ${label} not found in admin.html; update api/_lib/asset-page.js`);
  return src.slice(a, b);
}

// admin.html → a standalone page holding only the Asset Generator canvas,
// its inputs (hidden) and its JS.
export function buildRenderDocument(adminHtml) {
  if (typeof adminHtml !== 'string' || !adminHtml) throw new Error('admin.html is empty');
  const styleStart = adminHtml.indexOf('<style>');
  const styleEnd = adminHtml.indexOf('</style>', styleStart);
  if (styleStart < 0 || styleEnd < 0) throw new Error('admin.html <style> not found');
  const css = adminHtml.slice(styleStart + 7, styleEnd);
  const fonts = (adminHtml.match(/<link [^>]*href="https:\/\/fonts\.googleapis\.com\/css2[^"]*"[^>]*>/g) || []).join('\n');
  const markup = between(adminHtml, MARKERS.pageStart, MARKERS.pageEnd, 'tab markup');
  const js = between(adminHtml, MARKERS.jsStart, MARKERS.jsEnd, 'script');
  const esc = adminHtml.match(/function escHtml\(s\) \{[^\n]*\}/);
  if (!esc) throw new Error('escHtml() not found in admin.html');

  return `<!doctype html>
<html><head><meta charset="utf-8">
${fonts}
<style>${css}</style>
<style>
  body { margin:0; background:#fff; }
  #page-assets { display:block !important; padding:0 !important; margin:0 !important; }
  #page-assets .page-title, #page-assets .page-sub, #page-assets .asset-gen-toolbar { display:none !important; }
  .asset-preview-area { overflow:visible !important; padding:0 !important; border:0 !important; background:none !important; min-height:0 !important; }
  #ag-canvas-wrap { transform:none !important; box-shadow:none !important; }
</style>
</head><body>
${markup}
<script>
${esc[0]}
${js}
window.__agReady = true;
</script>
</body></html>`;
}
