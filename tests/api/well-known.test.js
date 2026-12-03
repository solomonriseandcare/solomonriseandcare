// GET /.well-known/assetlinks.json (§11.1, §17.8): the Digital Asset Links file that
// lets the Play wrapper open the field app without an address bar (twa/README.md).
//
// Why it matters: Android checks this file before it lets the installed field app open
// the site full-screen. It must list the app's package name and the SHA-256 of every
// key that signs the app (Play's app-signing key and the upload key), or the app
// falls back to a browser bar.
// Set-up: the two TWA_ environment values are set before createTestApp loads the
// config, as Beanstalk would set them. Cases that need another configuration build a
// tiny Express app around the router (and the HTTPS redirect) on their own.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import supertest from 'supertest';
import { createTestApp } from '../helpers/app.js';

// Two made-up SHA-256 fingerprints in Play Console's format (32 hex pairs).
const pairs = (start) => Array.from({ length: 32 }, (_, i) => ((start + i * 7) % 256).toString(16).padStart(2, '0'));
const APP_SIGNING = pairs(0x1a).join(':').toUpperCase();
const UPLOAD = pairs(0xc3).join(':').toUpperCase();
const PACKAGE = 'org.solomonriseandcare.field';

// Set before src/config.js loads, the way Beanstalk passes environment properties. The
// second one is lower case with a space after the comma, as someone might paste it.
process.env.TWA_PACKAGE_NAME = PACKAGE;
process.env.TWA_SHA256_FINGERPRINTS = `${APP_SIGNING}, ${UPLOAD.toLowerCase()}`;

const { request, db } = await createTestApp();
const { createWellKnownRouter, ASSET_LINKS_PATH } = await import('../../src/routes/wellKnown.js');
const { httpsRedirect } = await import('../../src/middleware/https.js');

const statement = (fingerprints) => [
  {
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: PACKAGE, sha256_cert_fingerprints: fingerprints },
  },
];

describe('GET /.well-known/assetlinks.json', () => {
  test('lists the package and both fingerprints, upper-cased, as JSON with a 5-minute public cache', async () => {
    const res = await request.get(ASSET_LINKS_PATH).expect(200).expect('Content-Type', /^application\/json/);
    assert.equal(res.headers['cache-control'], 'public, max-age=300');
    assert.deepEqual(res.body, statement([APP_SIGNING, UPLOAD]));
  });

  test('answers HEAD too', async () => {
    await request.head(ASSET_LINKS_PATH).expect(200).expect('Content-Type', /^application\/json/);
  });

  // The file is served before the session and database middleware, so a flood of
  // requests for it can never use up database connections. The test counts every
  // connection the pool hands out while it is requested.
  test('needs no session and does not touch the database, even with a session cookie', async () => {
    const original = db.client.acquireConnection;
    let calls = 0;
    db.client.acquireConnection = async function (...args) {
      calls += 1;
      return original.apply(this, args);
    };
    try {
      const res = await request.get(ASSET_LINKS_PATH).set('Cookie', 'srca.sid=s%3Aabc.def').expect(200);
      assert.equal(res.headers['set-cookie'], undefined);
    } finally {
      db.client.acquireConnection = original;
    }
    assert.equal(calls, 0);
  });

  test('with no fingerprints set (before the Play app exists) it lists none', async () => {
    const mini = express().use(createWellKnownRouter({ packageName: PACKAGE, sha256Fingerprints: [] }));
    const res = await supertest(mini).get(ASSET_LINKS_PATH).expect(200).expect('Content-Type', /^application\/json/);
    assert.deepEqual(res.body, statement([]));
  });

  test('behind the production HTTPS fallback: served over HTTPS without a redirect, plain HTTP gets a 301', async () => {
    const twa = { packageName: PACKAGE, sha256Fingerprints: [APP_SIGNING] };
    const mini = express()
      .use(httpsRedirect({ enabled: true, target: 'https://solomonriseandcare.org' }))
      .use(createWellKnownRouter(twa));
    const res = await supertest(mini).get(ASSET_LINKS_PATH).set('X-Forwarded-Proto', 'https').expect(200);
    assert.deepEqual(res.body, statement([APP_SIGNING]));
    await supertest(mini)
      .get(ASSET_LINKS_PATH)
      .set('X-Forwarded-Proto', 'http')
      .expect(301)
      .expect('Location', `https://solomonriseandcare.org${ASSET_LINKS_PATH}`);
  });
});
