// Email-capture contacts → Loops. Contact properties only: this file sends no
// events and no emails.
//
// A Loops workflow can also start by itself when a contact is added or one of
// its properties changes. Friday Drop signups must not start anything until
// the owner turns sending on, so before the first write we read the account's
// workflows and hold the signup (loops_status 'held', reason in loops_error)
// if a running one would be started by it. A failed check holds it too.
const LOOPS = 'https://app.loops.so/api/v1';

// Properties this file writes. city_slug, cityName and neighborhood are the
// names api/loops-onboarding.js already uses; fridayDrop is new (Loops creates
// a property the first time it is sent).
export function contactProps(row, cityName) {
  return {
    city_slug: row.city_slug,
    cityName,
    ...(row.neighborhood ? { neighborhood: row.neighborhood } : {}),
    fridayDrop: true,
  };
}

const TTL = 10 * 60e3;
let _guard = null, _at = 0;
export function _resetGuard() { _guard = null; _at = 0; }

// Running workflows a capture contact would start, and why. Throws when the
// account can't be read.
export async function blockingWorkflows(key, { fetchImpl = fetch, now = Date.now() } = {}) {
  if (_guard && now - _at < TTL) return _guard;
  const get = async path => {
    const r = await fetchImpl(`${LOOPS}${path}`, { headers: { Authorization: `Bearer ${key}` } });
    if (!r.ok) throw new Error(`GET ${path.split('?')[0].replace(/\/[a-z0-9]{12,}$/i, '/…')} ${r.status}`);
    return r.json();
  };
  const ids = [];
  let cursor = '';
  do {
    const page = await get(`/workflows?perPage=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    ids.push(...(page.data || []).map(w => w.id));
    cursor = (page.pagination && page.pagination.nextCursor) || '';
  } while (cursor);
  const written = Object.keys(contactProps({ city_slug: 'x', neighborhood: 'x' }, 'x')).concat('source', 'userGroup');
  const hits = [];
  // One at a time: Loops allows 10 requests a second per team.
  for (const id of ids) {
    const w = await get(`/workflows/${id}`);
    if (w.status === 'Draft' || w.status === 'Paused') continue;
    const t = (w.nodes || {})[w.rootNodeId] || {};
    const prop = t.contactPropertyQuery && t.contactPropertyQuery.key;
    if (t.typeName === 'SignupTrigger') hits.push(`${w.name} (starts on every new contact)`);
    else if (t.typeName === 'ContactPropertyTrigger' && (!prop || written.includes(prop))) hits.push(`${w.name} (starts when ${prop || 'a contact property'} changes)`);
  }
  _guard = hits; _at = now;
  return hits;
}

// → { loops_status, loops_error }
export async function syncContact(row, { key, cityName, fetchImpl = fetch } = {}) {
  if (!key) return { loops_status: 'held', loops_error: 'LOOPS_API_KEY is not set' };
  try {
    let hits;
    try { hits = await blockingWorkflows(key, { fetchImpl }); }
    catch (e) { return { loops_status: 'held', loops_error: `could not check workflows: ${e.message}`.slice(0, 300) }; }
    if (hits.length) return { loops_status: 'held', loops_error: `would start: ${hits.join(', ')}`.slice(0, 300) };

    const props = contactProps(row, cityName);
    const send = (path, method, body) => fetchImpl(`${LOOPS}${path}`, {
      method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    let r = await send('/contacts/create', 'POST', { email: row.email, source: 'friday-drop', userGroup: 'friday-drop', ...props });
    // Already a contact (an app user, or a second signup): keep their source,
    // user group and subscribed state, and only set where they want the Drop.
    if (r.status === 409) r = await send('/contacts/update', 'PUT', { email: row.email, ...props });
    if (!r.ok) return { loops_status: 'failed', loops_error: `${r.status} ${(await r.text()).slice(0, 250)}` };
    return { loops_status: 'synced', loops_error: null };
  } catch (e) {
    return { loops_status: 'failed', loops_error: String(e.message).slice(0, 300) };
  }
}
