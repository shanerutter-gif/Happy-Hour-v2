# Venue-data scraper (Item 18) — operated by Jeff

Code lives in the repo; **runs happen on Jeff's side**, never in a Claude
session (crawling spends the owner's Claude allotment) and not on a Vercel
schedule. The only scheduled job is the daily maintenance call
(`/api/freshness-check?mode=daily`): decay re-queue, demand re-rank and the
freshness snapshot. It fetches no venue sites.

## Pieces
| File | What it does |
|---|---|
| `api/_lib/vdata/platform.js` | Hosting fingerprint from HTML signatures (URLs alone classify <5%) |
| `api/_lib/vdata/parsers.js` | Extractors, in build order: Toast, Square (JSON-LD menus on the venue's own pages), WordPress, SpotHopper, Wix, BentoBox, Squarespace. JSON-LD menus are read on every platform. |
| `api/_lib/vdata/extract.js` | Happy-hour windows (the app's own reader), offers and price pairs; compares with stored deals |
| `api/_lib/vdata/pipeline.js` | One venue: conditional GET, page hash, parse only on change |
| `api/freshness-check.js` | `runChecks()` / `runDaily()`; the HTTP route is for manual or ops calls |
| `scripts/venue-data/run.mjs` | **Run the scraper**: checks due venues, verifies matches, queues the rest |
| `scripts/venue-data/ingest.mjs` | **Apply a crew data file**: pairs, corrections, additions, removals |
| `docs/verification-lane.md` | How queue items get worked |

## Run the scraper
```bash
SUPABASE_URL=https://opcskuzbdfrlnyhraysk.supabase.co SUPABASE_SERVICE_KEY=<service role> node scripts/venue-data/run.mjs --limit 500 --parallel 16
```
Add `--dry-run` to fetch and parse without writing, or `--verbose` to print each verdict. Behind a proxy, set `NODE_USE_ENV_PROXY=1`.

## Ingest a crew file
```bash
SUPABASE_URL=… SUPABASE_SERVICE_KEY=… node scripts/venue-data/ingest.mjs sd-batch-5.json --dry-run
```
The JSON shape is documented at the top of `ingest.mjs`. Venues can be given by
id, or by `{ "name": …, "city": "san-diego" }` (it must match exactly one active
venue).

The ingester refuses a file when:
- a price doesn't come from the venue's own site,
- a happy-hour price isn't below the regular price, or
- a deal line holds two time ranges.

For each ingest it then:
- rebuilds each touched venue's `savings_profile` (`rebuild_savings_profile`),
- re-computes the city averages, and
- records everything in `verification_lane_runs` + `venue_field_verifications`.
