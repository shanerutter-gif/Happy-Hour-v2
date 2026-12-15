// Guard: Asset Generator "Event Promo — Big Type" template (admin.html).
// Checks the rendering constraints: 1080x1350 canvas, the facts (Details) line
// at >= 46px and <= 56px (default 54px), max 2 lines, and clearance above the
// bottom-right Spotd wordmark. Also checks the original templates are untouched.
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
let passed = 0, failed = 0;
function check(name, ok) {
  if (ok) passed++; else { failed++; console.error('FAIL:', name); }
}
function rule(sel) {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = html.match(new RegExp('(?:^|\\n)\\s*' + esc + '\\s*\\{([^}]*)\\}'));
  return m ? m[1] : '';
}
function px(body, prop) {
  const m = body.match(new RegExp('(?:^|[;\\s])' + prop + '\\s*:\\s*([\\d.]+)px'));
  return m ? parseFloat(m[1]) : NaN;
}

// UI option, exact name
check('type option "Event Promo — Big Type" exists',
  /<option value="event-big">Event Promo — Big Type<\/option>/.test(html));
check('original Event Promo option unchanged', /<option value="event">Event Promo<\/option>/.test(html));

// Canvas size
const canvas = rule('.asset-canvas');
check('canvas is 1080px wide', /width:1080px/.test(canvas));
check('canvas is 1350px tall', /height:1350px/.test(canvas));
check('PNG export is 1080x1350', /width: 1080, height: 1350, scale: 1/.test(html));

// Facts line
const facts = rule('.asset-event-big-facts');
const factsPx = px(facts, 'font-size');
check('facts CSS font-size within 46–56px', factsPx >= 46 && factsPx <= 56);
check('facts CSS default is 54px', factsPx === 54);
check('facts is bold/semibold', /font-weight:(600|700|800)/.test(facts));
check('facts is white', /color:#FFFFFF/i.test(facts));
// Item 12: no silent CSS clamp — _agFitEventText shrinks/expands first and
// reports (window.__agFit → render response warning) if it ever clips.
check('facts not silently clamped by CSS', !/line-clamp|max-height/.test(facts));
check('fit runs for event-big', /_agFitEventText\('event-big', factsPx\);/.test(html));
check('fit runs for event', /_agFitEventText\('event', 30\);/.test(html));
check('fit result exposed for the renderer', /window\.__agFit = res;/.test(html));
check('fit tries 2 lines, then 3 lines ≥40px, then shrink, clip last',
  /var plan = big \? \[\[basePx, 2\], \[40, 3\], \[30, 0\]\]/.test(html) && /res\.clipped = true;/.test(html));
check('fit note shown to the admin', /id="ag-fit-note"/.test(html));
check('clip fallback cannot be flex-squeezed away', /\.ag-fit-clip \{[^}]*flex-shrink:0/.test(html));
const tools = readFileSync(new URL('../api/_lib/mcp-draft-tools.js', import.meta.url), 'utf8');
const rend = readFileSync(new URL('../api/_lib/asset-render.js', import.meta.url), 'utf8');
check('renderer returns the fit result', /fit: window\.__agFit/.test(rend) && /failed_images: failed, fit/.test(rend));
check('asset_render warns on shrink and clip', /fit\.clipped/.test(tools) && /fit\.shrunk/.test(tools));

// Size control: Large / XL, default XL, every option in range
const sel = (html.match(/<select id="ag-facts-size">([\s\S]*?)<\/select>/) || [])[1] || '';
const opts = [...sel.matchAll(/<option value="(\d+)"( selected)?>([^<]*)<\/option>/g)];
check('facts size select has Large and XL', opts.length === 2 &&
  /^Large/.test(opts[0][3]) && /^XL/.test(opts[1][3]));
check('every facts size option within 46–56px', opts.every(o => +o[1] >= 46 && +o[1] <= 56));
check('facts size defaults to 54 (XL)', opts.some(o => o[2] && o[1] === '54'));
check('render clamps facts size into 46–56 (fallback 54)',
  /if \(!\(factsPx >= 46 && factsPx <= 56\)\) factsPx = 54;/.test(html));
check('facts size control shown only for event-big',
  /'event-big': \[[^\]]*'ag-field-facts-size'/.test(html) &&
  !/'event': \[[^\]]*'ag-field-facts-size'/.test(html));

// Wordmark clearance: template bottom padding > logo bottom offset + logo height
const logoWrap = rule('.asset-canvas .asset-logo-wrap');
const logoImg = rule('.asset-canvas .asset-logo-wrap img');
const logoBottom = px(logoWrap, 'bottom');
const logoH = px(logoImg, 'height');
const tpl = rule('.asset-tpl-event-big');
const pad = tpl.match(/padding:(\d+)px (\d+)px (\d+)px/);
const padBottom = pad ? +pad[3] : NaN;
check('logo position parsed', logoBottom === 52 && logoH === 64);
check('facts block ends >= 24px above the wordmark', padBottom - (logoBottom + logoH) >= 24);
check('template is bottom-anchored flex column', /justify-content:flex-end/.test(tpl));

// Design system pieces
check('coral all-caps pill kicker',
  /background:#FF6B4A/.test(rule('.asset-event-big-kicker')) &&
  /text-transform:uppercase/.test(rule('.asset-event-big-kicker')) &&
  /border-radius:999px/.test(rule('.asset-event-big-kicker')));
check('white heavy headline', /color:#FFFFFF/.test(rule('.asset-event-big-title')) &&
  /font-weight:1000/.test(rule('.asset-event-big-title')));
check('dark photo scrim', /\.asset-tpl-event-big \.asset-event-overlay\s*\{[^}]*linear-gradient/.test(html));
check('template markup present', /id="ag-tpl-event-big"/.test(html) && /id="ag-render-eventbig-facts"/.test(html));
check('big type keeps the coral wordmark', /type !== 'event-big' && \(theme === 'charcoal'/.test(html));

// Original Event Promo untouched
check('original event detail still 30px', px(rule('.asset-event-detail'), 'font-size') === 30);
const evPad = rule('.asset-tpl-event').match(/padding:(\d+)px (\d+)px (\d+)px/);
check('event details end >= 24px above the wordmark', evPad && +evPad[3] - (logoBottom + logoH) >= 24);

console.log(`asset-event-big-type: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
