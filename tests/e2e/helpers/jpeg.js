// Reading JPEG headers in assertions: is there EXIF in the stored bytes (§10.4 step 4,
// §21.2 "the stored JPEGs have no EXIF"), and how big is the picture?
//
// Walks the marker segments up to the start of the image data (SOS) rather than
// searching the whole file for "Exif": compressed image data can contain those bytes
// by chance, while metadata can only live in the header segments.

const SOI = 0xd8;
const SOS = 0xda;
const APP1 = 0xe1;
const EXIF_ID = Buffer.from('Exif\0\0', 'latin1');
// Start-of-frame markers carry the size: C0-CF except DHT (C4), JPG (C8) and DAC (CC).
const isSof = (m) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;

/**
 * The header segments of a JPEG: [{marker, payload}], up to and including SOS.
 * @param {Buffer} buf
 */
export function jpegSegments(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== SOI) throw new Error('not a JPEG (no FF D8 start-of-image)');
  const segments = [];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) throw new Error(`malformed JPEG: expected a marker at byte ${i}`);
    const marker = buf[i + 1];
    if (marker === 0xff) {
      i += 1; // fill byte
      continue;
    }
    // The two-byte segment length counts itself but not the two marker bytes.
    const length = buf.readUInt16BE(i + 2);
    segments.push({ marker, payload: buf.subarray(i + 4, i + 2 + length) });
    if (marker === SOS) break;
    i += 2 + length;
  }
  return segments;
}

/** True when the JPEG carries an EXIF APP1 segment (camera metadata, GPS included). */
export function hasExif(buf) {
  return jpegSegments(buf).some((s) => s.marker === APP1 && s.payload.subarray(0, EXIF_ID.length).equals(EXIF_ID));
}

/** {width, height} from the start-of-frame segment. */
export function jpegSize(buf) {
  const sof = jpegSegments(buf).find((s) => isSof(s.marker));
  if (!sof) throw new Error('JPEG has no start-of-frame segment');
  return { height: sof.payload.readUInt16BE(1), width: sof.payload.readUInt16BE(3) };
}
