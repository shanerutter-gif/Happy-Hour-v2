// Design overhaul item 9 — SEO pages restyled to look like the app with a
// CSS-only layer in css/blog.css. Guards the "visual only" contract: the
// block only restyles existing classes, never hides indexable content, and
// follows the motion rules.
import { readFileSync } from 'node:fs';

const css = readFileSync('css/blog.css', 'utf8');
const marker = 'SEO PAGES — APP LOOK (design overhaul item 9)';
const block = css.slice(css.indexOf(marker));
const hub = readFileSync('api/happy-hour.js', 'utf8');
const spot = readFileSync('api/spots.js', 'utf8');
const dir = readFileSync('api/spots-directory.js', 'utf8');

let pass = 0, fail = 0; const failures = [];
const check = (name, ok) => { if (ok) pass++; else { fail++; failures.push(name); } };

check('app-look block exists at the end of blog.css', css.indexOf(marker) > 0);

// Only existing classes are restyled (every class the block targets must be
// emitted by a renderer or already defined in blog.css above the block).
const before = css.slice(0, css.indexOf(marker));
const corpus = hub + spot + dir + before;
const rules = block.replace(/\/\*[\s\S]*?\*\//g, '');
const classes = [...new Set([...rules.matchAll(/\.([a-z][a-z0-9-]*(?:--[a-z0-9-]+)?)/g)].map(m => m[1]))]
  .filter(c => !/^\d/.test(c));
const unknown = classes.filter(c => !corpus.includes(c));
check(`block targets only existing classes (unknown: ${unknown.join(',')})`, unknown.length === 0);

// Never hide or clip indexable content.
check('no display:none', !/display\s*:\s*none/.test(block));
check('no visibility:hidden', !/visibility\s*:\s*hidden/.test(block));
check('no line-clamp / text truncation', !/line-clamp|text-overflow/.test(block));
check('no content injected except the empty stretched-link ::after', [...block.matchAll(/content\s*:\s*([^;}]+)/g)].every(m => m[1].trim() === "''"));
check('no font-size:0 / opacity:0 tricks', !/font-size\s*:\s*0[;}]/.test(block) && !/opacity\s*:\s*0[;}]/.test(block));

// Deal-first is visual only (flex order), and the name stays the link.
check('deal line moved first via flex order', /\.hh-venue-deal\{order:-1/.test(block));
check('venue hub markup still emits name link before deal (DOM order unchanged)',
  hub.indexOf('class="hh-venue-name"') < hub.indexOf('class="hh-venue-deal"'));
check('whole card tappable via stretched existing link', /\.hh-venue-name::after\{content:'';position:absolute;inset:0/.test(block));
check('nameless-deal venues keep the name as headline', block.includes(':not(:has(.hh-venue-deal)) .hh-venue-name'));

// Design tokens + motion rules.
check('uses the coral→amber gradient', block.includes('linear-gradient(135deg,var(--coral),var(--amber))'));
check('uses pill radius token', block.includes('var(--r-pill)'));
check('motion uses tokens', block.includes('var(--dur-fast) var(--ease-out)'));
check('no keyframe/page-entrance animations (LCP safe)', !/@keyframes|animation\s*:/.test(block));
const transitioned = [...block.matchAll(/transition:([^;}]+)/g)].map(m => m[1]);
check('transitions only on transform/opacity/box-shadow (or none)',
  transitioned.every(t => t.trim() === 'none' || t.split(',').every(p => /^\s*(transform|opacity|box-shadow)\s/.test(p))));
check('reduced-motion fallback', block.includes('prefers-reduced-motion:reduce'));
check('no backdrop-filter on repeated cards', !/backdrop-filter/.test(block));

console.log(`overhaul-seo-restyle: ${pass} passed, ${fail} failed`);
if (fail) { console.log('FAILURES:\n - ' + failures.join('\n - ')); process.exit(1); }
