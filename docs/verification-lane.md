# Venue verification lane (Item 18)

The lane that keeps happy-hour data true. It no longer walks a flat rotation
of venues: it works the **verification queue**, which the freshness system
fills. **Jeff operates the scraper and the lane** (owner rule, Dec 15): no
Claude session crawls venue sites, and nothing fetches on a schedule. The
scheduled Claude lane task created on Dec 16 is paused.

## Where the queue comes from

| Source | Reason | What it means |
|---|---|---|
| `scripts/venue-data/run.mjs` (Jeff runs it; same code as `/api/freshness-check`) | `mismatch` | The venue's site states a different window or days than the app shows. Evidence includes `verdict: db_format` when our data is right but packed into one deal line the app misreads. |
| | `missing_in_db` | The site has a happy hour we don't show. |
| | `none_on_site` | The site says there is no happy hour. |
| | `needs_ai` | The site changed (or is new), but no platform parser could read a window from it. |
| | `pdf_menu` | Same as `needs_ai`, but the menu is a PDF (listed in `evidence.pdfs`). |
| | `site_down` | Three failed fetches in a row. |
| `refresh_verification_queue()` (daily, via `/api/freshness-check?mode=daily`, no fetching) | `stale` / `low_confidence` | The venue's verified facts decayed below the confidence bar (0.6), or were never verified. |

Priority comes first from demand: 30-day listing impressions, sheet/page
views and check-ins (`venue_demand_30d()`). Staleness and the queue reason
come second. The highest priority is first in line.

Crew data files go in through `scripts/venue-data/ingest.mjs` (see `scripts/venue-data/README.md`).

## Running the lane

All SQL runs through the Supabase MCP (`execute_sql`). Use **insert/update
only**: statements containing delete/drop/truncate raise an approval prompt
that times out when nobody is watching. Fetch with the shell (`curl -sL -A
'Mozilla/5.0 …'`), never a browser.

1. **Open a run:**
   `insert into verification_lane_runs (lane) values ('daily') returning id;`
2. **Claim work:**
   `select * from claim_verification_items(30, 'daily');`
   Claims older than 6 hours go back to the queue automatically.
3. **For each item**, read `evidence`: the site's parsed `site_deal_lines`, `windows`
   (each with `source_url` and the line it came from), `offers`, `pairs` and `pdfs`.
   Then open the venue's own site (`venue_sources.site_url` and `pages`) and check
   them. Use only the venue's own site; never third-party guides, other-city chain
   pages or listings.
4. **Fix the data, don't ask** (owner rule, Dec 15).
   - Wrong window or prices: update `venues.deals` / `days` directly.
   - Our data is right but packed (`db_format`): split it into one schedule per deal line.
   - A real happy hour we don't have: add it as the leading deal line, `Happy hour Mon–Fri 3pm–6pm`.
   - A happy hour you can't confirm on the venue's own site after one re-check: remove it.
   - Never write a second time range or day range into a note line, because the
     app's parser would read it as another happy hour.
   - Percentage offers ("50% off cocktails") applied to the venue's own regular
     prices are an estimate. They go to `savings_profile.per_est` /
     `per_drink_est`, never `per`.
5. **Record what is now true:**
   - `insert into venue_field_verifications (venue_id, field, value, source_url, method, confidence, lane_run_id) values (…, 'hh_window', '{"deal_lines":[…]}', '<url>', 'ai', 0.75, <run>);`
     Use `method 'crew'` (0.9) for a human check.
   - Also run `update venues set last_verified_at = now() where id = …`.
   - When you verified prices, refresh `savings_profile` with `checked_at = now()`
     and `method = 'ai'` or `'crew'`, so the savings gate trusts it again.
6. **Close the item:**
   `select complete_verification_item(<id>, 'done', '{"action":"corrected|confirmed|added|removed|unreadable", …}');`
   Use `'skipped'` when the site can't be read, or `'pending'` to hand the item back.
7. **Close the run:**
   `update verification_lane_runs set finished_at = now(), items = …, confirmed = …, corrections = '[{venue_id, field, before, after, source_url}]', additions = '[…]', removals = '[…]' where id = <run>;`

## Watching it

`select freshness_report();` (admin) returns:
- the platform mix and its coverage share,
- the parser hit rate per platform,
- queue depth by reason,
- today's verified-fresh % of the active base,
- the weekly series (from `freshness_snapshots`, written daily).

Per-segment decay is re-fit every Monday from the change-detection verdicts
(`refit_freshness_segments`).
