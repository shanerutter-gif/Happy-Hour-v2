# Liquid Glass UI — feasibility note (Item 3, 2026-12-10)

Source: liquidglass.onemorethink.dev/docs (read 2026-12-10). Repo
`github.com/bilalgursen/liquid-glass`, **MIT licensed**.

## What the library actually is

- React components, **copied into your project** (there is no npm package).
- ONE WebGL2 context draws every glass surface on the page, from a canvas
  that sits behind your DOM. Slider, Switch and Checkbox each keep a second,
  smaller context of their own.
- The engine is plain TypeScript with no graphics library. The production
  chunk (`/assets/engine-*.js`) is **71 KB raw / 25 KB gzipped** and contains
  **no React references**. React is only the component layer around it.
- It renders only while a spring moves ("free at rest"). It reads
  `prefers-reduced-motion` (springs stand still) and `prefers-color-scheme`.
- Without WebGL2, or before the first frame, every component keeps its
  plain CSS look.

## Can Spotd run it? (Tier 2)

| Question | Answer |
|---|---|
| Framework rule (no React) | The React components can't ship. The **engine** could: it is framework-free, but it would have to be ported from TS → JS by hand (no build step), and the per-component behaviour (springs, hit-testing, DOM sync) re-written in vanilla JS. Realistic cost: several days, not a drop-in. |
| iOS WKWebView WebGL2 | WebGL2 is on by default in Safari / WKWebView since iOS 15. Our shell is a WKWebView, so the context should be available. Not verifiable from the cloud session; must be checked on device. |
| Frame cost | Unknown on a real iPhone. It can't be measured from the cloud; headless Chromium (SwiftShader) is not representative. The structural risk is the full-page canvas: refraction needs the pixels *behind* the glass, i.e. a capture of the page underneath. On a DOM page that is exactly the thing WebGL can't read, so the library's refraction mostly bends its own drawn backdrop or a pre-captured texture. Over a live, scrolling venue feed that is the expensive / glitch-prone part. |
| Memory | A second GPU context on top of Leaflet + photo-heavy feeds. The 2026-06 WKWebView crash history (image bitmaps, `backdrop-filter` ×N) says this is our tightest budget. |
| Bundle | +25 KB gzipped for the engine, plus the ported component code. Acceptable if lazy-loaded only for the piloted surface. |
| Fallback | Mandatory and cheap: the Tier 1 CSS version of the same surface *is* the fallback. |

### Recommendation

**Pilot only on the venue popup card (`.mp-popup`), behind a flag**
(`localStorage['spotd-lg-webgl']='1'`, off by default). Why that surface:

- It exists once, is small, and sits over map tiles, which are a static
  backdrop between pans. So the "what's behind it" texture is cheap and
  correct.
- The Concierge sheet is a poor fit: it is large and covers live, scrolling
  content.

**Kill criteria — drop the pilot if any of these hold on an iPhone 12-class
device:**

- any frame over 24 ms while the popup opens or pans;
- a WKWebView process kill in a 5-minute map session;
- the context isn't available in the shell.

**Order:** the pilot comes *after* Tier 1 ships. Tier 1 alone delivers the
behaviours and timings; Tier 2 only adds true refraction.

## Sweep (color wave) for List → Map

Feasible in CSS with no WebGL. The idea is a full-screen `::before` with
the `--grad-primary` wash, driven by one `clip-path: circle()` (or a
`translateX` band) on the `#mapView` entrance.

- **Concern:** D3 (#350) just made List → Map jank-free by keeping the switch
  under one frame of work. A full-screen gradient wave is a large
  composited layer, cheap on transform but not on `clip-path` in WebKit.
- **Verdict: evaluate as a transform-only band** (a skewed gradient strip
  sliding across, `translate3d`, ~320 ms, `--motion-slow`). Gate it on the
  same profile as D3: no long tasks, worst frame ≤ 33 ms. Not
  `clip-path`. Recommend it as an opt-in follow-up, not part of Tier 1.

## Tier 1 (CSS/JS port of the behaviours) — build order

1. **Bottom nav lens.** The capsule stretches in travel, the labels it
   crosses bend, and a landing glow peaks at ~75 ms and is gone by ~0.7 s.
   Press-hold opens the lens at the finger; drag to select.
2. List/Map toggle + filter chips: the same lens.
3. Switch: the knob swells into clear glass mid-travel, then settles white.
4. Primary gradient buttons: press swell + landing glow (keep `--grad-primary`).
5. Concierge: idle droplet buds on the bubble + pour-open sheet.
6. Rim highlight on the map popup card + deal pills.

Rules for all of them:

- motion on transform/opacity only;
- nothing animates at rest;
- reduced motion stills the springs;
- no functionality removed.
