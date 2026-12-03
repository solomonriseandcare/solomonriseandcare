// Overnight sweep, area tests-e2e: regression tests for two faults in the end-to-end
// suite's own plumbing. Neither needs a browser or a database.
//
//   1. seriousViolations() (tests/e2e/helpers/axe.js) already returns text lines, one
//      per failing element. Four specs passed that result to lines() again, which
//      expects axe findings ({ id, impact, targets }): on a clean page it got [] and
//      passed, but on a real violation it threw "Cannot read properties of undefined
//      (reading 'map')" and hid the rule and the element. No spec may wrap it again.
//   2. The e2e server (tests/e2e/helpers/server.js) took AI_MODE from the developer's
//      .env, so AI_MODE=live with AI_LIVE=on (a documented local trial) would have made
//      the test server build a real Claude client. It must run the mock whatever .env
//      says, and pass AI_MODE=off through for quarterly-report.spec.js's "off" path.
//      The same .env stopped the run even earlier: global setup's create-users.mjs
//      (NODE_ENV=test, where src/config.js refuses live) exited with "Invalid
//      configuration", so its AI_MODE is off.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const E2E_DIR = path.join(ROOT_DIR, 'tests', 'e2e');
const run = promisify(execFile);

describe('axe results in the e2e specs (finding 1)', () => {
  // Every .js file of the e2e suite, helpers included.
  const files = readdirSync(E2E_DIR, { recursive: true })
    .filter((f) => f.endsWith('.js'))
    .map((f) => path.join(E2E_DIR, f));

  test('the suite has specs to check', () => {
    assert.ok(files.length > 20, `found ${files.length} files under tests/e2e`);
  });

  test('no spec passes seriousViolations() to lines() again', () => {
    const wrapped = /\blines\(\s*(?:await\s+)?seriousViolations\(/;
    const offenders = [];
    for (const file of files) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (wrapped.test(line)) offenders.push(`${path.relative(ROOT_DIR, file)}:${i + 1}`);
        });
    }
    assert.deepEqual(offenders, [], 'seriousViolations() already returns lines: assert on it directly');
  });
});

describe('the e2e server never runs live AI (finding 2)', async () => {
  const { serverEnv } = await import('../e2e/helpers/server.js');
  const { usersEnv } = await import('../e2e/global-setup.js');
  const target = { port: 28999, dbName: 'srca_e2e_sweep', baseURL: 'http://localhost:28999' };
  // A plausible-looking key that is not a real one.
  const KEY = `sk-ant-api03-${'x'.repeat(60)}-TESTONLY`;

  /** src/config.js's AI mode in a child process given the e2e server's environment. */
  async function aiModeUnder(env) {
    const script = "const { default: c } = await import('./src/config.js'); process.stdout.write(c.ai.mode);";
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT_DIR, env });
    return stdout;
  }

  test('a live trial in .env (AI_MODE=live, AI_LIVE=on, a key) gives the server the mock', async () => {
    const env = serverEnv(target, { ...process.env, AI_MODE: 'live', AI_LIVE: 'on', ANTHROPIC_API_KEY: KEY });
    assert.equal(env.AI_MODE, 'mock');
    assert.equal(await aiModeUnder(env), 'mock');
  });

  test('the same .env does not stop global setup creating the test accounts', async () => {
    // create-users.mjs runs under NODE_ENV=test, where src/config.js refuses live and
    // exits: before the fix the whole run ended there, before the server started.
    const env = usersEnv('srca_e2e_sweep', { ...process.env, AI_MODE: 'live', AI_LIVE: 'on', ANTHROPIC_API_KEY: KEY });
    assert.equal(env.NODE_ENV, 'test');
    assert.equal(await aiModeUnder(env), 'off');
  });

  test('AI_MODE unset gives the mock; AI_MODE=off is passed through', () => {
    const { AI_MODE: _unset, ...rest } = process.env;
    assert.equal(serverEnv(target, rest).AI_MODE, 'mock');
    assert.equal(serverEnv(target, { ...rest, AI_MODE: 'mock' }).AI_MODE, 'mock');
    assert.equal(serverEnv(target, { ...rest, AI_MODE: 'off' }).AI_MODE, 'off');
  });

  test('the rest of the environment is the run’s own', () => {
    const env = serverEnv(target, { FOO: 'bar', NODE_ENV: 'test', PORT: '8080', DB_NAME: 'srca', EMAIL_MODE: 'ses' });
    assert.equal(env.FOO, 'bar');
    assert.equal(env.NODE_ENV, 'development');
    assert.equal(env.PORT, '28999');
    assert.equal(env.DB_NAME, 'srca_e2e_sweep');
    assert.equal(env.PUBLIC_BASE_URL, 'http://localhost:28999');
    assert.equal(env.EMAIL_MODE, 'log');
    assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:9');
  });
});
