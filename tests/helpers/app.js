// A fresh app on this test file's own database.
//
//   import { createTestApp } from '../helpers/app.js';
//   const { app, request, agent, db } = await createTestApp();
//   const res = await request.get('/api/health');
//
// `request` is supertest bound to the app (no cookies kept); `agent()` returns a
// supertest agent that keeps cookies, for signed-in flows (see tests/helpers/auth.js).

import supertest from 'supertest';
import { useTestDb, registerTeardown } from './testDb.js';

let teardownRegistered = false;

/**
 * @param {{ files?: string[], env?: Record<string, string> }} [opts] files: passed to
 *   useTestDb (e.g. extra seed files); env: environment values for this file's app
 *   (set before src/config.js is first imported, so only the first call's env counts)
 * @returns {Promise<{ app: import('express').Express, request: import('supertest').SuperTest<any>,
 *   agent: () => import('supertest').Agent, db: import('knex').Knex, dbName: string }>}
 */
export async function createTestApp(opts) {
  const testDb = await useTestDb(opts);
  for (const [key, value] of Object.entries(opts?.env ?? {})) process.env[key] = value;
  // Imported only now, after useTestDb has set DB_NAME/NODE_ENV for config.js.
  const { createApp } = await import('../../src/app.js');
  const { db, closeDb } = await import('../../src/db.js');
  if (!teardownRegistered) {
    // The pool must close before the database is dropped, and so the process can exit.
    registerTeardown(closeDb);
    teardownRegistered = true;
  }
  const app = await createApp();
  return { app, request: supertest(app), agent: () => supertest.agent(app), db, dbName: testDb.name };
}

export default createTestApp;
