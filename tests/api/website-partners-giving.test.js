// About's partners and Donate's "Give online" link became website content (brief §2.4,
// §3; DECISIONS "Website editor"): a CMS list and a Donate page block. The first boot
// of the new code copies the old values in once (src/content/first-values.js): the
// CRM's show_as_partner rows and the Settings link. These run before the first
// syncRegistry() of this database, as a real upgrade would.
//
// Set-up: one app and database. before() writes the old sources exactly as
// production held them (CRM records flagged show_as_partner, one with a logo, one
// example and one not a partner, and the online_giving_link setting), and only then
// runs the first syncRegistry(), so the one-time copy runs as it did on the real
// upgrade. Pages are read anonymously, and with an editor cookie for edit mode.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const cms = await import('../../src/services/cms.js');
const { IMPORT_NOTE_GIVING, IMPORT_NOTE_PARTNERS } = await import('../../src/content/first-values.js');

const record = (fields) => ({ record_kind: 'organization', relationship_type: 'nonprofit', country_code: 'US', ...fields });
let logoId;

before(async () => {
  // The old sources, as production has them before the upgrade.
  const [m] = await db('media')
    .insert({ kind: 'site_image', mime_type: 'image/png', width: 200, height: 64, byte_size: 10, sha256: randomBytes(32).toString('hex'), people_in_photo: 'none', review_status: 'approved', alt_text: 'Logo' })
    .returning('id');
  logoId = m.id;
  await db('crm_records').insert([
    record({ display_name: 'Private B', show_as_partner: true, public_name: 'Beta Trust', public_website: 'https://beta.example.org', public_logo_media_id: logoId }),
    record({ display_name: 'Private A', show_as_partner: true, public_name: 'alpha Foundation' }),
    record({ display_name: 'Private C', show_as_partner: false, public_name: 'Not A Partner' }),
    record({ display_name: 'Private D', show_as_partner: true, public_name: 'Example Partner', is_example: true }),
  ]);
  await db('settings').where({ key: 'online_giving_link' }).update({ value: JSON.stringify('https://give.example.org/srca') });
  await cms.syncRegistry();
});

const page = async (path, cookie) => {
  cms.clearCache();
  const req = request.get(path);
  if (cookie) req.set('Cookie', cookie);
  return parse((await req.expect(200)).text);
};

// The copy takes only real, listed partners, by their public name (never the CRM's
// private display name), and is audited as the system with its source row.
describe('first-sync imports', () => {
  test('real CRM partners become published About items, by name; example and unlisted rows stay out', async () => {
    const items = await db('content_list_items as i').join('content_lists as l', 'l.id', 'i.list_id').where('l.key', 'about.partners.items').orderBy('i.sort_order').select('i.id', 'i.status');
    assert.equal(items.length, 2);
    assert.ok(items.every((i) => i.status === 'published'));
    const m = (await page('/about')).querySelector('main');
    assert.deepEqual(
      m.querySelectorAll('.partner .partner__name').map((el) => el.childNodes[0].text),
      ['alpha Foundation', 'Beta Trust'],
    );
    const beta = m.querySelectorAll('.partner')[1];
    assert.equal(beta.querySelector('a').getAttribute('href'), 'https://beta.example.org');
    const logo = beta.querySelector('img.partner__logo');
    assert.ok(logo, 'the usable logo came with it');
    assert.equal(logo.getAttribute('alt'), '', 'the name beside it says who it is');
    assert.ok(!m.text.includes('Private'), 'CRM private names never leave the admin');
    const audits = await db('audit_log').where({ action: 'content.list_item_add', actor_label: 'system' });
    assert.equal(audits.length, 2);
    assert.match(audits[0].after.from, /^crm_records:\d+$/);
    const notes = await db('content_versions as v').join('content_blocks as b', 'b.id', 'v.block_id').where('b.key', 'like', 'about.partners.items.%').distinct('v.change_note').pluck('v.change_note');
    assert.deepEqual(notes, [IMPORT_NOTE_PARTNERS]);
  });

  test('the giving link moves to the Donate page block, published and audited', async () => {
    const block = await db('content_blocks as b').join('content_versions as v', 'v.id', 'b.published_version_id').where('b.key', 'donate.give_online.link').first('b.id', 'v.text_value', 'v.change_note');
    assert.equal(block.text_value, 'https://give.example.org/srca');
    assert.equal(block.change_note, IMPORT_NOTE_GIVING);
    assert.ok(await db('audit_log').where({ action: 'content.publish', entity_id: String(block.id), actor_label: 'system' }).first('id'));
    const a = (await page('/get-involved/donate')).querySelector('.giving-note a.button');
    assert.equal(a.getAttribute('href'), 'https://give.example.org/srca');
  });

  // The copy happens once: after that the About list is edited in the Website
  // editor, and the CRM flag no longer adds partners.
  test('a second sync imports nothing, and later CRM partners never appear', async () => {
    await db('crm_records').insert(record({ display_name: 'Private E', show_as_partner: true, public_name: 'Late Partner' }));
    const again = await cms.syncRegistry();
    assert.equal(again.imported, 0);
    const m = (await page('/about')).querySelector('main');
    assert.ok(!m.text.includes('Late Partner'));
  });
});

describe('the editor’s rules for the two new fields', () => {
  test('a partner website and the giving link must be proper web addresses', async () => {
    const { cookie } = await signedInCookie(['editor']);
    const csrf = (await request.get('/api/auth/session').set('Cookie', cookie).expect(200)).body.csrfToken;
    const put = (key, textValue) => request.put(`/api/admin/content/blocks/${encodeURIComponent(key)}`).set('Cookie', cookie).set('X-CSRF-Token', csrf).send({ textValue });
    const item = await db('content_list_items as i').join('content_lists as l', 'l.id', 'i.list_id').where('l.key', 'about.partners.items').first('i.id');
    const bad = await put(`about.partners.items.${item.id}.website`, 'javascript:alert(1)').expect(422);
    assert.equal(bad.body.error.code, 'bad_link');
    await put(`about.partners.items.${item.id}.website`, 'https://alpha.example.org').expect(200);
    const http = await put('donate.give_online.link', 'http://give.example.org').expect(422);
    assert.match(http.body.error.message, /https:\/\//);
    await put('donate.give_online.link', '').expect(200);
    const summary = await request.post('/api/admin/content/publish').set('Cookie', cookie).set('X-CSRF-Token', csrf).send({ keys: ['donate.give_online.link'] }).expect(200);
    assert.equal(summary.body.published, 1);
    assert.equal((await page('/get-involved/donate')).querySelector('.giving-note a.button'), null, 'empty = no button');
    const edit = await page('/get-involved/donate?edit=1', cookie);
    assert.ok(edit.querySelector('.giving-note .cms-badge--hidden[data-cms-part="block:donate.give_online.link"]'), 'the editor still shows where the button goes, as the address’s own part');

    // Once set, the address stays clickable in the editor (the button's words are their
    // own part); visitors and Preview see only the button.
    await put('donate.give_online.link', 'https://give.example.org/again').expect(200);
    const setEdit = await page('/get-involved/donate?edit=1', cookie);
    const stand = setEdit.querySelector('.giving-note [data-cms-part="block:donate.give_online.link"]');
    assert.ok(stand, 'the address is a part of its own in the editor');
    assert.match(stand.text, /give\.example\.org\/again/);
    assert.ok(setEdit.querySelector('.giving-note a.button [data-cms-part="block:donate.give_online.label"]'), 'the button’s words are another part');
    const preview = await page('/get-involved/donate?preview=1&ribbon=0', cookie);
    assert.equal(preview.querySelector('.giving-note .cms-badge--hidden'), null, 'Preview looks as visitors will see it');
    assert.equal(preview.querySelector('.giving-note a.button').getAttribute('href'), 'https://give.example.org/again');
    await put('donate.give_online.link', '').expect(200);
  });

  test('the partners section is hidden from visitors while empty, shown in the editor', async () => {
    const ids = await db('content_list_items as i').join('content_lists as l', 'l.id', 'i.list_id').where('l.key', 'about.partners.items').pluck('i.id');
    await db('content_list_items').whereIn('id', ids).update({ status: 'removed' });
    assert.equal((await page('/about')).querySelector('#about-partners-heading'), null);
    const { cookie } = await signedInCookie(['editor']);
    const edit = await page('/about?edit=1', cookie);
    assert.ok(edit.querySelector('#about-partners-heading'));
    assert.ok(edit.querySelector('[data-cms-key="about.partners.empty"][data-cms-part="list:about.partners.items"]'), 'the empty sentence opens the list');
    await db('content_list_items').whereIn('id', ids).update({ status: 'published' });
  });
});
