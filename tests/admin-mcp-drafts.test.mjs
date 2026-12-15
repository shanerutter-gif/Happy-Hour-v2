// Admin MCP draft tools: Asset Generator rendering + slide backgrounds, and
// Email Builder templates. Checks the server copies against admin.html, the
// tools against a mocked Supabase + renderer, and api/render-asset.js.
// RENDER_E2E=1 also draws real slides with headless Chromium (Linux only).
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let pass = 0, fail = 0; const failures = [];
const check = (name, ok) => { if (ok) pass++; else { fail++; failures.push(name); } };

const admin = readFileSync('admin.html', 'utf8');
const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));

const eb = await import('../api/_lib/email-builder.js');
const ap = await import('../api/_lib/asset-page.js');
const dt = await import('../api/_lib/mcp-draft-tools.js');

// ── Email Builder parity with admin.html ──
function grab(name) {
  const i = admin.indexOf(`  function ${name}() {`);
  let j = i, depth = 0, started = false;
  for (;; j++) {
    const c = admin[j];
    if (c === '{') { depth++; started = true; }
    else if (c === '}') { depth--; if (started && depth === 0) break; }
  }
  return admin.slice(i, j + 1);
}
const escSrc = admin.match(/function escHtml\(s\) \{[^\n]*\}/)[0];
const escMlSrc = admin.match(/function escHtmlMultiline\(s\) \{[\s\S]*?\n  \}/)[0];
function adminOutputs(payload) {
  const fields = payload.fields;
  const els = {};
  const document = { getElementById: id => (id in fields ? { value: fields[id] } : (id === 'eb-preview-frame' ? (els[id] ||= {}) : null)) };
  const sandbox = { document, _ebSections: payload.sections };
  vm.createContext(sandbox);
  vm.runInContext(`${escSrc}\n${escMlSrc}\n${grab('ebRender')}\n${grab('ebGenerateMjml')}\nthis.__html = (ebRender(), document.getElementById('eb-preview-frame').innerHTML); this.__mjml = ebGenerateMjml();`, sandbox);
  return { html: sandbox.__html, mjml: sandbox.__mjml };
}
const payloads = [
  { fields: { ...eb.EB_DEFAULT_FIELDS }, sections: eb.EB_DEFAULT_SECTIONS },
  { fields: { ...eb.EB_DEFAULT_FIELDS, 'eb-logo-url': '', 'eb-hero-img': 'https://x.test/a.jpg', 'eb-hero-body': 'Line 1\nLine <2> & "3"', 'eb-badge': 'Weekly' },
    sections: [{ label: 'A&B', title: 'Bar "One"', meta: 'Gaslamp · San Diego', body: 'Hi\nthere', imageUrl: 'https://x.test/b.jpg', emoji1: '🍺', deal1: '$5 <wells>', emoji2: '', deal2: '' }] },
  { fields: { 'eb-subject': 'Only a subject' }, sections: [] },
];
payloads.forEach((p, i) => {
  const a = adminOutputs(p);
  check(`email preview HTML matches admin.html (case ${i + 1})`, a.html === eb.buildEmailPreviewHtml(p));
  check(`email MJML matches admin.html (case ${i + 1})`, a.mjml === eb.buildEmailMjml(p));
});
check('MJML keeps the Loops unsubscribe tag', /\{unsubscribe_link\}/.test(eb.buildEmailMjml(payloads[0])));

const attr = id => {
  const m = admin.match(new RegExp(`id="${id}"[^>]*value="([^"]*)"`)) || admin.match(new RegExp(`value="([^"]*)"[^>]*id="${id}"`));
  return m ? m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&') : null;
};
const heroBody = admin.match(/<textarea id="eb-hero-body"[^>]*>([^<]*)<\/textarea>/)[1];
check('builder default fields match admin.html', eb.EB_FIELD_IDS.every(id => (id === 'eb-hero-body' ? heroBody : attr(id)) === eb.EB_DEFAULT_FIELDS[id]));
const adminFieldIds = vm.runInNewContext(admin.match(/const EB_FIELD_IDS = (\[[\s\S]*?\]);/)[1]);
check('builder field ids match admin.html', JSON.stringify(adminFieldIds) === JSON.stringify(eb.EB_FIELD_IDS));
const adminSections = vm.runInNewContext(admin.match(/let _ebSections = (\[[\s\S]*?\n  \]);/)[1]);
check('builder default sections match admin.html', JSON.stringify(adminSections) === JSON.stringify(eb.EB_DEFAULT_SECTIONS));

// ── Asset Generator catalog parity ──
const agTemplates = vm.runInNewContext(admin.match(/const AG_ALL_TEMPLATES = (\[[^\]]*\]);/)[1]);
check('asset templates match admin.html', JSON.stringify(Object.keys(ap.ASSET_TEMPLATES)) === JSON.stringify(agTemplates));
const opts = id => {
  const m = admin.match(new RegExp(`<select id="${id}"[^>]*>([\\s\\S]*?)</select>`));
  return [...m[1].matchAll(/value="([^"]*)"/g)].map(x => x[1]);
};
check('themes match', JSON.stringify(opts('ag-bg')) === JSON.stringify(ap.THEMES));
check('headline sizes match', JSON.stringify(opts('ag-size')) === JSON.stringify(ap.HEADLINE_SIZES));
check('tag sizes match', JSON.stringify(opts('ag-tag-size')) === JSON.stringify(ap.TAG_SIZES));
check('OR sizes match', JSON.stringify(opts('ag-or-size')) === JSON.stringify(ap.OR_SIZES));
check('details sizes match', JSON.stringify(opts('ag-facts-size')) === JSON.stringify(ap.FACTS_SIZES));
check('font colours match', JSON.stringify(opts('ag-font-color')) === JSON.stringify(Object.values(ap.FONT_COLORS)));
const inputIds = Object.values(ap.ASSET_TEMPLATES).flatMap(t => Object.values(t.fields).map(f => f.id));
check('every mapped input exists in admin.html', inputIds.every(id => admin.includes(`id="${id}"`)));
const agImgKeys = Object.values(ap.ASSET_TEMPLATES).flatMap(t => Object.values(t.images));
check('image slots are ones the admin JS reads', agImgKeys.every(k => admin.includes(`_agImgData[${typeof k === 'number' ? 'n' : `'${k}'`}]`)));

const doc = ap.buildRenderDocument(admin);
check('render page holds the canvas, inputs and JS', doc.includes('id="ag-canvas"') && doc.includes('id="ag-type"') && doc.includes('window.updateAssetPreview = function') && doc.includes('function escHtml(s)'));
check('render page holds no other admin page', !doc.includes('page-email-builder') && !doc.includes('page-push') && !doc.includes('svcHeaders'));
let threw = false; try { ap.buildRenderDocument(admin.replace('// ── ASSET GENERATOR', '// moved')); } catch { threw = true; }
check('render page refuses a changed admin.html', threw);

// ── Slide validation ──
const s1 = ap.slideToInputs({ template: 'standard', tag: 'HI', headline: 'A <b>\nB', theme: 'charcoal', size: 120, font_color: 'white' });
check('standard slide maps to inputs', s1.values['ag-tag'] === 'HI' && s1.values['ag-bg'] === 'charcoal' && s1.values['ag-size'] === '120' && s1.values['ag-font-color'] === '#FFFFFF');
check('headline is escaped for innerHTML', s1.values['ag-headline'] === 'A &lt;b&gt;\nB');
const s2 = ap.slideToInputs({ template: 'top5', items: ['One', 'Two\nlines'] });
check('top5 items become lines', s2.values['ag-list-items'] === 'One\nTwo lines');
const s3 = ap.slideToInputs({ template: 'this-or-that', image1_url: 'https://x.test/1.jpg', image2_url: 'https://x.test/2.jpg', or_size: '48' });
check('this-or-that photos map to slots 1 and 2', s3.images[1] === 'https://x.test/1.jpg' && s3.images[2] === 'https://x.test/2.jpg' && s3.values['ag-or-size'] === '48');
const s4 = ap.slideToInputs({ template: 'event', image_url: 'https://x.test/e.jpg' });
check('event photo maps to its slot', s4.images.event === 'https://x.test/e.jpg');
check('photo URLs are made safe for url()', ap.slideToInputs({ template: 'event', image_url: "https://x.test/a (1)'.jpg" }).images.event === 'https://x.test/a%20%281%29%27.jpg');
const bad = slide => { try { ap.slideToInputs(slide); return false; } catch (e) { return e instanceof ap.SlideError; } };
check('unknown template refused', bad({ template: 'poster' }));
check('unknown field refused', bad({ template: 'quote', headline: 'x' }));
check('bad theme refused', bad({ template: 'stat', theme: 'blue' }));
check('bad size refused', bad({ template: 'standard', size: 999 }));
check('http image refused', bad({ template: 'event', image_url: 'http://x.test/e.jpg' }));
check('too many list items refused', bad({ template: 'top5', items: Array(11).fill('x') }));

// ── MCP tools through the real handler ──
const KEY = 'k'.repeat(40);
process.env.MCP_ADMIN_KEY = KEY;
process.env.SUPABASE_URL = 'https://db.test';
process.env.SUPABASE_SERVICE_KEY = 'svc';
const { default: handler, argsForAudit } = await import('../api/mcp.js');

const PNG = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, ...new Array(2000).fill(1)]);
const b64 = bytes => Buffer.from(bytes).toString('base64');

function mk({ templates = [], venues = [], renderer = null, remote = null } = {}) {
  const calls = [], audits = [], uploads = [], writes = [];
  const f = async (url, init = {}) => {
    const u = String(url); const method = init.method || 'GET';
    calls.push({ url: u, method, init });
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (u.endsWith('/mcp_audit_log')) { audits.push(JSON.parse(init.body)); return new Response(null, { status: 201 }); }
    if (u.includes('/storage/v1/object/')) { uploads.push({ u, type: init.headers['Content-Type'], size: init.body.length }); return reply({ Key: 'ok' }); }
    if (u.endsWith('/api/render-asset')) {
      const auth = init.headers.Authorization;
      if (auth !== `Bearer ${KEY}`) return reply({ error: 'Unauthorized' }, 401);
      return renderer ? renderer(JSON.parse(init.body), reply) : reply({ error: 'boom' }, 500);
    }
    if (u.includes('/rest/v1/email_templates') && (method === 'POST' || method === 'PATCH')) {
      const body = JSON.parse(init.body); writes.push({ method, u, body });
      return reply([{ id: '99999999-9999-4999-8999-999999999999', ...body }]);
    }
    if (u.includes('/rest/v1/email_templates?id=eq.')) {
      const id = u.split('id=eq.')[1].split('&')[0];
      return reply(templates.filter(t => t.id === id));
    }
    if (u.includes('/rest/v1/email_templates?')) return reply(templates.map(t => ({ id: t.id, name: t.name, description: t.description, updated_at: '2026-12-01', source: t.payload && t.payload.source })));
    if (u.includes('/rest/v1/venues?')) return reply(venues);
    if (remote && u.startsWith('https://img.test/')) return remote(u);
    return reply([]);
  };
  Object.assign(f, { calls, audits, uploads, writes });
  return f;
}
const call = async (name, args, f) => {
  globalThis.fetch = f;
  const r = await handler(new Request('https://www.spotd.biz/api/mcp', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  }));
  return (await r.json()).result;
};
const json0 = res => JSON.parse(res.content[0].text);

{
  globalThis.fetch = mk();
  const r = await handler(new Request('https://www.spotd.biz/api/mcp', { method: 'POST', headers: { Authorization: `Bearer ${KEY}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }));
  const names = (await r.json()).result.tools.map(t => t.name);
  check('draft tools are listed', ['asset_templates', 'asset_image_upload', 'asset_render', 'email_template_list', 'email_template_get', 'email_draft'].every(n => names.includes(n)));
  check('still no send/publish/post tool', !names.some(n => /send|publish|post_|decide|trigger/.test(n)));
}
{
  const res = await call('asset_templates', {}, mk());
  const d = json0(res);
  check('asset_templates lists all 8 templates', d.templates.length === 8 && d.templates.some(t => t.template === 'event-big'));
}
{
  let seen = null;
  const f = mk({ renderer: (body, reply) => { seen = body; return reply({ images: body.slides.map((s, i) => ({ url: `https://db.test/storage/v1/object/public/spotd-content/social/x-${i}.png`, width: 1080, height: 1350, format: 'png', bytes: 1234, failed_images: i ? ['https://gone.test/x.jpg'] : [], preview_jpeg_base64: 'AAAA' })) }); } });
  const res = await call('asset_render', { slides: [{ template: 'standard', headline: 'Hi' }, { template: 'carousel', main: 'Top 5', image_url: 'https://gone.test/x.jpg' }] }, f);
  const d = json0(res);
  check('asset_render calls the renderer with the key and slides', seen && seen.slides.length === 2 && seen.format === 'png');
  check('asset_render returns URLs and preview images', d.images.length === 2 && d.images[0].url.includes('/social/') && res.content.filter(c => c.type === 'image').length === 2);
  check('asset_render passes on images that failed to load', /didn't load/.test(d.images[1].warning || ''));
  check('asset_render is audited as a draft', f.audits[0].tool === 'asset_render' && f.audits[0].scope === 'draft' && f.audits[0].ok === true);
  const bad = await call('asset_render', { slides: [{ template: 'standard', colour: 'red' }] }, mk());
  check('asset_render rejects a bad slide before rendering', bad.isError && /Slide 1/.test(bad.content[0].text));
  const down = await call('asset_render', { slides: [{ template: 'standard' }] }, mk());
  check('renderer failure is a tool error', down.isError && /boom/.test(down.content[0].text));
}
{
  const f = mk();
  const res = await call('asset_image_upload', { base64: 'data:image/png;base64,' + b64(PNG), name: 'North Park crawl!' }, f);
  const d = json0(res);
  check('base64 PNG uploads to the backgrounds folder', !res.isError && f.uploads.length === 1 && /spotd-content\/asset-backgrounds\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}-north-park-crawl\.png$/.test(f.uploads[0].u) && f.uploads[0].type === 'image/png');
  check('upload returns a public image_url', d.image_url.startsWith('https://db.test/storage/v1/object/public/spotd-content/asset-backgrounds/'));
  check('audit log keeps the size, not the image', f.audits[0].scope === 'draft' && /^\[\d+ chars\]$/.test(f.audits[0].args.base64));
  const notImg = await call('asset_image_upload', { base64: b64(new TextEncoder().encode('<html>'.repeat(40))) }, mk());
  check('non-image bytes refused', notImg.isError && /JPEG, PNG or WebP/.test(notImg.content[0].text));
  const two = await call('asset_image_upload', { base64: b64(PNG), url: 'https://img.test/a.png' }, mk());
  check('exactly one source required', two.isError);
  const http = await call('asset_image_upload', { url: 'http://img.test/a.png' }, mk());
  const ip = await call('asset_image_upload', { url: 'https://169.254.169.254/latest' }, mk());
  const local = await call('asset_image_upload', { url: 'https://localhost/x.png' }, mk());
  check('http, IP and local URLs refused', http.isError && ip.isError && local.isError);
  const jpg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, ...new Array(300).fill(2)]);
  const rf = mk({ remote: () => new Response(jpg, { status: 200, headers: { 'Content-Type': 'image/jpeg' } }) });
  const viaUrl = await call('asset_image_upload', { url: 'https://img.test/a.jpg' }, rf);
  check('URL image is copied in', !viaUrl.isError && rf.uploads[0].type === 'image/jpeg' && /\.jpg$/.test(rf.uploads[0].u));
  const big = mk({ remote: () => new Response(jpg, { status: 200, headers: { 'Content-Length': String(9 * 1024 * 1024) } }) });
  check('oversized URL image refused', (await call('asset_image_upload', { url: 'https://img.test/big.jpg' }, big)).isError);
  const vf = mk({ venues: [{ id: 'v', name: 'Bar One', photo_url: 'https://img.test/v.jpg' }], remote: () => new Response(jpg, { status: 200 }) });
  const viaVenue = await call('asset_image_upload', { venue_id: '11111111-1111-4111-8111-111111111111' }, vf);
  check('venue photo is copied in', !viaVenue.isError && /bar-one\.jpg$/.test(vf.uploads[0].u));
}
{
  const mine = { id: '22222222-2222-4222-8222-222222222222', name: 'Weekly Picks', description: null, payload: { version: 1, fields: { 'eb-subject': 'old' }, sections: [], source: 'mcp' } };
  const his = { id: '33333333-3333-4333-8333-333333333333', name: 'Daily Deals', description: 'his', payload: { version: 1, fields: { ...eb.EB_DEFAULT_FIELDS, 'eb-badge': 'His Badge' }, sections: eb.EB_DEFAULT_SECTIONS } };
  const venues = [
    { id: '44444444-4444-4444-8444-444444444444', name: 'Bar One', neighborhood: 'Gaslamp', city_slug: 'san-diego', deals: ['$5 wells', '$8 tacos', 'x'], photo_url: 'https://img.test/1.jpg' },
    { id: '55555555-5555-4555-8555-555555555555', name: 'Bar Two', neighborhood: null, city_slug: 'orange-county', deals: [], photo_url: null },
  ];
  const render = (body, reply) => reply({ preview_jpeg_base64: body.email_html ? 'BBBB' : '' });
  const f1 = mk({ templates: [mine, his], venues, renderer: render });
  const created = await call('email_draft', { name: 'Holiday Picks', subject: 'Holiday picks', base_template: 'Daily Deals', venue_ids: [venues[1].id, venues[0].id] }, f1);
  const d1 = json0(created);
  const w1 = f1.writes[0];
  check('email_draft creates a new template', !created.isError && d1.action === 'created' && w1.method === 'POST' && w1.body.name === 'Holiday Picks');
  check('payload is the builder\'s own shape, marked as MCP-made', w1.body.payload.version === 1 && JSON.stringify(Object.keys(w1.body.payload.fields)) === JSON.stringify(eb.EB_FIELD_IDS) && w1.body.payload.source === 'mcp');
  check('base template copied, then overridden', w1.body.payload.fields['eb-badge'] === 'His Badge' && w1.body.payload.fields['eb-subject'] === 'Holiday picks');
  const sec = w1.body.payload.sections;
  check('venue_ids fill sections in order', sec.length === 2 && sec[0].title === 'Bar Two' && sec[0].meta === 'Orange County' && sec[1].meta === 'Gaslamp · San Diego' && sec[1].deal1 === '$5 wells' && sec[1].deal2 === '$8 tacos' && sec[1].imageUrl === 'https://img.test/1.jpg');
  check('email_draft returns MJML and a preview', /<mjml lang="en">/.test(d1.mjml) && created.content.some(c => c.type === 'image'));
  check('base template itself is not written', f1.writes.length === 1);
  const f2 = mk({ templates: [mine, his], renderer: render });
  const upd = await call('email_draft', { name: 'weekly picks', hero_headline: 'New', include_preview: false }, f2);
  check('email_draft updates a template it made', !upd.isError && json0(upd).action === 'updated' && f2.writes[0].method === 'PATCH' && f2.writes[0].u.includes(mine.id));
  const f3 = mk({ templates: [mine, his], renderer: render });
  const refused = await call('email_draft', { name: 'daily deals', subject: 'x' }, f3);
  check('email_draft never overwrites a builder-made template', refused.isError && /won't overwrite/.test(refused.content[0].text) && f3.writes.length === 0);
  const badUrl = await call('email_draft', { name: 'X', cta_url: 'javascript:alert(1)' }, mk({ renderer: render }));
  check('bad URLs refused', badUrl.isError);
  const tag = await call('email_draft', { name: 'Y', hero_image_url: '{{venue1_photo}}', include_preview: false }, mk({ renderer: render }));
  check('Loops merge tags allowed in URL fields', !tag.isError);
  const both = await call('email_draft', { name: 'Z', sections: [], venue_ids: [venues[0].id] }, mk());
  check('sections and venue_ids together refused', both.isError);
  const got = await call('email_template_get', { template: 'Daily Deals' }, mk({ templates: [mine, his] }));
  const g = json0(got);
  check('email_template_get returns fields, sections and MJML', g.badge === 'His Badge' && g.sections.length === 3 && /<mjml/.test(g.mjml) && g.made_by_mcp === false);
  const listed = json0(await call('email_template_list', {}, mk({ templates: [mine, his] })));
  check('email_template_list flags MCP-made templates', listed.count === 2 && listed.templates.find(t => t.name === 'Weekly Picks').made_by_mcp === true);
}
check('audit args keep short values, cut long ones', JSON.stringify(argsForAudit({ a: 'x', b: 'y'.repeat(2000), c: [{ d: 'z'.repeat(1500) }] })) === JSON.stringify({ a: 'x', b: '[2000 chars]', c: [{ d: '[1500 chars]' }] }));

// ── api/render-asset.js ──
const ra = await import('../api/render-asset.js');
const raSrc = readFileSync('api/render-asset.js', 'utf8');
check('renderer is a Node function (no edge config)', !/runtime: 'edge'/.test(raSrc));
check('renderer route + function config wired', vercel.routes.some(r => r.src === '/api/render-asset' && r.dest === '/api/render-asset.js') && vercel.functions['api/render-asset.js'].includeFiles.includes('admin.html') && vercel.functions['api/render-asset.js'].includeFiles.includes('@sparticuz/chromium/bin'));
check('chromium packages pinned', pkg.dependencies['@sparticuz/chromium'] === '158.0.1' && pkg.dependencies['puppeteer-core'] === '26.1.0');
function mockRes() {
  const r = { code: 0, body: null, headers: {} };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = c => { r.code = c; return r; };
  r.json = b => { r.body = b; return r; };
  r.end = () => r;
  return r;
}
const reqOf = (body, auth = `Bearer ${KEY}`) => ({ method: 'POST', headers: { authorization: auth }, body });
{
  let r = mockRes(); await ra.default(reqOf({ slides: [] }, 'Bearer nope'), r);
  check('renderer: 401 with a wrong key', r.code === 401);
  r = mockRes(); await ra.default(reqOf({ slides: [{ template: 'nope' }] }), r);
  check('renderer: 400 on a bad slide', r.code === 400);
  r = mockRes(); await ra.default(reqOf({ slides: new Array(11).fill({ template: 'standard' }) }), r);
  check('renderer: 400 over 10 slides', r.code === 400);
  const ups = [];
  r = mockRes();
  await ra.default(reqOf({ slides: [{ template: 'quote', quote: 'Hi' }], format: 'jpeg' }), r, {
    doc: '<html></html>',
    env: { url: 'https://db.test', key: 'svc' },
    renderSlides: async ({ slides, format }) => slides.map(() => ({ image: Buffer.from([1, 2, 3]), preview: Buffer.from([4]), failed_images: [] })),
    upload: async (env, path, buf, type) => { ups.push({ path, type }); return `https://db.test/storage/v1/object/public/spotd-content/${path}`; },
  });
  check('renderer: stores each slide under social/<date>/ and returns it', r.code === 200 && r.body.images.length === 1 && /^social\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}-01-quote\.jpg$/.test(ups[0].path) && ups[0].type === 'image/jpeg' && r.body.images[0].preview_jpeg_base64 === 'BA==');
  process.env.MCP_ADMIN_KEY = 'short';
  r = mockRes(); await ra.default(reqOf({ slides: [] }, 'Bearer short'), r);
  check('renderer: closed when the key is unset or short', r.code === 503);
  process.env.MCP_ADMIN_KEY = KEY;
}

// ── Optional: real Chromium render ──
if (process.env.RENDER_E2E === '1' && process.platform === 'linux') {
  const { renderSlides } = await import('../api/_lib/asset-render.js');
  const { default: chromium } = await import('@sparticuz/chromium');
  const { default: puppeteer } = await import('puppeteer-core');
  const exe = await chromium.executablePath();
  const extra = process.env.HTTPS_PROXY ? [`--proxy-server=${process.env.HTTPS_PROXY}`] : [];
  const launch = () => puppeteer.launch({ executablePath: exe, headless: true, args: [...chromium.args, ...extra] });
  const shots = await renderSlides({ doc, launch, slides: [ap.slideToInputs({ template: 'standard', headline: 'Hi' }), ap.slideToInputs({ template: 'stat', number: '42', theme: 'coral' })] });
  const dims = b => [b.readUInt32BE(16), b.readUInt32BE(20)];
  check('e2e: two PNGs at 1080×1350', shots.length === 2 && shots.every(s => dims(s.image).join('x') === '1080x1350'));
  check('e2e: previews are small JPEGs', shots.every(s => s.preview[0] === 0xFF && s.preview.length < 60000));
}

console.log(`admin-mcp-drafts: ${pass} passed, ${fail} failed`);
if (fail) { console.log('FAILED:\n - ' + failures.join('\n - ')); process.exit(1); }
