// Guard (Item 13): every /_vercel/image request the app builds must use a
// width from vercel.json `images.sizes`, or Vercel answers 400
// INVALID_IMAGE_OPTIMIZE_REQUEST and the photo never loads through the
// optimizer (Dec 15 2026: w=160/w=120 call sites broke ~50 photos per page).
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const root = new URL('../', import.meta.url);
const app = readFileSync(new URL('js/app.js', root), 'utf8');
const vercel = JSON.parse(readFileSync(new URL('vercel.json', root), 'utf8'));
let pass = 0, fail = 0;
const check = (n, ok) => { if (ok) pass++; else { fail++; console.error('FAIL:', n); } };

const sizesSrc = (app.match(/const IMG_SIZES = (\[[^\]]*\]);/) || [])[1];
check('IMG_SIZES defined', !!sizesSrc);
const sizes = sizesSrc ? JSON.parse(sizesSrc) : [];
check('IMG_SIZES equals vercel.json images.sizes', JSON.stringify(sizes) === JSON.stringify(vercel.images.sizes));

const fn = app.slice(app.indexOf('const IMG_SIZES'), app.indexOf('const IMG_FALLBACK'));
const ctx = { location: { hostname: 'www.spotd.biz' } };
vm.createContext(ctx);
vm.runInContext('const IMG_OPT_ENABLED = true;\n' + fn + '\nthis.optImg = optImg;', ctx);
const widthOf = u => +new URL(u, 'https://www.spotd.biz').searchParams.get('w');

// Every width any caller passes (app, onboarding, welcome tour) plus edge cases.
const callerWidths = new Set();
for (const f of ['js/app.js', 'js/onboarding.js', 'js/welcome-tour.js']) {
  for (const m of readFileSync(new URL(f, root), 'utf8').matchAll(/optImg\([^,()]+,\s*(\d+)\)/g)) callerWidths.add(+m[1]);
}
check('found the caller widths', callerWidths.size >= 5 && callerWidths.has(160));
for (const w of [...callerWidths, 1, 100, 120, 160, 241, 2000, undefined]) {
  const out = widthOf(ctx.optImg('https://s3-media0.fl.yelpcdn.com/bphoto/x/o.jpg', w));
  check(`w=${w} → allowed size (${out})`, sizes.includes(out) && (w == null || w > 1280 || out >= w));
}
check('160 rounds up to 240', widthOf(ctx.optImg('https://a.com/x.jpg', 160)) === 240);
check('URL is encoded + q=72', /\?url=https%3A%2F%2Fa\.com%2Fx\.jpg&w=240&q=72$/.test(ctx.optImg('https://a.com/x.jpg', 160)));
check('non-http left alone', ctx.optImg('data:x', 160) === 'data:x');
check('no other code builds /_vercel/image URLs', (app.match(/_vercel\/image/g) || []).length === 1);

console.log(`image-optimizer-sizes: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
