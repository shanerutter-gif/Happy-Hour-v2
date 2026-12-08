// Onboarding hotfix (2026-12-08, Shane on device):
//   P0-1 dead end after onboarding — no tab bar, page scroll locked
//   P0-2 no account step anywhere
//   P1-3 opener floated over the live app chrome
//   P1-4 the web view's location prompt landed on the alerts step
// Static checks always run; the end-to-end run (real Chromium) runs when
// Playwright is available and is the regression test for P0-1 / P1-4.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, extname } from 'node:path';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

let passed = 0, failed = 0;
function check(name, ok, detail) { if (ok) passed++; else { failed++; console.error('FAIL:', name, detail || ''); } }

const html = readFileSync('index.html', 'utf8');
const app = readFileSync('js/app.js', 'utf8');
const ob = readFileSync('js/onboarding.js', 'utf8');
const auth = readFileSync('api/auth.js', 'utf8');
const css = readFileSync('css/app/15-overhaul.css', 'utf8');

// ── P0-1 ──
check('age gate releases the scroll lock it took', /overlay\.remove\(\);[\s\S]{0,400}releaseScrollLockIfIdle\(\);/.test(app.slice(app.indexOf('function confirmAge'))));
check('releaseScrollLockIfIdle only unlocks when no overlay is open', /function releaseScrollLockIfIdle\(\) \{\s*if \(!document\.querySelector\('\.overlay\.open'\)\) document\.body\.style\.overflow = '';/.test(app));
check('guests browsing a city get the tab bar', /if \(!user && !state\.city\) \{/.test(app) && !/if \(!user\) \{\s*\/\/ No user — hide nav/.test(app));
check('onboarding finish releases the page + renders the nav', /function _obFinalize\(\) \{[\s\S]*?_obReleasePage\(\);/.test(ob)
  && /releaseScrollLockIfIdle\(\)[\s\S]*?renderNav\(/.test(ob.slice(ob.indexOf('function _obReleasePage'))));

// ── P0-2 ──
check('account step is last (10 steps)', /totalScreens: 10,/.test(ob) && /account: 9 \}/.test(ob) && html.includes('id="obScreenAccount"'));
check('account step: Apple, Google, email code, Not now', html.includes('Save spots and plan with friends')
  && /onclick="obAccountApple\(\)"/.test(html) && /onclick="obAccountGoogle\(\)"/.test(html)
  && /onclick="obAccountSendCode\(\)"/.test(html) && /onclick="obAccountVerifyCode\(\)"/.test(html)
  && (html.match(/onclick="obAccountNotNow\(\)"/g) || []).length === 2);
check('signing in anywhere in onboarding finishes it', /function obComplete\(\) \{[\s\S]*?obState\._stepAction = 'signed_in';\s*obFinishFlow\(\);/.test(ob));
check('deferred gates still on save / check-in / follow', /favorite: \{ trigger: 'save'/.test(app) && /checkin:  \{ trigger: 'checkin'/.test(app) && /follow:   \{ trigger: 'follow'/.test(app));
check('email code endpoints proxied server-side', /mode === 'otp_send' \|\| mode === 'otp_verify'/.test(auth) && /\/auth\/v1\/otp/.test(auth) && /\/auth\/v1\/verify/.test(auth));

// Run the auth handler against a mocked GoTrue
{
  process.env.SUPABASE_URL = 'https://sb.test'; process.env.SUPABASE_SERVICE_KEY = 'svc';
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push([url, JSON.parse(init.body)]); return new Response(JSON.stringify(url.endsWith('/verify') ? { access_token: 't', user: { id: 'u' } } : {}), { status: 200 }); };
  const mod = await import('../api/auth.js');
  const post = b => mod.default(new Request('https://x/api/auth', { method: 'POST', body: JSON.stringify(b) }));
  const r1 = await post({ mode: 'otp_send', email: 'a@b.co' });
  const r2 = await post({ mode: 'otp_verify', email: 'a@b.co', code: '12 34 56' });
  const r3 = await post({ mode: 'otp_verify', email: 'a@b.co', code: '123' });
  check('otp_send → /auth/v1/otp creating the user', r1.status === 200 && calls[0][0] === 'https://sb.test/auth/v1/otp' && calls[0][1].create_user === true);
  check('otp_verify → /auth/v1/verify with the digits only', r2.status === 200 && calls[1][0] === 'https://sb.test/auth/v1/verify' && calls[1][1].token === '123456' && calls[1][1].type === 'email');
  check('short code rejected without calling GoTrue', r3.status === 400 && calls.length === 2);
}

// ── P1-3 ──
check('opener is no longer a see-through panel over the app', !/#onboardingOverlay\.ob-overlay--live \{/.test(css) && !/ob-overlay--live/.test(ob)
  && !/\.ob-opener-panel \{[^}]*position: absolute/.test(css));

// ── P1-4 ──
check('location is requested inside the tap and the step waits for the answer',
  /function obLocationAllow\(\) \{[\s\S]*?spotdRequestLocation\('onboarding', function \(\) \{ advance\(\); \}\);/.test(ob)
  && !/spotdRequestLocation\('onboarding'\);\s*obNext\(\);/.test(ob));
check('push prompt also answers over its own step', /requestPushWithTracking\('onboarding'\)\.then\(go, go\);/.test(ob));
check('no background location refresh during onboarding', /if \(window\.__obActive\) window\._obDeferredLocate = \(\) => _requestLocation\('auto'\);/.test(app));
check('CTA reads "Share my location"', /id="obLocAllowBtn" onclick="obLocationAllow\(\)">Share my location</.test(html));

// ── Numbers untouched ──
check('opener pill + seed unchanged', /<span class="ob-live-num">65<\/span> happy-hour deals tonight/.test(html) && /liveCount: 65,/.test(ob));

// ── End-to-end (real browser) ──
let chromium = null;
try {
  const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
  chromium = createRequire(join(root, 'noop.js'))('playwright').chromium;
} catch (e) { /* not installed */ }
if (!chromium) {
  console.log('onboarding-hotfix: end-to-end run skipped (Playwright not installed)');
} else {
  const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/json' };
  const server = createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/') p = '/index.html';
    const f = join(process.cwd(), p);
    if (!f.startsWith(process.cwd()) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[extname(f)] || 'application/octet-stream' });
    res.end(readFileSync(f));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const launch = { args: ['--ignore-certificate-errors'] };
  if (process.env.HTTPS_PROXY) launch.proxy = { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' };
  const b = await chromium.launch(launch);
  try {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true, isMobile: true, hasTouch: true });
    await ctx.addInitScript(() => {
      localStorage.setItem('spotd_internal', '1');
      // Slow OS answer: the location step must stay up until it arrives.
      navigator.geolocation.getCurrentPosition = (ok) => {
        window.__geoAskedOn = (typeof OB_STEP_NAMES !== 'undefined' && typeof obState !== 'undefined') ? OB_STEP_NAMES[obState.screen] : '?';
        setTimeout(() => ok({ coords: { latitude: 32.75, longitude: -117.16 } }), 1500);
      };
    });
    const p = await ctx.newPage();
    const errs = []; p.on('pageerror', e => errs.push(e.message));
    await p.goto(`http://127.0.0.1:${port}/index.html?internal=1`);
    await p.waitForTimeout(3500);
    if (await p.$('#ageGateOverlay.open')) { await p.click('#ageGateOverlay .btn-submit'); await p.waitForTimeout(600); }
    check('e2e: age gate was shown to a fresh user and dismissed', await p.evaluate(() => !!localStorage.getItem('spotd-age-verified')));
    const step = () => p.evaluate(() => OB_STEP_NAMES[obState.screen]);
    const tap = async (txt) => { await p.click(`#onboardingOverlay .ob-screen--active >> text=${txt}`); await p.waitForTimeout(700); };
    await tap("Let's go"); await tap('San Diego, CA'); await p.waitForTimeout(400);
    await tap("Show me what"); await tap('Skip for now'); await tap('Show me everything'); await tap('TikTok'); await tap("I'm in");
    check('e2e: reached the location step', (await step()) === 'location', await step());
    await p.click('#obLocAllowBtn'); await p.waitForTimeout(500);
    check('e2e: location asked on the location step', (await p.evaluate(() => window.__geoAskedOn)) === 'location');
    check('e2e: step waits while the OS prompt is up', (await step()) === 'location');
    await p.waitForTimeout(1800);
    check('e2e: then moves on (web: alerts skipped → account)', (await step()) === 'account', await step());
    await tap('Not now — just browse'); await p.waitForTimeout(1200);
    const r = await p.evaluate(() => {
      const nav = document.getElementById('bottomNav');
      const navOk = !!nav && getComputedStyle(nav).display !== 'none' && nav.getBoundingClientRect().height > 0;
      return { navOk, overflow: document.body.style.overflow, ob: document.getElementById('onboardingOverlay').style.display,
        canScroll: document.scrollingElement.scrollHeight > innerHeight };
    });
    check('e2e: onboarding closed', r.ob === 'none');
    check('e2e: tab bar is in the DOM and visible after onboarding', r.navOk);
    check('e2e: document scroll is restored (no body lock)', r.overflow === '', r.overflow);
    if (r.canScroll) {
      await p.mouse.move(195, 500); await p.mouse.wheel(0, 400); await p.waitForTimeout(400);
      check('e2e: the feed actually scrolls', (await p.evaluate(() => scrollY)) > 0);
    } else console.log('onboarding-hotfix: feed too short to scroll-test (no venue data loaded)');
    check('e2e: no page errors', errs.length === 0, errs.join(' | '));
  } finally { await b.close(); server.close(); }
}

console.log(`onboarding-hotfix: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
