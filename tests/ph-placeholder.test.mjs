// Guards the designed no-photo placeholder (2026-12-09).
// Venues with no cover photo — or a photo URL that errors (Far Corner's
// stored URLs 301 to an HTML page) — used to fall back to a cream panel
// with a beer-mug emoji. They now render .ph-art: a deep-navy night panel
// with string-lights dots and the brand pin, pure CSS/SVG.
// Run: node tests/ph-placeholder.test.mjs
import { readFileSync } from 'node:fs';
import { appCss } from './_app-css.mjs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const css = appCss().replace(/\/\*[\s\S]*?\*\//g, '');
const app = readFileSync('js/app.js', 'utf8');

check('venuePhHTML + _phCls helpers defined',
  /function venuePhHTML\(v, cls/.test(app) && /function _phCls\(v\)/.test(app));
check('standard card renders the placeholder when photo-less',
  /: venuePhHTML\(v, 'card-std-nophoto'\);/.test(app));
check('standard card img error swaps to the placeholder',
  /ph-art\$\{_phCls\(v\)\} card-std-nophoto/.test(app));
check('concierge stop renders the placeholder when photo-less',
  /np-stop-photo ph-art\$\{_phCls\(v\)\}/.test(app));
check('sheet renders a designed hero when the venue has no photos',
  /modal-hero-wrap modal-hero-wrap--nophoto img-ready/.test(app));
check('sheet broken-photo fallback no longer paints the espresso override',
  !/w\.style\.background='linear-gradient\(135deg,#2A1F14,#1A1208\)'/.test(app));
check('no emoji photo fallback remains in app.js',
  !/card-std-nophoto[^>]*>🍺/.test(app) && !/np-stop-photo--none/.test(app) && !/np-stop-photo[^>]*>🍸/.test(app));

check('.ph-art paints the navy night stack',
  /\.ph-art\s*\{[^}]*linear-gradient\(155deg, #26305A 0%, #161E3A 48%, #0B1122 100%\)/.test(css));
check('.ph-art pin is the white brand pin (data-uri SVG)',
  /\.ph-art::before\s*\{[^}]*data:image\/svg\+xml/.test(css) && /\.ph-art::before\s*\{[^}]*%23FFFFFF/.test(css));
check('.ph-art--alt variant exists', /\.ph-art--alt\s*\{/.test(css));
check('.ph-art--fill stretches over card media', /\.ph-art--fill\s*\{\s*position: absolute; inset: 0; \}/.test(css));
check('.card-std-nophoto keeps only its sizing (no cream panel)',
  /\.card-std-nophoto\s*\{\s*width: 110px; min-height: 110px;\s*flex-shrink: 0;\s*\}/.test(css));
check('sheet wrap paints the same navy stack',
  /\.modal-hero-wrap\s*\{[^}]*linear-gradient\(155deg, #26305A 0%, #161E3A 48%, #0B1122 100%\)/.test(css));
check('np-stop emoji class is gone from CSS', !/\.np-stop-photo--none/.test(css));

console.log(`ph-placeholder: ${passed} passed, ${failed} failed`);
if (failed) { console.error('FAILURES:', failures); process.exit(1); }
