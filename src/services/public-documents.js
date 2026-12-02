// Published reports and documents for the public site (final polish R-DOCS, Julian's
// item 34). The foundation (F9 seam) moved Accountability's loadDocuments here verbatim
// from src/routes/public.js, so the pages are unchanged; the web/docs lane builds the
// Reports and documents page's data (reportsPageData: sections, years, latest annual
// report, "Last updated") and Accountability's short part on top of it.
//
// Only what the public site already shows: published rows whose PDF is publicly usable
// (v_media_public_usable applies the example and deletion rules); unpublished rows only in
// the Website editor's edit mode, marked isHidden.

import db from '../db.js';
import { cmsMode } from './cms.js';
import { DOCUMENT_CATEGORIES } from '../content/pages/accountability.js';

/**
 * Accountability's reports and documents (§6.3, §8.6): published public_documents
 * whose PDF is publicly usable (v_media_public_usable also applies the example rule),
 * grouped by category in DOCUMENT_CATEGORIES order, newest first within a group.
 * Empty groups are left out, so a heading never sits over nothing.
 * In the Website editor (edit mode), documents that are not on the website yet are
 * listed too, marked `isHidden`, so they can be found and published there
 * (DECISIONS "Website editor"); visitors and Preview never see them.
 * @param {{includeHidden?: boolean}} [opts]
 */
export async function loadDocuments({ includeHidden = false } = {}) {
  const published = await db('public_documents as d')
    .join('v_media_public_usable as u', 'u.media_id', 'd.media_id')
    .join('media as m', 'm.id', 'd.media_id')
    .where('d.is_published', true)
    .orderBy([
      { column: 'd.published_at', order: 'desc' },
      { column: 'd.id', order: 'desc' },
    ])
    .select('d.id', 'd.title', 'd.category', 'd.period_label', 'd.media_id', 'm.is_example');
  const hidden = includeHidden
    ? await db('public_documents as d')
        .join('media as m', 'm.id', 'd.media_id')
        .where('d.is_published', false)
        .whereNull('m.deleted_at')
        .orderBy([
          { column: 'd.created_at', order: 'desc' },
          { column: 'd.id', order: 'desc' },
        ])
        .select('d.id', 'd.title', 'd.category', 'd.period_label', 'd.media_id', 'm.is_example')
    : [];
  const rows = [...published.map((d) => ({ ...d, isHidden: false })), ...hidden.map((d) => ({ ...d, isHidden: true }))];
  return DOCUMENT_CATEGORIES.map(({ category }) => ({
    category,
    headingKey: `accountability.documents.category_${category}`,
    documents: rows
      .filter((d) => d.category === category)
      .map((d) => ({ id: d.id, title: d.title, period: d.period_label ?? null, href: `/media/${d.media_id}`, isExample: Boolean(d.is_example), isHidden: d.isHidden })),
  })).filter((g) => g.documents.length > 0);
}

/**
 * The Reports and documents page's data (/about/reports). Seam: today the grouped list
 * of loadDocuments; the web/docs lane replaces it with the page's full shape (R-DOCS).
 * @param {import('express').Request} req
 */
export async function reportsPageData(req) {
  return { documentGroups: await loadDocuments({ includeHidden: cmsMode(req) === 'edit' }) };
}
