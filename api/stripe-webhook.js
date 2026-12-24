// api/stripe-webhook.js
// Keeps venue plans in step with Stripe (Spotd Pro and Spotd Managed).
//
// Every write goes to public.venue_subscriptions; a database trigger rolls the
// rows up into venues.plan_tier (sql/venue-plans-20261224.sql). Nothing here
// writes to venues directly.
//
// Required Vercel env vars:
//   STRIPE_SECRET_KEY          — sk_live_... or sk_test_...
//   STRIPE_WEBHOOK_SECRET      — whsec_... (from Stripe webhook dashboard)
//   SUPABASE_URL               — https://opcskuzbdfrlnyhraysk.supabase.co
//   SUPABASE_SERVICE_KEY       — service_role key
//
// Stripe events handled:
//   checkout.session.completed             → record the subscription + its venue
//   customer.subscription.created/updated  → sync plan, status, renewal date
//   customer.subscription.deleted          → canceled
//   invoice.payment_failed                 → past_due (access stays while Stripe retries)
//   invoice.payment_succeeded              → re-sync after a renewal
//
// Which venue paid: the portal's buttons put the venue id on the Payment Link
// as client_reference_id. A payment made straight from the landing page has
// none, so it is matched by email to the payer's approved claim when exactly
// one venue fits. Otherwise the row is kept with venue_id null, to be attached
// by hand (see the SQL file's header), so no payment is ever lost.
// Which plan: js/plans.js tierForStripe (metadata plan_tier, else list price).

export const config = { runtime: 'edge' };

import plans from '../js/plans.js';
import { UUID_RE } from './_lib/venue-access.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Stripe-Signature',
};

export default async function handler(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 200, headers: CORS });
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;

  if (!STRIPE_SECRET_KEY || !STRIPE_WEBHOOK_SECRET || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    console.error('[stripe-webhook] missing STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET / SUPABASE_URL / SUPABASE_SERVICE_KEY');
    return new Response('Missing server configuration', { status: 500 });
  }

  // Verify Stripe signature
  const sig = req.headers.get('stripe-signature') || '';
  const rawBody = await req.text();

  let event;
  try {
    event = await verifyStripeSignature(rawBody, sig, STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return new Response(`Webhook Error: ${err.message}`, { status: 400 });
  }

  console.log(`[stripe-webhook] received: ${event.type}`);
  const db = { url: SUPABASE_URL, key: SUPABASE_SERVICE_KEY };
  const obj = event.data.object;

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        if (obj.mode !== 'subscription' || !obj.subscription) break;
        const sub = await fetchSubscription(obj.subscription, STRIPE_SECRET_KEY);
        const email = (obj.customer_details && obj.customer_details.email) || obj.customer_email || null;
        const venueId = await resolveVenue([obj.client_reference_id, obj.metadata && obj.metadata.venue_id, sub.metadata && sub.metadata.venue_id], email, db);
        await upsertSubscription({
          ...rowFrom(sub, obj.metadata),
          // Left out when unknown, so a replayed event never detaches a venue
          // that was matched by hand.
          ...(venueId ? { venue_id: venueId } : {}),
          stripe_checkout_session_id: obj.id,
          customer_email: email,
        }, db);
        if (venueId) console.log(`[stripe-webhook] subscription ${sub.id} recorded for venue ${venueId}`);
        else console.error(`[stripe-webhook] PAID BUT UNMATCHED: subscription ${sub.id} has no venue. Set venue_subscriptions.venue_id by hand.`);
        break;
      }

      case 'customer.subscription.created':
      case 'customer.subscription.updated':
        await syncSubscription(obj, db);
        break;

      case 'customer.subscription.deleted':
        await patchSubscription(obj.id, { status: 'canceled', cancel_at_period_end: false }, db);
        break;

      case 'invoice.payment_failed': {
        const subId = invoiceSubscription(obj);
        if (subId) await patchSubscription(subId, { status: 'past_due' }, db);
        break;
      }

      case 'invoice.payment_succeeded': {
        const subId = invoiceSubscription(obj);
        // The first invoice is covered by checkout.session.completed.
        if (!subId || obj.billing_reason === 'subscription_create') break;
        await syncSubscription(await fetchSubscription(subId, STRIPE_SECRET_KEY), db);
        break;
      }

      default:
        break; // other events are not ours
    }
  } catch (err) {
    // A 500 makes Stripe retry the event, so a database blip can't lose a plan.
    console.error('[stripe-webhook] handler error:', err);
    return new Response(`Handler error: ${err.message}`, { status: 500 });
  }

  return new Response(JSON.stringify({ received: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

// ── Mapping ──────────────────────────────────────────────────────────────────

const idOf = x => (x && typeof x === 'object' ? x.id : x) || null;

// Newer Stripe API versions moved the period to the subscription item and the
// invoice's subscription under parent; read both shapes.
export function rowFrom(sub, extraMetadata) {
  const item = sub.items && sub.items.data && sub.items.data[0];
  const price = item && item.price;
  const end = sub.current_period_end || (item && item.current_period_end);
  return {
    stripe_subscription_id: sub.id,
    stripe_customer_id: idOf(sub.customer),
    tier: plans.tierForStripe({ ...(extraMetadata || {}), ...(sub.metadata || {}) }, price && price.unit_amount, price && price.recurring && price.recurring.interval),
    status: sub.status,
    source: 'stripe',
    current_period_end: end ? new Date(end * 1000).toISOString() : null,
    cancel_at_period_end: !!sub.cancel_at_period_end,
  };
}

function invoiceSubscription(inv) {
  const d = inv.parent && inv.parent.subscription_details;
  return idOf(inv.subscription) || idOf(d && d.subscription);
}

// ── Supabase helpers ─────────────────────────────────────────────────────────

async function rest(db, path, init = {}) {
  const res = await fetch(`${db.url}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: db.key, Authorization: `Bearer ${db.key}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  if (!res.ok) throw new Error(`Supabase ${init.method || 'GET'} ${path.split('?')[0]} failed: ${res.status} ${await res.text()}`);
  return res;
}

async function resolveVenue(candidates, email, db) {
  const id = candidates.find(c => typeof c === 'string' && UUID_RE.test(c));
  if (id) {
    const rows = await (await rest(db, `venues?id=eq.${id}&select=id`)).json();
    if (rows[0]) return rows[0].id;
  }
  if (!email) return null;
  const want = email.trim().toLowerCase();
  const claims = await (await rest(db, `venue_claims?status=eq.approved&contact_email=ilike.${encodeURIComponent(want)}&select=venue_id,contact_email`)).json();
  // ilike treats _ as a wildcard, so confirm the address exactly.
  const venues = [...new Set(claims.filter(c => c.venue_id && String(c.contact_email).trim().toLowerCase() === want).map(c => c.venue_id))];
  return venues.length === 1 ? venues[0] : null;
}

async function upsertSubscription(row, db) {
  await rest(db, 'venue_subscriptions?on_conflict=stripe_subscription_id', {
    method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(row),
  });
}

// Returns how many rows changed.
async function patchSubscription(subId, fields, db) {
  const res = await rest(db, `venue_subscriptions?stripe_subscription_id=eq.${encodeURIComponent(subId)}`, {
    method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(fields),
  });
  return (await res.json()).length;
}

async function syncSubscription(sub, db) {
  const row = rowFrom(sub);
  if (await patchSubscription(sub.id, row, db)) return;
  // Not recorded yet. Subscriptions made by hand in Stripe can name their venue
  // in metadata; a Payment Link's is recorded by checkout.session.completed.
  const venueId = sub.metadata && sub.metadata.venue_id ? await resolveVenue([sub.metadata.venue_id], null, db) : null;
  if (venueId) await upsertSubscription({ ...row, venue_id: venueId }, db);
}

// ── Stripe helpers ───────────────────────────────────────────────────────────

async function fetchSubscription(id, secretKey) {
  const res = await fetch(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(idOf(id))}`, {
    headers: { 'Authorization': `Bearer ${secretKey}` }
  });
  const sub = await res.json();
  if (!res.ok || !sub || !sub.id) throw new Error(`Stripe subscription read failed: ${res.status}`);
  return sub;
}

// ── Stripe webhook signature verification (HMAC-SHA256) ─────────────────────
// Implements https://stripe.com/docs/webhooks/signatures without the SDK

async function verifyStripeSignature(payload, sigHeader, secret) {
  // sigHeader format: t=timestamp,v1=signature,v1=signature...
  const parts = Object.fromEntries(
    sigHeader.split(',').map(p => {
      const idx = p.indexOf('=');
      return [p.slice(0, idx), p.slice(idx + 1)];
    })
  );

  const timestamp = parts['t'];
  const signatures = sigHeader
    .split(',')
    .filter(p => p.startsWith('v1='))
    .map(p => p.slice(3));

  if (!timestamp || signatures.length === 0) {
    throw new Error('Invalid signature header');
  }

  // Check timestamp tolerance (5 min)
  const tolerance = 300;
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - parseInt(timestamp, 10)) > tolerance) {
    throw new Error('Timestamp outside tolerance');
  }

  // Compute expected signature
  const signedPayload = `${timestamp}.${payload}`;
  const encoder = new TextEncoder();
  const keyData = encoder.encode(secret);
  const messageData = encoder.encode(signedPayload);

  const cryptoKey = await crypto.subtle.importKey(
    'raw', keyData, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const signatureBuffer = await crypto.subtle.sign('HMAC', cryptoKey, messageData);
  const expectedSig = Array.from(new Uint8Array(signatureBuffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');

  const isValid = signatures.some(sig => sig === expectedSig);
  if (!isValid) throw new Error('Signature mismatch');

  // Parse and return the event
  return JSON.parse(payload);
}
