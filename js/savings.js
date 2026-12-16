/* ═══════════════════════════════════════════════════════
   SAVINGS.JS — per-drink happy-hour savings from a venue's
   OWN listed deal lines (Item 16). The one copy, shared by:
     · the app (classic <script> before js/app.js): card + sheet
       flags and the "Biggest savings" sort
     · api/savings-credit.js (profile savings credits)
     · api/venue-stats.js (the partner "savings shown" line)

   HARD DATA RULE: a saving is returned ONLY when the venue's
   deal text supports it, i.e. one of:
     (a) "$2 off drafts"          — the venue states the saving
     (b) "$10 (regular $15)"      — both prices for the same item
         "normally $14 drops to $9", "$15 → $11"
   and the item is a DRINK. A single price ("$5 drafts"), a
   percentage ("half off wine") or a food item gives NO saving,
   and nothing is ever estimated from typical prices.
   Ranges are read conservatively: "$2-3 off" → $2;
   "$8 (regular $14-20)" → $6.

   ITEM 17 — the visit basket (venueBasket). One standard visit =
   BASKET_DRINKS (3) drinks + one appetizer, the appetizer only where
   the venue discounts food. Per-drink saving comes from, in order:
     verified  venues.savings_profile — pairs read off the venue's
               OWN website/menu by the verification pass
     listed    the venue's stored deal text (lineSavings above)
     estimate  the city average from the verified set
               (savings_city_averages), labelled "Est." everywhere
   The tier says where the drinks number came from and is never
   upgraded: an estimate is never shown as a venue's price.

   ITEM 18 — a verified profile is only used while its decayed confidence is
   above the bar (profileConfidence); stale profiles fall back a tier.

   Behavioural fixtures: tests/savings.test.mjs, tests/savings-basket.test.mjs,
   tests/venue-freshness.test.mjs.
   ═══════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  // Conservative drinks assumption for estimated totals (profile counter,
  // partner line). Labelled as an estimate wherever it's used.
  var SAVINGS_DRINKS = 2;      // Item 16 per-drink assumption (kept for old credits)
  var BASKET_DRINKS = 3;       // Item 17 standard visit
  var BASKET_FOOD = 1;

  var DRINK_RE = /\b(drinks?|beers?|drafts?|draughts?|pints?|brews?|ipas?|lagers?|ales?|domestics?|imports?|cans?|seltzers?|ciders?|wines?|vino|ros[eé]|bubbles|prosecco|champagne|sangrias?|cocktails?|wells?|well drinks?|margaritas?|margs?|martinis?|mojitos?|mules?|spritz(?:es)?|mimosas?|palomas?|old fashioneds?|negronis?|mai tais?|highballs?|spirits?|liquor|tequila|mezcal|vodka|whiske?y|bourbon|rum|gin|sake|soju|shots?|sips?)\b/i;
  // Lines that are a condition or a different event, not the happy hour.
  var NOT_HH_RE = /\b(jersey|brunch|game ?day|trivia|karaoke|bingo|members?|membership|with (?:the |any )?purchase|bring|students?|industry|military|veterans?|birthday|loyalty|app only|first responders?|bottles?|growlers?|crowlers?|six[- ]?packs?|cases?|to[- ]go|retail)\b/i;
  var FOOD_HEAD_RE = /^\s*(?:all |any |select |our )?(?:appetizers?|apps|food|plates?|small plates|shareables|bites|menu|bar menu|pizzas?|tacos?|wings|burgers?|sliders|nachos|fries|oysters?|sushi|rolls?|entr[eé]es?|desserts?|salads?|tapas)\b/i;

  // Serving sizes that are not one drink ("$4 off pitchers", "$10 off a liter of sangria").
  var NOT_ONE_DRINK_RE = /\b(pitchers?|liters?|litres?|carafes?|buckets?|towers?|flights?|jugs?|bottle service)\b/i;

  // Days a line names (Sun=0..Sat=6), or null when it names none.
  var DAY_IDX = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  function lineDays(text) {
    var s = String(text).toLowerCase();
    if (/\b(daily|every\s?day|everyday|all\s?week|7\s?days)\b/.test(s)) return null;
    var NAME = '(sun|mon|tue|wed|thu|fri|sat)[a-z]*';
    var days = [], m, ranged = false;
    var rangeRe = new RegExp('\\b' + NAME + '\\s*(?:-|–|—|to)\\s*' + NAME, 'g');
    while ((m = rangeRe.exec(s))) {
      var a = DAY_IDX[m[1]], b = DAY_IDX[m[2]], i = a;
      for (var n = 0; n < 7; n++) { if (days.indexOf(i) < 0) days.push(i); if (i === b) break; i = (i + 1) % 7; }
      ranged = true;
    }
    if (!ranged) {
      var oneRe = new RegExp('\\b' + NAME + '\\b', 'g');
      while ((m = oneRe.exec(s))) { var d = DAY_IDX[m[1]]; if (days.indexOf(d) < 0) days.push(d); }
    }
    return days.length ? days : null;
  }

  function num(s) { var n = parseFloat(s); return isFinite(n) ? n : null; }

  // Text right after a price up to the next price or clause break.
  function clauseAfter(line, idx) {
    var rest = line.slice(idx);
    var stop = rest.search(/\$|;|:|\||·|•|\. |\(/);
    return stop >= 0 ? rest.slice(0, stop) : rest;
  }

  // All drink savings stated in one deal line. Returns [{amount, item, kind}].
  function lineSavings(line) {
    if (typeof line !== 'string' || !line) return [];
    if (/\bno\b.{0,18}happy\s?hour/i.test(line)) return [];
    if (NOT_HH_RE.test(line)) return [];
    var out = [], m;

    // (a) "$2 off drafts", "$2-3 off select beers", "$2 Off All Drafts, House Wines"
    var offRe = /\$\s*(\d+(?:\.\d{1,2})?)(?:\s*(?:-|–|—|to)\s*\$?\s*\d+(?:\.\d{1,2})?)?\s*off\b(?![-–])(?!\s+the\s+clock)/gi;
    while ((m = offRe.exec(line))) {
      var after = clauseAfter(line, m.index + m[0].length);
      if (FOOD_HEAD_RE.test(after) || NOT_ONE_DRINK_RE.test(after)) continue;
      var dm = after.match(DRINK_RE);
      if (!dm) continue;
      var amt = num(m[1]);
      if (amt && amt > 0 && amt <= 25) out.push({ amount: amt, item: dm[0].toLowerCase(), kind: 'off' });
    }

    // (b1) "Casa Margarita $10 (regular $15)", "$8 espresso martinis (regular price $14-20)"
    var regRe = /\$\s*(\d+(?:\.\d{1,2})?)([^$()]{0,60})\(\s*(?:reg(?:ular)?\.?|normally|usually|was)\s*(?:price\s*)?\$\s*(\d+(?:\.\d{1,2})?)/gi;
    while ((m = regRe.exec(line))) {
      var hh = num(m[1]), reg = num(m[3]);
      var before = line.slice(Math.max(0, m.index - 40), m.index);
      var ctx = (before.split(/[,;:]/).pop() || '') + ' ' + m[2];
      var dm2 = ctx.match(DRINK_RE);
      if (!dm2 || hh === null || reg === null || reg <= hh) continue;
      if (FOOD_HEAD_RE.test(m[2]) || /\boff\b/i.test(m[2]) || NOT_ONE_DRINK_RE.test(ctx)) continue;
      out.push({ amount: round2(reg - hh), item: dm2[0].toLowerCase(), kind: 'both' });
    }

    // (b2) "Mai Tai normally $14 drops to $9", "$15 → $11" (drink named nearby)
    var arrowRe = /(?:normally|usually|regularly|reg\.?)?\s*\$\s*(\d+(?:\.\d{1,2})?)(?:\s*[-–]\s*\$?\s*\d+(?:\.\d{1,2})?)?\s*(?:→|->|drops to|now)\s*\$\s*(\d+(?:\.\d{1,2})?)/gi;
    while ((m = arrowRe.exec(line))) {
      var r2 = num(m[1]), h2 = num(m[2]);
      if (r2 === null || h2 === null || r2 <= h2) continue;
      var ctx2 = line.slice(Math.max(0, m.index - 60), m.index);
      var dm3 = ctx2.match(DRINK_RE);
      if (!dm3 || NOT_ONE_DRINK_RE.test(ctx2)) continue;
      out.push({ amount: round2(r2 - h2), item: dm3[0].toLowerCase(), kind: 'both' });
    }
    var days = lineDays(line);
    for (var k = 0; k < out.length; k++) out[k].days = days;
    return out;
  }

  function round2(n) { return Math.round(n * 100) / 100; }

  // The venue's per-drink saving: the LARGEST stated drink saving across its
  // deal lines (the brief: "if several, the largest per-drink saving").
  // day (0=Sun..6=Sat, in the venue's city) drops lines that name other days
  // ("Wednesday: $4 off whiskey" only counts on Wednesdays); omit it for the
  // best saving on any day. Returns { amount, item, kind, line } or null.
  function venueSaving(v, day) {
    if (!v) return null;
    var all = v._savings;
    if (!all) {
      all = [];
      var lines = Array.isArray(v.deals) ? v.deals : [];
      for (var i = 0; i < lines.length; i++) {
        var ss = lineSavings(lines[i]);
        for (var j = 0; j < ss.length; j++) { ss[j].line = lines[i]; all.push(ss[j]); }
      }
      try { Object.defineProperty(v, '_savings', { value: all, enumerable: false, configurable: true }); } catch (e) {}
    }
    var best = null;
    for (var k = 0; k < all.length; k++) {
      var s = all[k];
      if (day != null && s.days && s.days.indexOf(day) < 0) continue;
      if (!best || s.amount > best.amount) best = { amount: s.amount, item: s.item, kind: s.kind, line: s.line };
    }
    return best;
  }

  // City averages rows → { cocktail, beer, wine, food, drink } (numbers).
  function avgMap(rows, city) {
    var m = {};
    (rows || []).forEach(function (r) {
      if (!r || (city && r.city_slug !== city)) return;
      var n = Number(r.avg_saving);
      if (isFinite(n) && n > 0) m[r.category] = n;
    });
    return m;
  }

  // The standard-visit saving for a venue on a weekday.
  //   v    venue row (deals, savings_profile)
  //   day  0=Sun..6=Sat in the venue's city, or null
  //   avg  avgMap() for the venue's city, or null
  // savings_profile: { per, per_drink }       exact pairs from the venue's own
  //                                           site (both amounts listed, or "$2 off")
  //                  { per_est, per_drink_est } percentage offers ("50% off
  //                                           cocktails") applied to the venue's
  //                                           own published regular menu
  // Returns null when there's nothing to say, else { tier, basis, per_drink,
  // drinks, food, food_tier, amount, item, line, source_url, estimate:true }.
  //   tier  'verified' | 'listed' | 'estimate'
  //   basis 'venue' (verified/listed/percentage-on-venue-menu) | 'city'
  // Every amount is an estimate (the basket is an assumption); tier says where
  // the per-drink number came from and is never upgraded.
  function num0(x) { var n = Number(x); return isFinite(n) && n > 0 ? n : 0; }

  // ITEM 18 — freshness gate. A savings_profile is a set of verified facts that
  // decay: confidence = METHOD_BASE[method] · 0.5^(age / half-life). Below
  // CONFIDENCE_BAR the profile is not used (the venue drops to its listed deal
  // text or the city estimate) and the freshness cron re-queues it.
  // Mirrors api/_lib/vdata/freshness.js (parity-tested in tests/venue-freshness.test.mjs).
  var METHOD_BASE = { venue_claimed: 0.95, crew: 0.9, parser: 0.85, ai: 0.75, parser_text: 0.7, listed: 0.6 };
  var CONFIDENCE_BAR = 0.6;
  var DEFAULT_HALF_LIFE_DAYS = 292.9;   // independent segment seed: 22% stale per 105 days
  function profileConfidence(prof, now) {
    if (!prof) return 0;
    var at = Date.parse(prof.verified_at || prof.checked_at || '');
    if (!isFinite(at)) return 0;
    var base = METHOD_BASE[prof.method || 'crew'] || 0.5;
    var hl = num0(prof.half_life_days) || DEFAULT_HALF_LIFE_DAYS;
    var age = Math.max(0, ((now == null ? Date.now() : now) - at) / 86400000);
    return Math.round(base * Math.pow(0.5, age / hl) * 1000) / 1000;
  }

  function venueBasket(v, day, avg, now) {
    if (!v) return null;
    avg = avg || {};
    var prof = v.savings_profile && typeof v.savings_profile === 'object' ? v.savings_profile : null;
    if (prof && profileConfidence(prof, now) < CONFIDENCE_BAR) prof = null;   // stale → not used
    var per = prof && prof.per ? prof.per : {};
    var perEst = prof && prof.per_est ? prof.per_est : {};
    var tier = null, basis = 'venue', perDrink = null, item = null, line = null, src = null;
    if (prof && num0(prof.per_drink)) {
      tier = 'verified'; perDrink = num0(prof.per_drink); src = prof.source_url || null;
      item = ['cocktail', 'beer', 'wine'].filter(function (c) { return per[c] > 0; }).join(', ') || null;
    } else {
      var ls = venueSaving(v, day);
      if (ls) { tier = 'listed'; perDrink = ls.amount; item = ls.item; line = ls.line; }
      else if (prof && num0(prof.per_drink_est)) {
        tier = 'estimate'; perDrink = num0(prof.per_drink_est); src = prof.source_url || null;
        item = ['cocktail', 'beer', 'wine'].filter(function (c) { return perEst[c] > 0; }).join(', ') || null;
      }
      else if (avg.drink > 0) { tier = 'estimate'; basis = 'city'; perDrink = avg.drink; }
    }
    if (!tier) return null;
    var food = 0, foodTier = null;
    if (num0(per.food)) { food = num0(per.food); foodTier = 'verified'; }
    else if (num0(perEst.food)) { food = num0(perEst.food); foodTier = 'estimate'; }
    else if (prof && prof.food_discount && avg.food > 0) { food = avg.food; foodTier = 'estimate'; }
    var amount = round2(perDrink * BASKET_DRINKS + food * BASKET_FOOD);
    return { tier: tier, basis: basis, per_drink: round2(perDrink), drinks: BASKET_DRINKS, food: round2(food), food_tier: foodTier,
             amount: amount, item: item, line: line, source_url: src, estimate: true };
  }

  // "$2" / "$2.50"
  function fmtSave(n) {
    var r = round2(n);
    return '$' + (r % 1 ? r.toFixed(2) : String(r));
  }

  var API = { SAVINGS_DRINKS: SAVINGS_DRINKS, BASKET_DRINKS: BASKET_DRINKS, BASKET_FOOD: BASKET_FOOD,
              lineSavings: lineSavings, lineDays: lineDays, venueSaving: venueSaving,
              venueBasket: venueBasket, avgMap: avgMap, fmtSave: fmtSave,
              profileConfidence: profileConfidence, CONFIDENCE_BAR: CONFIDENCE_BAR };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.SpotdSavings = API;
})(typeof window !== 'undefined' ? window : globalThis);
