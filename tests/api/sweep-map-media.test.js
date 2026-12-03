// The overnight sweep's map-media fixes (2026-12-02), one describe per finding, each
// test failing before its fix and passing after:
//   - pins.setProjectFeature: two saves that create a project's first pin at once
//     (Website → Projects on the website, a double Save, two tabs) both succeed with
//     one live pin, instead of the second answering 500 on a unique violation.
//   - media.findMetadata / validateUpload: a PNG that never reaches IEND, or a WebP whose
//     RIFF size or a chunk size runs past the end, is refused as unreadable_image (as a
//     JPEG without its end marker is), so metadata behind a lying length can't slip by.
//   - media.updateLibraryItem: a Website editor refused linking consent records is told
//     only admins can (consent.manage), not "admins and editors".
//   - public/js/map/core.js clean(): a title or area longer than the card's 60
//     characters ends in "…", so a cut name on the tour card, pin and rail shows it.
// And one finding left as it is (no code change, see REDESIGN_HANDOVER "Known limits"):
//   - pdf-safety.js scans the raw bytes of pictures too, so a photo whose data happens to
//     read "/JS " refuses a legitimate PDF. Skipping picture data would open a hole, which
//     the first test below pins down; the second pins today's false refusal.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';
import { makeJpeg, makePng, withExifGps } from '../fixtures/make-fixtures.mjs';

const { request, db } = await createTestApp();
const pinsService = await import('../../src/services/pins.js');
const media = await import('../../src/services/media.js');
const { checkPublicPdf } = await import('../../src/services/pdf-safety.js');

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, user: { id, roles } };
}

const people = {};
before(async () => {
  people.admin = await session(['admin']);
  people.editor = await session(['editor']);
});

/** A published, placed project with no pin, as pins.test.js makes them. */
async function makeProject() {
  const tag = randomBytes(3).toString('hex');
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const focus = await db('focus_areas').where({ key: 'water' }).first('id');
  const province = await db('provinces').where({ name: 'Malaita' }).first('id');
  const [p] = await db('projects')
    .insert({
      slug: `sweep-map-${tag}`,
      name: `Sweep map project ${tag}`,
      project_type_id: type.id,
      focus_area_id: focus.id,
      province_id: province.id,
      area_label: 'Test area, Malaita',
      public_lat: -8.77,
      public_lon: 160.7,
      status: 'active',
      start_date: '2026-01-05',
      is_published: true,
    })
    .returning(['id', 'slug']);
  return p;
}

/** A promise gate: each caller waits until `n` callers have arrived. */
function barrier(n) {
  let arrived = 0;
  let open;
  const gate = new Promise((resolve) => (open = resolve));
  return async () => {
    arrived += 1;
    if (arrived === n) open();
    await gate;
  };
}

describe('setProjectFeature: two saves creating the first pin at once', () => {
  test('both succeed and the project has exactly one live pin', async () => {
    const project = await makeProject();
    const wait = barrier(2);
    // Both transactions are open (each holds its own connection) before either looks
    // for the pin, so neither can see the other's insert: the window two quick saves hit.
    const save = (cardText) =>
      db.transaction(async (trx) => {
        await trx.raw('select 1');
        await wait();
        return pinsService.setProjectFeature(trx, project.id, { featured: true, cardText }, { user: people.admin.user });
      });
    const results = await Promise.allSettled([save('A water tank at the school.'), save('A water tank at the school, again.')]);
    for (const r of results) assert.equal(r.status, 'fulfilled', r.reason && `${r.reason.code}: ${r.reason.message}`);
    const live = await db('map_pins').where({ project_id: project.id }).whereNull('deleted_at').select('id', 'status');
    assert.equal(live.length, 1);
    assert.equal(live[0].status, 'published');
    assert.equal(results[0].value.pinId, results[1].value.pinId, 'the second save updated the first one’s pin');
  });
});

describe('validateUpload: a PNG or WebP whose structure runs past the end is unreadable', () => {
  const opts = { allowed: ['image/png', 'image/jpeg', 'image/webp'], maxBytes: 3 * 1024 * 1024 };
  const unreadable = (e) => e.status === 422 && e.code === 'unreadable_image';

  /** One PNG chunk: length, type, data, then a CRC the walker does not check. */
  const pngChunk = (type, data, length = data.length) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(length, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const EXIF_DATA = Buffer.from('Exif\0\0MM\0*\0\0\0\x08', 'latin1');

  /** A RIFF WebP from chunks; `riffSize` overrides the header's size. */
  const webp = (chunks, { riffSize } = {}) => {
    const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), ...chunks]);
    const head = Buffer.from('RIFF\0\0\0\0', 'latin1');
    head.writeUInt32LE(riffSize ?? body.length, 4);
    return Buffer.concat([head, body]);
  };
  const webpChunk = (type, data, { size = data.length, pad = true } = {}) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32LE(size, 4);
    return Buffer.concat([head, data, pad ? Buffer.alloc(data.length % 2) : Buffer.alloc(0)]);
  };
  const VP8L = Buffer.from([0x2f, 0x3f, 0xc0, 0x0b, 0x00, 0, 0, 0, 0, 0]); // 64 × 48

  test('whole files still pass, a missing last WebP pad byte included', () => {
    assert.equal(media.validateUpload(makePng(), opts).mimeType, 'image/png');
    assert.equal(media.validateUpload(webp([webpChunk('VP8L', VP8L)]), opts).mimeType, 'image/webp');
    const odd = Buffer.concat([VP8L, Buffer.from([0])]); // 11 bytes: a pad byte is due
    assert.equal(media.validateUpload(webp([webpChunk('VP8L', odd, { pad: false })]), opts).width, 64);
  });

  test('a PNG cut short is refused', () => {
    const png = makePng();
    assert.throws(() => media.validateUpload(png.subarray(0, png.length - 20), opts), unreadable);
  });

  test('a PNG chunk whose length jumps past the end cannot hide an eXIf chunk behind it', () => {
    const png = makePng();
    const beforeIend = png.subarray(0, png.length - 12);
    const lying = Buffer.concat([beforeIend, pngChunk('tEXt', Buffer.alloc(0), 0x7fffffff), pngChunk('eXIf', EXIF_DATA), png.subarray(png.length - 12)]);
    assert.throws(() => media.validateUpload(lying, opts), unreadable);
    // Nor can a PNG without IEND carry a whole JPEG (with its GPS) after it.
    assert.throws(() => media.validateUpload(Buffer.concat([beforeIend, withExifGps(makeJpeg({ seed: 7 }))]), opts), unreadable);
  });

  test('a WebP whose RIFF size or a chunk size runs past the end is refused', () => {
    const clean = webp([webpChunk('VP8L', VP8L)]);
    assert.throws(() => media.validateUpload(webp([webpChunk('VP8L', VP8L)], { riffSize: clean.length + 1000 }), opts), unreadable);
    const lying = webp([webpChunk('VP8L', VP8L, { size: 0x10000 }), webpChunk('EXIF', EXIF_DATA)]);
    assert.throws(() => media.validateUpload(lying, opts), unreadable);
  });
});

describe('linking consent records: the refusal names who may', () => {
  test('a Website editor is told only admins can link consent records', async () => {
    const api = (who, method, url) => request[method](url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf);
    const up = await api(people.admin, 'post', '/api/admin/media')
      .attach('file', makeJpeg({ width: 640, height: 480, seed: 9101 }), { filename: 'picture.jpg', contentType: 'image/jpeg' })
      .attach('thumb', makeJpeg({ width: 400, height: 300, seed: 9101 }), { filename: 'thumb.jpg', contentType: 'image/jpeg' })
      .field('altText', 'Example: a picture for the consent message test')
      .expect(201);
    const res = await api(people.editor, 'patch', `/api/admin/media/${up.body.item.id}`).send({ consentIds: [] }).expect(403);
    assert.equal(res.body.error.message, 'Only admins can link consent records.');
    assert.doesNotMatch(res.body.error.message, /editor/i);
  });
});

describe('the map tour’s clean(): long titles and areas show they were cut', () => {
  test('cut to 60 characters with an ellipsis; shorter text is unchanged', async () => {
    const { clean } = await import('../../public/js/map/core.js');
    const name = "Community water tank and rainwater harvesting for Malu'u Primary School"; // 71
    const r = clean(1, { title: name, area: 'y'.repeat(100), lat: -9, lon: 160, status: 'published' });
    assert.ok(r.title.length <= 60 && r.title.endsWith('…'), r.title);
    assert.ok(name.startsWith(r.title.slice(0, -1)), 'the start of the name is kept');
    assert.ok(r.area.length <= 60 && r.area.endsWith('…'), r.area);
    const short = 'x'.repeat(40);
    assert.equal(clean(1, { title: short, area: 'Malu’u, Malaita' }).title, short);
    assert.equal(clean(1, { title: 'z'.repeat(60) }).title, 'z'.repeat(60), 'exactly 60 fits');
    assert.equal(clean(1, { title: '  Padded title  ' }).title, 'Padded title');
  });
});

describe('PDF safety: picture data is scanned like the rest of the file', () => {
  /**
   * A one-page PDF whose object 5 is a DCTDecode picture with `data`; `hidden` names an
   * object number the xref points into that data (at the "N 0 obj" the data holds), as a
   * viewer finds objects by their xref offsets, not by reading the file in order.
   */
  function pdfWithPicture(data, { hidden = null, openAction = '' } = {}) {
    const parts = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
    const offsets = {};
    let length = parts[0].length;
    const add = (n, buf) => {
      offsets[n] = length;
      parts.push(buf);
      length += buf.length;
    };
    const obj = (n, body) => Buffer.from(`${n} 0 obj\n${body}\nendobj\n`, 'latin1');
    add(1, obj(1, `<< /Type /Catalog /Pages 2 0 R ${openAction} >>`));
    add(2, obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'));
    add(3, obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 5 0 R >> >> >>'));
    const head = Buffer.from(`5 0 obj\n<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${data.length} >>\nstream\n`, 'latin1');
    add(5, Buffer.concat([head, data, Buffer.from('\nendstream\nendobj\n', 'latin1')]));
    if (hidden != null) offsets[hidden] = offsets[5] + head.length + data.indexOf(Buffer.from(`${hidden} 0 obj`, 'latin1'));
    const entry = (n) => (offsets[n] == null ? '0000000000 65535 f \n' : `${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
    const xref = `xref\n0 6\n${[0, 1, 2, 3, 4, 5].map(entry).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`;
    return Buffer.concat([...parts, Buffer.from(xref, 'latin1')]);
  }
  const jpegData = (middle) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\0\x01\x01', 'latin1'), Buffer.from(middle, 'latin1'), Buffer.from([0xff, 0xd9])]);

  test('a script object hidden inside a picture’s data, reached through the xref, is refused', () => {
    const pdf = pdfWithPicture(jpegData('\n4 0 obj\n<< /S /JavaScript /JS (app.alert\\(1\\)) >>\nendobj\n'), { hidden: 4, openAction: '/OpenAction 4 0 R' });
    assert.throws(() => checkPublicPdf(pdf), (e) => e.status === 422 && e.code === 'pdf_active_content');
    // The same picture without the script passes, so the refusal is about the script.
    assert.deepEqual(checkPublicPdf(pdfWithPicture(jpegData('\x10\x20 plain picture bytes \x30'))), { tagged: false });
  });

  // The known limit, pinned as it is today: about 1 time in 25 for a 10 MB photo-heavy
  // PDF (REDESIGN_HANDOVER "Known limits"; the admin's way round is an export that
  // re-encodes the pictures). Relaxing /JS is a change to the refused names, so Julian's
  // call after a security review: change this test with it.
  test('known limit: a photo whose bytes happen to read "/JS " is refused today', () => {
    assert.throws(() => checkPublicPdf(pdfWithPicture(jpegData('\x10\x20/JS \x30'))), (e) => e.code === 'pdf_active_content');
    assert.deepEqual(checkPublicPdf(pdfWithPicture(jpegData('\x10\x20/JT \x30'))), { tagged: false });
  });
});
