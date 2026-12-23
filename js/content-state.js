/* content-state.js
 * One reading of a social post (a row of public.content_posts), shared by the
 * admin Dashboard and the Project Board so the same row always shows the same
 * state. The Content Calendar's own ccIsLapsed() follows the same slot rule
 * (tests/content-canonical-state.test.mjs compares the two).
 *
 * content_posts is the only store for social posts. Never copy a post into
 * board_cards: the copy goes stale the moment the post changes.
 *
 *   status 'draft'                → Draft      (board: To Do)
 *   status 'draft' + approved     → Approved   (board: In Progress)
 *   status 'scheduled'            → Scheduled  (board: In Progress)
 *   status 'published'            → Published  (board: Done)
 *   lapsed = still a draft (approved or not) and its slot has passed.
 */
(function (root) {
  'use strict';

  const STATES = {
    draft:     { label: 'Draft',     column: 'todo' },
    approved:  { label: 'Approved',  column: 'inprogress' },
    scheduled: { label: 'Scheduled', column: 'inprogress' },
    published: { label: 'Published', column: 'done' },
  };

  // YYYY-MM-DD on the viewer's own calendar (toISOString() rolls over at 4 or
  // 5 PM Pacific, which dropped today's posts from "upcoming" every evening).
  function localDay(d) {
    const x = d || new Date();
    return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
  }

  function platformsOf(p) {
    if (p && Array.isArray(p.platforms) && p.platforms.length) return p.platforms;
    return p && p.platform ? [p.platform] : [];
  }

  function titleOf(p) {
    return (p && (p.title || p.caption)) || 'Untitled';
  }

  // The post's slot in local time; null when it has no date.
  function slotDate(p) {
    if (!p || !p.scheduled_date) return null;
    const t = String(p.scheduled_time || '12:00').slice(0, 5);
    const d = new Date(String(p.scheduled_date).slice(0, 10) + 'T' + t + ':00');
    return isNaN(d.getTime()) ? null : d;
  }

  function isLapsed(p, now) {
    if (!p || (p.status || 'draft') !== 'draft') return false;
    const d = slotDate(p);
    return !!d && d.getTime() < (now ? now.getTime() : Date.now());
  }

  function stateOf(p, now) {
    const status = (p && p.status) || 'draft';
    const key = status === 'draft' && p && p.approved ? 'approved' : status;
    const known = STATES[key];
    return {
      key,
      label: known ? known.label : status.charAt(0).toUpperCase() + status.slice(1),
      column: known ? known.column : 'todo',
      lapsed: isLapsed(p, now),
    };
  }

  const api = { STATES, localDay, platformsOf, titleOf, slotDate, isLapsed, stateOf };
  root.SpotdContentState = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
