// Published reports and documents for the public site (final polish R-DOCS, Julian's
// item 34): Accountability's "Reports and documents" section (accountabilityDocuments,
// through accountabilityData in src/routes/public.js). Since 2026-12-03 that section
// is the full list; there is no separate page (Julian: "reports and documents wasn't
// supposed to be its own tab"; DECISIONS §151, amending §138), and /about/reports
// answers 301 to /about/accountability#reports-and-documents.
//
// Only what the public site may show: published rows whose PDF is publicly usable
// (v_media_public_usable applies the example and deletion rules); unpublished rows only
// in the Website editor's edit mode, marked isHidden. The order and the year groups are
// the admin screen's (compareDocuments, documentYear in src/services/media.js), so Move
// up and Move down there move the same row here.
//
// How a document reaches the public page (DECISIONS §138, §151):
//   staff upload a PDF in Website → Reports & documents (src/routes/admin/
//   website-documents.js) -> services/media.js checks it (pdf-safety.js) and stores a
//   media row (kind 'document') and a public_documents row, unpublished -> someone with
//   website.publish puts it on the website (is_published) -> this file lists it in
//   Accountability's Reports and documents section (and, if it is the newest annual
//   report, as the latest one above the kinds) -> a visitor's click on the title
//   downloads /media/<media_id>, which src/routes/media.js serves only while the
//   document is published and its media row is usable.
//
// Reads public_documents (title, category, period_year, period_label, document_date,
// description, sort_order, is_published, published_at) joined to media (byte_size,
// is_example, deleted_at) and v_media_public_usable. Writes nothing. Dates: a published
// timestamp becomes a calendar day in the staff time zone (toStaffDay, STAFF_TZ,
// Pacific/Guadalcanal in production), so "Last updated" matches the day in Honiara.

import db from '../db.js';
import { cmsMode } from './cms.js';
import { formatDay } from './checkins.js';
import { toStaffDay } from './due-state.js';
import { DOCUMENT_SECTIONS } from '../content/pages/reports.js';
import { compareDocuments, documentDay, documentYear, fileSizeText, isYearlySection } from './media.js';

// The columns both queries below select, so a published row and a hidden one have the
// same shape and compareDocuments can sort them together.
const COLUMNS = ['d.id', 'd.title', 'd.category', 'd.period_label', 'd.period_year', 'd.document_date', 'd.description', 'd.sort_order', 'd.media_id', 'd.published_at', 'd.created_at', 'm.byte_size', 'm.is_example'];

/**
 * The documents the page may list, in public order (section, year newest first, the
 * group's order). Published ones whose PDF a visitor can download; with includeHidden
 * (the Website editor's edit mode), also the ones not on the website yet, marked.
 * @param {{includeHidden?: boolean}} [opts]
 */
async function documentRows({ includeHidden = false } = {}) {
  // Published rows: the inner join to v_media_public_usable drops a row whose PDF was
  // deleted or is an example while examples are hidden, so the page never offers a
  // link that would 404. Such a row is not listed as hidden either.
  const published = await db('public_documents as d')
    .join('v_media_public_usable as u', 'u.media_id', 'd.media_id')
    .join('media as m', 'm.id', 'd.media_id')
    .where('d.is_published', true)
    .select(COLUMNS);
  // Unpublished rows, for the editor only: any whose PDF still exists.
  const hidden = includeHidden
    ? await db('public_documents as d').join('media as m', 'm.id', 'd.media_id').where('d.is_published', false).whereNull('m.deleted_at').select(COLUMNS)
    : [];
  return [...published.map((d) => ({ ...d, isHidden: false })), ...hidden.map((d) => ({ ...d, isHidden: true }))].sort(compareDocuments);
}

/**
 * One document as the views draw it (partials/public/document-item.ejs).
 * `day` is the document's own date, else the day it was published (documentDay); a
 * hidden row with no date of its own has not been published, so it shows no day.
 * `year` is shown only for a yearly section or a row that names its year. `href` is the
 * media route, which re-checks that the document is published before it serves it.
 * @param {object} d a row from documentRows
 */
function toItem(d) {
  const day = d.isHidden && !d.document_date ? null : documentDay(d);
  const year = documentYear(d);
  return {
    id: d.id,
    title: d.title,
    category: d.category,
    href: `/media/${d.media_id}`,
    sizeText: fileSizeText(d.byte_size),
    day,
    dayText: day ? formatDay(day) : null,
    period: d.period_label ?? null,
    year: isYearlySection(d.category) || d.period_year != null ? year : null,
    description: d.description ?? null,
    isExample: Boolean(d.is_example),
    isHidden: d.isHidden,
    publishedAt: d.published_at ?? null,
  };
}

// The jump list ("In this section") is drawn from this many kinds on. Inside one
// section of Accountability a list of one or two links only repeats the headings right
// under it; from three kinds the section is long enough that a reader (on a phone
// especially) is helped by going straight to Policies or Financial statements
// (DECISIONS §151).
export const JUMP_LIST_FROM = 3;

/**
 * Accountability's Reports and documents section (§6.3, §8.6; DECISIONS §138, §151):
 * "Last updated", the latest annual report, the kinds that have documents (yearly ones
 * split by year, newest first) and whether to draw the jump list. Words are CMS blocks
 * (src/content/pages/reports.js, declared on Accountability).
 * In the Website editor's edit mode (cmsMode 'edit': a signed-in user with
 * website.edit) the documents not on the website yet are listed too, marked isHidden;
 * visitors and Preview never get them. `shown` counts what visitors see: with none,
 * the section is the empty sentence (accountability.documents.empty_note).
 * @param {import('express').Request} req
 * @returns {Promise<{sections: object[], latest: object|null, updated: {day: string,
 *   text: string}|null, shown: number, jump: boolean}>}
 * Caller: accountabilityData in src/routes/public.js.
 */
export async function accountabilityDocuments(req) {
  const editMode = cmsMode(req) === 'edit';
  const items = (await documentRows({ includeHidden: editMode })).map(toItem);
  // "Last updated" and "Latest annual report" count only what visitors can see.
  const shown = items.filter((d) => !d.isHidden);
  const newest = shown.reduce((max, d) => (d.publishedAt && (!max || new Date(d.publishedAt) > max) ? new Date(d.publishedAt) : max), null);
  const updatedDay = newest ? toStaffDay(newest) : null;
  const latest = shown.find((d) => d.category === 'annual_report') ?? null;

  const sections = DOCUMENT_SECTIONS.map(({ category, yearly }) => {
    const documents = items.filter((d) => d.category === category);
    if (!documents.length) return null;
    // Ids are unique on the Accountability page: "documents-<kind>", and
    // "documents-<kind>-<year>" for a year (no other id there starts so).
    const id = `documents-${category.replaceAll('_', '-')}`;
    const years = [];
    // The rows are already sorted newest year first, so a new group starts whenever
    // the year changes; one pass, no second sort.
    if (yearly) {
      for (const d of documents) {
        const last = years.at(-1);
        if (last && last.year === d.year) last.documents.push(d);
        else years.push({ year: d.year, id: `${id}-${d.year ?? 'none'}`, documents: [d] });
      }
    }
    return {
      category,
      yearly,
      id,
      headingKey: `accountability.documents.category_${category}`,
      introKey: `reports.section.${category}.intro`,
      documents,
      years,
    };
  }).filter(Boolean);

  // The jump list counts the kinds visitors see: in edit mode a kind that holds only
  // documents not on the website yet is drawn, but it does not bring in the jump list
  // (and the two-column layout) that visitors and Preview would not get.
  const shownKinds = sections.filter((s) => s.documents.some((d) => !d.isHidden)).length;

  return {
    sections,
    latest,
    updated: updatedDay ? { day: updatedDay, text: formatDay(updatedDay) } : null,
    shown: shown.length,
    jump: shownKinds >= JUMP_LIST_FROM,
  };
}
