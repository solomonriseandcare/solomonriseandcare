// Page banners: every inner page shows its own photo behind the heading, and the
// introduction under the heading starts empty (staff can add one in the editor).
//
// How it sets up: createTestApp() builds this file's own database (schema and seed) and
// the real app; each page is fetched as an anonymous visitor and parsed. The photos are
// static files under public/img/heroes, so the test also fetches each one to prove it
// is served.
// Why it matters: the banner photo is decoration (empty alt text, so screen readers skip
// it), its size is reserved in the markup so the page does not jump as it loads, and
// each page has its own picture.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';

const { request } = await createTestApp();

// Every inner page with a photo banner (Home has the map instead).
const PAGES = [
  '/about',
  '/about/impact',
  '/about/accountability',
  '/contact',
  '/get-involved',
  '/get-involved/donate',
  '/get-involved/universities',
  '/privacy',
  '/accessibility',
  '/our-work/education',
  '/our-work/basic-needs',
  '/our-work/job-creation',
];

test('every inner page has its own banner photo and no introduction by default', async () => {
  const photos = new Map();
  for (const path of PAGES) {
    const doc = parse((await request.get(path).expect(200)).text);
    const hero = doc.querySelector('main .page-hero');
    assert.ok(hero.classList.contains('page-hero--photo'), `${path}: banner has a photo`);
    const img = hero.querySelector('.page-hero__bg-img');
    assert.match(img.getAttribute('src'), /^\/img\/heroes\/[a-z-]+\.jpg\?v=[0-9a-f]{10}$/, `${path}: photo from public/img/heroes`);
    assert.equal(img.getAttribute('alt'), '', `${path}: the photo is decoration`);
    assert.ok(img.getAttribute('width') && img.getAttribute('height'), `${path}: size reserved`);
    assert.equal(hero.querySelector('.page-hero__intro'), null, `${path}: no introduction until staff write one`);
    photos.set(path, img.getAttribute('src'));
  }
  const srcs = [...photos.values()];
  assert.equal(new Set(srcs).size, srcs.length, 'each page has a different photo');
  for (const src of new Set(srcs)) await request.get(src).expect(200).expect('Content-Type', /image\/jpeg/);
});
