// Active filters as removable chips (DECISIONS §51): the list screens' compact
// toolbars show each filter that is on as "Status: Active ✕", whose link is the same
// list without that one filter, plus one "Clear all filters" link. Built here, not in
// the views, so each screen states its own filter names once and the hrefs come from
// the screen's own address builder (the CRM's always carries filter=1, so clearing is
// remembered as a choice).

/**
 * @param {Record<string, unknown>} filters the screen's parsed filters
 * @param {Array<{key: string, label: string, text?: (value: unknown) => string}>} defs
 *   in display order; `text` words a value ("Active"), default String(value)
 * @param {(filters: Record<string, unknown>) => string} hrefFor the list's address for
 *   a set of filters
 * @returns {{chips: Array<{key: string, label: string, value: string, removeHref: string}>, clearHref: string}}
 */
export function filterChips(filters, defs, hrefFor) {
  const on = (v) => v !== undefined && v !== null && v !== '' && v !== false;
  const chips = defs
    .filter((d) => on(filters[d.key]))
    .map((d) => {
      const rest = { ...filters };
      delete rest[d.key];
      return { key: d.key, label: d.label, value: d.text ? d.text(filters[d.key]) : String(filters[d.key]), removeHref: hrefFor(rest) };
    });
  const cleared = Object.fromEntries(Object.keys(filters).filter((k) => !defs.some((d) => d.key === k)).map((k) => [k, filters[k]]));
  return { chips, clearHref: hrefFor(cleared) };
}
