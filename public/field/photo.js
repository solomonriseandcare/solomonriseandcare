// Page side of the photo pipeline (§10.4): size check, one photo at a time through
// photo-worker.js, and a main-thread fallback for browsers without OffscreenCanvas in
// workers. Returns everything the outbox stores with a photo.

import { processImage } from './photo-worker.js';

/** §10.4 step 7: refuse before decoding; a 25 MB+ file can exhaust a cheap phone's memory. */
export const MAX_INPUT_BYTES = 25 * 1024 * 1024;

export class PhotoError extends Error {
  /** @param {'too_big'|'decode_failed'} code */
  constructor(code) {
    super(code);
    this.code = code;
  }
}

let worker = null;
let workerUsable = typeof Worker === 'function';
let seq = 0;
let chain = Promise.resolve();

const pageCanvas = {
  make(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  },
  encode: (c, quality) => new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new PhotoError('decode_failed'))), 'image/jpeg', quality)),
};

function inWorker(file, opts) {
  worker ??= new Worker(new URL('./photo-worker.js', import.meta.url), { type: 'module' });
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const onMessage = (e) => {
      if (e.data?.id !== id) return;
      worker.removeEventListener('message', onMessage);
      if (e.data.ok) resolve(e.data.result);
      else reject(Object.assign(new Error(e.data.error), { workerCode: e.data.error }));
    };
    worker.addEventListener('message', onMessage);
    worker.postMessage({ id, file, ...opts });
  });
}

async function processOne(file, opts) {
  if (workerUsable) {
    try {
      return await inWorker(file, opts);
    } catch (err) {
      if (err.workerCode === 'decode_failed') throw new PhotoError('decode_failed');
      // No OffscreenCanvas (or no module workers): the page does it from now on.
      workerUsable = false;
      worker?.terminate();
      worker = null;
    }
  }
  try {
    return await processImage(file, opts, pageCanvas);
  } catch {
    throw new PhotoError('decode_failed');
  }
}

/**
 * Shrink, strip and fingerprint one photo. Calls are queued, so a second photo waits
 * for the first (§10.4 step 3: one at a time to save memory).
 * @param {File} file
 * @param {{maxPx: number, quality: number}} opts
 */
export function preparePhoto(file, opts) {
  if (file.size > MAX_INPUT_BYTES) return Promise.reject(new PhotoError('too_big'));
  const run = chain.then(() => processOne(file, opts));
  chain = run.catch(() => {});
  return run;
}
