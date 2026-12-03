// Our impact's project list in pages of 12 (Julian, 2026-12-03: "max 12 projects per
// page ... a next page and ... the page numbers near the bottom"; DECISIONS §154).
//
// What is pinned here, all through the real route (GET /about/impact):
//   * at most 12 cards a page, in the list's own order (featured first, then name);
//     ?page=N is 1-based and page 1's links carry no page parameter;
//   * a page past the end shows the last page, a malformed page shows page 1 (as a
//     malformed ?tag= shows "All"), never an empty grid;
//   * the filter and the pages combine (?tag=<slug>&page=N), and a chip always starts
//     its tag at page 1;
//   * the pager: a nav named by a CMS block, Previous, the numbers (the current one
//     aria-current="page" and not a link), Next; no Previous on page 1, no Next on the
//     last page; first, last and current ±1 with an ellipsis for the rest; no pager at
//     all when everything fits on one page;
//   * each number's name is a CMS word and then the number shown ("Page 2"), so it
//     holds the number whatever an editor makes of the word;
//   * the count line says where the visitor is in the list, never how many projects it
//     holds (Julian, 2026-12-03; DECISIONS §155): "Page 2 of 6" when the filter's
//     projects take several pages, with or without a tag, and no count line at all when
//     they fit on one; no total of projects anywhere on Our impact, and an editor's own
//     wording keeps both numbers; the tab title is the same on every page; a page view
//     is counted once per path, whatever the query.
//
// Set-up: this file's own database (schema and seed, no demo data, so no other project
// is published) with 61 projects made through the projects service, named "Paging 01"
// to "Paging 61" so the list's order is their number: 6 pages of 12, 12, 12, 12, 12, 1.
// Two tags made through the tags service: "Paging even" on the 30 even ones (3 pages)
// and "Paging dozen" on 1 to 12 (exactly one full page). The rest keep their area of
// work's tag, as a new project does.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { createUser } from '../helpers/auth.js';
import { impactPages, projectTotals } from '../helpers/impact.js';

const { request, db } = await createTestApp();
const { createProject } = await import('../../src/services/projects.js');
const tagsService = await import('../../src/services/projectTags.js');
const pv = await import('../../src/services/pageViews.js');
const cms = await import('../../src/services/cms.js');
const versions = await import('../../src/services/versions.js');
const { pagerItems, IMPACT_PAGE_SIZE } = await import('../../src/routes/public.js');

const TOTAL = 61;
const label = (n) => `Paging ${String(n).padStart(2, '0')}`;
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => label(from + i));
const evens = (from, to) => range(from, to).filter((_, i) => (from + i) % 2 === 0);

const html = (res) => parse(res.text, { comment: false });
const get = async (path) => html(await request.get(path).expect(200));
const squash = (s) => s.replace(/\s+/g, ' ').trim();

/** The project names on the page, in the order shown. */
const names = (doc) => doc.querySelectorAll('.impact-card .content-card__title a').map((a) => squash(a.text));

/** The count line's words ('' when the page has none). */
const countLine = (doc) => squash(doc.querySelector('.impact-projects__count')?.text ?? '');

/** The CMS key behind the count line's words. */
const countKey = (doc) => doc.querySelector('.impact-projects__count [data-cms-key]')?.getAttribute('data-cms-key');

/**
 * The pager as plain data, or null when the page has none: its name, the Previous and
 * Next links, and each item as "3" (a link), "[3]" (the current page) or "…".
 */
function pagerOf(doc) {
  const nav = doc.querySelector('nav.impact-pager');
  if (!nav) return null;
  const items = nav.querySelectorAll('.impact-pager__pages > li').map((li) => {
    if (li.getAttribute('aria-hidden') === 'true') return '…';
    const current = li.querySelector('[aria-current="page"]');
    const shown = squash(li.querySelector('[data-cms-data]').text);
    if (current) {
      assert.notEqual(current.tagName, 'A', 'the current page is not a link');
      return `[${shown}]`;
    }
    return shown;
  });
  const links = Object.fromEntries(nav.querySelectorAll('.impact-pager__pages a').map((a) => [squash(a.querySelector('[data-cms-data]').text), a.getAttribute('href')]));
  return {
    label: nav.getAttribute('aria-label'),
    prev: nav.querySelector('a[rel="prev"]')?.getAttribute('href') ?? null,
    next: nav.querySelector('a[rel="next"]')?.getAttribute('href') ?? null,
    items,
    links,
    nav,
  };
}

const tags = {};
let user;

before(async () => {
  const admin = await createUser({ roles: ['admin'] });
  user = { id: admin.id, roles: ['admin'] };
  tags.even = await tagsService.createTag({ name: 'Paging even' }, { user });
  tags.dozen = await tagsService.createTag({ name: 'Paging dozen' }, { user });
  const type = await db('project_types').where({ name: 'School / education' }).first('id');
  const province = await db('provinces').orderBy('id').first('id');
  for (let n = 1; n <= TOTAL; n += 1) {
    const tagIds = [...(n % 2 === 0 ? [tags.even.id] : []), ...(n <= 12 ? [tags.dozen.id] : [])];
    await createProject(
      {
        name: label(n),
        projectTypeId: type.id,
        provinceId: province.id,
        areaLabel: 'Honiara',
        status: 'active',
        startDate: '2026-11-02',
        isPublished: true,
        // Untagged: the project keeps its area of work's tag, as a new one does.
        ...(tagIds.length ? { tagIds, tagsSent: '1' } : {}),
      },
      { user },
    );
  }
});

describe('pages of 12', () => {
  test('the page size is 12', () => {
    assert.equal(IMPACT_PAGE_SIZE, 12);
  });

  test('page 1 shows the first 12 projects in the list’s order, with Next and no Previous', async () => {
    const doc = await get('/about/impact');
    assert.deepEqual(names(doc), range(1, 12));
    assert.equal(countLine(doc), 'Page 1 of 6');
    assert.equal(countKey(doc), 'impact.projects.position');
    const p = pagerOf(doc);
    assert.ok(p, 'a pager when the projects take several pages');
    assert.equal(p.label, 'Project pages');
    assert.equal(p.prev, null, 'no Previous on page 1');
    assert.equal(p.next, '/about/impact?page=2#our-work');
    assert.deepEqual(p.items, ['[1]', '2', '…', '6']);
    assert.equal(p.links['2'], '/about/impact?page=2#our-work');
    assert.equal(p.links['6'], '/about/impact?page=6#our-work');
  });

  test('page 2 shows projects 13 to 24; its Previous goes to page 1 without a page parameter', async () => {
    const doc = await get('/about/impact?page=2');
    assert.deepEqual(names(doc), range(13, 24));
    assert.equal(countLine(doc), 'Page 2 of 6');
    const p = pagerOf(doc);
    assert.equal(p.prev, '/about/impact#our-work');
    assert.equal(p.next, '/about/impact?page=3#our-work');
    assert.deepEqual(p.items, ['1', '[2]', '3', '…', '6']);
    assert.equal(p.links['1'], '/about/impact#our-work', 'page 1 has no page parameter');
  });

  test('a middle page shows first, last and the current page with its neighbours', async () => {
    const doc = await get('/about/impact?page=4');
    assert.deepEqual(names(doc), range(37, 48));
    // First, last and 4 ± 1 are 1, 3, 4, 5, 6: only page 2 is left out, and an ellipsis
    // standing for one page takes as much room as its number, so the number is shown.
    assert.deepEqual(pagerOf(doc).items, ['1', '2', '3', '[4]', '5', '6']);
  });

  test('the last page shows what is left, with Previous and no Next', async () => {
    const doc = await get('/about/impact?page=6');
    assert.deepEqual(names(doc), range(61, 61));
    // A last page of one project reads like any other page.
    assert.equal(countLine(doc), 'Page 6 of 6');
    assert.equal(countKey(doc), 'impact.projects.position');
    const p = pagerOf(doc);
    assert.equal(p.next, null, 'no Next on the last page');
    assert.equal(p.prev, '/about/impact?page=5#our-work');
    assert.deepEqual(p.items, ['1', '…', '5', '[6]']);
  });

  test('walking Next from page 1 visits every project once, in order', async () => {
    const seen = [];
    let href = '/about/impact#our-work';
    for (let guard = 0; href && guard < 10; guard += 1) {
      const doc = await get(href.replace(/#.*$/, ''));
      seen.push(...names(doc));
      href = pagerOf(doc).next;
    }
    assert.deepEqual(seen, range(1, TOTAL));
  });

  test('a page past the end shows the last page, never an empty grid', async () => {
    for (const n of ['7', '99', '123456789']) {
      const doc = await get(`/about/impact?page=${n}`);
      assert.deepEqual(names(doc), range(61, 61), `?page=${n}`);
      assert.deepEqual(pagerOf(doc).items, ['1', '…', '5', '[6]'], `?page=${n}`);
      assert.equal(countLine(doc), 'Page 6 of 6', `?page=${n}: the page shown, not the one asked for`);
    }
  });

  test('a malformed page shows page 1', async () => {
    for (const q of ['page=0', 'page=-1', 'page=abc', 'page=2.5', 'page=02', 'page=1e1', 'page=%202', 'page=', 'page=1234567890', 'page=2&page=3', 'page[]=2']) {
      const doc = await get(`/about/impact?${q}`);
      assert.deepEqual(names(doc), range(1, 12), `?${q}`);
      assert.deepEqual(pagerOf(doc).items.slice(0, 1), ['[1]'], `?${q}`);
      assert.equal(countLine(doc), 'Page 1 of 6', `?${q}`);
    }
  });

  test('the tab title and the description are the same on every page', async () => {
    const first = await get('/about/impact');
    const second = await get('/about/impact?page=2');
    assert.equal(squash(second.querySelector('title').text), squash(first.querySelector('title').text));
    assert.equal(second.querySelector('meta[name="description"]').getAttribute('content'), first.querySelector('meta[name="description"]').getAttribute('content'));
  });
});

describe('the filter and the pages together', () => {
  test('a tag pages through its own projects, and its pager links keep the tag', async () => {
    const one = await get(`/about/impact?tag=${tags.even.slug}`);
    assert.deepEqual(names(one), evens(1, 24));
    // The tag's own pages: 30 projects are 3 pages, and the line says so, not "30".
    assert.equal(countLine(one), 'Page 1 of 3');
    assert.equal(countKey(one), 'impact.projects.position');
    const p = pagerOf(one);
    assert.equal(p.next, `/about/impact?tag=${tags.even.slug}&page=2#our-work`);
    assert.deepEqual(p.items, ['[1]', '2', '3']);

    const three = await get(`/about/impact?tag=${tags.even.slug}&page=3`);
    assert.deepEqual(names(three), evens(50, 60));
    assert.equal(countLine(three), 'Page 3 of 3');
    const q = pagerOf(three);
    assert.equal(q.prev, `/about/impact?tag=${tags.even.slug}&page=2#our-work`);
    assert.equal(q.links['1'], `/about/impact?tag=${tags.even.slug}#our-work`);
    assert.equal(q.next, null);
    for (const card of three.querySelectorAll('[data-impact-card]')) assert.ok(card.getAttribute('data-tags').split(' ').includes(tags.even.slug));
  });

  test('a page past the end of a tag shows that tag’s last page', async () => {
    const doc = await get(`/about/impact?tag=${tags.even.slug}&page=9`);
    assert.deepEqual(names(doc), evens(50, 60));
    assert.equal(countLine(doc), 'Page 3 of 3');
  });

  test('every chip starts its tag at page 1, and the chosen chip stays marked', async () => {
    const doc = await get(`/about/impact?tag=${tags.even.slug}&page=2`);
    const chips = doc.querySelectorAll('.impact-chip');
    assert.ok(chips.length >= 3, 'All, the two paging tags and the area of work’s tag');
    for (const chip of chips) assert.doesNotMatch(chip.getAttribute('href'), /page=/, chip.getAttribute('href'));
    assert.equal(doc.querySelector('.impact-chip[aria-current="true"]').getAttribute('data-tag'), tags.even.slug);
    assert.equal(doc.querySelector('.impact-chip[data-tag=""]').getAttribute('href'), '/about/impact#our-work');
  });

  test('an unknown tag is "All", and its page still applies', async () => {
    const doc = await get('/about/impact?tag=no-such-tag&page=2');
    assert.deepEqual(names(doc), range(13, 24));
    assert.equal(countLine(doc), 'Page 2 of 6');
    assert.equal(pagerOf(doc).links['1'], '/about/impact#our-work');
  });
});

describe('no pager when everything fits', () => {
  test('exactly 12 projects: one page, no count line and no pager', async () => {
    for (const path of [`/about/impact?tag=${tags.dozen.slug}`, `/about/impact?tag=${tags.dozen.slug}&page=2`, `/about/impact?tag=${tags.dozen.slug}&page=x`]) {
      const doc = await get(path);
      assert.deepEqual(names(doc), range(1, 12), path);
      // "Page 1 of 1" would say nothing, and a number of projects is what the line must
      // never state: the element is left out (Julian, 2026-12-03; DECISIONS §155).
      assert.equal(doc.querySelector('.impact-projects__count'), null, `${path}: no count line`);
      assert.equal(pagerOf(doc), null, `${path}: no pager`);
      assert.deepEqual(projectTotals(doc), [], `${path}: no number of projects`);
    }
  });
});

// Julian, 2026-12-03 (DECISIONS §155): "Showing 1 to 12 of 24 projects" read as SRCA's
// number of projects while 16 of the 24 were example projects. The line now says only
// where the visitor is in the list.
describe('the count line says the page, never a number of projects', () => {
  test('no page of Our impact, with or without a tag, states a number of projects', async () => {
    for (const tag of [undefined, tags.even.slug, tags.dozen.slug]) {
      const pages = await impactPages(request, { tag });
      for (const [i, doc] of pages.entries()) {
        assert.deepEqual(projectTotals(doc), [], `${doc.path}: no number of projects`);
        if (pages.length > 1) assert.equal(countLine(doc), `Page ${i + 1} of ${pages.length}`, doc.path);
        else assert.equal(doc.querySelector('.impact-projects__count'), null, `${doc.path}: one page, no count line`);
      }
      assert.equal(pages.length, tag === tags.dozen.slug ? 1 : tag ? 3 : 6, `${tag ?? 'All'}: the pages walked`);
    }
  });

  test('the count line is plain text: no live region, and only its CMS words', async () => {
    const doc = await get('/about/impact?page=3');
    const line = doc.querySelector('.impact-projects__count');
    assert.equal(line.tagName, 'P');
    for (const el of [line, ...line.querySelectorAll('*')]) {
      for (const attr of ['role', 'aria-live', 'aria-atomic']) assert.equal(el.getAttribute(attr), undefined, `${attr} on the count line`);
    }
    assert.equal(line.querySelectorAll('[data-cms-key]').length, 1);
    assert.equal(countKey(doc), 'impact.projects.position');
    assert.equal(countLine(doc), 'Page 3 of 6');
  });

  test('the old count words are retired: their keys are no longer declared, and no page prints them', async () => {
    for (const key of ['impact.projects.count', 'impact.projects.range', 'impact.projects.range_one']) {
      assert.equal(cms.isDeclared(key), false, `${key} is still declared`);
    }
    for (const path of ['/about/impact', '/about/impact?page=6', `/about/impact?tag=${tags.dozen.slug}`]) {
      const doc = await get(path);
      assert.equal(doc.querySelectorAll('[data-cms-key^="impact.projects.count"], [data-cms-key^="impact.projects.range"]').length, 0, path);
    }
  });

  test('an editor’s own words for the line keep both numbers, and can’t bring a total back', async () => {
    await cms.syncRegistry();
    const block = await db('content_blocks').where({ key: 'impact.projects.position' }).first('id');
    assert.ok(block, 'the line is a CMS block');
    const publish = async (textValue) => {
      await versions.saveDraft('content_block', block.id, { textValue }, { user });
      await versions.publish('content_block', block.id, { user });
      cms.clearCache();
    };
    try {
      await publish('You are on page {page} of {pages}');
      assert.equal(countLine(await get('/about/impact?page=2')), 'You are on page 2 of 6');
      assert.equal(countLine(await get(`/about/impact?tag=${tags.even.slug}&page=3`)), 'You are on page 3 of 3');
      // Either order.
      await publish('{pages} pages: this is page {page}');
      assert.equal(countLine(await get('/about/impact?page=4')), '6 pages: this is page 4');
      // {count} is not filled on this line, so typing it shows the placeholder (a
      // mistake the editor can see) and never the number of projects.
      await publish('Page {page} of {pages} ({count})');
      const doc = await get('/about/impact?page=2');
      assert.equal(countLine(doc), 'Page 2 of 6 ({count})');
      assert.doesNotMatch(countLine(doc), new RegExp(`\\b${TOTAL}\\b`));
      // One page still has no line, whatever the words.
      assert.equal((await get(`/about/impact?tag=${tags.dozen.slug}`)).querySelector('.impact-projects__count'), null);
    } finally {
      await publish(cms.declarationFor('impact.projects.position').default);
    }
    assert.equal(countLine(await get('/about/impact?page=2')), 'Page 2 of 6', 'put back');
  });

  test('the Website editor warns when the words drop either number', async () => {
    const website = await import('../../src/services/approvals-website.js');
    await cms.syncRegistry();
    try {
      for (const [words, missing] of [
        ['Page {page}', 'number of pages'],
        ['Out of {pages} pages', 'this page’s number'],
      ]) {
        await website.saveBlock('impact.projects.position', { textValue: words }, { user });
        const summary = await website.publishSummary({ keys: ['impact.projects.position'] }, { user });
        const warned = summary.warnings.filter((w) => w.code === 'missing_token').map((w) => w.message);
        assert.equal(warned.length, 1, `${words}: ${warned}`);
        assert.match(warned[0], new RegExp(missing), words);
      }
      await website.saveBlock('impact.projects.position', { textValue: 'Page {page} of {pages} here' }, { user });
      const ok = await website.publishSummary({ keys: ['impact.projects.position'] }, { user });
      assert.deepEqual(ok.warnings.filter((w) => w.code === 'missing_token'), [], 'both kept: no warning');
    } finally {
      await website.discardBlock('impact.projects.position');
    }
  });

  // The line fills {page} and {pages} and nothing else, so a {count} typed into it (the
  // retired words had one) would reach visitors as "{count}": Publish says so first.
  test('the Website editor warns about a placeholder the line doesn’t fill, such as {count}', async () => {
    const website = await import('../../src/services/approvals-website.js');
    await cms.syncRegistry();
    const unfilled = async (key, textValue) => {
      await website.saveBlock(key, { textValue }, { user });
      const summary = await website.publishSummary({ keys: [key] }, { user });
      return summary.warnings.filter((w) => w.code === 'unfilled_token').map((w) => w.message);
    };
    const line = 'impact.projects.position';
    try {
      const warned = await unfilled(line, 'Page {page} of {pages} ({count} projects)');
      assert.equal(warned.length, 1, String(warned));
      assert.match(warned[0], /^\{count\} is not something this text can fill in, so visitors would see it exactly as typed\./);
      // Each one it can't fill, once; never {page} or {pages}.
      const two = await unfilled(line, '{count} of {total}: page {page} of {pages}, {count}');
      assert.deepEqual(two.map((m) => m.match(/^\{[a-z_]+\}/)[0]), ['{count}', '{total}']);
      assert.deepEqual(await unfilled(line, 'Page {page} of {pages}'), [], 'the two it fills: no warning');
      assert.deepEqual(await unfilled(line, '{pages} pages, this is {page}'), [], 'either order');
    } finally {
      await website.discardBlock(line);
    }
    // A text that doesn't list what its page fills is never warned: Home's line under
    // the headline takes {how_many}, which its default doesn't use.
    try {
      assert.deepEqual(await unfilled('home.hero.lede', 'Scroll through {how_many} projects.'), []);
    } finally {
      await website.discardBlock('home.hero.lede');
    }
  });
});

describe('the pager’s markup', () => {
  test('a nav with Previous, the numbers and Next; each number reads "Page N" and lands on #our-work', async () => {
    // Page 2 of 6 has all of it: Previous, a link either side, an ellipsis and Next.
    const doc = await get('/about/impact?page=2');
    const p = pagerOf(doc);
    // The nav is named by its CMS block, and every word in it is a CMS block.
    assert.equal(p.nav.getAttribute('aria-label'), 'Project pages');
    assert.equal(p.nav.querySelector('a[rel="prev"]').getAttribute('data-cms-key'), 'impact.projects.previous');
    assert.equal(p.nav.querySelector('a[rel="next"]').getAttribute('data-cms-key'), 'impact.projects.next');
    assert.equal(squash(p.nav.querySelector('a[rel="prev"]').text), 'Previous');
    assert.equal(squash(p.nav.querySelector('a[rel="next"]').text), 'Next');
    for (const a of p.nav.querySelectorAll('.impact-pager__pages a')) {
      const n = squash(a.querySelector('[data-cms-data]').text);
      // The word "Page" (a CMS block, hidden from sight), a space, then the number
      // shown, which screen readers hear too: the name is "Page N", and with CSS off,
      // in a reader view or when copied the text reads "Page N", not "Page NN".
      const word = a.querySelector('.sr-only');
      assert.equal(word.getAttribute('data-cms-key'), 'impact.projects.page');
      assert.equal(squash(word.text), 'Page');
      assert.equal(squash(a.text), `Page ${n}`, 'its text: the word, a space, the number shown');
      assert.equal(a.querySelectorAll('[aria-hidden]').length, 0, 'nothing in it is hidden from screen readers');
      assert.match(a.getAttribute('href'), /#our-work$/);
    }
    // The current page: aria-current="page", not a link, read like the others.
    const current = p.nav.querySelectorAll('[aria-current]');
    assert.equal(current.length, 1);
    assert.equal(current[0].getAttribute('aria-current'), 'page');
    assert.equal(current[0].tagName, 'SPAN');
    assert.equal(squash(current[0].text), 'Page 2');
    assert.equal(current[0].querySelectorAll('[aria-hidden]').length, 0);
    // The ellipsis is drawn by CSS and hidden from screen readers: no words, no link.
    const gaps = p.nav.querySelectorAll('.impact-pager__gap');
    assert.ok(gaps.length >= 1);
    for (const gap of gaps) {
      assert.equal(gap.getAttribute('aria-hidden'), 'true');
      assert.equal(squash(gap.text), '');
    }
    // Every link answers and shows the page it names.
    for (const [n, href] of Object.entries(p.links)) {
      const target = await get(href.replace(/#.*$/, ''));
      assert.ok(pagerOf(target).items.includes(`[${n}]`), `${href} is page ${n}`);
    }
  });

  test('whatever words an editor publishes for "Page", each number is still named by its number', async () => {
    // The number is never part of the CMS text, so no placeholder can be dropped from
    // it: whatever the word, the numbers keep distinct names that hold what is seen
    // (WCAG 2.5.3, 2.4.4).
    await cms.syncRegistry();
    const block = await db('content_blocks').where({ key: 'impact.projects.page' }).first('id');
    const publish = async (textValue) => {
      await versions.saveDraft('content_block', block.id, { textValue }, { user });
      await versions.publish('content_block', block.id, { user });
      cms.clearCache();
    };
    try {
      for (const word of ['Go to page', 'Pg.']) {
        await publish(word);
        const p = pagerOf(await get('/about/impact?page=2'));
        const read = p.nav.querySelectorAll('.impact-pager__pages a, [aria-current="page"]').map((el) => squash(el.text));
        assert.deepEqual(read, [`${word} 1`, `${word} 2`, `${word} 3`, `${word} 6`], word);
        assert.equal(p.nav.querySelectorAll('.impact-pager__pages [aria-hidden]').length, p.nav.querySelectorAll('.impact-pager__gap').length, `${word}: only the ellipsis is hidden`);
      }
    } finally {
      await publish('Page');
    }
  });

  test('the Website editor names every placeholder in the list’s words, not "{pages}"', async () => {
    const { REGISTRY } = await import('../../src/content/registry.js');
    const words = REGISTRY.filter((d) => d.key.startsWith('impact.projects.') && typeof d.default === 'string');
    const tokens = new Set(words.flatMap((d) => [...d.default.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1])));
    // The page and the number of pages, and no number of projects ({count}).
    assert.deepEqual([...tokens].sort(), ['page', 'pages']);
    assert.equal(cms.declarationFor('impact.projects.position').default, 'Page {page} of {pages}');
    for (const t of tokens) assert.ok(cms.TOKENS[t], `{${t}} has a friendly name in TOKENS (src/services/cms.js)`);
  });

  test('the line declares the placeholders its page fills, and the registry checks such a list', async () => {
    const { blockSchema } = await import('../../src/content/registry.js');
    assert.deepEqual(cms.declarationFor('impact.projects.position').fills, ['page', 'pages']);
    const base = { key: 'test.section.thing', page: 'Test', section: 'Test', label: 'Test', type: 'text', maxLength: 60 };
    const ok = (b) => blockSchema.safeParse({ ...base, ...b }).success;
    assert.equal(ok({ default: 'Page {page} of {pages}', fills: ['page', 'pages'] }), true);
    assert.equal(ok({ default: 'Page {page}', fills: ['page', 'pages'] }), true, 'it may fill more than the default shows');
    assert.equal(ok({ default: 'Page {page} of {pages}', fills: ['page'] }), false, 'the default would show {pages} as typed');
    assert.equal(ok({ default: 'Page', fills: ['Page'] }), false, 'a placeholder name is lower case');
    assert.equal(ok({ type: 'image', default: { src: null }, maxLength: undefined, fills: [] }), false, 'a picture has no placeholders');
    assert.equal(blockSchema.parse({ ...base, default: 'Hello' }).fills, null, 'left out: the page may fill anything');
  });

  test('the pager comes after the cards, inside the projects section', async () => {
    const doc = await get('/about/impact');
    const section = doc.querySelector('#our-work');
    const children = section.querySelector('.wrap').childNodes.filter((n) => n.nodeType === 1);
    const grid = children.findIndex((n) => n.classList.contains('impact-projects'));
    const nav = children.findIndex((n) => n.classList.contains('impact-pager'));
    assert.ok(grid >= 0 && nav > grid, 'the pager follows the grid');
  });

  test('pagerItems: first, last, current ±1, and an ellipsis only where it hides two or more pages', () => {
    const show = (current, count) => pagerItems(current, count).map((n) => (n === null ? '…' : n === current ? `[${n}]` : String(n))).join(' ');
    assert.equal(show(1, 1), '[1]');
    assert.equal(show(1, 2), '[1] 2');
    assert.equal(show(2, 3), '1 [2] 3');
    assert.equal(show(1, 5), '[1] 2 … 5');
    assert.equal(show(3, 5), '1 2 [3] 4 5');
    assert.equal(show(5, 9), '1 … 4 [5] 6 … 9');
    assert.equal(show(4, 9), '1 2 3 [4] 5 … 9');
    assert.equal(show(9, 9), '1 … 8 [9]');
    assert.equal(show(50, 100), '1 … 49 [50] 51 … 100');
  });
});

describe('page views', () => {
  test('every page of the list counts as /about/impact, once per view', async () => {
    pv.pageViewsForTests({ reset: true });
    await db('page_view_counts').del();
    const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
    await request.get('/about/impact?page=2').set('User-Agent', UA).expect(200);
    await request.get(`/about/impact?tag=${tags.even.slug}&page=3`).set('User-Agent', UA).expect(200);
    await pv.flushPageViews();
    const rows = await db('page_view_counts').select('path', 'views');
    assert.deepEqual(rows.map((r) => ({ path: r.path, views: Number(r.views) })), [{ path: '/about/impact', views: 2 }]);
  });
});
