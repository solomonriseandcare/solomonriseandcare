// A small counting semaphore: at most `max` of something at once in this process, the
// rest waiting in line. Used where one kind of request could otherwise take a shared
// resource away from everyone else (harden notes SB-3/F10, F2):
//   - reads of file bytes for GET /media/:id (routes/media.js): at most 3 of the 10
//     pooled database connections, so sessions, pages and the field sync always have
//     connections left however many large files are being fetched;
//   - public multipart uploads held in memory (routes/site/universities.js).
// A request that can't get a turn in time, or finds the line full, gets the ordinary
// 503 "try again shortly" answer instead of waiting forever.

import { HttpError } from './errors.js';

/**
 * @param {number} max            how many may run at once
 * @param {object} [opts]
 * @param {number} [opts.maxQueue=100]   waiting beyond this is refused at once
 * @param {number} [opts.timeoutMs=15000] how long one may wait for a turn
 * @returns {{ run: <T>(fn: () => Promise<T>) => Promise<T>, stats: () => {active: number, waiting: number} }}
 */
export function createSemaphore(max, { maxQueue = 100, timeoutMs = 15_000 } = {}) {
  let active = 0;
  /** @type {Array<{ resolve: () => void, timer: NodeJS.Timeout }>} */
  const queue = [];

  // The 503 with Retry-After: 5 that a refused or timed-out request gets.
  const busy = () => {
    const err = new HttpError(503, 'unavailable', 'The service is busy. Please try again shortly.');
    err.headers = { 'Retry-After': '5' };
    return err;
  };

  // Take a turn now if one is free, else wait in line (first come, first served). A
  // waiter whose timer fires leaves the line before rejecting, so release() never hands
  // a turn to someone who has already given up.
  function acquire() {
    if (active < max) {
      active += 1;
      return Promise.resolve();
    }
    if (queue.length >= maxQueue) return Promise.reject(busy());
    return new Promise((resolve, reject) => {
      const entry = {
        resolve,
        timer: setTimeout(() => {
          const i = queue.indexOf(entry);
          if (i !== -1) queue.splice(i, 1);
          reject(busy());
        }, timeoutMs),
      };
      queue.push(entry);
    });
  }

  // Give the turn back: straight to the first waiter (active stays the same), or free it.
  function release() {
    const next = queue.shift();
    if (next) {
      clearTimeout(next.timer);
      next.resolve(); // the slot passes straight to the next in line
    } else {
      active -= 1;
    }
  }

  return {
    async run(fn) {
      await acquire();
      try {
        return await fn();
      } finally {
        release();
      }
    },
    stats: () => ({ active, waiting: queue.length }),
  };
}

export default createSemaphore;
