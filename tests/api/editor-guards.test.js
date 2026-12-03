// The Website editor sees only the Website (final polish D4, R23; Clint and Jaemin:
// "Website editor should only be able to see the website tab and edit the website. All
// the other tabs should just be blocked out so they can't click those").
//
// Like route-guards.test.js this walks every route app.js mounts, so a route added later
// is checked the day it is added: a Website editor gets 403 from every /admin and
// /api/admin route except the explicit allowlist below (the Website, their own Settings
// tabs, the Admin guide, and /admin, which sends them to the Website). Then the parts a
// walk with placeholder ids cannot reach: the content API refusing the words of emails
// (emails.*), the media rule for a field photo before it is approved, and the weekly
// summary.

// How the walk works: tests/helpers/routes.js inventory() reads every route Express has
// mounted (method and path, with its handler chain). Each admin route is called as a
// Website editor with placeholder ids (sample() turns :id into 1), with the CSRF token
// so a 403 can only come from the role guard. GUARD_INFO, which requireCan and
// requireRole attach to their middleware, tells the test what each route's own guard
// asks for, so admin-only routes inside an allowlisted area are walked as refusals too.
//
// Set-up: one database (plain seed, CMS registry synced); an editor and an admin session
// from signedInCookie(). What a failure usually means: a new admin route was added
// without a guard, or with one a Website editor passes. Add the guard, or, if editors
// should use it, add an allowlist entry with its reason.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';
import { inventory, sample } from '../helpers/routes.js';

const { app, request, db } = await createTestApp();
const { LEGACY_HANDLER } = await import('../../src/admin/redirects.js');
const { can, hasRole } = await import('../../src/middleware/roles.js');
const { GUARD_INFO } = await import('../../src/middleware/auth.js');
const { NOTIFY_KINDS } = await import('../../src/services/preferences.js');
const cms = await import('../../src/services/cms.js');
const { REGISTRY } = await import('../../src/content/registry.js');
await cms.syncRegistry();

/**
 * What a Website editor may reach (D4: "A Website editor sees: Website, their own
 * Settings tabs (Your account, Notifications, Display) and the Admin guide"). Each entry
 * matches `METHOD /path` and needs a reason; a stale entry fails.
 */
// Each entry is a regular expression over "METHOD /path".
const EDITOR_ALLOWLIST = [
  { match: /^GET \/admin$/, reason: 'sends a Website editor to the Website (303), the Dashboard is not theirs' },
  { match: /^(GET|POST) \/admin\/website(\/.*)?$/, reason: 'the Website area (website.view/edit/publish)' },
  { match: /^[A-Z]+ \/api\/admin\/content(-lists)?(\/.*)?$/, reason: 'the Website editor’s words API (emails.* refused below)' },
  { match: /^[A-Z]+ \/api\/admin\/media(\/.*)?$/, reason: 'the Website’s photos and files' },
  { match: /^[A-Z]+ \/api\/admin\/documents(\/.*)?$/, reason: 'the Website’s reports and documents' },
  { match: /^(GET|POST) \/admin\/settings$/, reason: 'Settings → Your account' },
  { match: /^(GET|POST) \/admin\/settings\/account(\/.*)?$/, reason: 'their own password, code app, recovery codes and sessions' },
  { match: /^(GET|POST) \/admin\/settings\/(notifications|display)$/, reason: 'their own Notifications and Display tabs' },
  { match: /^GET \/admin\/guide(\/.*)?$/, reason: 'the Admin guide' },
];

/**
 * Inside the allowlisted areas, but refused all the same (admins only). Every entry must
 * be a mounted route ("not mounted" otherwise), so a renamed route cannot drop out of
 * the walk unnoticed. Beyond these, any allowlisted route whose own guard asks for more
 * than a Website editor has is walked as a refusal too (guardRefusesEditor below).
 */
const MUST_REFUSE = [
  { method: 'POST', path: '/admin/website/key-figures', reason: 'the three impact numbers are settings.manage (D4)' },
  { method: 'POST', path: '/admin/website/example-projects', reason: 'the example-projects switch is settings.manage (R56, D4)' },
];
/**
 * MUST_REFUSE routes the web lane adds, not mounted on fp/team. Once a branch mounts one
 * the test fails and asks for it to be removed here: integration empties this list.
 */
const NOT_MOUNTED_ON_THIS_BRANCH = [];

/**
 * Routes another lane guards (D4: "each done by the lane that owns the file"). Until
 * that lane is merged they still take website.publish alone. When one of them answers
 * 403 the test below fails and asks for it to be removed here: integration (which
 * merges this lane last) empties this list.
 */
// Emptied at integration: inbox's email routes and projects' story and business routes
// carry their own guards since those lanes merged (D4).
const PENDING_OTHER_LANES = [];

const routes = inventory(app);
const label = (r) => `${r.method} ${r.path}`;
const isApi = (r) => r.path.startsWith('/api/');
const legacy = (r) => r.handles.some((h) => h[LEGACY_HANDLER]);
const allowed = (r) => EDITOR_ALLOWLIST.some((a) => a.match.test(label(r)));
const EDITOR = { roles: ['editor'] };
/** The route's own guard (requireCan, requireAnyCan, requireRole) refuses a Website editor. */
const guardRefusesEditor = (r) =>
  r.handles.some((h) => {
    const g = h[GUARD_INFO];
    if (!g) return false;
    if (g.roles) return !hasRole(EDITOR, ...g.roles);
    return g.any ? !g.capabilities.some((c) => can(EDITOR, c)) : !g.capabilities.every((c) => can(EDITOR, c));
  });
const mustRefuse = (r) => MUST_REFUSE.some((m) => m.method === r.method && m.path === r.path) || guardRefusesEditor(r);
const pending = (r) => PENDING_OTHER_LANES.some((p) => p.method === r.method && p.path === r.path);
const adminRoutes = routes.filter((r) => /^\/(api\/)?admin(\/|$)/.test(r.path) && !legacy(r));

// Runs fn over the items six at a time (fast, without opening hundreds of requests at
// once) and collects the failure messages it returns.
async function each(items, fn, width = 6) {
  const failures = [];
  for (let i = 0; i < items.length; i += width) {
    const batch = await Promise.all(items.slice(i, i + width).map(async (item) => fn(item)));
    failures.push(...batch.filter(Boolean));
  }
  return failures;
}

/** A signed-in session with these roles: a client that sends its cookie, and its token. */
async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  const client = {};
  for (const m of ['get', 'post', 'put', 'patch', 'delete']) client[m] = (url) => request[m](url).set('Cookie', cookie);
  return { id, client, token: res.body.csrfToken, cookie };
}

/** A placeholder address, with a real table and download kind so Data's own 404 for
 * an unknown one does not hide its guard. */
// (:table and :kind get real values so Data's own 404 does not answer before its guard.)
const urlFor = (path) => sample(path.replace(':table', 'projects').replace(':kind', 'projects'));

function send(s, route) {
  const req = s.client[route.method.toLowerCase()](urlFor(route.path));
  if (route.method === 'GET') return req;
  if (isApi(route)) return req.set('X-CSRF-Token', s.token).set('Content-Type', 'application/json').send('{}');
  return req.type('form').send({ _csrf: s.token });
}

const editor = await session(['editor']);
const admin = await session(['admin']);

// The walk itself, plus guards on the lists (each allowlist entry must still match a
// route, so a stale entry cannot quietly widen access).
describe('a Website editor walking every admin route (D4)', () => {
  test('the allowlist is real: every entry matches a mounted route and has a reason', () => {
    for (const a of EDITOR_ALLOWLIST) {
      assert.ok(a.reason.length > 10, String(a.match));
      assert.ok(adminRoutes.some((r) => a.match.test(label(r))), `${a.match} matches no route any more`);
    }
    for (const p of PENDING_OTHER_LANES) assert.ok(routes.some((r) => r.method === p.method && r.path === p.path), `${p.method} ${p.path} is not a route any more`);
    for (const m of MUST_REFUSE) {
      const name = `${m.method} ${m.path}`;
      const mounted = routes.some((r) => r.method === m.method && r.path === m.path);
      if (NOT_MOUNTED_ON_THIS_BRANCH.includes(name)) assert.ok(!mounted, `${name} is mounted now: remove it from NOT_MOUNTED_ON_THIS_BRANCH`);
      else assert.ok(mounted, `${name} (MUST_REFUSE) is not mounted`);
    }
    assert.ok(adminRoutes.length >= 150, `admin routes: ${adminRoutes.length}`);
    // The guards say what they ask for (GUARD_INFO), so the walk can tell an admin-only
    // route inside the allowlist (most admin routes carry such a guard).
    const byGuard = adminRoutes.filter(guardRefusesEditor).length;
    assert.ok(byGuard >= 100, `routes whose own guard refuses a Website editor: ${byGuard}`);
  });

  test('every /admin and /api/admin route outside the allowlist answers 403', async () => {
    const checked = adminRoutes.filter((r) => (!allowed(r) || mustRefuse(r)) && !pending(r));
    assert.ok(checked.length >= 120, `checked ${checked.length}`);
    const failures = await each(checked, async (r) => {
      const res = await send(editor, r);
      if (res.status !== 403) return `${label(r)} → ${res.status} ${res.headers.location ?? ''}`;
      const kind = isApi(r) ? res.body?.error?.code : /data-cms-key="errors\.(\w+)\.title"/.exec(res.text ?? '')?.[1];
      return kind === 'forbidden' ? null : `${label(r)} → 403 ${kind}`;
    });
    assert.deepEqual(failures, []);
  });

  test('the routes other lanes still have to guard are listed until they do', async () => {
    const done = await each(
      PENDING_OTHER_LANES.map((p) => routes.find((r) => r.method === p.method && r.path === p.path)).filter(Boolean),
      async (r) => ((await send(editor, r)).status === 403 ? `${label(r)} is guarded now: remove it from PENDING_OTHER_LANES` : null),
    );
    assert.deepEqual(done, []);
  });

  test('old admin addresses only redirect (the new address is guarded and walked above)', async () => {
    const rows = routes.filter((r) => r.path.startsWith('/admin') && legacy(r));
    assert.ok(rows.length > 0);
    const failures = await each(rows, async (r) => {
      const res = await send(editor, r);
      return [301, 403, 404].includes(res.status) ? null : `${label(r)} → ${res.status}`;
    });
    assert.deepEqual(failures, []);
  });

  test('what a Website editor uses opens: the Website, their Settings tabs, the guide; /admin goes to the Website', async () => {
    const home = await editor.client.get('/admin').expect(303);
    assert.equal(home.headers.location, '/admin/website');
    for (const path of ['/admin/website', '/admin/website?page=home', '/admin/settings', '/admin/settings/notifications', '/admin/settings/display', '/admin/guide']) {
      await editor.client.get(path).expect(200);
    }
    for (const path of ['/api/admin/content', '/api/admin/media', '/api/admin/documents']) await editor.client.get(path).expect(200);
    await editor.client.get('/admin/settings/organization').expect(403);
  });

  test('Activity Undo is closed to a Website editor (activity.website is the admins’ now)', async () => {
    const res = await editor.client.post('/admin/activity/1/undo').type('form').send({ _csrf: editor.token });
    assert.equal(res.status, 403);
    assert.equal(can({ roles: ['editor'] }, 'activity.website'), false);
  });
});

// ---------------------------------------------------------------------------------
// The words of emails through the content API (D4)

const put = (s, key, text) => s.client.put(`/api/admin/content/blocks/${encodeURIComponent(key)}`).set('X-CSRF-Token', s.token).send({ textValue: text });
const post = (s, path, body = {}) => s.client.post(path).set('X-CSRF-Token', s.token).send(body);

// The content API is allowlisted, but the email words inside it are not the Website's:
// sign-in and invite emails are account security text (settings.manage), and the
// public emails belong to Inquiries (crm.view). A publish that includes any email key,
// even mixed with website keys, is refused as a whole.
describe('the content API refuses the words of emails without crm.view + website.publish (D4)', () => {
  test('a Website editor cannot save, discard, restore or publish an emails.* block', async () => {
    for (const key of ['emails.common.unsubscribe', 'emails.staff_invite.subject', 'emails.sign_in_alert.body', 'emails.unsubscribe_page.heading', 'emails.inquiry_auto_reply.subject']) {
      const res = await put(editor, key, 'Changed by the Website editor');
      assert.equal(res.status, 403, key);
      assert.equal(res.body.error.code, 'forbidden', key);
      assert.equal((await post(editor, `/api/admin/content/blocks/${key}/discard`)).status, 403, `${key} discard`);
      assert.equal((await post(editor, `/api/admin/content/blocks/${key}/restore/1`)).status, 403, `${key} restore`);
    }
    for (const body of [{ keys: ['emails.common.unsubscribe'] }, { keys: ['home.hero.title', 'emails.staff_invite.subject'] }, { page: 'Emails' }, { pages: ['Home', 'Emails'] }, { page: 'Emails', dryRun: true }]) {
      const res = await post(editor, '/api/admin/content/publish', body);
      assert.equal(res.status, 403, JSON.stringify(body));
    }
  });

  test('a Website editor still saves and publishes the website’s own words', async () => {
    const block = REGISTRY.find((b) => b.type === 'text' && b.page === 'Home' && b.maxLength >= 40 && !/\{/.test(b.default));
    assert.ok(block);
    const saved = await put(editor, block.key, 'Words from the Website editor');
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const pub = await post(editor, '/api/admin/content/publish', { keys: [block.key] });
    assert.equal(pub.status, 200, JSON.stringify(pub.body));
  });

  test('an admin changes them as before', async () => {
    const res = await put(admin, 'emails.common.unsubscribe', 'Stop these emails: {unsubscribe_link}');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    await post(admin, '/api/admin/content/blocks/emails.common.unsubscribe/discard').expect(200);
    const sub = await put(admin, 'emails.staff_invite.subject', 'You are invited to SRCA');
    assert.equal(sub.status, 200, JSON.stringify(sub.body));
    await post(admin, '/api/admin/content/blocks/emails.staff_invite.subject/discard').expect(200);
  });

  test('crm.view + website.publish without settings.manage: the public emails, not the account emails', async () => {
    const both = await session(['viewer', 'editor']);
    const ok = await put(both, 'emails.inquiry_auto_reply.subject', 'Thank you for writing to us');
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    await post(both, '/api/admin/content/blocks/emails.inquiry_auto_reply.subject/discard').expect(200);
    for (const key of ['emails.staff_invite.subject', 'emails.sign_in_alert.subject', 'emails.lockout_alert.body', 'emails.common.unsubscribe_account']) {
      assert.equal((await put(both, key, 'Changed')).status, 403, key);
    }
    assert.equal((await post(both, '/api/admin/content/publish', { page: 'Emails' })).status, 403, 'the whole Emails page includes the account emails');
  });
});

// ---------------------------------------------------------------------------------
// The media rule (D4)

async function makeFieldPhoto(review, { people = 'none', keepInternal = true } = {}) {
  const data = randomBytes(64);
  const [m] = await db('media')
    .insert({
      kind: 'field_photo',
      mime_type: 'image/jpeg',
      width: 800,
      height: 600,
      byte_size: data.length,
      sha256: createHash('sha256').update(data).digest('hex'),
      people_in_photo: people,
      review_status: review,
      keep_internal: keepInternal,
    })
    .returning('id');
  await db('media_blobs').insert({ media_id: m.id, data, thumb: data });
  return m.id;
}

// A field photo waiting for review may show people who have not agreed; only reviewers
// (admins) may see it before approval.
describe('a Website editor and field photos (D4: /media/:id)', () => {
  test('403 on a field photo that is not approved, by id; admins still see it', async () => {
    const id = await makeFieldPhoto('pending');
    const res = await editor.client.get(`/media/${id}`);
    assert.equal(res.status, 403);
    await editor.client.get(`/media/${id}?size=thumb`).expect(403);
    await admin.client.get(`/media/${id}`).expect(200);
    const approved = await makeFieldPhoto('approved');
    await editor.client.get(`/media/${approved}`).expect(200);
  });
});

// The library API (/api/admin/media/:id, allowlisted for the Website's pictures) keeps
// the same rule as /media/:id, and leaves a field photo's people and record to those
// who review entries (team review, findings 10 and 12). The fix is in files no lane
// owns (src/services/media.js, src/routes/api/admin/media.js; team-requests.md item 12).

// The library API is the Website's, but who is in a field photo, and whether the photo
// exists at all, belong to the entry it came from: an editor may fix its words only.
describe('a Website editor and field photos through the library API (D4)', () => {
  const api = (s, method, url) => s.client[method](url).set('X-CSRF-Token', s.token);
  const usable = async (id) => Boolean(await db('v_media_public_usable').where({ media_id: id }).first());

  test('a photo waiting for review (or rejected) is not there for a Website editor: read, change and delete answer 404, and it stays in its entry', async () => {
    for (const review of ['pending', 'rejected']) {
      const id = await makeFieldPhoto(review);
      await api(editor, 'get', `/api/admin/media/${id}`).expect(404);
      await api(editor, 'patch', `/api/admin/media/${id}`).send({ caption: 'edited by a website editor', peopleInPhoto: 'none' }).expect(404);
      await api(editor, 'delete', `/api/admin/media/${id}`).expect(404);
      const row = await db('media').where({ id }).first('caption', 'deleted_at');
      assert.deepEqual([row.caption, row.deleted_at], [null, null], review);
      const seen = await api(admin, 'get', `/api/admin/media/${id}`).expect(200);
      assert.equal(seen.body.item.reviewStatus, review);
    }
  });

  test('who is in a field photo is the reviewers’ call: a Website editor cannot re-mark “Yes, people” as “Nobody” and make it public', async () => {
    const id = await makeFieldPhoto('approved', { people: 'yes', keepInternal: false });
    assert.equal(await usable(id), false, 'people and no consent: not public');
    await request.get(`/media/${id}`).expect(404);
    const res = await api(editor, 'patch', `/api/admin/media/${id}`).send({ peopleInPhoto: 'none' });
    assert.equal(res.status, 403);
    assert.equal((await db('media').where({ id }).first('people_in_photo')).people_in_photo, 'yes');
    assert.equal(await usable(id), false, 'still not public');
    await request.get(`/media/${id}`).expect(404);
    // Its words are still the Website editor's to fix.
    await api(editor, 'patch', `/api/admin/media/${id}`).send({ caption: 'A caption' }).expect(200);
    // An admin may decide it.
    await api(admin, 'patch', `/api/admin/media/${id}`).send({ peopleInPhoto: 'none' }).expect(200);
    assert.equal(await usable(id), true);
  });

  test('a field photo is part of a visit’s record: a Website editor cannot delete one, even approved and unused', async () => {
    const id = await makeFieldPhoto('approved');
    await api(editor, 'delete', `/api/admin/media/${id}`).expect(403);
    assert.equal((await db('media').where({ id }).first('deleted_at')).deleted_at, null);
    await api(admin, 'delete', `/api/admin/media/${id}`).expect(200);
  });
});

// ---------------------------------------------------------------------------------
// The weekly summary (D4: the email lane moves it to dashboard.view; data checks notify)

describe('the weekly summary', () => {
  test('a Website editor is not offered or sent the weekly summary', () => {
    assert.equal(can({ roles: ['editor'] }, NOTIFY_KINDS.weekly_summary.capability), false);
  });
});
