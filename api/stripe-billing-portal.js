// api/stripe-billing-portal.js
// Creates a Stripe Customer Portal session so owners can manage/cancel billing
//
// Required Vercel env vars:
//   STRIPE_SECRET_KEY     — sk_live_... or sk_test_...
//   SUPABASE_URL
//   SUPABASE_SERVICE_KEY
//   NEXT_PUBLIC_SITE_URL  — https://www.spotd.biz

export const config = { runtime: 'edge' };

import { UUID_RE, userFromToken, canManageVenue } from './_lib/venue-access.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export default async function handler(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 200, headers: CORS });
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const { STRIPE_SECRET_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY, NEXT_PUBLIC_SITE_URL } = process.env;
  if (!STRIPE_SECRET_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    return json({ error: 'Missing server configuration' }, 500);
  }

  const authHeader = req.headers.get('Authorization') || '';
  const token = authHeader.replace('Bearer ', '').trim();
  if (!token) return json({ error: 'Unauthorized' }, 401);

  let body;
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }

  const { venueId } = body;
  if (!venueId) return json({ error: 'venueId required' }, 400);

  if (!UUID_RE.test(venueId)) return json({ error: 'venueId must be a uuid' }, 400);

  const user = await userFromToken(SUPABASE_URL, SUPABASE_SERVICE_KEY, token);
  if (!user) return json({ error: 'Unauthorized' }, 401);

  const svc = { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` };
  const vRes = await fetch(`${SUPABASE_URL}/rest/v1/venues?id=eq.${venueId}&select=id,owner_id`, { headers: svc });
  const venue = vRes.ok ? (await vRes.json())[0] : null;
  if (!venue) return json({ error: 'Venue not found' }, 404);
  // Billing details belong to the owner: check before touching Stripe.
  if (!(await canManageVenue(SUPABASE_URL, SUPABASE_SERVICE_KEY, token, user, venue))) return json({ error: 'Forbidden' }, 403);

  const sRes = await fetch(`${SUPABASE_URL}/rest/v1/venue_subscriptions?venue_id=eq.${venueId}&stripe_customer_id=not.is.null&select=stripe_customer_id&order=created_at.desc&limit=1`, { headers: svc });
  if (!sRes.ok) return json({ error: 'Billing is unavailable right now' }, 502);
  const customer = ((await sRes.json())[0] || {}).stripe_customer_id;
  if (!customer) return json({ error: 'No billing account found for this venue' }, 400);

  // Create portal session
  const siteUrl = NEXT_PUBLIC_SITE_URL || 'https://www.spotd.biz';
  const params = new URLSearchParams({
    customer,
    return_url: `${siteUrl}/business-portal.html`,
  });

  const res = await fetch('https://api.stripe.com/v1/billing_portal/sessions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
  });

  const session = await res.json();
  if (session.error) return json({ error: session.error.message }, 400);

  return json({ url: session.url });
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  });
}
