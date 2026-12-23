// Guard (Build Desk brief 2026-12-21, batch 2): one state per social post.
// The Content Calendar, the Dashboard and the Project Board all read
// content_posts and agree on what each row is; a failed read says so instead
// of showing an old copy, an empty list or another tab's cards.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const read = p => readFileSync(new URL(p, root), 'utf8');
const CS = createRequire(import.meta.url)('../js/content-state.js');
const admin = read('admin.html');
const board = read('admin/board.html');
let pass = 0, fail = 0;
const check = (n, ok) => { if (ok) pass++; else { fail++; console.error('FAIL:', n); } };

function fnText(name, src) {
  let start = src.indexOf(`function ${name}(`);
  if (start === -1) return '';
  if (src.slice(start - 6, start) === 'async ') start -= 6;
  let i = src.indexOf('{', src.indexOf(')', start)), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  return '';
}
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); };

// ── the shared reading ──────────────────────────────────────────────────
const DAY = 864e5;
const day = n => CS.localDay(new Date(Date.now() + n * DAY));
const st = p => CS.stateOf(p);
check('draft → Draft / To Do', st({ status: 'draft', scheduled_date: day(2) }).label === 'Draft' && st({ status: 'draft' }).column === 'todo');
check('approved draft → Approved / In Progress', st({ status: 'draft', approved: true, scheduled_date: day(2) }).key === 'approved' && st({ status: 'draft', approved: true }).column === 'inprogress');
check('scheduled → In Progress, published → Done', st({ status: 'scheduled' }).column === 'inprogress' && st({ status: 'published' }).column === 'done');
check('approval left on a published row does not change it', st({ status: 'published', approved: true }).key === 'published');
check('missing status reads as Draft', st({}).key === 'draft');
check('unknown status keeps its own name', st({ status: 'on hold' }).label === 'On hold' && st({ status: 'on hold' }).column === 'todo');
check('platform falls back to the single column', CS.platformsOf({ platform: 'tiktok', platforms: [] })[0] === 'tiktok');
check('localDay is the local calendar day', CS.localDay(new Date(2026, 11, 21, 23, 30)) === '2026-12-21');

// The Calendar keeps its own copy of the slot rule; the two must agree.
{
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(fnText('ccSlotDate', admin) + '\n' + fnText('ccIsLapsed', admin), ctx);
  const cases = [];
  for (const status of ['draft', 'scheduled', 'published', undefined])
    for (const approved of [true, false])
      for (const scheduled_date of [day(-3), day(0), day(3), null, ''])
        for (const scheduled_time of ['00:01', '23:59', null])
          cases.push({ status, approved, scheduled_date, scheduled_time });
  check(`calendar and shared slot rule agree on ${cases.length} rows`, cases.every(c => ctx.ccIsLapsed(c) === CS.isLapsed(c)));
}

// ── Calendar ────────────────────────────────────────────────────────────
check('calendar: no localStorage read', !/getItem\(CC_STORAGE_KEY\)/.test(admin));
check('calendar: loads when the page opens, not at script load',
  /if \(page === 'content-calendar'\) ccInit\(\);/.test(fnText('showPage', admin)) && !/\n  ccInit\(\);\n/.test(admin));
{
  const els = {};
  const el = id => (els[id] ||= { innerHTML: '', textContent: '' });
  let answer;
  const ctx = {
    SUPABASE_URL: 'https://db.test', svcHeaders: () => ({}), console: { error() {} },
    authFetch: async () => answer(),
    _ccPosts: [], _ccYear: 2026, _ccMonth: 11, _ccView: 'list', CC_MONTHS: Array(12).fill('Month'),
    CC_PLATFORM_DOTS: {}, CC_PLATFORM_LABELS: {}, escHtml: s => String(s),
    ccFilteredPosts: () => ctx._ccPosts, ccRenderCalendar() {},
    document: { getElementById: el, querySelectorAll: () => ['cc-stat-draft', 'cc-stat-scheduled', 'cc-stat-published', 'cc-stat-month'].map(el) },
  };
  vm.createContext(ctx);
  const lets = 'var _ccLoaded=false,_ccLoadFailed=false,_ccLoadPromise=null;';
  vm.runInContext(lets + ['ccSlotDate', 'ccIsLapsed', 'ccLapsedChipHtml', 'ccApprovedBadgeHtml', 'ccLoadPosts', 'ccLoadNoteHtml', 'ccRender', 'ccRenderStats', 'ccRenderList', 'ccInit']
    .map(n => fnText(n, admin)).join('\n'), ctx);
  const ok = rows => () => ({ ok: true, json: async () => rows });
  const bad = () => ({ ok: false, status: 500, json: async () => ({}) });
  const row = { id: 'p1', title: 'Boxing Day', status: 'draft', approved: true, platform: 'instagram', platforms: null, scheduled_date: day(3), scheduled_time: '12:00' };

  answer = bad; await ctx.ccInit();
  check('calendar: first read fails → says so, never "No posts yet"', /Couldn't load/.test(els['cc-load-note'].innerHTML) && /Couldn't load/.test(els['cc-list'].innerHTML) && !/No posts yet/.test(els['cc-list'].innerHTML));
  check('calendar: first read fails → no zeros in the stats', els['cc-stat-draft'].textContent === '—');
  check('calendar: failure offers Try again', /onclick="ccInit\(\)"/.test(els['cc-load-note'].innerHTML));
  answer = ok([row]); await ctx.ccInit();
  check('calendar: recovers', els['cc-load-note'].innerHTML === '' && /Boxing Day/.test(els['cc-list'].innerHTML) && els['cc-stat-draft'].textContent === 1);
  answer = bad; await ctx.ccInit();
  check('calendar: failed refresh keeps the rows and says so', /Couldn't refresh/.test(els['cc-load-note'].innerHTML) && /Boxing Day/.test(els['cc-list'].innerHTML) && els['cc-stat-draft'].textContent === 1);
  answer = () => { throw new Error('offline'); }; await ctx.ccInit();
  check('calendar: a thrown read is handled the same way', /Boxing Day/.test(els['cc-list'].innerHTML) && /Couldn't refresh/.test(els['cc-load-note'].innerHTML));
  answer = ok([]); await ctx.ccInit();
  check('calendar: a real empty answer still says "No posts yet"', /No posts yet/.test(els['cc-list'].innerHTML) && els['cc-load-note'].innerHTML === '');
}

// ── Dashboard ───────────────────────────────────────────────────────────
{
  const posts = [
    { id: 'a', title: 'Dec 21 post', status: 'draft', approved: true, platform: 'instagram', platforms: null, scheduled_date: day(1), scheduled_time: '12:00' },
    { id: 'b', title: 'Dec 22 post', status: 'draft', approved: false, platforms: ['tiktok'], scheduled_date: day(2), scheduled_time: '12:00' },
  ];
  const tasks = [{ id: 1, title: 'Fix the sign', col: 'blocked', priority: 'high', due_date: day(-1), board: 'marketing' }];
  const run = async failing => {
    const els = {}, urls = [];
    const el = id => (els[id] ||= { innerHTML: '', textContent: '', style: {}, querySelector: () => null });
    const ctx = {
      SUPABASE_URL: 'https://db.test', svcHeaders: () => ({}), console: { error() {} }, _dashLoaded: false,
      SpotdContentState: CS, esc: s => String(s ?? ''), formatRelativeTime: () => 'now',
      ccLapsedChipHtml: () => '<LAPSED>', activeVenueCount: async () => 3800,
      document: { getElementById: el, querySelectorAll: () => [] },
      authFetch: async url => {
        urls.push(url);
        const t = url.split('/rest/v1/')[1].split('?')[0];
        if (failing.includes(t)) return { ok: false, status: 400, json: async () => ({}) };
        return { ok: true, json: async () => ({ content_posts: posts, board_cards: tasks }[t] || []) };
      },
    };
    vm.createContext(ctx);
    vm.runInContext(fnText('loadDashboard', admin), ctx);
    await ctx.loadDashboard();
    return { els, urls };
  };
  const good = await run([]);
  const url = t => good.urls.find(u => u.includes('/' + t + '?'));
  check('dashboard: post states match the shared reading', /Dec 21 post[\s\S]*Approved[\s\S]*Dec 22 post[\s\S]*Draft/.test(good.els['dash-social'].innerHTML));
  check('dashboard: reads approval and the single platform column', /approved/.test(url('content_posts')) && /instagram/.test(good.els['dash-social'].innerHTML));
  check('dashboard: "upcoming" starts on the local day', url('content_posts').includes(`scheduled_date=gte.${CS.localDay()}`));
  check('dashboard: board tasks are read by `col`, never `status`', /col=neq\.done/.test(url('board_cards')) && !/status/.test(url('board_cards')));
  check('dashboard: a board task shows its column name', /Fix the sign[\s\S]*Overdue[\s\S]*Blocked/.test(good.els['dash-tasks'].innerHTML));
  check('dashboard: genuinely empty tiles keep their copy', /No feedback yet/.test(good.els['dash-feedback'].innerHTML) && /No pending requests/.test(good.els['dash-requests'].innerHTML));
  const bad = await run(['content_posts', 'board_cards', 'profiles', 'check_ins', 'venue_requests', 'feedback']);
  for (const id of ['dash-social', 'dash-tasks', 'dash-signups', 'dash-requests', 'dash-feedback', 'dash-trending'])
    check(`dashboard: ${id} failure says so and offers Try again`, /Couldn't load/.test(bad.els[id].innerHTML) && /loadDashboard\(\)/.test(bad.els[id].innerHTML));
  check('dashboard: failed counts show a dash, not 0', ['dk-users', 'dk-checkins', 'dk-requests'].every(id => bad.els[id].textContent === '—'));
}

// ── Project Board ───────────────────────────────────────────────────────
{
  const src = board.match(/<script>\s*\n(const SB_URL[\s\S]*?)<\/script>/)[1].replace(/\ninit\(\);\s*$/, '\n');
  const els = {};
  const mk = id => ({ id, innerHTML: '', textContent: '', className: '', style: {}, dataset: {}, classList: { on: false, toggle(c, v) { this.on = !!v; }, add() {}, remove() {} }, querySelectorAll: () => [], addEventListener() {} });
  const el = id => (els[id] ||= mk(id));
  const answers = {};
  const calls = [];
  const query = table => {
    const q = { table, or: null, eq: null };
    const chain = { select: () => chain, order: () => chain, or: v => { q.or = v; return chain; }, eq: (k, v) => { q.eq = v; return chain; },
      then: (res, rej) => { calls.push(q); return Promise.resolve(answers[table](q)).then(res, rej); } };
    return chain;
  };
  let sessionError = null, stored = null, reloads = 0;
  const body = { innerHTML: '', appendChild() {} };
  const ctx = {
    SpotdContentState: CS, console: { error() {} }, setTimeout, clearTimeout,
    supabase: { createClient: () => ({ from: query, auth: { setSession: async () => ({ error: sessionError }) } }) }, localStorage: { getItem: () => stored },
    location: { reload() { reloads++; } },
    document: { getElementById: id => (body.innerHTML ? null : el(id)), querySelectorAll: () => [], addEventListener() {}, body,
      createElement: () => ({ set textContent(v) { this.innerHTML = String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }, innerHTML: '' }) },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const packet = [
    { id: 'p1', title: 'Packet draft', status: 'draft', platforms: ['instagram'], scheduled_date: day(1), scheduled_time: '12:00' },
    { id: 'p2', title: 'Packet approved', status: 'draft', approved: true, platform: 'tiktok', scheduled_date: day(2) },
    { id: 'p3', title: 'Packet live', status: 'published', platforms: ['instagram'], scheduled_date: day(-1) },
    { id: 'p4', title: 'Packet missed', status: 'draft', platforms: ['reddit'], scheduled_date: day(-2) },
  ];
  answers.board_cards = q => ({ data: [{ id: 7, title: `Card on ${q.eq || 'product'}`, col: 'todo', type: 'chore' }], error: null });
  answers.content_posts = () => ({ data: packet, error: null });
  const col = c => el('body-' + c).innerHTML;

  await ctx.loadCards();
  check('board: other tabs never read social posts', !calls.some(c => c.table === 'content_posts') && !/Packet/.test(col('todo')));
  ctx.switchBoard('marketing');
  check('board: switching tabs shows Loading, not the old cards', /Loading/.test(col('todo')) && !/product/.test(col('todo')));
  await flush();
  check('board: every post sits in the column its state maps to', packet.every(p => col(CS.stateOf(p).column).includes(p.title)));
  check('board: state labels match the shared reading', /Packet draft[\s\S]*?Draft/.test(col('todo')) && /Packet approved[\s\S]*?Approved/.test(col('inprogress')) && /Packet live[\s\S]*?Published/.test(col('done')));
  check('board: a missed slot is flagged', /Packet missed[\s\S]*?Slot passed/.test(col('todo')));
  check('board: board cards are still there and counted together', /Card on marketing/.test(col('todo')) && el('cnt-todo').textContent === 3);
  check('board: posts are not draggable and open the calendar', !/data-post[^>]*draggable/.test(col('todo')) && /openPost\(/.test(col('todo')));
  check('board: says where posts come from', /Content Calendar/.test(el('boardNote').innerHTML));
  check('board: undated posts are included', /scheduled_date\.is\.null/.test(calls.find(c => c.table === 'content_posts').or));
  let opened = null;
  ctx.window = { parent: { ccOpenPost: id => { opened = id; } } };
  ctx.openPost('p1');
  check('board: tapping a post opens it in the calendar', opened === 'p1' && /function ccOpenPost\(id\)/.test(admin));
  ctx.window = ctx;

  answers.content_posts = () => ({ data: null, error: { message: 'x' } });
  await ctx.loadCards();
  check('board: failed post refresh keeps the posts and says so', /Packet draft/.test(col('todo')) && /Couldn't refresh the social posts/.test(el('boardNote').innerHTML));
  answers.board_cards = () => ({ data: null, error: { message: 'x' } });
  ctx.switchBoard('sales'); await flush();
  check('board: a failed tab says so and never shows another tab\'s cards', /Couldn't load/.test(col('todo')) && !/No cards|Card on|Packet/.test(col('todo')) && /Try again/.test(el('boardNote').innerHTML) && el('cnt-todo').textContent === '–');

  // Without a session the database answers with no rows: that is not "No cards".
  const before = calls.length;
  stored = JSON.stringify({ token: 't', refresh_token: 'r' }); sessionError = { message: 'expired' };
  await ctx.init();
  check('board: a session that fails to start says so and reads nothing', /Couldn't sign in to the board/.test(body.innerHTML) && calls.length === before);
  ctx.refreshBoard();
  check('board: opening it again retries the sign-in', reloads === 1 && /contentWindow\.refreshBoard\(\)/.test(admin));
  body.innerHTML = ''; stored = null; await ctx.init();
  check('board: signed out keeps its own message', /Not signed in/.test(body.innerHTML));
  body.innerHTML = '';

  // A slow answer for the previous tab must not land on the new one.
  let release;
  answers.board_cards = q => q.eq === 'operations' ? new Promise(r => { release = () => r({ data: [{ id: 1, title: 'Late card', col: 'todo' }], error: null }); }) : { data: [{ id: 2, title: 'Right card', col: 'todo' }], error: null };
  ctx.switchBoard('operations'); await flush();
  ctx.switchBoard('analytics'); await flush();
  release(); await flush();
  check('board: a late answer for another tab is dropped', /Right card/.test(col('todo')) && !/Late card/.test(col('todo')));
}

check('both pages load the shared reading before using it',
  admin.indexOf('/js/content-state.js') > -1 && admin.indexOf('/js/content-state.js') < admin.indexOf('SpotdContentState.')
  && board.indexOf('/js/content-state.js') > -1 && board.indexOf('/js/content-state.js') < board.indexOf('SpotdContentState.'));

console.log(`content-canonical-state: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
