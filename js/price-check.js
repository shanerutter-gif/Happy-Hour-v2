/* ═══════════════════════════════════════════════════════
   PRICE-CHECK.JS — "Happy Hour Price Check" (Item 19 Part A,
   presentation overhaul Item 21).
   10 rounds on VERIFIED pairs (real item, venue, regular + happy-hour
   price). The two wrong answers per round are made here, at play time,
   from the regular price. They are never written into the page HTML,
   share text or anything indexable.

   Two hosts:
   - the web page /price-check (api/price-check.js): pairs embedded in
     #pcData, auto-mounted into #pcGame;
   - the app (js/app.js openPriceCheck): a full-screen in-app game screen
     that fetches /price-check?format=json and calls PriceCheck.mount()
     with in-app callbacks (venue → venue sheet, "find happy hours" → back
     to Discover). The app never navigates the main frame to the page.

   Motion: transform/opacity only; every animation is off under
   prefers-reduced-motion (CSS) and the count-up / confetti are skipped.
   Pure helpers (pickRounds, decoys, foundSavings) are exported for tests.
   ═══════════════════════════════════════════════════════ */
(function (root) {
  'use strict';
  var ROUNDS = 10;

  function shuffle(a, rnd) { a = a.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(rnd() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; } return a; }

  // 10 rounds, one per venue first (variety), then any.
  function pickRounds(pool, rnd, n) {
    rnd = rnd || Math.random; n = n || ROUNDS;
    var seen = {}, first = [], rest = [];
    shuffle(pool, rnd).forEach(function (p) { if (seen[p.s]) rest.push(p); else { seen[p.s] = 1; first.push(p); } });
    return first.concat(rest).slice(0, n);
  }

  function step(prices) { return prices.every(function (x) { return Math.abs(x - Math.round(x)) < 1e-9; }) ? 1 : 0.5; }
  function snap(x, st) { return Math.round(x / st) * st; }

  // Two wrong answers derived from the regular price: below regular, above 0,
  // at least $0.75 away from the real happy-hour price and from each other,
  // rounded like menu prices (whole dollars when the real prices are whole).
  function decoys(reg, hh, rnd) {
    rnd = rnd || Math.random;
    var st = step([reg, hh]);
    var cands = [reg * 0.9, reg * 0.82, reg * 0.75, reg * 0.66, reg * 0.58, reg * 0.5, reg - 1, reg - 2, reg - 3, hh + 1, hh - 1, hh + 2, hh - 2]
      .map(function (x) { return snap(x, st); })
      .filter(function (x) { return x > 0 && x < reg && Math.abs(x - hh) >= 0.75; });
    var uniq = [];
    shuffle(cands, rnd).forEach(function (x) { if (uniq.every(function (u) { return Math.abs(u - x) >= 0.75; })) uniq.push(x); });
    // Very cheap items can run out of room below the regular price: widen.
    var k = 1;
    while (uniq.length < 2 && k < 10) {
      var x = snap(Math.max(st, hh - k * 1.5), st);
      if (x > 0 && x < reg && Math.abs(x - hh) >= 0.75 && uniq.every(function (u) { return Math.abs(u - x) >= 0.75; })) uniq.push(x);
      k++;
    }
    return uniq.slice(0, 2);
  }

  function foundSavings(rounds, answers) {
    var t = 0;
    rounds.forEach(function (r, i) { if (answers[i] === true) t += r.r - r.p; });
    return Math.round(t);
  }
  function money(n) { return '$' + (Math.abs(n - Math.round(n)) < 1e-9 ? String(Math.round(n)) : n.toFixed(2)); }

  var API = { pickRounds: pickRounds, decoys: decoys, foundSavings: foundSavings, money: money, ROUNDS: ROUNDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.PriceCheck = API;
  if (typeof document === 'undefined') return;

  var EMO = { cocktail: '🍸', beer: '🍺', wine: '🍷', food: '🍽️' };
  var cityNames = { 'san-diego': 'San Diego', 'orange-county': 'Orange County', 'los-angeles': 'Los Angeles', 'new-york': 'New York', chicago: 'Chicago', austin: 'Austin', miami: 'Miami' };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  function reduced() { try { return window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } }
  function track(name, props) { try { if (window.spotdTrack) window.spotdTrack(name, props); else if (typeof window.track === 'function') window.track(name, props); else if (window.gtag) window.gtag('event', name, props); } catch (e) {} }

  // Mount the game into `el`. pool: [{v,s,h,c,k,i,p,r}], ed: {city,name,fallback}.
  // opts (app only): {inapp:true, venueId(slug,name)→id|null, onVenue(id), onFind()}.
  function mount(el, pool, ed, opts) {
    ed = ed || {}; opts = opts || {};
    var inapp = !!opts.inapp;
    var g;
    el.classList.add('pc-game');

    function swap(html, cls) {
      // New screen replaces the old one; the entrance animation lives in CSS
      // (.pc-screen enters on mount), so replaying it costs nothing.
      el.innerHTML = '<div class="pc-screen ' + (cls || '') + '">' + html + '</div>';
      return el.firstChild;
    }

    function intro() {
      var s = swap(
        '<div class="pc-intro">' +
          '<div class="pc-intro-drinks" aria-hidden="true"><span>🍸</span><span>🍺</span><span>🍷</span></div>' +
          '<p class="pc-intro-kicker">The happy hour game</p>' +
          '<div class="pc-intro-logo">Price<br>Check</div>' +
          '<p class="pc-intro-t">Real bars. Real prices. Spot the happy-hour price ' + ROUNDS + ' times.</p>' +
          '<button class="pc-play" id="pcStart" data-track="price-check-start"><span class="pc-play-ic" aria-hidden="true">▶</span><span>Play</span></button>' +
          '<p class="pc-intro-s">' + (ed.name ? esc(ed.name) + ' edition' : 'National edition') + ' · ' + pool.length + ' verified prices</p>' +
        '</div>', 'pc-screen--intro');
      s.querySelector('#pcStart').onclick = start;
    }

    function start() {
      if (pool.length < 3) { swap('<div class="pc-card"><p>Not enough verified prices to play yet. Check back soon.</p></div>'); return; }
      g = { rounds: pickRounds(pool), i: 0, answers: [], streak: 0, best: 0, score: 0 };
      round();
      track('price_check_start', { city: ed.city || 'all', inapp: inapp });
    }

    function hud() {
      return '<div class="pc-hud">' +
        '<span class="pc-hud-round">Round <b>' + (g.i + 1) + '</b>/' + g.rounds.length + '</span>' +
        '<span class="pc-hud-streak' + (g.streak > 1 ? ' is-on' : '') + '" id="pcStreak">🔥 <b>' + g.streak + '</b></span>' +
        '<span class="pc-hud-score">Score <b id="pcScore">' + g.score + '</b></span></div>' +
        '<div class="pc-bar"><i style="transform:scaleX(' + (g.i / g.rounds.length) + ')"></i></div>';
    }

    function round() {
      var r = g.rounds[g.i];
      var opts2 = shuffle([r.p].concat(decoys(r.r, r.p)), Math.random);
      var where = (r.h ? esc(r.h) + ', ' : '') + esc(cityNames[r.c] || '');
      var venueHtml = '<span class="pc-venue-name">' + esc(r.v) + '</span>';
      if (inapp) {
        var id = opts.venueId ? opts.venueId(r.s, r.v) : null;
        if (id) venueHtml = '<button type="button" class="pc-venue-link" data-vid="' + esc(id) + '">' + esc(r.v) + '</button>';
      } else {
        venueHtml = '<a href="/spots/' + encodeURIComponent(r.s) + '">' + esc(r.v) + '</a>';
      }
      var s = swap(hud() +
        '<div class="pc-card pc-q-card">' +
          '<div class="pc-item"><span class="pc-emo" aria-hidden="true">' + (EMO[r.k] || '🍹') + '</span><div>' +
            '<div class="pc-item-name">' + esc(r.i) + '</div>' +
            '<div class="pc-item-at">at ' + venueHtml + '<span> · ' + where + '</span></div></div></div>' +
          '<div class="pc-reg">Regular price <b>' + money(r.r) + '</b></div>' +
          '<p class="pc-q">What’s the happy-hour price?</p>' +
          '<div class="pc-opts">' + opts2.map(function (o, k) { return '<button class="pc-opt" style="--k:' + k + '" data-v="' + o + '">' + money(o) + '</button>'; }).join('') + '</div>' +
          '<div class="pc-fb" id="pcFb" aria-live="assertive"></div>' +
        '</div>', 'pc-screen--round');
      Array.prototype.forEach.call(s.querySelectorAll('.pc-opt'), function (b) { b.onclick = function () { answer(+b.getAttribute('data-v'), b); }; });
      wireVenues(s);
    }

    function wireVenues(scope) {
      Array.prototype.forEach.call(scope.querySelectorAll('.pc-venue-link'), function (b) {
        b.onclick = function () { if (opts.onVenue) opts.onVenue(b.getAttribute('data-vid')); };
      });
    }

    function floatText(target, text, cls) {
      if (reduced()) return;
      var f = document.createElement('span');
      f.className = 'pc-float ' + (cls || '');
      f.textContent = text;
      target.appendChild(f);
      setTimeout(function () { if (f.parentNode) f.parentNode.removeChild(f); }, 1100);
    }

    function answer(v, btn) {
      var r = g.rounds[g.i], ok = Math.abs(v - r.p) < 1e-9;
      var card = el.querySelector('.pc-q-card');
      Array.prototype.forEach.call(el.querySelectorAll('.pc-opt'), function (b) {
        b.disabled = true;
        if (Math.abs(+b.getAttribute('data-v') - r.p) < 1e-9) b.classList.add('pc-opt--right');
      });
      if (!ok) btn.classList.add('pc-opt--wrong');
      g.answers.push(ok);
      if (ok) { g.score++; g.streak++; g.best = Math.max(g.best, g.streak); } else g.streak = 0;
      card.classList.add(ok ? 'pc-q-card--ok' : 'pc-q-card--bad');
      // HUD motion: score bump, streak flame, progress bar.
      var sc = el.querySelector('#pcScore');
      if (sc) { sc.textContent = g.score; if (ok) { sc.parentNode.classList.remove('pc-bump'); void sc.offsetWidth; sc.parentNode.classList.add('pc-bump'); } }
      var st = el.querySelector('#pcStreak');
      if (st) { st.querySelector('b').textContent = g.streak; st.classList.toggle('is-on', g.streak > 1); if (ok && g.streak > 1) { st.classList.remove('pc-bump'); void st.offsetWidth; st.classList.add('pc-bump'); } }
      var bar = el.querySelector('.pc-bar i'); if (bar) bar.style.transform = 'scaleX(' + ((g.i + 1) / g.rounds.length) + ')';
      if (ok) floatText(btn, '+' + money(r.r - r.p) + ' saved', 'pc-float--ok');
      var fb = el.querySelector('#pcFb');
      fb.className = 'pc-fb ' + (ok ? 'pc-fb--ok' : 'pc-fb--bad');
      fb.innerHTML = '<span class="pc-fb-msg">' + (ok ? '<b>Spotted it!</b> ' + money(r.r - r.p) + ' saved at happy hour.' : '<b class="pc-full">Full Price!</b> The happy-hour price is ' + money(r.p) + '.') + '</span>' +
        '<button class="pc-btn pc-btn--go" id="pcNext">' + (g.i + 1 < g.rounds.length ? 'Next round →' : 'See your score') + '</button>';
      el.querySelector('#pcNext').onclick = function () { g.i++; if (g.i < g.rounds.length) round(); else end(); };
      try { el.querySelector('#pcNext').focus({ preventScroll: true }); } catch (e) {}
      try { el.querySelector('#pcNext').scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' }); } catch (e) {}
    }

    function confetti(host) {
      if (reduced()) return;
      var cols = ['#FF6B4A', '#E8943A', '#FFD166', '#2E9E5B', '#5B8DEF', '#fff'];
      var box = document.createElement('div');
      box.className = 'pc-confetti'; box.setAttribute('aria-hidden', 'true');
      for (var i = 0; i < 36; i++) {
        var p = document.createElement('i');
        p.style.setProperty('--x', (Math.random() * 100).toFixed(1) + '%');
        p.style.setProperty('--dx', ((Math.random() - .5) * 160).toFixed(0) + 'px');
        p.style.setProperty('--r', (Math.random() * 720 - 360).toFixed(0) + 'deg');
        p.style.setProperty('--d', (Math.random() * .5).toFixed(2) + 's');
        p.style.setProperty('--t', (1.4 + Math.random() * 1.1).toFixed(2) + 's');
        p.style.background = cols[i % cols.length];
        box.appendChild(p);
      }
      host.appendChild(box);
      setTimeout(function () { if (box.parentNode) box.parentNode.removeChild(box); }, 3200);
    }

    function countUp(node, to, ms) {
      if (reduced() || !window.requestAnimationFrame) { node.textContent = to; return; }
      var t0 = null;
      function f(t) { if (t0 == null) t0 = t; var k = Math.min(1, (t - t0) / ms); node.textContent = Math.round(to * (1 - Math.pow(1 - k, 3))); if (k < 1) requestAnimationFrame(f); }
      node.textContent = '0'; requestAnimationFrame(f);
    }

    function end() {
      var found = foundSavings(g.rounds, g.answers);
      var path = ed.city ? '/price-check/' + ed.city : '/price-check';
      var shareUrl = 'https://www.spotd.biz' + path + '?s=' + g.score + '&saved=' + found + '&utm_source=share&utm_medium=social&utm_campaign=price-check';
      var venues = {}; g.rounds.forEach(function (r) { venues[r.s] = r; });
      var tier = g.score >= 8 ? 'pro' : g.score >= 5 ? 'mid' : 'low';
      var badge = tier === 'pro' ? '🏆' : tier === 'mid' ? '🥈' : '🍹';
      var line = tier === 'pro' ? 'Happy-hour pro.' : tier === 'mid' ? 'Not bad. Some full price slipped through.' : 'Full Price! Mostly.';
      var dm = ed.city ? '/drink-math/' + ed.city : '/drink-math';
      var venueItems = Object.keys(venues).map(function (s) {
        var r = venues[s], label;
        if (inapp) { var id = opts.venueId ? opts.venueId(s, r.v) : null; label = id ? '<button type="button" class="pc-venue-link" data-vid="' + esc(id) + '">' + esc(r.v) + '</button>' : esc(r.v); }
        else label = '<a href="/spots/' + encodeURIComponent(s) + '">' + esc(r.v) + '</a>';
        return '<li>' + label + ' <span>' + esc(cityNames[r.c] || '') + '</span></li>';
      }).join('');
      var ctas = inapp
        ? '<button class="pc-btn pc-btn--go" id="pcFind" data-track="price-check-find">Find happy hours on now</button>'
        : '<a class="pc-btn pc-btn--go" href="' + dm + '" data-track="price-check-drink-math">See your real number: Drink Math</a>' +
          '<a class="pc-btn" href="/?utm_source=price-check&utm_medium=game&utm_campaign=price-check" data-track="price-check-app">Find happy hours tonight in Spotd</a>' +
          '<a class="pc-btn pc-btn--ghost" href="https://apps.apple.com/us/app/spotd/id6760452388" data-track="price-check-appstore">Get the iPhone app</a>';
      var s = swap(
        '<div class="pc-card pc-end pc-end--' + tier + '">' +
          '<div class="pc-end-badge" aria-hidden="true">' + badge + '</div>' +
          '<p class="pc-end-k">Your price check</p><div class="pc-end-big"><span id="pcFinal">' + g.score + '</span><small>/' + g.rounds.length + '</small></div>' +
          '<p class="pc-end-line">' + line + (g.best > 2 ? ' Best streak ' + g.best + '.' : '') + '</p>' +
          '<p class="pc-end-found">You found <b>$' + found + '</b> in happy-hour savings.</p>' +
          '<div class="pc-end-row"><button class="pc-btn pc-btn--go" id="pcAgain" data-track="price-check-again">↻ Play again</button><button class="pc-btn" id="pcShare" data-track="price-check-share">Share my score</button></div>' +
          '<div class="pc-ctas">' + ctas + '</div>' +
          '<p class="pc-end-k">The bars you just played</p><ul class="pc-venues">' + venueItems + '</ul>' +
        '</div>', 'pc-screen--end');
      countUp(s.querySelector('#pcFinal'), g.score, 900);
      if (g.score >= 5) confetti(s);
      s.querySelector('#pcAgain').onclick = start;
      s.querySelector('#pcShare').onclick = function () {
        var text = 'I scored ' + g.score + '/10 on Happy Hour Price Check' + (ed.name ? ' (' + ed.name + ')' : '') + ' and found $' + found + ' in happy-hour savings.';
        var done = function () { s.querySelector('#pcShare').textContent = 'Link copied'; };
        try {
          if (window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.Share) { Capacitor.Plugins.Share.share({ title: 'Happy Hour Price Check', text: text, url: shareUrl }).catch(function () {}); }
          else if (navigator.share) navigator.share({ title: 'Happy Hour Price Check', text: text, url: shareUrl }).catch(function () {});
          else if (navigator.clipboard) navigator.clipboard.writeText(text + ' ' + shareUrl).then(done);
        } catch (e) {}
      };
      var find = s.querySelector('#pcFind'); if (find) find.onclick = function () { if (opts.onFind) opts.onFind(); };
      wireVenues(s);
      track('price_check_end', { score: g.score, found: found, city: ed.city || 'all', inapp: inapp });
    }

    intro();
    return { start: start };
  }
  API.mount = mount;

  /* ── Web page host ─────────────────────────────────────── */
  var el = document.getElementById('pcGame');
  var dataEl = document.getElementById('pcData');
  if (!el || !dataEl) return;
  var pool = []; try { pool = JSON.parse(dataEl.textContent); } catch (e) {}
  var qs = new URLSearchParams(location.search);
  if (qs.get('inapp') === '1' || (window.matchMedia && matchMedia('(display-mode: standalone)').matches)) document.body.classList.add('pc-inapp');
  mount(el, pool, window.__pcEdition || {}, {});
})(typeof window !== 'undefined' ? window : globalThis);
