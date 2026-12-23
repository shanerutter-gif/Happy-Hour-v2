/* ═══════════════════════════════════════════════════════
   SPOTD — High-Conversion Onboarding Flow
   Opener (over live Tonight) → City → Map → Vibe → Neighborhood →
   Attribution → Social preview → Location priming → Alert preferences →
   straight into the app as a guest. Sign-in is deferred to the first save /
   check-in / follow (openAccountGate in js/app.js). Phase 6, 2026-12-08.
   Research: Duolingo model, endowed progress, micro-commitments,
             loss aversion, real-time social proof
   ═══════════════════════════════════════════════════════ */

const OB_KEY = 'spotd-ob-complete';

// ── STATE ──────────────────────────────────────────────
const obState = {
  screen: 0,
  totalScreens: 10,
  citySlug: 'san-diego',       // chosen on the city-picker screen (screen 1)
  selectedVibes: new Set(),
  selectedNeighborhood: null,
  selectedAttribution: null,  // e.g. 'instagram', 'tiktok', 'friend'
  // Deal total for the default city (San Diego), derived from
  // OB_CITY_CONFIG by _obCityDealCount() on every render — never a
  // hardcoded "live" number. The seed must equal the San Diego config
  // sum so the static first paint matches (guarded by
  // tests/onboarding-fabricated-numbers.test.mjs).
  liveCount: 65,
};

const OB_ATTRIBUTION_KEY = 'spotd_pending_attribution';

// Onboarding picks that must survive the OAuth full-page redirect.
// obState is in-memory only: after Google/Apple sign-in returns to the app,
// a fresh page load has citySlug='san-diego' and empty vibes, and
// _loopsSignupContext() (js/db.js) would send that — not what the user
// picked. Stash the picks in sessionStorage (same tab, survives the
// redirect; same pattern as attribution + UTM capture) at selection time.
const OB_PICKS_KEY = 'spotd-ob-picks';
function _obStashPicks() {
  try {
    sessionStorage.setItem(OB_PICKS_KEY, JSON.stringify({
      citySlug: obState.citySlug,
      cityPicked: !!obState._cityPicked,
      vibes: [...obState.selectedVibes],
      neighborhood: obState.selectedNeighborhood ? obState.selectedNeighborhood.name : '',
    }));
  } catch (e) {}
}

// ── PER-CITY ONBOARDING CONTENT ───────────────────────
// To launch a new city in onboarding, add an entry here (see CLAUDE.md
// "Launching a new city" checklist) AND flip its `active` flag in CITIES
// (js/app.js). The city-picker screen renders one button per key below, so a
// city only appears in onboarding once it has real neighborhoods + venues here.
const OB_CITY_CONFIG = {
  'san-diego': {
    name: 'San Diego', state: 'CA', tagline: '670+ spots live',
    neighborhoods: [
      { name: 'North Park',    deals: 8,  popular: true  },
      { name: 'Downtown',      deals: 12, popular: false },
      { name: 'Little Italy',  deals: 9,  popular: false },
      { name: 'Gaslamp',       deals: 6,  popular: false },
      { name: 'Pacific Beach', deals: 7,  popular: false },
      { name: 'Hillcrest',     deals: 5,  popular: false },
      { name: 'East Village',  deals: 6,  popular: false },
      { name: 'Ocean Beach',   deals: 4,  popular: false },
      { name: 'La Jolla',      deals: 3,  popular: false },
      { name: 'Mission Hills', deals: 5,  popular: false },
    ],
    featured: [
      { name: 'Coin-Op Game Room',  deal: '$5 arcade tokens + $6 craft beers',  hood: 'North Park',    time: 'HH 4–7pm' },
      { name: 'Kettner Exchange',   deal: '$8 cocktails + $2 oysters',          hood: 'Little Italy',  time: 'HH 4–6pm' },
      { name: 'Wonderland OB',      deal: '$5 margs + ocean view',              hood: 'Ocean Beach',   time: 'HH 3–6pm' },
      { name: 'The Grass Skirt',    deal: '$7 tiki cocktails',                  hood: 'Pacific Beach', time: 'HH 4–7pm' },
      { name: 'Raised by Wolves',   deal: '$10 speakeasy cocktails',            hood: 'East Village',  time: 'HH 5–7pm' },
      { name: 'Cannonball',         deal: '$6 poolside margs',                  hood: 'Mission Beach', time: 'HH 3–5pm' },
      { name: 'Craft & Commerce',   deal: '$7 old fashioneds',                  hood: 'Little Italy',  time: 'HH 5–7pm' },
      { name: 'Fairweather',        deal: '$6 rooftop spritzes',                hood: 'North Park',    time: 'HH 4–6pm' },
    ],
    mapPins: [
      { primary: { hood: 'North Park', deals: 8, top: '32%', left: '38%' },  secondary: { hood: 'Downtown', deals: 12, top: '18%', right: '22%' } },
      { primary: { hood: 'Little Italy', deals: 9, top: '25%', left: '30%' }, secondary: { hood: 'Pacific Beach', deals: 7, top: '40%', right: '20%' } },
      { primary: { hood: 'Gaslamp', deals: 6, top: '35%', left: '45%' },     secondary: { hood: 'Ocean Beach', deals: 4, top: '20%', right: '28%' } },
      { primary: { hood: 'Hillcrest', deals: 5, top: '28%', left: '35%' },   secondary: { hood: 'East Village', deals: 6, top: '42%', right: '18%' } },
    ],
  },
  'orange-county': {
    name: 'Orange County', state: 'CA', tagline: '370+ spots live',
    neighborhoods: [
      { name: 'Newport Beach',    deals: 24, popular: true  },
      { name: 'Costa Mesa',       deals: 24, popular: false },
      { name: 'Santa Ana',        deals: 20, popular: false },
      { name: 'Huntington Beach', deals: 15, popular: false },
      { name: 'Anaheim',          deals: 15, popular: false },
      { name: 'Fullerton',        deals: 12, popular: false },
      { name: 'Laguna Beach',     deals: 10, popular: false },
      { name: 'Irvine',           deals: 10, popular: false },
    ],
    featured: [
      { name: 'Don The Beachcomber', deal: '$6 Mai Tais + tiki cocktails',        hood: 'Huntington Beach', time: 'HH 3–7pm' },
      { name: 'Pacific Hideaway',    deal: '$10 cocktails + $7 tacos',            hood: 'Newport Beach',    time: 'HH 4–6pm' },
      { name: 'The Cliff Restaurant',deal: 'Half-off apps + ocean views',         hood: 'Laguna Beach',     time: 'HH 3–6pm' },
      { name: 'Culinary Dropout',    deal: '$5 craft beers + half-off pretzels',  hood: 'Costa Mesa',       time: 'HH 3–6pm' },
      { name: 'The Blind Rabbit',    deal: '$8 speakeasy cocktails',              hood: 'Anaheim',          time: 'HH 4–7pm' },
      { name: 'Bosscat Kitchen',     deal: 'Half-off whiskey + $5 beer',          hood: 'Newport Beach',    time: 'HH 4–6pm' },
      { name: 'Steamers',            deal: '$5 wells + live jazz',                hood: 'Fullerton',        time: 'HH 5–8pm' },
      { name: 'Mozambique',          deal: '$7 cocktails + $6 wine',              hood: 'Laguna Beach',     time: 'HH 4–7pm' },
    ],
    mapPins: [
      { primary: { hood: 'Newport Beach', deals: 24, top: '32%', left: '38%' },    secondary: { hood: 'Costa Mesa', deals: 24, top: '18%', right: '22%' } },
      { primary: { hood: 'Huntington Beach', deals: 15, top: '25%', left: '30%' }, secondary: { hood: 'Santa Ana', deals: 20, top: '40%', right: '20%' } },
      { primary: { hood: 'Laguna Beach', deals: 10, top: '35%', left: '45%' },     secondary: { hood: 'Anaheim', deals: 15, top: '20%', right: '28%' } },
      { primary: { hood: 'Costa Mesa', deals: 24, top: '28%', left: '35%' },       secondary: { hood: 'Fullerton', deals: 12, top: '42%', right: '18%' } },
    ],
  },
  'los-angeles': {
    name: 'Los Angeles', state: 'CA', tagline: '620+ spots live',
    neighborhoods: [
      { name: 'Silver Lake',     deals: 14, popular: true  },
      { name: 'Arts District',   deals: 16, popular: false },
      { name: 'Koreatown',       deals: 16, popular: false },
      { name: 'Hollywood',       deals: 14, popular: false },
      { name: 'Los Feliz',       deals: 14, popular: false },
      { name: 'Downtown',        deals: 13, popular: false },
      { name: 'Santa Monica',    deals: 13, popular: false },
      { name: 'Highland Park',   deals: 13, popular: false },
      { name: 'West Hollywood',  deals: 13, popular: false },
      { name: 'Echo Park',       deals: 12, popular: false },
    ],
    featured: [
      { name: 'La Cuevita',        deal: '$5 cocktails + $3 beers',        hood: 'Highland Park',   time: 'HH 5–8pm' },
      { name: 'The Golden Gopher', deal: 'Daily happy hour deals',         hood: 'Downtown',        time: 'HH 3–8pm' },
      { name: 'The Gold Room',     deal: 'Beer + tequila combos',          hood: 'Echo Park',       time: 'HH 6–9pm' },
      { name: 'Tiki-Ti',           deal: 'Classic tiki cocktails',         hood: 'Los Feliz',       time: 'Open 4pm' },
      { name: 'Ercoles 1101',      deal: 'All-day happy hour',             hood: 'Manhattan Beach', time: 'HH 10am–6pm' },
      { name: 'Shellback Tavern',  deal: 'Beachside drink specials',       hood: 'Manhattan Beach', time: 'HH 3–7pm' },
      { name: 'Hermosillo',        deal: '30 wines by the glass',          hood: 'Highland Park',   time: 'Open 5pm' },
      { name: 'The Room Hollywood',deal: 'Late happy hour deals',          hood: 'Hollywood',       time: 'HH 5–9pm' },
    ],
    mapPins: [
      { primary: { hood: 'Silver Lake', deals: 14, top: '32%', left: '38%' },   secondary: { hood: 'Downtown', deals: 13, top: '18%', right: '22%' } },
      { primary: { hood: 'Koreatown', deals: 16, top: '25%', left: '30%' },     secondary: { hood: 'Santa Monica', deals: 13, top: '40%', right: '20%' } },
      { primary: { hood: 'Hollywood', deals: 14, top: '35%', left: '45%' },     secondary: { hood: 'Highland Park', deals: 13, top: '20%', right: '28%' } },
      { primary: { hood: 'Arts District', deals: 16, top: '28%', left: '35%' }, secondary: { hood: 'Echo Park', deals: 12, top: '42%', right: '18%' } },
    ],
  },
  'new-york': {
    name: 'New York', state: 'NY', tagline: '490+ spots live',
    neighborhoods: [
      { name: 'Williamsburg',    deals: 11, popular: true  },
      { name: 'East Village',    deals: 7,  popular: false },
      { name: 'Park Slope',      deals: 5,  popular: false },
      { name: 'West Village',    deals: 3,  popular: false },
      { name: 'Gramercy',        deals: 3,  popular: false },
      { name: 'SoHo',            deals: 3,  popular: false },
      { name: 'TriBeCa',         deals: 3,  popular: false },
      { name: 'Harlem',          deals: 3,  popular: false },
    ],
    featured: [
      { name: 'Long Island Bar',     deal: '$7 cocktails',            hood: 'Cobble Hill',     time: 'HH 5–7pm' },
      { name: 'Nobody Told Me',      deal: 'Daily happy hour',        hood: 'Upper West Side', time: 'HH 3–6pm' },
      { name: 'Rolf’s',         deal: '$5 German beer',          hood: 'Gramercy',        time: 'Open 4pm' },
      { name: 'Zombie Hut',          deal: '$6 tiki drinks',          hood: 'Carroll Gardens', time: 'HH 5–7pm' },
      { name: 'Other Half Brewing',  deal: '$6 draft beer',           hood: 'Carroll Gardens', time: 'Open 12pm' },
      { name: 'Sweet Afton',         deal: '$6 craft beer',           hood: 'Astoria',         time: 'HH 4–7pm' },
      { name: 'Bohemian Hall',       deal: '$4 Czech beer',           hood: 'Astoria',         time: 'Open 5pm' },
      { name: 'Bar Lunatico',        deal: 'Live music + happy hour', hood: 'Bed-Stuy',        time: 'HH 5–7pm' },
    ],
    mapPins: [
      { primary: { hood: 'Williamsburg', deals: 11, top: '32%', left: '38%' }, secondary: { hood: 'East Village', deals: 7, top: '18%', right: '22%' } },
      { primary: { hood: 'East Village', deals: 7, top: '25%', left: '30%' },  secondary: { hood: 'Park Slope', deals: 5, top: '40%', right: '20%' } },
      { primary: { hood: 'West Village', deals: 3, top: '35%', left: '45%' },  secondary: { hood: 'Gramercy', deals: 3, top: '20%', right: '28%' } },
      { primary: { hood: 'SoHo', deals: 3, top: '28%', left: '35%' },          secondary: { hood: 'Williamsburg', deals: 11, top: '42%', right: '18%' } },
    ],
  },
  'chicago': {
    name: 'Chicago', state: 'IL', tagline: '620+ spots live',
    neighborhoods: [
      { name: 'River North',   deals: 21, popular: true  },
      { name: 'Logan Square',  deals: 15, popular: false },
      { name: 'Wicker Park',   deals: 13, popular: false },
      { name: 'Gold Coast',    deals: 13, popular: false },
      { name: 'Streeterville', deals: 11, popular: false },
      { name: 'West Loop',     deals: 9,  popular: false },
      { name: 'Lincoln Park',  deals: 9,  popular: false },
      { name: 'Lakeview',      deals: 9,  popular: false },
      { name: 'Bucktown',      deals: 9,  popular: false },
      { name: 'Old Town',      deals: 8,  popular: false },
    ],
    featured: [
      { name: 'Inkwell',                 deal: '$12 classic cocktails + $5 bites', hood: 'River West',    time: 'HH til 6pm' },
      { name: 'Archie’s Tavern',    deal: '$2 Hamm’s cans',              hood: 'Humboldt Park', time: 'Weekdays' },
      { name: 'Clover Sports & Leisure', deal: '$5 wells + $6 drafts',             hood: 'River West',    time: 'HH 4–7pm' },
      { name: 'The Ravenswood Tavern',   deal: '$4 pints + $4 shots',              hood: 'Ravenswood',    time: 'HH 3–6pm' },
      { name: 'The Hi-Lo',               deal: '$8 beer + shot combo',             hood: 'Humboldt Park', time: 'Open 5pm' },
      { name: 'TRUCE',                   deal: 'Sunday happy hour',                hood: 'Bucktown',      time: 'HH 4pm–close' },
      { name: 'The Alderman',            deal: 'Seasonal craft cocktails',         hood: 'Pilsen',        time: 'Open 5pm' },
      { name: 'Twin Anchors',            deal: '15 drafts + rotating cocktails',   hood: 'Old Town',      time: 'Open 4pm' },
    ],
    mapPins: [
      { primary: { hood: 'River North', deals: 21, top: '32%', left: '38%' },  secondary: { hood: 'Wicker Park', deals: 13, top: '18%', right: '22%' } },
      { primary: { hood: 'Logan Square', deals: 15, top: '25%', left: '30%' }, secondary: { hood: 'Gold Coast', deals: 13, top: '40%', right: '20%' } },
      { primary: { hood: 'West Loop', deals: 9, top: '35%', left: '45%' },     secondary: { hood: 'Lincoln Park', deals: 9, top: '20%', right: '28%' } },
      { primary: { hood: 'Wicker Park', deals: 13, top: '28%', left: '35%' },  secondary: { hood: 'Lakeview', deals: 9, top: '42%', right: '18%' } },
    ],
  },
  'austin': {
    name: 'Austin', state: 'TX', tagline: '560+ spots live',
    neighborhoods: [
      { name: 'East Austin',        deals: 21, popular: true  },
      { name: 'South Lamar',        deals: 16, popular: false },
      { name: 'Downtown',           deals: 15, popular: false },
      { name: 'East 6th',           deals: 11, popular: false },
      { name: 'South Congress',     deals: 10, popular: false },
      { name: 'Rainey Street',      deals: 8,  popular: false },
      { name: 'North Loop',         deals: 9,  popular: false },
      { name: 'Warehouse District', deals: 9,  popular: false },
      { name: 'Clarksville',        deals: 9,  popular: false },
      { name: 'The Domain',         deals: 6,  popular: false },
    ],
    featured: [
      { name: 'ATX Cocina',            deal: '$7 margaritas',              hood: 'Downtown',         time: 'HH 3–6pm' },
      { name: 'Casino El Camino',      deal: '$3 Lone Star',               hood: '6th Street',       time: 'Open 4pm' },
      { name: 'Loro Austin',           deal: 'Happy hour eats + drinks',   hood: 'The Domain',       time: 'HH 2–6pm' },
      { name: 'Culinary Dropout',      deal: '$5 house wine',              hood: 'Domain Northside', time: 'HH 2–5pm' },
      { name: 'Radio Coffee & Beer',   deal: 'Daily beer specials',        hood: 'Bouldin Creek',    time: 'HH 4–7pm' },
      { name: 'Bouldin Creek Cafe',    deal: '$5 wells',                   hood: 'Bouldin Creek',    time: 'HH 4–7pm' },
      { name: 'B.D. Riley’s',     deal: 'Irish pub happy hour',       hood: 'Mueller',          time: 'HH 4–7pm' },
      { name: 'The Water Trough',      deal: 'Daily happy hour',           hood: 'The Domain',       time: 'HH 4–7pm' },
    ],
    mapPins: [
      { primary: { hood: 'East Austin', deals: 21, top: '32%', left: '38%' },   secondary: { hood: 'Downtown', deals: 15, top: '18%', right: '22%' } },
      { primary: { hood: 'South Lamar', deals: 16, top: '25%', left: '30%' },   secondary: { hood: 'Rainey Street', deals: 8, top: '40%', right: '20%' } },
      { primary: { hood: 'South Congress', deals: 10, top: '35%', left: '45%' },secondary: { hood: 'East 6th', deals: 11, top: '20%', right: '28%' } },
      { primary: { hood: 'Downtown', deals: 15, top: '28%', left: '35%' },      secondary: { hood: 'North Loop', deals: 9, top: '42%', right: '18%' } },
    ],
  },
  'miami': {
    name: 'Miami', state: 'FL', tagline: '450+ spots live',
    neighborhoods: [
      { name: 'South Beach',     deals: 9, popular: true  },
      { name: 'Wynwood',         deals: 8, popular: false },
      { name: 'Brickell',        deals: 7, popular: false },
      { name: 'Coral Gables',    deals: 7, popular: false },
      { name: 'Coconut Grove',   deals: 5, popular: false },
      { name: 'Little Havana',   deals: 5, popular: false },
      { name: 'Design District', deals: 4, popular: false },
      { name: 'Mid-Beach',       deals: 5, popular: false },
    ],
    featured: [
      { name: 'Mac’s Club Deuce',   deal: '2-for-1 drinks',                hood: 'South Beach',     time: 'Til 5pm' },
      { name: 'MC Kitchen',              deal: 'Aperitivo hour + small plates', hood: 'Design District', time: 'HH 4–7pm' },
      { name: 'Lost Weekend',            deal: 'Discounted beer + cocktails',   hood: 'South Beach',     time: 'HH 4–8pm' },
      { name: 'Glass & Vine',            deal: 'Cocktails in Peacock Park',     hood: 'Coconut Grove',   time: 'HH 3–7pm' },
      { name: 'Bar Bevy',                deal: '$8 beers + $12 cocktails',      hood: 'Design District', time: 'HH 4–7pm' },
      { name: 'Barra Vieja',             deal: '$8 margaritas',                 hood: 'Doral',           time: 'HH 3–7pm' },
      { name: 'The ScapeGoat',           deal: '$10 cocktails + late night HH', hood: 'South of Fifth',  time: 'HH 5–8pm' },
      { name: 'Norman’s Tavern',    deal: 'Beer + cocktail specials',      hood: 'North Beach',     time: 'HH 4–7pm' },
    ],
    mapPins: [
      { primary: { hood: 'South Beach', deals: 9, top: '32%', left: '38%' },  secondary: { hood: 'Wynwood', deals: 8, top: '18%', right: '22%' } },
      { primary: { hood: 'Brickell', deals: 7, top: '25%', left: '30%' },     secondary: { hood: 'Coral Gables', deals: 7, top: '40%', right: '20%' } },
      { primary: { hood: 'Wynwood', deals: 8, top: '35%', left: '45%' },      secondary: { hood: 'Coconut Grove', deals: 5, top: '20%', right: '28%' } },
      { primary: { hood: 'Little Havana', deals: 5, top: '28%', left: '35%' },secondary: { hood: 'Design District', deals: 4, top: '42%', right: '18%' } },
    ],
  },
};

// Returns the config for the currently selected onboarding city (defaults to SD).
function obCity() {
  return OB_CITY_CONFIG[obState.citySlug] || OB_CITY_CONFIG['san-diego'];
}

// The one honest "how much is on" number onboarding can state: the
// selected city's happy-hour deal total from OB_CITY_CONFIG — the same
// config counts the neighborhoods screen prints per row (the F6/F7
// truthfulness standard). Painted identically on every .ob-live-num
// surface so the number means the same thing on every screen.
function _obCityDealCount() {
  var c = obCity();
  return (c.neighborhoods || []).reduce(function (a, n) { return a + (n.deals || 0); }, 0);
}
function _obPaintLiveCount() {
  obState.liveCount = _obCityDealCount();
  document.querySelectorAll('.ob-live-num').forEach(function (el) {
    el.textContent = obState.liveCount;
  });
}

const OB_VIBES = [
  { id: 'cocktails', emoji: '🍸', label: 'Craft cocktails' },
  { id: 'dive',      emoji: '🍺', label: 'Dive bars'       },
  { id: 'rooftop',   emoji: '🌅', label: 'Rooftop views'   },
  { id: 'music',     emoji: '🎵', label: 'Live music'      },
  { id: 'wine',      emoji: '🍷', label: 'Wine bars'       },
  { id: 'food',      emoji: '🌮', label: 'Food + drinks'   },
  { id: 'brunch',    emoji: '🥂', label: 'Boozy brunch'    },
  { id: 'sports',    emoji: '🏈', label: 'Sports bars'     },
  { id: 'tiki',      emoji: '🌴', label: 'Tiki bars'       },
  { id: 'date',      emoji: '💕', label: 'Date night'      },
];

// ── DYNAMIC CONTENT POOLS ─────────────────────────────
// (Featured venues, map pins and neighborhoods are now per-city — see
// OB_CITY_CONFIG above. The rotating headline pools below are city-neutral;
// any {city} token is replaced at render time with the selected city name.)

// Screen 1 headlines rotate
const OB_SCREEN1_HEADLINES = [
  { title: '{count} deals are live right now.', sub: 'See what\u2019s happening tonight near you.' },
  { title: '{count} happy hours happening now.', sub: 'The best deals in {city}, updated live.' },
  { title: '{count} spots are popping off tonight.', sub: 'Find out where the locals are heading.' },
  { title: 'Tonight looks good \u2014 {count} deals live.', sub: 'Don\u2019t miss what\u2019s happening near you.' },
];

// Screen 2 (vibe) headlines rotate
const OB_SCREEN2_HEADLINES = [
  { title: 'What\u2019s your vibe tonight?',    sub: 'Pick all that apply \u2014 we\u2019ll show you the best spots.' },
  { title: 'What are you in the mood for?',     sub: 'Choose a few \u2014 we\u2019ll match you with the best deals.' },
  { title: 'Tell us what you\u2019re into.',     sub: 'We\u2019ll curate the perfect night for you.' },
  { title: 'How do you like to go out?',         sub: 'Pick your favorites and we\u2019ll do the rest.' },
];

// Screen 3 (neighborhood) headlines rotate
const OB_SCREEN3_HEADLINES = [
  { title: 'Where in {city}?',                  sub: '{total} deals live across the city tonight' },
  { title: 'Pick your neighborhood.',           sub: '{total} spots are serving deals right now' },
  { title: 'Where are you headed tonight?',     sub: '{total} happy hours live across {city}' },
  { title: 'Choose your turf.',                 sub: 'We\u2019ve got {total} deals waiting for you' },
];

function _obPick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function _obShuffle(arr) {
  var a = arr.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

// Endowed progress — starts partially filled
const OB_PROGRESS = [14, 28, 42, 58, 72, 86, 96];

// ── VISIBILITY ─────────────────────────────────────────
function obShouldShow() {
  if (typeof currentUser !== 'undefined' && currentUser) return false;
  if (localStorage.getItem(OB_KEY)) return false;
  // Don't show if a stored Supabase session exists (user is logged in but auth hasn't resolved)
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) return false;
  }
  return true;
}

function obInit() {
  if (!obShouldShow()) return;
  // A returning user who abandoned onboarding mid-flow never set OB_KEY,
  // so the flow reopens — but obState.citySlug was back at the San Diego
  // default while their earlier pick still lives in 'spotd-last-city'.
  // That stored pick is what the app enters (enterCity) and what Loops
  // reads FIRST (_loopsSignupContext), so the reopened flow showed San
  // Diego selected with San Diego counts/featured/hoods while signup
  // would still write the stored city. Seed from the stored pick so the
  // display and the signup context agree (Sofia audit 2026-11-28).
  try {
    var savedCity = localStorage.getItem('spotd-last-city');
    if (savedCity && OB_CITY_CONFIG[savedCity]) obState.citySlug = savedCity;
  } catch (e) {}
  const overlay = document.getElementById('onboardingOverlay');
  if (!overlay) return;
  overlay.style.display = 'flex';
  overlay.style.opacity = '1';
  window.__obActive = true;
  if (!obState._started) {
    obState._started = true;
    try { if (!localStorage.getItem(OB_STARTED_AT_KEY)) localStorage.setItem(OB_STARTED_AT_KEY, String(Date.now())); } catch (e) {}
    if (typeof track === 'function') track('onboarding_started', {});
  }
  obGoTo(0);
  _obOpenOverLiveCity();
  obRenderCities();
  obPopulateDynamic();
  obRenderVibes();
  obStartLiveCounter();
}

// Pick handlers auto-advance after a short beat so the selection state
// paints before the screen slides away. The timer must fire ONLY if the
// user is still on the screen that scheduled it: the bare setTimeout
// version read obState.screen at fire time, so two rapid picks (an easy
// double-tap on a big touch target) advanced TWO screens — the map value
// screen was skipped entirely and its onboarding_screen_viewed fired for
// ~0ms — and a Back tap inside the window was overridden when the stale
// timer dragged the user forward again (Sofia audit 2026-11-05).
function _obScheduleAdvance(delay) {
  var from = obState.screen;
  setTimeout(function () {
    if (obState.screen === from) obNext();
  }, delay);
}

// ── CITY PICKER (Screen 1) ────────────────────────────
// Renders one button per launch-ready city. A city only appears here once it
// has an entry in OB_CITY_CONFIG, so the picker can never offer an empty city.
function obRenderCities() {
  var grid = document.getElementById('obCityGrid');
  if (!grid) return;
  grid.innerHTML = Object.keys(OB_CITY_CONFIG).map(function (slug) {
    var c = OB_CITY_CONFIG[slug];
    var sel = slug === obState.citySlug ? ' ob-neigh-btn--selected' : '';
    return '<button class="ob-neigh-btn ob-city-btn' + sel + '" onclick="obSelectCity(\'' + slug + '\',this)">'
      + '<span class="ob-neigh-name">' + c.name + ', ' + c.state + '</span>'
      + '<span class="ob-neigh-deals">' + c.tagline + '</span>'
      + '</button>';
  }).join('');
}

function obSelectCity(slug, el) {
  if (typeof haptic === 'function') haptic('medium');
  var newSlug = OB_CITY_CONFIG[slug] ? slug : 'san-diego';
  // A neighborhood pick belongs to the city it was picked in. It was never
  // cleared, so back-navigating and switching cities left the old hood in
  // obState (and, via the _obStashPicks() below, in the OAuth stash):
  // _loopsSignupContext() reads obState.selectedNeighborhood FIRST, so a
  // San Diego signup who once tapped "East Austin" was written to Loops
  // as San Diego + East Austin — and stayed wrong even when they skipped
  // the hood screen entirely on the new city. Invalidate on city change
  // (Sofia audit 2026-11-05).
  if (newSlug !== obState.citySlug) obState.selectedNeighborhood = null;
  obState.citySlug = newSlug;
  obState._cityPicked = true;
  obState._stepAction = 'pick';
  document.querySelectorAll('.ob-city-btn').forEach(function (b) { b.classList.remove('ob-neigh-btn--selected'); });
  if (el) el.classList.add('ob-neigh-btn--selected');
  // Persist so the app drops the user into the city they picked once they
  // sign up or skip (enterCity reads 'spotd-last-city' on next load).
  try { localStorage.setItem('spotd-last-city', obState.citySlug); } catch (e) {}
  _obStashPicks();
  if (typeof track === 'function') track('onboarding_city_selected', { city_slug: obState.citySlug });
  // Refresh the city-specific screens (map preview, neighborhoods, headlines).
  obPopulateDynamic();
  var grid = document.getElementById('obNeighGrid');
  if (grid) grid.dataset.rendered = '';
  _obScheduleAdvance(300);
}

// ── DYNAMIC CONTENT ───────────────────────────────────
function obPopulateDynamic() {
  // Screen 2 (value preview): featured venue + map pins + headline, all
  // pulled from the currently selected city's config.
  var city = obCity();
  // Refresh the deal count for this city before the Screen 1 headline
  // below interpolates it (and repaint every .ob-live-num surface).
  _obPaintLiveCount();
  var feat = _obPick(city.featured);
  // The preview card must not repeat the map-overlay venue (Leo 2026-10-16
  // F2): both slots were rendered from this one pick, so a single venue
  // appeared twice in the same viewport. The preview takes the next
  // distinct featured venue instead.
  var featPreview = city.featured.find(function (f) { return f.name !== feat.name; }) || feat;
  var pins = _obPick(city.mapPins);
  var h1   = _obPick(OB_SCREEN1_HEADLINES);

  var mapCard = document.getElementById('obMapCardName');
  var mapDeal = document.getElementById('obMapCardDeal');
  var mapMeta = document.getElementById('obMapCardMeta');
  if (mapCard) mapCard.textContent = feat.name;
  if (mapDeal) mapDeal.textContent = feat.deal + ' \u00B7 ' + feat.time;
  // Hood only -- no countdown. The previous render invented an
  // countdown timer from Math.random() on every paint, printed
  // directly under the venue's real deal window (Ravi 2026-10-18).
  // The main app's real countdown badge (js/app.js fmtHHRemaining) is
  // computed from real venue data; onboarding has no such data for
  // its config venues, so it must not mimic the claim.
  if (mapMeta) mapMeta.textContent = feat.hood;

  // Preview cards
  var pc1 = document.getElementById('obPreviewVenue');
  var pd1 = document.getElementById('obPreviewDeal');
  var pt1 = document.getElementById('obPreviewTag');
  if (pc1) pc1.textContent = featPreview.name;
  if (pd1) pd1.textContent = featPreview.deal + ' \u00B7 ' + featPreview.time;
  if (pt1) pt1.textContent = featPreview.hood;

  // Map pin labels
  var pin1 = document.getElementById('obPin1Label');
  var pin2 = document.getElementById('obPin2Label');
  if (pin1) pin1.textContent = pins.primary.hood + ' \u00B7 ' + pins.primary.deals + ' deals';
  if (pin2) pin2.textContent = pins.secondary.hood + ' \u00B7 ' + pins.secondary.deals + ' deals';

  // Screen 1 headline
  var s1t = document.getElementById('obScreen1Title');
  var s1s = document.getElementById('obScreen1Sub');
  if (s1t) s1t.innerHTML = h1.title.replace('{count}', '<span class="ob-live-num">' + obState.liveCount + '</span>');
  if (s1s) s1s.textContent = h1.sub.replace('{city}', city.name);

  // Screen 2 (vibe) copy is intentionally fixed/verbatim in index.html
  // ("What are you into?" / "Pick a few — we'll tune your feed…") so it no
  // longer rotates from OB_SCREEN2_HEADLINES.

  // Screen 3 headline (total gets filled at render time)
  var h3  = _obPick(OB_SCREEN3_HEADLINES);
  obState._screen3Headline = h3;
  var s3t = document.getElementById('obScreen3Title');
  if (s3t) s3t.textContent = h3.title.replace('{city}', city.name);
}

// ── PICKS PAYOFF ─────────────────────────────────────
// Sofia 2026-10-24 (qa-2026-10-24-onboarding.md): onboarding asked for a
// city and a neighborhood, then visibly honored neither — a guest who
// picked Austin + East Austin and skipped the auth wall landed on the
// generic homepage city picker with the feed unfiltered. The picks were
// only ever sent to Loops. Finalize now hands them to the app itself:
// enter the picked city, then set the Area filter to the picked hood.
// Refresh note (Theo 2026-11-10): rebased onto b8f1b3e — Sofia's
// stale-hood invalidation (shipped in 356e09d) now clears
// selectedNeighborhood inside obSelectCity BEFORE _obStashPicks runs,
// so a hood read here can never belong to a previous city; the payoff
// logic itself is unchanged from the 2026-10-27 original.
function _obReadPicks() {
  var mem = {
    citySlug: obState.citySlug,
    cityPicked: !!obState._cityPicked,
    neighborhood: obState.selectedNeighborhood ? obState.selectedNeighborhood.name : '',
  };
  if (mem.cityPicked || mem.neighborhood) return mem;
  // OAuth return: obState was reset by the full-page redirect; the picks
  // survive in sessionStorage (the same stash _loopsSignupContext reads).
  try {
    var st = JSON.parse(sessionStorage.getItem(OB_PICKS_KEY) || '{}') || {};
    return {
      citySlug: st.citySlug || mem.citySlug,
      cityPicked: !!st.cityPicked,
      neighborhood: st.neighborhood || '',
    };
  } catch (e) { return mem; }
}

async function obApplyPicksToFeed() {
  var picks = _obReadPicks();
  // Nothing intentional to honor: an entry-screen skip (no city tap, no
  // hood pick) keeps the previous dismiss-only behavior.
  if (!picks.cityPicked && !picks.neighborhood) return;
  var cfg = OB_CITY_CONFIG[picks.citySlug];
  if (!cfg) return;
  // enterCity resets every filter, so the hood can only be applied after
  // it resolves — by then buildFilterPills has rebuilt the Area options
  // from the entered city's real venues.
  var inCity = false;
  try { inCity = typeof state !== 'undefined' && !!(state.city && state.city.slug === picks.citySlug); } catch (e) {}
  if (!inCity) {
    if (typeof enterCity !== 'function') return;
    await enterCity(picks.citySlug, cfg.name, cfg.state);
  }
  // The city's spots aren't in memory (still loading, or the read failed), so
  // the Area options can't be checked yet: don't spend the once-only stamp or
  // count a hood miss. enterCity calls back here when the city loads.
  if (typeof state !== 'undefined' && state._venuesCity !== picks.citySlug) {
    window._obPicksPending = picks.citySlug;
    return;
  }
  window._obPicksPending = null;
  // Once per picks signature in this tab session: later city entries
  // (auth changes, returns) must not re-impose the onboarding filter.
  var sig = picks.citySlug + '|' + picks.neighborhood;
  try {
    if (sessionStorage.getItem('spotd-ob-picks-applied') === sig) return;
    sessionStorage.setItem('spotd-ob-picks-applied', sig);
  } catch (e) {}
  if (!picks.neighborhood) return;
  var af = document.getElementById('areaFilters');
  var found = false;
  if (af && af.options) {
    for (var i = 0; i < af.options.length; i++) {
      if (af.options[i].value === picks.neighborhood) { found = true; break; }
    }
  }
  if (!found) {
    // Picker hood names come from OB_CITY_CONFIG; venue rows do not
    // always spell them the same way. Never force a filter that matches
    // no option — land in the right city unfiltered instead, and count
    // the miss so the naming gap is measurable.
    if (typeof track === 'function') track('onboarding_hood_missed', { city_slug: picks.citySlug, neighborhood: picks.neighborhood });
    return;
  }
  af.value = picks.neighborhood;
  try { if (typeof state !== 'undefined' && state.filters) state.filters.area = picks.neighborhood; } catch (e) {}
  if (typeof applyFilters === 'function') applyFilters();
  if (typeof updateChips === 'function') updateChips();
  if (typeof updateDot === 'function') updateDot();
  if (typeof track === 'function') track('onboarding_hood_applied', { city_slug: picks.citySlug, neighborhood: picks.neighborhood });
}

// Shared finalize: mark onboarding done + dismiss. Fires NO analytics —
// onboarding_completed fires in obGoTo when the final screen is reached, so
// skips can never count as completions again.
function _obFinalize() {
  window.__obActive = false;
  localStorage.setItem(OB_KEY, '1');
  localStorage.removeItem('spotd-ob-pending');
  _obDismiss();
  _obReleasePage();
  // Honor the picks in the feed itself, not just in Loops (see
  // obApplyPicksToFeed above). No-op when nothing was picked.
  obApplyPicksToFeed();
}

// Legacy entry point (kept in case anything still calls it) — finalize only.
function obComplete() {
  var ov = document.getElementById('onboardingOverlay');
  if (ov && ov.style.display !== 'none' && !obState._finished) {
    obState._stepAction = 'signed_in';
    obFinishFlow();
    return;
  }
  _obFinalize();
}

// Dismiss without marking complete (e.g. going to sign-in)
function closeOb() {
  window.__obActive = false;
  _obDismiss();
}

function _obDismiss() {
  _obStopLiveCounter();
  const overlay = document.getElementById('onboardingOverlay');
  if (!overlay || overlay.style.display === 'none') return;
  overlay.style.transition = 'opacity 0.35s ease';
  overlay.style.opacity = '0';
  setTimeout(() => { overlay.style.display = 'none'; }, 350);
}

// ── NAVIGATION ─────────────────────────────────────────
function obGoTo(idx) {
  // Past the last step = the flow is done: land in the app as a guest.
  if (idx >= obState.totalScreens) { obFinishFlow(); return; }
  // Permission steps only show when the OS prompt can actually appear.
  if (idx === OB_STEP.location && !_obLocationStepApplies()) { obState._stepAction = obState._stepAction || 'auto_skip'; idx = OB_STEP.alerts; }
  if (idx === OB_STEP.alerts && !_obAlertsStepApplies()) { obState._stepAction = obState._stepAction || 'auto_skip'; idx = OB_STEP.account; }
  const screens = document.querySelectorAll('.ob-screen');
  const prev = obState.screen;
  _obTrackStepChange(prev, idx);

  screens.forEach((s, i) => {
    s.classList.remove('ob-screen--active', 'ob-screen--prev', 'ob-screen--next');
    if (i === idx)        s.classList.add('ob-screen--active');
    else if (i < idx)     s.classList.add('ob-screen--prev');
    else                  s.classList.add('ob-screen--next');
    // Belt-and-braces with the CSS visibility rule: keep inactive screens
    // out of the accessibility tree explicitly.
    if (i === idx) s.removeAttribute('aria-hidden');
    else {
      s.setAttribute('aria-hidden', 'true');
      // The control the user just tapped keeps focus after advancing —
      // and it now sits inside an aria-hidden subtree, which ARIA forbids:
      // VoiceOver/keyboard focus is stranded on invisible content and the
      // next swipe/tab starts from a hidden element. Release it; focus
      // falls back to the body and the new screen is discovered in order
      // (Sofia audit 2026-11-05).
      var ae = document.activeElement;
      if (ae && ae !== document.body && typeof ae.blur === 'function' && s.contains(ae)) ae.blur();
    }
  });

  obState.screen = idx;
  obUpdateProgress(idx);

  if (obState._lastViewedScreen !== idx) {
    obState._lastViewedScreen = idx;
    if (typeof track === 'function') track('onboarding_screen_viewed', { screen: idx });
    // Reaching the auth wall (last screen) = genuine completion of the
    // onboarding content. Guest skips from here fire guest_skip instead.
  }

  // DOM order of .ob-screen elements (OB_STEP below):
  // 0 opener · 1 city · 2 map · 3 vibe · 4 neighborhoods · 5 attribution ·
  // 6 social · 7 location priming · 8 alert preferences · 9 account (skippable)
  if (idx === 4) obRenderNeighborhoods();
  if (idx === OB_STEP.alerts) _obRenderAlertToggles();
}

// ── ATTRIBUTION (Screen 4) ────────────────────────────
function obSelectAttribution(source, el) {
  if (typeof haptic === 'function') haptic('medium');
  document.querySelectorAll('.ob-attr-btn').forEach(b => b.classList.remove('ob-attr-btn--selected'));
  if (el) el.classList.add('ob-attr-btn--selected');
  obState.selectedAttribution = source;
  obState._stepAction = 'pick';
  try { sessionStorage.setItem(OB_ATTRIBUTION_KEY, source); localStorage.setItem(OB_ATTRIBUTION_KEY, source); } catch (e) {}
  if (typeof track === 'function') track('attribution_selected', { source: source });
  // Auto-advance so the user doesn't have to tap a second time
  _obScheduleAdvance(350);
}

function obAttributionSkip() {
  obState.selectedAttribution = null;
  try { sessionStorage.removeItem(OB_ATTRIBUTION_KEY); localStorage.removeItem(OB_ATTRIBUTION_KEY); } catch (e) {}
  obState._stepAction = 'skip';
  if (typeof track === 'function') track('attribution_skipped', {});
  obNext();
}

function obNext() {
  if (typeof haptic === 'function') haptic('light');
  var n = obState.screen + 1;
  // Past the last step = done (the auth wall used to be the last screen and
  // simply stopped here; there's nothing after the permission steps now).
  if (n >= obState.totalScreens) { obFinishFlow(); return; }
  obGoTo(n);
}

function obBack() {
  if (typeof haptic === 'function') haptic('light');
  // Walk back over steps that no longer apply, using the same gates obGoTo
  // uses going forward. Without this, Back from account (9) targeted alerts
  // (8), which obGoTo auto-skips forward to 9 again, so Back did nothing; the
  // same happened from alerts (8) → location (7) → 8 (Sofia audit 2026-12-10).
  var t = Math.max(obState.screen - 1, 0);
  if (t === OB_STEP.alerts && !_obAlertsStepApplies()) t = OB_STEP.location;
  if (t === OB_STEP.location && !_obLocationStepApplies()) t = OB_STEP.social;
  obGoTo(t);
}

function obSkip() {
  if (typeof track === 'function') track('onboarding_skipped', { from_screen: obState.screen, step: OB_STEP_NAMES[obState.screen] || '' });
  _obFinalize();
}

// Auth-wall "Skip for now — browse as guest" button (index.html). Counts as a
// guest skip + onboarding skip, never as a completion.
function obGuestSkip() {
  if (typeof track === 'function') track('guest_skip', { context: 'onboarding' });
  obSkip();
}

// ── PROGRESS DOTS ──────────────────────────────────────
function obUpdateProgress(screen) {
  const dots = document.querySelectorAll('.ob-dot');
  dots.forEach((d, i) => {
    d.classList.toggle('ob-dot--active', i <= screen);
  });
}

// ── LIVE COUNTER ───────────────────────────────────────
// History: an anonymous interval once ticked for the whole session
// after dismissal (lifecycle fix 2026-10-13 made it guarded + owned).
// The guarded version still random-walked the displayed number ±2
// every 4.5s from a hardcoded seed of 47 — and that invented number
// was labelled "people out right now" on the welcome screen and
// "deals are live right now" on Screen 1. Removed 2026-10-18 (Ravi):
// the count is now the selected city's config deal total, painted
// once per render by _obPaintLiveCount(). No timer, no invented
// motion. _obStopLiveCounter() below stays as a harmless no-op for
// the existing dismiss-path call sites.
function obStartLiveCounter() {
  _obPaintLiveCount();
}

function _obStopLiveCounter() {
  if (obState._liveTimer) { clearInterval(obState._liveTimer); obState._liveTimer = null; }
}

// ── VIBE PICKER ────────────────────────────────────────
function obRenderVibes() {
  const grid = document.getElementById('obVibeGrid');
  if (!grid) return;
  // Shuffle and pick 6 so vibes feel fresh each visit
  const vibes = _obShuffle(OB_VIBES).slice(0, 6);
  grid.innerHTML = vibes.map(v => `
    <button class="ob-vibe-card" onclick="obToggleVibe('${v.id}',this)" data-vibe="${v.id}">
      <span class="ob-vibe-emoji">${v.emoji}</span>
      <span class="ob-vibe-label">${v.label}</span>
    </button>
  `).join('');
}

function obToggleVibe(id, el) {
  if (typeof haptic === 'function') haptic('light');
  if (obState.selectedVibes.has(id)) {
    obState.selectedVibes.delete(id);
    el.classList.remove('ob-vibe-card--selected');
  } else {
    obState.selectedVibes.add(id);
    el.classList.add('ob-vibe-card--selected');
  }
  _obStashPicks();
  const cta = document.getElementById('obVibeCta');
  if (cta) cta.textContent = obState.selectedVibes.size > 0 ? "That's my vibe →" : "Skip for now →";
}

// ── NEIGHBORHOOD PICKER ────────────────────────────────
function obRenderNeighborhoods() {
  const grid = document.getElementById('obNeighGrid');
  if (!grid || grid.dataset.rendered) return;
  grid.dataset.rendered = '1';

  // Deterministic order + badge (Leo 2026-10-16 F6): sort by deals
  // descending, badge pinned to the first (highest-deals) row, same order
  // on every visit. Previously the rows were shuffled and the badge went
  // to a random one of the first 3 shuffled rows — the config's `popular`
  // flag was ignored and the badge routinely contradicted the deal count
  // printed on its own row (e.g. badging a 5-deal hood while a 12-deal
  // hood sat unbadged mid-list). The `popular` flag in OB_CITY_CONFIG is
  // now vestigial; deals are the on-screen metric, so deals decide.
  var ordered = obCity().neighborhoods.slice().sort(function (a, b) { return b.deals - a.deals; });
  var popIdx = 0;

  const total = ordered.reduce((s, n) => s + n.deals, 0);

  // Update screen 3 subtitle with total
  var h3 = obState._screen3Headline;
  var s3s = document.getElementById('obScreen3Sub');
  if (s3s && h3) s3s.textContent = h3.sub.replace('{total}', total).replace('{city}', obCity().name);
  var banner = document.getElementById('obTotalDeals');
  if (banner) banner.textContent = total;

  grid.innerHTML = ordered.map((n, i) => `
    <button class="ob-neigh-btn${i === popIdx ? ' ob-neigh-btn--popular' : ''}"
            onclick="obSelectNeighborhood('${n.name}',${n.deals},this)">
      ${i === popIdx ? '<span class="ob-popular-badge">\uD83D\uDD25 Most popular tonight</span>' : ''}
      <span class="ob-neigh-name">${n.name}</span>
      <span class="ob-neigh-deals">${n.deals} deals live</span>
    </button>
  `).join('');
}

function obSelectNeighborhood(name, deals, el) {
  if (typeof haptic === 'function') haptic('medium');
  // Scope the clear to the hood grid: city buttons carry .ob-neigh-btn too
  // (ob-neigh-btn ob-city-btn), so the document-wide clear also stripped the
  // chosen city's selected state — backing up to the city picker showed no
  // city selected even though citySlug + spotd-last-city were set
  // (Sofia audit 2026-11-17).
  document.querySelectorAll('#obNeighGrid .ob-neigh-btn').forEach(b => b.classList.remove('ob-neigh-btn--selected'));
  el.classList.add('ob-neigh-btn--selected');
  obState.selectedNeighborhood = { name, deals };
  obState._stepAction = 'pick';
  _obStashPicks();
  _obScheduleAdvance(300);
}

// ── SIGNUP ─────────────────────────────────────────────
// The onboarding auth wall is gone (Phase 6, deferred sign-in): new users
// land in the app as guests and the account gate opens at their first save /
// check-in / follow (openAccountGate in js/app.js). The opener keeps "Already
// have an account? Sign in". The email/OAuth helpers below are kept for any
// caller that still reaches them.

// ── EMAIL FLOW ─────────────────────────────────────────
// In-flight guard: _obDismiss fades the overlay over 350ms without
// disabling pointer events, so a double-tap (or an Enter key-repeat plus
// a tap) re-entered this handler — duplicate auth_method_clicked tracks
// and openAuth fired twice. Set only AFTER validation passes, so an
// invalid attempt (shake + toast) never latches it and a corrected
// email can still submit (Sofia audit 2026-11-28).
let _obEmailInFlight = false;
function obDoEmailSignup() {
  if (_obEmailInFlight) return;
  const emailEl = document.getElementById('obEmailInput');
  if (!emailEl) return;
  const email = emailEl.value.trim();
  if (!email || !email.includes('@')) {
    _obShake(emailEl);
    if (typeof showToast === 'function') showToast('Enter a valid email to continue');
    return;
  }
  _obEmailInFlight = true;
  if (typeof haptic === 'function') haptic('medium');
  if (typeof track === 'function') track('auth_method_clicked', { method: 'email' });
  // Close onboarding, open standard auth modal with email pre-filled
  _obDismiss();
  if (typeof openAuth === 'function') openAuth('signup', 'onboarding');
  setTimeout(() => {
    const aEmail = document.getElementById('aEmail');
    if (aEmail && email) aEmail.value = email;
  }, 150);
}

function _obShake(el) {
  el.style.animation = 'none';
  el.offsetHeight; // reflow
  el.style.animation = 'obShake 0.4s ease';
  setTimeout(() => { el.style.animation = ''; }, 400);
}

// ── SOCIAL AUTH ────────────────────────────────────────
// One launch at a time, and the pending flag only on a real launch: the
// app.js OAuth handlers have no in-flight guard, so a double-tap fired two
// signInWithOAuth launches (and duplicate auth tracks); and the flag was
// set BEFORE checking the handler exists, so a dead tap left
// 'spotd-ob-pending' in localStorage for consent.js to misread at the next
// load as an onboarding OAuth signup (Sofia audit 2026-11-17). On the web
// success path the page redirects away, so the guard resetting on settle
// only ever re-enables the buttons after a failed/cancelled launch.
function _obLaunchOAuth(fn) {
  if (obState._oauthBusy) return;
  if (typeof fn !== 'function') return;
  if (typeof haptic === 'function') haptic('medium');
  obState._oauthBusy = true;
  localStorage.setItem('spotd-ob-pending', '1');
  try {
    var r = fn();
    if (r && typeof r.then === 'function') {
      r.then(function () { obState._oauthBusy = false; }, function () { obState._oauthBusy = false; });
    } else {
      obState._oauthBusy = false;
    }
  } catch (e) {
    obState._oauthBusy = false;
  }
}

function obDoGoogle() {
  _obLaunchOAuth(typeof doGoogleSignIn === 'function' ? doGoogleSignIn : null);
}

function obDoApple() {
  _obLaunchOAuth(typeof doAppleSignIn === 'function' ? doAppleSignIn : null);
}


// ═══════════════════════════════════════════════════════
// PHASE 6 (2026-12-08) — opener over live data, permission priming,
// alert preferences, step instrumentation.
// ═══════════════════════════════════════════════════════
const OB_STEP = { opener: 0, city: 1, map: 2, vibe: 3, neighborhood: 4, attribution: 5, social: 6, location: 7, alerts: 8, account: 9 };
const OB_STEP_NAMES = ['opener', 'city', 'map', 'vibe', 'neighborhood', 'attribution', 'social', 'location', 'alerts', 'account'];
const OB_STARTED_AT_KEY = 'spotd-ob-started-at';
const OB_LIVE_ROWS = 3;   // 3 real deals keep the live feed visible above the panel

// One onboarding_step_viewed per step shown, one onboarding_step_completed
// per step left forwards (action = pick | next | skip | allow | not_now …).
function _obTrackStepChange(prev, idx) {
  if (typeof track !== 'function') return;
  try {
    if (prev !== idx && idx > prev && obState._viewedSteps && obState._viewedSteps[prev]) {
      track('onboarding_step_completed', { step: OB_STEP_NAMES[prev] || String(prev), step_index: prev, action: obState._stepAction || 'next' });
    }
    obState._stepAction = null;
    obState._viewedSteps = obState._viewedSteps || {};
    if (!obState._viewedSteps[idx]) {
      obState._viewedSteps[idx] = true;
      track('onboarding_step_viewed', { step: OB_STEP_NAMES[idx] || String(idx), step_index: idx });
    }
  } catch (e) {}
}

// The last step has been answered (or doesn't apply): mark onboarding done and
// land in the live app as a guest. Fires onboarding_completed exactly once.
function obFinishFlow() {
  if (obState._finished) return;
  obState._finished = true;
  try {
    var last = obState.screen;
    if (typeof track === 'function') {
      if (obState._viewedSteps && obState._viewedSteps[last]) {
        track('onboarding_step_completed', { step: OB_STEP_NAMES[last] || String(last), step_index: last, action: obState._stepAction || 'next' });
      }
      var startedAt = Number(localStorage.getItem(OB_STARTED_AT_KEY)) || 0;
      track('onboarding_completed', { last_screen: last, step: OB_STEP_NAMES[last] || '', seconds: startedAt ? Math.round((Date.now() - startedAt) / 1000) : 0 });
    }
  } catch (e) {}
  _obFinalize();
}

// ── (a) Opener over live Tonight data ─────────────────
// Enter the user's city behind the overlay, then show 3–4 real deals that are
// on now (or start later today) and the exact count, from the loaded venues.
function _obOpenOverLiveCity() {
  var slug = obState.citySlug;
  var cfg = OB_CITY_CONFIG[slug] || OB_CITY_CONFIG['san-diego'];
  _obSetLiveCopy(null);
  try {
    var inCity = typeof state !== 'undefined' && state.city && state.city.slug === slug;
    var loadFailed = inCity && state._venuesFailed === slug;
    if ((!inCity || loadFailed) && typeof enterCity === 'function') enterCity(slug, cfg.name, cfg.state);
  } catch (e) {}
  var tries = 0;
  var run = obState._liveRun = (obState._liveRun || 0) + 1;
  (function wait() {
    if (obState._liveRun !== run) return;  // a newer call took over
    var ready = false, broke = false;
    // _venuesCity, not just "some venues": while a city loads, state.venues
    // still holds the previous city's rows.
    try {
      ready = typeof state !== 'undefined' && state.city && state.city.slug === slug && state._venuesCity === slug && state.venues.length > 0;
      broke = !ready && typeof state !== 'undefined' && state._venuesFailed === slug;
    } catch (e) {}
    if (ready) { _obRenderLiveDeals(); return; }
    // The read failed, or ~10s went by: say so. An empty box reads as "no
    // deals tonight".
    if (broke || ++tries > 40) { _obSetLiveCopy({ error: true }); return; }
    setTimeout(wait, 250);
  })();
}

function _obLivePicks(venues) {
  if (typeof hhActive !== 'function') return { live: 0, later: 0, rows: [] };
  var live = [], later = [];
  venues.forEach(function (v) {
    var a = hhActive(v);
    if (a) { live.push({ v: v, a: a }); return; }
    var start = typeof hhNextStartToday === 'function' ? hhNextStartToday(v) : null;
    if (start !== null && start !== undefined) later.push({ v: v, start: start });
  });
  // A deal line that names a different weekday ("on select Saturdays")
  // isn't tonight's deal, even when the venue's happy hour is on now.
  var today = '';
  try { today = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][hhNow().day] || ''; } catch (e) {}
  var DAY_RE = /\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*days?\b/gi;
  function usable(x) {
    var deal = typeof cardDealText === 'function' ? cardDealText(x.v) : '';
    var photo = x.v.photo_url || (Array.isArray(x.v.photo_urls) && x.v.photo_urls[0]);
    if (!deal || !photo) return false;
    var days = deal.match(DAY_RE);
    if (days && !days.some(function (d) { return d.slice(0, 3).toLowerCase() === today; })) return false;
    return true;
  }
  var rows = live.filter(usable).sort(function (a, b) { return b.a.remaining - a.a.remaining; }).slice(0, OB_LIVE_ROWS);
  if (rows.length < OB_LIVE_ROWS) rows = rows.concat(later.filter(usable).sort(function (a, b) { return a.start - b.start; }).slice(0, OB_LIVE_ROWS - rows.length));
  return { live: live.length, later: later.length, rows: rows };
}

function _obFmtMin(m) {
  m = ((m % 1440) + 1440) % 1440;
  var h = Math.floor(m / 60), mm = m % 60, ap = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return h + (mm ? ':' + String(mm).padStart(2, '0') : '') + ap;
}

function _obRenderLiveDeals() {
  var box = document.getElementById('obLiveDeals');
  if (!box) return;
  var cityName = (typeof state !== 'undefined' && state.city && state.city.name) || obCity().name;
  var p = _obLivePicks(state.venues || []);
  if (!p.rows.length) { _obSetLiveCopy({ empty: true }); return; }
  var esc_ = typeof esc === 'function' ? esc : function (x) { return String(x == null ? '' : x); };
  var nowMin = 0;
  try { nowMin = hhNow().min; } catch (e) {}
  var head = p.live > 0
    ? '<span class="ob-ld-count">' + p.live + '</span> happy hour' + (p.live === 1 ? '' : 's') + ' on right now in ' + esc_(cityName)
    : '<span class="ob-ld-count">' + p.later + '</span> happy hour' + (p.later === 1 ? '' : 's') + ' start later today in ' + esc_(cityName);
  box.innerHTML = '<div class="ob-ld-head"><span class="ob-ld-dot" aria-hidden="true"></span><span>' + head + '</span></div>'
    + p.rows.map(function (x) {
      var v = x.v;
      var photo = v.photo_url || v.photo_urls[0];
      var src = typeof optImg === 'function' ? optImg(photo, 160) : photo;
      var when = x.a ? 'Ends ' + _obFmtMin(nowMin + x.a.remaining) : 'Starts ' + _obFmtMin(x.start);
      return '<div class="ob-ld-row">'
        + '<span class="ob-ld-thumb"><img src="' + esc_(src) + '" data-raw="' + esc_(photo) + '" alt="" loading="lazy" decoding="async" onerror="' + (typeof IMG_FALLBACK === 'string' ? IMG_FALLBACK : '') + 'this.remove()"></span>'
        + '<span class="ob-ld-text"><span class="ob-ld-deal">' + esc_(cardDealText(v)) + '</span>'
        + '<span class="ob-ld-meta">' + esc_(v.name) + (v.neighborhood ? ' · ' + esc_(v.neighborhood) : '') + '</span></span>'
        + '<span class="ob-ld-when' + (x.a ? ' ob-ld-when--live' : '') + '">' + when + '</span>'
        + '</div>';
    }).join('');
  box.classList.add('ob-ld--ready');
  if (typeof track === 'function') track('onboarding_opener_live', { city_slug: obState.citySlug, live: p.live, later: p.later, shown: p.rows.length });
}

function _obSetLiveCopy(st) {
  var box = document.getElementById('obLiveDeals');
  if (!box) return;
  if (!st) { box.innerHTML = '<div class="ob-ld-skel"></div><div class="ob-ld-skel"></div><div class="ob-ld-skel"></div>'; box.classList.remove('ob-ld--ready', 'ob-ld--empty'); return; }
  if (st.error) {
    box.innerHTML = '<div class="ob-ld-error" role="status"><span>Couldn\'t load tonight\'s deals.</span><button type="button" class="home-row-cta" onclick="_obOpenOverLiveCity()">Try again</button></div>';
    return;
  }
  if (st.empty) { box.innerHTML = ''; box.classList.add('ob-ld--empty'); }
}

// ── (c) Location priming ──────────────────────────────
// Shown only when the OS prompt can actually appear: not yet granted, not
// already answered this way, and geolocation exists. 'Not now' keeps the
// existing deny semantics (re-ask on every 3rd open, primed again).
function _obLocationStepApplies() {
  try {
    if (localStorage.getItem('spotd-location-granted') === 'yes') return false;
    if (obState._geoPerm === 'granted' || obState._geoPerm === 'denied') return false;
    var native = typeof _isCapacitorNative === 'function' && _isCapacitorNative();
    return !!(native || (typeof navigator !== 'undefined' && navigator.geolocation));
  } catch (e) { return false; }
}
// Query the Permissions API early so the step can be skipped when the
// browser has already decided (no prompt would show).
try {
  if (typeof navigator !== 'undefined' && navigator.permissions && navigator.permissions.query) {
    navigator.permissions.query({ name: 'geolocation' }).then(function (r) { obState._geoPerm = r.state; }).catch(function () {});
  }
} catch (e) {}

// The geolocation call happens INSIDE this tap, and the step stays on screen
// until the OS answers: on iOS the app-level prompt and the web view's
// per-site prompt then arrive back-to-back over this step as one ask, instead
// of the second one landing on the next step (Shane, 2026-12-08).
function obLocationAllow() {
  if (obState._locWaiting) return;
  if (typeof haptic === 'function') haptic('medium');
  obState._stepAction = 'allow';
  if (typeof track === 'function') track('location_prime_choice', { choice: 'allow', surface: 'onboarding' });
  var from = obState.screen;
  var advanced = false;
  var advance = function () {
    if (advanced) return; advanced = true;
    obState._locWaiting = false;
    _obSetWaiting('obLocAllowBtn', false);
    if (obState.screen === from) obNext();
  };
  if (typeof spotdRequestLocation !== 'function') { advance(); return; }
  obState._locWaiting = true;
  _obSetWaiting('obLocAllowBtn', true, 'Waiting for permission…');
  spotdRequestLocation('onboarding', function () { advance(); });
  setTimeout(advance, 25000);   // never strand the user on this step
}
function _obSetWaiting(id, on, label) {
  var b = document.getElementById(id);
  if (!b) return;
  if (on) { b.dataset.label = b.textContent; b.textContent = label || '…'; b.disabled = true; }
  else { if (b.dataset.label) b.textContent = b.dataset.label; b.disabled = false; }
}
function obLocationNotNow() {
  obState._stepAction = 'not_now';
  if (typeof track === 'function') track('location_prime_choice', { choice: 'not_now', surface: 'onboarding' });
  try { localStorage.setItem('spotd-location-deny-count', '0'); } catch (e) {}
  obNext();
}

// ── (e) Alert preferences, then the notification prompt ─
// Native app only: web push is inert (no working VAPID pair — CLAUDE.md), so
// asking a browser for notification permission would promise alerts we can't
// send. Skipped when the OS has already been asked.
function _obAlertsStepApplies() {
  try {
    if (typeof isNative !== 'function' || !isNative()) return false;
    if (localStorage.getItem('nativePushAsked') || localStorage.getItem('nativePushGranted')) return false;
    return true;
  } catch (e) { return false; }
}
function _obRenderAlertToggles() {
  var box = document.getElementById('obAlertToggles');
  if (!box || typeof alertPrefsToggleHTML !== 'function') return;
  box.innerHTML = alertPrefsToggleHTML(typeof getAlertPrefs === 'function' ? getAlertPrefs() : { daily: true, social: true }, 'ob');
  if (typeof track === 'function') track('alerts_prefs_shown', { surface: 'onboarding' });
}
async function obAlertsContinue() {
  if (typeof haptic === 'function') haptic('medium');
  var prefs = typeof readAlertPrefsFrom === 'function' ? readAlertPrefsFrom('ob') : { daily: true, social: true };
  obState._stepAction = (prefs.daily || prefs.social) ? 'allow' : 'all_off';
  if (typeof saveAlertPrefs === 'function') saveAlertPrefs(prefs, 'onboarding');
  try { localStorage.setItem('spotd-push-prompted', '1'); } catch (e) {}
  // The OS prompt comes only AFTER the choices, and only if anything is on —
  // and it answers over THIS step (the account step comes next).
  if ((prefs.daily || prefs.social) && typeof requestPushWithTracking === 'function') {
    if (obState._pushWaiting) return;
    obState._pushWaiting = true;
    var from = obState.screen, moved = false;
    var go = function () { if (moved) return; moved = true; obState._pushWaiting = false; _obSetWaiting('obAlertsBtn', false); if (obState.screen === from) obNext(); };
    _obSetWaiting('obAlertsBtn', true, 'Waiting for permission…');
    requestPushWithTracking('onboarding').then(go, go);
    setTimeout(go, 25000);
    return;
  }
  obNext();
}
function obAlertsNotNow() {
  obState._stepAction = 'not_now';
  if (typeof track === 'function') track('alerts_prefs_choice', { choice: 'not_now', surface: 'onboarding' });
  try { localStorage.setItem('spotd-push-prompted', '1'); localStorage.setItem('pushBannerDismissed', String(Date.now())); } catch (e) {}
  obNext();
}


// ── Hotfix 2026-12-08 ─────────────────────────────────
// Leaving onboarding must hand back a working app: body scroll unlocked
// (an earlier overlay — the age gate — could leave it locked), the tab bar
// rendered for the guest, and any location refresh held during onboarding
// run now.
function _obReleasePage() {
  try { if (typeof releaseScrollLockIfIdle === 'function') releaseScrollLockIfIdle(); } catch (e) {}
  try { if (typeof renderNav === 'function') renderNav(typeof currentUser !== 'undefined' ? currentUser : null); } catch (e) {}
  try { if (typeof _ccSync === 'function') _ccSync(); } catch (e) {}
  try {
    var fn = window._obDeferredLocate; window._obDeferredLocate = null;
    if (typeof fn === 'function') setTimeout(fn, 800);
  } catch (e) {}
}

// ── P0-2: account step (last, fully skippable) ────────
function obAccountApple() {
  obState._stepAction = 'apple';
  if (typeof track === 'function') track('onboarding_account_choice', { choice: 'apple' });
  _obLaunchOAuth(typeof doAppleSignIn === 'function' ? doAppleSignIn : null);
}
function obAccountGoogle() {
  obState._stepAction = 'google';
  if (typeof track === 'function') track('onboarding_account_choice', { choice: 'google' });
  _obLaunchOAuth(typeof doGoogleSignIn === 'function' ? doGoogleSignIn : null);
}
function obAccountNotNow() {
  obState._stepAction = 'not_now';
  if (typeof track === 'function') track('onboarding_account_choice', { choice: 'not_now' });
  obFinishFlow();
}
function obAccountShowEmail() {
  var f = document.getElementById('obAcctEmailForm');
  if (f) f.hidden = false;
  var e = document.getElementById('obAcctEmail');
  if (e) setTimeout(function () { e.focus(); }, 50);
  if (typeof track === 'function') track('onboarding_account_choice', { choice: 'email' });
}
function _obAcctMsg(t, err) {
  var m = document.getElementById('obAcctMsg');
  if (!m) return;
  m.textContent = t || '';
  m.classList.toggle('ob-acct-msg--err', !!err);
}
async function obAccountSendCode() {
  if (obState._acctBusy) return;
  var e = document.getElementById('obAcctEmail');
  var email = e ? e.value.trim() : '';
  if (!email || email.indexOf('@') < 1) { if (e) _obShake(e); _obAcctMsg('Enter your email to get a code', true); return; }
  if (typeof authSendEmailCode !== 'function') return;
  obState._acctBusy = true;
  _obSetWaiting('obAcctSendBtn', true, 'Sending…');
  var r = await authSendEmailCode(email);
  obState._acctBusy = false;
  _obSetWaiting('obAcctSendBtn', false);
  if (r.error) { _obAcctMsg(r.error.message || 'Could not send the code — try again', true); return; }
  obState._acctEmail = email;
  var step = document.getElementById('obAcctCodeRow');
  if (step) step.hidden = false;
  _obAcctMsg('We sent a 6-digit code to ' + email + '. Enter it here (or tap the link in the email).');
  var c = document.getElementById('obAcctCode');
  if (c) setTimeout(function () { c.focus(); }, 50);
  if (typeof track === 'function') track('onboarding_account_code_sent', {});
}
async function obAccountVerifyCode() {
  if (obState._acctBusy) return;
  var c = document.getElementById('obAcctCode');
  var code = c ? c.value.replace(/\D/g, '') : '';
  if (code.length < 6) { if (c) _obShake(c); _obAcctMsg('Enter the 6-digit code from the email', true); return; }
  if (typeof authVerifyEmailCode !== 'function') return;
  obState._acctBusy = true;
  _obSetWaiting('obAcctVerifyBtn', true, 'Checking…');
  obState._stepAction = 'email_code';
  var r = await authVerifyEmailCode(obState._acctEmail, code);
  obState._acctBusy = false;
  _obSetWaiting('obAcctVerifyBtn', false);
  if (r.error) { _obAcctMsg(r.error.message || 'That code didn’t work — try again', true); return; }
  // onAuthChange → obComplete() finishes the flow; make sure it did.
  if (!obState._finished) obFinishFlow();
}
function obAccountPassword() {
  if (typeof track === 'function') track('onboarding_account_choice', { choice: 'password' });
  obState._stepAction = 'password';
  obFinishFlow();   // the auth sheet sits under the onboarding overlay — leave it first
  if (typeof openAuth === 'function') setTimeout(function () { openAuth('signup', 'onboarding', { direct: true }); }, 380);
}
