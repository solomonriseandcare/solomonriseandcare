// Admin → Settings (§9.13) and Website → Navigation & footer, Brand and Emails (§8.6,
// §6.4, §13), plus the two admin Home cards they feed (§9.2, §8.8).
//
// What is proved here:
//  - Settings: admins only (§4); every value typed and range-checked, with the
//    message beside its field and nothing written on a refusal; each change audited
//    as settings.update with before and after (§15); switching field sign-in codes
//    off needs an explicit confirmation (§4 trade-off).
//  - Brand: the §6.4 accent rules (3:1 on both backgrounds, button words 4.5:1 with
//    the automatic dark/white switch), the refusal of colours that fail them, and
//    /brand.css serving the published colour (never a failing one); a logo uploaded
//    from the screen can be chosen and published at once (§6.4 "logo upload").
//  - Emails: unknown tokens and a dropped link are pointed out before anything is
//    saved, and a confirmed save goes ahead.
//  - The publishing rules shared with the page editor: drafts, publish, "Send for
//    approval" for editors while approval is required, stale forms, restore.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn, csrfFrom } from '../helpers/auth.js';
import { makePng } from '../fixtures/make-fixtures.mjs';

const { request, agent, db } = await createTestApp();
const cms = await import('../../src/services/cms.js');
const settings = await import('../../src/services/settings.js');
const versions = await import('../../src/services/versions.js');
const email = await import('../../src/services/email.js');
const shared = await import('../../public/js/admin/settings.js');
const brandCss = await import('../../src/routes/site/brand-css.js');

// server.js syncs the registry at boot; createApp() does not.
await cms.syncRegistry();

async function person(roles) {
  const user = await createUser({ roles });
  const a = agent();
  await signIn(a, user);
  return { user, a };
}

let admin;
let admin2;
let editor;
let viewer;
before(async () => {
  [admin, admin2, editor, viewer] = await Promise.all([person(['admin']), person(['admin']), person(['editor']), person(['viewer'])]);
});
after(async () => {
  settings.clearSettingsCache();
});

/** A urlencoded body with repeated names (business_days) the way a browser sends it. */
function encode(fields) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) for (const one of [v].flat()) p.append(k, one);
  return p.toString();
}

/** A form page: its CSRF token and the hidden "seen" stamps the server checks. */
async function formOf(a, path) {
  const page = await a.get(path).expect(200);
  const seen = Object.fromEntries([...page.text.matchAll(/name="(seen:[^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  return { html: page.text, csrf: csrfFrom(page.text), seen };
}

async function postForm(a, path, fields, { expect } = {}) {
  const { csrf, seen } = await formOf(a, path);
  const req = a.post(path).type('form').send(encode({ _csrf: csrf, ...seen, ...fields }));
  return expect ? req.expect(expect) : req;
}

const blockOf = (key) => db('content_blocks').where({ key }).first();
async function liveText(key) {
  const b = await blockOf(key);
  return (await db('content_versions').where({ id: b.published_version_id }).first())?.text_value;
}
async function draftText(key) {
  const b = await blockOf(key);
  return (await db('content_versions').where({ id: b.draft_version_id }).first())?.text_value;
}
const flashOf = (html) => /<p class="toast__text">([^<]*)<\/p>/.exec(html)?.[1];
const decode = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');

// ---------------------------------------------------------------------------------

describe('Settings (§9.13)', () => {
  const DEFAULT_FORM = {
    show_example_data: '1',
    require_publish_approval: '0',
    staff_time_zone: 'America/Denver',
    business_days: ['', '1', '2', '3', '4', '5'],
    inquiry_response_business_days: '5',
    auto_reply_enabled: '1',
    require_mfa_for_field: '0', // off by default (team decision, DECISIONS §44)
    field_photo_max_px: '1600',
    field_photo_quality: '0.7',
    field_wifi_only_default: '0',
    field_upcoming_days: '14',
    online_giving_link: '',
    notification_email: '',
  };
  const audits = (key) => db('audit_log').where({ action: 'settings.update', entity_id: key }).orderBy('id');

  test('only admins can open or change Settings (§4)', async () => {
    const res = await admin.a.get('/admin/settings').expect(200);
    for (const label of [
      'Show example data on the website',
      'Require approval before publishing',
      'Staff time zone',
      'Business days',
      'Inquiry response limit, in business days',
      'Send an automatic reply to each inquiry',
      'Require sign-in codes for field accounts',
      'Maximum photo size, in pixels along the longest side',
      'Photo quality',
      'Send photos on Wi-Fi only, unless field staff change it',
      'How far ahead to show upcoming check-ins, in days',
      'Online giving link',
      'Notification email',
    ]) {
      assert.ok(res.text.includes(label), `shows "${label}"`);
    }
    // The limits come from the service's own rules, so help and rule never drift apart.
    assert.match(res.text, /From 1 to 60\./);
    await editor.a.get('/admin/settings').expect(403);
    await viewer.a.get('/admin/settings').expect(403);
    const csrf = csrfFrom((await editor.a.get('/admin/website/navigation').expect(200)).text);
    await editor.a.post('/admin/settings').type('form').send(encode({ _csrf: csrf, ...DEFAULT_FORM, auto_reply_enabled: '0' })).expect(403);
    assert.equal(await settings.getSetting('auto_reply_enabled'), true);
  });

  test('saves typed values and audits each change with its before and after (§15)', async () => {
    const res = await postForm(
      admin.a,
      '/admin/settings',
      { ...DEFAULT_FORM, inquiry_response_business_days: '7', business_days: ['', '1', '2', '3', '4'], online_giving_link: 'https://give.example.org/srca', auto_reply_enabled: '0' },
      { expect: 303 },
    );
    assert.equal(res.headers.location, '/admin/settings');
    settings.clearSettingsCache();
    const now = await settings.getSettings();
    assert.equal(now.inquiry_response_business_days, 7);
    assert.deepEqual(now.business_days, [1, 2, 3, 4]);
    assert.equal(now.online_giving_link, 'https://give.example.org/srca');
    assert.equal(now.auto_reply_enabled, false);
    assert.equal(now.field_upcoming_days, 14, 'untouched settings keep their value');

    const [row] = await audits('inquiry_response_business_days');
    assert.equal(row.actor_user_id, admin.user.id);
    assert.deepEqual(row.before, { inquiry_response_business_days: 5 });
    assert.deepEqual(row.after, { inquiry_response_business_days: 7 });
    assert.equal((await audits('business_days')).length, 1);
    assert.equal((await audits('field_upcoming_days')).length, 0, 'unchanged values are not audited');

    const page = await admin.a.get('/admin/settings').expect(200);
    assert.equal(flashOf(page.text), 'Settings saved.');
    assert.match(page.text, /Last changed [A-Z][a-z]{2} \d{1,2}, \d{4} by /);

    await postForm(admin.a, '/admin/settings', DEFAULT_FORM, { expect: 303 });
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting('auto_reply_enabled'), true);
  });

  test('refuses bad values with a message beside each field, and writes nothing', async () => {
    const before = await db('audit_log').where({ action: 'settings.update' }).count({ n: '*' }).first();
    const res = await postForm(
      admin.a,
      '/admin/settings',
      {
        ...DEFAULT_FORM,
        online_giving_link: 'http://insecure.example.org/give',
        field_upcoming_days: '90',
        field_photo_quality: 'sharp',
        business_days: [''],
        staff_time_zone: 'Mars/Olympus_Mons',
        notification_email: 'not an email',
        // A valid change alongside: refused too, because the form is one save.
        inquiry_response_business_days: '9',
      },
      { expect: 422 },
    );
    const html = decode(res.text);
    assert.match(html, /Nothing was saved/);
    assert.match(html, /id="setting-online_giving_link-error">Enter a full web address starting with https:\/\/\./);
    assert.match(html, /id="setting-field_upcoming_days-error">Enter a whole number from 1 to 60\./);
    assert.match(html, /id="setting-field_photo_quality-error">Enter a number from 0\.4 to 0\.95\./);
    assert.match(html, /id="setting-business_days-error">Choose at least one business day\./);
    assert.match(html, /id="setting-staff_time_zone-error">Choose a time zone from the list\./);
    assert.match(html, /id="setting-notification_email-error">/);
    // What was typed stays in the form.
    assert.match(html, /value="http:\/\/insecure\.example\.org\/give"/);
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting('inquiry_response_business_days'), 5);
    assert.equal(await settings.getSetting('online_giving_link'), null);
    const after = await db('audit_log').where({ action: 'settings.update' }).count({ n: '*' }).first();
    assert.equal(after.n, before.n);
  });

  test('a request that leaves a setting out leaves it unchanged', async () => {
    await postForm(admin.a, '/admin/settings', { field_upcoming_days: '21' }, { expect: 303 });
    settings.clearSettingsCache();
    const now = await settings.getSettings();
    assert.equal(now.field_upcoming_days, 21);
    assert.equal(now.show_example_data, true, 'a missing checkbox is not read as "off"');
    assert.equal(now.require_mfa_for_field, false);
    await postForm(admin.a, '/admin/settings', { field_upcoming_days: '14' }, { expect: 303 });
  });

  test('switching field sign-in codes off needs an explicit confirmation, and is audited (§4)', async () => {
    // Off by default (DECISIONS §44): turn it on first. That needs no confirmation,
    // because it only makes accounts safer.
    await postForm(admin.a, '/admin/settings', { ...DEFAULT_FORM, require_mfa_for_field: '1' }, { expect: 303 });
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting('require_mfa_for_field'), true);
    const page = await admin.a.get('/admin/settings').expect(200);
    assert.match(page.text, /data-mfa-warning/);
    assert.match(page.text, /could then send entries and photos as that person/);

    const refused = await postForm(admin.a, '/admin/settings', { ...DEFAULT_FORM, require_mfa_for_field: '0' }, { expect: 422 });
    assert.match(decode(refused.text), /tick “I understand the risk”/);
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting('require_mfa_for_field'), true);

    const ok = await postForm(admin.a, '/admin/settings', { ...DEFAULT_FORM, require_mfa_for_field: '0', confirm_mfa_off: '1' }, { expect: 303 });
    assert.equal(ok.headers.location, '/admin/settings');
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting('require_mfa_for_field'), false);
    const [row] = await db('audit_log').where({ action: 'settings.update', entity_id: 'require_mfa_for_field' }).orderBy('id', 'desc');
    assert.deepEqual([row.before, row.after], [{ require_mfa_for_field: true }, { require_mfa_for_field: false }]);
    assert.equal(row.actor_user_id, admin.user.id);
    const flash = flashOf((await admin.a.get('/admin/settings').expect(200)).text);
    assert.match(decode(flash), /sign in with a password only/);

    // Back to the default (off) for the tests that follow.
    await postForm(admin.a, '/admin/settings', DEFAULT_FORM, { expect: 303 });
    settings.clearSettingsCache();
    assert.equal(await settings.getSetting('require_mfa_for_field'), false);
  });
});

// ---------------------------------------------------------------------------------

describe('the §6.4 accent rule (shared by the live check and the server)', () => {
  test('the default coral passes, with dark button words and a note about the light background', () => {
    const r = shared.checkAccent('#FF6B57');
    assert.equal(r.ok, true);
    assert.equal(r.hex, '#ff6b57');
    assert.equal(r.onAccent, '#2b0d07');
    assert.ok(r.ratios.paper < 3, 'coral is about 2.7:1 on paper (§6.4)');
    assert.equal(r.notes.length, 1);
  });

  test('colours are refused where the accent would be unreadable', () => {
    const codes = (c) => shared.checkAccent(c).problems.map((p) => p.code);
    assert.deepEqual(codes('#ffff00'), ['paper'], 'yellow vanishes on the light background');
    assert.deepEqual(codes('#ff6b58'), ['paper'], 'only the default itself is exempt');
    assert.deepEqual(codes('#000000'), ['deep'], 'black vanishes on the dark background');
    assert.deepEqual(codes('#1a8a7f'), ['text'], 'neither dark nor white words reach 4.5:1');
    assert.deepEqual(codes('teal'), ['format']);
    assert.deepEqual(codes(''), ['format']);
  });

  test('button words switch to white only when dark words would fall short', () => {
    assert.equal(shared.checkAccent('#c0392b').onAccent, '#ffffff');
    assert.equal(shared.checkAccent('#c0392b').ok, true);
    assert.equal(shared.checkAccent('#d9534f').onAccent, '#2b0d07');
    assert.equal(shared.checkAccent('#d9534f').ok, true);
    assert.equal(shared.normalizeHex('#F65'), '#ff6655');
  });

  test('ratios match WCAG and are shown rounded down', () => {
    assert.equal(shared.contrastRatio('#ffffff', '#000000'), 21);
    assert.equal(shared.formatRatio(2.96), '2.9:1');
    assert.equal(shared.formatRatio(4.5), '4.5:1');
  });
});

describe('Website → Brand (§6.4, §6.5, §8.6)', () => {
  const ACCENT = 'global.brand.accent';

  test('everyone with website access can look; viewers cannot change it', async () => {
    const res = await viewer.a.get('/admin/website/brand').expect(200);
    assert.match(res.text, /Accent colour/);
    assert.match(res.text, /id="brand-accent"[^>]*readonly/);
    assert.doesNotMatch(res.text, /name="action" value="publish"/);
    const csrf = csrfFrom(res.text);
    await viewer.a.post('/admin/website/brand').type('form').send(encode({ _csrf: csrf, accent: '#c0392b', action: 'publish' })).expect(403);
  });

  test('lists the seeded brand-kit logos to pick from', async () => {
    const res = await editor.a.get('/admin/website/brand').expect(200);
    assert.match(res.text, /The standard SRCA logo/);
    const svgLogos = await db('media').where({ kind: 'site_image', mime_type: 'image/svg+xml' }).whereNull('deleted_at').pluck('id');
    for (const id of svgLogos) assert.match(res.text, new RegExp(`name="logo" value="${id}"`));
  });

  test('a new logo can be uploaded on the screen, then chosen and published at once (§6.4 "logo upload")', async () => {
    const page = await editor.a.get('/admin/website/brand').expect(200);
    // Drawn hidden and shown by settings.js (the browser shrinks the picture and strips
    // camera details first); without the script the page still points at Photos & files.
    assert.match(page.text, /<div class="field" data-logo-upload hidden>/);
    const fileInput = /<input class="control" type="file" id="brand-logo-upload"[^>]*>/.exec(page.text)?.[0];
    assert.ok(fileInput, 'an upload box beside the logo choices');
    assert.doesNotMatch(fileInput, /name=/, 'the file is sent to the library, never with the form');
    assert.match(page.text, /<label class="field__label" for="brand-logo-upload">Or upload a new logo<\/label>/);
    assert.match(page.text, /data-logo-upload-fallback>To use another picture, upload it there first/);
    const viewerPage = await viewer.a.get('/admin/website/brand').expect(200);
    assert.doesNotMatch(viewerPage.text, /brand-logo-upload|data-logo-upload-fallback/, 'viewers cannot upload');

    // The same request the screen's script makes (resize.js uploadToLibrary).
    const { csrfToken } = (await editor.a.get('/api/auth/session').expect(200)).body;
    const up = await editor.a
      .post('/api/admin/media')
      .set('X-CSRF-Token', csrfToken)
      .attach('file', makePng({ width: 300, height: 90 }), { filename: 'new-logo.png', contentType: 'image/png' })
      .expect(201);
    const { id, kind, usable } = up.body.item;
    assert.equal(kind, 'site_image');
    assert.equal(usable, true, 'the script only offers a picture the server will take');

    const listed = await editor.a.get('/admin/website/brand').expect(200);
    assert.match(listed.text, new RegExp(`name="logo" value="${id}"`), 'listed on the next visit too');

    try {
      await postForm(admin.a, '/admin/website/brand', { logo: id, action: 'publish' }, { expect: 303 });
      const block = await blockOf('global.brand.logo');
      const live = await db('content_versions').where({ id: block.published_version_id }).first();
      assert.equal(live.media_id, id);
      assert.equal(live.decorative, true);
      const home = await request.get('/').expect(200);
      assert.match(home.text, new RegExp(`src="/media/${id}`));
    } finally {
      await postForm(admin.a, '/admin/website/brand', { logo: '', action: 'publish' }, { expect: 303 });
    }
  });

  test('a picture outside the listed ones may be saved only if it is a website image the public may see', async () => {
    const { csrfToken } = (await editor.a.get('/api/auth/session').expect(200)).body;
    const up = await editor.a
      .post('/api/admin/media')
      .set('X-CSRF-Token', csrfToken)
      .attach('file', makePng({ width: 120, height: 40 }), { filename: 'old-logo.png', contentType: 'image/png' })
      .expect(201);
    const { id } = up.body.item;
    // Pushed past the 60 the screen lists: older than 60 newer website images (rows
    // only; the listing never reads the bytes).
    await db('media').where({ id }).update({ created_at: new Date('2000-01-01T00:00:00Z') });
    const filler = await db('media')
      .insert(
        Array.from({ length: 60 }, (_, i) => ({
          kind: 'site_image',
          mime_type: 'image/png',
          width: 10,
          height: 10,
          byte_size: 100,
          sha256: (i + 1).toString(16).padStart(64, 'f'),
          review_status: 'approved',
          caption: `Filler picture ${i + 1}`,
        })),
      )
      .returning('id');
    try {
      const page = await editor.a.get('/admin/website/brand').expect(200);
      assert.doesNotMatch(page.text, new RegExp(`name="logo" value="${id}"`), 'not among the pictures listed');
      await postForm(editor.a, '/admin/website/brand', { logo: id, action: 'save' }, { expect: 303 });
      assert.equal((await db('content_versions').where({ id: (await blockOf('global.brand.logo')).draft_version_id }).first()).media_id, id);
      const after = await editor.a.get('/admin/website/brand').expect(200);
      assert.match(after.text, new RegExp(`name="logo" value="${id}" checked`), 'the saved choice is always listed, and chosen');
      assert.doesNotMatch(after.text, /Can’t be shown publicly/, 'and not marked as unusable when it is usable');
    } finally {
      await db('media').whereIn('id', filler.map((r) => r.id)).delete();
    }

    // Kept internal: no longer one the public may see, so it is refused as a new choice
    // (once it is the saved one, it stays listed and the §8.7 guardrail speaks at publishing).
    await postForm(admin.a, '/admin/website/brand', { action: 'discard' }, { expect: 303 });
    await db('media').where({ id }).update({ keep_internal: true });
    const hidden = await postForm(editor.a, '/admin/website/brand', { logo: id, action: 'save' }, { expect: 422 });
    assert.match(decode(hidden.text), /Choose one of the images shown, or the standard SRCA logo/);

    const malformed = await postForm(editor.a, '/admin/website/brand', { logo: 'not-a-picture', action: 'save' }, { expect: 422 });
    assert.match(decode(malformed.text), /Choose one of the images shown, or the standard SRCA logo/, 'the field explains, not a server error');
  });

  test('refuses an accent that fails the contrast rules, and saves nothing', async () => {
    const before = await db('content_versions as v').join('content_blocks as b', 'b.id', 'v.block_id').where('b.key', ACCENT).count({ n: '*' }).first();
    const res = await postForm(editor.a, '/admin/website/brand', { accent: '#ffff00', action: 'publish' }, { expect: 422 });
    const html = decode(res.text);
    assert.match(html, /Nothing was saved/);
    assert.match(html, /Too light against the light page background: 1\.0:1, and it needs at least 3:1/);
    assert.match(html, /This colour can’t be used/);
    const after = await db('content_versions as v').join('content_blocks as b', 'b.id', 'v.block_id').where('b.key', ACCENT).count({ n: '*' }).first();
    assert.equal(after.n, before.n);
    assert.equal(await liveText(ACCENT), '#ff6b57');
  });

  test('a readable accent is published, audited, and served by /brand.css with the right button words', async () => {
    const css0 = await request.get('/brand.css').expect(200).expect('Content-Type', /text\/css/).expect('Cache-Control', 'public, max-age=60');
    assert.match(css0.text, /--accent:#ff6b57;--on-accent:#2b0d07/);
    // A browser that has it revalidates for free.
    await request.get('/brand.css').set('If-None-Match', css0.headers.etag).expect(304);

    await postForm(admin.a, '/admin/website/brand', { accent: '#C0392B', action: 'publish' }, { expect: 303 });
    assert.equal(await liveText(ACCENT), '#c0392b', 'stored normalised');
    const block = await blockOf(ACCENT);
    const audit = await db('audit_log').where({ action: 'content.publish', entity_id: String(block.id) }).orderBy('id', 'desc').first();
    assert.equal(audit.after.textValue, '#c0392b');
    assert.equal(audit.before.textValue, '#ff6b57');

    const css1 = await request.get('/brand.css').expect(200);
    assert.match(css1.text, /--accent:#c0392b;--on-accent:#ffffff/);
    assert.notEqual(css1.headers.etag, css0.headers.etag);
  });

  test('"Reset to default" puts the original coral in the draft; publishing brings it back', async () => {
    const { csrf, seen } = await formOf(admin.a, '/admin/website/brand');
    await admin.a
      .post('/admin/website/brand')
      .type('form')
      .send(encode({ _csrf: csrf, action: 'reset_accent', [`seen:${ACCENT}`]: seen[`seen:${ACCENT}`] }))
      .expect(303);
    assert.equal(await draftText(ACCENT), '#ff6b57');
    assert.equal(await liveText(ACCENT), '#c0392b', 'the website changes only on publish');
    await postForm(admin.a, '/admin/website/brand', { action: 'publish' }, { expect: 303 });
    assert.match((await request.get('/brand.css').expect(200)).text, /--accent:#ff6b57/);
  });

  test('a draft colour shows only in staff preview, never to visitors', async () => {
    await postForm(editor.a, '/admin/website/brand', { accent: '#c0392b', action: 'save' }, { expect: 303 });
    try {
      const staff = await editor.a.get('/brand.css?preview=1').expect(200).expect('Cache-Control', 'private, no-store');
      assert.match(staff.text, /--accent:#c0392b/);
      const visitor = await request.get('/brand.css?preview=1').expect(200).expect('Cache-Control', 'public, max-age=60');
      assert.match(visitor.text, /--accent:#ff6b57/);
      assert.match((await editor.a.get('/brand.css').expect(200)).text, /--accent:#ff6b57/, 'without ?preview, staff see the live colour');
    } finally {
      await postForm(editor.a, '/admin/website/brand', { action: 'discard' }, { expect: 303 });
    }
  });

  test('/brand.css never serves a stored colour that fails the rules, and Brand says so', async () => {
    const block = await blockOf(ACCENT);
    // As if typed somewhere that skips the check (the Data screen, an old rule).
    await versions.saveDraft('content_block', block.id, { textValue: '#ffff00' }, { user: admin.user });
    await versions.publish('content_block', block.id, { user: admin.user });
    assert.match((await request.get('/brand.css').expect(200)).text, /--accent:#ff6b57;--on-accent:#2b0d07/);
    assert.equal(brandCss.accentFor(await cms.loadContent({ fresh: true })).fellBack, true);
    const page = await admin.a.get('/admin/website/brand').expect(200);
    assert.match(decode(page.text), /visitors see the original coral instead/);
    await postForm(admin.a, '/admin/website/brand', { accent: '#ff6b57', action: 'publish' }, { expect: 303 });
  });

  test('a seeded logo can be chosen and published; anything else is refused', async () => {
    const logo = await db('media').where({ kind: 'site_image', mime_type: 'image/svg+xml' }).whereNull('deleted_at').first('id');
    assert.ok(logo, 'the seed has brand-kit logos in Photos & files');
    const bad = await postForm(editor.a, '/admin/website/brand', { logo: '00000000-0000-4000-8000-000000000000', action: 'save' }, { expect: 422 });
    assert.match(decode(bad.text), /Choose one of the images shown/);

    await postForm(admin.a, '/admin/website/brand', { logo: logo.id, action: 'publish' }, { expect: 303 });
    const block = await blockOf('global.brand.logo');
    const live = await db('content_versions').where({ id: block.published_version_id }).first();
    assert.equal(live.media_id, logo.id);
    assert.equal(live.decorative, true, 'the name beside it is the link text');
    const home = await request.get('/').expect(200);
    assert.match(home.text, new RegExp(`src="/media/${logo.id}`));

    await postForm(admin.a, '/admin/website/brand', { logo: '', action: 'publish' }, { expect: 303 });
    const back = await blockOf('global.brand.logo');
    assert.equal((await db('content_versions').where({ id: back.published_version_id }).first()).media_id, null);
  });

  test('a draft that fails a publish guardrail (§8.7) stays saved, and the field says why', async () => {
    const logo = await db('media').where({ kind: 'site_image', mime_type: 'image/svg+xml' }).whereNull('deleted_at').first('id');
    await postForm(admin.a, '/admin/website/brand', { logo: logo.id, action: 'save' }, { expect: 303 });
    // The picture stops being publicly usable between saving and publishing.
    await db('media').where({ id: logo.id }).update({ review_status: 'rejected' });
    try {
      const res = await postForm(admin.a, '/admin/website/brand', { action: 'publish' }, { expect: 422 });
      const html = decode(res.text);
      assert.match(html, /id="brand-logo-error">This photo can’t be used publicly/);
      assert.match(html, /Can’t be shown publicly/, 'the saved choice stays listed, marked');
      const block = await blockOf('global.brand.logo');
      assert.equal((await db('content_versions').where({ id: block.draft_version_id }).first()).media_id, logo.id);
      assert.equal((await db('content_versions').where({ id: block.published_version_id }).first()).media_id, null);
    } finally {
      await db('media').where({ id: logo.id }).update({ review_status: 'approved' });
      await postForm(admin.a, '/admin/website/brand', { action: 'discard' }, { expect: 303 });
    }
  });
});

// ---------------------------------------------------------------------------------

describe('Website → Navigation & footer (§6.1, §6.2, §8.6)', () => {
  const ABOUT = 'global.nav.about';

  test('lists every menu and footer label from global.js, and no brand ones', async () => {
    const { NAV_KEYS } = await import('../../src/routes/admin/website-settings.js');
    const { REGISTRY } = await import('../../src/content/registry.js');
    const expected = REGISTRY.filter((b) => b.module === 'global.js' && b.type === 'text' && !b.key.startsWith('global.brand.')).map((b) => b.key);
    assert.deepEqual([...NAV_KEYS], expected);
    for (const k of ['global.nav.impact', 'global.nav.universities', 'global.footer.cta_heading', 'global.footer.email']) assert.ok(NAV_KEYS.includes(k), k);
    const res = await viewer.a.get('/admin/website/navigation').expect(200);
    for (const k of NAV_KEYS) assert.ok(res.text.includes(`name="${k}"`), `field for ${k}`);
    assert.doesNotMatch(res.text, /name="global\.brand\./);
    assert.match(res.text, /readonly/, 'viewers see the words but cannot change them');
  });

  test('a renamed menu item is saved as a draft, then published to the public site', async () => {
    await postForm(editor.a, '/admin/website/navigation', { [ABOUT]: 'About SRCA', action: 'save' }, { expect: 303 });
    assert.equal(await draftText(ABOUT), 'About SRCA');
    assert.equal(await liveText(ABOUT), 'About');
    const page = await editor.a.get('/admin/website/navigation').expect(200);
    assert.match(page.text, /Not published yet/);
    assert.match(page.text, /1 change is not on the website yet/);

    await postForm(editor.a, '/admin/website/navigation', { action: 'publish' }, { expect: 303 });
    assert.equal(await liveText(ABOUT), 'About SRCA');
    const site = await request.get('/about').expect(200);
    assert.match(site.text, /data-cms-key="global\.nav\.about"[^>]*>About SRCA</);
  });

  test('refuses an empty or too-long label before anything is written', async () => {
    const res = await postForm(editor.a, '/admin/website/navigation', { 'global.nav.impact': '   ', 'global.nav.contact': 'x'.repeat(31), action: 'publish' }, { expect: 422 });
    const html = decode(res.text);
    assert.match(html, /id="block-global-nav-impact-error">This can’t be empty\./);
    assert.match(html, /id="block-global-nav-contact-error">This is 31 characters long\. Use at most 30\./);
    assert.equal(await liveText('global.nav.impact'), 'Our impact');
  });

  test('a form drawn before someone else’s change is refused, not silently overwritten (§9.5)', async () => {
    const stale = await formOf(editor.a, '/admin/website/navigation');
    await postForm(admin2.a, '/admin/website/navigation', { 'global.nav.contact': 'Contact us', action: 'save' }, { expect: 303 });
    const res = await editor.a
      .post('/admin/website/navigation')
      .type('form')
      .send(encode({ _csrf: stale.csrf, ...stale.seen, 'global.nav.contact': 'Get in touch', action: 'save' }))
      .expect(409);
    assert.match(decode(res.text), /Someone else changed this while you were editing/);
    assert.equal(await draftText('global.nav.contact'), 'Contact us');
    // Publishing a draft the person never saw is refused the same way.
    const res2 = await editor.a.post('/admin/website/navigation').type('form').send(encode({ _csrf: stale.csrf, ...stale.seen, action: 'publish' })).expect(409);
    assert.match(decode(res2.text), /Someone else changed this/);
    await postForm(admin2.a, '/admin/website/navigation', { action: 'discard' }, { expect: 303 });
    assert.equal(await draftText('global.nav.contact'), 'Contact', 'discarding goes back to the live words');
  });

  test('while approval is required, an editor’s Publish sends the change to an admin (§4 note 1)', async () => {
    await settings.setSetting('require_publish_approval', true, admin.user);
    try {
      const page = await editor.a.get('/admin/website/navigation').expect(200);
      assert.match(page.text, /value="publish">Send for approval</);
      await postForm(editor.a, '/admin/website/navigation', { 'global.nav.impact': 'Our results', action: 'publish' }, { expect: 303 });
      const block = await blockOf('global.nav.impact');
      assert.ok(block.approval_requested_at, 'waiting for approval');
      assert.equal(block.approval_requested_by, editor.user.id);
      assert.equal(await liveText('global.nav.impact'), 'Our impact', 'the website has not changed');
      assert.ok(await db('audit_log').where({ action: 'content.request_approval', entity_id: String(block.id) }).first());
      assert.match(decode(flashOf((await editor.a.get('/admin/website/navigation').expect(200)).text)), /sent for approval/);

      const asAdmin = await admin.a.get('/admin/website/navigation').expect(200);
      assert.match(asAdmin.text, /Sent for approval/);
      assert.match(asAdmin.text, /value="publish">Publish changes</);
      // DECISIONS §62: Needs review (the admin's landing screen) counts it.
      const home = await admin.a.get('/admin/review').expect(200);
      assert.match(home.text, /href="\/admin\/review\?type=website_pages"><span class="context-nav__label">[^<]*<\/span><span class="context-nav__count"><span class="visually-hidden">: <\/span>[1-9]/);

      await postForm(admin.a, '/admin/website/navigation', { action: 'publish' }, { expect: 303 });
      assert.equal(await liveText('global.nav.impact'), 'Our results');
      assert.equal((await blockOf('global.nav.impact')).approval_requested_at, null);
    } finally {
      await settings.setSetting('require_publish_approval', false, admin.user);
      settings.clearSettingsCache();
    }
  });

  test('an earlier version can be restored into the draft, only from its own screen', async () => {
    const block = await blockOf(ABOUT);
    const v1 = await db('content_versions').where({ block_id: block.id, version_no: 1 }).first();
    const page = await formOf(admin.a, '/admin/website/navigation');
    assert.match(page.html, new RegExp(`form="website-restore" name="versionId" value="${v1.id}"`));
    // The Brand screen can't be used to restore a menu label.
    await admin.a.post('/admin/website/restore').type('form').send(encode({ _csrf: page.csrf, versionId: String(v1.id), back: 'brand' })).expect(404);
    const res = await admin.a.post('/admin/website/restore').type('form').send(encode({ _csrf: page.csrf, versionId: String(v1.id), back: 'navigation' })).expect(303);
    assert.equal(res.headers.location, '/admin/website/navigation#block-global-nav-about');
    assert.equal(await draftText(ABOUT), 'About');
    assert.equal(await liveText(ABOUT), 'About SRCA');
    await postForm(admin.a, '/admin/website/navigation', { action: 'publish' }, { expect: 303 });
    assert.equal(await liveText(ABOUT), 'About');
  });
});

// ---------------------------------------------------------------------------------

describe('Website → Emails (§8.6, §13)', () => {
  const SUBJECT = 'emails.inquiry_auto_reply.subject';
  const BODY = 'emails.inquiry_auto_reply.body';

  test('the token check finds unknown tokens, near misses and a dropped link', () => {
    const tokens = { name: { label: 'their name' }, link: { label: 'the link', url: true } };
    const r = shared.findTokenProblems({ subject: 'Hi {Name}', body: 'Hello {nmae}, see {link} {nmae}' }, tokens);
    assert.deepEqual(r.unknown, [
      { written: '{Name}', suggestion: '{name}' },
      { written: '{nmae}', suggestion: null },
    ]);
    assert.deepEqual(r.missing, []);
    assert.deepEqual(shared.findTokenProblems({ body: 'Hello {name}' }, tokens).missing, ['link']);
    assert.deepEqual(shared.findTokenProblems({ subject: '{name}', body: '{name} {link}' }, tokens), { unknown: [], missing: [] });
  });

  test('lists every §13 template and the shared footer', async () => {
    const res = await viewer.a.get('/admin/website/emails').expect(200);
    for (const t of email.EMAIL_TEMPLATES) assert.match(res.text, new RegExp(`href="/admin/website/emails/${t.key}"`));
    assert.match(res.text, /href="\/admin\/website\/emails\/common"/);
    await viewer.a.get('/admin/website/emails/no_such_email').expect(404);
  });

  test('shows the tokens as chips, and a preview with example words', async () => {
    const res = await editor.a.get('/admin/website/emails/staff_invite').expect(200);
    for (const chip of ['{inviter}', '{roles}', '{link}', '{expires}']) assert.ok(res.text.includes(`<span class="badge">${chip}</span>`), chip);
    assert.match(res.text, /data-token="link"/);
    assert.match(decode(res.text), /<strong>Subject:<\/strong> You're invited to the SRCA staff site/);
    assert.match(res.text, /\[who sent the invite\] has invited you/);
  });

  test('an unknown token holds the save with a warning; confirming saves it', async () => {
    const res = await postForm(editor.a, '/admin/website/emails/inquiry_auto_reply', { [SUBJECT]: 'Thanks, {Name}', action: 'save' }, { expect: 422 });
    const html = decode(res.text);
    assert.match(html, /\{Name\} is not something this email can fill in, so it would be sent exactly as typed\. Did you mean \{name\}\?/);
    assert.match(html, /name="accept_tokens" value="1"/);
    assert.match(html, /value="Thanks, \{Name\}"/, 'what was typed stays in the form');
    assert.equal(await draftText(SUBJECT), 'Thank you for contacting SRCA');

    await postForm(editor.a, '/admin/website/emails/inquiry_auto_reply', { [SUBJECT]: 'Thanks, {Name}', accept_tokens: '1', action: 'save' }, { expect: 303 });
    assert.equal(await draftText(SUBJECT), 'Thanks, {Name}');
    // Already confirmed words don't ask again on the next save.
    await postForm(editor.a, '/admin/website/emails/inquiry_auto_reply', { [SUBJECT]: 'Thanks, {Name}', [BODY]: 'Hello {name}, thank you.', action: 'save' }, { expect: 303 });
    await postForm(editor.a, '/admin/website/emails/inquiry_auto_reply', { action: 'discard' }, { expect: 303 });
    assert.equal(await draftText(SUBJECT), 'Thank you for contacting SRCA');
  });

  test('a message that drops its link is pointed out before saving', async () => {
    const res = await postForm(
      editor.a,
      '/admin/website/emails/staff_invite',
      { 'emails.staff_invite.body': 'Hello, you are invited. See you soon.', action: 'publish' },
      { expect: 422 },
    );
    assert.match(decode(res.text), /The message no longer includes \{link\} \(the link\), so the person would have no way to open it\./);
    assert.equal(await liveText('emails.staff_invite.body'), (await import('../../src/content/pages/emails.js')).TEMPLATES_BY_KEY.get('staff_invite').body);
  });

  test('words a template declares beyond its subject and message are on its own screen', async () => {
    const { DIGEST_LINES, replyStarterKey } = await import('../../src/content/pages/emails.js');
    const { settingsScreenFor } = await import('../../src/routes/admin/website-settings.js');
    const digest = await viewer.a.get('/admin/website/emails/overdue_digest').expect(200);
    assert.match(digest.text, /Lines in the list of overdue items/);
    for (const key of Object.values(DIGEST_LINES)) {
      assert.match(digest.text, new RegExp(`<input class="control" type="text" id="[^"]+" name="${key.replaceAll('.', '\\.')}"`), `${key} is a one-line field`);
      assert.equal(settingsScreenFor(key), `/admin/website/emails/overdue_digest#block-${key.replaceAll('.', '-')}`);
    }
    const reply = await viewer.a.get('/admin/website/emails/crm_reply').expect(200);
    assert.match(reply.text, /Starting texts for replies/);
    assert.match(reply.text, new RegExp(`<textarea[^>]+name="${replyStarterKey('giving_options').replaceAll('.', '\\.')}"`));

    // Saved and restored like the message itself.
    const line = DIGEST_LINES.inquiryLine;
    await postForm(editor.a, '/admin/website/emails/overdue_digest', { [line]: '- #{inquiry_number}, due {reply_due}', action: 'save' }, { expect: 303 });
    assert.equal(await draftText(line), '- #{inquiry_number}, due {reply_due}');
    await postForm(editor.a, '/admin/website/emails/overdue_digest', { action: 'discard' }, { expect: 303 });
  });

  test('published words are what the next email uses', async () => {
    await postForm(admin.a, '/admin/website/emails/inquiry_auto_reply', { [SUBJECT]: 'Thanks for writing, {name}', action: 'publish' }, { expect: 303 });
    const out = await email.renderEmail('inquiry_auto_reply', { name: 'Sam' });
    assert.equal(out.subject, 'Thanks for writing, Sam');
  });
});

// ---------------------------------------------------------------------------------

describe('admin Home’s cards, where they live now (§9.2, §8.8, DECISIONS §62)', () => {
  test('"sections still need SRCA’s own words" (Live pages) links each placeholder to where it is filled in', async () => {
    const needs = await cms.listNeedsContent();
    const sections = new Set(needs.map((r) => `${r.page}|${r.section}`)).size;
    const res = await editor.a.get('/admin/website').expect(200);
    assert.match(res.text, new RegExp(`<h2 id="needs-content-title">${sections} sections? still needs? SRCA’s own words</h2>`));
    const review = await editor.a.get('/admin/review').expect(200);
    assert.match(review.text, new RegExp(`<a href="/admin/website#needs-content" data-also="needs-content">${sections} website sections? still needs? SRCA’s own words</a>`));
    for (const r of needs) assert.ok(res.text.includes(`data-needs-key="${r.key}"`), `link for ${r.key}`);
    const other = needs.find((r) => !r.key.startsWith('global.'));
    if (other) assert.ok(res.text.includes(`href="/admin/website/text?page=${encodeURIComponent(other.page)}&amp;q=`), 'other placeholders open All text & images');
  });

  test('publishing the owner’s own words takes a placeholder off the list', async () => {
    assert.match((await admin.a.get('/admin/website').expect(200)).text, /data-needs-key="contact\.people\.empty"/);
    const block = await db('content_blocks').where({ key: 'contact.people.empty' }).first('id');
    await versions.saveDraft('content_block', block.id, { textValue: 'Please write to us with the form on this page.' }, { user: admin.user });
    await versions.publish('content_block', block.id, { user: admin.user });
    const res = await admin.a.get('/admin/website').expect(200);
    assert.doesNotMatch(res.text, /data-needs-key="contact\.people\.empty"/);
  });

  test('saved drafts nobody has published are pointed at from Needs review; empty sections say approval is off', async () => {
    await postForm(admin.a, '/admin/website/navigation', { 'global.nav.impact': 'What we have done', action: 'save' }, { expect: 303 });
    const res = await admin.a.get('/admin/review').expect(200);
    assert.match(decode(res.text), /data-approvals-section="website_pages"[\s\S]*?only while “Require approval before publishing” is on/);
    assert.match(decode(res.text), /<a href="\/admin\/website" data-also="website-drafts">\d+ website changes? saved but not published<\/a>/);
    await postForm(admin.a, '/admin/website/navigation', { action: 'discard' }, { expect: 303 });
  });
});
