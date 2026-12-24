# SEO change log

One entry per SEO copy or structure change, so a ranking move can be tied to
what caused it. Fill the GSC baseline from Search Console (Performance → Pages →
filter to the exact URL) before the change has been live a full day.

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
