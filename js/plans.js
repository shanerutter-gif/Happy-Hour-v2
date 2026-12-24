/* ═══════════════════════════════════════════════════════
   PLANS.JS — Spotd's venue plans. The one copy, shared by:
     · business-landing.html (payment buttons in the pricing section)
     · business-portal.html  ("Your plan" page)
     · api/stripe-webhook.js (which plan a payment is for)
     · api/happy-hour.js + api/spots.js (is this venue Pro?)
   The landing page's pricing cards are plain HTML so they can be
   indexed; tests/venue-plans.test.mjs fails if they drift from PLANS.
   ═══════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  /* ▼▼▼ STRIPE PAYMENT LINKS: the only place they are set ▼▼▼
     Replace the whole URL on each line with the real Payment Link.
     While a line still says STRIPE_LINK_…, its buttons open an email to
     Spotd and say that online checkout isn't open yet. */
  var STRIPE_LINK_PRO     = 'https://buy.stripe.com/STRIPE_LINK_PRO';
  var STRIPE_LINK_MANAGED = 'https://buy.stripe.com/STRIPE_LINK_MANAGED';
  /* ▲▲▲ ─────────────────────────────────────────────── ▲▲▲ */

  var CONTACT = 'shane@spotd.biz';

  var PLANS = [
    {
      id: 'free', name: 'Claim', price: 'Free', per: '',
      blurb: 'Take control of your listing. No credit card needed.',
      features: [
        'Control your hours, photos and deals',
        'Unlimited edits',
        'Add events, amenity tags and a promo code',
        'See how often your listing is seen and opened',
      ],
    },
    {
      id: 'pro', name: 'Spotd Pro', price: '$39', per: '/mo per venue', cents: 3900,
      blurb: 'Get in front of more people who are choosing where to go.',
      features: [
        'Everything in Claim',
        'Featured first on your neighborhood page and in matching searches',
        'Verified Pro badge on your listing',
        'Happy-hour and deal boosts: you lead your neighborhood when people filter by day or by what\u2019s on now',
        'Full analytics: views, saves, directions taps and check-ins',
      ],
    },
    {
      id: 'managed', name: 'Spotd Managed', price: '$149', per: '/mo per venue', cents: 14900,
      blurb: 'We run your listing for you.',
      features: [
        'Everything in Spotd Pro',
        'We keep your hours, deals and photos current',
        'A performance report every month',
      ],
    },
  ];
  var LINKS = { pro: STRIPE_LINK_PRO, managed: STRIPE_LINK_MANAGED };

  function plan(id) {
    for (var i = 0; i < PLANS.length; i++) if (PLANS[i].id === id) return PLANS[i];
    return PLANS[0];
  }

  // The venue's plan id; anything unknown or missing reads as free.
  function tierOf(v) {
    var t = v && v.plan_tier;
    return t === 'pro' || t === 'managed' ? t : 'free';
  }
  function isPaid(v) { return tierOf(v) !== 'free'; }

  function linkReady(id) {
    var l = LINKS[id];
    return typeof l === 'string' && /^https:\/\//.test(l) && l.indexOf('STRIPE_LINK_') === -1;
  }

  function mailto(subject, body) {
    return 'mailto:' + CONTACT + '?subject=' + encodeURIComponent(subject) + (body ? '&body=' + encodeURIComponent(body) : '');
  }

  // Where a plan's button goes. ctx.venueId rides along as Stripe's
  // client_reference_id, which is how the webhook knows which venue paid.
  function checkoutHref(id, ctx) {
    ctx = ctx || {};
    var p = plan(id);
    if (!linkReady(id)) {
      return mailto(p.name + (ctx.venueName ? ' for ' + ctx.venueName : ''),
        'I\u2019d like ' + p.name + ' for ' + (ctx.venueName || '[your venue name and city]') + '.');
    }
    var q = [];
    if (ctx.venueId) q.push('client_reference_id=' + encodeURIComponent(ctx.venueId));
    if (ctx.email) q.push('prefilled_email=' + encodeURIComponent(ctx.email));
    if (!q.length) return LINKS[id];
    return LINKS[id] + (LINKS[id].indexOf('?') === -1 ? '?' : '&') + q.join('&');
  }

  // Which plan a Stripe subscription is for: an explicit plan_tier in its
  // metadata wins, else the nearest list price per venue per month (so a
  // discounted or yearly price still lands on the right plan).
  function tierForStripe(metadata, unitAmount, interval) {
    var m = metadata && (metadata.plan_tier || metadata.tier);
    if (m === 'pro' || m === 'managed') return m;
    var monthly = Number(unitAmount) || 0;
    if (interval === 'year') monthly = monthly / 12;
    return monthly >= (plan('pro').cents + plan('managed').cents) / 2 ? 'managed' : 'pro';
  }

  // Browser only: point every [data-plan-link="pro|managed"] at its checkout
  // and show [data-plan-pending] notes while checkout isn't open.
  function wireLinks(scope, ctx) {
    var els = (scope || document).querySelectorAll('[data-plan-link]');
    for (var i = 0; i < els.length; i++) els[i].setAttribute('href', checkoutHref(els[i].getAttribute('data-plan-link'), ctx));
    var notes = (scope || document).querySelectorAll('[data-plan-pending]');
    for (var j = 0; j < notes.length; j++) notes[j].hidden = linkReady(notes[j].getAttribute('data-plan-pending'));
  }

  var API = { PLANS: PLANS, LINKS: LINKS, CONTACT: CONTACT, plan: plan, tierOf: tierOf, isPaid: isPaid,
              linkReady: linkReady, mailto: mailto, checkoutHref: checkoutHref, tierForStripe: tierForStripe, wireLinks: wireLinks };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.SpotdPlans = API;
})(typeof window !== 'undefined' ? window : globalThis);
