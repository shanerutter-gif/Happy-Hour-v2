// Business-portal password recovery — test harness (node).
// Run: node tests/business-password-recovery.test.mjs
// Covers:
//   1. /api/auth recover mode end to end (stubbed fetch): GoTrue recover
//      endpoint, production redirect pinned server-side, no password needed
//   2. /api/auth regressions: signin/signup still require a password,
//      signup still passes full_name, signin still hits the token endpoint
//   3. Portal wiring (source checks): forgot link + panels, the recovery
//      handler runs before the restored-session fast path
//   4. Portal handleForgot: identical neutral confirmation for a clean
//      send, an upstream error, and a thrown exception (no enumeration)
//   5. Portal handleResetPassword: length + match validation; success
//      drops the recovery session and routes to sign-in
//   6. Portal handleRecoveryRedirect: recovery hash → session stored +
//      reset panel; expired-link hash → forgot panel + plain error;
//      ordinary load → no-op

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0, failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; }
  else { failed++; failures.push(`${name}${detail ? ' — ' + detail : ''}`); }
}

// ── brace-aware function extractor (lexical stack: strings/comments/template ${} handled)
function extractFunction(src, startMarker) {
  const start = src.indexOf(startMarker);
  if (start < 0) throw new Error('marker not found: ' + startMarker);
  let i = src.indexOf('{', start);
  let depth = 0;
  const stack = [{ t: 'code' }]; // code | sq | dq | tpl | expr | line | block
  const top = () => stack[stack.length - 1];
  while (i < src.length) {
    const ch = src[i], nx = src[i + 1], m = top().t;
    if (m === 'line') { if (ch === '\n') stack.pop(); i++; continue; }
    if (m === 'block') { if (ch === '*' && nx === '/') { stack.pop(); i += 2; } else i++; continue; }
    if (m === 'sq' || m === 'dq' || m === 'tpl') {
      if (ch === '\\') { i += 2; continue; }
      const close = m === 'sq' ? "'" : m === 'dq' ? '"' : '`';
      if (ch === close) { stack.pop(); i++; continue; }
      if (m === 'tpl' && ch === '$' && nx === '{') { depth++; stack.push({ t: 'expr', d: depth }); i += 2; continue; }
      i++; continue;
    }
    // code or expr
    if (ch === '/' && nx === '/') { stack.push({ t: 'line' }); i += 2; continue; }
    if (ch === '/' && nx === '*') { stack.push({ t: 'block' }); i += 2; continue; }
    if (ch === "'") { stack.push({ t: 'sq' }); i++; continue; }
    if (ch === '"') { stack.push({ t: 'dq' }); i++; continue; }
    if (ch === '`') { stack.push({ t: 'tpl' }); i++; continue; }
    if (ch === '{') { depth++; i++; continue; }
    if (ch === '}') {
      depth--;
      if (m === 'expr' && depth === top().d - 1) stack.pop();
      if (depth === 0 && m === 'code') return src.slice(start, i + 1);
      i++; continue;
    }
    i++; continue;
  }
  throw new Error('unbalanced braces for ' + startMarker);
}

// ═══════════════════════════════════════════════════════════════
// 1 + 2. /api/auth — recover mode + signup/signin regressions
// ═══════════════════════════════════════════════════════════════
{
  process.env.SUPABASE_URL = 'https://proj.example.supabase.co';
  process.env.SUPABASE_SERVICE_KEY = 'service-key-test';
  const mod = await import('../api/auth.js');
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    return { status: 200, json: async () => ({}) };
  };
  const post = (body) => mod.default(new Request('https://www.spotd.biz/api/auth', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));

  // Recover: no password in the request, GoTrue recover endpoint, and the
  // redirect is pinned to the production portal — never caller-supplied.
  let res = await post({ mode: 'recover', email: 'owner@bar.com', redirect_to: 'https://evil.example/phish' });
  check('auth recover: succeeds without a password', res.status === 200, `status ${res.status}`);
  check('auth recover: exactly one upstream call', calls.length === 1, `${calls.length} calls`);
  check('auth recover: hits the GoTrue recover endpoint',
    calls[0].url.startsWith('https://proj.example.supabase.co/auth/v1/recover?'), calls[0].url);
  const redirectTo = new URL(calls[0].url).searchParams.get('redirect_to');
  check('auth recover: redirect pinned to the production portal',
    redirectTo === 'https://www.spotd.biz/business-portal.html', String(redirectTo));
  check('auth recover: body is just the email',
    calls[0].body && calls[0].body.email === 'owner@bar.com' && !('password' in calls[0].body));

  // Recover without an email → 400, no upstream call.
  calls.length = 0;
  res = await post({ mode: 'recover' });
  check('auth recover: missing email → 400, nothing sent upstream',
    res.status === 400 && calls.length === 0, `status ${res.status}, ${calls.length} calls`);

  // Regressions: the password requirement still guards signup/signin.
  calls.length = 0;
  res = await post({ mode: 'signin', email: 'owner@bar.com' });
  check('auth signin: missing password → 400', res.status === 400 && calls.length === 0);
  res = await post({ mode: 'signup', email: 'owner@bar.com', name: 'Jane' });
  check('auth signup: missing password → 400', res.status === 400 && calls.length === 0);

  calls.length = 0;
  res = await post({ mode: 'signin', email: 'owner@bar.com', password: 'hunter2!' });
  check('auth signin: still hits the token endpoint',
    res.status === 200 && calls.length === 1 &&
    calls[0].url === 'https://proj.example.supabase.co/auth/v1/token?grant_type=password' &&
    calls[0].body.email === 'owner@bar.com' && calls[0].body.password === 'hunter2!');

  calls.length = 0;
  res = await post({ mode: 'signup', email: 'owner@bar.com', password: 'hunter2!', name: 'Jane' });
  check('auth signup: still hits signup and passes full_name',
    res.status === 200 && calls.length === 1 &&
    calls[0].url === 'https://proj.example.supabase.co/auth/v1/signup' &&
    calls[0].body.data && calls[0].body.data.full_name === 'Jane');

  res = await mod.default(new Request('https://www.spotd.biz/api/auth', { method: 'GET' }));
  check('auth: non-POST → 405', res.status === 405, `status ${res.status}`);

  globalThis.fetch = realFetch;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_KEY;
}

// ═══════════════════════════════════════════════════════════════
// 3. Portal wiring (source checks)
// ═══════════════════════════════════════════════════════════════
const html = readFileSync(join(ROOT, 'business-portal.html'), 'utf8');
{
  check('portal: login panel carries the Forgot password link',
    html.includes('onclick="showForgot()"') && html.includes('Forgot password?'));
  check('portal: forgot panel with email field + handler',
    html.includes('id="tab-forgot"') && html.includes('id="forgot-email"') &&
    html.includes('onclick="handleForgot()"'));
  check('portal: reset panel with both password fields + handler',
    html.includes('id="tab-reset"') && html.includes('id="reset-password"') &&
    html.includes('id="reset-password2"') && html.includes('onclick="handleResetPassword()"'));
  check('portal: reset request goes through /api/auth recover mode',
    html.includes("body: JSON.stringify({ mode: 'recover', email })"));
  check('portal: password update is the GoTrue PUT /auth/v1/user call',
    html.includes('`${SUPABASE_URL}/auth/v1/user`') && html.includes("method: 'PUT'"));
  check('portal: recovery handling runs before the restored-session fast path',
    html.includes('if (await handleRecoveryRedirect()) return;') &&
    html.indexOf('if (await handleRecoveryRedirect()) return;') < html.indexOf('if (checkSession())'));
  const switchSrc = extractFunction(html, 'function switchTab(tab)');
  check('portal: switchTab routes through the shared panel helper',
    switchSrc.includes("showAuthPanel(tab === 'login' ? 'tab-login' : 'tab-signup')"));
}

// ═══════════════════════════════════════════════════════════════
// 4. handleForgot — one neutral confirmation, whatever happened
// ═══════════════════════════════════════════════════════════════
{
  const fnSrc = extractFunction(html, 'async function handleForgot()');
  const NEUTRAL = "If an account exists for that email, we've sent a password reset link. Check your inbox.";
  function makeForgot({ email = 'owner@bar.com', result = { data: {} }, throws = false } = {}) {
    const msgs = [];
    let resetCalls = 0;
    const sandbox = {
      document: { getElementById: (id) => (id === 'forgot-email' ? { value: email } : null) },
      showMsg: (id, text, type) => msgs.push({ id, text, type }),
      sb: {
        requestPasswordReset: async () => {
          resetCalls++;
          if (throws) throw new Error('network down');
          return result;
        },
      },
      console,
    };
    const factory = new Function(...Object.keys(sandbox), `${fnSrc}\nreturn handleForgot;`);
    return { run: factory(...Object.values(sandbox)), msgs, resetCalls: () => resetCalls };
  }

  let f = makeForgot();
  await f.run();
  check('forgot: clean send → neutral success confirmation',
    f.resetCalls() === 1 && f.msgs.length === 2 &&
    f.msgs[1].text === NEUTRAL && f.msgs[1].type === 'success',
    JSON.stringify(f.msgs));

  f = makeForgot({ result: { error: { message: 'rate limited' } } });
  await f.run();
  check('forgot: upstream error → same neutral confirmation (no enumeration)',
    f.msgs.length === 2 && f.msgs[1].text === NEUTRAL && f.msgs[1].type === 'success',
    JSON.stringify(f.msgs));

  f = makeForgot({ throws: true });
  await f.run();
  check('forgot: thrown exception → same neutral confirmation',
    f.msgs.length === 2 && f.msgs[1].text === NEUTRAL && f.msgs[1].type === 'success',
    JSON.stringify(f.msgs));

  f = makeForgot({ email: '   ' });
  await f.run();
  check('forgot: empty email → plain error, nothing sent',
    f.resetCalls() === 0 && f.msgs.length === 1 &&
    f.msgs[0].text === 'Please enter your email.' && f.msgs[0].type === 'error',
    JSON.stringify(f.msgs));
}

// ═══════════════════════════════════════════════════════════════
// 5. handleResetPassword — validation, then session dropped
// ═══════════════════════════════════════════════════════════════
{
  const fnSrc = extractFunction(html, 'async function handleResetPassword()');
  function makeReset({ p1 = '', p2 = '', updateResult = { data: {} } } = {}) {
    const msgs = [];
    const calls = { update: [], clear: 0, back: 0 };
    const fields = { 'reset-password': { value: p1 }, 'reset-password2': { value: p2 } };
    const sandbox = {
      document: { getElementById: (id) => fields[id] },
      showMsg: (id, text, type) => msgs.push({ id, text, type }),
      sb: { updatePassword: async (pw) => { calls.update.push(pw); return updateResult; } },
      clearSession: () => { calls.clear++; },
      backToLogin: () => { calls.back++; },
      console,
    };
    const factory = new Function(...Object.keys(sandbox), `${fnSrc}\nreturn handleResetPassword;`);
    return { run: factory(...Object.values(sandbox)), msgs, calls };
  }

  let r = makeReset({ p1: 'short', p2: 'short' });
  await r.run();
  check('reset: under 8 chars → error, no update attempted',
    r.calls.update.length === 0 && r.msgs[0].type === 'error' &&
    r.msgs[0].text === 'Password must be at least 8 characters.');

  r = makeReset({ p1: 'longenough1', p2: 'longenough2' });
  await r.run();
  check('reset: mismatched passwords → error, no update attempted',
    r.calls.update.length === 0 && r.msgs[0].type === 'error' &&
    r.msgs[0].text === "Passwords don't match.");

  r = makeReset({ p1: 'longenough1', p2: 'longenough1' });
  await r.run();
  check('reset: success updates the password with the new value',
    r.calls.update.length === 1 && r.calls.update[0] === 'longenough1');
  check('reset: success drops the recovery session and routes to sign-in',
    r.calls.clear === 1 && r.calls.back === 1 &&
    r.msgs[r.msgs.length - 1].text === 'Password updated. Sign in with your new password.' &&
    r.msgs[r.msgs.length - 1].type === 'success',
    JSON.stringify(r.msgs));

  r = makeReset({ p1: 'longenough1', p2: 'longenough1', updateResult: { error: { message: 'Session expired' } } });
  await r.run();
  check('reset: update failure surfaces the error and keeps the session',
    r.calls.clear === 0 && r.calls.back === 0 &&
    r.msgs[r.msgs.length - 1].type === 'error' &&
    r.msgs[r.msgs.length - 1].text === 'Session expired');
}

// ═══════════════════════════════════════════════════════════════
// 6. handleRecoveryRedirect — hash in, right panel up
// ═══════════════════════════════════════════════════════════════
{
  const fnSrc = extractFunction(html, 'async function handleRecoveryRedirect()');
  const PREAMBLE = "const SUPABASE_URL = 'https://proj.example.supabase.co';\nconst SUPABASE_ANON = 'anon-test';";
  function makeRedirect({ hash = '', userOk = true } = {}) {
    const calls = { saved: [], forgot: 0, reset: 0, replaced: 0, fetch: [] };
    const msgs = [];
    const sandbox = {
      window: { location: { hash, pathname: '/business-portal.html' } },
      history: { replaceState: () => { calls.replaced++; } },
      fetch: async (url, opts = {}) => {
        calls.fetch.push({ url: String(url), headers: opts.headers || {} });
        return { ok: userOk, json: async () => ({ id: 'u-rec', email: 'owner@bar.com' }) };
      },
      saveSession: (s) => calls.saved.push(s),
      showForgot: () => { calls.forgot++; },
      showResetPanel: () => { calls.reset++; },
      showMsg: (id, text, type) => msgs.push({ id, text, type }),
      console,
    };
    const factory = new Function(...Object.keys(sandbox), `${PREAMBLE}\n${fnSrc}\nreturn handleRecoveryRedirect;`);
    return { run: factory(...Object.values(sandbox)), calls, msgs };
  }

  let d = makeRedirect({ hash: '#access_token=tok123&refresh_token=ref456&token_type=bearer&type=recovery' });
  let handled = await d.run();
  check('recovery: valid recovery hash is handled', handled === true);
  check('recovery: user fetched with the recovery token',
    d.calls.fetch.length === 1 && d.calls.fetch[0].url === 'https://proj.example.supabase.co/auth/v1/user' &&
    d.calls.fetch[0].headers.Authorization === 'Bearer tok123');
  check('recovery: session stored in sign-in shape',
    d.calls.saved.length === 1 && d.calls.saved[0].access_token === 'tok123' &&
    d.calls.saved[0].refresh_token === 'ref456' &&
    d.calls.saved[0].user && d.calls.saved[0].user.email === 'owner@bar.com');
  check('recovery: reset panel shown, URL cleaned',
    d.calls.reset === 1 && d.calls.forgot === 0 && d.calls.replaced === 1);

  d = makeRedirect({ hash: '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired' });
  handled = await d.run();
  check('recovery: expired-link hash is handled', handled === true);
  check('recovery: expired link → forgot panel + plain error, no session stored',
    d.calls.forgot === 1 && d.calls.reset === 0 && d.calls.saved.length === 0 &&
    d.msgs.length === 1 && d.msgs[0].type === 'error' && d.msgs[0].text.includes('expired'),
    JSON.stringify(d.msgs));

  d = makeRedirect({ hash: '' });
  handled = await d.run();
  check('recovery: ordinary page load is a no-op',
    handled === false && d.calls.saved.length === 0 && d.calls.fetch.length === 0);
}

// ── report ──
console.log(`\n${passed} passed, ${failed} failed`);
if (failures.length) {
  console.log('FAILURES:');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
