// axe-core as every scan in this suite runs it: the public-page crawl in
// a11y-public.spec.js, foundation.spec.js, and specs that reach page states the crawl
// can't (pages behind a private link, forms sent back with errors, pages that only
// exist after an earlier step).
//
// The rules are axe's WCAG 2.0, 2.1 and 2.2 A/AA sets (§2.8 targets 2.2 AA), one list
// for every spec, so a page passes or fails the same way wherever it is scanned. Only
// serious and critical violations are returned: §16 and §22 allow none, and fail on
// nothing less.

import AxeBuilder from '@axe-core/playwright';

export const WCAG_TAGS = Object.freeze(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']);

/**
 * Serious and critical violations on the page as it is now, one line per element, so
 * `expect(...).toEqual([])` names the rule and the element that failed.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>}
 */
export async function seriousViolations(page) {
  const result = await new AxeBuilder({ page }).withTags([...WCAG_TAGS]).analyze();
  return result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .flatMap((v) => v.nodes.map((n) => `${v.id} (${v.impact}): ${n.target.join(' ')}${n.failureSummary ? ` | ${n.failureSummary.split('\n').slice(1, 2).join('').trim()}` : ''}`));
}
