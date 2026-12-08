export const config = { runtime: 'edge' };

// Password-recovery emails must land back on the production portal —
// pinned here, never caller-supplied. NOTE: this URL must be in the
// Supabase Auth redirect allowlist (Dashboard → Authentication → URL
// Configuration → Redirect URLs) or GoTrue silently falls back to the
// Site URL and the reset panel never sees the recovery session.
const RECOVER_REDIRECT = 'https://www.spotd.biz/business-portal.html';

export default async function handler(req) {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' } });
  }
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey  = process.env.SUPABASE_SERVICE_KEY;
  if (!supabaseUrl || !serviceKey) return new Response(JSON.stringify({ error: 'Missing env vars' }), { status: 500, headers: { 'Content-Type': 'application/json' } });

  let body;
  try { body = await req.json(); } catch { return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers: { 'Content-Type': 'application/json' } }); }

  const { mode, email, password, name } = body;
  if (!mode || !email) return new Response(JSON.stringify({ error: 'Missing fields' }), { status: 400, headers: { 'Content-Type': 'application/json' } });

  // Password recovery (business portal "Forgot password?"): no password in
  // the request — GoTrue emails a reset link pointing at RECOVER_REDIRECT.
  // GoTrue answers success for unknown emails too, so this endpoint leaks
  // nothing about whether an account exists.
  if (mode === 'recover') {
    try {
      const res = await fetch(`${supabaseUrl}/auth/v1/recover?redirect_to=${encodeURIComponent(RECOVER_REDIRECT)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}` },
        body: JSON.stringify({ email })
      });
      const data = await res.json().catch(() => ({}));
      return new Response(JSON.stringify(data), { status: res.status, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message }), { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
  }

  // Email sign-in code (onboarding account step). otp_send asks GoTrue to
  // email a one-time code (creating the account on first use); otp_verify
  // trades email + code for a session. The email body is the project's
  // Magic Link template: it must include {{ .Token }} for the 6-digit code
  // (the link in it signs in too). Answers are passed through unchanged.
  if (mode === 'otp_send' || mode === 'otp_verify') {
    const code = String(body.code || '').replace(/\D/g, '');
    if (mode === 'otp_verify' && code.length < 6) {
      return new Response(JSON.stringify({ error: 'Enter the 6-digit code' }), { status: 400, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });
    }
    const url = mode === 'otp_send' ? `${supabaseUrl}/auth/v1/otp` : `${supabaseUrl}/auth/v1/verify`;
    const payload = mode === 'otp_send'
      ? { email, create_user: true, data: name ? { full_name: name } : undefined }
      : { type: 'email', email, token: code };
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}` },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      return new Response(JSON.stringify(data), { status: res.status, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message }), { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
  }

  if (!password) return new Response(JSON.stringify({ error: 'Missing fields' }), { status: 400, headers: { 'Content-Type': 'application/json' } });

  const endpoint = mode === 'signup'
    ? `${supabaseUrl}/auth/v1/signup`
    : `${supabaseUrl}/auth/v1/token?grant_type=password`;

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}` },
      body: JSON.stringify(mode === 'signup' ? { email, password, data: { full_name: name } } : { email, password })
    });
    const data = await res.json();
    return new Response(JSON.stringify(data), { status: res.status, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });
  } catch (e) {
    return new Response(JSON.stringify({ error: e.message }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}
