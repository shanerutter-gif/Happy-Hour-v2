// Item 20 guard: the demo cohort stays invisible to real users.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dropDemo, demoIds, _resetDemoCache } from '../api/_lib/demo.js';

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const sql = fs.readFileSync(new URL('../sql/demo-cohort-20261216.sql', import.meta.url), 'utf8');

// Migration: one mechanism, restrictive policies on every social table.
ok(/create table if not exists public\.demo_users/.test(sql), 'demo_users table');
for (const t of ['profiles','check_ins','checkin_photos','activity_feed','reviews','social_likes','social_comments','favorites','user_badges','referral_codes','savings_credits','notifications'])
  ok(sql.includes(`('${t}',`), `policy list covers ${t}`);
for (const t of ['user_follows','post_tags','referrals'])
  ok(sql.includes(`on public.${t} as restrictive`), `two-sided policy on ${t}`);
ok(/as restrictive for select/.test(sql), 'policies are restrictive');
ok(!/\bdrop\b/i.test(sql), 'no DROP (MCP approval prompt)');
ok(/p_user = any \(v_demo\) and not v_viewer_demo/.test(sql), 'profile_list hides demo users from real viewers');
ok(/select d\.user_id from public\.demo_users d/.test(sql), 'demo users count as team/QA in analytics');
ok(/digest_enabled = false/.test(sql), 'demo cohort kept out of digest emails');

// dropDemo
const rows = [{ user_id: 'a' }, { user_id: 'd1' }, { user_id: null }];
ok(dropDemo(rows, 'user_id', ['d1']).length === 2, 'drops demo rows');
ok(dropDemo(rows, 'user_id', []).length === 3, 'no ids → unchanged');
ok(dropDemo(rows, 'user_id', null).length === 3, 'lookup failed, fail-open by default');
ok(dropDemo(rows, 'user_id', null, true).length === 0, 'lookup failed, fail-closed when asked');

// demoIds caches and fails to null
_resetDemoCache();
let calls = 0;
globalThis.fetch = async () => { calls++; return { ok: true, json: async () => ['d1'] }; };
ok((await demoIds('u', 'k'))[0] === 'd1' && (await demoIds('u', 'k'))[0] === 'd1' && calls === 1, 'cached');
_resetDemoCache();
globalThis.fetch = async () => ({ ok: false });
ok((await demoIds('u', 'k')) === null, 'non-ok → null');

// Service-key readers use it.
const src = f => fs.readFileSync(new URL('../api/' + f, import.meta.url), 'utf8');
ok(/dropDemo\(await res\.json\(\), 'user_id', await demoIds\([^)]*\), true\)/.test(src('spots.js')), 'venue-page reviews fail closed');
ok(/dropDemo\(await ciRes\.json\(\)/.test(src('venue-stats.js')), 'partner savings line drops demo check-ins');
ok(/dropDemo\(await ckRes\.json\(\)/.test(src('weekly-digest.js')), 'digest ranking drops demo check-ins');

console.log(`demo-cohort: ${n} checks passed`);
