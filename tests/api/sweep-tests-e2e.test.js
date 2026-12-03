// Overnight sweep, area tests-e2e: regression tests for faults in the end-to-end
// suite's own plumbing. None needs a browser or a database.
//
//   1. seriousViolations() (tests/e2e/helpers/axe.js) already returns text lines, one
//      per failing element. Four specs passed that result to lines() again, which
//      expects axe findings ({ id, impact, targets }): on a clean page it got [] and
//      passed, but on a real violation it threw "Cannot read properties of undefined
//      (reading 'map')" and hid the rule and the element. No spec may wrap it again.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const E2E_DIR = path.join(ROOT_DIR, 'tests', 'e2e');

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
