// Events venue-id join tests (node).
// Run from repo root: node tests/sofia-events-venue-id-join-2026-10-30.test.mjs
// Guards Sofia 2026-10-30 fix: "Events at this venue" (renderModal) and the
// card chips (venueEvents) joined events to venues by exact venue-NAME
// string at render time, so any name drift between the events and venues
// tables silently dropped the section. The events table has no venue_id
// column (sql/schema.sql; fetchEvents' select list), so the durable
// client fix resolves the name match ONCE at load (enterCity), stamps
// e.venue_id, indexes by id, and joins on the id at render. A DB-level
// venue_id column + backfill remains a separate migration decision.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = readFileSync(join(ROOT, 'js/app.js'), 'utf8');

let passed = 0, failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; }
  else { failed++; failures.push(`${name}${detail ? ' — ' + detail : ''}`); }
}
function extract(src, name) {
  const m = src.match(new RegExp(`(?:async )?function ${name}[\\s\\S]*?\\n\\}\\n`));
  return m ? m[0] : '';
}
function sliceFn(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  if (a < 0) return '';
  const b = src.indexOf(endMarker, a);
  return b < 0 ? src.slice(a) : src.slice(a, b);
}

// ---- _indexEventsByVenueId: one-time resolution, id-keyed output ----
const idxSrc = extract(appSrc, '_indexEventsByVenueId');
check('_indexEventsByVenueId found in js/app.js', !!idxSrc);

function fixture() {
  return {
    venues: [
      { id: 'v1', name: 'Test Bar' },
      { id: 'v2', name: 'Other Place' },
      { id: 'v3', name: 'test bar' }, // duplicate normalized name: first wins
    ],
    events: [
      { id: 'e1', name: 'Trivia', venue_name: ' test bar ' },
      { id: 'e2', name: 'Karaoke', venue_name: 'Test Bar' },
      { id: 'e3', name: 'Live Music', venue_name: 'Other Place' },
      { id: 'e4', name: 'Orphan Night', venue_name: 'Venue That Closed' },
      { id: 'e5', name: 'No Venue', venue_name: null },
    ],
  };
}
let byId = null;
{
  const sandbox = { console };
  vm.createContext(sandbox);
  if (idxSrc) vm.runInContext(idxSrc, sandbox);
  const { venues, events } = fixture();
  if (typeof sandbox._indexEventsByVenueId === 'function') {
    byId = sandbox._indexEventsByVenueId(venues, events);
    check('matching events are indexed under the venue id',
      Array.isArray(byId['v1']) && byId['v1'].map(e => e.id).join() === 'e1,e2',
      JSON.stringify(Object.keys(byId)));
    check('second venue gets its own event', Array.isArray(byId['v2']) && byId['v2'][0].id === 'e3');
    check('events are stamped with the resolved venue_id',
      events[0].venue_id === 'v1' && events[2].venue_id === 'v2');
    check('duplicate normalized venue name: first loaded venue wins',
      !byId['v3'] && events[0].venue_id === 'v1');
    check('unmatched event gets venue_id null and is not indexed',
      events[3].venue_id === null && !Object.values(byId).flat().includes(events[3]));
    check('venue-less event gets venue_id null and is not indexed',
      events[4].venue_id === null && !Object.values(byId).flat().includes(events[4]));
  } else {
    check('indexer is callable', false, 'function missing at runtime');
  }
}

// ---- venueEvents: joins on id, immune to post-load name drift ----
const veSrc = extract(appSrc, 'venueEvents');
check('venueEvents found in js/app.js', !!veSrc);
check('venueEvents joins on the venue id index, not the name string',
  /_eventsByVenueId/.test(veSrc) && !/trim\(\)\.toLowerCase\(\)/.test(veSrc));
{
  const sandbox = { console, state: { _eventsByVenueId: byId || {} } };
  vm.createContext(sandbox);
  if (veSrc) vm.runInContext(veSrc, sandbox);
  if (typeof sandbox.venueEvents === 'function' && byId) {
    const venue = { id: 'v1', name: 'Test Bar' };
    check('venueEvents returns the venue\'s events by id',
      sandbox.venueEvents(venue).map(e => e.id).join() === 'e1,e2');
    // The old string join breaks here: rename the venue AND drift the
    // event's venue_name after load — the id join must not care.
    venue.name = 'Renamed After Load';
    byId['v1'][0].venue_name = 'Something Else Entirely';
    check('post-load name drift does not drop the venue\'s events',
      sandbox.venueEvents(venue).map(e => e.id).join() === 'e1,e2');
    check('a venue with no events returns []', Array.isArray(sandbox.venueEvents({ id: 'vX', name: 'Test Bar' })) && sandbox.venueEvents({ id: 'vX', name: 'Test Bar' }).length === 0);
  } else {
    check('venueEvents is callable with an id index', false, 'function or index missing');
  }
}

// ---- enterCity: builds the id index at load ----
check('enterCity builds state._eventsByVenueId via the indexer',
  /state\._eventsByVenueId = _indexEventsByVenueId\(state\.venues, evts\)/.test(appSrc));
check('the old name-keyed state._eventsByVenue index is gone',
  !/state\._eventsByVenue = \{\}/.test(appSrc));

// ---- renderModal: "Events at this venue" uses the id join ----
const modalSrc = sliceFn(appSrc, 'function renderModal', '\nfunction renderReviewList');
check('renderModal found in js/app.js', !!modalSrc);
check('renderModal no longer filters events by venue-name string',
  !/venue_name\.trim\(\)\.toLowerCase\(\) === v\.name\.trim\(\)\.toLowerCase\(\)/.test(modalSrc));
check('renderModal gets its events from venueEvents (the id join)',
  /const evs = venueEvents\(v\);/.test(modalSrc));
check('renderModal still renders the "Events at this venue" section',
  /Events at this venue/.test(modalSrc));

console.log(`events-venue-id-join: ${passed} passed, ${failed} failed`);
if (failures.length) { console.log(failures.join('\n')); process.exit(1); }
