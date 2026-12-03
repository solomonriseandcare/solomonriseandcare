// Published reports and documents for the public site (final polish R-DOCS, Julian's
// item 34): the Reports and documents page (/about/reports, reportsPageData) and
// Accountability's short "Reports and documents" part (loadDocuments, through
// accountabilityData in src/routes/public.js).
//
// Only what the public site may show: published rows whose PDF is publicly usable
// (v_media_public_usable applies the example and deletion rules); unpublished rows only
// in the Website editor's edit mode, marked isHidden. The order and the year groups are
// the admin screen's (compareDocuments, documentYear in src/services/media.js), so Move
// up and Move down there move the same row here.

import db from '../db.js';
import { cmsMode } from './cms.js';
import { formatDay } from './checkins.js';
import { toStaffDay } from './due-state.js';
import { DOCUMENT_SECTIONS } from '../content/pages/reports.js';
import { compareDocuments, documentDay, documentYear, fileSizeText, isYearlySection } from './media.js';

const COLUMNS = ['d.id', 'd.title', 'd.category', 'd.period_label', 'd.period_year', 'd.document_date', 'd.description', 'd.sort_order', 'd.media_id', 'd.published_at', 'd.created_at', 'm.byte_size', 'm.is_example'];

/**
 * The documents the page may list, in public order (section, year newest first, the
 * group's order). Published ones whose PDF a visitor can download; with includeHidden
 * (the Website editor's edit mode), also the ones not on the website yet, marked.
 * @param {{includeHidden?: boolean}} [opts]
 */
async function documentRows({ includeHidden = false } = {}) {
  const published = await db('public_documents as d')
    .join('v_media_public_usable as u', 'u.media_id', 'd.media_id')
    .join('media as m', 'm.id', 'd.media_id')
    .where('d.is_published', true)
    .select(COLUMNS);
  const hidden = includeHidden
    ? await db('public_documents as d').join('media as m', 'm.id', 'd.media_id').where('d.is_published', false).whereNull('m.deleted_at').select(COLUMNS)
    : [];
  return [...published.map((d) => ({ ...d, isHidden: false })), ...hidden.map((d) => ({ ...d, isHidden: true }))].sort(compareDocuments);
}

/** One document as the views draw it (partials/public/document-item.ejs). */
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

/**
 * What Accountability's short part shows: the latest annual report (the first in the
 * Reports page's order), else the newest document put on the website. Hidden rows
 * (edit mode) are never featured.
 */
function featuredOf(items) {
  const shown = items.filter((d) => !d.isHidden);
  const annual = shown.find((d) => d.category === 'annual_report');
  if (annual) return annual;
  return shown.reduce((best, d) => (!best || new Date(d.publishedAt) > new Date(best.publishedAt) ? d : best), null);
}

/**
 * Accountability's reports and documents (§6.3, §8.6): the published documents
 * grouped by section in the public order, newest year first. Empty groups are left
 * out. Since R-DOCS Accountability draws only the one marked `featured` (the latest
 * annual report, else the newest document) and links to /about/reports for the rest.
 * In the Website editor (edit mode), documents not on the website yet are listed too,
 * marked `isHidden`; visitors and Preview never see them.
 * @param {{includeHidden?: boolean}} [opts]
 */
export async function loadDocuments({ includeHidden = false } = {}) {
  const items = (await documentRows({ includeHidden })).map(toItem);
  const featured = featuredOf(items);
  return DOCUMENT_SECTIONS.map(({ category }) => ({
    category,
    headingKey: `accountability.documents.category_${category}`,
    documents: items.filter((d) => d.category === category).map((d) => ({ ...d, featured: d === featured })),
  })).filter((g) => g.documents.length > 0);
}

/**
 * The Reports and documents page's data (/about/reports): "Last updated", the latest
 * annual report, the sections that have documents (yearly ones split by year, newest
 * first) and the page's stylesheet. Words are CMS blocks (src/content/pages/reports.js).
 * @param {import('express').Request} req
 */
export async function reportsPageData(req) {
  const editMode = cmsMode(req) === 'edit';
  const items = (await documentRows({ includeHidden: editMode })).map(toItem);
  const shown = items.filter((d) => !d.isHidden);
  const newest = shown.reduce((max, d) => (d.publishedAt && (!max || new Date(d.publishedAt) > max) ? new Date(d.publishedAt) : max), null);
  const updatedDay = newest ? toStaffDay(newest) : null;
  const latest = shown.find((d) => d.category === 'annual_report') ?? null;

  const sections = DOCUMENT_SECTIONS.map(({ category, yearly }) => {
    const documents = items.filter((d) => d.category === category);
    if (!documents.length) return null;
    const years = [];
    if (yearly) {
      for (const d of documents) {
        const last = years.at(-1);
        if (last && last.year === d.year) last.documents.push(d);
        else years.push({ year: d.year, documents: [d] });
      }
    }
    return {
      category,
      yearly,
      id: `section-${category.replaceAll('_', '-')}`,
      headingKey: `accountability.documents.category_${category}`,
      introKey: `reports.section.${category}.intro`,
      documents,
      years,
    };
  }).filter(Boolean);

  return {
    sections,
    latest,
    updated: updatedDay ? { day: updatedDay, text: formatDay(updatedDay) } : null,
    styles: ['/css/reports.css'],
  };
}
