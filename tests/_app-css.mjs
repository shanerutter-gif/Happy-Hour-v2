// Shared helper: the app stylesheet is split (2026-12-08 design-system pass)
// into css/tokens.css + css/app/NN-*.css, listed in order by the
// css/style.css manifest. Tests that string-match app CSS read the
// concatenation, in cascade order, through this helper.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export function appCssFiles() {
  const manifest = readFileSync(join(ROOT, 'css/style.css'), 'utf8');
  return [...manifest.matchAll(/@import url\("([^"?]+)(?:\?[^"]*)?"\);/g)].map(m => 'css/' + m[1]);
}
export function appCss() {
  return appCssFiles().map(f => readFileSync(join(ROOT, f), 'utf8')).join('\n');
}
