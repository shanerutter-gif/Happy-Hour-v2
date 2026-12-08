// Guards the admin Referrals panel (Analytics hub tab, 2026-12-08).
// Run: node tests/admin-referrals.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFileSync(join(ROOT, p), 'utf8');
let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const js = read('admin-referrals.js'), hub = read('admin-analytics-hub.js'), page = read('api/admin-page.js');
const sql = read('sql/admin-referrals-20261208.sql');

const tags = page.slice(page.indexOf('const SCRIPT_TAGS'), page.indexOf('];', page.indexOf('const SCRIPT_TAGS')));
check('script injected into the admin page', tags.includes('/admin-referrals.js'));
check('hub stays LAST in SCRIPT_TAGS', tags.indexOf('/admin-referrals.js') < tags.indexOf('/admin-analytics-hub.js'));
check('Referrals is an Analytics hub tab (not a new sidebar item)', /\{ page: 'referrals',\s+label: '🎁 Referrals' \}/.test(hub));
check('page + nav ids the hub expects', js.includes("page.id = 'page-referrals'") && js.includes("item.id = 'nav-referrals'") && js.includes("btn.id = 'mob-nav-referrals'"));

check('every RPC is admin-gated', (sql.match(/if not public\.is_giveaway_admin\(\) then raise exception 'admin only'/g) || []).length === 3);
check('no anon execute', (sql.match(/revoke all on function [^;]+ from public, anon;/g) || []).length === 3);
check('counts confirmed signups (30-day rule), never shares', (sql.match(/r\.signed_up_at <= u\.created_at \+ interval '30 days'/g) || []).length === 2 && !/referral_shares/.test(sql));
check('totals: codes issued, referred signups all-time + last 30 days', /'codes_issued'/.test(sql) && /'referred_signups_all'/.test(sql) && /'referred_signups_30d'/.test(sql));
check('per-user: code, referred signups, badge, raffle entries', /code text,\s*referred_signups int/.test(sql) && /badge_earned boolean/.test(sql) && /raffle_entries int/.test(sql));

check('panel calls the three RPCs + the raffle list', ['admin_referral_summary', 'admin_referral_users', 'admin_referral_raffle_periods', 'admin_referral_raffle_entries'].every(n => js.includes(`'${n}'`)));
check('admin session + JWT refresh pattern', js.includes("'spotd-admin-session'") && js.includes('grant_type=refresh_token'));
check('no service key in the browser', !/service_role|SUPABASE_SERVICE/i.test(js));
check('CSV export for raffle entries and referrers', js.includes('spotd-raffle-${period}.csv') && js.includes('spotd-referrers-'));
check('CSV cells quoted + formula-safe', /if \(\/\^\[=\+\\-@\]\/\.test\(s\)\) s = "'" \+ s;/.test(js) && js.includes(`'"' + s.replace(/"/g, '""') + '"'`));
check('random pick uses crypto and is not persisted', js.includes('crypto.getRandomValues') && js.includes('not saved'));
check('user text is escaped', /esc\(u\.display_name/.test(js) && /esc\(e\.email/.test(js));
check('copy says shares do not count', js.includes("Shares don't count"));

console.log(`admin-referrals: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
