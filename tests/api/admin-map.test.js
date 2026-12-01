// The pin editor page, /admin/map (§9.5): who may open it, what the page hands its
// script (the permissions are decided on the server, from roles, §4), and that the
// script's own API calls carry the CSRF token (§11.3 "Requires a session, the right
// role, and the CSRF header"). The expectations are copied from §4 and §9.5 by hand,
// not computed with roles.js, so a mistake in either is caught rather than mirrored.
//
// The API calls are checked end to end: public/js/admin/pins.js is imported as is and
// its fetch is pointed at this test's app, so the real CSRF middleware judges the
// header the browser code builds.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { PUBLIC_BOUNDS, createProject } = await import('../../src/services/projects.js');
const { createPin } = await import('../../src/services/pins.js');
const { setSetting, clearSettingsCache } = await import('../../src/services/settings.js');
const pins = await import('../../public/js/admin/pins.js');

/** A signed-in client: its cookie, and a GET that sends it. */
async function signedIn(roles) {
  const { id, cookie } = await signedInCookie(roles);
  return { id, cookie, get: (url) => request.get(url).set('Cookie', cookie) };
}

/** The JSON the page embeds for its script. */
function editorData(html) {
  const m = /<script type="application\/json" id="pin-editor-data">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, 'the page embeds #pin-editor-data');
  return JSON.parse(m[1]);
}

const csrfMeta = (html) => /<meta name="csrf-token" content="([^"]*)">/.exec(html)?.[1] ?? '';

/** Point the browser module's fetch at this app, as the signed-in page would. */
function browserFor(person, token) {
  const sent = [];
  globalThis.document = { querySelector: (sel) => (sel === 'meta[name="csrf-token"]' ? { content: token } : null), getElementById: () => null };
  globalThis.fetch = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toLowerCase();
    sent.push({ url, method, headers: { ...init.headers } });
    let req = request[method](url).set('Cookie', person.cookie);
    for (const [k, v] of Object.entries(init.headers ?? {})) req = req.set(k, v);
    if (init.body !== undefined) req = req.send(init.body);
    const res = await req;
    return new Response(res.status === 204 || res.status === 304 ? null : res.text, { status: res.status });
  };
  return sent;
}

const people = {};
before(async () => {
  people.admin = await signedIn(['admin']);
  people.editor = await signedIn(['editor']);
  people.viewer = await signedIn(['viewer']);
  people.field = await signedIn(['field']);
});

let seq = 0;
/** A published water project (focus from its type), optionally placed on the map. */
async function newProject({ lat = null, lon = null, name } = {}) {
  seq += 1;
  const type = await db('project_types').where({ name: 'Water well or tank' }).first();
  const province = await db('provinces').where({ name: 'Malaita' }).first();
  const { project } = await createProject(
    { name: name ?? `Pin editor project ${process.pid}-${seq}`, projectTypeId: type.id, provinceId: province.id, areaLabel: 'Auki area, Malaita', publicLat: lat, publicLon: lon, status: 'active', startDate: '2026-01-05', isPublished: true },
    { user: { id: people.admin.id, roles: ['admin'] } },
  );
  return project;
}

/** One approved field entry, which is what lets a project's pin go public (§7.10). */
async function approvedEntry(projectId) {
  await db('field_reports').insert({
    id: randomUUID(),
    project_id: projectId,
    entry_type: 'visit',
    submitted_by: people.field.id,
    device_created_at: new Date(),
    visit_date: '2026-11-02',
    note: 'Visited the school tanks.',
    gps_status: 'unavailable',
    status: 'approved',
    reviewed_by: people.editor.id,
    reviewed_at: new Date(),
    client_app_version: 'test',
  });
}

describe('who may open the pin editor (§4: website view for admin, editor, viewer)', () => {
  test('signed out: sent to sign in, and back here afterwards', async () => {
    const res = await request.get('/admin/map').expect(303);
    assert.equal(res.headers.location, '/login?next=%2Fadmin%2Fmap');
  });

  test('a field-only account is refused', async () => {
    const res = await people.field.get('/admin/map');
    assert.equal(res.status, 403);
    assert.doesNotMatch(res.text, /pin-editor-data/);
  });

  for (const role of ['admin', 'editor', 'viewer']) {
    test(`${role}: the editor opens`, async () => {
      const res = await people[role].get('/admin/map').expect(200);
      assert.match(res.headers['content-type'], /text\/html/);
      assert.equal(res.headers['cache-control'], 'private, no-store');
      assert.match(res.text, /<h1 id="admin-h">Map pins<\/h1>/);
      assert.match(res.text, /<a class="x" href="\/admin">Back to admin<\/a>/);
      assert.match(res.text, /src="\/js\/admin\/pins\.js\?v=/);
    });
  }
});

describe('the page opens straight into the editor, within the CSP (§9.5, §15)', () => {
  test('no hash, no inline code, no style attributes, and the shared tour styles', async () => {
    const { text } = await people.admin.get('/admin/map').expect(200);
    assert.doesNotMatch(text, /#admin\b/, 'no "#admin" hash: the page is the editor');
    assert.doesNotMatch(text, /\sstyle=/, 'style attributes would be refused by the CSP');
    assert.doesNotMatch(text, /\son[a-z]+=/i, 'no inline event handlers');
    for (const [, attrs, body] of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      assert.ok(/\bsrc=/.test(attrs) || /type="application\/json"/.test(attrs), `inline script: ${attrs}`);
      if (/\bsrc=/.test(attrs)) assert.equal(body.trim(), '');
    }
    assert.match(text, /href="\/css\/site\.css\?v=/);
    assert.match(text, /href="\/css\/tour\.css\?v=/);
    assert.match(text, /href="\/css\/pin-editor\.css\?v=/);
    // Self-hosted MapLibre (§3, §7.12 rule 2): no other host anywhere on the page.
    assert.match(text, /src="\/vendor\/maplibre-gl\/maplibre-gl\.js"/);
    assert.doesNotMatch(text, /(src|href)="(https?:)?\/\//);
    // The illustrations' gradients, without the prototype's style attribute.
    assert.match(text, /<svg class="svg-defs"[^>]*>[\s\S]*id="gDay"[\s\S]*id="palm"/);
  });

  test('the form has the §9.5 fields and wording', async () => {
    const { text } = await people.admin.get('/admin/map').expect(200);
    for (const id of ['f-project', 'f-title', 'f-desc', 'f-lat', 'f-lon', 'f-span', 'f-arts', 'f-src-latest', 'f-src-library', 'f-src-upload', 'f-consent', 'f-status', 'f-prev', 'f-save', 'f-del', 'f-versions']) {
      assert.match(text, new RegExp(`id="${id}"`), id);
    }
    assert.match(text, /<input id="f-title" maxlength="60"/);
    assert.match(text, /<textarea id="f-desc" maxlength="280">/);
    assert.match(text, /id="f-span" type="range" min="200" max="700" step="10"/);
    assert.match(text, /id="f-lat" type="number" step="0\.01" min="-12\.9" max="-4\.9"/);
    assert.match(text, /id="f-lon" type="number" step="0\.01" min="155" max="170\.5"/);
    assert.match(text, /This also moves the project’s public location\./);
    assert.match(text, /Consent is recorded for everyone shown in this photo/);
    assert.match(text, /Remove this pin from the map\? The project itself isn’t affected\./);
    assert.match(text, /<button class="btn danger" type="button" id="f-del-yes" aria-describedby="f-confirm-q">Remove<\/button><button class="btn" type="button" id="f-del-no">Keep it<\/button>/);
    assert.match(text, /Feature a project/);
    assert.match(text, /See earlier versions/);
  });

  test('the sentences focus never lands on are tied to the controls it does (WCAG 1.3.1, 4.1.2)', async () => {
    const { text } = await people.admin.get('/admin/map').expect(200);
    // §9.5 Delete: focus goes to Remove, so the question is its description.
    assert.match(text, /<span id="f-confirm-q">Remove this pin from the map\? The project itself isn’t affected\.<\/span>/);
    // §9.5 Location hint ("This also moves the project's public location") on both fields.
    assert.match(text, /<p class="fl" id="f-loc-hint"><small>Click the map or drag the pin\.[^<]*This also moves the project’s public location\.<\/small><\/p>/);
    assert.match(text, /<input id="f-lat"[^>]*aria-describedby="f-loc-hint"/);
    assert.match(text, /<input id="f-lon"[^>]*aria-describedby="f-loc-hint"/);
  });

  test('Upload asks for a description before the file (§8.7), and the review and "Show pins" are on the page', async () => {
    const { text } = await people.admin.get('/admin/map').expect(200);
    const upload = /<div class="fl" id="photo-wrap" hidden>([\s\S]*?)<\/div>/.exec(text)?.[1] ?? '';
    assert.ok(upload.indexOf('id="f-photo-alt"') >= 0 && upload.indexOf('id="f-photo-alt"') < upload.indexOf('id="f-photo"'), 'the description comes before the file');
    assert.match(upload, /Describe this photo<small[^>]*>[^<]+<\/small><input id="f-photo-alt" maxlength="500"/);
    // §8.5 Approval, reached from Approvals (§9.3).
    assert.match(text, /<section class="areview" id="f-review" aria-labelledby="f-review-h" hidden>/);
    for (const id of ['f-live', 'f-sent', 'f-approve', 'f-note', 'f-sendback', 'f-review-err', 'f-status-note']) assert.match(text, new RegExp(`id="${id}"`), id);
    assert.match(text, />Approve<\/button>/);
    assert.match(text, />Send back with a note<\/button>/);
    assert.match(text, /<textarea id="f-note" maxlength="1000"/);
    // §9.5 "Escape closes the form first, then the panel": the way back.
    assert.match(text, /<button class="x ashow" type="button" id="showPanel" hidden>Show pins<\/button>/);
  });
});

describe('what the page hands its script (§4, §9.5)', () => {
  test('admin: may edit, publish and approve', async () => {
    const data = editorData((await people.admin.get('/admin/map').expect(200)).text);
    assert.deepEqual(
      { canEdit: data.canEdit, canPublish: data.canPublish, canApprove: data.canApprove, sendForApproval: data.sendForApproval },
      { canEdit: true, canPublish: true, canApprove: true, sendForApproval: false },
    );
    assert.deepEqual(data.bounds, { ...PUBLIC_BOUNDS });
    assert.deepEqual(data.bounds, { latMin: -12.9, latMax: -4.9, lonMin: 155, lonMax: 170.5 });
    assert.equal(data.api, '/api/admin/map-pins');
    assert.equal(data.mediaApi, '/api/admin/media');
    assert.equal(data.backHref, '/admin');
    assert.equal(data.previewHref, '/?preview=1');
    // The preview card's buttons use the public tour's own words (CMS defaults).
    assert.deepEqual(data.words, { seeProject: 'See project', metricLine: '{value} {unit} · As of {date}' });
  });

  test('editor: may edit and publish while approval is off', async () => {
    const data = editorData((await people.editor.get('/admin/map').expect(200)).text);
    assert.equal(data.canEdit, true);
    assert.equal(data.canPublish, true);
    assert.equal(data.canApprove, false, 'only admins approve (§4)');
    assert.equal(data.sendForApproval, false);
  });

  test('viewer: may look only', async () => {
    const data = editorData((await people.viewer.get('/admin/map').expect(200)).text);
    assert.equal(data.canEdit, false);
    assert.equal(data.canPublish, false);
    assert.equal(data.canApprove, false);
    assert.equal(data.sendForApproval, false);
  });

  test('"Require approval before publishing": an editor sends for approval, an admin still publishes (§4 note 1)', async (t) => {
    await setSetting('require_publish_approval', true, { id: people.admin.id });
    t.after(async () => {
      await setSetting('require_publish_approval', false, { id: people.admin.id });
      clearSettingsCache();
    });
    const editor = editorData((await people.editor.get('/admin/map').expect(200)).text);
    assert.equal(editor.canEdit, true);
    // The script offers "Published" only when canPublish and not sendForApproval.
    assert.equal(editor.sendForApproval, true, 'Published is offered only to roles that may publish');
    const admin = editorData((await people.admin.get('/admin/map').expect(200)).text);
    assert.equal(admin.canPublish, true);
    assert.equal(admin.sendForApproval, false);
  });

  test('the pins of every status, and only projects without a pin to feature (§9.5)', async () => {
    const pinned = await newProject({ lat: -8.77, lon: 160.7 });
    const free = await newProject();
    const { pin } = await createPin({ projectId: pinned.id, cardText: 'Tanks catch rain from school roofs.' }, { user: { id: people.admin.id, roles: ['admin'] } });

    const data = editorData((await people.viewer.get('/admin/map').expect(200)).text);
    const shown = data.pins.find((p) => p.id === pin.id);
    assert.ok(shown, 'the new draft pin is listed');
    assert.equal(shown.status, 'draft');
    assert.equal(shown.cardText, 'Tanks catch rain from school roofs.');
    assert.equal(shown.artKey, 'tank', 'water → tank (§9.5 defaults)');
    assert.equal(shown.span, 330);
    assert.deepEqual([shown.lat, shown.lon], [-8.77, 160.7]);
    assert.equal(typeof shown.updatedAt, 'string', 'updatedAt travels for the optimistic lock');
    assert.ok(shown.problems.some((p) => p.code === 'no_approved_entry'), 'the row can say why it is not public yet');
    assert.ok(data.projects.some((p) => p.id === free.id), 'a project without a pin can be featured');
    assert.ok(!data.projects.some((p) => p.id === pinned.id), 'a project with a pin is not offered again');
    assert.ok(data.projects.every((p) => p.hasPin === false));

    // The editor's own record for it (clean) reads the same pin.
    const r = pins.clean(shown);
    assert.equal(r.id, String(pin.id));
    assert.equal(r.desc, 'Tanks catch rain from school roofs.');
    assert.equal(pins.blocker(r), 'Waiting for a first approved field entry.');
    assert.equal(pins.statusLine(r), 'Draft · Auki area, Malaita');
  });

  test('the embedded JSON cannot close its script element', async () => {
    const { text } = await people.admin.get('/admin/map').expect(200);
    const json = /id="pin-editor-data">([\s\S]*?)<\/script>/.exec(text)[1];
    assert.doesNotMatch(json, /</);
  });
});

describe("the editor's API calls carry the CSRF header (§11.3, §15)", () => {

  test('every change sends X-CSRF-Token with the page token, and the server accepts it', async (t) => {
    const page = await people.admin.get('/admin/map').expect(200);
    const token = csrfMeta(page.text);
    assert.ok(token.length >= 20, 'the page carries the session token in <meta name="csrf-token">');
    const sent = browserFor(people.admin, token);
    t.after(() => { delete globalThis.document; delete globalThis.fetch; });

    // A pin that doesn't exist: getting past the CSRF check means the server answers
    // "not found" (404), never "refused" (403).
    const calls = [
      () => pins.removePin('999999999', new Date().toISOString()),
      () => pins.writePin('999999999', pins.clean({ id: 999999999, cardText: 'Two short sentences.', status: 'draft', lat: -9.43, lon: 159.95, updatedAt: new Date().toISOString() })),
      () => pins.restoreVersion('999999999', '1'),
      () => pins.movePin('999999999', 1),
    ];
    for (const call of calls) {
      await assert.rejects(call(), (err) => {
        assert.notEqual(err.status, 403, `refused: ${err.code}`);
        assert.equal(err.status, 404);
        assert.equal(pins.errMsg(err), 'That pin was removed elsewhere.');
        return true;
      });
    }
    const changes = sent.filter((r) => r.method !== 'get');
    assert.equal(changes.length, 4);
    for (const r of changes) {
      assert.equal(r.headers['X-CSRF-Token'], token, `${r.method.toUpperCase()} ${r.url}`);
      assert.match(r.url, /^\/api\/admin\/map-pins\//);
      assert.equal(r.headers['Content-Type'], 'application/json');
    }
  });

  test('without the token the same call is refused, in plain words', async (t) => {
    browserFor(people.admin, '');
    t.after(() => { delete globalThis.document; delete globalThis.fetch; });
    await assert.rejects(pins.removePin('999999999', null), (err) => {
      assert.equal(err.status, 403);
      assert.equal(err.code, 'csrf_failed');
      assert.equal(pins.errMsg(err), 'This page was open too long. Please reload the page and try again.');
      return true;
    });
  });

  test('a viewer may load the page but the API refuses their changes', async (t) => {
    const page = await people.viewer.get('/admin/map').expect(200);
    browserFor(people.viewer, csrfMeta(page.text));
    t.after(() => { delete globalThis.document; delete globalThis.fetch; });
    await assert.rejects(pins.movePin('1', 1), (err) => {
      assert.equal(err.status, 403);
      assert.equal(pins.errMsg(err), "This save was refused. You don't have permission to change pins.");
      return true;
    });
  });
});

describe('the editor saves through the real API (§21.2 pin flow, API half)', () => {
  test('feature a project, type coordinates, publish once it has an approved entry, then remove', async (t) => {
    const page = await people.editor.get('/admin/map').expect(200);
    browserFor(people.editor, csrfMeta(page.text));
    t.after(() => { delete globalThis.document; delete globalThis.fetch; });
    const project = await newProject();
    const data = editorData(page.text);
    const offered = data.projects.find((p) => p.id === project.id) ?? { id: project.id, name: project.name, area: 'Auki area, Malaita', focus: 'water', lat: null, lon: null, hasPin: false };

    // Feature it: the form starts from the project; typed coordinates are rounded.
    const form = pins.fromProject(offered, 1);
    Object.assign(form, { desc: 'Gutters and tanks for two schools.', lat: -8.7749, lon: 160.7051 });
    const created = await pins.writePin(null, form);
    assert.equal(created.pin.status, 'draft');
    assert.equal(created.message, 'Saved. Drafts and withdrawn pins stay off the public map.');
    const moved = await db('projects').where({ id: project.id }).first('public_lat', 'public_lon');
    assert.deepEqual([Number(moved.public_lat), Number(moved.public_lon)], [-8.77, 160.71], "the pin's point is the project's public location, at 2 decimals");

    // Publishing without an approved entry is refused in §9.5's words.
    const saved = pins.clean(created.pin);
    await assert.rejects(pins.writePin(saved.id, { ...saved, status: 'published' }), (err) => {
      assert.equal(err.status, 422);
      assert.equal(pins.errMsg(err), 'This project needs at least one approved field entry before it can go on the public map.');
      return true;
    });

    await approvedEntry(project.id);
    const fresh = pins.clean((await pins.listPins()).pins.find((p) => p.id === created.pin.id));
    const published = await pins.writePin(fresh.id, { ...fresh, status: 'published' });
    assert.equal(published.pin.status, 'published');
    assert.equal(published.message, 'Saved. The public map will update for visitors within a minute.');

    // The form it was loaded from is now stale: a second save is refused (§9.5 Conflicts).
    await assert.rejects(pins.writePin(fresh.id, { ...fresh, desc: 'Changed elsewhere.' }), (err) => {
      assert.equal(err.status, 409);
      assert.equal(pins.errMsg(err), 'Someone else changed this pin. Reload to see their version.');
      return true;
    });

    // History: every save is a version, and an earlier one can be restored as a draft.
    const { versions } = await pins.listVersions(fresh.id);
    assert.ok(versions.length >= 1);
    const live = pins.clean(published.pin);
    const restored = await pins.restoreVersion(live.id, versions[versions.length - 1].id, live.updatedAt);
    assert.equal(restored.pin.id, created.pin.id);

    // Remove: a soft delete; the project stays.
    const latest = pins.clean(restored.pin);
    const removed = await pins.removePin(latest.id, latest.updatedAt);
    assert.equal(removed.message, 'Pin removed.');
    const row = await db('map_pins').where({ id: created.pin.id }).first('deleted_at');
    assert.ok(row.deleted_at, 'soft deleted');
    assert.ok(await db('projects').where({ id: project.id }).first('id'), 'the project itself is not affected');
    await assert.rejects(pins.removePin(latest.id, latest.updatedAt), (err) => pins.errMsg(err) === 'That pin was removed elsewhere.');
  });
});

describe('"Send for approval" from the editor (§4 note 1, §9.5 Status)', () => {
  test('an editor’s save with approval required waits in Approvals and says so', async (t) => {
    await setSetting('require_publish_approval', true, { id: people.admin.id });
    t.after(async () => {
      await setSetting('require_publish_approval', false, { id: people.admin.id });
      clearSettingsCache();
    });
    const page = await people.editor.get('/admin/map').expect(200);
    browserFor(people.editor, csrfMeta(page.text));
    t.after(() => { delete globalThis.document; delete globalThis.fetch; });
    const project = await newProject({ lat: -10.45, lon: 161.92 });
    await approvedEntry(project.id);
    const form = pins.fromProject({ id: project.id, name: project.name, area: 'Auki area, Malaita', focus: 'water', lat: -10.45, lon: 161.92, hasApprovedEntry: true }, 1);
    form.desc = 'Two schools now keep rainwater through the dry months.';
    form.status = 'in_review';
    const res = await pins.writePin(null, form);
    assert.equal(res.message, 'Sent for approval.');
    const r = pins.clean(res.pin);
    assert.equal(r.status, 'in_review');
    assert.equal(r.waiting, true);
    assert.equal(pins.statusLine(r), 'Waiting for approval · Auki area, Malaita');
  });
});

describe('the review an admin opens from Approvals (§8.5, §9.3)', () => {
  test('?pin=<id> names the pin to open; anything but a plain id is ignored', () => {
    assert.equal(pins.pinFromQuery('?pin=4'), '4');
    assert.equal(pins.pinFromQuery('?x=1&pin=123'), '123');
    for (const q of ['', '?pin=', '?pin=0', '?pin=-4', '?pin=4abc', '?pin=1e3', '?pin=%3Cscript%3E', '?pin=12345678901234567', undefined]) {
      assert.equal(pins.pinFromQuery(q), null, String(q));
    }
  });

  test('send back with a note, the editor sees the note, then Approve publishes what was sent', async (t) => {
    await setSetting('require_publish_approval', true, { id: people.admin.id });
    t.after(async () => {
      await setSetting('require_publish_approval', false, { id: people.admin.id });
      clearSettingsCache();
    });
    t.after(() => { delete globalThis.document; delete globalThis.fetch; });
    const project = await newProject({ lat: -9.43, lon: 159.95 });
    await approvedEntry(project.id);

    // The editor's Publish is "Send for approval" (§4 note 1).
    let page = await people.editor.get('/admin/map').expect(200);
    browserFor(people.editor, csrfMeta(page.text));
    const form = pins.fromProject({ id: project.id, name: project.name, area: 'Auki area, Malaita', focus: 'water', lat: -9.43, lon: 159.95, hasApprovedEntry: true }, 1);
    Object.assign(form, { desc: 'Rain tanks for the clinic and the school.', status: 'published' });
    const sent = pins.clean((await pins.writePin(null, form)).pin);
    assert.equal(sent.waiting, true);
    assert.equal(sent.approvalRequestedBy.length > 0, true, 'who sent it travels with the pin');
    assert.ok(sent.approvalRequestedAt, 'and when');

    // Approvals links the row to the editor with ?pin=; the page opens for the admin and
    // hands over the pin with what the review needs.
    const href = `/admin/map?pin=${sent.id}`;
    page = await people.admin.get(href).expect(200);
    const data = editorData(page.text);
    assert.equal(data.canApprove, true);
    const listed = pins.clean(data.pins.find((p) => String(p.id) === sent.id));
    assert.equal(listed.waiting, true);
    assert.equal(listed.live, null, 'never published: no live card yet');
    assert.equal(listed.desc, 'Rain tanks for the clinic and the school.');

    // Send back: the note is required, then it waits for the editor.
    browserFor(people.admin, csrfMeta(page.text));
    await assert.rejects(pins.sendBack(sent.id, '   '), (err) => {
      assert.equal(err.status, 400);
      return true;
    });
    const back = pins.clean((await pins.sendBack(sent.id, 'Say which school, please.')).pin);
    assert.equal(back.waiting, false);
    assert.equal(back.status, 'draft');
    assert.equal(back.approvalNote, 'Say which school, please.');
    // Nothing waits any more, so a second send-back says so in plain words.
    await assert.rejects(pins.sendBack(sent.id, 'Again.'), (err) => {
      assert.equal(err.status, 409);
      assert.equal(pins.errMsg(err), 'This pin isn’t waiting for approval any more.');
      return true;
    });

    // The editor opens the pin and reads the note; changing it and sending it again
    // clears the note and puts it back in Approvals.
    page = await people.editor.get('/admin/map').expect(200);
    const mine = pins.clean(editorData(page.text).pins.find((p) => String(p.id) === sent.id));
    assert.equal(mine.approvalNote, 'Say which school, please.');
    browserFor(people.editor, csrfMeta(page.text));
    const again = pins.clean((await pins.writePin(mine.id, { ...mine, desc: 'Rain tanks for the Auki clinic and school.', status: 'in_review' })).pin);
    assert.equal(again.waiting, true);
    assert.equal(again.approvalNote, '');

    // Approve carries the updatedAt the review opened with: a stale review is refused.
    page = await people.admin.get(href).expect(200);
    browserFor(people.admin, csrfMeta(page.text));
    await assert.rejects(pins.approvePin(again.id, sent.updatedAt), (err) => {
      assert.equal(err.status, 409);
      assert.equal(pins.errMsg(err), 'Someone else changed this pin. Reload to see their version.');
      return true;
    });
    const review = pins.clean(editorData(page.text).pins.find((p) => String(p.id) === sent.id));
    const approved = await pins.approvePin(review.id, review.updatedAt);
    const live = pins.clean(approved.pin);
    assert.equal(live.status, 'published');
    assert.equal(live.waiting, false);
    assert.deepEqual(live.live, { title: '', desc: 'Rain tanks for the Auki clinic and school.', art: 'tank', photo: '' }, 'the live card is now the copy that was sent');
    const row = await db('map_pins').where({ id: Number(sent.id) }).first('approval_requested_at', 'published_by');
    assert.equal(row.approval_requested_at, null);
    assert.equal(row.published_by, people.admin.id);
  });

  test('a live pin with changes waiting carries its live card beside the draft', async (t) => {
    await setSetting('require_publish_approval', true, { id: people.admin.id });
    t.after(async () => {
      await setSetting('require_publish_approval', false, { id: people.admin.id });
      clearSettingsCache();
    });
    const project = await newProject({ lat: -9.43, lon: 159.96 });
    await approvedEntry(project.id);
    const admin = { user: { id: people.admin.id, roles: ['admin'] } };
    const { pin } = await createPin({ projectId: project.id, cardText: 'The live words.', status: 'published' }, admin);
    const { updatePin } = await import('../../src/services/pins.js');
    await updatePin(pin.id, { cardText: 'The new words.', status: 'published', updatedAt: new Date(pin.updatedAt).toISOString() }, { user: { id: people.editor.id, roles: ['editor'] } });
    const data = editorData((await people.admin.get(`/admin/map?pin=${pin.id}`).expect(200)).text);
    const r = pins.clean(data.pins.find((p) => p.id === pin.id));
    assert.equal(r.status, 'published');
    assert.equal(r.waiting, true);
    assert.equal(r.live.desc, 'The live words.');
    assert.equal(r.desc, 'The new words.');
    assert.equal(pins.statusLine(r), 'Published, changes waiting for approval · Auki area, Malaita');
  });
});

describe('a text-only save leaves the project’s location alone (§9.5 "Its location is the project’s public location")', () => {
  test('someone moves the project in Projects while the pin form is open; the pin save keeps their move', async (t) => {
    const project = await newProject({ lat: -10.45, lon: 161.92 });
    const { pin } = await createPin({ projectId: project.id, cardText: 'First words.' }, { user: { id: people.admin.id, roles: ['admin'] } });
    const page = await people.editor.get('/admin/map').expect(200);
    const loaded = pins.clean(editorData(page.text).pins.find((p) => p.id === pin.id));
    // The Projects form's change, which doesn't touch the pin row.
    await db('projects').where({ id: project.id }).update({ public_lat: -10.4, public_lon: 161.8 });
    browserFor(people.editor, csrfMeta(page.text));
    t.after(() => { delete globalThis.document; delete globalThis.fetch; });
    const saved = await pins.writePin(loaded.id, { ...loaded, desc: 'Only the text changed in this form.' });
    assert.equal(saved.pin.cardText, 'Only the text changed in this form.');
    const row = await db('projects').where({ id: project.id }).first('public_lat', 'public_lon');
    assert.deepEqual([Number(row.public_lat), Number(row.public_lon)], [-10.4, 161.8]);
  });
});

describe('errMsg: HTTP answers become the prototype’s plain messages (porting map)', () => {
  const e = (status, code = '', serverMessage) => Object.assign(new pins.PinApiError(status, code), serverMessage ? { serverMessage } : {});
  test('403, 409 and everything else', () => {
    assert.equal(pins.errMsg(e(403, 'forbidden')), "This save was refused. You don't have permission to change pins.");
    assert.equal(pins.errMsg(e(409, 'stale_update')), 'Someone else changed this pin. Reload to see their version.');
    assert.equal(pins.errMsg(e(500)), "That didn't save. Check your connection and try again.");
    assert.equal(pins.errMsg(e(0, 'network')), "That didn't save. Check your connection and try again.");
    assert.equal(pins.errMsg(null), "That didn't save. Check your connection and try again.");
  });
  test('a clash that isn’t a stale form, and an approval rule, keep the server’s words', () => {
    const featured = 'This project already has a pin. Open it from the list to change it.';
    assert.equal(pins.errMsg(e(409, 'already_featured', featured)), featured);
    assert.equal(pins.errMsg(e(409, 'stale_update', 'anything')), 'Someone else changed this pin. Reload to see their version.');
    const order = 'While “Require approval before publishing” is on, only an admin can change the order of pins on the public map.';
    assert.equal(pins.errMsg(e(403, 'approval_required', order)), order);
    assert.equal(pins.errMsg(e(403, 'forbidden', 'You don’t have permission to change pins.')), "This save was refused. You don't have permission to change pins.");
  });
  test('removed elsewhere, and the server’s own validation sentence', () => {
    assert.equal(pins.errMsg(e(404, 'not_found')), 'That pin was removed elsewhere.');
    const msg = 'This project needs at least one approved field entry before it can go on the public map.';
    assert.equal(pins.errMsg(e(422, 'no_approved_entry', msg)), msg);
  });
});

describe('the form record (prototype recOf) rounds and clamps before it is sent', () => {
  test('2 decimals, nulls for empty title and no chosen photo', () => {
    const r = pins.clean({ id: 5, projectId: 7, cardTitle: '', cardText: 'Text.', span: 330, artKey: 'tank', status: 'draft', lat: -9.5, lon: 160.1, focus: 'water' });
    Object.assign(r, { lat: -9.4349, lon: 159.9551 });
    const body = pins.recOf(r);
    assert.deepEqual(body, { cardTitle: null, cardText: 'Text.', span: 330, artKey: 'tank', photoMediaId: null, photoConsentConfirmed: false, status: 'draft', lat: -9.43, lon: 159.96, fromLat: -9.5, fromLon: 160.1 });
  });
  test('the point is sent only when this form moved it, so a text-only save never puts back an old location', () => {
    const r = pins.clean({ id: 5, projectId: 7, cardText: 'Text.', lat: -10.45, lon: 161.92, focus: 'water' });
    assert.equal(pins.moved(r), false);
    assert.equal('lat' in pins.recOf({ ...r, desc: 'Only the text changed.' }), false);
    // Dragged away and back to the same rounded point: still not a move.
    assert.equal('lat' in pins.recOf({ ...r, lat: -10.4501, lon: 161.9199 }), false);
    assert.deepEqual(pins.recOf({ ...r, lon: 161.93 }).lon, 161.93);
    assert.deepEqual(pins.recOf({ ...r, lon: 161.93 }).lat, -10.45, 'a move sends both values');
    // …and where it started, so the server can refuse it if the project moved meanwhile.
    assert.deepEqual([pins.recOf({ ...r, lon: 161.93 }).fromLat, pins.recOf({ ...r, lon: 161.93 }).fromLon], [-10.45, 161.92]);
    assert.equal('fromLat' in pins.recOf({ ...r, desc: 'Only the text changed.' }), false);
    // A form that loaded no point sends the one it was given, and no starting point.
    const fresh = pins.fromProject({ id: 3, name: 'School tanks', focus: 'water', lat: null, lon: null }, 1);
    assert.deepEqual(pins.recOf({ ...fresh, lat: -8.77, lon: 160.7 }).lat, -8.77);
    assert.equal('fromLat' in pins.recOf({ ...fresh, lat: -8.77, lon: 160.7 }), false);
  });
  test('out-of-bounds coordinates are not placed, so the form asks for a location', () => {
    const r = pins.clean({ lat: -13.5, lon: 150, cardText: 'Text.' });
    assert.equal(pins.placed(r), false);
    // Nothing is sent, so an unplaced form never moves its project.
    assert.equal('lat' in pins.recOf(r), false);
    assert.equal('lon' in pins.recOf(r), false);
  });
  test('a new pin starts from its project: art from the focus area, span 330, draft (§9.5)', () => {
    for (const [focus, art] of Object.entries({ edu: 'solar', water: 'tank', shelter: 'house', jobs: 'bakery' })) {
      const r = pins.fromProject({ id: 3, name: 'School tanks', focus, area: 'Auki area, Malaita', lat: -8.77, lon: 160.7, hasPin: false }, 4);
      assert.equal(r.art, art);
      assert.equal(r.span, 330);
      assert.equal(r.status, 'draft');
      assert.equal(r.order, 4);
      assert.equal(r.projectId, 3);
      assert.equal(r.name, 'School tanks');
      assert.equal(pins.placed(r), true);
    }
  });
  test('a consent tick belongs to a chosen photo: no photo, no tick sent', () => {
    const r = pins.clean({ cardText: 'Text.', photoConsentConfirmed: true });
    assert.equal(pins.recOf(r).photoConsentConfirmed, false);
  });
});
