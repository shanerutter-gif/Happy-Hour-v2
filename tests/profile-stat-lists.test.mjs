// Guards Item 8 (2026-12-10): profile stats (followers / following /
// check-ins) open real lists on any profile; privacy is decided server-side
// by the profile_list RPC before any rows are read; the public profile never
// fetches a private user's activity.
// Run: node tests/profile-stat-lists.test.mjs
import { readFileSync } from 'node:fs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const app = readFileSync('js/app.js', 'utf8');
const db = readFileSync('js/db.js', 'utf8');
const sql = readFileSync('sql/profile-lists-20261210.sql', 'utf8');
const fn = n => { const m = app.match(new RegExp(`(?:async )?function ${n}\\([\\s\\S]*?\\n\\}\\n`)); return m ? m[0] : ''; };

// SQL: privacy before rows
const body = sql.slice(sql.indexOf('begin'));
check('RPC is SECURITY DEFINER with a pinned search_path', /security definer\s+set search_path = public/.test(sql));
check('privacy is decided before any list rows are read', body.indexOf("return jsonb_build_object('private', true)") > -1 && body.indexOf("return jsonb_build_object('private', true)") < body.indexOf('from check_ins') && body.indexOf("return jsonb_build_object('private', true)") < body.indexOf('from user_follows f'));
check('private = not public and viewer is neither the owner nor an admin', /if not v_public and \(v_viewer is null or v_viewer <> p_user\) and not coalesce\(is_giveaway_admin\(\), false\) then/.test(sql));
check('kinds validated; follows + check-ins covered', /p_kind not in \('followers', 'following', 'checkins'\)/.test(sql));
check('rows carry the viewer follow state', /as viewer_follows/.test(sql));
check('execute granted to anon + authenticated only via the function', /revoke all on function public\.profile_list\(uuid, text, int\) from public;/.test(sql) && /grant execute on function public\.profile_list\(uuid, text, int\) to anon, authenticated;/.test(sql));
// Client data path
check('lists read only through the RPC, with the user JWT', /async function fetchProfileList\(userId, kind\)[\s\S]*?_referralClient\(\)\.rpc\('profile_list'/.test(db));
const open = fn('openProfileList');
check('list page uses fetchProfileList only (no direct table reads)', /await fetchProfileList\(userId, kind\)/.test(open) && !/db\.from\(/.test(open));
check('private state rendered, never rows', /if \(res\.private\) \{[\s\S]*?This account is private[\s\S]*?return;/.test(open));
check('failed read is honest (retry, not an empty list)', /if \(res === null\)[\s\S]*?Couldn't load this list/.test(open));
check('empty states for zero counts', /No followers yet\./.test(open) && /Not following anyone yet\./.test(open) && /No check-ins yet/.test(open));
// Stats wiring
const hdr = fn('_pfHeaderHTML');
check('followers / following / check-ins stats open their lists on any profile', /openProfileList\('\$\{uid\}','checkins'\)/.test(hdr) && /openProfileList\('\$\{uid\}','following'\)/.test(hdr) && /openProfileList\('\$\{uid\}','followers'\)/.test(hdr));
check('both profile headers pass the user id', /own: true, userId: user\.id,/.test(app) && /own: false, userId, profile, displayName,/.test(app));
check('own-profile destinations kept (Find people, Your activity)', /openFindPeople\(\)">Find people to follow/.test(open) && /openActivityFeed\(\)">Your activity/.test(open));
// Rows
check('person rows: avatar, name, correct follow state, tap → profile', /class="people-follow-btn \$\{p\.viewer_follows \? 'following' : ''\}"/.test(fn('_plPersonRow')) && /openPublicProfile\(/.test(fn('_plPersonRow')));
check('check-in rows: venue, neighbourhood, when', /c\.venue_name/.test(fn('_plCheckinRow')) && /c\.neighborhood/.test(fn('_plCheckinRow')) && /fmtDate/.test(fn('_plCheckinRow')));
// Public profile: privacy first
const pub = fn('renderPublicProfile');
check('public profile checks privacy before fetching activity', pub.indexOf('await fetchPublicProfile(userId)') > -1 && pub.indexOf('await fetchPublicProfile(userId)') < pub.indexOf('fetchAllCheckIns(userId)') && pub.indexOf('This profile is private') < pub.indexOf('fetchAllCheckIns(userId)'));

console.log(`profile-stat-lists: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
