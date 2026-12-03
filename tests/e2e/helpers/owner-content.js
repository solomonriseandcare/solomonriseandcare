// The public site as it looks once the owner has filled in the "needs SRCA content"
// parts (§8.8): a contact person, a board member, the footer's contact email, a
// partner shown on About and a published report on Accountability. The demo seed
// leaves all of them empty on purpose (§2.1: no invented facts), so without this the
// page-wide checks (§8.1 content coverage, §21.1 #14 contrast) would only ever see the
// empty-state sentences and never the templates that print real entries.
//
//   import { fillOwnerContent } from '../e2e/helpers/owner-content.js';
//   await fillOwnerContent({ db, cms, versions, userId });
//
// Everything written here is test data in a throwaway database: obviously-fake names,
// example.org addresses, and is_example = true on the records that carry the flag
// (§2.3). Dependencies are passed in so this file imports nothing from src/ (the API
// tests load the app's modules only after choosing their test database).

import { createHash } from 'node:crypto';

/**
 * @param {{
 *   db: import('knex').Knex,
 *   cms: {addListItem: Function},
 *   versions: {saveDraft: Function, publish: Function},
 *   userId: number,
 * }} deps
 * @returns {Promise<{partnerId: number, partnerItemId: number, documentId: number}>}
 */
export async function fillOwnerContent({ db, cms, versions, userId }) {
  const user = { id: userId };
  await cms.addListItem('contact.people.items', { status: 'published', user, values: { name: 'Test Contact Person', role: 'Test role', email: 'test-contact@example.org' } });
  await cms.addListItem('about.board.members', { status: 'published', user, values: { name: 'Test Board Member', role: 'Test role' } });

  // The footer's email becomes a mailto: link only once it is no longer a placeholder.
  const block = await db('content_blocks').where({ key: 'global.footer.email' }).first('id');
  await versions.saveDraft('content_block', block.id, { textValue: 'test-contact@example.org' }, { user });
  await versions.publish('content_block', block.id, { user });

  // About's partners are its own CMS list (brief §2.4, §3), no longer CRM records.
  const partner = await cms.addListItem('about.partners.items', { status: 'published', user, values: { name: 'Test Partner Organisation', website: 'https://partner.example.org' } });

  const [media] = await db('media')
    .insert({
      kind: 'document',
      mime_type: 'application/pdf',
      byte_size: 1234,
      // A made-up hash of the right shape: no file bytes are stored for this test document.
      sha256: createHash('sha256').update(`owner-content-${Date.now()}-${Math.random()}`).digest('hex'),
      review_status: 'approved',
      is_example: true,
    })
    .returning('id');
  const [doc] = await db('public_documents')
    .insert({ title: 'Test annual report', category: 'annual_report', media_id: media.id, period_label: '2026', is_published: true, published_at: new Date() })
    .returning('id');

  // partnerId kept for older callers: it is now the About list item's id.
  return { partnerId: partner.id, partnerItemId: partner.id, documentId: doc.id };
}
