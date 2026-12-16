// Item 18 — website platform fingerprint. Classifies a venue site by the
// builder that HOSTS it (not by the order/reservation widgets it links to:
// a Squarespace site with a Toast order button is Squarespace).
// Order matters: the first hosting signature that matches wins.

export const THIRD_PARTY = ['yelp.com', 'facebook.com', 'instagram.com', 'timeout.com', 'theinfatuation.com', 'tripadvisor.com', 'google.com', 'opentable.com', 'resy.com', 'eater.com', 'tiktok.com', 'x.com', 'twitter.com', 'linktr.ee', 'goo.gl', 'sandiego.org'];

const HOSTING = [
  ['spothopper', /static\.spotapps\.co\/(?:web|website)|spothopperapp\.com\/|spothopper-website|"generator"[^>]*spothopper/],
  ['bentobox', /getbento\.com/],
  ['popmenu', /popmenu\.com|popmenucloud/],
  ['squarespace', /squarespace-cdn\.com|static1\.squarespace\.com|sqspcdn/],
  ['wix', /wixstatic\.com|static\.parastorage\.com|x-wix/],
  ['webflow', /website-files\.com|webflow/],
  ['toast', /\.toast\.site|sites\.toasttab|toastsites|toast-sites/],
  ['square', /square\.site|editmysite\.com|squareup\.com\/online|weebly/],
  ['godaddy', /wsimg\.com|godaddy/],
  ['duda', /cdn-website\.com|dudaone|multiscreensite/],
  ['shopify', /cdn\.shopify/],
  ['wordpress', /wp-content|wp-includes|wp-json/],
  ['nextjs_spa', /\/_next\/static|__next_data__|data-reactroot|ng-version|nuxt/],
];
const WP_BUILDER = [['elementor', /elementor/], ['divi', /et_pb_|\/divi\//], ['avada', /avada|fusion-/], ['wpbakery', /vc_row|js_composer/], ['beaver', /fl-builder/], ['breakdance', /breakdance/], ['gutenberg', /wp-block-/]];
export const EMBEDS = [['spothopper_menu', /spotapps\.co/], ['toast_order', /toasttab\.com/], ['square_order', /squareup\.com|square\.site/], ['spoton', /spoton\.com/], ['chownow', /chownow/], ['olo', /olo\.com/], ['singleplatform', /singleplatform/], ['untappd', /untappd/], ['opentable', /opentable/], ['resy', /resy\.com/], ['pdf_menu', /\.pdf\b/]];

export function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
}
export function isThirdParty(url) {
  const h = hostOf(url);
  return !!h && THIRD_PARTY.some(t => h === t || h.endsWith('.' + t));
}

// { platform, variant, embeds[] } from a page's HTML (+ optional headers string).
export function fingerprint(html, headers = '', textLen = null) {
  const blob = (String(html || '').slice(0, 800000) + ' ' + headers).toLowerCase();
  let platform = 'other';
  for (const [p, re] of HOSTING) if (re.test(blob)) { platform = p; break; }
  let variant = null;
  if (platform === 'wordpress') variant = (WP_BUILDER.find(([, re]) => re.test(blob)) || ['classic'])[0];
  if (platform === 'other' && textLen != null && textLen < 400) platform = 'js_shell';
  const embeds = EMBEDS.filter(([, re]) => re.test(blob)).map(([e]) => e);
  return { platform, variant, embeds };
}

// Platforms with a dedicated deterministic extractor in parsers.js.
export const PARSED_PLATFORMS = ['spothopper', 'bentobox', 'squarespace', 'wordpress', 'wix', 'webflow', 'godaddy', 'square', 'shopify', 'duda', 'other'];
