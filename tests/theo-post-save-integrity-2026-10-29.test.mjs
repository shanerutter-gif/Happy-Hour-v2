// Post-save integrity tests (node).
// Run from repo root: node tests/theo-post-save-integrity-2026-10-29.test.mjs
// Guards Sofia 2026-10-27 observation / Theo 2026-10-29 fix: toggleSavePost
// (js/db.js) awaited its post_saves lookup/DELETE/INSERT without reading the
// PostgREST `error` field and returned a success shape + fired
// post_saved/post_unsaved unconditionally — doToggleSave's result?.error
// check could only fire on a thrown exception, so a rejected write still
// toasted "Saved"/"Removed". The immersive viewer's save button also
// flipped `on` INLINE before doToggleSave ran (guest: auth opens, nothing
// saves, button stays on) and was never in doToggleSave's sync set.
// No in-flight guard meant a double-tap save-then-unsave could land as one save.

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

// ---- toggleSavePost behaviour with a mocked PostgREST client ----
function makeCtx(fnSrc, { lookup, write }) {
  const tracked = [];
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
    currentUser: { id: 'u1' },
    getSession: () => null,
    db: { from: () => table },
    track: (ev) => tracked.push(ev),
    SUPABASE_URL: 'x', SUPABASE_ANON_KEY: 'y',
    createClient: () => { throw new Error('must not be called without a session'); },
  };
  vm.createContext(sandbox);
  vm.runInContext(fnSrc, sandbox);
  return { sandbox, tracked };
}

const fnSrc = extract(dbSrc, 'toggleSavePost');
check('toggleSavePost found in js/db.js', !!fnSrc);
check('toggleSavePost reads error on lookup, delete and insert',
  /error: lookupError/.test(fnSrc) &&
  (fnSrc.match(/const \{ error \} = await client\.from\('post_saves'\)/g) || []).length === 2 &&
  /if \(lookupError\) return \{ error/.test(fnSrc) &&
  (fnSrc.match(/if \(error\) return \{ error/g) || []).length === 2);

{ // lookup rejected -> error shape, no analytics
  const { sandbox, tracked } = makeCtx(fnSrc, { lookup: { data: null, error: { message: 'RLS denied' } }, write: { data: null, error: null } });
  const r = await sandbox.toggleSavePost('photo-1', 'photo');
  check('rejected lookup returns {error}', !!r?.error);
  check('rejected lookup fires no post_saved/post_unsaved', tracked.length === 0);
}
{ // existing save, DELETE rejected -> error shape, no analytics
  const { sandbox, tracked } = makeCtx(fnSrc, { lookup: { data: { id: 's1' }, error: null }, write: { data: null, error: { message: 'RLS denied' } } });
  const r = await sandbox.toggleSavePost('photo-1', 'photo');
  check('rejected DELETE returns {error}', !!r?.error);
  check('rejected DELETE fires no post_unsaved', tracked.length === 0);
}
{ // existing save, DELETE ok -> {saved:false}, analytics fires once
  const { sandbox, tracked } = makeCtx(fnSrc, { lookup: { data: { id: 's1' }, error: null }, write: { data: null, error: null } });
  const r = await sandbox.toggleSavePost('photo-1', 'photo');
  check('successful DELETE returns {saved:false}', r?.saved === false && !r?.error);
  check('successful DELETE fires post_unsaved', tracked.join() === 'post_unsaved');
}
{ // no save, INSERT rejected (unique race) -> error shape, no analytics
  const { sandbox, tracked } = makeCtx(fnSrc, { lookup: { data: null, error: null }, write: { data: null, error: { message: 'unique violation' } } });
  const r = await sandbox.toggleSavePost('photo-1', 'photo');
  check('rejected INSERT returns {error}', !!r?.error);
  check('rejected INSERT fires no post_saved', tracked.length === 0);
}
{ // no save, INSERT ok -> {saved:true}, analytics fires once
  const { sandbox, tracked } = makeCtx(fnSrc, { lookup: { data: null, error: null }, write: { data: null, error: null } });
  const r = await sandbox.toggleSavePost('photo-1', 'photo');
  check('successful INSERT returns {saved:true}', r?.saved === true && !r?.error);
  check('successful INSERT fires post_saved', tracked.join() === 'post_saved');
}

// ---- doToggleSave: failure bail, generic toast, in-flight guard, imv sync ----
const dtSrc = extract(appSrc, 'doToggleSave');
check('doToggleSave found in js/app.js', !!dtSrc);
// Item 7 (2026-12-10): doToggleSave is optimistic; the sync lives in
// _setSaveUI and a failed write rolls back to the last confirmed state.
const saveSyncSrc = (appSrc.match(/function _setSaveUI[\s\S]*?\n\}\n/) || [''])[0];
check('doToggleSave has a per-post in-flight guard',
  /_postSaveInFlight\.has\(key\)/.test(dtSrc) && /_postSaveInFlight\.delete\(key\)/.test(dtSrc));
check('a failed save write rolls the optimistic state back',
  /if \(!result \|\| result\.error\) \{ _setSaveUI\(postId, server\);/.test(dtSrc));
check('doToggleSave toasts a generic failure and does not surface the raw error',
  /Could not save/.test(dtSrc) && !/showToast\(result\.error\)/.test(dtSrc));
check('save UI sync covers immersive-viewer save buttons',
  /data-post-save-for/.test(saveSyncSrc));

// ---- Immersive template: no inline flip, button is in the sync set ----
const saveLine = appSrc.split('\n').find(l => l.includes('doToggleSave') && l.includes('imv-rail-btn')) || '';
check('immersive save button found', !!saveLine);
check('immersive save button no longer flips inline', !!saveLine && !saveLine.includes("this.classList.toggle('on')"));
check('immersive save button carries data-post-save-for', !!saveLine && saveLine.includes('data-post-save-for='));

console.log(`post-save-integrity: ${passed} passed, ${failed} failed`);
if (failures.length) { console.log(failures.join('\n')); process.exit(1); }
