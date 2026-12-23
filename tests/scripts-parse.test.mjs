// Guard: every browser script parses. There is no build step, so a syntax
// error (a curly quote used as a string delimiter, 2026-06-09) ships as a dead
// app with nothing to catch it.
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const read = p => readFileSync(new URL(p, root), 'utf8');
let pass = 0, fail = 0;
const parse = (name, code) => {
  try { new vm.Script(code, { filename: name }); pass++; }
  catch (e) { fail++; console.error('FAIL:', name, '·', e.message); }
};

const files = readdirSync(new URL('js/', root)).filter(f => f.endsWith('.js')).map(f => 'js/' + f)
  .concat(readdirSync(root).filter(f => /^admin-.*\.js$/.test(f)));
for (const f of files) parse(f, read(f));

for (const page of ['index.html', 'admin.html', 'admin/board.html', 'business-portal.html', 'business-landing.html']) {
  let n = 0;
  for (const m of read(page).matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
    const attrs = m[1] || '';
    if (/\bsrc=/.test(attrs) || /type=["'](?!text\/javascript)/.test(attrs) || !m[2].trim()) continue;
    parse(`${page} inline script ${++n}`, m[2]);
  }
}

console.log(`scripts-parse: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
