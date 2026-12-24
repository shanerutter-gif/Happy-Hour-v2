// Who may act for a venue: its owner (venues.owner_id), someone holding an
// APPROVED claim on it, or the Spotd admin. Used by the owner-facing endpoints
// (venue-stats, stripe-billing-portal). venues is publicly readable, so being
// able to SELECT a venue with your own token proves nothing about owning it.

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The signed-in user behind a bearer token, or null.
export async function userFromToken(supabaseUrl, serviceKey, token) {
  if (!token) return null;
  const r = await fetch(`${supabaseUrl}/auth/v1/user`, { headers: { apikey: serviceKey, Authorization: `Bearer ${token}` } });
  if (!r.ok) return null;
  const user = await r.json().catch(() => null);
  return user && UUID_RE.test(user.id || '') ? user : null;
}

// venue needs { id, owner_id }.
export async function canManageVenue(supabaseUrl, serviceKey, token, user, venue) {
  if (!user || !venue) return false;
  if (venue.owner_id === user.id) return true;
  const c = await fetch(`${supabaseUrl}/rest/v1/venue_claims?venue_id=eq.${venue.id}&user_id=eq.${user.id}&status=eq.approved&select=id&limit=1`,
    { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } });
  if (c.ok && (await c.json()).length > 0) return true;
  // Evaluated with the caller's own token, so it can only say yes for the admin.
  const a = await fetch(`${supabaseUrl}/rest/v1/rpc/is_giveaway_admin`, {
    method: 'POST', headers: { apikey: serviceKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}',
  });
  return a.ok && (await a.json().catch(() => false)) === true;
}
