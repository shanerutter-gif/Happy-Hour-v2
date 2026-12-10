// Post-like integrity tests (node).
// Run from repo root: node tests/sofia-post-like-integrity-2026-10-29.test.mjs
// Guards Theo 2026-10-29 follow-up / Sofia 2026-10-29 fix: toggleLike
// (js/db.js) awaited its social_likes lookup/DELETE/INSERT without reading
// the PostgREST `error` field and returned a success shape + fired
// like_toggled/post_liked unconditionally — doToggleLike could only bail
// on a thrown exception (toggleLike's null), so a rejected write still
// flipped the heart and moved the count. The immersive viewer's LIKE
// button also flipped `on` INLINE before doToggleLike ran (guest: auth
// opens, nothing likes, button stays on) and was never in any sync set.
// No in-flight guard meant a double-tap like-then-unlike could land as one like.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const dbSrc = readFileSync(join(ROOT, 'js/db.js'), 'utf8');
const appSrc = readFileSync(join(ROOT, 'js/app.js'), 'utf8');

let passed = 0, failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; }
  else { failed++; failures.push(`${name}${detail ? ' — ' + detail : ''}`); }
}
function extract(src, name) {
  const m = src.match(new RegExp(`async function ${name}[\\s\\S]*?\\n\\}\\n`));
  return m ? m[0] : '';
}

// ---- toggleLike behaviour with a mocked PostgREST client ----
function makeCtx(fnSrc, { lookup, write }) {
  const tracked = [];
  const loops = [];
  const lookupChain = {
    select() { return lookupChain; }, eq() { return lookupChain; },
    maybeSingle() { return Promise.resolve(lookup); },
  };
  const writeChain = {
    eq() { return writeChain; },
    then(res) { res(write); },
  };
  const table = {
    select() { return lookupChain; },
    delete() { return writeChain; },
    insert() { return writeChain; },
  };
  const sandbox = {
    console,
    getSession: () => null,
    db: { from: () => table },
    track: (ev) => tracked.push(ev),
    sendLoopsEvent: (ev) => loops.push(ev),
    SUPABASE_URL: 'x', SUPABASE_ANON_KEY: 'y',
    createClient: () => { throw new Error('must not be called without a session'); },
  };
  vm.createContext(sandbox);
  vm.runInContext(fnSrc, sandbox);
  return { sandbox, tracked, loops };
}

const fnSrc = extract(dbSrc, 'toggleLike');
check('toggleLike found in js/db.js', !!fnSrc);
check('toggleLike reads error on lookup, delete and insert',
  /error: lookupError/.test(fnSrc) &&
  (fnSrc.match(/const \{ error \} = await client\.from\('social_likes'\)/g) || []).length === 2 &&
  /if \(lookupError\) return \{ error/.test(fnSrc) &&
  (fnSrc.match(/if \(error\) return \{ error/g) || []).length === 2);

{ // lookup rejected -> error shape, no analytics, no Loops event
  const { sandbox, tracked, loops } = makeCtx(fnSrc, { lookup: { data: null, error: { message: 'RLS denied' } }, write: { data: null, error: null } });
  const r = await sandbox.toggleLike('photo-1', 'photo', 'u1');
  check('rejected lookup returns {error}', !!r?.error);
  check('rejected lookup fires no like_toggled/post_liked', tracked.length === 0 && loops.length === 0);
}
{ // existing like, DELETE rejected -> error shape, no analytics
  const { sandbox, tracked, loops } = makeCtx(fnSrc, { lookup: { data: { id: 'l1' }, error: null }, write: { data: null, error: { message: 'RLS denied' } } });
  const r = await sandbox.toggleLike('photo-1', 'photo', 'u1');
  check('rejected DELETE returns {error}', !!r?.error);
  check('rejected DELETE fires no like_toggled/post_liked', tracked.length === 0 && loops.length === 0);
}
{ // existing like, DELETE ok -> {liked:false}, analytics fires once, no Loops
  const { sandbox, tracked, loops } = makeCtx(fnSrc, { lookup: { data: { id: 'l1' }, error: null }, write: { data: null, error: null } });
  const r = await sandbox.toggleLike('photo-1', 'photo', 'u1');
  check('successful DELETE returns {liked:false}', r?.liked === false && !r?.error);
  check('successful DELETE fires like_toggled', tracked.join() === 'like_toggled');
  check('successful DELETE fires no post_liked', loops.length === 0);
}
{ // no like, INSERT rejected (unique race) -> error shape, no analytics
  const { sandbox, tracked, loops } = makeCtx(fnSrc, { lookup: { data: null, error: null }, write: { data: null, error: { message: 'unique violation' } } });
  const r = await sandbox.toggleLike('photo-1', 'photo', 'u1');
  check('rejected INSERT returns {error}', !!r?.error);
  check('rejected INSERT fires no like_toggled/post_liked', tracked.length === 0 && loops.length === 0);
}
{ // no like, INSERT ok -> {liked:true}, analytics + Loops fire once
  const { sandbox, tracked, loops } = makeCtx(fnSrc, { lookup: { data: null, error: null }, write: { data: null, error: null } });
  const r = await sandbox.toggleLike('photo-1', 'photo', 'u1');
  check('successful INSERT returns {liked:true}', r?.liked === true && !r?.error);
  check('successful INSERT fires like_toggled', tracked.join() === 'like_toggled');
  check('successful INSERT fires post_liked', loops.join() === 'post_liked');
}

// ---- doToggleLike: failure bail, generic toast, in-flight guard, sync ----
const dtSrc = extract(appSrc, 'doToggleLike');
check('doToggleLike found in js/app.js', !!dtSrc);
// Item 7 (2026-12-10): doToggleLike is optimistic. The per-post in-flight
// guard now lets a single write loop reconcile to the latest intent instead
// of dropping the tap; the button sync lives in _likeTargets/_setLikeUI.
const syncSrc = (appSrc.match(/function _likeTargets[\s\S]*?\n\}\n/) || [''])[0];
check('doToggleLike has a per-post in-flight guard',
  /_likeInFlight\.has\(key\)/.test(dtSrc) && /_likeInFlight\.delete\(key\)/.test(dtSrc));
check('a failed write rolls the optimistic like back to the last confirmed state',
  /if \(!result \|\| result\.error\) \{ _setLikeUI\(postId, server, null\);/.test(dtSrc));
check('doToggleLike bails on a rejected (error) or thrown (null) result',
  /!result \|\| result\.error/.test(dtSrc));
check('doToggleLike toasts a generic failure and does not surface the raw error',
  /Could not like/.test(dtSrc) && !/showToast\(result\.error\)/.test(dtSrc));
check('like UI sync covers immersive-viewer like buttons',
  /data-post-like-for/.test(syncSrc));
check('like UI sync covers feed like buttons',
  /\[id="like-/.test(syncSrc));

// ---- Immersive template: no inline flip, button is in the sync set ----
const likeLine = appSrc.split('\n').find(l => l.includes('doToggleLike') && l.includes('imv-rail-btn')) || '';
check('immersive like button found', !!likeLine);
check('immersive like button no longer flips inline', !!likeLine && !likeLine.includes("this.classList.toggle('on')"));
check('immersive like button carries data-post-like-for', !!likeLine && likeLine.includes('data-post-like-for='));

console.log(`post-like-integrity: ${passed} passed, ${failed} failed`);
if (failures.length) { console.log(failures.join('\n')); process.exit(1); }
