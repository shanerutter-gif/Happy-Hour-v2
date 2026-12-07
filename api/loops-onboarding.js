export const config = { runtime: 'edge' };

export default async function handler(req) {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: corsHeaders() });
  }
  if (req.method !== 'POST') return jsonRes({ error: 'Method not allowed' }, 405);

  const loopsKey = process.env.LOOPS_API_KEY;
  if (!loopsKey) return jsonRes({ error: 'Missing LOOPS_API_KEY' }, 500);

  let body;
  try { body = await req.json(); } catch { return jsonRes({ error: 'Invalid JSON' }, 400); }

  const { email, firstName, userId, source, city_slug, cityName, vibes, neighborhood, platform, sourceDetail, eventName } = body;
  if (!email) return jsonRes({ error: 'Email required' }, 400);

  // Lifecycle event fired after the contact write. Defaults to the consumer
  // 'signup' event; a caller with its own lifecycle (the business portal)
  // passes its own dotted event name (e.g. 'business_portal.signup') so its
  // contacts don't also enter the consumer signup automations. Restricted
  // to the dotted/lowercase shape every existing Loops event uses.
  const lifecycleEvent = (typeof eventName === 'string' && /^[a-z0-9]+([._][a-z0-9]+)*$/.test(eventName))
    ? eventName
    : 'signup';

  const loopsHeaders = {
    'Authorization': `Bearer ${loopsKey}`,
    'Content-Type': 'application/json',
  };

  try {
    // 1. Create or update contact in Loops.
    //    The onboarding-context fields (city/vibes/platform/attribution) are
    //    written as top-level custom properties — only included when present so
    //    we never overwrite an existing value with a blank.
    const contactBody = {
      email,
      firstName: firstName || email.split('@')[0],
      userId: userId || undefined,
      source: source || 'app',
      userGroup: 'new-signup',
    };
    if (city_slug)    contactBody.city_slug = city_slug;
    if (cityName)     contactBody.cityName = cityName;
    if (vibes)        contactBody.vibes = vibes;
    if (neighborhood) contactBody.neighborhood = neighborhood;
    if (platform)     contactBody.platform = platform;
    if (sourceDetail) contactBody.sourceDetail = sourceDetail;

    const contactRes = await fetch('https://app.loops.so/api/v1/contacts/create', {
      method: 'POST',
      headers: loopsHeaders,
      body: JSON.stringify(contactBody),
    });

    // 409 = contact exists, that's fine (idempotent)
    if (!contactRes.ok && contactRes.status !== 409) {
      const err = await contactRes.text();
      console.error('[Loops] Contact create failed:', contactRes.status, err);
      return jsonRes({ error: 'Failed to create contact', detail: err }, contactRes.status);
    }

    // 2. Send the lifecycle event to trigger the matching Loop
    const eventRes = await fetch('https://app.loops.so/api/v1/events/send', {
      method: 'POST',
      headers: loopsHeaders,
      body: JSON.stringify({
        email,
        eventName: lifecycleEvent,
      }),
    });

    if (!eventRes.ok) {
      const err = await eventRes.text();
      console.error('[Loops] Event send failed:', eventRes.status, err);
      return jsonRes({ error: 'Failed to send event', detail: err }, eventRes.status);
    }

    return jsonRes({ success: true });
  } catch (e) {
    console.error('[Loops] Error:', e.message);
    return jsonRes({ error: e.message }, 500);
  }
}

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders() },
  });
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}
