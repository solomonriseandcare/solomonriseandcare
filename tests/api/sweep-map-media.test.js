// The overnight sweep's map-media fixes (2026-12-02), one describe per finding, each
// test failing before its fix and passing after:
//   - pins.setProjectFeature: two saves that create a project's first pin at once
//     (Website → Projects on the website, a double Save, two tabs) both succeed with
//     one live pin, instead of the second answering 500 on a unique violation.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const pinsService = await import('../../src/services/pins.js');

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, user: { id, roles } };
}

const people = {};
before(async () => {
  people.admin = await session(['admin']);
});

/** A published, placed project with no pin, as pins.test.js makes them. */
async function makeProject() {
  const tag = randomBytes(3).toString('hex');
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const focus = await db('focus_areas').where({ key: 'water' }).first('id');
  const province = await db('provinces').where({ name: 'Malaita' }).first('id');
  const [p] = await db('projects')
    .insert({
      slug: `sweep-map-${tag}`,
      name: `Sweep map project ${tag}`,
      project_type_id: type.id,
      focus_area_id: focus.id,
      province_id: province.id,
      area_label: 'Test area, Malaita',
      public_lat: -8.77,
      public_lon: 160.7,
      status: 'active',
      start_date: '2026-01-05',
      is_published: true,
    })
    .returning(['id', 'slug']);
  return p;
}

/** A promise gate: each caller waits until `n` callers have arrived. */
function barrier(n) {
  let arrived = 0;
  let open;
  const gate = new Promise((resolve) => (open = resolve));
  return async () => {
    arrived += 1;
    if (arrived === n) open();
    await gate;
  };
}

describe('setProjectFeature: two saves creating the first pin at once', () => {
  test('both succeed and the project has exactly one live pin', async () => {
    const project = await makeProject();
    const wait = barrier(2);
    // Both transactions are open (each holds its own connection) before either looks
    // for the pin, so neither can see the other's insert: the window two quick saves hit.
    const save = (cardText) =>
      db.transaction(async (trx) => {
        await trx.raw('select 1');
        await wait();
        return pinsService.setProjectFeature(trx, project.id, { featured: true, cardText }, { user: people.admin.user });
      });
    const results = await Promise.allSettled([save('A water tank at the school.'), save('A water tank at the school, again.')]);
    for (const r of results) assert.equal(r.status, 'fulfilled', r.reason && `${r.reason.code}: ${r.reason.message}`);
    const live = await db('map_pins').where({ project_id: project.id }).whereNull('deleted_at').select('id', 'status');
    assert.equal(live.length, 1);
    assert.equal(live[0].status, 'published');
    assert.equal(results[0].value.pinId, results[1].value.pinId, 'the second save updated the first one’s pin');
  });
});
