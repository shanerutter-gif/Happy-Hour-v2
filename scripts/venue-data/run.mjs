#!/usr/bin/env node
// Item 18 — the venue-data scraper, operated by Jeff (not by a Claude session,
// and not on a Vercel schedule). Same code path as /api/freshness-check:
// takes due venues from venue_sources, re-fetches their tracked pages, parses
// only what changed, verifies matches, queues the rest.
//
//   SUPABASE_URL=… SUPABASE_SERVICE_KEY=… node scripts/venue-data/run.mjs [--limit 500] [--parallel 16] [--dry-run]
//
// --limit     venues to check this run (default 300; taken in due order)
// --parallel  concurrent venues (default 16)
// --dry-run   fetch + parse + compare, print verdicts, write nothing
// Behind a proxy on Node 22+: NODE_USE_ENV_PROXY=1.
const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => {
  if (x.startsWith('--')) a.push([x.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]); return a; }, []));
if (!process.env.SUPABASE_URL || !(process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)) {
  console.error('Set SUPABASE_URL and SUPABASE_SERVICE_KEY (service role) first.'); process.exit(1);
}
const { runChecks } = await import('../../api/freshness-check.js');
const limit = +args.limit || 300, parallel = +args.parallel || 16, write = !args['dry-run'];
let done = 0; const tally = {};
while (done < limit) {
  const batch = Math.min(100, limit - done);
  const r = await runChecks({ batch, parallel, write, budgetMs: 10 * 60e3, deadlineMs: 15 * 60e3, maxPages: 4,
    onResult: (src, x) => { if (args.verbose) console.log(src.venue_id, x.source.platform, x.verdict || '-', x.extracted ? x.extracted.deal_lines.join(' | ') : ''); } });
  for (const [k, v] of Object.entries(r.verdicts || {})) tally[k] = (tally[k] || 0) + v;
  done += r.checked;
  console.log(`checked ${done}/${limit}  this batch: due ${r.due}, changed ${r.changed ?? '-'}, verified ${r.verified}, queued ${r.queued}`);
  if (r.due < batch || r.checked === 0) break;   // nothing more is due
}
console.log('verdicts', tally);
