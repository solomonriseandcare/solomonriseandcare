// Photo shrinking off the main thread (§10.4). Low-cost phones stall for seconds while
// a 12-megapixel photo is decoded and re-encoded; in a worker the page stays usable.
//
// The same processImage() also runs on the page when this browser has no
// OffscreenCanvas in workers (photo.js falls back), so it takes a canvas factory
// instead of assuming one kind of canvas.

/** Thumbnail for lists and the upload's `thumb` part: 240 px at quality 0.6 (§10.4 step 2). */
// Who calls it: photo.js, as a module worker (new Worker(..., {type:'module'})), or by
// importing processImage on the page when OffscreenCanvas is missing.
// The output: a JPEG no larger than photoMaxPx on its long side (1600, bootstrap
// settings) at photoQuality (0.7), a 240 px thumbnail, the sizes, and the SHA-256 of the
// full JPEG in hex, which the server checks on upload (a damaged upload is refused, not
// stored).
const THUMB_PX = 240;
const THUMB_QUALITY = 0.6;

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Where an APP1 "Exif" segment sits in a JPEG, or null. Browsers' canvas encoders write
 * JFIF only today, but the server refuses any JPEG with EXIF (422, §11.2) and a refused
 * photo never sends, so the output is checked once here rather than trusted.
 */
function exifSegment(bytes) {
  // A JPEG is a list of segments after its 2-byte start marker: 0xFF, a marker byte, then
  // a 2-byte big-endian length that counts itself. Walk them until the image data starts.
  let i = 2;
  while (i + 4 < bytes.length && bytes[i] === 0xff) {
    const marker = bytes[i + 1];
    if (marker === 0xda || marker === 0xd9) break; // start of scan / end: no more headers
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (marker === 0xe1 && bytes[i + 4] === 0x45 && bytes[i + 5] === 0x78 && bytes[i + 6] === 0x69 && bytes[i + 7] === 0x66) return { start: i, end: i + 2 + len };
    i += 2 + len;
  }
  return null;
}

// Cut every APP1 Exif segment out of the encoded JPEG (in practice there is none), and
// hand back the bytes too, so the hash is taken over exactly what is uploaded.
async function withoutExif(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let seg = exifSegment(bytes);
  if (!seg) return { blob, bytes };
  let out = bytes;
  while (seg) {
    const cut = new Uint8Array(out.length - (seg.end - seg.start));
    cut.set(out.subarray(0, seg.start));
    cut.set(out.subarray(seg.end), seg.start);
    out = cut;
    seg = exifSegment(out);
  }
  return { blob: new Blob([out], { type: 'image/jpeg' }), bytes: out };
}

const workerCanvas = {
  make: (w, h) => new OffscreenCanvas(w, h),
  encode: (c, quality) => c.convertToBlob({ type: 'image/jpeg', quality }),
};

/**
 * Decode, shrink, re-encode and fingerprint one photo.
 * Re-encoding through a canvas drops every EXIF field, GPS included (§10.4 step 4);
 * the post's location comes from the Geolocation API instead.
 * @param {Blob} file
 * @param {{maxPx: number, quality: number}} opts  from the bootstrap settings (§9.13)
 * @param {{make: (w:number,h:number)=>any, encode: (c:any,q:number)=>Promise<Blob>}} [canvas]
 * @returns {Promise<{blob: Blob, thumb: Blob, width: number, height: number, bytes: number, sha256: string}>}
 */
export async function processImage(file, { maxPx, quality }, canvas = workerCanvas) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  let full;
  let width;
  let height;
  try {
    const scale = Math.min(1, maxPx / Math.max(bitmap.width, bitmap.height));
    width = Math.max(1, Math.round(bitmap.width * scale));
    height = Math.max(1, Math.round(bitmap.height * scale));
    full = canvas.make(width, height);
    const ctx = full.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
  } finally {
    // §10.4 step 3: free the decoded pixels at once; a second photo must not double the memory.
    bitmap.close();
  }

  const tScale = Math.min(1, THUMB_PX / Math.max(width, height));
  const tw = Math.max(1, Math.round(width * tScale));
  const th = Math.max(1, Math.round(height * tScale));
  const small = canvas.make(tw, th);
  const sctx = small.getContext('2d');
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(full, 0, 0, tw, th);

  const [encoded, thumbEncoded] = await Promise.all([canvas.encode(full, quality), canvas.encode(small, THUMB_QUALITY)]);
  const main = await withoutExif(encoded);
  const thumb = (await withoutExif(thumbEncoded)).blob;
  const sha256 = hex(await crypto.subtle.digest('SHA-256', main.bytes));
  return { blob: main.blob, thumb, width, height, bytes: main.blob.size, sha256 };
}

// Only answer messages when loaded as a worker; photo.js also imports this file on the
// page for the fallback, where `self` is the window.
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = async (event) => {
    const { id, file, maxPx, quality } = event.data;
    if (typeof OffscreenCanvas === 'undefined' || !OffscreenCanvas.prototype.convertToBlob) {
      self.postMessage({ id, ok: false, error: 'no_offscreen' });
      return;
    }
    try {
      self.postMessage({ id, ok: true, result: await processImage(file, { maxPx, quality }) });
    } catch (err) {
      self.postMessage({ id, ok: false, error: err?.name === 'InvalidStateError' || err?.name === 'EncodingError' ? 'decode_failed' : 'failed' });
    }
  };
}
