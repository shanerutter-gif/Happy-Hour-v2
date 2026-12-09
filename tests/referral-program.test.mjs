// Guards the Phase 8 referral program (2026-12-08): the profile program card,
// the Spotd Original badge (the orange verified check, 3 shares), the monthly
// raffle (5 shares or 5 referred signups), attribution, and NO auto popups.
// Run: node tests/referral-program.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFileSync(join(ROOT, p), 'utf8');
let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const app = read('js/app.js'), db = read('js/db.js'), sql = read('sql/referral-program-20261208.sql'), fix = read('sql/referral-signups-correction-20261208.sql');
const ov = read('css/app/15-overhaul.css');
const _rpStart = ov.lastIndexOf('/*', ov.indexOf('REFERRAL PROGRAM — Phase 8'));
const _rpNext = ov.indexOf('\n/* ════', _rpStart + 10);   // the referral block only, not the blocks after it
const block = ov.slice(_rpStart, _rpNext > 0 ? _rpNext : undefined);
const css = block.replace(/\/\*[\s\S]*?\*\//g, '');
const fn = (src, name, end) => { const i = src.indexOf(name); return i < 0 ? '' : src.slice(i, src.indexOf(end, i + name.length)); };

// ── Server side (SQL) ──
check('badge column on the profile record', /alter table public\.profiles add column if not exists spotd_original_at timestamptz/.test(sql));
check('clients cannot set the badge themselves (guard trigger)', sql.includes('trg_guard_spotd_original') && sql.includes("current_setting('spotd.award', true)"));
check('shares persisted server-side', sql.includes('create table if not exists public.referral_shares'));
check('raffle entries: one per user per monthly period', /unique \(user_id, period\)/.test(sql) && sql.includes('referral_raffle_entries'));
// 2026-12-08 correction: only confirmed signups count; shares earn nothing.
const evalFix = fix.slice(fix.indexOf('function public._referral_evaluate'), fix.indexOf('revoke all on function public._referral_evaluate'));
check('badge at 3 referred signups', /total_signups >= 3/.test(evalFix));
check('raffle at 5 referred signups in the month', /month_signups >= 5/.test(evalFix) && /_referral_period_start\(\)/.test(evalFix));
check('shares never award anything', !/referral_shares/.test(evalFix) && !/_referral_evaluate/.test(fix.slice(fix.indexOf('function public.record_referral_share'), fix.indexOf('function public.referral_program_state'))));
check('confirmed signup = referral within 30 days of the account', /r\.signed_up_at <= u\.created_at \+ interval '30 days'/.test(fix));
check('share-only credit removed', /delete from public\.referral_raffle_entries/.test(fix) && /set spotd_original_at = null[\s\S]*?_referral_signups\(p\.id\) < 3/.test(fix));
check('raffle entries can only qualify by signups', /check \(qualified_by = 'signups'\)/.test(fix));
check('state reports signups as the metric', /'metric',\s*'signups'/.test(fix) && !/'shares'/.test(fix.slice(fix.indexOf('function public.referral_program_state'))));
check('a new referral re-evaluates the REFERRER', sql.includes('_referral_evaluate(new.referrer_id)') && sql.includes('after insert on public.referrals'));
check('double taps within 20s count once', sql.includes("interval '20 seconds'"));
check('share RPC needs a signed-in user', /record_referral_share[\s\S]*?if uid is null then raise exception/.test(sql));
check('evaluator is not callable by clients', sql.includes('revoke all on function public._referral_evaluate(uuid) from public, anon, authenticated'));
check('admin raffle list is admin-gated', /admin_referral_raffle_entries[\s\S]*?if not public\.is_giveaway_admin\(\) then raise exception/.test(sql));
check('new tables have RLS on', (sql.match(/enable row level security/g) || []).length >= 2);

// ── Client data layer ──
check('state + share RPCs wired', db.includes(".rpc('referral_program_state')") && db.includes(".rpc('record_referral_share'"));
check('?ref= kept in localStorage too (deferred sign-in)', /localStorage\.setItem\(PENDING_REFERRAL_KEY/.test(db) && /localStorage\.getItem\(PENDING_REFERRAL_KEY\)/.test(db));
check('?ref= landing is tracked with the code', db.includes("track('referral_link_landing', { code })"));
check('email-code signups are credited too', /applyPendingAttribution\(user\.id\); \} catch \(e\) \{\}\s*try \{ await applyPendingReferral\(user\.id\)/.test(db));
check('OAuth credits new accounts only', db.includes('if (_isNew) { try { await applyPendingReferral(user.id); } catch(e) {} }'));
check('referral inserts carry the user JWT', /async function applyReferralCodeManually[\s\S]*?const client = _referralClient\(\);/.test(db));
check('applied referrals are tracked with the code + source', db.includes("track('referral_applied', { source: source || 'manual_modal', code: clean })"));
check('public profiles load the badge column', /fetchPublicProfile[\s\S]*?creator_tier, spotd_original_at'\)/.test(db));

// ── Profile UI ──
check('card lives on the profile page', app.includes('${_referralCardHTML()}') && app.includes('id="refTile"'));
check('card shows code, signups (all-time + month), badge + raffle progress', ['refTileCode', 'refTileCount', 'rpMonthCount', 'rpBadgeCount', 'rpRaffleCount'].every(id => app.includes(`id="${id}"`)));
check('card counters never use shares', !/st\.shares/.test(app) && !app.includes('id="rpShares"'));
check('card copy: signups count, sharing alone does not', app.includes("sharing on its own doesn't") && app.includes('to sign up with your code to earn the orange check'));
check('card uses the name "Spotd Original"', (app.match(/Spotd Original/g) || []).length >= 4);
check('badge rendered next to the name on both profiles', app.includes("typeof spotdOriginalBadge === 'function' ? spotdOriginalBadge(p) : ''"));
check('badge IS the orange verified check (same mark as officialBadge)', (() => {
  const path = (fn(app, 'function officialBadge(', '\n}').match(/d="([^"]+)"/) || [])[1];
  return !!path && app.includes(path) && fn(app, 'function _rpCheckSVG(', '\n}').includes(path) && fn(app, 'function _rpCheckSVG(', '\n}').includes('#FF6B4A');
})());
check('no invented numbers: failed load shows the error line', app.includes('id="rpError"') && /if \(!st\) \{ const e = \$\('rpError'\)/.test(app));
check('"Were you referred?" field on the profile, wired to the referrer credit', app.includes('Were you referred?') && app.includes("applyReferralCodeManually(code, 'profile_field')"));
check('nudge line copy', app.includes('Someone sent you? Add their code here'));
check('nudge only for users without a referrer, and stays dismissed', app.includes('nudge.hidden = referred || _rpNudgeDismissed()') && app.includes("RP_NUDGE_KEY + ':' + currentUser.id, '1'"));

// ── Share ──
const share = fn(app, 'async function openReferralShareSheet(', '\n}\n');
check('share event carries the sharer\'s code', share.includes("track('referral_shared', { method, code })"));
check('only completed shares are counted', share.indexOf("track('referral_share_cancelled'") < share.indexOf('recordReferralShare(') && /catch \(e\) \{[\s\S]*?return;\s*\}/.test(share));
check('native share plugin only inside the app', share.includes('_isCapacitorNative() && window.Capacitor?.Plugins?.Share'));

// Run the pure helpers.
const ctx = { esc: s => String(s), currentUser: null };
vm.createContext(ctx);
vm.runInContext(fn(app, 'function referralShareText(', '\n}\n') + '\n}\n' + fn(app, 'function _rpCheckSVG(', '\n}\n') + '\n}\n' + fn(app, 'function spotdOriginalBadge(', '\n}\n') + '\n}\n' + fn(app, 'function _rpMonthName(', '\n}\n') + '\n}\n', ctx);
const msg = vm.runInContext("referralShareText('SHANE7')", ctx);
check('message has the link AND the code', msg.link === 'https://www.spotd.biz/?ref=SHANE7' && msg.text.includes('Use my code SHANE7 when you sign up') && msg.text.includes(msg.link));
check('badge renders only when earned', vm.runInContext("spotdOriginalBadge({})", ctx) === '' && vm.runInContext("spotdOriginalBadge({spotd_original_at:'2026-12-08'})", ctx).includes('aria-label="Spotd Original"'));
check('editorial accounts never get a second check', vm.runInContext("spotdOriginalBadge({spotd_original_at:'2026-12-08', is_official:true})", ctx) === '');
check('raffle month label', vm.runInContext("_rpMonthName('2026-12')", ctx) === 'December');

// ── No automatic popups ──
check('no automatic referral popup anywhere', !app.includes('maybeShowPostSignupReferralModal') && !db.includes('maybeShowPostSignupReferralModal'));
check('program code never opens a modal by itself', !/openReferralCodeEntry\(/.test(fn(app, 'REFERRAL PROGRAM — Phase 8', '// ── REFERRAL CODE ENTRY')));

// ── CSS: tokens only, no blur on the in-list card ──
check('CSS block present', block.length > 200 && css.includes('.rp {'));
check('no backdrop-filter on the card', !/backdrop-filter/.test(css));
check('no hard-coded colours', !/#[0-9a-fA-F]{3,8}\b/.test(css) && !/rgba?\(/.test(css));
check('radii from tokens', !/border-radius:\s*\d/.test(css));
check('press is scale .98', /\.rp-share:active \{ scale: \.98; \}/.test(css));
check('reduced-motion fallback', css.includes('prefers-reduced-motion'));
check('16px input (no iOS zoom)', /\.rp-ref-input \{[^}]*font-size: 16px/.test(css));

console.log(`referral-program: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
