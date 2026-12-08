// Onboarding functional rework (Phase 6, 2026-12-08): opener over live data,
// one-tap attribution, location priming, deferred sign-in, alert preferences
// before the notification prompt, step instrumentation. HARD CONSTRAINT: the
// social-proof numbers and the slides' claims are unchanged.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let passed = 0, failed = 0;
function check(name, ok) { if (ok) passed++; else { failed++; console.error('FAIL:', name); } }

const html = readFileSync('index.html', 'utf8');
const ob = readFileSync('js/onboarding.js', 'utf8');
const app = readFileSync('js/app.js', 'utf8');
const push = readFileSync('js/push.js', 'utf8');
const runner = readFileSync('api/push-runner.js', 'utf8');
const sql = readFileSync('sql/alert-prefs-20261208.sql', 'utf8');
const ov = readFileSync('css/app/15-overhaul.css', 'utf8');
const _os = ov.indexOf('ONBOARDING v2 — Phase 6'), _oe = ov.indexOf('MAP — Phase 7', _os);
const css = ov.slice(_os, _oe > 0 ? _oe : undefined).replace(/\/\*[\s\S]*?\*\//g, '');

// ── The numbers stay ──
check('opener keeps the "65 happy-hour deals tonight" pill', /<span class="ob-live-num">65<\/span> happy-hour deals tonight/.test(html));
check('opener keeps its headline + sub', html.includes('Find your spot.<br><span class="ob-accent">Share your night.</span>')
  && html.includes("The best happy hours, events and local spots — plus a dead-simple way to show friends what you're actually up to."));
check('city taglines unchanged', ['670+', '370+', '620+', '490+', '560+', '450+'].every(t => ob.includes(`tagline: '${t} spots live'`)));
check('liveCount seed unchanged', /liveCount: 65,/.test(ob));
check('map slide still shows the config count', html.includes('id="obScreen1Title"><span class="ob-live-num">65</span> deals are live right now.'));

// ── Step map ──
const screens = [...html.matchAll(/<div class="ob-screen ob-screen--(?:active|next)[^"]*" id="(\w+)"/g)].map(m => m[1]);
check('10 steps in order; the account step is last (hotfix 2026-12-08)', JSON.stringify(screens) === JSON.stringify(
  ['obScreen0', 'obScreenCity', 'obScreen1', 'obScreen2', 'obScreen3', 'obScreen4', 'obScreenSocial', 'obScreenLocation', 'obScreenAlerts', 'obScreenAccount']));
check('old sign-up wall gone (the account step is skippable)', !html.includes('id="obScreen5"') && !html.includes('obGuestSkip()'));
check('10 progress dots', (html.slice(html.indexOf('id="obDots"'), html.indexOf('Screen 0: Opener')).match(/class="ob-dot/g) || []).length === 10);
check('totalScreens = 10 and OB_STEP names match', /totalScreens: 10,/.test(ob)
  && /const OB_STEP_NAMES = \['opener', 'city', 'map', 'vibe', 'neighborhood', 'attribution', 'social', 'location', 'alerts', 'account'\];/.test(ob));
check('last step finishes into the app (no cap at the last screen)', /if \(n >= obState\.totalScreens\) \{ obFinishFlow\(\); return; \}/.test(ob));

// ── (a) Opener over live data ──
check('opener enters the city behind the overlay', /function _obOpenOverLiveCity\(\)[\s\S]*?enterCity\(slug, cfg\.name, cfg\.state\)/.test(ob) && /obGoTo\(0\);\s*_obOpenOverLiveCity\(\);/.test(ob));
check('3 real deals from loaded venues (hhActive / hhNextStartToday)', /const OB_LIVE_ROWS = 3;/.test(ob) && /hhActive\(v\)/.test(ob) && /hhNextStartToday\(v\)/.test(ob));
check('count is the exact live (or starts-later) count', /p\.live \+ '<\/span> happy hour' \+ \(p\.live === 1 \? '' : 's'\) \+ ' on right now in '/.test(ob));
check('no fake rows: empty state renders nothing', /if \(!p\.rows\.length\) \{ _obSetLiveCopy\(\{ empty: true \}\); return; \}/.test(ob) && /\.ob-live-deals\.ob-ld--empty \{ display: none; \}|\.ob-live-deals:empty, \.ob-live-deals\.ob-ld--empty \{ display: none; \}/.test(css));
check('opener is a full-screen takeover; its live deals sit on one glass card', !/ob-overlay--live \{/.test(css) && /#onboardingOverlay \.ob-live-deals\.ob-ld--ready \{[^}]*backdrop-filter: var\(--glass-blur\)/.test(css));

// Run the deal picker on fake venues
{
  const src = ob.slice(ob.indexOf('function _obLivePicks('), ob.indexOf('function _obFmtMin('));
  const venues = [
    { id: 1, name: 'A', photo_url: 'x', live: 90, deal: '$5 wells' },
    { id: 2, name: 'B', photo_url: 'x', live: 30, deal: '$6 drafts' },
    { id: 3, name: 'C', photo_url: 'x', live: 50, deal: 'Bingo on select Saturdays, $5' },   // wrong day
    { id: 4, name: 'D', photo_url: null, live: 60, deal: '$4 beer' },                        // no photo
    { id: 5, name: 'E', photo_url: 'x', start: 1100, deal: '$7 margs' },
    { id: 6, name: 'F', photo_url: 'x' },                                                   // no HH
  ];
  const ctx = {
    hhActive: v => v.live ? { remaining: v.live } : null,
    hhNextStartToday: v => v.start ?? null,
    cardDealText: v => v.deal || '',
    hhNow: () => ({ day: 2, min: 900 }),   // Tuesday
    venues,
  };
  vm.runInNewContext('const OB_LIVE_ROWS = 3;\n' + src + '\nvar out = _obLivePicks(venues);', ctx);
  const out = ctx.out;
  check('picker: counts every live venue, keeps only usable rows, longest-running first, tops up with later',
    out.live === 4 && out.later === 1 && out.rows.map(r => r.v.name).join() === 'A,B,E');
}

// ── (b) Attribution ──
check('attribution asks about Spotd with one-tap chips', html.includes('How did you hear about Spotd?') && html.includes('ob-attr-grid ob-attr-grid--chips'));
check('one Skip on the attribution step', (html.slice(html.indexOf('id="obScreen4"'), html.indexOf('id="obScreenSocial"')).match(/obAttributionSkip\(\)/g) || []).length === 1);
check('answer survives until a later-session signup', /sessionStorage\.setItem\(OB_ATTRIBUTION_KEY, source\); localStorage\.setItem\(OB_ATTRIBUTION_KEY, source\);/.test(ob));

// ── (c) Location priming ──
check('onboarding location step: purpose line + Not now', html.includes('Your location only sorts spots by distance — it stays on your phone.') && /onclick="obLocationNotNow\(\)">Not now/.test(html));
check('automatic OS ask is primed first, never during onboarding', /const _primeThenRequest = \(\) => \{\s*if \(window\.__obActive\) return;\s*openLocationPrime\(\(done\) => _requestLocation\('prime', done\)\);/.test(app)
  && (app.match(/_primeThenRequest\(\);/g) || []).length === 2);
check('primer skipped when the browser already decided', /if \(r\.state === 'granted'\) \{ onAllow\(\(\) => \{\}\); return; \}\s*if \(r\.state === 'denied'\) return;/.test(app));
check('Not now keeps the every-3rd-open re-ask', /function locationPrimeChoice[\s\S]*?localStorage\.setItem\('spotd-location-deny-count', '0'\)/.test(app));

// ── (d) Deferred sign-in ──
check('save / check-in / follow open the benefit gate for guests', /if \(!currentUser && ACCOUNT_GATE\[context\] && !\(opts && opts\.direct\)\) \{ openAccountGate\(context\); return; \}/.test(app)
  && /favorite: \{ trigger: 'save'/.test(app) && /checkin:  \{ trigger: 'checkin'/.test(app) && /follow:   \{ trigger: 'follow'/.test(app));
check('gate has Not now', /class="gate-notnow" onclick="accountGateNotNow\(\)">Not now/.test(app));
check('gate choices reach the real auth sheet directly', /openAuth\(choice === 'signin' \? 'signin' : 'signup', ctx, \{ direct: true \}\)/.test(app));

// ── (e) Alerts before the notification prompt ──
check('alert types state what + how often', /at most once a day, late afternoon/.test(app) && /only when it happens/.test(app));
check('prompt only after the choices, only if something is on', /if \(\(prefs\.daily \|\| prefs\.social\) && typeof requestPushWithTracking === 'function'\)/.test(ob));
check('native app only (web push is inert)', /if \(typeof isNative !== 'function' \|\| !isNative\(\)\) return false;/.test(ob) && /if \(!isNative\(\)\) return;/.test(push));
check('soft prompt replaced by the preferences sheet', /if \(typeof openAlertPrefsSheet === 'function'\) \{ openAlertPrefsSheet\('app'\); return; \}/.test(push));
check('server enforces daily (push-runner) and social (send_push_to_user)',
  /alert_prefs->>daily=eq\.false/.test(runner) && /filter\(t => !optedOut\.has\(t\.user_id\)\)/.test(runner)
  && /\(alert_prefs ->> 'social'\) = 'false'/.test(sql) && /<> 'venue-request'/.test(sql));
check('guest choice is written to the profile on sign-in', /function _syncAlertPrefsOnAuth\(\)/.test(app) && /if \(user\) \{ _accountGateConverted\(\); _syncAlertPrefsOnAuth\(\); \}/.test(app));
check('settings can change alerts later', /id="setAlertToggles">\$\{alertPrefsToggleHTML\(getAlertPrefs\(\), 'set', true\)\}/.test(app));

// ── Instrumentation ──
for (const ev of ['onboarding_step_viewed', 'onboarding_step_completed', 'onboarding_completed', 'location_permission', 'location_prime_choice',
  'push_permission', 'alerts_prefs_saved', 'account_gate_shown', 'account_gate_choice', 'account_gate_converted', 'first_checkin', 'onboarding_opener_live']) {
  check('tracks ' + ev, ob.includes(`'${ev}'`) || app.includes(`'${ev}'`));
}
check('first check-in timed once from onboarding start', /_trackFirstCheckin\(venueId\);/.test(app) && /spotd-first-checkin-tracked/.test(app) && /seconds_since_start/.test(app));

// ── Glass + tokens ──
check('no hard-coded colours or radii', !/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(css)
  && [...css.matchAll(/border(?:-[a-z]+)*-radius\s*:\s*([^;]+);/g)].every(m => /^(0|var\(--r-[a-z]+\)( var\(--r-[a-z]+\) 0 0)?)$/.test(m[1].trim())));
const blurred = [...css.matchAll(/([^{}]+)\{[^}]*backdrop-filter:\s*var\(--glass-blur\)/g)].map(m => m[1].trim());
check('blur only on single surfaces (opener deals card, gate / priming sheets)', blurred.length === 2 && blurred.every(s => /ob-live-deals|gate-sheet/.test(s)));

console.log(`onboarding-phase6: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
