// Our impact's project list, every page of it (DECISIONS §154).
//
// The list shows 12 cards a page, so a test that looks for a project's card on Our
// impact (or makes sure one is absent) must look on every page of the list, or a card
// that moved to page 2 would make a "present" check fail and an "absent" check pass
// for the wrong reason. These follow the pager's Next link from page 1, as a visitor
// does, until there is none.
//
//   import { impactPages, impactCards } from '../helpers/impact.js';
//   const pages = await impactPages(request);                 // parsed pages, page 1 first
//   const card = (await impactCards(request)).find((c) => …);  // every card, in order
//   const pages = await impactPages(request, { tag: 'education', cookie });

import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';

/**
 * Every page of Our impact's list for one filter, parsed (comments dropped), page 1
 * first. Each page must answer 200.
 * @param {import('supertest').SuperTest<any>} request
 * @param {{tag?: string, cookie?: string, max?: number}} [opts] max: a guard on the pages
 * @returns {Promise<Array<import('node-html-parser').HTMLElement & {path: string, raw: string}>>}
 *   each parsed page, with the address it was read from and its HTML text
 */
export async function impactPages(request, { tag, cookie, max = 50 } = {}) {
  const pages = [];
  let path = tag ? `/about/impact?tag=${encodeURIComponent(tag)}` : '/about/impact';
  while (path) {
    assert.ok(pages.length < max, `Our impact has more than ${max} pages, or its Next link loops`);
    const req = request.get(path);
    if (cookie) req.set('Cookie', cookie);
    const res = await req.expect(200);
    const doc = parse(res.text, { comment: false });
    pages.push(Object.assign(doc, { path, raw: res.text }));
    const next = doc.querySelector('nav.impact-pager a[rel="next"]')?.getAttribute('href');
    path = next ? next.replace(/#.*$/, '') : null;
  }
  return pages;
}

/**
 * Every project card on Our impact's list for one filter, in the list's order, across
 * all its pages.
 * @param {import('supertest').SuperTest<any>} request
 * @param {{tag?: string, cookie?: string}} [opts]
 */
export async function impactCards(request, opts) {
  return (await impactPages(request, opts)).flatMap((doc) => doc.querySelectorAll('[data-impact-card]'));
}
