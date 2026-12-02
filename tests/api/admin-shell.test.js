// Admin shell (§9.1), the landing screen and where Home's content went (DECISIONS
// §62; Home was §9.2), the "arrives later" area screens and the Admin guide. The permission expectations below are copied from the §4 table by hand, not
// computed with roles.js, so a mistake in the capability map fails here instead of
// being mirrored.
//
// Sign-in itself (password, MFA) is covered by the auth tests. Here each person gets
// a ready-made session row, which goes through the real session store, loadUser and
// role guards exactly as a browser's cookie would.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import express from 'express';
import supertest from 'supertest';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { app, request, db } = await createTestApp();
const { ROOT_DIR } = await import('../../src/config.js');
const { PLACEHOLDER_AREAS, ADMIN_AREAS, areaRouterFile, placeholderRouter } = await import('../../src/routes/admin/areas.js');
const { audit } = await import('../../src/services/audit.js');
const { renderMarkdown } = await import('../../src/routes/admin/guide.js');

// §4, row by row: which areas each role may open.
const ALLOWED = {
  review: ['admin', 'editor'],
  crm: ['admin', 'editor', 'viewer'],
  website: ['admin', 'editor', 'viewer'],
  map: ['admin', 'editor', 'viewer'],
  projects: ['admin', 'editor', 'viewer'],
  entries: ['admin', 'editor', 'viewer'],
  media: ['admin', 'editor', 'viewer'],
  consent: ['admin', 'editor'],
  board: ['admin', 'editor'],
  administration: ['admin'],
  team: ['admin'],
  data: ['admin'],
  activity: ['admin'],
  settings: ['admin'],
  account: ['admin', 'editor', 'viewer'],
};
// The six everyday top bar areas (DECISIONS §59, §60, §62: Home left the bar) and who
// sees each: an area appears when the person may open at least one screen in it.
const SECTIONS = {
  review: ['admin', 'editor'],
  people: ['admin', 'editor', 'viewer'],
  projects: ['admin', 'editor', 'viewer'],
  website: ['admin', 'editor', 'viewer'],
  board: ['admin', 'editor'],
  administration: ['admin'],
};
const SIDEBAR_ORDER = Object.keys(SECTIONS);
const sidebarFor = (roles) => SIDEBAR_ORDER.filter((k) => SECTIONS[k].some((r) => roles.includes(r)));

/** A signed-in staff account with these roles, and a tiny client that sends its cookie. */
async function signedIn(roles, displayName) {
  const { id, cookie } = await signedInCookie(roles, { displayName });
  return { id, get: (url) => request.get(url).set('Cookie', cookie) };
}

/**
 * /admin redirects to the person's landing screen (DECISIONS §62); this opens it.
 * @returns {Promise<{status: number, text: string, landing: string}>}
 */
async function landing(person) {
  const res = await person.get('/admin').expect(302);
  const page = await person.get(res.headers.location).expect(200);
  return Object.assign(page, { landing: res.headers.location });
}

/** data-admin-area values of the top bar's area links, in page order. */
function sidebarKeys(html) {
  const nav = /<nav id="admin-nav"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '';
  return [...nav.matchAll(/data-admin-area="([a-z]+)"/g)].map((m) => m[1]);
}

const people = {};
before(async () => {
  people.admin = await signedIn(['admin'], 'Ana Admin');
  people.editor = await signedIn(['editor']);
  people.viewer = await signedIn(['viewer'], 'Vic Viewer');
  people.field = await signedIn(['field']);
  people.editorViewer = await signedIn(['editor', 'viewer']);
  people.viewerField = await signedIn(['viewer', 'field']);
});

describe('who can open the admin', () => {
  test('a visitor who is not signed in is sent to sign in', async () => {
    const res = await request.get('/admin').expect(303);
    assert.equal(res.headers.location, '/login?next=%2Fadmin');
  });

  test('a field-only account cannot open the admin, and sees no admin menu', async () => {
    for (const path of ['/admin', '/admin/guide', '/admin/crm', '/admin/account']) {
      const res = await people.field.get(path);
      assert.ok(res.status === 403 || (res.status === 303 && res.headers.location.startsWith('/field')), `${path} → ${res.status}`);
      if (res.status === 403) assert.deepEqual(sidebarKeys(res.text), [], `${path} shows admin areas`);
    }
    // Every 403 under /admin (even the role guard's own, before any area router) gets
    // the shell, so the account is pointed at its app instead of at more 403s.
    const res = await people.field.get('/admin').expect(403);
    assert.match(res.text, /This account is for the field app/);
    assert.match(res.text, /href="\/field\/"/);
    assert.doesNotMatch(res.text, /href="\/admin\/(guide|account)"/, 'no links to admin pages it cannot open');
  });

  test('area files that sort before areas.js still get the top bar', async () => {
    // account.js sorts before areas.js; app.js builds the shell before any area router.
    const res = await people.editor.get('/admin/settings').expect(200);
    assert.ok(sidebarKeys(res.text).includes('review'));
    assert.ok(!sidebarKeys(res.text).includes('home'), 'Home is no longer in the top bar (DECISIONS §62)');
  });
});

describe('the top bar shows only what the roles allow (§4, §9.1)', () => {
  const cases = [
    ['admin', ['admin']],
    ['editor', ['editor']],
    ['viewer', ['viewer']],
    ['editorViewer', ['editor', 'viewer']],
    ['viewerField', ['viewer', 'field']],
  ];
  for (const [who, roles] of cases) {
    test(`${roles.join(' + ')}`, async () => {
      const res = await landing(people[who]);
      assert.deepEqual(sidebarKeys(res.text), sidebarFor(roles));
    });
  }

  test('the current area is marked for screen readers', async () => {
    const res = await landing(people.admin);
    assert.match(res.text, /data-admin-area="review" aria-current="page"/);
    assert.doesNotMatch(res.text, /data-admin-area="people" aria-current/);
    const placeholder = PLACEHOLDER_AREAS.find((a) => a.section && ALLOWED[a.key].includes('admin'));
    if (placeholder) {
      const deep = await people.admin.get(`${placeholder.href}/12`).expect(200);
      assert.match(deep.text, new RegExp(`data-admin-area="${placeholder.section}" aria-current="page"`));
    }
    // A screen marks the section it belongs to: Field entries is in Projects, Photos &
    // files in Website, Team in Administration, the old Approvals address in Needs review.
    for (const [path, section] of [
      ['/admin/entries', 'projects'],
      ['/admin/media', 'website'],
      ['/admin/consent', 'people'],
      ['/admin/team', 'administration'],
      ['/admin/activity', 'administration'],
      ['/admin/approvals', 'review'],
    ]) {
      const r = await people.admin.get(path).expect(200);
      assert.match(r.text, new RegExp(`data-admin-area="${section}" aria-current="page"`), path);
    }
    // A deep link marks its section too, and its contextual menu entry: one Activity
    // history entry is Administration → Activity history.
    await audit(null, { action: 'settings.update', entityType: 'setting', entityId: 'show_example_data', before: { show_example_data: true }, after: { show_example_data: false } });
    const { id: entryId } = await db('audit_log').orderBy('id', 'desc').first('id');
    const deep = await people.admin.get(`/admin/activity/${entryId}`).expect(200);
    assert.match(deep.text, /data-admin-area="administration" aria-current="page"/);
    assert.match(deep.text, /<a[^>]*href="\/admin\/activity"[^>]*aria-current="page"[^>]*>|<a[^>]*aria-current="page"[^>]*href="\/admin\/activity"[^>]*>/);
    // Pages that belong to no area mark nothing.
    for (const path of ['/admin/guide', '/admin/no-such-screen']) {
      const other = await people.admin.get(path);
      assert.doesNotMatch(other.text, /aria-current="page"/, path);
    }
  });

  test('the field app link appears only for people who may use it', async () => {
    const both = await landing(people.viewerField);
    assert.match(both.text, /href="\/field\/"/);
    const viewer = await landing(people.viewer);
    assert.doesNotMatch(viewer.text, /href="\/field\/"/);
  });
});

describe('areas that arrive in a later phase', () => {
  test('every area has its own screens in version 1.0, so none is a placeholder', () => {
    for (const a of ADMIN_AREAS) assert.ok(ALLOWED[a.key], `§4 expectations missing for "${a.key}"`);
    // Activity history (phase 9) was the last area served by the placeholder. A new
    // area added to ADMIN_AREAS without its router file would appear here, and must
    // say what it will do.
    assert.deepEqual(PLACEHOLDER_AREAS.map((a) => a.key), []);
    for (const a of ADMIN_AREAS.filter((x) => x.key !== 'home')) assert.ok(existsSync(areaRouterFile(a)), `${a.key}.js`);
    for (const a of PLACEHOLDER_AREAS) assert.ok(a.soon, `${a.key} says what it will do`);
  });

  // The mechanism itself stays for areas a later version adds: an area with no router
  // file gets the placeholder screen behind its own capability. Checked with a made-up
  // area on a small app that renders through the real app's views.
  describe('a made-up area with no screens yet', () => {
    const area = Object.freeze({ key: 'example', label: 'Example area', href: '/admin/example', capability: 'team.manage', soon: 'Try the placeholder.' });
    const tiny = express();
    tiny.use((req, res, next) => {
      const roles = req.get('X-Test-Roles');
      req.user = roles === undefined ? null : { id: 1, roles: roles ? roles.split(',') : [] };
      res.renderPage = (view, locals) =>
        new Promise((resolve) =>
          app.render(view, locals, (err, html) => {
            if (err) next(err);
            else res.type('html').send(`${view}\n${html}`);
            resolve();
          }),
        );
      next();
    });
    tiny.use('/admin', placeholderRouter([area]));
    // eslint-disable-next-line no-unused-vars
    tiny.use((err, req, res, next) => res.status(err.status ?? 500).send(err.code ?? 'error'));
    const client = supertest(tiny);

    test('shown to a role holding its capability, at its address and below it', async () => {
      for (const path of [area.href, `${area.href}/12/edit`]) {
        const res = await client.get(path).set('X-Test-Roles', 'admin').expect(200);
        assert.match(res.text, /^admin\/placeholder\n/);
        assert.match(res.text, /<h1 class="page-header__title">Example area<\/h1>/);
        assert.match(res.text, /This part of the admin arrives in a later build phase\./);
        assert.match(res.text, /When it is ready, you will be able to: try the placeholder\./);
      }
    });

    test('refused to other roles, and a visitor is sent to sign in', async () => {
      for (const roles of ['editor', 'viewer', 'field']) {
        const res = await client.get(area.href).set('X-Test-Roles', roles).expect(403);
        assert.doesNotMatch(res.text, /arrives in a later build phase/);
      }
      const visitor = await client.get(area.href).expect(303);
      assert.equal(visitor.headers.location, '/login?next=%2Fadmin%2Fexample');
    });
  });
});

describe('the shell on every screen', () => {
  const screens = () => ['/admin/review', '/admin/crm', '/admin/guide', '/admin/review', '/admin/administration', '/admin/activity', ...PLACEHOLDER_AREAS.filter((a) => ALLOWED[a.key].includes('admin')).map((a) => a.href)];

  test('CSRF meta tag, sign-out POST form, account link and skip link', async () => {
    for (const path of screens()) {
      const res = await people.admin.get(path).expect(200);
      const token = /<meta name="csrf-token" content="([^"]+)">/.exec(res.text)?.[1];
      assert.ok(token, `${path}: csrf meta`);
      assert.match(res.text, new RegExp(`<form class="user-menu__signout" method="post" action="/logout">\\s*<input type="hidden" name="_csrf" value="${token}">`), path);
      assert.match(res.text, /href="\/admin\/settings"/, path);
      assert.match(res.text, /<a class="skip-link" href="#main">/, path);
      assert.match(res.text, /<main id="main"/, path);
      assert.equal(res.headers['cache-control'], 'private, no-store', path);
    }
  });

  // DECISIONS §62: the one-line "?" tip banner is gone; each screen's guide topic is a
  // quiet "Help with this screen" link in the user menu (and at the foot of the
  // contextual menu), and the whole guide stays in the user menu.
  test('no "?" tip banner; the screen\'s guide topic is one click away', async () => {
    for (const path of screens()) {
      const res = await people.admin.get(path).expect(200);
      assert.doesNotMatch(res.text, /admin-tip/, path);
      assert.match(res.text, /<li><a href="\/admin\/guide">Admin guide<\/a><\/li>/, path);
      if (path !== '/admin/guide') assert.match(res.text, /<li><a href="\/admin\/guide#[a-z0-9-]+">Help with this screen<\/a><\/li>/, path);
    }
    const projects = await people.admin.get('/admin/projects').expect(200);
    assert.match(projects.text, /<p class="context-nav__help"><a href="\/admin\/guide#setting-up-a-check-in-plan">Help with this screen<\/a><\/p>/);
    // Activity history's help opens its own part of the guide (phase 9's tip did).
    const activity = await people.admin.get('/admin/activity').expect(200);
    assert.match(activity.text, /<li><a href="\/admin\/guide#activity-history">Help with this screen<\/a><\/li>/);
  });

  test('no inline script or style (the CSP forbids them)', async () => {
    for (const path of screens()) {
      const res = await people.admin.get(path).expect(200);
      assert.doesNotMatch(res.text, /\sstyle="/, `${path}: style attribute`);
      assert.doesNotMatch(res.text, /\son[a-z]+="/, `${path}: inline handler`);
      for (const tag of res.text.match(/<script\b[^>]*>/g) ?? []) {
        assert.ok(/\ssrc="/.test(tag) || /type="application\/json"/.test(tag), `${path}: inline script ${tag}`);
      }
    }
  });

  test('the shell script, styles and the confirm dialog are wired in', async () => {
    const res = await people.admin.get('/admin/review').expect(200);
    const js = /<script type="module" src="(\/js\/admin\/shell\.js\?v=[0-9a-f]+)"><\/script>/.exec(res.text)?.[1];
    const css = /<link rel="stylesheet" href="(\/css\/admin\.css\?v=[0-9a-f]+)">/.exec(res.text)?.[1];
    assert.ok(js && css);
    await request.get(js).expect(200).expect('Content-Type', /javascript/);
    await request.get(css).expect(200).expect('Content-Type', /css/);
    assert.match(res.text, /<dialog class="confirm-dialog" id="admin-confirm"/);
    assert.match(res.text, /role="status" aria-live="polite" data-toast-region="polite"/);
  });

  test('a flash message from the last form appears once, in plain words', async () => {
    // The flash lives in the session; write it the way a POST handler would.
    const user = await signedIn(['editor']);
    const row = await db('session').whereRaw("(sess->>'userId')::bigint = ?", [user.id]).first();
    const sess = typeof row.sess === 'string' ? JSON.parse(row.sess) : row.sess;
    sess.flash = { type: 'success', message: 'Your changes are saved.' };
    await db('session').where('sid', row.sid).update({ sess: JSON.stringify(sess) });
    const first = await user.get('/admin/review').expect(200);
    // DECISIONS §62: a quiet status line inside the page, not a floating card.
    assert.match(first.text, /<main[\s\S]*class="admin-status"[\s\S]*data-toast data-flash>\s*<p class="toast__text">Your changes are saved\.<\/p>/);
    const second = await user.get('/admin/review').expect(200);
    assert.doesNotMatch(second.text, /Your changes are saved/);
  });

  test('an unknown admin address shows the not-found page inside the admin shell', async () => {
    const res = await people.admin.get('/admin/no-such-screen').expect(404);
    assert.deepEqual(sidebarKeys(res.text), sidebarFor(['admin']));
  });
});

// DECISIONS §62: Home is gone. /admin opens the landing screen, and everything Home
// showed has a working place where the work is done; these check each one.
describe('the landing screen, and where Home\'s content went (DECISIONS §62)', () => {
  test('/admin opens Needs review for admins and editors, and People → CRM for viewers', async () => {
    assert.equal((await landing(people.admin)).landing, '/admin/review');
    assert.equal((await landing(people.editor)).landing, '/admin/review');
    assert.equal((await landing(people.viewer)).landing, '/admin/crm');
    assert.equal((await landing(people.viewerField)).landing, '/admin/crm');
    // A field-only account is still refused, not redirected into a loop.
    await people.field.get('/admin').expect(403);
  });

  test('the inquiry counts are on the CRM list: an unanswered inquiry is counted, spam is not', async () => {
    const countOf = (html) => {
      const m = /data-card="new-inquiries">\s*<a href="\/admin\/crm\?filter=1&amp;waiting=1"><span class="crm-replies__n">(\d+)</.exec(html);
      assert.ok(m, 'the Replies panel shows the not-answered count');
      return Number(m[1]);
    };
    const before = countOf((await people.viewer.get('/admin/crm').expect(200)).text);

    const [{ id: recordId }] = await db('crm_records')
      .insert({ display_name: 'Example Org', record_kind: 'organization', relationship_type: 'nonprofit', country_code: 'US', is_example: true })
      .returning('id');
    const [{ id: contactId }] = await db('crm_contacts').insert({ record_id: recordId, name: 'Example Person', email: 'example-person@example.org', is_primary: true }).returning('id');
    const typeId = (await db('inquiry_types').first('id')).id;
    const inquiry = { record_id: recordId, contact_id: contactId, inquiry_type_id: typeId, country_code: 'US', message: 'Example message.', consent_to_contact: true, source_page: '/contact', is_example: true };
    await db('inquiries').insert([inquiry, { ...inquiry, is_spam: true }, { ...inquiry, first_staff_response_at: new Date() }]);

    const after = countOf((await people.viewer.get('/admin/crm').expect(200)).text);
    assert.equal(after, before + 1);
  });

  test('"sections still need SRCA’s own words" is on Website → Live pages, each placeholder with a link', async () => {
    const cms = await import('../../src/services/cms.js');
    await cms.syncRegistry();
    await db('content_blocks').insert({ key: 'test.renamed.history', page: 'About', section: 'Old history', label: 'History', block_type: 'rich_text', is_placeholder: true });
    await db('content_blocks').where({ key: 'about.legal.body' }).update({ is_placeholder: false });
    const sections = new Set((await cms.listNeedsContent()).map((r) => `${r.page}|${r.section}`)).size;
    const res = await people.viewer.get('/admin/website').expect(200);
    assert.match(res.text, new RegExp(`<h2 id="needs-content-title">${sections} sections still need SRCA’s own words</h2>`));
    assert.match(res.text, /<a href="\/admin\/website\/text\?page=About">About: Our history<\/a>\s*<span class="badge badge--needs">Needs SRCA content<\/span>/);
    assert.match(res.text, /data-needs-key="about\.history\.body"/);
    assert.doesNotMatch(res.text, /About: Old history/);
    assert.doesNotMatch(res.text, /About: Legal status/);
    // Needs review links to it, for the people who land there.
    const review = await people.editor.get('/admin/review').expect(200);
    assert.match(review.text, new RegExp(`<a href="/admin/website#needs-content" data-also="needs-content">${sections} website sections still need SRCA’s own words</a>`));
  });

  test('both key metrics are where their work is: replies on the CRM, check-ins on Progress', async () => {
    assert.ok((await people.viewer.get('/admin/crm').expect(200)).text.includes('data-key-metric="inquiry-response-time"'));
    assert.ok((await people.viewer.get('/admin/projects/progress').expect(200)).text.includes('data-key-metric="checkins-on-schedule"'));
  });

  // Phase 9's "Recent activity" box went with Home (DECISIONS §63). Its rows live on in
  // Administration → Advanced tools → Activity history, which lists the same entries,
  // newest first, each linking to its own page and to its item.
  test('Home\'s "Recent activity": the newest entries open first on Activity history, for admins only', async () => {
    await audit(null, { action: 'settings.update', entityType: 'setting', entityId: 'staff_time_zone', actorLabel: 'system', before: { staff_time_zone: 'UTC' }, after: { staff_time_zone: 'Pacific/Guadalcanal' } });
    const { id: newest } = await db('audit_log').orderBy('id', 'desc').first('id');
    const res = await people.admin.get('/admin/activity').expect(200);
    const rows = [...res.text.matchAll(/data-activity-id="(\d+)"/g)].map((m) => Number(m[1]));
    assert.equal(rows[0], newest, 'newest first');
    // Activity history's rows are sentences now (brief §2.8): what, the item, who.
    const first = new RegExp(`<li class="activity-list__item[^"]*" data-activity-id="${newest}">[\\s\\S]*?Changed a setting: Setting: Staff time zone</a>[\\s\\S]*?System`);
    assert.match(res.text, first);
    // The entry page opens from the row.
    await people.admin.get(`/admin/activity/${newest}`).expect(200);
    // Activity history is admin only (§4): nobody else opens it or sees its rows where they land.
    // Editors see website changes only (activity.website); this row is not one.
    assert.doesNotMatch((await people.editor.get('/admin/activity').expect(200)).text, new RegExp(`data-activity-id="${newest}"`));
    for (const who of ['viewer', 'viewerField']) {
      await people[who].get('/admin/activity').expect(403);
      assert.doesNotMatch((await landing(people[who])).text, /data-activity-id=/, who);
    }
  });
});

// The navigation redesign (DECISIONS §59, §60) moved screens into seven areas, six
// since DECISIONS §62 retired Home. Nothing may become unreachable: every area a person
// may open must be one click from the top bar (its link, or the contextual menu of the
// screen it opens), and nothing those menus offer may answer 403.
describe('every screen stays reachable (DECISIONS §59, §60)', () => {
  const menuHrefs = (html) => {
    const nav = /<nav id="context-nav"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '';
    return [...nav.matchAll(/class="context-nav__link[^"]*" href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  };
  const sidebarHrefs = (html) => {
    const nav = /<nav id="admin-nav"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '';
    return [...nav.matchAll(/class="admin-nav__link" href="([^"]+)"/g)].map((m) => m[1]);
  };
  const pathOf = (href) => href.split(/[?#]/)[0];

  for (const role of ['admin', 'editor', 'viewer']) {
    test(`${role}: every area they may open is in the top bar or a contextual menu, and every link opens`, async () => {
      const home = await landing(people[role]);
      const reachable = new Set([pathOf(home.landing)]);
      for (const href of sidebarHrefs(home.text)) {
        reachable.add(pathOf(href));
        const res = await people[role].get(href);
        assert.equal(res.status, 200, `${role}: top bar ${href}`);
        for (const m of menuHrefs(res.text)) {
          reachable.add(pathOf(m));
          assert.equal((await people[role].get(m)).status, 200, `${role}: contextual menu ${m}`);
        }
      }
      // Your account is in the user menu, as before.
      assert.match(home.text, /href="\/admin\/settings"/);
      for (const area of ADMIN_AREAS.filter((a) => a.section && ALLOWED[a.key].includes(role))) {
        assert.ok(reachable.has(area.href), `${role} cannot reach ${area.label} (${area.href})`);
      }
    });
  }

  test('contextual menus follow the roles: only admins see Changes to approve; viewers get no People menu', async () => {
    const adminSite = menuHrefs((await people.admin.get('/admin/website').expect(200)).text);
    const editorSite = menuHrefs((await people.editor.get('/admin/website').expect(200)).text);
    assert.ok(adminSite.includes('/admin/website/review'));
    assert.ok(!editorSite.includes('/admin/website/review'));
    for (const h of [
      '/admin/website',
      '/admin/website/shared',
      '/admin/website/data-driven',
      '/admin/website/retired',
      '/admin/website/edit',
      '/admin/website/text',
      '/admin/media',
      '/admin/website/documents',
      '/admin/website/navigation',
      '/admin/website/brand',
      '/admin/website/emails',
      '/admin/map?from=website',
    ]) {
      assert.ok(editorSite.includes(h), h);
    }
    // People holds the CRM and consent records; viewers may not open consent (§4), so
    // they have one screen there and no menu.
    assert.deepEqual(menuHrefs((await people.viewer.get('/admin/crm').expect(200)).text), []);
    assert.deepEqual(menuHrefs((await people.editor.get('/admin/crm').expect(200)).text), ['/admin/crm', '/admin/consent']);
    // The screen open now is marked in its section menu.
    const tags = await people.viewer.get('/admin/projects/tags').expect(200);
    assert.match(tags.text, /class="context-nav__link" href="\/admin\/projects\/tags" aria-current="page"/);
  });

  test('the top bar and the contextual menu (DECISIONS §60)', async () => {
    const html = (await people.editor.get('/admin/projects').expect(200)).text;
    // The six areas sit in the top bar's own nav, not in a sidebar.
    assert.match(html, /<header class="admin-topbar">[\s\S]*<nav id="admin-nav" class="admin-nav" aria-label="Admin areas"[\s\S]*<\/header>/);
    assert.doesNotMatch(html, /admin-sidebar|section-menu/);
    // The contextual menu is named after its area and grouped, and its buttons (hide,
    // show, and the narrow-screen toggle) are hidden until the shell script runs.
    assert.match(html, /<nav id="context-nav" class="context-nav" aria-label="Projects" data-context-nav="projects">/);
    for (const b of ['data-context-collapse', 'data-context-expand', 'data-context-toggle']) assert.match(html, new RegExp(`${b} aria-controls="context-nav-list" aria-expanded="(true|false)" hidden`));
    assert.match(html, /class="context-nav__group" id="context-nav-group-\d+">Set-up<\/p>/);
    assert.match(html, /<span class="context-nav__toggle-area">Projects menu<\/span><span class="context-nav__toggle-current"><span class="visually-hidden">, now showing <\/span>All projects<\/span>/);
    // A single-screen area has no contextual menu (a viewer's People).
    assert.doesNotMatch((await people.viewer.get('/admin/crm').expect(200)).text, /id="context-nav"/);
    // DECISIONS §62: group headings are set apart from links, and Home page map is a
    // subsection under Website → Edit visually, not under Site-wide.
    const site = (await people.editor.get('/admin/website').expect(200)).text;
    assert.match(site, /class="context-nav__group" id="context-nav-group-\d+">Edit<\/p>\s*<ul class="context-nav__list"[^>]*>\s*<li><a class="context-nav__link" href="\/admin\/website\/edit">[\s\S]*?<\/li>\s*<li class="context-nav__item--sub"><a class="context-nav__link context-nav__link--sub" href="\/admin\/map\?from=website">/);
    const siteWide = /Site-wide<\/p>\s*<ul[\s\S]*?<\/ul>/.exec(site)[0];
    assert.doesNotMatch(siteWide, /\/admin\/map/);
  });

  test('Projects: Check-in plans and Progress open for every role that sees projects', async () => {
    for (const role of ['admin', 'editor', 'viewer']) {
      const plans = await people[role].get('/admin/projects/plans').expect(200);
      assert.match(plans.text, /<h1 class="page-header__title">Check-in plans<\/h1>/);
      assert.match(plans.text, /class="context-nav__link" href="\/admin\/projects\/plans" aria-current="page"/);
      const progress = await people[role].get('/admin/projects/progress?show=all').expect(200);
      assert.match(progress.text, /<h1 class="page-header__title">Progress<\/h1>/);
      // A project's own Plan screen marks All projects, as before.
    }
    await people.field.get('/admin/projects/plans').expect(403);
    // A filter that doesn't parse is dropped, never refused.
    await people.viewer.get('/admin/projects/plans?show=nonsense').expect(200);
  });

  test('University board: Applications and Open problems are in its contextual menu', async () => {
    const res = await people.editor.get('/admin/board/problems').expect(200);
    assert.match(res.text, /class="context-nav__link" href="\/admin\/board"><span class="context-nav__label">Applications<\/span>/);
    assert.match(res.text, /class="context-nav__link" href="\/admin\/board\/problems" aria-current="page"><span class="context-nav__label">Open problems<\/span>/);
  });

  test('Needs review lists each kind of work, with its count, in its contextual menu', async () => {
    const res = await people.editor.get('/admin/review?type=field_entries').expect(200);
    const nav = /<nav id="context-nav"[\s\S]*?<\/nav>/.exec(res.text)?.[0] ?? '';
    assert.match(nav, /href="\/admin\/review"><span class="context-nav__label">Everything<\/span><span class="context-nav__count">/);
    assert.match(nav, /href="\/admin\/review\?need=reply"><span class="context-nav__label">All replies/);
    assert.match(nav, /href="\/admin\/review\?type=field_entries" aria-current="page"><span class="context-nav__label">Field entries<\/span><span class="context-nav__count"><span class="visually-hidden">: <\/span>(\d+)</);
    assert.ok(nav.indexOf('Reply needed') < nav.indexOf('Decision needed'), 'replies come before decisions');
  });

  test('every Data screen table that names its main screen links to one that opens', async () => {
    const { TABLES } = await import('../../src/admin/tables.js');
    const hrefs = new Set(TABLES.filter((t) => t.mainScreen).map((t) => t.mainScreen.href));
    assert.ok(hrefs.size > 5);
    for (const href of hrefs) assert.equal((await people.admin.get(href)).status, 200, href);
  });

  test('Administration lists only what the person may open; others are refused', async () => {
    const res = await people.admin.get('/admin/administration').expect(200);
    for (const k of ['team', 'settings', 'data', 'activity']) assert.match(res.text, new RegExp(`data-overview-card="${k}"`));
    assert.match(res.text, /<h2 id="administration-advanced-title">Advanced tools<\/h2>/);
    await people.editor.get('/admin/administration').expect(403);
    await people.viewer.get('/admin/administration').expect(403);
  });

  test('Needs review is the landing screen; the work waiting outside it is one quiet line', async () => {
    const asEditor = await landing(people.editor);
    assert.equal(asEditor.landing, '/admin/review');
    assert.match(asEditor.text, /<h1 class="page-header__title">Needs review<\/h1>/);
    // Overdue check-ins (Home's third urgent card) are linked from here when there are any.
    const { overdueCheckins } = await import('../../src/admin/attention.js');
    const { count } = await overdueCheckins();
    if (count) assert.match(asEditor.text, /data-also="checkins-overdue"/);
    else assert.doesNotMatch(asEditor.text, /data-also="checkins-overdue"/);
    // Viewers can't act on the queue, so they don't land there.
    assert.equal((await landing(people.viewer)).landing, '/admin/crm');
  });
});

describe('Admin guide (§9.1, §20)', () => {
  const guideMd = readFileSync(`${ROOT_DIR}/docs/ADMIN_GUIDE.md`, 'utf8');
  const { headings } = renderMarkdown(guideMd);
  const ids = new Set(headings.map((h) => h.id));

  test('covers every §20 topic as its own heading', () => {
    for (const id of [
      'publishing-an-update',
      'approving-a-field-entry',
      'setting-up-a-check-in-plan',
      'exporting-the-crm',
      'answering-an-inquiry',
      'recording-a-consent-withdrawal',
      'adding-a-team-member',
      'signing-out-a-lost-phone',
    ]) {
      assert.ok(ids.has(id), `missing heading #${id}`);
    }
  });

  test('every area\'s help link goes to a heading that exists', () => {
    for (const a of ADMIN_AREAS) assert.ok(ids.has(a.guide), `${a.label} → #${a.guide}`);
  });

  test('renders inside the admin for every admin-site role, with a list of topics', async () => {
    for (const who of ['admin', 'editor', 'viewer']) {
      const res = await people[who].get('/admin/guide').expect(200);
      assert.match(res.text, /<h1 class="page-header__title">Admin guide<\/h1>/);
      assert.match(res.text, /<li><a href="#approving-a-field-entry">Approving a field entry<\/a><\/li>/);
      assert.match(res.text, /<h2 id="signing-out-a-lost-phone">Signing out a lost phone<\/h2>/);
      assert.equal((res.text.match(/<h1\b/g) ?? []).length, 1, 'exactly one h1');
    }
  });

  test('the renderer escapes HTML and refuses unsafe links', () => {
    const { html } = renderMarkdown(
      [
        '## Hello <script>alert(1)</script>',
        '',
        'Text with **bold**, a [safe link](/admin/crm?a=1&b=2), an [outside link](https://example.org)',
        'and a [bad link](javascript:alert(1)) or [another](//evil.example) <img src=x onerror=alert(1)>.',
        '',
        '- one',
        '- two **strong**',
        '1. first',
        '2. second',
      ].join('\n'),
    );
    assert.match(html, /<h2 id="hello-script-alert-1-script">Hello &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/h2>/);
    assert.match(html, /<strong>bold<\/strong>/);
    assert.match(html, /<a href="\/admin\/crm\?a=1&amp;b=2">safe link<\/a>/);
    assert.match(html, /<a href="https:\/\/example\.org" rel="noopener">outside link<\/a>/);
    assert.doesNotMatch(html, /javascript:alert\(1\)"/);
    assert.doesNotMatch(html, /href="\/\/evil/);
    assert.match(html, /bad link/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(html, /<ul><li>one<\/li><li>two <strong>strong<\/strong><\/li><\/ul>/);
    assert.match(html, /<ol><li>first<\/li><li>second<\/li><\/ol>/);
    assert.doesNotMatch(html, /<script|<img/);
  });
});
