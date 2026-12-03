// §15 uploads, the XMP half of "reject JPEGs that contain EXIF data": an XMP packet
// carries the same GPS tags as EXIF (exif:GPSLatitude, exif:GPSLongitude), so every
// upload path refuses it. field-photos.test.js and media-library.test.js cover EXIF,
// IPTC, trailers, magic bytes, SVG and sizes; this file covers XMP in each image type,
// in validateUpload (which every upload path calls: services/sync.js for field photos,
// services/media.js for Photos & files and documents, services/portal.js for the
// university board) and through the Photos & files upload API.
//
// Why: a photo's hidden metadata can carry the exact place it was taken, which for a
// child's photo is the child's home or school. Uploads with any such block are refused
// outright, and the field app strips them on the phone before sending.
// Set-up: one app and database. Clean images come from tests/fixtures/make-fixtures.mjs;
// the helpers below insert an XMP packet with GPS tags where each format keeps it, the
// way cameras and editors write it, so the check is proven on realistic files.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';
import { makeJpeg, makePng } from '../fixtures/make-fixtures.mjs';

const { request, db } = await createTestApp();
const { validateUpload, findMetadata, LIMITS } = await import('../../src/services/media.js');

// The XMP namespace header and a minimal packet with GPS latitude and longitude.
const XMP_NS = 'http://ns.adobe.com/xap/1.0/\0';
const XMP_PACKET =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
  '<rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="9,25.8S" exif:GPSLongitude="159,57.0E"/>' +
  '</rdf:RDF></x:xmpmeta>';

/** A JPEG with an APP1 XMP segment right after SOI, as cameras and editors write it. */
function jpegWithXmp(jpeg) {
  const body = Buffer.from(XMP_NS + XMP_PACKET, 'latin1');
  const seg = Buffer.alloc(4);
  seg[0] = 0xff;
  seg[1] = 0xe1;
  seg.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), seg, body, jpeg.subarray(2)]);
}

/** A PNG with an iTXt chunk keyed "XML:com.adobe.xmp" after IHDR. */
function pngWithXmp(png) {
  const data = Buffer.from(`XML:com.adobe.xmp\0\0\0\0\0${XMP_PACKET}`, 'latin1');
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write('iTXt', 4, 'latin1');
  const afterIhdr = 8 + 25;
  return Buffer.concat([png.subarray(0, afterIhdr), head, data, Buffer.alloc(4), png.subarray(afterIhdr)]);
}

/** A lossless WebP (VP8L header only; enough for the size and chunk walk) with an XMP chunk. */
function webp({ xmp = false } = {}) {
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
  };
  const vp8l = Buffer.from([0x2f, 0x3f, 0xc0, 0x0b, 0x00, 0, 0, 0, 0, 0]); // 64 × 48, then (empty) image data
  const chunks = [chunk('VP8L', vp8l)];
  if (xmp) chunks.push(chunk('XMP ', Buffer.from(XMP_PACKET, 'latin1')));
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), ...chunks]);
  const head = Buffer.from('RIFF\0\0\0\0', 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

describe('XMP is found in every accepted image type', () => {
  test('JPEG APP1, PNG iTXt and WebP "XMP " chunk', () => {
    assert.deepEqual(findMetadata(makeJpeg({ seed: 41 })), []);
    assert.deepEqual(findMetadata(jpegWithXmp(makeJpeg({ seed: 41 }))), ['xmp']);
    assert.deepEqual(findMetadata(makePng()), []);
    assert.deepEqual(findMetadata(pngWithXmp(makePng())), ['xmp']);
    assert.deepEqual(findMetadata(webp()), []);
    assert.deepEqual(findMetadata(webp({ xmp: true })), ['xmp']);
  });

  test('validateUpload refuses each with 422 exif_present; the clean files pass', () => {
    const opts = { allowed: ['image/jpeg', 'image/png', 'image/webp'], maxBytes: LIMITS.adminImage };
    for (const [name, clean, tagged] of [
      ['jpeg', makeJpeg({ seed: 42 }), jpegWithXmp(makeJpeg({ seed: 42 }))],
      ['png', makePng(), pngWithXmp(makePng())],
      ['webp', webp(), webp({ xmp: true })],
    ]) {
      assert.ok(validateUpload(clean, opts).sha256, `${name} clean`);
      assert.throws(() => validateUpload(tagged, opts), (err) => err.status === 422 && err.code === 'exif_present' && err.details.metadata.includes('xmp'), name);
    }
  });

  test('field photos are checked the same way (JPEG only, 3 MB)', () => {
    const opts = { allowed: ['image/jpeg'], maxBytes: LIMITS.fieldPhoto };
    assert.throws(() => validateUpload(jpegWithXmp(makeJpeg({ seed: 43 })), opts), { code: 'exif_present' });
  });
});

describe('through the Photos & files upload API', () => {
  test('a JPEG carrying XMP location is refused and nothing is stored', async () => {
    const { cookie } = await signedInCookie(['admin']);
    const { body } = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
    const before = Number((await db('media').count({ n: '*' }))[0].n);
    const res = await request
      .post('/api/admin/media')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', body.csrfToken)
      .attach('file', jpegWithXmp(makeJpeg({ width: 640, height: 480, seed: 44 })), { filename: 'photo.jpg', contentType: 'image/jpeg' })
      .expect(422);
    assert.equal(res.body.error.code, 'exif_present');
    assert.equal(Number((await db('media').count({ n: '*' }))[0].n), before);
  });
});
