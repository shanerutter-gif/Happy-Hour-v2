// api/share-card.js — Node serverless function (headless Chromium can't run on Edge).
// GET /api/share-card?kind=drink-math&city=&order=&d=&n=
// GET /api/share-card?kind=price-check&city=&s=&saved=
// → a 1200×630 PNG for og:image / twitter:image (Item 19).
//
// Every number on the card is computed or bounded here, never free text from
// the URL: Drink Math numbers come from DrinkMath.compute (the page's own
// math); Price Check takes a score 0–10 and a found-savings figure 0–999.
// Same Chromium setup as api/render-asset.js (@sparticuz/chromium +
// puppeteer-core). Responses are cached for a year at the edge (immutable per
// parameter set), so each distinct card renders once.
import DM from '../js/drink-math.js';

const CITY = { 'san-diego': 'San Diego', 'orange-county': 'Orange County', 'los-angeles': 'Los Angeles', 'new-york': 'New York', chicago: 'Chicago', austin: 'Austin', miami: 'Miami' };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const int = (v, lo, hi) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null; };

// Pure: query → card content (or null for a bad request). Exported for tests.
export function cardFor(q) {
  const kind = q.get('kind'), city = CITY[q.get('city')] ? q.get('city') : null;
  if (kind === 'drink-math') {
    const order = ['cocktail', 'beer', 'wine'].includes(q.get('order')) ? q.get('order') : null;
    const d = int(q.get('d'), 1, 10), n = int(q.get('n'), 1, 20);
    if (city && order && d && n) {
      const r = DM.compute(city, order, d, n);
      const noun = { cocktail: d === 1 ? 'cocktail' : 'cocktails', beer: d === 1 ? 'draft beer' : 'draft beers', wine: d === 1 ? 'glass of wine' : 'glasses of wine' }[order];
      return { kicker: 'DRINK MATH', big: '$' + Math.round(r.perYear).toLocaleString('en-US'), line: 'a year I could keep by going out at happy hour',
        sub: `${d} ${noun}, ${n} nights a month in ${CITY[city]} · typical city prices`, foot: 'spotd.biz/drink-math' };
    }
    return { kicker: 'DRINK MATH', big: city ? CITY[city] : 'Happy hour', line: 'savings calculator: what full price costs you a year',
      sub: 'Real happy-hour savings from venues’ own menus', foot: `spotd.biz/drink-math${city ? '/' + city : ''}` };
  }
  if (kind === 'price-check') {
    const s = int(q.get('s'), 0, 10), saved = int(q.get('saved'), 0, 999);
    if (s != null && saved != null) {
      return { kicker: 'HAPPY HOUR PRICE CHECK', big: `${s}/10`, line: s >= 8 ? 'happy-hour prices spotted. Not paying full price.' : s >= 5 ? 'happy-hour prices spotted' : 'Full Price! Can you beat it?',
        sub: `$${saved} in happy-hour savings found${city ? ' in ' + CITY[city] : ''}`, foot: `spotd.biz/price-check${city ? '/' + city : ''}` };
    }
    return { kicker: 'HAPPY HOUR PRICE CHECK', big: city ? CITY[city] : 'Spot the price', line: 'Can you pick the real happy-hour price?',
      sub: '10 rounds · real venues · verified prices', foot: `spotd.biz/price-check${city ? '/' + city : ''}` };
  }
  return null;
}

export function cardHtml(c) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Cabinet+Grotesk:wght@800;900&family=DM+Sans:wght@500;700&display=block" rel="stylesheet">
<style>
  html,body{margin:0;width:1200px;height:630px}
  body{background:#1A1208;color:#F5EFE6;font-family:'DM Sans',sans-serif;position:relative;overflow:hidden}
  .glow{position:absolute;right:-180px;top:-220px;width:720px;height:720px;border-radius:50%;background:radial-gradient(circle,rgba(255,107,74,.55),rgba(232,148,58,.15) 55%,transparent 70%)}
  .wrap{position:absolute;inset:64px 72px;display:flex;flex-direction:column}
  .kicker{font-size:22px;font-weight:700;letter-spacing:5px;color:#FF6B4A}
  .big{font-family:'Cabinet Grotesk',sans-serif;font-weight:900;font-size:168px;line-height:1;margin-top:34px;letter-spacing:-4px;background:linear-gradient(135deg,#FF6B4A,#E8943A);-webkit-background-clip:text;color:transparent}
  .line{font-family:'Cabinet Grotesk',sans-serif;font-weight:800;font-size:44px;line-height:1.1;margin-top:14px;max-width:960px}
  .sub{font-size:26px;opacity:.75;margin-top:18px}
  .foot{margin-top:auto;display:flex;justify-content:space-between;align-items:flex-end;font-size:24px;font-weight:700}
  .brand{font-family:'Cabinet Grotesk',sans-serif;font-weight:900;font-size:44px;color:#FF6B4A}
</style></head><body><div class="glow"></div><div class="wrap">
<div class="kicker">${esc(c.kicker)}</div><div class="big">${esc(c.big)}</div><div class="line">${esc(c.line)}</div><div class="sub">${esc(c.sub)}</div>
<div class="foot"><span>${esc(c.foot)}</span><span class="brand">Spotd</span></div></div></body></html>`;
}

async function launchChromium() {
  const [{ default: chromium }, { default: puppeteer }] = await Promise.all([import('@sparticuz/chromium'), import('puppeteer-core')]);
  return puppeteer.launch({ args: chromium.args, executablePath: await chromium.executablePath(), headless: true, defaultViewport: { width: 1200, height: 630 } });
}

export default async function handler(req, res) {
  const q = new URL(req.url, 'https://www.spotd.biz').searchParams;
  const card = cardFor(q);
  if (!card) { res.statusCode = 400; res.setHeader('Content-Type', 'text/plain'); return res.end('bad request'); }
  let browser;
  try {
    browser = await launchChromium();
    const page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 630, deviceScaleFactor: 1 });
    await page.setContent(cardHtml(card), { waitUntil: 'networkidle0', timeout: 15000 }).catch(() => {});
    await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
    const png = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 1200, height: 630 } });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=31536000, immutable');
    res.end(Buffer.from(png));
  } catch (e) {
    console.error('[share-card]', e);
    res.statusCode = 302; res.setHeader('Location', 'https://www.spotd.biz/icons/icon-512.png'); res.end();
  } finally { if (browser) await browser.close().catch(() => {}); }
}
