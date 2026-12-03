// Regression tests for the overnight sweep of the public site's server code
// (src/routes/public.js), on the demo seed so the pages carry real-looking projects,
// pins, tags and approved entries:
//   - "Featured" (the star on a card, the order of the cards, the projects Donate offers)
//     follows the tour's own gate (listPublicPins): a project whose public location was
//     cleared leaves the map, so it must lose the star and the Donate choice too
//     (DECISIONS "The star means featured on the map").
//   - Our impact's tag chips come in the tags' own list order (Admin → Tags, "Position in
//     lists": sort_order, then name), whichever project's card happens to come first.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
// Imported after the test app has pointed the config at the test database.
const { setPublicApiCacheMs } = await import('../../src/routes/api/public.js');
const { listPublicPins } = await import('../../src/services/pins.js');

// The pins API caches only in production; keep it off so each GET reads the database.
setPublicApiCacheMs(0);

const html = (res) => parse(res.text, { comment: false });
const get = async (path) => html(await request.get(path).expect(200));

test('Our impact: the tag chips follow the tags’ list order (sort_order, then name), not the first card’s tags', async () => {
  const doc = await get('/about/impact');
  const shown = doc.querySelectorAll('.impact-chip').map((a) => a.getAttribute('data-tag')).filter(Boolean);
  assert.ok(shown.length >= 2, `needs at least two chips to compare, got ${JSON.stringify(shown)}`);
  const listOrder = (await db('project_tags').whereNull('retired_at').orderBy([{ column: 'sort_order' }, { column: 'name' }]).pluck('slug')).filter((s) => shown.includes(s));
  assert.deepEqual(shown, listOrder);

  // Moving a tag to the top of the list (Admin → Tags, "Position in lists") moves its chip.
  const last = listOrder.at(-1);
  const min = await db('project_tags').min('sort_order as m').first();
  await db('project_tags').where({ slug: last }).update({ sort_order: Number(min.m) - 1 });
  const moved = (await get('/about/impact')).querySelectorAll('.impact-chip').map((a) => a.getAttribute('data-tag')).filter(Boolean);
  assert.deepEqual(moved, [last, ...listOrder.slice(0, -1)]);
});

test('A featured project whose public location is cleared leaves the map, the star and Donate together', async () => {
  // A project on the tour today: a published pin, approved entries and a public point.
  const pins = await listPublicPins();
  assert.ok(pins.length > 0, 'the demo seed has pins on the tour');
  const slug = pins[0].project.slug;
  const project = await db('projects as p').join('focus_areas as fa', 'fa.id', 'p.focus_area_id').join('pillars as pl', 'pl.id', 'fa.pillar_id').where('p.slug', slug).first('p.id', 'pl.page_slug');

  const featuredOnOurWork = async () => {
    const doc = await get(`/our-work/${project.page_slug}`);
    const card = doc.querySelectorAll('article.project-card').find((a) => a.querySelector(`a[href="/projects/${slug}"]`));
    assert.ok(card, `the project's card is on /our-work/${project.page_slug}`);
    return Boolean(card.querySelector('.project-card__featured'));
  };
  const onDonate = async () => Boolean((await get('/get-involved/donate')).querySelector(`input[name="project"][value="${slug}"]`));
  const onMap = async () => {
    const res = await request.get('/api/public/map-pins').expect(200);
    return JSON.parse(res.text).features.some((f) => f.id === pins[0].id);
  };

  // Before: all three agree that the project is featured.
  assert.equal(await onMap(), true);
  assert.equal(await featuredOnOurWork(), true);
  assert.equal(await onDonate(), true);

  // Data → Tables lets an admin empty the public point of a project with no exact spot
  // (updateProject writes null); the exact spot is cleared too, so the trigger can't
  // put a point back.
  await db('projects').where({ id: project.id }).update({ exact_lat: null, exact_lon: null, public_lat: null, public_lon: null });

  // After: off the tour, so no star on its card and no Donate choice either.
  assert.equal(await onMap(), false);
  assert.equal(await featuredOnOurWork(), false);
  assert.equal(await onDonate(), false);
});
