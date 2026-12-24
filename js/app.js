/* ═══════════════════════════════════════════════════════
   APP.JS — Spotd UI Logic
   Home · City View · Happy Hours · Events · Map · Auth
   ═══════════════════════════════════════════════════════ */

const DAYS    = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
let   TODAY   = DAYS[new Date().getDay()];
// A nightlife app is routinely left open past midnight — recompute "today"
// whenever the app comes back to the foreground so day chips / happy-hour
// windows don't stay stuck on yesterday until relaunch.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  const t = DAYS[new Date().getDay()];
  if (t === TODAY) return;
  TODAY = t;
  try { _hhNowAt = 0; } catch (e) {}
  try { if (typeof state !== 'undefined' && state.city && typeof applyFilters === 'function') applyFilters(); } catch (e) {}
});

// Parse just today's hours from the full hours string
// Handles both "Mon–Thu 5–9pm" and "11am – 10pm Mon–Thu" formats
// Separators: ", " or " · "
function getTodayHours(v, dayName = TODAY) {
  if (!v.hours) return '';
  // Prefer the schedule-redesign parser (same one the venue modal's
  // .sched-status pill uses): it reads operating days/times out of the
  // hours string itself. The legacy path below conflates v.days — which
  // are HAPPY-HOUR days, not operating days — with being open, so a venue
  // open today whose HH doesn't run today (or whose hours use a wrapping
  // range like "Sun\u2013Sat") was mislabeled "Not open today" on feed/map
  // cards while the modal correctly said "Closed \u00b7 Opens 11am today"
  // (QA 2026-10-12, George's at the Cove). When the parser fully resolves
  // the week, its verdict is authoritative; 'Not open today' is returned
  // ONLY when the parsed schedule says the venue is closed today, which
  // preserves venueOpenWindow()'s closed sentinel.
  // Normalize days BEFORE parsing — the same parity gate the modal
  // (renderScheduleBlock) and api/spots.js apply. Raw v.days mixes
  // "Mon"/"Monday"; unnormalized, the parser's claimed-day safety
  // check silently disables itself and a feed/map card can return a
  // definitive "Not open today" the modal/SSR path would refuse to
  // give. state.venues are normalized at load today, but this
  // function also receives unnormalized objects (e.g. the profile
  // page's raw fetchVenues fallback) — normalize at the consumer,
  // like every other consumer does.
  try {
    const parsed = parseVenueHours(v.hours, normDaysAbbrev(v.days));
    if (parsed && parsed.ok) {
      const t = parsed.days[dayName];
      if (t && t.open != null) return schedFmt(t.open) + ' \u2013 ' + schedFmt(t.close);
      if (t === null) return 'Not open today';
    }
  } catch (e) { /* fall through to the legacy parse */ }
  const dayOrder = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  const todayIdx = dayOrder.indexOf(dayName);
  if (todayIdx === -1) return v.hours;

  // Split by " · " or ", "
  const segments = v.hours.split(/\s·\s|,\s*/);

  for (const seg of segments) {
    const trimmed = seg.trim();
    let startDay, endDay, time;

    // Try "Days Time" format: "Mon–Thu 5–9pm"
    const m1 = trimmed.match(/^([A-Z][a-z]+)(?:–([A-Z][a-z]+))?\s+(.+)$/);
    // Try "Time Days" format: "11am – 10pm Mon–Thu"
    const m2 = trimmed.match(/^(.+?)\s+([A-Z][a-z]+)(?:–([A-Z][a-z]+))?$/);

    if (m1) {
      // Hours strings mix day-name formats too ("Mon–Thu" vs "Friday 3pm-8pm"):
      // normalize through schedNormDay so full names resolve against dayOrder.
      startDay = schedNormDay(m1[1]); endDay = m1[2] ? schedNormDay(m1[2]) : null; time = m1[3];
    } else if (m2) {
      time = m2[1]; startDay = schedNormDay(m2[2]); endDay = m2[3] ? schedNormDay(m2[3]) : null;
    } else {
      continue;
    }

    const startIdx = startDay ? dayOrder.indexOf(startDay) : -1;
    const endIdx   = endDay ? dayOrder.indexOf(endDay) : startIdx;
    if (startIdx === -1 || endIdx === -1) continue;

    // Handle wrap-around ranges (e.g. Fri–Sun)
    let inRange = false;
    if (endIdx >= startIdx) {
      inRange = todayIdx >= startIdx && todayIdx <= endIdx;
    } else {
      inRange = todayIdx >= startIdx || todayIdx <= endIdx;
    }
    if (inRange) return time;
  }

  // No segment matched today and the redesign parser could not resolve
  // the string either. v.days are happy-hour days, NOT operating days,
  // so they cannot prove the venue is closed today — show the raw hours
  // string (the modal's legacy fallback does the same) rather than a
  // false "Not open today".
  return v.hours;
}

// ── SCHEDULE PARSER: moved to js/schedule.js (2026-10-14) ──
// parseVenueHours / getOpenStatus / schedGroupRows / schedFmt /
// normDaysAbbrev / CITY_TZ / zonedNow live in the shared module now —
// the app, the /spots SSR pages, and the pill hydration all use the
// one canonical copy. renderScheduleBlock (below) stays here: it is
// modal markup, not parsing.
// Render the redesigned schedule block. Falls back to the legacy raw-string +
// day-pill display whenever parsing fails — never shows wrong hours.
// minsNow is optional (defaults to current local time); the preview page passes
// a simulated time.
function renderScheduleBlock(v, todayName, minsNow) {
  // Normalize days BEFORE parsing — the same gate api/spots.js applies.
  // Raw v.days mixes "Mon"/"Monday"; unnormalized, the parser's claimed-
  // day safety check silently disables itself and the modal can disagree
  // with the SSR page for the same venue (SSR-vs-modal parity defect).
  const parsed = parseVenueHours(v.hours, normDaysAbbrev(v.days));
  if (!parsed.ok) {
    return '<div class="modal-when">' + esc(v.hours || '') + '</div>' +
      '<div class="s-days">' + SCHED_DAYS.map(d =>
        '<span class="day-pill' + ((v.days || []).includes(d) ? (d === todayName ? ' today' : ' on') : '') + '">' + d + '</span>'
      ).join('') + '</div>';
  }
  // The verdict clock is the VENUE's city timezone, day and minutes from
  // the SAME zoned instant — never the browser's local clock and never
  // the browsing city's clock (the ac90bea split-brain paired one clock's
  // day with another's minutes and showed two verdicts for one venue).
  // An unmapped venue city fails closed to the raw-hours display above —
  // no guessed verdict — exactly the SSR pill's gate. A caller-passed
  // minsNow (preview/simulation) keeps its simulated day + minutes.
  let dayName = todayName, mins = minsNow;
  if (mins == null) {
    const z = zonedNow(v.city_slug);
    if (!z) {
      return '<div class="modal-when">' + esc(v.hours || '') + '</div>' +
        '<div class="s-days">' + SCHED_DAYS.map(d =>
          '<span class="day-pill' + ((v.days || []).includes(d) ? (d === todayName ? ' today' : ' on') : '') + '">' + d + '</span>'
        ).join('') + '</div>';
    }
    dayName = z.dayName; mins = z.mins;
  }
  const st = getOpenStatus(parsed, dayName, mins);
  const rows = schedGroupRows(parsed).map(r => {
    const isToday = r.days.includes(dayName);
    const dayLabel = r.days.length > 1 ? r.days[0] + ' – ' + r.days[r.days.length - 1] : r.days[0];
    const timeLabel = r.hours ? schedFmt(r.hours.open) + ' – ' + schedFmt(r.hours.close) : 'Closed';
    return '<div class="sched-row' + (isToday ? ' sched-row--today' : '') + (r.hours ? '' : ' sched-row--closed') + '">' +
      '<span class="sched-row-days">' + dayLabel + (isToday ? '<span class="sched-today-tag">Today</span>' : '') + '</span>' +
      '<span class="sched-row-time">' + timeLabel + '</span></div>';
  }).join('');
  return '<div class="sched-status sched-status--' + st.state + '"><span class="sched-dot"></span><span>' +
    esc(st.label) + '</span></div><div class="sched-rows">' + rows + '</div>';
}
// ── SCHEDULE REDESIGN: end ──

const EVENT_TYPES = ['Trivia','Live Music','Karaoke','Bingo','Game Night','Comedy'];
const HH_TYPES    = ['Bar','Brewery','Seafood','Mexican','Italian','Asian','BBQ','Wine Bar','Steakhouse','Beach Bar'];
const AMENITIES   = [
  { key: 'has_happy_hour',  label: 'Happy Hour',  icon: 'beer', eventType: null, emoji: '🍺' },
  { key: 'has_sports_tv',   label: 'Sports TV',   icon: 'tv', eventType: null, emoji: '📺' },
  { key: 'is_dog_friendly', label: 'Dog Friendly', icon: 'dog', eventType: null, emoji: '🐕' },
  { key: 'has_live_music',  label: 'Live Music',   icon: 'music', eventType: 'Live Music', emoji: '🎵' },
  { key: 'has_karaoke',     label: 'Karaoke',      icon: 'mic', eventType: 'Karaoke', emoji: '🎤' },
  { key: 'has_trivia',      label: 'Trivia',       icon: 'brain', eventType: 'Trivia', emoji: '🧠' },
  { key: 'has_bingo',       label: 'Bingo',        icon: 'target', eventType: 'Bingo', emoji: '🎯' },
  { key: 'has_comedy',      label: 'Comedy',       icon: 'masks', eventType: 'Comedy', emoji: '😂' },
];
// Key → amenity def lookup. Used inside the venue filter callback which
// runs per venue per filter pass; avoids a .find() through AMENITIES on
// every iteration.
const AMENITY_MAP = new Map(AMENITIES.map(a => [a.key, a]));

// Smart suggestions — fun prefixed queries that combine amenity filters + search
const SUGGESTIONS = [
  { id: 'pup',     emoji: '🐕', label: 'Drinks with the pup?', amenities: ['is_dog_friendly','has_happy_hour'], search: '' },
  { id: 'game',    emoji: '🏈', label: 'Catch the game',        amenities: ['has_sports_tv'], search: '' },
  { id: 'sing',    emoji: '🎤', label: 'Sing your heart out',   amenities: ['has_karaoke'], search: '' },
  { id: 'live',    emoji: '🎵', label: 'Live vibes tonight',    amenities: ['has_live_music'], search: '' },
  { id: 'trivia',  emoji: '🧠', label: 'Test your brain',       amenities: ['has_trivia'], search: '' },
  { id: 'comedy',  emoji: '😂', label: 'Make me laugh',         amenities: ['has_comedy'], search: '' },
  { id: 'cheap',   emoji: '💰', label: '$5 deals & under',      amenities: ['has_happy_hour'], search: '$5' },
  { id: 'rooftop', emoji: '🌅', label: 'Rooftop sunset vibes',  amenities: [], search: 'rooftop' },
];
let _activeSuggestion = null;
// Map event_type string → amenity config
const EVENT_TYPE_AMENITY = {};
AMENITIES.forEach(a => { if (a.eventType) EVENT_TYPE_AMENITY[a.eventType] = a; });

const state = {
  sort: 'name',
  userLat: null,
  userLng: null,
  view: 'list',
  showFilter: 'all', // 'all' | 'happyhour' | 'events'
  filtersOpen: false, favFilterOn: false,
  happeningNow: false, // "Happening now" — only venues whose happy hour is live
  filters: { day: null, area: null, type: null, amenities: [], search: '' },
  city: null,
  venues: [], events: [], filtered: [],
  activeItemId: null, activeItemType: 'venue',
  reviewCache: {}, reviewCacheTime: {},
  map: null, markers: {},
  goingCounts: {},
  goingByMe: new Set(),
  todayCheckInCount: 0,  // tracked locally; enforces 5/day cap
  _venuesCity: null,     // slug the rows in state.venues were loaded for
  _venuesFailed: null,   // slug whose latest venue read failed
};

const CACHE_MS = 60000;

async function loadSiteCopy() {
  try {
    const { data } = await db.from('site_copy').select('key,value').eq('page','home');
    if (!data?.length) return;
    const map = Object.fromEntries(data.map(r => [r.key, r.value]));
    if (map.hero_title)    document.getElementById('copy-home-title').innerHTML    = map.hero_title;
    if (map.hero_subtitle) document.getElementById('copy-home-subtitle').textContent = map.hero_subtitle;
    if (map.hero_eyebrow)  document.getElementById('copy-home-eyebrow').textContent = map.hero_eyebrow;
    if (map.meta_desc) {
      const m = document.querySelector('meta[name="description"]');
      if (m) m.setAttribute('content', map.meta_desc);
    }
  } catch(e) {}
}

// Source of truth for which cities are live in the UI. The Supabase `cities`
// table is NOT used to gate this (it is stale: it flags every city active and
// has wrong counts). A city is only `active:true` here once its venues are
// enriched (photos + deals). See the "Launching a new city" checklist in CLAUDE.md.
const CITIES = [
  { slug:'san-diego',    name:'San Diego',     state_code:'CA', venue_count:670, active:true  },
  { slug:'orange-county',name:'Orange County', state_code:'CA', venue_count:370, active:true  },
  { slug:'los-angeles',  name:'Los Angeles',   state_code:'CA', venue_count:620, active:true  },
  { slug:'new-york',     name:'New York',      state_code:'NY', venue_count:490, active:true  },
  { slug:'chicago',      name:'Chicago',       state_code:'IL', venue_count:620, active:true  },
  { slug:'austin',       name:'Austin',        state_code:'TX', venue_count:560, active:true  },
  { slug:'miami',        name:'Miami',         state_code:'FL', venue_count:450, active:true  },
];

document.addEventListener('DOMContentLoaded', () => {
  // App-wide sliding highlight for every segmented tab control.
  initSegSliders();
  // Tap ripple on composer surfaces + the nav "+" button.
  initRipples();
  // Global iOS tap fix — iOS WKWebView has unreliable click event delivery.
  // This handler synthesizes immediate clicks via touchend for ALL tappable elements.
  let _tapX = 0, _tapY = 0;
  document.addEventListener('touchstart', function(e) {
    const t = e.touches[0];
    _tapX = t.clientX;
    _tapY = t.clientY;
  }, { passive: true });
  document.addEventListener('touchend', function(e) {
    const t = e.changedTouches[0];
    if (Math.abs(t.clientX - _tapX) > 10 || Math.abs(t.clientY - _tapY) > 10) return;

    // Card tap — open modal directly (cards use onclick on the container, not buttons)
    const card = e.target.closest('.card-hero, .card-compact, .card-std, .card');
    if (card && card.dataset.id && !e.target.closest('button')) {
      e.preventDefault();
      const type = (card.classList.contains('card') && !card.classList.contains('card-std')) ? 'event' : 'venue';
      openModal(card.dataset.id, type);
      return;
    }

    // Form fields: explicitly focus on iOS (native focus is unreliable in WKWebView overlays)
    const formEl = e.target.closest('input, select, textarea');
    if (formEl) {
      if (formEl.type !== 'file') formEl.focus();
      return;
    }

    // Everything else — find the nearest clickable element and fire .click()
    const clickable = e.target.closest('button, a, [onclick], [role="button"], label');
    if (clickable) {
      e.preventDefault();
      clickable.click();
    }
  }, { passive: false });

  loadSiteCopy();
  renderCityGrid();
  renderNav(currentUser);
  // Capture ?ref=CODE from URL into sessionStorage for the signup step
  if (typeof captureReferralFromURL === 'function') captureReferralFromURL();
  // Organic-visitor deep link: the SEO pages' timed signup prompt
  // (js/organic-cta.js) sends "/?signup=1&city=<slug>". Adopt the landing
  // page's city as the default (so signup flags it via _persistSignupCity)
  // and mark onboarding complete BEFORE obInit runs, so the walkthrough
  // never shows — this funnel goes straight to the auth sheet instead.
  window._organicSignup = false;
  try {
    const orgParams = new URLSearchParams(window.location.search);
    if (orgParams.get('signup') === '1' && !currentUser) {
      window._organicSignup = true;
      const orgCity = CITIES.find(c => c.slug === orgParams.get('city') && c.active);
      if (orgCity) localStorage.setItem('spotd-last-city', orgCity.slug);
      localStorage.setItem(typeof OB_KEY !== 'undefined' ? OB_KEY : 'spotd-ob-complete', '1');
      track('organic_signup_landing', { city_slug: orgCity ? orgCity.slug : '' });
    }
  } catch (e) {}
  if (typeof obInit === 'function') obInit();
  const ffg = document.getElementById('favFilterGroup');
  if (ffg) ffg.style.display = currentUser ? '' : 'none';
  const homeAuth = document.getElementById('homeAuthRow');
  if (homeAuth) homeAuth.style.display = currentUser ? 'none' : '';
  const homeSkip = document.getElementById('homeSkipAuth');
  if (homeSkip) homeSkip.style.display = currentUser ? 'none' : '';

  // Handle OAuth callback (Google SSO redirect)
  if (typeof handleOAuthCallback === 'function') {
    handleOAuthCallback();
  }

  // Detect password reset redirect from Supabase email link
  const hash = window.location.hash;
  if (hash && hash.includes('type=recovery')) {
    const params = new URLSearchParams(hash.replace('#', ''));
    const accessToken = params.get('access_token');
    const refreshToken = params.get('refresh_token');
    if (accessToken) {
      db.auth.setSession({ access_token: accessToken, refresh_token: refreshToken || '' })
        .then(() => {
          window.history.replaceState({}, document.title, window.location.pathname);
          openResetPassword();
        })
        .catch(() => openResetPassword());
    }
  }

  // Deep-link: /?list=<uuid> opens list detail directly (used by shared list links)
  const deepParams = new URLSearchParams(window.location.search);
  const listId = deepParams.get('list');
  const spotId = deepParams.get('spot');
  // /?spot=<uuid>&city=<slug> — the SEO venue pages' deep link. The city
  // param lets us enter the venue's own city before opening its modal;
  // without it, openModal looks the venue up in the wrong city's list and
  // silently no-ops (2026-10-07 QA: "Open in Spotd" dropped the venue on
  // every page). Same allow-list validation as the ?city= organic-signup
  // param above.
  const spotCity = CITIES.find(c => c.slug === deepParams.get('city') && c.active) || null;
  // /?happening=1 — the daily push's deep link: open Discover with the
  // "Happening now" filter on.
  const wantHappening = deepParams.get('happening') === '1';
  const _applyHappeningDeepLink = () => {
    if (!wantHappening) return;
    window.history.replaceState({}, document.title, window.location.pathname);
    if (!state.happeningNow) toggleHappeningNow();
  };

  // Auto-enter last city (or default San Diego) if user is signed in
  if (currentUser) {
    const lastSlug = localStorage.getItem('spotd-last-city') || 'san-diego';
    const city = CITIES.find(c => c.slug === lastSlug && c.active) || CITIES[0];
    // A /?spot= deep link enters the venue's own city (the SEO page sends
    // &city=<slug>) so openModal can find it in state.venues. It also
    // becomes the user's last-city — correct for a search visitor.
    const enter = (spotId && spotCity) || city;
    enterCity(enter.slug, enter.name, enter.state_code).then(() => {
      if (listId) {
        window.history.replaceState({}, document.title, '/');
        openListDetail(listId);
      } else if (spotId) {
        // Deep-link: /?spot=<uuid>&city=<slug> opens the venue's modal
        // directly (used by SEO venue pages)
        window.history.replaceState({}, document.title, window.location.pathname);
        openModal(spotId, 'venue').then(opened => {
          if (!opened) track('spot_deeplink_miss', { spot_id: spotId, city_slug: state.city?.slug });
        });
      } else {
        _applyHappeningDeepLink();
        // OAuth-return onboarding picks: the enterCity above entered the
        // persisted last city; apply the neighborhood picked during
        // onboarding as the Area filter (no-op unless picks are stashed).
        if (typeof obApplyPicksToFeed === 'function') obApplyPicksToFeed();
      }
    });
  } else {
    // A /?spot= deep link enters the venue's own city (the SEO page sends
    // &city=<slug>) so openModal can find it in state.venues.
    const city = (spotId && spotCity) || CITIES[0];
    if (listId) {
      enterCity(city.slug, city.name, city.state_code).then(() => {
        window.history.replaceState({}, document.title, '/');
        openListDetail(listId);
      });
    } else if (spotId) {
      // Guest deep-link: enter the venue's city then open modal
      enterCity(city.slug, city.name, city.state_code).then(() => {
        window.history.replaceState({}, document.title, window.location.pathname);
        openModal(spotId, 'venue').then(opened => {
          if (!opened) track('spot_deeplink_miss', { spot_id: spotId, city_slug: state.city?.slug });
        });
      });
    } else if (wantHappening) {
      const last = CITIES.find(c => c.slug === localStorage.getItem('spotd-last-city') && c.active) || city;
      enterCity(last.slug, last.name, last.state_code).then(_applyHappeningDeepLink);
    } else if (window._organicSignup) {
      // Organic signup funnel: land in the SEO page's city (set into
      // 'spotd-last-city' above) with the signup sheet open on top. If they
      // dismiss the sheet they're a guest browsing that city — no onboarding.
      window.history.replaceState({}, document.title, '/');
      const orgSlug = localStorage.getItem('spotd-last-city');
      const orgCity = CITIES.find(c => c.slug === orgSlug && c.active) || CITIES[0];
      enterCity(orgCity.slug, orgCity.name, orgCity.state_code);
      openAuth('signup', 'organic');
    } else if (window.matchMedia('(min-width: 1024px)').matches && localStorage.getItem('spotd-last-city')) {
      // Desktop returning guests skip the city-selector landing and go straight
      // into their last city — the city pill in the app bar handles switching.
      // First-time visitors (no stored city) still get the marketing landing +
      // onboarding funnel. If onboarding is pending, its overlay simply sits on
      // top and reveals the already-loaded city when dismissed.
      const lastSlug = localStorage.getItem('spotd-last-city');
      const last = CITIES.find(c => c.slug === lastSlug && c.active);
      if (last) enterCity(last.slug, last.name, last.state_code);
    }
  }
  // Marketing homepage: only loads its live data when the landing is what's
  // actually on screen (signed-in users and every deep link have entered a
  // city by now, so this is a no-op for them).
  setTimeout(initMarketingHome, 0);
});

function onAuthChange(user) {
  if (user && typeof obComplete === 'function') obComplete();
  if (user) { _accountGateConverted(); _syncAlertPrefsOnAuth(); }
  // Organic signup funnel ends once they're signed in — restore normal behavior.
  if (user) window._organicSignup = false;
  // Guard: DOM may not be ready if called during session restore
  if (!document.body) return;
  renderNav(user);
  const ffg = document.getElementById('favFilterGroup');
  if (ffg) ffg.style.display = user ? '' : 'none';
  if (!user && state.favFilterOn) { state.favFilterOn = false; applyFilters(); }
  // Refresh unread badges whenever auth state changes
  if (user) { dmRefreshBadge(); checkSocialNotifications(); }
  else checkSocialNotifications(); // clears the Share-tab badge on sign-out
  // Flush any native iOS push token that arrived before sign-in completed.
  // (push.js stashes it in 'pendingNativePushToken' when currentUser is null.)
  // Without this, a user who grants push permission before finishing signup
  // is silently lost to the daily 4pm campaign forever — nativePushAsked
  // permanently suppresses re-prompting on iOS.
  if (user) {
    try {
      const pending = localStorage.getItem('pendingNativePushToken');
      if (pending) {
        localStorage.removeItem('pendingNativePushToken');
        if (typeof savePushToken === 'function') savePushToken(pending, 'ios');
      }
    } catch(e) {}
  }
  // Push prompt is now shown via the soft modal after check-in/save flow
  // If user just signed in, enter pending city or auto-enter last city
  if (user && window._pendingCity) {
    const { slug, name, stateCode } = window._pendingCity;
    window._pendingCity = null;
    enterCity(slug, name, stateCode);
  } else if (user && !state.city) {
    const lastSlug = localStorage.getItem('spotd-last-city') || 'san-diego';
    const city = CITIES.find(c => c.slug === lastSlug && c.active) || CITIES[0];
    enterCity(city.slug, city.name, city.state_code);
  } else if (user && typeof wtMaybeStart === 'function') {
    // Signed up while already inside a city (e.g. the organic signup sheet)
    // — enterCity won't run again, so start the welcome tour from here.
    wtMaybeStart();
  }
}

// ── NAV ────────────────────────────────────────────────
function renderNav(user) {
  renderBottomNav(user);
}

function renderBottomNav(user) {
  // Browse-first (Phase 6): guests browsing a city get the tab bar too —
  // only the marketing landing (no city) has none.
  if (!user && !state.city) {
    const bar = document.getElementById('bottomNav');
    if (bar) bar.style.display = 'none';
    return;
  }
  // Build initials for profile avatar (a person icon for guests)
  const fullName = user?.user_metadata?.full_name || '';
  const initials = !user ? '' : fullName
    ? fullName.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2)
    : '?';
  const guestAvatar = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';

  let bar = document.getElementById('bottomNav');
  if (!bar) {
    bar = document.createElement('nav');
    bar.id = 'bottomNav';
    bar.className = 'bottom-nav';
    bar.innerHTML = `
      <div class="bn-pill" id="bnPill" aria-hidden="true"></div>
      <button class="bottom-nav-btn active" id="bnFeed" onclick="bottomNavFeed(this)">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><rect x="7" y="7" width="10" height="10" rx="1"/></svg>
        <span>Discover</span>
      </button>
      <button class="bottom-nav-btn" id="bnSocial" onclick="bottomNavSocial(this)">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-1a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
        <span>Share</span>
        <span class="bn-count" id="bnSocialBadge" style="display:none"></span>
      </button>
      <button class="bottom-nav-post" id="bnPost" onclick="openCheckinStart()" aria-label="Check in or post" title="Check in or post">
        <span class="bn-post-ic"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg></span>
        <span>Check in</span>
      </button>
      <button class="bottom-nav-btn" id="bnProfile" onclick="bottomNavProfile(this)">
        <div class="bn-avatar${user ? '' : ' bn-avatar--guest'}" id="bnAvatarCircle">${user ? initials : guestAvatar}<span class="bn-dot" id="bnProfileBadge" style="display:none"></span></div>
        <span id="bnProfileLabel">Profile</span>
      </button>`;
    document.body.appendChild(bar);
  } else {
    const avatar = document.getElementById('bnAvatarCircle');
    if (avatar) {
      avatar.classList.toggle('bn-avatar--guest', !user);
      avatar.innerHTML = (user ? initials : guestAvatar) + '<span class="bn-dot" id="bnProfileBadge" style="display:none"></span>';
    }
  }
  bar.style.display = 'flex';
  // Place the sliding highlight capsule under the active tab. Retry a few
  // times + after fonts load: on a cold first open the single-rAF measurement
  // was sometimes 0/off (layout not settled), leaving the capsule invisible so
  // nothing showed which tab you were on.
  const place = () => _moveNavPill(bar.querySelector('.bottom-nav-btn.active'), false);
  requestAnimationFrame(() => requestAnimationFrame(place));
  setTimeout(place, 150);
  setTimeout(place, 500);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(place).catch(() => {});
}

// ── Sliding "liquid glass" highlight capsule (Instagram-style) ──
// Moves a single frosted pill behind whichever bottom-nav tab is active,
// gliding with a spring settle. `animate=false` snaps without a transition
// (first paint / resize). Measured relative to the bar so flex layout,
// padding and the centre "+" button are all accounted for automatically.
function _moveNavPill(btn, animate = true) {
  const bar  = document.getElementById('bottomNav');
  const pill = document.getElementById('bnPill');
  if (!bar || !pill || !btn || !bar.contains(btn)) return;
  if (!animate) pill.style.transition = 'none';
  const barRect = bar.getBoundingClientRect();
  const r = btn.getBoundingClientRect();
  pill.style.width  = r.width  + 'px';
  pill.style.height = r.height + 'px';
  // The pill is positioned inside the bar's border, so measure from the padding box.
  pill.style.transform = `translate(${r.left - barRect.left - bar.clientLeft}px, ${r.top - barRect.top - bar.clientTop}px)`;
  pill.style.opacity = '1';
  if (!animate) { void pill.offsetWidth; pill.style.transition = ''; } // restore after reflow
}

// ── Segmented-control sliding pill (same glide, app-wide) ──────────
// Gives every segmented tab control (social Following/Public/Trending,
// profile tabs, friend leaderboard, saved Spots/Posts) the same sliding
// highlight as the bottom nav. Fully automatic: a body observer mounts
// controls as they render, and a per-control observer re-glides whenever
// the active class (.active or .on) moves — so the existing tab-switch
// handlers need no changes. The static .active/.on backgrounds are removed
// in CSS; this pill is the only highlight.
const SEG_SELECTORS = '.social-sub-tabs-inner, .pf-tabs-inner, .pf-lb-tabs, .pf-saved-subtabs, #feedContent .feed-header';

function _segActiveChild(c) {
  return c.querySelector(':scope > .active, :scope > .on');
}
// rAF-coalesced pill move: each container moves at most once per frame, and the
// read+write is wrapped so a stray exception (or a control torn down mid-switch)
// can never escape into the tab-switch handler — that escape was crashing the
// iOS WKWebView content process when nav was switched rapidly on the feed.
function _scheduleSegMove(container, animate) {
  if (!container || container._segMovePending) {
    if (container && animate === false) container._segMoveSnap = true; // snap wins
    return;
  }
  container._segMovePending = true;
  if (animate === false) container._segMoveSnap = true;
  requestAnimationFrame(() => {
    const snap = container._segMoveSnap;
    container._segMovePending = false;
    container._segMoveSnap = false;
    _moveSegPill(container, !snap);
  });
}
function _moveSegPill(container, animate = true) {
  try {
    const pill = container && container._segPill;
    if (!pill || !container.isConnected) return;
    const active = _segActiveChild(container);
    if (!active) { pill.style.opacity = '0'; return; }
    if (!animate) pill.style.transition = 'none';
    // offsetLeft/Top are relative to the (position:relative) container's padding
    // box; the pill shares that origin, and being inside the scroller it tracks
    // horizontal scroll on the profile tabs for free.
    pill.style.width  = active.offsetWidth  + 'px';
    pill.style.height = active.offsetHeight + 'px';
    pill.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
    pill.style.opacity = '1';
    if (!animate) { void pill.offsetWidth; pill.style.transition = ''; }
  } catch (e) { /* never let a pill measure crash a tab switch */ }
}
function _mountSegSlider(container) {
  if (!container || container._segMounted) return;
  container._segMounted = true;
  container.classList.add('seg-host');
  const pill = document.createElement('div');
  pill.className = 'seg-pill';
  pill.setAttribute('aria-hidden', 'true');
  container.insertBefore(pill, container.firstChild);
  container._segPill = pill;
  // Re-glide whenever a child's active class changes (handlers toggle it).
  // Coalesced to one move per frame + guarded so it can't throw.
  try {
    new MutationObserver(() => _scheduleSegMove(container, true))
      .observe(container, { attributes: true, attributeFilter: ['class'], subtree: true });
  } catch (e) {}
  // Re-place the pill (snap, no glide) whenever the control resizes — most
  // importantly when it goes from hidden (0 width inside a display:none tab) to
  // visible. Without this the pill was mounted/measured while hidden, so it sat
  // at the top-left corner with 0 size: invisible until the first click, and
  // that click glided it from the corner = glitchy. The RO snaps it correctly
  // the instant the tab is shown (also covers font-load + rotation). The pill
  // is position:absolute so it never feeds back into the container's size.
  // The callback is rAF-coalesced so it can't spin a ResizeObserver loop.
  if (window.ResizeObserver) {
    try {
      new ResizeObserver(() => _scheduleSegMove(container, false)).observe(container);
    } catch (e) {}
  }
  _scheduleSegMove(container, false); // snap into place
}
function _scanSegSliders(root) {
  try {
    if (!root || !root.querySelectorAll) return;
    if (root.matches && root.matches(SEG_SELECTORS)) _mountSegSlider(root);
    root.querySelectorAll(SEG_SELECTORS).forEach(_mountSegSlider);
  } catch (e) {}
}
// Body-level observer: coalesced to a SINGLE document scan per frame. The old
// version ran querySelectorAll on every added node of every mutation, so a feed
// re-render (dozens of card nodes) fired dozens of subtree scans per switch —
// an observer storm that, on top of the per-control observers, was killing the
// WKWebView. One body scan per frame (with the _segMounted guard making it a
// near-no-op once everything is mounted) is far cheaper and just as correct.
let _segScanPending = false;
function _scheduleSegScan() {
  if (_segScanPending) return;
  _segScanPending = true;
  requestAnimationFrame(() => { _segScanPending = false; _scanSegSliders(document.body); });
}
function initSegSliders() {
  _scanSegSliders(document.body);
  // Mount controls created by future renders (profile/leaderboard rebuild).
  try {
    new MutationObserver(muts => {
      for (const m of muts) {
        if (m.addedNodes && m.addedNodes.length) { _scheduleSegScan(); return; }
      }
    }).observe(document.body, { childList: true, subtree: true });
  } catch (e) {}
}

// ── Tap ripple ─────────────────────────────────────────────────
// Material-ish ink that radiates from the touch point on press. Delegated
// (one listener) and applied to the composer's interactive surfaces and the
// nav "+" button; the matching CSS gives those selectors overflow:hidden so
// the ink is clipped. Opt-in by selector, so it never touches the rest of
// the app until we extend it.
const RIPPLE_SELECTOR = '.ckw-row, .cp-post-cta, .cp-opt, .cp-idea, .cp-photo-pick, .cp-iconbtn, .bottom-nav-post, .cp-pick-row, .cp-tag-row, .cp-row, ' +
  '.modal-action, .modal-checkin-cta, .card-hero-going-btn, .card-compact-checkin, .card-std-checkin, ' +
  '.photo-submit-btn, .photo-skip-btn, .photo-upload-area, ' +
  '.people-row, .feed-row, .dm-thread-main, .people-follow-btn, .sub-page-back, .dm-back-btn, .dm-new-btn, .dm-send-btn, ' +
  '.card-hero, .card-compact, .card-std, .sf-hero, .sf-compact, .sf-wide';
// Surfaces that also get the glass "sheen" light-sweep on press (big cards + CTAs).
const SHEEN_SELECTOR = '.card-hero, .card-compact, .card-std, .sf-hero, .sf-compact, .sf-wide, .cp-post-cta, .modal-checkin-cta, .ref-tile__cta';
function initRipples() {
  // Only fire on a confirmed TAP — not when the gesture becomes a scroll.
  // (Spawning on pointerdown made cards flash the ripple/sheen the instant a
  // swipe started on them.) Track the down point; if the finger moves past a
  // threshold or the browser cancels (scroll), abort; otherwise spawn on up.
  const MOVE_CANCEL = 10;
  let downEl = null, sx = 0, sy = 0, moved = false;
  const reset = () => { downEl = null; moved = false; };
  document.addEventListener('pointerdown', e => {
    const el = e.target.closest && e.target.closest(RIPPLE_SELECTOR);
    if (!el || el.disabled) { downEl = null; return; }
    // If the press landed on an interactive child INSIDE a big ripple surface
    // (e.g. a like/comment/save button inside a feed card), don't fire the
    // card's full-surface ripple+sheen — that read as the card "glitching" on
    // every button tap. Let the child handle its own action.
    const inner = e.target.closest('button, a, input, select, textarea, label, [role="button"]');
    if (inner && inner !== el && el.contains(inner)) { downEl = null; return; }
    downEl = el; sx = e.clientX; sy = e.clientY; moved = false;
  }, { passive: true });
  document.addEventListener('pointermove', e => {
    if (!downEl) return;
    if (Math.abs(e.clientX - sx) > MOVE_CANCEL || Math.abs(e.clientY - sy) > MOVE_CANCEL) reset();
  }, { passive: true });
  document.addEventListener('pointercancel', reset, { passive: true });
  document.addEventListener('pointerup', e => {
    const el = downEl; const wasMoved = moved; reset();
    if (!el || wasMoved) return;
    const rect = el.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height);
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const made = [];
    // Watery droplet (filled bulge) + expanding wave ring → a water drop.
    for (const cls of ['ripple-ink', 'ripple-wave']) {
      const s = document.createElement('span');
      s.className = cls;
      s.style.width = s.style.height = size + 'px';
      s.style.left = (x - size / 2) + 'px';
      s.style.top  = (y - size / 2) + 'px';
      el.appendChild(s); made.push(s);
    }
    // Glass sheen: a light streak sweeps across the surface (cards/CTAs).
    if (el.matches && el.matches(SHEEN_SELECTOR)) {
      const sheen = document.createElement('span');
      sheen.className = 'glass-sheen';
      el.appendChild(sheen); made.push(sheen);
    }
    setTimeout(() => made.forEach(n => n.remove()), 820);
  }, { passive: true });
}

// ── THEME ──────────────────────────────────────────────
function toggleTheme() {
  const root = document.documentElement;
  const next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.body.classList.add('theme-transitioning');
  root.setAttribute('data-theme', next);
  localStorage.setItem('spotd-theme', next);
  const btn = document.getElementById('themeToggleBtn');
  if (btn) btn.innerHTML = next === 'dark' ? icn('sun',14) : icn('moon',14);
  setTimeout(() => document.body.classList.remove('theme-transitioning'), 400);
}

function _navHideAll(keep) {
  if (typeof closePriceCheck === 'function') closePriceCheck();
  if (typeof ttAbort === 'function') ttAbort(); // the first-use tour only belongs on Discover
  if (keep !== 'dm')     closeDmTab();
  if (keep !== 'social') closeSocialTab();
  if (keep !== 'news')   closeNewsTab();
  if (keep !== 'profile') closeProfile();
  closeSubPage('findPeoplePage');
  closeSubPage('followersPage');
  closeSubPage('feedPage');
  closeSubPage('leaderboardPage');
  closeOverlay('modalOverlay');
  closeOverlay('authOverlay');
  closeSubPage('pubProfilePage');
}

// Sets the active state on the bottom nav. Caches the button NodeList on
// first use so repeated tab switches don't re-scan the DOM (the four bottom
// nav handlers each used to do their own querySelectorAll).
// Includes the desktop top-nav buttons (same handlers) so switching tabs on
// desktop clears the previous button's active state too.
let _navBtnsCache = null;
function _navBtns() {
  if (!_navBtnsCache || !_navBtnsCache.length) {
    _navBtnsCache = [...document.querySelectorAll('.bottom-nav-btn, .desktop-nav-btn')];
  }
  return _navBtnsCache;
}
function _setActiveNavBtn(btn) {
  _navBtns().forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  // Glide the highlight capsule to the tapped tab (mobile bottom nav only;
  // _moveNavPill no-ops for the desktop top-nav buttons it can't contain).
  _moveNavPill(btn);
}

function bottomNavFeed(btn) {
  if(typeof haptic==='function')haptic('light');
  track('tab_change', { tab: 'discover' });
  _setActiveNavBtn(btn);
  _navHideAll();
  if (!state.city) showHome();
  // Scroll feed back to top (desktop two-pane scrolls #listView, not the page)
  window.scrollTo({ top: 0, behavior: 'smooth' });
  const lv = document.getElementById('listView');
  if (lv) lv.scrollTo({ top: 0, behavior: 'smooth' });
}

function bottomNavSocial(btn) {
  if(typeof haptic==='function')haptic('light');
  if (!currentUser) { openAuth('signin', 'social'); return; }
  track('tab_change', { tab: 'share' });
  _setActiveNavBtn(btn);
  _navHideAll('social');
  openSocialTab();
}

function bottomNavNews(btn) {
  if(typeof haptic==='function')haptic('light');
  track('tab_change', { tab: 'blog' });
  _setActiveNavBtn(btn);
  _navHideAll('news');
  openNewsTab();
}

function bottomNavProfile(btn) {
  if(typeof haptic==='function')haptic('light');
  if (!currentUser) { openAuth('signin', 'profile'); return; }
  track('tab_change', { tab: 'profile' });
  _setActiveNavBtn(btn);
  _navHideAll('profile');
  if (currentUser) openProfile();
  else openAuth('signin', 'profile');
}

// ── SOCIAL TAB ─────────────────────────────────────────
function openSocialTab() {
  if (!currentUser) { openAuth('signin', 'social'); return; }
  document.getElementById('socialTab').classList.add('tab-open');
  initSocialPullToRefresh();
  loadSocialFeed();
  // The old "Share your night out" nudge banner is retired (item 6): the
  // "Out tonight" strip's "I'm out" tile is the same call to action.
  document.getElementById('socialNudgeBanner')?.remove();
  checkSocialNotifications();
}

function closeSocialTab() {
  document.getElementById('socialTab').classList.remove('tab-open');
  sfPeopleClose();
  // Release the feed's video decoders when leaving the tab. The feed DOM stays in
  // place (hidden), so without this every <video> you scrolled past keeps its
  // native decode buffer alive in the background — a big chunk of the memory that
  // was tipping the iOS WKWebView over when navigating around the app. Reopening
  // the tab re-renders the feed and reloads visible videos via the observers.
  teardownAllFeedVideos();
}

function openAddSpotForm() {
  if (!currentUser) { openAuth('signin'); return; }
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.onclick = e => { if (e.target === overlay) dismissOverlay(overlay); };
  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-handle"></div>
      <div style="font-weight:800;font-size:17px;margin-bottom:20px;">Add a Spot</div>

      <div class="p-section">
        <div class="p-section-title">Venue Name</div>
        <div class="add-spot-search-wrap">
          <input class="field" id="addSpotName" type="text" placeholder="Search or type a venue name…" autocomplete="off" style="width:100%;box-sizing:border-box" oninput="_addSpotVenueSearch(this.value)">
          <div class="add-spot-results" id="addSpotResults" style="display:none"></div>
        </div>
        <div class="add-spot-linked" id="addSpotLinked" style="display:none"></div>
      </div>

      <div class="p-section">
        <div class="p-section-title">Neighborhood <span style="font-weight:400;color:var(--muted)">(optional)</span></div>
        <input class="field" id="addSpotHood" type="text" placeholder="e.g. Gaslamp, North Park" style="width:100%;box-sizing:border-box">
      </div>

      <div class="p-section">
        <div class="p-section-title">Your Experience</div>
        <textarea class="field" id="addSpotNote" placeholder="What was the vibe? Great drinks, cool music, good food…" style="width:100%;box-sizing:border-box;min-height:80px;resize:none"></textarea>
      </div>

      <div class="p-section">
        <div class="p-section-title">Rating</div>
        <div class="star-picker" id="addSpotStars" data-val="0">${[1,2,3,4,5].map(n => `<button class="sp" onclick="pickAddSpotStar(${n})">★</button>`).join('')}</div>
      </div>

      <div class="p-section">
        <div class="p-section-title">Photo or Video <span style="font-weight:400;color:var(--muted)">(optional)</span></div>
        <div class="add-spot-photo-area" id="addSpotPhotoArea" style="position:relative;border:2px dashed var(--border2);border-radius:12px;padding:24px;text-align:center;cursor:pointer">
          <input type="file" accept="image/*,video/mp4,video/quicktime,video/webm" id="addSpotMediaInput"
            style="position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;z-index:2"
            onchange="handleAddSpotMedia(this)">
          <div style="color:var(--muted);font-size:13px;pointer-events:none">${icn('camera',24)}<br>Tap to add a photo or video</div>
        </div>
        <div id="addSpotPhotoPreview" style="display:none;position:relative;margin-top:8px">
          <img id="addSpotPreviewImg" src="" alt="Preview" style="width:100%;border-radius:10px;max-height:200px;object-fit:cover">
          <button onclick="clearAddSpotMedia()" style="position:absolute;top:6px;right:6px;background:rgba(0,0,0,0.5);color:#fff;border:none;border-radius:50%;width:28px;height:28px;cursor:pointer;font-size:14px">✕</button>
        </div>
        <div id="addSpotVideoPreview" style="display:none;position:relative;margin-top:8px">
          <video id="addSpotPreviewVid" src="" playsinline muted loop style="width:100%;border-radius:10px;max-height:240px;object-fit:cover;background:#000"></video>
          <div class="add-spot-video-duration" id="addSpotVideoDuration" style="position:absolute;bottom:12px;left:10px;background:rgba(0,0,0,0.6);color:#fff;font-size:11px;font-weight:600;padding:2px 8px;border-radius:6px"></div>
          <button onclick="clearAddSpotMedia()" style="position:absolute;top:6px;right:6px;background:rgba(0,0,0,0.5);color:#fff;border:none;border-radius:50%;width:28px;height:28px;cursor:pointer;font-size:14px">✕</button>
          <div class="cover-picker" id="addSpotCoverPicker" style="display:none;margin-top:8px">
            <div style="font-size:11px;font-weight:700;color:var(--muted);margin-bottom:6px">Choose cover frame</div>
            <div class="cover-filmstrip" id="addSpotFilmstrip"></div>
          </div>
        </div>
        <div id="addSpotMediaHint" style="display:none;font-size:11px;color:var(--muted);margin-top:6px;text-align:center"></div>
      </div>

      <progress id="addSpotUploadProgress" max="100" value="0" style="display:none;width:100%;height:6px;border-radius:3px;margin-top:8px;accent-color:var(--coral)"></progress>
      <button class="btn-save-sm" id="addSpotBtn" style="width:100%;padding:14px;margin-top:8px" onclick="submitSpotExperience()">Share with the feed</button>
    </div>`;
  presentOverlay(overlay);
}

// ── Add-a-Spot venue autocomplete ──
window._addSpotVenueId = null;
let _addSpotSearchTimer = null;

function _addSpotVenueSearch(query) {
  const results = document.getElementById('addSpotResults');
  if (!results) return;
  clearTimeout(_addSpotSearchTimer);
  const q = query.trim().toLowerCase();

  // If user edits after selecting, clear the linked venue
  if (window._addSpotVenueId) {
    window._addSpotVenueId = null;
    const linked = document.getElementById('addSpotLinked');
    if (linked) linked.style.display = 'none';
  }

  if (q.length < 2) { results.style.display = 'none'; return; }

  _addSpotSearchTimer = setTimeout(() => {
    const allVenues = [...(state.venues || []), ...(state.events || [])];
    const matches = allVenues.filter(v => v.name && v.name.toLowerCase().includes(q)).slice(0, 6);

    if (!matches.length) { results.style.display = 'none'; return; }

    results.innerHTML = matches.map(v => {
      const rating = v.google_rating ? `<span style="color:var(--muted);font-size:12px"> · ${ICN.star} ${v.google_rating}</span>` : '';
      return `<div class="add-spot-result" onclick="_addSpotSelectVenue('${v.id}')">
        <div class="add-spot-result-name">${esc(v.name)}${rating}</div>
        <div class="add-spot-result-hood">${esc(v.neighborhood || v.city_slug || '')}</div>
      </div>`;
    }).join('') +
    `<div class="add-spot-result add-spot-result--custom" onclick="document.getElementById('addSpotResults').style.display='none'">
      <div class="add-spot-result-name" style="color:var(--muted)">Not listed? Keep typing to add a new spot</div>
    </div>`;
    results.style.display = 'block';
  }, 150);
}

function _addSpotSelectVenue(venueId) {
  const allVenues = [...(state.venues || []), ...(state.events || [])];
  const v = allVenues.find(x => String(x.id) === String(venueId));
  if (!v) return;

  window._addSpotVenueId = v.id;

  // Fill form fields
  const nameInput = document.getElementById('addSpotName');
  const hoodInput = document.getElementById('addSpotHood');
  if (nameInput) nameInput.value = v.name;
  if (hoodInput && v.neighborhood) hoodInput.value = v.neighborhood;

  // Hide results
  document.getElementById('addSpotResults').style.display = 'none';

  // Show linked venue badge
  const linked = document.getElementById('addSpotLinked');
  if (linked) {
    linked.style.display = 'flex';
    linked.innerHTML = `
      <div class="add-spot-linked-info">
        <span class="add-spot-linked-icon">${ICN.pin}</span>
        <span class="add-spot-linked-name">${esc(v.name)}</span>
        ${v.neighborhood ? `<span class="add-spot-linked-hood">${esc(v.neighborhood)}</span>` : ''}
      </div>
      <button class="add-spot-linked-clear" onclick="_addSpotClearVenue()">✕</button>`;
  }
}

function _addSpotClearVenue() {
  window._addSpotVenueId = null;
  const linked = document.getElementById('addSpotLinked');
  if (linked) linked.style.display = 'none';
  const nameInput = document.getElementById('addSpotName');
  if (nameInput) { nameInput.value = ''; nameInput.focus(); }
}

function handleAddSpotMedia(input) {
  const file = input.files?.[0];
  if (!file) return;
  const isVideo = file.type.startsWith('video/');
  const isImage = file.type.startsWith('image/');
  if (!isVideo && !isImage) { showToast('Please choose a photo or video'); return; }

  const area = document.getElementById('addSpotPhotoArea');
  const photoPreview = document.getElementById('addSpotPhotoPreview');
  const videoPreview = document.getElementById('addSpotVideoPreview');
  const hint = document.getElementById('addSpotMediaHint');

  if (isImage) {
    if (file.size > 10 * 1024 * 1024) { showToast('Photo must be under 10 MB'); return; }
    window._pendingAddSpotPhoto = file;
    window._pendingAddSpotVideo = null;
    const reader = new FileReader();
    reader.onload = e => {
      const img = document.getElementById('addSpotPreviewImg');
      if (img) img.src = e.target.result;
      if (photoPreview) photoPreview.style.display = 'block';
      if (videoPreview) videoPreview.style.display = 'none';
      if (area) area.style.display = 'none';
      if (hint) hint.style.display = 'none';
    };
    reader.readAsDataURL(file);
  } else {
    // Video file
    if (file.size > 100 * 1024 * 1024) { showToast('Video must be under 100 MB'); return; }

    // Validate duration client-side before accepting
    const tempUrl = URL.createObjectURL(file);
    const probe = document.createElement('video');
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => {
      const dur = probe.duration;
      URL.revokeObjectURL(tempUrl);
      if (dur > 60) {
        showToast('Video must be 60 seconds or less');
        return;
      }
      window._pendingAddSpotVideo = file;
      window._pendingAddSpotPhoto = null;
      window._pendingCoverDataUrl = null;

      const vid = document.getElementById('addSpotPreviewVid');
      if (vid) {
        vid.src = URL.createObjectURL(file);
        vid.play().catch(() => {});
        // Build filmstrip cover picker once video is ready
        vid.onloadeddata = () => buildCoverPicker(vid);
      }
      const durLabel = document.getElementById('addSpotVideoDuration');
      if (durLabel) durLabel.textContent = dur < 60 ? `0:${Math.round(dur).toString().padStart(2,'0')}` : '1:00';
      if (videoPreview) videoPreview.style.display = 'block';
      if (photoPreview) photoPreview.style.display = 'none';
      if (area) area.style.display = 'none';
      if (hint) { hint.textContent = `${(file.size / 1024 / 1024).toFixed(1)} MB · ${Math.round(dur)}s`; hint.style.display = 'block'; }
    };
    probe.onerror = () => { URL.revokeObjectURL(tempUrl); showToast('Could not read video file'); };
    probe.src = tempUrl;
  }
}

function clearAddSpotMedia() {
  window._pendingAddSpotPhoto = null;
  window._pendingAddSpotVideo = null;
  window._pendingCoverDataUrl = null;
  const photoPreview = document.getElementById('addSpotPhotoPreview');
  const videoPreview = document.getElementById('addSpotVideoPreview');
  const area = document.getElementById('addSpotPhotoArea');
  const hint = document.getElementById('addSpotMediaHint');
  const vid = document.getElementById('addSpotPreviewVid');
  if (vid && vid.src) { vid.pause(); URL.revokeObjectURL(vid.src); vid.removeAttribute('src'); }
  if (photoPreview) photoPreview.style.display = 'none';
  if (videoPreview) videoPreview.style.display = 'none';
  if (hint) hint.style.display = 'none';
  if (area) area.style.display = '';
}

// ── Client-side video compression (FFmpeg.wasm, lazy loaded) ────
let _ffmpegInstance = null;
async function getFFmpeg() {
  if (_ffmpegInstance) return _ffmpegInstance;
  try {
    const { FFmpeg } = await import('https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/+esm');
    const { fetchFile } = await import('https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.1/+esm');
    const ffmpeg = new FFmpeg();
    await ffmpeg.load({
      coreURL: 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm/ffmpeg-core.js',
    });
    _ffmpegInstance = { ffmpeg, fetchFile };
    return _ffmpegInstance;
  } catch(e) {
    console.warn('[FFmpeg] Failed to load:', e);
    return null;
  }
}

/**
 * Compress a video file client-side. Returns the compressed File or the
 * original if compression fails or is unavailable.
 * @param {File} file
 * @param {function(string):void} [onStatus] – status text callback
 */
async function compressVideo(file, onStatus) {
  // Skip if file is already small (under 20MB)
  if (file.size < 20 * 1024 * 1024) return file;

  if (onStatus) onStatus('Loading compressor…');
  const ff = await getFFmpeg();
  if (!ff) return file; // FFmpeg unavailable, use original

  try {
    const { ffmpeg, fetchFile } = ff;
    const inputName = 'input.' + (file.name.split('.').pop() || 'mp4');
    const outputName = 'output.mp4';

    if (onStatus) onStatus('Compressing video…');
    await ffmpeg.writeFile(inputName, await fetchFile(file));

    // Compress: re-encode to H.264 at reasonable bitrate, scale to max 720p
    await ffmpeg.exec([
      '-i', inputName,
      '-vf', 'scale=-2:min(720\\,ih)',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '28',
      '-c:a', 'aac', '-b:a', '128k',
      '-movflags', '+faststart',
      '-y', outputName
    ]);

    const data = await ffmpeg.readFile(outputName);
    const compressed = new File([data.buffer], 'compressed.mp4', { type: 'video/mp4' });

    // Only use compressed if it's actually smaller
    if (compressed.size < file.size) {
      console.log(`[FFmpeg] Compressed ${(file.size/1024/1024).toFixed(1)}MB → ${(compressed.size/1024/1024).toFixed(1)}MB`);
      return compressed;
    }
    return file;
  } catch(e) {
    console.warn('[FFmpeg] Compression failed:', e);
    return file; // Fall back to original
  }
}

// ── Cover frame picker (filmstrip) ──────────────────────
function extractVideoFrames(videoEl, count) {
  return new Promise(resolve => {
    const dur = videoEl.duration;
    if (!dur || !isFinite(dur)) { resolve([]); return; }
    const frames = [];
    const step = dur / (count + 1);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    // Use a small thumbnail size for filmstrip
    canvas.width = 96;
    canvas.height = 72;
    let idx = 0;

    function grabNext() {
      if (idx >= count) { resolve(frames); return; }
      const t = step * (idx + 1);
      videoEl.currentTime = t;
    }

    videoEl.onseeked = () => {
      ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
      frames.push({ time: videoEl.currentTime, dataUrl: canvas.toDataURL('image/jpeg', 0.7) });
      idx++;
      grabNext();
    };
    grabNext();
  });
}

async function buildCoverPicker(videoEl) {
  const picker = document.getElementById('addSpotCoverPicker');
  const strip = document.getElementById('addSpotFilmstrip');
  if (!picker || !strip) return;

  const wasPaused = videoEl.paused;
  videoEl.pause();
  const frames = await extractVideoFrames(videoEl, 8);
  if (!wasPaused) videoEl.play().catch(() => {});
  // Reset to start
  videoEl.currentTime = 0;

  if (frames.length === 0) return;
  strip.innerHTML = '';
  // Default to first frame
  window._pendingCoverDataUrl = frames[0].dataUrl;

  frames.forEach((f, i) => {
    const thumb = document.createElement('img');
    thumb.src = f.dataUrl;
    thumb.className = 'cover-frame' + (i === 0 ? ' cover-frame--active' : '');
    thumb.onclick = () => {
      strip.querySelectorAll('.cover-frame').forEach(t => t.classList.remove('cover-frame--active'));
      thumb.classList.add('cover-frame--active');
      window._pendingCoverDataUrl = f.dataUrl;
      // Scrub video to the selected time
      videoEl.currentTime = f.time;
    };
    strip.appendChild(thumb);
  });
  picker.style.display = 'block';
}

function pickAddSpotStar(n) {
  const picker = document.getElementById('addSpotStars');
  picker.dataset.val = n;
  picker.querySelectorAll('.sp').forEach((b, i) => b.classList.toggle('lit', i < n));
}

async function submitSpotExperience() {
  const name = (document.getElementById('addSpotName')?.value || '').trim();
  const hood = (document.getElementById('addSpotHood')?.value || '').trim();
  const note = (document.getElementById('addSpotNote')?.value || '').trim();
  const rating = parseInt(document.getElementById('addSpotStars')?.dataset.val || '0');
  if (!name) { showToast('Please enter a venue name'); return; }
  if (!note) { showToast('Tell us about your experience'); return; }

  const btn = document.getElementById('addSpotBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Posting…'; }

  try {
    const citySlug = state.city?.slug || 'san-diego';
    const meta = { note, rating: rating || null, manual: true };

    // Upload photo or video if one was selected
    const photoFile = window._pendingAddSpotPhoto;
    const videoFile = window._pendingAddSpotVideo;
    if (photoFile) {
      if (btn) btn.textContent = 'Uploading photo…';
      const uploaded = await uploadCheckinPhoto(photoFile, currentUser.id);
      if (uploaded) {
        meta.photo_url = uploaded.url;
        meta.photo_storage_path = uploaded.storagePath;
      }
    } else if (videoFile) {
      if (btn) btn.textContent = 'Uploading video…';
      const uploaded = await uploadCheckinVideo(videoFile, currentUser.id);
      if (!uploaded || uploaded.error) {
        showToast('Video upload failed: ' + (uploaded?.error || 'unknown error'));
        if (btn) { btn.disabled = false; btn.textContent = 'Share with the feed'; }
        return;
      }
      meta.video_url = uploaded.url;
      meta.video_storage_path = uploaded.storagePath;
      if (window._pendingCoverDataUrl) meta.video_poster = window._pendingCoverDataUrl;
    }

    const linkedVenueId = window._addSpotVenueId || null;

    await db.from('activity_feed').insert({
      user_id: currentUser.id,
      activity_type: 'check_in',
      venue_id: linkedVenueId,
      venue_name: name,
      neighborhood: hood || null,
      meta,
    });

    // If linked to a real venue, also create a check-in and review
    if (linkedVenueId) {
      const today = localDateKey();
      // Add check-in (ignore if duplicate)
      await db.from('check_ins').upsert({
        user_id: currentUser.id,
        venue_id: linkedVenueId,
        city_slug: citySlug,
        date: today,
        note: note || null,
      }, { onConflict: 'user_id, venue_id, date', ignoreDuplicates: true }).catch(() => {});

      // Add review if they gave a rating
      if (rating) {
        await db.from('reviews').insert({
          venue_id: linkedVenueId,
          user_id: currentUser.id,
          rating,
          text: note || null,
          name: currentUser.user_metadata?.full_name || 'Anonymous',
        }).catch(() => {});
      }
    }

    window._addSpotVenueId = null;

    window._pendingAddSpotPhoto = null;
    window._pendingAddSpotVideo = null;
    window._pendingCoverDataUrl = null;
    dismissOverlay(document.querySelector('.overlay.open'));
    _socialLoading = false;
    loadSocialFeed({ force: true });
    showPostSuccess({ title: 'Spot shared!', sub: 'Live on the feed now' });
  } catch(e) {
    console.error('submitSpotExperience error:', e);
    showPostFailure({ sub: 'Your spot details are still here — try again.' });
  }
  if (btn) { btn.disabled = false; btn.textContent = 'Share with the feed'; }
}

function showFeedTooltip() {
  if(typeof haptic==='function')haptic('light');
  const existing = document.getElementById('feedTooltip');
  if (existing) { existing.remove(); return; }
  const tip = document.createElement('div');
  tip.id = 'feedTooltip';
  tip.innerHTML = `
    <div class="feed-tooltip">
      <button class="feed-tooltip-close" onclick="this.closest('#feedTooltip').remove()">&times;</button>
      <div class="feed-tooltip-title">Your City's Feed</div>
      <p class="feed-tooltip-desc">See what's happening in your city over the last 30 days. Posts from people you follow show up first.</p>
      <div class="feed-tooltip-ways">
        <div class="feed-tooltip-way"><span>📍</span> <strong>Check in</strong> at a venue to show where you are</div>
        <div class="feed-tooltip-way"><span>📸</span> <strong>Share a photo</strong> when you check in</div>
        <div class="feed-tooltip-way"><span>⭐</span> <strong>Leave a review</strong> on any venue</div>
        <div class="feed-tooltip-way"><span>❤️</span> <strong>Save a spot</strong> to your favorites</div>
      </div>
      <p class="feed-tooltip-footer">All of these show up in the feed for your city!</p>
    </div>`;
  document.getElementById('socialTab').prepend(tip);
}

let _socialLoading = false;
let _socialItems = [];
let _socialActiveTab = 'following';
let _socialPinnedIds = new Set();
let _socialStories = [];
let _socialFeedLoadedAt = 0;          // unix ms of last successful load
const SOCIAL_FEED_TTL_MS = 60 * 1000; // 60s — short enough to feel fresh, long enough to skip refetch on tab switch

// Skeleton placeholder that reserves the layout space the feed will occupy.
// Reduces the layout shift when real content swaps in. Mirrors the shape
// of three stacked hero/compact cards so the page height feels stable.
function _socialFeedSkeletonHTML() {
  const card = `
    <div class="feed-row" style="flex-direction:column;gap:10px">
      <div class="skel" style="width:100%;aspect-ratio:4/5;border-radius:14px"></div>
      <div style="display:flex;gap:10px;align-items:center;padding:0 4px">
        <div class="skel skel--avatar"></div>
        <div style="flex:1">
          <div class="skel skel--title" style="width:50%"></div>
          <div class="skel skel--text"  style="width:80%"></div>
        </div>
      </div>
    </div>`;
  return `<div class="social-skeleton" aria-hidden="true">${card}${card}</div>`;
}

let _socialFeedCity = null;
let _socialFeedUser = null;   // whose feed is cached: friends-only posts are per viewer
let _socialStale = false;     // last refresh failed; _socialItems is the previous load

// Stale beats blank (2026-12-23): when a refresh fails but the surface already
// holds rows for the same city, the rows stay and one quiet line says so.
function _staleNoteHTML(what, retryCall) {
  return `<div class="stale-note" role="status"><span>Couldn't refresh. ${esc(what)}</span><button type="button" class="home-row-cta" onclick="${retryCall}">Try again</button></div>`;
}

// ════════════════════════════════════════════════════════
// SHARE FEED — "Out tonight" strip + check-in-first + (design overhaul item 6)
// ════════════════════════════════════════════════════════
// Strip data = tonight's USER-ATTRIBUTED check-ins for the city (rows with
// no user_id are demo count-fuel and never shown) + who you follow. No
// invented activity: zero check-ins renders an honest empty line.
let _outTonight = null; // { city, rows, following, failed } — failed = tonight's check-ins didn't load; rows is then the last good read, if any
function _outTonightTiles() {
  const o = _outTonight;
  if (!o || o.city !== (state.city?.slug || 'san-diego')) return [];
  const look = _getVenueLookup();
  const fset = new Set((o.following || []).map(String));
  const me = currentUser?.id;
  const byVenue = new Map();
  (o.rows || []).forEach(r => {
    if (!r.user_id || !r.venue_id) return;
    const v = look.get(String(r.venue_id));
    if (!v || v.event_type) return;
    if (!byVenue.has(v.id)) byVenue.set(v.id, { v, users: new Map() });
    byVenue.get(v.id).users.set(r.user_id, r);
  });
  return [...byVenue.values()].map(({ v, users }) => {
    const all = [...users.values()];
    const friends = all.filter(r => r.user_id !== me && fset.has(String(r.user_id)));
    return { v, n: all.length, friends, meIn: !!me && users.has(me) };
  }).sort((a, b) => (b.friends.length - a.friends.length) || (b.n - a.n) || String(a.v.name).localeCompare(String(b.v.name)));
}
function _outTileLabel(t) {
  const f = t.friends.length;
  if (f) return `${f} friend${f === 1 ? '' : 's'}`;
  if (t.meIn && t.n === 1) return "You're here";
  return `${t.n} here`;
}
function _outTonightStripHTML() {
  const tiles = _outTonightTiles();
  const city = state.city?.name || 'your city';
  let sub;
  const top = tiles[0];
  if (top && top.friends.length) {
    const f = top.friends.length;
    sub = `${f} friend${f === 1 ? '' : 's'} at ${esc(top.v.name)} tonight`;
  } else if (tiles.length) {
    const people = tiles.reduce((s, t) => s + t.n, 0);
    sub = `${people} ${people === 1 ? 'person' : 'people'} checked in at ${tiles.length} spot${tiles.length === 1 ? '' : 's'} tonight`;
  } else {
    sub = '';
  }
  // A failed read is not a quiet night: never claim "No check-ins" for it.
  const o = _outTonight;
  const failed = !!o && o.city === (state.city?.slug || 'san-diego') && !!o.failed;
  if (failed && sub) sub += " · couldn't refresh";
  const emptyTile = failed
    ? `<div class="ot-empty"><b>Couldn't load tonight's check-ins.</b><button type="button" class="home-row-cta" onclick="loadSocialFeed({ force: true })">Try again</button></div>`
    : `<div class="ot-empty"><b>No check-ins in ${esc(city)} yet tonight.</b><span>Out somewhere? Tap + and be the first.</span></div>`;
  const addTile = `
    <button class="stry-tile ot-tile ot-tile--add" onclick="openCheckinStart()" aria-label="Check in where you are">
      <div class="stry-avatar stry-avatar--add">+</div>
      <div class="stry-name">I'm out</div>
    </button>`;
  const venueTiles = tiles.slice(0, 12).map(t => {
    const v = t.v;
    const pic = v.photo_url
      ? `<img src="${esc(optImg(v.photo_url, 160))}" data-raw="${esc(v.photo_url)}" alt="" loading="lazy" decoding="async" onerror="${IMG_FALLBACK}this.remove()">`
      : `<span class="ot-initial">${esc(String(v.name || '?').trim().charAt(0).toUpperCase())}</span>`;
    const aria = `${_outTileLabel(t)} at ${v.name} tonight`;
    return `
    <button class="stry-tile ot-tile${t.friends.length ? ' ot-tile--friends' : ''}" onclick="openModal('${v.id}','venue')" aria-label="${esc(aria)}">
      <div class="stry-avatar ot-ring">${pic}</div>
      <div class="stry-name">${esc(v.name)}</div>
      <div class="ot-count">${esc(_outTileLabel(t))}</div>
    </button>`;
  }).join('');
  const storyTiles = (_socialStories || []).map(s => `
    <button class="stry-tile" onclick="openStoryViewer('${s.user_id}')" aria-label="${esc((s.display_name || 'User') + "'s story")}">
      <div class="stry-avatar stry-ring">
        ${initialsAvatar(s.display_name || 'User', '', s.avatar_emoji, s.avatar_url)}
      </div>
      <div class="stry-name">${esc((s.display_name || 'User').split(' ')[0])}${s.is_official ? officialBadge(s) : ''}</div>
    </button>`).join('');
  return `<section class="ot-wrap" aria-label="Out tonight">
    <div class="ot-head"><span class="ot-title">Out tonight</span>${sub ? `<span class="ot-sub">${sub}</span>` : ''}</div>
    <div class="stry-strip ot-strip">${addTile}${tiles.length ? venueTiles : emptyTile}${storyTiles}</div>
  </section>`;
}

// The + button: start from a check-in ("Where are you?"), since check-ins
// feed the rest of the app. Picking a venue checks you in, then the
// existing post-check-in page opens for a photo / caption / tags. A quiet
// footer link still opens the plain composer.
function _ckwRank() {
  const all = (state.venues || []).filter(v => !v.event_type);
  const hasLoc = state.userLat != null && state.userLng != null;
  if (hasLoc) {
    return { label: 'Nearby', list: all.filter(v => v.lat != null && v.lng != null)
      .map(v => [v, haversine(state.userLat, state.userLng, v.lat, v.lng)])
      .sort((a, b) => a[1] - b[1]).slice(0, 15).map(x => x[0]) };
  }
  const score = v => (state.goingByMe.has(v.id) ? 1e6 : 0) + (hhActive(v) ? 1e4 : 0)
    + (state.goingCounts[v.id] || 0) * 100 + (v.featured ? 50 : 0) + (v.google_rating || 0);
  return { label: 'Suggested', list: all.slice().sort((a, b) => score(b) - score(a)).slice(0, 15) };
}
function _ckwRowHTML(v) {
  const isIn = state.goingByMe.has(v.id);
  const dist = (state.userLat != null && v.lat != null) ? fmtDistance(haversine(state.userLat, state.userLng, v.lat, v.lng)) : '';
  const live = hhActive(v) ? 'Happy hour on' : '';
  const sub = [v.neighborhood, dist, live].filter(Boolean).map(esc).join(' · ');
  const thumb = v.photo_url
    ? `<img src="${esc(optImg(v.photo_url, 120))}" data-raw="${esc(v.photo_url)}" alt="" loading="lazy" decoding="async" onerror="${IMG_FALLBACK}this.remove()">`
    : `<span>${icn('pin', 16)}</span>`;
  return `<button type="button" class="ckw-row${isIn ? ' ckw-row--in' : ''}" data-id="${esc(v.id)}" onclick="_ckwPick(this.dataset.id)">
      <span class="ckw-thumb">${thumb}</span>
      <span class="ckw-text"><span class="ckw-name">${esc(v.name)}</span>${sub ? `<span class="ckw-sub">${sub}</span>` : ''}</span>
      <span class="ckw-act">${isIn ? 'You’re here' : 'Check in'}</span>
    </button>`;
}
function _ckwRenderList(q) {
  const el = document.getElementById('ckwList');
  if (!el) return;
  const ql = String(q || '').toLowerCase().trim();
  if (ql) {
    const hits = (state.venues || []).filter(v => !v.event_type &&
      ((v.name || '').toLowerCase().includes(ql) || (v.neighborhood || '').toLowerCase().includes(ql))).slice(0, 40);
    el.innerHTML = hits.length ? hits.map(_ckwRowHTML).join('')
      : `<div class="cp-pick-empty">No spot called “${esc(q.trim())}” on Spotd yet. You can still <button type="button" class="home-row-cta" onclick="_ckwJustPost()">post about it</button>.</div>`;
    return;
  }
  const { label, list } = _ckwRank();
  const locCta = state.userLat == null
    ? `<button type="button" class="ckw-loc" onclick="_ckwUseLocation(this)">${icn('pin', 14)} Use my location to find where you are</button>` : '';
  el.innerHTML = locCta + (list.length ? `<div class="cp-pick-group">${label}</div>` + list.map(_ckwRowHTML).join('')
    : `<div class="cp-pick-empty">Spots are still loading — search by name above.</div>`);
}
function _ckwUseLocation(btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Locating…'; }
  _getCurrentPosition(pos => {
    state.userLat = pos.coords.latitude; state.userLng = pos.coords.longitude;
    try { localStorage.setItem('spotd-location-granted', 'yes'); localStorage.setItem('spotd-user-location', JSON.stringify({ lat: state.userLat, lng: state.userLng, at: Date.now() })); } catch (e) {}
    const inp = document.getElementById('ckwSearch');
    _ckwRenderList(inp ? inp.value : '');
  }, () => {
    if (btn) { btn.disabled = false; btn.textContent = 'Use my location to find where you are'; }
    showToast('Location access denied — search for the spot instead');
  }, { timeout: 8000 });
}
function _ckwClose(then) {
  const ov = document.querySelector('.ckw-overlay');
  if (ov) dismissOverlay(ov);
  if (then) setTimeout(then, 280);
}
function _ckwPick(id) {
  const v = (state.venues || []).find(x => String(x.id) === String(id));
  if (!v) return;
  if (typeof haptic === 'function') haptic('light');
  track('checkin_start_pick', { venue_id: v.id, already: state.goingByMe.has(v.id) });
  if (state.goingByMe.has(v.id)) { _ckwClose(() => openPhotoCheckinPrompt(v.id, v.name)); return; }
  if (state.todayCheckInCount >= CHECK_IN_DAILY_LIMIT) {
    showToast(`You've hit the ${CHECK_IN_DAILY_LIMIT} check-in limit for today`);
    return;
  }
  // doGoingTonight writes the check-in, then opens the post-check-in page.
  _ckwClose(() => doGoingTonight(v.id, null));
}
function _ckwJustPost() {
  track('checkin_start_just_post');
  _ckwClose(() => openComposer());
}
function openCheckinStart() {
  if (!currentUser) { openAuth('signin', 'checkin'); return; }
  if (typeof haptic === 'function') haptic('light');
  if (!state.city) { openComposer(); return; } // not in a city yet: nothing to check in to
  document.querySelectorAll('.ckw-overlay').forEach(el => el.remove());
  track('checkin_start_open');
  const limitHit = state.todayCheckInCount >= CHECK_IN_DAILY_LIMIT;
  const overlay = document.createElement('div');
  overlay.className = 'overlay ovl-slide ckw-overlay';
  overlay.onclick = e => { if (e.target === overlay) dismissOverlay(overlay); };
  overlay.innerHTML = `
    <div class="sheet sheet--tall cp-pick ckw" role="dialog" aria-modal="true" aria-labelledby="ckwTitle">
      <div class="sheet-handle"></div>
      <div class="cp-pick-head">
        <div class="cp-pick-title" id="ckwTitle">Where are you?</div>
        <div class="ckw-hint">${limitHit ? `You've used today's ${CHECK_IN_DAILY_LIMIT} check-ins — you can still post.` : 'Check in, then add a photo or a caption if you like.'}</div>
        <div class="cp-pick-search">
          <span class="cp-pick-search-icon">${icn('search', 15)}</span>
          <input class="cp-pick-search-input" id="ckwSearch" placeholder="Search spots in ${esc(state.city?.name || 'this city')}…" autocomplete="off">
        </div>
      </div>
      <div id="ckwList" class="cp-pick-list"></div>
      <div class="ckw-foot"><button type="button" class="ckw-just-post" onclick="_ckwJustPost()">Not out? Just post something</button></div>
    </div>`;
  presentOverlay(overlay);
  _ckwRenderList('');
  const inp = overlay.querySelector('#ckwSearch');
  inp?.addEventListener('input', () => _ckwRenderList(inp.value));
}

async function loadSocialFeed(opts = {}) {
  if (_socialLoading) return;

  const container = document.getElementById('socialFeedContent');
  const citySlug = state.city?.slug || 'san-diego';
  // Skip refetch only if the cache is fresh AND for the same city. The city
  // guard stops the previous city's posts from lingering when you switch
  // (e.g. San Diego posts showing under Orange County). { force: true }
  // bypasses the cache after a new post.
  const viewer = currentUser?.id || null;
  const haveRows = () => _socialItems.length > 0 && _socialFeedCity === citySlug && _socialFeedUser === viewer;
  if (!opts.force && haveRows() && !_socialStale && (Date.now() - _socialFeedLoadedAt) < SOCIAL_FEED_TTL_MS) {
    renderSocialTab(_socialActiveTab);
    return;
  }
  // Failed refresh with this viewer's rows for this city still in memory:
  // keep them on screen under a "couldn't refresh" line. False = nothing to
  // keep, so the caller paints the load failure.
  const keepStaleRows = () => {
    if (!haveRows()) return false;
    _socialStale = true;
    renderSocialTab(_socialActiveTab);
    return true;
  };

  _socialLoading = true;
  // Skeleton instead of a centered spinner — reserves layout space so the
  // page height doesn't jump when real cards swap in.
  container.innerHTML = _socialFeedSkeletonHTML();

  try {
    const followingIds = currentUser ? await getFollowing(currentUser.id) : [];
    // null = the follows read FAILED (db.js tri-state, Sofia 2026-11-24):
    // every other getFollowing caller gates on it, this one did not. Passing
    // null into fetchSocialFeed made followSet empty, so a transient failure
    // hid every friends-only post, emptied the Following tab, and painted
    // "Follow people to see their activity" at a user who follows people —
    // then stamped the result into the 60s cache. Paint the same failure
    // state as the items===null path below and do not stamp the cache.
    if (followingIds === null) {
      if (keepStaleRows()) return;
      container.innerHTML = '<div class="social-empty"><div class="social-empty-sub">Failed to load — pull to refresh</div></div>';
      return;
    }
    if (opts.force && typeof _vsResetCheckinsCache === 'function') _vsResetCheckinsCache(); // pull-to-refresh re-reads tonight's check-ins too
    const [items, pinned, stories, outRows] = await Promise.all([
      fetchSocialFeed(citySlug, followingIds, 60),
      fetchPinnedEditorialPosts(citySlug, 3),
      fetchActiveStories(citySlug, 30),
      typeof _vsCityCheckins === 'function' ? _vsCityCheckins(citySlug) : Promise.resolve([]),
    ]);
    const outFailed = outRows === null;
    _outTonight = { city: citySlug, rows: (outFailed ? _vsStaleCheckins(citySlug) : outRows) || [], failed: outFailed, following: followingIds || [] };
    // null = the primary posts read failed (db.js, Sofia 2026-11-07):
    // paint the same failure state the catch path uses instead of letting
    // an empty item list render as "Follow people…" / "Be the first in
    // {city}". _socialFeedLoadedAt is NOT stamped, so the next open
    // retries instead of serving the fake-empty feed from cache.
    if (items === null) {
      if (keepStaleRows()) return;
      container.innerHTML = '<div class="social-empty"><div class="social-empty-sub">Failed to load — pull to refresh</div></div>';
      return;
    }
    _socialStories = stories || [];

    // Hydrate like + comment + saved + tagged-friends state for each item
    if (items.length) {
      const postIds = items.map(i => i.id).filter(Boolean);
      // Photo AND text check-ins can carry friend tags (a tag-only check-in has
      // no photo), so hydrate tags for both.
      const rawPhotoIds = items
        .filter(i => (i.type === 'photo' || i.type === 'text') && i.post_id_raw)
        .map(i => i.post_id_raw);
      const [likesMap, commentCounts, savedSet, tagsByPost] = await Promise.all([
        fetchLikesBulk(postIds),
        fetchCommentCountsBulk(postIds),
        fetchMySavesBulk(postIds),
        rawPhotoIds.length ? fetchTagsForPosts(rawPhotoIds) : Promise.resolve({}),
      ]);
      // Each count read is tri-state too: on a failure (null) keep what this
      // post showed before the refresh instead of resetting it to zero.
      const before = new Map(haveRows() ? _socialItems.map(i => [i.id, i]) : []);
      items.forEach(item => {
        const was = before.get(item.id) || {};
        const likers = likesMap ? (likesMap[item.id] || []) : null;
        item._likeCount = likers ? likers.length : (was._likeCount || 0);
        item._liked = likers ? !!viewer && likers.includes(viewer) : !!was._liked;
        item._commentCount = commentCounts ? (commentCounts[item.id] || 0) : (was._commentCount || 0);
        item._saved = savedSet ? savedSet.has(item.id) : !!was._saved;
        item.tagged_friends = (item.post_id_raw && tagsByPost[item.post_id_raw]) || [];
      });
    }

    _socialItems = items;
    _socialPinnedIds = new Set(pinned.map(p => `photo-${p.id}`));
    _socialFeedLoadedAt = Date.now();
    _socialFeedCity = citySlug;
    _socialFeedUser = viewer;
    _socialStale = false;
    renderSocialTab(_socialActiveTab);
  } catch(e) {
    console.error('loadSocialFeed:', e);
    try { if (keepStaleRows()) return; } catch (_) {}
    container.innerHTML = '<div class="social-empty"><div class="social-empty-sub">Failed to load — pull to refresh</div></div>';
  } finally {
    _socialLoading = false;
  }
}

// ── Pull-to-refresh for the social feed ──────────────────────────────
// Replaces the old header refresh button: pull the feed down past a
// threshold to force a reload. Bound once (idempotent) when the tab opens.
const _PTR_THRESHOLD = 64;   // px of pull needed to trigger a refresh
const _PTR_MAX = 96;         // max travel of the indicator
let _ptrStartY = 0, _ptrPulling = false, _ptrReady = false;

function initSocialPullToRefresh() {
  const scroller = document.getElementById('socialFeedContent');
  const ind = document.getElementById('socialPtr');
  if (!scroller || !ind || scroller._ptrBound) return;
  scroller._ptrBound = true;
  const icon = ind.querySelector('.social-ptr-icon');

  const reset = (animate) => {
    ind.style.transition = animate ? 'transform .3s cubic-bezier(.32,.72,0,1), opacity .3s ease' : 'none';
    ind.style.transform = 'translateY(0) scale(.6)';
    ind.style.opacity = '0';
    ind.classList.remove('social-ptr--ready', 'social-ptr--spin');
    _ptrReady = false;
  };

  scroller.addEventListener('touchstart', (e) => {
    // Only arm a pull when already scrolled to the very top and not mid-load.
    if (scroller.scrollTop > 0 || _socialLoading || ind.classList.contains('social-ptr--spin')) {
      _ptrPulling = false; return;
    }
    _ptrStartY = e.touches[0].clientY;
    _ptrPulling = true;
    ind.style.transition = 'none';
  }, { passive: true });

  scroller.addEventListener('touchmove', (e) => {
    if (!_ptrPulling) return;
    const dy = e.touches[0].clientY - _ptrStartY;
    if (dy <= 0) { reset(false); return; }
    // Rubber-band resistance so the pull feels weighty.
    const dist = Math.min(_PTR_MAX, dy * 0.5);
    const prog = Math.min(1, dist / _PTR_THRESHOLD);
    _ptrReady = dist >= _PTR_THRESHOLD;
    ind.style.transform = `translateY(${dist}px) scale(${0.6 + prog * 0.4})`;
    ind.style.opacity = String(Math.min(1, prog * 1.2));
    if (icon) icon.style.transform = `rotate(${prog * 280}deg)`;
    ind.classList.toggle('social-ptr--ready', _ptrReady);
    // Suppress the native overscroll bounce once we're clearly pulling.
    if (dist > 4) e.preventDefault();
  }, { passive: false });

  const end = () => {
    if (!_ptrPulling) return;
    _ptrPulling = false;
    if (_ptrReady) {
      if (typeof haptic === 'function') haptic('light');
      ind.style.transition = 'transform .3s cubic-bezier(.32,.72,0,1), opacity .2s ease';
      ind.style.transform = `translateY(${_PTR_THRESHOLD}px) scale(1)`;
      ind.style.opacity = '1';
      if (icon) icon.style.transform = '';
      ind.classList.remove('social-ptr--ready');
      ind.classList.add('social-ptr--spin');
      _socialLoading = false;
      Promise.resolve(loadSocialFeed({ force: true })).finally(() => reset(true));
    } else {
      reset(true);
    }
  };
  scroller.addEventListener('touchend', end, { passive: true });
  scroller.addEventListener('touchcancel', end, { passive: true });
}

function switchSocialTab(tab) {
  _socialActiveTab = tab;
  document.getElementById('socialSubFollowing').classList.toggle('active', tab === 'following');
  document.getElementById('socialSubPublic').classList.toggle('active', tab === 'public');
  document.getElementById('socialSubTrending')?.classList.toggle('active', tab === 'trending');
  if (tab === 'trending') { renderTrendingTab(); return; }
  renderSocialTab(tab);
}

async function renderTrendingTab() {
  const container = document.getElementById('socialFeedContent');
  if (!container) return;
  container.innerHTML = _socialFeedSkeletonHTML();
  try {
    const citySlug = state.city?.slug || 'san-diego';
    let trending = await db.rpc('trending_posts', { p_city_slug: citySlug, p_days: 7, p_limit: 30 });
    let rows = (trending && trending.data) || [];
    let trendingLabel = 'Top posts in the last 7 days';
    if (!rows.length) {
      // Nothing qualified this week → fall back to the month so the tab never
      // sits empty for weeks at a time.
      trending = await db.rpc('trending_posts', { p_city_slug: citySlug, p_days: 30, p_limit: 30 });
      rows = (trending && trending.data) || [];
      trendingLabel = 'Most liked this month';
    }
    if (!rows.length && trending && trending.error) {
      // Both RPC windows came back empty AND the last one carried a
      // PostgREST error (db.rpc resolves with { data: null, error } — it
      // does not throw): this is a failed load, not "nothing trending".
      // Throw so the catch below paints "Could not load trending"
      // instead of the fake-empty state (Sofia 2026-11-07).
      throw trending.error;
    }
    if (!rows.length) {
      container.innerHTML = `<div class="social-empty"><div class="social-empty-icon">🔥</div><div class="social-empty-title">Nothing trending yet</div><div class="social-empty-sub">Once posts pick up likes and comments, they'll surface here.</div></div>`;
      _feedEnter(container);
      return;
    }
    // Hydrate full post + profile + venue
    const photoIds = rows.filter(r => r.post_id?.startsWith('photo-')).map(r => r.post_id.slice(6));
    const { data: posts, error: postsError } = await db.from('checkin_photos')
      .select('id, user_id, venue_id, photo_url, media_urls, caption, title, body, post_type, city_slug, created_at, edited')
      .in('id', photoIds);
    // PostgREST reports failures in `error`, it does not throw: reading only
    // `data` turned a failed hydration read into posts=null -> items=[] ->
    // a tab showing only the "Top posts..." divider with no cards, no empty
    // state, and no error. Throw so the catch paints "Could not load
    // trending" (Sofia 2026-12-01, same rule as the RPC gate above).
    if (postsError) throw postsError;
    const userIds  = [...new Set((posts || []).map(p => p.user_id))];
    const venueIds = [...new Set((posts || []).map(p => p.venue_id).filter(Boolean))];
    const [pRes, vRes] = await Promise.all([
      userIds.length ? db.from('profiles').select('id, display_name, avatar_emoji, avatar_url, username, is_official').in('id', userIds) : Promise.resolve({ data: [] }),
      venueIds.length ? db.from('venues').select('id, name, neighborhood').in('id', venueIds) : Promise.resolve({ data: [] }),
    ]);
    if (pRes.error) throw pRes.error; // no authors = every card reads "Someone"
    const pMap = {}; (pRes.data || []).forEach(p => pMap[p.id] = p);
    const vMap = {}; (vRes.data || []).forEach(v => vMap[v.id] = v);
    const byId = {}; (posts || []).forEach(p => byId[`photo-${p.id}`] = p);

    const items = rows.map(r => {
      const p = byId[r.post_id];
      if (!p) return null;
      return {
        id:           r.post_id,
        post_id_raw:  p.id,
        type:         p.post_type === 'editorial' ? 'editorial' : p.post_type === 'text' ? 'text' : 'photo',
        user_id:      p.user_id,
        venue_id:     p.venue_id,
        photo_url:    p.photo_url,
        media_urls:   Array.isArray(p.media_urls) ? p.media_urls : (p.photo_url ? [p.photo_url] : []),
        caption:      p.caption || '',
        title:        p.title,
        body:         p.body,
        edited:       !!p.edited,
        created_at:   p.created_at,
        venue_name:   vMap[p.venue_id]?.name || null,
        neighborhood: vMap[p.venue_id]?.neighborhood || null,
        profile:      pMap[p.user_id] || null,
        _likeCount:   Number(r.likes) || 0,
        _commentCount:Number(r.comments) || 0,
        _trendingScore:Number(r.score) || 0,
      };
    }).filter(Boolean);

    // Hydrate liked + saved + tagged-friends state for the visible set
    const ids = items.map(i => i.id);
    const rawIds = items.map(i => i.post_id_raw).filter(Boolean);
    const [likesMap, savedSet, tagsByPost] = await Promise.all([
      fetchLikesBulk(ids),
      fetchMySavesBulk(ids),
      rawIds.length ? fetchTagsForPosts(rawIds) : Promise.resolve({}),
    ]);
    items.forEach(i => {
      i._liked = currentUser && likesMap ? (likesMap[i.id] || []).includes(currentUser.id) : false;
      i._saved = !!savedSet && savedSet.has(i.id);
      i.tagged_friends = (i.post_id_raw && tagsByPost[i.post_id_raw]) || [];
    });

    let html = `<div class="sf-feed-divider">${trendingLabel}</div>`;
    items.forEach(item => {
      if (item.type === 'editorial') { html += renderSocialItem(item, 'editorial'); return; }
      const hasMedia = item.type === 'photo' || (item.media_urls && item.media_urls.length) || item.photo_url;
      html += renderSocialItem(item, hasMedia ? 'hero' : 'wide');
    });
    container.innerHTML = html;
    _feedEnter(container);
    observeFeedVideos();
  } catch (e) {
    console.error('renderTrendingTab error', e);
    container.innerHTML = '<div class="social-empty"><div class="social-empty-sub">Could not load trending — try refreshing.</div></div>';
  }
}

// Re-trigger the feed's one-shot entrance animation. Toggling the class with a
// forced reflow restarts the CSS animation on the persistent scroll container,
// so each render (tab switch / refresh) fades in as one cohesive motion rather
// than every card replaying its own staggered pop.
function _feedEnter(container) {
  if (!container) return;
  container.classList.remove('sf-feed-enter');
  void container.offsetWidth; // force reflow so the animation restarts
  container.classList.add('sf-feed-enter');
}

function renderSocialTab(tab) {
  const container = document.getElementById('socialFeedContent');

  // "Out tonight" strip always at the very top: venues with real
  // check-ins tonight (friends first), then 24h stories (item 6).
  const storiesHtml = _outTonightStripHTML() + _sfpFeedRowHTML()
    + (_socialStale ? _staleNoteHTML('Showing earlier posts.', 'loadSocialFeed({ force: true })') : '');

  // Pinned editorial posts always sit on top, in both Following and Public.
  const pinned = _socialItems.filter(i => i.type === 'editorial' && _socialPinnedIds.has(i.id));

  const tabFiltered = tab === 'following'
    ? _socialItems.filter(i => i.isFollowing)
    : _socialItems.filter(i => !i.isFollowing);

  // Don't show the pinned post twice if it would also appear in the tab.
  const filtered = tabFiltered.filter(i => !pinned.some(p => p.id === i.id));

  if (tab === 'following' && !filtered.length && !pinned.length) {
    const hasAnyFollowing = _socialItems.some(i => i.isFollowing);
    container.innerHTML = storiesHtml + `
      <div class="social-empty">
        <div class="social-empty-icon">${icn('users',32)}</div>
        <div class="social-empty-title">${hasAnyFollowing ? 'Nothing here yet' : 'Follow people to see their activity'}</div>
        <div class="social-empty-sub">When you follow someone, their check-ins and photos show up here.</div>
        <button class="home-row-cta" style="margin:4px auto 10px" onclick="openFindPeople()">Find people to follow</button>
        <a href="https://apps.apple.com/us/app/spotd/id6760452388" class="social-share-cta" onclick="shareSpotsWithFriend();return false;">
          ${icn('share',18)} Share Spotd with a friend!
        </a>
      </div>`;
    _feedEnter(container);
    return;
  }

  if (!filtered.length && !pinned.length) {
    // City-aware: new markets (e.g. Orange County at launch) have no social
    // history yet, so name the city and nudge the first post rather than
    // showing a flat generic message.
    const cityName = state.city?.name || 'your city';
    container.innerHTML = storiesHtml + `
      <div class="social-empty">
        <div class="social-empty-icon">${icn('camera',32)}</div>
        <div class="social-empty-title">Be the first in ${esc(cityName)}</div>
        <div class="social-empty-sub">No posts here yet. Check in at a spot, share a photo, or leave a review — it'll show up right here for everyone in ${esc(cityName)}.</div>
        <button class="social-share-cta" onclick="openCheckinStart()">Check in somewhere</button>
      </div>`;
    _feedEnter(container);
    return;
  }

  // ── Single-column feed (Instagram-style) ──
  // Stories strip → very top; pinned editorials above the feed; photo/video
  // posts → full-bleed hero cards; everything text-only → full-width "wide"
  // cards. No more 2-up compact grid — every post spans the full width.
  let html = storiesHtml;
  // Pinned editorial(s) at the top
  pinned.forEach(item => { html += renderSocialItem(item, 'editorial'); });

  const renderOne = item => {
    if (item.type === 'editorial') { html += renderSocialItem(item, 'editorial'); return; }
    const hasMedia = item.type === 'photo' || (item.type === 'check_in' && (item.meta?.photo_url || item.meta?.video_url)) || (item.media_urls && item.media_urls.length);
    html += renderSocialItem(item, hasMedia ? 'hero' : 'wide');
  };
  filtered.forEach(renderOne);

  // A thin Following feed (fewer than 5 recent posts) gets topped up with the
  // city's public posts under a divider, so it never looks dead.
  if (tab === 'following') {
    const fortnight = Date.now() - 14 * 86400000;
    const recent = filtered.filter(i => Date.parse(i.created_at || 0) >= fortnight).length;
    if (recent < 5) {
      const extra = _socialItems.filter(i => !i.isFollowing && !pinned.some(p => p.id === i.id) && !filtered.some(f => f.id === i.id)).slice(0, 20);
      if (extra.length) {
        html += `<div class="sf-feed-divider">From around ${esc(state.city?.name || 'the city')}</div>`;
        extra.forEach(renderOne);
      }
    }
  }

  container.innerHTML = html;
  _feedEnter(container);
  observeFeedVideos();
}

function shareSpotsWithFriend() {
  if(typeof haptic==='function')haptic('light');
  const msg = 'Check out Spotd — find the best happy hours, events & nightlife near you!\n\nhttps://apps.apple.com/us/app/spotd/id6760452388';
  if (navigator.share) { navigator.share({ title: 'Spotd', text: msg }).catch(() => {}); }
  else { window.open(`sms:?body=${encodeURIComponent(msg)}`, '_blank'); }
}

// Regex hoisted to module scope — was being recompiled on every editorial
// render inside renderSocialItem. Trivial saving per call but the feed
// renders dozens of items per pass.
const PARAGRAPH_SPLIT = /\n{2,}/;
const NEWLINE_BR      = /\n/g;

// Lazy lookup map for venue + event resolution by id. renderSocialItem
// used to .find() across state.venues + state.events for EVERY feed item
// (O(n × m) — 60 items × ~500 venues = 30k+ scans per render). The map is
// rebuilt only when the venue/event counts change (admin add/remove or
// city switch); property edits on existing rows are picked up because the
// map stores object references.
let _venueLookupMap = null;
let _venueLookupKey = '';
function _getVenueLookup() {
  const key = (state.venues?.length || 0) + '|' + (state.events?.length || 0);
  if (key !== _venueLookupKey || !_venueLookupMap) {
    const m = new Map();
    (state.venues || []).forEach(v => m.set(String(v.id), v));
    (state.events || []).forEach(v => m.set(String(v.id), v));
    _venueLookupMap = m;
    _venueLookupKey = key;
  }
  return _venueLookupMap;
}

// Renders the "with @anna, @ben + 2 more" pill underneath a feed item's
// caption. Each name links to the tagged user's profile.
function _renderTaggedFriendsPill(tagged) {
  if (!Array.isArray(tagged) || !tagged.length) return '';
  const max = 2;
  const shown = tagged.slice(0, max);
  const extra = tagged.length - shown.length;
  const links = shown.map(p => {
    const name = p.display_name || p.username || 'Friend';
    return `<button type="button" class="sf-tagged-name"
      onclick="event.stopPropagation();openPublicProfile('${p.id}')">@${esc(name)}</button>`;
  }).join('');
  const more = extra > 0
    ? `<span class="sf-tagged-more">+ ${extra} more</span>`
    : '';
  return `<div class="sf-tagged-row" aria-label="Tagged friends">
    <span class="sf-tagged-prefix">with</span>${links}${more}
  </div>`;
}

function renderSocialItem(item, variant) {
  const venue = item.venue_id ? _getVenueLookup().get(String(item.venue_id)) : null;
  // No "a spot" fallback — a post with no linked venue (e.g. a plain status)
  // should show its caption as the lead, not a fake venue headline.
  const venueName = venue?.name || item.venue_name || '';
  const hasVenue = !!venueName;
  const neighborhood = venue?.neighborhood || item.neighborhood || '';
  const profile = item.profile || {};
  const displayName = profile.display_name || 'Someone';
  const avatarHtml = initialsAvatar(displayName, '', profile.avatar_emoji, profile.avatar_url);
  const isMe = item.user_id === currentUser?.id;
  const timeAgo = fmtDate(item.created_at);

  const profileClick = !isMe
    ? `onclick="openPublicProfile('${item.user_id}')" style="cursor:pointer"` : '';
  const venueClick = venue
    ? `onclick="openModal('${item.venue_id}','${venue.event_type ? 'event' : 'venue'}')" style="cursor:pointer"` : '';

  const postId = item.id || '';
  const postType = item.type || '';
  const likeCount = item._likeCount || 0;
  const isLiked = item._liked || false;
  const commentCount = item._commentCount || 0;
  if (!window._socialPostMeta) window._socialPostMeta = {};
  window._socialPostMeta[postId] = item.meta || null;

  // ── Action type labels ──
  const actionVerbs = { photo: 'checked in at', check_in: 'checked in at', review: 'reviewed', favorite: 'saved', going_tonight: 'checked in at', tagged_at: 'was tagged at' };
  const actionVerb = actionVerbs[item.type] || 'visited';
  const actionSuffix = item.type === 'going_tonight' ? ' tonight' : '';

  // ── Rating display ──
  const rating = item.meta?.rating || 0;
  const ratingHtml = rating ? `<span class="sf-stars">${'★'.repeat(rating)}${'☆'.repeat(5-rating)}</span>` : '';

  // ── Caption / note ──
  const caption = item.caption || item.meta?.note || item.meta?.text || '';

  // ── Tagged friends pill ("with @anna, @ben + 2 more") ──
  const taggedHtml = _renderTaggedFriendsPill(item.tagged_friends);

  // ── Photo URL ──
  const photoUrl = item.photo_url || item.meta?.photo_url || '';
  const videoUrl = item.meta?.video_url || '';
  const videoPoster = item.meta?.video_poster || '';

  // ── Action buttons (shared) — orange gradient pills ──
  const isSaved = !!item._saved;
  const actionBtns = `
    <div class="sf-actions">
      <button class="sf-action-btn sf-action-like${isLiked ? ' sf-liked' : ''}" id="like-${postId}" aria-label="Like" aria-pressed="${isLiked}" onclick="event.stopPropagation();doToggleLike('${postId}','${postType}',this)">
        ${isLiked ? ICN.heartFill : ICN.heart}<span class="sf-count">${likeCount || ''}</span>
      </button>
      <button class="sf-action-btn sf-action-comment" aria-label="Comments" onclick="event.stopPropagation();openCommentsSheet('${postId}','${postType}')">
        ${ICN.comment}<span class="sf-count">${commentCount || ''}</span>
      </button>
      <button class="sf-action-btn sf-more" aria-label="${isMe ? 'Options' : 'Report'}" onclick="event.stopPropagation();openReportMenu('${postType}','${postId}','${item.user_id}',${isMe})" title="${isMe ? 'Options' : 'Report'}">···</button>
      <button class="sf-action-btn sf-action-save${isSaved ? ' sf-saved' : ''}" data-post-id="${postId}" data-post-type="${postType}" onclick="event.stopPropagation();doToggleSave('${postId}','${postType}',this)" title="${isSaved ? 'Unsave' : 'Save'}" aria-label="Save" aria-pressed="${isSaved}">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="${isSaved ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
      </button>
    </div>`;

  // ═══════════════════════════════════════════
  // EDITORIAL VARIANT — branded long-form post by an official account
  // ═══════════════════════════════════════════
  if (variant === 'editorial') {
    const heroImg = (item.media_urls && item.media_urls[0]) || item.photo_url || '';
    const titleHtml = item.title ? `<h2 class="sf-ed-title">${esc(item.title)}</h2>` : '';
    // Cheap fast-path: most editorial bodies have no double-newlines, so
    // skip split() + map() entirely when not needed. Module-scope regexes
    // (PARAGRAPH_SPLIT / NEWLINE_BR) avoid per-render recompilation.
    const renderParagraphs = (txt) => {
      const escTxt = esc(txt);
      if (!escTxt.includes('\n')) return `<p>${escTxt}</p>`;
      return escTxt.split(PARAGRAPH_SPLIT)
        .map(p => `<p>${p.replace(NEWLINE_BR, '<br>')}</p>`)
        .join('');
    };
    const bodyHtml = item.body
      ? `<div class="sf-ed-body">${renderParagraphs(item.body)}</div>`
      : (caption ? `<div class="sf-ed-body">${renderParagraphs(caption)}</div>` : '');
    return `<article class="sf-editorial" data-post-id="${postId}">
      <div class="sf-ed-pin">📌 Pinned by Spotd</div>
      <header class="sf-ed-header">
        <div class="sf-ed-author" ${profileClick}>
          <div class="sf-ed-avatar">${avatarHtml}</div>
          <div>
            <div class="sf-ed-author-name">${esc(displayName)}${officialBadge(item.profile)}</div>
            <div class="sf-ed-meta">${timeAgo}${item.edited ? ' · edited' : ''}</div>
          </div>
        </div>
      </header>
      ${heroImg ? `<div class="sf-ed-hero" onclick="handleFeedPhotoTap(event,'${postId}','${postType}')">
        <img src="${esc(heroImg)}" alt="" loading="lazy" decoding="async" onerror="this.closest('.sf-ed-hero').remove()">
      </div>` : ''}
      ${titleHtml}
      ${bodyHtml}
      ${venue ? `<button class="sf-ed-venue-chip" ${venueClick}>${ICN.pin || '📍'} ${esc(venueName)}${neighborhood ? ' · ' + esc(neighborhood) : ''}</button>` : ''}
      ${actionBtns}
    </article>`;
  }

  // ═══════════════════════════════════════════
  // HERO VARIANT — full-bleed photo/video card
  // ═══════════════════════════════════════════
  if (variant === 'hero') {
    // Build the info overlay once — it's nested INSIDE sf-hero-media so its
    // absolute `bottom: 0` is the bottom of the photo, not the bottom of the
    // whole card (which would put it behind the action-bar row below).
    const infoOverlay = `<div class="sf-hero-info">
      <div class="sf-hero-user" ${profileClick}>
        <div class="sf-hero-avatar">${avatarHtml}</div>
        <span class="sf-hero-name">${esc(displayName)}${officialBadge(item.profile)}</span>
      </div>
      ${hasVenue ? `<div class="sf-hero-venue" ${venueClick}>${esc(venueName)}</div>` : ''}
      <div class="sf-hero-meta">${neighborhood ? `<span>${esc(neighborhood)}</span><span class="sf-dot"></span>` : ''}<span>${timeAgo}</span></div>
      ${caption ? `<div class="sf-hero-caption">${esc(caption)}</div>` : ''}
      ${taggedHtml}
      ${ratingHtml ? `<div class="sf-hero-rating">${ratingHtml}</div>` : ''}
    </div>`;

    // Multi-photo carousel? When the post has 2+ images, render a swipeable strip.
    const mediaList = Array.isArray(item.media_urls) ? item.media_urls.filter(Boolean) : [];
    const isCarousel = !videoUrl && mediaList.length > 1;

    const mediaInner = videoUrl
      ? `<div class="sf-hero-media" onclick="toggleFeedVideo(this)">
          <video class="social-video" data-src="${esc(videoUrl)}" playsinline muted loop preload="none"
            ${videoPoster ? `poster="${esc(videoPoster)}"` : ''}
            onerror="this.closest('.sf-hero-media').remove()"></video>
          <div class="social-video-play-overlay">${ICN.play || '▶'}</div>
          <div class="social-video-mute-btn" onclick="event.stopPropagation();toggleFeedVideoMute(this)">${ICN.volumeOff || '🔇'}</div>
          <div class="sf-hero-grad"></div>
          ${infoOverlay}
        </div>`
      : isCarousel
      ? `<div class="sf-hero-media sf-carousel" onclick="handleFeedPhotoTap(event,'${postId}','${postType}')">
          <div class="sf-carousel-track">
            ${mediaList.map((url, idx) => `
              <div class="sf-carousel-slide">
                <img src="${esc(url)}" alt="${esc(venueName)} ${idx+1}/${mediaList.length}" loading="lazy" decoding="async">
              </div>`).join('')}
          </div>
          <div class="sf-carousel-dots">
            ${mediaList.map((_,i) => `<span class="sf-carousel-dot${i===0?' on':''}" data-i="${i}"></span>`).join('')}
          </div>
          <div class="sf-hero-grad"></div>
          ${infoOverlay}
        </div>`
      : `<div class="sf-hero-media" onclick="handleFeedPhotoTap(event,'${postId}','${postType}')">
          <img class="sf-hero-img" src="${esc(photoUrl)}" alt="${esc(venueName)}" loading="lazy" decoding="async"
            onerror="this.closest('.sf-hero').style.background='linear-gradient(155deg,#26305A,#161E3A 48%,#0B1122)';this.remove()">
          <div class="sf-hero-grad"></div>
          ${infoOverlay}
        </div>`;

    return `<div class="sf-hero">
      ${mediaInner}
      ${actionBtns}
    </div>`;
  }

  // ═══════════════════════════════════════════
  // COMPACT VARIANT — small card for 2-up grid
  // ═══════════════════════════════════════════
  if (variant === 'compact') {
    return `<div class="sf-compact">
      <div class="sf-compact-header" ${profileClick}>
        <div class="sf-compact-avatar">${avatarHtml}</div>
        <span class="sf-compact-name">${esc(displayName)}${officialBadge(item.profile)}</span>
      </div>
      <div class="sf-compact-body">
        ${hasVenue ? `<div class="sf-compact-venue sf-venue-link" ${venueClick}>${esc(venueName)}</div>` : ''}
        ${ratingHtml ? `<div class="sf-compact-rating">${ratingHtml}</div>` : ''}
        ${caption ? `<div class="sf-compact-caption${hasVenue ? '' : ' sf-compact-caption--lead'}">${esc(caption)}</div>` : ''}
        ${taggedHtml}
        <div class="sf-compact-meta">${esc(neighborhood || timeAgo)}</div>
      </div>
      <div class="sf-compact-actions">
        <button class="sf-action-btn sf-action-like${isLiked ? ' sf-liked' : ''}" id="like-${postId}" aria-label="Like" aria-pressed="${isLiked}" onclick="event.stopPropagation();doToggleLike('${postId}','${postType}',this)">
          ${isLiked ? ICN.heartFill : ICN.heart}<span class="sf-count">${likeCount || ''}</span>
        </button>
        <button class="sf-action-btn sf-action-comment" aria-label="Comments" onclick="event.stopPropagation();openCommentsSheet('${postId}','${postType}')">
          ${ICN.comment}<span class="sf-count">${commentCount || ''}</span>
        </button>
      </div>
    </div>`;
  }

  // ═══════════════════════════════════════════
  // WIDE VARIANT — full-width text card
  // ═══════════════════════════════════════════
  return `<div class="sf-wide" onclick="handleFeedPhotoTap(event,'${postId}','${postType}')">
    <div class="sf-wide-header" ${profileClick}>
      <div class="sf-wide-avatar">${avatarHtml}</div>
      <span class="sf-wide-hname">${esc(displayName)}${officialBadge(item.profile)}</span>
    </div>
    <div class="sf-wide-body">
      ${hasVenue ? `<div class="sf-wide-headline">
        <span class="sf-wide-name" ${profileClick}>${esc(displayName)}</span>
        <span class="sf-wide-verb">${actionVerb}</span>
        <span class="sf-wide-venue sf-venue-link" ${venueClick}>${esc(venueName)}</span>${actionSuffix}
      </div>` : ''}
      ${ratingHtml ? `<div class="sf-wide-rating">${ratingHtml}</div>` : ''}
      ${caption ? `<div class="sf-wide-caption">${hasVenue ? '“' + esc(caption) + '”' : esc(caption)}</div>` : ''}
      ${taggedHtml}
      <div class="sf-wide-meta">${neighborhood ? `${esc(neighborhood)} · ` : ''}${timeAgo}</div>
    </div>
    ${actionBtns}
  </div>`;
}
// ── COMMENTS BOTTOM SHEET ──
// Shared building blocks (used by the comments sheet AND the post-detail sheet).
function _commentRowHTML(c) {
  const p = c.profile || {};
  const name = p.display_name || 'User';
  const av = initialsAvatar(name, '', p.avatar_emoji, p.avatar_url);
  return `<div class="cmt-row">
    <div class="cmt-avatar">${av}</div>
    <div class="cmt-main">
      <div class="cmt-bubble">
        <span class="cmt-author">${esc(name)}${officialBadge(p)}</span>
        <span class="cmt-text">${esc(c.text)}</span>
      </div>
      <span class="cmt-time">${fmtDate(c.created_at)}</span>
    </div>
  </div>`;
}
function _commentsSkeletonHTML() {
  return `<div class="cmts-loading">${[0,1,2].map(() =>
    `<div class="cmt-skel"><div class="cmt-skel-av"></div><div class="cmt-skel-lines"><div class="cmt-skel-line"></div><div class="cmt-skel-line short"></div></div></div>`
  ).join('')}</div>`;
}
function _commentsComposeHTML(postId, postType) {
  if (!currentUser) return `<div class="cmts-signin">Sign in to join the conversation</div>`;
  const me = currentUser.user_metadata?.full_name || 'You';
  const av = initialsAvatar(me, '', null, currentUser.user_metadata?.avatar_url);
  return `<div class="cmts-compose">
    <div class="cmts-compose-av">${av}</div>
    <input class="cmts-input" id="cinput-sheet-${postId}" type="text" placeholder="Add a comment…" maxlength="280"
      onkeydown="if(event.key==='Enter')submitCommentSheet('${postId}','${postType}')">
    <button class="cmts-send" onclick="submitCommentSheet('${postId}','${postType}')" aria-label="Send comment">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
    </button>
  </div>`;
}
async function _loadCommentsInto(postId, postType) {
  const list = document.getElementById('clist-sheet-' + postId);
  if (!list) return;
  const comments = await fetchComments(postId, postType);
  if (!document.getElementById('clist-sheet-' + postId)) return; // sheet closed mid-fetch
  const cc = document.getElementById('ccount-' + postId);
  // null = the read FAILED — never "No comments yet" on a post that has some.
  if (comments === null) {
    if (cc) cc.textContent = '';
    list.innerHTML = `<div class="cmts-empty cmts-error" role="status"><div class="cmts-empty-title">Couldn't load comments</div><button type="button" class="home-row-cta" onclick="_loadCommentsInto('${postId}','${postType}')">Try again</button></div>`;
    return;
  }
  if (cc) cc.textContent = comments.length ? String(comments.length) : '';
  list.innerHTML = comments.length
    ? comments.map(_commentRowHTML).join('')
    : `<div class="cmts-empty"><div class="cmts-empty-emoji">💬</div><div class="cmts-empty-title">No comments yet</div><div class="cmts-empty-sub">Be the first to say something</div></div>`;
}

async function openCommentsSheet(postId, postType) {
  if(typeof haptic==='function')haptic('light');
  const overlay = document.createElement('div');
  overlay.className = 'overlay overlay--comments';
  // The immersive viewer sits at z-index:10000, above the normal .overlay (~700),
  // so a comments sheet opened from inside it would be hidden behind the photo.
  // Bump this overlay above the viewer when it's open so it's visible in place.
  if (document.getElementById('immersiveViewer')?.classList.contains('imv--open')) {
    overlay.classList.add('overlay--above-imv');
  }
  overlay.onclick = e => { if (e.target === overlay) dismissOverlay(overlay); };
  overlay.innerHTML = `
    <div class="sheet sheet--comments" style="max-height:78vh">
      <div class="sheet-handle"></div>
      <div class="cmts-head">
        <span class="cmts-title">Comments</span>
        <span class="cmts-count" id="ccount-${postId}"></span>
      </div>
      <div class="cmts-list" id="clist-sheet-${postId}">${_commentsSkeletonHTML()}</div>
      ${_commentsComposeHTML(postId, postType)}
    </div>`;
  presentOverlay(overlay);
  _loadCommentsInto(postId, postType);
}

async function submitCommentSheet(postId, postType) {
  const input = document.getElementById('cinput-sheet-' + postId);
  if (!input || !currentUser) return;
  const text = input.value.trim();
  if (!text) return;
  if(typeof haptic==='function')haptic('medium');
  input.value = '';
  const result = await addComment(postId, postType, currentUser.id, text);
  if (result) {
    const list = document.getElementById('clist-sheet-' + postId);
    // Drop the empty-state placeholder if it's showing. A failed load isn't
    // empty: re-read, so the new comment appears among the ones already there.
    const loadFailed = !!list?.querySelector('.cmts-error');
    if (loadFailed) _loadCommentsInto(postId, postType);
    list?.querySelector('.cmts-empty:not(.cmts-error)')?.remove();
    const me = currentUser.user_metadata?.full_name || 'You';
    if (!loadFailed) list?.insertAdjacentHTML('beforeend', _commentRowHTML({
      text, created_at: new Date().toISOString(),
      profile: { display_name: me, avatar_url: currentUser.user_metadata?.avatar_url },
    }));
    if (list) list.scrollTop = list.scrollHeight; // keep newest in view
    // Bump the count chip in the sheet header (a re-read sets it itself)
    const cc = document.getElementById('ccount-' + postId);
    if (cc && !loadFailed) cc.textContent = String((parseInt(cc.textContent || '0', 10) || 0) + 1);
    // Update comment count on the card buttons in the feed
    const btn = document.querySelectorAll(`[onclick*="openCommentsSheet('${postId}"]`);
    btn.forEach(b => {
      const countEl = b.querySelector('span');
      const c = parseInt(countEl?.textContent || '0', 10) || 0;
      if (countEl) countEl.textContent = c + 1;
      else b.innerHTML += `<span>1</span>`;
    });
  }
}

// ── Feed video controls ──────────────────────────────────
// Feed videos are TAP-TO-PLAY — they NEVER autoplay. The <video> elements render
// with preload="none" and no src (just the poster), so scrolling the feed decodes
// nothing. Only one video ever holds a decoder at a time: tapping one releases any
// other, and a playing video is released the moment it scrolls out of view. This
// is deliberate — inline autoplay of arbitrary user videos is a memory risk on iOS
// WKWebView. (The previous autoplay/preload observers targeted a `.social-video-wrap`
// class that the Jun-13 feed redesign renamed to `.sf-hero-media`, so they silently
// observed nothing — videos already weren't autoplaying; this just makes it correct
// and adds proper cleanup.)
let _activeFeedVideo = null;

// Pause a feed video and free its decoder. On WebKit, pause()+clear src+load() is
// what actually releases the native media resource (detaching/hiding does not).
// data-src is kept so a later tap can reload the same video.
function _pauseReleaseVideo(vid) {
  if (!vid) return;
  try { vid.pause(); vid.removeAttribute('src'); vid.load(); } catch (e) {}
  const wrap = vid.closest && vid.closest('.sf-hero-media');
  const ov = wrap && wrap.querySelector('.social-video-play-overlay');
  if (ov) ov.style.opacity = '1';
  if (_activeFeedVideo === vid) _activeFeedVideo = null;
}

function toggleFeedVideo(wrap) {
  const vid = wrap.querySelector('video');
  const overlay = wrap.querySelector('.social-video-play-overlay');
  if (!vid) return;
  if (vid.paused) {
    // One decoder at a time: stop whatever was playing first.
    if (_activeFeedVideo && _activeFeedVideo !== vid) _pauseReleaseVideo(_activeFeedVideo);
    if (!vid.getAttribute('src') && vid.dataset.src) vid.src = vid.dataset.src;
    vid.play().catch(() => {});
    _activeFeedVideo = vid;
    if (overlay) overlay.style.opacity = '0';
  } else {
    vid.pause();
    if (overlay) overlay.style.opacity = '1';
  }
}

function toggleFeedVideoMute(btn) {
  const vid = btn.closest('.sf-hero-media')?.querySelector('video');
  if (!vid) return;
  vid.muted = !vid.muted;
  btn.innerHTML = vid.muted ? (ICN.volumeOff || '🔇') : (ICN.volumeOn || '🔊');
}

// Cleanup observer: when a wrap holding a PLAYING video scrolls out of view, pause
// and release it so a tapped video can't keep decoding off-screen. It never plays
// on the way in — that's the tap's job.
const _feedVideoObserver = new IntersectionObserver((entries) => {
  entries.forEach(entry => {
    if (entry.isIntersecting) return;
    const vid = entry.target.querySelector('video');
    if (vid && !vid.paused) _pauseReleaseVideo(vid);
  });
}, { threshold: 0.01 });

// Registry of the wraps the cleanup observer is watching, so that after an
// innerHTML rebuild (which detaches the old wraps) we can still reach them to
// release any loaded <video> decoder — a detached node is unreachable via
// querySelector, but it's still in this array until we clear it.
let _observedVideoWraps = [];

function _releaseVideo(wrap) {
  const v = wrap && wrap.querySelector && wrap.querySelector('video');
  if (!v) return;
  try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) {}
  if (_activeFeedVideo === v) _activeFeedVideo = null;
}

// Release every tracked wrap that has fallen out of the live document.
function _teardownOrphanFeedVideos() {
  _observedVideoWraps.forEach(wrap => { if (!wrap.isConnected) _releaseVideo(wrap); });
}

// Tear down ALL tracked feed videos (used when leaving the Share tab — the hidden
// feed keeps its <video> decoders alive otherwise, and reopening just re-renders).
function teardownAllFeedVideos() {
  try {
    _feedVideoObserver.disconnect();
    _observedVideoWraps.forEach(_releaseVideo);
    _observedVideoWraps = [];
    _activeFeedVideo = null;
  } catch (e) {}
}

function observeFeedVideos() {
  // Release any previously-tracked video wrap that left the document (innerHTML
  // rebuilds orphan them — and a detached node is unreachable via querySelector,
  // hence the _observedVideoWraps registry), then re-track the live ones. On
  // WebKit a detached <video> keeps its decode pipeline + buffered media in native
  // memory until GC, so we explicitly pause+clear-src+load() to free it now.
  _teardownOrphanFeedVideos();
  _feedVideoObserver.disconnect();
  _observedVideoWraps = [];
  document.querySelectorAll('.sf-hero-media').forEach(wrap => {
    if (!wrap.querySelector('video')) return; // only video posts need tracking
    _feedVideoObserver.observe(wrap);
    _observedVideoWraps.push(wrap);
  });
  // Multi-photo carousel: light up the active dot on scroll. CSS scroll-snap
  // does the actual paging; this just keeps the indicator in sync.
  document.querySelectorAll('.sf-carousel').forEach(carousel => {
    if (carousel.dataset.wired) return;
    carousel.dataset.wired = '1';
    const track = carousel.querySelector('.sf-carousel-track');
    const dots  = carousel.querySelectorAll('.sf-carousel-dot');
    if (!track || !dots.length) return;
    const onScroll = () => {
      const i = Math.round(track.scrollLeft / track.clientWidth);
      dots.forEach((d, j) => d.classList.toggle('on', j === i));
    };
    track.addEventListener('scroll', onScroll, { passive: true });
  });
}

// Light up the active dot as the modal hero photo carousel scrolls. Wired
// inline via onscroll on .modal-hero-track (the modal is re-rendered each open,
// so an inline handler is simpler than a post-render wiring pass).
function _syncModalDots(track) {
  const wrap = track.closest('.modal-hero-carousel');
  if (!wrap) return;
  const dots = wrap.querySelectorAll('.modal-hero-dot');
  if (!dots.length) return;
  const i = Math.round(track.scrollLeft / track.clientWidth);
  dots.forEach((d, j) => d.classList.toggle('on', j === i));
}

const _likeInFlight = new Set();
// Feed likes (Item 7, 2026-12-10): OPTIMISTIC. The heart fills, pops and
// the count ticks in the same tap; the write runs behind it and the UI only
// rolls back (visibly, with a toast) if it fails. Taps during a write are
// never dead: the latest intent wins and the loop below reconciles to it.
// Updates are in place (icon + count text only) so nothing shifts.
const _likeWant = new Map();
// Press squash for the feed action icons (Item 7): a pointer class, because
// touch doesn't reliably set :active (WKWebView / emulators). One delegated,
// passive listener set; transform-only in CSS.
(function _initFeedPress() {
  let cur = null;
  const off = () => { if (cur) { cur.classList.remove('is-pressed'); cur = null; } };
  document.addEventListener('pointerdown', e => {
    const b = e.target.closest && e.target.closest('.sf-actions .sf-action-btn');
    if (!b) return;
    off(); cur = b; b.classList.add('is-pressed');
  }, { passive: true, capture: true });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(t => document.addEventListener(t, off, { passive: true, capture: true }));
})();
function _likeTargets(postId, btn) {
  const t = [...document.querySelectorAll(`[id="like-${postId}"], [data-post-like-for="${postId}"]`)];
  if (btn && !t.includes(btn)) t.push(btn);
  return t;
}
function _isLikedUI(btn) { return !!btn && (btn.classList.contains('sf-liked') || (btn.classList.contains('imv-rail-btn') && btn.classList.contains('on'))); }
function _restartClass(el, cls) { if (!el) return; el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }
function _setLikeUI(postId, liked, popBtn) {
  _likeTargets(postId, popBtn).forEach(b => {
    const isImv = b.classList.contains('imv-rail-btn');
    if (_isLikedUI(b) === liked) return;
    const countEl = b.querySelector('span');
    const n = Math.max(0, (parseInt(countEl?.textContent || '0', 10) || 0) + (liked ? 1 : -1));
    if (isImv) {
      b.classList.toggle('on', liked);
      const first = b.firstChild;
      if (first && first.nodeType === 3) first.textContent = liked ? '❤️' : '🤍';
    } else {
      b.classList.toggle('sf-liked', liked);
      b.classList.remove('liked');
      b.setAttribute('aria-pressed', String(liked));
      const svg = b.querySelector('svg');
      if (svg) svg.outerHTML = liked ? ICN.heartFill : ICN.heart;
    }
    if (countEl) { countEl.textContent = n ? String(n) : ''; if (b === popBtn) _restartClass(countEl, 'sf-count--tick'); }
    if (b === popBtn) {
      b.classList.remove('heart-bounce');
      if (liked) _restartClass(b, 'heart-bounce');
    }
  });
}
async function doToggleLike(postId, postType, btn) {
  if (!currentUser) { openAuth('signin', 'social'); return; }
  const key = String(postId);
  const cur = _likeWant.has(key) ? _likeWant.get(key) : _isLikedUI(btn || document.getElementById('like-' + postId));
  const want = !cur;
  _likeWant.set(key, want);
  if (typeof haptic === 'function') haptic('light');
  _setLikeUI(postId, want, btn);
  // A write is already running: it reconciles to the latest intent.
  if (_likeInFlight.has(key)) return;
  _likeInFlight.add(key);
  let server = cur;
  try {
    for (let i = 0; i < 3 && _likeWant.get(key) !== server; i++) {
      const result = await toggleLike(postId, postType, currentUser.id);
      // A rejected or thrown write: roll back to the last confirmed state.
      // Never surface the raw PostgREST message.
      if (!result || result.error) { _setLikeUI(postId, server, null); showToast('Could not like — try again'); return; }
      server = !!result.liked;
    }
    if (_likeWant.get(key) !== server) _setLikeUI(postId, server, null);
  } finally { _likeWant.delete(key); _likeInFlight.delete(key); }
}

// Single tap on a feed photo opens the immersive viewer; double tap likes
// the post (Instagram-style, additive only — never unlikes accidentally).
// Detection: a tap within 280ms of the previous one on the same element
// counts as a double. The single-tap action is deferred 280ms so the
// double-tap path can preempt it.
function handleFeedPhotoTap(ev, postId, postType) {
  ev.stopPropagation();
  const el = ev.currentTarget;
  const now = Date.now();
  const last = +(el.dataset.lastTap || 0);

  // Double-tap → like (Instagram). Photos are already shown full-size in the
  // feed, so a single tap does nothing — there's no tap-to-enlarge anymore.
  if (now - last < 280) {
    el.dataset.lastTap = '0';
    _feedPhotoDoubleTapLike(postId, postType, el);
    return;
  }
  el.dataset.lastTap = String(now);
}

async function _feedPhotoDoubleTapLike(postId, postType, mediaEl) {
  if (!currentUser) { openAuth('signin', 'social'); return; }
  if (typeof haptic === 'function') haptic('success');

  // Burst a big heart over the photo (always plays, even if already liked)
  const heart = document.createElement('div');
  heart.className = 'sf-heart-pop';
  heart.setAttribute('aria-hidden', 'true');
  mediaEl.appendChild(heart);
  setTimeout(() => heart.remove(), 820);

  // Only ADD a like, never toggle off — matches Instagram and avoids the
  // "tapped too fast, lost my like" frustration.
  const likeBtn = document.getElementById('like-' + postId);
  if (likeBtn && !likeBtn.classList.contains('sf-liked')) {
    doToggleLike(postId, postType, likeBtn);
  }
}

function switchSavedSubtab(which, btn) {
  document.querySelectorAll('.pf-saved-subtab').forEach(b => b.classList.remove('on'));
  if (btn) btn.classList.add('on');
  const spots = document.getElementById('my-saved-spots');
  const posts = document.getElementById('my-saved-posts');
  if (!spots || !posts) return;
  if (which === 'posts') {
    spots.style.display = 'none';
    posts.style.display = 'block';
    renderSavedPosts();
  } else {
    spots.style.display = 'block';
    posts.style.display = 'none';
  }
}

async function renderSavedPosts() {
  const wrap = document.getElementById('my-saved-posts');
  if (!wrap) return;
  if (!currentUser) { wrap.innerHTML = '<div class="pf-empty">Sign in to see your saved posts</div>'; return; }
  wrap.innerHTML = _tileSkeletonHTML(6);
  try {
    const items = await fetchMySavedPosts(60);
    if (!wrap.isConnected) return;
    // null = the read FAILED — never show "No saved posts yet" for it.
    if (items === null) { wrap.innerHTML = _pfErrorHTML('saved posts', 'renderSavedPosts()'); return; }
    if (!items.length) {
      wrap.innerHTML = '<div class="pf-empty"><div class="pf-empty-icon">🔖</div>No saved posts yet — tap the bookmark icon on any post</div>';
      return;
    }
    // Hydrate likes + comments + saved (always saved here; we know that)
    const postIds = items.map(i => i.id);
    const [likesMap, commentCounts] = await Promise.all([
      fetchLikesBulk(postIds),
      fetchCommentCountsBulk(postIds),
    ]);
    items.forEach(item => {
      const likers = (likesMap || {})[item.id] || [];
      item._likeCount = likers.length;
      item._liked = likers.includes(currentUser.id);
      item._commentCount = (commentCounts || {})[item.id] || 0;
      item._saved = true;
    });
    let html = '';
    items.forEach(item => {
      if (item.type === 'editorial') html += renderSocialItem(item, 'editorial');
      else if (item.media_urls?.length || item.photo_url) html += renderSocialItem(item, 'hero');
      else html += renderSocialItem(item, 'wide');
    });
    wrap.innerHTML = html;
    observeFeedVideos();
  } catch (e) {
    wrap.innerHTML = _pfErrorHTML('saved posts', 'renderSavedPosts()');
  }
}

const _postSaveInFlight = new Set();
const _saveWant = new Map();
function _isSavedUI(b) { return !!b && (b.classList.contains('sf-saved') || (b.hasAttribute('data-post-save-for') && b.classList.contains('on'))); }
function _setSaveUI(postId, saved) {
  document.querySelectorAll(`.sf-action-save[data-post-id="${postId}"]`).forEach(b => {
    b.classList.toggle('sf-saved', saved);
    b.title = saved ? 'Unsave' : 'Save';
    b.setAttribute('aria-pressed', saved ? 'true' : 'false');
    const svg = b.querySelector('svg');
    if (svg) svg.setAttribute('fill', saved ? 'currentColor' : 'none');
  });
  document.querySelectorAll(`[data-post-save-for="${postId}"]`).forEach(b => {
    b.classList.toggle('on', saved);
    const svg = b.querySelector('svg');
    if (svg) svg.setAttribute('fill', saved ? 'currentColor' : 'none');
  });
}
// Optimistic like doToggleLike (Item 7): fills in the same tap, confirms
// behind it, rolls back with a toast only if the write fails.
async function doToggleSave(postId, postType, btn) {
  if (!currentUser) { openAuth('signin', 'social'); return; }
  const key = String(postId);
  const cur = _saveWant.has(key) ? _saveWant.get(key) : _isSavedUI(btn || document.querySelector(`.sf-action-save[data-post-id="${postId}"]`));
  const want = !cur;
  _saveWant.set(key, want);
  if (typeof haptic === 'function') haptic('light');
  _setSaveUI(postId, want);
  if (_postSaveInFlight.has(key)) return;
  _postSaveInFlight.add(key);
  let server = cur;
  try {
    for (let i = 0; i < 3 && _saveWant.get(key) !== server; i++) {
      const result = await toggleSavePost(postId, postType);
      if (!result || result.error) { _setSaveUI(postId, server); showToast('Could not save — try again'); return; }
      server = !!result.saved;
    }
    if (_saveWant.get(key) !== server) _setSaveUI(postId, server);
    showToast(server ? 'Saved' : 'Removed');
  } finally { _saveWant.delete(key); _postSaveInFlight.delete(key); }
}

async function doSignOut() { await authSignOut(); showToast('Signed out'); }

// ── MARKETING HOME (design overhaul item 8) ───────────────────────────────
// The signed-out landing at "/" (#homePage) is the marketing homepage. All
// numbers and deals on it come from live data — nothing is hardcoded or
// invented: venue counts are exact PostgREST counts of active venues, the
// "on now" figure and the deal cards are real venues ranked with the same
// hhActive / hhNextStartToday / cardDealText rules the app uses. If a load
// fails the numbers stay blank and the deals area says so honestly.
let _mhCounts = null;          // { slug: activeVenueCount }
let _mhCity = null;            // slug shown in the "Tonight" section
let _mhLoaded = false;
const _mhCache = {};           // slug -> { live, soon, deals:[...] }

function _mhVisible() {
  const hp = document.getElementById('homePage');
  return !!hp && hp.style.display !== 'none' && !state.city;
}
function mhPickCity() {
  track('home_cta', { cta: 'find_spots' });
  const g = document.getElementById('cityGrid');
  if (g) g.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function mhEnterSelected() {
  const c = CITIES.find(x => x.slug === _mhCity && x.active);
  if (!c) return;
  track('home_cta', { cta: 'see_all', city_slug: c.slug });
  enterCity(c.slug, c.name, c.state_code);
}
function mhOpenDeal(slug, id) {
  const c = CITIES.find(x => x.slug === slug && x.active);
  if (!c) return;
  track('home_cta', { cta: 'deal_card', city_slug: slug });
  enterCity(c.slug, c.name, c.state_code).then(() => openModal(id, 'venue'));
}
function _mhFmt(n) { return Number(n).toLocaleString('en-US'); }
function _mhClock(min) {
  let h = Math.floor(min / 60) % 24; const m = min % 60;
  const ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12;
  return h + (m ? ':' + String(m).padStart(2, '0') : '') + ap;
}

async function _mhLoadCounts() {
  if (_mhCounts) return _mhCounts;
  const live = CITIES.filter(c => c.active);
  const res = await Promise.all(live.map(c =>
    db.from('venues').select('id', { count: 'exact', head: true })
      .eq('active', true).eq('city_slug', c.slug)
      .then(r => (r.error || typeof r.count !== 'number') ? null : r.count, () => null)
  ));
  if (res.some(n => n === null)) return null; // partial = don't claim a total
  _mhCounts = {};
  live.forEach((c, i) => { _mhCounts[c.slug] = res[i]; });
  return _mhCounts;
}

async function _mhLoadCity(slug) {
  if (_mhCache[slug]) return _mhCache[slug];
  const { data, error } = await db.from('venues')
    .select('id,city_slug,name,neighborhood,hours,days,deals,photo_url')
    .eq('city_slug', slug).eq('active', true)
    .order('featured', { ascending: false })
    .order('google_rating', { ascending: false, nullsFirst: false })
    .range(0, 1999); // every active venue in the city, so "on now" is exact
  if (error || !Array.isArray(data)) return null;
  _hhTzSlug = slug;
  let rows;
  try {
    rows = data.map(v => {
      const left = hhActive(v);
      const next = left == null ? hhNextStartToday(v) : null;
      return { v, deal: cardDealText(v), left, next };
    }).filter(r => r.deal);
  } finally { _hhTzSlug = null; }
  const live = rows.filter(r => r.left != null);
  const soon = rows.filter(r => r.left == null && r.next != null);
  live.sort((a, b) => b.left - a.left);         // most time left first
  soon.sort((a, b) => a.next - b.next);         // starting soonest first
  const picks = live.concat(soon).filter(r => r.v.photo_url).slice(0, 4);
  const out = { live: live.length, soon: soon.length, deals: picks };
  _mhCache[slug] = out;
  return out;
}

function _mhChipsHTML() {
  return CITIES.filter(c => c.active).map(c =>
    `<button class="mh-chip${c.slug === _mhCity ? ' on' : ''}" role="tab" aria-selected="${c.slug === _mhCity}" onclick="mhSelectCity('${c.slug}')">${esc(c.name)}</button>`
  ).join('');
}

function _mhDealCardHTML(r) {
  const v = r.v;
  const status = r.left != null
    ? `<span class="st-chip st-chip--live">Live now</span>`
    : `<span class="st-chip st-chip--soon">Starts ${_mhClock(r.next)}</span>`;
  const img = v.photo_url
    ? `<img class="mh-deal-img" src="${esc(optImg(v.photo_url, 320))}" data-raw="${esc(v.photo_url)}" alt="" loading="lazy" decoding="async" onerror="if(this.dataset.raw&&this.src!==this.dataset.raw){this.src=this.dataset.raw}else{this.style.visibility='hidden'}">`
    : '';
  return `<button class="mh-deal" onclick="mhOpenDeal('${esc(v.city_slug)}','${esc(v.id)}')" aria-label="${esc(v.name)} · ${esc(r.deal)}">
    <div class="mh-deal-ph">${img}</div>
    <div class="mh-deal-body">
      ${status}
      <div class="mh-deal-text">${esc(r.deal)}</div>
      <div class="mh-deal-venue">${esc(v.name)}${v.neighborhood ? ' · ' + esc(v.neighborhood) : ''}</div>
    </div>
  </button>`;
}

async function mhSelectCity(slug) {
  const city = CITIES.find(c => c.slug === slug && c.active);
  if (!city) return;
  _mhCity = slug;
  const chips = document.getElementById('mhCityChips');
  if (chips) chips.innerHTML = _mhChipsHTML();
  const box = document.getElementById('mhDeals');
  const head = document.getElementById('mhTonightHeading');
  const all = document.getElementById('mhSeeAll');
  if (!box) return;
  box.innerHTML = `<div class="mh-deals-loading">Loading ${esc(city.name)}…</div>`;
  const d = await _mhLoadCity(slug).catch(() => null);
  if (_mhCity !== slug) return; // user switched city mid-load
  const n = _mhCounts && _mhCounts[slug];
  if (all) {
    all.style.display = '';
    all.textContent = n ? `See all ${_mhFmt(n)} spots in ${city.name} →` : `Open ${city.name} in Spotd →`;
  }
  if (!d) {
    if (head) head.textContent = `Tonight in ${city.name}`;
    box.innerHTML = `<div class="mh-deals-empty">We couldn't load ${esc(city.name)}'s deals just now. Open the app to see them.</div>`;
    return;
  }
  if (!d.deals.length) {
    if (head) head.textContent = `Tonight in ${city.name}`;
    box.innerHTML = `<div class="mh-deals-empty">Today's happy hours in ${esc(city.name)} are over. Open Spotd to see tonight's events and tomorrow's deals.</div>`;
  } else {
    if (head) head.textContent = d.live ? `On right now in ${city.name}` : `Starting soon in ${city.name}`;
    box.innerHTML = d.deals.map(_mhDealCardHTML).join('');
  }
  // Hero "on now" figure follows the selected city — an exact count over
  // every active venue there, using the same rules as the app's Live now.
  const liveEl = document.getElementById('mhProofLive');
  const liveLbl = document.getElementById('mhProofLiveLbl');
  if (liveEl && liveLbl) {
    if (d.live) { liveEl.textContent = _mhFmt(d.live); liveLbl.textContent = `happy hours on now in ${city.name}`; }
    else if (d.soon) { liveEl.textContent = _mhFmt(d.soon); liveLbl.textContent = `happy hours later today in ${city.name}`; }
    else { liveEl.textContent = 'Tonight'; liveLbl.textContent = `events and deals in ${city.name}`; }
    document.getElementById('mhProof')?.classList.add('mh-proof--ready');
  }
}

async function initMarketingHome() {
  if (_mhLoaded || !_mhVisible() || typeof db === 'undefined') return;
  // A stored session means auth is still restoring and the app will enter a
  // city in a moment — don't spend requests on a page they won't see.
  if (!currentUser) {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) return;
    }
  }
  _mhLoaded = true;
  const stored = localStorage.getItem('spotd-last-city');
  _mhCity = (CITIES.find(c => c.slug === stored && c.active) || CITIES.find(c => c.active)).slug;
  const cities = CITIES.filter(c => c.active).length;
  const pc = document.getElementById('mhProofCities');
  if (pc) pc.textContent = String(cities);
  const counts = await _mhLoadCounts().catch(() => null);
  if (counts) {
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const pv = document.getElementById('mhProofVenues');
    if (pv) pv.textContent = _mhFmt(total);
    const sv = document.getElementById('mhStatVenues');
    const sl = document.getElementById('mhStatVenuesLbl');
    if (sv && sl) { sv.textContent = _mhFmt(total); sl.textContent = 'Venues listed'; }
    renderCityGrid();
  } else {
    // No count → no number. Drop the venues figure rather than guess.
    document.getElementById('mhProofVenues')?.parentElement?.remove();
  }
  mhSelectCity(_mhCity);
}

// ── HOME ───────────────────────────────────────────────
function renderCityGrid() {
  const grid = document.getElementById('cityGrid');
  grid.innerHTML = CITIES.map(c => {
    const onclick = c.active ? `onclick="enterCity('${c.slug}','${c.name}','${c.state_code}')"` : '';
    // Live exact count once the marketing home has loaded it; until then the
    // CITIES floor ("670+"), which is a true lower bound.
    const live = _mhCounts && _mhCounts[c.slug];
    const countBadge = c.active && (live || c.venue_count) ? `<div class="city-card-count">${live ? _mhFmt(live) : c.venue_count + '+'} spots</div>` : '';
    return `<div class="city-card${c.active ? '' : ' coming'}" ${onclick}>
      <div class="city-card-name">${c.name}</div>
      <div class="city-card-state">${c.state_code}</div>
      ${countBadge}
    </div>`;
  }).join('');
}

// ── CITY DROPDOWN ──────────────────────────────────────
function toggleCityDropdown() {
  const dd = document.getElementById('cityDropdown');
  const pill = document.getElementById('cityPill');
  const isOpen = dd.classList.contains('open');
  if (isOpen) {
    dd.classList.remove('open');
    pill.classList.remove('open');
    return;
  }
  dd.innerHTML = CITIES.map(c => {
    const isCurrent = state.city?.slug === c.slug;
    const disabled = !c.active;
    return `<button class="city-dropdown-item${isCurrent ? ' current' : ''}${disabled ? ' disabled' : ''}"
      ${c.active ? `onclick="selectCity('${c.slug}','${c.name}','${c.state_code}')"` : ''}>
      <span class="city-dropdown-name">${c.name}, ${c.state_code}</span>
      ${isCurrent ? '<span class="city-dropdown-check">✓</span>' : ''}
      ${disabled ? '<span class="city-dropdown-soon">Soon</span>' : ''}
    </button>`;
  }).join('');
  dd.classList.add('open');
  pill.classList.add('open');
  _bindOutsideClose('.city-selector-wrap', () => {
    dd.classList.remove('open');
    pill.classList.remove('open');
  });
}

// Outside-tap closer for popovers. Registered on POINTERDOWN (capture), not
// click: on iOS a tap can yield both a touch-driven and a synthesized click,
// so a {once:true} click closer would fire on the trigger's own second click
// and eat the next tap (the city pill needed up to five taps). Taps inside
// `keepSel` are ignored so the trigger/menu handle themselves.
let _outsideCloseUnbind = null;
function _bindOutsideClose(keepSel, onClose) {
  if (_outsideCloseUnbind) _outsideCloseUnbind();
  const h = (e) => { if (e.target.closest && e.target.closest(keepSel)) return; unbind(); onClose(); };
  const unbind = () => { document.removeEventListener('pointerdown', h, true); if (_outsideCloseUnbind === unbind) _outsideCloseUnbind = null; };
  _outsideCloseUnbind = unbind;
  setTimeout(() => document.addEventListener('pointerdown', h, true), 0);
  return unbind;
}

// Desktop top-nav "More" dropdown (Blog / For Business / legal pages etc.)
function toggleDesktopMoreMenu() {
  const menu = document.getElementById('desktopMoreMenu');
  if (!menu) return;
  const isOpen = menu.classList.contains('open');
  if (isOpen) { menu.classList.remove('open'); return; }
  menu.classList.add('open');
  // Close on outside click (same pattern as toggleCityDropdown)
  setTimeout(() => {
    document.addEventListener('click', function _close(e) {
      if (!e.target.closest('#desktopMoreWrap')) {
        menu.classList.remove('open');
        document.removeEventListener('click', _close);
      }
    });
  }, 0);
}

function selectCity(slug, name, stateCode) {
  document.getElementById('cityDropdown').classList.remove('open');
  document.getElementById('cityPill').classList.remove('open');
  if (state.city?.slug === slug) return;
  enterCity(slug, name, stateCode);
}

function showHome() {
  document.getElementById('homePage').style.display = 'flex';
  document.getElementById('appPage').style.display  = 'none';
  state.city = null;
  state.venues = []; state.events = []; state.filtered = [];
  state._venuesCity = null; state._venuesFailed = null;
  document.title = 'Spotd — Happy Hours & Events Near You';
  // Reset filters
  state.filters = { day: null, area: null, type: null, search: '', amenities: [] };
  state.favFilterOn = false;
  resetHappeningNow();
  if (state.map) { state.map.remove(); state.map = null; state.markers = {}; }
  renderNav(currentUser);
  _ccClose(true); _ccSync();
  setTimeout(initMarketingHome, 0);
}

async function enterCity(slug, name, stateCode) {
  state.city = { slug, name, stateCode };
  localStorage.setItem('spotd-last-city', slug);
  document.getElementById('homePage').style.display = 'none';
  // Clear the inline display rather than forcing 'block' so the desktop
  // two-pane CSS (which makes .app-page a flex column) can take effect; the
  // default div display is block, and hiding still sets inline display:none.
  document.getElementById('appPage').style.display  = '';
  document.getElementById('cityBarName').textContent = `${name}, ${stateCode}`;
  document.title = `Spotd — ${name} Happy Hours & Events`;
  renderNav(currentUser);
  track('city_entered', { city_slug: slug });

  // Reset
  state.showFilter = 'all';
  state.filters.amenity = null;
  state.filters = { day: null, area: null, type: null, search: '', amenities: [] };
  state.favFilterOn = false;
  resetHappeningNow();
  state.filtered = [];
  document.getElementById('searchBox').value = '';
  _ccClose(true);
  _ccSync();
  _closeFilterSheet(true);
  document.getElementById('filterDot').classList.remove('show');
  document.getElementById('filterToggle').classList.remove('active');
  document.getElementById('chipsRow').innerHTML = '';
  // Reset select dropdowns
  ['dayFilters','areaFilters','typeFilters','amenityFilters'].forEach(id => {
    const el = document.getElementById(id);
    if (el && el.tagName === 'SELECT') el.selectedIndex = 0;
  });
  // Reset show filter pills
  ['showAll','showHH','showEV'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('active', id === 'showAll');
  });

  // Show loading — branded Spotd loader (pin + ripple, see "BRANDED LOADER"
  // at the end of css/style.css). Replaced the feed-shaped skeleton blocks.
  document.getElementById('cardsGrid').innerHTML = spotdLoaderHTML(state.city && state.city.name);
  state._venuesFailed = null;
  const staleNote = document.getElementById('feedStaleNote');
  if (staleNote) staleNote.innerHTML = '';

  // Load data — venues AND events together
  const [venues, events] = await Promise.all([fetchVenues(slug), fetchEvents(slug)]);
  // Switched city (or went home) while this was loading: these rows belong to
  // a city that's no longer on screen.
  if (!state.city || state.city.slug !== slug) return;
  if (venues === null) state._venuesFailed = slug;
  // Stale beats blank: a failed re-load of the city already in memory keeps
  // its spots, with a note, instead of replacing them with an error.
  const haveStale = state._venuesCity === slug && state.venues.length > 0;
  // A failed venue load comes back null (db.js, Sofia 2026-11-07) and must
  // NOT masquerade as an empty city: the old path set state.venues = [] and
  // the feed painted "No spots found — try removing a filter" at a user
  // whose filters were never the problem, with no way back but a reload.
  // Paint an honest error with a retry that re-enters the same city, and
  // stop — filters, map and prompts below are meaningless without venues.
  // (City names/slugs come from the hardcoded CITIES list, so interpolating
  // them into the retry handler is safe.)
  if (venues === null && !haveStale) {
    // Drop the previous city's rows and count: the check-in picker, Concierge
    // and map would otherwise offer them under this city's name.
    state.venues = []; state.events = []; state.filtered = [];
    state._eventsByVenueId = {}; state._venuesCity = null;
    const rcFail = document.getElementById('resultsCount');
    if (rcFail) rcFail.textContent = '';
    document.getElementById('cardsGrid').innerHTML = `<div class="empty-state">
      <div class="empty-state-title">Couldn't load spots</div>
      <div class="empty-state-sub">Something went wrong loading this city. Check your connection and try again.</div>
      <button class="request-venue-btn request-venue-btn--empty" onclick="enterCity('${slug}', '${name}', '${stateCode}')">Retry</button>
    </div>`;
    return;
  }
  if (venues === null && staleNote) {
    staleNote.innerHTML = _staleNoteHTML('Showing spots from earlier.', `enterCity('${slug}', '${name}', '${stateCode}')`);
  }
  // Events are supplementary — a failed events read keeps this city's earlier
  // events if we have them, else degrades to none instead of taking the whole
  // feed down with it.
  const evts = events || (haveStale ? state.events : null) || [];
  // Normalize mixed day-name formats once (see normDaysAbbrev) — fixes card
  // hours, day filter, map pins, and the modal fallback for full-name rows.
  if (venues !== null) state.venues = venues.map(v => { v.days = normDaysAbbrev(v.days); return v; });
  state._venuesCity = slug;
  loadSavingsAverages(slug).then(() => { if (state.city && state.city.slug === slug && state.sort === 'savings') applyFilters(); });
  state.events = evts.map(e => { e.days = normDaysAbbrev(e.days); return e; });

  // Resolve each event's venue link ONCE, here at load, and index BY VENUE
  // ID so events surface on the matching venue (card chips + modal). Events
  // are never rendered as standalone cards. The events table carries only
  // a venue_name string (no venue_id column — see fetchEvents and
  // sql/schema.sql), so _indexEventsByVenueId is the single place that
  // string is ever matched; every render path joins on the stamped id from
  // here on (Sofia 2026-10-30). A true DB-level id join still needs a
  // venue_id column + backfill on events — flagged separately.
  state._eventsByVenueId = _indexEventsByVenueId(state.venues, evts);

  // Native iOS: cache venues for offline + index in Spotlight
  if (window.spotdNative?.platform === 'ios') {
    try {
      const cachePayload = state.venues.map(v => ({ id: v.id, name: v.name, neighborhood: v.neighborhood, cuisine: v.cuisine, deals: v.deals, lat: v.lat, lng: v.lng, photo_url: v.photo_url }));
      window.spotdCache?.set('venues', JSON.stringify(cachePayload));
      window.spotdCache?.set('city', name);
      window.spotdSpotlight?.indexVenues(JSON.stringify(cachePayload));
    } catch(e) {}
  }

  // Fire-and-forget — data loads in background, cards render immediately
  // loadReviewAverages no longer calls renderCards() so it won't nuke the DOM
  loadGoingTonight(slug);
  loadReviewAverages(slug);

  // Build filter pills + suggestions
  buildFilterPills();
  renderSuggestions();

  // ── Location permission logic ──────────────────────────
  // Granted once  → silently fetch fresh coords every time, sort by Nearest
  // Denied/never  → default A-Z, re-ask every 3rd app open
  const locationGranted = localStorage.getItem('spotd-location-granted') === 'yes';
  const nearBtn = document.getElementById('sort-distance');

  function _defaultToAZ() {
    state.sort = 'name';
    document.querySelectorAll('#sortFilters .pill').forEach(b => b.classList.remove('active'));
    document.getElementById('sort-name')?.classList.add('active');
    applyFilters();
  }

  function _activateNearest() {
    state.sort = 'distance';
    document.querySelectorAll('#sortFilters .pill').forEach(b => b.classList.remove('active'));
    if (nearBtn) nearBtn.classList.add('active');
  }

  function _requestLocation(via, done) {
    if (!navigator.geolocation && !_isCapacitorNative()) { _defaultToAZ(); if (done) done('unavailable'); return; }
    _activateNearest();
    if (nearBtn) { nearBtn.innerHTML = `${ICN.pin} Locating…`; nearBtn.disabled = true; }
    _getCurrentPosition(
      pos => {
        state.userLat = pos.coords.latitude;
        state.userLng = pos.coords.longitude;
        if (localStorage.getItem('spotd-location-granted') !== 'yes') track('location_permission', { result: 'granted', via: via || 'auto' });
        localStorage.setItem('spotd-location-granted', 'yes');
        localStorage.removeItem('spotd-location-deny-count');
        try { localStorage.setItem('spotd-user-location', JSON.stringify({ lat: state.userLat, lng: state.userLng, at: Date.now() })); } catch(e) {}
        if (nearBtn) { nearBtn.innerHTML = `${ICN.pin} Nearest`; nearBtn.disabled = false; }
        applyFilters();
        if (done) done('granted');
      },
      (err) => {
        track('location_permission', { result: (err && err.code === 1) ? 'denied' : 'unavailable', via: via || 'auto' });
        localStorage.setItem('spotd-location-deny-count', '0');
        if (nearBtn) { nearBtn.innerHTML = `${ICN.pin} Nearest`; nearBtn.disabled = false; }
        _defaultToAZ();
        if (done) done((err && err.code === 1) ? 'denied' : 'unavailable');
      },
      { timeout: 6000 }
    );
  }

  // Onboarding's location step (and the priming sheet) ask through this.
  window.spotdRequestLocation = (via, done) => _requestLocation(via, done);
  // The OS prompt is always primed first (one purpose line, "Not now").
  // While onboarding is open its own location step does the priming.
  const _primeThenRequest = () => {
    if (window.__obActive) return;
    openLocationPrime((done) => _requestLocation('prime', done));
  };

  if (locationGranted) {
    // Permission already granted — render cards immediately with cached/AZ sort,
    // then silently get fresh coords and re-sort when ready
    const cached = localStorage.getItem('spotd-user-location');
    let cachedAt = 0;
    if (cached) {
      try {
        const loc = JSON.parse(cached);
        state.userLat = loc.lat;
        state.userLng = loc.lng;
        cachedAt = loc.at || 0;
      } catch(e) {}
    }
    // Render cards NOW (with cached location or A-Z if no cache)
    if (state.userLat !== null) {
      _activateNearest();
    }
    applyFilters();
    // Then fetch fresh GPS in background and re-sort — but not on every city
    // switch: a fix from the last 20 minutes is plenty for "nearest", and each
    // request can surface a permission dialog. Nearest/Locate-me always refresh.
    // Never during onboarding: on iOS even a granted app can show the web
    // view's per-site prompt, and it must not land on an unrelated step.
    if (Date.now() - cachedAt > 20 * 60 * 1000) {
      if (window.__obActive) window._obDeferredLocate = () => _requestLocation('auto');
      else _requestLocation();
    }
  } else {
    // Not yet granted — check if we should ask on this open
    const denyCount = parseInt(localStorage.getItem('spotd-location-deny-count'), 10);
    // Always render cards immediately in A-Z, then request location in background
    _defaultToAZ();
    if (isNaN(denyCount)) {
      // First time ever — ask (cards already showing), primed first
      _primeThenRequest();
    } else {
      // Previously denied — increment counter, ask every 3rd open
      const newCount = denyCount + 1;
      if (newCount >= 3) {
        localStorage.setItem('spotd-location-deny-count', '0');
        _primeThenRequest();
      } else {
        localStorage.setItem('spotd-location-deny-count', String(newCount));
      }
    }
  }

  initMap();
  // On desktop the map is the always-on right pane, so populate it now rather
  // than waiting for a (non-existent) map toggle.
  syncTwoPaneMap();
  // Mobile: build the (hidden) map's pins in idle time so the first List→Map
  // switch has nothing heavy left to do.
  _mapMarkersStale();

  // Onboarding's neighborhood pick was waiting on this city's spots (they were
  // still loading, or the first load failed): apply it now.
  if (window._obPicksPending === slug && typeof obApplyPicksToFeed === 'function') obApplyPicksToFeed();

  // ── Push notification prompt (after location dialog settles) ──
  // Show soft push prompt ~3s after entering city for the first time.
  // Skipped (flag NOT consumed) during the organic signup funnel — the auth
  // sheet is open on top and the push modal would cover the signup form; the
  // one-time prompt fires on their next visit instead.
  // Also held (flag NOT consumed) while the post-signup welcome tour is
  // pending — the tour queues the prompt for when it finishes.
  if (!window._organicSignup && !window.__obActive && !window.__spotdWelcomeActive && !localStorage.getItem('spotd-push-prompted')) {
    localStorage.setItem('spotd-push-prompted', '1');
    setTimeout(() => {
      if (typeof promptPushIfAppropriate === 'function') {
        promptPushIfAppropriate(true);
      }
    }, 3000);
  }

  // New signups get the welcome tour (js/welcome-tour.js), which replaces the
  // tooltip walkthrough; everyone else who hasn't seen tooltips gets those.
  if (window.__spotdWelcomeActive && typeof wtMaybeStart === 'function') wtMaybeStart();
  else if (typeof ttStart === 'function') setTimeout(ttStart, 2000);
}

// ── SHOW FILTER ────────────────────────────────────────
function setShowFilter(val, btn) {
  state.showFilter = val;
  document.querySelectorAll('#showFilters .pill').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  buildTypeFilters();
  applyFilters(); updateChips(); updateDot();
}

// ── FILTERS ────────────────────────────────────────────
function buildFilterPills() {
  // Day — chip row (was a <select>): Any + Sun…Sat, today marked.
  const df = document.getElementById('dayFilters');
  if (df) df.innerHTML = _fsAnyChip('day') + DAYS.map(d =>
    `<button type="button" class="pill" data-fv="${esc(d)}" onclick="setFilterChip('day',this)">${esc(d)}${d === TODAY ? '<span class="fs-today">Today</span>' : ''}</button>`).join('');

  // Area — venues only (events surface on their venue, not standalone).
  // The busiest areas show first; the rest sit behind "Show all N areas" so
  // the sheet stays short. Labels are never truncated (chips wrap).
  const counts = new Map();
  state.venues.forEach(v => { if (v.neighborhood) counts.set(v.neighborhood, (counts.get(v.neighborhood) || 0) + 1); });
  const areas = [...counts.keys()].sort();
  _fsAreaAll = areas;
  _fsAreaTop = [...counts.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, FS_AREA_TOP).map(e => e[0]);
  _fsAreaExpanded = false;
  const af = document.getElementById('areaFilters');
  if (af) {
    // Compatibility shim: onboarding (js/onboarding.js obApplyPicksToFeed,
    // which must not change) still reads areaFilters.options / sets .value
    // from the days it was a <select>. Expose the same shape.
    if (!af._fsShim) {
      af._fsShim = true;
      Object.defineProperty(af, 'options', { configurable: true, get: () => ['', ..._fsAreaAll].map(v => ({ value: v })) });
      Object.defineProperty(af, 'value', { configurable: true, get: () => state.filters.area || '', set: () => {} });
    }
    _renderAreaChips();
  }

  buildTypeFilters();
}

const FS_AREA_TOP = 10;
let _fsAreaAll = [], _fsAreaTop = [], _fsAreaExpanded = false;
function _fsAnyChip(key) {
  return `<button type="button" class="pill" data-fv="" onclick="setFilterChip('${key}',this)">Any</button>`;
}
function _renderAreaChips() {
  const af = document.getElementById('areaFilters');
  if (!af) return;
  const cur = state.filters.area;
  let list = _fsAreaExpanded || _fsAreaAll.length <= FS_AREA_TOP + 2 ? _fsAreaAll : _fsAreaTop.slice().sort();
  if (cur && !list.includes(cur)) list = [...list, cur].sort();
  const more = _fsAreaAll.length > list.length
    ? `<button type="button" class="fs-more" onclick="_fsToggleAreas()">Show all ${_fsAreaAll.length} areas</button>`
    : (_fsAreaExpanded && _fsAreaAll.length > FS_AREA_TOP + 2 ? `<button type="button" class="fs-more" onclick="_fsToggleAreas()">Show fewer</button>` : '');
  af.innerHTML = _fsAnyChip('area') + list.map(a =>
    `<button type="button" class="pill" data-fv="${esc(a)}" onclick="setFilterChip('area',this)">${esc(a)}</button>`).join('') + more;
  syncFilterControls();
}
function _fsToggleAreas() {
  if (typeof haptic === 'function') haptic('light');
  _fsAreaExpanded = !_fsAreaExpanded;
  _renderAreaChips();
}

function buildTypeFilters() {
  // Venue types only. Event types (Trivia, Live Music, …) are discovered via the
  // amenity filter, since events surface on their venue rather than as cards.
  const tf = document.getElementById('typeFilters');
  if (tf) tf.innerHTML = _fsAnyChip('type') + HH_TYPES.map(t =>
    `<button type="button" class="pill" data-fv="${esc(t)}" onclick="setFilterChip('type',this)">${esc(t)}</button>`).join('');

  // Amenities — compact chips with a line icon (was 2-col emoji blocks).
  // Class stays .amenity-card: the suggestion/chip-removal code syncs on it.
  const af = document.getElementById('amenityFilters');
  if (af) {
    af.innerHTML = '';
    AMENITIES.forEach(a => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill amenity-card' + (state.filters.amenities.includes(a.key) ? ' active' : '');
      btn.dataset.key = a.key;
      btn.setAttribute('aria-pressed', String(state.filters.amenities.includes(a.key)));
      btn.innerHTML = `<span class="am-ic" aria-hidden="true">${icn(a.icon, 15)}</span><span class="am-label">${a.label}</span>`;
      btn.onclick = () => toggleAmenityFilter(a.key, btn);
      af.appendChild(btn);
    });
  }
  syncFilterControls();
}

// Chip-row replacement for setFilterFromSelect: Any clears, a value sets it,
// tapping the active value clears it (same state + side effects as before).
function setFilterChip(key, btn) {
  if (typeof haptic === 'function') haptic('light');
  const val = btn.dataset.fv || null;
  state.filters[key] = state.filters[key] === val ? null : val;
  applyFilters(); updateChips(); updateDot();
}

// Make every control in the Filters sheet reflect state (single source of
// truth). Runs from updateDot(), which every filter change already calls,
// so chips, onboarding's area pick, chip-row ✕ removals and Reset all stay
// in step without each path touching the DOM itself.
function syncFilterControls() {
  [['day', 'dayFilters'], ['area', 'areaFilters'], ['type', 'typeFilters']].forEach(([k, id]) => {
    const cur = state.filters[k] || '';
    document.querySelectorAll(`#${id} .pill[data-fv]`).forEach(b => {
      const on = b.dataset.fv === cur;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  });
  document.querySelectorAll('#amenityFilters .amenity-card').forEach(b => {
    const on = state.filters.amenities.includes(b.dataset.key);
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  document.getElementById('favFilterBtn')?.classList.toggle('active', !!state.favFilterOn);
  _mapCatsSync();
}

// "Show N spots" — the real count of what applyFilters just produced
// (state.filtered, the exact list the feed renders). No venues loaded yet →
// plain "Done", never a placeholder number.
function _fsUpdateCount() {
  const btn = document.getElementById('fsApply');
  if (!btn) return;
  if (!state.venues || !state.venues.length) { btn.textContent = 'Done'; return; }
  const n = state.filtered.length;
  btn.textContent = n === 0 ? 'No spots match — show anyway'
    : state.happeningNow ? `Show ${n} happy hour${n === 1 ? '' : 's'} on now`
    : `Show ${n} spot${n === 1 ? '' : 's'}`;
}

function mkPill(label, onclick) {
  const b = document.createElement('button'); b.className = 'pill'; b.textContent = label; b.onclick = onclick; return b;
}
function clearAllVisible() {
  if(typeof haptic==='function')haptic('light');
  state.filters = { day: null, area: null, type: null, search: '', amenities: [] };
  state.favFilterOn = false;
  resetHappeningNow();
  _activeSuggestion = null;
  document.getElementById('searchBox').value = '';
  ['dayFilters','areaFilters','typeFilters'].forEach(id => {
    const el = document.getElementById(id);
    if (el && el.tagName === 'SELECT') el.selectedIndex = 0;
  });
  document.querySelectorAll('#amenityFilters .amenity-card.active').forEach(b => b.classList.remove('active'));
  document.getElementById('chipsRow').innerHTML = '';
  document.getElementById('favFilterBtn')?.classList.remove('active');
  applyFilters(); updateDot(); renderSuggestions(); updateClearBtn();
}
function updateClearBtn() {
  const has = state.filters.day || state.filters.area || state.filters.type || state.filters.search || state.filters.amenities.length || state.favFilterOn || state.happeningNow;
  const btn = document.getElementById('clearAllBtn');
  if (btn) btn.style.display = has ? '' : 'none';
}
function clearAllFilters() {
  state.filters = { day: null, area: null, type: null, search: '', amenities: [] };
  state.favFilterOn = false;
  resetHappeningNow();
  _activeSuggestion = null;
  document.getElementById('searchBox').value = '';
  ['dayFilters','areaFilters','typeFilters'].forEach(id => {
    const el = document.getElementById(id);
    if (el && el.tagName === 'SELECT') el.selectedIndex = 0;
  });
  document.querySelectorAll('#amenityFilters .amenity-card.active').forEach(b => b.classList.remove('active'));
  document.getElementById('chipsRow').innerHTML = '';
  document.getElementById('favFilterBtn')?.classList.remove('active');
  applyFilters(); updateChips(); updateDot(); renderSuggestions();
}

function setFilterFromSelect(key, selectEl) {
  const val = selectEl.value || null;
  state.filters[key] = val;
  applyFilters(); updateChips(); updateDot();
}
function setFilter(key, val, btn) {
  if(typeof haptic==='function')haptic('light');
  if (state.filters[key] === val) { state.filters[key] = null; btn.classList.remove('active'); }
  else { btn.parentElement.querySelectorAll('.pill.active').forEach(b => b.classList.remove('active')); state.filters[key] = val; btn.classList.add('active'); }
  applyFilters(); updateChips(); updateDot();
}
function toggleAmenityFilter(key, btn) {
  if(typeof haptic==='function')haptic('light');
  _activeSuggestion = null;
  const idx = state.filters.amenities.indexOf(key);
  if (idx >= 0) { state.filters.amenities.splice(idx, 1); btn.classList.remove('active'); }
  else { state.filters.amenities.push(key); btn.classList.add('active'); }
  applyFilters(); updateChips(); updateDot(); renderSuggestions();
}
function updateChips() {
  const row = document.getElementById('chipsRow'); row.innerHTML = '';
  const { day, area, type, search } = state.filters;
  if (day)    addChip(row, `Day: ${day}`,    () => clearFilter('day'));
  if (area)   addChip(row, `Area: ${area}`,  () => clearFilter('area'));
  if (type)   addChip(row, `Type: ${type}`,  () => clearFilter('type'));
  if (search) addChip(row, `"${search}"`,    () => { state.filters.search = ''; document.getElementById('searchBox').value = ''; applyFilters(); updateChips(); updateDot(); });
  if (state.filters.amenities.length) {
    state.filters.amenities.forEach(key => {
      const a = AMENITY_MAP.get(key);
      if (a) addChip(row, `${a.emoji} ${a.label}`, () => {
        state.filters.amenities = state.filters.amenities.filter(k => k !== key);
        _activeSuggestion = null;
        document.querySelectorAll('#amenityFilters .amenity-card').forEach(b => { if (b.textContent.includes(a.label)) b.classList.remove('active'); });
        applyFilters(); updateChips(); updateDot(); renderSuggestions();
      });
    });
  }
  if (state.favFilterOn) addChip(row, '★ Saved', () => { state.favFilterOn = false; document.getElementById('favFilterBtn').classList.remove('active'); applyFilters(); updateChips(); });
  if (state.happeningNow) addChip(row, state.endingSoon ? '🟢 Ending soon' : '🟢 Happening now', () => toggleHappeningNow());
}
function addChip(row, label, fn) {
  const c = document.createElement('div'); c.className = 'chip';
  c.innerHTML = `${label} <span class="chip-x">✕</span>`; c.onclick = fn; row.appendChild(c);
}
function clearFilter(key) {
  state.filters[key] = null;
  const m = { day: 'dayFilters', area: 'areaFilters', type: 'typeFilters' };
  document.querySelectorAll(`#${m[key]} .pill.active`).forEach(b => b.classList.remove('active'));
  applyFilters(); updateChips(); updateDot();
}
function updateDot() {
  const has = state.filters.day || state.filters.area || state.filters.type || state.filters.amenities.length || state.favFilterOn;
  document.getElementById('filterDot').classList.toggle('show', !!has);
  syncFilterControls();
  updateClearBtn();
  document.getElementById('filterToggle').classList.toggle('active', !!has);
}
// ── SMART SUGGESTIONS ────────────────────────────────
function renderSuggestions() {
  const row = document.getElementById('suggestionsRow');
  if (!row) return;
  row.innerHTML = '<span class="suggestions-label">Suggested</span>' + SUGGESTIONS.map(s => `
    <button class="suggestion-chip${_activeSuggestion === s.id ? ' suggestion-chip--active' : ''}"
            onclick="applySuggestion('${s.id}')">
      <span class="sg-emoji">${s.emoji}</span>${s.label}
    </button>
  `).join('');
}

function applySuggestion(id) {
  if(typeof haptic==='function')haptic('medium');
  const s = SUGGESTIONS.find(x => x.id === id);
  if (!s) return;

  // Toggle off if already active
  if (_activeSuggestion === id) {
    _activeSuggestion = null;
    state.filters.amenities = [];
    state.filters.search = '';
    document.getElementById('searchBox').value = '';
    document.querySelectorAll('#amenityFilters .amenity-card.active').forEach(b => b.classList.remove('active'));
    applyFilters(); updateChips(); updateDot(); renderSuggestions();
    return;
  }

  _activeSuggestion = id;
  // Clear existing then apply suggestion's filters
  state.filters.amenities = [...s.amenities];
  state.filters.search = s.search;
  document.getElementById('searchBox').value = s.search;
  // Sync amenity card active states
  document.querySelectorAll('#amenityFilters .amenity-card').forEach(btn => {
    const key = AMENITIES.find(a => btn.textContent.includes(a.label))?.key;
    btn.classList.toggle('active', key && s.amenities.includes(key));
  });
  applyFilters(); updateChips(); updateDot(); renderSuggestions();
}

let _searchTimer = null;
function debounceSearch() {
  clearTimeout(_searchTimer);
  _activeSuggestion = null; renderSuggestions();
  _searchTimer = setTimeout(() => {
    applyFilters(); updateChips(); updateDot();
    const q = (document.getElementById('searchBox')?.value || '').trim();
    if (q.length >= 2) track('search', { query_length: q.length });
  }, 250);
}
// ══════════════════════════════════════════════════════════
// HAPPY HOUR — "Happening now" parsing + live countdowns
// ──────────────────────────────────────────────────────────
// Parses the happy-hour TIME WINDOWS out of a venue's `deals[]` (NOT its
// operating `hours` — those are general open hours). HH windows live in deals
// as free text in many shapes: "Happy hour 3:00 PM - 6:00 PM", "daily 4-7pm",
// "Happy Hour Mon-Fri 3-7pm: $2 off", "Late-night Fri-Sat 9pm-11pm". For each
// deal line we extract a time range + (optional) day set, fall back to
// v.days[] and then to "every day" when a line carries no day info, and cache
// the parsed windows on the venue object. A price range like "$12 - $14 rolls"
// never matches because we REQUIRE the end time to carry an am/pm meridiem.
// ══════════════════════════════════════════════════════════

const HH_DAY_IDX = { sun:0, mon:1, tue:2, wed:3, thu:4, fri:5, sat:6 };
// CITY_TZ lives in js/schedule.js (completed for all 7 live cities
// 2026-10-14). hhNow() below still falls back to Los Angeles for an
// unmapped city; the SSR pill path (zonedNow) fails closed instead.
// Time range with an OPTIONAL start meridiem and a REQUIRED end meridiem.
// Groups: 1=startH 2=startMin 3=startMer 4=endH 5=endMin 6=endMer
const HH_TIME_RE = /(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?\s*(?:[-–—]|to)\s*(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)/i;
const HH_CLOCK_SVG = `<svg class="hh-badge-ic" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>`;

function _hhDayName(tok) {
  const t = String(tok).slice(0, 3).toLowerCase();
  return (t in HH_DAY_IDX) ? HH_DAY_IDX[t] : -1;
}
// Expand an inclusive day range (week wraps): mon..fri → [1,2,3,4,5].
function _hhDayRange(a, b) {
  const out = []; let i = a;
  for (let n = 0; n < 7; n++) { out.push(i); if (i === b) break; i = (i + 1) % 7; }
  return out;
}
// Pull a day-set from text. Returns a Set of 0–6, or null when the text has no
// day info (caller falls back to v.days[], then to every day).
function parseHHDays(text) {
  const s = text.toLowerCase();
  if (/\b(daily|every\s?day|everyday|all\s?week|7\s?days)\b/.test(s)) return new Set([0,1,2,3,4,5,6]);
  const days = new Set();
  const NAME = '(sun|mon|tue|wed|thu|fri|sat)[a-z]*';
  const rangeRe = new RegExp(NAME + '\\s*(?:[-–—]|to)\\s*' + NAME, 'g');
  let m, matchedRange = false;
  while ((m = rangeRe.exec(s))) {
    const a = _hhDayName(m[1]), b = _hhDayName(m[2]);
    if (a >= 0 && b >= 0) { _hhDayRange(a, b).forEach(d => days.add(d)); matchedRange = true; }
  }
  if (!matchedRange) {
    const oneRe = new RegExp('\\b' + NAME + '\\b', 'g');
    while ((m = oneRe.exec(s))) { const d = _hhDayName(m[1]); if (d >= 0) days.add(d); }
  }
  return days.size ? days : null;
}
function _hhTo24(h, min, mer) { h = h % 12; if (mer === 'p') h += 12; return h * 60 + min; }
// Parse one deal line into a window {start, end} (minutes from midnight) or
// null. `end` can exceed 1440 when the window crosses midnight (e.g. 9pm–1am).
function parseHHWindow(line) {
  const m = line.match(HH_TIME_RE);
  if (!m) return null;
  const sh = +m[1], sm = m[2] ? +m[2] : 0, smer = m[3] ? m[3][0].toLowerCase() : null;
  const eh = +m[4], em = m[5] ? +m[5] : 0, emer = m[6][0].toLowerCase();
  if (sh < 1 || sh > 12 || eh < 1 || eh > 12) return null;
  const end = _hhTo24(eh, em, emer);
  let start;
  if (smer) {
    start = _hhTo24(sh, sm, smer);
  } else {
    // Infer start meridiem from the end: prefer the same, flip if that lands
    // start at/after end ("11-2pm" → 11am, "3-6pm" → 3pm).
    start = _hhTo24(sh, sm, emer);
    if (start >= end) start = _hhTo24(sh, sm, emer === 'p' ? 'a' : 'p');
  }
  let e = end;
  if (e <= start) e += 1440; // crosses midnight
  return { start, end: e };
}
// All happy-hour windows for a venue, cached on the object.
function parseHHWindows(v) {
  if (v._hhWindows) return v._hhWindows;
  const out = [];
  const venueDays = (v.days || []).map(_hhDayName).filter(d => d >= 0);
  for (const line of (v.deals || [])) {
    if (typeof line !== 'string') continue;
    if (/\bno\b.{0,18}happy\s?hour/i.test(line)) continue; // "no traditional happy hour"
    const w = parseHHWindow(line);
    if (!w) continue;
    const days = parseHHDays(line) || (venueDays.length ? new Set(venueDays) : new Set([0,1,2,3,4,5,6]));
    out.push({ days, start: w.start, end: w.end });
  }
  v._hhWindows = out;
  return out;
}
// Current weekday/minute in the loaded city's timezone (short-cached).
let _hhNowCache = null, _hhNowAt = 0;
// The marketing homepage evaluates "tonight" for a city before any city is
// entered (state.city is null there) — it sets this slug while it ranks.
let _hhTzSlug = null;
function hhNow() {
  const slug = _hhTzSlug || (state.city && state.city.slug);
  const tz = (slug && CITY_TZ[slug]) || 'America/Los_Angeles';
  const t = Date.now();
  if (_hhNowCache && _hhNowCache.tz === tz && (t - _hhNowAt) < 15000) return _hhNowCache;
  let day, min;
  try {
    const map = {};
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, weekday: 'short', hour: '2-digit', minute: '2-digit' })
      .formatToParts(new Date()).forEach(p => { map[p.type] = p.value; });
    day = DAYS.indexOf(map.weekday);
    let h = parseInt(map.hour, 10); if (h === 24) h = 0;
    min = h * 60 + parseInt(map.minute, 10);
    if (day < 0) throw new Error('weekday');
  } catch (e) {
    const d = new Date(); day = d.getDay(); min = d.getHours() * 60 + d.getMinutes();
  }
  _hhNowCache = { tz, day, min }; _hhNowAt = t;
  return _hhNowCache;
}
// Today's operating window {start, end} in city-tz minutes, or null when the
// hours can't be parsed, or 'closed' when the venue isn't open today at all.
function venueOpenWindow(v) {
  const { day } = hhNow();
  const todayH = getTodayHours(v, DAYS[day]);
  if (todayH === 'Not open today') return 'closed';
  if (!todayH) return null;
  return parseHHWindow(todayH) || null; // reuse the time-range parser on the hours string
}

// If a venue's happy hour is live right now, returns { remaining } (minutes
// until it ends); otherwise null. Picks the soonest-ending active window.
//
// Cross-checks operating hours because enrichment sometimes invents bogus
// morning "happy hours" (e.g. 9am at a bar that opens at 11am). We therefore:
//   • never report "happening now" while the venue is closed, and
//   • ignore any window that STARTS before the venue opens (untrustworthy), and
//   • clamp the countdown so a happy hour can't outlast closing time.
// When hours are unknown (null) we fall back to the window alone.
function hhActive(v) {
  const windows = parseHHWindows(v);
  if (!windows.length) return null;
  const { day, min } = hhNow();
  const open = venueOpenWindow(v);
  if (open === 'closed') return null;
  if (open) {
    const isOpen = (min >= open.start && min < open.end) || (min + 1440 >= open.start && min + 1440 < open.end);
    if (!isOpen) return null; // doors are shut → not "happening"
  }
  let best = null;
  // A "happy hour" that spans (almost) the whole day at a venue open 8h+ is
  // the operating hours mis-filed as a deal, not an all-day special — treat
  // it as no HH data rather than lighting the venue up all day.
  const openLen = open ? open.end - open.start : 0;
  for (const w of windows) {
    if (open && openLen >= 8 * 60) {
      const overlap = Math.min(w.end, open.end) - Math.max(w.start, open.start);
      if (overlap >= 0.9 * openLen) continue;
    }
    // Same-day portion. Skip windows starting before the venue opens — that's
    // bogus data, not a real happy hour.
    if (!(open && w.start < open.start)) {
      const todayEnd = open ? Math.min(w.end, 1440, open.end) : Math.min(w.end, 1440);
      if (w.days.has(day) && min >= w.start && min < todayEnd) {
        const rem = todayEnd - min;
        if (!best || rem < best.remaining) best = { remaining: rem };
      }
    }
    if (w.end > 1440) { // past-midnight tail belongs to the previous day's window
      const tail = w.end - 1440;
      if (w.days.has((day + 6) % 7) && min < tail) {
        const rem = tail - min;
        if (!best || rem < best.remaining) best = { remaining: rem };
      }
    }
  }
  return best;
}
function fmtHHRemaining(mins) {
  if (mins >= 60) { const h = Math.floor(mins / 60), m = mins % 60; return m ? `${h}h ${m}m` : `${h}h`; }
  return `${Math.max(1, mins)}m`;
}
// Earliest happy-hour start still ahead today (city-tz minutes), or null.
// Same trust guards as hhActive: skip closed venues and windows that start
// before the venue opens (bogus enrichment data). Powers the "Happening
// now" empty state's next-step line (Leo N3/FP5, filed 2026-10-09 + 10-21).
function _nextHHStartToday() {
  const { day, min } = hhNow();
  let best = null;
  for (const v of (state.venues || [])) {
    const open = venueOpenWindow(v);
    if (open === 'closed') continue;
    for (const w of parseHHWindows(v)) {
      if (!w.days.has(day)) continue;
      if (open && w.start < open.start) continue;
      if (w.start > min && (best === null || w.start < best)) best = w.start;
    }
  }
  return best;
}
function _fmtHHClock(mins) {
  let h = Math.floor(mins / 60); const m = mins % 60;
  const mer = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12;
  return m ? `${h}:${String(m).padStart(2, '0')}${mer}` : `${h}${mer}`;
}
// Live countdown badge shown on any card whose happy hour is active now.
function hhBadgeHTML(v) {
  const r = hhActive(v);
  if (!r) return '';
  return `<div class="hh-badge${r.remaining <= 15 ? ' hh-badge--soon' : ''}" data-vid="${v.id}">`
    + `<span class="hh-badge-dot"></span>${HH_CLOCK_SVG}`
    + `<span class="hh-badge-txt">Ends in ${fmtHHRemaining(r.remaining)}</span></div>`;
}
// ══════════════════════════════════════════════════════════
// DEAL-FIRST CARDS (design overhaul item 1, 2026-12-08)
// The card headline is the venue's DEAL, shortened from deals[] as stored
// ("$5 Sapporo, $6 sake shots" · ends 6pm); the venue name sits second. A
// status chip is derived from existing data only:
//   • "Live now"   — hhActive(v): today's happy-hour window (deals[] time
//                    range + days[]) contains now, operating-hours guarded
//   • "Starts 4pm" — a happy-hour window starts later today (same guards)
//   • "Tonight · Trivia 7pm" — an events row for this venue runs today
// Nothing is computed that the data doesn't state: no counts, no ratings.
// ══════════════════════════════════════════════════════════
const _DEAL_PRICE_RE = /\$\s?\d|\d+\s?%\s?off|half[- ]?(off|price)|\bbogo\b|\b\d+\s?off\b|\b2[- ]?for[- ]?1\b/i;
const _DEAL_NOT_RE = /\bcover\b|bottle service|reservation|prix fixe|tasting menu|omakase/i;
const _NO_HH_RE = /\bno\b.{0,18}happy\s?hour/i;
const _DEAL_DAYN = '(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*\\.?';
const _DEAL_TIME = '\\d{1,2}(?::\\d{2})?\\s*(?:[ap]\\.?m\\.?)?';
const _DEAL_STRIP_RES = [
  new RegExp('\\b(?:open|' + _DEAL_TIME + ')\\s*(?:[-–—]|to|until|til)\\s*(?:close|' + _DEAL_TIME + ')', 'gi'),
  new RegExp('\\b' + _DEAL_DAYN + '\\s*(?:[-–—]|to)\\s*' + _DEAL_DAYN, 'gi'),
  /\b(?:daily|every\s?day|everyday|weekdays|weeknights|all day)\b/gi,
];
// Shorten one stored deal line for a headline: drop parentheticals, a
// "Happy hour Mon–Fri 3–6pm:" prefix, and day/time text (the chip carries
// timing). Falls back to the cleaned line if stripping would gut it.
function _shortDeal(line) {
  let s = String(line).replace(/\([^)]*\)/g, ' ');
  const c = s.indexOf(':');
  if (c > -1 && _DEAL_PRICE_RE.test(s.slice(c + 1))) s = s.slice(c + 1);
  s = s.split(/\s[·•|]\s|;\s/)[0];
  if (_DEAL_PRICE_RE.test(s)) {
    let t = s; _DEAL_STRIP_RES.forEach(re => { t = t.replace(re, ' '); });
    t = t.replace(/\b(?:during|from|on|at)\s*(?=[,.]|$)/gi, ' ').replace(/\s+([,.;:])/g, '$1').replace(/\s+/g, ' ').replace(/^[\s,:–—-]+|[\s,:;.–—-]+$/g, '').trim();
    // "Happy hour, 2-for-1 on …" → "2-for-1 on …" (the chip already says it's HH)
    const lead = t.replace(/^happy\s?hour\s*(?:specials?)?\s*[,:–—-]\s*/i, '');
    if (lead !== t && _DEAL_PRICE_RE.test(lead)) t = lead;
    if (t.length >= 4 && _DEAL_PRICE_RE.test(t)) s = t;
  }
  s = s.replace(/\s+/g, ' ').trim().replace(/[,:;.\s]+$/, '');
  if (s.length > 64) s = s.slice(0, 62).replace(/\s+\S*$/, '').replace(/[,:;\s]+$/, '') + '…';
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}
// Headline deal text, or '' when the venue has no deal to lead with (a
// "no happy hour" note, or deals[] that are only menu/vibe notes).
function cardDealText(v) {
  if (v._dealText !== undefined) return v._dealText;
  const lines = (v.deals || []).filter(d => typeof d === 'string' && d.trim());
  let out = '';
  if (lines.length && !lines.some(l => _NO_HH_RE.test(l))) {
    const price = lines.find(l => _DEAL_PRICE_RE.test(l) && !_DEAL_NOT_RE.test(l));
    if (price) out = _shortDeal(price);
    else if (/happy\s?hour|\bhh\b/i.test(lines[0])) out = 'Happy hour';
  }
  v._dealText = out;
  return out;
}
// Earliest happy-hour start still ahead TODAY for this venue (city-tz
// minutes), or null. Same trust guards as hhActive.
function hhNextStartToday(v) {
  const { day, min } = hhNow();
  const open = venueOpenWindow(v);
  if (open === 'closed') return null;
  const openLen = open ? open.end - open.start : 0;
  let best = null;
  for (const w of parseHHWindows(v)) {
    if (!w.days.has(day) || w.start <= min) continue;
    if (open && w.start < open.start) continue;
    if (open && openLen >= 8 * 60 && (Math.min(w.end, open.end) - Math.max(w.start, open.start)) >= 0.9 * openLen) continue;
    if (best === null || w.start < best) best = w.start;
  }
  return best;
}
// An events row at this venue that runs today and hasn't finished, or null.
// Returns { type, start } where start is a display clock ('7pm') or ''.
function tonightEvent(v) {
  const evs = venueEvents(v);
  if (!evs.length) return null;
  const { day, min } = hhNow();
  for (const e of evs) {
    const days = (e.days || []).map(_hhDayName);
    if (!days.includes(day)) continue;
    const w = e.hours ? parseHHWindow(String(e.hours)) : null;
    if (w && w.end <= 1440 && min >= w.end) continue; // already over tonight
    const m = String(e.hours || '').match(/^\s*(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m/i);
    const start = m ? `${+m[1]}${m[2] && m[2] !== '00' ? ':' + m[2] : ''}${m[3].toLowerCase()}m` : '';
    return { type: e.event_type || e.name || 'Event', start };
  }
  return null;
}
// Card status for rows + chips: 'live' | 'soon' | 'tonight' | null.
function cardStatus(v) {
  const live = hhActive(v);
  if (live) return { kind: 'live', end: hhNow().min + live.remaining };
  const next = hhNextStartToday(v);
  const ev = tonightEvent(v);
  if (next !== null) return { kind: 'soon', start: next, ev };
  if (ev) return { kind: 'tonight', ev };
  return null;
}
function cardStatusChipsHTML(v) {
  const st = cardStatus(v);
  if (!st) return '';
  const chips = [];
  if (st.kind === 'live') {
    chips.push(`<span class="st-chip st-chip--live" data-vid="${v.id}"><span class="st-dot"></span><span class="st-chip-lbl">Live now</span></span>`);
  } else if (st.kind === 'soon') {
    chips.push(`<span class="st-chip st-chip--soon">Starts ${_fmtHHClock(st.start % 1440)}</span>`);
  }
  const ev = st.ev || (st.kind === 'live' ? tonightEvent(v) : null);
  if (ev) chips.push(`<span class="st-chip st-chip--tonight">Tonight · ${esc(ev.type)}${ev.start ? ' ' + ev.start : ''}</span>`);
  const save = savingsChipHTML(v);
  if (save) chips.push(save);
  return `<div class="st-chips">${chips.join('')}</div>`;
}

// ══════════════════════════════════════════════════════════
// SAVINGS FLAG (Item 16, layer 1)
// "Save ~$2 a drink · 4–6 PM" on cards + the venue sheet, during or before
// today's happy hour. The per-drink saving comes ONLY from the venue's own
// deal text (js/savings.js: "$2 off drafts", or both prices for one drink);
// a venue with a single price or a % off gets no flag and no savings rank.
// ══════════════════════════════════════════════════════════
// Today's happy-hour window that is on now, else the next one today, using
// the same trust guards as hhActive / hhNextStartToday. {start, end, live}.
function _hhWindowToday(v) {
  const { day, min } = hhNow();
  const open = venueOpenWindow(v);
  if (open === 'closed') return null;
  const openLen = open ? open.end - open.start : 0;
  const isLive = !!hhActive(v);
  let live = null, next = null;
  for (const w of parseHHWindows(v)) {
    if (open && openLen >= 8 * 60 && (Math.min(w.end, open.end) - Math.max(w.start, open.start)) >= 0.9 * openLen) continue;
    if (open && w.start < open.start) continue;
    if (w.days.has(day)) {
      const end = open ? Math.min(w.end, open.end) : w.end;
      if (isLive && min >= w.start && min < Math.min(end, 1440)) { if (!live || end < live.end) live = { start: w.start, end, live: true }; }
      else if (w.start > min && (!next || w.start < next.start)) next = { start: w.start, end, live: false };
    }
    if (isLive && w.end > 1440 && w.days.has((day + 6) % 7) && min < w.end - 1440 && !live) live = { start: w.start, end: w.end, live: true };
  }
  return live || next;
}
// "4–6 PM", "11 AM–2 PM", "4:30–6 PM"
function _fmtWindow(start, end) {
  const part = m => {
    m = ((m % 1440) + 1440) % 1440;
    const h = Math.floor(m / 60), mm = m % 60;
    return { t: `${h % 12 || 12}${mm ? ':' + String(mm).padStart(2, '0') : ''}`, mer: h >= 12 ? 'PM' : 'AM' };
  };
  const a = part(start), b = part(end);
  return a.mer === b.mer ? `${a.t}–${b.t} ${b.mer}` : `${a.t} ${a.mer}–${b.t} ${b.mer}`;
}
// City × category average savings from the verified set (Item 17), loaded
// per city in enterCity. { cocktail, beer, wine, food, drink } or {}.
let _savingsAvg = {}, _savingsAvgCity = null;
async function loadSavingsAverages(slug) {
  _savingsAvg = {}; _savingsAvgCity = slug;
  try {
    const { data, error } = await db.from('savings_city_averages').select('city_slug,category,avg_saving,n_venues,scope').eq('city_slug', slug);
    if (error || _savingsAvgCity !== slug || !window.SpotdSavings) return;
    _savingsAvg = window.SpotdSavings.avgMap(data, slug);
  } catch (e) { /* no average → estimate tier simply doesn't show */ }
}
// Item 17: the venue's standard-visit basket (3 drinks + 1 appetizer where
// food is discounted) while its happy hour is on or still ahead today.
// { tier: verified|listed|estimate, amount (per drink), basket, food, line,
//   source_url, start, end, live } or null. tier says whose prices the drink
// number uses; an estimate is never labelled as a venue price.
function savingsFlag(v) {
  if (!v || !window.SpotdSavings) return null;
  const win = _hhWindowToday(v);
  if (!win) return null;
  const b = window.SpotdSavings.venueBasket(v, hhNow().day, _savingsAvg);
  if (!b) return null;
  return { tier: b.tier, basis: b.basis, amount: b.per_drink, basket: b.amount, food: b.food, food_tier: b.food_tier, drinks: b.drinks,
           item: b.item, line: b.line, source_url: b.source_url, start: win.start, end: win.end, live: win.live };
}
function savingsFlagText(f) {
  const amt = window.SpotdSavings.fmtSave(f.amount);
  return (f.tier === 'estimate' ? `Est. ~${amt} off a drink` : `Save ~${amt} a drink`) + ` · ${_fmtWindow(f.start, f.end)}`;
}
function _savingsTierNote(f) {
  if (f.tier === 'verified') return "From the venue's own menu prices";
  if (f.tier === 'listed') return `From the venue's listed deal: ${f.line}`;
  if (f.basis === 'venue') return "Estimate: the venue's percentage-off happy hour applied to its own menu prices";
  return `Estimate: the average happy-hour saving per drink in ${(state.city && state.city.name) || 'this city'}. This spot hasn't published its prices.`;
}
function savingsChipHTML(v) {
  const f = savingsFlag(v);
  if (!f) return '';
  return `<span class="st-chip st-chip--save${f.tier === 'estimate' ? ' st-chip--est' : ''}" title="${esc(_savingsTierNote(f))}">${icn('tag', 12)}${esc(savingsFlagText(f))}</span>`;
}
// Venue sheet: the flag, where the number comes from, and the standard visit.
function _vsSavingsHTML(v) {
  const f = savingsFlag(v);
  if (!f) return '';
  const fmt = window.SpotdSavings.fmtSave;
  let src;
  if (f.tier === 'verified') {
    let host = '';
    try { host = f.source_url ? new URL(f.source_url).hostname.replace(/^www\./, '') : ''; } catch (e) {}
    src = `From the venue's own menu prices${host ? ` (${esc(host)})` : ''}.`;
  } else if (f.tier === 'listed') {
    src = `From the venue's listed deal: “${esc(f.line.length > 120 ? f.line.slice(0, 117) + '…' : f.line)}”`;
  } else {
    src = esc(_savingsTierNote(f));
  }
  const visit = f.food > 0 ? `${f.drinks} drinks + 1 appetizer` : `${f.drinks} drinks`;
  return `<div class="vs-save"><span class="st-chip st-chip--save${f.tier === 'estimate' ? ' st-chip--est' : ''}">${icn('tag', 12)}${esc(savingsFlagText(f))}</span>`
    + `<div class="vs-save-src">${src}</div>`
    + `<div class="vs-save-src">A typical visit (${visit}): about ${fmt(f.basket)} saved. Estimate.</div></div>`;
}
// Headline HTML: deal text (+ " · ends 6pm" while live). When the venue has
// no deal, the name is the headline and the caller skips the name line.
function cardHeadlineHTML(v, cls) {
  const deal = cardDealText(v);
  if (!deal) return '';
  const st = hhActive(v);
  const ends = st ? `<span class="card-deal-ends" data-ends-for="${v.id}"> · ends ${_fmtHHClock((hhNow().min + st.remaining) % 1440)}</span>` : '';
  return `<div class="${cls}">${esc(deal)}${ends}</div>`;
}
// Ticker keeps the visible countdowns fresh and drops just-ended venues from
// the focused "Happening now" view. Only runs while that view is active.
let _hhTicker = null;
function startHHTicker() { if (!_hhTicker) _hhTicker = setInterval(_hhTick, 30000); }
function stopHHTicker() { if (_hhTicker) { clearInterval(_hhTicker); _hhTicker = null; } }
function _hhTick() {
  _hhNowAt = 0; // force a fresh "now"
  let anyEnded = false;
  document.querySelectorAll('.hh-badge[data-vid], .st-chip--live[data-vid]').forEach(el => {
    const v = state.venues.find(x => x.id === el.dataset.vid);
    const r = v && hhActive(v);
    const txt = el.querySelector('.hh-badge-txt');
    if (!r) {
      anyEnded = true;
      el.classList.add('hh-badge--ended'); el.classList.remove('hh-badge--soon');
      if (txt) txt.textContent = 'Just ended';
      const lbl = el.querySelector('.st-chip-lbl'); if (lbl) lbl.textContent = 'Just ended';
      document.querySelectorAll(`[data-ends-for="${CSS.escape(String(el.dataset.vid))}"]`).forEach(x => x.remove());
    } else {
      if (txt) txt.textContent = 'Ends in ' + fmtHHRemaining(r.remaining);
      el.classList.toggle('hh-badge--soon', r.remaining <= 15);
    }
  });
  if (anyEnded && state.happeningNow) {
    // Drop the just-ended venues IN PLACE after the "Just ended" beat — a full
    // applyFilters() here rebuilt the whole grid (innerHTML) every 30s, often
    // mid-scroll.
    setTimeout(() => {
      if (!state.happeningNow) return;
      const endedIds = new Set();
      document.querySelectorAll('#cardsGrid .hh-badge--ended').forEach(b => { if (b.dataset?.vid) endedIds.add(String(b.dataset.vid)); const card = b.closest('[data-id]'); if (card) card.remove(); });
      state.filtered = state.filtered.filter(v => hhActive(v));
      // The batched "Show more" stash (_feedRest.parts) holds pre-built
      // HTML for venues beyond the first batch — purge ended venues
      // there too, or they resurrect inside the Happening-now view when
      // the next batch appends. If the stash empties, the guides rail +
      // footer take the sentinel's place (mirrors _feedShowMore).
      if (_feedRest && _feedRest.parts.length && endedIds.size) {
        _feedRest.parts = _feedRest.parts.filter(p => ![...endedIds].some(id => p.includes(`data-id="${id}"`)));
        if (!_feedRest.parts.length) {
          const btn = document.getElementById('feedMoreBtn');
          if (btn) btn.outerHTML = _feedRest.footer || '';
          if (_feedObserver) { _feedObserver.disconnect(); _feedObserver = null; }
          _feedRest = null;
        }
      }
      // Keep map markers in sync with the trimmed list (applyFilters rule).
      if (state.map && (state.view === 'map' || isTwoPane())) updateMapMarkers();
      else _mapMarkersStale();
      const rc = document.getElementById('resultsCount');
      if (rc) rc.textContent = `${state.filtered.length} happy hour${state.filtered.length === 1 ? '' : 's'} on right now`;
      if (!state.filtered.length) applyFilters(); // nothing left → render the empty state
    }, 1500);
  }
}
function toggleHappeningNow() {
  if (typeof haptic === 'function') haptic('light');
  state.happeningNow = !state.happeningNow;
  if (!state.happeningNow) state.endingSoon = false;
  document.getElementById('happeningToggle')?.classList.toggle('active', state.happeningNow);
  // This view forces "ends soonest" ordering no matter which sort pill is
  // selected — disable the pills so the UI can't imply the chosen sort is
  // in effect while the view is active.
  document.getElementById('sortFilters')?.classList.toggle('sort-disabled', state.happeningNow);
  if (state.happeningNow) { _hhNowAt = 0; startHHTicker(); track('happening_now_filter', { on: true }); }
  else { stopHHTicker(); }
  applyFilters(); updateChips(); updateClearBtn();
}
// Clear the "Happening now" view (used by the city-change / clear-all resets).
function resetHappeningNow() {
  state.happeningNow = false;
  state.endingSoon = false;
  stopHHTicker();
  document.getElementById('happeningToggle')?.classList.remove('active');
  document.getElementById('sortFilters')?.classList.remove('sort-disabled');
}

// ══════════════════════════════════════════════════════════
// NIGHT PLANNER — "Plan my night out" guided crawl builder
// ──────────────────────────────────────────────────────────
// A self-contained feature: the user picks neighborhood(s), how many stops,
// vibes, must-have amenities and a price feel; we score every venue in the
// current city (reusing the smart-search CONCEPT_MAP + amenity booleans + a
// quality nudge), pick the best N, order them into a walkable route
// (nearest-neighbor over the existing haversine), and render an itinerary with
// per-leg walking times, tap-to-open venue modals, a one-tap multi-stop Google
// Maps walking route, regenerate (shuffle) and share. No backend, no new
// tables — it runs entirely over the venues already loaded into state.
// ══════════════════════════════════════════════════════════

// Vibe chips → smart-search concept keys (see CONCEPT_MAP). Curated + friendly.
const NIGHT_VIBES = [
  { id: 'cocktail',  emoji: '🍸', label: 'Cocktails' },
  { id: 'dive',      emoji: '🍻', label: 'Dive bars' },
  { id: 'wine',      emoji: '🍷', label: 'Wine' },
  { id: 'beer',      emoji: '🍺', label: 'Beer & breweries' },
  { id: 'rooftop',   emoji: '🌅', label: 'Rooftop' },
  { id: 'club',      emoji: '🪩', label: 'Dancing' },
  { id: 'livemusic', emoji: '🎵', label: 'Live music' },
  { id: 'lounge',    emoji: '🛋️', label: 'Chill / lounge' },
  { id: 'sports',    emoji: '📺', label: 'Sports' },
  { id: 'mexican',   emoji: '🌮', label: 'Margaritas' },
  { id: 'date',      emoji: '💖', label: 'Date night' },
  { id: 'cheap',     emoji: '💸', label: 'Budget' },
];

const npState = { hoods: new Set(), stops: 3, vibes: new Set(), amenities: new Set(), price: 0, seed: 0, plan: [] };

function openNightPlanner() {
  if (typeof haptic === 'function') haptic('light');
  track('night_planner_open', { city: state.city?.slug || '' });
  _npRenderForm();
  openOverlay('nightPlannerOverlay');
}
function closeNightPlanner() { closeOverlay('nightPlannerOverlay'); }

// Neighborhoods present in the current city, with a live venue count.
function _npHoods() {
  const counts = {};
  for (const v of state.venues) { if (v.neighborhood) counts[v.neighborhood] = (counts[v.neighborhood] || 0) + 1; }
  // Busiest neighborhoods first (not alphabetical) — the top of a ~65-chip list
  // should be where the venues actually are. Ties break by name.
  return Object.keys(counts)
    .map(name => ({ name, count: counts[name] }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
const NP_HOODS_VISIBLE = 12;
function npShowAllHoods(btn) {
  if (typeof haptic === 'function') haptic('light');
  btn.closest('.np-chips')?.classList.add('np-chips--all');
  btn.remove();
}

function _npRenderForm() {
  const hoods = _npHoods();
  // Pass the index (not the raw name) to the handler — neighborhood names can
  // contain apostrophes/quotes that esc() turns into entities the HTML parser
  // decodes back, which would break an inline string arg.
  npState._hoodNames = hoods.map(h => h.name);
  // Top N by venue count up front; the long tail collapses behind "Show all"
  // (selected chips always stay visible).
  const hoodChips = hoods.map((h, i) =>
    `<button class="np-chip ${npState.hoods.has(h.name) ? 'active' : ''}${i >= NP_HOODS_VISIBLE && !npState.hoods.has(h.name) ? ' np-chip--more' : ''}" onclick="npToggleHood(${i},this)">${esc(h.name)} <span class="np-chip-n">${h.count}</span></button>`
  ).join('') + (hoods.length > NP_HOODS_VISIBLE
    ? `<button class="np-chip np-chip--showall" onclick="npShowAllHoods(this)">Show all ${hoods.length} ›</button>` : '');
  const late = hhNow().min >= 21 * 60;
  const vibeChips = NIGHT_VIBES.map(v =>
    `<button class="np-chip ${npState.vibes.has(v.id) ? 'active' : ''}" onclick="npToggleVibe('${v.id}',this)"><span class="np-chip-emoji">${v.emoji}</span> ${v.label}</button>`
  ).join('');
  const amenChips = AMENITIES.map(a =>
    `<button class="np-chip ${npState.amenities.has(a.key) ? 'active' : ''}" onclick="npToggleAmenity('${a.key}',this)"><span class="np-chip-emoji">${a.emoji}</span> ${a.label}</button>`
  ).join('');
  const stopsBtns = [2, 3, 4, 5].map(n =>
    `<button class="np-seg ${npState.stops === n ? 'active' : ''}" onclick="npSetStops(${n},this)">${n}</button>`
  ).join('');
  const priceBtns = [[0, 'Any'], [1, '$'], [2, '$$'], [3, '$$$']].map(([v, l]) =>
    `<button class="np-seg ${npState.price === v ? 'active' : ''}" onclick="npSetPrice(${v},this)">${l}</button>`
  ).join('');

  document.getElementById('nightPlannerBody').innerHTML = `
    <div class="np-head">
      <div class="np-title">🌙 Plan my night out</div>
      <div class="np-sub">Tell us the vibe in ${esc(state.city?.name || 'your city')} — we'll build the route.${late ? '<br><span class="np-late">🌃 Late-night mode — we\'ll favor spots that are open right now.</span>' : ''}</div>
    </div>
    <div class="np-scroll">
      <div class="np-section">
        <div class="np-label">Where to? <span class="np-hint">leave blank for anywhere</span></div>
        <div class="np-chips">${hoodChips || '<div class="np-empty">No neighborhoods yet</div>'}</div>
      </div>
      <div class="np-section">
        <div class="np-label">How many stops?</div>
        <div class="np-segs">${stopsBtns}</div>
      </div>
      <div class="np-section">
        <div class="np-label">Vibe <span class="np-hint">pick any</span></div>
        <div class="np-chips">${vibeChips}</div>
      </div>
      <div class="np-section">
        <div class="np-label">Must have <span class="np-hint">optional</span></div>
        <div class="np-chips">${amenChips}</div>
      </div>
      <div class="np-section">
        <div class="np-label">Price feel</div>
        <div class="np-segs">${priceBtns}</div>
      </div>
    </div>
    <div class="np-foot">
      <button class="np-build-btn" onclick="npBuild()">Build my night ✨</button>
    </div>`;
}

function npToggleHood(idx, btn) { if (typeof haptic === 'function') haptic('light'); const name = npState._hoodNames[idx]; if (name == null) return; npState.hoods.has(name) ? npState.hoods.delete(name) : npState.hoods.add(name); btn.classList.toggle('active'); }
function npToggleVibe(id, btn) { if (typeof haptic === 'function') haptic('light'); npState.vibes.has(id) ? npState.vibes.delete(id) : npState.vibes.add(id); btn.classList.toggle('active'); }
function npToggleAmenity(key, btn) { if (typeof haptic === 'function') haptic('light'); npState.amenities.has(key) ? npState.amenities.delete(key) : npState.amenities.add(key); btn.classList.toggle('active'); }
function npSetStops(n, btn) { if (typeof haptic === 'function') haptic('light'); npState.stops = n; btn.parentElement.querySelectorAll('.np-seg').forEach(b => b.classList.remove('active')); btn.classList.add('active'); }
function npSetPrice(v, btn) { if (typeof haptic === 'function') haptic('light'); npState.price = v; btn.parentElement.querySelectorAll('.np-seg').forEach(b => b.classList.remove('active')); btn.classList.add('active'); }

// Union the selected vibes' concept keywords/amenities into a search-style
// signal, then score a venue (reusing scoreVenueForSearch) + price + quality.
function _npVibeSignal() {
  const kw = new Set(), amen = new Set();
  for (const id of npState.vibes) {
    const c = CONCEPT_MAP[id];
    if (!c) continue;
    c.kw.forEach(k => kw.add(k));
    c.amen.forEach(a => amen.add(a));
  }
  return { qCompact: '', tokens: [], kw: [...kw], amen: [...amen] };
}

// Time-of-day awareness: a 10:30 PM plan shouldn't be built from 4–6pm happy
// hours at places that are already closed.
function _npTimeScore(v) {
  let s = 0;
  const open = venueOpenWindow(v);
  const { day, min } = hhNow();
  if (open === 'closed') return -30;
  if (open) {
    const isOpen = (min >= open.start && min < open.end) || (min + 1440 >= open.start && min + 1440 < open.end);
    s += isOpen ? 20 : -15;
  }
  if (hhActive(v)) s += 30;
  else if (parseHHWindows(v).some(w => w.days.has(day) && w.end <= 1440 && w.end <= min)) s -= 10; // HH already over today
  return s;
}
function _npScore(v, signal) {
  let score = 10; // base so a no-vibe plan still ranks by quality
  if (signal.kw.length || signal.amen.length) score += scoreVenueForSearch(v, signal);
  score += _npTimeScore(v);
  // Price feel — soft: reward a match, lightly nudge a mismatch, keep unknowns.
  if (npState.price && v.price_level != null) {
    if (v.price_level === npState.price) score += 14;
    else if (Math.abs(v.price_level - npState.price) === 1) score += 4;
    else score -= 4;
  }
  // Quality nudge.
  if (v.featured) score += 7;
  if (v.photo_url || (v.photo_urls && v.photo_urls.length)) score += 5;
  if (v.deals && v.deals.length) score += 3;
  if ((v.google_rating || 0) >= 4.3) score += 4;
  // Deterministic jitter keyed to the regenerate seed, for fresh shuffles.
  const h = ((String(v.id).split('').reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) ^ (npState.seed * 2654435761)) >>> 0);
  score += (h % 1000) / 1000 * 9;
  return score;
}

// Greedy nearest-neighbor route so the stops read as a walkable crawl. Starts
// from the user's location when known, else the highest-scored venue.
function _npOrderRoute(list) {
  if (list.length <= 2) return list;
  const remaining = list.slice();
  const route = [];
  let curLat = state.userLat, curLng = state.userLng;
  if (curLat == null) { route.push(remaining.shift()); curLat = route[0].lat; curLng = route[0].lng; }
  while (remaining.length) {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = haversine(curLat, curLng, remaining[i].lat, remaining[i].lng);
      if (d < bd) { bd = d; bi = i; }
    }
    const next = remaining.splice(bi, 1)[0];
    route.push(next);
    if (next.lat != null) { curLat = next.lat; curLng = next.lng; }
  }
  return route;
}

function npBuild() {
  if (typeof haptic === 'function') haptic('medium');
  const signal = _npVibeSignal();
  // Hard filters: neighborhood (if chosen) + every must-have amenity.
  let pool = state.venues.filter(v => !v.event_type);
  if (npState.hoods.size) pool = pool.filter(v => npState.hoods.has(v.neighborhood));
  if (npState.amenities.size) pool = pool.filter(v => [...npState.amenities].every(a => v[a]));
  // Score + rank.
  const scored = pool.map(v => [v, _npScore(v, signal)]).sort((a, b) => b[1] - a[1]);
  const n = Math.min(npState.stops, scored.length);
  let picks = scored.slice(0, Math.max(n, 0)).map(x => x[0]);
  // If multiple neighborhoods were chosen, spread the picks across them.
  if (npState.hoods.size > 1 && scored.length > n) {
    picks = _npSpreadHoods(scored, n);
  }
  npState.plan = _npOrderRoute(picks);
  track('night_planner_build', { stops: npState.plan.length, vibes: [...npState.vibes].join(','), hoods: npState.hoods.size, requested: npState.stops });
  _npRenderResults();
}

// Round-robin across the selected neighborhoods so a multi-hood plan visits
// each, filling any shortfall from the overall ranked list.
function _npSpreadHoods(scored, n) {
  const byHood = {};
  for (const [v, s] of scored) { (byHood[v.neighborhood] = byHood[v.neighborhood] || []).push(v); }
  const hoods = [...npState.hoods].filter(h => byHood[h]);
  const picks = [], used = new Set();
  let i = 0;
  while (picks.length < n && hoods.length) {
    const h = hoods[i % hoods.length];
    const list = byHood[h];
    const next = list && list.shift();
    if (next) { picks.push(next); used.add(next.id); }
    i++;
    if (i > n * 6) break; // safety
  }
  // Top up from the ranked list if any hood ran dry.
  for (const [v] of scored) { if (picks.length >= n) break; if (!used.has(v.id)) { picks.push(v); used.add(v.id); } }
  return picks;
}

// ~20 min per mile walking; show a friendly leg label.
function _npLeg(a, b) {
  if (a.lat == null || b.lat == null) return '';
  const mi = haversine(a.lat, a.lng, b.lat, b.lng);
  if (mi >= 1.4) return `🚕 ${mi.toFixed(1)} mi to next`;
  const min = Math.max(1, Math.round(mi * 20));
  return `🚶 ~${min} min walk to next`;
}

function _npMatchTag(v) {
  // Label the stop by what the place IS (its category) — a steakhouse tagged
  // "Cocktails" because that vibe was selected reads wrong. The vibe is the
  // fallback when the venue has no category.
  if (v.cuisine) return esc(v.cuisine);
  for (const vibe of NIGHT_VIBES) {
    if (!npState.vibes.has(vibe.id)) continue;
    const c = CONCEPT_MAP[vibe.id];
    const hay = _venueHay(v);
    if ((c.amen || []).some(a => v[a]) || (c.kw || []).some(k => hay.includes(k))) return `${vibe.emoji} ${vibe.label}`;
  }
  return v.cuisine ? esc(v.cuisine) : (v.neighborhood ? esc(v.neighborhood) : '');
}

function _npRenderResults() {
  const plan = npState.plan;
  if (!plan.length) {
    document.getElementById('nightPlannerBody').innerHTML = `
      <div class="np-head"><div class="np-title">No matches</div><div class="np-sub">Try fewer must-haves or another neighborhood.</div></div>
      <div class="np-foot"><button class="np-build-btn np-build-btn--ghost" onclick="npEditPlan()">← Adjust</button></div>`;
    return;
  }
  const stops = plan.map((v, i) => {
    const leg = i < plan.length - 1 ? _npLeg(v, plan[i + 1]) : '';
    const photo = v.photo_url || (v.photo_urls && v.photo_urls[0]);
    const deal = (v.deals && v.deals[0]) ? esc(v.deals[0]) : '';
    return `
      <div class="np-stop" onclick="npOpenStop('${v.id}')">
        <div class="np-stop-num">${i + 1}</div>
        <div class="np-stop-card">
          ${photo ? `<img class="np-stop-photo" src="${esc(optImg(photo, 240))}" data-raw="${esc(photo)}" alt="" loading="lazy" decoding="async" onerror="${IMG_FALLBACK}this.outerHTML='<div class=\\'np-stop-photo ph-art${_phCls(v)}\\"></div>'">` : `<div class="np-stop-photo ph-art${_phCls(v)}"></div>`}
          <div class="np-stop-body">
            <div class="np-stop-name">${esc(v.name)}</div>
            <div class="np-stop-meta">${_npMatchTag(v)}${v.neighborhood ? ` · ${esc(v.neighborhood)}` : ''}</div>
            ${deal ? `<div class="np-stop-deal">${deal}</div>` : ''}
          </div>
          <div class="np-stop-go">›</div>
        </div>
      </div>
      ${leg ? `<div class="np-leg">${leg}</div>` : ''}`;
  }).join('');

  document.getElementById('nightPlannerBody').innerHTML = `
    <div class="np-head">
      <div class="np-title">Your night out 🌙</div>
      <div class="np-sub">${plan.length} stop${plan.length === 1 ? '' : 's'}${npState.hoods.size ? ' · ' + [...npState.hoods].join(', ') : ''} — tap a spot for details.</div>
    </div>
    <div class="np-scroll np-results">${stops}</div>
    <div class="np-foot np-foot--results">
      <div class="np-foot-row">
        <button class="np-pill-btn" onclick="npEditPlan()">← Adjust</button>
        <button class="np-pill-btn" onclick="npRegenerate()">🔀 Shuffle</button>
        <button class="np-pill-btn" onclick="npSharePlan()">↗ Share</button>
      </div>
      ${plan.some(v => v.lat != null) ? `<button class="np-build-btn" onclick="npWalkingDirections()">🗺️ Get the route</button>` : ''}
    </div>`;
}

function npEditPlan() { if (typeof haptic === 'function') haptic('light'); _npRenderForm(); }
function npRegenerate() { npState.seed++; npBuild(); }
function npOpenStop(id) { if (typeof haptic === 'function') haptic('light'); openModal(id); } // venue modal is z-index 700, planner 690 → modal stacks on top

// One Google Maps walking route through every stop (origin = current location).
function npWalkingDirections() {
  if (typeof haptic === 'function') haptic('light');
  const pts = npState.plan.filter(v => v.lat != null && v.lng != null);
  if (!pts.length) return;
  const dest = `${pts[pts.length - 1].lat},${pts[pts.length - 1].lng}`;
  const waypoints = pts.slice(0, -1).map(v => `${v.lat},${v.lng}`).join('|');
  let url = `https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=${dest}`;
  if (waypoints) url += `&waypoints=${encodeURIComponent(waypoints)}`;
  track('night_planner_route', { stops: pts.length });
  window.open(url, '_blank');
}

function npSharePlan() {
  if (typeof haptic === 'function') haptic('light');
  const lines = npState.plan.map((v, i) => `${i + 1}. ${v.name}${v.neighborhood ? ' — ' + v.neighborhood : ''}`).join('\n');
  const msg = `My ${state.city?.name || ''} night out 🌙\n\n${lines}\n\nPlan yours on Spotd → https://www.spotd.biz`;
  track('night_planner_share', { stops: npState.plan.length });
  if (navigator.share) { navigator.share({ title: 'My Spotd night out', text: msg }).catch(() => {}); }
  else if (navigator.clipboard) { navigator.clipboard.writeText(msg).then(() => showToast('Plan copied to clipboard')).catch(() => {}); }
  else { window.open(`sms:?body=${encodeURIComponent(msg)}`, '_blank'); }
}

// ══════════════════════════════════════════════════════════
// SMART SEARCH — context / assumption aware, typo tolerant, ranked
// ──────────────────────────────────────────────────────────
// The search box is NOT a strict substring filter. We:
//  1. Expand the query through a CONCEPT_MAP so natural-language asks surface
//     the right venues even with no literal match — "dive bars" → dive-bar
//     cuisine, "speakeasy" → cocktail bars, "watch the game" → sports TV,
//     "date night" → cocktail/wine/rooftop, "cheap" → dive bars + $ deals.
//  2. Tokenize + singularize ("bars" → "bar") so plurals match.
//  3. Score every venue (name > full-phrase > token > concept > fuzzy) and rank
//     by relevance, so near-misses and typos still show, best match first.
// The matched haystack is name + neighborhood + cuisine + address + event_type
// + description + deals. Concept signals also lean on the amenity booleans.
// ══════════════════════════════════════════════════════════

// Generic connective / place words that carry no discriminating signal — the
// descriptive word ("dive", "wine", "sports") does the work, and the CONCEPT_MAP
// already handles the bar-type, so dropping these sharpens precision.
const SEARCH_STOP = new Set(['the','a','an','and','or','of','for','in','on','with','to','me','my','some','any','that','this','where','which','can','i','get','go','out','at','is','are','be','near','around','place','places','spot','spots','bar','bars','pub','pubs','restaurant','restaurants','venue','venues','somewhere','something','area','tonight']);

// Concept aliases → keyword/amenity expansion. Multi-word aliases match as a
// phrase against the cleaned query; single-word aliases match a (singularized)
// query token. `kw` = substrings to look for in the venue haystack; `amen` =
// venue amenity boolean columns that satisfy the concept.
const CONCEPT_MAP = {
  dive:      { aliases:['dive','divey','divebar','hole in the wall','holeinthewall'], kw:['dive bar','dive'], amen:[] },
  cocktail:  { aliases:['cocktail','mixology','mixologist','speakeasy','martini','craft cocktail'], kw:['cocktail'], amen:[] },
  wine:      { aliases:['wine','vino','winebar','vineyard','prosecco'], kw:['wine'], amen:[] },
  beer:      { aliases:['beer','brewery','brewpub','craft beer','ipa','draft','draught','ale','lager','pilsner'], kw:['brew','beer'], amen:[] },
  whiskey:   { aliases:['whiskey','whisky','scotch','bourbon'], kw:['whiskey','whisky'], amen:[] },
  sports:    { aliases:['sport','game','watch the game','watching the game','football','nfl','nba','basketball','baseball','soccer','ufc','fight','game day'], kw:['sports'], amen:['has_sports_tv'] },
  karaoke:   { aliases:['karaoke','sing','singing','singalong'], kw:['karaoke'], amen:['has_karaoke'] },
  trivia:    { aliases:['trivia','quiz','pub quiz'], kw:['trivia'], amen:['has_trivia'] },
  livemusic: { aliases:['live music','livemusic','band','gig','concert','dj','jazz','acoustic','music venue'], kw:['live music','music'], amen:['has_live_music'] },
  comedy:    { aliases:['comedy','standup','stand up','stand-up','comedian','laugh'], kw:['comedy'], amen:['has_comedy'] },
  bingo:     { aliases:['bingo'], kw:['bingo'], amen:['has_bingo'] },
  crawl:     { aliases:['bar crawl','pub crawl','crawl','bar hop','barhop','bar hopping'], kw:['dive bar','cocktail bar','sports bar','wine bar','pub','brewery','taproom','tavern','saloon','lounge'], amen:[] },
  dog:       { aliases:['dog','pup','puppy','doggo','dog friendly','dogfriendly','pet','pet friendly','pets'], kw:['dog'], amen:['is_dog_friendly'] },
  rooftop:   { aliases:['rooftop','roof top','roof deck','skyline','view','scenic'], kw:['rooftop','view'], amen:[] },
  patio:     { aliases:['patio','outdoor','outdoors','outside','al fresco','alfresco','garden','terrace','sunny'], kw:['patio','outdoor','outside'], amen:[] },
  beach:     { aliases:['beach','beachfront','oceanfront','waterfront','ocean','seaside','by the water','on the water'], kw:['beach','ocean','waterfront'], amen:[] },
  tiki:      { aliases:['tiki','tropical','island','polynesian'], kw:['tiki'], amen:[] },
  irish:     { aliases:['irish','gastropub','public house'], kw:['irish','pub','gastropub'], amen:[] },
  lounge:    { aliases:['lounge','chill','chilled','relaxed','lowkey','low key','low-key','cozy','cosy','mellow','quiet'], kw:['lounge'], amen:[] },
  club:      { aliases:['club','nightclub','dance','dancing','party','late night','rave','edm'], kw:['club','nightclub','dance'], amen:[] },
  mexican:   { aliases:['mexican','margarita','marg','margs','taco','tequila','mezcal','cantina'], kw:['mexican','margarita','taco','tequila'], amen:[] },
  italian:   { aliases:['italian','pasta','pizza','aperitivo','negroni'], kw:['italian','pizza','pasta'], amen:[] },
  asian:     { aliases:['sushi','japanese','sake','ramen','izakaya','nigiri','asian','thai','vietnamese','korean'], kw:['japanese','sushi','asian','vietnamese'], amen:[] },
  seafood:   { aliases:['seafood','oyster','raw bar','fish'], kw:['seafood','oyster'], amen:[] },
  date:      { aliases:['date','date night','datenight','romantic','romance','intimate','first date'], kw:['cocktail','wine','rooftop'], amen:[] },
  fancy:     { aliases:['fancy','upscale','classy','elegant','fine dining','swanky','posh','high end','high-end','sophisticated'], kw:['cocktail','wine','rooftop','lounge'], amen:[] },
  cheap:     { aliases:['cheap','cheapest','budget','affordable','inexpensive','deal','steal','bargain','college','student'], kw:['dive','$'], amen:[] },
  happy:     { aliases:['happy hour','happyhour','drink special','drink specials','specials'], kw:['happy hour'], amen:['has_happy_hour'] }
};

// "bars" → "bar", "breweries" → "brewery", "tacos" → "taco".
function _singular(w) {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && w.endsWith('ses')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

// Bounded Levenshtein: true iff edit distance(a,b) <= max. Early-exits so it's
// cheap to run against a venue's token set for typo tolerance.
function _levLE(a, b, max) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return false; // whole row already over budget
    prev = cur;
  }
  return prev[b.length] <= max;
}

// Parse the raw query into { tokens, concept keywords, concept amenities }.
function parseSearchQuery(raw) {
  const q = (raw || '').toLowerCase().trim();
  const qCompact = q.replace(/[^a-z0-9$ ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const tokens = [];
  for (const t of qCompact.split(' ')) {
    if (!t || SEARCH_STOP.has(t)) continue;
    const s = _singular(t);
    if (s.length >= 2 && !SEARCH_STOP.has(s)) tokens.push(s);
  }
  const kw = new Set(), amen = new Set();
  for (const key in CONCEPT_MAP) {
    const c = CONCEPT_MAP[key];
    let hit = false;
    for (const a of c.aliases) {
      if (a.indexOf(' ') >= 0 || a.indexOf('-') >= 0) { if (qCompact.includes(a) || q.includes(a)) hit = true; }
      else if (tokens.includes(_singular(a))) hit = true;
      if (hit) break;
    }
    if (hit) { c.kw.forEach(k => kw.add(k)); c.amen.forEach(x => amen.add(x)); }
  }
  return { qCompact, tokens, kw: [...kw], amen: [...amen] };
}

// Lazily build + cache the searchable haystack and token set on the venue.
function _venueHay(v) {
  if (v._searchHay == null) {
    v._searchHay = [v.name, v.neighborhood, v.cuisine, v.address, v.event_type, v.description, ...(v.deals || [])]
      .filter(Boolean).join(' ').toLowerCase();
    v._searchToks = [...new Set(v._searchHay.replace(/[^a-z0-9$ ]+/g, ' ').split(/\s+/).filter(w => w.length >= 3))];
  }
  return v._searchHay;
}

// Relevance score for a venue against a parsed query. 0 = no match (dropped).
function scoreVenueForSearch(v, ps) {
  const hay = _venueHay(v);
  const name = (v.name || '').toLowerCase();
  let score = 0;
  if (ps.qCompact.length >= 2) {
    if (name === ps.qCompact) score += 140;
    else if (name.startsWith(ps.qCompact)) score += 80;
    else if (name.includes(ps.qCompact)) score += 55;
    if (ps.tokens.length > 1 && hay.includes(ps.qCompact)) score += 30;
  }
  for (const t of ps.tokens) {
    if (name.includes(t)) score += 18;
    else if (hay.includes(t)) score += 12;
    else {
      const max = t.length >= 7 ? 2 : (t.length >= 4 ? 1 : 0);
      if (max > 0) {
        for (const wt of v._searchToks) { if (_levLE(t, wt, max)) { score += 6; break; } }
      }
    }
  }
  for (const k of ps.kw) { if (hay.includes(k)) score += 11; }
  for (const a of ps.amen) { if (v[a]) score += 15; }
  return score;
}

function applyFilters() {
  // state.venues doesn't hold this city's rows (still loading, or the load
  // failed): leave the loader / error on screen. Filtering would paint the
  // previous city's spots, or "No spots found" over a failed load.
  if (state.city && state._venuesCity !== state.city.slug) return;
  const search = (document.getElementById('searchBox')?.value || '').toLowerCase().trim();
  state.filters.search = search;
  const parsedSearch = search ? parseSearchQuery(search) : null;

  // Events are never shown as standalone cards. They surface on their venue
  // (card chips + the "Events at this venue" modal section), so the grid and
  // map show venues only.
  const pool = state.venues;

  state.filtered = pool.filter(v => {
    const { day, area, type, amenities } = state.filters;
    const isEvent = !!v.event_type;

    if (day && !(v.days || []).includes(day)) return false;
    if (area && v.neighborhood !== area) return false;
    if (type) {
      const t = type.toLowerCase();
      const cat = MAP_CATEGORIES[t];
      if (cat) {
        // Map category chips (Beer / Wine / Cocktails / Food): match the deal
        // lines + cuisine, not the venue name (a "Wine Bar" name with only
        // beer deals isn't a wine deal).
        if (!cat.re.test([v.cuisine, ...(v.deals || [])].join(' '))) return false;
      } else {
        const haystack = [v.name, v.neighborhood, v.cuisine, v.event_type, ...(v.deals || [])].join(' ').toLowerCase();
        if (!haystack.includes(t)) return false;
      }
    }
    if (amenities && amenities.length) {
      for (const amenity of amenities) {
        const amenityDef = AMENITY_MAP.get(amenity);
        if (isEvent) {
          if (!amenityDef?.eventType || v.event_type !== amenityDef.eventType) return false;
        } else {
          if (!v[amenity]) return false;
        }
      }
    }
    if (state.favFilterOn && !isFavorite(v.id)) return false;
    if (state.happeningNow) {
      const live = hhActive(v);
      if (!live) return false;
      if (state.endingSoon && live.remaining > CC_ENDING_SOON_MIN) return false;
    }
    return true;
  });

  // Smart search ranks the hard-filtered survivors by relevance (concept-aware
  // + typo tolerant) and drops zero-score venues. When active, it owns the order
  // (relevance, then featured/rating tiebreak) — the normal sort block is skipped.
  // A query with no usable tokens (a single letter, or only stopwords) used to
  // score every venue 0 and empty the list on the first keystroke. Single
  // letters now do a plain name/word-prefix match; stopword-only queries are
  // treated as no query at all.
  const bareSearch = !!parsedSearch && !parsedSearch.tokens.length && !parsedSearch.kw.length && !parsedSearch.amen.length;
  const searchRanked = !!parsedSearch && !bareSearch;
  if (bareSearch && parsedSearch.qCompact.length === 1) {
    const c = parsedSearch.qCompact;
    state.filtered = state.filtered.filter(v => {
      const n = (v.name || '').toLowerCase();
      return n.startsWith(c) || n.split(/\s+/).some(w => w.startsWith(c));
    });
  }
  if (searchRanked) {
    const scored = [];
    for (const v of state.filtered) {
      const s = scoreVenueForSearch(v, parsedSearch);
      if (s > 0) scored.push([v, s]);
    }
    // Exact/prefix name-match short-circuit: a multi-token query that exactly
    // (140) or prefix-matches (80) a venue name is a name lookup, not a concept
    // browse. Without this, "12 fox beer co" keeps 459/551 venues because OR
    // substring scoring lets generic fragments ("co", "beer") match nearly
    // everything. Single-token concept queries ("tacos", "beer") are untouched.
    let maxScore = 0;
    for (const [, s] of scored) if (s > maxScore) maxScore = s;
    const nameLookup = maxScore >= 80 && parsedSearch.tokens.length >= 2;
    const ranked = nameLookup ? scored.filter(([, s]) => s >= 55) : scored;
    // Spotd Pro venues lead the results they genuinely match. A search for a
    // spot by name still puts that spot first (score 80+), and a typo-level
    // match (under 11) is never lifted.
    // Typing a neighborhood's name asks for the neighborhood, not for a spot
    // whose name starts with it.
    const hoodSearch = pool.some(v => (v.neighborhood || '').toLowerCase() === search);
    const lift = ([v, s]) => s >= 80 && !hoodSearch ? 2 : (isProVenue(v) && s >= 11 ? 1 : 0);
    ranked.sort((a, b) => {
      const l = lift(b) - lift(a);
      if (l) return l;
      if (b[1] !== a[1]) return b[1] - a[1];
      const fa = a[0].featured ? 1 : 0, fb = b[0].featured ? 1 : 0;
      if (fb !== fa) return fb - fa;
      const ra = a[0].google_rating || 0, rb = b[0].google_rating || 0;
      if (rb !== ra) return rb - ra;
      return (a[0].name || '').localeCompare(b[0].name || '');
    });
    state.filtered = ranked.map(x => x[0]);
    state._proLed = ranked.some(r => lift(r) === 1);
  } else state._proLed = false;

  // Sort
  if (searchRanked) {
    // Already ranked by relevance above — leave the order intact.
  } else if (state.happeningNow) {
    // Most urgent first — whose happy hour ends soonest.
    state.filtered.sort((a, b) => {
      const ra = hhActive(a), rb = hhActive(b);
      return (ra ? ra.remaining : Infinity) - (rb ? rb.remaining : Infinity);
    });
  } else if (state.sort === 'distance' && state.userLat !== null) {
    // Pin featured venues to the top, then sort by distance within each group
    state.filtered.sort((a, b) => {
      if (a.featured && !b.featured) return -1;
      if (!a.featured && b.featured) return 1;
      const da = haversine(state.userLat, state.userLng, a.lat, a.lng);
      const db = haversine(state.userLat, state.userLng, b.lat, b.lng);
      return da - db;
    });
  } else if (state.sort === 'distance') {
    // Nearest requested but no location fix yet — the locating window:
    // _activateNearest()/setSort() set state.sort='distance' BEFORE
    // geolocation resolves, and any applyFilters() in that window (search
    // keystroke, filter chip, Happening-now toggle) used to fall through
    // to the Featured branch below and FILTER the feed to featured
    // venues only. Fall back to A-Z over the full pool (the same
    // fallback _defaultToAZ uses) until a fix arrives.
    state.filtered.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  } else if (state.sort === 'name') {
    state.filtered.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  } else if (state.sort === 'savings') {
    // Biggest savings (Items 16–17): tonight's venues ranked by their visit
    // saving. Venue-specific numbers (verified menu prices, then listed deal
    // text) rank first; city-average estimates follow. Venues with no happy
    // hour left today drop out.
    const ranked = [];
    for (const v of state.filtered) { const f = savingsFlag(v); if (f) ranked.push([v, f]); }
    const est = f => f.tier === 'estimate' ? 1 : 0;
    ranked.sort((a, b) => (est(a[1]) - est(b[1])) || (b[1].basket - a[1].basket) || ((b[1].live ? 1 : 0) - (a[1].live ? 1 : 0)) || (a[1].start - b[1].start) || (a[0].name || '').localeCompare(b[0].name || ''));
    state.filtered = ranked.map(x => x[0]);
  } else {
    // Featured: only show venues/events marked as featured
    state.filtered = state.filtered.filter(v => v.featured);
    state.filtered.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }

  // A neighborhood's list leads with its Spotd Pro venues, whatever the sort;
  // everyone else keeps the order above. "Biggest savings" is left alone: it is
  // a ranking of prices. The results line says when this happened.
  const byArea = !!state.filters.area && !searchRanked && state.sort !== 'savings';
  if (byArea && state.filtered.some(isProVenue)) {
    state.filtered = [...state.filtered.filter(isProVenue), ...state.filtered.filter(v => !isProVenue(v))];
    state._proLed = true;
  }

  renderCards();
  _fsUpdateCount();
  if (_cc.open) _ccRenderResults();
  // Keep the map markers in sync whenever the map is on screen — either the
  // toggled map view (mobile) or the always-on desktop two-pane right pane.
  if (state.map && (state.view === 'map' || isTwoPane())) updateMapMarkers();
  else _mapMarkersStale();
  const rc = document.getElementById('resultsCount');
  if (rc) {
    // Slim header (2026-12-10): ONE quiet meta line. With no filter on it's
    // "718 venues" (not "718 of 718"); on the Tonight home it also carries the
    // "● Live now" lead-in that used to be the first row's own label line.
    const n = state.filtered.length;
    rc.textContent = state.happeningNow
      ? `${n} happy hour${n === 1 ? '' : 's'} on right now`
      : (n === pool.length ? `${n} venue${n === 1 ? '' : 's'}` : `${n} of ${pool.length} venues`);
    _syncResultsLive();
    // Say what the list is actually sorted by: "Happening now" forces
    // ends-soonest ordering no matter which sort pill is selected. At zero
    // results the suffix is nonsense ("0 happy hours on right now · ending
    // soonest" — live 2026-10-21 + 2026-10-27), so only claim it when
    // there is a list to be sorted.
    if (state.happeningNow && state.filtered.length) {
      rc.insertAdjacentHTML('beforeend', '<span class="results-sort"> · ending soonest</span>');
    } else if (!searchRanked && state.sort === 'savings' && state.filtered.length) {
      rc.insertAdjacentHTML('beforeend', '<span class="results-sort"> · biggest savings tonight</span>');
    } else if (!searchRanked && state.sort === 'distance' && state.userLat != null) {
      // Nearest is the default sort but nothing said so (and cards reorder once
      // location resolves) — caption it.
      rc.insertAdjacentHTML('beforeend', '<span class="results-sort"> · nearest first</span>');
    }
    if (state._proLed) rc.insertAdjacentHTML('beforeend', '<span class="results-sort"> · Pro spots lead</span>');
  }
}
// ── SORT & GEO ────────────────────────────────────────
// Native-first geolocation. Inside the Capacitor shell, navigator.geolocation
// makes WKWebView show a SECOND browser-style "www.spotd.biz would like to use
// your current location" dialog on top of the native permission the app
// already holds (and "Don't Allow" there is remembered per-origin). The
// Capacitor Geolocation plugin routes through CLLocationManager instead.
// Falls back to the web API on the website or in an app build that doesn't
// ship @capacitor/geolocation.
function _getCurrentPosition(onOk, onErr, opts) {
  const plugin = _isCapacitorNative() && window.Capacitor?.Plugins?.Geolocation;
  if (plugin && typeof plugin.getCurrentPosition === 'function') {
    plugin.getCurrentPosition({ enableHighAccuracy: false, timeout: opts?.timeout || 6000, maximumAge: opts?.maximumAge || 60000 })
      .then(pos => onOk(pos))
      .catch(err => { if (onErr) onErr(err); });
    return;
  }
  if (!navigator.geolocation) { if (onErr) onErr(new Error('Geolocation unsupported')); return; }
  navigator.geolocation.getCurrentPosition(onOk, onErr, opts);
}
function _isIOSDevice() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
function haversine(lat1, lng1, lat2, lng2) {
  if (lat2 == null || lng2 == null) return Infinity;
  const R = 3958.8; // miles
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180) * Math.cos(lat2*Math.PI/180) * Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

// Venue photos are hotlinked from ~600 third-party hosts at whatever size the
// venue uploaded (25MB originals exist). On iOS the decoded bitmap costs RAM
// proportional to the SOURCE pixels, not the 110px box it's drawn in — the
// memory class behind the WKWebView crashes. Route them through Vercel Image
// Optimization (resized, AVIF/WebP, edge-cached; `images` in vercel.json).
// IMG_FALLBACK: if the optimizer can't serve one (unsupported source, plan
// limit, local dev) the <img> falls back to the raw URL before giving up.
const IMG_OPT_ENABLED = /(^|\.)spotd\.biz$/.test(location.hostname);
// MUST equal `images.sizes` in vercel.json: the optimizer 400s
// (INVALID_IMAGE_OPTIMIZE_REQUEST) any other w. Callers pass the size they
// want; it's rounded UP to the next allowed size here, never sent raw.
const IMG_SIZES = [240, 320, 640, 960, 1080, 1280];
function imgSize(w) {
  w = Number(w) || 320;
  return IMG_SIZES.find(s => s >= w) || IMG_SIZES[IMG_SIZES.length - 1];
}
function optImg(url, w) {
  if (!url || !IMG_OPT_ENABLED || !/^https?:\/\//i.test(url)) return url;
  return `/_vercel/image?url=${encodeURIComponent(url)}&w=${imgSize(w)}&q=72`;
}
const IMG_FALLBACK = "if(this.dataset.raw&&this.src!==this.dataset.raw){this.src=this.dataset.raw;return;}";

// "0.4 mi" for the card meta line — only when the feed is actually sorted by
// distance and we have a fix, so the default sort isn't silently implied.
function cardDistance(v) {
  if (state.sort !== 'distance' || state.userLat == null || v.lat == null) return '';
  return fmtDistance(haversine(state.userLat, state.userLng, v.lat, v.lng));
}
function fmtDistance(miles) {
  if (miles === Infinity || miles == null) return '';
  if (miles < 0.1) return 'Here';
  if (miles < 10) return miles.toFixed(1) + ' mi';
  return Math.round(miles) + ' mi';
}

function setSort(val, btn) {
  if(typeof haptic==='function')haptic('light');
  state.sort = val;
  document.querySelectorAll('#sortFilters .pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');

  if (val === 'distance') {
    btn.innerHTML = `${ICN.pin} Locating…`;
    btn.disabled = true;
    _getCurrentPosition(
      pos => {
        state.userLat = pos.coords.latitude;
        state.userLng = pos.coords.longitude;
        localStorage.setItem('spotd-location-granted', 'yes');
        localStorage.removeItem('spotd-location-deny-count');
        try { localStorage.setItem('spotd-user-location', JSON.stringify({ lat: state.userLat, lng: state.userLng, at: Date.now() })); } catch(e) {}
        btn.innerHTML = `${ICN.pin} Nearest`;
        btn.disabled = false;
        applyFilters();
      },
      err => {
        showToast('Location access denied — enable in browser settings');
        state.sort = 'default';
        btn.innerHTML = `${ICN.pin} Nearest`;
        btn.disabled = false;
        document.getElementById('sort-default')?.classList.add('active');
        btn.classList.remove('active');
      },
      { timeout: 8000 }
    );
  } else {
    applyFilters();
  }
}

// Filters is a slide-up bottom sheet (filters overhaul, 2026-12-08): same
// overlay/sheet pattern and motion tokens as the venue sheet (.ovl-slide),
// swipe-down + backdrop tap + Done close it. state.filtersOpen mirrors it.
// ══════════════════════════════════════════════════════════
// CONCIERGE — Stage 1 (2026-12-08)
// The header search bar became a floating spyglass bubble (Discover/Tonight
// only, above the tab bar) that opens a slide-up search sheet. The sheet holds
// the SAME #searchBox input the header had, so every search path (applyFilters,
// chips row, clear-all, city change) is unchanged and results match 1:1.
// Quick chips run as filters. Every query is logged to analytics_events as
// `concierge_query` (tag 'concierge': raw text, source surface, results count).
// ══════════════════════════════════════════════════════════
const CC_ENDING_SOON_MIN = 60;
const CC_LOG_IDLE_MS = 1200;
const CC_RESULTS_SHOWN = 6;
const CC_CHIPS = [
  { key: 'hh_now',      label: 'Happy hour now' },
  { key: 'ending_soon', label: 'Ending soon' },
  { key: 'rooftop',     label: 'Rooftop',    q: 'rooftop' },
  { key: 'live_music',  label: 'Live music', q: 'live music' },
  { key: 'bar_crawl',   label: 'Bar crawl',  q: 'bar crawl' },
];
const _cc = { open: false, surface: 'discover', logTimer: null, lastLogged: '' };

function _ccSurface() {
  if (isTwoPane()) return 'discover_desktop';
  if (state.view === 'map') return 'map';
  return _isTonightHomeView() ? 'tonight' : 'discover';
}
// Bubble shows only while the Discover/Tonight screen is the one on screen.
// Other tabs, sub-pages and sheets sit above it (z-index), so they cover it.
function _ccSync() {
  const b = document.getElementById('ccBubble');
  if (!b) return;
  if (b.parentNode !== document.body) document.body.appendChild(b);
  const app = document.getElementById('appPage');
  const on = !!state.city && !!app && app.style.display !== 'none';
  b.classList.toggle('cc-bubble--on', on);
  const onMap = on && state.view === 'map' && !isTwoPane();
  b.classList.toggle('cc-bubble--map', onMap);
  b.setAttribute('aria-hidden', on ? 'false' : 'true');
  b.tabIndex = on ? 0 : -1;
  // Map view: docked beside the recenter button, riding on top of the map's
  // bottom sheet (_msPlaceControls) so it never covers the sheet.
  if (!onMap) {
    b.style.bottom = ''; b.style.right = ''; b.style.transform = ''; b.style.transition = '';
    b.classList.remove('map-ctl--hidden');
  } else if (typeof _msPlaceControls === 'function') {
    requestAnimationFrame(() => _msPlaceControls(false)); setTimeout(() => _msPlaceControls(false), 400);
  }
}
function openConcierge(from) {
  if (!state.city) return;
  if (typeof haptic === 'function') haptic('light');
  const ov = document.getElementById('ccOverlay');
  if (!ov) return;
  if (ov.parentNode !== document.body) document.body.appendChild(ov);
  _cc.surface = _ccSurface();
  _cc.open = true;
  _ccRenderChips();
  _ccRenderResults();
  openOverlay('ccOverlay');
  track('concierge_opened', { surface: _cc.surface, from: from || 'bubble' });
  setTimeout(() => { if (_cc.open) document.getElementById('searchBox')?.focus({ preventScroll: true }); }, 420);
}
function closeConcierge() { _ccClose(false); }
function _ccClose(silent) {
  _ccFlushLog();
  _cc.open = false;
  const ov = document.getElementById('ccOverlay');
  if (!ov || !ov.classList.contains('open')) return;
  if (!silent && typeof haptic === 'function') haptic('light');
  closeOverlay('ccOverlay');
}
function _ccChipOn(c) {
  if (c.key === 'hh_now') return !!state.happeningNow && !state.endingSoon;
  if (c.key === 'ending_soon') return !!state.happeningNow && !!state.endingSoon;
  const q = (document.getElementById('searchBox')?.value || '').trim().toLowerCase();
  return q === c.q;
}
function _ccRenderChips() {
  const row = document.getElementById('ccChips');
  if (!row) return;
  row.innerHTML = CC_CHIPS.map(c => {
    const on = _ccChipOn(c);
    return `<button type="button" class="cc-chip${on ? ' cc-chip--on' : ''}" aria-pressed="${on}" onclick="ccChip('${c.key}')">${c.key === 'hh_now' || c.key === 'ending_soon' ? '<span class="cc-chip-dot" aria-hidden="true"></span>' : ''}${esc(c.label)}</button>`;
  }).join('');
}
function ccChip(key) {
  const c = CC_CHIPS.find(x => x.key === key);
  if (!c) return;
  if (typeof haptic === 'function') haptic('light');
  const wasOn = _ccChipOn(c);
  if (key === 'hh_now' || key === 'ending_soon') {
    const wantEnding = key === 'ending_soon';
    if (wasOn) { resetHappeningNow(); applyFilters(); updateChips(); updateClearBtn(); }
    else {
      state.endingSoon = wantEnding;
      if (!state.happeningNow) toggleHappeningNow();   // sets ticker + applies
      else { applyFilters(); updateChips(); updateClearBtn(); }
    }
  } else {
    const input = document.getElementById('searchBox');
    if (input) input.value = wasOn ? '' : c.q;
    clearTimeout(_searchTimer);
    applyFilters(); updateChips(); updateDot(); updateClearBtn();
  }
  _ccRenderChips();
  if (!wasOn) _ccLog(c.q || c.label, 'chip', key);
}
// Typed queries are logged once the user pauses (not per keystroke).
function ccOnInput() {
  debounceSearch();
  _ccRenderChips();
  clearTimeout(_cc.logTimer);
  _cc.logTimer = setTimeout(_ccFlushLog, CC_LOG_IDLE_MS);
}
function _ccFlushLog() {
  clearTimeout(_cc.logTimer); _cc.logTimer = null;
  const q = (document.getElementById('searchBox')?.value || '').trim();
  if (q.length < 2 || q === _cc.lastLogged) return;
  // Make sure the count reflects this exact text, not a still-pending debounce.
  if ((state.filters.search || '') !== q.toLowerCase()) { clearTimeout(_searchTimer); applyFilters(); updateChips(); updateDot(); }
  _ccLog(q, 'typed');
}
function _ccLog(q, source, chip) {
  if (source === 'typed' || q === (document.getElementById('searchBox')?.value || '').trim()) _cc.lastLogged = q;
  const props = {
    tag: 'concierge',
    q: String(q || '').slice(0, 200),
    source,                         // 'typed' | 'chip'
    surface: _cc.surface,           // tonight | discover | map | discover_desktop
    results: (state.filtered || []).length,
    city: state.city?.slug || '',
    platform: (typeof _trackPlatform === 'function') ? _trackPlatform() : 'web',
  };
  if (chip) props.chip = chip;
  // Raw text goes to our own analytics_events only (never to GA).
  try { if (typeof captureEvent === 'function') captureEvent('concierge_query', props); } catch (e) {}
}
function ccClearQuery() {
  const input = document.getElementById('searchBox');
  if (!input) return;
  input.value = '';
  clearTimeout(_searchTimer);
  applyFilters(); updateChips(); updateDot(); updateClearBtn();
  _ccRenderChips();
  input.focus({ preventScroll: true });
}
function ccOpenResult(id) {
  _ccClose(true);
  setTimeout(() => openModal(id, 'venue'), 180);
}
function ccShowAll() {
  _ccClose(false);
  window.scrollTo({ top: 0, behavior: 'smooth' });
  document.getElementById('listView')?.scrollTo({ top: 0, behavior: 'smooth' });
}
function _ccRowHTML(v) {
  const live = hhActive(v);
  const deal = typeof cardDealText === 'function' ? cardDealText(v) : '';
  const meta = live
    ? `<span class="cc-live"><span class="cc-chip-dot" aria-hidden="true"></span>Happy hour · ${esc(fmtHHRemaining(live.remaining))} left</span>`
    : esc(deal || v.cuisine || '');
  return `<button type="button" class="cc-row" onclick="ccOpenResult('${v.id}')">
    ${_pfThumbHTML(v.id, v, _PF_PIN)}
    <span class="cc-row-text">
      <span class="cc-row-name">${esc(v.name || '')}${proBadgeHTML(v)}</span>
      <span class="cc-row-meta">${[esc(v.neighborhood || ''), meta].filter(Boolean).join('<span class="cc-sep" aria-hidden="true">·</span>')}</span>
    </span>
  </button>`;
}
function _ccRenderResults() {
  const box = document.getElementById('ccResults');
  const all = document.getElementById('ccShowAll');
  const clr = document.getElementById('ccClear');
  if (!box) return;
  const q = (document.getElementById('searchBox')?.value || '').trim();
  if (clr) clr.hidden = !q;
  const active = !!q || !!state.happeningNow;
  if (!active) {
    box.innerHTML = `<div class="cc-hint">Type a spot, a neighborhood or a vibe — or tap a quick pick.</div>`;
    if (all) all.hidden = true;
    return;
  }
  const list = state.filtered || [];
  const n = list.length;
  if (!n) {
    box.innerHTML = `<div class="cc-hint">${state.happeningNow && !q
      ? (state.endingSoon ? 'No happy hours ending in the next hour.' : 'No happy hours on right now.')
      : `Nothing matches “${esc(q)}” in ${esc(state.city?.name || 'this city')}. Try another word.`}</div>`;
    if (all) all.hidden = true;
    return;
  }
  const label = q ? (state._proLed ? 'Best matches · Pro spots lead' : 'Best matches') : (state.endingSoon ? 'Ending within the hour' : 'Happy hour on now');
  box.innerHTML = `<div class="cc-results-head">${label}<span class="cc-count">${n} spot${n === 1 ? '' : 's'}</span></div>`
    + list.slice(0, CC_RESULTS_SHOWN).map(_ccRowHTML).join('');
  _pfHydrateThumbs(box);
  if (all) { all.hidden = false; all.textContent = n > CC_RESULTS_SHOWN ? `Show all ${n} on the feed` : 'Show on the feed'; }
}

function toggleFilters() {
  const ov = document.getElementById('filterOverlay');
  if (ov && ov.classList.contains('open')) closeFilters(); else openFilters();
}
function openFilters() {
  if (typeof haptic === 'function') haptic('light');
  const ov = document.getElementById('filterOverlay');
  if (!ov) return;
  // Fixed overlays must not sit under a transformed / backdrop-filtered
  // ancestor (it would become their containing block): live under <body>.
  if (ov.parentNode !== document.body) document.body.appendChild(ov);
  syncFilterControls();
  _fsRenderCities();
  _fsUpdateCount();
  const sheet = document.getElementById('filterPanel');
  if (sheet) sheet.scrollTop = 0;
  state.filtersOpen = true;
  document.getElementById('filterToggle').classList.add('active');
  openOverlay('filterOverlay');
  track('filters_opened');
}
function closeFilters() { _closeFilterSheet(false); }
// Slim header (2026-12-10): on phones the city picker is the TOP section of the
// Filters sheet (the header pill is desktop-only). Same cities, same
// selectCity() path as the pill's dropdown; the current city is checked.
function _fsRenderCities() {
  const el = document.getElementById('fsCityChips');
  if (!el) return;
  el.innerHTML = CITIES.filter(c => c.active).map(c => {
    const on = state.city?.slug === c.slug;
    return `<button type="button" class="pill fs-city-chip${on ? ' active' : ''}" role="radio" aria-checked="${on}" data-slug="${c.slug}" onclick="fsPickCity(this.dataset.slug)">`
      + (on ? '<svg class="fs-city-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>' : '')
      + `${esc(c.name)}</button>`;
  }).join('');
}
function fsPickCity(slug) {
  const c = CITIES.find(x => x.slug === slug);
  if (!c) return;
  if (state.city?.slug === slug) { closeFilters(); return; }
  track('city_switched', { from: state.city?.slug || null, to: slug, via: 'filters_sheet' });
  _closeFilterSheet(true);
  selectCity(c.slug, c.name, c.state_code);
}
function _closeFilterSheet(silent) {
  const ov = document.getElementById('filterOverlay');
  state.filtersOpen = false;
  document.getElementById('filterToggle')?.classList.toggle('active', !!(state.filters.day || state.filters.area || state.filters.type || state.filters.amenities.length || state.favFilterOn));
  if (!ov || !ov.classList.contains('open')) return;
  if (!silent && typeof haptic === 'function') haptic('light');
  closeOverlay('filterOverlay');
}

// ── CARDS ──────────────────────────────────────────────
let _renderCardsRaf = null;
// "● Live now · " lead-in on the results line — only on the Tonight home and
// only while its Live now row has venues (that row's own label is then
// sr-only, so the two former meta lines read as one). Runs after every render,
// because renderCards is rAF-deferred and decides the live row.
function _syncResultsLive() {
  const rc = document.getElementById('resultsCount');
  if (!rc) return;
  const on = !state.happeningNow && _isTonightHomeView() && !!(_homeRows.live && _homeRows.live.length);
  const lead = rc.querySelector('.results-live-lead');
  rc.classList.toggle('results-count--live', on);
  if (on && !lead) rc.insertAdjacentHTML('afterbegin', '<span class="results-live-lead"><span class="hh-live-dot" aria-hidden="true"></span>Live now · </span>');
  else if (!on && lead) lead.remove();
}
function renderCards() {
  if (_renderCardsRaf) cancelAnimationFrame(_renderCardsRaf);
  _renderCardsRaf = requestAnimationFrame(_renderCardsNow);
}

// ── Feed render batching ─────────────────────────────────
// _renderCardsNow used to build EVERY filtered card in one innerHTML pass:
// 676 cards / ~10.5k DOM nodes / ~118k px of page on the default San Diego
// feed. First paint and scroll memory on iPhone WKWebView pay for cards the
// user may never reach. Render the first FEED_BATCH cards, keep the rest as
// pre-built HTML strings, and append the next batch as a "Show more" sentinel
// approaches the viewport (IntersectionObserver, 1200px rootMargin, so it
// feels infinite). The sentinel is also a real button: keyboard/tap users and
// no-IO fallbacks append the same way. resultsCount is untouched — it always
// reports the full filtered count. A fresh render resets the stash.
const FEED_BATCH = 60;
let _feedRest = null, _feedObserver = null;
function _feedShowMore() {
  const grid = document.getElementById('cardsGrid');
  if (!grid || !_feedRest || !_feedRest.parts.length) return;
  const chunk = _feedRest.parts.splice(0, FEED_BATCH).join('');
  const btn = document.getElementById('feedMoreBtn');
  if (_feedRest.mode === 'std') {
    const row = grid.querySelector('.card-std-row--all') || grid.querySelector('.card-std-row');
    if (row) row.insertAdjacentHTML('beforeend', chunk);
    else if (btn) btn.insertAdjacentHTML('beforebegin', chunk);
    else grid.insertAdjacentHTML('beforeend', chunk);
  } else if (btn) {
    btn.insertAdjacentHTML('beforebegin', chunk);
  } else {
    grid.insertAdjacentHTML('beforeend', chunk);
  }
  if (!_feedRest.parts.length) {
    // Last batch: the guides rail + feed footer take the sentinel's place.
    if (btn) btn.outerHTML = _feedRest.footer || '';
    if (_feedObserver) { _feedObserver.disconnect(); _feedObserver = null; }
    _feedRest = null;
  }
  try { window.spotdImpScan && window.spotdImpScan(); } catch (e) {}
}
function _feedArmObserver() {
  if (_feedObserver) { _feedObserver.disconnect(); _feedObserver = null; }
  const btn = document.getElementById('feedMoreBtn');
  if (!btn || !('IntersectionObserver' in window)) return;
  _feedObserver = new IntersectionObserver(
    es => { if (es.some(e => e.isIntersecting)) _feedShowMore(); },
    { rootMargin: '1200px 0px' });
  _feedObserver.observe(btn);
}
// ══════════════════════════════════════════════════════════
// "TONIGHT" HOME (design overhaul item 2, 2026-12-08)
// Replaces the hero/compact/standard Discover tiers in the default
// (unfiltered, non-search, mobile) view with time-aware rows built from the
// item-1 deal-first card: Live now · Starting soon · Tonight's events ·
// Checked in tonight · Near you · Saved, then the full "All spots" list.
// Every row is derived from venue/event data or real check-in counts. The
// app has few users and near-zero organic check-ins, so the people row only
// appears when a real count is > 0 — never a placeholder or invented number.
// ══════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════
// CAMPUS GUIDE (Item 4, 2026-12-10) — "Near SDSU"
// Bars and events around a campus, from existing data only: venues inside
// the campus radius (state.venues for cards + the venue sheet), their weekly
// schedule columns (trivia / live music / karaoke / bingo, read on open via
// fetchCampusVenueSchedules), and any `events` rows in range. Adding a
// campus = one CAMPUSES entry (city must be the city it sits in).
// No new animation: the screen is a .sub-page on its existing slide.
// ══════════════════════════════════════════════════════════
const CAMPUSES = [
  { slug: 'sdsu', name: 'SDSU', full: 'San Diego State', city: 'san-diego', lat: 32.7757, lng: -117.0719, radius: 3 },
];
const CG_SCHED = [
  { key: 'trivia',     label: 'Trivia',     icon: 'brain' },
  { key: 'live_music', label: 'Live music', icon: 'music' },
  { key: 'karaoke',    label: 'Karaoke',    icon: 'mic' },
  { key: 'bingo',      label: 'Bingo',      icon: 'dice' },
];
const CG_EVENT_ICON = { trivia: 'brain', 'live music': 'music', karaoke: 'mic', bingo: 'dice', comedy: 'masks', 'game night': 'target' };
let _cg = { campus: null, sched: {} };

function campusBySlug(slug) { return CAMPUSES.find(c => c.slug === slug) || null; }
function campusForCity(citySlug) { return CAMPUSES.find(c => c.city === citySlug) || null; }
function _cgBox(c) {
  const dLat = c.radius / 69, dLng = c.radius / (69 * Math.cos(c.lat * Math.PI / 180));
  return { minLat: c.lat - dLat, maxLat: c.lat + dLat, minLng: c.lng - dLng, maxLng: c.lng + dLng };
}
// Venues inside the campus radius, nearest first: [{ v, mi }].
function campusVenues(c) {
  return (state.venues || []).filter(v => v.lat != null && v.lng != null)
    .map(v => ({ v, mi: haversine(c.lat, c.lng, v.lat, v.lng) }))
    .filter(x => x.mi <= c.radius).sort((a, b) => a.mi - b.mi);
}
// "Bars": serves alcohol, judged from the venue's own data (name, cuisine,
// deal lines). Coffee/dessert spots with no drink signal are left out.
const CG_BAR_RE = /\b(bar|pub|brew\w*|tavern|ale ?house|alehouse|saloon|lounge|club|tap ?room|taproom|cantina|winery|wine|beer|cocktails?|drafts?|wells?|ipas?|lagers?|margaritas?|mai tais?|sangria|mimosas?|spirits|happy hour)\b/i;
function campusServesAlcohol(v) {
  const text = [v.name, v.cuisine, ...(v.deals || [])].filter(Boolean).join(' · ');
  return CG_BAR_RE.test(text) || !!v.has_happy_hour;
}
// Start time "7:00 PM" / "7pm - 9pm" / "6:30 PM - 9:00 PM" → { start, end, label }.
function _cgParseTime(t) {
  const s = String(t || '');
  const w = parseHHWindow(s);
  if (w) return { start: w.start, end: w.end, label: _fmtHHClock(w.start) };
  const m = s.match(/(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m/i);
  if (!m) return { start: null, end: null, label: '' };
  let h = +m[1] % 12; if (m[3].toLowerCase() === 'p') h += 12;
  const start = h * 60 + (+m[2] || 0);
  return { start, end: null, label: _fmtHHClock(start) };
}
// Every scheduled night near campus: venue schedule columns + events rows.
// → [{ day (0–6), start, end, label, kind, icon, venue, mi, eventId }]
function campusScheduleItems(c) {
  const out = [];
  const near = campusVenues(c);
  const byId = {};
  near.forEach(x => { byId[String(x.v.id)] = x; });
  near.forEach(({ v, mi }) => {
    const s = _cg.sched[String(v.id)] || {};
    CG_SCHED.forEach(k => {
      const days = s[k.key + '_days'];
      if (!Array.isArray(days) || !days.length) return;
      const t = _cgParseTime(s[k.key + '_time']);
      new Set(days.map(_hhDayName).filter(d => d >= 0)).forEach(day => out.push({ day, ...t, kind: k.label, icon: k.icon, venue: v, mi }));
    });
  });
  (state.events || []).forEach(e => {
    const linked = e.venue_id != null ? byId[String(e.venue_id)] : null;
    const mi = linked ? linked.mi : (e.lat != null ? haversine(c.lat, c.lng, e.lat, e.lng) : Infinity);
    if (!(mi <= c.radius)) return;
    const t = _cgParseTime(e.hours);
    const kind = e.event_type || e.name || 'Event';
    new Set((e.days || []).map(_hhDayName).filter(d => d >= 0)).forEach(day => out.push({
      day, ...t, kind, icon: CG_EVENT_ICON[String(kind).toLowerCase()] || 'party',
      venue: linked ? linked.v : null, mi, eventId: linked ? null : e.id, eventName: e.venue_name || e.name || '',
    }));
  });
  return out.sort((a, b) => (a.start ?? 9999) - (b.start ?? 9999) || a.mi - b.mi);
}
function _cgItemHTML(it) {
  const where = it.venue ? it.venue.name : it.eventName;
  const open = it.venue ? `openModal('${esc(String(it.venue.id))}','venue')` : `openModal('${esc(String(it.eventId))}','event')`;
  const meta = [it.label, where, fmtDistance(it.mi)].filter(Boolean).map(esc).join(' · ');
  return `<button type="button" class="cg-ev" onclick="${open}">`
    + `<span class="cg-ev-ic" aria-hidden="true">${icn(it.icon, 18)}</span>`
    + `<span class="cg-ev-txt"><span class="cg-ev-kind">${esc(it.kind)}</span><span class="cg-ev-meta">${meta}</span></span>`
    + `<span class="cg-ev-chev" aria-hidden="true">${icn('chevron', 16)}</span></button>`;
}
function _cgCardsHTML(list) {
  return `<div class="cg-cards">` + list.map(({ v, mi }) =>
    `<div class="cg-card"><div class="cg-dist">${esc(fmtDistance(mi))} from campus</div>${standardCardHTML(v, false)}</div>`).join('') + `</div>`;
}
function _cgDayLabel(offset, tz) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'short', day: 'numeric' }).format(new Date(Date.now() + offset * 864e5));
  } catch (e) { return DAYS[(hhNow().day + offset) % 7]; }
}

// Entry card on the Tonight home (only where a campus has spots in range).
function campusEntryHTML() {
  const c = state.city && campusForCity(state.city.slug);
  if (!c) return '';
  const near = campusVenues(c);
  if (!near.length) return '';
  const live = near.filter(x => hhActive(x.v)).length;
  const sub = `${near.length} spot${near.length === 1 ? '' : 's'} within ${c.radius} mi` + (live ? ` · ${live} happy hour${live === 1 ? '' : 's'} on now` : '');
  return `<button type="button" class="cg-entry" onclick="openCampusGuide('${c.slug}','home_card')">`
    + `<span class="cg-entry-ic" aria-hidden="true">${icn('pin', 20)}</span>`
    + `<span class="cg-entry-txt"><span class="cg-entry-title">Near ${esc(c.name)}: bars &amp; events tonight</span><span class="cg-entry-sub">${esc(sub)}</span></span>`
    + `<span class="cg-entry-chev" aria-hidden="true">${icn('chevron', 18)}</span></button>`;
}

// Item 19 / 21: Happy Hour Price Check. The entry is a game card (play
// treatment, "Game" badge) that opens the game as a FULL-SCREEN IN-APP screen
// (openPriceCheck): the game script + CSS load on demand and the pool comes
// from /price-check?format=json, so the WKWebView's main frame never
// navigates to the separate /price-check page. (Item 21: a main-frame
// navigation that failed, e.g. behind Vercel's security checkpoint or on a
// bad connection, dropped the iOS shell into its native Offline Mode venue
// list; the in-app screen can't do that, and a failed load shows an in-game
// error with Try again.) The bottom nav stays visible above the screen.
// City editions need >= 30 verified pairs; the server serves the labelled
// national edition otherwise.
const PC_EDITIONS = ['san-diego', 'orange-county', 'los-angeles', 'chicago', 'austin'];
const PC_ASSET_V = '20261216d';
function priceCheckEntryHTML() {
  return `<button type="button" class="pc-entry-card" onclick="openPriceCheck('home_card')" aria-label="Play Happy Hour Price Check, a game: guess the happy hour price">`
    + `<span class="pc-entry-badge">Game</span>`
    + `<span class="pc-entry-drinks" aria-hidden="true"><span>🍸</span><span>🍺</span><span>🍷</span></span>`
    + `<span class="pc-entry-txt"><span class="pc-entry-title">Price Check</span><span class="pc-entry-sub">Guess the happy-hour price · 10 rounds</span></span>`
    + `<span class="pc-entry-play" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" fill="currentColor"/></svg></span>`
    + `</button>`;
}

const _pc = { open: false, assets: null, loading: false };
function _pcLoadAssets() {
  if (_pc.assets) return _pc.assets;
  _pc.assets = new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-pc-css]')) {
      const l = document.createElement('link');
      l.rel = 'stylesheet'; l.href = `/css/price-check.css?v=${PC_ASSET_V}`; l.setAttribute('data-pc-css', '1');
      document.head.appendChild(l);
    }
    if (window.PriceCheck && window.PriceCheck.mount) return resolve();
    const sc = document.createElement('script');
    sc.src = `/js/price-check.js?v=${PC_ASSET_V}`;
    sc.onload = () => (window.PriceCheck && window.PriceCheck.mount) ? resolve() : reject(new Error('game script'));
    sc.onerror = () => reject(new Error('game script'));
    document.head.appendChild(sc);
  }).catch(e => { _pc.assets = null; throw e; });
  return _pc.assets;
}

function _pcVenueId(slug, name) {
  const n = String(name || '').toLowerCase();
  const v = (state.venues || []).find(x => x && x.name && x.name.toLowerCase() === n);
  return v ? v.id : null;
}

function openPriceCheck(via) {
  track('price_check_open', { via: via || 'other' });
  let scr = document.getElementById('pcScreen');
  if (!scr) {
    scr = document.createElement('div');
    scr.id = 'pcScreen';
    scr.className = 'pcs';
    scr.setAttribute('role', 'dialog');
    scr.setAttribute('aria-modal', 'false');
    scr.setAttribute('aria-label', 'Happy Hour Price Check game');
    scr.innerHTML = `<div class="pcs-head"><button type="button" class="pcs-close" onclick="closePriceCheck()" aria-label="Close the game">`
      + `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`
      + `<span class="pcs-title">Price Check</span><span class="pcs-ed" id="pcsEd"></span></div>`
      + `<div class="pcs-body"><div class="pc-game pcs-game" id="pcsGame"></div></div>`;
    document.body.appendChild(scr);
  }
  if (_pc.open) return;
  _pc.open = true;
  scr.style.display = '';
  void scr.offsetWidth;
  scr.classList.add('pcs--open');
  document.body.classList.add('pcs-on');
  try { history.pushState({ spotdPC: 1 }, ''); } catch (e) {}
  _pcLoad();
}

async function _pcLoad() {
  const box = document.getElementById('pcsGame');
  if (!box) return;
  const slug = state.city && state.city.slug;
  const ed = slug && PC_EDITIONS.includes(slug) ? slug : null;
  box.innerHTML = `<div class="pcs-loading" role="status"><span class="pcs-spin" aria-hidden="true">🍸</span><span>Pouring the first round…</span></div>`;
  try {
    const [, data] = await Promise.all([
      _pcLoadAssets(),
      fetch(ed ? `/price-check/${ed}?format=json` : '/price-check?format=json', { credentials: 'omit' })
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }),
    ]);
    if (!_pc.open) return;
    if (!data || !Array.isArray(data.pool) || data.pool.length < 3) throw new Error('empty pool');
    const edEl = document.getElementById('pcsEd');
    if (edEl) edEl.textContent = data.edition && data.edition.name ? data.edition.name + ' edition' : 'National edition';
    window.PriceCheck.mount(box, data.pool, data.edition || {}, {
      inapp: true,
      venueId: _pcVenueId,
      onVenue: id => openModal(id, 'venue'),
      onFind: () => {
        closePriceCheck();
        if (typeof bottomNavFeed === 'function') bottomNavFeed();
        if (!state.happeningNow && typeof toggleHappeningNow === 'function') toggleHappeningNow();
      },
    });
  } catch (e) {
    console.warn('[price-check] load failed', e && e.message);
    track('price_check_load_failed', { reason: String((e && e.message) || 'error').slice(0, 60) });
    if (!_pc.open) return;
    box.innerHTML = `<div class="pc-card pcs-err"><p class="pcs-err-t">Couldn't load the game</p>`
      + `<p class="pcs-err-s">Check your connection and try again.</p>`
      + `<button type="button" class="pc-btn pc-btn--go" onclick="_pcLoad()">Try again</button></div>`;
  }
}

// fromHistory: the back gesture / popstate already popped our entry.
function closePriceCheck(fromHistory) {
  if (!_pc.open) return;
  _pc.open = false;
  const scr = document.getElementById('pcScreen');
  document.body.classList.remove('pcs-on');
  if (scr) {
    scr.classList.remove('pcs--open');
    const done = () => { if (!_pc.open) { scr.style.display = 'none'; const b = document.getElementById('pcsGame'); if (b) b.innerHTML = ''; } };
    const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    setTimeout(done, reduce ? 0 : 280);
  }
  if (!fromHistory) { try { if (history.state && history.state.spotdPC) history.back(); } catch (e) {} }
}
// A venue sheet opened over the game pushes its own entry; popping that one
// lands back on ours (state.spotdPC), so the game stays open.
window.addEventListener('popstate', () => { if (_pc.open && !(history.state && history.state.spotdPC)) closePriceCheck(true); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && _pc.open && !document.querySelector('.overlay.open')) closePriceCheck(); });

function openCampusGuide(slug, via) {
  const c = campusBySlug(slug) || CAMPUSES[0];
  _cg.campus = c;
  track('campus_guide_open', { campus: c.slug, via: via || 'other' });
  let page = document.getElementById('campusPage');
  if (!page) {
    page = document.createElement('div');
    page.id = 'campusPage';
    page.className = 'sub-page cg-page';
    page.style.display = 'none';
    page.addEventListener('click', e => {
      if (e.target.closest('button, a')) return;
      const card = e.target.closest('.card-std');
      if (card && card.dataset.id) openModal(card.dataset.id, 'venue');
    });
    document.body.appendChild(page);
  }
  renderCampusGuide();
  openSubPage('campusPage');
  page.scrollTop = 0;
  // Schedules: one bounded read per open; the screen re-renders when it lands.
  _cg.loading = true; _cg.failed = false;
  fetchCampusVenueSchedules(c.city, _cgBox(c)).then(rows => {
    _cg.loading = false;
    if (rows === null) { _cg.failed = true; } else { _cg.sched = {}; rows.forEach(r => { _cg.sched[String(r.id)] = r; }); }
    if (_cg.campus === c) renderCampusGuide();
  });
}
function closeCampusGuide() { closeSubPage('campusPage'); }

function renderCampusGuide() {
  const page = document.getElementById('campusPage');
  const c = _cg.campus;
  if (!page || !c) return;
  const inCity = state.city && state.city.slug === c.city;
  const near = inCity ? campusVenues(c) : [];
  const { day, min } = hhNow();
  const tz = (CITY_TZ && CITY_TZ[c.city]) || 'America/Los_Angeles';

  let h = `<div class="sub-page-header"><button class="sub-page-back" onclick="closeCampusGuide()" aria-label="Back">${icn('back', 20)}</button>`
    + `<span class="sub-page-title">Near ${esc(c.name)}</span></div>`
    + `<div class="cg-body">`
    + `<div class="cg-campuses" role="tablist" aria-label="Campus">`
    + CAMPUSES.map(x => `<button type="button" role="tab" class="cg-campus${x.slug === c.slug ? ' active' : ''}" aria-selected="${x.slug === c.slug}" onclick="openCampusGuide('${x.slug}','switcher')">${esc(x.name)}</button>`).join('')
    + `<span class="cg-campuses-note">More campuses coming</span></div>`
    + `<p class="cg-intro">${esc(c.full)} · within ${c.radius} miles of campus${near.length ? ` · ${near.length} spot${near.length === 1 ? '' : 's'}` : ''}</p>`;

  if (!inCity) {
    const cc = CITIES.find(x => x.slug === c.city) || { name: c.city, state: '' };
    h += `<div class="cg-empty">The ${esc(c.name)} guide covers ${esc(c.full)} in ${esc(cc.name)}.`
      + ` <button type="button" class="cg-link" onclick="closeCampusGuide();selectCity('${c.city}','${esc(cc.name)}','${esc(cc.state_code || '')}')">Switch to ${esc(cc.name)}</button></div></div>`;
    page.innerHTML = h; return;
  }

  // 1 — Tonight near campus: scheduled nights today (not over), then happy
  //     hours on now, ending soonest first.
  const items = campusScheduleItems(c);
  const tonight = items.filter(it => it.day === day && !(it.end != null && it.end <= 1440 ? min >= it.end : it.start != null && min >= it.start + 180));
  const live = near.map(x => ({ ...x, a: hhActive(x.v) })).filter(x => x.a).sort((a, b) => a.a.remaining - b.a.remaining);
  h += `<section class="cg-sec" aria-labelledby="cgT1"><h2 class="cg-h" id="cgT1">Tonight near ${esc(c.name)}</h2>`;
  if (tonight.length) h += `<div class="cg-evs">${tonight.map(_cgItemHTML).join('')}</div>`;
  else if (_cg.loading) h += `<div class="cg-note">Checking tonight's trivia, music and karaoke…</div>`;
  if (live.length) h += `<div class="cg-subh"><span class="hh-live-dot"></span>Happy hour on now</div>` + _cgCardsHTML(live);
  if (!tonight.length && !live.length && !_cg.loading) {
    const next = near.map(x => hhNextStartToday(x.v)).filter(x => x !== null).sort((a, b) => a - b)[0];
    h += `<div class="cg-empty">Nothing on near campus right now.${next != null ? ` The first happy hour starts at ${_fmtHHClock(next)}.` : ''} See this week's nights below.</div>`;
  }
  h += `</section>`;

  // 2 — Bars near campus, nearest first.
  const bars = near.filter(x => campusServesAlcohol(x.v));
  h += `<section class="cg-sec" aria-labelledby="cgT2"><h2 class="cg-h" id="cgT2">Bars near ${esc(c.name)} <span class="cg-count">${bars.length}</span></h2>`;
  h += bars.length ? _cgCardsHTML(bars) : `<div class="cg-empty">No bars listed near campus yet.</div>`;
  if (bars.length < 12) {
    h += `<div class="cg-grow"><div class="cg-grow-t">More spots around campus are on the way.</div>`
      + `<div class="cg-grow-s">Know a bar near ${esc(c.name)} we're missing?</div>`
      + `<button type="button" class="cg-link" onclick="openRequestVenue()">Suggest a spot</button></div>`;
  }
  h += `</section>`;

  // 3 — This week: the next 7 days, grouped by day.
  h += `<section class="cg-sec" aria-labelledby="cgT3"><h2 class="cg-h" id="cgT3">This week</h2>`;
  if (_cg.loading) h += `<div class="cg-note">Loading the week…</div>`;
  else if (_cg.failed) h += `<div class="cg-empty">This week's schedule couldn't be loaded. <button type="button" class="cg-link" onclick="openCampusGuide('${c.slug}','retry')">Try again</button></div>`;
  else {
    let any = false;
    for (let off = 1; off <= 7; off++) {
      const d = (day + off) % 7;
      const list = items.filter(it => it.day === d);
      if (!list.length) continue;
      any = true;
      h += `<div class="cg-day"><div class="cg-day-h">${esc(_cgDayLabel(off, tz))}</div><div class="cg-evs">${list.map(_cgItemHTML).join('')}</div></div>`;
    }
    if (!any) h += `<div class="cg-empty">No trivia, music or karaoke nights listed near campus this week yet.</div>`;
  }
  h += `</section></div>`;
  page.innerHTML = h;
  try { window.spotdImpScan && window.spotdImpScan(); } catch (e) {}
}

const HOME_ROW_CAP = 3;
let _homeRows = {};
function _isTonightHomeView() {
  const f = state.filters;
  return !isTwoPane() && !state.happeningNow && !state.favFilterOn
    && state.sort !== 'savings'
    && !f.day && !f.area && !f.type && !(f.amenities && f.amenities.length)
    && !(f.search && f.search.trim());
}
function _homeRowHTML(key, title, sub, list, nextDelay, opts = {}) {
  _homeRows[key] = list;
  const shown = list.slice(0, opts.cap || HOME_ROW_CAP);
  const more = list.length - shown.length;
  let h = `<section class="home-row" id="homeRow-${key}" aria-labelledby="homeRowT-${key}">`
    + `<div class="feed-label home-row-label${opts.merged ? ' sr-only' : ''}" id="homeRowT-${key}">${title}${sub ? ` <span class="home-row-sub">· ${sub}</span>` : ''}</div>`;
  if (!shown.length) {
    h += `<div class="home-row-empty">${opts.empty || ''}</div>`;
  } else {
    h += `<div class="card-std-row home-row-cards">` + shown.map(v => standardCardHTML(v, nextDelay(40))).join('') + `</div>`;
    if (more > 0) {
      h += opts.seeAll
        ? `<button type="button" class="home-row-more" onclick="${opts.seeAll}">See all ${list.length} →</button>`
        : `<button type="button" class="home-row-more" onclick="_homeRowMore('${key}',this)">Show ${more} more</button>`;
    }
  }
  return h + `</section>`;
}
function _homeRowMore(key, btn) {
  const list = _homeRows[key] || [];
  const row = document.querySelector(`#homeRow-${key} .home-row-cards`);
  if (!row) return;
  row.insertAdjacentHTML('beforeend', list.slice(HOME_ROW_CAP).map(v => standardCardHTML(v, false)).join(''));
  if (btn) btn.remove();
  try { window.spotdImpScan && window.spotdImpScan(); } catch (e) {}
  track('home_row_more', { row: key, count: list.length });
}
function homeUseLocation(btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Locating…'; }
  _getCurrentPosition(pos => {
    state.userLat = pos.coords.latitude; state.userLng = pos.coords.longitude;
    try { localStorage.setItem('spotd-location-granted', 'yes'); localStorage.setItem('spotd-user-location', JSON.stringify({ lat: state.userLat, lng: state.userLng, at: Date.now() })); } catch (e) {}
    track('home_near_you_location', { granted: true });
    renderCards();
  }, () => {
    if (btn) { btn.disabled = false; btn.textContent = 'Use my location'; }
    showToast('Location access denied — enable it in settings');
  }, { timeout: 8000 });
}
function _tonightHomeHTML(venues, nextDelay) {
  _homeRows = {};
  const { min } = hhNow();
  let h = '';

  // Live now — ending soonest first. Empty state says when deals start.
  const live = venues.map(v => [v, hhActive(v)]).filter(x => x[1])
    .sort((a, b) => a[1].remaining - b[1].remaining).map(x => x[0]);
  const nextStart = live.length ? null : _nextHHStartToday();
  // With venues live, this row's label merges into the results line above
  // ("● Live now · 718 venues · …"); it stays for screen readers (.sr-only).
  h += _homeRowHTML('live', '<span class="hh-live-dot"></span>Live now', live.length ? 'happy hour on, ending soonest first' : '', live, nextDelay, {
    merged: live.length > 0,
    seeAll: 'toggleHappeningNow()',
    empty: nextStart !== null ? `No happy hours on right now. First deals start at ${_fmtHHClock(nextStart)} today.` : 'No happy hours on right now.',
  });

  // Starting soon — the next 3 hours, earliest first.
  const soon = venues.map(v => [v, hhNextStartToday(v)]).filter(x => x[1] !== null && x[1] - min <= 180)
    .sort((a, b) => a[1] - b[1]).map(x => x[0]);
  // Campus Guide entry (only where a campus has spots in range).
  h += campusEntryHTML();
  // Item 19: the Happy Hour Price Check game (city edition where one exists).
  h += priceCheckEntryHTML();

  if (soon.length) h += _homeRowHTML('soon', 'Starting soon', 'next 3 hours', soon, nextDelay);

  // Tonight's events — events rows linked to a venue that run today.
  const evs = venues.filter(v => tonightEvent(v));
  if (evs.length) h += _homeRowHTML('events', "Tonight's events", 'trivia, music, karaoke & more', evs, nextDelay);

  // Checked in tonight — REAL counts only; the row is omitted at zero.
  const busy = venues.filter(v => (state.goingCounts[v.id] || 0) > 0)
    .sort((a, b) => (state.goingCounts[b.id] || 0) - (state.goingCounts[a.id] || 0));
  if (busy.length) h += _homeRowHTML('checkins', 'Checked in tonight', 'where Spotd users are', busy, nextDelay);

  // Near you — distance-sorted when we have a fix, otherwise an opt-in.
  if (state.userLat != null && state.userLng != null) {
    const near = venues.filter(v => v.lat != null && v.lng != null)
      .map(v => [v, haversine(state.userLat, state.userLng, v.lat, v.lng)])
      .filter(x => x[1] <= 2).sort((a, b) => a[1] - b[1]).slice(0, 12).map(x => x[0]);
    h += _homeRowHTML('near', 'Near you', 'within 2 miles', near, nextDelay, {
      empty: 'Nothing within 2 miles of you in this city yet.',
    });
  } else {
    h += _homeRowHTML('near', 'Near you', '', [], nextDelay, {
      empty: `See the spots closest to you. <button type="button" class="home-row-cta" onclick="homeUseLocation(this)">Use my location</button>`,
    });
  }

  // Saved — the user's own favourites in this city.
  const saved = currentUser ? venues.filter(v => isFavorite(v.id)) : [];
  h += _homeRowHTML('saved', 'Saved', '', saved, nextDelay, {
    seeAll: 'openFavView()',
    empty: currentUser
      ? 'Tap ☆ on any spot to keep it here.'
      : `<button type="button" class="home-row-cta" onclick="openAuth('signin','favorite')">Sign in</button> to save spots for later.`,
  });

  // All spots — the full list in the chosen sort, batched as before.
  h += `<div class="feed-label home-row-label">All spots <span class="home-row-sub">· ${venues.length}</span></div>`;
  h += `<div class="card-std-row card-std-row--all">`;
  const parts = venues.map(v => standardCardHTML(v, nextDelay(40)));
  h += parts.slice(0, FEED_BATCH).join('');
  if (parts.length > FEED_BATCH) _feedRest = { parts: parts.slice(FEED_BATCH), mode: 'std', footer: '' };
  h += `</div>`;
  return h;
}

// ═══════════════════════════════════════════════════════
// FEED REDESIGN — Mixed layout render pipeline
// Venues only — events are never standalone cards; they surface on their venue
// via eventChipsHTML() (card chips) and the "Events at this venue" modal section.
// ═══════════════════════════════════════════════════════

function _renderCardsNow() {
  _renderCardsRaf = null;
  const grid = document.getElementById('cardsGrid');
  if (!grid) return;
  if (state.city && state._venuesCity !== state.city.slug) return; // same gate as applyFilters
  _feedRest = null;
  _homeRows = {};   // reset; the Tonight home re-fills it (drives _syncResultsLive)
  if (_feedObserver) { _feedObserver.disconnect(); _feedObserver = null; }

  if (!state.filtered.length) {
    if (state.happeningNow) {
      grid.innerHTML = `<div class="empty-state">
        <svg width="96" height="96" viewBox="0 0 96 96" fill="none" stroke="#FF6B4A" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg">
          <circle cx="48" cy="48" r="34" fill="rgba(255,107,74,0.08)"/>
          <circle cx="48" cy="48" r="22" fill="none"/>
          <polyline points="48 34 48 48 58 54" fill="none"/>
        </svg>
        <div class="empty-state-title">No happy hours on right now</div>
        <div class="empty-state-sub">Nothing's mid–happy-hour at the moment. Browse all spots to plan ahead.</div>
        ${(() => { const n = _nextHHStartToday(); return n === null ? '' : `<div class="empty-state-sub">First deals start at ${_fmtHHClock(n)} today.</div>`; })()}
        <button class="request-venue-btn request-venue-btn--empty" onclick="toggleHappeningNow()">Show all spots</button>
      </div>`;
      _syncResultsLive(); return;
    }
    if (state.sort === 'savings') {
      grid.innerHTML = `<div class="empty-state">
        <div class="empty-state-title">No happy-hour savings left tonight</div>
        <div class="empty-state-sub">Spots show up here while their happy hour is on or still ahead today. Spots with their own published prices come first.</div>
        <button class="request-venue-btn request-venue-btn--empty" onclick="setSort('name', document.getElementById('sort-name'))">Show all spots</button>
      </div>`;
      _syncResultsLive(); return;
    }
    grid.innerHTML = `<div class="empty-state">
      <svg width="96" height="96" viewBox="0 0 96 96" fill="none" xmlns="http://www.w3.org/2000/svg">
        <circle cx="48" cy="48" r="40" fill="rgba(255,107,74,0.08)"/>
        <circle cx="44" cy="44" r="18" stroke="#FF6B4A" stroke-width="3" fill="none"/>
        <line x1="57" y1="57" x2="70" y2="70" stroke="#FF6B4A" stroke-width="3" stroke-linecap="round"/>
        <circle cx="44" cy="38" r="3" fill="rgba(255,107,74,0.4)"/>
        <path d="M37 47 Q44 54 51 47" stroke="rgba(255,107,74,0.4)" stroke-width="2" stroke-linecap="round" fill="none"/>
      </svg>
      <div class="empty-state-title">No spots found</div>
      <div class="empty-state-sub">Try removing a filter or searching something different</div>
      <button class="request-venue-btn request-venue-btn--empty" onclick="openRequestVenue()">+ Request a Venue</button>
    </div>`;
    _syncResultsLive(); return;
  }

  const items = state.filtered;
  // Events never enter state.filtered; this guard ensures one can never slip
  // through as a standalone card. Events surface on their venue card instead.
  const venues = items.filter(v => !v.event_type);

  // Split into tiers
  let heroes   = venues.filter(v => v.is_hero && (v.photo_url || (v.photo_urls && v.photo_urls.length)));
  let nonHeroes = venues.filter(v => !v.is_hero || !(v.photo_url || (v.photo_urls && v.photo_urls.length))); /* PREVIEW-ONLY (design-uplevel): demo Statement heroes while none flagged */ if (!heroes.length) { heroes = venues.filter(v => v.photo_url || (v.photo_urls && v.photo_urls.length)).slice(0, 3); const heroIds = new Set(heroes.map(v => v.id)); nonHeroes = nonHeroes.filter(v => !heroIds.has(v.id)); }
  // "Hot right now" ranks by tonight's check-ins, so the label's claim is
  // truthful and the criterion is legible (Fix #17).
  heroes.sort((a, b) => (state.goingCounts[b.id] || 0) - (state.goingCounts[a.id] || 0));

  // Compact = next batch with photos (up to 6 venues = 3 rows of 2)
  const withPhoto    = nonHeroes.filter(v => v.photo_url || (v.photo_urls && v.photo_urls.length));
  const withoutPhoto = nonHeroes.filter(v => !(v.photo_url || (v.photo_urls && v.photo_urls.length)));

  const compactVenues = []; // PREVIEW-ONLY (design-uplevel): old compact 6-card type deprecated
  const standardVenues = withPhoto.concat(withoutPhoto);

  let html = '';
  let delay = 0;
  // Bound the entrance stagger: only the first ~12 cards (initial viewport + a
  // little) animate in, each capped at MAX_STAGGER so it all settles fast;
  // cards below the fold render instantly (delay=false → animation:none) so
  // scrolling the fresh feed never reveals a card mid-pop. The unbounded delay
  // used to reach ~2s on a long list = the "glitchy first scroll".
  const MAX_STAGGER = 240, ANIM_CARDS = 12;
  let _ci = 0;
  const nextDelay = (step) => {
    const d = _ci < ANIM_CARDS ? Math.min(delay, MAX_STAGGER) : false;
    delay += step; _ci++;
    return d;
  };

  const isSearchView = !!(state.filters.search && state.filters.search.trim());
  if (isTwoPane() || state.happeningNow || isSearchView) {
    // ── Uniform horizontal list ──
    // Three cases share this layout:
    //  • Desktop two-pane: a single scannable column beside the persistent map.
    //  • "Happening now": the editorial hero/compact/standard tiers re-bucket
    //    cards and would destroy the ending-soonest sort order, so we render one
    //    flat list that preserves it.
    //  • Active search: same reason — keep the relevance ranking intact.
    // `venues` is the full filtered set in sort order (heroes included).
    if (state.happeningNow && !isTwoPane()) {
      html += `<div class="feed-label feed-label--live"><span class="hh-live-dot"></span>Happy hour right now · ending soonest first${state._proLed ? ' · Pro spots lead' : ''}</div>`;
    } else if (isSearchView && !isTwoPane()) {
      html += `<div class="feed-label">Best matches${state._proLed ? ' · Pro spots lead' : ''}</div>`;
    }
    const _flatParts = venues.map((v, i) => standardCardHTML(v, nextDelay(25), i === 0));
    html += _flatParts.slice(0, FEED_BATCH).join('');
    if (_flatParts.length > FEED_BATCH) _feedRest = { parts: _flatParts.slice(FEED_BATCH), mode: 'flat', footer: '' };
  } else if (_isTonightHomeView()) {
    // ── "Tonight" home (design overhaul item 2) ──
    html += _tonightHomeHTML(venues, nextDelay);
  } else {
    // ── Filtered browse: one flat list in the chosen sort order ──
    if (venues.length) {
      html += `<div class="feed-label">${venues.length} ${venues.length === 1 ? 'spot' : 'spots'}</div>`;
      html += `<div class="card-std-row">`;
      const _stdParts = venues.map(v => standardCardHTML(v, nextDelay(40)));
      html += _stdParts.slice(0, FEED_BATCH).join('');
      if (_stdParts.length > FEED_BATCH) _feedRest = { parts: _stdParts.slice(FEED_BATCH), mode: 'std', footer: '' };
      html += `</div>`;
    }
  }

// ── GUIDES RAIL (Fix #15) ─────────────────────────────────────────────
// Blog is no longer a bottom tab; guides live as a Discover rail instead.
// Article pages (/blog/*.html) are untouched — deep links keep working.
function _guidesForCity(citySlug) {
  const all = (typeof NEWS_ARTICLES !== 'undefined' ? NEWS_ARTICLES : [])
    .concat(typeof _dbArticles !== 'undefined' ? _dbArticles : []);
  const seen = {};
  return all.filter(a => {
    if (a.city !== citySlug && a.city !== 'all') return false;
    const stem = String(a.url || '').replace(/^.*\/blog\//, '').replace(/\.html$/, '').replace(/[?#].*$/, '');
    if (seen[stem]) return false;
    seen[stem] = 1;
    return true;
  }).slice(0, 8);
}
function _guidesRailHTML() {
  const citySlug = state.city?.slug || 'san-diego';
  const guides = _guidesForCity(citySlug);
  if (!guides.length) return '';
  const cards = guides.map(a => `
    <a href="${esc(a.url)}" class="guide-card" onclick="track('blog_article_opened',{url:'${esc(a.url)}',city:'${citySlug}',source:'discover_rail'})">
      <div class="guide-card-img" style="background-image:url('${esc(a.img)}')"></div>
      <div class="guide-card-body">
        <div class="guide-card-tag">${esc(a.tag || 'Guide')}</div>
        <div class="guide-card-title">${esc(a.title)}</div>
        <div class="guide-card-meta">${esc(a.readTime || '')}</div>
      </div>
    </a>`).join('');
  return `<div class="feed-label">📖 Guides <span style="opacity:.65;text-transform:none;letter-spacing:0">· neighborhood guides &amp; rankings</span></div>
    <div class="guides-rail">${cards}</div>`;
}

  // "+ Request a Venue" lives at the END of the feed (and in the empty-search
  // state), not in the header — it was the fourth row of chrome above the
  // first card. While batches remain, the guides rail + footer are deferred:
  // they belong after the LAST card, so _feedShowMore swaps them in for the
  // sentinel when the stash runs out.
  const _footerHTML = _guidesRailHTML()
    + `<div class="feed-footer"><div class="feed-footer-txt">Know a spot we're missing?</div><button class="request-venue-btn request-venue-btn--empty" onclick="openRequestVenue()">+ Request a Venue</button></div>`;
  if (_feedRest && _feedRest.parts.length) {
    _feedRest.footer = _footerHTML;
    html += `<button type="button" id="feedMoreBtn" class="feed-more-btn" onclick="_feedShowMore()">Show more spots</button>`;
  } else {
    html += _footerHTML;
  }
  grid.innerHTML = html;
  _feedArmObserver();
  try { window.spotdImpScan && window.spotdImpScan(); } catch (e) {}
  _syncResultsLive();

  // Attach delegated click handler once for reliable iOS taps
  if (!grid._cardDelegateAttached) {
    grid._cardDelegateAttached = true;
    grid.addEventListener('click', function(e) {
      if (e.target.closest('button')) return;
      const card = e.target.closest('.card-hero, .card-compact, .card-std, .card');
      if (!card) return;
      const id = card.dataset.id;
      if (id) openModal(id, card.classList.contains('card') && !card.classList.contains('card-std') ? 'event' : 'venue');
    });
  }
}

// ═══════════════════════════════════════
// HERO CARD
// ═══════════════════════════════════════
// Pure + tested (tests/sofia-events-venue-id-join-2026-10-30.test.mjs).
// Resolves the event→venue link ONCE at load: stamps each event with the
// id of the venue its venue_name matches (exact match after trim/lowercase
// — the same semantics the old per-render string joins used, applied a
// single time) and returns an index keyed by venue id (string). Events
// with no venue_name or no matching venue get venue_id = null and are
// absent from the index. If two venues share a normalized name, the first
// loaded venue wins — the same ambiguity the old name-keyed index had.
function _indexEventsByVenueId(venues, events) {
  const byName = {};
  (venues || []).forEach(v => {
    if (!v || !v.name) return;
    const k = v.name.trim().toLowerCase();
    if (!(k in byName)) byName[k] = v;
  });
  const byId = {};
  (events || []).forEach(e => {
    if (!e) return;
    const v = e.venue_name ? byName[e.venue_name.trim().toLowerCase()] : null;
    e.venue_id = v ? v.id : null;
    if (!v) return;
    const key = String(v.id);
    (byId[key] = byId[key] || []).push(e);
  });
  return byId;
}

// Events surface ON their venue (card chips + venue modal) — never as their own
// card. Returns the events resolved to this venue's ID at load (enterCity /
// _indexEventsByVenueId) — an id join, not a name-string match, so a venue
// rename or an event's venue_name drift after load cannot silently drop
// the section the way the old string joins did (Sofia 2026-10-30).
function venueEvents(v) {
  if (!v || v.id == null || !state._eventsByVenueId) return [];
  return state._eventsByVenueId[String(v.id)] || [];
}

// Small event chips (e.g. "🧠 Trivia") shown on a venue card when the venue
// hosts events. De-duped by event type, capped at 2 chips + a "+N" overflow.
function eventChipsHTML(v) {
  const types = [...new Set(venueEvents(v).map(e => e.event_type || e.name).filter(Boolean))];
  if (!types.length) return '';
  const chips = types.slice(0, 2).map(t => {
    const emoji = (EVENT_TYPE_AMENITY[t] && EVENT_TYPE_AMENITY[t].emoji) || '🎤';
    return `<span class="card-event-chip">${emoji} ${esc(t)}</span>`;
  });
  if (types.length > 2) chips.push(`<span class="card-event-chip card-event-chip--more">+${types.length - 2}</span>`);
  return `<div class="card-event-chips">${chips.join('')}</div>`;
}

// Accessible name for a card's open-button: venue, neighborhood and the lead
// deal line (data as stored — nothing derived or invented).
function _cardAriaLabel(v) {
  const lead = (v.deals || []).find(d => typeof d === 'string' && d.trim());
  return ['Open ' + (v.name || 'venue'), v.neighborhood, lead].filter(Boolean).join(', ');
}

function heroCardHTML(v, delay, idx = 0) {
  const photoUrl = v.photo_url || (v.photo_urls && v.photo_urls[0]) || '';
  const cached   = state.reviewCache[v.id] || [];
  const avg      = avgFromList(cached);
  const faved    = isFavorite(v.id);
  const todayH   = getTodayHours(v);
  const count    = state.goingCounts[v.id] || 0;
  const isMeIn   = state.goingByMe.has(v.id);

  // Badges
  const badges = [];

  if (v.has_sports_tv)  badges.push(`<span class="badge badge-sports">📺</span>`);
  if (v.owner_verified) badges.push(`<span class="badge badge-verified">✓</span>`);

  // Statement: lead deal -> big price + dish; next two join the sub-line
  // Deal-first (overhaul item 1): the headline is the shortened lead deal;
  // a leading "$5" splits out as the big price.
  const dealTxt = cardDealText(v);
  const heroM = dealTxt ? dealTxt.match(/^(\$[\d,.]+(?:\s*[–-]\s*\$?[\d,.]+)?)\s+(?!off\b)(.*)$/i) : null;
  const heroDeal = heroM ? { price: heroM[1], text: heroM[2] } : (dealTxt ? { price: '', text: dealTxt } : null);
  const heroLive = hhActive(v);
  const heroEnds = heroLive ? `<span class="card-deal-ends" data-ends-for="${v.id}"> · ends ${_fmtHHClock((hhNow().min + heroLive.remaining) % 1440)}</span>` : '';

  // Zero-check-in nudge: rotate a few variants so every card doesn't read the
// same line. Deterministic per venue id (stable across re-renders, no flicker).
function _emptyGoingLine(venueId) {
  const variants = [
    'Be the first one here tonight',
    'No one\u2019s checked in yet \u2014 claim your stool',
    'Quiet so far tonight',
    'Your move \u2014 check in first',
  ];
  let h = 0;
  const s = String(venueId || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return variants[h % variants.length];
}

// Check-in bar
  const goingBar = count > 0 ? `
    <div class="card-hero-going">
      <div class="card-hero-going-left">
        <div class="card-hero-going-avatars">${goingAvatars(v.id, count)}</div>
        ${count} ${count === 1 ? 'person' : 'people'} checked in tonight
      </div>
      <button class="card-hero-going-btn${isMeIn ? ' joined' : ''}"
        onclick="event.stopPropagation();doGoingTonight('${v.id}',this)">${isMeIn ? '✓ Checked In' : '+ Check In'}</button>
    </div>` : `
    <div class="card-hero-going">
      <div class="card-hero-going-left">${_emptyGoingLine(v.id)}</div>
      <button class="card-hero-going-btn"
        onclick="event.stopPropagation();doGoingTonight('${v.id}',this)">+ Check In</button>
    </div>`;

  return `<div class="card-hero" data-id="${v.id}" data-vid="${v.id}" role="article" aria-label="${esc(v.name)}"
    onclick="openModal('${v.id}','venue')" style="${delay === false ? 'animation:none' : `animation-delay:${delay}ms`}">
    ${photoUrl ? `<img class="card-hero-img" src="${esc(optImg(photoUrl, 960))}" data-raw="${esc(photoUrl)}" alt="${esc(v.name)}" loading="${idx === 0 ? 'eager' : 'lazy'}" decoding="async"${idx === 0 ? ' fetchpriority="high"' : ''}
      onerror="${IMG_FALLBACK}this.outerHTML='<div class=\\'ph-art${_phCls(v)} ph-art--fill\\'></div>'">` : venuePhHTML(v, 'ph-art--fill')}

    <button class="card-hero-fav${faved ? ' faved' : ''}" data-fav-for="${v.id}" aria-label="Save ${esc(v.name)}" aria-pressed="${faved}"
      onclick="event.stopPropagation();doFavorite('${v.id}','venue',this)">${faved ? '★' : '☆'}</button>
    
    <div class="card-hero-info">
      <div class="card-hero-eyebrow">${[
      cardDistance(v), v.neighborhood, v.cuisine,
          v.yelp_rating? `★ ${v.yelp_rating}`: (avg > 0? `★ ${avg.toFixed(1)}`: ''), ].filter(Boolean).map(x => `<span>${esc(x)}</span>`).join('<span class="dot"></span>')}</div>

      ${cardStatusChipsHTML(v)}
      ${heroDeal? `<div class="card-hero-hero">${heroDeal.price? `<span class="card-hero-price">${esc(heroDeal.price)}</span>`: ''}<span class="card-hero-dish">${esc(heroDeal.text)}</span>${heroEnds}</div>`: ''}
         <div class="card-hero-name${heroDeal ? ' card-hero-name--second' : ''}"><button type="button" class="card-link" aria-label="${esc(_cardAriaLabel(v))}" onclick="event.stopPropagation();openModal('${v.id}','venue')">${esc(v.name)}</button></div>
      ${badges.length? `<div class="card-hero-badges">${badges.join('')}</div>`: ''}

      ${goingBar}
    </div>
  </div>`;
}


// ═══════════════════════════════════════
// COMPACT CARD (2-up grid)
// ═══════════════════════════════════════
function compactCardHTML(v, delay) {
  const photoUrl = v.photo_url || (v.photo_urls && v.photo_urls[0]) || '';
  const cached   = state.reviewCache[v.id] || [];
  const avg      = avgFromList(cached);
  const faved    = isFavorite(v.id);
  const todayH   = getTodayHours(v);
  const count    = state.goingCounts[v.id] || 0;
  const deals    = (v.deals || []).slice(0, 2);

  // Badge
  let badge = '';
  if (v.has_sports_tv) badge = `<div class="card-compact-badge"><span class="badge badge-sports">📺 Sports</span></div>`;

  const dealsHtml = deals.length ? deals.map(d => `<div class="card-compact-deal">${esc(d)}</div>`).join('') : '';

  const isMeIn = state.goingByMe.has(v.id);

  return `<div class="card-compact" data-id="${v.id}" data-vid="${v.id}" role="article" aria-label="${esc(v.name)}"
    onclick="openModal('${v.id}','venue')" style="${delay === false ? 'animation:none' : `animation-delay:${delay}ms`}">
    ${photoUrl ? `<img class="card-compact-img" src="${esc(optImg(photoUrl, 640))}" data-raw="${esc(photoUrl)}" alt="${esc(v.name)}" loading="lazy" decoding="async"
      onerror="${IMG_FALLBACK}this.outerHTML='<div class=\\'ph-art${_phCls(v)} ph-art--fill\\'></div>'">` : venuePhHTML(v, 'ph-art--fill')}
    <div class="card-compact-overlay"></div>
    <button class="card-compact-fav${faved ? ' faved' : ''}" data-fav-for="${v.id}" aria-label="Save ${esc(v.name)}" aria-pressed="${faved}"
      onclick="event.stopPropagation();doFavorite('${v.id}','venue',this)">${faved ? '★' : '☆'}</button>
    ${badge}
    <div class="card-compact-info">
      <div class="card-compact-name"><button type="button" class="card-link" aria-label="${esc(_cardAriaLabel(v))}" onclick="event.stopPropagation();openModal('${v.id}','venue')">${esc(v.name)}</button></div>
      <div class="card-compact-sub">${[cardDistance(v), v.cuisine, v.yelp_rating ? `★ ${v.yelp_rating}` : (avg > 0 ? `★ ${avg.toFixed(1)}` : ''), count > 0 ? `🔥 ${count}` : ''].filter(Boolean).map(esc).join(' · ')}</div>
      ${hhBadgeHTML(v)}
      ${dealsHtml}
      ${eventChipsHTML(v)}
      <button class="card-compact-checkin${isMeIn ? ' joined' : ''}" data-vid="${v.id}"
        onclick="event.stopPropagation();doGoingTonight('${v.id}',this)">${isMeIn ? '✓ Checked In' : '+ Check In'}</button>
    </div>
  </div>`;
}


// ═══════════════════════════════════════
// STANDARD CARD (horizontal row)
// ═══════════════════════════════════════
// Spotd-review stars for a standard card. Nothing (not a row of grey stars and
// "(—)") when the venue has no reviews yet.
function _spotdStarsHTML(cached) {
  if (!cached || !cached.length) return '';
  const avg = avgFromList(cached);
  return `<div class="card-std-stars">${Array.from({length:5},(_,i) => `<span class="${i < Math.round(avg) ? 's-lit' : 's-unlit'}">★</span>`).join('')}<span class="s-count">(${cached.length})</span></div>`;
}
// ── No-photo placeholder (2026-12-09) ─────────────────────────────
// Venues with no cover photo (or a photo URL that errors) render .ph-art:
// a designed deep-navy night panel with string-lights dots and the brand
// pin — pure CSS, no image weight, no emoji (replaces the cream panel +
// beer-mug fallback). _phCls alternates the glow/dot variant
// deterministically per venue so a run of photo-less cards in a feed
// doesn't read as identical clones.
function _phCls(v) {
  const s = String((v && v.id) || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 2 ? ' ph-art--alt' : '';
}
function venuePhHTML(v, cls = '') {
  return `<div class="ph-art${_phCls(v)}${cls ? ' ' + cls : ''}" aria-hidden="true"></div>`;
}
// ── Spotd Pro venues ── Pro and Managed plans (venues.plan_tier) carry the
// badge and lead their neighborhood and the searches they match (applyFilters).
// Reversible: with every plan_tier 'free' none of this renders or reorders.
function isProVenue(v) { return !!v && (v.plan_tier === 'pro' || v.plan_tier === 'managed'); }
function proBadgeHTML(v, cls) {
  if (!isProVenue(v)) return '';
  return ` <span class="pro-badge${cls ? ' ' + cls : ''}" title="Spotd Pro venue"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg><span class="sr-only">Spotd </span>Pro</span>`;
}

function standardCardHTML(v, delay, first = false) {
  const hasPhoto = !!(v.photo_url || (v.photo_urls && v.photo_urls.length));
  const photoUrl = v.photo_url || (v.photo_urls && v.photo_urls[0]) || '';
  const cached   = state.reviewCache[v.id] || [];
  const avg      = avgFromList(cached);
  const faved    = isFavorite(v.id);
  const todayH   = getTodayHours(v);
  const count    = state.goingCounts[v.id] || 0;

  const photoEl = hasPhoto
    ? `<img class="card-std-img" src="${esc(optImg(photoUrl, 320))}" data-raw="${esc(photoUrl)}" alt="${esc(v.name)}" loading="${first ? 'eager' : 'lazy'}" decoding="async"${first ? ' fetchpriority="high"' : ''}
        onerror="${IMG_FALLBACK}this.outerHTML='<div class=\\'ph-art${_phCls(v)} card-std-nophoto\\'></div>'">`
    : venuePhHTML(v, 'card-std-nophoto');

  const yelpEl = v.yelp_rating ? `<div class="card-std-stars"><span class="s-lit">★</span> ${v.yelp_rating}${v.yelp_review_count ? `<span class="s-count">(${v.yelp_review_count})</span>` : ''}</div>` : '';
  const starsEl = yelpEl || _spotdStarsHTML(cached);

  const isMeIn = state.goingByMe.has(v.id);

  return `<div class="card-std" data-id="${v.id}" data-vid="${v.id}" role="article" aria-label="${esc(v.name)}"
    onclick="openModal('${v.id}','venue')" style="${delay === false ? 'animation:none' : `animation-delay:${delay}ms`}">
    ${photoEl}
    <div class="card-std-body">
      ${cardStatusChipsHTML(v)}
      ${cardHeadlineHTML(v, 'card-std-headline')}
      <div class="card-std-name${cardDealText(v) ? '' : ' card-std-name--lead'}"><button type="button" class="card-link" aria-label="${esc(_cardAriaLabel(v))}" onclick="event.stopPropagation();openModal('${v.id}','venue')">${esc(v.name)}</button>${proBadgeHTML(v)}</div>
      <div class="card-std-meta">${[cardDistance(v), v.neighborhood, v.cuisine, todayH].filter(Boolean).map(esc).join(' · ')}</div>
      ${eventChipsHTML(v)}
      ${count > 0 ? `<div class="card-std-going">🔥 ${count} checked in tonight</div>` : starsEl}
      <button class="card-std-checkin${isMeIn ? ' joined' : ''}" data-vid="${v.id}"
        onclick="event.stopPropagation();doGoingTonight('${v.id}',this)">${isMeIn ? '✓ Checked In' : '+ Check In'}</button>
    </div>
    <button class="card-std-fav${faved ? ' faved' : ''}" data-fav-for="${v.id}" aria-label="Save ${esc(v.name)}" aria-pressed="${faved}"
      onclick="event.stopPropagation();doFavorite('${v.id}','venue',this)">${faved ? '★' : '☆'}</button>
  </div>`;
}


// ═══════════════════════════════════════
// BRANDED LOADER — first-load state for the venue feed (fix A, 2026-12-08).
// A coral→amber Spotd pin that drops in and bobs over a soft ripple, with
// "Finding tonight's spots in {city}". Motion is transform/opacity only and
// uses the motion tokens; reduced-motion users get a static pin + a slow fade.
// ═══════════════════════════════════════
function spotdLoaderHTML(cityName, label) {
  const msg = label || (cityName ? `Finding tonight's spots in ${esc(cityName)}` : "Finding tonight's spots");
  return `<div class="spotd-loader" role="status" aria-live="polite">
    <div class="spotd-loader-mark" aria-hidden="true">
      <span class="spotd-loader-ring"></span><span class="spotd-loader-ring spotd-loader-ring--2"></span>
      <span class="spotd-loader-shadow"></span>
      <svg class="spotd-loader-pin" viewBox="0 0 48 60" width="48" height="60">
        <defs><linearGradient id="spotdLoaderGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FF6B4A"/><stop offset="1" stop-color="#F59E0B"/></linearGradient></defs>
        <path d="M24 2C12.4 2 3 11.2 3 22.6 3 37.8 24 58 24 58s21-20.2 21-35.4C45 11.2 35.6 2 24 2z" fill="url(#spotdLoaderGrad)"/>
        <circle cx="24" cy="22.5" r="7.5" fill="#fff"/>
      </svg>
    </div>
    <div class="spotd-loader-label">${msg}</div>
  </div>`;
}


// ═══════════════════════════════════════
// HELPER — avatar circles for going-tonight
// ═══════════════════════════════════════
function goingAvatars(venueId, count) {
  // Generate placeholder initials for the going-tonight avatars
  // In a future version, pull real profile data
  const initials = ['JK','TM','AL','SR','MK','LN','DP','RG'];
  const n = Math.min(count, 3);
  let html = '';
  for (let i = 0; i < n; i++) {
    html += `<span>${initials[i % initials.length]}</span>`;
  }
  if (count > 3) html += `<span>+${count - 3}</span>`;
  return html;
}

const _favInFlight = new Set();
async function doFavorite(itemId, itemType, btn) {
  if (!currentUser) { openAuth('signin', 'favorite'); return; }
  // In-flight guard (mirrors the 2026-10-20 check-in guard): a double-tap
  // otherwise issues two inserts — the second hits the favorites
  // unique(user_id, item_id) constraint, and a tap pair meant as
  // save-then-unsave lands as a single save.
  const favKey = String(itemId);
  if (_favInFlight.has(favKey)) return;
  _favInFlight.add(favKey);
  try {
  if(typeof haptic==='function')haptic('light');
  const added = await toggleFavorite(itemId, itemType);
  // null = the write was rejected: leave every star exactly as it was and
  // say so, instead of flipping to a state the server never confirmed.
  if (added === null) { showToast('Could not save — try again'); return; }
  // The modal save button and the grid card behind it are separate DOM nodes —
  // flip every save star for this item to the server-confirmed state so the
  // card behind the modal can't go stale (was: only the tapped button updated).
  const star = added ? '★' : '☆';
  document.querySelectorAll(`[data-fav-for="${CSS.escape(String(itemId))}"]`).forEach(b => {
    b.textContent = star; b.classList.toggle('faved', added);
    if (b.hasAttribute('aria-pressed')) b.setAttribute('aria-pressed', String(added));
  });
  showToast(added ? 'Saved ★' : 'Removed');
  if(added && typeof promptPushIfAppropriate==='function') promptPushIfAppropriate();
  } finally { _favInFlight.delete(favKey); }
}
function openFavView() {
  if (!currentUser) { openAuth('signin', 'favorite'); return; }
  state.favFilterOn = true;
  document.getElementById('favFilterBtn').classList.add('active');
  applyFilters(); updateChips();
}
function toggleFavFilter() {
  if (!currentUser) { openAuth('signin', 'favorite'); return; }
  state.favFilterOn = !state.favFilterOn;
  document.getElementById('favFilterBtn').classList.toggle('active', state.favFilterOn);
  applyFilters(); updateChips();
}

// ── MODAL ──────────────────────────────────────────────
async function openModal(id, type = 'venue') {
  if(typeof haptic==='function')haptic('light');
  state.activeItemId   = id;
  state.activeItemType = type;
  const items = type === 'venue' ? state.venues : state.events;
  const item  = items.find(x => String(x.id) === String(id));
  if (!item) return null;
  track(type === 'event' ? 'event_modal_opened' : 'venue_modal_opened', { item_id: id, name: item.name, city: state.city?.slug });
  if (type !== 'event') { try { window.spotdImpView && window.spotdImpView(id, 'app_modal'); } catch (e) {} }
  renderModal(item, type, []);
  if (type === 'venue') { _vsLoadPeople(item); _vsStartTicker(); }
  // Double-rAF before opening the overlay so the modal's initial markup has
  // a clean paint before the slide-up animation starts — avoids a snap on
  // slower iOS devices where layout settles mid-animation otherwise.
  requestAnimationFrame(() => requestAnimationFrame(() => openOverlay('modalOverlay')));
  const reviews = await getCachedReviews(id, type);
  const le = document.getElementById(`rlist-${id}`);
  const ae = document.getElementById(`ravg-${id}`);
  if (le) le.innerHTML = renderReviewList(reviews, id, type);
  if (ae) ae.innerHTML = avgHTML(reviews);
  // Load venue follow state (deal alerts button)
  if (type === 'venue' && currentUser) {
    isFollowingVenue(currentUser.id, id).then(following => {
      if (following === null) return;
      const fb = document.getElementById(`venue-follow-btn-${id}`);
      if (fb) {
        fb.classList.toggle('following', following);
        const lbl = fb.querySelector('.modal-action-label');
        if (lbl) lbl.textContent = following ? 'Following' : 'Alerts';
      }
    });
  }
  // Load UGC check-in photos + tagged posts feed
  if (type === 'venue') {
    fetchCheckinPhotos(id).then(allPosts => {
      // null = the read FAILED (db.js tri-state, Sofia 2026-12-03): say so
      // instead of silently dropping the venue's crowd photos and posts,
      // which read as "nobody has posted here" on a venue that has posts.
      if (allPosts === null) {
        const elFail = document.getElementById(`ugc-photos-${id}`);
        if (elFail) elFail.innerHTML = '<div class="no-reviews reviews-load-error">Could not load photos and posts — reopen this spot to try again</div>';
        return;
      }
      // The strip is for visual posts (photo or editorial-with-hero) only.
      const photoPosts = allPosts.filter(p => p.photo_url);
      const elPhotos = document.getElementById(`ugc-photos-${id}`);
      if (elPhotos) elPhotos.innerHTML = renderCheckinPhotos(photoPosts, id);
      // The feed list shows ALL post types — text-only get included here.
      const elPosts = document.getElementById(`venue-posts-${id}`);
      if (elPosts) elPosts.innerHTML = renderVenuePosts(allPosts, id);
      observeFeedVideos();
    });
  }
  return item;
}

async function getCachedReviews(id, type) {
  const key = `${type}-${id}`;
  const now  = Date.now();
  if (state.reviewCache[key] && (now - state.reviewCacheTime[key]) < CACHE_MS) return state.reviewCache[key];
  const r = await fetchReviews(id, type);
  // fetchReviews returns null on a failed load (Sofia 2026-10-30): pass the
  // failure through and do NOT cache it — caching it as an empty list
  // pinned the "no reviews yet" masquerade for the whole CACHE_MS window.
  if (r === null) return null;
  state.reviewCache[key] = r; state.reviewCacheTime[key] = now; return r;
}
async function refreshReviews(id, type) {
  delete state.reviewCache[`${type}-${id}`];
  const r  = await getCachedReviews(id, type);
  const le = document.getElementById(`rlist-${id}`);
  const ae = document.getElementById(`ravg-${id}`);
  if (le) le.innerHTML = renderReviewList(r, id, type);
  if (ae) ae.innerHTML = avgHTML(r);
  // Patch just this venue's card rating instead of rebuilding the whole grid.
  // A failed reload (r === null) must not overwrite the cached list or strip
  // the card's stars via _patchCardRating's empty fallback (Sofia 2026-10-30).
  if (r !== null) {
    state.reviewCache[id] = r;
    _patchCardRating(id);
  }
}
function _patchCardRating(id) {
  const card = document.querySelector(`#cardsGrid .card-std[data-id="${id}"]`);
  if (!card) return;
  const v = state.venues.find(x => String(x.id) === String(id));
  if (!v || v.yelp_rating) return; // Yelp line shown — unaffected by Spotd reviews
  const html = _spotdStarsHTML(state.reviewCache[id] || []);
  const el = card.querySelector('.card-std-stars');
  if (el) { if (html) el.outerHTML = html; else el.remove(); }
  else if (html) card.querySelector('.card-std-checkin')?.insertAdjacentHTML('beforebegin', html);
}

function avgHTML(reviews) {
  if (!reviews || !reviews.length) return '';
  const avg = avgFromList(reviews);
  return `${starHTML(avg, 5, 11)} <span class="review-summary-sub">${avg.toFixed(1)} · ${reviews.length} review${reviews.length !== 1 ? 's' : ''}</span>`;
}

// Deals vs menu highlights (Fix #13): the `deals` array mixes time-bound
// specials ("$5 margaritas 3-6pm") with plain menu highlights ("Wood-fired
// pizzas"). Split them so each gets an honest label. Pure + tested.
const _DEAL_SIGNALS = [
  /\$\s*\d/, /(\d+)\s*%/, /\boff\b/i, /half[ -]?price/i, /\bbogo\b/i,
  /2[ -]?for[ -]?\d?/i, /happy\s*hour/i, /all[ -]?day/i, /late[ -]?night/i,
  /\b(mon(day)?|tue(sday)?|wed(nesday)?|thu(rsday)?|fri(day)?|sat(urday)?|sun(day)?)\b/i,
  /\d\s*(am|pm)\b/i, /\d\s*[–-]\s*\d\s*(am|pm)?\b/,
];
function _isTimeBoundDeal(text) {
  const s = String(text || '');
  return _DEAL_SIGNALS.some(re => re.test(s));
}
function _splitDealsAndMenu(deals) {
  const list = (deals || []).filter(Boolean);
  const timeBound = list.filter(_isTimeBoundDeal);
  const menu = list.filter(d => !_isTimeBoundDeal(d));
  return { timeBound, menu };
}
function _dealItemHTML(d) {
  return `<div class="modal-deal-item"><div class="modal-deal-arrow"></div>${esc(d)}</div>`;
}
// Renders the venue modal's deals block: time-bound specials under
// "Deals & Specials", plain menu highlights under their own label.
function _dealsBlockHTML(v) {
  const { timeBound, menu } = _splitDealsAndMenu(v.deals);
  if (!timeBound.length && !menu.length) return '';
  let html = '';
  if (timeBound.length) {
    html += `<div class="modal-section-label">Deals &amp; Specials</div>` +
      timeBound.map(_dealItemHTML).join('');
  }
  if (menu.length) {
    html += `<div class="modal-section-label" style="margin-top:14px">Menu Highlights</div>` +
      menu.map(_dealItemHTML).join('');
  }
  return html;
}

// Venue-sheet hero photo persistence (fix B, 2026-12-08). On iOS WKWebView the
// hero <img> could come back blank after scrolling down the sheet and back up
// (WebKit drops the offscreen image layer and the async re-decode left it
// unpainted), so the "no photo" pin placeholder BEHIND it showed through.
// Once the photo has really loaded: (1) paint the same, already-cached URL as
// the slide's/wrap's own background-image, so a repaint gap shows the photo,
// never the placeholder; (2) mark the wrap .has-photo, which removes the
// placeholder entirely — it is only for photos that genuinely failed.
function _heroImgLoaded(img, primary) {
  img.classList.add('is-loaded');
  const wrap = img.closest('.modal-hero-wrap');
  if (!wrap) return;
  wrap.classList.add('img-ready');
  const url = img.currentSrc || img.src;
  if (url) {
    const host = img.closest('.modal-hero-slide') || wrap;
    host.style.backgroundImage = `url("${url.replace(/"/g, '%22')}")`;
    host.classList.add('hero-bg');
  }
  if (primary) wrap.classList.add('has-photo');
}

// A hero photo that failed for good (after the optimized → raw retry): drop
// its slide AND its dot, so a venue whose stored photos are all dead (Far
// Corner's URLs 301 to an HTML page) doesn't swipe through N identical
// placeholders. With nothing left the hero becomes the single designed
// no-photo hero (.ph-art stack on the wrap): no dots, no dead lightbox tap.
function _heroImgFailed(img) {
  const wrap = img.closest('.modal-hero-wrap');
  if (!wrap) return;
  wrap.classList.add('img-ready');
  const slide = img.closest('.modal-hero-slide');
  const track = slide && slide.parentElement;
  if (slide) {
    const idx = [...track.children].indexOf(slide);
    slide.remove();
    const dot = wrap.querySelectorAll('.modal-hero-dot')[idx];
    if (dot) dot.remove();
  } else img.remove();
  const left = track ? track.querySelectorAll('.modal-hero-slide').length : 0;
  if (left <= 1) wrap.querySelector('.modal-hero-dots')?.remove();
  if (!left && !wrap.classList.contains('has-photo')) {
    if (track) track.remove();
    wrap.classList.remove('modal-hero-carousel');
    wrap.classList.add('modal-hero-wrap--nophoto');
    wrap.removeAttribute('onclick');
  } else if (track) _syncModalDots(track);
}

function renderModal(v, type, reviews) {
  const faved   = isFavorite(v.id);
  const isVenue = type === 'venue';
  const photos  = v.photo_urls?.length ? v.photo_urls : (v.photo_url ? [v.photo_url] : []);
  const photo   = photos[0] || '';
  const checkInCount = state.goingCounts[v.id] || 0;
  const isMeIn  = state.goingByMe.has(v.id);
  // Read the SAME key getCachedReviews writes (`${type}-${id}`) and only
  // while it is fresh: the old unprefixed read almost always missed (so the
  // count below never rendered on open), and after a review post/refresh —
  // the one path that writes the unprefixed key — it served that snapshot
  // forever, contradicting the freshly loaded list + average (Sofia 2026-11-21).
  const _rcKey  = `${type}-${v.id}`;
  const _rcHit  = state.reviewCache[_rcKey] && (Date.now() - (state.reviewCacheTime[_rcKey] || 0)) < CACHE_MS;
  const cached  = _rcHit ? state.reviewCache[_rcKey] : (reviews || []);
  const avg     = avgFromList(cached);

  document.getElementById('modalContent').innerHTML = `
    ${photo ? `
    <div class="modal-hero-wrap${photos.length > 1 ? ' modal-hero-carousel' : ''}"${photos.length > 1 ? '' : ` onclick="openPhotoLightbox('${_jsq(photo)}','${_jsq(v.name)}')"`}>
      <div class="modal-hero-empty">${icn('pin', 44)}${v.neighborhood ? `<div class="modal-hero-hood">${esc(v.neighborhood)}</div>` : ''}</div>
      ${photos.length > 1
        ? `<div class="modal-hero-track" onscroll="_syncModalDots(this)">
            ${photos.map((p, i) => `<div class="modal-hero-slide" onclick="openPhotoLightbox('${_jsq(p)}','${_jsq(v.name)}')"><img src="${esc(optImg(p, 1080))}" data-raw="${esc(p)}" alt="${esc(v.name)}" ${i === 0 ? 'loading="eager" fetchpriority="high" decoding="sync"' : 'loading="lazy" decoding="async"'} onload="_heroImgLoaded(this,${i === 0})" onerror="${IMG_FALLBACK}_heroImgFailed(this)"></div>`).join('')}
          </div>`
        : `<img src="${esc(optImg(photo, 1080))}" data-raw="${esc(photo)}" alt="${esc(v.name)}" loading="eager" fetchpriority="high" decoding="sync" onload="_heroImgLoaded(this,true)" onerror="${IMG_FALLBACK}_heroImgFailed(this)">`}
      <div class="modal-hero-grad"></div>
      ${!isVenue ? `<div class="modal-hero-tag">${esc(v.event_type || 'Event')}</div>` : ''}
      <div class="modal-hero-name">${esc(v.name)}${v.owner_verified ? ' ✓' : ''}${proBadgeHTML(v, 'pro-badge--photo')}</div>
      <button class="modal-hero-fav${faved ? ' faved' : ''}" data-fav-for="${v.id}" onclick="event.stopPropagation();doFavorite('${v.id}','${type}',this)">${faved ? '★' : '☆'}</button>
      ${photos.length > 1 ? `<div class="modal-hero-dots">${photos.map((_, i) => `<span class="modal-hero-dot${i === 0 ? ' on' : ''}"></span>`).join('')}</div>` : ''}
    </div>` : `
    <div class="modal-hero-wrap modal-hero-wrap--nophoto img-ready">
      <div class="modal-hero-empty">${icn('pin', 44)}${v.neighborhood ? `<div class="modal-hero-hood">${esc(v.neighborhood)}</div>` : ''}</div>
      <div class="modal-hero-grad"></div>
      ${!isVenue ? `<div class="modal-hero-tag">${esc(v.event_type || 'Event')}</div>` : ''}
      <div class="modal-hero-name">${esc(v.name)}${v.owner_verified ? ' ✓' : ''}${proBadgeHTML(v, 'pro-badge--photo')}</div>
      <button class="modal-hero-fav${faved ? ' faved' : ''}" data-fav-for="${v.id}" onclick="event.stopPropagation();doFavorite('${v.id}','${type}',this)">${faved ? '★' : '☆'}</button>
    </div>`}

    ${isVenue ? _vsNowBlockHTML(v, isMeIn, checkInCount) : ''}

    <div class="modal-actions-grid${isVenue ? ' modal-actions-grid--secondary' : ''}">
      ${isVenue ? '' : `<button type="button" class="modal-action primary" onclick="getDirections(${v.lat || 'null'}, ${v.lng || 'null'}, '${esc((v.name || '').replace(/'/g, "\\'"))}')">
        <span class="modal-action-icon">${icn('map',20)}</span>
        <span class="modal-action-label">Directions</span>
      </button>`}
      <button type="button" class="modal-action" onclick="openVenueWebsite('${v.id}')">
        <span class="modal-action-icon">${icn('globe',20)}</span>
        <span class="modal-action-label">Website</span>
      </button>
      <button type="button" class="modal-action" onclick="shareItem('${v.id}','${type}')">
        <span class="modal-action-icon">${icn('share',20)}</span>
        <span class="modal-action-label">Share</span>
      </button>
      ${currentUser ? `<button type="button" class="modal-action" onclick="dmOpenVenueSharePicker('${v.id}')">
        <span class="modal-action-icon">${icn('comment',20)}</span>
        <span class="modal-action-label">Send</span>
      </button>` : `<button type="button" class="modal-action" onclick="openAuth('signin','venue')">
        <span class="modal-action-icon">${icn('bell',20)}</span>
        <span class="modal-action-label">Alerts</span>
      </button>`}
      ${isVenue ? `<button type="button" class="modal-action" onclick="openAddToList('${v.id}')">
        <span class="modal-action-icon">${icn('bookmark',20)}</span>
        <span class="modal-action-label">Add to List</span>
      </button>` : ''}
    </div>

    ${isAdmin() && isVenue ? `<button class="admin-edit-btn" onclick="adminEditVenue('${v.id}')">✏️ Edit Venue</button>` : ''}


    <div class="modal-body-inner">
      <div class="modal-loc-row">
        ${(v.neighborhood || (isVenue && v.cuisine)) ? `<span class="modal-hood">${[v.neighborhood, isVenue ? v.cuisine : ''].filter(Boolean).map(esc).join(' · ')}</span>` : ''}
        ${v.address ? `<span class="modal-addr">${ICN.pin} ${esc(v.address)}</span>` : ''}
      </div>

      <div class="s-div"></div>
      <div class="modal-section-label">${isVenue ? 'Hours' : 'Schedule'}</div>
      ${renderScheduleBlock(v, TODAY)}

      ${isVenue ? `
        ${(() => { const tags = AMENITIES.filter(a => v[a.key]).map(a => `<span class="amenity-tag amenity-tag--${a.key}">${icn(a.icon,12)} ${a.label}</span>`).join(''); return tags ? `<div class="amenity-tags amenity-tags--modal" style="margin-top:10px">${tags}</div>` : ''; })()}
        <div class="s-div"></div>

        ${_vsLaterDealsHTML(v)}
        ${(() => {
          const evs = venueEvents(v);
          if (!evs.length) return '';
          // "Tonight" is the VENUE's day, not the browser's: TODAY is the
          // device-local day, so a user browsing another city (Spotd spans
          // PT/CT/ET) — or simply in a different timezone than the venue —
          // got the badge on the wrong day's events. The schedule block in
          // this same sheet already verdicts on zonedNow(v.city_slug) for
          // exactly this reason (Sofia 2026-11-21).
          const evDay = (typeof zonedNow === 'function' ? zonedNow(v.city_slug)?.dayName : null) || TODAY;
          return `<div class="s-div"></div><div class="modal-section-label">Events at this venue</div>
          <div class="s-events-list">${evs.map(e => {
            const evToday = (e.days||[]).includes(evDay);
            return `<div class="s-event-item">
              <div class="s-event-top">
                <span class="s-event-name">${esc(e.name||e.event_type)}</span>
                <span class="card-event-type">${esc(e.event_type||'')}</span>
                ${evToday ? `<span style="font-size:10px;color:var(--teal);font-weight:700">TONIGHT</span>` : ''}
              </div>
              <div class="s-event-meta">${(e.days||[]).join(', ')} · ${esc(e.hours||'')}${e.price && e.price !== 'Free' ? ` · ${esc(e.price)}` : ' · Free'}</div>
              ${e.description ? `<div class="s-event-desc">${esc(e.description)}</div>` : ''}
            </div>`;
          }).join('')}</div>`;
        })()}
      ` : `
        <div class="s-div"></div>
        <div class="modal-section-label">About</div>
        <p style="font-size:14px;color:var(--muted);line-height:1.6">${esc(v.description || '')}</p>
        ${v.venue_name ? `<div style="margin-top:8px;font-family:'DM Mono',monospace;font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:.08em">At ${esc(v.venue_name)}</div>` : ''}
        ${v.price ? `<div style="font-family:'DM Mono',monospace;font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:.08em">Entry: ${esc(v.price)}</div>` : ''}
      `}

      ${isVenue ? `<div id="ugc-photos-${v.id}"></div>` : ''}
      ${isVenue ? `<div id="venue-posts-${v.id}"></div>` : ''}
      <div class="s-div"></div>
      <div class="modal-section-label">Reviews</div>
      ${v.yelp_rating ? `<div class="modal-ext-rating">${starHTML(v.yelp_rating, 5, 12)} <span>${v.yelp_rating} on Yelp${v.yelp_review_count ? ` · ${v.yelp_review_count.toLocaleString()} review${v.yelp_review_count !== 1 ? 's' : ''}` : ''}</span></div>` : ''}
      <div class="modal-sub-label">Spotd reviews${cached.length ? ` · ${avg.toFixed(1)} ★ (${cached.length})` : ''}</div>
      <span id="ravg-${v.id}"></span>
      <div class="review-form">
        <div class="star-picker" id="sp-${v.id}" data-val="0">${[1,2,3,4,5].map(n => `<button class="sp" onclick="pickStar('${v.id}',${n})">★</button>`).join('')}</div>
        ${!currentUser ? `<p class="review-guest-note">Posting as guest — <button class="auth-switch-btn" onclick="openAuth('signin','review')">sign in</button> to manage reviews</p>` : ''}
        <input class="field" id="rname-${v.id}" type="text" value="${currentUser ? esc(currentUser.user_metadata?.full_name || '') : ''}" placeholder="Your name" ${currentUser ? 'style="display:none"' : ''} autocomplete="name">
        <textarea class="field" id="rtext-${v.id}" placeholder="How was it?" rows="3"></textarea>
        <button class="btn-submit" onclick="submitReview('${v.id}','${type}')">Post Review</button>
      </div>
      <div class="reviews-list" id="rlist-${v.id}">${reviews.length ? renderReviewList(reviews, v.id, type) : '<div class="no-reviews">Loading…</div>'}</div>
      ${v.yelp_rating ? '<div class="modal-yelp-attr">Some rating data provided by Yelp</div>' : ''}
    </div>`;
}

function renderReviewList(reviews, itemId, type) {
  // null = the load FAILED (fetchReviews, Sofia 2026-10-30) — a state the
  // user can act on (retry), never the empty state below: telling a user
  // "be the first" on a venue that already has reviews is wrong data.
  if (!reviews) return `<div class="no-reviews reviews-load-error">Could not load reviews — check your connection and reopen this spot to try again</div>`;
  if (!reviews.length) return `<div class="no-reviews">No Spotd reviews yet — be the first</div>`;
  return reviews.map(r => {
    const isOwn = currentUser && r.user_id === currentUser.id;
    const name  = r.profiles?.display_name || r.name || 'Anonymous';
    const nameEl = r.user_id && !isOwn
      ? `<span class="review-author review-author--link" onclick="openPublicProfile('${r.user_id}')">${esc(name)}</span>`
      : `<span class="review-author">${esc(name)}${isOwn ? ' <span class="review-you">(you)</span>' : ''}</span>`;
    return `<div class="review-item">
      <div class="review-head">
        ${nameEl}
        <span class="review-stars">${starHTML(r.rating, 5, 11)}</span>
        <span class="review-date">${fmtDate(r.created_at)}</span>
      </div>
      ${r.text ? `<div class="review-text">${esc(r.text)}</div>` : ''}
      ${isOwn ? `<div class="review-acts">
        <button class="review-act" onclick="openEditReview('${r.id}','${itemId}','${type}',${r.rating},'${_jsq(r.text || '')}')">Edit</button>
        <button class="review-act del" onclick="doDeleteReview('${r.id}','${itemId}','${type}')">Delete</button>
      </div>` : `<div class="review-acts"><button class="review-act" onclick="openReportMenu('review','${r.id}','${r.user_id}')">Report</button></div>`}
    </div>`;
  }).join('');
}

function pickStar(itemId, n) {
  if(typeof haptic==='function')haptic('light');
  const p = document.getElementById(`sp-${itemId}`);
  p.dataset.val = n;
  p.querySelectorAll('.sp').forEach((b, i) => b.classList.toggle('lit', i < n));
}
// In-flight guard for submitReview (Sofia 2026-10-29): postReview inserts
// a brand-new reviews row on every call and nothing dedupes, so a double-tap
// on Post Review (or a second tap while a slow insert is in flight — the
// button was never disabled and the form only clears AFTER the await)
// posted the same review twice, inflating the venue's review count/average.
// Same race class as the check-in (2026-10-20) and favorite (2026-10-27)
// double-tap guards.
const _reviewInFlight = new Set();
async function submitReview(itemId, type) {
  if(typeof haptic==='function')haptic('medium');
  const rating = parseInt(document.getElementById(`sp-${itemId}`).dataset.val || '0');
  if (!rating) { showToast('Pick a star rating first'); return; }
  const rKey = `${type}:${itemId}`;
  if (_reviewInFlight.has(rKey)) return;
  _reviewInFlight.add(rKey);
  const text      = document.getElementById(`rtext-${itemId}`)?.value.trim();
  const guestName = document.getElementById(`rname-${itemId}`)?.value.trim() || 'Anonymous';
  const { error } = await postReview({ itemId, itemType: type, rating, text, guestName });
  if (error) { _reviewInFlight.delete(rKey); showToast('Error: ' + error.message); return; }
  _reviewInFlight.delete(rKey);
  const p = document.getElementById(`sp-${itemId}`);
  p.dataset.val = '0'; p.querySelectorAll('.sp').forEach(b => b.classList.remove('lit'));
  const te = document.getElementById(`rtext-${itemId}`); if (te) te.value = '';
  await refreshReviews(itemId, type);
  showToast('Review posted!');
  if (typeof promptPushIfAppropriate === 'function') setTimeout(() => promptPushIfAppropriate(), 500);
}
function closeModal(e) { if (e && e.target !== document.getElementById('modalOverlay')) return; closeOverlay('modalOverlay'); }

function openVenueWebsite(id) {
  const all = [...state.venues, ...state.events];
  const v = all.find(x => String(x.id) === String(id));
  let url;
  if (v && v.url && v.url !== '#' && v.url.trim() !== '') {
    url = v.url;
  } else {
    const name = v ? v.name : '';
    const city = state.city?.name || 'San Diego';
    url = 'https://www.google.com/search?q=' + encodeURIComponent(name + ' ' + city);
  }
  // On native iOS, open in SFSafariViewController (in-app browser)
  if (window.spotdNative?.openBrowser) {
    window.spotdNative.openBrowser(url);
  } else {
    // Web: open in a NEW tab, like getDirections does. Assigning
    // window.location.href navigated the whole app away to the venue's
    // site (or a Google search for the 81/675 SD venues with no URL on
    // file) and discarded the user's feed scroll, filters and open
    // sheet — every Website tap was a full session exit (Sofia 2026-10-29).
    window.open(url, '_blank', 'noopener');
  }
}

// ── EDIT REVIEW ────────────────────────────────────────
function openEditReview(reviewId, itemId, type, rating, text) {
  document.getElementById('editContent').innerHTML = `
    <div class="s-name" style="font-size:20px">Edit Review</div>
    <div class="review-form" style="margin-top:14px">
      <div class="star-picker" id="epick" data-val="${rating}">${[1,2,3,4,5].map((n,i) => `<button class="sp${i<rating?' lit':''}" onclick="pickEditStar(${n})">★</button>`).join('')}</div>
      <textarea class="field" id="etext" rows="4">${esc(text)}</textarea>
      <div style="display:flex;gap:8px">
        <button class="btn-submit" style="flex:1" onclick="saveEditReview('${reviewId}','${itemId}','${type}')">Save</button>
        <button class="btn-sec" onclick="closeOverlay('editOverlay')">Cancel</button>
      </div>
    </div>`;
  openOverlay('editOverlay');
}
function pickEditStar(n) { const p = document.getElementById('epick'); p.dataset.val = n; p.querySelectorAll('.sp').forEach((b,i) => b.classList.toggle('lit', i<n)); }
async function saveEditReview(reviewId, itemId, type) {
  const rating = parseInt(document.getElementById('epick').dataset.val || '0');
  const text   = document.getElementById('etext').value.trim();
  if (!rating) { showToast('Pick a rating'); return; }
  const { error } = await updateReview(reviewId, { rating, text });
  if (error) { showToast('Error: ' + error.message); return; }
  delete state.reviewCache[`${type}-${itemId}`];
  closeOverlay('editOverlay');
  showToast('Review updated');
  if (state.activeItemId === itemId) refreshReviews(itemId, type);
}
function doDeleteReview(reviewId, itemId, type) {
  confirmAction({
    title: 'Delete this review?',
    message: 'Your rating, text, and any photos will be removed.',
    confirmText: 'Delete',
    danger: true,
    onConfirm: async () => {
      const error = await deleteReview(reviewId);
      if (error) { showToast('Error: ' + error.message); return; }
      delete state.reviewCache[`${type}-${itemId}`];
      showToast('Review deleted');
      if (state.activeItemId === itemId) refreshReviews(itemId, type);
      else { delete state.reviewCache[itemId]; _patchCardRating(itemId); }
    },
  });
}
function closeEditReview(e) { if (e && e.target !== document.getElementById('editOverlay')) return; closeOverlay('editOverlay'); }

// ── AUTH ───────────────────────────────────────────────
// ══════════════════════════════════════════════════════════
// PHASE 6 — ONBOARDING FUNCTIONAL REWORK (2026-12-08)
// Deferred sign-in (account gate), location priming, alert preferences with
// frequency promises, time-to-first-check-in. Steps are instrumented into
// analytics_events through track().
// ══════════════════════════════════════════════════════════

// (d) The first save / check-in / follow opens this, framed by what the
// account gets them for that action. "Not now" keeps them browsing.
const ACCOUNT_GATE = {
  favorite: { trigger: 'save',    title: 'Save it for later',          sub: 'A free account keeps your saved spots in one list, on every device.' },
  checkin:  { trigger: 'checkin', title: 'Check in and share your night', sub: 'A free account lets you check in, add a photo and tag the friends you’re with.' },
  follow:   { trigger: 'follow',  title: 'Follow and stay in the loop',  sub: 'A free account lets you follow people, venues and neighborhoods and see their check-ins.' },
  social:   { trigger: 'share',   title: 'See what your friends are up to', sub: 'A free account shows check-ins from people you follow and lets you share your night.' },
  profile:  { trigger: 'profile', title: 'Save spots and plan with friends', sub: 'A free account keeps your saved spots, check-ins and friends in one place.' },
};
function openAccountGate(context) {
  const g = ACCOUNT_GATE[context];
  if (!g) return;
  document.getElementById('accountGateOverlay')?.remove();
  window._gateTrigger = g.trigger;
  const ov = document.createElement('div');
  ov.className = 'overlay ovl-slide gate-overlay';
  ov.id = 'accountGateOverlay';
  ov.onclick = e => { if (e.target === ov) accountGateNotNow(); };
  ov.innerHTML = `
    <div class="sheet sheet--no-x gate-sheet" role="dialog" aria-modal="true" aria-labelledby="gateTitle">
      <div class="sheet-handle"></div>
      <div class="gate-icon gate-icon--${g.trigger}" aria-hidden="true">${g.trigger === 'save' ? icn('star', 26) : g.trigger === 'checkin' ? icn('pin', 26) : g.trigger === 'profile' ? icn('heart', 26) : icn('users', 26)}</div>
      <div class="gate-title" id="gateTitle">${esc(g.title)}</div>
      <p class="gate-sub">${esc(g.sub)}</p>
      <div class="gate-actions">
        <button type="button" class="btn-apple" onclick="accountGateChoose('apple')">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.05 20.28c-.98.95-2.05.88-3.08.4-1.09-.5-2.08-.51-3.23 0-1.44.64-2.2.45-3.06-.4C3.79 16.17 4.36 9.04 8.86 8.78c1.18.06 2 .7 2.7.73.98-.2 1.92-.77 2.98-.7 1.27.1 2.23.6 2.84 1.53-2.6 1.54-1.98 4.93.38 5.88-.46 1.2-.67 1.73-1.25 2.78-.85 1.5-2.04 3.37-3.46 3.28zM12.15 8.7c-.15-2.23 1.66-4.07 3.74-4.25.29 2.4-2.17 4.2-3.74 4.25z"/></svg>
          Continue with Apple</button>
        <button type="button" class="btn-google" onclick="accountGateChoose('google')">
          <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59a14.5 14.5 0 0 1 0-9.18l-7.98-6.19a24.0 24.0 0 0 0 0 21.56l7.98-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
          Continue with Google</button>
        <button type="button" class="gate-email" onclick="accountGateChoose('email')">Sign up with email</button>
        <button type="button" class="gate-signin" onclick="accountGateChoose('signin')">I already have an account</button>
        <button type="button" class="gate-notnow" onclick="accountGateNotNow()">Not now</button>
      </div>
    </div>`;
  presentOverlay(ov);
  track('account_gate_shown', { trigger: g.trigger });
}
function accountGateChoose(choice) {
  const trig = window._gateTrigger || '';
  track('account_gate_choice', { trigger: trig, choice });
  const ctx = Object.keys(ACCOUNT_GATE).find(k => ACCOUNT_GATE[k].trigger === trig) || 'other';
  const ov = document.getElementById('accountGateOverlay');
  if (ov) dismissOverlay(ov);
  if (choice === 'apple') { if (typeof doAppleSignIn === 'function') doAppleSignIn(); return; }
  if (choice === 'google') { if (typeof doGoogleSignIn === 'function') doGoogleSignIn(); return; }
  setTimeout(() => openAuth(choice === 'signin' ? 'signin' : 'signup', ctx, { direct: true }), 220);
}
function accountGateNotNow() {
  track('account_gate_choice', { trigger: window._gateTrigger || '', choice: 'not_now' });
  window._gateTrigger = null;
  const ov = document.getElementById('accountGateOverlay');
  if (ov) dismissOverlay(ov);
}
function _accountGateConverted() {
  if (!window._gateTrigger) return;
  track('account_gate_converted', { trigger: window._gateTrigger });
  window._gateTrigger = null;
}

// (c) Location priming — one purpose line before the OS prompt; "Not now"
// keeps the existing deny semantics (asked again on every 3rd open).
function openLocationPrime(onAllow) {
  const ask = () => {
    if (document.getElementById('locPrimeOverlay')) return;
    const ov = document.createElement('div');
    ov.className = 'overlay ovl-slide prime-overlay';
    ov.id = 'locPrimeOverlay';
    ov.onclick = e => { if (e.target === ov) locationPrimeChoice('not_now'); };
    ov.innerHTML = `
      <div class="sheet sheet--no-x prime-sheet" role="dialog" aria-modal="true" aria-labelledby="locPrimeTitle">
        <div class="sheet-handle"></div>
        <div class="gate-icon gate-icon--pin" aria-hidden="true">${icn('pin', 26)}</div>
        <div class="gate-title" id="locPrimeTitle">See what's closest to you</div>
        <p class="gate-sub">Your location only sorts spots by distance — it stays on your phone.</p>
        <div class="gate-actions">
          <button type="button" class="gate-primary" onclick="locationPrimeChoice('allow')">Share my location</button>
          <button type="button" class="gate-notnow" onclick="locationPrimeChoice('not_now')">Not now</button>
        </div>
      </div>`;
    window._locPrimeAllow = onAllow;
    presentOverlay(ov);
    track('location_prime_shown', { surface: 'app' });
  };
  // If the browser/OS has already decided, there is nothing to prime.
  try {
    if (navigator.permissions && navigator.permissions.query) {
      navigator.permissions.query({ name: 'geolocation' }).then(r => {
        if (r.state === 'granted') { onAllow(() => {}); return; }
        if (r.state === 'denied') return;
        ask();
      }).catch(ask);
      return;
    }
  } catch (e) {}
  ask();
}
function locationPrimeChoice(choice) {
  track('location_prime_choice', { choice, surface: 'app' });
  const ov = document.getElementById('locPrimeOverlay');
  const fn = window._locPrimeAllow; window._locPrimeAllow = null;
  if (choice === 'allow' && typeof fn === 'function') {
    // Ask in the same tap so the app-level and per-site prompts arrive
    // back-to-back over this sheet; close it once the OS has answered.
    const btn = ov && ov.querySelector('.gate-primary');
    if (btn) { btn.disabled = true; btn.textContent = 'Waiting for permission…'; }
    let closed = false;
    const close = () => { if (closed) return; closed = true; if (ov) dismissOverlay(ov); };
    fn(close);
    setTimeout(close, 25000);
    return;
  }
  if (ov) dismissOverlay(ov);
  try { localStorage.setItem('spotd-location-deny-count', '0'); } catch (e) {}
}

// (e) Alert preferences. Each switch says what it sends and how often — and
// the server enforces it (profiles.alert_prefs, sql/alert-prefs-20261208.sql:
// push-runner drops daily=false from campaigns; send_push_to_user skips
// social=false). Guests' choices wait in localStorage until sign-in.
const ALERT_PREFS_KEY = 'spotd-alert-prefs';
const ALERT_TYPES = [
  { key: 'daily',  title: 'Tonight’s happy hours', promise: 'A heads-up when happy hours kick off — at most once a day, late afternoon.' },
  { key: 'social', title: 'Your people',            promise: 'When someone follows you, likes, comments on or tags you — only when it happens.' },
];
function _normAlertPrefs(o) {
  o = o || {};
  return { daily: o.daily !== false, social: o.social !== false };
}
function getAlertPrefs() {
  try { return _normAlertPrefs(JSON.parse(localStorage.getItem(ALERT_PREFS_KEY) || '{}')); } catch (e) { return _normAlertPrefs({}); }
}
function alertPrefsToggleHTML(prefs, ns, autosave) {
  const p = _normAlertPrefs(prefs);
  return ALERT_TYPES.map(t => `
    <label class="toggle-row alert-row">
      <input type="checkbox" id="${ns}-alert-${t.key}" ${p[t.key] ? 'checked' : ''}${autosave ? ` onchange="saveAlertPrefs(readAlertPrefsFrom('${ns}'),'settings')"` : ''}>
      <span class="t-track"><span class="t-thumb"></span></span>
      <span class="t-text"><span class="alert-row-title">${t.title}</span><span class="alert-row-promise">${t.promise}</span></span>
    </label>`).join('');
}
function readAlertPrefsFrom(ns) {
  const g = k => { const el = document.getElementById(`${ns}-alert-${k}`); return el ? !!el.checked : true; };
  return { daily: g('daily'), social: g('social') };
}
async function saveAlertPrefs(prefs, surface) {
  const p = _normAlertPrefs(prefs);
  try { localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify(p)); } catch (e) {}
  track('alerts_prefs_saved', { daily: p.daily, social: p.social, surface: surface || '' });
  if (!currentUser) { try { localStorage.setItem(ALERT_PREFS_KEY + '-pending', '1'); } catch (e) {} return true; }
  const { error } = await db.from('profiles').update({ alert_prefs: p }).eq('id', currentUser.id);
  if (error) {
    try { localStorage.setItem(ALERT_PREFS_KEY + '-pending', '1'); } catch (e) {}
    if (surface === 'settings') showToast('Could not save — try again');
    return false;
  }
  try { localStorage.removeItem(ALERT_PREFS_KEY + '-pending'); } catch (e) {}
  if (surface === 'settings') showToast('Alerts updated');
  return true;
}
// A guest who chose alerts before signing up: write their choice to the
// profile on sign-in so the server honors it from the first push.
function _syncAlertPrefsOnAuth() {
  try { if (localStorage.getItem(ALERT_PREFS_KEY + '-pending') === '1') saveAlertPrefs(getAlertPrefs(), 'sync'); } catch (e) {}
}
// The OS notification prompt, with its outcome recorded.
async function requestPushWithTracking(surface) {
  track('push_permission_requested', { surface: surface || '' });
  let granted = false;
  try { granted = typeof requestPushPermission === 'function' ? await requestPushPermission() : false; } catch (e) { granted = false; }
  track('push_permission', { result: granted ? 'granted' : 'denied', surface: surface || '' });
  if (granted && typeof isNative === 'function' && !isNative() && typeof subscribeWebPush === 'function') await subscribeWebPush();
  return granted;
}
// In-app alert sheet (outside onboarding): toggles first, then the OS prompt.
function openAlertPrefsSheet(surface) {
  if (document.getElementById('alertPrefsOverlay')) return;
  const ov = document.createElement('div');
  ov.className = 'overlay ovl-slide prime-overlay';
  ov.id = 'alertPrefsOverlay';
  ov.onclick = e => { if (e.target === ov) alertPrefsSheetChoice('not_now'); };
  ov.innerHTML = `
    <div class="sheet sheet--no-x prime-sheet" role="dialog" aria-modal="true" aria-labelledby="alertPrefsTitle">
      <div class="sheet-handle"></div>
      <div class="gate-icon gate-icon--bell" aria-hidden="true">${icn('bell', 26)}</div>
      <div class="gate-title" id="alertPrefsTitle">Pick your alerts</div>
      <p class="gate-sub">Only what you switch on, and never more often than we say.</p>
      <div class="alert-toggles">${alertPrefsToggleHTML(getAlertPrefs(), 'sheet')}</div>
      <div class="gate-actions">
        <button type="button" class="gate-primary" onclick="alertPrefsSheetChoice('continue')">Continue</button>
        <button type="button" class="gate-notnow" onclick="alertPrefsSheetChoice('not_now')">Not now</button>
      </div>
    </div>`;
  window._alertSheetSurface = surface || 'app';
  presentOverlay(ov);
  track('alerts_prefs_shown', { surface: window._alertSheetSurface });
}
async function alertPrefsSheetChoice(choice) {
  const surface = window._alertSheetSurface || 'app';
  const ov = document.getElementById('alertPrefsOverlay');
  if (choice !== 'continue') {
    track('alerts_prefs_choice', { choice: 'not_now', surface });
    try { localStorage.setItem('pushBannerDismissed', String(Date.now())); } catch (e) {}
    if (ov) dismissOverlay(ov);
    return;
  }
  const prefs = readAlertPrefsFrom('sheet');
  if (ov) dismissOverlay(ov);
  await saveAlertPrefs(prefs, surface);
  if (prefs.daily || prefs.social) {
    const ok = await requestPushWithTracking(surface);
    showToast(ok ? 'Alerts on — change them anytime in Settings' : 'Turn on notifications in Settings to get alerts');
  }
}

// Time to first check-in: from the first onboarding view (or first app open).
function _trackFirstCheckin(venueId) {
  try {
    if (localStorage.getItem('spotd-first-checkin-tracked')) return;
    localStorage.setItem('spotd-first-checkin-tracked', '1');
    const started = Number(localStorage.getItem('spotd-ob-started-at')) || Number(localStorage.getItem('spotd-first-open-at')) || 0;
    track('first_checkin', {
      venue_id: String(venueId || ''),
      seconds_since_start: started ? Math.round((Date.now() - started) / 1000) : -1,
      from_onboarding: !!localStorage.getItem('spotd-ob-started-at'),
    });
  } catch (e) {}
}
try { if (!localStorage.getItem('spotd-first-open-at')) localStorage.setItem('spotd-first-open-at', String(Date.now())); } catch (e) {}

function openAuth(mode = 'signin', context = 'other', opts) {
  // Browse-first: a guest's first save / check-in / follow opens the benefit
  // gate (with "Not now") instead of a bare sign-in form.
  if (!currentUser && ACCOUNT_GATE[context] && !(opts && opts.direct)) { openAccountGate(context); return; }
  track('auth_sheet_shown', { context: context });
  if (typeof resetCreatorDisclosure === 'function') resetCreatorDisclosure();
  renderAuth(mode, context); openOverlay('authOverlay');
}
function closeAuth(e) { if (e && e.target !== document.getElementById('authOverlay')) return; closeOverlay('authOverlay'); }
function renderAuth(mode, context = 'other') {
  const si = mode === 'signin';
  // Match the sheet's pitch to why the user tapped: a Check In tap that lands
  // on "save spots & manage reviews" reads like the wrong door.
  const checkinCtx = context === 'checkin';
  document.getElementById('authContent').innerHTML = `
    <div class="auth-title">${si ? 'Welcome back' : 'Create account'}</div>
    <p class="auth-sub">${si ? (checkinCtx ? 'Sign in to check in and save your night' : 'Sign in to save spots & manage reviews') : 'Free forever — save spots, write reviews'}</p>
    <form id="authForm" onsubmit="event.preventDefault();doAuth('${mode}');" autocomplete="on">
    ${!si ? `<div class="field-group"><div class="field-label">Name</div><input class="field" id="aName" type="text" placeholder="Your name" autocomplete="name"></div>` : ''}
    <div class="field-group"><div class="field-label">Email</div><input class="field" id="aEmail" type="email" placeholder="you@example.com" autocomplete="${si ? 'username' : 'email'}"></div>
    <div class="field-group"><div class="field-label">Password</div><input class="field" id="aPass" type="password" placeholder="${si ? 'Your password' : 'Min 8 characters'}" autocomplete="${si ? 'current-password' : 'new-password'}"></div>
    ${!si ? `
    <div class="field-group">
      <div class="field-label">Phone <span style="font-weight:400;color:var(--muted)">(optional)</span></div>
      <input class="field" id="aPhone" type="tel" placeholder="+1 (555) 000-0000" autocomplete="tel">
    </div>
    <label class="consent-row" id="smsConsentRow" style="display:none">
      <input type="checkbox" id="aSmsConsent">
      <span class="consent-text">I agree to receive promotional texts from Spotd. Message & data rates may apply. Reply STOP to unsubscribe.</span>
    </label>
    <div class="field-group">
      <div class="field-label">Referral code <span style="font-weight:400;color:var(--muted)">(optional)</span></div>
      <input class="field" id="aReferral" type="text" maxlength="6" placeholder="e.g. SHANE7" autocapitalize="characters" autocorrect="off" spellcheck="false" value="${esc((typeof getPendingReferralCode==='function' ? getPendingReferralCode() : '') || '')}">
    </div>
    ` : ''}
    ${!si ? `<div id="creatorDisclosure" class="creator-disclosure" style="display:none">You're following Spotd's creators so your feed isn't empty. Unfollow anyone, anytime.</div>` : ''}
    ${si ? `<button class="auth-forgot" onclick="doForgot()">Forgot password?</button>` : ''}
    <button class="btn-submit" id="authBtn" type="submit" style="width:100%;margin-top:4px">${si ? 'Sign In' : 'Create Account'}</button>
    </form>
    <div class="auth-divider"><span>or</span></div>
    <button class="btn-apple" onclick="doAppleSignIn()">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M17.05 20.28c-.98.95-2.05.88-3.08.4-1.09-.5-2.08-.51-3.23 0-1.44.64-2.2.45-3.06-.4C3.79 16.17 4.36 9.04 8.86 8.78c1.18.06 2 .7 2.7.73.98-.2 1.92-.77 2.98-.7 1.27.1 2.23.6 2.84 1.53-2.6 1.54-1.98 4.93.38 5.88-.46 1.2-.67 1.73-1.25 2.78-.85 1.5-2.04 3.37-3.46 3.28zM12.15 8.7c-.15-2.23 1.66-4.07 3.74-4.25.29 2.4-2.17 4.2-3.74 4.25z"/></svg>
      Continue with Apple
    </button>
    <button class="btn-google" onclick="doGoogleSignIn()">
      <svg width="18" height="18" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59a14.5 14.5 0 0 1 0-9.18l-7.98-6.19a24.0 24.0 0 0 0 0 21.56l7.98-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
      Continue with Google
    </button>
    <p class="auth-switch">${si ? "No account?" : 'Have an account?'} <button class="auth-switch-btn" onclick="renderAuth('${si ? 'signup' : 'signin'}', '${context}')">${si ? 'Sign up free' : 'Sign in'}</button></p>
    <div class="auth-legal">By continuing, you agree to our <a href="#" onclick="event.preventDefault();event.stopPropagation();openLegalPage('terms')">Terms</a> and <a href="#" onclick="event.preventDefault();event.stopPropagation();openLegalPage('privacy')">Privacy Policy</a></div>`;
  setTimeout(() => {
    ['aEmail','aPass','aName','aPhone'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('keydown', e => { if (e.key === 'Enter') doAuth(mode); });
    });
    // Creator program disclosure (spec §5): shown only when creators exist.
    if (mode === 'signup' && typeof maybeShowCreatorDisclosure === 'function') {
      maybeShowCreatorDisclosure();
    }
    // Show SMS consent checkbox only when a phone number is entered
    const phoneEl = document.getElementById('aPhone');
    const consentRow = document.getElementById('smsConsentRow');
    if (phoneEl && consentRow) {
      phoneEl.addEventListener('input', () => {
        consentRow.style.display = phoneEl.value.trim().length > 3 ? 'flex' : 'none';
      });
    }
  }, 50);
}
async function doAuth(mode) {
  track('auth_method_clicked', { method: 'email' });
  const btn = document.getElementById('authBtn');
  btn.disabled = true; btn.textContent = 'Please wait…';
  const email    = (document.getElementById('aEmail')?.value || '').trim();
  const password =  document.getElementById('aPass')?.value  || '';
  if (!email || !password) { showToast('Please fill in all fields'); btn.disabled = false; btn.textContent = mode === 'signin' ? 'Sign In' : 'Create Account'; return; }
  if(typeof haptic==='function')haptic('medium');
  // Stash any referral code typed into the signup form before we kick off the API call
  if (mode === 'signup') {
    const refTyped = (document.getElementById('aReferral')?.value || '').trim();
    if (refTyped && typeof setPendingReferralCode === 'function') setPendingReferralCode(refTyped);
  }
  try {
    const result = mode === 'signup'
      ? await authSignUp(email, password, (document.getElementById('aName')?.value || '').trim())
      : await authSignIn(email, password);
    if (result.error) throw result.error;
    // Defensive: a signup result with no established session must never present
    // as success — otherwise the modal closes over the guest landing and the
    // user is left unauthenticated despite an "Account created!" toast.
    if (mode === 'signup' && !currentUser) {
      throw new Error('This email may already be registered. Try signing in instead.');
    }
    // Save phone + consent after signup
    if (mode === 'signup' && currentUser) {
      const phone = (document.getElementById('aPhone')?.value || '').trim();
      const smsConsent = document.getElementById('aSmsConsent')?.checked || false;
      if (phone || smsConsent) {
        await updateProfile(currentUser.id, {
          phone: phone || null,
          sms_consent: smsConsent,
          sms_consent_at: smsConsent ? new Date().toISOString() : null,
        });
      }
      // Persist the attribution selected during onboarding. Runs before the
      // referral: it reads the pending ?ref= code to classify the source,
      // and applyPendingReferral clears it.
      if (typeof applyPendingAttribution === 'function') {
        try { await applyPendingAttribution(currentUser.id); } catch(e) {}
      }
      // Apply pending referral code (from URL ?ref= or form input)
      if (typeof applyPendingReferral === 'function') {
        try { await applyPendingReferral(currentUser.id); } catch(e) {}
      }
    }
    closeOverlay('authOverlay');
    showToast(mode === 'signup' ? 'Account created!' : 'Welcome back!');
    track(mode === 'signup' ? 'signup_completed' : 'login', { method: 'email' });
    // login_completed fires alongside (never instead of) the legacy 'login'
    // event — GA continuity. Normalized {method} across email + OAuth.
    if (mode === 'signin') track('login_completed', { method: 'email' });
  } catch(err) {
    showToast('Error: ' + (err.message || 'Something went wrong'));
    btn.disabled = false; btn.textContent = mode === 'signin' ? 'Sign In' : 'Create Account';
  }
}
async function doGoogleSignIn() {
  if(typeof haptic==='function')haptic('medium');
  track('login_attempt', { method: 'google' });
  track('auth_method_clicked', { method: 'google' });
  const result = await authSignInWithGoogle();
  if (result.error) {
    showToast('Error: ' + result.error.message);
  }
  // Browser redirects to Google — no further action needed here
}

async function doForgot() {
  const email = (document.getElementById('aEmail')?.value || '').trim();
  if (!email) { showToast('Enter your email first'); return; }
  // Show loading — skeleton shimmer shaped like the feed (see css/uplevel.css) state
  const btn = document.querySelector('.auth-forgot');
  if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
  const { error } = await db.auth.resetPasswordForEmail(email, {
    redirectTo: window.location.origin + '/?reset=1'
  });
  if (error) {
    showToast('Error: ' + error.message);
    if (btn) { btn.disabled = false; btn.textContent = 'Forgot password?'; }
    return;
  }
  closeOverlay('authOverlay');
  showToast('Check your email for a reset link!');
}

function openResetPassword() {
  document.getElementById('authContent').innerHTML = `
    <div class="auth-title">Set new password</div>
    <p class="auth-sub">Choose a strong password for your account</p>
    <div class="field-group">
      <div class="field-label">New Password</div>
      <input class="field" id="rPass1" type="password" placeholder="Min 8 characters" autocomplete="new-password">
    </div>
    <div class="field-group">
      <div class="field-label">Confirm Password</div>
      <input class="field" id="rPass2" type="password" placeholder="Repeat password" autocomplete="new-password">
    </div>
    <button class="btn-submit" id="resetBtn" onclick="doResetPassword()" style="width:100%;margin-top:4px">Update Password</button>`;
  openOverlay('authOverlay');
  setTimeout(() => document.getElementById('rPass1')?.focus(), 700);
}

async function doResetPassword() {
  const p1 = document.getElementById('rPass1')?.value || '';
  const p2 = document.getElementById('rPass2')?.value || '';
  if (!p1 || p1.length < 8) { showToast('Password must be at least 8 characters'); return; }
  if (p1 !== p2) { showToast("Passwords don't match"); return; }
  const btn = document.getElementById('resetBtn');
  btn.disabled = true; btn.textContent = 'Saving…';
  const { error } = await db.auth.updateUser({ password: p1 });
  if (error) {
    showToast('Error: ' + error.message);
    btn.disabled = false; btn.textContent = 'Update Password';
    return;
  }
  closeOverlay('authOverlay');
  // Clean URL
  window.history.replaceState({}, document.title, window.location.pathname);
  showToast("Password updated! You're signed in.");
}

// ── PROFILE ────────────────────────────────────────────
// ── PROFILE ─────────────────────────────────────────────
const BADGE_DEFS = {
  first_checkin:  { icon: 'pin',       label: 'First Check-in',        desc: 'Checked in for the first time' },
  regular:        { icon: 'medal',     label: 'Regular',               desc: 'Checked into the same spot 3+ times' },
  explorer:       { icon: 'compass',   label: 'Neighborhood Explorer', desc: 'Visited 5+ neighborhoods' },
  critic:         { icon: 'star',      label: 'Critic',                desc: 'Left 10+ reviews' },
  social:         { icon: 'handshake', label: 'Social Butterfly',      desc: 'Following 5+ people' },
  streak_4:       { icon: 'fire',      label: '4-Week Streak',         desc: 'Checked in 4 weeks in a row' },
  streak_8:       { icon: 'fire',      label: '8-Week Streak',         desc: 'Checked in 8 weeks in a row' },
  top_reviewer:   { icon: 'pen',       label: 'Top Reviewer',         desc: 'Left 25+ reviews' },
};

let _openProfileSeq = 0;
async function openProfile() {
  if (!currentUser) { openAuth('signin'); return; }
  const seq = ++_openProfileSeq;
  const page = document.getElementById('profilePage');
  // Paint a skeleton FIRST so the page slides in with content shape,
  // not an empty div that fills 300ms later (which is the flicker).
  const content = document.getElementById('profileContent');
  if (content && !content.dataset.userId) content.innerHTML = _profileSkeletonHTML();
  page.classList.add('profile-page--open');
  _profilePushHistory();
  document.getElementById('bnProfile')?.classList.add('active');
  document.getElementById('bnFeed')?.classList.remove('active');
  await renderProfile(currentUser, seq);
  // A second openProfile() call (double-tap) supersedes this one; don't let
  // the stale render overwrite the fresh one (Fix #3: double-render).
  if (seq !== _openProfileSeq) return;
  if (content) content.dataset.userId = currentUser.id;
}
function _profileSkeletonHTML() {
  // Mirrors the live profile layout (header card: cover, avatar, name, bio,
  // stats row, actions; then rows). Pulses via .skel class.
  return `
    <div style="padding:0" aria-hidden="true">
      <div class="pf2">
        <div class="pf2-cover skel" style="border-radius:0"></div>
        <div class="pf2-body">
          <div class="pf2-avatar skel"></div>
          <div class="skel skel--title" style="width:150px;margin-bottom:10px"></div>
          <div class="skel skel--text" style="width:220px;margin-bottom:14px"></div>
          <div class="skel skel--text" style="width:80%"></div>
          <div class="pf2-actions">
            <div class="skel" style="flex:1;height:40px;border-radius:999px"></div>
            <div class="skel" style="flex:1;height:40px;border-radius:999px"></div>
          </div>
        </div>
      </div>
      <div style="padding:0 16px">${_rowSkeletonHTML(4)}</div>
    </div>`;
}
// Shared skeleton helpers (Fix #9): tile grid for photo grids, rows for
// people/check-in lists. Replaces bare "Loading…" text that flashed and
// jumped layout on tab switches.
function _tileSkeletonHTML(n) {
  const count = n || 6;
  return `<div class="pf-tagged-grid" aria-hidden="true">${Array.from({ length: count }).map(() =>
    `<div class="skel" style="aspect-ratio:1/1;border-radius:10px"></div>`).join('')}</div>`;
}
function _rowSkeletonHTML(n) {
  const count = n || 4;
  return Array.from({ length: count }).map(() =>
    `<div style="display:flex;align-items:center;gap:12px;padding:10px 2px" aria-hidden="true">
       <div class="skel skel--avatar"></div>
       <div style="flex:1;min-width:0">
         <div class="skel skel--title" style="width:42%"></div>
         <div class="skel skel--text" style="width:68%"></div>
       </div>
     </div>`).join('');
}
function closeProfile() {
  const page = document.getElementById('profilePage');
  if (!page) return;
  page.classList.remove('profile-page--open');
  closeProfileMenu();
  // Unwind the history entry openProfile() pushed (no-op when the page was
  // closed by a popstate, which already unwound it — see the guard there).
  if (_profileHistoryPushed) { _profileHistoryPushed = false; history.back(); }
}

// ── PROFILE PAGE: history + Escape wiring ──────────────────────────────
// The profile page is a full-viewport fixed panel with no history entry, so a
// browser-back press used to leave the SPA entirely (blank page / previous
// site). openProfile() pushes a same-URL state; the popstate listener below
// closes the panel instead of navigating. Escape mirrors the newsTab pattern.
let _profileHistoryPushed = false;
function _profilePushHistory() {
  if (_profileHistoryPushed) return; // openProfile() can be re-entered
  try { history.pushState({ spotd: 'profile' }, document.title, location.href); _profileHistoryPushed = true; }
  catch (e) { _profileHistoryPushed = false; }
}
window.addEventListener('popstate', function () {
  const page = document.getElementById('profilePage');
  if (page && page.classList.contains('profile-page--open')) {
    _profileHistoryPushed = false; // this pop already unwound our entry
    closeProfile();
    // The panel closed "backward" — restore the Discover tab's active state
    // so the nav doesn't lie about where the user is.
    _setActiveNavBtn(document.getElementById('bnFeed'));
  }
});
// -- VENUE SHEET history wiring (Sofia 2026-10-06) --
// The venue sheet is a full-viewport overlay with no history entry, so a
// browser-back press (or iOS edge-swipe in the WKWebView build) used to leave
// the SPA entirely (verified live 2026-10-06: about:blank on an iPhone-width
// pass). openOverlay('modalOverlay') pushes a same-URL state; the popstate
// listener below closes the sheet instead of navigating. Scoped to
// #modalOverlay only -- other overlays (auth, legal, composer) keep their
// current behavior.
let _modalHistoryPushed = false;
function _modalPushHistory() {
  if (_modalHistoryPushed) return; // openModal() can re-render while open
  try { history.pushState({ spotd: 'modal' }, document.title, location.href); _modalHistoryPushed = true; }
  catch (e) { _modalHistoryPushed = false; }
}
window.addEventListener('popstate', function () {
  if (document.querySelector('#modalOverlay.open')) {
    _modalHistoryPushed = false; // this pop already unwound our entry
    closeOverlay('modalOverlay');
  }
});
document.addEventListener('keydown', function (e) {
  if (e.key !== 'Escape') return;
  const t = document.activeElement;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  // An open venue sheet owns Escape (desktop/PWA parity with the close X);
  // previously Escape did nothing while any overlay was open.
  const modalOv = document.getElementById('modalOverlay');
  if (modalOv && modalOv.classList.contains('open')) {
    e.preventDefault();
    closeOverlay('modalOverlay');
    return;
  }
  const page = document.getElementById('profilePage');
  if (page && page.classList.contains('profile-page--open')) {
    // An open modal/sheet sits above the profile page and owns Escape.
    // (The venue-sheet Escape branch above already returned when
    // #modalOverlay is open, so this still only fires for the bare panel.)
    if (document.querySelector('.overlay.open')) return;
    e.preventDefault();
    closeProfile();
    _setActiveNavBtn(document.getElementById('bnFeed'));
  }
});

function toggleProfileMenu(e) {
  e.stopPropagation();
  const dd = document.getElementById('pfDropdown');
  if (!dd) return;
  const isOpen = dd.classList.contains('pf-dropdown--open');
  if (isOpen) { closeProfileMenu(); return; }
  dd.classList.add('pf-dropdown--open');
  _pfMenuUnbind = _bindOutsideClose('#pfDropdown, #pfMenuBtn', closeProfileMenu);
}
let _pfMenuUnbind = null;
function closeProfileMenu() {
  document.getElementById('pfDropdown')?.classList.remove('pf-dropdown--open');
  if (_pfMenuUnbind) { _pfMenuUnbind(); _pfMenuUnbind = null; }
}

function openSubPage(id) {
  const page = document.getElementById(id);
  if (!page) return;
  page.style.display = 'block';
  requestAnimationFrame(() => requestAnimationFrame(() => page.classList.add('sub-page--open')));
}
function closeSubPage(id) {
  const page = document.getElementById(id);
  if (!page) return;
  page.classList.remove('sub-page--open');
  setTimeout(() => { page.style.display = 'none'; }, 300);
}

// ── PROFILE v2 (redesign 2026-12-08) ───────────────────────────────────
// One layout for your own profile and everyone else's: a header card (cover,
// overlapping avatar, name, bio), one inline stats row, ONE row of badges with
// "View all", an action row (the only part that differs), then the tabs.
// Check-in / review / saved rows lead with the venue's PHOTO (pin tile when a
// venue has none). Data reads are unchanged; tabs stay tri-state.
const _PF_PIN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>';
const _PF_STAR = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
const _PF_BOOKMARK = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>';

function _pfVenuePhoto(v) {
  if (!v) return '';
  return v.photo_url || (Array.isArray(v.photo_urls) ? v.photo_urls[0] : '') || '';
}
// Venue photo thumbnail for a profile row. When the venue isn't in the loaded
// city (no photo known yet) the tile carries data-pf-thumb so
// _pfHydrateThumbs() can fill it from one batched venues read.
function _pfThumbHTML(venueId, v, icon) {
  const photo = _pfVenuePhoto(v);
  const hydrate = !photo && venueId ? ` data-pf-thumb="${esc(String(venueId))}"` : '';
  return `<div class="pf-row-thumb"${hydrate}>${icon}${photo
    ? `<img src="${esc(optImg(photo, 160))}" data-raw="${esc(photo)}" alt="" loading="lazy" decoding="async" onerror="${IMG_FALLBACK}this.remove()">`
    : ''}</div>`;
}
async function _pfHydrateThumbs(root) {
  if (!root || typeof db === 'undefined') return;
  const tiles = [...root.querySelectorAll('[data-pf-thumb]')];
  const ids = [...new Set(tiles.map(t => t.dataset.pfThumb))].slice(0, 100);
  if (!ids.length) return;
  try {
    const { data, error } = await db.from('venues').select('id, name, photo_url, photo_urls').in('id', ids);
    if (error || !data) return; // best-effort: the pin tile stays
    const byId = {}; data.forEach(v => { byId[v.id] = v; });
    tiles.forEach(t => {
      const v = byId[t.dataset.pfThumb];
      t.removeAttribute('data-pf-thumb');
      const photo = _pfVenuePhoto(v);
      if (photo && t.isConnected) {
        t.insertAdjacentHTML('beforeend', `<img src="${esc(optImg(photo, 160))}" data-raw="${esc(photo)}" alt="" loading="lazy" decoding="async" onerror="${IMG_FALLBACK}this.remove()">`);
      }
      const nameEl = t.parentElement?.querySelector('[data-pf-unknown-name]');
      if (v && nameEl) { nameEl.textContent = v.name; nameEl.removeAttribute('data-pf-unknown-name'); }
    });
  } catch (e) { /* best-effort */ }
}

// Header card shared by both profiles. opts: { own, profile, displayName,
// streakId, stats:{checkins,reviews,following,followers}, badges, actionsHTML }
function _pfHeaderHTML(o) {
  const p = o.profile || {};
  const avatarUrl = p.avatar_url || '';
  const headerUrl = p.header_url || '';
  const own = !!o.own;
  const avatar = avatarUrl
    ? `<img src="${esc(avatarUrl)}" alt="">`
    : initialsAvatar(o.displayName, 'initials-avatar--lg', p.avatar_emoji);
  const stat = (n, label, attrs, id) =>
    `<button type="button" class="pf2-stat"${attrs ? ' ' + attrs : ' disabled'}><b${id ? ` id="${id}"` : ''}>${n}</b> ${label}</button>`;
  const s = o.stats;
  const uid = o.userId ? _jsq(String(o.userId)) : '';
  const badges = o.badges || [];
  return `
    <section class="pf2" aria-label="Profile">
      <div class="pf2-cover${headerUrl ? '' : ' pf2-cover--empty'}"${own ? ' onclick="pickHeaderPhoto()" id="myBannerHero"' : ''}>
        ${headerUrl ? `<img src="${esc(headerUrl)}" alt="">` : ''}
        ${own ? `<button type="button" class="pf2-cover-edit" onclick="event.stopPropagation();pickHeaderPhoto()" aria-label="Change header photo">${icn('camera',14)}</button>` : ''}
      </div>
      <div class="pf2-body">
        <div class="pf2-avatar${own ? ' pf2-avatar--own' : ''}"${own ? ' id="myAvatar" onclick="pickProfilePhoto()" role="button" aria-label="Change profile photo"' : ''}>
          ${avatar}
          ${own ? `<span class="pf2-avatar-cam">${icn('camera',11)}</span>` : ''}
        </div>
        <h2 class="pf2-name">${esc(o.displayName)}${officialBadge(p)}${typeof spotdOriginalBadge === 'function' ? spotdOriginalBadge(p) : ''}${typeof creatorBadge === 'function' ? creatorBadge(p) : ''}</h2>
        ${p.username ? `<div class="pf2-handle">@${esc(p.username)}</div>` : ''}
        ${o.streakId ? `<span id="${o.streakId}" class="pf2-streak" style="display:none"></span>` : ''}
        ${p.bio
          ? `<p class="pf2-bio">${esc(p.bio)}</p>`
          : (own ? `<button type="button" class="pf2-bio pf2-bio--empty" onclick="openProfileSettings()">+ Add a bio</button>` : '')}
        <div class="pf2-stats">
          ${stat(s.checkins, s.checkins === 1 ? 'check-in' : 'check-ins', uid ? `onclick="openProfileList('${uid}','checkins')"` : '')}
          ${stat(s.reviews, s.reviews === 1 ? 'review' : 'reviews', '')}
          ${stat(s.following, 'following', uid ? `onclick="openProfileList('${uid}','following')"` : '', own ? 'stat-following' : '')}
          ${stat(s.followers, s.followers === 1 ? 'follower' : 'followers', uid ? `onclick="openProfileList('${uid}','followers')"` : '', own ? 'stat-followers' : '')}
        </div>
        ${badges.length ? `
        <div class="pf2-badges-wrap">
          <div class="pf2-badges">${badges.map(b => {
            const def = BADGE_DEFS[b.badge_key] || {};
            return `<button type="button" class="pf-badge" onclick="showBadgeInfo('${esc(b.badge_key)}')">${icn(def.icon||'medal',14)} ${esc(def.label||b.badge_key)}</button>`;
          }).join('')}</div>
          <button type="button" class="pf2-badges-more" onclick="_pfToggleBadges(this)" hidden>View all ${badges.length}</button>
        </div>` : ''}
        <div class="pf2-actions">${o.actionsHTML || ''}</div>
      </div>
    </section>`;
}
// Badges are capped to ONE row; "View all N" appears only when they overflow.
function _pfFitBadges(root) {
  (root || document).querySelectorAll('.pf2-badges-wrap').forEach(w => {
    const row = w.querySelector('.pf2-badges');
    const more = w.querySelector('.pf2-badges-more');
    if (!row || !more || w.classList.contains('pf2-badges-wrap--open')) return;
    more.hidden = !(row.scrollHeight > row.clientHeight + 2);
  });
}
function _pfToggleBadges(btn) {
  const w = btn.closest('.pf2-badges-wrap');
  if (!w) return;
  const open = w.classList.toggle('pf2-badges-wrap--open');
  btn.textContent = open ? 'Show less' : `View all ${w.querySelectorAll('.pf-badge').length}`;
}
// Tri-state helpers for lazily loaded tabs: loading → skeleton, error → retry,
// genuinely empty → empty copy. A failed read must never render as empty.
function _pfErrorHTML(what, retryCall) {
  return `<div class="pf-empty pf-empty--error" role="status"><div class="pf-empty-icon">📶</div>Couldn't load ${what} — check your connection.<div><button type="button" class="pfb pfb--secondary pf-retry" onclick="${retryCall}">Try again</button></div></div>`;
}

async function renderProfile(user, seq) {
  const areas = [...new Set([...state.venues, ...state.events].map(v => v.neighborhood).filter(Boolean))].sort();
  const [profile, myReviews, favItems, followed, checkIns, badges, following, followers] = await Promise.all([
    getProfile(user.id), fetchMyReviews(user.id), getFavoriteItems(user.id),
    getFollowedNeighborhoods(user.id), fetchAllCheckIns(user.id),
    getUserBadges(user.id), getFollowing(user.id).then(r => r || []), getFollowers(user.id).then(r => r || []),
  ]);
  // Stale render guard (Fix #3): a second openProfile() while this fetch was
  // in flight means the user already triggered a fresher render — bail
  // instead of painting stale header data over it (the double-render).
  if (seq !== undefined && seq !== _openProfileSeq) return;
  // Load-failure gate (Sofia 2026-11-03): a null reader means the read was
  // REJECTED, not empty. Painting anyway showed "No check-ins yet — go
  // explore!", 0 stats and an empty Saved tab to users who have all three
  // (the load-masquerade class fixed for check-ins 2026-10-31 and favorites
  // 2026-10-27; the profile was the remaining surface). Honest error + retry.
  if (myReviews === null || favItems === null || checkIns === null || badges === null) {
    document.getElementById('profileContent').innerHTML = `<div class="pf-empty" style="padding:48px 24px"><div class="pf-empty-icon">📶</div>Couldn't load your profile — check your connection.<div style="margin-top:14px"><button class="list-create-btn" onclick="openProfile()">Retry</button></div></div>`;
    return;
  }
  // Cached for the Settings sheet so it opens prefilled (name / bio / privacy)
  // instead of scraping the DOM (which broke silently when .my-name → .pf-name).
  window._myProfile = profile || {};

  let venueList = state.venues;
  if (!venueList.length && checkIns.length) {
    // Best-effort fallback only (profile venue names): fetchVenues now
    // returns null on a failed read (Sofia 2026-11-07) — coalesce so a
    // failed read keeps the old empty-list behaviour here instead of
    // throwing on the spread below.
    try { venueList = (await fetchVenues('san-diego')) || []; } catch(e) { venueList = []; }
  }
  const allItems     = [...venueList, ...state.events];
  const favIds       = new Set(favItems.map(f => String(f.item_id)));
  const favSpots     = allItems.filter(v => favIds.has(String(v.id)));
  const displayName  = profile?.display_name || user.user_metadata?.full_name || 'You';
  const totalVenues  = new Set(checkIns.map(c => c.venue_id)).size;
  const currentStreak = computeCurrentStreak(checkIns);

  document.getElementById('profileContent').innerHTML = `
    <div class="pf-header">
      <div class="pf-header-left">
        <button class="pf-header-btn" onclick="bottomNavFeed(document.getElementById('bnFeed'))" title="Back" aria-label="Back to Discover">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
        </button>
        <img src="/spotd_logo_v5.png" alt="Spotd" class="header-logo-img" onerror="this.style.display='none'">
      </div>
      <!-- Header is back + logo only (2026-12-08). Messages live in the Share tab
           header; Dark mode, photos, referral code and every setting live in
           the Edit profile sheet (openProfileSettings). -->
    </div>

    ${_pfHeaderHTML({
      own: true, userId: user.id, profile, displayName, streakId: `pf-streak-${user.id}`,
      stats: { checkins: checkIns.length, reviews: myReviews.length, following: following.length, followers: followers.length },
      badges,
      actionsHTML: `<button type="button" class="pfb pfb--secondary" onclick="openProfileSettings()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>Edit profile</button>
        <button type="button" class="pfb pfb--primary" onclick="openReferralShareSheet()">Invite friends</button>`,
    })}
    <div class="pf-file-inputs">
      <input type="file" id="headerPhotoInput" accept="image/*" onchange="handleHeaderPhoto(this)">
      <input type="file" id="profilePhotoInput" accept="image/*" onchange="handleProfilePhoto(this)">
    </div>

    <!-- Referral program (Phase 8): rendered by renderReferralTile() -->
    <div class="rp-nudge" id="rpNudge" hidden>
      <button type="button" class="rp-nudge-link" onclick="rpFocusReferred()">Someone sent you? Add their code here</button>
      <button type="button" class="rp-nudge-x" onclick="rpDismissNudge()" aria-label="Dismiss">&times;</button>
    </div>
    ${_savingsCardHTML()}
    ${_referralCardHTML()}

    <!-- Friends leaderboard (last 30d) -->
    <section class="pf-lb-section">
      <div class="pf-lb-header">
        <div class="pf-lb-title">🏆 Friend leaderboard <span class="pf-lb-window">last 30 days</span></div>
      </div>
      <div class="pf-lb-tabs">
        <button class="pf-lb-tab on" data-metric="checkins" onclick="renderFriendLeaderboard('checkins')">Check-ins</button>
        <button class="pf-lb-tab" data-metric="posts" onclick="renderFriendLeaderboard('posts')">Posts</button>
        <button class="pf-lb-tab" data-metric="referrals" onclick="renderFriendLeaderboard('referrals')">Referrals</button>
      </div>
      <div id="pf-leaderboard"></div>
    </section>

    ${!localStorage.getItem('spotd-idea-banner-dismissed') ? `
    <div class="pf-idea-banner" id="ideaBanner">
      <button class="pf-idea-close" onclick="dismissIdeaBanner()" title="Dismiss">&times;</button>
      <div class="pf-idea-text" onclick="openFeatureRequestForm()">
        <span style="font-size:15px">💡</span>
        <span>Have an idea for a feature? <strong>Let us know!</strong> We value our users' input. Or email <strong>support@spotd.biz</strong></span>
      </div>
    </div>` : ''}

    <div class="pf-tabs">
      <div class="pf-tabs-inner">
        <button class="pf-tab on" onclick="selectProfileTab('checkins',this)">Check-ins</button>
        <button class="pf-tab" onclick="selectProfileTab('reviews',this)">Reviews</button>
        <button class="pf-tab" onclick="selectProfileTab('lists',this)">Lists</button>
        <button class="pf-tab" onclick="selectProfileTab('tagged',this)">Tagged</button>
      </div>
    </div>

    <div class="pf-content">
      <div id="my-tab-checkins">
        ${checkIns.length ? checkIns.slice(0,30).map(c => {
          const v = allItems.find(x => String(x.id) === String(c.venue_id));
          return `<div class="pf-row"${v ? ` onclick="closeProfile();openModal('${c.venue_id}','venue')"` : ''}>
            ${_pfThumbHTML(c.venue_id, v, _PF_PIN)}
            <div class="pf-row-body">
              <div class="pf-row-name"${!v && !c.venue_name ? ' data-pf-unknown-name' : ''}>${v ? esc(v.name) : esc(c.venue_name||'A spot')}</div>
              <div class="pf-row-meta">${c.neighborhood||''} · ${fmtDate(c.created_at||c.date)}</div>
            </div>
          </div>`;
        }).join('') : '<div class="pf-empty"><div class="pf-empty-icon">📍</div>No check-ins yet — go explore!</div>'}
      </div>

      <div id="my-tab-reviews" style="display:none">
        ${myReviews.length ? myReviews.map(r => {
          const item = allItems.find(x => String(x.id) === String(r.venue_id || r.event_id));
          const itype = r.venue_id ? 'venue' : 'event';
          return `<div class="pf-row">
            ${_pfThumbHTML(r.venue_id, item, _PF_STAR)}
            <div class="pf-row-body" style="flex:1">
              <div class="pf-row-name" onclick="closeProfile();openModal('${r.venue_id||r.event_id}','${itype}')" style="cursor:pointer"${item ? '' : ' data-pf-unknown-name'}>${item ? esc(item.name) : 'Unknown Spot'}</div>
              <div class="pf-row-meta">${starHTML(r.rating,5,11)} · ${fmtDate(r.created_at)}</div>
              ${r.text ? `<div class="pf-row-note">"${esc(r.text)}"</div>` : ''}
              <div class="review-acts">
                <button class="review-act" onclick="openEditReview('${r.id}','${r.venue_id||r.event_id}','${itype}',${r.rating},'${_jsq(r.text||'')}')">Edit</button>
                <button class="review-act del" onclick="doDeleteReview('${r.id}','${r.venue_id||r.event_id}','${itype}')">Delete</button>
              </div>
            </div>
          </div>`;
        }).join('') : '<div class="pf-empty"><div class="pf-empty-icon">⭐</div>No reviews yet</div>'}
      </div>

      <div id="my-tab-lists" style="display:none">
        <div class="feed-label">★ Saved spots</div>
        <div id="my-saved-spots">
          ${favSpots.length ? favSpots.map(v =>
            `<div class="pf-row" onclick="closeProfile();openModal('${v.id}','${v.event_type?'event':'venue'}')">
              ${_pfThumbHTML(v.event_type ? null : v.id, v, _PF_BOOKMARK)}
              <div class="pf-row-body">
                <div class="pf-row-name">${esc(v.name)}</div>
                <div class="pf-row-meta">${esc(v.neighborhood||'')} · ${esc(v.hours||'')}</div>
              </div>
            </div>`
          ).join('') : '<div class="pf-empty"><div class="pf-empty-icon">🔖</div>No saved spots yet — tap ★ on any venue</div>'}
        </div>
        <div class="feed-label">🔖 Saved posts</div>
        <div id="my-saved-posts">
          <div id="my-saved-posts-loading"></div>
        </div>
        <div style="margin:16px 0 12px;display:flex;justify-content:space-between;align-items:center">
          <span style="font-size:13px;color:var(--muted)">Your curated venue collections</span>
          <button class="list-create-btn" onclick="openCreateListForm()">+ New List</button>
        </div>
        <div id="myListsGrid"></div>
      </div>

      <div id="my-tab-tagged" style="display:none">
        <div style="margin-bottom:12px;font-size:13px;color:var(--muted)">Photos friends have tagged you in.</div>
        <div id="myTaggedGrid">${_tileSkeletonHTML(6)}</div>
      </div>

      <div id="my-tab-hoods" style="display:none">
        <div style="margin-bottom:12px;font-size:13px;color:var(--muted);line-height:1.5">Follow neighborhoods to get notified when new deals are added.</div>
        ${areas.length ? `<div class="hood-grid">${areas.map(a =>
          `<button class="hood-pill${followed.includes(a) ? ' on' : ''}" onclick="toggleHood('${a.replace(/'/g,"\'")}',this)">${a}</button>`
        ).join('')}</div>` : '<div class="pf-empty">No neighborhoods found yet.</div>'}
      </div>
    </div>`;

  // Hydrate the invite tile after the profile HTML is in the DOM
  renderReferralTile().catch(() => {});
  renderSavingsTile().catch(() => {});
  const _pfRoot = document.getElementById('profileContent');
  requestAnimationFrame(() => _pfFitBadges(_pfRoot));
  _pfHydrateThumbs(_pfRoot);
  // Hydrate streak pill (only show if 1+)
  fetchUserWeeklyStreak(user.id).then(n => {
    const el = document.getElementById(`pf-streak-${user.id}`);
    if (!el) return;
    if (n >= 1) {
      el.style.display = '';
      el.textContent = `🔥 ${n}-week streak`;
    }
  });
  // Hydrate the friend leaderboard (default: check-ins)
  renderFriendLeaderboard('checkins');
}

let _lbSeq = 0;
async function renderFriendLeaderboard(metric) {
  const wrap = document.getElementById('pf-leaderboard');
  if (!wrap) return;
  const seq = ++_lbSeq;
  document.querySelectorAll('.pf-lb-tab').forEach(b => b.classList.toggle('on', b.dataset.metric === metric));
  wrap.innerHTML = '<div class="pf-empty">Loading…</div>';
  let rows = [];
  try {
    rows = await fetchFriendLeaderboard(metric);
  } catch (e) { console.warn('renderFriendLeaderboard error', e); rows = []; }
  // A slow earlier tab must not overwrite the tab the user already switched to.
  if (seq !== _lbSeq) return;
  // null = the leaderboard read FAILED (db.js, Sofia 2026-11-26) — do not
  // paint it as "Follow friends to see who's most active" at a user who
  // already follows people. Offer a retry of the same metric tab.
  // (metric is an internal 'checkins' | 'posts' | 'referrals' constant.)
  if (rows === null) {
    wrap.innerHTML = `<div class="pf-empty"><div class="pf-empty-icon">🏆</div>Couldn't load the leaderboard<div><button class="profile-action-btn" style="margin-top:12px;max-width:180px" onclick="renderFriendLeaderboard('${metric}')">Retry</button></div></div>`;
    return;
  }
  if (!rows.length) {
    wrap.innerHTML = '<div class="pf-empty"><div class="pf-empty-icon">🏆</div>Follow friends to see who’s most active</div>';
    return;
  }
  const labelFor = (m, n) => (m === 'checkins' ? 'check-in' : m === 'posts' ? 'post' : 'referral') + (n === 1 ? '' : 's');
  wrap.innerHTML = rows.map((r, i) => `
    <div class="pf-lb-row" onclick="openPublicProfile('${r.user_id}')">
      <div class="pf-lb-rank">${i + 1}</div>
      <div class="pf-lb-avatar">${initialsAvatar(r.display_name || 'User', '', r.avatar_emoji, r.avatar_url)}</div>
      <div class="pf-lb-name">${esc(r.display_name || 'User')}${r.is_official ? officialBadge(r) : ''}</div>
      <div class="pf-lb-score">${r.score} ${labelFor(metric, Number(r.score))}</div>
    </div>`).join('');
}

// ════════════════════════════════════════════════════════
// REFERRAL PROGRAM — Phase 8 (2026-12-08)
// Profile-only. No automatic popups anywhere: the card, the nudge line and
// the "Were you referred?" field render inside the profile page.
// Credit = CONFIRMED SIGNUPS only (corrected 2026-12-08). Sharing is how the
// code/link travels, but a share earns nothing by itself.
//   Spotd Original — 3 referred signups → the orange verified check
//   Monthly raffle — 5 referred signups in a calendar month → one entry
//                    for a $100 gift card to a Spotd venue
// Counts and awards live server-side (referral_program_state RPC,
// sql/referral-program-20261208.sql + referral-signups-correction-20261208.sql).
// ════════════════════════════════════════════════════════
const RP_BADGE_AT = 3, RP_RAFFLE_AT = 5;
const RP_NUDGE_KEY = 'spotd-ref-nudge-dismissed';
let _rpState = null;

function _rpCheckSVG(size) {
  return '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '" focusable="false" aria-hidden="true">' +
    '<path fill="#FF6B4A" fill-rule="evenodd" d="M22.25 12c0-1.43-.88-2.67-2.19-3.34.46-1.39.2-2.9-.81-3.91s-2.52-1.27-3.91-.81c-.66-1.31-1.91-2.19-3.34-2.19s-2.67.88-3.33 2.19c-1.4-.46-2.91-.2-3.92.81s-1.26 2.52-.8 3.91c-1.31.67-2.2 1.91-2.2 3.34s.89 2.67 2.2 3.34c-.46 1.39-.21 2.9.8 3.91s2.52 1.26 3.91.81c.67 1.31 1.91 2.19 3.34 2.19s2.68-.88 3.34-2.19c1.39.45 2.9.2 3.91-.81s1.27-2.52.81-3.91c1.31-.67 2.19-1.91 2.19-3.34zm-11.71 4.2L6.8 12.46l1.41-1.42 2.26 2.26 4.8-5.23 1.47 1.36-6.2 6.77z"/>' +
    '</svg>';
}

// The Spotd Original badge IS the app's orange verified check, shown next to
// the name. Editorial accounts already carry that check (officialBadge), so it
// is never doubled up.
function spotdOriginalBadge(profile) {
  if (!profile || !profile.spotd_original_at || profile.is_official) return '';
  return ' <span class="official-badge spotd-original-badge" title="Spotd Original" aria-label="Spotd Original" role="img">' +
    _rpCheckSVG(16) + '</span>';
}

// ══════════════════════════════════════════════════════════
// SAVINGS COUNTER (Item 16, layer 2)
// A check-in made DURING a venue's happy hour earns an estimated credit: the
// venue's standard-visit basket (Item 17: 3 drinks + 1 appetizer where food
// is discounted; per-drink saving from its verified menu prices, else its
// listed deal, else the city average). /api/savings-credit decides everything server-side
// (the check-in, the happy-hour window at the check-in time, the listed
// saving) and stores it in savings_credits, so the total follows the user
// across devices. The profile card reads my_savings(); every figure on it is
// labelled as an estimate, and a failed read shows no number.
// ══════════════════════════════════════════════════════════
let _svState = null;
async function creditCheckinSavings(venueId, date) {
  try {
    const v = (state.venues || []).find(x => String(x.id) === String(venueId));
    if (v && window.SpotdSavings && !window.SpotdSavings.venueBasket(v, null, _savingsAvg)) return; // nothing to credit
    const sess = typeof getSession === 'function' ? getSession() : null;
    const tok = sess && sess.access_token;
    if (!tok) return;
    const r = await fetch('/api/savings-credit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
      body: JSON.stringify({ venue_id: venueId, date }),
    });
    if (!r.ok) return;
    const j = await r.json();
    if (j && j.credited) {
      _svState = null;
      showToast(`~${window.SpotdSavings.fmtSave(j.amount)} saved at happy hour (estimated)`);
      track('savings_credited', { venue_id: venueId, amount: j.amount });
    }
  } catch (e) { /* best effort: the check-in itself already saved */ }
}
function _savingsCardHTML() {
  return `
    <section class="sv" id="svTile" aria-labelledby="svTitle" hidden>
      <div class="sv-head">
        <h3 class="sv-title" id="svTitle">Happy hour savings</h3>
        <button type="button" class="sv-share" id="svShareBtn" onclick="shareSavings()" hidden>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>
          Share
        </button>
      </div>
      <div class="sv-body" id="svBody"></div>
      <p class="sv-note">Estimated. Each check-in during a spot's happy hour counts a typical visit: 3 drinks, plus an appetizer where the spot discounts food. Prices come from the spot's own menu or deal where we have them, otherwise the city's average happy-hour saving.</p>
    </section>`;
}
async function renderSavingsTile() {
  const tile = document.getElementById('svTile');
  if (!tile) return;
  if (!currentUser || typeof _referralClient !== 'function') { tile.hidden = true; return; }
  tile.hidden = false;
  const body = document.getElementById('svBody');
  body.innerHTML = '<div class="sv-loading">Adding up your savings…</div>';
  let st = null;
  try {
    const { data, error } = await _referralClient().rpc('my_savings');
    if (!error && data) st = data;
  } catch (e) {}
  _svState = st;
  const share = document.getElementById('svShareBtn');
  if (!st) {
    body.innerHTML = '<div class="sv-error">Couldn\'t load your savings right now.</div>';
    if (share) share.hidden = true;
    return;
  }
  const fmt = n => '$' + Math.round(Number(n) || 0).toLocaleString('en-US');
  const yr = Number(st.year_total) || 0, all = Number(st.all_total) || 0, visits = Number(st.all_visits) || 0;
  if (!visits) {
    body.innerHTML = `<div class="sv-empty">Check in at a spot during its happy hour and we'll count what you saved.</div>`;
    if (share) share.hidden = true;
    return;
  }
  body.innerHTML = `
    <div class="sv-big">~${fmt(yr)}</div>
    <div class="sv-line">You've saved ~${fmt(yr)} with Spotd this year</div>
    ${all !== yr ? `<div class="sv-sub">~${fmt(all)} all time · ${visits} happy-hour check-in${visits === 1 ? '' : 's'}</div>` : `<div class="sv-sub">${visits} happy-hour check-in${visits === 1 ? '' : 's'}</div>`}`;
  if (share) share.hidden = !(yr > 0);
}
async function shareSavings() {
  const st = _svState;
  if (!st) return;
  const amt = '$' + Math.round(Number(st.year_total) || 0).toLocaleString('en-US');
  const text = `I've saved about ${amt} on drinks this year by going out at happy hour with Spotd. Find tonight's happy hours: https://www.spotd.biz/?utm_source=app&utm_medium=share&utm_campaign=savings`;
  let method = null;
  const capShare = _isCapacitorNative() && window.Capacitor?.Plugins?.Share;
  try {
    if (capShare && typeof capShare.share === 'function') { await capShare.share({ title: 'My Spotd savings', text }); method = 'native_share'; }
    else if (navigator.share) { await navigator.share({ title: 'My Spotd savings', text }); method = 'web_share'; }
  } catch (e) { return; }
  if (!method) {
    try { await navigator.clipboard.writeText(text); showToast('Copied: paste it anywhere'); method = 'clipboard'; }
    catch (e) { showToast(`About ${amt} saved this year`); return; }
  }
  track('savings_shared', { method, amount: Math.round(Number(st.year_total) || 0) });
}

function _referralCardHTML() {
  return `
    <section class="rp" id="refTile" aria-labelledby="rpTitle">
      <div class="rp-head">
        <h3 class="rp-title" id="rpTitle">Invite friends</h3>
        <span class="rp-status" id="rpStatus" hidden>${_rpCheckSVG(14)} Spotd Original</span>
      </div>
      <p class="rp-sub">Share your code or link. Each friend who signs up with it counts toward the perks below; sharing on its own doesn't.</p>
      <div class="rp-code-row">
        <div class="rp-code"><span class="rp-label">Your code</span><strong id="refTileCode">—</strong></div>
        <button type="button" class="rp-share" id="rpShareBtn" onclick="openReferralShareSheet()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>
          Share
        </button>
      </div>
      <div class="rp-stats">
        <div class="rp-stat"><b id="refTileCount">–</b><span>friends joined</span></div>
        <div class="rp-stat"><b id="rpMonthCount">–</b><span id="rpMonthLabel">this month</span></div>
      </div>
      <div class="rp-tier" id="rpTierBadge">
        <span class="rp-tier-ic">${_rpCheckSVG(22)}</span>
        <div class="rp-tier-body">
          <div class="rp-tier-name">Spotd Original</div>
          <div class="rp-tier-desc" id="rpBadgeDesc">Get ${RP_BADGE_AT} friends to sign up with your code to earn the orange check next to your name.</div>
          <div class="rp-bar" aria-hidden="true"><i id="rpBadgeBar"></i></div>
        </div>
        <span class="rp-tier-count" id="rpBadgeCount">–</span>
      </div>
      <div class="rp-tier" id="rpTierRaffle">
        <span class="rp-tier-ic rp-tier-ic--gift"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5"/></svg></span>
        <div class="rp-tier-body">
          <div class="rp-tier-name">Monthly raffle</div>
          <div class="rp-tier-desc" id="rpRaffleDesc">Get ${RP_RAFFLE_AT} friends to sign up with your code this month to enter the draw for a $100 gift card to a Spotd venue.</div>
          <div class="rp-bar" aria-hidden="true"><i id="rpRaffleBar"></i></div>
        </div>
        <span class="rp-tier-count" id="rpRaffleCount">–</span>
      </div>
      <div class="rp-error" id="rpError" hidden>Couldn't load your progress. Pull to refresh or try again later.</div>
      <div class="rp-referred" id="rpReferred" hidden>
        <label class="rp-label" for="rpRefInput">Were you referred?</label>
        <div class="rp-ref-row">
          <input id="rpRefInput" class="rp-ref-input" type="text" maxlength="6" placeholder="Their 6-character code"
                 autocapitalize="characters" autocorrect="off" spellcheck="false" autocomplete="off"
                 onkeydown="if(event.key==='Enter')submitProfileReferralCode()">
          <button type="button" class="rp-ref-apply" id="rpRefApply" onclick="submitProfileReferralCode()">Apply</button>
        </div>
        <div class="rp-ref-msg" id="rpRefMsg" role="status"></div>
      </div>
    </section>`;
}

function _rpMonthName(period) {
  const m = /^(\d{4})-(\d{2})$/.exec(period || '');
  if (!m) return 'this month';
  return new Date(Date.UTC(+m[1], +m[2] - 1, 15)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
}

function _rpNudgeDismissed() {
  try { return !!(currentUser && localStorage.getItem(RP_NUDGE_KEY + ':' + currentUser.id)); } catch (e) { return false; }
}

// Paint the card from server state. Never shows a number the DB didn't give.
function _rpPaint(st) {
  const $ = id => document.getElementById(id);
  if (!$('refTile')) return;
  if (!st) { const e = $('rpError'); if (e) e.hidden = false; return; }
  $('rpError').hidden = true;
  // Only confirmed signups count (2026-12-08 correction): shares earn nothing.
  const signups = Number(st.signups) || 0, signupsM = Number(st.signups_month) || 0;
  const badgeAt = Number(st.badge_at) || RP_BADGE_AT, raffleAt = Number(st.raffle_at) || RP_RAFFLE_AT;
  const month = _rpMonthName(st.period);
  const friends = n => `${n} friend${n === 1 ? '' : 's'}`;
  if (st.code) $('refTileCode').textContent = st.code;
  $('refTileCount').textContent = String(signups);
  $('rpMonthCount').textContent = String(signupsM);
  $('rpMonthLabel').textContent = `in ${month}`;

  const original = !!st.spotd_original_at;
  $('rpStatus').hidden = !original;
  $('rpTierBadge').classList.toggle('is-done', original);
  $('rpBadgeBar').style.transform = `scaleX(${original ? 1 : Math.min(signups, badgeAt) / badgeAt})`;
  $('rpBadgeCount').textContent = original ? 'Earned' : `${Math.min(signups, badgeAt)}/${badgeAt}`;
  const left = Math.max(badgeAt - signups, 0);
  $('rpBadgeDesc').textContent = original
    ? "You're a Spotd Original. The orange check shows next to your name."
    : `${left === badgeAt ? `Get ${friends(badgeAt)}` : `${friends(left)} more`} to sign up with your code to earn the orange check next to your name.`;

  const entered = !!st.raffle_entered;
  $('rpTierRaffle').classList.toggle('is-done', entered);
  $('rpRaffleBar').style.transform = `scaleX(${entered ? 1 : Math.min(signupsM, raffleAt) / raffleAt})`;
  $('rpRaffleCount').textContent = entered ? 'Entered' : `${Math.min(signupsM, raffleAt)}/${raffleAt}`;
  $('rpRaffleDesc').textContent = entered
    ? `You're in the ${month} draw for a $100 gift card to a Spotd venue.`
    : `Get ${friends(raffleAt)} to sign up with your code in ${month} to enter the draw for a $100 gift card to a Spotd venue.`;

  const referred = !!st.has_referrer;
  $('rpReferred').hidden = referred;
  const nudge = $('rpNudge');
  if (nudge) nudge.hidden = referred || _rpNudgeDismissed();
}

async function renderReferralTile() {
  const tile = document.getElementById('refTile');
  if (!tile) return;
  if (!currentUser) { tile.style.display = 'none'; return; }
  try {
    const st = typeof fetchReferralProgramState === 'function' ? await fetchReferralProgramState() : null;
    if (!st) {
      // Still show the code so sharing works; progress stays hidden behind
      // the error line instead of showing invented zeros.
      const code = await getMyReferralCode();
      if (code) document.getElementById('refTileCode').textContent = code;
    } else {
      _rpState = st;
    }
    _rpPaint(st);
  } catch (e) {
    console.warn('renderReferralTile error', e);
    _rpPaint(null);
  }
}

// Repaint from fresh state and, the first time the badge is earned (3
// referred signups), put the orange check next to the name in the open profile.
function _rpApplyState(st) {
  if (!st) return;
  const wasOriginal = !!(_rpState && _rpState.spotd_original_at);
  const wasEntered = !!(_rpState && _rpState.raffle_entered);
  _rpState = st;
  _rpPaint(st);
  if (st.spotd_original_at && !wasOriginal) {
    if (window._myProfile) window._myProfile.spotd_original_at = st.spotd_original_at;
    const name = document.querySelector('#profileContent .pf2-name');
    if (name && !name.querySelector('.official-badge')) {
      name.insertAdjacentHTML('beforeend', spotdOriginalBadge({ spotd_original_at: st.spotd_original_at }));
      name.querySelector('.spotd-original-badge')?.classList.add('spotd-original-badge--new');
    }
    track('spotd_original_earned', { signups: Number(st.signups) || 0 });
    showToast("You're a Spotd Original");
  }
  if (st.raffle_entered && !wasEntered) {
    track('referral_raffle_entered', { period: st.period });
    showToast(`You're in the ${_rpMonthName(st.period)} raffle`);
  }
}

function rpFocusReferred() {
  const box = document.getElementById('rpReferred');
  const input = document.getElementById('rpRefInput');
  if (!box || !input) return;
  box.hidden = false;
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  setTimeout(() => input.focus(), 350);
  track('referral_nudge_tapped');
}

function rpDismissNudge() {
  try { if (currentUser) localStorage.setItem(RP_NUDGE_KEY + ':' + currentUser.id, '1'); } catch (e) {}
  const n = document.getElementById('rpNudge');
  if (n) n.hidden = true;
  track('referral_nudge_dismissed');
}

async function submitProfileReferralCode() {
  const input = document.getElementById('rpRefInput');
  const msg = document.getElementById('rpRefMsg');
  const btn = document.getElementById('rpRefApply');
  if (!input || !msg || !btn) return;
  const code = (input.value || '').trim().toUpperCase();
  msg.className = 'rp-ref-msg';
  msg.textContent = '';
  if (!/^[A-Z0-9]{6}$/.test(code)) {
    msg.classList.add('rp-ref-msg--err');
    msg.textContent = 'Codes are 6 letters or numbers';
    return;
  }
  btn.disabled = true; btn.textContent = 'Applying…';
  const result = await applyReferralCodeManually(code, 'profile_field');
  btn.disabled = false; btn.textContent = 'Apply';
  if (!result.ok) {
    msg.classList.add('rp-ref-msg--err');
    msg.textContent = result.error || 'Could not apply that code';
    return;
  }
  msg.classList.add('rp-ref-msg--ok');
  msg.textContent = 'Done. Your friend gets the credit.';
  showToast('Referral applied');
  setTimeout(renderReferralTile, 900);
}

// ── REFERRAL CODE ENTRY (manual only) ───────────────
// There is NO automatic post-signup referral popup (removed 2026-12-08).
// This modal opens only when the person asks for it (profile tile link).
function openReferralCodeEntry(opts) {
  if (!currentUser) { openAuth('signin', 'referral'); return; }
  // Avoid duplicate modals
  if (document.getElementById('referralCodeModal')) return;

  const firstTime = !!(opts && opts.firstTime);
  track('referral_modal_shown', { trigger: firstTime ? 'post_signup' : 'manual' });
  const overlay = document.createElement('div');
  overlay.id = 'referralCodeModal';
  overlay.className = 'ref-modal-overlay';
  overlay.innerHTML = `
    <div class="ref-modal" role="dialog" aria-modal="true" aria-labelledby="refModalTitle">
      <button class="ref-modal__close" aria-label="Close" onclick="closeReferralCodeEntry()">&times;</button>
      <div class="ref-modal__icon">🎁</div>
      <h2 class="ref-modal__title" id="refModalTitle">Did someone refer you?</h2>
      <p class="ref-modal__sub">
        Drop their 6-character code so they get credit for bringing you to Spotd.
      </p>
      <div class="ref-modal__field">
        <input type="text" id="refModalInput" maxlength="6" placeholder="e.g. SHANE7"
               autocapitalize="characters" autocorrect="off" spellcheck="false" autocomplete="off"
               onkeydown="if(event.key==='Enter')submitReferralCodeEntry()">
      </div>
      <div class="ref-modal__msg" id="refModalMsg"></div>
      <button class="ref-modal__cta" id="refModalSubmit" onclick="submitReferralCodeEntry()">Apply code</button>
      <button class="ref-modal__skip" onclick="closeReferralCodeEntry(${firstTime ? 'true' : 'false'})">${firstTime ? 'No thanks, skip' : 'Cancel'}</button>
    </div>`;
  document.body.appendChild(overlay);
  setTimeout(() => {
    overlay.classList.add('ref-modal-overlay--open');
    document.getElementById('refModalInput')?.focus();
  }, 10);

  // Mark as seen so we don't auto-prompt again, even if they close it
  if (firstTime) {
    try { localStorage.setItem('spotd-referral-prompt-seen', '1'); } catch (e) {}
  }
}

function closeReferralCodeEntry() {
  const m = document.getElementById('referralCodeModal');
  if (!m) return;
  m.classList.remove('ref-modal-overlay--open');
  setTimeout(() => m.remove(), 200);
}

async function submitReferralCodeEntry() {
  const input = document.getElementById('refModalInput');
  const msg   = document.getElementById('refModalMsg');
  const btn   = document.getElementById('refModalSubmit');
  if (!input || !msg || !btn) return;
  const code = (input.value || '').trim().toUpperCase();
  msg.className = 'ref-modal__msg';
  msg.textContent = '';
  if (code.length !== 6) {
    msg.classList.add('ref-modal__msg--err');
    msg.textContent = 'Codes are 6 characters';
    return;
  }
  btn.disabled = true; btn.textContent = 'Applying…';
  const result = await applyReferralCodeManually(code);
  btn.disabled = false; btn.textContent = 'Apply code';
  if (!result.ok) {
    msg.classList.add('ref-modal__msg--err');
    msg.textContent = result.error || 'Could not apply that code';
    return;
  }
  msg.classList.add('ref-modal__msg--ok');
  msg.textContent = 'Locked in. Thanks for repping the source! 🎉';
  showToast('Referral applied');
  // Re-render the tile so the fallback link disappears
  if (typeof renderReferralTile === 'function') setTimeout(renderReferralTile, 200);
  setTimeout(closeReferralCodeEntry, 1100);
}

// ════════════════════════════════════════════════════════
// POST COMPOSER — text / photo (single + multi) / editorial
// ════════════════════════════════════════════════════════

// ── State ─────────────────────────────────────────────────────────
// Composer is full-screen with multi-step flow for the photo path:
//   pick → edit → caption (with options like venue, friends, visibility).
// _composerPhotos holds rich per-photo state (file, filter, brightness,
// rotation, crop offsets, caption). Order in this array is the upload
// order, which is also the carousel render order.

let _composerType    = 'text';      // 'text' | 'photo' | 'editorial'
let _composerStep    = 'compose';   // 'compose' | 'edit' (only for photo)
let _composerEditIdx = 0;           // when in 'edit' step, which photo
let _composerVenue   = null;        // { id, name, neighborhood }
let _composerProfile = null;        // current user's profile (for is_official)
let _composerVisibility = 'public'; // 'public' | 'friends'
let _composerStory   = false;       // post as a 24h Story
let _composerPhotos  = [];          // [{ file, src, rotation, filter, brightness, caption }]
let _composerTags    = new Set();   // friend user_ids to tag → writes post_tags + notifies
let _composerTagProfiles = {};      // id → profile, for the "N tagged" chip + sheet state
let _composerPlaceholder = '';      // rotating inviting caption prompt (picked per open)

// Rotating, inviting placeholders — lower the blank-page barrier and nudge
// people to post about being out. One is picked at random each time the
// composer opens.
const COMPOSER_PLACEHOLDERS = [
  "What's the move tonight?",
  "What are you sipping?",
  "Show this spot off",
  "Worth the hype? Tell us",
  "Who's out with you?",
  "Set the scene…",
  "Best bite or pour right now?",
];
// One-tap idea starters (shown only on the blank state) that prefill the
// caption. Icons are ICN names (js/icons.js) — no emoji.
const COMPOSER_IDEAS = [
  { icon: 'martini', text: "What I'm drinking" },
  { icon: 'zap',     text: 'The vibe right now' },
  { icon: 'music',   text: 'Live music here' },
  { icon: 'party',   text: 'Come through' },
];

const COMPOSER_FILTERS = [
  { id: 'none',    label: 'None',    css: 'none' },
  { id: 'warm',    label: 'Warm',    css: 'saturate(1.18) hue-rotate(-6deg) brightness(1.04) contrast(1.04)' },
  { id: 'cool',    label: 'Cool',    css: 'saturate(1.05) hue-rotate(8deg) brightness(0.98) contrast(1.05)' },
  { id: 'mono',    label: 'Mono',    css: 'grayscale(1) contrast(1.08)' },
  { id: 'vintage', label: 'Vintage', css: 'sepia(.5) saturate(1.3) contrast(.95) brightness(1.02)' },
  { id: 'pop',     label: 'Pop',     css: 'saturate(1.55) contrast(1.18) brightness(1.02)' },
  { id: 'soft',    label: 'Soft',    css: 'saturate(.9) contrast(.9) brightness(1.06)' },
];
function _filterCssForId(id) {
  return (COMPOSER_FILTERS.find(f => f.id === id) || COMPOSER_FILTERS[0]).css;
}

async function openComposer(opts = {}) {
  if (!currentUser) { openAuth('signin', 'composer'); return; }
  if (typeof haptic === 'function') haptic('light');
  try {
    if (!_composerProfile || _composerProfile.id !== currentUser.id) {
      _composerProfile = await getProfile(currentUser.id);
    }
  } catch (e) { _composerProfile = null; }

  _composerType    = opts.type || 'text';
  _composerStep    = 'compose';
  _composerPhotos  = [];
  _composerVenue   = opts.venue || null;
  _composerVisibility = 'public';
  _composerStory   = !!opts.story;
  _composerTags    = new Set();
  _composerTagProfiles = {};
  _composerPlaceholder = COMPOSER_PLACEHOLDERS[Math.floor(Math.random() * COMPOSER_PLACEHOLDERS.length)];
  renderComposer();
  // One-shot staggered-intro of the inner sections. Added only here (initial
  // open), never in renderComposer, so internal re-renders (adding a photo)
  // don't replay the cascade. Removed once the animation has played.
  const cpRoot = document.querySelector('#composerContent .cp--full');
  if (cpRoot) { cpRoot.classList.add('cp--intro'); setTimeout(() => cpRoot.classList.remove('cp--intro'), 1000); }
  _wireSlideSheet(document.getElementById('composerOverlay'), closeComposer);
  openOverlay('composerOverlay');
  setTimeout(() => document.getElementById('cpBody')?.focus(), 480); // after the slide-up lands (focusing mid-slide raised the keyboard against the animation)
}

function closeComposer() {
  closeOverlay('composerOverlay');
  // Free object URLs we created
  _composerPhotos.forEach(p => { if (p.src && p.src.startsWith('blob:')) URL.revokeObjectURL(p.src); });
  _composerPhotos = [];
  _composerStep = 'compose';
  _composerTags = new Set();
  _composerTagProfiles = {};
}

// Full-height sheets (composer, post-check-in page) slide up as bottom
// sheets (item 6, motion tokens): backdrop tap closes, and a drag down on the
// header/handle area dismisses. Scrolling content never starts a dismiss.
function _wireSlideSheet(overlay, onClose) {
  if (!overlay || overlay._slideWired) return;
  overlay._slideWired = true;
  overlay.addEventListener('click', e => { if (e.target === overlay) onClose(); });
  let startY = 0, dy = 0, panel = null;
  overlay.addEventListener('touchstart', e => {
    const head = e.target.closest && e.target.closest('.cp-header--full, .cp-grab, .ck-head');
    if (!head || e.target.closest('button, input, textarea, a')) { panel = null; return; }
    panel = overlay.querySelector('.cp--full');
    if (!panel) return;
    startY = e.touches[0].clientY; dy = 0;
    panel.style.transition = 'none';
  }, { passive: true });
  overlay.addEventListener('touchmove', e => {
    if (!panel) return;
    dy = Math.max(0, e.touches[0].clientY - startY);
    panel.style.transform = `translate3d(0,${dy}px,0)`;
  }, { passive: true });
  const end = () => {
    if (!panel) return;
    const p = panel; panel = null;
    p.style.transition = '';
    p.style.transform = '';
    if (dy > 110) onClose();
  };
  overlay.addEventListener('touchend', end, { passive: true });
  overlay.addEventListener('touchcancel', end, { passive: true });
}


// ── Render router ────────────────────────────────────────────────
function renderComposer() {
  if (_composerStep === 'edit') return _renderComposerEdit();
  return _renderComposerCompose();
}

// ── Step: compose ────────────────────────────────────────────────
// One unified composer: the user writes a caption and/or adds photos and we
// infer the post type at submit (photos → photo post, text only → status).
// No mode tabs, no Editorial — that was decision overload.
function _renderComposerCompose() {
  // Per-photo thumbnails — the whole tile is tappable to open the editor.
  const editedBadge = (p) => (p.filter !== 'none' || p.brightness !== 1 || p.rotation)
    ? '<span class="cp-thumb-edited">edited</span>' : '';
  const thumbsHtml = _composerPhotos.length
    ? `<div class="cp-thumbs" id="cpThumbsList">
        ${_composerPhotos.map((p, i) => `
          <button type="button" class="cp-thumb" data-i="${i}"
            draggable="true"
            onclick="_composerOpenEdit(${i})"
            ondragstart="_composerDragStart(event,${i})"
            ondragover="event.preventDefault();this.classList.add('cp-thumb--over')"
            ondragleave="this.classList.remove('cp-thumb--over')"
            ondrop="_composerDrop(event,${i})">
            <img src="${esc(p.src)}" alt="" style="filter:${_filterCssForId(p.filter)} brightness(${p.brightness||1}); transform: rotate(${p.rotation||0}deg)">
            <span class="cp-thumb-overlay">Tap to edit</span>
            ${editedBadge(p)}
            <span class="cp-thumb-x" onclick="event.stopPropagation();_composerRemovePhoto(${i})" role="button" aria-label="Remove">✕</span>
          </button>`).join('')}
       </div>` : '';

  const photosLeft = 5 - _composerPhotos.length;
  const photoSection = `
    <div class="cp-photo-block">
      ${photosLeft > 0 ? `<label class="cp-photo-pick${_composerPhotos.length ? ' cp-photo-pick--compact' : ''}">
        <input type="file" accept="image/*" multiple onchange="_composerAddFiles(this.files)" style="display:none">
        <span class="cp-photo-pick-icon">${icn('image', 22)}</span>
        <span class="cp-photo-pick-text">
          <span class="cp-photo-pick-title">${_composerPhotos.length ? `Add more · ${photosLeft} left` : 'Add photos'}</span>
          ${_composerPhotos.length ? '' : '<span class="cp-photo-pick-sub">Up to 5 — they post as a swipeable gallery</span>'}
        </span>
      </label>` : '<div class="cp-hint cp-hint--center">Max 5 photos added</div>'}
      ${thumbsHtml}
      ${_composerPhotos.length ? `<div class="cp-hint cp-hint--center">${_composerPhotos.length > 1 ? 'Drag to reorder · ' : ''}Tap a photo to apply filters, brightness, rotate</div>` : ''}
    </div>`;

  // Per-photo caption fields shown after thumbs (each photo gets one)
  const perPhotoCaptions = _composerPhotos.length > 1 ? `
    <div class="cp-percap">
      <div class="cp-section-label">Per-photo captions (optional)</div>
      ${_composerPhotos.map((p, i) => `
        <div class="cp-percap-row">
          <img src="${esc(p.src)}" alt="" style="filter:${_filterCssForId(p.filter)} brightness(${p.brightness||1});transform:rotate(${p.rotation||0}deg)">
          <input type="text" maxlength="120" placeholder="Caption for photo ${i+1}…"
                 value="${esc(p.caption || '')}" oninput="_composerSetPhotoCaption(${i}, this.value)">
        </div>`).join('')}
    </div>` : '';

  // "Add to your post" — IG/FB-style full-width rows (icon tile · label ·
  // value + chevron / switch) instead of a pill soup. All SVG, no emoji.
  const tagCount = _composerTags.size;
  const venueValue = _composerVenue
    ? `${esc(_composerVenue.name)}${_composerVenue.custom ? '<span class="cp-row-badge">New</span>' : ''}`
    : '';
  const venueRow = `
    <button type="button" class="cp-row${_composerVenue ? ' cp-row--set' : ''}" onclick="${_composerVenue ? '_composerClearVenue()' : '_composerPickVenue()'}">
      <span class="cp-row-ic cp-row-ic--pin">${icn('pin', 17)}</span>
      <span class="cp-row-main">
        <span class="cp-row-label">${_composerVenue ? 'Venue' : 'Tag a venue'}</span>
        ${venueValue ? `<span class="cp-row-value">${venueValue}</span>` : ''}
      </span>
      <span class="cp-row-end">${_composerVenue ? icn('close', 15) : icn('chevron', 15)}</span>
    </button>`;
  const tagRow = `
    <button type="button" class="cp-row${tagCount ? ' cp-row--set' : ''}" onclick="_composerOpenTagSheet()">
      <span class="cp-row-ic cp-row-ic--people">${icn('users', 17)}</span>
      <span class="cp-row-main">
        <span class="cp-row-label">Tag friends</span>
        ${tagCount ? `<span class="cp-row-value">${tagCount} tagged</span>` : ''}
      </span>
      <span class="cp-row-end">${icn('chevron', 15)}</span>
    </button>`;
  const isFriends = _composerVisibility === 'friends';
  const visRow = `
    <button type="button" class="cp-row" onclick="_composerToggleVisibility()">
      <span class="cp-row-ic cp-row-ic--globe">${icn(isFriends ? 'users' : 'globe', 17)}</span>
      <span class="cp-row-main">
        <span class="cp-row-label">Audience</span>
        <span class="cp-row-value">${isFriends ? 'Friends only' : 'Public'}</span>
      </span>
      <span class="cp-row-end">${icn('chevron', 15)}</span>
    </button>`;
  // Story is always selectable (so you can choose to post just a Story);
  // it needs a photo, which submit enforces with a friendly nudge.
  const storyRow = `
    <button type="button" class="cp-row" onclick="_composerToggleStory()" role="switch" aria-checked="${_composerStory}">
      <span class="cp-row-ic cp-row-ic--story">${icn('clock', 17)}</span>
      <span class="cp-row-main">
        <span class="cp-row-label">Story</span>
        <span class="cp-row-value">Disappears after 24h</span>
      </span>
      <span class="cp-switch${_composerStory ? ' on' : ''}" aria-hidden="true"><span class="cp-switch-knob"></span></span>
    </button>`;

  // Inviting header: who's posting + where. Idea chips on the blank state.
  const prof = _composerProfile || {};
  const cityName = state.city?.name || '';
  const ideasHtml = (!_composerPhotos.length) ? `
    <div class="cp-ideas">
      ${COMPOSER_IDEAS.map(t => `<button type="button" class="cp-idea" data-text="${esc(t.text)}" onclick="_composerPrompt(this.dataset.text)">${icn(t.icon, 14)}<span>${esc(t.text)}</span></button>`).join('')}
    </div>` : '';

  const postLabel = _composerStory ? 'Share Story' : (_composerPhotos.length ? 'Share' : 'Post');

  document.getElementById('composerContent').innerHTML = `
    <div class="cp cp--full">
      <div class="cp-grab" aria-hidden="true"></div>
      <header class="cp-header cp-header--full cp-header--noPost">
        <button class="cp-iconbtn" onclick="closeComposer()" aria-label="Close">${icn('close', 17)}</button>
        <div class="cp-edit-title">New post</div>
        <span></span>
      </header>

      <div class="cp-scroll">
        <div class="cp-card cp-card--write">
          <div class="cp-postingas">
            <div class="cp-postingas-avatar">${initialsAvatar(prof.display_name || 'You', '', prof.avatar_emoji, prof.avatar_url)}</div>
            <div class="cp-postingas-text">
              <div class="cp-postingas-name">${esc(prof.display_name || 'You')}</div>
              <div class="cp-postingas-sub">${cityName ? `Posting to ${esc(cityName)}` : 'Sharing to your feed'}</div>
            </div>
          </div>
          <textarea class="cp-body cp-body--big" id="cpBody" placeholder="${esc(_composerPlaceholder)}" maxlength="500"
                    oninput="_composerHandleBodyInput(this)"></textarea>
          <div id="cpMentions" class="cp-mentions" style="display:none"></div>
          ${ideasHtml}
        </div>

        ${photoSection}
        ${perPhotoCaptions}

        <div class="cp-section-label cp-section-label--top">Add to your post</div>
        <div class="cp-card cp-rows">
          ${venueRow}
          ${tagRow}
          ${visRow}
          ${storyRow}
        </div>
      </div>

      <div class="cp-post-bar">
        <button class="cp-post-cta" id="cpSubmit" onclick="submitComposer()">${postLabel}</button>
      </div>
    </div>`;
}

// One-tap idea starter: prefill the empty caption and focus.
function _composerPrompt(text) {
  const ta = document.getElementById('cpBody');
  if (!ta) return;
  if (!ta.value.trim()) ta.value = text + ' ';
  ta.focus();
  const end = ta.value.length; ta.setSelectionRange(end, end);
}

// ── Tag friends (real post_tags) ─────────────────────────────────
async function _composerOpenTagSheet() {
  if (!currentUser) { openAuth('signin'); return; }
  if (typeof haptic === 'function') haptic('light');
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.style.zIndex = 10000;
  const close = () => { overlay.classList.remove('open'); setTimeout(() => overlay.remove(), 600); renderComposer(); };
  overlay.onclick = e => { if (e.target === overlay) close(); };
  overlay.innerHTML = `
    <div class="sheet cp-pick" style="max-height:74vh">
      <div class="sheet-handle"></div>
      <div class="cp-pick-head">
        <div class="cp-pick-title">Tag friends</div>
        <div class="cp-pick-sub">They'll see it in their feed and get a notification.</div>
      </div>
      <div class="cp-pick-list" id="cpTagGrid">
        ${_rowSkeletonHTML(4)}
      </div>
      <div class="cp-pick-foot"><button class="cp-post-cta" id="cpTagDone">Done</button></div>
    </div>`;
  document.body.appendChild(overlay);
  _ensureSheetClose(overlay.querySelector('.sheet'), close);
  requestAnimationFrame(() => requestAnimationFrame(() => overlay.classList.add('open')));
  overlay.querySelector('#cpTagDone').addEventListener('click', close);
  try {
    const followingIds = await getFollowing(currentUser.id);
    const grid = document.getElementById('cpTagGrid');
    if (!grid) return;
    // null = follows read failed (db.js, Sofia 2026-11-24): the catch
    // below paints the failure copy; a rejected profiles read must
    // throw to reach it instead of painting "No friends to tag yet".
    if (followingIds === null) throw new Error('getFollowing failed');
    const ids = (followingIds || []).filter(id => id && id !== currentUser.id);
    if (!ids.length) { grid.innerHTML = `<div class="cp-pick-empty">Follow people to tag them here.</div>`; return; }
    const { data: profiles, error: profilesError } = await db.from('profiles')
      .select('id, display_name, avatar_emoji, avatar_url, username')
      .in('id', ids).not('display_name', 'is', null).limit(40);
    if (profilesError) throw profilesError;
    const listP = (profiles || []).filter(p => p.id !== currentUser.id);
    listP.forEach(p => { _composerTagProfiles[p.id] = p; });
    if (!listP.length) { grid.innerHTML = `<div class="cp-pick-empty">No friends to tag yet.</div>`; return; }
    grid.innerHTML = listP.map(p => `
      <button class="cp-tag-row${_composerTags.has(p.id) ? ' on' : ''}" type="button" onclick="_composerToggleTag('${p.id}',this)">
        <span class="cp-tag-row-avatar">${initialsAvatar(p.display_name || 'Friend', '', p.avatar_emoji, p.avatar_url)}</span>
        <span class="cp-tag-row-name">${esc(p.display_name || 'Friend')}</span>
        <span class="cp-tag-row-check" aria-hidden="true"></span>
      </button>`).join('');
  } catch (e) {
    const grid = document.getElementById('cpTagGrid');
    if (grid) grid.innerHTML = `<div class="cp-pick-empty">Couldn't load friends right now.</div>`;
  }
}
function _composerToggleTag(id, el) {
  if (typeof haptic === 'function') haptic('light');
  if (_composerTags.has(id)) { _composerTags.delete(id); el.classList.remove('on'); }
  else { _composerTags.add(id); el.classList.add('on'); }
}

// ── Step: edit (canvas-based per-photo editor) ──────────────────
function _renderComposerEdit() {
  const p = _composerPhotos[_composerEditIdx];
  if (!p) { _composerStep = 'compose'; return _renderComposerCompose(); }

  const filtersHtml = COMPOSER_FILTERS.map(f =>
    `<button class="cp-filter${p.filter === f.id ? ' on' : ''}" onclick="_composerSetFilter('${f.id}')">
       <span class="cp-filter-thumb"><img src="${esc(p.src)}" alt="" style="filter:${f.css} brightness(${p.brightness||1});transform:rotate(${p.rotation||0}deg)"></span>
       <span class="cp-filter-label">${f.label}</span>
     </button>`
  ).join('');

  document.getElementById('composerContent').innerHTML = `
    <div class="cp cp--full cp-edit">
      <header class="cp-header cp-header--full">
        <button class="cp-iconbtn" onclick="_composerBackToCompose()" aria-label="Back">‹</button>
        <div class="cp-edit-title">Edit photo ${_composerEditIdx + 1} of ${_composerPhotos.length}</div>
        <button class="cp-submit" onclick="_composerBackToCompose()">Done</button>
      </header>

      <div class="cp-edit-canvas">
        <img id="cpEditImg" src="${esc(p.src)}" alt=""
             style="filter:${_filterCssForId(p.filter)} brightness(${p.brightness||1}); transform: rotate(${p.rotation||0}deg)">
      </div>

      <div class="cp-edit-tools">
        <button class="cp-edit-tool" onclick="_composerRotate()">⟲ Rotate 90°</button>
        <label class="cp-edit-slider">
          <span>Brightness</span>
          <input type="range" min="0.6" max="1.5" step="0.02"
                 value="${p.brightness || 1}" oninput="_composerSetBrightness(this.value)">
        </label>
      </div>

      <div class="cp-filters" id="cpFilters">${filtersHtml}</div>
    </div>`;
}

// ── Photo state mutators ────────────────────────────────────────
function _composerAddFiles(fileList) {
  const arr = Array.from(fileList || []);
  let added = 0;
  for (const f of arr) {
    if (_composerPhotos.length >= 5) break;
    if (!f.type.startsWith('image/')) continue;
    if (f.size > 10 * 1024 * 1024) { showToast('Each photo must be under 10 MB'); continue; }
    _composerPhotos.push({
      file: f,
      src: URL.createObjectURL(f),
      rotation: 0,           // 0 | 90 | 180 | 270
      filter: 'none',
      brightness: 1,
      caption: '',
    });
    added++;
  }
  renderComposer();
}
function _composerRemovePhoto(i) {
  const p = _composerPhotos[i];
  if (p?.src?.startsWith('blob:')) URL.revokeObjectURL(p.src);
  _composerPhotos.splice(i, 1);
  renderComposer();
}
function _composerSetPhotoCaption(i, value) {
  if (_composerPhotos[i]) _composerPhotos[i].caption = value;
  // Don't full re-render on every keystroke
}
function _composerOpenEdit(i) {
  _composerEditIdx = i;
  _composerStep = 'edit';
  renderComposer();
}
function _composerBackToCompose() {
  _composerStep = 'compose';
  renderComposer();
}
function _composerSetFilter(id) {
  if (_composerPhotos[_composerEditIdx]) _composerPhotos[_composerEditIdx].filter = id;
  // Live-update the preview without full re-render
  const img = document.getElementById('cpEditImg');
  const p = _composerPhotos[_composerEditIdx];
  if (img && p) img.style.filter = `${_filterCssForId(p.filter)} brightness(${p.brightness || 1})`;
  document.querySelectorAll('.cp-filter').forEach(b => b.classList.remove('on'));
  event?.currentTarget?.classList?.add('on');
}
function _composerSetBrightness(v) {
  const val = parseFloat(v);
  if (_composerPhotos[_composerEditIdx]) _composerPhotos[_composerEditIdx].brightness = val;
  const img = document.getElementById('cpEditImg');
  const p = _composerPhotos[_composerEditIdx];
  if (img && p) img.style.filter = `${_filterCssForId(p.filter)} brightness(${val})`;
  // Also re-render the filter strip thumbs to reflect new brightness
  document.querySelectorAll('.cp-filter-thumb img').forEach((thumb, idx) => {
    const f = COMPOSER_FILTERS[idx];
    if (f) thumb.style.filter = `${f.css} brightness(${val})`;
  });
}
function _composerRotate() {
  const p = _composerPhotos[_composerEditIdx];
  if (!p) return;
  p.rotation = (p.rotation + 90) % 360;
  renderComposer();
}

// Drag-to-reorder (HTML5 DnD; on iOS, pressing-and-holding the thumb works)
let _composerDragFromIdx = null;
function _composerDragStart(e, i) { _composerDragFromIdx = i; e.dataTransfer.effectAllowed = 'move'; }
function _composerDrop(e, i) {
  e.preventDefault();
  e.currentTarget.classList.remove('cp-thumb--over');
  if (_composerDragFromIdx == null || _composerDragFromIdx === i) return;
  const [moved] = _composerPhotos.splice(_composerDragFromIdx, 1);
  _composerPhotos.splice(i, 0, moved);
  _composerDragFromIdx = null;
  renderComposer();
}

// ── Options ──────────────────────────────────────────────────────
function _composerClearVenue() { _composerVenue = null; renderComposer(); }
function _composerToggleVisibility() {
  _composerVisibility = _composerVisibility === 'friends' ? 'public' : 'friends';
  renderComposer();
}
function _composerToggleStory() {
  _composerStory = !_composerStory;
  renderComposer();
}
function _composerPickVenue() {
  // No early bail when venues haven't loaded — you can always type a place
  // that isn't on Spotd yet and tag it as a custom venue.
  // Open on what's likely (nearest when we have a fix, else busiest /
  // featured), not "1st Street Bar / 207 / 264 Fresco" alphabetical.
  const all = (state.venues || []).filter(v => !v.event_type);
  const nearby = state.userLat != null;
  const ranked = all.slice().sort((a, b) => nearby
    ? haversine(state.userLat, state.userLng, a.lat, a.lng) - haversine(state.userLat, state.userLng, b.lat, b.lng)
    : ((state.goingCounts[b.id] || 0) - (state.goingCounts[a.id] || 0)) || ((b.featured ? 1 : 0) - (a.featured ? 1 : 0)) || ((b.google_rating || 0) - (a.google_rating || 0)));
  const topList = ranked.slice(0, 8);
  const topIds = new Set(topList.map(v => v.id));
  const restList = all.slice().sort((a, b) => (a.name || '').localeCompare(b.name || '')).filter(v => !topIds.has(v.id));
  const list = ranked;
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.style.zIndex = 10000;
  const close = () => { overlay.classList.remove('open'); setTimeout(() => overlay.remove(), 600); };
  overlay.onclick = e => { if (e.target === overlay) close(); };
  overlay.innerHTML = `
    <div class="sheet sheet--tall cp-pick" style="max-height:82vh">
      <div class="sheet-handle"></div>
      <div class="cp-pick-head">
        <div class="cp-pick-title">Tag a venue</div>
        <div class="cp-pick-search">
          <span class="cp-pick-search-icon">${icn('search', 15)}</span>
          <input class="cp-pick-search-input" id="cpVenueSearch" placeholder="Search or type any place…">
        </div>
      </div>
      <div id="cpVenueList" class="cp-pick-list"></div>
    </div>`;
  document.body.appendChild(overlay);
  _ensureSheetClose(overlay.querySelector('.sheet'), close);
  // Trigger CSS transition: must be in the next frame after .open is added
  requestAnimationFrame(() => requestAnimationFrame(() => overlay.classList.add('open')));
  const rowHTML = v => `
      <button class="cp-pick-row" data-id="${esc(v.id)}" data-name="${esc(v.name)}" data-hood="${esc(v.neighborhood || "")}" onclick='_composerSelectVenue(this.dataset.id, this.dataset.name, this.dataset.hood);this.closest(".overlay").classList.remove("open");setTimeout(()=>this.closest(".overlay")?.remove(),600);'>
        <span class="cp-pick-row-icon">${icn('pin', 16)}</span>
        <span class="cp-pick-row-text">
          <span class="cp-pick-row-name">${esc(v.name)}</span>
          ${[v.neighborhood, nearby && v.lat != null ? fmtDistance(haversine(state.userLat, state.userLng, v.lat, v.lng)) : ''].filter(Boolean).length ? `<span class="cp-pick-row-sub">${[v.neighborhood, nearby && v.lat != null ? fmtDistance(haversine(state.userLat, state.userLng, v.lat, v.lng)) : ''].filter(Boolean).map(esc).join(' · ')}</span>` : ''}
        </span>
      </button>`;
  const renderList = (q) => {
    const ql = (q || '').toLowerCase().trim();
    const filtered = ql ? list.filter(v => (v.name||'').toLowerCase().includes(ql) || (v.neighborhood||'').toLowerCase().includes(ql)) : list;
    const rows = ql
      ? filtered.slice(0, 80).map(rowHTML).join('')
      : (topList.length ? `<div class="cp-pick-group">${nearby ? 'Nearby' : 'Popular'}</div>` + topList.map(rowHTML).join('') : '')
        + (restList.length ? `<div class="cp-pick-group">All spots</div>` + restList.slice(0, 120).map(rowHTML).join('') : '');
    // Free-text entry: any typed place that isn't an exact match can be added
    // as a custom venue. Posting with it auto-files a venue_request for review.
    // data-name + dataset (not an inline string arg) — user text breaks inline
    // onclick args once the HTML parser decodes esc()'d quotes.
    const qTrim = (q || '').trim();
    const exact = qTrim && filtered.some(v => (v.name || '').toLowerCase() === ql);
    const addRow = (qTrim.length >= 2 && !exact) ? `
      <button class="cp-pick-row cp-pick-row--add" data-name="${esc(qTrim)}" onclick="_composerUseCustomVenue(this.dataset.name);this.closest('.overlay').classList.remove('open');setTimeout(()=>this.closest('.overlay')?.remove(),600);">
        <span class="cp-pick-row-icon cp-pick-row-icon--add">${icn('plus', 16)}</span>
        <span class="cp-pick-row-text">
          <span class="cp-pick-row-name">Add “${esc(qTrim)}”</span>
          <span class="cp-pick-row-sub">Not on Spotd yet — we'll review it and add it</span>
        </span>
      </button>` : '';
    document.getElementById('cpVenueList').innerHTML =
      (addRow + rows) || `<div class="cp-pick-empty">Type a venue name — even one we don't have yet.</div>`;
  };
  renderList('');
  setTimeout(() => {
    const inp = document.getElementById('cpVenueSearch');
    inp?.focus();
    inp?.addEventListener('input', () => renderList(inp.value));
  }, 100);
}
function _composerSelectVenue(id, name, neighborhood) {
  _composerVenue = { id, name, neighborhood };
  renderComposer();
}
// Tag a place that isn't in our venues table yet. The post carries the name
// as checkin_photos.custom_venue, and submit auto-files a venue_requests row
// (which pushes a notification to the admin via trg_notify_admin_venue_request).
function _composerUseCustomVenue(name) {
  const clean = String(name || '').trim().slice(0, 120);
  if (!clean) return;
  _composerVenue = { id: null, name: clean, neighborhood: '', custom: true };
  if (typeof haptic === 'function') haptic('light');
  track('composer_custom_venue_added', { name: clean });
  renderComposer();
}

// ── @-mention autocomplete ────────────────────────────────────────
let _composerMentionTimer = null;
async function _composerHandleBodyInput(textarea) {
  // Find the active @-mention prefix at the caret. Allow @ at start of
  // text, after whitespace, or after a newline — but not in the middle of
  // a word (so an email like name@host doesn't trigger).
  const value = textarea.value;
  const caret = textarea.selectionStart || 0;
  const head = value.slice(0, caret);
  const m = head.match(/(?:^|\s)@([A-Za-z0-9_]{0,20})$/);
  const drop = document.getElementById('cpMentions');
  if (!drop) return;
  if (!m) { drop.style.display = 'none'; drop.innerHTML = ''; return; }
  const q = m[1];

  if (q.length === 0) {
    drop.innerHTML = '<div class="cp-mention-hint">Keep typing to find friends…</div>';
    drop.style.display = 'block';
    return;
  }

  // Debounce search to keep things snappy
  clearTimeout(_composerMentionTimer);
  drop.style.display = 'block';
  _composerMentionTimer = setTimeout(async () => {
    try {
      const results = await searchProfiles(q);
      if (!results.length) {
        drop.innerHTML = '<div class="cp-mention-hint">No matches for @' + esc(q) + '</div>';
        return;
      }
      // Use data-name with esc() so quotes/special chars are safe.
      // mousedown (not click) fires BEFORE the textarea blurs, so the click
      // doesn't get cancelled when iOS re-focuses on insert.
      drop.innerHTML = results.slice(0, 6).map(p => {
        const name = (p.display_name || p.username || 'User').toString();
        return `<button class="cp-mention-row" type="button" data-name="${esc(name)}"
                  onmousedown="event.preventDefault();_composerInsertMention(this.dataset.name)"
                  ontouchend="event.preventDefault();_composerInsertMention(this.dataset.name)">
                  <span class="cp-mention-avatar">${initialsAvatar(name, '', p.avatar_emoji, p.avatar_url)}</span>
                  <span class="cp-mention-name">${esc(name)}${officialBadge(p)}</span>
                </button>`;
      }).join('');
    } catch (e) {
      drop.innerHTML = '<div class="cp-mention-hint">Search unavailable</div>';
    }
  }, 120);
}
function _composerInsertMention(name) {
  const ta = document.getElementById('cpBody');
  if (!ta) return;
  const caret = ta.selectionStart || 0;
  const head = ta.value.slice(0, caret);
  const tail = ta.value.slice(caret);
  // Strip whitespace from the inserted handle so @Display Name → @DisplayName
  const handle = String(name || '').trim().replace(/\s+/g, '');
  // Replace the active "@partial" with "@handle "
  const newHead = head.replace(/@([A-Za-z0-9_]{0,20})$/, `@${handle} `);
  ta.value = newHead + tail;
  const newPos = newHead.length;
  ta.setSelectionRange(newPos, newPos);
  ta.focus();
  const drop = document.getElementById('cpMentions');
  if (drop) { drop.style.display = 'none'; drop.innerHTML = ''; }
}

// ── Bake an edited photo (rotation + filter + brightness) into a new JPEG ──
function _composerBakePhoto(p) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const rot = (p.rotation || 0) % 360;
      const swap = rot === 90 || rot === 270;
      const w = swap ? img.naturalHeight : img.naturalWidth;
      const h = swap ? img.naturalWidth  : img.naturalHeight;
      // Cap output dimension to avoid massive uploads
      const MAX = 2048;
      const scale = Math.min(1, MAX / Math.max(w, h));
      const dw = Math.round(w * scale), dh = Math.round(h * scale);
      const canvas = document.createElement('canvas');
      canvas.width = dw; canvas.height = dh;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.filter = `${_filterCssForId(p.filter)} brightness(${p.brightness || 1})`;
      ctx.translate(dw / 2, dh / 2);
      ctx.rotate(rot * Math.PI / 180);
      const drawW = swap ? dh : dw;
      const drawH = swap ? dw : dh;
      ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error('canvas toBlob failed'));
        // Wrap blob into a File so the existing upload path keeps working.
        const file = new File([blob], (p.file?.name || 'photo') + '.jpg', { type: 'image/jpeg' });
        resolve(file);
      }, 'image/jpeg', 0.9);
    };
    img.onerror = reject;
    img.src = p.src;
  });
}

async function submitComposer() {
  if (!currentUser) { openAuth('signin', 'composer'); return; }
  const btn = document.getElementById('cpSubmit');
  btn.disabled = true; btn.textContent = 'Posting…';
  const body      = (document.getElementById('cpBody')?.value || '').trim();
  const hasPhotos = _composerPhotos.length > 0;

  const bail = (msg) => { showToast(msg); btn.disabled = false; btn.textContent = 'Post'; };

  // Post type is inferred from what the user filled in — no mode picker.
  if (_composerStory && !hasPhotos) { bail('Add a photo to post a story'); return; }
  if (!hasPhotos && !body)          { bail('Write something or add a photo'); return; }

  const customVenue = (_composerVenue?.custom && _composerVenue.name) ? _composerVenue.name : null;

  try {
    if (hasPhotos) {
      // Bake edits → upload → save as a photo post (caption optional = body)
      const uploaded = [];
      for (const p of _composerPhotos) {
        btn.textContent = `Uploading ${uploaded.length + 1}/${_composerPhotos.length}…`;
        const baked = (p.filter !== 'none' || p.brightness !== 1 || p.rotation)
          ? await _composerBakePhoto(p)
          : p.file;
        const up = await uploadCheckinPhoto(baked, currentUser.id);
        if (up) uploaded.push(up);
      }
      if (!uploaded.length) throw new Error('upload failed');
      btn.textContent = 'Posting…';
      const saved = await saveCheckinPhoto({
        userId:        currentUser.id,
        venueId:       _composerVenue?.id || null,
        citySlug:      state.city?.slug || 'san-diego',
        photoUrl:      uploaded[0].url,
        storagePath:   uploaded[0].storagePath,
        mediaUrls:     uploaded.map(u => u.url),
        mediaCaptions: _composerPhotos.map(p => p.caption || ''),
        caption:       body || null,
        postType:      'photo',
        visibility:    _composerVisibility,
        expiresAt:     _composerStory ? new Date(Date.now() + 24*3600*1000).toISOString() : null,
        customVenue,
      });
      if (!saved) throw new Error('save failed');
      if (saved.id && _composerTags.size) await saveTagsForPost(saved.id, [..._composerTags]);
    } else {
      const saved = await saveTextPost({
        text:       body,
        venueId:    _composerVenue?.id,
        citySlug:   state.city?.slug,
        visibility: _composerVisibility,
        customVenue,
      });
      if (!saved) throw new Error('save failed');
      if (saved.id && _composerTags.size) await saveTagsForPost(saved.id, [..._composerTags]);
    }
    // A custom-tagged venue auto-files a venue request so it gets reviewed and
    // added — the DB trigger pushes a notification to the admin. Fire-and-forget:
    // the post is already live, a request hiccup shouldn't surface as a failure.
    if (customVenue) {
      submitVenueRequestToDB({
        venue_name: customVenue,
        city_slug:  state.city?.slug || null,
        user_id:    currentUser.id,
        user_email: currentUser.email || null,
        reason:     'Tagged in a post (auto-submitted from the composer)',
        source:     'composer',
      }).catch(() => {});
    }
    closeComposer();
    if (typeof loadSocialFeed === 'function') loadSocialFeed({ force: true });
    const sub = customVenue
      ? `We'll review ${customVenue} and add it to Spotd`
      : hasPhotos
      ? (_composerStory ? 'Your story is live for 24h'
                        : (_composerVisibility === 'friends' ? 'Shared with friends' : 'Shared to your city'))
      : (_composerVisibility === 'friends' ? 'Shared with friends' : 'Posted to your feed');
    showPostSuccess({ title: 'Posted!', sub });
  } catch (e) {
    console.error('submitComposer error', e);
    btn.disabled = false; btn.textContent = 'Post';
    showPostFailure({
      sub: 'Your draft is still here — give it another go.',
      onRetry: () => submitComposer(),
    });
  }
}

// One-tap share of the referral code. The message carries BOTH the link
// (?ref=CODE, captured on landing and credited at signup) and the code in the
// text, for people who type it in. Shares are logged (analytics only — they
// earn nothing; only signups count). A cancelled share sheet logs nothing
// and copies nothing.
function referralShareText(code) {
  const link = `https://www.spotd.biz/?ref=${encodeURIComponent(code)}`;
  return {
    link,
    text: `I use Spotd to find happy hours and what's on tonight. Use my code ${code} when you sign up: ${link}`,
  };
}

async function openReferralShareSheet() {
  if (!currentUser) { openAuth('signin', 'referral'); return; }
  const code = (_rpState && _rpState.code) || await getMyReferralCode();
  if (!code) { showToast('Referral code not ready yet — try again in a moment'); return; }
  const { link, text } = referralShareText(code);
  let method = null;
  const capShare = _isCapacitorNative() && window.Capacitor?.Plugins?.Share;
  try {
    if (capShare && typeof capShare.share === 'function') {
      await capShare.share({ title: 'Join me on Spotd', text, dialogTitle: 'Share your Spotd code' });
      method = 'native_share';
    } else if (navigator.share) {
      await navigator.share({ title: 'Join me on Spotd', text });
      method = 'web_share';
    }
  } catch (e) {
    // Cancelled (AbortError / "Share canceled"): not a share.
    track('referral_share_cancelled', { code });
    return;
  }
  if (!method) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Invite copied: paste it to a friend');
      method = 'clipboard';
    } catch (e) {
      showToast(`Your code: ${code} · ${link}`);
      track('referral_share_failed', { code });
      return;
    }
  }
  track('referral_shared', { method, code });
  const st = typeof recordReferralShare === 'function' ? await recordReferralShare(method, code) : null;
  _rpApplyState(st);
}

function switchMyTab(tab, btn) {
  document.querySelectorAll('.pub-tab-content').forEach(el => el.style.display = 'none');
  document.querySelectorAll('.pub-tab').forEach(b => b.classList.remove('active'));
  document.getElementById('my-tab-' + tab).style.display = 'block';
  if (btn) btn.classList.add('active');
}

function toggleProfileDropdown(btn) {
  const menu = document.getElementById('profileSectionMenu');
  const arrow = btn.querySelector('.profile-dropdown-arrow');
  const open = menu.style.display === 'none';
  menu.style.display = open ? 'block' : 'none';
  arrow.style.transform = open ? 'rotate(180deg)' : '';
}

function selectProfileSection(tab, label, menuBtn) {
  // Update label
  document.getElementById('profileSectionLabel').textContent = label;
  // Close menu
  document.getElementById('profileSectionMenu').style.display = 'none';
  document.querySelector('.profile-dropdown-arrow').style.transform = '';
  // Show tab
  document.querySelectorAll('.pub-tab-content').forEach(el => el.style.display = 'none');
  document.getElementById('my-tab-' + tab).style.display = 'block';
}

function openProfileSettings() {
  const BANNER_COLORS = [
    { color: '#FF6B4A', label: 'Coral' },
    { color: '#E53935', label: 'Red' },
    { color: '#8E24AA', label: 'Purple' },
    { color: '#1E88E5', label: 'Blue' },
    { color: '#00897B', label: 'Teal' },
    { color: '#43A047', label: 'Green' },
    { color: '#FB8C00', label: 'Orange' },
    { color: '#6D4C41', label: 'Brown' },
    { color: '#546E7A', label: 'Slate' },
    { color: '#1A1A2E', label: 'Midnight' },
  ];

  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.onclick = e => { if (e.target === overlay) dismissOverlay(overlay); };

  const currentColor = document.getElementById('myBanner')?.style.getPropertyValue('--banner-color') || '#FF6B4A';
  // Prefill from the cached profile (renderProfile stores it) — the DOM scrape
  // this used to do read a class that no longer exists, so every field opened
  // blank and a stray Save could wipe the bio. The async fetch below refreshes.
  const p0 = window._myProfile || {};
  const nameNow = p0.display_name || document.querySelector('.pf2-name')?.childNodes?.[0]?.textContent?.trim() || currentUser?.user_metadata?.full_name || '';

  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-handle"></div>
      <div class="sheet-title">Settings</div>

      <div class="p-section">
        <div class="p-section-title">Photos</div>
        <div class="set-btn-row">
          <button type="button" class="btn-save-sm set-btn" id="setPhotoBtn" onclick="dismissOverlay(this.closest('.overlay'));pickProfilePhoto()">${icn('camera',14)} Change profile photo</button>
          <button type="button" class="btn-save-sm set-btn" id="setHeaderBtn" onclick="dismissOverlay(this.closest('.overlay'));pickHeaderPhoto()">${icn('camera',14)} Change header photo</button>
        </div>
      </div>

      <div class="p-section">
        <div class="p-section-title">Appearance</div>
        <label class="toggle-row">
          <input type="checkbox" id="setDarkCb" ${document.documentElement.getAttribute('data-theme') === 'dark' ? 'checked' : ''} onchange="if (this.checked !== (document.documentElement.getAttribute('data-theme') === 'dark')) toggleTheme()">
          <span class="t-track"><span class="t-thumb"></span></span>
          <span class="t-text">Dark mode</span>
        </label>
      </div>

      <div class="p-section">
        <div class="p-section-title">Your name</div>
        <div style="display:flex;gap:8px">
          <input class="field" id="pName" type="text" value="${esc(nameNow)}" placeholder="What should we call you?" style="flex:1">
          <button class="btn-save-sm" onclick="saveName()">Save</button>
        </div>
      </div>

      <div class="p-section">
        <div class="p-section-title">Bio <span class="p-section-hint">shows on your profile</span></div>
        <div style="display:flex;gap:8px;align-items:flex-start">
          <textarea class="field" id="pBio" placeholder="What's your vibe?" style="flex:1;min-height:70px;resize:none">${esc(p0.bio || '')}</textarea>
          <button class="btn-save-sm" onclick="saveBio()">Save</button>
        </div>
      </div>

      <div class="p-section">
        <div class="p-section-title">Who can see you</div>
        <label class="toggle-row">
          <input type="checkbox" id="publicCb" ${p0.is_public === false ? '' : 'checked'} onchange="savePrivacy(this.checked)">
          <span class="t-track"><span class="t-thumb"></span></span>
          <span class="t-text">Show my check-ins and posts to everyone on Spotd</span>
        </label>
      </div>

      <div class="p-section">
        <div class="p-section-title">Alerts <span class="p-section-hint">push notifications in the app</span></div>
        <div id="setAlertToggles">${alertPrefsToggleHTML(getAlertPrefs(), 'set', true)}</div>
      </div>

      <div class="p-section">
        <div class="p-section-title">Referral code <span class="p-section-hint">did a friend send you?</span></div>
        <button type="button" class="btn-save-sm set-btn" id="setRefBtn" onclick="dismissOverlay(this.closest('.overlay'));openReferralCodeEntry()">Enter a referral code</button>
      </div>

      <div class="p-section">
        <div class="p-section-title">Something off? Tell us</div>
        <div style="display:flex;flex-direction:column;gap:8px">
          <select class="field" id="pFeedbackType" style="font-size:14px">
            <option value="">What's it about?</option>
            <option value="wrong_data">A spot's details are wrong</option>
            <option value="missing_venue">A spot is missing</option>
            <option value="hours_wrong">Happy hour times are off</option>
            <option value="bug">Something's broken</option>
            <option value="suggestion">An idea for Spotd</option>
            <option value="other">Something else</option>
          </select>
          <textarea class="field" id="pFeedbackText" placeholder="What happened, or what would make Spotd better?" style="min-height:80px;resize:none;font-size:14px"></textarea>
          <button class="btn-save-sm" style="width:100%;padding:12px" onclick="submitFeedback()">Send it</button>
        </div>
        <div style="margin-top:10px;font-size:13px;color:var(--muted);text-align:center">
          Or just email <a href="mailto:support@spotd.biz" style="color:var(--coral);font-weight:600;text-decoration:none">support@spotd.biz</a>
        </div>
      </div>

      <button onclick="authSignOut().then(()=>{dismissOverlay(this.closest('.overlay'));closeProfile();showHome();})"
        style="width:100%;margin-top:8px;padding:13px;border-radius:12px;border:1.5px solid #e53935;background:none;color:#e53935;font-family:'DM Sans',sans-serif;font-size:14px;font-weight:700;cursor:pointer;">
        Sign Out
      </button>

      <div class="p-section" style="margin-top:24px;border-top:1px solid var(--border);padding-top:16px">
        <button onclick="dismissOverlay(this.closest('.overlay'));doDeleteAccount()"
          style="width:100%;padding:13px;border-radius:12px;border:none;background:none;color:var(--muted);font-family:'DM Sans',sans-serif;font-size:13px;cursor:pointer;text-decoration:underline;">
          Delete Account
        </button>
      </div>

      <div style="text-align:center;margin-top:16px">
        <a href="#" onclick="event.preventDefault();openLegalPage('privacy')" style="font-size:12px;color:var(--muted)">Privacy Policy</a>
        <span style="color:var(--muted);font-size:12px"> · </span>
        <a href="#" onclick="event.preventDefault();openLegalPage('terms')" style="font-size:12px;color:var(--muted)">Terms of Service</a>
      </div>
    </div>`;

  // Pre-fill bio and toggles
  presentOverlay(overlay);
  // Load current profile values
  if (currentUser) {
    getProfile(currentUser.id).then(p => {
      const bioEl = overlay.querySelector('#pBio');
      const digestEl = overlay.querySelector('#digestCb');
      const publicEl = overlay.querySelector('#publicCb');
      if (p) window._myProfile = p;
      if (bioEl && p && bioEl.value.trim() === (p0.bio || '').trim()) bioEl.value = p.bio || '';
      if (digestEl) digestEl.checked = p?.digest_enabled || false;
      if (p && p.alert_prefs && typeof p.alert_prefs === 'object') {
        const ap = _normAlertPrefs(p.alert_prefs);
        const d = overlay.querySelector('#set-alert-daily'), so = overlay.querySelector('#set-alert-social');
        if (d) d.checked = ap.daily; if (so) so.checked = ap.social;
      }
      if (publicEl) publicEl.checked = p?.is_public !== false;
      // Mark current banner color
      const currentBanner = p?.banner_color || '#FF6B4A';
      overlay.querySelectorAll('.banner-color-swatch').forEach(sw => {
        sw.textContent = sw.style.background === currentBanner || sw.title === BANNER_COLORS.find(c=>c.color===currentBanner)?.label ? '✓' : '';
      });
    });
  }
}

async function submitFeedback() {
  const type = document.getElementById('pFeedbackType')?.value;
  const text = (document.getElementById('pFeedbackText')?.value || '').trim();
  if (!type) { showToast('Please select a feedback type'); return; }
  if (!text) { showToast('Please describe the issue'); return; }
  const btn = document.querySelector('#pFeedbackText + button') ||
              document.querySelector('[onclick="submitFeedback()"]');
  if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
  try {
    const { error } = await db.from('feedback').insert({
      user_id: currentUser?.id || null,
      type,
      text,
      url: window.location.href,
      created_at: new Date().toISOString(),
    });
    if (error) { console.error('Feedback insert error:', error); showToast('❌ Could not send feedback'); }
    else {
      document.getElementById('pFeedbackType').value = '';
      document.getElementById('pFeedbackText').value = '';
      showToast('Feedback sent — thank you!');
    }
  } catch(e) {
    console.error('Feedback exception:', e);
    showToast('❌ Could not send feedback');
  }
  if (btn) { btn.disabled = false; btn.textContent = 'Send Feedback'; }
}

function dismissIdeaBanner() {
  localStorage.setItem('spotd-idea-banner-dismissed', '1');
  document.getElementById('ideaBanner')?.remove();
}

function openFeatureRequestForm() {
  const overlay = document.getElementById('authOverlay');
  document.getElementById('authContent').innerHTML = `
    <div class="auth-title">Share your idea</div>
    <p class="auth-sub">We'd love to hear what features you'd like to see in Spotd.</p>
    <div class="field-group"><div class="field-label">Your idea</div>
      <textarea class="field" id="featureText" placeholder="I wish Spotd could…" style="min-height:100px;resize:none;font-size:14px"></textarea>
    </div>
    <button class="btn-primary" id="featureSubmitBtn" onclick="submitFeatureRequest()" style="width:100%;padding:14px;margin-top:8px">Submit</button>
  `;
  openOverlay('authOverlay');
}

async function submitFeatureRequest() {
  const text = (document.getElementById('featureText')?.value || '').trim();
  if (!text) { showToast('Please describe your idea'); return; }
  const btn = document.getElementById('featureSubmitBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
  try {
    const { error } = await db.from('feedback').insert({
      user_id: currentUser?.id || null,
      type: 'feature_request',
      text,
      url: window.location.href,
      created_at: new Date().toISOString(),
    });
    if (error) { console.error('Feature request insert error:', error); showToast('❌ Could not send — try again'); }
    else {
      closeOverlay('authOverlay');
      showToast('Thanks for your idea!');
    }
  } catch(e) {
    console.error('Feature request exception:', e);
    showToast('Could not send — try again');
  }
  if (btn) { btn.disabled = false; btn.textContent = 'Submit'; }
}

async function pickBannerColor(color, btn) {
  if(typeof haptic==='function')haptic('light');
  // Update banner immediately
  const banner = document.getElementById('myBanner');
  if (banner) banner.style.background = `linear-gradient(135deg, ${color} 0%, ${color}cc 55%, ${color}88 100%)`;
  // Update checkmarks
  btn.closest('.banner-color-grid').querySelectorAll('.banner-color-swatch').forEach(s => s.textContent = '');
  btn.textContent = '✓';
  // Save to profile
  const { error } = await updateProfile(currentUser.id, { banner_color: color });
  if (error) { showToast('Could not save — try again'); return; }
  showToast('Banner updated!');
}

function showBadgeInfo(badgeKey) {
  const def = BADGE_DEFS[badgeKey] || {};
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.style.cssText = 'display:flex;align-items:center;justify-content:center;';
  overlay.onclick = e => { if (e.target === overlay) dismissOverlay(overlay); };
  overlay.innerHTML = `
    <div style="background:var(--card);border-radius:20px;padding:28px 24px;max-width:300px;width:90%;text-align:center;position:relative;">
      <button onclick="dismissOverlay(this.closest('.overlay'))" style="position:absolute;top:12px;right:16px;background:none;border:none;font-size:20px;cursor:pointer;color:var(--muted);">✕</button>
      <div style="margin-bottom:12px;">${icn(def.icon||'medal',48)}</div>
      <div style="font-size:18px;font-weight:800;margin-bottom:8px;">${def.label || badgeKey}</div>
      <div style="font-size:14px;color:var(--muted);line-height:1.5;">${def.desc || 'Badge earned on Spotd'}</div>
      <div style="margin-top:16px;padding-top:16px;border-top:1px solid var(--border);font-size:12px;color:var(--muted);">${icn('trophy',14)} You've earned this badge!</div>
    </div>`;
  presentOverlay(overlay);
}

async function showFollowersList() {
  if (!currentUser) return;
  const content = document.getElementById('followersContent');
  content.innerHTML = _rowSkeletonHTML(6);
  openSubPage('followersPage');

  const followerRows = await getFollowers(currentUser.id);
  // null = the follows read FAILED (db.js, Sofia 2026-11-26): say so
  // instead of painting "No followers yet" at a user who has followers.
  if (followerRows === null) {
    content.innerHTML = '<div style="text-align:center;padding:32px;color:var(--muted)">Couldn\'t load followers<br><button class="profile-action-btn" style="margin-top:12px;max-width:180px" onclick="showFollowersList()">Retry</button></div>';
    return;
  }
  const followerIds  = followerRows.map(r => r.follower_id || r).filter(Boolean);

  if (!followerIds.length) {
    content.innerHTML = '<div style="text-align:center;padding:32px;color:var(--muted)">No followers yet</div>';
    return;
  }
  const { data: profiles, error: profilesError } = await db.from('profiles')
    .select('id, display_name, avatar_emoji, avatar_url, username').in('id', followerIds);
  // A failed profiles read fell through to the "No followers yet"
  // fallback below (empty map result) — gate it the same way.
  if (profilesError) {
    content.innerHTML = '<div style="text-align:center;padding:32px;color:var(--muted)">Couldn\'t load followers<br><button class="profile-action-btn" style="margin-top:12px;max-width:180px" onclick="showFollowersList()">Retry</button></div>';
    return;
  }
  content.innerHTML = (profiles || []).map(p => `
    <div style="display:flex;align-items:center;gap:12px;padding:14px 20px;border-bottom:1px solid var(--border);cursor:pointer;"
      onclick="closeSubPage('followersPage');openPublicProfile('${p.id}')">
      <div style="width:42px;height:42px;border-radius:50%;background:var(--bg2);display:flex;align-items:center;justify-content:center;flex-shrink:0;">${initialsAvatar(p.display_name, '', p.avatar_emoji, p.avatar_url)}</div>
      <div style="flex:1;min-width:0;">
        <div style="font-weight:700;font-size:14px;">${esc(p.display_name || 'Spotd User')}</div>
        ${p.username ? `<div style="font-size:12px;color:var(--muted);">@${esc(p.username)}</div>` : ''}
      </div>
      <div style="color:var(--muted);font-size:18px;">›</div>
    </div>`).join('') || '<div style="text-align:center;padding:32px;color:var(--muted)">No followers yet</div>';
}
// ── PROFILE STAT LISTS (Item 8, 2026-12-10) ─────────────────────────────
// Tapping Followers / Following / Check-ins on ANY profile (yours or someone
// else's) opens the real list on one sub-page (#profileListPage). Contents
// come only from the profile_list RPC (fetchProfileList), which decides
// privacy server-side before reading rows: a private profile the viewer may
// not see returns { private: true } and this page shows the private state.
// Privacy model today: profiles.is_public; private = owner-only (there is
// no follow-request / approved-follower model yet).
const _PL_TITLES = { followers: 'Followers', following: 'Following', checkins: 'Check-ins' };
let _plSeq = 0;
function _plPersonRow(p) {
  const name = p.display_name || 'Spotd User';
  const me = currentUser && currentUser.id === p.id;
  const open = `closeSubPage('profileListPage');${me ? 'openProfile()' : `openPublicProfile('${_jsq(p.id)}')`}`;
  const btn = me ? '' : (currentUser
    ? `<button class="people-follow-btn ${p.viewer_follows ? 'following' : ''}" data-follow-uid="${esc(p.id)}" onclick="toggleFollowFromSearch('${_jsq(p.id)}',this)">${p.viewer_follows ? '✓ Following' : '+ Follow'}</button>`
    : `<button class="people-follow-btn" onclick="openAuth('signin','follow')">+ Follow</button>`);
  return `<div class="people-row">
    <div class="people-avatar" onclick="${open}">${initialsAvatar(name, '', p.avatar_emoji, p.avatar_url)}</div>
    <div class="people-info" onclick="${open}">
      <div class="people-name">${esc(name)}</div>
      ${p.username ? `<div class="people-bio">@${esc(p.username)}</div>` : ''}
    </div>
    ${btn}
  </div>`;
}
function _plCheckinRow(c) {
  const v = (state.venues || []).find(x => String(x.id) === String(c.venue_id));
  const when = c.created_at ? (typeof timeAgo === 'function' ? timeAgo(c.created_at) : fmtDate(c.created_at)) : (c.date ? fmtDate(c.date) : '');
  const meta = [c.neighborhood, when].filter(Boolean).map(esc).join(' · ');
  return `<div class="pf-row"${v ? ` onclick="closeSubPage('profileListPage');openModal('${_jsq(String(c.venue_id))}','venue')"` : ''}>
    ${_pfThumbHTML(c.venue_id, v, _PF_PIN)}
    <div class="pf-row-body">
      <div class="pf-row-name">${esc(c.venue_name || (v && v.name) || 'A spot')}</div>
      <div class="pf-row-meta">${meta}</div>
    </div>
  </div>`;
}
async function openProfileList(userId, kind) {
  if (!userId || !_PL_TITLES[kind]) return;
  const own = !!(currentUser && currentUser.id === userId);
  track('profile_list_open', { kind, own });
  let page = document.getElementById('profileListPage');
  if (!page) {
    page = document.createElement('div');
    page.id = 'profileListPage';
    page.className = 'sub-page';
    page.style.display = 'none';
    document.body.appendChild(page);
  }
  const seq = ++_plSeq;
  const head = `<div class="sub-page-header"><button class="sub-page-back" onclick="closeSubPage('profileListPage')" aria-label="Back">${icn('back', 20)}</button><span class="sub-page-title">${_PL_TITLES[kind]}</span></div>`;
  const extra = own && kind === 'following'
    ? `<div class="pl-extra"><button type="button" class="pl-link" onclick="closeSubPage('profileListPage');openFindPeople()">Find people to follow</button></div>`
    : own && kind === 'checkins'
      ? `<div class="pl-extra"><button type="button" class="pl-link" onclick="closeSubPage('profileListPage');openActivityFeed()">Your activity</button></div>`
      : '';
  page.innerHTML = head + extra + `<div class="pl-body" id="plBody">${_rowSkeletonHTML(6)}</div>`;
  openSubPage('profileListPage');
  page.scrollTop = 0;
  const res = await fetchProfileList(userId, kind);
  if (seq !== _plSeq) return;
  const body = document.getElementById('plBody');
  if (!body) return;
  if (res === null) {
    body.innerHTML = `<div class="pl-state">Couldn't load this list.<button type="button" class="pl-link" onclick="openProfileList('${_jsq(userId)}','${kind}')">Try again</button></div>`;
    return;
  }
  if (res.private) {
    body.innerHTML = `<div class="pl-state pl-state--private">${icn('users', 28)}<div class="pl-state-t">This account is private</div><div class="pl-state-s">Only they can see their ${_PL_TITLES[kind].toLowerCase()}.</div></div>`;
    return;
  }
  const items = res.items || [];
  if (!items.length) {
    const empty = { followers: own ? 'No followers yet.' : 'No followers yet.', following: own ? "You're not following anyone yet." : 'Not following anyone yet.', checkins: own ? 'No check-ins yet. Tap Check in when you’re out.' : 'No check-ins yet.' }[kind];
    body.innerHTML = `<div class="pl-state">${esc(empty)}</div>`;
    return;
  }
  body.innerHTML = kind === 'checkins' ? items.map(_plCheckinRow).join('') : items.map(_plPersonRow).join('');
  if (kind === 'checkins' && typeof _pfHydrateThumbs === 'function') { try { _pfHydrateThumbs(body); } catch (e) {} }
}
function toggleAvatarPicker() {}
async function pickAvatar() {}
// Profile + header photos ride the same native Capacitor camera/library path
// as check-in photos (was the WKWebView file sheet) — falls back to the
// hidden file inputs on the web.
function pickProfilePhoto() {
  if (_isCapacitorNative() && window.Capacitor?.Plugins?.Camera) { _capacitorPickProfileImage('avatar'); return; }
  document.getElementById('profilePhotoInput')?.click();
}
function pickHeaderPhoto() {
  if (_isCapacitorNative() && window.Capacitor?.Plugins?.Camera) { _capacitorPickProfileImage('header'); return; }
  document.getElementById('headerPhotoInput')?.click();
}
async function _capacitorPickProfileImage(kind) {
  try {
    const { Camera, CameraResultType, CameraSource } = window.Capacitor.Plugins;
    const image = await Camera.getPhoto({ quality: 90, allowEditing: kind === 'avatar', resultType: CameraResultType.Base64, source: CameraSource.Prompt });
    const file = _base64ToFile(image.base64String, 'image/jpeg', `${kind}-${Date.now()}.jpg`);
    await _uploadProfileImage(file, kind);
  } catch (e) {
    if (/cancel/i.test(e?.message || '')) return;
    console.error('[Profile photo] native picker failed, falling back:', e);
    document.getElementById(kind === 'avatar' ? 'profilePhotoInput' : 'headerPhotoInput')?.click();
  }
}
// Same pick-time checks the check-in photo flow got on 2026-10-20 —
// profile/header picks had none (Sofia 2026-10-22).
function _validateProfileImage(file) {
  if (!file) return false;
  if (!String(file.type || '').startsWith('image/')) { showToast('Please choose an image file'); return false; }
  if (file.size > 10 * 1024 * 1024) { showToast('Photo must be under 10 MB'); return false; }
  return true;
}
function _applyHeaderPhoto(url) {
  // The banner renders an <img>, not a CSS background — setting
  // style.background painted nothing. And with no prior header the
  // element does not exist at all, so re-render the profile.
  const hero = document.getElementById('myBannerHero');
  if (!hero) { openProfile(); return; }
  const img = hero.querySelector('img');
  if (img) img.src = url;
  else hero.insertAdjacentHTML('afterbegin', `<img src="${esc(url)}" alt="Banner">`);
  hero.classList.remove('pf2-cover--empty');
}
async function _uploadProfileImage(file, kind) {
  if (!file || !currentUser) return;
  if (!_validateProfileImage(file)) return;
  showToast(kind === 'avatar' ? 'Uploading photo...' : 'Uploading header...');
  const url = await uploadProfilePhoto(file, currentUser.id, kind);
  if (!url) { showToast('Upload failed — try again'); return; }
  if (kind === 'avatar') {
    const av = document.getElementById('myAvatar');
    // Keep the camera affordance overlay — a bare innerHTML swap deleted it.
    if (av) av.innerHTML = `<img src="${esc(url)}" alt="Profile" style="width:100%;height:100%;border-radius:50%;object-fit:cover"><span class="pf2-avatar-cam">${icn('camera',11)}</span>`;
    showToast('Profile photo updated!');
  } else {
    _applyHeaderPhoto(url);
    showToast('Header photo updated!');
  }
}
async function handleProfilePhoto(input) {
  const file = input.files?.[0];
  if (!file || !currentUser) return;
  await _uploadProfileImage(file, 'avatar');
  input.value = '';
}
async function handleHeaderPhoto(input) {
  const file = input.files?.[0];
  if (!file || !currentUser) return;
  if (!_validateProfileImage(file)) { input.value = ''; return; }
  showToast('Uploading header...');
  const url = await uploadProfilePhoto(file, currentUser.id, 'header');
  if (url) {
    _applyHeaderPhoto(url);
    showToast('Header photo updated!');
  } else {
    showToast('Upload failed — try again');
  }
  input.value = '';
}
async function saveName() {
  const n = document.getElementById('pName').value.trim();
  if (!n) { showToast('Add a name first'); return; }
  if(typeof haptic==='function')haptic('medium');
  const { error } = await updateProfile(currentUser.id, { display_name: n });
  if (error) { console.error('saveName error', error); showToast('Could not save — try again'); return; }
  if (window._myProfile) window._myProfile.display_name = n;
  showToast('Name saved');
}
async function saveBio() {
  const b = document.getElementById('pBio').value.trim();
  const prev = (window._myProfile?.bio || '').trim();
  // Empty + nothing stored → nothing to save. Empty + a stored bio → confirm
  // before wiping it (an accidental Save used to blank the bio silently).
  if (!b && !prev) { showToast('Write a little something first'); return; }
  if (!b && prev) {
    confirmAction({
      title: 'Remove your bio?', message: 'Your profile will show no bio.',
      confirmText: 'Remove', cancelText: 'Keep it', danger: true,
      onConfirm: async () => { const { error } = await updateProfile(currentUser.id, { bio: '' }); if (error) { showToast('Could not save — try again'); return; } if (window._myProfile) window._myProfile.bio = ''; showToast('Bio removed'); },
    });
    return;
  }
  if (b === prev) { showToast('Bio is up to date'); return; }
  if(typeof haptic==='function')haptic('medium');
  const { error } = await updateProfile(currentUser.id, { bio: b });
  if (error) { console.error('saveBio error', error); showToast('Could not save — try again'); return; }
  if (window._myProfile) window._myProfile.bio = b;
  showToast('Bio saved');
}
async function saveDigest(v) { const { error } = await setDigestPreference(currentUser.id, v); if (error) { showToast('Could not save — try again'); return; } showToast(v ? 'Digest enabled' : 'Digest off'); }
async function savePrivacy(isPublic) { const ok = await savePrivacySetting(currentUser.id, isPublic); if (!ok) { showToast('Could not save — try again'); return; } if (window._myProfile) window._myProfile.is_public = isPublic; showToast(isPublic ? 'Everyone can see your activity' : 'Only you can see your activity'); }
async function renderHoodFollowBar() {
  const bar = document.getElementById('hoodFollowBar');
  if (!bar) return;
  const areas = [...new Set([...state.venues, ...state.events].map(v => v.neighborhood).filter(Boolean))].sort();
  if (!areas.length) { bar.style.display = 'none'; return; }
  bar.style.display = 'flex';
  let followed = [];
  if (currentUser) {
    try { followed = await getFollowedNeighborhoods(currentUser.id); } catch(e) {}
  }
  bar.innerHTML = `<span class="hood-follow-bar-label">Neighborhoods</span>`
    + areas.map(a => `<button class="hood-follow-pill${followed.includes(a) ? ' following' : ''}" onclick="toggleHoodFromBar('${a.replace(/'/g,"\\'")}',this)">${followed.includes(a) ? '✓ ' : ''}${a}</button>`).join('');
}

async function toggleHoodFromBar(hood, btn) {
  if (!currentUser) { openAuth('signin', 'follow'); return; }
  const added = await toggleNeighborhoodFollow(currentUser.id, hood);
  btn.classList.toggle('following', added);
  btn.textContent = (added ? '✓ ' : '') + hood;
  showToast(added ? `Following ${hood}` : `Unfollowed ${hood}`);
}

async function toggleHood(hood, btn) { if (!currentUser) return;
  if(typeof haptic==='function')haptic('light'); const added = await toggleNeighborhoodFollow(currentUser.id, hood); btn.classList.toggle('on', added); showToast(added ? `Following ${hood}` : `Unfollowed ${hood}`); }

// ── SOCIAL NOTIFICATIONS ──────────────────────────────
async function openSocialNotifications() {
  if (!currentUser) { openAuth('signin'); return; }
  const container = document.getElementById('socialFeedContent');
  container.innerHTML = _socialFeedSkeletonHTML();

  const items = await fetchMyNotifications(80);

  // null = the read FAILED: offer a retry, and leave everything unread — the
  // user hasn't seen any of it.
  if (items === null) {
    container.innerHTML = `<div class="notif-header">
      <div class="notif-header-title">Activity</div>
      <button class="notif-back" onclick="loadSocialFeed()">Back</button>
    </div>` + _pfErrorHTML('your activity', 'openSocialNotifications()');
    return;
  }

  // Mark all read on view (next render of the bell will hide the badge),
  // and reset the iOS app-icon badge via a silent badge-only push.
  await markAllNotificationsRead();
  clearPushBadge();
  const dot = document.getElementById('socialNotifDot');
  if (dot) { dot.style.display = 'none'; dot.textContent = ''; }
  // Clear the Share bottom-nav count badge too (everything is now read).
  const navBadge = document.getElementById('bnSocialBadge');
  if (navBadge) { navBadge.style.display = 'none'; navBadge.textContent = ''; }

  if (!items.length) {
    container.innerHTML = `<div class="social-empty"><div class="social-empty-icon">🔔</div><div class="social-empty-title">No notifications yet</div><div class="social-empty-sub">When people like, comment on, or follow you, you'll see it here</div></div>`;
    return;
  }

  const labelFor = (n) => {
    if (n.type === 'push')    return esc((n.preview || '').slice(0, 120));
    if (n.type === 'follow')  return 'started following you';
    if (n.type === 'like')    return 'liked your post';
    if (n.type === 'comment') return n.preview ? `commented: "${esc((n.preview || '').slice(0,80))}"` : 'commented on your post';
    if (n.type === 'mention') return 'mentioned you';
    if (n.type === 'tagged')  return 'tagged you in a photo';
    return 'interacted with you';
  };
  const iconFor = (t) => t === 'like' ? (ICN.heartFill || '❤️')
                       : t === 'comment' ? (ICN.comment || '💬')
                       : t === 'follow' ? '👤'
                       : t === 'tagged' ? '📷'
                       : t === 'push' ? '🔔'
                       : '✨';
  const onClick = (n) => {
    // Push rows carry a destination url ("/" = home/discover for the daily
    // happy-hour blast). Take the user there instead of a dead tap.
    if (n.type === 'push') return `openPushNotification('${(n.url || '/').replace(/'/g, "\\'")}')`;
    if (n.type === 'follow' && n.actor_id) return `openPublicProfile('${n.actor_id}')`;
    // Like / comment / tagged / mention → open the actual POST (not a bare
    // comments popup). The post view shows the photo/caption with comments below.
    if (n.post_id && n.post_type) return `openPostFromNotification('${n.post_id}','${n.post_type}')`;
    return `void(0)`;
  };

  // Collapse back-to-back copies of the same push (the daily happy-hour blast
  // was seven identical rows) into the latest one with a ×N count.
  const collapsed = [];
  for (const n of items) {
    const last = collapsed[collapsed.length - 1];
    if (n.type === 'push' && last && last.type === 'push' && (last.title || '') === (n.title || '')) { last._dupes = (last._dupes || 1) + 1; continue; }
    collapsed.push(n);
  }
  container.innerHTML = `<div class="notif-header">
      <div class="notif-header-title">Activity</div>
      <button class="notif-back" onclick="loadSocialFeed()">Back</button>
    </div>` +
    collapsed.map(n => {
      const isPush = n.type === 'push';
      const actor = n.actor || {};
      // Push rows have no actor — lead with the push title as the bold name
      const name = isPush ? (n.title || 'Spotd') : (actor.display_name || 'Someone');
      const avatar = initialsAvatar(name, '', isPush ? '🔔' : actor.avatar_emoji, isPush ? null : actor.avatar_url);
      const time = fmtDate(n.created_at);
      const unread = !n.read_at;
      return `<div class="notif-row${unread ? ' notif-row--unread' : ''}" onclick="${onClick(n)}">
        <div class="notif-avatar">${avatar}</div>
        <div class="notif-body">
          <span class="notif-name">${esc(name)}${officialBadge(actor)}</span> ${labelFor(n)}
          <span class="notif-time">${time}${n._dupes ? ` · ×${n._dupes}` : ''}</span>
        </div>
        <span class="notif-icon">${iconFor(n.type)}</span>
      </div>`;
    }).join('');
}

async function checkSocialNotifications() {
  if (!currentUser) {
    // Signed out — clear any lingering badge on the Share tab.
    const nav = document.getElementById('bnSocialBadge');
    if (nav) { nav.style.display = 'none'; nav.textContent = ''; }
    return;
  }
  try {
    const count = await fetchUnreadNotificationCount();
    if (count === null) return; // read failed: keep the badge that's showing
    // (1) The bell badge inside the Share tab header.
    const dot = document.getElementById('socialNotifDot');
    if (dot) {
      if (count > 0) {
        dot.style.display = '';
        // Render a number badge if > 0; the original was a tiny dot.
        dot.textContent = count > 99 ? '99+' : String(count);
        dot.classList.add('notif-dot--count');
      } else {
        dot.style.display = 'none';
        dot.textContent = '';
        dot.classList.remove('notif-dot--count');
      }
    }
    // (2) The count badge on the Share bottom-nav tab — visible from any tab so
    //     users know to open Activity (mirrors the app-icon push badge).
    const nav = document.getElementById('bnSocialBadge');
    if (nav) {
      if (count > 0) { nav.textContent = count > 9 ? '9+' : String(count); nav.style.display = ''; }
      else { nav.style.display = 'none'; nav.textContent = ''; }
    }
  } catch(e) {}
}

// Tapping a "push" notification row → go to its destination. Every push row's
// url is currently "/" (the daily happy-hour blast), so the right destination
// is Discover; bottomNavFeed also closes the Share tab. (url kept for when
// targeted pushes start pointing at a specific venue/feed.)
function openPushNotification(url) {
  if (typeof haptic === 'function') haptic('light');
  bottomNavFeed(document.getElementById('bnFeed'));
  // The daily "Happy hour is starting" push links to /?happening=1 — land ON
  // the live happy hours, not the plain feed.
  if (/[?&]happening=1/.test(url || '') && !state.happeningNow) toggleHappeningNow();
}

// Open the actual POST a notification refers to (like / comment / tagged /
// mention). The notification's post_id IS the composed feed id (e.g.
// "photo-<uuid>") and post_type the feed type, so we can resolve it directly.
// Media posts open in the full-screen immersive viewer; text/check-in posts
// open in a focused post-detail sheet. Both show the post first — never a bare
// comments popup.
async function openPostFromNotification(postId, postType) {
  if (!currentUser) { openAuth('signin', 'social'); return; }
  if (typeof haptic === 'function') haptic('light');
  // Prefer the already-loaded feed item (carries hydrated like/save/comment
  // state); otherwise fetch it on demand so it works even if the post isn't in
  // the current city's feed (your own older post, a different city, etc.).
  const inFeed = (Array.isArray(_socialItems) ? _socialItems : []).find(i => i.id === postId);
  let item = inFeed || await fetchPostById(postId, postType);
  if (item === null) { showToast("Couldn't load this post — try again"); return; } // read failed; the post may well exist
  if (!item) { showToast('This post is no longer available'); return; }
  const hasMedia = (item.media_urls && item.media_urls.length) || item.photo_url
    || item.meta?.photo_url || item.meta?.video_url;
  if (hasMedia) {
    // Always seed the viewer with this exact post — a notification targets one
    // specific post, and it may be filtered out of the active feed tab (e.g.
    // someone liked YOUR post while you're on the "Following" tab), which would
    // otherwise show "Nothing to view".
    openImmersiveViewer(postId, [item]);
  } else {
    openPostDetailSheet(item);
  }
}

// Focused post view for non-media posts (text status / check-in). Shows the
// post card with its comments below — a real "post page", not a comments popup.
async function openPostDetailSheet(item) {
  const postId = item.id, postType = item.type;
  if (!window._socialPostMeta) window._socialPostMeta = {};
  window._socialPostMeta[postId] = item.meta || null;
  const overlay = document.createElement('div');
  overlay.className = 'overlay overlay--comments';
  overlay.onclick = e => { if (e.target === overlay) dismissOverlay(overlay); };
  overlay.innerHTML = `
    <div class="sheet sheet--comments" style="max-height:88vh">
      <div class="sheet-handle"></div>
      <div class="post-detail-card">${renderSocialItem(item, 'wide')}</div>
      <div class="cmts-head">
        <span class="cmts-title">Comments</span>
        <span class="cmts-count" id="ccount-${postId}"></span>
      </div>
      <div class="cmts-list" id="clist-sheet-${postId}">${_commentsSkeletonHTML()}</div>
      ${_commentsComposeHTML(postId, postType)}
    </div>`;
  presentOverlay(overlay);
  _loadCommentsInto(postId, postType);
}

// ── FIND PEOPLE ────────────────────────────────────────
async function openFindPeople() {
  if (!currentUser) { openAuth('signin'); return; }
  document.getElementById('findPeopleContent').innerHTML = `
    <label class="pp-search">
      <span class="pp-search-ic" aria-hidden="true">${icn('search', 16)}</span>
      <input class="pp-search-input" id="peopleSearch" type="search" placeholder="Search by name…"
        autocomplete="off" aria-label="Search people by name"
        oninput="debouncePeopleSearch(this.value)">
    </label>
    <div id="peopleResults">${_rowSkeletonHTML(5)}</div>`;
  openSubPage('findPeoplePage');
  setTimeout(() => document.getElementById('peopleSearch')?.focus(), 300);
  const following = await getFollowing(currentUser.id);
  state._following = new Set(following || []);
  await loadPeopleResults('');
}

async function loadPeopleResults(query) {
  const el = document.getElementById('peopleResults');
  if (!el) return;
  const followingSet = state._following || new Set();

  if (query.length >= 2) {
    el.innerHTML = _rowSkeletonHTML(4);
    const results = await searchProfiles(query);
    const filtered = results.filter(p => p.id !== currentUser.id);
    if (!filtered.length) { el.innerHTML = `<div class="pub-empty">No one found for "${esc(query)}"</div>`; return; }
    el.innerHTML = filtered.map(p => peopleRowHTML(p, followingSet)).join('');
  } else {
    // Show following list
    if (followingSet.size === 0) {
      el.innerHTML = `<div class="pub-empty" style="padding-top:32px">Search above to find friends</div>`;
      return;
    }
    el.innerHTML = `<div class="people-section-label">Following (${followingSet.size})</div>` + _rowSkeletonHTML(5);
    const ids = [...followingSet];
    const { data } = await db.from('profiles').select('id, display_name, avatar_emoji, avatar_url, bio').in('id', ids);
    el.innerHTML = `<div class="people-section-label">Following (${followingSet.size})</div>` +
      (data || []).map(p => peopleRowHTML(p, followingSet)).join('');
  }
}

function peopleRowHTML(p, followingSet) {
  const isF = followingSet.has(p.id);
  const name = p.display_name || 'Spotd User';
  return `<div class="people-row">
    <div class="people-avatar" onclick="closeSubPage('findPeoplePage');openPublicProfile('${p.id}')">${initialsAvatar(p.display_name || 'Spotd User', '', p.avatar_emoji, p.avatar_url)}</div>
    <div class="people-info" onclick="closeSubPage('findPeoplePage');openPublicProfile('${p.id}')">
      <div class="people-name">${esc(name)}</div>
      ${p.bio ? `<div class="people-bio">${esc(p.bio)}</div>` : ''}
    </div>
    <button class="people-follow-btn ${isF ? 'following' : ''}" data-follow-uid="${esc(p.id)}" onclick="toggleFollowFromSearch('${p.id}',this)">
      ${isF ? '✓ Following' : '+ Follow'}
    </button>
  </div>`;
}

let _peopleSearchTimer = null;
function debouncePeopleSearch(val) {
  clearTimeout(_peopleSearchTimer);
  _peopleSearchTimer = setTimeout(() => loadPeopleResults(val), 300);
}

function refreshFollowStats() {
  const f = state._following?.size ?? 0;
  const followingEl = document.getElementById('stat-following');
  if (followingEl) followingEl.textContent = f;
  // Also update pub-follow-btn in open public profiles
}

// Optimistic follow / unfollow (item 10), the same pattern as the feed's
// likes (item 7): every button for that person flips in the same tap, the
// write runs behind, a failure rolls back to the last confirmed state with
// a toast, and taps during a write record the latest intent (<= 3 writes).
// Used by the Share-tab people search + suggestions, Find People and the
// profile follower/following lists. Writes go through the existing
// followUser / unfollowUser (user_follows).
const _followWant = {}, _followBusy = {};
function _uidSel(id) { return String(id).replace(/["\\]/g, ''); }
function _setFollowUI(userId, on, btn) {
  const btns = new Set(document.querySelectorAll(`.people-follow-btn[data-follow-uid="${_uidSel(userId)}"]`));
  if (btn) btns.add(btn);
  btns.forEach(b => {
    b.classList.toggle('following', on);
    b.textContent = on ? '✓ Following' : '+ Follow';
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  // Follower counts shown next to this person move with the button:
  // data-fc-base is their count NOT including you.
  document.querySelectorAll(`[data-fc-uid="${_uidSel(userId)}"]`).forEach(el => {
    const n = (Number(el.dataset.fcBase) || 0) + (on ? 1 : 0);
    el.textContent = n === 1 ? '1 follower' : `${n} followers`;
  });
  if (state._following instanceof Set) {
    const was = state._following.has(userId);
    const el = document.getElementById('stat-following');
    if (el) el.textContent = state._following.size + (on && !was ? 1 : 0) - (!on && was ? 1 : 0);
  }
}
async function toggleFollowFromSearch(userId, btn) {
  if (!currentUser) { openAuth('signin', 'follow'); return; }
  if (!userId || userId === currentUser.id) return;
  if (typeof haptic === 'function') haptic('light');
  if (!(state._following instanceof Set)) state._following = new Set();
  const shown = btn ? btn.classList.contains('following') : state._following.has(userId);
  const cur = (userId in _followWant) ? _followWant[userId] : shown;
  const want = !cur;
  _followWant[userId] = want;
  _setFollowUI(userId, want, btn);
  track('people_follow_toggle', { follow: want, surface: (btn && btn.dataset.surface) || 'list' });
  if (_followBusy[userId]) return;
  _followBusy[userId] = true;
  let confirmed = cur;
  try {
    for (let writes = 0; _followWant[userId] !== confirmed && writes < 3; writes++) {
      const target = _followWant[userId];
      const ok = target ? await followUser(currentUser.id, userId) : await unfollowUser(currentUser.id, userId);
      if (!ok) {
        delete _followWant[userId];
        _setFollowUI(userId, confirmed, btn);
        showToast(target ? 'Could not follow — try again' : 'Could not unfollow — try again');
        return;
      }
      confirmed = target;
      if (target) {
        state._following.add(userId);
        try { checkAndAwardBadges(currentUser.id); } catch (e) {}
      } else state._following.delete(userId);
    }
    if ((userId in _followWant) && _followWant[userId] !== confirmed) _setFollowUI(userId, confirmed, btn);
  } finally {
    _followBusy[userId] = false;
    delete _followWant[userId];
    refreshFollowStats();
  }
}

// ── SHARE TAB: PEOPLE DISCOVERY (item 10) ─────────────
// A search bar at the top of the Share tab (above the sub-tabs and feed)
// plus "Suggested for you". Focusing the search opens a people panel in
// place of the feed: empty query = suggestions, typing = debounced search
// over display name + username. A horizontal "Suggested for you" row also
// sits at the top of the Following / Public feeds.
// Data: searchPeople / fetchPeopleSuggestions (data helper file), tri-state,
// so a failed read shows an error with Try again, never "No one found".
// Follows go through toggleFollowFromSearch (optimistic, above). Profile
// taps go through openPublicProfile, which runs the item 8 privacy check
// server-side before showing anything.
const SFP_DEBOUNCE_MS = 250;
const SFP_SUGGEST_TTL = 5 * 60 * 1000;
let _sfpTimer = null, _sfpSeq = 0, _sfpQuery = '';
let _sfpSugg = undefined, _sfpSuggAt = 0, _sfpSuggFor = null, _sfpSuggPromise = null;

function _sfpEls() {
  return {
    tab: document.getElementById('socialTab'),
    input: document.getElementById('sfPeopleInput'),
    panel: document.getElementById('sfPeoplePanel'),
    cancel: document.getElementById('sfPeopleCancel'),
  };
}
function _sfpFollowerText(p) {
  const n = Number(p.follower_count) || 0;
  const base = n - (state._following && state._following.has && state._following.has(p.id) ? 1 : 0);
  return `<span data-fc-uid="${esc(p.id)}" data-fc-base="${Math.max(0, base)}">${n === 1 ? '1 follower' : `${n} followers`}</span>`;
}
function _sfpMetaHTML(p, kind) {
  const parts = [];
  if (p.username) parts.push(`@${esc(p.username)}`);
  if (kind === 'suggest' && p.mutual_names && p.mutual_names.length) {
    const more = p.mutual_names.length - 1;
    parts.push(`Followed by ${esc(String(p.mutual_names[0]).split(' ')[0])}${more > 0 ? ` + ${more} more` : ''}`);
  }
  if (typeof p.follower_count === 'number' && (p.follower_count > 0 || kind === 'search')) parts.push(_sfpFollowerText(p));
  if (kind === 'suggest' && !parts.length && p.recent_checkins) parts.push(`${p.recent_checkins} check-in${p.recent_checkins === 1 ? '' : 's'} this month`);
  return parts.join(' · ');
}
function _sfpFollowBtn(p, surface) {
  const isF = !!(state._following && state._following.has && state._following.has(p.id));
  return `<button class="people-follow-btn ${isF ? 'following' : ''}" data-follow-uid="${esc(p.id)}" data-surface="${surface}" aria-pressed="${isF}" onclick="event.stopPropagation();toggleFollowFromSearch('${_jsq(p.id)}',this)">${isF ? '✓ Following' : '+ Follow'}</button>`;
}
function _sfpRowHTML(p, kind) {
  const name = p.display_name || 'Spotd User';
  const open = `openPublicProfile('${_jsq(p.id)}')`;
  const meta = _sfpMetaHTML(p, kind);
  return `<div class="people-row">
    <div class="people-avatar" onclick="${open}">${initialsAvatar(name, '', p.avatar_emoji, p.avatar_url)}</div>
    <div class="people-info" onclick="${open}">
      <div class="people-name">${esc(name)}</div>
      ${meta ? `<div class="people-bio">${meta}</div>` : ''}
    </div>
    ${_sfpFollowBtn(p, kind === 'search' ? 'share_search' : 'share_suggest_list')}
  </div>`;
}
function _sfpStateHTML(title, sub, retry) {
  return `<div class="sfp-state" role="status">
    <div class="sfp-state-title">${title}</div>
    ${sub ? `<div class="sfp-state-sub">${sub}</div>` : ''}
    ${retry ? `<button class="sfp-retry" onclick="${retry}">Try again</button>` : ''}
  </div>`;
}

// Suggestions, cached per signed-in user for 5 minutes.
function _sfpLoadSuggestions(force) {
  if (!currentUser) return Promise.resolve(null);
  const fresh = _sfpSuggFor === currentUser.id && _sfpSugg && (Date.now() - _sfpSuggAt) < SFP_SUGGEST_TTL;
  if (!force && fresh) return Promise.resolve(_sfpSugg);
  if (!force && _sfpSuggPromise) return _sfpSuggPromise;
  const uid = currentUser.id;
  const p = fetchPeopleSuggestions(uid, 12).then(res => {
    if (_sfpSuggPromise === p) _sfpSuggPromise = null;
    if (!currentUser || currentUser.id !== uid) return null;
    _sfpSuggFor = uid;
    _sfpSugg = res;   // null = the read failed
    _sfpSuggAt = res ? Date.now() : 0;
    // The suggestion read also returns who you follow, which keeps every
    // Follow button on these surfaces truthful.
    if (res && !Object.keys(_followWant).length) state._following = new Set(res.following);
    _sfpPaintFeedRow();
    return res;
  });
  _sfpSuggPromise = p;
  return p;
}

async function _sfpRenderSuggested() {
  const { panel } = _sfpEls();
  if (!panel) return;
  const seq = ++_sfpSeq;
  const label = `<div class="sfp-label">Suggested for you</div>`;
  if (!(_sfpSuggFor === (currentUser && currentUser.id) && _sfpSugg)) panel.innerHTML = label + _rowSkeletonHTML(5);
  const res = await _sfpLoadSuggestions(false);
  if (seq !== _sfpSeq || _sfpQuery) return;
  if (!res) {
    panel.innerHTML = label + _sfpStateHTML("Couldn't load suggestions", 'Check your connection and try again.', 'sfpRetrySuggestions()');
    return;
  }
  if (!res.items.length) {
    panel.innerHTML = label + _sfpStateHTML('No suggestions right now', "There's no one new to suggest yet. Search above to find someone by name.");
    return;
  }
  panel.innerHTML = label + res.items.map(p => _sfpRowHTML(p, 'suggest')).join('');
}
function sfpRetrySuggestions() {
  _sfpLoadSuggestions(true);
  _sfpRenderSuggested();
}

async function _sfpRunSearch(q) {
  const { panel } = _sfpEls();
  if (!panel || !currentUser) return;
  const seq = ++_sfpSeq;
  const [rows, following] = await Promise.all([
    searchPeople(q),
    state._following instanceof Set ? Promise.resolve(state._following) : getFollowing(currentUser.id).then(r => r && new Set(r)),
  ]);
  if (seq !== _sfpSeq) return;
  if (rows === null || !following) {
    panel.innerHTML = _sfpStateHTML("Couldn't search right now", 'Check your connection and try again.', 'sfpRetrySearch()');
    return;
  }
  state._following = following;
  const list = rows.filter(p => p.id !== currentUser.id);
  if (!list.length) {
    panel.innerHTML = _sfpStateHTML(`No one found for “${esc(q)}”`, 'Check the spelling or try another name.');
    return;
  }
  panel.innerHTML = `<div class="sfp-label">People</div>` + list.map(p => _sfpRowHTML(p, 'search')).join('');
}
function sfpRetrySearch() {
  const { panel } = _sfpEls();
  if (_sfpQuery && panel) { panel.innerHTML = _rowSkeletonHTML(4); _sfpRunSearch(_sfpQuery); }
}

function sfPeopleOpen() {
  if (!currentUser) { openAuth('signin', 'follow'); return; }
  const { tab, panel, cancel } = _sfpEls();
  if (!tab || !panel) return;
  if (!tab.classList.contains('social-tab--people')) {
    tab.classList.add('social-tab--people');
    panel.hidden = false;
    if (cancel) cancel.hidden = false;
    track('people_search_open', {});
  }
  if (!_sfpQuery) _sfpRenderSuggested();
}
function sfPeopleInput(value) {
  const { tab, panel } = _sfpEls();
  if (!panel) return;
  if (!tab.classList.contains('social-tab--people')) sfPeopleOpen();
  _sfpQuery = String(value || '').trim();
  clearTimeout(_sfpTimer);
  if (!_sfpQuery) { _sfpRenderSuggested(); return; }
  _sfpSeq++;   // a reply to an older query can no longer paint
  if (!panel.querySelector('.sfp-skel')) panel.innerHTML = `<div class="sfp-skel">${_rowSkeletonHTML(4)}</div>`;
  _sfpTimer = setTimeout(() => _sfpRunSearch(_sfpQuery), SFP_DEBOUNCE_MS);
}
function sfPeopleClose() {
  const { tab, input, panel, cancel } = _sfpEls();
  clearTimeout(_sfpTimer);
  _sfpSeq++;
  _sfpQuery = '';
  if (input) { input.value = ''; input.blur(); }
  if (tab) tab.classList.remove('social-tab--people');
  if (panel) { panel.hidden = true; panel.innerHTML = ''; }
  if (cancel) cancel.hidden = true;
  _sfpPaintFeedRow();   // pick up follows made in the panel
}

// The horizontal "Suggested for you" row at the top of the feed. It renders
// nothing until suggestions load, and nothing when there are none or the
// read failed: the people panel shows those states, the feed stays clean.
function _sfpFeedRowInnerHTML() {
  const res = currentUser && _sfpSuggFor === currentUser.id ? _sfpSugg : null;
  if (!res || !res.items.length) return '';
  const cards = res.items.map(p => {
    const name = p.display_name || 'Spotd User';
    const open = `openPublicProfile('${_jsq(p.id)}')`;
    return `<div class="sfp-card">
      <div class="sfp-card-av" onclick="${open}">${initialsAvatar(name, '', p.avatar_emoji, p.avatar_url)}</div>
      <div class="sfp-card-name" onclick="${open}">${esc(name)}</div>
      <div class="sfp-card-meta">${_sfpMetaHTML(p, 'suggest') || '&nbsp;'}</div>
      ${_sfpFollowBtn(p, 'share_suggest_row')}
    </div>`;
  }).join('');
  return `<div class="sfp-row-head"><span class="sfp-label sfp-label--row">Suggested for you</span><button class="sfp-row-see" onclick="sfPeopleOpen();document.getElementById('sfPeopleInput')?.focus()">See all</button></div>
    <div class="sfp-scroller">${cards}</div>`;
}
function _sfpFeedRowHTML() {
  if (!currentUser) return '';
  _sfpLoadSuggestions(false);
  return `<section class="sfp-row" id="sfpFeedRow" aria-label="Suggested for you">${_sfpFeedRowInnerHTML()}</section>`;
}
function _sfpPaintFeedRow() {
  const row = document.getElementById('sfpFeedRow');
  if (!row) return;
  const x = row.querySelector('.sfp-scroller')?.scrollLeft || 0;
  row.innerHTML = _sfpFeedRowInnerHTML();
  const sc = row.querySelector('.sfp-scroller');
  if (sc && x) sc.scrollLeft = x;
}



// ── PROMO CODE COPY ───────────────────────────────────
function copyPromo(code, el) {
  if (typeof haptic === 'function') haptic('medium');
  navigator.clipboard.writeText(code).then(function() {
    var copyEl = el.querySelector('.modal-promo-copy');
    if (copyEl) { copyEl.innerHTML = '✓ Copied!'; setTimeout(function() { copyEl.innerHTML = icn('copy',14) + ' Copy'; }, 2000); }
    if (typeof showToast === 'function') showToast('Promo code copied!');
  }).catch(function() {
    if (typeof showToast === 'function') showToast('Tap and hold to copy: ' + code);
  });
}

// ── SHARE ──────────────────────────────────────────────
function shareItem(id, type) {
  if(typeof haptic==='function')haptic('light');
  const items = type === 'venue' ? state.venues : state.events;
  const v = items.find(x => String(x.id) === String(id)); if (!v) return;
  track(type === 'event' ? 'share_event' : 'share_venue', { item_id: id });
  const appUrl = 'https://apps.apple.com/us/app/spotd/id6760452388';
  // Venue shares link the VENUE, not the App Store: the /?spot= deep
  // link (built for the SEO venue pages, fixed 2026-10-07) opens this
  // venue's sheet directly in the web app, guest-friendly, in the
  // venue's own city. Sharing the generic App Store URL threw away
  // the venue context — the recipient got a store listing, not the
  // happy hour they were sent (Sofia 2026-10-29). Events have no
  // deep link, so they keep the App Store URL.
  const venueUrl = `https://www.spotd.biz/?spot=${v.id}&city=${encodeURIComponent(v.city_slug || state.city?.slug || 'san-diego')}`;
  const shareUrl = type === 'venue' ? venueUrl : appUrl;
  const msg = type === 'venue'
    ? `Happy Hour at ${v.name}\n${v.neighborhood} — ${v.address}\n${v.hours}\n${(v.deals||[]).slice(0,2).join(' · ')}\n\nSee it on Spotd: ${venueUrl}`
    : `${v.event_type} at ${v.venue_name || v.name}\n${v.neighborhood} — ${v.address}\n${v.hours}\n\nDownload Spotd: ${appUrl}`;
  if (navigator.share) { navigator.share({ title: v.name, text: msg, url: shareUrl }).catch(() => {}); }
  else { window.open(`sms:?body=${encodeURIComponent(msg)}`, '_blank'); }
}

// ── VIEW TOGGLE ────────────────────────────────────────
function toggleView() {
  if(typeof haptic==='function')haptic('light');
  const isMap = state.view === 'map'; state.view = isMap ? 'list' : 'map';
  track('view_toggled', { view: state.view });
  // Restart the toggle's pop while layout is still clean (a forced reflow
  // AFTER the view swap below would lay out the whole new page synchronously).
  const vt = document.getElementById('viewToggle');
  vt.classList.remove('vt-pop'); void vt.offsetWidth; vt.classList.add('vt-pop');
  _mapPrewarmEnd();
  document.getElementById('listView').classList.toggle('active', state.view === 'list');
  document.getElementById('mapView').classList.toggle('active',  state.view === 'map');
  const vi = document.getElementById('viewIcon');
  if (vi) vi.textContent = state.view === 'map' ? 'List' : 'Map';
  vt.classList.toggle('map-active', state.view === 'map');
  _ccSync();
  if (state.view === 'map') {
    if (!state.map || !state._mapReady) initMap();
    // The map view slides in on transform (CSS, #mapView animation). Only
    // what the first frame needs runs now — the container's new size — and
    // every heavy step waits for the slide to finish, so it never lands
    // mid-transition (it used to: a 270–400ms marker + sidebar rebuild on
    // EVERY switch, 100ms in — the "glitchy, laggy" freeze).
    if (state.map) state.map.invalidateSize({ animate: false });
    // The sheet was already measured and placed by the idle prewarm: re-check
    // after the slide instead of forcing another layout in the first frame.
    // A5: re-measure now only if the sheet's box (which runs to the screen's
    // bottom) differs from what the prewarm measured — layout is already
    // clean after invalidateSize, so this read is cheap.
    if (!_ms.H || _msGeomChanged()) _msLayout();
    clearTimeout(state._mapOpenTimer);
    state._mapOpenTimer = setTimeout(() => {
      if (state.view !== 'map' || !state.map) return;
      state.map.invalidateSize({ animate: false });
      _msLayout();
      // Rebuild pins only when the filtered list changed while the list was
      // showing (or they were never built / are 5+ min stale).
      if (state._markersDirty !== false || !state._markersBuiltAt) updateMapMarkers();
      else _msSchedule();
      // The legacy sidebar is hidden on every layout now (the bottom sheet
      // replaced it) — only build it if something ever shows it again.
      if (document.getElementById('mapSidebar')?.offsetParent) buildMapSidebar();
      _msStartTick();
      track('map_opened', { surface: 'toggle' });
    }, MAP_SLIDE_MS + 20);
  } else {
    clearTimeout(state._mapOpenTimer);
  }
}
// Duration of the #mapView slide-in (= --motion-slow).
const MAP_SLIDE_MS = 320;
// The filtered list changed while the map was hidden: rebuild the pins in
// idle time, so even the first switch to the map has nothing heavy to do.
function _mapMarkersStale() {
  state._markersDirty = true;
  if (!state.map || isTwoPane() || state.view === 'map') return;
  clearTimeout(state._mapPrewarmTimer);
  state._mapPrewarmTimer = setTimeout(() => {
    const go = () => {
      if (state.view === 'map' || !state.map || !state._markersDirty) return;
      // Give the hidden map its real size, laid out but invisible, so the
      // first-size work (cluster icons, tiles, the sheet's cards and snap
      // measurements) also happens now and not on the first switch.
      const mv = document.getElementById('mapView');
      if (mv) {
        // Lay it out where it will appear (the list's current top), so the
        // A5 sheet box — which runs to the screen's bottom — measures true.
        const lv = document.getElementById('listView');
        mv.style.top = Math.round(lv ? lv.getBoundingClientRect().top : 0) + 'px';
        mv.classList.add('map-view--prewarm');
      }
      try {
        state.map.invalidateSize({ animate: false });
        updateMapMarkers();
        _msLayout();
        _msRender();
      } catch (e) { /* retry on open */ }
      clearTimeout(state._mapPrewarmEndTimer);
      state._mapPrewarmEndTimer = setTimeout(_mapPrewarmEnd, 2500);   // tiles arrive meanwhile
    };
    if ('requestIdleCallback' in window) requestIdleCallback(go, { timeout: 4000 });
    else go();
  }, 1500);
}
function _mapPrewarmEnd() {
  clearTimeout(state._mapPrewarmEndTimer);
  const mv = document.getElementById('mapView');
  if (mv) { mv.classList.remove('map-view--prewarm'); mv.style.top = ''; }
}
// List | Map segmented control (top-right of the search row) — one control
// that shows state, instead of a third look-alike pill in the actions row.
function setView(v) {
  if (state.view === v) return;
  toggleView();
}
function goToMap(id) {
  closeOverlay('modalOverlay');
  // In the desktop two-pane layout the map is already on screen, so don't
  // toggle (the toggle is a no-op there anyway) — just fly to the venue.
  if (!isTwoPane() && state.view !== 'map') toggleView();
  setTimeout(() => flyTo(id), isTwoPane() ? 120 : 350);
}

// ── DESKTOP TWO-PANE (list + persistent map) ───────────
// At ≥1200px the discover screen shows the feed (left) and the map (right)
// side by side instead of toggling between them. These helpers init/populate
// the map when it becomes the always-on right pane and keep it sized.
const _twoPaneMQ = window.matchMedia('(min-width:1200px)');
function isTwoPane() { return _twoPaneMQ.matches; }

function syncTwoPaneMap() {
  if (!isTwoPane() || !state.city) return;
  if (!state.map || !state._mapReady) initMap();
  if (!state.map) return;
  // The map container just became visible / changed size — Leaflet needs an
  // invalidateSize before it will render tiles correctly.
  requestAnimationFrame(() => {
    if (!state.map) return;
    state.map.invalidateSize();
    updateMapMarkers();
    setTimeout(() => state.map && state.map.invalidateSize(), 250);
  });
}

// Populate the map the moment the viewport crosses into two-pane width.
// Re-render the feed (uniform vs tiered cards) and populate the map whenever
// the viewport crosses the two-pane breakpoint.
function _onTwoPaneChange(e) {
  if (state.city) renderCards();
  if (e.matches) syncTwoPaneMap();
}
(_twoPaneMQ.addEventListener
  ? _twoPaneMQ.addEventListener('change', _onTwoPaneChange)
  : _twoPaneMQ.addListener(_onTwoPaneChange));

// Keep the map sized as the window resizes in two-pane mode.
let _twoPaneRsz = null;
window.addEventListener('resize', () => {
  if (_twoPaneRsz) clearTimeout(_twoPaneRsz);
  _twoPaneRsz = setTimeout(() => {
    if (isTwoPane() && state.map) state.map.invalidateSize();
    if (_msVisible()) { _msLayout(); _msSchedule(); }
  }, 200);
  // Keep the bottom-nav highlight capsule aligned to the active tab when the
  // bar reflows (rotation, viewport change). Snap, don't animate.
  _moveNavPill(document.querySelector('#bottomNav .bottom-nav-btn.active'), false);
});

// ── MAP ────────────────────────────────────────────────
function initMap() {
  if (state.map) { state.map.remove(); state.map = null; }
  state._markerLayer = null;
  state._meMarker = null;
  state._mapReady = false;
  const cityCenter = getCityCenter(state.city?.slug);
  try {
    const mapEl = document.getElementById('map');
    if (!mapEl) return;
    // Reset the container in case Leaflet left stale state
    mapEl.innerHTML = '';
    mapEl.style.height = '';
    const map = L.map('map', {
      center: cityCenter,
      zoom: 12,
      zoomControl: false, // touch map: pinch to zoom; the +/- buttons are desktop furniture
      keyboard: false, // Leaflet's default keyboard nav grabs Home/End/PageUp
      // and pans/zooms the map instead of scrolling the feed once the map
      // container takes focus. Touch-first app: keyboard map control is
      // near-useless here and the trap broke feed scrolling (2026-10-03).
      preferCanvas: true,
      zoomSnap: 0.5,
      zoomDelta: 0.5,
      wheelPxPerZoomLevel: 120,
      inertia: true,
      inertiaDeceleration: 3400,
      inertiaMaxSpeed: 1500,
      easeLinearity: 0.2,
      fadeAnimation: true,
      zoomAnimation: true,
      markerZoomAnimation: true,
    });
    // Keyless OpenStreetMap tiles. CARTO's free raster basemaps started
    // watermarking every tile "API KEY REQUIRED" (Sep 2026) — the map looked
    // broken to every user. OSM standard tiles need no key at our traffic;
    // attribution is required.
    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
      updateWhenZooming: false,
      updateWhenIdle: true,
      keepBuffer: 4,
    }).addTo(map);
    // Find out the NEXT time a tile provider changes its terms — one event per
    // session, not per tile.
    tiles.on('tileerror', () => {
      if (window._mapTileErrorTracked) return;
      window._mapTileErrorTracked = true;
      track('map_tile_error', { provider: 'osm' });
    });
    state.map = map;
    state._mapReady = true;
    map.on('zoomend', _mapZoomClass);
    map.on('moveend', _msSchedule);
    map.on('zoomend moveend popupopen popupclose', _mapDeclutterSoon);
    // An open popup owns the space: the docked controls fade until it closes.
    map.on('popupopen popupclose', e => {
      const open = e.type === 'popupopen';
      document.getElementById('mapView')?.classList.toggle('map-view--popup', open);
      _msTuckForPopup(open, e.popup);
    });
    _mapZoomClass();
  } catch(e) {
    console.warn('initMap failed, will retry on map open:', e);
    state.map = null;
    state._mapReady = false;
  }
}
// "Locate me" FAB on the map (replaces Leaflet's +/- zoom buttons). Same
// native-first geolocation path as the Nearest sort.
function mapLocateMe(btn, onFail) {
  if (typeof haptic === 'function') haptic('light');
  if (btn) btn.classList.add('locating');
  _getCurrentPosition(pos => {
    state.userLat = pos.coords.latitude;
    state.userLng = pos.coords.longitude;
    localStorage.setItem('spotd-location-granted', 'yes');
    try { localStorage.setItem('spotd-user-location', JSON.stringify({ lat: state.userLat, lng: state.userLng, at: Date.now() })); } catch (e) {}
    if (btn) btn.classList.remove('locating');
    if (state.map) {
      state.map.flyTo([state.userLat, state.userLng], Math.max(state.map.getZoom(), 14), { duration: .6 });
      if (!state._meMarker) {
        state._meMarker = L.circleMarker([state.userLat, state.userLng], { radius: 7, color: '#fff', weight: 2, fillColor: '#FF6B4A', fillOpacity: 1 }).addTo(state.map);
      } else state._meMarker.setLatLng([state.userLat, state.userLng]);
    }
    track('map_locate_me', { ok: true });
  }, () => {
    if (btn) btn.classList.remove('locating');
    showToast('Couldn\'t get your location');
    track('map_locate_me', { ok: false });
    if (typeof onFail === 'function') onFail();
  }, { timeout: 8000 });
}
function getCityCenter(slug) {
  const centers = {
    'san-diego':     [32.82, -117.18],
    'los-angeles':   [34.05, -118.24],
    'new-york':      [40.71,  -74.01],
    'chicago':       [41.88,  -87.63],
    'austin':        [30.27,  -97.74],
    'miami':         [25.77,  -80.19],
    'orange-county': [33.71, -117.83],
  };
  return centers[slug] || [39.5, -98.35];
}
function updateMapMarkers() {
  if (state._markerLayer) { state._markerLayer.clearLayers(); }
  else {
    state._markerLayer = L.markerClusterGroup({
      // Tighter clusters once you're down at street level so the deal flags
      // show; city zoom keeps the count bubbles.
      maxClusterRadius: z => (z >= MAP_STREET_ZOOM ? 34 : 48),
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
      zoomToBoundsOnClick: true,
      disableClusteringAtZoom: 17,
      animate: true,
      animateAddingMarkers: false,
      chunkedLoading: true,
      chunkInterval: 100,
      chunkDelay: 10,
      iconCreateFunction: _mapClusterIcon,
    }).addTo(state.map);
    state._markerLayer.on('animationend spiderfied unspiderfied', _mapDeclutterSoon);
  }
  state.markers = {};
  const markers = [];
  state.filtered.forEach(v => {
    if (!v.lat || !v.lng) return;
    const st = v.event_type ? null : cardStatus(v);
    const kind = st && (st.kind === 'live' || st.kind === 'soon') ? st.kind : '';
    const icon = L.divIcon({ className: 'map-flag-icon', html: _mapFlagHTML(v, st), iconSize: [12, 12], iconAnchor: [6, 6], popupAnchor: [0, -18] });
    const marker = L.marker([v.lat, v.lng], { icon, zIndexOffset: kind === 'live' ? 1000 : kind === 'soon' ? 500 : 0 });
    marker._live = kind === 'live';
    // Popup HTML is built when a pin is opened, not for all ~700 pins up front.
    marker.bindPopup(() => popupHTML(v), { maxWidth: 280, minWidth: 240, className: 'mp-popup', autoPan: true });
    _mpPadPopup(marker.getPopup());
    marker.on('click', () => { hlMapCard(v.id); _msHighlight(v.id); });
    markers.push(marker);
    marker._venueId = v.id;
    state.markers[v.id] = marker;
  });
  state._markerLayer.addLayers(markers);
  _mapDeclutterSoon(); setTimeout(_mapDeclutterSoon, 400);
  state._markersBuiltAt = Date.now();
  state._markersDirty = false;
  _msSchedule();
  // Overlay check-in users on map
  loadMapCheckIns();
}

// ── PEOPLE ON THE MAP (item 11) ───────────────────────
// Your people's recent check-ins, as avatar markers above the venue pin.
// Window: check-ins from the last MAP_PEOPLE_HOURS hours (one marker per
// person, at their newest check-in). Scope: people you follow, plus you.
// Privacy (hard rules): a private profile (is_public = false) is never shown
// to anyone but its owner, which is the Item 8 rule; guests see no people.
// Live location is NOT shown: there is no opt-in for it yet (see CLAUDE.md).
const MAP_PEOPLE_HOURS = 4;
let _mapPeopleSeq = 0;
function _agoShort(iso) {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (!isFinite(m) || m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60), r = m % 60;
  return `${h}h${r ? ` ${r}m` : ''} ago`;
}
// Pure: which check-in rows (newest first) this viewer may see on the map.
function mapPeopleVisible(rows, viewerId, following) {
  if (!viewerId || !Array.isArray(rows)) return [];
  const seen = new Set(), out = [];
  for (const r of rows) {
    if (!r || !r.user_id || seen.has(r.user_id)) continue;
    const me = r.user_id === viewerId;
    if (!me && !(following && following.has(r.user_id))) continue;   // scope: people you follow
    if (!me && (!r.profiles || r.profiles.is_public === false)) continue;   // private = owner-only; no profile = no marker
    seen.add(r.user_id);
    out.push(r);
  }
  return out;
}
function _mapPeopleClear() {
  if (state._checkinMarkerLayer && state.map) state.map.removeLayer(state._checkinMarkerLayer);
  state._checkinMarkerLayer = null;
}
function _mapPersonName(r) {
  return r.user_id === (currentUser && currentUser.id) ? 'You' : ((r.profiles && r.profiles.display_name) || 'Someone');
}
function _mapPersonPopupHTML(venue, ppl) {
  const rows = ppl.map(r => {
    const me = r.user_id === (currentUser && currentUser.id);
    const p = r.profiles || {};
    const open = me ? `openProfile()` : `openPublicProfile('${_jsq(r.user_id)}')`;
    return `<button class="mpp-row" onclick="${open}">
      <span class="mpp-row-av">${initialsAvatar(p.display_name || '?', '', p.avatar_emoji, p.avatar_url)}</span>
      <span class="mpp-row-txt"><b>${esc(_mapPersonName(r))}</b> at ${esc(venue.name)} · <span class="mpp-ago">${_agoShort(r.created_at)}</span></span>
    </button>`;
  }).join('');
  return `<div class="mpp-pop">${rows}
    <button class="mpp-venue" onclick="openModal('${_jsq(String(venue.id))}','venue')">View ${esc(venue.name)}</button>
  </div>`;
}
function _mapPersonMarker(venue, ppl) {
  const shown = ppl.slice(0, 3);
  const extra = ppl.length - shown.length;
  const avs = shown.map(r => {
    const p = r.profiles || {};
    return `<span class="mpp-av">${initialsAvatar(p.display_name || '?', '', p.avatar_emoji, p.avatar_url)}</span>`;
  }).join('') + (extra > 0 ? `<span class="mpp-av mpp-more">+${extra}</span>` : '');
  const n = shown.length + (extra > 0 ? 1 : 0);
  const w = 48 + (n - 1) * 30;   // 3px pad + 42px first avatar, +30px per overlapping one
  const label = `${ppl.map(_mapPersonName).join(', ')} at ${venue.name}`;
  const icon = L.divIcon({
    className: 'mpp-icon',
    html: `<div class="mpp" role="button" aria-label="${esc(label)}">${avs}<span class="mpp-tail" aria-hidden="true"></span></div>`,
    iconSize: [w, 48],
    iconAnchor: [w / 2, 58],   // sits just above the venue pin
    popupAnchor: [0, -56],
  });
  const marker = L.marker([venue.lat, venue.lng], { icon, zIndexOffset: 2000, keyboard: true, title: label });
  marker.bindPopup(() => _mapPersonPopupHTML(venue, ppl), { maxWidth: 280, minWidth: 220, className: 'mp-popup mpp-popup', autoPan: true });
  marker._people = ppl.map(r => r.user_id);
  return marker;
}
async function loadMapCheckIns() {
  if (!state.city || !state.map) return;
  const seq = ++_mapPeopleSeq;
  if (!currentUser) { _mapPeopleClear(); return; }
  const since = new Date(Date.now() - MAP_PEOPLE_HOURS * 3600000).toISOString();
  const [rows, following] = await Promise.all([
    fetchMapCheckIns(state.city.slug, since),
    state._following instanceof Set ? Promise.resolve(state._following)
      : getFollowing(currentUser.id).then(r => (r ? new Set(r) : null)),
  ]);
  if (seq !== _mapPeopleSeq || !state.map || !currentUser) return;
  if (rows === null) return;   // failed read: leave the map as it was
  if (following && !(state._following instanceof Set)) state._following = following;
  const people = mapPeopleVisible(rows, currentUser.id, following);
  _mapPeopleClear();
  if (!people.length) return;
  const byVenue = {};
  people.forEach(r => { (byVenue[r.venue_id] = byVenue[r.venue_id] || []).push(r); });
  const layer = L.layerGroup();
  Object.keys(byVenue).forEach(vid => {
    const venue = (state.venues || []).find(v => String(v.id) === String(vid));
    if (!venue || !venue.lat || !venue.lng) return;
    layer.addLayer(_mapPersonMarker(venue, byVenue[vid]));
  });
  layer.addTo(state.map);
  state._checkinMarkerLayer = layer;
  track('map_people_shown', { people: people.length, venues: Object.keys(byVenue).length });
}

// Map popup (Phase 7b, Liquid Glass): name, then "neighborhood · today's
// hours", the happy-hour window as one status line, the lead deal, and three
// actions (Details primary; Directions / Share secondary).
function _mpWindow(v, st) {
  if (st && st.kind === 'live') return { cls: 'live', text: `Happy hour · until ${_fmtHHClock(st.end % 1440)}` };
  if (st && st.kind === 'soon') return { cls: 'soon', text: `Happy hour · from ${_fmtHHClock(st.start % 1440)}` };
  const line = (v.deals || []).find(d => /happy\s*hour|\bhh\b/i.test(d) && /\d/.test(d));
  return line ? { cls: 'plain', text: line } : null;
}
function popupHTML(v) {
  const isEvent = !!v.event_type;
  const kind = isEvent ? 'event' : 'venue';
  const st = isEvent ? null : (typeof cardStatus === 'function' ? cardStatus(v) : null);
  const win = isEvent ? null : _mpWindow(v, st);
  let deal = isEvent ? '' : (typeof cardDealText === 'function' ? cardDealText(v) : '');
  if (!deal && !isEvent) deal = (v.deals || []).find(d => !win || d !== win.text) || '';
  if (/^happy hour$/i.test(deal) && win) deal = '';
  const meta = [v.neighborhood, getTodayHours(v)].filter(Boolean).map(esc).join(' · ');
  return `<div class="mp">
    <div class="mp-name">${esc(v.name)}${proBadgeHTML(v)}</div>
    ${meta ? `<div class="mp-meta">${meta}</div>` : ''}
    ${win ? `<div class="mp-window mp-window--${win.cls}">${win.cls === 'live' ? '<span class="mp-live-dot" aria-hidden="true"></span>' : ''}<span>${esc(win.text)}</span></div>` : ''}
    ${deal ? `<div class="mp-deal">${esc(deal)}</div>` : ''}
    <div class="mp-actions">
      <button type="button" class="mp-btn mp-btn--primary" onclick="openModal('${v.id}','${kind}')">Details</button>
      <button type="button" class="mp-btn" data-lat="${v.lat}" data-lng="${v.lng}" data-name="${esc(v.name)}" onclick="getDirections(+this.dataset.lat, +this.dataset.lng, this.dataset.name${kind === 'venue' ? `, '${v.id}'` : ''})">Directions</button>
      <button type="button" class="mp-btn" onclick="shareItem('${v.id}','${kind}')">Share</button>
    </div>
  </div>`;
}
function getDirections(lat, lng, name, venueId) {
  if(typeof haptic==='function')haptic('light');
  // Counted per venue for the owner's analytics (Spotd Pro and Managed).
  try { if (venueId && window.spotdImpDirections) window.spotdImpDirections(venueId); } catch (e) {}
  track('directions_clicked', { has_coords: !!(lat && lng) });
  // Open external maps for turn-by-turn — works from ANYWHERE (no in-app view
  // change, so opening Directions from a non-Discover modal can't leave you
  // stranded in the Discover map view). Falls back to the venue name when a
  // venue has no coords.
  const hasCoords = lat != null && lng != null;
  const dest = hasCoords ? `${lat},${lng}` : encodeURIComponent(name || '');
  if (!dest) return;
  // iOS: Apple Maps opens natively — no Google web view, no "start your route
  // on the app" interstitial, and the venue NAME shows instead of raw coords.
  // Web/Android: Google Maps directions URL.
  const url = _isIOSDevice()
    ? (hasCoords
        ? `https://maps.apple.com/?daddr=${dest}&q=${encodeURIComponent(name || '')}`
        : `https://maps.apple.com/?q=${encodeURIComponent(name || '')}`)
    : `https://www.google.com/maps/dir/?api=1&destination=${dest}`;
  window.open(url, '_blank');
}
function flyTo(id) {
  const all = [...state.venues, ...state.events];
  const v   = all.find(x => String(x.id) === String(id));
  if (!v || !v.lat || !state.map) return;
  const marker = state.markers[id];
  if (marker && state._markerLayer && state._markerLayer.zoomToShowLayer) {
    state._markerLayer.zoomToShowLayer(marker, () => {
      setTimeout(() => marker.openPopup(), 300);
    });
  } else {
    state.map.flyTo([v.lat, v.lng], 17, { animate: true, duration: 1.1, easeLinearity: 0.15 });
    if (marker) setTimeout(() => marker.openPopup(), 900);
  }
  hlMapCard(id);
}
function hlMapCard(id) {
  document.querySelectorAll('.map-card').forEach(c => c.classList.toggle('highlighted', c.dataset.id == id));
  const c = document.querySelector(`.map-card[data-id="${id}"]`);
  if (c) c.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
// ══════════════════════════════════════════════════════════
// MAP — Phase 7 (2026-12-08): deal-flag pins, live cluster badges, a
// viewport-synced bottom-sheet list with an "N on now" header, Beer / Wine /
// Cocktails / Food chips (the existing type filter), and a recenter control.
// ══════════════════════════════════════════════════════════
const MAP_STREET_ZOOM = 15;
const MS_MAX_CARDS = 40;
const MAP_CATEGORIES = {
  beer:      { label: 'Beer',      re: /\b(beers?|drafts?|draughts?|pints?|ipas?|lagers?|pilsners?|brews?|brewery|on tap|taps?|domestics?|pitchers?|buckets?|cans?|tall boys?)\b/i },
  wine:      { label: 'Wine',      re: /\b(wines?|vino|prosecco|champagne|sangria|ros[eé]|cava|bubbles|by the glass|mimosas?)\b/i },
  cocktails: { label: 'Cocktails', re: /\b(cocktails?|margs?|margaritas?|martinis?|mules?|spritz(es)?|mojitos?|old fashioneds?|negronis?|wells?|well drinks?|mixed drinks?|mezcal|tequila|whiske?y|bourbon|vodka|gin|rum|shots?|palomas?|daiquiris?|mai tais?)\b/i },
  food:      { label: 'Food',      re: /\b(food|apps?|appetizers?|bites?|small plates?|tacos?|wings?|oysters?|burgers?|sliders?|pizzas?|fries|nachos|sushi|rolls?|plates?|flatbreads?|bar menu|snacks?|tapas|dumplings?|pretzels?|quesadillas?|ceviche|poke|sandwich(es)?|dips?|chips|street corn|empanadas?|bao|meatballs?)\b/i },
};

// Pin: a dot (city zoom) that grows a flag with the lead deal at street zoom.
function _mapFlagHTML(v, st) {
  const kind = st && (st.kind === 'live' || st.kind === 'soon') ? st.kind : 'none';
  const deal = v.event_type ? '' : (typeof cardDealText === 'function' ? cardDealText(v) : '');
  const label = _mapFlagLabel(deal || '');
  const flag = label
    ? `<span class="map-flag map-flag--${kind}">${kind === 'live' ? '<span class="map-flag-live" aria-hidden="true"></span>' : ''}<span class="map-flag-deal">${esc(label)}</span></span>`
    : '';
  return `<span class="map-pin map-pin--${kind}${v.event_type ? ' map-pin--event' : ''}" aria-label="${esc(v.name)}">${flag}<span class="map-dot"></span></span>`;
}
// Flag text is cut at a word boundary (never mid-word) and gets an ellipsis.
const MAP_FLAG_MAX = 18;
function _mapFlagLabel(text) {
  const t = String(text || '').trim();
  if (t.length <= MAP_FLAG_MAX) return t;
  let cut = t.slice(0, MAP_FLAG_MAX + 1);
  const sp = cut.lastIndexOf(' ');
  // Last whole word that fits; a single over-long first word is the only hard cut.
  cut = (sp > 0 ? cut.slice(0, sp) : t.slice(0, MAP_FLAG_MAX)).replace(/[\s,;:·\-–—&+/]+$/, '');
  return cut + '…';
}
// Label collision handling: flags are placed in priority order (live, then
// starting later today, then nearest the map centre). A flag that would
// overlap one already placed, or the open popup, is hidden; its pin dot stays.
let _mapDeclutterRaf = 0;
function _mapDeclutterSoon() {
  // After the cluster layer's own moveend/zoomend has added its icons.
  clearTimeout(_mapDeclutterRaf);
  _mapDeclutterRaf = setTimeout(() => requestAnimationFrame(_mapDeclutter), 60);
}
function _mapDeclutter() {
  const el = document.getElementById('map');
  if (!el || !state.map) return;
  const flags = [...el.querySelectorAll('.map-flag')];
  flags.forEach(f => f.classList.remove('map-flag--hidden'));
  if (!el.classList.contains('map--street') || !flags.length) return;
  const pad = (r, p) => ({ l: r.left - p, t: r.top - p, r: r.right + p, b: r.bottom + p });
  const hit = (a, b) => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
  const placed = [];
  const pop = el.querySelector('.leaflet-popup');
  if (pop) placed.push(pad(pop.getBoundingClientRect(), 6));
  // Fixed obstacles: the chips, the docked controls, the sheet and cluster
  // bubbles (a flag never hides a count).
  const shown = n => n && n.getBoundingClientRect().width && getComputedStyle(n).opacity !== '0';
  const mv = document.getElementById('mapView');
  [...(mv ? mv.querySelectorAll('.map-cat, .map-recenter, #mapSheet .ms-panel') : []),
   document.getElementById('ccBubble'),
   ...el.querySelectorAll('.map-cluster')].forEach(n => { if (shown(n)) placed.push(pad(n.getBoundingClientRect(), 4)); });
  const mr = el.getBoundingClientRect();
  const cx = mr.left + mr.width / 2, cy = mr.top + mr.height / 2;
  const items = flags.map(f => {
    const r = f.getBoundingClientRect();
    const k = f.classList.contains('map-flag--live') ? 0 : f.classList.contains('map-flag--soon') ? 1 : 2;
    return { f, r, k, d: Math.hypot(r.left + r.width / 2 - cx, r.top + r.height / 2 - cy) };
  }).filter(x => x.r.width && x.r.bottom > mr.top && x.r.top < mr.bottom);
  items.sort((a, b) => a.k - b.k || a.d - b.d);
  for (const it of items) {
    const box = pad(it.r, 2);
    const offEdge = it.r.left < mr.left + 2 || it.r.right > mr.right - 2 || it.r.top < mr.top + 2;
    if (offEdge || placed.some(p => hit(p, box))) it.f.classList.add('map-flag--hidden');
    else placed.push(box);
  }
}
// The open popup auto-pans clear of the chips row (top) and the sheet / its
// docked controls (bottom). Read at pan time, so it tracks the sheet's snap.
function _mpPadPopup(popup) {
  if (!popup || popup._mpPadded) return;
  popup._mpPadded = true;
  const mv = () => document.getElementById('mapView');
  Object.defineProperty(popup.options, 'autoPanPaddingTopLeft', {
    configurable: true,
    get() {
      const cats = mv()?.querySelector('.map-cats');
      const mr = document.getElementById('map')?.getBoundingClientRect();
      const top = cats && mr ? Math.max(16, Math.round(cats.getBoundingClientRect().bottom - mr.top + 12)) : 16;
      return L.point(16, top);
    },
  });
  Object.defineProperty(popup.options, 'autoPanPaddingBottomRight', {
    configurable: true,
    get() {
      if (isTwoPane()) return L.point(16, 16);
      const mr = document.getElementById('map')?.getBoundingClientRect();
      const covered = mr ? Math.max(12, mr.bottom - _msSheetTop()) : 12;
      return L.point(16, Math.round(covered + 12));   // controls fade while a popup is open
    },
  });
}
// Cluster: total count, plus a green badge with how many are on now.
function _mapClusterIcon(cluster) {
  const kids = cluster.getAllChildMarkers();
  const n = kids.length;
  let live = 0;
  for (const m of kids) if (m._live) live++;
  const size = n < 10 ? 36 : n < 50 ? 42 : 50;
  return L.divIcon({
    className: 'map-cluster-icon',
    html: `<span class="map-cluster" style="width:${size}px;height:${size}px">${n}${live ? `<span class="map-cluster-live" aria-label="${live} on now">${live}</span>` : ''}</span>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}
function _mapZoomClass() {
  const el = document.getElementById('map');
  if (el && state.map) el.classList.toggle('map--street', state.map.getZoom() >= MAP_STREET_ZOOM);
}

// ── Category chips (Beer / Wine / Cocktails / Food) ──
function mapCategory(key) {
  const c = MAP_CATEGORIES[key];
  if (!c) return;
  if (typeof haptic === 'function') haptic('light');
  state.filters.type = (state.filters.type === c.label) ? null : c.label;
  track('map_category', { category: key, on: !!state.filters.type });
  applyFilters(); updateChips(); updateDot(); updateClearBtn();
}
function _mapCatsSync() {
  document.querySelectorAll('.map-cat[data-cat]').forEach(b => {
    const on = state.filters.type === (MAP_CATEGORIES[b.dataset.cat] || {}).label;
    b.classList.toggle('map-cat--on', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

// ── Bottom sheet: venues in the current viewport ──
let _msTimer = null, _msTickTimer = null;
function _msVisible() {
  const mv = document.getElementById('mapView');
  if (state.map && mv && mv.classList.contains('map-view--prewarm')) return true;
  return !!(state.map && mv && (state.view === 'map' || isTwoPane()) && mv.offsetParent !== null);
}
function _msSchedule() {
  clearTimeout(_msTimer);
  _msTimer = setTimeout(_msRender, 120);
}
function _msInView() {
  if (!state.map) return [];
  const b = state.map.getBounds();
  return (state.filtered || []).filter(v => v.lat && v.lng && !v.event_type && b.contains([v.lat, v.lng]));
}
// Live first, ending soonest (during happy-hour hours); then starting later
// today by start time; then everything else nearest the map's centre.
function _msSorted(list) {
  const c = state.map ? state.map.getCenter() : null;
  const rows = list.map(v => ({ v, st: cardStatus(v) }));
  const rank = r => r.st && r.st.kind === 'live' ? 0 : r.st && r.st.kind === 'soon' ? 1 : 2;
  rows.sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 0) return a.st.end - b.st.end;
    if (ra === 1) return a.st.start - b.st.start;
    if (!c) return 0;
    return haversine(c.lat, c.lng, a.v.lat, a.v.lng) - haversine(c.lat, c.lng, b.v.lat, b.v.lng);
  });
  return rows;
}
function _msWhen(st) {
  if (st && st.kind === 'live') return `<span class="ms-when ms-when--live"><span class="ms-live-dot" aria-hidden="true"></span>until ${_fmtHHClock(st.end % 1440)}</span>`;
  if (st && st.kind === 'soon') return `<span class="ms-when">from ${_fmtHHClock(st.start % 1440)}</span>`;
  return '';
}
function _msRender() {
  const sheet = document.getElementById('mapSheet');
  if (!sheet || !_msVisible()) return;
  _msLayout();
  // Live status drifts while the map is open: rebuild pins every 5 min.
  if (state._markersBuiltAt && Date.now() - state._markersBuiltAt > 5 * 60 * 1000) { updateMapMarkers(); return; }
  const inView = _msInView();
  const rows = _msSorted(inView);
  const live = rows.filter(r => r.st && r.st.kind === 'live').length;
  const soon = rows.filter(r => r.st && r.st.kind === 'soon').length;
  const countEl = document.getElementById('msCount');
  const subEl = document.getElementById('msSub');
  if (countEl) countEl.textContent = `${live} on now`;
  sheet.classList.toggle('map-sheet--live', live > 0);
  if (subEl) subEl.textContent = `${inView.length} spot${inView.length === 1 ? '' : 's'} in view${!live && soon ? ` · ${soon} start later` : ''}`;
  const list = document.getElementById('msList');
  if (!list) return;
  if (!rows.length) {
    list.innerHTML = `<div class="ms-empty">No spots in this part of the map${state.filters.type || state.filters.search ? ' match your filters' : ''}. Zoom out or move the map.</div>`;
    return;
  }
  list.innerHTML = rows.slice(0, MS_MAX_CARDS).map(({ v, st }) => {
    const deal = cardDealText(v);
    return `<button type="button" class="ms-card" data-id="${v.id}" onclick="msOpen('${v.id}')">
      ${_pfThumbHTML(v.id, v, _PF_PIN)}
      <span class="ms-text">
        <span class="ms-name">${esc(v.name || '')}</span>
        <span class="ms-deal">${esc(deal || v.cuisine || v.neighborhood || '')}</span>
      </span>
      ${_msWhen(st)}
    </button>`;
  }).join('') + (rows.length > MS_MAX_CARDS ? `<div class="ms-more">${rows.length - MS_MAX_CARDS} more in view — zoom in to narrow it down</div>` : '');
}
function msOpen(id) {
  track('map_sheet_open_venue', { venue_id: String(id) });
  openModal(id, 'venue');
}
function _msHighlight(id) {
  document.querySelectorAll('#msList .ms-card').forEach(c => c.classList.toggle('ms-card--hl', c.dataset.id == id));
  const c = document.querySelector(`#msList .ms-card[data-id="${id}"]`);
  if (c) c.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
// ── Sheet snap points: peek · half · full (Phase 7b) ──
// The panel moves on transform only. Drags follow the finger 1:1 and release
// with momentum into the nearest snap in the direction of travel. The list
// scrolls only when the sheet is full; a downward drag at the top of the list
// pulls the sheet down instead. The sheet sits outside the Leaflet container,
// so its gestures never reach the map and map gestures never move it.
const MS_PEEK_PX = 148;
const _ms = { snap: 'peek', y: 0, H: 0, navClear: 0, snaps: { full: 0, half: 0, peek: 0 }, draggedAt: 0 };
function _msMeasure() {
  const sheet = document.getElementById('mapSheet');
  if (!sheet) return false;
  const H = sheet.clientHeight;
  if (!H) return false;
  // A5: the sheet's box runs to the bottom of the screen, under the floating
  // tab bar. Snaps are measured from above the bar (navClear), so peek and
  // half show exactly what they did; only "full" uses the whole height.
  const clear = isTwoPane() ? 0 : (_ms.navClear || 0);
  const usable = Math.max(0, H - clear);
  const peek = Math.max(0, usable - MS_PEEK_PX);
  // Half shows ~55% of the visible sheet area, kept clearly apart from both
  // other snaps so short screens still get three distinct positions.
  const half = Math.round(Math.min(Math.max(usable - usable * 0.55, peek * 0.3), peek * 0.7));
  _ms.H = H;
  _ms.snaps = { full: 0, half, peek };
  return true;
}
function _msPanel() { return document.querySelector('#mapSheet .ms-panel'); }
function _msSetY(y, anim, dur) {
  const panel = _msPanel();
  if (!panel) return;
  _ms.y = y;
  panel.classList.toggle('ms-panel--anim', !!anim);
  if (anim) panel.style.setProperty('--ms-dur', (dur || 320) + 'ms');
  panel.style.transform = `translate3d(0, ${Math.round(y)}px, 0)`;
  _msPlaceControls(anim, dur);
}
function _msSnapTo(name, opts) {
  const sheet = document.getElementById('mapSheet');
  if (!sheet || isTwoPane() || !_msMeasure()) return;
  const prev = _ms.snap;
  _ms.snap = name;
  const target = _ms.snaps[name];
  const v = Math.abs((opts && opts.velocity) || 0);           // px/ms
  const dist = Math.abs(target - _ms.y);
  const dur = Math.round(Math.max(180, Math.min(420, v > 0.2 ? dist / v * 1.6 : 160 + dist * 0.6)));
  _msSetY(target, !(opts && opts.instant), dur);
  setTimeout(_mapDeclutterSoon, dur + 20);
  const open = name !== 'peek';
  sheet.classList.toggle('map-sheet--open', open);
  sheet.classList.toggle('map-sheet--half', name === 'half');
  sheet.classList.toggle('map-sheet--full', name === 'full');
  sheet.querySelector('.ms-head')?.setAttribute('aria-expanded', String(open));
  document.getElementById('mapView')?.classList.toggle('map-view--sheet-open', open);
  if (name !== 'full') { const l = document.getElementById('msList'); if (l) l.scrollTop = 0; }
  if (prev !== name && !(opts && opts.instant)) {
    if (typeof haptic === 'function') haptic('light');
    track('map_sheet_snap', { snap: name, from: prev, via: (opts && opts.via) || 'tap' });
  }
}
// While a map popup is open the sheet tucks down to just its header (the
// snap is unchanged), so the popup always has room; it comes back on close.
const MS_TUCK_PX = 64;
function _msGeomChanged() {
  if (isTwoPane()) return false;
  const mv = document.getElementById('mapView');
  if (!mv) return false;
  const under = Math.max(0, Math.round(window.innerHeight - mv.getBoundingClientRect().bottom));
  return Math.abs(under - (_ms.under || 0)) > 1;
}
function _msTuckY() { return Math.max(_ms.snaps.peek, _ms.H - (_ms.navClear || 0) - MS_TUCK_PX); }
// Top edge of the sheet panel in viewport px (box bottom minus what shows).
function _msSheetTop() {
  const sheet = document.getElementById('mapSheet');
  if (!sheet) return window.innerHeight;
  return sheet.getBoundingClientRect().bottom - ((_ms.H || 0) - (_ms.y || 0));
}
function _msTuckForPopup(open, popup) {
  if (isTwoPane() || !_msMeasure()) return;
  _ms.tucked = !!open;
  const y = open ? _msTuckY() : _ms.snaps[_ms.snap];
  _msSetY(y, true, 220);
  if (open && popup && typeof popup._adjustPan === 'function') setTimeout(() => { try { popup._adjustPan(); } catch (e) {} }, 240);
}
// Tap the header: peek → half, otherwise back to peek.
function msToggle(force) {
  if (isTwoPane()) return;
  if (Date.now() - _ms.draggedAt < 350) return;   // the click that ends a drag
  if (_ms.tucked && state.map) { state.map.closePopup(); return; }   // header tap brings the sheet back
  const open = typeof force === 'boolean' ? force : _ms.snap === 'peek';
  _msSnapTo(open ? (_ms.snap === 'peek' ? 'half' : _ms.snap) : 'peek', { via: 'tap' });
}
function _msWireDrag() {
  const panel = _msPanel();
  const list = document.getElementById('msList');
  if (!panel || !list || panel._msDrag) return;
  panel._msDrag = true;
  let g = null;           // current gesture
  const begin = (y, target) => {
    if (isTwoPane()) return;
    if (_ms.tucked && state.map) state.map.closePopup();
    _msMeasure();
    g = { y0: y, py0: _ms.y, fromList: !!(target && target.closest && target.closest('.ms-list')), dragging: false, s: [{ y, t: performance.now() }] };
  };
  const move = (y, e) => {
    if (!g) return;
    const dy = y - g.y0;
    const listOwns = g.fromList && _ms.snap === 'full';
    if (!g.dragging) {
      if (listOwns && !(list.scrollTop <= 0 && dy > 0)) { if (Math.abs(dy) > 6) g = null; return; }
      if (e && e.cancelable) e.preventDefault();
      if (Math.abs(dy) < 6) return;
      // Track total travel from touchstart (true 1:1, no threshold jump).
      g.dragging = true;
      panel.classList.add('ms-panel--drag');
    }
    if (e && e.cancelable) e.preventDefault();
    let ny = g.py0 + (y - g.y0);
    const max = _ms.snaps.peek;
    if (ny < 0) ny = ny / 3;                          // rubber band past full
    else if (ny > max) ny = max + (ny - max) / 3;     // and past peek
    _msSetY(ny, false);
    const t = performance.now();
    g.s.push({ y, t });
    while (g.s.length > 2 && t - g.s[0].t > 100) g.s.shift();
  };
  const end = () => {
    if (!g) return;
    const was = g.dragging, s = g.s;
    g = null;
    if (!was) return;
    _ms.draggedAt = Date.now();
    panel.classList.remove('ms-panel--drag');
    const a = s[0], b = s[s.length - 1];
    const v = b.t > a.t ? (b.y - a.y) / (b.t - a.t) : 0;   // + = down
    const order = ['full', 'half', 'peek'];
    let name;
    if (Math.abs(v) > 0.45) {
      // Flick: the next snap in the direction of travel.
      const ys = order.map(n => _ms.snaps[n]);
      name = v > 0 ? order.find((n, i) => ys[i] > _ms.y + 1) || 'peek'
                   : [...order].reverse().find(n => _ms.snaps[n] < _ms.y - 1) || 'full';
    } else {
      const proj = _ms.y + v * 160;
      name = order.reduce((best, n) => Math.abs(_ms.snaps[n] - proj) < Math.abs(_ms.snaps[best] - proj) ? n : best, 'peek');
    }
    _msSnapTo(name, { velocity: v, via: 'drag' });
  };
  panel.addEventListener('touchstart', e => { if (e.touches.length === 1) begin(e.touches[0].clientY, e.target); else g = null; }, { passive: true });
  panel.addEventListener('touchmove', e => { if (e.touches.length === 1) move(e.touches[0].clientY, e); }, { passive: false });
  panel.addEventListener('touchend', end, { passive: true });
  panel.addEventListener('touchcancel', end, { passive: true });
  // Mouse (desktop browsers at phone width): same gesture on pointer events.
  panel.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    begin(e.clientY, e.target);
    const mv = ev => move(ev.clientY, ev);
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); end(); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  });
}
// Floating controls ride on top of the sheet: recenter at the right edge and
// the Concierge bubble docked beside it, both resting just above the sheet's
// top edge at every snap point and during drags. When the sheet leaves no
// room under the chips they fade out instead of overlapping anything.
function _msPlaceControls(anim, dur) {
  const mv = document.getElementById('mapView');
  const fab = mv && mv.querySelector('.map-recenter');
  const bubble = document.getElementById('ccBubble');
  if (!mv || !fab) return;
  if (isTwoPane() || state.view !== 'map') {
    fab.style.transform = ''; fab.classList.remove('map-ctl--hidden');
    if (bubble) { bubble.style.transform = ''; bubble.style.right = ''; bubble.classList.remove('map-ctl--hidden'); }
    return;
  }
  const lift = _ms.y - _ms.snaps.peek;                // ≤ 0 as the sheet rises
  const t = anim ? `transform ${dur || 320}ms var(--ease-out), opacity var(--motion) var(--ease-out)` : 'opacity var(--motion) var(--ease-out)';
  fab.style.transition = t;
  fab.style.transform = `translate3d(0, ${Math.round(lift)}px, 0)`;
  // Room check: the controls' top edge must stay below the chips row.
  const cats = mv.querySelector('.map-cats');
  const mr = mv.getBoundingClientRect();
  const sheetTop = _msSheetTop();
  const ctlTop = sheetTop - 12 - 56;
  const chipsBottom = cats ? cats.getBoundingClientRect().bottom : mr.top;
  const hide = ctlTop < chipsBottom + 8;
  fab.classList.toggle('map-ctl--hidden', hide);
  if (bubble && bubble.classList.contains('cc-bubble--map')) {
    // Dock: same baseline as recenter, immediately to its left. offsetTop /
    // offsetLeft are the untransformed layout box, so the lift isn't counted twice.
    bubble.style.bottom = Math.round(window.innerHeight - (mr.top + fab.offsetTop + fab.offsetHeight)) + 'px';
    bubble.style.right = Math.round(window.innerWidth - (mr.left + fab.offsetLeft) + 12) + 'px';
    bubble.style.transition = t;
    bubble.style.transform = `translate3d(0, ${Math.round(lift)}px, 0)`;
    bubble.classList.toggle('map-ctl--hidden', hide);
  }
}
// Keep the sheet above the floating tab bar and re-measure the snap points.
function _msLayout() {
  const mv = document.getElementById('mapView');
  if (!mv) return;
  const nav = document.getElementById('bottomNav');
  let clear = 12, under = 0, navClear = 12;
  if (!isTwoPane()) {
    const mr = mv.getBoundingClientRect();
    // A5: the sheet box extends from #mapView's bottom to the screen's.
    under = Math.max(0, Math.round(window.innerHeight - mr.bottom));
    const sheetBottom = mr.bottom + under;
    if (nav && getComputedStyle(nav).display !== 'none') {
      const nr = nav.getBoundingClientRect();
      clear = Math.max(12, Math.round(mr.bottom - nr.top + 8));
      navClear = Math.max(12, Math.round(sheetBottom - nr.top + 8));
    } else navClear = under + 12;
  }
  mv.style.setProperty('--ms-bottom', clear + 'px');        // recenter's resting spot
  mv.style.setProperty('--ms-under', under + 'px');         // box runs under the tab bar
  mv.style.setProperty('--ms-nav-clear', navClear + 'px');  // list inset at full
  _ms.navClear = isTwoPane() ? 0 : navClear;
  _ms.under = under;
  _msWireDrag();
  const panel = _msPanel();
  if (isTwoPane()) { if (panel) panel.style.transform = ''; }
  else if (_msMeasure()) _msSetY(_ms.tucked ? _msTuckY() : _ms.snaps[_ms.snap], false);
  if (typeof _ccSync === 'function') _ccSync();
}
function _msStartTick() {
  clearInterval(_msTickTimer);
  _msTickTimer = setInterval(() => { if (_msVisible()) _msRender(); else clearInterval(_msTickTimer); }, 60000);
}

// Recenter: back to you if we know where you are, otherwise ask (this is a
// tap, so the OS prompt is user-initiated); if that fails, back to the city.
function mapRecenter(btn) {
  if (!state.map) return;
  track('map_recenter', { has_location: state.userLat != null });
  if (state.userLat != null && state.userLng != null) {
    if (typeof haptic === 'function') haptic('light');
    state.map.flyTo([state.userLat, state.userLng], Math.max(state.map.getZoom(), 14), { duration: .6 });
    if (!state._meMarker) state._meMarker = L.circleMarker([state.userLat, state.userLng], { radius: 7, color: '#fff', weight: 2, fillColor: '#FF6B4A', fillOpacity: 1 }).addTo(state.map);
    else state._meMarker.setLatLng([state.userLat, state.userLng]);
    return;
  }
  mapLocateMe(btn, () => state.map.flyTo(getCityCenter(state.city?.slug), 12, { duration: .6 }));
}

function buildMapSidebar() {
  document.getElementById('mapCards').innerHTML = state.filtered.map(v => `<div class="map-card" data-id="${v.id}" onclick="flyTo('${v.id}')"><div class="map-card-name">${esc(v.name)}</div><div class="map-card-hood">${esc(v.neighborhood||'')}</div><div class="map-card-when">${esc(getTodayHours(v))}</div></div>`).join('');
}

// ── OVERLAY HELPERS ────────────────────────────────────
// Animate a dynamically created overlay into view (prevents flicker)
// Every .sheet gets the drag handle AND a 32px ✕ top-right (plus tap-outside
// and swipe-down). Injected here once, not per sheet. Opt out with
// .sheet--no-x (e.g. a sheet that renders its own close).
function _ensureSheetClose(sheet, onClose) {
  if (!sheet || sheet.classList.contains('sheet--no-x')) return;
  if (sheet.querySelector(':scope > .sheet-close')) return;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'sheet-close sheet-close--auto';
  b.setAttribute('aria-label', 'Close');
  b.innerHTML = '✕';
  b.addEventListener('click', e => { e.stopPropagation(); if (typeof haptic === 'function') haptic('light'); onClose(); });
  sheet.insertBefore(b, sheet.firstChild);
}
function presentOverlay(overlay) {
  overlay.classList.remove('open');
  document.body.appendChild(overlay);
  void overlay.offsetHeight;
  requestAnimationFrame(() => {
    overlay.classList.add('open');
    document.body.style.overflow = 'hidden';
    const sheet = overlay.querySelector('.sheet');
    if (sheet) { attachSwipeDismiss(sheet, overlay); _ensureSheetClose(sheet, () => dismissOverlay(overlay)); }
  });
}
function openOverlay(id)  {
  const el = document.getElementById(id); if (!el) return;
  // Already open → don't restart the entrance animation. A second open call
  // (e.g. double-tap on a venue card) yanking the sheet back to
  // translateY(100%) mid-slide-up is what produced the "content doubled /
  // stacked" glitch on laggy devices. Content was already re-rendered by the
  // caller before this runs, so skipping the animation loses nothing.
  if (el.classList.contains('open')) return;
  // Venue sheet: push a history entry so browser-back / iOS swipe-back closes
  // the sheet instead of leaving the SPA (same pattern as the profile panel).
  if (id === 'modalOverlay') _modalPushHistory();
  // Ensure the sheet starts at translateY(100%) before animating in
  const sheet = el.querySelector('.sheet');
  if (sheet) {
    sheet.style.transition = 'none';
    sheet.style.transform = 'translateY(100%)';
  }
  // Force layout so the browser registers the starting state
  void el.offsetHeight;
  // Re-enable transitions and open
  if (sheet) {
    sheet.style.transition = '';
    sheet.style.transform = '';
  }
  requestAnimationFrame(() => {
    el.classList.add('open');
    const profileOpen = document.getElementById('profilePage')?.classList.contains('profile-page--open');
    if (!profileOpen) document.body.style.overflow = 'hidden';
    if (sheet) { attachSwipeDismiss(sheet, id); _ensureSheetClose(sheet, () => closeOverlay(id)); }
  });
}
// Sheets close with an input still focused → iOS keeps the keyboard/autofill
// bar up. Drop focus whenever an overlay goes away.
function _blurActive() { try { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); } catch (e) {} }
function closeOverlay(id) {
  const el = document.getElementById(id); if (!el) return;
  // Concierge sheet closed by swipe / backdrop: log the last query, mark closed.
  if (id === 'ccOverlay' && _cc.open) { _ccFlushLog(); _cc.open = false; }
  _blurActive();
  el.classList.remove('open');
  // Delay body overflow restore until after the animation completes
  setTimeout(() => {
    if (!document.querySelector('.overlay.open')) document.body.style.overflow = '';
  }, 350);
  // Back out of the history entry the venue sheet pushed on open (mirrors
  // closeProfile): a programmatic close unwinds the entry so the next
  // browser-back goes to the real previous page, not a stale sheet state.
  if (id === 'modalOverlay' && _modalHistoryPushed) { _modalHistoryPushed = false; history.back(); }
}
// Body scroll is locked while any overlay is open (presentOverlay /
// openOverlay). Call this wherever an overlay leaves the DOM without going
// through closeOverlay/dismissOverlay, and at onboarding finish.
function releaseScrollLockIfIdle() {
  if (!document.querySelector('.overlay.open')) document.body.style.overflow = '';
}
function dismissOverlay(el) {
  if (!el) return;
  _blurActive();
  el.classList.remove('open');
  if (!document.querySelector('.overlay.open')) document.body.style.overflow = '';
  el.addEventListener('transitionend', () => el.remove(), { once: true });
  // Fallback in case transitionend never fires
  setTimeout(() => { if (el.parentNode) el.remove(); }, 500);
}

function attachSwipeDismiss(sheet, overlayId) {
  // Remove any previous listeners to avoid stacking
  if (sheet._swipeHandler) {
    sheet.removeEventListener('touchstart', sheet._swipeHandler, { passive: true });
    sheet.removeEventListener('touchmove',  sheet._swipeMoveHandler);
    sheet.removeEventListener('touchend',   sheet._swipeEndHandler);
    sheet.removeEventListener('touchcancel', sheet._swipeEndHandler);
    sheet.removeEventListener('scroll',     sheet._swipeScrollHandler);
    sheet._swipeMoveArmed = false;
  }

  // One owner per gesture (2026-12-08 fix). The FIRST touchmove decides:
  //   • finger moving down with the sheet scrolled to the very top → we own the
  //     gesture and preventDefault every move until touchend, so the browser
  //     never starts its own scroll / rubber-band underneath our transform;
  //   • anything else → native scrolling owns it and we stand down for the
  //     rest of the gesture.
  // Before this, a first move that went up (or a start a few px below the
  // top) let iOS commit to native scrolling, after which preventDefault is
  // ignored — the sheet's rubber-band pulled the content (hero included) down
  // inside the sheet while our transform also moved the sheet: a white gap
  // above the photo and double-rendered text mid-pull.
  let startY = 0, currentY = 0, state = 'idle';   // idle | pending | drag
  const DISMISS_THRESHOLD = 100; // px needed to dismiss

  // The non-passive (preventDefault-capable) move listener must already be
  // registered BEFORE the finger lands: iOS WebKit decides at touch-down
  // whether a gesture's touchmoves are cancelable, from the listeners that
  // exist then. Adding it inside touchstart (the 2026-12-08 first fix) came
  // too late, so moves arrived cancelable:false and the drag stood down —
  // it only worked on the photo, and only sometimes. It is armed whenever the
  // content is at the top (where a pull is the dismiss drag) and disarmed once
  // the content scrolls, so ordinary scrolling keeps iOS's fast path.
  const AT_TOP = 1;   // px of tolerance for fractional scrollTop on iOS
  sheet._swipeScrollHandler = () => {
    const atTop = sheet.scrollTop <= AT_TOP;
    if (atTop && !sheet._swipeMoveArmed) {
      sheet.addEventListener('touchmove', sheet._swipeMoveHandler, { passive: false });
      sheet._swipeMoveArmed = true;
    } else if (!atTop && sheet._swipeMoveArmed && state !== 'drag') {
      sheet.removeEventListener('touchmove', sheet._swipeMoveHandler);
      sheet._swipeMoveArmed = false;
    }
  };

  sheet._swipeHandler = (e) => {
    // Don't intercept touches on form fields (iOS needs native handling for focus/keyboard)
    if (e.target.closest('input, select, textarea')) { state = 'idle'; return; }
    if (e.touches.length !== 1) { state = 'idle'; return; }
    // Only a gesture that starts with the content at the top can drag —
    // from ANY point on the sheet (photo, header, deals, body).
    if (sheet.scrollTop > AT_TOP) { state = 'idle'; return; }
    startY = e.touches[0].clientY;
    currentY = startY;
    state = 'pending';
    sheet._swipeScrollHandler();   // make sure it's armed (e.g. scrolled back up)
  };

  sheet._swipeMoveHandler = (e) => {
    if (state === 'idle') return;
    currentY = e.touches[0].clientY;
    const dy = currentY - startY;
    if (state === 'pending') {
      if (dy < 0 || sheet.scrollTop > AT_TOP || !e.cancelable) {
        // Native scroll owns this gesture: stand down until touchend.
        state = 'idle';
        return;
      }
      if (dy === 0) { e.preventDefault(); return; }
      state = 'drag';
      sheet.classList.add('sheet--dragging');
      sheet.style.transition = 'none';
    }
    // We own it: never let the browser scroll or bounce underneath.
    e.preventDefault();
    sheet.style.transform = `translate3d(0,${Math.max(0, dy)}px,0)`;
  };

  sheet._swipeEndHandler = () => {
    const was = state;
    state = 'idle';
    if (was !== 'drag') return;
    sheet.classList.remove('sheet--dragging');
    const dy = currentY - startY;

    if (dy > DISMISS_THRESHOLD) {
      sheet.style.transition = 'transform var(--dur-exit, .28s) var(--ease-in, cubic-bezier(.4,0,1,1))';
      sheet.style.transform = 'translate3d(0,100%,0)';
      setTimeout(() => {
        sheet.style.transition = '';
        sheet.style.transform = '';
        if (typeof overlayId === 'string') closeOverlay(overlayId);
        else dismissOverlay(overlayId);
      }, 300);
    } else {
      sheet.style.transition = 'transform var(--dur-base, .24s) var(--ease-out, cubic-bezier(.22,1,.36,1))';
      sheet.style.transform = '';
      setTimeout(() => { sheet.style.transition = ''; }, 260);
    }
  };

  sheet.addEventListener('touchstart', sheet._swipeHandler,     { passive: true });
  sheet.addEventListener('touchend',   sheet._swipeEndHandler,  { passive: true });
  sheet.addEventListener('touchcancel', sheet._swipeEndHandler, { passive: true });
  sheet.addEventListener('scroll',     sheet._swipeScrollHandler, { passive: true });
  sheet._swipeScrollHandler();   // arm now: sheets open at the top
}

// ── UTILS ──────────────────────────────────────────────
function avgFromList(r)    { return r.length ? r.reduce((s,x) => s+x.rating, 0)/r.length : 0; }
function starHTML(rating, max=5, size=13) { return Array.from({length:max},(_,i)=>`<span style="font-size:${size}px;color:${i<Math.round(rating)?'var(--amber)':'var(--border2)'}">★</span>`).join(''); }
function fmtDate(iso)      { return new Date(iso).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}); }
function showToast(msg)    { document.querySelectorAll('.toast').forEach(t=>t.remove()); const t=document.createElement('div'); t.className='toast'; t.textContent=msg; document.body.appendChild(t); setTimeout(()=>t.remove(),2600); }

// ── POST SUCCESS / FAILURE OVERLAY ─────────────────────
// Full-screen confirmation after any upload path completes. Removes the
// ambiguity of a silently-closing modal — the user gets explicit feedback
// that the post is live. Used by submitComposer, submitSpotExperience,
// submitPhotoCheckin, and the going-tonight intent flow.
function showPostSuccess(opts = {}) {
  document.querySelectorAll('.post-result').forEach(n => n.remove());
  const { title = 'Posted!', sub = '', duration = 1600, onDismiss } = opts;
  const overlay = document.createElement('div');
  overlay.className = 'post-result post-result--success';
  overlay.innerHTML = `
    <div class="post-result-card">
      <div class="post-result-icon post-result-icon--check" aria-hidden="true">
        <svg viewBox="0 0 64 64" width="72" height="72" focusable="false">
          <circle class="prc-bg"  cx="32" cy="32" r="30" />
          <path   class="prc-tick" d="M20 33 L29 42 L45 24" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="5"/>
        </svg>
      </div>
      <div class="post-result-title">${title}</div>
      ${sub ? `<div class="post-result-sub">${sub}</div>` : ''}
    </div>`;
  document.body.appendChild(overlay);
  if (typeof haptic === 'function') haptic('success');
  requestAnimationFrame(() => overlay.classList.add('open'));

  const dismiss = () => {
    overlay.classList.remove('open');
    setTimeout(() => { overlay.remove(); if (typeof onDismiss === 'function') onDismiss(); }, 240);
  };
  overlay.addEventListener('click', dismiss);
  if (duration > 0) setTimeout(dismiss, duration);
}

function showPostFailure(opts = {}) {
  document.querySelectorAll('.post-result').forEach(n => n.remove());
  const {
    title = "Couldn't post",
    sub   = 'Check your connection and try again.',
    onRetry, onDismiss,
  } = opts;
  const overlay = document.createElement('div');
  overlay.className = 'post-result post-result--failure';
  overlay.innerHTML = `
    <div class="post-result-card">
      <div class="post-result-icon post-result-icon--x" aria-hidden="true">
        <svg viewBox="0 0 64 64" width="72" height="72" focusable="false">
          <circle class="prc-bg"  cx="32" cy="32" r="30" />
          <path   class="prc-tick" d="M22 22 L42 42 M42 22 L22 42" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="5"/>
        </svg>
      </div>
      <div class="post-result-title">${title}</div>
      ${sub ? `<div class="post-result-sub">${sub}</div>` : ''}
      <div class="post-result-actions">
        ${onRetry ? '<button class="post-result-btn post-result-btn--primary" data-action="retry">Try again</button>' : ''}
        <button class="post-result-btn" data-action="close">Close</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  if (typeof haptic === 'function') haptic('error');
  requestAnimationFrame(() => overlay.classList.add('open'));

  const dismiss = (cb) => {
    overlay.classList.remove('open');
    setTimeout(() => { overlay.remove(); if (typeof cb === 'function') cb(); }, 240);
  };
  overlay.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'retry') dismiss(onRetry);
    else dismiss(onDismiss);
  });
}

// confirmAction — drop-in replacement for window.confirm() that works in
// iOS WKWebView (where native confirm() silently returns false). Renders a
// centered modal with Cancel + Confirm; danger:true makes the confirm button
// red. onConfirm fires after fade-out so the action sees a clean overlay
// state. Tap backdrop or Cancel to dismiss.
function confirmAction(opts) {
  const {
    title,
    message,
    confirmText = 'Confirm',
    cancelText  = 'Cancel',
    danger      = false,
    onConfirm,
    onCancel,
  } = opts || {};

  document.querySelectorAll('.confirm-modal').forEach(n => n.remove());
  const overlay = document.createElement('div');
  overlay.className = 'confirm-modal';
  overlay.innerHTML = `
    <div class="confirm-modal-card" role="dialog" aria-modal="true">
      <div class="confirm-modal-title">${title || 'Are you sure?'}</div>
      ${message ? `<div class="confirm-modal-message">${message}</div>` : ''}
      <div class="confirm-modal-actions">
        <button class="confirm-modal-btn" data-action="cancel">${cancelText}</button>
        <button class="confirm-modal-btn ${danger ? 'confirm-modal-btn--danger' : 'confirm-modal-btn--primary'}" data-action="confirm">${confirmText}</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  if (typeof haptic === 'function') haptic('light');
  requestAnimationFrame(() => overlay.classList.add('open'));

  const close = (cb) => {
    overlay.classList.remove('open');
    setTimeout(() => { overlay.remove(); if (typeof cb === 'function') cb(); }, 220);
  };
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) return close(onCancel);
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'confirm') close(onConfirm);
    else close(onCancel);
  });
}

// Badge for Spotd-run editorial accounts. Spiked-rosette + check mark in
// Spotd coral. Same visual language users already recognize from Twitter /
// Instagram verified accounts.
function officialBadge(profile) {
  if (!profile || !profile.is_official) return '';
  return ' <span class="official-badge" title="Spotd Editor" aria-label="Spotd verified" role="img">' +
    '<svg viewBox="0 0 24 24" width="16" height="16" focusable="false" aria-hidden="true">' +
      '<path fill="#FF6B4A" fill-rule="evenodd" d="M22.25 12c0-1.43-.88-2.67-2.19-3.34.46-1.39.2-2.9-.81-3.91s-2.52-1.27-3.91-.81c-.66-1.31-1.91-2.19-3.34-2.19s-2.67.88-3.33 2.19c-1.4-.46-2.91-.2-3.92.81s-1.26 2.52-.8 3.91c-1.31.67-2.2 1.91-2.2 3.34s.89 2.67 2.2 3.34c-.46 1.39-.21 2.9.8 3.91s2.52 1.26 3.91.81c.67 1.31 1.91 2.19 3.34 2.19s2.68-.88 3.34-2.19c1.39.45 2.9.2 3.91-.81s1.27-2.52.81-3.91c1.31-.67 2.19-1.91 2.19-3.34zm-11.71 4.2L6.8 12.46l1.41-1.42 2.26 2.26 4.8-5.23 1.47 1.36-6.2 6.77z"/>' +
    '</svg>' +
    '</span>';
}
function shareSpotd() {
  if(typeof haptic==='function')haptic('light');
  const text = 'Check out Spotd — find the best happy hours, events & nightlife near you!';
  const url  = 'https://apps.apple.com/us/app/spotd/id6760452388';
  if (navigator.share) {
    navigator.share({ title: 'Spotd', text, url }).catch(() => {});
  } else {
    navigator.clipboard?.writeText(url).then(() => showToast('Link copied!')).catch(() => {
      showToast('Link copied!');
    });
  }
}
function openPhotoLightbox(url, name, caption) {
  const lb = document.createElement('div');
  lb.id = 'photo-lightbox';
  lb.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.92);display:flex;align-items:center;justify-content:center;cursor:zoom-out;padding:20px;';
  // Keep the author + caption the "From the crowd" strip shows.
  const cap = [name, caption].filter(Boolean).map(esc).join(' · ');
  lb.innerHTML = `
    <button onclick="this.parentElement.remove()" style="position:absolute;top:16px;right:16px;background:rgba(255,255,255,0.15);border:none;color:#fff;font-size:22px;width:40px;height:40px;border-radius:50%;cursor:pointer;display:flex;align-items:center;justify-content:center;">✕</button>
    <img src="${esc(url)}" alt="${esc(name || '')}" style="max-width:100%;max-height:84vh;object-fit:contain;border-radius:8px;box-shadow:0 8px 40px rgba(0,0,0,0.5);">
    ${cap ? `<div class="lightbox-cap">${cap}</div>` : ''}
  `;
  lb.addEventListener('click', e => { if (e.target === lb) lb.remove(); });
  document.body.appendChild(lb);
}
function esc(s)            { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
// JS-string escaper for values embedded inside single-quoted inline-handler
// args (e.g. onclick="openEditReview('...','USER TEXT')"). esc() emits HTML
// entities, but the HTML parser decodes them back to raw quotes BEFORE the JS
// engine parses the handler -- so esc("Don't") produced an unterminated string
// literal and the handler threw a SyntaxError (the button silently did
// nothing). Escape for the JS layer FIRST (backslash, quote, newline, '<' as
// \x3c), THEN for the HTML attribute layer (" as &quot;, & as &amp;) -- a raw
// '"' would otherwise terminate the onclick="..." attribute and break the
// handler exactly the same silent way. Verified 8/8 roundtrips (node harness).
function _jsq(s)           { return String(s||'').replace(/\\/g,'\\\\').replace(/'/g,"\\'").replace(/\n/g,'\\n').replace(/\r/g,'\\r').replace(/</g,'\\x3c').replace(/&/g,'&amp;').replace(/"/g,'&quot;'); }

// ── CHECK-INS ──────────────────────────────────────────
async function loadReviewAverages(citySlug) {
  try {
    // Fetch all venue reviews in one query — just id + rating, no text needed
    const venueIds = state.venues.map(v => v.id);
    if (!venueIds.length) return;

    // Fetch in one shot — select only what we need
    const { data } = await db
      .from('reviews')
      .select('venue_id, rating')
      .in('venue_id', venueIds);

    if (!data || !data.length) return;

    // Group by venue_id and build synthetic cache entries
    const grouped = {};
    data.forEach(r => {
      if (!grouped[r.venue_id]) grouped[r.venue_id] = [];
      grouped[r.venue_id].push(r);
    });

    const now = Date.now();
    Object.entries(grouped).forEach(([vid, reviews]) => {
      const key = `venue-${vid}`;
      // Only populate if not already cached from a modal open
      if (!state.reviewCache[key]) {
        state.reviewCache[key] = reviews;
        state.reviewCacheTime[key] = now;
      }
    });

    // Cards will be rendered after this returns — no extra renderCards() needed
  } catch(e) { console.warn('loadReviewAverages failed', e); }
}

async function loadGoingTonight(citySlug) {
  try {
    const today = localDateKey();
    // Fire both queries in parallel — city counts and user's own check-ins are
    // independent. For logged-out users the second resolves immediately.
    const [counts, mine] = await Promise.all([
      fetchCheckInCounts(citySlug, today),
      currentUser ? fetchMyCheckIns(currentUser.id, today) : Promise.resolve([]),
    ]);
    // A failed read comes back null (db.js, Sofia 2026-10-31) and must NOT
    // masquerade as "zero check-ins": wiping goingByMe / todayCheckInCount
    // on a transient failure made checked-in users see "+ Check In" again,
    // made un-check-in impossible until a clean reload, reset the 5/day
    // cap in the UI, and sent re-taps into the duplicate-insert path.
    // Keep the last known state on failure — the loadFavorites rule.
    if (counts !== null) {
      state.goingCounts = {};
      counts.forEach(r => { state.goingCounts[r.venue_id] = r.count; });
    }
    if (mine !== null) {
      state.goingByMe = new Set();
      state.todayCheckInCount = 0;
      mine.forEach(r => { state.goingByMe.add(r.venue_id); state.todayCheckInCount++; });
    }
  } catch(e) { console.warn('Check-in load failed', e); }
}

const CHECK_IN_DAILY_LIMIT = 5;

// ── Check-in write integrity ─────────────────────────────────────────
// Re-renders the check-in button, fire badge, and header counters from the
// current check-in state. Shared by the tap handler and the write-failure
// rollback so both paths render identically.
function syncGoingTonightUI(venueId, btn) {
  const count = state.goingCounts[venueId] || 0;
  const nowIn = state.goingByMe.has(venueId);
  if (btn) {
    btn.classList.toggle('going-active', nowIn);
    btn.classList.toggle('hot', nowIn || count >= 1);
    if (!nowIn && count < 1) btn.classList.remove('hot');
    btn.innerHTML = checkInBtnLabel(count, nowIn);
    // Trigger pop + ripple animation
    btn.classList.remove('checkin-anim');
    void btn.offsetWidth; // force reflow
    btn.classList.add('checkin-anim');
    setTimeout(() => btn.classList.remove('checkin-anim'), 500);
  }
  const badge = document.querySelector(`.card[data-id="${venueId}"] .fire-badge`);
  if (badge) {
    if (count >= 2) { badge.innerHTML = `${ICN.fire} ${count} here tonight`; badge.style.display = 'inline-flex'; }
    else badge.style.display = 'none';
  }
  // The venue sheet's own "N people checked in tonight" line (Sofia
  // 2026-11-24): rendered once from the open-time count and never
  // updated, so checking in (2→3) or removing (2→1) left the sheet
  // stating the old number — or still claiming "2 people" with one
  // left — while the button above it showed the truth. The element
  // exists only in the open sheet, and a check-in tap can only sync
  // for that sheet's venue while it is open, so a class query is safe.
  const gc = document.querySelector('.s-going-count');
  if (gc) {
    if (count >= 2) { gc.innerHTML = `${ICN.fire} ${count} people checked in tonight`; gc.style.display = ''; }
    else gc.style.display = 'none';
  }
  refreshCheckInCounters();
}

// Single-row existence check: distinguishes a genuinely failed check-in write
// from a lost response / cross-tab duplicate. The unique constraint on
// (user_id, venue_id, date) means the row can exist even when addCheckIn
// reported false (another tab won the race, or the response was lost).
async function _checkInRowExists(userId, venueId, date) {
  try {
    // Tri-state (Sofia 2026-11-24): true = row confirmed present,
    // false = row confirmed absent, null = the check itself FAILED.
    // PostgREST reports failures in `error` (it does not throw), so the
    // old destructure turned a failed check into a confident "absent" —
    // exactly backwards for the remove path, whose caller kept the
    // optimistic removal whenever this returned false. A network drop
    // fails the DELETE and this check together, so "unknown" must be
    // distinguishable from "gone".
    const { data, error } = await db.from('check_ins').select('id')
      .eq('user_id', userId).eq('venue_id', venueId).eq('date', date)
      .maybeSingle();
    if (error) return null;
    return !!data;
  } catch (e) { return null; }
}

// Undo the optimistic check-in UI when the write verifiably failed, so the
// button, counts, and badges match the DB instead of showing a phantom check-in.
function _rollbackCheckIn(venueId, btn) {
  state.goingByMe.delete(venueId);
  state.todayCheckInCount = Math.max(0, state.todayCheckInCount - 1);
  state.goingCounts[venueId] = Math.max(0, (state.goingCounts[venueId] || 1) - 1);
  syncGoingTonightUI(venueId, btn);
  showToast("Couldn't save your check-in — please try again");
}
// Per-venue in-flight guard for doGoingTonight: the handler is async and
// the button is never disabled, so a double-tap (or a card tap + sheet tap
// for the same venue) re-enters while the first write is still awaited. The
// second tap reads the OPTIMISTIC state and runs the opposite branch —
// add, then immediate remove — ending unchecked-in despite one intent, with
// the photo prompt still firing for the undone check-in.
const _checkinInFlight = new Set();
// The check-in write behind the optimistic sheet. Resolves true when the row
// is in the DB (or already was, via another tab). On a verified miss it rolls
// the optimistic state back and puts the open sheet into its retry state.
// submitCheckin awaits the same promise, so nothing posts against a
// check-in that never saved.
function _ckWrite(venueId, btn, today) {
  today = today || localDateKey();
  _ckSetState(venueId, 'saving');
  const p = (async () => {
    let landed = false;
    try {
      landed = await addCheckIn({ userId: currentUser.id, venueId, citySlug: state.city.slug, date: today });
    } catch (e) { landed = false; /* addCheckIn never rejects, but stay honest */ }
    if (landed || await _checkInRowExists(currentUser.id, venueId, today)) {
      // Row is in the DB: the full side-effect chain (feed, badges, Loops,
      // analytics) has fired.
      checkStreakAfterCheckIn();
      _trackFirstCheckin(venueId);
      _ckSetState(venueId, 'saved');
      creditCheckinSavings(venueId, today);
      return true;
    }
    _rollbackCheckIn(venueId, btn);
    _ckSetState(venueId, 'failed');
    return false;
  })();
  window._ckWritePromise = { venueId: String(venueId), p };
  return p;
}
// Reflect the write in the open sheet (only if it is for this venue).
function _ckSetState(venueId, st) {
  const ov = document.querySelector(`.ck-overlay[data-venue="${CSS.escape(String(venueId))}"]`);
  if (!ov) return;
  ov.dataset.ckState = st;
  const sub = ov.querySelector('.ck-venue-sub');
  const post = ov.querySelector('#checkinShareBtn');
  const title = ov.querySelector('.ck-head .cp-edit-title');
  if (title) title.textContent = st === 'failed' ? 'Not checked in yet' : 'Checked in';
  if (st === 'failed') {
    if (sub) sub.innerHTML = `<span class="ck-err-txt">Couldn't save your check-in</span><button type="button" class="ck-retry" onclick="_ckRetry('${_jsq(String(venueId))}')">Try again</button>`;
    if (post) post.disabled = true;
  } else if (sub && sub.dataset.ok) {
    sub.innerHTML = sub.dataset.ok;
    if (post && !window._ckSubmitting) { post.disabled = false; _updateCheckinShareLabel(); }
  }
}
// Retry from inside the sheet: re-apply the optimistic state and write again.
function _ckRetry(venueId) {
  if (!currentUser || state.goingByMe.has(venueId) || _checkinInFlight.has(venueId)) return;
  if (state.todayCheckInCount >= CHECK_IN_DAILY_LIMIT) { showToast(`You've hit the ${CHECK_IN_DAILY_LIMIT} check-in limit for today`); return; }
  _checkinInFlight.add(venueId);
  state.goingByMe.add(venueId);
  state.todayCheckInCount++;
  state.goingCounts[venueId] = (state.goingCounts[venueId] || 0) + 1;
  syncGoingTonightUI(venueId, null);
  _ckWrite(venueId, null).finally(() => { _checkinInFlight.delete(venueId); syncGoingTonightUI(venueId, null); });
}
async function doGoingTonight(venueId, btn) {
  if (!currentUser) { openAuth('signin', 'checkin'); return; }
  if (_checkinInFlight.has(venueId)) return;
  _checkinInFlight.add(venueId);
  try {
  const isCheckedIn = state.goingByMe.has(venueId);
  const today = localDateKey();
  if (isCheckedIn) {
    // Optimistic removal (mirrors the add path) — but roll the optimistic
    // state back when the row verifiably survived, so the UI can never claim
    // a removal the DB doesn't have. (Previously a failed DELETE still showed
    // "Check-in removed" and decremented counters while the check_ins row
    // persisted — the mirror image of the 2026-09-29 add-path divergence.)
    state.goingByMe.delete(venueId);
    state.todayCheckInCount = Math.max(0, state.todayCheckInCount - 1);
    state.goingCounts[venueId] = Math.max(0, (state.goingCounts[venueId] || 1) - 1);
    if(typeof haptic==='function')haptic('light');
    showToast('Check-in removed');
    syncGoingTonightUI(venueId, btn);
    let removed = false;
    try { removed = await removeCheckIn(currentUser.id, venueId, today); }
    catch (e) { removed = false; /* removeCheckIn never rejects, but stay honest */ }
    // A lost response can report failure after the DELETE landed server-side —
    // roll back unless the row is CONFIRMED gone (Sofia 2026-11-24: a
    // failed existence check returns null, not false — keeping the
    // optimistic removal on "unknown" claimed a removal the DB may not
    // have, and the check-in silently resurrected on the next load).
    if (!removed && (await _checkInRowExists(currentUser.id, venueId, today)) !== false) {
      state.goingByMe.add(venueId);
      state.todayCheckInCount++;
      state.goingCounts[venueId] = (state.goingCounts[venueId] || 0) + 1;
      syncGoingTonightUI(venueId, btn);
      showToast("Couldn't remove your check-in — please try again");
    }
  } else {
    if (state.todayCheckInCount >= CHECK_IN_DAILY_LIMIT) {
      showToast(`You've hit the ${CHECK_IN_DAILY_LIMIT} check-in limit for today`);
      return;
    }
    // Optimistic UI for snappiness — but the write below is awaited and the
    // optimistic state is rolled back if the row verifiably didn't land, so the
    // UI can never claim a check-in the DB doesn't have. (Previously the write
    // was fire-and-forget with errors swallowed: "Checked in!" showed while
    // nothing was persisted — the silent divergence behind the check-in KPI
    // undercounts.)
    state.goingByMe.add(venueId);
    state.todayCheckInCount++;
    state.goingCounts[venueId] = (state.goingCounts[venueId] || 0) + 1;
    if(typeof haptic==='function')haptic('medium');
    syncGoingTonightUI(venueId, btn);
    // Item 6 (2026-12-10): present the post-check-in sheet IMMEDIATELY, in the
    // same tap, showing "Checked in · just now". The write confirms in the
    // background (_ckWrite); a failure rolls the optimistic state back and
    // turns the sheet's status line into an inline retry, instead of the old
    // await-the-write + 600ms delay before anything appeared.
    maybeOpenPhotoCheckin(venueId);
    await _ckWrite(venueId, btn, today);
  }
  syncGoingTonightUI(venueId, btn);
  } finally {
    _checkinInFlight.delete(venueId);
  }
}

// ══════════════════════════════════════════════════════════
// VENUE SHEET "IS IT WORTH GOING NOW?" BLOCK (design overhaul item 3)
// Top of the venue sheet: happy-hour status + live countdown (deals[] window
// + days[], hhActive guards), today's deals, the people layer (user-attributed
// check-ins tonight + people you follow who are here — real rows only, honest
// empty states at zero), then ONE big Check-in and ONE Directions button.
// Hours, amenities, events, other-day deals, photos and reviews sit below.
// ══════════════════════════════════════════════════════════
// Time-bound deal lines that apply TODAY (line's own days, else the venue's
// days[] per the HH-days convention), the rest, and menu highlights.
function _vsDealsByDay(v) {
  const { timeBound, menu } = _splitDealsAndMenu(v.deals);
  const { day } = hhNow();
  const venueDays = (v.days || []).map(_hhDayName).filter(d => d >= 0);
  const today = [], other = [];
  for (const line of timeBound) {
    if (_NO_HH_RE.test(line)) continue;
    const ds = parseHHDays(String(line));
    const applies = ds ? ds.has(day) : (venueDays.length ? venueDays.includes(day) : true);
    (applies ? today : other).push(line);
  }
  return { today, other, menu };
}
const _VS_DAY_NAMES = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
function _vsStatusHTML(v) {
  const live = hhActive(v);
  if (live) {
    const end = _fmtHHClock((hhNow().min + live.remaining) % 1440);
    return `<div class="vs-status vs-status--live" data-vs-live="${v.id}"><span class="st-dot"></span><span class="vs-status-main">Happy hour on · ends ${end}</span><span class="vs-countdown" data-vs-count="${v.id}">${fmtHHRemaining(live.remaining)} left</span></div>`;
  }
  const next = hhNextStartToday(v);
  if (next !== null) {
    const inMin = next - hhNow().min;
    return `<div class="vs-status vs-status--soon"><span class="vs-status-main">Happy hour starts at ${_fmtHHClock(next)} today</span><span class="vs-countdown">in ${fmtHHRemaining(inMin)}</span></div>`;
  }
  if ((v.deals || []).some(l => typeof l === 'string' && _NO_HH_RE.test(l))) {
    return `<div class="vs-status vs-status--none"><span class="vs-status-main">No happy hour here</span></div>`;
  }
  const windows = parseHHWindows(v);
  if (!windows.length) return `<div class="vs-status vs-status--none"><span class="vs-status-main">No happy-hour times listed</span></div>`;
  const { day } = hhNow();
  const todayWins = windows.filter(w => w.days.has(day));
  // Next day (1..7 ahead) with a listed window → "Next: Thu 3pm".
  let nextTxt = '';
  for (let k = 1; k <= 7 && !nextTxt; k++) {
    const d = (day + k) % 7;
    const ws = windows.filter(w => w.days.has(d)).sort((a, b) => a.start - b.start);
    if (ws.length) nextTxt = `Next: ${k === 1 ? 'tomorrow' : _VS_DAY_NAMES[d]} ${_fmtHHClock(ws[0].start % 1440)}`;
  }
  const main = todayWins.length ? "Happy hour's over for today" : 'No happy hour today';
  return `<div class="vs-status vs-status--none"><span class="vs-status-main">${main}</span>${nextTxt ? `<span class="vs-countdown">${nextTxt}</span>` : ''}</div>`;
}
// Today's check-ins with a user attached (anonymous/demo rows never count),
// fetched once per city per minute and shared by every sheet open.
// Resolves to null when the read FAILED; the last good rows stay on the cache
// entry for _vsStaleCheckins, and the next call re-reads.
let _vsCheckinsCache = null; // { city, day, at, p, rows }
function _vsResetCheckinsCache() { if (_vsCheckinsCache) _vsCheckinsCache.at = 0; }
function _vsCityCheckins(citySlug) {
  const now = Date.now();
  if (_vsCheckinsCache && _vsCheckinsCache.city === citySlug && now - _vsCheckinsCache.at < 60000) return _vsCheckinsCache.p;
  const entry = { city: citySlug, day: localDateKey(), at: now, p: null, rows: _vsStaleCheckins(citySlug) };
  entry.p = (typeof fetchTodayCheckInsWithProfiles === 'function' ? fetchTodayCheckInsWithProfiles(citySlug) : Promise.resolve([]))
    .then(rows => {
      if (rows === null) { entry.at = 0; return null; }
      entry.rows = rows || [];
      return entry.rows;
    });
  _vsCheckinsCache = entry;
  return entry.p;
}
// Last good rows for this city tonight, or null. Never another city's or
// yesterday's.
function _vsStaleCheckins(citySlug) {
  const c = _vsCheckinsCache;
  return c && c.rows && c.city === citySlug && c.day === localDateKey() ? c.rows : null;
}
function _vsPeopleCountText(n, isMeIn) {
  if (isMeIn) return n > 1 ? `You and ${n - 1} other${n - 1 === 1 ? '' : 's'} checked in tonight` : "You're checked in here tonight";
  if (n > 0) return `${n} ${n === 1 ? 'person has' : 'people have'} checked in tonight`;
  return 'No one has checked in here tonight yet';
}
function _vsPeopleHTML(v) {
  return `<div class="vs-people" id="vs-people-${v.id}">
    <div class="vs-people-count" data-vs-people="${v.id}"><span class="vs-skel"></span></div>
    <div class="vs-friends" id="vs-friends-${v.id}"></div>
  </div>`;
}
// Fills the people layer after render: real user-attributed check-ins for
// this venue tonight, and which of them are people you follow.
async function _vsLoadPeople(v) {
  const countEl = document.querySelector(`[data-vs-people="${v.id}"]`);
  const friendsEl = document.getElementById(`vs-friends-${v.id}`);
  if (!countEl) return;
  const citySlug = v.city_slug || state.city?.slug;
  const [fresh, following] = await Promise.all([
    _vsCityCheckins(citySlug),
    currentUser && typeof getFollowing === 'function' ? getFollowing(currentUser.id) : Promise.resolve(undefined),
  ]);
  if (!document.body.contains(countEl)) return;
  const failed = fresh === null;
  const rows = failed ? _vsStaleCheckins(citySlug) : fresh;
  const retry = () => { countEl.innerHTML = '<span class="vs-skel"></span>'; _vsLoadPeople(v); };
  if (!rows) {
    // Failed with nothing to fall back on: never "No one has checked in".
    countEl.innerHTML = `${state.goingByMe.has(v.id) ? "You're checked in. Couldn't load who else is here." : "Couldn't load who's here tonight."} <button type="button" class="home-row-cta">Try again</button>`;
    countEl.classList.add('vs-people-count--zero');
    countEl.querySelector('button').onclick = retry;
    if (friendsEl) friendsEl.innerHTML = '';
    return;
  }
  const here = rows.filter(r => String(r.venue_id) === String(v.id) && r.user_id);
  const uniq = [...new Map(here.map(r => [r.user_id, r])).values()];
  const meInRows = !!currentUser && uniq.some(r => r.user_id === currentUser.id);
  // Stale rows can predate your own check-in (or its undo), so trust the
  // app's own state for you and the rows for everyone else.
  const isMeIn = state.goingByMe.has(v.id) || (!failed && meInRows);
  const n = failed ? uniq.length - (meInRows ? 1 : 0) + (isMeIn ? 1 : 0) : uniq.length;
  countEl.textContent = failed && !n ? 'No one had checked in at the last update' : _vsPeopleCountText(n, isMeIn);
  if (failed) {
    countEl.insertAdjacentHTML('beforeend', ' <span class="vs-stale">· couldn\'t refresh</span> <button type="button" class="home-row-cta">Try again</button>');
    countEl.querySelector('button').onclick = retry;
  }
  countEl.classList.toggle('vs-people-count--zero', !n);
  if (!friendsEl) return;
  if (!currentUser) {
    friendsEl.innerHTML = `<button type="button" class="home-row-cta" onclick="openAuth('signin','venue')">Sign in</button> to see when people you follow are here.`;
    return;
  }
  if (following === null) { friendsEl.innerHTML = ''; return; } // load failed: say nothing rather than "none"
  if (!following.length) { friendsEl.textContent = 'Follow friends to see when they’re here.'; return; }
  const fset = new Set(following.map(String));
  const friends = uniq.filter(r => fset.has(String(r.user_id)) && r.user_id !== currentUser.id);
  if (!friends.length) { friendsEl.textContent = failed ? '' : 'None of the people you follow are here tonight.'; return; }
  const names = friends.map(r => r.profiles?.display_name || 'Someone');
  const label = names.length === 1 ? `${names[0]} is here`
    : names.length === 2 ? `${names[0]} and ${names[1]} are here`
    : `${names[0]}, ${names[1]} and ${names.length - 2} more you follow are here`;
  friendsEl.innerHTML = `<div class="vs-friend-avatars">${friends.slice(0, 5).map(r =>
      `<button type="button" class="vs-friend" aria-label="${esc(r.profiles?.display_name || 'Profile')}" onclick="openPublicProfile('${r.user_id}')">${initialsAvatar(r.profiles?.display_name || '?', '', r.profiles?.avatar_emoji, r.profiles?.avatar_url)}</button>`).join('')}</div>`
    + `<span class="vs-friends-txt">${esc(label)}</span>`;
}
// Live countdown while a venue sheet is open (30s; stops when it closes).
let _vsTicker = null;
function _vsStartTicker() {
  if (_vsTicker) return;
  _vsTicker = setInterval(() => {
    const el = document.querySelector('#modalOverlay.open [data-vs-count]');
    if (!el) { clearInterval(_vsTicker); _vsTicker = null; return; }
    _hhNowAt = 0;
    const v = state.venues.find(x => String(x.id) === String(el.dataset.vsCount));
    const r = v && hhActive(v);
    if (r) el.textContent = `${fmtHHRemaining(r.remaining)} left`;
    else { const box = el.closest('.vs-status'); if (box && v) box.outerHTML = _vsStatusHTML(v); }
  }, 30000);
}
function _vsNowBlockHTML(v, isMeIn, checkInCount) {
  const { today } = _vsDealsByDay(v);
  const ev = tonightEvent(v);
  return `<section class="vs-now" aria-label="Right now at ${esc(v.name)}">
    ${_vsStatusHTML(v)}
    ${_vsSavingsHTML(v)}
    ${ev ? `<div class="st-chips vs-ev"><span class="st-chip st-chip--tonight">Tonight · ${esc(ev.type)}${ev.start ? ' ' + ev.start : ''}</span></div>` : ''}
    ${today.length ? `<div class="vs-label">Today's deals</div><ul class="vs-deals">${today.slice(0, 5).map(d => `<li>${esc(d)}</li>`).join('')}</ul>${today.length > 5 ? `<div class="vs-more-note">+${today.length - 5} more below</div>` : ''}` : `<div class="vs-deals-empty">No deals listed for today.</div>`}
    ${v.promo_code ? `
    <div class="modal-promo vs-promo">
      <div class="modal-promo-inner" onclick="copyPromo('${_jsq(v.promo_code)}',this)">
        <div class="modal-promo-left">
          <span class="modal-promo-label">Promo Code</span>
          <span class="modal-promo-code">${esc(v.promo_code)}</span>
          ${v.promo_description ? `<span class="modal-promo-desc">${esc(v.promo_description)}</span>` : ''}
        </div>
        <span class="modal-promo-copy">${icn('copy',14)} Copy</span>
      </div>
    </div>` : ''}
    ${_vsPeopleHTML(v)}
    <div class="vs-ctas">
      <button type="button" class="modal-checkin-cta vs-checkin" data-vid="${v.id}" onclick="doGoingTonight('${v.id}', this)">${checkInBtnLabel(checkInCount, isMeIn)}</button>
      <button type="button" class="vs-directions" onclick="getDirections(${v.lat || 'null'}, ${v.lng || 'null'}, '${esc((v.name || '').replace(/'/g, "\\'"))}', '${v.id}')">${icn('map',18)} Directions</button>
    </div>
  </section>`;
}

// Below-the-fold deals: today's overflow (beyond the 5 shown up top),
// other days' specials, and menu highlights.
function _vsLaterDealsHTML(v) {
  const { today, other, menu } = _vsDealsByDay(v);
  const rest = today.slice(5).concat(other);
  let html = '';
  if (rest.length) html += `<div class="modal-section-label">${today.length > 5 ? 'More deals' : 'Other days'}</div>` + rest.map(_dealItemHTML).join('');
  if (menu.length) html += `<div class="modal-section-label"${rest.length ? ' style="margin-top:14px"' : ''}>Menu Highlights</div>` + menu.map(_dealItemHTML).join('');
  return html;
}
function checkInBtnLabel(count, isIn) {
  if (isIn) return count > 1 ? `${ICN.pin} You + ${count - 1} here` : `${ICN.pin} You're here!`;
  if (state.todayCheckInCount >= CHECK_IN_DAILY_LIMIT) return `${icn('hand',14)} Limit reached for today`;
  return count > 0 ? `${ICN.fire} ${count} here — join?` : `${ICN.pin} Check In`;
}

function refreshCheckInCounters() {
  // Verbose label buttons (modal hero CTA + legacy ones)
  document.querySelectorAll('.going-btn, .vcard-checkin-btn, .modal-checkin-cta').forEach(btn => {
    const card = btn.closest('[data-id]');
    const vid = card?.dataset.id || btn.dataset.vid;
    if (!vid) return;
    const count = state.goingCounts[vid] || 0;
    const isIn = state.goingByMe.has(vid);
    btn.classList.toggle('going-active', isIn);
    btn.classList.toggle('hot', isIn || count >= 1);
    if (!isIn && count < 1) btn.classList.remove('hot');
    btn.innerHTML = checkInBtnLabel(count, isIn);
  });
  // Venue sheet people line (item 3): re-read real rows after a check-in.
  document.querySelectorAll('#modalOverlay.open [data-vs-people]').forEach(el => {
    const v = state.venues.find(x => String(x.id) === String(el.dataset.vsPeople));
    if (v) { _vsResetCheckinsCache(); _vsLoadPeople(v); }
  });
  // Simple label buttons (in-card buttons): hero/compact/std
  document.querySelectorAll('.card-hero-going-btn, .card-std-checkin, .card-compact-checkin').forEach(btn => {
    const card = btn.closest('[data-id]');
    const vid = card?.dataset.id || btn.dataset.vid;
    if (!vid) return;
    const isIn = state.goingByMe.has(vid);
    btn.classList.toggle('joined', isIn);
    btn.textContent = isIn ? '✓ Checked In' : '+ Check In';
  });
}

// ── PUBLIC PROFILE ──────────────────────────────────────
let _pubProfileSeq = 0;
async function openPublicProfile(userId) {
  // If we're navigating out of the full-screen photo viewer (e.g. a tagged-name
  // tap), close it first so the profile isn't hidden behind it (z-index:10000).
  if (document.getElementById('immersiveViewer')?.classList.contains('imv--open')) closeImmersiveViewer();
  if (userId === currentUser?.id) { openProfile(); return; }
  // Paint a skeleton FIRST (same shape as the real header) so the page slides
  // in with layout reserved — a bare "Loading…" text that swaps for full
  // content mid-transition is what produced the double-paint/jump glitch.
  const content = document.getElementById('pubProfileContent');
  if (content) content.innerHTML = _profileSkeletonHTML();
  document.getElementById('pubProfileTitle').textContent = 'Profile';
  openSubPage('pubProfilePage');
  const seq = ++_pubProfileSeq;
  await renderPublicProfile(userId, seq);
}

async function renderPublicProfile(userId, seq) {
  state.viewingProfileUserId = userId;
  // Privacy first (Item 8): a private profile's check-ins, follows, reviews
  // and saves are never fetched for a viewer who may not see them. The
  // profile read is the gate; everything else loads only after it.
  const profile = await fetchPublicProfile(userId);
  if (!profile) {
    if (seq !== undefined && seq !== _pubProfileSeq) return;
    document.getElementById('pubProfileContent').innerHTML = `<div style="text-align:center;padding:40px;color:var(--muted)">This profile is private.</div>`;
    return;
  }
  const [reviews, checkIns, badges, favItems, amIFollowing, following, followers] = await Promise.all([
    fetchMyReviews(userId),
    fetchAllCheckIns(userId),
    getUserBadges(userId),
    getFavoriteItems(userId),
    currentUser ? isFollowing(currentUser.id, userId) : Promise.resolve(false),
    getFollowing(userId).then(r => r || []),
    getFollowers(userId).then(r => r || []),
  ]);

  // Load-failure gate (Sofia 2026-11-03): same masquerade as renderProfile —
  // a rejected read must not render as an empty-but-real public profile.
  if (reviews === null || checkIns === null || badges === null || favItems === null) {
    if (seq !== undefined && seq !== _pubProfileSeq) return;
    document.getElementById('pubProfileContent').innerHTML = `<div style="text-align:center;padding:40px;color:var(--muted)">Couldn't load this profile — check your connection.<div style="margin-top:14px"><button class="list-create-btn" onclick="openPublicProfile('${userId}')">Retry</button></div></div>`;
    return;
  }
  if (!profile) {
    if (seq !== undefined && seq !== _pubProfileSeq) return; // superseded by a newer profile open
    document.getElementById('pubProfileContent').innerHTML = `<div style="text-align:center;padding:40px;color:var(--muted)">This profile is private.</div>`;
    return;
  }
  if (seq !== undefined && seq !== _pubProfileSeq) return; // superseded — don't paint stale content

  const allItems = [...state.venues, ...state.events];
  // Build the favorites Set ONCE (was rebuilding inside .filter() — O(n × m))
  const favSet = new Set((favItems || []).map(f => String(f.item_id)));
  const favSpots = allItems.filter(v => favSet.has(String(v.id)));
  const recentCheckIns = checkIns.slice(0, 30);
  const reviewerName = reviews.length ? (reviews[0].name || null) : null;
  const displayName = profile.display_name || reviewerName || 'Spotd User';

  // Update header title
  document.getElementById('pubProfileTitle').textContent = displayName;

  document.getElementById('pubProfileContent').innerHTML = `
    ${_pfHeaderHTML({
      own: false, userId, profile, displayName,
      stats: { checkins: checkIns.length, reviews: reviews.length, following: following.length, followers: followers.length },
      badges,
      actionsHTML: currentUser && currentUser.id !== userId ? `
        <button type="button" class="pfb pfb--primary pub-follow-btn ${amIFollowing ? 'following' : ''}" id="pub-follow-btn"
          onclick="toggleFollowUser('${userId}', this)">${amIFollowing ? '✓ Following' : '+ Follow'}</button>
        <button type="button" class="pfb pfb--secondary" onclick="dmOpenFromProfile('${userId}', '${_jsq(displayName)}')">${ICN.comment} Message</button>` : '',
    })}

    <div class="pf-tabs" id="pub-pf-tabs">
      <div class="pf-tabs-inner">
        <button class="pf-tab on" onclick="switchPubTab('checkins', this)">Check-ins</button>
        <button class="pf-tab" onclick="switchPubTab('reviews', this)">Reviews</button>
        <button class="pf-tab" onclick="switchPubTab('favorites', this)">Saved</button>
        <button class="pf-tab" onclick="switchPubTab('tagged', this)">Tagged</button>
      </div>
    </div>

    <div class="pf-content">
      <div id="pub-tab-checkins">
        ${recentCheckIns.length ? recentCheckIns.map(c => {
          const v = allItems.find(x => String(x.id) === String(c.venue_id));
          return `<div class="pf-row"${v ? ` onclick="closeSubPage('pubProfilePage');openModal('${c.venue_id}','venue')"` : ''}>
            ${_pfThumbHTML(c.venue_id, v, _PF_PIN)}
            <div class="pf-row-body">
              <div class="pf-row-name"${!v && !c.venue_name ? ' data-pf-unknown-name' : ''}>${v ? esc(v.name) : esc(c.venue_name || 'A spot')}</div>
              <div class="pf-row-meta">${c.neighborhood || ''} · ${fmtDate(c.created_at || c.date)}</div>
              ${c.note ? `<div class="pf-row-note">"${esc(c.note)}"</div>` : ''}
            </div>
          </div>`;
        }).join('') : '<div class="pf-empty"><div class="pf-empty-icon">📍</div>No check-ins yet</div>'}
      </div>
      <div id="pub-tab-reviews" style="display:none">
        ${reviews.length ? reviews.map(r => {
          const item = allItems.find(x => String(x.id) === String(r.venue_id || r.event_id));
          return `<div class="pf-row"${item ? ` onclick="closeSubPage('pubProfilePage');openModal('${r.venue_id||r.event_id}','${r.venue_id?'venue':'event'}')"` : ''}>
            ${_pfThumbHTML(r.venue_id, item, _PF_STAR)}
            <div class="pf-row-body">
              <div class="pf-row-name"${item ? '' : ' data-pf-unknown-name'}>${item ? esc(item.name) : 'A spot'}</div>
              <div class="pf-row-meta">${starHTML(r.rating,5,11)} · ${fmtDate(r.created_at)}</div>
              ${r.text ? `<div class="pf-row-note">"${esc(r.text)}"</div>` : ''}
            </div>
          </div>`;
        }).join('') : '<div class="pf-empty"><div class="pf-empty-icon">⭐</div>No reviews yet</div>'}
      </div>
      <div id="pub-tab-favorites" style="display:none">
        ${favSpots.length ? favSpots.map(v => `
          <div class="pf-row" onclick="closeSubPage('pubProfilePage');openModal('${v.id}','${v.event_type?'event':'venue'}')">
            ${_pfThumbHTML(v.event_type ? null : v.id, v, _PF_BOOKMARK)}
            <div class="pf-row-body">
              <div class="pf-row-name">${esc(v.name)}</div>
              <div class="pf-row-meta">${esc(v.neighborhood||'')} · ${esc(v.hours||'')}</div>
            </div>
          </div>`).join('') : '<div class="pf-empty"><div class="pf-empty-icon">🔖</div>No saved spots</div>'}
      </div>
      <div id="pub-tab-tagged" style="display:none">
        <div id="pubTaggedGrid">${_tileSkeletonHTML(6)}</div>
      </div>
    </div>`;
  const _pubRoot = document.getElementById('pubProfileContent');
  requestAnimationFrame(() => _pfFitBadges(_pubRoot));
  _pfHydrateThumbs(_pubRoot);
}

async function loadPubTaggedPosts(userId) {
  const grid = document.getElementById('pubTaggedGrid');
  if (!grid) return;
  grid.innerHTML = _tileSkeletonHTML(6);
  const rows = await fetchTaggedPostsForUser(userId, 60);
  // A different profile opened while this read was in flight: don't paint it here.
  if (state.viewingProfileUserId !== userId || !grid.isConnected) return;
  // null = the read FAILED — never show "not tagged" for a failed read.
  if (rows === null) { grid.innerHTML = _pfErrorHTML('tagged photos', `loadPubTaggedPosts('${userId}')`); return; }
  if (!rows.length) {
    grid.innerHTML = `<div class="pf-empty"><div class="pf-empty-icon">📷</div>Not tagged in any photos yet.</div>`;
    return;
  }
  grid.innerHTML = `<div class="pf-tagged-grid">${rows.map(r => {
    const photo = r.post.photo_url || (Array.isArray(r.post.media_urls) ? r.post.media_urls[0] : '') || '';
    const tagger = r.tagger?.display_name || 'Someone';
    const venue  = r.venue?.name || '';
    const safeUrl = (photo || '').replace(/'/g, "\\'");
    return `
      <button type="button" class="pf-tagged-tile" onclick="openTaggedPhoto('${r.post.id}')">
        ${photo ? `<img loading="lazy" decoding="async" src="${safeUrl}" alt="${esc(venue || 'Photo')}">` : '<div class="pf-tagged-placeholder">📷</div>'}
        <div class="pf-tagged-meta">
          <span class="pf-tagged-by">${esc(tagger)}</span>
          ${venue ? `<span class="pf-tagged-venue">${esc(venue)}</span>` : ''}
        </div>
      </button>`;
  }).join('')}</div>`;
}

function switchPubTab(tab, btn) {
  if(typeof haptic==='function')haptic('light');
  const tabs = document.getElementById('pub-pf-tabs');
  if (!tabs) return;
  // Hide all tab content within the pub profile
  ['checkins','reviews','favorites','tagged'].forEach(t => {
    const el = document.getElementById('pub-tab-' + t);
    if (el) el.style.display = 'none';
  });
  document.getElementById('pub-tab-' + tab).style.display = 'block';
  tabs.querySelectorAll('.pf-tab').forEach(b => b.classList.remove('on'));
  if (btn) { btn.classList.add('on'); btn.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' }); }
  if (tab === 'tagged' && state.viewingProfileUserId) loadPubTaggedPosts(state.viewingProfileUserId);
}

async function toggleFollowUser(userId, btn) {
  if (!currentUser) { openAuth('signin', 'follow'); return; }
  if(typeof haptic==='function')haptic('light');
  const isFollowing = btn.classList.contains('following');
  if (isFollowing) {
    const ok = await unfollowUser(currentUser.id, userId);
    if (!ok) { showToast('Could not unfollow — try again'); return; }
    state._following?.delete(userId);
    btn.classList.remove('following');
    btn.textContent = '+ Follow';
    showToast('Unfollowed');
  } else {
    const ok = await followUser(currentUser.id, userId);
    if (!ok) { showToast('Could not follow — try again'); return; }
    state._following?.add(userId);
    btn.classList.add('following');
    btn.textContent = '✓ Following';
    showToast('Following!');
    await checkAndAwardBadges(currentUser.id);
  }
  refreshFollowStats();
}

// ── ACTIVITY FEED OVERLAY ──────────────────────────────
async function openActivityFeed() {
  if (!currentUser) { openAuth('signin'); return; }
  document.getElementById('feedContent').innerHTML = `
    <div class="feed-header">
      <button class="feed-tab-btn active" id="ftab-following" onclick="switchFeedTab('following',this)">Following</button>
      <button class="feed-tab-btn" id="ftab-mine" onclick="switchFeedTab('mine',this)">My Activity</button>
    </div>
    <div id="feedRows"><div style="text-align:center;padding:40px;color:var(--muted)">Loading…</div></div>`;
  openSubPage('feedPage');
  await loadFeedTab('following');
}

async function switchFeedTab(tab, btn) {
  document.querySelectorAll('.feed-tab-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  document.getElementById('feedRows').innerHTML = `<div style="text-align:center;padding:32px;color:var(--muted)">Loading…</div>`;
  await loadFeedTab(tab);
}

async function loadFeedTab(tab) {
  const allItems = [...state.venues, ...state.events];
  let activities = [];
  let profileMap = {};

  if (tab === 'following') {
    const following = await getFollowing(currentUser.id);
    // null = the follows read FAILED (db.js, Sofia 2026-11-24): say so
    // instead of painting the genuine-empty "Follow people to see their
    // check-ins" state at a user who already follows people.
    if (following === null) {
      document.getElementById('feedRows').innerHTML = `
        <div class="pub-empty" style="padding:40px 16px">
          <div style="font-weight:600;margin-bottom:8px">Couldn't load your feed</div>
          <div style="color:var(--muted);font-size:13px">Please try again in a moment</div>
        </div>`;
      return;
    }
    if (!following.length) {
      document.getElementById('feedRows').innerHTML = `
        <div class="pub-empty" style="padding:40px 16px">
          <div style="margin-bottom:12px">${icn('wave',32)}</div>
          <div style="font-weight:600;margin-bottom:8px">No activity yet</div>
          <div style="color:var(--muted);font-size:13px">Follow people to see their check-ins & reviews here</div>
          <button class="profile-action-btn" style="margin-top:16px;max-width:180px" onclick="closeSubPage('feedPage');openFindPeople()">${ICN.search} Find People</button>
        </div>`;
      return;
    }
    activities = await fetchActivityFeed([...following]);
    const uids = [...new Set(activities.map(a => a.user_id).filter(Boolean))];
    if (uids.length) {
      const { data } = await db.from('profiles').select('id, display_name, avatar_emoji, avatar_url').in('id', uids);
      (data || []).forEach(p => { profileMap[p.id] = p; });
    }
  } else {
    activities = await fetchUserActivity(currentUser.id, 40);
    profileMap[currentUser.id] = { display_name: 'You' };
  }

  // null = the activity read FAILED (db.js, Sofia 2026-11-07) — do not
  // paint it as a genuinely empty history. Offer a retry of the same tab.
  // (tab is an internal 'following' | 'mine' constant, safe to interpolate.)
  if (activities === null) {
    document.getElementById('feedRows').innerHTML = `
      <div class="pub-empty" style="padding:40px 16px">
        <div style="font-weight:600;margin-bottom:8px">Couldn't load activity</div>
        <div style="color:var(--muted);font-size:13px">Something went wrong loading the feed. Try again.</div>
        <button class="profile-action-btn" style="margin-top:16px;max-width:180px" onclick="loadFeedTab('${tab}')">Retry</button>
      </div>`;
    return;
  }

  if (!activities.length) {
    document.getElementById('feedRows').innerHTML = `<div class="pub-empty">No activity yet</div>`;
    return;
  }

  const activityLabel = (a) => {
    if (a.activity_type === 'check_in') return 'checked in at <strong>' + esc(a.venue_name||'a spot') + '</strong>';
    if (a.activity_type === 'review') return 'reviewed <strong>' + esc(a.venue_name||'a spot') + '</strong>';
    if (a.activity_type === 'favorite') return 'saved <strong>' + esc(a.venue_name||'a spot') + '</strong>';
    if (a.activity_type === 'badge') { const def = BADGE_DEFS[a.meta?.badge_key]||{}; return 'earned ' + icn(def.icon||'medal',14) + ' <strong>' + (def.label||'a badge') + '</strong>'; }
    return 'was active';
  };

  document.getElementById('feedRows').innerHTML = activities.map(a => {
    const p = profileMap[a.user_id] || {};
    const isMe = a.user_id === currentUser.id;
    const name = isMe ? 'You' : (p.display_name || 'Someone');
    const feedAvatarHtml = initialsAvatar(name, '', p.avatar_emoji, p.avatar_url);
    const venue = a.venue_id ? allItems.find(x => String(x.id) === String(a.venue_id)) : null;
    const clickable = !!venue;
    const venueClick = clickable ? ' onclick="closeSubPage(\'feedPage\');openModal(\''+a.venue_id+'\',\'venue\')"' : '';
    const avatarClick = !isMe ? ' onclick="event.stopPropagation();closeSubPage(\'feedPage\');openPublicProfile(\''+a.user_id+'\')"' : '';
    const nameClick   = !isMe ? ' onclick="event.stopPropagation();closeSubPage(\'feedPage\');openPublicProfile(\''+a.user_id+'\')"' : '';
    return '<div class="feed-row' + (clickable ? ' feed-row--link' : '') + '"' + venueClick + '>'
      + '<div class="feed-avatar' + (!isMe ? ' feed-avatar--link' : '') + '"' + avatarClick + '>' + feedAvatarHtml + '</div>'
      + '<div class="feed-body">'
      + '<div class="feed-text"><span class="feed-name' + (!isMe ? ' feed-name--link' : '') + '"' + nameClick + '>' + esc(name) + '</span> ' + activityLabel(a) + '</div>'
      + '<div class="feed-meta">' + (a.neighborhood ? ICN.pin + ' ' + esc(a.neighborhood) + ' · ' : '') + fmtDate(a.created_at) + '</div>'
      + (a.meta?.note ? '<div class="pub-activity-note">"' + esc(a.meta.note) + '"</div>' : '')
      + '</div></div>';
  }).join('');
}

// ── LEADERBOARD ────────────────────────────────────────
async function openLeaderboard() {
  document.getElementById('leaderboardContent').innerHTML = `<div style="text-align:center;padding:40px;color:var(--muted)">Loading…</div>`;
  openSubPage('leaderboardPage');

  const today = new Date();
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1).toISOString().slice(0,10);

  // Fetch this month's check-ins with profile info
  try {
    const { data, error } = await db.from('check_ins')
      .select('user_id, venue_id')
      .gte('created_at', monthStart)
      .eq('city_slug', state.city?.slug || 'san-diego');
    // A failed read resolves { data: null, error } and never throws, so
    // the try/catch below could not see it: the tally ran over [] and
    // painted "No check-ins yet this month — be first!" in a city with
    // check-ins (Sofia 2026-11-26). Throw it into the existing failure
    // state instead.
    if (error) throw error;

    // Tally per user
    const userMap = {};
    (data || []).forEach(row => {
      const uid = row.user_id;
      if (!userMap[uid]) userMap[uid] = { count: 0, venues: new Set() };
      userMap[uid].count++;
      if (row.venue_id) userMap[uid].venues.add(row.venue_id);
    });

    // Fetch profiles for ranked users
    const rankedUids = Object.keys(userMap);
    let profileMap = {};
    if (rankedUids.length) {
      const { data: profiles } = await db.from('profiles').select('id, display_name, avatar_emoji, avatar_url').in('id', rankedUids);
      (profiles || []).forEach(p => { profileMap[p.id] = p; });
    }

    const ranked = Object.entries(userMap)
      .map(([uid, u]) => ({ uid, count: u.count, venues: u.venues.size }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 20);

    const medals = ['🥇','🥈','🥉'];
    const monthName = today.toLocaleString('default', { month: 'long' });

    document.getElementById('leaderboardContent').innerHTML =
      '<div class="s-name" style="font-size:20px;margin-bottom:4px">' + icn('trophy',20) + ' Leaderboard</div>'
      + '<div style="color:var(--muted);font-size:13px;margin-bottom:20px">' + monthName + ' · Most check-ins in ' + (state.city?.name || 'your city') + '</div>'
      + (!ranked.length ? '<div class="pub-empty">No check-ins yet this month — be first!</div>'
      : ranked.map((u, i) => {
          const p = profileMap[u.uid] || {};
          const isMe = u.uid === currentUser?.id;
          const lbClick = !isMe ? ' onclick="closeSubPage(\'leaderboardPage\');openPublicProfile(\''+u.uid+'\')" style="cursor:pointer"' : '';
          return '<div class="leaderboard-row"' + lbClick + '>'
            + '<div class="lb-rank">' + (medals[i] || '#' + (i+1)) + '</div>'
            + '<div class="lb-avatar">' + initialsAvatar(isMe ? 'You' : (p.display_name || 'Spotd User'), '', p.avatar_emoji, p.avatar_url) + '</div>'
            + '<div class="lb-info"><div class="lb-name">' + (isMe ? 'You' : esc(p.display_name || 'Spotd User')) + '</div>'
            + '<div class="lb-meta">' + u.venues + ' venue' + (u.venues !== 1 ? 's' : '') + '</div></div>'
            + '<div class="lb-count">' + u.count + ' <span style="font-size:11px;font-weight:500;opacity:.6">check-ins</span></div>'
            + '</div>';
        }).join(''));
  } catch(e) {
    document.getElementById('leaderboardContent').innerHTML = `<div class="pub-empty">Could not load leaderboard<br><button class="profile-action-btn" style="margin-top:12px;max-width:180px" onclick="openLeaderboard()">Retry</button></div>`;
  }
}

// ── REQUEST A VENUE ────────────────────────────────────
function openRequestVenue() {
  const areas = [...new Set(state.venues.map(v => v.neighborhood).filter(Boolean))].sort();
  document.getElementById('requestContent').innerHTML = `
    <div class="s-tag hh">Request a Venue</div>
    <div class="s-name" style="font-size:22px;margin-bottom:4px">Know a great spot?</div>
    <p style="font-size:13px;color:var(--muted);margin-bottom:20px;line-height:1.6">Tell us about a venue you'd like to see on Spotd. We'll review it and add it if it's a fit.</p>
    <div class="field-group">
      <div class="field-label">Venue name *</div>
      <input class="field" id="req-name" type="text" placeholder="e.g. The Tipsy Crow" autocomplete="off">
    </div>
    <div class="field-group">
      <div class="field-label">Neighborhood</div>
      ${areas.length
        ? `<select class="field" id="req-neighborhood">
            <option value="">Select a neighborhood...</option>
            ${areas.map(a => `<option value="${esc(a)}">${esc(a)}</option>`).join('')}
            <option value="__other__">Other / Not sure</option>
          </select>`
        : `<input class="field" id="req-neighborhood" type="text" placeholder="e.g. Gaslamp Quarter">`
      }
    </div>
    <div class="field-group">
      <div class="field-label">Why should we add it?</div>
      <textarea class="field" id="req-reason" rows="3" placeholder="Great happy hour deals, hidden gem, friend works there..."></textarea>
    </div>
    <div id="req-msg" style="display:none;font-size:13px;padding:10px 14px;border-radius:8px;margin-bottom:12px"></div>
    <button class="btn-submit" id="req-btn" onclick="submitVenueRequest()" style="width:100%">Submit Request</button>
    <p style="font-size:11px;color:var(--muted);text-align:center;margin-top:12px">We review all requests manually — usually within a few days.</p>
  `;
  openOverlay('requestOverlay');
}

function closeRequestVenue(e) {
  if (e && e.target !== document.getElementById('requestOverlay')) return;
  closeOverlay('requestOverlay');
}

async function submitVenueRequest() {
  const name = document.getElementById('req-name')?.value.trim();
  const rawNeighborhood = document.getElementById('req-neighborhood')?.value || '';
  const neighborhood = rawNeighborhood === '__other__' ? '' : rawNeighborhood;
  const reason = document.getElementById('req-reason')?.value.trim();
  const msg = document.getElementById('req-msg');
  const btn = document.getElementById('req-btn');

  if (!name) {
    msg.style.display = 'block';
    msg.style.background = 'rgba(200,80,60,0.08)';
    msg.style.border = '1px solid rgba(200,80,60,0.2)';
    msg.style.color = 'rgba(200,80,60,0.85)';
    msg.textContent = 'Please enter a venue name.';
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Submitting…';

  const { error } = await submitVenueRequestToDB({
    venue_name: name,
    neighborhood: neighborhood || null,
    reason: reason || null,
    city_slug: state.city?.slug || null,
    user_id: currentUser?.id || null,
    user_email: currentUser?.email || null,
    source: 'user_form',
  });

  if (error) {
    btn.disabled = false;
    btn.textContent = 'Submit Request';
    msg.style.display = 'block';
    msg.style.background = 'rgba(200,80,60,0.08)';
    msg.style.border = '1px solid rgba(200,80,60,0.2)';
    msg.style.color = 'rgba(200,80,60,0.85)';
    msg.textContent = 'Something went wrong. Please try again.';
    return;
  }

  document.getElementById('requestContent').innerHTML = `
    <div style="text-align:center;padding:32px 16px">
      <div style="margin-bottom:16px">${icn('party',48)}</div>
      <div class="s-name" style="font-size:22px;margin-bottom:8px">Request sent!</div>
      <p style="font-size:14px;color:var(--muted);line-height:1.6">Thanks for the tip. We'll review <strong style="color:var(--text)">${esc(name)}</strong> and add it to Spotd if it's a great fit.</p>
      <button class="btn-sec" style="margin:24px auto 0;display:flex" onclick="closeOverlay('requestOverlay')">Close</button>
    </div>
  `;
}

// ══════════════════════════════════════════════
// WAVE 2: Streaks · Deal Alerts · Tag a Friend
// ══════════════════════════════════════════════

// ── STREAKS ────────────────────────────────────────────
function computeCurrentStreak(checkIns) {
  if (!checkIns.length) return 0;

  // Convert each check-in date to an ISO year-week string "YYYY-WW"
  // Uses ISO 8601 week (Monday start, Thursday determines the year)
  function toIsoWeek(dateStr) {
    const d = new Date(dateStr);
    const day = d.getDay() || 7; // Sunday=0 → 7
    const thu = new Date(d); thu.setDate(d.getDate() + 4 - day);
    const jan1 = new Date(thu.getFullYear(), 0, 1);
    const week = Math.ceil(((thu - jan1) / 86400000 + 1) / 7);
    return `${thu.getFullYear()}-${String(week).padStart(2, '0')}`;
  }

  const weekSet = new Set(checkIns.map(c => toIsoWeek(c.date || c.created_at)));
  const weeks = [...weekSet].sort().reverse(); // most recent first

  const currentWeek = toIsoWeek(new Date().toISOString());
  const lastWeek    = toIsoWeek(new Date(Date.now() - 7 * 86400000).toISOString());

  // Streak only counts if they checked in this week or last week
  if (weeks[0] !== currentWeek && weeks[0] !== lastWeek) return 0;

  let streak = 1;
  for (let i = 1; i < weeks.length; i++) {
    const [y1, w1] = weeks[i - 1].split('-').map(Number);
    const [y2, w2] = weeks[i].split('-').map(Number);
    // Consecutive: same year and w1-w2===1, or year boundary (w1=1, w2=52or53)
    const consecutive = (y1 === y2 && w1 - w2 === 1)
      || (y1 - y2 === 1 && w1 === 1 && w2 >= 52);
    if (consecutive) streak++;
    else break;
  }
  return streak;
}

async function checkStreakAfterCheckIn() {
  if (!currentUser) return;
  try {
    const checkIns = await fetchAllCheckIns(currentUser.id);
    const streak = computeCurrentStreak(checkIns || []);
    if (streak >= 2) showStreakCelebration(streak);
  } catch(e) {}
}

function showStreakCelebration(streak) {
  // Only celebrate on milestones to avoid being annoying every single week
  const milestones = { 2:'2 weeks in a row', 3:'3-week streak', 4:'4-week streak', 8:'8-week streak' };
  const label = milestones[streak] || (streak % 4 === 0 ? `${streak}-week streak!` : null);
  if (!label) return;

  // Remove any existing banner
  document.querySelectorAll('.streak-banner').forEach(b => b.remove());
  const banner = document.createElement('div');
  banner.className = 'streak-banner';
  banner.innerHTML = `${ICN.fire} ${label} — you're on a roll!`;
  document.body.appendChild(banner);
  setTimeout(() => banner.remove(), 3800);
}

// ── DEAL ALERTS (venue follows) ────────────────────────
async function toggleVenueFollow(venueId, venueName, btn) {
  if (!currentUser) { openAuth('signin', 'follow'); return; }
  const currently = btn.classList.contains('following');
  btn.disabled = true;
  if (currently) {
    const ok = await unfollowVenue(currentUser.id, venueId);
    btn.disabled = false;
    if (!ok) { showToast('Could not unfollow — try again'); return; }
    btn.classList.remove('following');
    btn.innerHTML = '<span class="s-btn-icon">' + ICN.bell + '</span>';
    showToast(`Unfollowed ${venueName}`);
  } else {
    const ok = await followVenue(currentUser.id, venueId);
    btn.disabled = false;
    if (!ok) { showToast('Could not follow — try again'); return; }
    btn.classList.add('following');
    btn.innerHTML = '<span class="s-btn-icon">' + ICN.bell + '</span>';
    showToast(`Following ${venueName} — you'll be notified of new deals`);
  }
  btn.disabled = false;
}

// ── TAG A FRIEND ────────────────────────────────────────
async function maybeOpenTagFriends(venueId) {
  if (!currentUser) { _tryPushPromptAfterCheckin(); return; }
  // Only show if user follows at least one person
  const followingIds = await getFollowing(currentUser.id);
  if (!followingIds?.length) { _tryPushPromptAfterCheckin(); return; }
  const venue = state.venues.find(x => String(x.id) === String(venueId));
  openTagFriends(venueId, venue?.name || 'this spot', followingIds);
}

// Show the push opt-in after the entire check-in flow (photo → tag) finishes
function _tryPushPromptAfterCheckin() {
  if (typeof promptPushIfAppropriate === 'function') {
    setTimeout(() => promptPushIfAppropriate(), 500);
  }
}

async function openTagFriends(venueId, venueName, followingIds) {
  const el = document.getElementById('tagFriendsContent');
  if (!el) return;

  el.innerHTML = `<div class="tag-prompt-title">Who'd you go with?</div>
    <div class="tag-prompt-sub">Tap friends to tag them at ${esc(venueName)} — they'll see it in their feed.</div>
    <div class="tag-friends-grid" id="tagFriendsGrid">
      <div style="color:var(--muted);font-size:13px">Loading friends…</div>
    </div>
    <div class="tag-friends-hint" id="tagFriendsHint" style="display:none"></div>
    <button class="tag-skip-btn" id="tagFriendsDoneBtn"
      onclick="finishOpenTagFriends()">Skip</button>`;

  openOverlay('tagFriendsOverlay');
  window._openTagFriendsCtx = { venueId, venueName };

  try {
    const ids = (followingIds || []).filter(id => id && id !== currentUser?.id);
    if (!ids.length) {
      const grid = document.getElementById('tagFriendsGrid');
      if (grid) grid.innerHTML = `<div style="color:var(--muted);font-size:13px">Follow people to tag them here.</div>`;
      return;
    }
    const { data: profiles } = await db.from('profiles')
      .select('id, display_name, avatar_emoji, avatar_url, username')
      .in('id', ids)
      .not('display_name', 'is', null)
      .limit(12);
    const list = (profiles || []).filter(p => p.id !== currentUser?.id);
    const grid = document.getElementById('tagFriendsGrid');
    if (!grid) return;
    if (!list.length) {
      grid.innerHTML = `<div style="color:var(--muted);font-size:13px">No friends to tag yet — follow people first.</div>`;
      return;
    }
    grid.innerHTML = list.map(p => `
      <button class="tag-friend-chip" id="tag-chip-${p.id}" type="button"
        onclick="toggleStandaloneTag('${p.id}',this)">
        <span class="tag-friend-chip-avatar">${initialsAvatar(p.display_name || 'Friend', '', p.avatar_emoji, p.avatar_url)}</span>
        <span class="tag-friend-chip-name">${esc(p.display_name || 'Friend')}</span>
      </button>`).join('');
  } catch(e) {
    const grid = document.getElementById('tagFriendsGrid');
    if (grid) grid.innerHTML = `<div style="color:var(--muted);font-size:13px">Couldn't load friends right now.</div>`;
  }
}

// Toggle a tag in the standalone tagFriendsOverlay (no photo yet — we have
// to defer the actual write until the user has shared a photo, otherwise
// post_tags has no row to reference. This overlay's "Done" button finds
// the user's most recent photo at the venue and applies tags to it.)
function toggleStandaloneTag(userId, chip) {
  if (typeof haptic === 'function') haptic('light');
  if (!window._standaloneTagIds) window._standaloneTagIds = new Set();
  if (window._standaloneTagIds.has(userId)) {
    window._standaloneTagIds.delete(userId);
    chip.classList.remove('tagged');
  } else {
    window._standaloneTagIds.add(userId);
    chip.classList.add('tagged');
  }
  const btn = document.getElementById('tagFriendsDoneBtn');
  const hint = document.getElementById('tagFriendsHint');
  const n = window._standaloneTagIds.size;
  if (btn) btn.textContent = n ? `Tag ${n} friend${n > 1 ? 's' : ''}` : 'Skip';
  if (hint) hint.style.display = n ? 'none' : 'none';
}

async function finishOpenTagFriends() {
  const ctx = window._openTagFriendsCtx || {};
  const ids = window._standaloneTagIds ? [...window._standaloneTagIds] : [];
  if (!ids.length) {
    closeOverlay('tagFriendsOverlay');
    _tryPushPromptAfterCheckin();
    return;
  }
  // Attach to the user's most recent photo at this venue (last 60 min).
  // If they didn't post a photo, we fall back to skipping with a soft toast.
  try {
    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { data: recent } = await db.from('checkin_photos')
      .select('id')
      .eq('user_id', currentUser.id)
      .eq('venue_id', ctx.venueId)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(1);
    if (!recent?.length) {
      showToast('Post a photo first, then tag friends on it');
    } else {
      const saved = await saveTagsForPost(recent[0].id, ids);
      showToast(saved.length
        ? `Tagged ${saved.length} friend${saved.length > 1 ? 's' : ''} at ${ctx.venueName || 'the spot'}`
        : 'Could not tag — try again');
    }
  } catch (e) {
    console.warn('finishOpenTagFriends error', e);
    showToast('Could not tag — try again');
  } finally {
    window._standaloneTagIds = new Set();
    window._openTagFriendsCtx = null;
    closeOverlay('tagFriendsOverlay');
    _tryPushPromptAfterCheckin();
  }
}

// ══════════════════════════════════════════════
// PHOTO CHECK-INS
// ══════════════════════════════════════════════


// Posts (text + editorial + photo) tagged at this venue. Renders a
// feed-style list using the existing renderSocialItem variants. The photo
// strip above already covers the visual gallery, so this list focuses on
// adding voice to the venue (status updates, op-eds about the place).
function renderVenuePosts(posts, venueId) {
  if (!posts || !posts.length) return '';
  const items = posts.map(p => {
    const type = p.post_type === 'editorial' ? 'editorial'
              : p.post_type === 'text'      ? 'text'
              :                               'photo';
    return {
      id:           `photo-${p.id}`,
      post_id_raw:  p.id,
      type,
      user_id:      p.user_id,
      venue_id:     p.venue_id,
      photo_url:    p.photo_url,
      media_urls:   Array.isArray(p.media_urls) ? p.media_urls : (p.photo_url ? [p.photo_url] : []),
      caption:      p.caption || '',
      title:        p.title || null,
      body:         p.body || null,
      created_at:   p.created_at,
      profile:      p.profile || null,
      _likeCount:   0,
      _liked:       false,
      _commentCount:0,
      _saved:       false,
    };
  });
  const editorial = items.filter(i => i.type === 'editorial');
  const textOnly  = items.filter(i => i.type === 'text');
  // Skip if there are no text/editorial posts — the photo strip already covers visuals.
  if (!editorial.length && !textOnly.length) return '';
  let html = `<div class="s-div"></div>
    <div class="modal-section-label">Posts about this spot</div>
    <div class="venue-posts-list">`;
  editorial.forEach(i => { html += renderSocialItem(i, 'editorial'); });
  textOnly.forEach(i => { html += renderSocialItem(i, 'wide'); });
  html += '</div>';
  return html;
}

function renderCheckinPhotos(photos, venueId) {
  if (!photos.length) return '';
  const isOwn = id => currentUser && id === currentUser.id;
  return `
    <div class="s-div"></div>
    <div class="ugc-photos-section">
      <div class="ugc-photos-label">${ICN.camera} From the crowd <span style="font-weight:400;font-size:10px">${photos.length} photo${photos.length !== 1 ? 's' : ''}</span></div>
      <div class="ugc-photos-strip">
        ${photos.map(p => `
          <div class="ugc-photo-thumb" data-url="${esc(p.photo_url)}" data-by="${esc(p.profile?.display_name || 'Photo')}" data-cap="${esc(p.caption || '')}" onclick="openPhotoLightbox(this.dataset.url,this.dataset.by,this.dataset.cap)">
            <img src="${esc(p.photo_url)}" alt="Check-in photo" loading="lazy" decoding="async" onerror="this.closest('.ugc-photo-thumb').remove()">
            <div class="ugc-photo-meta">${esc(p.profile?.display_name || 'Someone')}${p.caption ? ' · ' + esc(p.caption) : ''}</div>
            ${isOwn(p.user_id) ? `<button class="ugc-photo-delete" onclick="event.stopPropagation();doDeleteCheckinPhoto('${p.id}','${esc(p.storage_path)}','${venueId}',this)" title="Delete">✕</button>` : ''}
          </div>`).join('')}
      </div>
    </div>`;
}

// Prompt to add a photo after check-in (shown automatically)
async function maybeOpenPhotoCheckin(venueId) {
  if (!currentUser) {
    // No user — skip photo and tag friends entirely
    return;
  }
  const venue = state.venues.find(x => String(x.id) === String(venueId));
  openPhotoCheckinPrompt(venueId, venue?.name || 'this spot');
}

// ── PHOTO CHECK-IN ──────────
// The live post-check-in prompt (openPhotoCheckinPrompt) uses a plain file
// input in all shells — the shell is WKWebView + spotdNative (no Capacitor
// runtime), so @capacitor/camera was never reachable here and the old
// Capacitor camera path was deleted as dead code 2026-10-08.
// _isCapacitorNative() remains for geolocation + profile-image callers.

function _isCapacitorNative() {
  return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
}

// Convert a base64 data string + mime type into a File object
// (uploadCheckinPhoto expects a File — this keeps db.js unchanged)
function _base64ToFile(base64Data, mimeType, fileName) {
  const byteString = atob(base64Data);
  const ab = new ArrayBuffer(byteString.length);
  const ia = new Uint8Array(ab);
  for (let i = 0; i < byteString.length; i++) ia[i] = byteString.charCodeAt(i);
  return new File([ab], fileName, { type: mimeType });
}


// Post-check-in page (overhauled 2026-11-07). Full-screen, composer-style:
//   header  = ✕ · "Checked in" · Post (pinned top-right, so the iOS keyboard
//             can never cover the action — the old bottom-sheet's sticky
//             footer floated mid-sheet over the friend list once the keyboard
//             shrank the viewport)
//   body    = venue confirmation card → write card (avatar, caption, photo)
//             → "Who's with you?" horizontal avatar strip → quiet Skip link.
// Still ONE commit (submitCheckin) for photo + caption + tags — the element
// ids (checkinShareBtn / photoCaptionField / photoFileInput / ...) are kept
// so submitCheckin and the helpers below are unchanged in behaviour.
function openPhotoCheckinPrompt(venueId, venueName) {
  // Singleton (Sofia 2026-11-12): a second prompt must never stack on the
  // first. Two quick check-ins at different venues inside doGoingTonight's
  // 600ms prompt delay both fire maybeOpenPhotoCheckin, and each open used
  // to append a fresh overlay — duplicate element ids (checkinShareBtn,
  // photoCaptionField, photoFileInput) meant submitCheckin read the FIRST
  // prompt's caption while the global venue id already pointed at the
  // second venue, cross-posting one venue's photo/caption to the other.
  // The latest check-in wins: drop any live prompt (and its preview URL)
  // before building the new one.
  document.querySelectorAll('.ck-overlay').forEach(el => el.remove());
  _ckRevokePreview();
  // Close modal first to avoid stacking overlays
  closeOverlay('modalOverlay');

  const overlay = document.createElement('div');
  overlay.className = 'overlay overlay--full ck-overlay';
  overlay.dataset.venue = String(venueId);
  // While submitCheckin is in flight the ✕ / "Skip for now" exits must NOT
  // act as a cancel (Sofia 2026-11-12): submit captured file/caption/tags
  // locally, so a bail mid-upload only cleared the globals and dismissed
  // the overlay — the upload kept going and the post published anyway,
  // under a success banner, after the user had explicitly closed the page
  // believing nothing would post. bail() is a no-op during a submit; the
  // page dismisses itself when the post lands or fails.
  const bail = () => { if (window._ckSubmitting) { showToast('Posting… one sec'); return; } _ckRevokePreview(); window._pendingCheckinPhoto = null; window._stagedTagIds = new Set(); dismissOverlay(overlay); _tryPushPromptAfterCheckin(); };

  // Store for use after the picker returns. Reset any leftover state.
  window._checkinPhotoVenueId = venueId;
  window._checkinPhotoVenueName = venueName;
  window._pendingCheckinPhoto = null;
  window._stagedTagIds = new Set();
  window._ckSubmitting = false;

  const v = (state.venues || []).find(x => String(x.id) === String(venueId)) || {};
  const prof = window._myProfile || _composerProfile || {};
  const myName = prof.display_name || currentUser?.user_metadata?.display_name || 'You';
  const venuePhoto = v.photo_url
    ? `<img src="${esc(optImg(v.photo_url, 240))}" data-raw="${esc(v.photo_url)}" alt="" onerror="${IMG_FALLBACK}this.remove()">`
    : `<span class="ck-venue-ph">${icn('martini', 20)}</span>`;
  const venueSub = [v.neighborhood, 'just now'].filter(Boolean).join(' · ');

  overlay.innerHTML = `
    <div class="cp cp--full ck">
      <div class="cp-grab" aria-hidden="true"></div>
      <header class="cp-header cp-header--full ck-head">
        <button class="cp-iconbtn" id="checkinSkipBtn" aria-label="Close">${icn('close', 17)}</button>
        <div class="cp-edit-title">Checked in</div>
        <button class="ck-post" id="checkinShareBtn" type="button"
          onclick="submitCheckin(window._checkinPhotoVenueId, window._checkinPhotoVenueName)">Done</button>
      </header>

      <div class="cp-scroll ck-scroll">
        <div class="ck-venue">
          <div class="ck-venue-img">${venuePhoto}</div>
          <div class="ck-venue-main">
            <div class="ck-venue-name">${esc(venueName || 'this spot')}</div>
            <div class="ck-venue-sub" role="status" aria-live="polite"><span class="ck-tick" aria-hidden="true"></span>Checked in${venueSub ? ' · ' + esc(venueSub) : ''}</div>
          </div>
        </div>

        <div class="cp-card ck-write">
          <div class="ck-write-row">
            <div class="ck-me">${initialsAvatar(myName, '', prof.avatar_emoji, prof.avatar_url)}</div>
            <textarea class="ck-caption" id="photoCaptionField" maxlength="500" rows="3"
              placeholder="What's the vibe at ${esc(venueName || 'the spot')}?"
              oninput="_ckAutoGrow(this);_updateCheckinShareLabel()"></textarea>
          </div>
        </div>

        <div class="ck-photo">
          <label class="ck-photo-pick" id="photoUploadArea">
            <input type="file" accept="image/*" id="photoFileInput" hidden>
            <span class="ck-photo-ic">${icn('camera', 20)}</span>
            <span class="ck-photo-txt">
              <span class="ck-photo-title">Add a photo</span>
              <span class="ck-photo-sub">Show everyone what tonight looks like</span>
            </span>
          </label>

          <div class="ck-preview" id="checkinPhotoPreview" hidden>
            <img id="checkinPreviewImg" src="" alt="Your photo">
            <div class="ck-preview-actions">
              <button type="button" class="ck-preview-btn" onclick="document.getElementById('photoFileInput').click()">${icn('image', 14)}<span>Change</span></button>
              <button type="button" class="ck-preview-btn ck-preview-btn--x" onclick="clearCheckinPhotoPreview()" aria-label="Remove photo">${icn('close', 14)}</button>
            </div>
          </div>
        </div>

        <div class="ck-label">
          <span>Who's with you?</span>
          <span class="ck-label-count" id="ckTagCount"></span>
        </div>
        <div class="ck-friends" id="tagFriendsGridInline">
          ${'<span class="ck-friend ck-friend--skel"><span class="ck-friend-av"></span><span class="ck-friend-name">&nbsp;</span></span>'.repeat(5)}
        </div>

        <button type="button" class="ck-skip" id="checkinSkipLink">Skip for now</button>
      </div>
    </div>`;

  overlay.querySelector('#checkinSkipBtn').addEventListener('click', bail);
  overlay.querySelector('#checkinSkipLink').addEventListener('click', bail);
  // Slide-up sheet behaviour (item 6): backdrop tap / header drag = bail.
  _wireSlideSheet(overlay, bail);

  // addEventListener survives iOS camera suspend/resume better than onchange
  overlay.querySelector('#photoFileInput').addEventListener('change', function() {
    const file = this.files && this.files[0];
    if (!file) return;
    // accept="image/*" is a picker hint, not a guarantee — validate here so a
    // bad file never gets staged and only fails at upload with a generic toast.
    if (!file.type.startsWith('image/')) { showToast('Please choose an image file'); this.value = ''; return; }
    if (file.size > 10 * 1024 * 1024) { showToast('Photo must be under 10 MB'); this.value = ''; return; }
    _ckRevokePreview();
    window._pendingCheckinPhoto = file;
    window._ckPreviewUrl = URL.createObjectURL(file); // cheaper than a base64 FileReader copy of a full-res photo
    const img = document.getElementById('checkinPreviewImg');
    if (img) img.src = window._ckPreviewUrl;
    const preview = document.getElementById('checkinPhotoPreview');
    const area = document.getElementById('photoUploadArea');
    if (preview) preview.hidden = false;
    if (area) area.hidden = true;
    _updateCheckinShareLabel();
  });

  // The success status line, so a retry can restore it after a failed write.
  const subEl = overlay.querySelector('.ck-venue-sub');
  if (subEl) subEl.dataset.ok = subEl.innerHTML;
  presentOverlay(overlay);
  // Size the caption to its (placeholder) text so nothing ever clips.
  const cap = overlay.querySelector('#photoCaptionField');
  if (cap) requestAnimationFrame(() => _ckAutoGrow(cap));
  _loadTagFriendsInline(venueId, venueName);
}

function _ckRevokePreview() {
  if (window._ckPreviewUrl) { try { URL.revokeObjectURL(window._ckPreviewUrl); } catch (e) {} }
  window._ckPreviewUrl = null;
}
function _ckAutoGrow(el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 220) + 'px'; }

// Keep the Post button's label honest about what tapping it will do, and the
// "N selected" count beside the friends strip in step.
function _updateCheckinShareLabel() {
  const tagCount = window._stagedTagIds ? window._stagedTagIds.size : 0;
  const countEl = document.getElementById('ckTagCount');
  if (countEl) countEl.textContent = tagCount ? `${tagCount} tagged` : '';
  const btn = document.getElementById('checkinShareBtn');
  if (!btn || btn.disabled) return;
  const hasPhoto = !!window._pendingCheckinPhoto;
  const caption  = document.getElementById('photoCaptionField')?.value.trim() || '';
  const posting  = hasPhoto || tagCount || caption;
  btn.textContent = hasPhoto ? 'Share' : (posting ? 'Post' : 'Done');
  btn.classList.toggle('ck-post--ready', !!posting);
}

function clearCheckinPhotoPreview() {
  window._pendingCheckinPhoto = null;
  _ckRevokePreview();
  // Reset the file input too: `change` only fires when the value changes, so
  // re-picking the SAME photo after removing it was a silent no-op.
  const fileInput = document.getElementById('photoFileInput');
  if (fileInput) fileInput.value = '';
  const img = document.getElementById('checkinPreviewImg');
  if (img) img.removeAttribute('src');
  const preview = document.getElementById('checkinPhotoPreview');
  const area = document.getElementById('photoUploadArea');
  if (preview) preview.hidden = true;
  if (area) area.hidden = false;
  _updateCheckinShareLabel();
}

async function _loadTagFriendsInline(venueId, venueName) {
  if (!currentUser) return;
  // Capture THIS prompt's grid synchronously (Sofia 2026-11-12): the old
  // code re-queried getElementById('tagFriendsGridInline') AFTER the
  // getFollowing await, so a load started by a prompt the user had already
  // closed (or that a newer prompt replaced) painted its result into
  // whichever prompt was live when the await resolved — clobbering the
  // new prompt's friend strip, including chips the user had already
  // tapped there. Paint only into the captured element, and only while
  // it is still in the document.
  const gridEl = document.getElementById('tagFriendsGridInline');
  if (!gridEl) return;
  // Tags are committed in submitCheckin once the post row exists, not on tap.
  window._stagedTagIds = new Set();
  const empty = (msg) => {
    if (gridEl.isConnected) gridEl.innerHTML = `<div class="ck-friends-empty">${msg}</div>`;
  };
  try {
    const followingIds = await getFollowing(currentUser.id);
    if (!gridEl.isConnected) return;
    // null = the follows read FAILED (db.js, Sofia 2026-11-24): paint the
    // failure copy, not "Follow friends…" — the user may follow plenty of
    // people, and the false empty also hides the tag feature for this
    // check-in. Same for a rejected profiles read below: PostgREST
    // reports it in `error`, it does not throw, so the catch never saw it.
    if (followingIds === null) { empty("Couldn't load friends right now."); return; }
    // Defense in depth: exclude self in case self-follow somehow exists
    const ids = (followingIds || []).filter(id => id && id !== currentUser.id);
    if (!ids.length) { empty('Follow friends to tag them in your check-ins.'); return; }
    const { data: profiles, error: profilesError } = await db.from('profiles')
      .select('id, display_name, avatar_emoji, avatar_url, username')
      .in('id', ids.slice(0, 200))
      .not('display_name', 'is', null)
      .limit(60);
    if (profilesError) { empty("Couldn't load friends right now."); return; }
    const list = (profiles || []).filter(p => p.id !== currentUser.id)
      .sort((a, b) => (a.display_name || '').localeCompare(b.display_name || ''));
    if (!list.length) { empty('No friends to tag yet — follow people first.'); return; }
    gridEl.innerHTML = list.map(p => {
      const name = p.display_name || 'Friend';
      return `
      <button class="ck-friend" id="tag-chip-${p.id}" type="button" aria-pressed="false"
        onclick="toggleStagedTag('${p.id}','${_jsq(name)}',this)">
        <span class="ck-friend-av">${initialsAvatar(name, '', p.avatar_emoji, p.avatar_url)}<span class="ck-friend-check" aria-hidden="true"></span></span>
        <span class="ck-friend-name">${esc(name.split(' ')[0])}</span>
      </button>`;
    }).join('');
  } catch(e) {
    empty("Couldn't load friends right now.");
  }
}

// Stages a friend as a tag (visual toggle only). Tag rows are written to
// post_tags once the check-in post exists — see submitCheckin.
function toggleStagedTag(userId, name, chip) {
  if (typeof haptic === 'function') haptic('light');
  if (!window._stagedTagIds) window._stagedTagIds = new Set();
  const on = !window._stagedTagIds.has(userId);
  if (on) window._stagedTagIds.add(userId); else window._stagedTagIds.delete(userId);
  chip.classList.toggle('on', on);
  chip.setAttribute('aria-pressed', String(on));
  _updateCheckinShareLabel();
}


// Single commit for the post-check-in sheet. Handles every combination:
//   • photo (+ optional caption + tags)  → photo post
//   • tags and/or caption, no photo       → lightweight text check-in post
//     (so the tag has a row to reference — tags can't exist without a post)
//   • nothing                             → just closes
// Because there's only one button, tags are never stranded by sharing first.
async function submitCheckin(venueId, venueName) {
  if (!currentUser) { openAuth('signin', 'checkin'); return; }
  // Re-entry guard (Sofia 2026-11-12): the disabled Post button is the
  // visible lock, this flag is the actual one — it also makes bail()
  // refuse to "cancel" a post that is already uploading (see
  // openPhotoCheckinPrompt), and blocks a second programmatic submit.
  if (window._ckSubmitting) return;
  const file    = window._pendingCheckinPhoto || null;
  const caption = document.getElementById('photoCaptionField')?.value.trim() || '';
  const tagIds  = window._stagedTagIds ? [...window._stagedTagIds] : [];
  const btn     = document.getElementById('checkinShareBtn');
  const overlay = btn?.closest('.overlay');

  // Nothing added — close gracefully, no DB write.
  if (!file && !caption && !tagIds.length) {
    window._pendingCheckinPhoto = null;
    window._stagedTagIds = new Set();
    if (overlay) dismissOverlay(overlay);
    _tryPushPromptAfterCheckin();
    return;
  }

  window._ckSubmitting = true;
  if (btn) { btn.disabled = true; btn.textContent = file ? 'Sharing…' : 'Posting…'; }
  // The sheet opens before the check-in write lands (Item 6): never post
  // against a check-in that didn't save.
  const w = window._ckWritePromise;
  if (w && w.venueId === String(venueId)) {
    const saved = await w.p;
    if (!saved) {
      window._ckSubmitting = false;
      if (btn) btn.textContent = 'Done';
      showToast("Your check-in didn't save — tap Try again first");
      return;
    }
  }

  try {
    let post = null;
    if (file) {
      const uploaded = await uploadCheckinPhoto(file, currentUser.id);
      if (!uploaded) throw new Error('upload failed');
      post = await saveCheckinPhoto({
        userId: currentUser.id, venueId, citySlug: state.city?.slug || '',
        photoUrl: uploaded.url, storagePath: uploaded.storagePath, caption,
      });
    } else {
      // No photo, but they tagged friends and/or wrote a caption — anchor it to
      // a lightweight text check-in so the tag has a post_id to reference.
      post = await saveCheckinPhoto({
        userId: currentUser.id, venueId, citySlug: state.city?.slug || '',
        caption: caption || `Checked in at ${venueName || 'a spot'}`,
        postType: 'text',
      });
    }
    if (!post || !post.id) throw new Error('save failed');

    // Commit staged friend tags now that the post row exists. RLS requires the
    // post to belong to the caller, so this must run after the insert above.
    let tagCount = 0;
    if (tagIds.length) {
      const inserted = await saveTagsForPost(post.id, tagIds);
      tagCount = inserted.length;
    }
    // saveTagsForPost returns [] on a rejected insert (it never throws),
    // so a failed tag write used to vanish here: the staged set is cleared
    // below, the success banner omits the tags, and the user walks away
    // believing the button's "Share photo · N tagged" promise happened —
    // the friends were never notified (Sofia 2026-10-31). Surface the
    // shortfall; the post itself DID land, so this is a warning, not a
    // failure of the whole submit.
    const tagShortfall = tagIds.length - tagCount;
    _ckRevokePreview();
    window._pendingCheckinPhoto = null;
    window._stagedTagIds = new Set();

    if (overlay) dismissOverlay(overlay);
    window._ckSubmitting = false;
    const sub = tagCount
      ? `with ${tagCount} friend${tagCount > 1 ? 's' : ''} at ${venueName || 'the spot'}`
      : `at ${venueName || 'the spot'}`;
    showPostSuccess({ title: file ? 'Photo shared! 🎉' : 'Checked in! 🎉', sub });
    if (tagShortfall > 0) {
      setTimeout(() => showToast(`Your post is up, but ${tagShortfall} tag${tagShortfall > 1 ? 's' : ''} didn't go through — tag from the post instead`), 600);
    }

    // Refresh the city feed + this venue's photo strip in the background so the
    // new check-in (and any tags) show up next time the feed is opened.
    if (typeof loadSocialFeed === 'function') loadSocialFeed({ force: true }).catch(() => {});
    const ugcEl = document.getElementById(`ugc-photos-${venueId}`);
    if (ugcEl && typeof fetchCheckinPhotos === 'function') {
      fetchCheckinPhotos(venueId).then(photos => { if (!photos) return; ugcEl.innerHTML = renderCheckinPhotos(photos, venueId); });
    }
    _tryPushPromptAfterCheckin();
  } catch(e) {
    console.error('submitCheckin error:', e);
    window._ckSubmitting = false;
    if (btn) { btn.disabled = false; _updateCheckinShareLabel(); }
    showToast('Something went wrong — please try again');
  }
}

async function doDeleteCheckinPhoto(photoId, storagePath, venueId, btn) {
  btn.textContent = '…';
  const ok = await deleteCheckinPhotoFromDB(photoId, storagePath);
  if (ok) {
    btn.closest('.ugc-photo-thumb').remove();
    // If strip is now empty, remove the whole section
    const strip = document.querySelector(`#ugc-photos-${venueId} .ugc-photos-strip`);
    if (strip && !strip.children.length) {
      const el = document.getElementById(`ugc-photos-${venueId}`);
      if (el) el.innerHTML = '';
    }
  } else {
    btn.textContent = '✕';
    showToast('Could not delete — please try again');
  }
}

function skipToTagFriends(venueId) {
  if(typeof haptic==='function')haptic('light');
  closeOverlay('photoCheckinOverlay');
  setTimeout(() => maybeOpenTagFriends(venueId), 300);
}



// ── YOUR NEWS (ARTICLE FEED) ──────────────────────────
const NEWS_ARTICLES = [
  { city: 'orange-county', img: 'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=800&q=80', tag: 'Neighborhood Guide', author: 'Tyler', title: 'Best Happy Hours in Fullerton, CA (2026)', excerpt: 'Award-winning margaritas at Madero 1899, 140+ whiskeys at Hopscotch Tavern, $5 house margs at Farolito — downtown Fullerton is quietly one of the best happy hour scenes in Orange County.', url: '/blog/best-happy-hours-fullerton.html', date: 'June 16, 2026', readTime: '8 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=800&q=80', tag: 'Neighborhood Guide', author: 'Emma', title: 'Best Happy Hours in the Gaslamp Quarter, San Diego (2026)', excerpt: '51% off drinks at GARAGE, half-off all alcohol at Barleymash, 50% off craft cocktails at Rustic Root — the downtown San Diego happy hour guide locals actually use.', url: '/blog/best-happy-hours-gaslamp-san-diego.html', date: 'June 15, 2026', readTime: '8 min' },
  { city: 'orange-county', img: 'https://images.unsplash.com/photo-1551024709-8f23befc6f87?w=800&q=80', tag: 'Neighborhood Guide', author: 'Priya', title: 'Best Happy Hours in Irvine, CA (2026)', excerpt: 'Daily deals at Bosscat Kitchen, $7 wine at Postino Park Place, 50% off apps at Yard House — the Irvine Spectrum and Park Place happy hour guide for OC\'s most underrated bar scene.', url: '/blog/best-happy-hours-irvine.html', date: 'June 13, 2026', readTime: '8 min' },
  { city: 'orange-county', img: 'https://images.unsplash.com/photo-1567521464027-f127ff144326?w=800&q=80', tag: 'Neighborhood Guide', author: 'Sofia', title: 'Best Happy Hours in Costa Mesa (2026)', excerpt: 'Aperitivo cocktails at Ospi, best margarita in California at Playa Mesa, 50% off tapas at Cafe Sevilla — the 17th Street happy hour guide Costa Mesa locals keep to themselves.', url: '/blog/best-happy-hours-costa-mesa.html', date: 'June 11, 2026', readTime: '8 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1514362545857-3bc16c4c7d1b?w=800&q=80', tag: 'Neighborhood Guide', author: 'Ryan', title: 'Best Happy Hours in Ocean Beach, San Diego (2026)', excerpt: '$6 drafts at Raglan Public House, $5 pints at Wonderland Ocean Pub, live music every night at The Holding Company — the Newport Avenue happy hour guide OB regulars keep to themselves.', url: '/blog/best-happy-hours-ocean-beach-san-diego.html', date: 'June 10, 2026', readTime: '8 min' },
  { city: 'orange-county', img: 'https://images.unsplash.com/photo-1571019614242-c5c5dee9f50b?w=800&q=80', tag: 'Neighborhood Guide', author: 'Marcus', title: 'Best Happy Hours in Huntington Beach (2026)', excerpt: '$5 wells at Perqs, $4 craft pints at Rockin\' Fig, beachside cocktails at HQ Gastropub — the Main Street happy hour guide Surf City locals keep to themselves.', url: '/blog/best-happy-hours-huntington-beach.html', date: 'June 9, 2026', readTime: '8 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1514933651103-005eec06c04b?w=800&q=80', tag: 'Neighborhood Guide', author: 'Jordan', title: 'Best Happy Hours in East Village San Diego (2026)', excerpt: '50% off your tab at Bay City Brewing, MICHELIN tacos at Lola 55 from 4pm, $7 drafts at Cowboy Star — East Village is quietly San Diego\'s most interesting happy hour neighborhood right now.', url: '/blog/best-happy-hours-east-village-san-diego.html', date: 'June 7, 2026', readTime: '8 min' },
  { city: 'orange-county', img: 'https://images.unsplash.com/photo-1571896349842-33c89424de2d?w=800&q=80', tag: 'Neighborhood Guide', author: 'Leah', title: 'Best Happy Hours in Laguna Beach (2026)', excerpt: 'Oceanfront fire pit at The Cliff, legendary margaritas at Coyote Grill, rooftop views at Mozambique — every verified Laguna Beach happy hour worth your time.', url: '/blog/best-happy-hours-laguna-beach.html', date: 'June 5, 2026', readTime: '8 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1514933651103-005eec06c04b?w=800&q=80', tag: 'Neighborhood Guide', author: 'Maya', title: 'Best Happy Hours in Hillcrest San Diego (2026)', excerpt: 'Craft beer from the world\'s first gay brewery, extended Papi Hour margaritas at Baja Betty\'s, wood-fired oysters at Fort Oak — every Hillcrest deal, verified for 2026.', url: '/blog/best-happy-hours-hillcrest-san-diego.html', date: 'June 4, 2026', readTime: '8 min' },
  { city: 'orange-county', img: 'https://images.unsplash.com/photo-1499678329028-101435549a4e?w=800&q=80', tag: 'Neighborhood Guide', author: 'Carlos', title: 'Best Happy Hours in Newport Beach (2026)', excerpt: 'Half-off whiskey at Bosscat, French apéro at Zinqué, $4 harbor-view pints at Woody\'s Wharf — the Newport Beach happy hour guide, verified for 2026.', url: '/blog/best-happy-hours-newport-beach.html', date: 'June 3, 2026', readTime: '8 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1514362545857-3bc16c4c7d1b?w=800&q=80', tag: 'Neighborhood Guide', author: 'Priya', title: 'Best Happy Hours in North Park San Diego (2026)', excerpt: 'French bistro cocktails at The Smoking Goat, late-night pizza at Caffè Calabria, craft cider at Bivouac — every North Park deal, verified for 2026.', url: '/blog/best-happy-hours-north-park-san-diego.html', date: 'June 2, 2026', readTime: '8 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1565299585323-38d6b0865b47?w=800&q=80', tag: 'City Guide', author: 'Diego', title: 'Best Taco Tuesday Deals in San Diego (2026)', excerpt: 'Half-off tacos at El Chingon, AYCE at American Junkie, $2 street tacos at La Puerta — every verified Taco Tuesday deal in SD, updated for 2026.', url: '/blog/best-taco-tuesday-san-diego.html', date: 'June 1, 2026', readTime: '7 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1414235077428-338989a2e8c0?w=800&q=80', tag: 'Neighborhood Guide', author: 'Sofia', title: 'Best Happy Hours in Little Italy, San Diego (2026)', excerpt: '$1 oysters at Ironside, sake specials at Cloak & Petal, rooftop cocktails at GlassDoor — every Little Italy happy hour deal, verified for 2026.', url: '/blog/best-happy-hours-little-italy-san-diego.html', date: 'May 31, 2026', readTime: '8 min' },
  { city: 'orange-county', img: 'https://images.unsplash.com/photo-1470337458703-46ad1756a187?w=800&q=80', tag: 'City Guide', author: 'Jordan', title: 'Best Happy Hours in Orange County (2026)', excerpt: 'Waterfront pints in Newport Beach, rooftop cocktails in Laguna Beach, pier views in Huntington Beach — every verified OC happy hour worth your time.', url: '/blog/best-happy-hours-orange-county.html', date: 'May 29, 2026', readTime: '10 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1533174072545-7a4b6ad7a6c3?w=800&q=80', tag: 'Events',      author: 'Emma',  title: 'San Diego Weekend Events: April 3\u20135, 2026', excerpt: 'Drone art shows, North Park Festival of Beers, Easter brunch, four Friday night markets, live tributes at Belly Up, and 25+ things to do this Easter weekend.', url: '/blog/sd-weekend-events-april-3-5-2026.html', date: 'April 2, 2026', readTime: '10 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1514362545857-3bc16c4c7d1b?w=800&q=80', tag: 'City Guide',  author: 'Tyler',  title: 'Best Happy Hours in Pacific Beach (2026)', excerpt: '$2.50 beers at Rocky\u2019s, rooftop sushi at Cannonball, $3.50 drafts at Duck Dive \u2014 every PB happy hour worth your time.', url: '/blog/best-happy-hours-pacific-beach.html', date: 'March 31, 2026', readTime: '9 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1626700051175-6818013e1d4f?w=800&q=80', tag: 'City Guide',  author: 'Nina',  title: 'The Best Burritos in San Diego, Ranked', excerpt: 'La Perla\u2019s viral Oaxacalifornia, Lolita\u2019s classic California burrito, and 7 more spots locals swear by.', url: '/blog/best-burritos-san-diego.html', date: 'March 31, 2026', readTime: '8 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1565299585323-38d6b0865b47?w=800&q=80', tag: 'City Guide',  author: 'Alexis', title: 'Best Tacos in San Diego: A Neighborhood Guide', excerpt: 'Tacos El Gordo\u2019s adobada, LOLA 55\u2019s Michelin creations, Mike\u2019s Red birria, Oscar\u2019s fish tacos \u2014 12 spots across every neighborhood.', url: '/blog/best-tacos-san-diego.html', date: 'March 30, 2026', readTime: '9 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1538970272646-f61fabb3a8a2?w=800&q=80', tag: 'City Guide',  author: 'Ryan',   title: 'A Local\u2019s Ultimate San Diego To-Do List', excerpt: 'Windansea sunsets, Torrey Pines hikes, sea cave kayaking, PopUp Bagels, and the spots only locals know.', url: '/blog/locals-san-diego-to-do-list.html', date: 'March 30, 2026', readTime: '9 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1572116469696-31de0f17cc34?w=800&q=80', tag: 'City Guide',  author: 'John',   title: '10 Happy Hour Spots San Diego Locals Swear By', excerpt: 'Skip the tourist traps. $1 oysters, 2-for-1 drinks, $7 wine, and late-night steals \u2014 the spots locals actually go to.', url: '/blog/happy-hour-spots-locals-love-san-diego.html', date: 'March 29, 2026', readTime: '7 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1471295253337-3ceaaedca402?w=800&q=80', tag: 'Events',      author: 'Marcus',  title: 'San Diego Weekend Events: March 27\u201329, 2026', excerpt: 'Happy Opening Day. Padres vs. Tigers, Crew Classic, IRONMAN 70.3, Wave FC, live music, markets, and 30+ things to do this weekend.', url: '/blog/sd-weekend-events-march-27-29-2026.html', date: 'March 27, 2026', readTime: '12 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1436076863939-06870fe779c2?w=800&q=80', tag: 'City Guide',  author: 'Alexis', title: 'The 15 Best Happy Hours in San Diego (2026)', excerpt: 'From $5 margs in the Gaslamp to ocean-view pints in Pacific Beach \u2014 our definitive guide to San Diego\u2019s best happy hour deals.', url: '/blog/best-happy-hours-san-diego.html', date: 'March 25, 2026', readTime: '8 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1543007631-283050bb3e8c?w=800&q=80', tag: 'Events',      author: 'Ryan',   title: 'Best Trivia Nights in San Diego \u2014 Every Day of the Week', excerpt: 'Whether you\u2019re a Tuesday regular or a weekend warrior, here\u2019s where to flex your brain and score free drinks.', url: '/blog/best-trivia-nights-san-diego.html', date: 'March 24, 2026', readTime: '7 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1466978913421-dad2ebd01d17?w=800&q=80', tag: 'Niche Guide', author: 'John',   title: 'San Diego Rooftop Happy Hours You Can\u2019t Miss', excerpt: 'Sunset views + drink specials = peak San Diego. These rooftop bars deliver both, without the tourist-trap prices.', url: '/blog/rooftop-happy-hours-san-diego.html', date: 'March 22, 2026', readTime: '6 min' },
  { city: 'all',       img: 'https://images.unsplash.com/photo-1551024709-8f23befc6f87?w=800&q=80', tag: 'Tips',        author: 'Olivia',  title: 'How to Find the Best Happy Hour Deals Near You', excerpt: 'Stop guessing, start saving. Here\u2019s the playbook for finding killer drink and food specials wherever you are.', url: '/blog/how-to-find-best-happy-hour-deals.html', date: 'March 20, 2026', readTime: '5 min' },
  { city: 'san-diego', img: 'https://images.unsplash.com/photo-1501612780327-45045538702b?w=800&q=80', tag: 'Events',      author: 'Alexis', title: 'Live Music + Happy Hour: San Diego\u2019s Best Combos', excerpt: 'Why choose between cheap drinks and great music? These San Diego spots serve both \u2014 and they\u2019re all on Spotd.', url: '/blog/live-music-happy-hours-san-diego.html', date: 'March 18, 2026', readTime: '6 min' },
];

// DB-backed posts (admin Blog Manager) merged into the in-app Blog tab.
// Additive: NEWS_ARTICLES (hardcoded) is the baseline; these are appended.
let _dbArticles = [];
let _dbArticlesLoaded = false;
// Rotating fallbacks (picked by slug hash) so two adjacent DB posts without a
// featured image don't show the same stock photo.
const NEWS_IMG_FALLBACKS = [
  'https://images.unsplash.com/photo-1551024709-8f23befc6f87?w=800&q=80',
  'https://images.unsplash.com/photo-1514933651103-005eec06c04b?w=800&q=80',
  'https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=800&q=80',
  'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=800&q=80',
];
const NEWS_IMG_FALLBACK = NEWS_IMG_FALLBACKS[0];
function newsFallbackImg(key) {
  let h = 0; for (const ch of String(key || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return NEWS_IMG_FALLBACKS[h % NEWS_IMG_FALLBACKS.length];
}

async function loadDbArticles() {
  if (_dbArticlesLoaded) return;
  try {
    const posts = await fetchDbBlogPosts();
    _dbArticles = (posts || []).map(function(p) {
      const words = (p.content || '').split(/\s+/).filter(Boolean).length;
      const readMin = Math.max(1, Math.round(words / 200));
      const date = p.created_at ? new Date(p.created_at).toLocaleDateString('en-US', { month:'long', day:'numeric', year:'numeric' }) : '';
      return {
        city: p.city_slug || 'all',
        img: p.featured_image_url || newsFallbackImg(p.slug || p.title),
        tag: p.tag || 'City Guide',
        author: p.author || 'Spotd',
        title: p.title || 'Untitled',
        excerpt: p.excerpt || '',
        url: '/blog/' + encodeURIComponent(p.slug),
        date: date,
        readTime: readMin + ' min',
        _ts: p.created_at ? Date.parse(p.created_at) : 0,
      };
    });
    _dbArticlesLoaded = true;
    // Re-render if the Blog tab is currently open.
    if (document.getElementById('newsTab')?.classList.contains('tab-open')) renderNewsFeed();
  } catch (e) { /* keep static NEWS_ARTICLES only */ }
}

function openNewsTab() {
  document.getElementById('newsTab').classList.add('tab-open');
  track('blog_tab_viewed', { city: state.city?.slug });
  renderNewsFeed();
  loadDbArticles();
}

function closeNewsTab() {
  var el = document.getElementById('newsTab');
  if (el) el.classList.remove('tab-open');
}


/* Escape closes the news/blog panel (covers viewport); skipped while typing in a field. */ document.addEventListener('keydown', function (e) { if (e.key !== 'Escape') return; var t = document.activeElement; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return; var news = document.getElementById('newsTab'); if (news && news.classList.contains('tab-open')) { closeNewsTab(); e.preventDefault(); } }); function renderNewsFeed() {
  var container = document.getElementById('newsFeedContent');
  if (!container) return;
  var citySlug = state.city?.slug || 'san-diego';
  // Merge hardcoded NEWS_ARTICLES with DB-backed posts, de-duped by slug stem
  // (so a future static→DB backfill never double-lists), newest first.
  function _newsStem(u) { return (u || '').replace(/^.*\/blog\//, '').replace(/\.html$/, '').replace(/[?#].*$/, ''); }
  var _merged = NEWS_ARTICLES.concat(_dbArticles);
  var _seen = {};
  var articles = _merged.filter(function(a) {
    if (a.city !== citySlug && a.city !== 'all') return false;
    var s = _newsStem(a.url);
    if (_seen[s]) return false;
    _seen[s] = 1;
    return true;
  }).sort(function(a, b) {
    var ta = a._ts != null ? a._ts : Date.parse(a.date) || 0;
    var tb = b._ts != null ? b._ts : Date.parse(b.date) || 0;
    return tb - ta;
  });

  if (!articles.length) {
    container.innerHTML = '<div class="news-empty"><div class="news-empty-icon">\uD83D\uDCF0</div><div class="news-empty-text">No articles for this city yet \u2014 stay tuned!</div></div>';
    return;
  }

  var cityName = state.city?.name || 'San Diego';
  // First article is hero, rest are standard cards
  var hero = articles[0];
  var rest = articles.slice(1);
  container.innerHTML =
    '<div class="news-city-label">' + cityName + '</div>' +
    '<a href="' + hero.url + '?inapp=1" class="news-hero" onclick="track(\'blog_article_opened\',{url:\'' + hero.url + '\',city:\'' + citySlug + '\'})">' +
      '<img src="' + hero.img + '" alt="" class="news-hero-img" loading="eager">' +
      '<div class="news-hero-overlay"></div>' +
      '<div class="news-hero-content">' +
        '<span class="news-hero-tag">' + hero.tag + '</span>' +
        '<div class="news-hero-title">' + hero.title + '</div>' +
        '<div class="news-hero-meta">By ' + hero.author + ' · ' + hero.readTime + ' read</div>' +
      '</div>' +
    '</a>' +
    '<div class="news-grid">' +
    rest.map(function(a) {
      return '<a href="' + a.url + '?inapp=1" class="news-card" onclick="track(\'blog_article_opened\',{url:\'' + a.url + '\',city:\'' + citySlug + '\'})">' +
        '<div class="news-card-img-wrap">' +
          '<img src="' + a.img + '" alt="" class="news-card-img" loading="lazy" decoding="async">' +
        '</div>' +
        '<div class="news-card-body">' +
          '<span class="news-card-tag">' + a.tag + '</span>' +
          '<div class="news-card-title">' + a.title + '</div>' +
          '<div class="news-card-meta">By ' + a.author + ' · ' + a.readTime + ' read</div>' +
        '</div>' +
      '</a>';
    }).join('') +
    '</div>';
}

// ── MESSAGES ───────────────────────────────────────────
// Clean tab architecture — no overlays, no inline style hacks.
// Three named screens: inbox | convo | picker.
// Tab is shown/hidden via display:none/flex, same as feed.

let dmState = {
  screen: 'inbox',
  activeConvoId: null,
  activeConvoName: null,
  isGroup: false,
  subscription: null,
};

function openDmTab() {
  document.getElementById('dmTab').classList.add('tab-open');
}
function closeDmTab() {
  const tab = document.getElementById('dmTab');
  tab.classList.remove('tab-open', 'dm-tab--takeover', 'dm-tab--kb');
  tab.style.paddingBottom = '';
  if (dmState.subscription) { dmState.subscription.unsubscribe(); dmState.subscription = null; }
}
function openDmPage()  { openDmTab(); }
function closeDmPage() { closeDmTab(); }

function dmShowScreen(name) {
  // Direction for the screen transition (16-motion.css): going back to the
  // inbox from a thread slides it in from the left instead of fading.
  const _dmTabEl = document.getElementById('dmTab');
  if (_dmTabEl) _dmTabEl.dataset.dmFrom = dmState.screen || '';
  ['dmScreenInbox', 'dmScreenConvo', 'dmScreenPicker'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });
  const target = document.getElementById('dmScreen' + name.charAt(0).toUpperCase() + name.slice(1));
  if (target) target.style.display = (name === 'inbox') ? 'block' : 'flex';
  dmState.screen = name;

  // Inbox: stay below the bottom nav so tapping a nav button exits Messages.
  // Convo/picker: rise above the nav for a clean full-screen chat takeover.
  const tabEl = document.getElementById('dmTab');
  if (tabEl) tabEl.classList.toggle('dm-tab--takeover', name !== 'inbox');

  const backBtn = document.getElementById('dmBackBtn');
  const newBtn  = document.getElementById('dmNewBtn');
  const title   = document.getElementById('dmTitle');
  if (name === 'inbox') {
    backBtn.style.display    = ''; // ‹ leaves Messages (was: only the bottom tab could)
    newBtn.style.display     = '';
    title.textContent        = 'Messages';
    title.style.textAlign    = 'left';
  } else {
    backBtn.style.display    = '';
    newBtn.style.display     = 'none';
    title.style.textAlign    = 'center';
  }
}

function dmNavBack() {
  if (typeof haptic === 'function') haptic('light');
  if (dmState.screen === 'convo' || dmState.screen === 'picker') {
    if (dmState.subscription) { dmState.subscription.unsubscribe(); dmState.subscription = null; }
    dmState.activeConvoId = null;
    dmShowScreen('inbox');
    dmLoadInbox();
  } else {
    closeDmTab(); // inbox ‹ → back to wherever Messages was opened from
  }
}

async function openDmInbox() {
  if (!currentUser) { openAuth('signin', 'messages'); return; }
  openDmTab();
  dmShowScreen('inbox');
  await dmLoadInbox();
}

const DM_EMPTY_HTML = `<div class="dm-empty-state">
  <div class="dm-empty-icon">💬</div>
  <div class="dm-empty-title">Your inbox is empty</div>
  <div class="dm-empty-sub">Share spots, plan nights out, and chat with friends on Spotd</div>
  <button class="dm-invite-btn" onclick="shareSpotd()">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/>
      <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/>
      <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>
    </svg>
    Invite a Friend
  </button>
</div>`;

async function dmLoadInbox() {
  const list = document.getElementById('dmThreadList');
  // Only show the loading placeholder on a cold load. On back-navigation the
  // list is already populated — blanking it to "Loading…" caused a jarring
  // empty flash before the (usually cached) rows re-rendered. Refresh in place.
  if (!list.querySelector('.dm-thread-row')) list.innerHTML = '<div class="dm-loading">Loading…</div>';
  try {
    const { data: myParts, error: e1 } = await db
      .from('conversation_participants').select('conversation_id, last_read_at').eq('user_id', currentUser.id);
    if (e1) throw e1;
    if (!myParts?.length) { list.innerHTML = DM_EMPTY_HTML; dmUpdateBadge(0); return; }

    const convoIds  = myParts.map(r => r.conversation_id);
    const myReadMap = {};
    myParts.forEach(r => { myReadMap[r.conversation_id] = r.last_read_at; });

    const timeout = ms => new Promise(res => setTimeout(() => res({ data: [] }), ms));
    const [r2, r3, r4] = await Promise.allSettled([
      db.from('conversations').select('id, is_group, name, updated_at').in('id', convoIds).order('updated_at', { ascending: false }),
      db.rpc('get_conversation_participants', { convo_ids: convoIds }),
      Promise.race([
        db.from('messages').select('conversation_id, sender_id, body, msg_type, created_at').in('conversation_id', convoIds).order('created_at', { ascending: false }),
        timeout(3000)
      ])
    ]);

    const convos   = r2.status === 'fulfilled' ? (r2.value.data || []) : [];
    const allParts = r3.status === 'fulfilled' ? (r3.value.data || []) : [];
    const lastMsgs = r4.status === 'fulfilled' ? (r4.value.data || []) : [];
    const convoList = convos.length ? convos : convoIds.map(id => ({ id, is_group: false, name: null, updated_at: null }));

    const lastMsgMap = {};
    lastMsgs.forEach(m => { if (!lastMsgMap[m.conversation_id]) lastMsgMap[m.conversation_id] = m; });

    const unreadMap = {};
    lastMsgs.forEach(m => {
      if (m.sender_id === currentUser.id) return;
      const myRead = myReadMap[m.conversation_id];
      if (!myRead || new Date(m.created_at) > new Date(myRead))
        unreadMap[m.conversation_id] = (unreadMap[m.conversation_id] || 0) + 1;
    });

    const convoPartsMap = {};
    allParts.forEach(p => {
      if (!convoPartsMap[p.conversation_id]) convoPartsMap[p.conversation_id] = [];
      convoPartsMap[p.conversation_id].push(p.user_id);
    });

    const otherIds = [...new Set(allParts.map(p => p.user_id).filter(id => id !== currentUser.id))];
    const pMap = {};
    if (otherIds.length) {
      try {
        const res = await Promise.race([
          db.from('profiles').select('id, display_name, avatar_emoji, avatar_url').in('id', otherIds),
          new Promise(res => setTimeout(() => res({ data: [] }), 2000))
        ]);
        (res.data || []).forEach(p => { pMap[p.id] = p; });
      } catch(e) {}
    }

    let totalUnread = 0;
    const rows = convoList.map(c => {
      try {
        const others = (convoPartsMap[c.id] || []).filter(id => id !== currentUser.id);
        const last   = lastMsgMap[c.id];
        const unread = unreadMap[c.id] || 0;
        totalUnread += unread;

        let name, avatar;
        if (c.is_group) {
          const myFirst    = (currentUser?.user_metadata?.full_name || 'You').split(' ')[0];
          const otherNames = others.map(id => (pMap[id]?.display_name || 'User').split(' ')[0]);
          name   = c.name || [myFirst, ...otherNames].join(', ') || 'Group';
          avatar = icn('users',20);
        } else {
          const p = pMap[others[0]] || {};
          name    = p.display_name || 'Spotd User';
          avatar  = initialsAvatar(name, '', p.avatar_emoji, p.avatar_url);
        }

        const preview  = last ? (last.msg_type === 'venue_share' ? 'Shared a venue' : (last.body || '').slice(0, 45)) : 'Say hello!';
        const time     = last ? _dmShortTime(last.created_at) : '';
        dmState.peers = dmState.peers || {};
        dmState.peers[c.id] = c.is_group ? null : (pMap[others[0]] || null);
        const safeName = (name || '').replace(/'/g, '&#39;');

        return `<div class="dm-thread-row${unread ? ' dm-thread-row--unread' : ''}" id="dmrow-${c.id}">
          <div class="dm-thread-swipe-wrap"
            ontouchstart="dmSwipeStart(event,this)"
            ontouchmove="dmSwipeMove(event,this)"
            ontouchend="dmSwipeEnd(event,this,'${c.id}')">
            <div class="dm-thread-main" onclick="dmOpenConvo('${c.id}','${safeName}',${!!c.is_group})">
              <div class="dm-thread-avatar">${avatar}</div>
              <div class="dm-thread-info">
                <div class="dm-thread-name">${esc(name)}</div>
                <div class="dm-thread-preview">${esc(preview)}</div>
              </div>
              <div class="dm-thread-right">
                <div class="dm-thread-time">${time}</div>
                ${unread ? `<span class="dm-unread-dot" role="img" aria-label="${unread} unread"></span>` : ''}
              </div>
            </div>
            <button class="dm-swipe-delete" onclick="dmDeleteConvo('${c.id}')">Delete</button>
          </div>
        </div>`;
      } catch(e) { return ''; }
    });

    list.innerHTML = rows.join('') || DM_EMPTY_HTML;
    dmUpdateBadge(totalUnread);
  } catch(e) {
    console.error('dmLoadInbox:', e);
    list.innerHTML = '<div class="dm-empty">Failed to load messages.</div>';
  }
}

const _sw = { x0: 0, y0: 0, swiping: false, revealed: null };
const SW_THRESH = 72;
function dmSwipeStart(e, wrap) { _sw.x0 = e.touches[0].clientX; _sw.y0 = e.touches[0].clientY; _sw.swiping = false; }
function dmSwipeMove(e, wrap) {
  const dx = e.touches[0].clientX - _sw.x0, dy = e.touches[0].clientY - _sw.y0;
  if (!_sw.swiping && Math.abs(dy) > Math.abs(dx)) return;
  if (Math.abs(dx) > 8) _sw.swiping = true;
  if (!_sw.swiping) return;
  e.preventDefault();
  wrap.style.transition = 'none';
  wrap.style.transform  = `translateX(${Math.max(-SW_THRESH, Math.min(0, dx))}px)`;
}
function dmSwipeEnd(e, wrap, convoId) {
  if (!_sw.swiping) return;
  _sw.swiping = false;
  const dx = e.changedTouches[0].clientX - _sw.x0;
  wrap.style.transition = 'transform .2s ease';
  if (dx < -(SW_THRESH / 2)) {
    wrap.style.transform = `translateX(-${SW_THRESH}px)`;
    if (_sw.revealed && _sw.revealed !== wrap) _sw.revealed.style.transform = '';
    _sw.revealed = wrap;
  } else {
    wrap.style.transform = '';
    if (_sw.revealed === wrap) _sw.revealed = null;
  }
}

async function dmDeleteConvo(convoId) {
  const { error } = await db.from('conversation_participants').delete()
    .eq('conversation_id', convoId).eq('user_id', currentUser.id);
  if (error) { showToast('Failed to delete'); return; }
  document.getElementById(`dmrow-${convoId}`)?.remove();
  const list = document.getElementById('dmThreadList');
  if (!list?.querySelector('.dm-thread-row')) list.innerHTML = DM_EMPTY_HTML;
  showToast('Conversation removed');
}

// ── SOCIAL SCREENS v2 (presentation only) ─────────────────────────────────
// Inbox timestamps: time today, weekday within the week, else "Dec 1".
function _dmShortTime(iso) {
  const d = new Date(iso); if (isNaN(d)) return '';
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const days = (now - d) / 86400000;
  if (days < 6) return d.toLocaleDateString('en-US', { weekday: 'short' });
  return d.toLocaleDateString('en-US', d.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}
// Thread header: the other person's avatar + name (group: group icon + name).
// Avatar comes from the profile the inbox already loaded; falls back to initials.
function _dmSetConvoHeader(convoId, name, isGroup) {
  const title = document.getElementById('dmTitle');
  if (!title) return;
  const peer = !isGroup ? (dmState.peers?.[convoId] || null) : null;
  const avatar = isGroup ? icn('users', 16) : initialsAvatar(name || 'Spotd User', '', peer?.avatar_emoji, peer?.avatar_url);
  title.style.textAlign = 'left';
  title.innerHTML = `<span class="dm-title-person">
    <span class="dm-title-avatar${isGroup ? ' dm-title-avatar--group' : ''}">${avatar}</span>
    <span class="dm-title-name">${esc(name || '')}</span>
  </span>`;
}
// Consecutive messages from one sender (within 5 min) form a group: tight
// spacing, joined corners, one timestamp at the end of the group.
const DM_GROUP_GAP_MS = 5 * 60 * 1000;
function _dmGroupMsgs(el) {
  const msgs = [...el.querySelectorAll(':scope > .dm-msg')];
  msgs.forEach((m, i) => {
    const prev = msgs[i - 1], next = msgs[i + 1];
    const joins = (a, b) => a && b && a.dataset.sender && a.dataset.sender === b.dataset.sender
      && Math.abs(Number(b.dataset.t) - Number(a.dataset.t)) <= DM_GROUP_GAP_MS;
    const first = !joins(prev, m), last = !joins(m, next);
    m.classList.toggle('dm-msg--first', first);
    m.classList.toggle('dm-msg--last', last);
    m.classList.toggle('dm-msg--mid', !first && !last);
  });
}

async function dmOpenConvo(convoId, name, isGroup, knownMembers) {
  if (!currentUser) { openAuth('signin'); return; }
  closeSubPage('pubProfilePage');

  const alreadyOpen       = dmState.activeConvoId === convoId;
  dmState.activeConvoId   = convoId;
  dmState.activeConvoName = name;
  dmState.isGroup         = isGroup;

  openDmTab();
  dmShowScreen('convo');
  _dmSetConvoHeader(convoId, name, isGroup);

  const bar = document.getElementById('dmMembersBar');
  if (isGroup) {
    bar.style.display = '';
    const renderMembers = (profs) => {
      const sorted = (profs || []).sort((a, b) => a.id === currentUser.id ? -1 : b.id === currentUser.id ? 1 : 0);
      bar.innerHTML = `<div class="dm-members-pills">${sorted.map(p =>
        `<div class="dm-member-pill"><span class="dm-member-avatar">${initialsAvatar((p.display_name||'User').split(' ')[0], '', p.avatar_emoji, p.avatar_url)}</span> ${esc((p.display_name||'User').split(' ')[0])}${p.id===currentUser.id?' (you)':''}</div>`
      ).join('')}</div>`;
    };
    if (knownMembers?.length) {
      renderMembers(knownMembers);
    } else {
      bar.innerHTML = '<div class="dm-members-pills"><div style="color:var(--muted);font-size:13px">Loading…</div></div>';
      (async () => {
        try {
          // Use the RPC, not a direct table select: the conversation_participants
          // RLS SELECT policy is `user_id = auth.uid()`, so a plain query only
          // returns YOUR own row (members bar would show just "you"). The RPC
          // (SECURITY DEFINER) returns every member, same as the inbox.
          const { data: parts } = await db.rpc('get_conversation_participants', { convo_ids: [convoId] });
          const ids = [...new Set((parts || []).map(p => p.user_id))];
          const { data: profs } = ids.length ? await db.from('profiles').select('id, display_name, avatar_emoji, avatar_url').in('id', ids) : { data: [] };
          if (!profs?.length) { bar.style.display = 'none'; return; }
          renderMembers(profs);
        } catch(e) { bar.style.display = 'none'; }
      })();
    }
  } else {
    bar.style.display = 'none';
    bar.innerHTML = '';
  }

  if (!alreadyOpen) {
    document.getElementById('dmMessages').innerHTML = '<div class="dm-loading">Loading…</div>';
    await dmLoadConvo();
    dmSubscribe();
  } else {
    dmScrollToBottom();
  }
}

async function dmLoadConvo() {
  const { data, error } = await db.from('messages')
    .select('id, sender_id, body, msg_type, venue_id, created_at')
    .eq('conversation_id', dmState.activeConvoId).order('created_at', { ascending: true });

  const el = document.getElementById('dmMessages');
  if (error) { el.innerHTML = '<div class="dm-empty">Failed to load.</div>'; return; }
  const msgs = data || [];

  const senderIds = [...new Set(msgs.map(m => m.sender_id).filter(Boolean))];
  const { data: profiles } = senderIds.length
    ? await db.from('profiles').select('id, display_name, avatar_emoji').in('id', senderIds) : { data: [] };
  const pMap = {};
  (profiles || []).forEach(p => { pMap[p.id] = p; });

  const venueIds = [...new Set(msgs.filter(m => m.venue_id).map(m => m.venue_id))];
  const { data: venues } = venueIds.length
    ? await db.from('venues').select('id, name, neighborhood, google_rating').in('id', venueIds) : { data: [] };
  const vMap = {};
  (venues || []).forEach(v => { vMap[v.id] = v; });

  if (!msgs.length) { el.innerHTML = '<div class="dm-empty">No messages yet.<br>Say hi! 👋</div>'; return; }
  el.innerHTML = msgs.map(m => dmRenderMsg(m, pMap, vMap)).join('');
  _dmGroupMsgs(el);
  _pfHydrateThumbs(el);
  dmScrollToBottom();

  await db.from('conversation_participants')
    .update({ last_read_at: new Date().toISOString() })
    .eq('conversation_id', dmState.activeConvoId).eq('user_id', currentUser.id);
}

function dmRenderMsg(m, pMap, vMap) {
  const isMine     = m.sender_id === currentUser.id;
  const senderName = isMine ? 'You' : (pMap[m.sender_id]?.display_name || 'User');
  const cls        = isMine ? 'dm-msg--mine' : 'dm-msg--theirs';
  const meta       = ` data-sender="${esc(String(m.sender_id || ''))}" data-t="${new Date(m.created_at).getTime() || 0}"`;
  const groupLabel = dmState.isGroup && !isMine ? `<div class="dm-sender-name">${esc(senderName)}</div>` : '';
  const time       = `<div class="dm-msg-time">${new Date(m.created_at).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'})}</div>`;
  if (m.msg_type === 'venue_share') {
    const v = vMap?.[m.venue_id] || {};
    const metaLine = [esc(v.neighborhood || ''), v.google_rating ? `<span class="dm-venue-rating">${ICN.star}${esc(String(v.google_rating))}</span>` : ''].filter(Boolean).join('<span class="dm-venue-sep" aria-hidden="true">·</span>');
    return `<div class="dm-msg dm-msg--venue ${cls}"${meta}>${groupLabel}
      <div class="dm-venue-card" role="button" tabindex="0" onclick="openModal('${m.venue_id}','venue')" aria-label="${esc(v.name || 'Venue')}">
        ${_pfThumbHTML(m.venue_id, v, _PF_PIN)}
        <div class="dm-venue-info">
          <div class="dm-venue-name">${esc(v.name || 'Venue')}</div>
          ${metaLine ? `<div class="dm-venue-meta">${metaLine}</div>` : ''}
        </div>
        <div class="dm-venue-arrow" aria-hidden="true">${icn('chevron', 16)}</div>
      </div>${time}</div>`;
  }
  return `<div class="dm-msg ${cls}"${meta}>${groupLabel}<div class="dm-bubble">${esc(m.body || '')}</div>${time}</div>`;
}

async function dmSend() {
  const input = document.getElementById('dmInput');
  const body  = input.value.trim();
  if (!body || !dmState.activeConvoId) return;
  if(typeof haptic==='function')haptic('medium');
  input.value = '';
  const el  = document.getElementById('dmMessages');
  const tmp = document.createElement('div');
  // dm-msg--sending lifts the bubble in (16-motion.css); --pending dims it
  // until the insert lands.
  tmp.className = 'dm-msg dm-msg--mine dm-msg--sending dm-msg--pending';
  tmp.dataset.sender = currentUser.id;
  tmp.dataset.t = String(Date.now());
  tmp.innerHTML = `<div class="dm-bubble">${esc(body)}</div>
    <div class="dm-msg-time">${new Date().toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'})}</div>`;
  el?.appendChild(tmp);
  if (el) _dmGroupMsgs(el);
  dmScrollToBottom();
  const { error } = await db.from('messages').insert({ conversation_id: dmState.activeConvoId, sender_id: currentUser.id, body, msg_type: 'text' });
  if (error) { showToast('Failed to send'); tmp.remove(); input.value = body; return; }
  tmp.classList.remove('dm-msg--pending');
}

async function dmSendVenue(venueId, convoId) {
  const { error } = await db.from('messages').insert({ conversation_id: convoId, sender_id: currentUser.id, venue_id: venueId, msg_type: 'venue_share' });
  if (error) { showToast('Failed to share venue'); return; }
  if(typeof haptic==='function')haptic('medium');
  showToast('Venue shared!');
  closeOverlay('modalOverlay');
  document.getElementById('dmSharePickerOverlay')?.remove();
}

async function dmStartNewConvo() {
  if (!currentUser) { openAuth('signin'); return; }
  const { data: following } = await db.from('user_follows').select('following_id').eq('follower_id', currentUser.id);
  const followIds = (following || []).map(f => f.following_id);
  const { data: profiles } = followIds.length
    ? await db.from('profiles').select('id, display_name, avatar_emoji, avatar_url').in('id', followIds) : { data: [] };
  dmShowPicker(profiles || [], false);
}

function dmShowPicker(users, isGroup) {
  window._dmPickerSelected = new Set();
  window._dmPickerUsers    = users;
  window._dmPickerIsGroup  = isGroup;
  openDmTab();
  dmShowScreen('picker');
  document.getElementById('dmTitle').textContent = isGroup ? 'New Group' : 'New Message';
  const btn = document.getElementById('dmPickerBtn');
  btn.textContent    = isGroup ? 'Create Group' : 'Start Chat';
  btn._pickerIsGroup = isGroup;
  document.getElementById('dmPickerScroll').innerHTML = `
    <div class="dm-picker-search-wrap">
      <input class="dm-picker-search" placeholder="Search by name…" oninput="dmFilterPicker(this.value)">
    </div>
    ${isGroup
      ? `<div class="dm-group-name-wrap"><input class="dm-picker-search" id="dmGroupName" placeholder="Group name (optional)…"></div>`
      : `<div class="dm-picker-toggle" onclick="dmShowPicker(window._dmPickerUsers,true)">${ICN.users} Create Group Instead</div>`
    }
    <div id="dmPickerList">
      ${users.length
        ? users.map(u => `
          <div class="dm-picker-row" id="dpick-${u.id}" onclick="dmPickerToggle('${u.id}',${isGroup})">
            <div class="dm-thread-avatar" style="width:40px;height:40px">${initialsAvatar(u.display_name||'User', '', u.avatar_emoji, u.avatar_url)}</div>
            <div style="flex:1;font-weight:600;font-size:15px">${esc(u.display_name||'User')}</div>
            <div class="dm-pick-check"></div>
          </div>`).join('')
        : '<div class="dm-empty">Follow people to message them</div>'
      }
    </div>`;
}
function dmShowUserPicker(users, isGroup) { dmShowPicker(users, isGroup); }

function dmFilterPicker(q) {
  document.querySelectorAll('.dm-picker-row').forEach(row => {
    row.style.display = row.textContent.toLowerCase().includes(q.toLowerCase()) ? '' : 'none';
  });
}

function dmPickerToggle(userId, isGroup) {
  const sel = window._dmPickerSelected, row = document.getElementById(`dpick-${userId}`);
  if (sel.has(userId)) { sel.delete(userId); row.classList.remove('dm-picker-row--selected'); }
  else {
    if (!isGroup) { sel.forEach(id => { document.getElementById(`dpick-${id}`)?.classList.remove('dm-picker-row--selected'); }); sel.clear(); }
    sel.add(userId); row.classList.add('dm-picker-row--selected');
  }
}

function dmCreateConvoFromPicker() { const btn = document.getElementById('dmPickerBtn'); dmCreateConvo(!!btn._pickerIsGroup); }

async function dmCreateConvo(isGroup) {
  const sel = window._dmPickerSelected;
  if (!sel?.size) { showToast('Select at least one person'); return; }
  const groupName = isGroup ? (document.getElementById('dmGroupName')?.value.trim() || null) : null;

  if (!isGroup && sel.size === 1) {
    const otherId = [...sel][0];
    const convoId = await findOrCreateDm(otherId);
    if (!convoId) { showToast('Failed to start conversation'); return; }
    const name = window._dmPickerUsers?.find(u => u.id === otherId)?.display_name || 'Chat';
    await dmOpenConvo(convoId, name, false);
    return;
  }

  const { data: convo, error: cErr } = await db.from('conversations').insert({ is_group: isGroup, name: groupName, created_by: currentUser.id }).select().single();
  if (cErr) { showToast('Failed to create conversation'); return; }
  const participantIds = [currentUser.id, ...[...sel]];
  const { error: pErr } = await db.from('conversation_participants').insert(participantIds.map(uid => ({ conversation_id: convo.id, user_id: uid })));
  if (pErr) { showToast('Failed to add participants'); return; }

  const others      = window._dmPickerUsers?.filter(u => sel.has(u.id)) || [];
  const myFirstName = (currentUser?.user_metadata?.full_name || 'You').split(' ')[0];
  const displayName = groupName || (isGroup ? [myFirstName, ...others.map(u => (u.display_name||'User').split(' ')[0])].join(', ') : (others[0]?.display_name || 'Chat'));
  const knownMembers = isGroup ? [
    { id: currentUser.id, display_name: currentUser.user_metadata?.full_name || 'You', avatar_emoji: null },
    ...others.map(u => ({ id: u.id, display_name: u.display_name, avatar_emoji: u.avatar_emoji || null }))
  ] : null;
  await dmOpenConvo(convo.id, displayName, isGroup, knownMembers);
}

// The ONE way to get a 1:1 thread with someone. Server-side RPC
// (get_or_create_dm, SECURITY DEFINER) looks up the existing pair thread or
// creates it in a single transaction. The old client-side lookup could never
// work: cp_select RLS only exposes YOUR participant rows, so "which
// conversations does the other person share with me?" always came back empty
// and every open/send inserted a fresh thread (Sexilexi7 ×4 in the inbox).
async function findOrCreateDm(otherId) {
  if (!currentUser || !otherId) return null;
  const { data, error } = await db.rpc('get_or_create_dm', { p_other: otherId });
  if (error) { console.warn('get_or_create_dm failed', error); return null; }
  return data || null;
}

async function dmOpenFromProfile(userId, displayName) {
  if (!currentUser) { openAuth('signin', 'messages'); return; }
  closeSubPage('pubProfilePage');
  const convoId = await findOrCreateDm(userId);
  if (!convoId) { showToast('Failed to start conversation'); return; }
  await dmOpenConvo(convoId, displayName, false);
}

async function dmOpenVenueSharePicker(venueId) {
  if (!currentUser) { openAuth('signin'); return; }

  // Load existing conversations
  const { data: myParts } = await db.from('conversation_participants').select('conversation_id').eq('user_id', currentUser.id);
  const convoIds = myParts?.length ? [...new Set(myParts.map(r => r.conversation_id))] : [];
  let convos = [], allParts = [], profiles = [];
  if (convoIds.length) {
    const [r1, r2] = await Promise.all([
      db.from('conversations').select('id, is_group, name, updated_at').in('id', convoIds).order('updated_at', { ascending: false }),
      db.rpc('get_conversation_participants', { convo_ids: convoIds }),
    ]);
    convos = r1.data || []; allParts = r2.data || [];
  }
  const otherIds = [...new Set((allParts).map(p=>p.user_id).filter(id=>id!==currentUser.id))];
  if (otherIds.length) { const { data } = await db.from('profiles').select('id, display_name, avatar_emoji').in('id', otherIds); profiles = data || []; }
  const pMap = {}; profiles.forEach(p => { pMap[p.id] = p; });
  const convoPartsMap = {}; allParts.forEach(p => { if (!convoPartsMap[p.conversation_id]) convoPartsMap[p.conversation_id] = []; if (p.user_id !== currentUser.id) convoPartsMap[p.conversation_id].push(p.user_id); });
  const seen = new Set();
  // Dedupe by id AND by participant set — one row per person / per group.
  // (convos are ordered by updated_at desc, so the most recent thread wins.)
  const uniqueConvos = convos.filter(c => {
    if (seen.has(c.id)) return false;
    const key = c.is_group ? 'c:' + c.id : 'u:' + (convoPartsMap[c.id] || []).slice().sort().join(',');
    if (seen.has(key)) return false;
    seen.add(c.id); seen.add(key);
    return true;
  });

  // Build conversation rows HTML
  const convoRowsHTML = uniqueConvos.map(c => {
    const others = convoPartsMap[c.id] || [];
    const myFirst = (currentUser?.user_metadata?.full_name || 'You').split(' ')[0];
    const name   = c.is_group ? (c.name || [myFirst,...others.map(id=>(pMap[id]?.display_name||'User').split(' ')[0])].join(', ')) : (pMap[others[0]]?.display_name || 'Spotd User');
    const avatar = c.is_group ? icn('users',20) : initialsAvatar(name, '', pMap[others[0]]?.avatar_emoji, pMap[others[0]]?.avatar_url);
    return `<div class="dm-thread-row dm-share-row" data-name="${esc(name.toLowerCase())}" onclick="dmSendVenue('${venueId}','${c.id}');document.getElementById('dmSharePickerOverlay').remove()">
      <div class="dm-thread-main"><div class="dm-thread-avatar">${avatar}</div><div class="dm-thread-info"><div class="dm-thread-name">${esc(name)}${c.is_group ? ' <span class="dm-group-pill">Group · ' + (others.length + 1) + '</span>' : ''}</div></div></div>
      <div class="dm-share-send-btn">Send</div>
    </div>`;
  }).join('');

  document.getElementById('dmSharePickerOverlay')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'dmSharePickerOverlay'; overlay.className = 'overlay';
  overlay.onclick = e => { if (e.target === overlay) dismissOverlay(overlay); };
  overlay.innerHTML = `<div class="sheet" style="max-height:60vh;overflow-y:auto;">
    <div class="sheet-handle"></div>
    <div class="sheet-title">Send to…</div>
    <input type="text" id="dmShareSearch" class="search-box" placeholder="Search by name…"
      style="margin-bottom:12px;width:100%;box-sizing:border-box;" autocomplete="off" autocorrect="off"
      oninput="dmFilterSharePicker(this.value)">
    <div id="dmShareSearchResults" style="display:none"></div>
    <div id="dmShareConvoList">${convoRowsHTML || '<div style="color:var(--muted);font-size:13px;padding:12px 0">No conversations yet</div>'}</div>
  </div>`;
  presentOverlay(overlay);
  // Auto-focus the search input
  setTimeout(() => document.getElementById('dmShareSearch')?.focus(), 700);

  // Store venueId for search result sends
  window._dmShareVenueId = venueId;
}

let _dmSearchTimeout = null;
function dmFilterSharePicker(query) {
  const q = query.trim().toLowerCase();
  const convoList = document.getElementById('dmShareConvoList');
  const searchResults = document.getElementById('dmShareSearchResults');

  // Filter existing conversations
  if (convoList) {
    convoList.querySelectorAll('.dm-share-row').forEach(row => {
      const name = row.dataset.name || '';
      row.style.display = name.includes(q) ? '' : 'none';
    });
  }

  // Search for users by name if query is 2+ chars
  if (q.length < 2) { if (searchResults) searchResults.style.display = 'none'; return; }

  clearTimeout(_dmSearchTimeout);
  _dmSearchTimeout = setTimeout(async () => {
    try {
      const { data: users } = await db.from('profiles')
        .select('id, display_name')
        .ilike('display_name', `%${q}%`)
        .neq('id', currentUser.id)
        .limit(8);
      if (!searchResults || !users?.length) { if (searchResults) searchResults.style.display = 'none'; return; }
      searchResults.style.display = 'block';
      searchResults.innerHTML = `<div style="font-size:11px;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);margin:8px 0 6px">People</div>`
        + users.map(u => `<div class="dm-thread-row dm-share-row"
          onclick="dmSendVenueToUser('${u.id}','${_jsq(u.display_name||'User')}')">
          <div class="dm-thread-main"><div class="dm-thread-avatar">${initialsAvatar(u.display_name || 'User', '', u.avatar_emoji, u.avatar_url)}</div>
          <div class="dm-thread-info"><div class="dm-thread-name">${esc(u.display_name || 'User')}</div></div></div>
          <div class="dm-share-send-btn">Send</div>
        </div>`).join('');
    } catch(e) {}
  }, 300);
}

async function dmSendVenueToUser(userId, displayName) {
  const venueId = window._dmShareVenueId;
  if (!venueId) return;
  document.getElementById('dmSharePickerOverlay')?.remove();
  showToast('Sending…');
  // Always the 1:1 thread with this person — never a group chat you both
  // happen to be in (the old "first shared conversation of any kind" lookup
  // could drop a venue into "Test" or "Hi").
  const convoId = await findOrCreateDm(userId);
  if (!convoId) { showToast('Failed to start conversation'); return; }
  await dmSendVenue(venueId, convoId);
  showToast(`Sent to ${displayName}`);
}

function dmSubscribe() {
  if (dmState.subscription) dmState.subscription.unsubscribe();
  dmState.subscription = db.channel('dm-' + dmState.activeConvoId)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `conversation_id=eq.${dmState.activeConvoId}` }, payload => {
      const m = payload.new;
      if (m.sender_id === currentUser.id) return;
      dmAppendMessage(m);
    }).subscribe();
}

async function dmAppendMessage(m) {
  const el = document.getElementById('dmMessages');
  if (!el) return;
  let venue = null;
  if (m.venue_id) { const { data } = await db.from('venues').select('id, name, neighborhood, google_rating').eq('id', m.venue_id).single(); venue = data; }
  let senderName = 'User';
  if (dmState.isGroup) { const { data } = await db.from('profiles').select('display_name').eq('id', m.sender_id).single(); senderName = data?.display_name || 'User'; }
  const pMap = { [m.sender_id]: { display_name: senderName } };
  const vMap = venue ? { [m.venue_id]: venue } : {};
  el.insertAdjacentHTML('beforeend', dmRenderMsg(m, pMap, vMap));
  _dmGroupMsgs(el);
  _pfHydrateThumbs(el);
  dmScrollToBottom();
  await db.from('conversation_participants').update({ last_read_at: new Date().toISOString() }).eq('conversation_id', dmState.activeConvoId).eq('user_id', currentUser.id);
}

async function dmRefreshBadge() {
  if (!currentUser) return;
  try {
    const { data: myParts } = await db.from('conversation_participants').select('conversation_id, last_read_at').eq('user_id', currentUser.id);
    if (!myParts?.length) { dmUpdateBadge(0); return; }
    const convoIds = myParts.map(r => r.conversation_id);
    const myReadMap = {}; myParts.forEach(r => { myReadMap[r.conversation_id] = r.last_read_at; });
    const { data: msgs } = await db.from('messages').select('conversation_id, sender_id, created_at').in('conversation_id', convoIds).neq('sender_id', currentUser.id);
    let unread = 0;
    (msgs || []).forEach(m => { const myRead = myReadMap[m.conversation_id]; if (!myRead || new Date(m.created_at) > new Date(myRead)) unread++; });
    dmUpdateBadge(unread);
  } catch(e) {}
}
// 2-min DM badge poll. Skips when the tab/app is hidden so we don't burn
// battery + bandwidth on backgrounded sessions; runs a fresh check the
// moment the page becomes visible again.
setInterval(() => {
  if (currentUser && document.visibilityState === 'visible') { dmRefreshBadge(); checkSocialNotifications(); }
}, 120000);
document.addEventListener('visibilitychange', () => {
  if (currentUser && document.visibilityState === 'visible') { dmRefreshBadge(); checkSocialNotifications(); }
});

function dmUpdateBadge(count) {
  // Update badge on profile DM button
  const badge = document.getElementById('pfDmBadge');
  if (badge) {
    if (count > 0) { badge.textContent = count > 9 ? '9+' : count; badge.style.display = ''; }
    else badge.style.display = 'none';
  }
  // Update badge on social feed header DM button
  const socialDmDot = document.getElementById('socialDmDot');
  if (socialDmDot) {
    socialDmDot.style.display = count > 0 ? '' : 'none';
  }
  // Also show indicator on profile nav tab when there are unread DMs
  const navBadge = document.getElementById('bnProfileBadge');
  if (navBadge) {
    if (count > 0) { navBadge.style.display = ''; }
    else navBadge.style.display = 'none';
  }
}

function dmScrollToBottom() {
  const el = document.getElementById('dmMessages');
  if (el) setTimeout(() => { el.scrollTop = el.scrollHeight; }, 50);
}

// Keyboard handling for the DM tab. The tab is `position:fixed; inset:0`, so it
// fills the layout viewport and the on-screen keyboard would otherwise sit on
// top of the compose bar. We shrink the flex column with `padding-bottom` equal
// to the keyboard height (from visualViewport) so the input rides just above the
// keyboard. IMPORTANT: we use padding-bottom, NOT `bottom`/`height` — those move
// the tab's edge and expose the app *behind* the tab during the keyboard's
// open/close animation. padding-bottom keeps the tab full-screen so the gap is
// the tab's own background, never the app. Reset to 0 when the keyboard hides.
function dmSyncViewport() {
  const tab = document.getElementById('dmTab');
  if (!tab || !tab.classList.contains('tab-open')) return;
  const vv = window.visualViewport;
  if (!vv) return;
  const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
  tab.style.paddingBottom = kb + 'px';
  // While the keyboard is up the compose bar's bottom safe-area padding becomes
  // a visible cream gap above the keys — collapse it via this class (CSS).
  tab.classList.toggle('dm-tab--kb', kb > 4);
  if (kb > 0) dmScrollToBottom();
}
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', dmSyncViewport);
  window.visualViewport.addEventListener('scroll', dmSyncViewport);
}

document.addEventListener('focusin', e => { if (e.target.id === 'dmInput') { dmSyncViewport(); setTimeout(dmScrollToBottom, 120); } });
document.addEventListener('focusout', e => { if (e.target.id === 'dmInput') { const tab = document.getElementById('dmTab'); if (tab) { tab.style.paddingBottom = ''; tab.classList.remove('dm-tab--kb'); } } });
document.addEventListener('focusout', e => {
  if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') {
    const sheet = e.target.closest('.sheet');
    if (sheet) setTimeout(() => { sheet.style.maxHeight = ''; }, 100);
  }
});
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', () => {
    const vv = window.visualViewport;
    document.querySelectorAll('.overlay.open .sheet').forEach(sheet => { sheet.style.maxHeight = vv.height * 0.92 + 'px'; });
    const focused = document.activeElement;
    if (focused && (focused.tagName === 'TEXTAREA' || focused.tagName === 'INPUT')) {
      const sheet = focused.closest('.sheet');
      if (sheet) setTimeout(() => { focused.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 50);
    }
  });
}


function selectProfileTab(tab, btn) {
  if(typeof haptic==='function')haptic('light');
  // Hide all tab content panels
  ['checkins','reviews','lists','tagged','hoods'].forEach(t => {
    const el = document.getElementById('my-tab-' + t);
    if (el) el.style.display = 'none';
  });
  // Show selected panel
  const target = document.getElementById('my-tab-' + tab);
  if (target) target.style.display = 'block';
  // Update active state on buttons (supports both old .profile-tab and new .pf-tab)
  document.querySelectorAll('.pf-tab, .profile-tab').forEach(b => {
    b.classList.remove('active', 'on');
  });
  if (btn) {
    btn.classList.add('on'); btn.classList.add('active');
    // Keep the active pill in view when the tab bar scrolls horizontally.
    btn.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  }
  if (tab === 'lists')  { loadMyLists(); renderSavedPosts(); }
  if (tab === 'tagged') loadMyTaggedPosts();
}

// Photos others have tagged the current user in. Wired from the Tagged
// tab on the profile. Each tile opens the immersive viewer at that photo.
async function loadMyTaggedPosts() {
  if (!currentUser) return;
  const grid = document.getElementById('myTaggedGrid');
  if (!grid) return;
  grid.innerHTML = _tileSkeletonHTML(6);
  const rows = await fetchTaggedPostsForUser(currentUser.id, 60);
  if (!grid.isConnected) return;
  // null = the read FAILED — never show "No one has tagged you yet" for it.
  if (rows === null) { grid.innerHTML = _pfErrorHTML('your tagged photos', 'loadMyTaggedPosts()'); return; }
  if (!rows.length) {
    grid.innerHTML = `<div class="pf-empty"><div class="pf-empty-icon">📷</div>No one has tagged you yet.</div>`;
    return;
  }
  grid.innerHTML = `<div class="pf-tagged-grid">${rows.map(r => {
    const photo = r.post.photo_url || (Array.isArray(r.post.media_urls) ? r.post.media_urls[0] : '') || '';
    const tagger = r.tagger?.display_name || 'Someone';
    const venue  = r.venue?.name || '';
    const safeUrl = (photo || '').replace(/'/g, "\\'");
    return `
      <button type="button" class="pf-tagged-tile" onclick="openTaggedPhoto('${r.post.id}')">
        ${photo ? `<img loading="lazy" decoding="async" src="${safeUrl}" alt="${esc(venue || 'Photo')}">` : '<div class="pf-tagged-placeholder">📷</div>'}
        <div class="pf-tagged-meta">
          <span class="pf-tagged-by">${esc(tagger)}</span>
          ${venue ? `<span class="pf-tagged-venue">${esc(venue)}</span>` : ''}
        </div>
      </button>`;
  }).join('')}</div>`;
}

// Opens the immersive viewer at a specific tagged photo. Always seeds the
// viewer with the exact post: the viewer's pool is filtered to the active
// feed tab, so a post filtered out of that tab would resolve to index 0 and
// open the WRONG photo (the tagged-grid bug). Same pattern as
// openPostFromNotification.
async function openTaggedPhoto(postId) {
  if (typeof haptic === 'function') haptic('light');
  const composed = `photo-${postId}`;
  const inFeed = (Array.isArray(_socialItems) ? _socialItems : []).find(i => i.id === composed);
  const item = inFeed || await fetchPostById(composed, 'photo');
  if (item === null) { showToast("Couldn't load this photo — try again"); return; }
  if (!item) { showToast('This photo is no longer available'); return; }
  if (typeof openImmersiveViewer === 'function') {
    openImmersiveViewer(composed, [item]);
  }
}

// ── CURATED LISTS ─────────────────────────────────────
async function loadMyLists() {
  if (!currentUser) return;
  const grid = document.getElementById('myListsGrid');
  if (!grid) return;
  grid.innerHTML = _rowSkeletonHTML(3);
  const lists = await fetchUserLists(currentUser.id);
  if (!grid.isConnected) return;
  // null = the read FAILED — never show "No lists yet" for it.
  if (lists === null) { grid.innerHTML = _pfErrorHTML('your lists', 'loadMyLists()'); return; }
  if (!lists.length) {
    grid.innerHTML = '<div class="pf-empty"><div class="pf-empty-icon">\uD83D\uDCCB</div>No lists yet \u2014 create one to curate your favorite spots!</div>';
    return;
  }
  grid.innerHTML = lists.map(function(l) {
    var count = l.list_items?.[0]?.count || 0;
    return '<div class="list-card" onclick="openListDetail(\'' + l.id + '\')">' +
      '<div class="list-card-emoji">' + (l.cover_emoji || '\uD83C\uDF78') + '</div>' +
      '<div class="list-card-body">' +
      '<div class="list-card-title">' + esc(l.title) + '</div>' +
      '<div class="list-card-meta">' + count + ' spot' + (count !== 1 ? 's' : '') + '</div>' +
      '</div>' +
      '<button class="list-card-del" onclick="event.stopPropagation();doDeleteList(\'' + l.id + '\')" title="Delete">&times;</button>' +
      '</div>';
  }).join('');
}

function openCreateListForm() {
  var emojis = ['\uD83C\uDF78','\uD83C\uDF7A','\uD83C\uDF77','\uD83C\uDF7B','\uD83C\uDF7E','\uD83E\uDD42','\uD83C\uDF79','\uD83C\uDF75','\uD83C\uDF2E','\uD83C\uDF55','\uD83C\uDF1F','\uD83D\uDD25','\u2764\uFE0F','\uD83C\uDF05','\uD83C\uDFB5','\uD83C\uDFC8','\uD83C\uDF34','\uD83D\uDC95','\uD83E\uDD29','\uD83C\uDF1E'];
  var html = '<div class="list-form-overlay" id="listFormOverlay" onclick="if(event.target===this)closeListForm()">' +
    '<div class="list-form-sheet">' +
    '<div class="list-form-header"><span>New List</span><button onclick="closeListForm()">&times;</button></div>' +
    '<input class="field list-form-title" id="listTitleInput" type="text" placeholder="List name (e.g. Date Night Gaslamp)" maxlength="80">' +
    '<textarea class="field list-form-desc" id="listDescInput" placeholder="Description (optional)" rows="2" maxlength="280"></textarea>' +
    '<div class="list-form-label">Cover emoji</div>' +
    '<div class="list-emoji-grid" id="listEmojiGrid">' +
    emojis.map(function(e) { return '<button class="list-emoji-btn' + (e === '\uD83C\uDF78' ? ' selected' : '') + '" data-emoji="' + e + '" onclick="pickListEmoji(this)">' + e + '</button>'; }).join('') +
    '</div>' +
    '<button class="desc-submit-btn" onclick="doCreateList()">Create List</button>' +
    '</div></div>';
  document.body.insertAdjacentHTML('beforeend', html);
}

function closeListForm() {
  var el = document.getElementById('listFormOverlay');
  if (el) el.remove();
}

function pickListEmoji(btn) {
  document.querySelectorAll('#listEmojiGrid .list-emoji-btn').forEach(function(b) { b.classList.remove('selected'); });
  btn.classList.add('selected');
}

async function doCreateList() {
  var title = document.getElementById('listTitleInput').value.trim();
  if (!title) { showToast('Enter a list name'); return; }
  var desc = document.getElementById('listDescInput').value.trim();
  var emojiBtn = document.querySelector('#listEmojiGrid .selected');
  var emoji = emojiBtn ? emojiBtn.dataset.emoji : '\uD83C\uDF78';
  var list = await createList(title, desc, emoji);
  if (list) {
    showToast('List created!');
    if (typeof haptic === 'function') haptic('medium');
    closeListForm();
    loadMyLists();
  } else {
    showToast('Could not create list');
  }
}

function doDeleteList(listId) {
  confirmAction({
    title: 'Delete this list?',
    message: 'The list and everything in it will be removed.',
    confirmText: 'Delete',
    danger: true,
    onConfirm: async () => {
      var ok = await deleteList(listId);
      if (ok) { showToast('List deleted'); loadMyLists(); }
    },
  });
}

async function openListDetail(listId) {
  var list = await fetchListDetail(listId);
  if (!list) { showToast('List not found'); return; }
  var isOwner = currentUser && list.user_id === currentUser.id;
  var authorName = list.profiles?.display_name || 'Someone';
  var items = list.items || [];

  var html = '<div class="sub-page" id="listDetailPage">' +
    '<div class="sub-page-header"><button class="sub-page-back" onclick="closeSubPage(\'listDetailPage\')">' + icn('back', 20) + '</button><span class="sub-page-title">List</span></div>' +
    '<div style="text-align:center;padding:20px 16px 0">' +
    '<div style="font-size:48px;margin-bottom:8px">' + (list.cover_emoji || '\uD83C\uDF78') + '</div>' +
    '<h2 style="font-family:\'Cabinet Grotesk\',sans-serif;font-weight:900;font-size:22px;color:var(--text);letter-spacing:-0.5px">' + esc(list.title) + '</h2>' +
    (list.description ? '<p style="font-size:13px;color:var(--muted);margin-top:4px">' + esc(list.description) + '</p>' : '') +
    '<div style="font-size:11px;color:var(--muted);margin-top:6px">by ' + esc(authorName) + ' \u00B7 ' + items.length + ' spot' + (items.length !== 1 ? 's' : '') + '</div>' +
    '<button class="list-share-btn" onclick="shareList(\'' + listId + '\',\'' + esc(list.title) + '\')">Share list</button>' +
    '</div>' +
    '<div style="padding:12px 16px">' +
    (items.length ? items.map(function(item) {
      var v = item.venues;
      if (!v) return '';
      var todayH = v.days && v.days.includes(TODAY) ? 'Open today' : '';
      return '<div class="list-venue-row" onclick="closeSubPage(\'listDetailPage\');openModal(\'' + v.id + '\',\'venue\')">' +
        (v.photo_url ? '<img class="list-venue-img" src="' + esc(v.photo_url) + '" alt="" loading="lazy" decoding="async" onerror="this.style.display=\'none\'">' : '<div class="list-venue-img" style="background:var(--coral-dim);display:flex;align-items:center;justify-content:center;font-size:20px">\uD83C\uDF7A</div>') +
        '<div class="list-venue-body">' +
        '<div class="list-venue-name">' + esc(v.name) + '</div>' +
        '<div class="list-venue-meta">' + esc(v.neighborhood || '') + (v.cuisine ? ' \u00B7 ' + esc(v.cuisine) : '') + (todayH ? ' \u00B7 ' + todayH : '') + '</div>' +
        (item.note ? '<div class="list-venue-note">\u201C' + esc(item.note) + '\u201D</div>' : '') +
        '</div>' +
        (isOwner ? '<button class="list-venue-remove" onclick="event.stopPropagation();doRemoveFromList(\'' + listId + '\',\'' + v.id + '\',this)">&times;</button>' : '') +
        '</div>';
    }).join('') : '<div class="pf-empty"><div class="pf-empty-icon">\uD83D\uDCCD</div>No spots added yet \u2014 add venues from their detail page</div>') +
    '</div></div>';

  // Remove existing if any
  var existing = document.getElementById('listDetailPage');
  if (existing) existing.remove();
  document.body.insertAdjacentHTML('beforeend', html);
  var page = document.getElementById('listDetailPage');
  page.style.display = 'block';
  requestAnimationFrame(function() { requestAnimationFrame(function() { page.classList.add('sub-page--open'); }); });
}

async function doRemoveFromList(listId, venueId, btn) {
  var ok = await removeFromList(listId, venueId);
  if (ok) {
    var row = btn.closest('.list-venue-row');
    if (row) { row.style.opacity = '0'; setTimeout(function() { row.remove(); }, 200); }
    showToast('Removed from list');
  }
}

function shareList(listId, title) {
  var url = window.location.origin + '/?list=' + listId;
  if (navigator.share) {
    navigator.share({ title: title + ' \u2014 Spotd', url: url }).catch(function() {});
  } else {
    navigator.clipboard.writeText(url).then(function() { showToast('Link copied!'); });
  }
}

// "Add to List" from venue modal
async function openAddToList(venueId) {
  if (!currentUser) { openAuth('signin'); return; }
  var lists = await fetchListsContainingVenue(venueId);
  document.getElementById('addToListOverlay')?.remove();
  var html = '<div class="sheet"><div class="sheet-handle"></div>' +
    '<div class="sheet-title">Add to list</div>' +
    // null = the read FAILED — never "No lists yet" at someone who has lists.
    (lists === null ? _pfErrorHTML('your lists', 'openAddToList(\'' + venueId + '\')') : lists.length ? lists.map(function(l) {
      return '<button class="add-list-row' + (l.hasVenue ? ' in-list' : '') + '" onclick="doAddToList(\'' + l.id + '\',\'' + venueId + '\',this)">' +
        '<span>' + (l.cover_emoji || '\uD83C\uDF78') + ' ' + esc(l.title) + '</span>' +
        '<span class="add-list-check">' + (l.hasVenue ? '\u2713' : '+') + '</span>' +
        '</button>';
    }).join('') : '<div style="padding:16px;color:var(--muted);text-align:center;font-size:13px">No lists yet</div>') +
    '<button class="add-list-new" onclick="dismissOverlay(document.getElementById(\'addToListOverlay\'));openCreateListForm()">+ Create new list</button>' +
    '</div>';
  var overlay = document.createElement('div');
  overlay.className = 'overlay'; overlay.id = 'addToListOverlay';
  overlay.onclick = function(e) { if (e.target === overlay) dismissOverlay(overlay); };
  overlay.innerHTML = html;
  presentOverlay(overlay);
}

async function doAddToList(listId, venueId, btn) {
  // In-flight guard + honest failure feedback (Sofia 2026-10-29):
  // addToList/removeFromList return false on a rejected write, but the
  // caller dropped that on the floor — a failed add/remove silently did
  // nothing (no toast, row unchanged), and a double-tap could issue two
  // inserts of the same venue into the same list. Disable the row while
  // its write is in flight and toast on failure, like every other
  // integrity fix in this family.
  if (btn.disabled) return;
  btn.disabled = true;
  var check = btn.querySelector('.add-list-check');
  if (btn.classList.contains('in-list')) {
    var ok = await removeFromList(listId, venueId);
    btn.disabled = false;
    if (ok) { btn.classList.remove('in-list'); if (check) check.textContent = '+'; showToast('Removed'); }
    else { showToast('Could not remove — try again'); }
  } else {
    var ok2 = await addToList(listId, venueId);
    btn.disabled = false;
    if (ok2) { btn.classList.add('in-list'); if (check) check.textContent = '\u2713'; showToast('Added!'); if (typeof haptic === 'function') haptic('light'); }
    else { showToast('Could not add — try again'); }
  }
}

// ── LEGAL PAGES ──────────────────────────────────────
function openLegalPage(page) {
  const el = document.getElementById('legalContent');
  if (page === 'privacy') {
    el.innerHTML = `
      <h2 style="font-size:20px;font-weight:800;margin-bottom:12px">Privacy Policy</h2>
      <p style="font-size:12px;color:var(--muted);margin-bottom:16px">Effective: March 2026</p>
      <div class="legal-body">
        <p>Spotd ("we", "us", "our") operates the Spotd mobile application and website (spotd.biz). This Privacy Policy explains how we collect, use, and protect your information.</p>
        <h3>Information We Collect</h3>
        <p><strong>Account data:</strong> When you create an account, we collect your email address, display name, and optionally your phone number.</p>
        <p><strong>Location data:</strong> With your permission, we collect your approximate location to show nearby venues and events. We use location only while the app is in use and do not track you in the background.</p>
        <p><strong>Usage data:</strong> We collect information about your interactions with the app, including check-ins, reviews, favorites, and social activity.</p>
        <p><strong>Photos:</strong> If you choose to upload check-in photos, we store them securely in our cloud storage.</p>
        <h3>How We Use Your Information</h3>
        <ul>
          <li>Display nearby happy hours, events, and venues</li>
          <li>Enable social features (check-ins, reviews, messaging)</li>
          <li>Send push notifications you've opted into</li>
          <li>Send promotional SMS messages if you've consented</li>
          <li>Improve the app experience and fix issues</li>
        </ul>
        <h3>Data Sharing</h3>
        <p>We do not sell your personal information. We share data only with:</p>
        <ul>
          <li><strong>Supabase:</strong> Our database and authentication provider</li>
          <li><strong>Google:</strong> If you sign in with Google OAuth</li>
          <li><strong>Apple:</strong> If you sign in with Apple</li>
        </ul>
        <h3>Data Retention & Deletion</h3>
        <p>You can delete your account and all associated data at any time from your Profile Settings. Upon deletion, we remove your profile, reviews, check-ins, messages, and favorites. Some anonymized aggregate data may be retained.</p>
        <h3>Your Rights</h3>
        <p>You may request access to, correction of, or deletion of your personal data at any time by emailing <a href="mailto:support@spotd.biz" style="color:var(--accent)">support@spotd.biz</a> or using the in-app account deletion feature.</p>
        <h3>Children's Privacy</h3>
        <p>Spotd is not intended for users under the age of 21. We do not knowingly collect information from anyone under 21.</p>
        <h3>Changes</h3>
        <p>We may update this policy from time to time. We will notify you of material changes via the app or email.</p>
        <h3>Contact</h3>
        <p>Questions? Email us at <a href="mailto:support@spotd.biz" style="color:var(--accent)">support@spotd.biz</a></p>
      </div>`;
  } else {
    el.innerHTML = `
      <h2 style="font-size:20px;font-weight:800;margin-bottom:12px">Terms of Service</h2>
      <p style="font-size:12px;color:var(--muted);margin-bottom:16px">Effective: March 2026</p>
      <div class="legal-body">
        <p>By using Spotd ("the App"), you agree to these Terms of Service. If you do not agree, do not use the App.</p>
        <h3>Eligibility</h3>
        <p>You must be at least 21 years of age to use Spotd. By creating an account, you confirm that you are 21 or older.</p>
        <h3>Account Responsibilities</h3>
        <p>You are responsible for maintaining the security of your account and for all activity under it. You agree to provide accurate information and keep it up to date.</p>
        <h3>Acceptable Use</h3>
        <p>You agree not to:</p>
        <ul>
          <li>Post false, misleading, or defamatory content</li>
          <li>Harass, bully, or threaten other users</li>
          <li>Upload illegal, obscene, or harmful content</li>
          <li>Spam or send unsolicited commercial messages</li>
          <li>Impersonate other users or entities</li>
          <li>Attempt to access other users' accounts</li>
          <li>Use the app for any unlawful purpose</li>
        </ul>
        <h3>User-Generated Content</h3>
        <p>You retain ownership of content you post (reviews, photos, comments). By posting, you grant Spotd a non-exclusive, worldwide license to display and distribute that content within the app. We may remove content that violates these terms.</p>
        <h3>Content Moderation</h3>
        <p>Users can report inappropriate content or users. We reserve the right to remove content and suspend or terminate accounts that violate these terms, at our sole discretion.</p>
        <h3>Venue Information</h3>
        <p>Happy hour times, deals, and event information are provided for convenience and may not always be current. Always verify directly with the venue.</p>
        <h3>Termination</h3>
        <p>You may delete your account at any time via Profile Settings. We may suspend or terminate accounts that violate these terms.</p>
        <h3>Disclaimer</h3>
        <p>Spotd is provided "as is" without warranties of any kind. We are not responsible for the accuracy of venue information or user-generated content.</p>
        <h3>Limitation of Liability</h3>
        <p>Spotd shall not be liable for any indirect, incidental, or consequential damages arising from your use of the app.</p>
        <h3>Contact</h3>
        <p>Questions? Email us at <a href="mailto:support@spotd.biz" style="color:var(--accent)">support@spotd.biz</a></p>
      </div>`;
  }
  openOverlay('legalOverlay');
}
function closeLegal(e) { if (e && e.target !== document.getElementById('legalOverlay')) return; closeOverlay('legalOverlay'); }

// ── AGE GATE ─────────────────────────────────────────
function checkAgeGate() {
  if (localStorage.getItem('spotd-age-verified')) return;
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.id = 'ageGateOverlay';
  overlay.style.zIndex = '99999';
  // sheet--no-x: the legally required gate must NOT get the auto-injected ✕
  // (dismissing it would bypass the age check).
  overlay.innerHTML = `
    <div class="sheet sheet--no-x" style="text-align:center">
      <div style="font-size:40px;margin-bottom:8px">🍸</div>
      <div style="font-weight:800;font-size:20px;margin-bottom:8px">Are you 21 or older?</div>
      <p style="color:var(--muted);font-size:14px;margin-bottom:20px;line-height:1.4">
        Spotd features bars, breweries, and happy hour deals.<br>You must be of legal drinking age to continue.
      </p>
      <button class="btn-submit" style="width:100%;margin-bottom:10px" onclick="confirmAge(true)">Yes, I'm 21+</button>
      <button style="width:100%;padding:13px;border-radius:12px;border:1.5px solid var(--border);background:none;color:var(--muted);font-family:'DM Sans',sans-serif;font-size:14px;cursor:pointer" onclick="confirmAge(false)">No, I'm under 21</button>
      <div style="margin-top:16px">
        <a href="#" onclick="event.preventDefault();openLegalPage('privacy')" style="font-size:12px;color:var(--muted)">Privacy Policy</a>
        <span style="color:var(--muted);font-size:12px"> · </span>
        <a href="#" onclick="event.preventDefault();openLegalPage('terms')" style="font-size:12px;color:var(--muted)">Terms of Service</a>
      </div>
    </div>`;
  presentOverlay(overlay);
}
function confirmAge(isOldEnough) {
  if (isOldEnough) {
    localStorage.setItem('spotd-age-verified', '1');
    const overlay = document.getElementById('ageGateOverlay');
    if (overlay) overlay.remove();
    // presentOverlay() locked body scroll; removing the node doesn't undo
    // it. With browse-first onboarding the user lands on the page-scrolled
    // feed, where this left every scroll dead (Shane, 2026-12-08).
    releaseScrollLockIfIdle();
  } else {
    document.getElementById('ageGateOverlay').querySelector('.sheet').innerHTML = `
      <div style="font-size:40px;margin-bottom:8px">🚫</div>
      <div style="font-weight:800;font-size:20px;margin-bottom:8px">Sorry!</div>
      <p style="color:var(--muted);font-size:14px;line-height:1.4">
        You must be 21 or older to use Spotd.<br>Come back when you're of legal drinking age!
      </p>`;
  }
}

// ── ACCOUNT DELETION ─────────────────────────────────
function doDeleteAccount() {
  if (!currentUser) return;
  // Two-step custom modal — confirm() and prompt() are both blocked in
  // iOS WKWebView, so we drive the double-confirmation through confirmAction.
  confirmAction({
    title: 'Delete your account?',
    message: 'This permanently removes your reviews, check-ins, favorites, messages, follows, and profile. It cannot be undone.',
    confirmText: 'Continue',
    danger: true,
    onConfirm: () => {
      confirmAction({
        title: 'Last chance.',
        message: 'Your account and all data will be deleted immediately. There is no recovery.',
        confirmText: 'Delete forever',
        cancelText: 'Keep my account',
        danger: true,
        onConfirm: () => _doDeleteAccountConfirmed(),
      });
    },
  });
}

async function _doDeleteAccountConfirmed() {
  if (!currentUser) return;
  try {
    showToast('Deleting account…');
    // Delete user data from all tables
    const userId = currentUser.id;
    await Promise.allSettled([
      db.from('reviews').delete().eq('user_id', userId),
      db.from('check_ins').delete().eq('user_id', userId),
      db.from('favorites').delete().eq('user_id', userId),
      db.from('social_likes').delete().eq('user_id', userId),
      db.from('social_comments').delete().eq('user_id', userId),
      db.from('messages').delete().eq('sender_id', userId),
      db.from('conversation_participants').delete().eq('user_id', userId),
      db.from('activity_feed').delete().eq('user_id', userId),
      db.from('neighborhood_follows').delete().eq('user_id', userId),
      db.from('user_follows').delete().eq('follower_id', userId),
      db.from('user_follows').delete().eq('followed_id', userId),
    ]);
    // Delete profile last
    await db.from('profiles').delete().eq('id', userId);
    // Sign out
    await authSignOut();
    showHome();
    showToast('Account deleted. We\'re sorry to see you go.');
  } catch(e) {
    showToast('Error deleting account. Please email support@spotd.biz');
    console.error('deleteAccount error', e);
  }
}

// ── REPORT / BLOCK ───────────────────────────────────
function openReportMenu(contentType, contentId, userId, isOwn) {
  if (!currentUser) { openAuth('signin'); return; }
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.onclick = e => { if (e.target === overlay) dismissOverlay(overlay); };

  // Retrieve meta from global map (populated during renderSocialItem)
  const meta = window._socialPostMeta?.[contentId] || null;

  if (isOwn === true) {
    // Own post — show edit + delete options
    const canEdit = contentId.startsWith('photo-'); // edit only supported for posts in checkin_photos table
    overlay.innerHTML = `
      <div class="sheet">
        <div class="sheet-handle"></div>
        <div style="font-weight:800;font-size:17px;margin-bottom:16px">Post Options</div>
        <div style="display:flex;flex-direction:column;gap:8px">
          ${canEdit ? `<button class="report-option" onclick="dismissOverlay(this.closest('.overlay'));openEditPost('${contentId}')">Edit post</button>` : ''}
          <button class="report-option report-option--block" id="deletePostBtn" onclick="doDeletePost('${contentType}','${contentId}',this)">Delete this post</button>
        </div>
      </div>`;
  } else {
    // Other user's post — show report/block options
    overlay.innerHTML = `
      <div class="sheet">
        <div class="sheet-handle"></div>
        <div style="font-weight:800;font-size:17px;margin-bottom:16px">Report</div>
        <div style="display:flex;flex-direction:column;gap:8px">
          <button class="report-option" onclick="submitReport('${contentType}','${contentId}','${userId}','spam',this)">Spam or fake</button>
          <button class="report-option" onclick="submitReport('${contentType}','${contentId}','${userId}','inappropriate',this)">Inappropriate or offensive</button>
          <button class="report-option" onclick="submitReport('${contentType}','${contentId}','${userId}','harassment',this)">Harassment or bullying</button>
          <button class="report-option" onclick="submitReport('${contentType}','${contentId}','${userId}','misinformation',this)">False information</button>
        </div>
        ${userId && userId !== currentUser.id ? `
          <div style="border-top:1px solid var(--border);margin-top:16px;padding-top:16px">
            <button class="report-option report-option--block" onclick="doBlockUser('${userId}',this)">Block this user</button>
          </div>` : ''}
      </div>`;
  }
  overlay._postMeta = meta;
  presentOverlay(overlay);
}

async function submitReport(contentType, contentId, reportedUserId, reason, btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Reporting…'; }
  try {
    await db.from('reports').insert({
      reporter_id: currentUser.id,
      content_type: contentType,
      content_id: contentId,
      reported_user_id: reportedUserId || null,
      reason: reason,
    });
    const overlay = btn?.closest('.overlay');
    if (overlay) dismissOverlay(overlay);
    showToast('Reported. We\'ll review this shortly.');
  } catch(e) {
    showToast('Report sent. Thank you.');
    const overlay = btn?.closest('.overlay');
    if (overlay) dismissOverlay(overlay);
  }
}

async function doBlockUser(userId, btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Blocking…'; }
  try {
    await db.from('blocked_users').insert({
      blocker_id: currentUser.id,
      blocked_id: userId,
    });
    const overlay = btn?.closest('.overlay');
    if (overlay) dismissOverlay(overlay);
    showToast('User blocked. You won\'t see their content.');
  } catch(e) {
    showToast('User blocked.');
    const overlay = btn?.closest('.overlay');
    if (overlay) dismissOverlay(overlay);
  }
}

// ════════════════════════════════════════════════════════
// STORIES — 24h ephemeral posts
// ════════════════════════════════════════════════════════

// (The old people-only stories strip moved into _outTonightStripHTML, item 6.)

let _storyViewerItems = [];
let _storyViewerIdx = 0;
let _storyViewerTimer = null;
const STORY_DURATION_MS = 5000;

async function openStoryViewer(userId) {
  if (typeof haptic === 'function') haptic('light');
  const items = await fetchUserStories(userId);
  if (!items.length) { showToast('Story expired'); return; }
  // Resolve the author profile for display in the viewer
  const meta = _socialStories.find(s => s.user_id === userId)
    || { display_name: 'User', avatar_url: null, avatar_emoji: null, is_official: false };
  _storyViewerItems = items;
  _storyViewerIdx = 0;

  let overlay = document.getElementById('storyViewer');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'storyViewer';
    overlay.className = 'stryv';
    document.body.appendChild(overlay);
  }
  const renderFrame = () => {
    const it = _storyViewerItems[_storyViewerIdx];
    if (!it) { closeStoryViewer(); return; }
    const photo = it.photo_url || (Array.isArray(it.media_urls) && it.media_urls[0]) || '';
    const dots = _storyViewerItems.map((_, i) => `<span class="stryv-pip${i === _storyViewerIdx ? ' active' : i < _storyViewerIdx ? ' done' : ''}"></span>`).join('');
    overlay.innerHTML = `
      <div class="stryv-pips">${dots}</div>
      <button class="stryv-close" onclick="closeStoryViewer()">✕</button>
      <header class="stryv-header">
        <div class="stryv-avatar">${initialsAvatar(meta.display_name || 'User', '', meta.avatar_emoji, meta.avatar_url)}</div>
        <div class="stryv-name">${esc(meta.display_name || 'User')}${officialBadge(meta)}</div>
        <div class="stryv-time">${fmtDate(it.created_at)}</div>
      </header>
      <div class="stryv-zone stryv-zone--prev" onclick="storyPrev()"></div>
      <div class="stryv-zone stryv-zone--next" onclick="storyNext()"></div>
      <div class="stryv-media">
        <img src="${esc(photo)}" alt="">
      </div>
      ${it.caption ? `<div class="stryv-caption">${esc(it.caption)}</div>` : ''}`;
    overlay.classList.add('stryv--open');
    document.body.style.overflow = 'hidden';
    clearTimeout(_storyViewerTimer);
    _storyViewerTimer = setTimeout(storyNext, STORY_DURATION_MS);
  };
  window.__storyRender = renderFrame;
  renderFrame();
}

function storyPrev() {
  if (_storyViewerIdx <= 0) { closeStoryViewer(); return; }
  _storyViewerIdx -= 1;
  if (typeof haptic === 'function') haptic('light');
  if (window.__storyRender) window.__storyRender();
}
function storyNext() {
  if (_storyViewerIdx >= _storyViewerItems.length - 1) { closeStoryViewer(); return; }
  _storyViewerIdx += 1;
  if (typeof haptic === 'function') haptic('light');
  if (window.__storyRender) window.__storyRender();
}
function closeStoryViewer() {
  clearTimeout(_storyViewerTimer);
  const overlay = document.getElementById('storyViewer');
  if (overlay) {
    overlay.classList.remove('stryv--open');
    document.body.style.overflow = '';
    setTimeout(() => overlay.remove(), 600);
  }
  _storyViewerItems = [];
  _storyViewerIdx = 0;
  window.__storyRender = null;
}

// ════════════════════════════════════════════════════════
// IMMERSIVE FEED VIEWER — full-screen swipeable
// Triggered by a "fullscreen" button on each card; uses the current
// _socialItems array as the navigable set so the experience stays in
// sync with whichever tab the user was on.
// ════════════════════════════════════════════════════════

let _immersiveItems = [];
let _immersiveIndex = 0;

function openImmersiveViewer(startPostId, seedItems) {
  // Normally the viewer list is whatever's currently visible in the feed. But
  // when opened from a notification for a post that isn't loaded (different
  // city / older than the feed window), the caller passes a seed array so the
  // single post can still be viewed full-screen.
  let pool;
  if (Array.isArray(seedItems) && seedItems.length) {
    pool = seedItems;
  } else {
    const tab = _socialActiveTab;
    const pinned = _socialItems.filter(i => i.type === 'editorial' && _socialPinnedIds.has(i.id));
    const tabFiltered = tab === 'following'
      ? _socialItems.filter(i => i.isFollowing)
      : tab === 'public'
      ? _socialItems.filter(i => !i.isFollowing)
      : _socialItems;
    pool = [...pinned, ...tabFiltered.filter(i => !pinned.some(p => p.id === i.id))];
  }
  // Only items with media (photo posts + multi-photo + editorial with hero image) work in immersive.
  _immersiveItems = pool.filter(i =>
    (i.media_urls && i.media_urls.length) || i.photo_url || i.meta?.photo_url || i.meta?.video_url
  );
  if (!_immersiveItems.length) { showToast('Nothing to view'); return; }
  // Never silently open index 0 when a specific post was requested but isn't
  // in the pool (tab filtering) — that shows the WRONG post. Callers that
  // target one post must seed it (see openPostFromNotification,
  // openTaggedPhoto).
  const foundIdx = startPostId ? _immersiveItems.findIndex(i => i.id === startPostId) : 0;
  if (startPostId && foundIdx < 0) { showToast('Nothing to view'); return; }
  _immersiveIndex = Math.max(0, foundIdx);

  let overlay = document.getElementById('immersiveViewer');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'immersiveViewer';
    overlay.className = 'imv';
    document.body.appendChild(overlay);
  }
  overlay.innerHTML = `
    <button class="imv-close" onclick="closeImmersiveViewer()">✕</button>
    <div class="imv-track" id="imvTrack">
      ${_immersiveItems.map((i, n) => `<div class="imv-slide" data-idx="${n}" data-post-id="${i.id}">${_immersiveSlideHTML(i)}</div>`).join('')}
    </div>`;
  overlay.classList.add('imv--open');
  document.body.style.overflow = 'hidden';

  // Snap to the start index after layout
  requestAnimationFrame(() => {
    const track = document.getElementById('imvTrack');
    if (track) track.scrollTop = _immersiveIndex * track.clientHeight;
    _immersiveBindScroll();
  });
}

function closeImmersiveViewer() {
  const overlay = document.getElementById('immersiveViewer');
  if (!overlay) return;
  overlay.classList.remove('imv--open');
  document.body.style.overflow = '';
  setTimeout(() => overlay.remove(), 600);
}

function _immersiveSlideHTML(item) {
  const photo = (item.media_urls && item.media_urls[0]) || item.photo_url || item.meta?.photo_url || '';
  const profile = item.profile || {};
  const name = profile.display_name || 'Someone';
  const avatar = initialsAvatar(name, '', profile.avatar_emoji, profile.avatar_url);
  const venueName = (state.venues || []).find(v => String(v.id) === String(item.venue_id))?.name || item.venue_name || '';
  const caption = item.caption || item.body || '';
  const liked = item._liked;
  const likes = item._likeCount || 0;
  const saved = item._saved;
  const cmts = item._commentCount || 0;
  return `
    <div class="imv-media">
      ${photo ? `<img src="${esc(photo)}" alt="" loading="lazy" decoding="async">` : '<div class="imv-noimage"></div>'}
      <div class="imv-grad"></div>
    </div>
    <div class="imv-rail">
      <button class="imv-rail-btn${liked ? ' on' : ''}" data-post-like-for="${item.id}" onclick="event.stopPropagation();doToggleLike('${item.id}','${item.type}',this)">
        ${liked ? '❤️' : '🤍'}<span>${likes || ''}</span>
      </button>
      <button class="imv-rail-btn" onclick="event.stopPropagation();openCommentsSheet('${item.id}','${item.type}')">💬<span>${cmts || ''}</span></button>
      <button class="imv-rail-btn${saved ? ' on' : ''}" data-post-save-for="${item.id}" onclick="event.stopPropagation();doToggleSave('${item.id}','${item.type}',this)">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="${saved ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
      </button>
    </div>
    <div class="imv-info">
      <div class="imv-info-user" style="cursor:pointer" onclick="event.stopPropagation();closeImmersiveViewer();openPublicProfile('${item.user_id}')">
        <div class="imv-info-avatar">${avatar}</div>
        <div class="imv-info-name">${esc(name)}${officialBadge(profile)}</div>
      </div>
      ${venueName ? `<div class="imv-info-venue" onclick="event.stopPropagation();closeImmersiveViewer();openModal('${item.venue_id}','venue')">📍 ${esc(venueName)}</div>` : ''}
      ${caption ? `<div class="imv-info-caption">${esc(caption)}</div>` : ''}
      ${_renderTaggedFriendsPill(item.tagged_friends)}
    </div>`;
}

function _immersiveBindScroll() {
  const track = document.getElementById('imvTrack');
  if (!track || track.dataset.bound) return;
  track.dataset.bound = '1';
  let raf;
  // passive: true lets iOS scroll the track without waiting for this handler
  // to ack — noticeably smoother on slow-scroll devices.
  track.addEventListener('scroll', () => {
    if (raf) cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const i = Math.round(track.scrollTop / track.clientHeight);
      if (i !== _immersiveIndex) {
        _immersiveIndex = i;
        if (typeof haptic === 'function') haptic('light');
      }
    });
  }, { passive: true });
}

async function openEditPost(postId) {
  if (!currentUser) { openAuth('signin'); return; }
  if (!postId.startsWith('photo-')) return;
  const realId = postId.slice(6);
  // Pull the latest from DB so we edit the source of truth
  let post = null;
  try {
    const { data } = await db.from('checkin_photos')
      .select('id, post_type, title, body, caption, pinned_until, user_id')
      .eq('id', realId).maybeSingle();
    post = data;
  } catch (e) {}
  if (!post || post.user_id !== currentUser.id) { showToast('Could not load post'); return; }

  const isEditorial = post.post_type === 'editorial';
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.id = 'editPostOverlay';
  overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
  overlay.innerHTML = `
    <div class="sheet sheet--tall">
      <div class="sheet-handle"></div>
      <div class="cp">
        <div class="cp-header">
          <button class="cp-cancel" onclick="document.getElementById('editPostOverlay').remove()">Cancel</button>
          <div style="font-family:'Cabinet Grotesk',sans-serif;font-weight:800;font-size:16px">Edit post</div>
          <button class="cp-submit" id="cpEditSave">Save</button>
        </div>
        ${isEditorial ? `<input class="cp-title-input" id="cpEditTitle" placeholder="Headline" maxlength="120" value="${esc(post.title || '')}">` : ''}
        <textarea class="cp-body" id="cpEditBody" placeholder="${isEditorial ? 'Body' : 'Caption'}" style="min-height:160px">${esc(isEditorial ? (post.body || '') : (post.caption || ''))}</textarea>
        ${isEditorial ? `<div class="cp-pin-row"><label><input type="checkbox" id="cpEditPin" ${post.pinned_until && new Date(post.pinned_until) > new Date() ? 'checked' : ''}> 📌 Pin (or extend pin) for 7 days</label></div>` : ''}
        <p class="cp-hint">Saved edits show an "edited" tag on the post.</p>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  setTimeout(() => document.getElementById('cpEditBody')?.focus(), 700);

  document.getElementById('cpEditSave').addEventListener('click', async () => {
    const btn = document.getElementById('cpEditSave');
    btn.disabled = true; btn.textContent = 'Saving…';
    const bodyText = document.getElementById('cpEditBody').value.trim();
    const titleText = isEditorial ? document.getElementById('cpEditTitle').value.trim() : null;
    const pin = isEditorial ? !!document.getElementById('cpEditPin')?.checked : null;
    const patch = isEditorial
      ? { title: titleText, body: bodyText, pinnedUntilDays: pin ? 7 : 0 }
      : { caption: bodyText };
    const res = await updateMyPost(realId, patch);
    if (res?.error) { showToast('Save failed'); btn.disabled = false; btn.textContent = 'Save'; return; }
    showToast('Post updated');
    overlay.remove();
    if (typeof loadSocialFeed === 'function') loadSocialFeed({ force: true });
  });
}

async function doDeletePost(postType, postId, btn) {
  // Two-tap confirmation (confirm() is blocked in iOS WKWebView)
  if (!btn._confirmed) {
    btn._confirmed = true;
    btn.textContent = 'Tap again to confirm';
    btn.style.background = 'var(--coral)';
    btn.style.color = '#fff';
    setTimeout(() => {
      if (btn && btn._confirmed) {
        btn._confirmed = false;
        btn.textContent = 'Delete this post';
        btn.style.background = '';
        btn.style.color = '';
      }
    }, 3000);
    return;
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Deleting…'; }
  try {
    const overlay = btn?.closest('.overlay');
    const meta = overlay?._postMeta || null;
    await deleteActivityPost(postId, postType, meta);
    if (overlay) dismissOverlay(overlay);
    showToast('Post deleted');
    _socialLoading = false;
    loadSocialFeed({ force: true });
  } catch(e) {
    console.error('doDeletePost error:', e);
    showToast('Could not delete — try again');
    if (btn) { btn.disabled = false; btn.textContent = 'Delete this post'; btn._confirmed = false; }
  }
}

// ── APPLE SIGN IN ────────────────────────────────────
async function doAppleSignIn() {
  if(typeof haptic==='function')haptic('medium');
  track('login_attempt', { method: 'apple' });
  track('auth_method_clicked', { method: 'apple' });
  try {
    // On native iOS, use skipBrowserRedirect so we can route through ASWebAuthenticationSession
    if (window.spotdNative?.openOAuth) {
      const { data, error } = await db.auth.signInWithOAuth({
        provider: 'apple',
        options: {
          redirectTo: 'spotd://auth-callback',
          skipBrowserRedirect: true,
        }
      });
      if (error) throw error;
      if (data?.url) window.spotdNative.openOAuth(data.url);
      return { data, error: null };
    }
    const { data, error } = await db.auth.signInWithOAuth({
      provider: 'apple',
      options: {
        redirectTo: window.location.origin + '/?auth_callback=1',
      }
    });
    if (error) throw error;
    return { data, error: null };
  } catch(e) {
    showToast('Error: ' + e.message);
    return { error: { message: e.message } };
  }
}

// ── ADMIN INLINE EDIT ────────────────────────────────
function adminEditVenue(id) {
  const v = state.venues.find(x => x.id === id);
  if (!v || !isAdmin()) return;

  const amenityKeys = ['has_happy_hour','has_sports_tv','is_dog_friendly','has_live_music','has_karaoke','has_trivia','has_bingo','has_comedy'];
  const amenityLabels = { has_happy_hour:'Happy Hour', has_sports_tv:'Sports TV', is_dog_friendly:'Dog Friendly', has_live_music:'Live Music', has_karaoke:'Karaoke', has_trivia:'Trivia', has_bingo:'Bingo', has_comedy:'Comedy' };

  document.getElementById('modalContent').innerHTML = `
    <div class="admin-edit-form">
      <div class="admin-edit-header">
        <span class="admin-edit-title">Edit Venue</span>
        <button class="admin-edit-cancel" onclick="openModal('${id}','venue')">Cancel</button>
      </div>
      ${v.active === false ? `<div class="admin-status-pill admin-status-pill--inactive">⚠ Currently hidden from users</div>` : ''}
      <div class="admin-field"><label>Name</label><input id="ae-name" value="${esc(v.name || '')}"></div>
      <div class="admin-field"><label>Neighborhood</label><input id="ae-neighborhood" value="${esc(v.neighborhood || '')}"></div>
      <div class="admin-field"><label>Address</label><input id="ae-address" value="${esc(v.address || '')}"></div>
      <div class="admin-field"><label>Cuisine</label><input id="ae-cuisine" value="${esc(v.cuisine || '')}"></div>
      <div class="admin-field"><label>Hours</label><input id="ae-hours" value="${esc(v.hours || '')}" placeholder="e.g. 11am – 10pm"></div>
      <div class="admin-field"><label>Website URL</label><input id="ae-url" value="${esc(v.url || '')}"></div>
      <div class="admin-field">
        <label>Days Open</label>
        <div class="admin-days">${DAYS.map(d => `<button class="admin-day-btn${(v.days || []).includes(d) ? ' on' : ''}" onclick="this.classList.toggle('on')" data-day="${d}">${d}</button>`).join('')}</div>
      </div>
      <div class="admin-field">
        <label>Deals (one per line)</label>
        <textarea id="ae-deals" rows="4" placeholder="$5 margaritas Mon-Fri 4-6pm">${(v.deals || []).join('\n')}</textarea>
      </div>
      <div class="admin-field">
        <label>Promo Code</label>
        <input id="ae-promo" value="${esc(v.promo_code || '')}">
      </div>
      <div class="admin-field">
        <label>Promo Description</label>
        <input id="ae-promo-desc" value="${esc(v.promo_description || '')}">
      </div>
      <div class="admin-field">
        <label>Photo URL</label>
        <input id="ae-photo" value="${esc(v.photo_url || '')}">
      </div>
      <div class="admin-field">
        <label>Amenities</label>
        <div class="admin-amenities">${amenityKeys.map(k => `<label class="admin-amenity-check"><input type="checkbox" data-key="${k}" ${v[k] ? 'checked' : ''}><span>${amenityLabels[k]}</span></label>`).join('')}</div>
      </div>
      <button class="admin-save-btn" onclick="adminSaveVenue('${id}')">Save Changes</button>
      <button class="admin-deactivate-btn${v.active === false ? ' admin-deactivate-btn--reactivate' : ''}"
              onclick="adminToggleVenueActive('${id}')">
        ${v.active === false ? '↩ Reactivate venue' : '🚫 Deactivate venue'}
      </button>
      <div class="admin-deactivate-hint">
        ${v.active === false
          ? 'Reactivating will make this venue visible to users again.'
          : "Deactivating hides the venue from the app immediately. It stays in the database — you can reactivate any time."}
      </div>
    </div>`;
}

async function adminToggleVenueActive(id) {
  if (!isAdmin() || !_accessToken) return;
  const v = state.venues.find(x => x.id === id);
  if (!v) return;
  const turningOff = v.active !== false;
  const verb = turningOff ? 'Deactivate' : 'Reactivate';

  const btn = document.querySelector('.admin-deactivate-btn');
  if (!btn) return;

  // Two-tap confirmation — confirm() is blocked in iOS WKWebView, so a native
  // browser dialog would silently no-op here. First tap arms the button (3s
  // window), second tap performs the action.
  if (!btn._confirmed) {
    btn._confirmed = true;
    const orig = btn.textContent;
    btn.textContent = 'Tap again to confirm';
    btn.style.background = 'var(--coral)';
    btn.style.color = '#fff';
    btn.style.borderColor = 'var(--coral)';
    btn._armTimeout = setTimeout(() => {
      if (btn && btn._confirmed) {
        btn._confirmed = false;
        btn.textContent = orig;
        btn.style.background = '';
        btn.style.color = '';
        btn.style.borderColor = '';
      }
    }, 3000);
    return;
  }
  clearTimeout(btn._armTimeout);
  btn._confirmed = false;
  btn.disabled = true;
  btn.textContent = `${verb}…`;

  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/venues?id=eq.${id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'apikey': SUPABASE_ANON_KEY,
        'Authorization': `Bearer ${_accessToken}`,
        'Prefer': 'return=minimal',
      },
      body: JSON.stringify({ active: !turningOff }),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);

    // Update local cache so the form reflects the new state without a re-fetch.
    v.active = !turningOff;
    // Drop deactivated venues from the in-memory list so cards/maps refresh.
    if (turningOff) {
      state.venues = state.venues.filter(x => x.id !== id);
    }

    showToast(turningOff ? 'Venue deactivated' : 'Venue reactivated');
    if (typeof haptic === 'function') haptic('success');

    // Re-render the cards grid so the deactivated venue disappears.
    if (typeof renderCards === 'function') renderCards();

    if (turningOff) {
      // Close the modal — the venue is no longer in state.
      if (typeof closeOverlay === 'function') closeOverlay('modalOverlay');
    } else {
      // Re-render the edit form with updated active state.
      adminEditVenue(id);
    }
  } catch (e) {
    btn.disabled = false;
    btn.style.background = '';
    btn.style.color = '';
    btn.style.borderColor = '';
    btn.textContent = turningOff ? '🚫 Deactivate venue' : '↩ Reactivate venue';
    showToast(`${verb} failed: ${e.message}`);
  }
}

async function adminSaveVenue(id) {
  if (!isAdmin() || !_accessToken) return;
  const btn = document.querySelector('.admin-save-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }

  const days = [...document.querySelectorAll('.admin-day-btn.on')].map(b => b.dataset.day);
  const dealsRaw = document.getElementById('ae-deals').value.trim();
  const deals = dealsRaw ? dealsRaw.split('\n').map(d => d.trim()).filter(Boolean) : [];

  const amenities = {};
  document.querySelectorAll('.admin-amenities input[type=checkbox]').forEach(cb => {
    amenities[cb.dataset.key] = cb.checked;
  });

  const payload = {
    name: document.getElementById('ae-name').value.trim(),
    neighborhood: document.getElementById('ae-neighborhood').value.trim() || null,
    address: document.getElementById('ae-address').value.trim() || null,
    cuisine: document.getElementById('ae-cuisine').value.trim() || null,
    hours: document.getElementById('ae-hours').value.trim() || null,
    url: document.getElementById('ae-url').value.trim() || null,
    days: days,
    deals: deals.length ? deals : null,
    promo_code: document.getElementById('ae-promo').value.trim() || null,
    promo_description: document.getElementById('ae-promo-desc').value.trim() || null,
    photo_url: document.getElementById('ae-photo').value.trim() || null,
    ...amenities
  };

  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/venues?id=eq.${id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'apikey': SUPABASE_ANON_KEY,
        'Authorization': `Bearer ${_accessToken}`,
        'Prefer': 'return=minimal'
      },
      body: JSON.stringify(payload)
    });
    if (!r.ok) throw new Error('Save failed');

    // Update local cache
    const v = state.venues.find(x => x.id === id);
    if (v) Object.assign(v, payload);

    openModal(id, 'venue');
    if (typeof haptic === 'function') haptic('success');
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = 'Save Changes'; }
    showToast('Save failed: ' + e.message);
  }
}

// ── BOOT ──────────────────────────────────────────────
// Called here — after ALL functions above are defined —
// so onAuthChange exists when initAuth fires the callback.
checkAgeGate();
initAuth();
