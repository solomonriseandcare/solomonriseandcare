// Test images, made from code so the repository holds no photo of anyone and the
// fixtures can be rebuilt byte for byte:
//
//   node tests/fixtures/make-fixtures.mjs
//
// writes
//   photo-clean.jpg      320×240 JPEG with only a JFIF header: what the field app's
//                        canvas re-encode produces (§10.4)
//   photo-exif-gps.jpg   the same picture plus an EXIF APP1 block holding GPS
//                        coordinates, like a phone camera's original. The server must
//                        refuse it (§11.2) and the offline E2E feeds it to the app,
//                        whose re-encode must strip it (§21.2)
//   thumb-clean.jpg      240×180 JPEG, a thumbnail-sized clean image
//   image.png            64×48 PNG, for type checks
//
// Tests may also import the builders to make variants (other content, so another
// SHA-256) on the fly.
//
// No image library is needed: the JPEG is baseline greyscale where every 8×8 block is
// one flat shade, so each block is just a DC coefficient and an end-of-block code. That
// is a complete, standard JPEG every decoder reads (checked with Chromium and macOS
// ImageIO), at about 1 KB.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// JPEG
// ---------------------------------------------------------------------------

function segment(marker, payload) {
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

// Standard luminance DC table (ITU T.81 Annex K.3). The AC table needs only the
// end-of-block symbol, as a 1-bit code: flat blocks have no AC coefficients.
const DC_COUNTS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_SYMBOLS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_COUNTS = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const AC_SYMBOLS = [0x00];

/** Canonical Huffman codes from a DHT definition: symbol → {code, length}. */
function huffmanCodes(counts, symbols) {
  const codes = new Map();
  let code = 0;
  let k = 0;
  for (let length = 1; length <= 16; length += 1) {
    for (let n = 0; n < counts[length - 1]; n += 1) codes.set(symbols[k++], { code: code++, length });
    code <<= 1;
  }
  return codes;
}

class BitWriter {
  bytes = [];
  acc = 0;
  n = 0;
  write(value, length) {
    for (let i = length - 1; i >= 0; i -= 1) {
      this.acc = (this.acc << 1) | ((value >> i) & 1);
      this.n += 1;
      if (this.n === 8) this.flushByte();
    }
  }
  flushByte() {
    this.bytes.push(this.acc);
    if (this.acc === 0xff) this.bytes.push(0x00); // byte stuffing
    this.acc = 0;
    this.n = 0;
  }
  finish() {
    while (this.n !== 0) this.write(1, 1); // pad with 1 bits
    return Buffer.from(this.bytes);
  }
}

/**
 * A baseline greyscale JPEG whose 8×8 blocks are flat shades: a diagonal gradient
 * varied by `seed`, so different seeds give different bytes.
 * @param {{width?: number, height?: number, seed?: number}} [opts]
 * @returns {Buffer}
 */
export function makeJpeg({ width = 320, height = 240, seed = 1 } = {}) {
  // The frame header carries the true size; the last row and column of blocks are
  // padding the decoder crops, as in any JPEG whose size isn't a multiple of 8.
  const bw = Math.ceil(width / 8);
  const bh = Math.ceil(height / 8);

  const app0 = segment(0xe0, Buffer.from([0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]));
  // All-ones quantisation keeps the DC coefficient exact: DC = 8 × (shade − 128).
  const dqt = segment(0xdb, Buffer.concat([Buffer.from([0x00]), Buffer.alloc(64, 1)]));
  const sof = Buffer.alloc(9);
  sof[0] = 8; // bits per sample
  sof.writeUInt16BE(height, 1);
  sof.writeUInt16BE(width, 3);
  sof[5] = 1; // one component (greyscale)
  sof[6] = 1; // component id
  sof[7] = 0x11; // 1×1 sampling
  sof[8] = 0; // quantisation table 0
  const sof0 = segment(0xc0, sof);
  const dhtDc = segment(0xc4, Buffer.from([0x00, ...DC_COUNTS, ...DC_SYMBOLS]));
  const dhtAc = segment(0xc4, Buffer.from([0x10, ...AC_COUNTS, ...AC_SYMBOLS]));
  const sos = segment(0xda, Buffer.from([1, 1, 0x00, 0, 63, 0]));

  const dc = huffmanCodes(DC_COUNTS, DC_SYMBOLS);
  const eob = huffmanCodes(AC_COUNTS, AC_SYMBOLS).get(0x00);
  const bits = new BitWriter();
  let previous = 0;
  for (let by = 0; by < bh; by += 1) {
    for (let bx = 0; bx < bw; bx += 1) {
      const shade = 40 + ((bx * 7 + by * 5 + seed * 37) % 176);
      const coefficient = 8 * (shade - 128);
      const diff = coefficient - previous;
      previous = coefficient;
      const magnitude = Math.abs(diff);
      const category = magnitude === 0 ? 0 : Math.floor(Math.log2(magnitude)) + 1;
      const { code, length } = dc.get(category);
      bits.write(code, length);
      if (category) bits.write(diff >= 0 ? diff : diff + (1 << category) - 1, category);
      bits.write(eob.code, eob.length);
    }
  }
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, dqt, sof0, dhtDc, dhtAc, sos, bits.finish(), Buffer.from([0xff, 0xd9])]);
}

/** Degrees → [degrees, minutes, seconds×100] as EXIF rationals. */
function dms(value) {
  const abs = Math.abs(value);
  const deg = Math.floor(abs);
  const minutes = Math.floor((abs - deg) * 60);
  const seconds = Math.round(((abs - deg) * 60 - minutes) * 60 * 100);
  return [
    [deg, 1],
    [minutes, 1],
    [seconds, 100],
  ];
}

/**
 * An EXIF APP1 segment (big-endian TIFF) with IFD0 → GPS IFD holding latitude and
 * longitude, the location data a camera writes and §10.4 requires removed.
 * @param {{lat: number, lon: number}} gps
 */
export function exifGpsSegment({ lat, lon }) {
  const entries0 = 2; // Orientation, GPSInfo pointer
  const ifd0Size = 2 + entries0 * 12 + 4;
  const gpsOffset = 8 + ifd0Size;
  const gpsEntries = 5; // GPSVersionID, LatitudeRef, Latitude, LongitudeRef, Longitude
  const gpsSize = 2 + gpsEntries * 12 + 4;
  const latOffset = gpsOffset + gpsSize;
  const lonOffset = latOffset + 24;
  const tiff = Buffer.alloc(lonOffset + 24);

  tiff.write('MM', 0, 'latin1');
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);

  let o = 8;
  const entry = (tag, type, count, valueWriter) => {
    tiff.writeUInt16BE(tag, o);
    tiff.writeUInt16BE(type, o + 2);
    tiff.writeUInt32BE(count, o + 4);
    valueWriter(o + 8);
    o += 12;
  };
  tiff.writeUInt16BE(entries0, o);
  o += 2;
  entry(0x0112, 3, 1, (at) => tiff.writeUInt16BE(1, at)); // Orientation: normal
  entry(0x8825, 4, 1, (at) => tiff.writeUInt32BE(gpsOffset, at)); // GPSInfo IFD pointer
  tiff.writeUInt32BE(0, o); // no next IFD

  o = gpsOffset;
  tiff.writeUInt16BE(gpsEntries, o);
  o += 2;
  entry(0x0000, 1, 4, (at) => tiff.set([2, 3, 0, 0], at)); // GPSVersionID 2.3.0.0
  entry(0x0001, 2, 2, (at) => tiff.write(lat < 0 ? 'S\0' : 'N\0', at, 'latin1'));
  entry(0x0002, 5, 3, (at) => tiff.writeUInt32BE(latOffset, at));
  entry(0x0003, 2, 2, (at) => tiff.write(lon < 0 ? 'W\0' : 'E\0', at, 'latin1'));
  entry(0x0004, 5, 3, (at) => tiff.writeUInt32BE(lonOffset, at));
  tiff.writeUInt32BE(0, o);

  const writeRationals = (at, values) =>
    values.forEach(([num, den], i) => {
      tiff.writeUInt32BE(num, at + i * 8);
      tiff.writeUInt32BE(den, at + i * 8 + 4);
    });
  writeRationals(latOffset, dms(lat));
  writeRationals(lonOffset, dms(lon));

  return segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]));
}

/**
 * The JPEG with an EXIF GPS block inserted right after SOI, where cameras put it.
 * Default position: the Honiara area, an example location for test data only.
 */
export function withExifGps(jpeg, gps = { lat: -9.43, lon: 159.95 }) {
  return Buffer.concat([jpeg.subarray(0, 2), exifGpsSegment(gps), jpeg.subarray(2)]);
}

// ---------------------------------------------------------------------------
// PNG
// ---------------------------------------------------------------------------

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** An RGB PNG with a simple gradient. */
export function makePng({ width = 64, height = 48 } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB, deflate, no filter, no interlace
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3); // filter byte 0 (None)
    for (let x = 0; x < width; x += 1) row.set([(x * 4) & 0xff, (y * 5) & 0xff, 160], 1 + x * 3);
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(Buffer.concat(rows))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------

if (import.meta.main) {
  const photo = makeJpeg({ width: 320, height: 240, seed: 1 });
  const files = {
    'photo-clean.jpg': photo,
    'photo-exif-gps.jpg': withExifGps(photo),
    'thumb-clean.jpg': makeJpeg({ width: 240, height: 180, seed: 1 }),
    'image.png': makePng(),
  };
  for (const [name, bytes] of Object.entries(files)) {
    writeFileSync(path.join(HERE, name), bytes);
    console.log(`${name}  ${bytes.length} bytes`);
  }
}
