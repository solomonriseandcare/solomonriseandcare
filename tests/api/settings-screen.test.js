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

// The old one-form Settings screen (§9.13) is gone (brief §2.11): its tests went with it;
// the new Settings tabs are tests/api/settings-account.test.js, settings-preferences.test.js
// and settings-organization.test.js.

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

// Website → Brand and Navigation & footer moved into the Website editor's Header & footer
// view (brief 2.4, the website-editor package); Website → Emails moved to Inquiries →
// Automatic emails (brief 2.5, tests/api/inquiries-emails.test.js). Their old addresses
// are 301 rows in src/admin/redirects/inquiries.js.

describe('admin Home’s cards, where they live now (§9.2, §8.8, DECISIONS §62)', () => {
  test('"sections still need SRCA’s own words" (Live pages) links each placeholder to where it is filled in', async () => {
    const needs = await cms.listNeedsContent();
    const sections = new Set(needs.map((r) => `${r.page}|${r.section}`)).size;
    const res = await editor.a.get('/admin/website').expect(200);
    assert.match(res.text, new RegExp(`<h2 id="needs-content-title">${sections} sections? still needs? SRCA’s own words</h2>`));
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

});
