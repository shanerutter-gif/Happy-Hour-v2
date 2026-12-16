/* ═══════════════════════════════════════════════════════
   PRICE-CHECK.JS — "Happy Hour Price Check" (Item 19 Part A).
   10 rounds on VERIFIED pairs embedded by api/price-check.js
   (#pcData: real item, venue, regular + happy-hour price).
   The two wrong answers per round are made here, at play time,
   from the regular price. They are never written into the
   page HTML, share text or anything indexable.
   Pure helpers (pickRounds, decoys, foundSavings) are exported
   for tests/price-check.test.mjs.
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

  /* ── Page ───────────────────────────────────────────── */
  var el = document.getElementById('pcGame');
  var dataEl = document.getElementById('pcData');
  if (!el || !dataEl) return;
  var pool = []; try { pool = JSON.parse(dataEl.textContent); } catch (e) {}
  var ed = window.__pcEdition || {};
  var qs = new URLSearchParams(location.search);
  var inapp = qs.get('inapp') === '1' || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  if (inapp) document.body.classList.add('pc-inapp');
  var EMO = { cocktail: '🍸', beer: '🍺', wine: '🍷', food: '🍽️' };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var cityNames = { 'san-diego': 'San Diego', 'orange-county': 'Orange County', 'los-angeles': 'Los Angeles', 'new-york': 'New York', chicago: 'Chicago', austin: 'Austin', miami: 'Miami' };
  var g;

  function start() {
    if (pool.length < 3) { el.innerHTML = '<div class="pc-card"><p>Not enough verified prices to play yet. Check back soon.</p></div>'; return; }
    g = { rounds: pickRounds(pool), i: 0, answers: [], streak: 0, best: 0, score: 0 };
    round();
    track('price_check_start', {});
  }

  function intro() {
    el.innerHTML = '<div class="pc-card pc-intro"><div class="pc-intro-emoji">🍸🍺🍷</div>' +
      '<p class="pc-intro-t">' + ROUNDS + ' rounds · real bars · real prices</p>' +
      '<p class="pc-intro-s">' + (ed.name ? esc(ed.name) + ' edition' : 'National edition') + ' · ' + pool.length + ' verified prices</p>' +
      '<button class="pc-btn pc-btn--go" id="pcStart" data-track="price-check-start">Start the price check</button></div>';
    document.getElementById('pcStart').onclick = start;
  }

  function round() {
    var r = g.rounds[g.i];
    var opts = shuffle([r.p].concat(decoys(r.r, r.p)), Math.random);
    var where = (r.h ? esc(r.h) + ', ' : '') + esc(cityNames[r.c] || '');
    el.innerHTML = '<div class="pc-card">' +
      '<div class="pc-top"><span>Round ' + (g.i + 1) + '/' + g.rounds.length + '</span><span>' + (g.streak > 1 ? '🔥 ' + g.streak + ' streak' : '') + '</span><span>Score ' + g.score + '</span></div>' +
      '<div class="pc-bar"><i style="width:' + (100 * g.i / g.rounds.length) + '%"></i></div>' +
      '<div class="pc-item"><span class="pc-emo">' + (EMO[r.k] || '🍹') + '</span><div><div class="pc-item-name">' + esc(r.i) + '</div>' +
      '<div class="pc-item-at">at <a href="/spots/' + encodeURIComponent(r.s) + '">' + esc(r.v) + '</a><span> · ' + where + '</span></div></div></div>' +
      '<div class="pc-reg">Regular price <b>' + money(r.r) + '</b></div>' +
      '<p class="pc-q">What’s the happy-hour price?</p>' +
      '<div class="pc-opts">' + opts.map(function (o) { return '<button class="pc-opt" data-v="' + o + '">' + money(o) + '</button>'; }).join('') + '</div>' +
      '<div class="pc-fb" id="pcFb"></div></div>';
    Array.prototype.forEach.call(el.querySelectorAll('.pc-opt'), function (b) { b.onclick = function () { answer(+b.getAttribute('data-v'), b); }; });
  }

  function answer(v, btn) {
    var r = g.rounds[g.i], ok = Math.abs(v - r.p) < 1e-9;
    Array.prototype.forEach.call(el.querySelectorAll('.pc-opt'), function (b) {
      b.disabled = true;
      if (Math.abs(+b.getAttribute('data-v') - r.p) < 1e-9) b.classList.add('pc-opt--right');
    });
    if (!ok) btn.classList.add('pc-opt--wrong');
    g.answers.push(ok);
    if (ok) { g.score++; g.streak++; g.best = Math.max(g.best, g.streak); } else g.streak = 0;
    var fb = document.getElementById('pcFb');
    fb.className = 'pc-fb ' + (ok ? 'pc-fb--ok' : 'pc-fb--bad');
    fb.innerHTML = (ok ? '<b>Spotted it.</b> ' + money(r.r - r.p) + ' saved at happy hour.' : '<b class="pc-full">Full Price!</b> The happy-hour price is ' + money(r.p) + '.') +
      '<button class="pc-btn" id="pcNext">' + (g.i + 1 < g.rounds.length ? 'Next round' : 'See your score') + '</button>';
    document.getElementById('pcNext').onclick = function () { g.i++; if (g.i < g.rounds.length) round(); else end(); };
    document.getElementById('pcNext').focus();
  }

  function end() {
    var found = foundSavings(g.rounds, g.answers);
    var path = ed.city ? '/price-check/' + ed.city : '/price-check';
    var shareUrl = 'https://www.spotd.biz' + path + '?s=' + g.score + '&saved=' + found + '&utm_source=share&utm_medium=social&utm_campaign=price-check';
    var venues = {}; g.rounds.forEach(function (r) { venues[r.s] = r; });
    var line = g.score >= 8 ? 'Happy-hour pro.' : g.score >= 5 ? 'Not bad. Some full price slipped through.' : 'Full Price! Mostly.';
    var dm = ed.city ? '/drink-math/' + ed.city : '/drink-math';
    el.innerHTML = '<div class="pc-card pc-end">' +
      '<p class="pc-end-k">Your price check</p><div class="pc-end-big">' + g.score + '<span>/' + g.rounds.length + '</span></div>' +
      '<p class="pc-end-line">' + line + (g.best > 2 ? ' Best streak ' + g.best + '.' : '') + '</p>' +
      '<p class="pc-end-found">You found <b>$' + found + '</b> in happy-hour savings.</p>' +
      '<div class="pc-ctas"><a class="pc-btn pc-btn--go" href="' + dm + '" data-track="price-check-drink-math">See your real number: Drink Math</a>' +
      '<a class="pc-btn" href="/?utm_source=price-check&utm_medium=game&utm_campaign=price-check" data-track="price-check-app">Find happy hours tonight in Spotd</a>' +
      '<a class="pc-btn pc-btn--ghost" href="https://apps.apple.com/us/app/spotd/id6760452388" data-track="price-check-appstore">Get the iPhone app</a></div>' +
      '<div class="pc-end-row"><button class="pc-btn pc-btn--ghost" id="pcShare" data-track="price-check-share">Share my score</button><button class="pc-btn pc-btn--ghost" id="pcAgain" data-track="price-check-again">Play again</button></div>' +
      '<p class="pc-end-k">The bars you just played</p><ul class="pc-venues">' + Object.keys(venues).map(function (s) { var r = venues[s]; return '<li><a href="/spots/' + encodeURIComponent(s) + '">' + esc(r.v) + '</a> <span>' + esc(cityNames[r.c] || '') + '</span></li>'; }).join('') + '</ul></div>';
    document.getElementById('pcAgain').onclick = start;
    document.getElementById('pcShare').onclick = function () {
      var text = 'I scored ' + g.score + '/10 on Happy Hour Price Check' + (ed.name ? ' (' + ed.name + ')' : '') + ' and found $' + found + ' in happy-hour savings.';
      if (navigator.share) navigator.share({ title: 'Happy Hour Price Check', text: text, url: shareUrl }).catch(function () {});
      else if (navigator.clipboard) navigator.clipboard.writeText(text + ' ' + shareUrl).then(function () { document.getElementById('pcShare').textContent = 'Link copied'; });
    };
    track('price_check_end', { score: g.score, found: found, city: ed.city || 'all' });
  }

  function track(name, props) { try { if (window.spotdTrack) window.spotdTrack(name, props); else if (window.gtag) window.gtag('event', name, props); } catch (e) {} }
  intro();
})(typeof window !== 'undefined' ? window : globalThis);
