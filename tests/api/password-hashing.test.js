// Password hashing runs off the event loop (hardening sweep AUTH-3 / D2).
//
// bcryptjs is plain JavaScript: run on the main thread, a burst of failed sign-ins at
// cost 12 stalled every other request on the instance for seconds. services/
// passwordHash.js runs every hash and compare on worker threads. This file measures the
// main thread's event-loop delay while a burst of compares runs, first the old way (as
// a control that proves the measurement can see a stall) and then through the pool,
// which must keep the loop free. It needs no database.
//
// How it sets up: nothing beyond importing the pool. The timing test is a measurement,
// so it uses a control: the same burst run on the main thread must visibly stall the
// loop (over 150 ms), proving the timer can see a stall, before the pool's run is held
// to under 100 ms and a third of the control. A slow or busy machine raises both
// numbers together, which keeps the comparison fair.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import bcrypt from 'bcryptjs';
import { hash, compare, poolStats, POOL_SIZE, QUEUE_LIMIT } from '../../src/services/passwordHash.js';

// Cost 10 (a quarter of production's 12) keeps the file quick, and a burst of eight
// still makes a stall on the main thread unmistakable.
const COST = 10;
const BURST = 8;

/**
 * The longest event-loop stall (ms) while `work` runs: the largest gap between ticks
 * of a 5 ms interval timer, minus the 5 ms itself. One more tick is awaited at the end,
 * so a stall that lasts until the work finishes is counted too.
 */
async function maxStall(work) {
  const EVERY = 5;
  let last = performance.now();
  let max = 0;
  const timer = setInterval(() => {
    const t = performance.now();
    max = Math.max(max, t - last);
    last = t;
  }, EVERY);
  try {
    await work();
    await new Promise((resolve) => setTimeout(resolve, 3 * EVERY));
  } finally {
    clearInterval(timer);
  }
  return Math.max(0, max - EVERY);
}

describe('bcrypt on worker threads', () => {
  test('hashes and compares give the same answers as bcryptjs, and the hashes are bcrypt', async () => {
    const stored = await hash('a garden of tall coconut palms', 4);
    assert.match(stored, /^\$2[aby]\$04\$/);
    assert.equal(await compare('a garden of tall coconut palms', stored), true);
    assert.equal(await compare('a garden of tall coconut palm', stored), false);
    // Hashes made the old way (every stored password) still verify, and the other way round.
    assert.equal(await compare('old password here', bcrypt.hashSync('old password here', 4)), true);
    assert.equal(bcrypt.compareSync('a garden of tall coconut palms', stored), true);
    assert.equal(await compare('anything', 'not-a-bcrypt-hash'), false);
  });

  test('a burst of compares does not block the event loop', async () => {
    const stored = await hash('the right password for the burst', COST);
    const wrong = Array.from({ length: BURST }, (_, i) => `wrong password ${i}`);

    // Control: the same burst on the main thread (bcryptjs's own async API) stalls it.
    const onMainThread = await maxStall(() => Promise.all(wrong.map((pw) => bcrypt.compare(pw, stored))));
    // Through the pool the loop stays free.
    const onWorkers = await maxStall(() => Promise.all(wrong.map((pw) => compare(pw, stored))));

    assert.ok(onMainThread > 150, `control: the main-thread burst stalls the loop (${onMainThread.toFixed(0)} ms)`);
    assert.ok(onWorkers < 100, `workers keep the event loop free (longest stall ${onWorkers.toFixed(0)} ms)`);
    assert.ok(onWorkers < onMainThread / 3, `at least three times better (${onWorkers.toFixed(0)} vs ${onMainThread.toFixed(0)} ms)`);
  });

  test('the pool is bounded: at most POOL_SIZE threads, and a full queue is refused as busy', async () => {
    assert.ok(POOL_SIZE >= 1 && POOL_SIZE <= 2);
    const stored = await hash('queue test', COST);
    const jobs = Array.from({ length: POOL_SIZE + QUEUE_LIMIT + 3 }, (_, i) => compare(`guess ${i}`, stored).then(
      () => 'checked',
      (err) => err.code,
    ));
    assert.ok(poolStats().workers <= POOL_SIZE);
    const outcomes = await Promise.all(jobs);
    assert.equal(outcomes.filter((o) => o === 'busy').length, 3, 'the three beyond the queue are refused at once');
    assert.equal(outcomes.filter((o) => o === 'checked').length, POOL_SIZE + QUEUE_LIMIT);
    assert.deepEqual({ ...poolStats(), workers: 0 }, { workers: 0, busy: 0, queued: 0 }, 'all done, nothing left queued');
  });
});
