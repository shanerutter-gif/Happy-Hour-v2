// The Pro badge and featured order on the server-rendered pages. The badge's
// styles live with the app's (.pro-badge in css/app/15-overhaul.css), which
// these pages already load through /css/style.css.
import plans from '../../js/plans.js';

export const isPro = plans.isPaid;

export function proBadge(v) {
  if (!isPro(v)) return '';
  return '<span class="pro-badge" title="Spotd Pro venue"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg><span class="sr-only">Spotd </span>Pro</span>';
}

// Pro and Managed venues first; everyone keeps their existing order within
// their group. With no Pro venue the list comes back exactly as it was.
export function featuredFirst(list) {
  return [...list.filter(isPro), ...list.filter(v => !isPro(v))];
}
