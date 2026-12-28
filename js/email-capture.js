/* email-capture.js — the ONE sitewide email signup ("We watch this page for you").
 *
 * The same file runs in two places:
 *   · edge renderers import it (module.exports) and print the inline block
 *     into the page with block(ctx)
 *   · the browser loads it, wires that block, and adds the two other
 *     placements from the same context: the slim bar on phones and the
 *     exit-intent dialog on desktop
 * Static pages just carry <div data-email-capture></div>; the script fills it.
 *
 * Copy lives in hook() / done() and nowhere else. Signups go to
 * POST /api/email-signup, which stores them in newsletter_subscribers and
 * answers with what was actually saved; the success message is built from that
 * answer, never from the page.
 *
 * Suppression (localStorage + cookie, both first-party):
 *   spotd_ec_bar / spotd_ec_exit   that placement has been shown once
 *   spotd_ec_done                  signed up: no bar and no dialog, ever again
 * The inline block stays on every page, so someone who follows one venue can
 * follow the next. Nothing on the page is hidden or gated.
 */
(function (root) {
  'use strict';

  var CSS_HREF = '/css/email-capture.css?v=20261228a';
  var API = '/api/email-signup';

  // Live markets (mirrors CITIES in js/app.js; the test compares them).
  var CITY_NAMES = {
    'san-diego': 'San Diego', 'orange-county': 'Orange County', 'los-angeles': 'Los Angeles',
    'new-york': 'New York', 'chicago': 'Chicago', 'austin': 'Austin', 'miami': 'Miami'
  };
  var DEFAULT_CITY = 'san-diego';

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // "Bub's" → "Bub's happy hour", "Taps" → "Taps' happy hour", "Encore" → "Encore's".
  function possessive(name) {
    var n = String(name || '').trim();
    if (/['’]s$/i.test(n)) return n;
    return /s$/i.test(n) ? n + '\'' : n + '\'s';
  }

  /* ctx = { type: 'venue'|'neighborhood'|'city'|'other',
   *         venueId, venueName, hasHH,       (venue pages)
   *         hood, hoodSlug, spots,           (spots = happy hours listed in the area, when known)
   *         city }                           (slug) */
  function normalize(ctx) {
    var c = ctx || {}, out = {
      type: c.type || 'other', venueId: c.venueId || '', venueName: c.venueName || '',
      hasHH: c.hasHH !== false, hood: c.hood || '', hoodSlug: c.hoodSlug || '',
      spots: c.spots == null || c.spots === '' ? null : Number(c.spots),
      city: CITY_NAMES[c.city] ? c.city : DEFAULT_CITY
    };
    if (out.type === 'venue' && !(out.venueId && out.venueName)) out.type = out.hood ? 'neighborhood' : 'city';
    if (out.type === 'neighborhood' && !out.hood) out.type = 'city';
    return out;
  }
  function cityName(slug) { return CITY_NAMES[slug] || CITY_NAMES[DEFAULT_CITY]; }
  function areaOf(c) { return c.hood && (c.type === 'venue' || c.type === 'neighborhood') ? c.hood : cityName(c.city); }

  // One id per thing watched; the same string the server stores as signup_key.
  function keyOf(ctx) {
    var c = normalize(ctx);
    if (c.type === 'venue') return 'venue:' + c.venueId;
    if (c.type === 'neighborhood') return 'hood:' + c.city + '/' + c.hoodSlug;
    return 'city:' + c.city;
  }

  function hook(ctx) {
    var c = normalize(ctx), area = areaOf(c);
    if (c.type === 'venue') {
      return {
        // A venue with no happy hour listed never gets copy that says it has one.
        text: c.hasHH
          ? 'Prices change. Get told when ' + possessive(c.venueName) + ' happy hour changes, plus the best of ' + area + ' every Friday.'
          : 'Happy hours change. Get told if ' + c.venueName + ' adds one, plus the best of ' + area + ' every Friday.',
        short: c.hasHH ? 'Get told when ' + possessive(c.venueName) + ' happy hour changes.' : 'Get told if ' + c.venueName + ' adds a happy hour.',
        note: 'We watch this page for you. One email when it changes, one on Fridays.',
        button: 'Watch it for me'
      };
    }
    // Small areas can't fill a list of five, so they don't promise one.
    var five = c.type !== 'neighborhood' || c.spots == null || c.spots >= 5;
    return {
      text: 'The ' + (five ? '5 ' : '') + 'best happy hours in ' + area + ' this weekend. Every Friday at 4.',
      short: 'The ' + (five ? '5 ' : '') + 'best happy hours in ' + area + '. Fridays at 4.',
      note: 'Happy hours change. We watch them for you and send what\'s worth it.',
      button: 'Send it to me'
    };
  }

  // saved = what the server stored: { venue, neighborhood, city }.
  function done(saved, ctx) {
    var c = normalize(ctx), s = saved || {};
    var area = s.neighborhood || s.city || areaOf(c);
    if (s.venue) {
      return { title: 'We\'re watching ' + s.venue + ' for you.',
        text: (c.hasHH ? 'You\'ll hear from us when its happy hour changes' : 'You\'ll hear from us if it adds a happy hour') + ', and you\'re down for the best of ' + area + ' on Fridays.' };
    }
    return { title: 'You\'re on the ' + area + ' list.', text: 'The best happy hours in ' + area + ', Fridays at 4.' };
  }

  function formHTML(ctx, placement) {
    var h = hook(ctx), id = 'ec-email-' + placement;
    // return false: if this script never loads, a plain submit would put the
    // address in the page URL.
    return '<form class="ec-form" novalidate onsubmit="return false" data-ec-form="' + placement + '">' +
      '<label class="ec-sr" for="' + id + '">Email address</label>' +
      '<input class="ec-input" id="' + id + '" name="email" type="email" inputmode="email" autocomplete="email" autocapitalize="off" spellcheck="false" placeholder="you@email.com" required>' +
      '<input class="ec-hp" type="text" name="ec_hp" tabindex="-1" autocomplete="off" aria-hidden="true">' +
      '<button class="ec-btn" type="submit" data-track="email-capture-' + placement + '">' + esc(h.button) + '</button>' +
      '<p class="ec-msg" role="status" aria-live="polite"></p>' +
      '</form>';
  }
  function fineHTML() {
    return '<p class="ec-fine">Unsubscribe any time. <a href="/privacy.html">Privacy</a></p>';
  }
  // Short names stay on one line ("North Park", not "North / Park").
  function hookHTML(ctx) {
    var c = normalize(ctx), html = esc(hook(c).text);
    [c.type === 'venue' ? c.venueName : '', areaOf(c)].forEach(function (n) {
      if (n && n.length <= 20) html = html.replace(esc(n), function (m) { return '<span class="ec-nb">' + m + '</span>'; });
    });
    return html;
  }
  function innerHTML(ctx, placement) {
    var h = hook(ctx);
    return '<p class="ec-hook">' + hookHTML(ctx) + '</p><p class="ec-note">' + esc(h.note) + '</p>' + formHTML(ctx, placement) + fineHTML();
  }

  // The inline block. data-nosnippet keeps this copy out of search snippets.
  function block(ctx) {
    var c = normalize(ctx), known = CITY_NAMES[(ctx || {}).city] ? c.city : '';
    return '<link rel="stylesheet" href="' + CSS_HREF + '">' +
      '<section class="ec-block" data-email-capture data-nosnippet aria-label="Email alerts"' +
      ' data-ec-type="' + esc(c.type) + '"' +
      (c.venueId ? ' data-ec-venue="' + esc(c.venueId) + '" data-ec-venue-name="' + esc(c.venueName) + '" data-ec-hh="' + (c.hasHH ? 1 : 0) + '"' : '') +
      (c.hood ? ' data-ec-hood="' + esc(c.hood) + '" data-ec-hood-slug="' + esc(c.hoodSlug) + '"' : '') +
      (c.spots != null ? ' data-ec-spots="' + c.spots + '"' : '') +
      ' data-ec-city="' + known + '">' + innerHTML(c, 'inline') + '</section>';
  }

  var PUBLIC = { CITY_NAMES: CITY_NAMES, normalize: normalize, possessive: possessive, hook: hook, done: done, keyOf: keyOf, block: block, CSS_HREF: CSS_HREF };
  if (typeof module !== 'undefined' && module.exports) module.exports = PUBLIC;
  root.SpotdEmailCapture = PUBLIC;
  if (typeof document === 'undefined') return;

  /* ── Browser ─────────────────────────────────────────────────────────── */

  var YEAR = 31536000;
  var ctx = null, inline = null, bar = null, exitArmed = false;

  // localStorage and a cookie, so clearing or blocking one doesn't bring a
  // prompt back. If neither works, the bar and dialog stay off (canRemember).
  function mark(k, v) {
    try { localStorage.setItem(k, v || '1'); } catch (e) {}
    try { document.cookie = k + '=1; path=/; max-age=' + YEAR + '; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : ''); } catch (e) {}
  }
  function marked(k) {
    try { if (localStorage.getItem(k)) return true; } catch (e) {}
    try { return new RegExp('(?:^|; )' + k + '=').test(document.cookie); } catch (e) { return false; }
  }
  function canRemember() {
    try { localStorage.setItem('spotd_ec_t', '1'); localStorage.removeItem('spotd_ec_t'); return true; } catch (e) { return !!navigator.cookieEnabled; }
  }
  function followed() {
    try { return JSON.parse(localStorage.getItem('spotd_ec_done') || '[]') || []; } catch (e) { return []; }
  }
  function remember(key) {
    var list = Array.isArray(followed()) ? followed() : [];
    if (list.indexOf(key) === -1) list.push(key);
    mark('spotd_ec_done', JSON.stringify(list.slice(-50)));
  }
  function signedIn() {
    try {
      for (var i = 0; i < localStorage.length; i++) if (/^sb-.*-auth-token$/.test(localStorage.key(i) || '')) return true;
    } catch (e) {}
    return false;
  }
  function inApp() {
    try {
      return !!((window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) || window.spotdNative ||
        navigator.standalone || matchMedia('(display-mode:standalone)').matches || /[?&]inapp=1/.test(location.search));
    } catch (e) { return false; }
  }

  function readCtx(el) {
    var d = el.dataset, c = {
      type: d.ecType || 'other', venueId: d.ecVenue, venueName: d.ecVenueName, hasHH: d.ecHh !== '0',
      hood: d.ecHood, hoodSlug: d.ecHoodSlug, spots: d.ecSpots, city: d.ecCity
    };
    // Pages that aren't about one city use the last city this visitor opened.
    if (c.type === 'other' && !CITY_NAMES[c.city]) {
      try { c.city = localStorage.getItem('spotd-last-city') || ''; } catch (e) {}
    }
    return normalize(c);
  }

  function visible(el) { return !!(el && el.getClientRects().length); }

  function showDone(host, saved) {
    var d = done(saved, ctx);
    host.innerHTML = '<div class="ec-done" tabindex="-1"><p class="ec-hook">' + esc(d.title) + '</p><p class="ec-note">' + esc(d.text) + '</p></div>';
  }
  function savedFromCtx() {
    return { venue: ctx.type === 'venue' ? ctx.venueName : '', neighborhood: ctx.hood && ctx.type !== 'city' && ctx.type !== 'other' ? ctx.hood : '', city: cityName(ctx.city) };
  }

  function say(form, text) {
    var m = form.querySelector('.ec-msg'), i = form.querySelector('.ec-input');
    m.textContent = text || '';
    if (text) i.setAttribute('aria-invalid', 'true'); else i.removeAttribute('aria-invalid');
  }

  function submit(form, host, placement) {
    var input = form.querySelector('.ec-input'), btn = form.querySelector('.ec-btn');
    var email = input.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { say(form, 'Check that email address, it doesn\'t look complete.'); input.focus(); return; }
    if (btn.disabled) return;
    say(form, ''); btn.disabled = true;
    fetch(API, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: email, hp: form.querySelector('.ec-hp').value, placement: placement, path: location.pathname,
        source_type: ctx.type, venue_id: ctx.type === 'venue' ? ctx.venueId : null,
        neighborhood: ctx.type === 'venue' || ctx.type === 'neighborhood' ? ctx.hoodSlug : null, city: ctx.city
      })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || !j.ok) { var e = new Error('signup ' + r.status); e.status = r.status; throw e; }
        return j;
      });
    }).then(function (j) {
      remember(keyOf(ctx));
      showDone(host, j.saved);
      var d = host.querySelector('.ec-done'); if (d) d.focus({ preventScroll: true });
      if (inline && host !== inline) showDone(inline, j.saved);
      if (bar && host !== bar.body) hideBar();
      if (bar && host === bar.body) setTimeout(hideBar, 6000);
      try { if (typeof track === 'function') track('email_capture_signup', { placement: placement, source_type: ctx.type }); } catch (e) {}
    }).catch(function (e) {
      btn.disabled = false;
      say(form, e && e.status === 400 ? 'Check that email address, it doesn\'t look complete.'
        : e && e.status === 429 ? 'Too many tries from here. Give it an hour.'
        : 'That didn\'t save. Try again in a minute.');
    });
  }
  function wire(host, placement) {
    var form = host.querySelector('.ec-form');
    if (!form) return;
    form.addEventListener('submit', function (e) { e.preventDefault(); submit(form, host, placement); });
    form.querySelector('.ec-input').addEventListener('input', function () { say(form, ''); });
  }

  /* Slim bar: phones only, once the inline block has gone off the top. It
   * gives way to the consent banner, the organic signup card and the app
   * download banner, which use the same strip of screen. */
  function otherPrompt() { return document.body.classList.contains('has-app-banner') || !!document.querySelector('#spotd-consent, #spotd-consent-modal, .soc-wrap'); }
  function showBar() {
    if (!bar) {
      if (marked('spotd_ec_bar')) return;
      var el = document.createElement('div');
      el.className = 'ec-bar'; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Email alerts'); el.setAttribute('data-nosnippet', '');
      el.innerHTML = '<div class="ec-bar-body"><div class="ec-bar-row"><p class="ec-bar-text">' + esc(hook(ctx).short) + '</p>' +
        '<button type="button" class="ec-bar-open" data-track="email-capture-bar-open">Get emails</button></div>' + formHTML(ctx, 'sticky') + '</div>' +
        '<button type="button" class="ec-x" aria-label="Close" data-track="email-capture-bar-close"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';
      document.body.appendChild(el);
      bar = { el: el, body: el.querySelector('.ec-bar-body'), closed: false };
      wire(bar.body, 'sticky');
      el.querySelector('.ec-bar-open').addEventListener('click', function () {
        el.classList.add('is-open'); el.querySelector('.ec-input').focus();
      });
      el.querySelector('.ec-x').addEventListener('click', hideBar);
      void el.offsetWidth; // so the first is-on animates
    }
    if (bar.closed) return;
    bar.passed = true;
    syncBar();
  }
  function syncBar() {
    if (!bar || bar.closed) return;
    var on = bar.passed && !otherPrompt() && visible(inline);
    bar.el.classList.toggle('is-on', !!on);
    if (on) mark('spotd_ec_bar');
  }
  function hideBar() {
    if (!bar || bar.closed) return;
    bar.closed = true; bar.el.classList.remove('is-on');
    setTimeout(function () { bar.el.remove(); }, 400);
  }

  function armBar() {
    if (!('IntersectionObserver' in window) || marked('spotd_ec_bar')) return;
    var phone = matchMedia('(max-width: 767px)');
    new IntersectionObserver(function (es) {
      var e = es[es.length - 1], r = e.boundingClientRect;
      var above = !e.isIntersecting && r.height > 0 && r.bottom <= 0;
      if (above && phone.matches && !marked('spotd_ec_done')) showBar();
      // Back up to the block (unless they're typing in the bar), or the page
      // it belongs to was closed: put the bar away.
      else if (bar && (r.height === 0 || !bar.el.classList.contains('is-open'))) { bar.passed = false; syncBar(); }
      // Counts as in view anywhere below the top edge, so a fast jump past the
      // block still registers.
    }, { rootMargin: '0px 0px 1000000px 0px' }).observe(inline);
    // The other prompts come and go as children or a class of <body>.
    new MutationObserver(syncBar).observe(document.body, { childList: true, attributes: true, attributeFilter: ['class'] });
  }

  /* Exit intent: the pointer leaves through the top of the window. There is no
   * equivalent signal on touch, so phones get the bar instead. */
  function armExit() {
    if (exitArmed || marked('spotd_ec_exit') || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    if (typeof HTMLDialogElement === 'undefined' || !HTMLDialogElement.prototype.showModal) return;
    exitArmed = true;
    document.addEventListener('mouseout', function onOut(e) {
      if (e.relatedTarget || e.clientY > 0) return;
      if (marked('spotd_ec_exit') || marked('spotd_ec_done')) { document.removeEventListener('mouseout', onOut); return; }
      if (!visible(inline) || busy()) return;
      document.removeEventListener('mouseout', onOut);
      mark('spotd_ec_exit');
      openExit();
    });
  }
  // Someone mid-way through another form or overlay is not leaving.
  function busy() {
    var a = document.activeElement;
    if (a && /^(input|textarea|select)$/i.test(a.tagName) && a.value) return true;
    var ob = document.getElementById('onboardingOverlay');
    return !!(document.getElementById('spotd-consent-modal') || document.querySelector('.overlay.open, dialog[open]') || (ob && visible(ob)));
  }
  function openExit() {
    var d = document.createElement('dialog');
    d.className = 'ec-dialog'; d.setAttribute('aria-label', 'Email alerts'); d.setAttribute('data-nosnippet', '');
    d.innerHTML = '<div class="ec-dialog-body">' + innerHTML(ctx, 'exit') + '</div>' +
      '<button type="button" class="ec-x" aria-label="Close" data-track="email-capture-exit-close"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';
    document.body.appendChild(d);
    wire(d.querySelector('.ec-dialog-body'), 'exit');
    d.querySelector('.ec-x').addEventListener('click', function () { d.close(); });
    d.addEventListener('click', function (e) { if (e.target === d) d.close(); });
    d.addEventListener('close', function () { d.remove(); });
    d.showModal();
  }

  function start() {
    inline = document.querySelector('[data-email-capture]');
    if (!inline) return;
    ctx = readCtx(inline);
    if (!document.querySelector('link[href^="/css/email-capture.css"]')) {
      var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = CSS_HREF; document.head.appendChild(l);
    }
    if (!inline.querySelector('.ec-form') || inline.dataset.ecType === 'other') {
      inline.classList.add('ec-block'); inline.setAttribute('data-nosnippet', '');
      inline.innerHTML = innerHTML(ctx, 'inline');
    }
    if (followed().indexOf(keyOf(ctx)) !== -1) showDone(inline, savedFromCtx());
    else wire(inline, 'inline');
    if (marked('spotd_ec_done') || signedIn() || inApp() || !canRemember()) return;
    armBar();
    armExit();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})(typeof window !== 'undefined' ? window : globalThis);
