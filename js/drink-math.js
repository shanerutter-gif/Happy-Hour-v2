/* ═══════════════════════════════════════════════════════
   DRINK-MATH.JS — the /drink-math calculator (Item 15).
   Pure math lives in DrinkMath.compute (exported for
   tests/drink-math.test.mjs). Prices are TYPICAL city
   estimates (labelled as such on the page). The live strip
   is real data from /api/drink-math-live.
   ═══════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  var CITIES = [
    { slug: 'san-diego',     name: 'San Diego' },
    { slug: 'orange-county', name: 'Orange County' },
    { slug: 'los-angeles',   name: 'Los Angeles' },
    { slug: 'new-york',      name: 'New York' },
    { slug: 'chicago',       name: 'Chicago' },
    { slug: 'austin',        name: 'Austin' },
    { slug: 'miami',         name: 'Miami' }
  ];
  var CITY_TZ = {
    'san-diego': 'America/Los_Angeles', 'orange-county': 'America/Los_Angeles',
    'los-angeles': 'America/Los_Angeles', 'new-york': 'America/New_York',
    'miami': 'America/New_York', 'chicago': 'America/Chicago', 'austin': 'America/Chicago'
  };
  var ORDERS = [
    { key: 'cocktail', name: 'Cocktail',    icon: '🍸', noun: 'cocktails' },
    { key: 'beer',     name: 'Draft beer',  icon: '🍺', noun: 'draft beers' },
    { key: 'wine',     name: 'Wine',        icon: '🍷', noun: 'glasses of wine' }
  ];
  // Typical prices (USD): [full price, happy hour price]. Estimates, not
  // Spotd venue data — the page labels them that way.
  var PRICES = {
    'san-diego':     { cocktail: [15, 9],  beer: [8, 5], wine: [13, 8] },
    'orange-county': { cocktail: [16, 10], beer: [8, 5], wine: [14, 8] },
    'los-angeles':   { cocktail: [17, 10], beer: [9, 6], wine: [15, 9] },
    'new-york':      { cocktail: [19, 11], beer: [9, 6], wine: [16, 10] },
    'chicago':       { cocktail: [15, 9],  beer: [8, 5], wine: [13, 8] },
    'austin':        { cocktail: [14, 8],  beer: [7, 4], wine: [12, 7] },
    'miami':         { cocktail: [18, 10], beer: [9, 5], wine: [15, 9] }
  };
  var LIMITS = { drinks: [1, 10], nights: [1, 20] };
  var UTM = 'utm_source=drink-math&utm_medium=tool';

  function compute(city, order, drinks, nights) {
    var p = (PRICES[city] || PRICES['san-diego'])[order] || PRICES['san-diego'].cocktail;
    var full = p[0], hh = p[1];
    var perNight = drinks * (full - hh);
    var perMonth = perNight * nights;
    var perYear = perMonth * 12;
    var nightCostHH = drinks * hh;
    return {
      full: full, hh: hh,
      perNight: perNight, perMonth: perMonth, perYear: perYear,
      tenYears: perYear * 10,
      fullPerYear: drinks * full * nights * 12,
      hhPerYear: nightCostHH * nights * 12,
      freeNights: Math.floor(perYear / nightCostHH),
      freeDrinks: Math.floor(perYear / hh)
    };
  }

  function money(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
  function clock(mins, withMin) {
    mins = ((mins % 1440) + 1440) % 1440;
    var h = Math.floor(mins / 60), m = mins % 60, mer = h >= 12 ? 'pm' : 'am';
    h = h % 12 || 12;
    return (m || withMin) ? h + ':' + (m < 10 ? '0' : '') + m + mer : h + mer;
  }
  function withUtm(href, content) {
    try {
      var u = new URL(href, 'https://www.spotd.biz');
      if (!/(^|\.)spotd\.biz$/.test(u.hostname)) return href;
      if (u.searchParams.has('utm_source')) return href;
      u.searchParams.set('utm_source', 'drink-math');
      u.searchParams.set('utm_medium', 'tool');
      u.searchParams.set('utm_campaign', 'drink-math');
      if (content) u.searchParams.set('utm_content', content);
      return 'https://www.spotd.biz' + u.pathname + u.search + u.hash;
    } catch (e) { return href; }
  }

  var API = { compute: compute, PRICES: PRICES, CITIES: CITIES, ORDERS: ORDERS, withUtm: withUtm, money: money, clock: clock, UTM: UTM };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.DrinkMath = API;
  if (typeof document === 'undefined') return;

  /* ── Page ───────────────────────────────────────────── */
  var $ = function (id) { return document.getElementById(id); };
  var qs = new URLSearchParams(location.search);
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var st = {
    city: PRICES[qs.get('city')] ? qs.get('city') : (PRICES[window.__dmCity] ? window.__dmCity : guessCity()),   // /drink-math/<city> editions set __dmCity
    order: ['cocktail', 'beer', 'wine'].indexOf(qs.get('order')) >= 0 ? qs.get('order') : 'cocktail',
    drinks: clampInt(qs.get('d'), LIMITS.drinks, 3),
    nights: clampInt(qs.get('n'), LIMITS.nights, 4),
    live: null, liveFor: null, shown: {}
  };
  function clampInt(v, lim, def) { var n = parseInt(v, 10); return isNaN(n) ? def : Math.min(lim[1], Math.max(lim[0], n)); }
  function guessCity() {
    try { var c = localStorage.getItem('spotd-last-city'); if (PRICES[c]) return c; } catch (e) {}
    return 'san-diego';
  }
  function cityName(slug) { for (var i = 0; i < CITIES.length; i++) if (CITIES[i].slug === slug) return CITIES[i].name; return slug; }
  function orderOf(key) { for (var i = 0; i < ORDERS.length; i++) if (ORDERS[i].key === key) return ORDERS[i]; return ORDERS[0]; }

  function renderControls() {
    $('dmCities').innerHTML = CITIES.map(function (c) {
      return '<button type="button" class="dm-chip" data-city="' + c.slug + '" aria-pressed="' + (c.slug === st.city) + '">' + c.name + '</button>';
    }).join('');
    var pr = PRICES[st.city];
    $('dmOrders').innerHTML = ORDERS.map(function (o) {
      var p = pr[o.key];
      return '<button type="button" class="dm-order" data-order="' + o.key + '" aria-pressed="' + (o.key === st.order) + '">'
        + '<div class="dm-order-ic" aria-hidden="true">' + o.icon + '</div><div class="dm-order-name">' + o.name + '</div>'
        + '<div class="dm-order-px"><s>$' + p[0] + '</s> → <b>$' + p[1] + '</b></div></button>';
    }).join('');
    $('dmPriceNote').textContent = 'Typical ' + cityName(st.city) + ' prices: full price → happy hour. Estimates, not prices from a specific bar.';
    $('dmDrinks').textContent = st.drinks;
    $('dmNights').textContent = st.nights;
  }

  function animateTo(el, key, target, fmt) {
    var from = st.shown[key] || 0;
    st.shown[key] = target;
    if (reduce || from === target) { el.textContent = fmt(target); return; }
    var t0 = performance.now(), dur = 700;
    (function step(t) {
      var k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmt(from + (target - from) * e);
      if (k < 1 && st.shown[key] === target) requestAnimationFrame(step);
    })(t0);
  }

  function renderResult() {
    var r = compute(st.city, st.order, st.drinks, st.nights);
    var o = orderOf(st.order);
    animateTo($('dmBig'), 'year', r.perYear, money);
    animateTo($('dmMonth'), 'month', r.perMonth, money);
    animateTo($('dmNight'), 'night', r.perNight, money);
    animateTo($('dmFreeNights'), 'fn', r.freeNights, function (n) { return String(Math.round(n)); });
    animateTo($('dmFreeDrinks'), 'fd', r.freeDrinks, function (n) { return String(Math.round(n)); });
    animateTo($('dmTen'), 'ten', r.tenYears, money);
    animateTo($('dmCloseAmt'), 'close', r.perYear, money);
    $('dmResultSub').textContent = st.drinks + ' ' + (st.drinks === 1 ? o.noun.replace(/s$/, '').replace('glasses', 'glass') : o.noun)
      + ', ' + st.nights + ' night' + (st.nights === 1 ? '' : 's') + ' a month in ' + cityName(st.city)
      + ': ' + money(r.fullPerYear) + ' a year at full price, ' + money(r.hhPerYear) + ' at happy hour.';
    $('dmCloseSub').textContent = 'That\'s ' + money(r.perYear) + ' a year on ' + o.noun + ' in ' + cityName(st.city)
      + '. Open Spotd at 4, see what\'s on near you, and keep it.';
    if (history.replaceState) {
      var u = new URL(location.href);
      u.searchParams.set('city', st.city); u.searchParams.set('order', st.order);
      u.searchParams.set('d', st.drinks); u.searchParams.set('n', st.nights);
      history.replaceState(null, '', u.pathname + '?' + u.searchParams.toString());
    }
  }

  function renderTable() {
    var h = '<thead><tr><th>City</th>' + ORDERS.map(function (o) { return '<th>' + o.name + '</th>'; }).join('') + '</tr></thead><tbody>';
    CITIES.forEach(function (c) {
      h += '<tr><td>' + c.name + '</td>' + ORDERS.map(function (o) { var p = PRICES[c.slug][o.key]; return '<td>$' + p[0] + ' → $' + p[1] + '</td>'; }).join('') + '</tr>';
    });
    $('dmTable').innerHTML = h + '</tbody>';
  }

  /* ── Live strip (real data) ─────────────────────────── */
  function localClock(slug) {
    try {
      return new Intl.DateTimeFormat('en-US', { timeZone: CITY_TZ[slug], hour: 'numeric', minute: '2-digit' }).format(new Date()).replace(' ', '').toLowerCase();
    } catch (e) { return ''; }
  }
  function renderLive() {
    var el = $('dmLiveInner'), wrap = $('dmLive');
    var name = cityName(st.city), t = localClock(st.city), L = st.liveFor === st.city ? st.live : null;
    var parts = ['<span class="dm-live-dot"></span>', '<span><b>' + name + '</b> · ' + t + '</span>'];
    if (L && !L.error) {
      if (L.window) parts.push('<span class="dm-live-sep">|</span><span>Most happy hours today: <b>' + clock(L.window.start) + '–' + clock(L.window.end) + '</b></span>');
      parts.push('<span class="dm-live-sep">|</span><span><b>' + L.on_now + '</b> on right now</span>');
      parts.push('<span class="dm-live-sep">|</span><span><b>' + L.ending_within_hour + '</b> ending within the hour</span>');
      parts.push('<span class="dm-live-src">from ' + L.venues + ' Spotd venues</span>');
      wrap.classList.toggle('dm-live--idle', !L.on_now);
    } else {
      parts.push('<span class="dm-live-sep">|</span><span>' + (L && L.error ? 'Live counts unavailable right now' : 'Checking what\'s on…') + '</span>');
      wrap.classList.add('dm-live--idle');
    }
    el.innerHTML = parts.join('');
    // Phone mock in the app section mirrors the real numbers.
    $('dmPhoneCity').textContent = name;
    if (L && !L.error) {
      $('dmPhoneOn').textContent = String(L.on_now);
      $('dmPhoneOnK').textContent = L.on_now === 1 ? 'happy hour on right now' : 'happy hours on right now';
      $('dmPhoneR1').textContent = L.on_now + ' in ' + name;
      $('dmPhoneR1s').textContent = 'Real times from each venue';
      $('dmPhoneR2').textContent = L.ending_within_hour + ' within the hour';
      $('dmPhoneR2s').textContent = L.window ? 'Most run ' + clock(L.window.start) + '–' + clock(L.window.end) + ' today' : 'So you catch last call';
    } else {
      $('dmPhoneOn').textContent = '—';
    }
  }
  var liveReq = 0;
  function loadLive() {
    var slug = st.city, id = ++liveReq;
    renderLive();
    fetch('/api/drink-math-live?city=' + encodeURIComponent(slug)).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (j) {
      if (id !== liveReq) return;
      st.live = j; st.liveFor = slug; renderLive();
    }).catch(function () {
      if (id !== liveReq) return;
      st.live = { error: true }; st.liveFor = slug; renderLive();
    });
  }

  /* ── Sharing ────────────────────────────────────────── */
  function shareUrl() {
    return 'https://www.spotd.biz/drink-math?city=' + st.city + '&order=' + st.order + '&d=' + st.drinks + '&n=' + st.nights + '&' + UTM + '&utm_campaign=share';
  }
  function shareText() {
    var r = compute(st.city, st.order, st.drinks, st.nights), o = orderOf(st.order);
    return 'My drink math: I overpay ' + money(r.perYear) + ' a year on ' + o.noun + ' in ' + cityName(st.city)
      + ' by not going at happy hour. That\'s ' + r.freeNights + ' free nights out a year, ' + money(r.tenYears) + ' over 10 years.\n'
      + 'Do yours: ' + shareUrl();
  }
  function toast(msg) {
    var t = $('dmToast'); t.textContent = msg; t.classList.add('is-on');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.remove('is-on'); }, 2200);
  }
  function copyResult() {
    var txt = shareText();
    var done = function () { toast('Copied. Paste it anywhere.'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(done, function () { legacyCopy(txt) ? done() : toast('Couldn\'t copy. Select and copy the text instead.'); });
    } else { legacyCopy(txt) ? done() : toast('Couldn\'t copy on this browser.'); }
  }
  function legacyCopy(txt) {
    var ta = document.createElement('textarea');
    ta.value = txt; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    var ok = false; try { ok = document.execCommand('copy'); } catch (e) {}
    ta.remove(); return ok;
  }

  function loadImg(src) {
    return new Promise(function (res) { var i = new Image(); i.onload = function () { res(i); }; i.onerror = function () { res(null); }; i.src = src; });
  }
  function fitText(ctx, text, maxW, size, weight, family) {
    var s = size;
    do { ctx.font = weight + ' ' + s + 'px ' + family; s -= 4; } while (ctx.measureText(text).width > maxW && s > 20);
  }
  // 1080×1350 PNG share card. Exposed for the browser test.
  function drawCard() {
    var r = compute(st.city, st.order, st.drinks, st.nights), o = orderOf(st.order);
    var W = 1080, H = 1350, c = document.createElement('canvas');
    c.width = W; c.height = H;
    var ctx = c.getContext('2d');
    var g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#FF6B4A'); g.addColorStop(1, '#E8943A');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(26,18,8,0.92)';
    roundRect(ctx, 60, 60, W - 120, H - 120, 48); ctx.fill();
    var HEAD = "'Cabinet Grotesk', 'DM Sans', system-ui, sans-serif", BODY = "'DM Sans', system-ui, sans-serif";
    ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
    ctx.fillStyle = '#FF6B4A'; ctx.font = '700 30px ' + BODY;
    ctx.fillText(('MY DRINK MATH · ' + cityName(st.city)).toUpperCase(), 120, 170);
    ctx.fillStyle = 'rgba(245,239,230,0.85)'; ctx.font = '500 40px ' + BODY;
    ctx.fillText('I overpay every year at full price', 120, 250);
    var amt = money(r.perYear);
    var ag = ctx.createLinearGradient(120, 0, 960, 0);
    ag.addColorStop(0, '#FF6B4A'); ag.addColorStop(1, '#F59E0B');
    ctx.fillStyle = ag; fitText(ctx, amt, 840, 240, '900', HEAD);
    ctx.fillText(amt, 112, 480);
    ctx.fillStyle = '#F5EFE6'; ctx.font = '500 36px ' + BODY;
    ctx.fillText(st.drinks + ' ' + o.noun + ' × ' + st.nights + ' nights a month', 120, 550);
    var stats = [
      [money(r.perMonth), 'a month'], [money(r.perNight), 'a night out'],
      [String(r.freeNights), 'free nights out a year'], [String(r.freeDrinks), 'free drinks a year']
    ];
    stats.forEach(function (s, i) {
      var x = 120 + (i % 2) * 430, y = 650 + Math.floor(i / 2) * 170;
      ctx.fillStyle = 'rgba(245,239,230,0.08)'; roundRect(ctx, x, y, 400, 140, 24); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = '900 60px ' + HEAD; ctx.fillText(s[0], x + 28, y + 78);
      ctx.fillStyle = 'rgba(245,239,230,0.7)'; ctx.font = '500 26px ' + BODY; ctx.fillText(s[1], x + 28, y + 116);
    });
    ctx.fillStyle = '#fff'; ctx.font = '800 44px ' + HEAD;
    ctx.fillText(money(r.tenYears) + ' over 10 years.', 120, 1060);
    ctx.fillStyle = 'rgba(245,239,230,0.85)'; ctx.font = '500 34px ' + BODY;
    ctx.fillText('Go out at happy hour. Find it on Spotd.', 120, 1120);
    ctx.fillStyle = '#FF6B4A'; ctx.font = '700 32px ' + BODY;
    ctx.fillText('spotd.biz/drink-math', 120, 1230);
    ctx.fillStyle = 'rgba(245,239,230,0.45)'; ctx.font = '400 22px ' + BODY;
    ctx.fillText('Typical ' + cityName(st.city) + ' prices: $' + r.full + ' full, $' + r.hh + ' happy hour', 120, 1268);
    return loadImg('/spotd_logo_v5.png').then(function (img) {
      if (img) { var h = 64, w = img.width * (h / img.height); ctx.drawImage(img, W - 120 - w, 1190, w, h); }
      return c;
    });
  }
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function downloadCard() {
    var fontsReady = (document.fonts && document.fonts.load)
      ? Promise.all([document.fonts.load("900 100px 'Cabinet Grotesk'"), document.fonts.load("500 30px 'DM Sans'"), document.fonts.load("700 30px 'DM Sans'")]).catch(function () {})
      : Promise.resolve();
    fontsReady.then(drawCard).then(function (c) {
      c.toBlob(function (blob) {
        if (!blob) { toast('Couldn\'t make the image on this browser.'); return; }
        var name = 'spotd-drink-math-' + st.city + '.png';
        var file = typeof File !== 'undefined' ? new File([blob], name, { type: 'image/png' }) : null;
        // Phones: the share sheet saves to Photos; desktop: a download.
        if (file && navigator.canShare && navigator.canShare({ files: [file] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
          navigator.share({ files: [file], text: shareText() }).catch(function () {});
          return;
        }
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
        toast('Share card saved.');
      }, 'image/png');
    });
  }
  root.DrinkMath.drawCard = drawCard;

  /* ── Wire up ────────────────────────────────────────── */
  function tagLinks() {
    var as = document.querySelectorAll('a[href]');
    for (var i = 0; i < as.length; i++) {
      var a = as[i], href = a.getAttribute('href');
      if (!href || href.charAt(0) === '#' || /^javascript:|^mailto:/i.test(href)) continue;
      if (/apps\.apple\.com/.test(href)) continue; // App Store links stay clean; clicks are logged as app_store_click
      a.setAttribute('href', withUtm(href, a.getAttribute('data-utm') || 'page-link'));
    }
  }

  function init() {
    renderControls(); renderTable(); renderResult(); tagLinks(); loadLive();
    var res = $('dmResult');
    requestAnimationFrame(function () { res.classList.add('is-in'); });
    document.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-city],[data-order],[data-step]');
      if (!b) return;
      if (b.hasAttribute('data-city')) {
        st.city = b.getAttribute('data-city');
        try { localStorage.setItem('spotd-last-city', st.city); } catch (err) {}
        renderControls(); renderResult(); loadLive();
      } else if (b.hasAttribute('data-order')) {
        st.order = b.getAttribute('data-order'); renderControls(); renderResult();
      } else {
        var k = b.getAttribute('data-step'), d = +b.getAttribute('data-d');
        st[k] = Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], st[k] + d));
        renderControls(); renderResult();
      }
    });
    $('dmCopy').addEventListener('click', copyResult);
    $('dmCard').addEventListener('click', downloadCard);
    setInterval(renderLive, 30000);  // keep the city clock current
    setInterval(loadLive, 60000);    // and the counts
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})(typeof window !== 'undefined' ? window : globalThis);
