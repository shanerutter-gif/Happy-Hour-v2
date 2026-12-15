// Shared key check for the admin MCP (api/mcp.js, Edge) and its renderer
// (api/render-asset.js, Node). Web Crypto works in both runtimes.

export const MIN_KEY_LENGTH = 32;

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return new Uint8Array(buf);
}

// Constant-time compare of the presented key against the configured one
// (SHA-256 of both sides, so length doesn't leak).
export async function keyMatches(presented, expected) {
  if (typeof presented !== 'string' || typeof expected !== 'string' || !expected) return false;
  const [a, b] = await Promise.all([sha256(presented), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
