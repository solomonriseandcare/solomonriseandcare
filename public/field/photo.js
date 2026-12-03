// Page side of the photo pipeline (§10.4): size check, one photo at a time through
// photo-worker.js, and a main-thread fallback for browsers without OffscreenCanvas in
// workers. Returns everything the outbox stores with a photo.

// Who calls it: screens-forms.js onPhotoFiles (the Entry and Story forms and Contact us),
// one file at a time. The result ({blob, thumb, width, height, bytes, sha256}) goes into
// the draft in IndexedDB at once, then into outbox_photos on Send; sync.js uploads it.
// Nothing here touches the network.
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

// One worker for the page's lifetime. workerUsable turns false for good after the first
// failure that is not a bad image, and the page canvas takes over. `chain` serialises
// calls: preparePhoto never runs two photos at once.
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

// Send one file to the worker and wait for the answer with the same id. The File is
// structured-cloned to the worker (a reference to the same bytes, not a copy). A worker
// that never answers must not hold up every later photo (`chain`) nor leave the form's
// "Getting the photo ready…" up for good: one that fails to load (a browser without
// module workers loads the file as a classic script and stops at `export`; nothing is
// thrown from new Worker) or that dies fires 'error' or 'messageerror', and no answer
// within WORKER_TIMEOUT_MS counts as the same. Each rejects with workerCode
// 'worker_failed', so processOne hands this and every later photo to the page canvas.
const WORKER_TIMEOUT_MS = 60_000;
function inWorker(file, opts) {
  worker ??= new Worker(new URL('./photo-worker.js', import.meta.url), { type: 'module' });
  const w = worker;
  const id = ++seq;
  return new Promise((resolve, reject) => {
    let timer = null;
    const done = () => {
      clearTimeout(timer);
      w.removeEventListener('message', onMessage);
      w.removeEventListener('error', onError);
      w.removeEventListener('messageerror', onError);
    };
    const onMessage = (e) => {
      if (e.data?.id !== id) return;
      done();
      if (e.data.ok) resolve(e.data.result);
      else reject(Object.assign(new Error(e.data.error), { workerCode: e.data.error }));
    };
    const onError = (e) => {
      // Handled here: not reported again as an uncaught error on the page.
      e?.preventDefault?.();
      done();
      reject(Object.assign(new Error('worker_failed'), { workerCode: 'worker_failed' }));
    };
    w.addEventListener('message', onMessage);
    w.addEventListener('error', onError);
    w.addEventListener('messageerror', onError);
    timer = setTimeout(onError, WORKER_TIMEOUT_MS);
    w.postMessage({ id, file, ...opts });
  });
}

async function processOne(file, opts) {
  if (workerUsable) {
    try {
      return await inWorker(file, opts);
    } catch (err) {
      if (err.workerCode === 'decode_failed') throw new PhotoError('decode_failed');
      // No OffscreenCanvas, no module workers, or a worker that failed or never
      // answered (inWorker's 'worker_failed'): the page does it from now on.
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
