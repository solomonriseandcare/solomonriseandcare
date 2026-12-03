#!/usr/bin/env node
// Local database reset (§3, §18): drops DB_NAME and rebuilds it from db/roles.sql,
// db/schema.sql and db/seed.sql. With --seed-demo (npm run seed:demo) it instead adds
// db/seed-demo.sql to the existing DB_NAME.
//
// DB_NAME comes from the environment so each engineer can keep a private database:
//   DB_NAME=srca_yourname npm run db:reset && DB_NAME=srca_yourname npm run seed:demo
//
// Production is never reset by this script: there the same files are run once from
// AWS CloudShell (§17.4).

import { envValue, loadLocalEnv, resetDatabase, runFileOn } from './lib/dbsetup.mjs';

loadLocalEnv();

const seedDemo = process.argv.includes('--seed-demo');
// Empty means unset, as in src/config.js: an empty DB_NAME= or DB_USERNAME= gets the default.
const NODE_ENV = envValue('NODE_ENV');
const DB_ADMIN_URL = envValue('DB_ADMIN_URL');
const DB_NAME = envValue('DB_NAME', 'srca');
const DB_USERNAME = envValue('DB_USERNAME', 'srca_app');
const { DB_PASSWORD } = process.env;

if (NODE_ENV === 'production') {
  console.error('Refusing to run with NODE_ENV=production.');
  process.exit(1);
}

// Databases holding someone's real content (house rule 6 of the final polish): a reset
// would drop it and a demo seed would mix example rows into it. Refused unless the
// person running it says so on purpose.
const PROTECTED_DATABASES = new Set(['srca_redesign_dev']);
if (PROTECTED_DATABASES.has(DB_NAME) && !process.argv.includes('--i-mean-it')) {
  console.error(
    `Refusing to ${seedDemo ? 'load demo data into' : 'reset'} "${DB_NAME}": it holds real content. ` +
      'Use your own database (DB_NAME=srca_yourname), or add --i-mean-it if you really mean to change this one.',
  );
  process.exit(1);
}

const started = Date.now();
const log = (msg) => console.log(`  ${msg}`);

try {
  if (seedDemo) {
    console.log(`Loading demo data into "${DB_NAME}"`);
    await runFileOn({ adminUrl: DB_ADMIN_URL, dbName: DB_NAME, file: 'seed-demo.sql', log, allowRealData: process.argv.includes('--i-mean-it') });
  } else {
    console.log(`Resetting database "${DB_NAME}"`);
    await resetDatabase({ adminUrl: DB_ADMIN_URL, dbName: DB_NAME, appUser: DB_USERNAME, appPassword: DB_PASSWORD, log });
  }
  console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
} catch (err) {
  console.error(`\n${seedDemo ? 'seed:demo' : 'db:reset'} failed: ${err.message}`);
  process.exit(1);
}
