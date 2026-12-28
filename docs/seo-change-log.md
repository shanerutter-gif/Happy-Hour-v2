# SEO change log

One entry per SEO copy or structure change, so a ranking move can be tied to
what caused it. Fill the GSC baseline from Search Console (Performance → Pages →
filter to the exact URL) before the change has been live a full day.

## 2026-12-28 · Email signup block on every public page

- **Pages:** venue, neighborhood, city and `/spots` pages, all blog posts, the
  blog index, about, `/price-check`, `/drink-math` and the homepage.
- **Change:** one signup block mid-page. It has no heading tags and is marked
  `data-nosnippet`. Phones also get a slim bar after the block scrolls away;
  desktop gets one exit-intent dialog per visitor. Nothing opens on arrival.
- **Not changed:** title, meta description, canonical, headings, JSON-LD, links,
  venue lists. No content is hidden or gated.
- **Also changed:** the "Get the best deals in your inbox" box at the end of 16
  blog posts is gone, replaced by the block. `privacy.html` gained an email
  alerts paragraph.
- **Watch:** CLS and INP on `/spots/*` and `/happy-hour/*` in Search Console, and
  mobile clicks on the same pages over 14 days.
- **Revert:** delete the `capture.block(...)` line from a renderer, or make
  `start()` in `js/email-capture.js` return early to turn off bar and dialog.

## 2026-12-24 · Paid venues lead their neighborhood page

- **Pages:** `/happy-hour/<city>/<neighborhood>` and its `?day=` views, only where
  a venue is on Spotd Pro or Managed. No live page qualifies on the day it ships.
- **Change:** a "Featured in …" block (H2, labelled as paid) above "Best happy
  hours", and paid venues first in the full list and its ItemList JSON-LD.
- **Not changed:** title, meta description, canonical, intro, stats, "Best happy
  hours" ranking, FAQ, city pages (badge only). A page with no paid venue is
  the same as before.
- **Also changed:** `/business-landing.html` pricing, feature and FAQ copy. Its
  title, meta description, canonical and heading count are the same.
- **Revert:** set the venue's `plan_tier` back to `free`.

## 2026-12-23 · Editorial intros on two neighborhood pages

- **Pages:** `/happy-hour/san-diego/north-park` and
  `/happy-hour/san-diego/gaslamp-quarter` (`/gaslamp` 301s to it).
- **Before:** both pages used the shared template intro ("… from dive-bar well
  drinks to half-price oysters"), the same line on every neighborhood page. The
  Dec 18 batch that was meant to replace it had not shipped.
- **Change:** the first paragraphs under the H1 only. The copy is computed from
  the venues the page lists (`EDITORIAL_INTROS` in `api/happy-hour.js`).
- **Not changed:** title, meta description, canonical, headings, JSON-LD, FAQ,
  venue list, `?day=` views, every other page.
- **Revert rule:** if a page's clicks over the 14 days after going live are below
  its 14-day baseline, delete that page's key from `EDITORIAL_INTROS`. Each page
  reverts on its own.

| Page | Clicks (14d before) | Impressions | CTR | Avg position | Clicks (14d after) |
|---|---|---|---|---|---|
| north-park | not recorded yet | not recorded yet | not recorded yet | not recorded yet | due 14 days after go-live |
| gaslamp-quarter | not recorded yet | not recorded yet | not recorded yet | not recorded yet | due 14 days after go-live |

Baselines are blank because the build session had no Search Console access. The
data is not lost: Search Console keeps 16 months, so the 14 days before go-live
can be read at any time.
