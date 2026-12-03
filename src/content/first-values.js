// First-sync imports (DECISIONS "Website editor": partners and the Give online link).
//
// Two things the website showed from elsewhere became ordinary website content in the
// admin redesign (brief §2.4, §3):
//   - About → Current partners: a CMS list, no longer the CRM's show_as_partner rows;
//   - Donate → "Give online": a Donate page block, no longer Settings → Online giving link.
// The first time syncRegistry() creates the list (or inserts the block) on a database,
// it fills it from the old source, once, inside its own transaction and advisory lock.
// After that the website content is the only source; the old columns and setting stay
// in the database (nothing is deleted) and nothing reads them any more.
//
// Each function receives the sync's transaction and only reads.
//
// Called only by services/cms.js syncRegistry(), and only for a block or list that is
// missing from the database, so on production these ran once, on the first boot of
// the release that introduced them; on every later boot they are skipped.
// Tables read: settings (online_giving_link), crm_records (show_as_partner,
// public_name, public_website, public_logo_media_id, is_example) and
// v_media_public_usable (a logo is copied only if it may be shown publicly).

import { checkFormat, httpsHref } from '../services/cms.js';

export const IMPORT_NOTE_GIVING = 'Moved from Settings → Online giving link';
export const IMPORT_NOTE_PARTNERS = 'Moved from the CRM partner listing';

/**
 * Value for a block the first time sync inserts it, or undefined for the declared
 * default.
 * @type {Record<string, (trx: import('knex').Knex.Transaction) => Promise<string|undefined>>}
 */
export const FIRST_BLOCK_VALUES = {
  // Only an https address is carried over (httpsHref); anything else leaves the block
  // empty, which hides the Give online button.
  'donate.give_online.link': async (trx) => {
    const row = await trx('settings').where({ key: 'online_giving_link' }).first('value');
    return httpsHref(row?.value) ?? undefined;
  },
};

/**
 * Items for a list the first time sync creates it, in order:
 * [{ values, logoMediaId, from }]. Real records only (example rows are demo data).
 * @type {Record<string, (trx: import('knex').Knex.Transaction) => Promise<Array<{values: Record<string, string>, logoMediaId: string|null, from: string}>>>}
 */
export const FIRST_LIST_ITEMS = {
  'about.partners.items': async (trx) => {
    const rows = await trx('crm_records as r')
      .leftJoin('v_media_public_usable as u', 'u.media_id', 'r.public_logo_media_id')
      .where('r.show_as_partner', true)
      .whereNotNull('r.public_name')
      .where('r.is_example', false)
      .orderByRaw('lower(r.public_name), r.id')
      .select('r.id', 'r.public_name', 'r.public_website', 'u.media_id as logo');
    // At most 40 (the list's maxItems), names cut to the field's 120 characters, and a
    // website kept only if it is a proper http(s) address within the 300-character field.
    return rows.slice(0, 40).map((r) => {
      const site = String(r.public_website ?? '');
      return {
        values: { name: String(r.public_name).slice(0, 120), website: site.length <= 300 && checkFormat('url', site) === null ? site : '' },
        logoMediaId: r.logo ?? null,
        from: `crm_records:${r.id}`,
      };
    });
  },
};
