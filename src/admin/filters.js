// Active filters as removable chips (DECISIONS §60): the list screens' compact
// toolbars show each filter that is on as "Status: Active ✕", whose link is the same
// list without that one filter, plus one "Clear all filters" link. Built here, not in
// the views, so each screen states its own filter names once and the hrefs come from
// the screen's own address builder (the CRM's always carries filter=1, so clearing is
// remembered as a choice).
//
// Used by: Activity history (src/routes/admin/activity.js) and Data → Indicators
// (src/routes/admin/data.js). Inquiries → Messages builds chips of the same shape with
// its own local helper (src/routes/admin/inquiries.js), because its "Message type"
// filter is off at 'all' rather than at an empty value. The chips are drawn by
// partials/admin/filter-chips.ejs inside the
// list's toolbar form; public/js/admin/shell.js wireToolbars counts the chips (other
// than the search) to label the phone's "Filters (2 on)" button.
// Pure: no database, no request; it only builds links.

/**
 * Turn a screen's active filters into removable chips.
 * @param {Record<string, unknown>} filters the screen's parsed filters
 * @param {Array<{key: string, label: string, text?: (value: unknown) => string}>} defs
 *   in display order; `text` words a value ("Active"), default String(value)
 * @param {(filters: Record<string, unknown>) => string} hrefFor the list's address for
 *   a set of filters
 * @returns {{chips: Array<{key: string, label: string, value: string, removeHref: string}>, clearHref: string}}
 *   chips: one per filter that is on, each with the address of the list without it.
 *   clearHref: the list with every chip-able filter removed; keys that are not in
 *   `defs` (a date range, a sort order, a marker such as filter=1) are kept, because
 *   they are not filters the person sees as chips.
 */
export function filterChips(filters, defs, hrefFor) {
  // "On" means a real value: an empty search box, an unticked box (false) or a missing
  // value is not a filter. 0 counts as on (a real choice such as "0 days").
  const on = (v) => v !== undefined && v !== null && v !== '' && v !== false;
  const chips = defs
    .filter((d) => on(filters[d.key]))
    .map((d) => {
      // The same filters minus this one, so removing a chip keeps every other choice.
      const rest = { ...filters };
      delete rest[d.key];
      return { key: d.key, label: d.label, value: d.text ? d.text(filters[d.key]) : String(filters[d.key]), removeHref: hrefFor(rest) };
    });
  const cleared = Object.fromEntries(Object.keys(filters).filter((k) => !defs.some((d) => d.key === k)).map((k) => [k, filters[k]]));
  return { chips, clearHref: hrefFor(cleared) };
}
