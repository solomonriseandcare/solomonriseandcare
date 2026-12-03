// The one Website screen (brief §2.4; DECISIONS "Website editor"): its page list, the
// page in edit mode with its parts marked, the redirects from every removed Website
// screen (brief §2.13), and Projects on the website (switches, card text, tour order).
//
// How the editor works: the Website screen shows the real public page in an iframe
// with ?edit=1, which makes the page mark each editable part (data-cms-part). Clicking
// a part opens its fields in the side panel, saved through the versions service; Publish
// makes the drafts live. ?preview=1 shows the drafts as visitors will see them.
// Set-up: createTestApp with the demo seed (so there are projects and pins), the CMS
// registry synced, and one ready session per role from signedInCookie. Some checks
// call the editor's services (website-editor.js, project-website.js) directly.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const cms = await import('../../src/services/cms.js');
const { websiteViews, registryCoverage, siteCheck, adminHrefForBlock } = await import('../../src/services/website-editor.js');
const { listWebsiteProjects } = await import('../../src/services/project-website.js');

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, get: (url) => request.get(url).set('Cookie', cookie) };
}
const people = {};

before(async () => {
  await cms.syncRegistry();
  for (const role of ['admin', 'editor', 'viewer', 'field']) people[role] = await session([role]);
});

// The list on the left is built from the CMS registry and the site's real pages, and
// the tests prove they agree both ways: every registry page is editable somewhere, and
// every page the site serves is in the list.
describe('the page list', () => {
  test('the brief’s order: Projects on the website, every public page, Header & footer, then other words', async () => {
    const views = await websiteViews();
    const labels = views.map((v) => v.label);
    assert.equal(labels[0], 'Projects on the website');
    const pages = views.filter((v) => v.group === 'pages').map((v) => v.label);
    const fixed = pages.filter((l) => !l.startsWith('Our work:'));
    // No Reports and documents: its documents and words are Accountability's (DECISIONS §152).
    assert.deepEqual(fixed, ['Home', 'About', 'Our impact', 'Accountability', 'Get involved', 'Donate', 'Contact', 'University board', 'Privacy', 'Accessibility']);
    assert.equal(pages.filter((l) => l.startsWith('Our work:')).length, await db('pillars').count({ n: '*' }).first().then((r) => Number(r.n)));
    assert.deepEqual(views.filter((v) => v.group === 'every-page').map((v) => v.label), ['Header & footer']);
    assert.deepEqual(views.filter((v) => v.group === 'other').map((v) => v.label), ['A project’s page', 'A business’s page', 'Error messages', 'Staff sign-in']);
    assert.deepEqual(registryCoverage(), [], 'every registry page is edited somewhere');
    assert.deepEqual((await siteCheck()).problems, [], 'every page the site serves is in the list');
    assert.equal(await adminHrefForBlock('about.mission.heading'), '/admin/website?page=about');
    assert.equal(await adminHrefForBlock('global.footer.email'), '/admin/website?page=header-footer');
  });

  test('a page the site serves but the list misses is reported', async () => {
    const [{ id }] = await db('pillars').insert({ key: 'test_pillar', name: 'Test pillar', page_slug: 'test-pillar', sort_order: 99 }).returning('id');
    try {
      const views = await websiteViews();
      assert.ok(views.some((v) => v.path === '/our-work/test-pillar'), 'a new pillar page appears in the list');
    } finally {
      await db('pillars').where({ id }).delete();
    }
  });
});

describe('the screen', () => {
  test('admins, editors and viewers open it; field accounts can’t; visitors sign in', async () => {
    for (const role of ['admin', 'editor', 'viewer']) await people[role].get('/admin/website').expect(200);
    await people.field.get('/admin/website').expect(403);
    const visitor = await request.get('/admin/website');
    assert.ok([302, 303].includes(visitor.status));
    assert.match(visitor.headers.location, /^\/login/);
  });

  test('three columns: the page list, the page in edit mode, the panel; Publish only for those who may', async () => {
    const res = await people.editor.get('/admin/website?page=about').expect(200);
    const doc = parse(res.text);
    const nav = doc.querySelector('nav[aria-label="Website pages"]');
    assert.equal(nav.querySelector('a[aria-current="page"]').getAttribute('href'), '/admin/website?page=about');
    assert.equal(doc.querySelector('iframe[data-editor-frame]').getAttribute('src'), '/about?edit=1');
    assert.ok(doc.querySelector('[data-editor-publish]'));
    assert.ok(doc.querySelector('[data-editor-preview]'));
    assert.ok(doc.querySelector('[data-editor-unpublished]'));
    assert.ok(doc.querySelector('[data-editor-panel]'));
    const data = JSON.parse(doc.querySelector('#site-editor-data').text);
    assert.equal(data.previewSrc, '/about?preview=1&ribbon=0');
    // CSP: no inline style attributes or inline scripts (the JSON data block is not script).
    assert.doesNotMatch(res.text, /\sstyle="/);
    for (const s of doc.querySelectorAll('script')) assert.ok(s.getAttribute('src') || s.getAttribute('type') === 'application/json');

    const viewer = parse((await people.viewer.get('/admin/website?page=about').expect(200)).text);
    assert.equal(viewer.querySelector('[data-editor-publish]'), null, 'viewers get no Publish');
    assert.equal(viewer.querySelector('iframe[data-editor-frame]').getAttribute('src'), '/about?preview=1');
    // A viewer's panel doesn't say Edit: they can change nothing (F-22).
    assert.equal(viewer.querySelector('#editor-panel-title').text, 'Where it comes from');
    assert.equal(doc.querySelector('#editor-panel-title').text, 'Edit');

    const chrome = parse((await people.editor.get('/admin/website?page=header-footer').expect(200)).text);
    assert.equal(chrome.querySelector('iframe[data-editor-frame]').getAttribute('src'), '/accessibility?edit=1&chrome=1');
    const words = parse((await people.editor.get('/admin/website?page=errors').expect(200)).text);
    assert.ok(words.querySelector('[data-words-canvas]'));
  });

  test('older names open the right page; unknown pages go back to the list; ?block= opens its page', async () => {
    assert.equal((await people.editor.get('/admin/website?page=About').expect(301)).headers.location, '/admin/website?page=about');
    assert.equal((await people.editor.get(`/admin/website?page=${encodeURIComponent('Privacy policy')}`).expect(301)).headers.location, '/admin/website?page=privacy');
    assert.equal((await people.editor.get('/admin/website?page=nope').expect(303)).headers.location, '/admin/website');
    assert.equal((await people.editor.get('/admin/website?block=about.mission.heading').expect(303)).headers.location, '/admin/website?page=about');
  });

  test('every removed Website address answers 301 to its new place (brief §2.13)', async () => {
    const rows = [
      // An old page name is kept (central table, keepQuery page); the editor then turns
      // the name into its view (checked below).
      ['/admin/website/edit?page=About', '/admin/website?page=About'],
      ['/admin/website/text', '/admin/website'],
      ['/admin/website/text?page=Donate', '/admin/website?page=Donate'],
      ['/admin/website/shared', '/admin/website'],
      ['/admin/website/data-driven', '/admin/website'],
      ['/admin/website/retired', '/admin/website'],
      ['/admin/website/review', '/admin/website'],
      ['/admin/website/navigation', '/admin/website?page=header-footer'],
      ['/admin/website/brand', '/admin/website?page=header-footer'],
      ['/admin/media', '/admin/website'],
      ['/admin/media/upload', '/admin/website'],
      ['/admin/media/0b5c2a1e-0000-4000-8000-000000000000/delete', '/admin/website'],
      ['/admin/map', '/admin/website?page=projects'],
    ];
    for (const [from, to] of rows) {
      const res = await people.viewer.get(from).expect(301);
      assert.equal(res.headers.location, to, from);
      const visitor = await request.get(from);
      assert.notEqual(visitor.status, 301, `${from}: visitors sign in first`);
    }
    // R-DOCS: Reports & documents is a live screen again (web-docs requests 9): View only
    // reads it and its read-only form; a document's own address goes to its row.
    await people.viewer.get('/admin/website/documents').expect(200);
    await people.viewer.get('/admin/website/documents/new').expect(200);
    await people.admin.get('/admin/website/documents/new').expect(200);
    assert.equal((await people.viewer.get('/admin/website/documents/12').expect(303)).headers.location, '/admin/website/documents#doc-12');
    assert.equal((await people.viewer.get('/admin/website?page=About').expect(301)).headers.location, '/admin/website?page=about');
    assert.equal((await people.viewer.get('/admin/website?page=Donate').expect(301)).headers.location, '/admin/website?page=donate');
    // Removed forms are gone, not redirected.
    await request.post('/admin/website/review/approve').set('Cookie', people.admin.cookie).type('form').send({ _csrf: people.admin.csrf }).expect(404);
  });

  test('links from elsewhere (Activity) name the new places, not the removed screens', async () => {
    const { describeItem } = await import('../../src/services/activity.js');
    const block = await db('content_blocks').where({ key: 'about.mission.heading' }).first('id');
    const item = await describeItem('content_block', String(block.id));
    assert.equal(item.href, '/admin/website?block=about.mission.heading');
    assert.equal((await people.editor.get(item.href).expect(303)).headers.location, '/admin/website?page=about');
  });
});

// Edit and preview mode add data-cms-part markers so the editor knows what was
// clicked; the public page must carry none (they would be noise for visitors and
// search engines).
describe('parts of a page (amendment I1)', () => {
  test('edit and preview mark each element with its part (one block or one list); the public page does not', async () => {
    const edit = (await people.editor.get('/about?edit=1').expect(200)).text;
    // A heading is its own part, named by its label, with its section as context.
    assert.match(edit, /data-cms-key="about\.mission\.heading"[^>]*data-cms-part="block:about\.mission\.heading" data-cms-part-label="Section heading" data-cms-part-section="About\|Our mission"/);
    assert.match(edit, /data-cms-key="about\.mission\.body"[^>]*data-cms-part="block:about\.mission\.body"/);
    assert.doesNotMatch(edit, /data-cms-part="section:/);
    assert.match(edit, /data-cms-part="list:about\.board\.members"/);
    assert.match((await people.viewer.get('/about?preview=1').expect(200)).text, /data-cms-part="block:about\.mission\.heading"/);
    cms.clearCache();
    assert.doesNotMatch((await request.get('/about').expect(200)).text, /data-cms-part/);
  });

  test('a part opens as all its fields, in the page’s order; an unknown one is a 404', async () => {
    const res = await people.viewer.get(`/api/admin/content/section?page=About&section=${encodeURIComponent('Our mission')}`).expect(200);
    assert.deepEqual(res.body.blocks.map((b) => b.key).slice(0, 2), ['about.mission.heading', 'about.mission.body']);
    assert.deepEqual(res.body.alsoOn, ['About']);
    const form = await people.viewer.get(`/api/admin/content/section?page=${encodeURIComponent('Message form (used on many pages)')}&section=Form`).expect(200);
    assert.ok(form.body.alsoOn.includes('Contact') && form.body.alsoOn.includes('Donate'));
    await people.viewer.get('/api/admin/content/section?page=About&section=Nope').expect(404);
  });

  test('Preview without the Draft ribbon is the page exactly as it will be', async () => {
    const row = await db('content_blocks').where({ key: 'about.mission.heading' }).first('id');
    const versions = await import('../../src/services/versions.js');
    await versions.saveDraft('content_block', row.id, { textValue: 'Our mission, soon' }, { user: { id: people.editor.id } });
    try {
      const withRibbon = (await people.editor.get('/about?preview=1').expect(200)).text;
      assert.match(withRibbon, /class="draft-ribbon"/);
      const clean = (await people.editor.get('/about?preview=1&ribbon=0').expect(200)).text;
      assert.doesNotMatch(clean, /class="draft-ribbon"/);
      assert.match(clean, /Our mission, soon/);
    } finally {
      await versions.discardDraft('content_block', row.id);
    }
  });
});

// Projects on the website: one form saves every row's switches and card text.
// rowFields() builds one row's fields as the form posts them, including the
// updatedAt it was drawn from, so a stale row is refused rather than overwriting.
describe('Projects on the website', () => {
  const post = (who, body) => request.post('/admin/website/projects').set('Cookie', who.cookie).type('form').send({ _csrf: who.csrf, ...body });
  const rowFields = (p, over = {}) => {
    const v = { show: p.showOnWebsite, map: p.onMap, cardText: p.cardText, ...over };
    const out = { [`rows[${p.id}][present]`]: '1', [`rows[${p.id}][updatedAt]`]: new Date(p.updatedAt).toISOString(), [`rows[${p.id}][cardText]`]: v.cardText };
    if (v.show) out[`rows[${p.id}][show]`] = '1';
    if (v.map) out[`rows[${p.id}][map]`] = '1';
    return out;
  };

  test('the table and the map order, from the same service as each project’s Website section', async () => {
    const projects = await listWebsiteProjects();
    const res = parse((await people.viewer.get('/admin/website?page=projects').expect(200)).text);
    assert.equal(res.querySelectorAll('tr[data-project-row]').length, projects.length);
    assert.equal(res.querySelectorAll('.web-order__stop').length, projects.filter((p) => p.onMap).length);
    assert.ok(res.querySelectorAll('input.switch').every((i) => i.hasAttribute('disabled')), 'viewers can’t switch');
    assert.equal(res.querySelector('button[form="projects-form"]'), null);
  });

  test('Save turns Show on website off and on, live at once', async () => {
    const [p] = await listWebsiteProjects();
    await post(people.editor, rowFields(p, { show: false, map: false })).expect(303);
    let now = (await listWebsiteProjects()).find((x) => x.id === p.id);
    assert.equal(now.showOnWebsite, false);
    assert.equal(now.onMap, false, 'off the map too');
    assert.ok(await db('audit_log').where({ action: 'project.update', entity_id: String(p.id) }).whereRaw("after->>'is_published' = 'false'").first('id'));
    await post(people.editor, rowFields(now, { show: true, map: true, cardText: p.cardText })).expect(303);
    now = (await listWebsiteProjects()).find((x) => x.id === p.id);
    assert.equal(now.showOnWebsite, true);
    assert.equal(now.onMap, true);
  });

  // All rows are saved together or not at all: one bad row (here a map pin without
  // card text) refuses the whole form, so the table never ends up half saved.
  test('On the map needs card text; nothing is saved while any row has a problem', async () => {
    const [p, q] = (await listWebsiteProjects()).filter((x) => x.onMap);
    const res = await post(people.editor, { ...rowFields(p, { cardText: '' }), ...rowFields(q, { show: false, map: false }) }).expect(422);
    assert.match(res.text, /Add the map card text/);
    const now = await listWebsiteProjects();
    assert.equal(now.find((x) => x.id === q.id).showOnWebsite, true, 'the other row was not saved either');
  });

  test('a project without an approved entry goes on the map at once, hidden publicly until one is approved (one Featured behaviour with the project page)', async () => {
    const [focus] = await db('focus_areas').orderBy('id').limit(1).select('id');
    const [type] = await db('project_types').orderBy('id').limit(1).select('id');
    const province = await db('provinces').orderBy('id').first('id');
    const [{ id }] = await db('projects').insert({ slug: 'no-entries-yet', name: 'No entries yet', project_type_id: type.id, focus_area_id: focus.id, province_id: province.id, area_label: 'Somewhere', status: 'active', start_date: '2026-01-05', is_published: true, public_lat: -9.4, public_lon: 160 }).returning('id');
    let p = (await listWebsiteProjects()).find((x) => x.id === id);
    assert.deepEqual(p.mapBlockers, []);
    assert.equal(p.waitingForEntry, true);
    await post(people.editor, rowFields(p, { map: true, cardText: 'A sentence.' })).expect(303);
    p = (await listWebsiteProjects()).find((x) => x.id === id);
    assert.equal(p.onMap, true, 'published at once, as the project page’s Featured switch does');
    const pins = (await request.get('/api/public/map-pins').expect(200)).body.features;
    assert.ok(!pins.some((f) => f.properties.id === p.pinId), 'kept off the public map until an approved entry');
    const page = parse((await people.editor.get('/admin/website?page=projects').expect(200)).text);
    assert.match(page.querySelector(`#wait-${id}`).text, /Hidden on the public map until it has an approved entry/);
    // A project with no place on the map still can't go on it.
    await db('projects').where({ id }).update({ public_lat: null, public_lon: null });
    const [unplaced] = (await listWebsiteProjects()).filter((x) => x.id === id);
    assert.deepEqual(unplaced.mapBlockers, ['Needs a map location first (in the project’s Location)']);
  });

  test('Move up / Move down (the keyboard way to drag) changes the tour order', async () => {
    const stops = (await listWebsiteProjects()).filter((p) => p.onMap).sort((a, b) => a.tourOrder - b.tourOrder);
    const order = stops.map((p) => p.pinId);
    const res = await post(people.editor, { order, move: `${order[0]}:down` }).expect(303);
    assert.equal(res.headers.location, '/admin/website?page=projects');
    const after = (await listWebsiteProjects()).filter((p) => p.onMap).sort((a, b) => a.tourOrder - b.tourOrder).map((p) => p.pinId);
    assert.deepEqual(after.slice(0, 2), [order[1], order[0]]);
  });

  test('viewers can’t save; the form needs its CSRF token', async () => {
    await post(people.viewer, { order: [] }).expect(403);
    await request.post('/admin/website/projects').set('Cookie', people.editor.cookie).type('form').send({ order: [] }).expect(403);
  });
});
