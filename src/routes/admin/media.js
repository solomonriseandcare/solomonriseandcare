// Admin → Photos & files (§8.4, §9.8): the media library grid, its filters and search,
// uploading, and one file's detail panel (preview, description, caption, credit,
// consent records, "Used on", Replace, Delete).
//
// Who: everyone on the admin site may look (website.view; §4 "Edit website text,
// images…", viewer: view). Changing anything needs website.edit. Consent records name
// community members, so only consent.manage sees and links them (§4: viewers have no
// consent access at all).
//
// Uploading is script-first: the page's script resizes each image in the browser and
// sends it to /api/admin/media with a progress bar (§8.4). Every other action here is
// a plain form that posts and redirects (303) with a flash, and the upload form itself
// still works without script for files that already meet the limits, so nothing on
// this screen is out of reach for someone whose browser blocks the page's script.

import { Router } from 'express';
import { ZodError } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { can } from '../../middleware/roles.js';
import { getSetting } from '../../services/settings.js';
import { linkMedia, unlinkMedia } from '../../services/consent.js';
import {
  LIBRARY_FILTERS,
  LIBRARY_PX,
  LIMITS,
  REPLACE_INSTEAD,
  deleteLibraryItem,
  getLibraryItem,
  linkableConsents,
  listLibrary,
  liveChangesNeedAdmin,
  replaceLibraryFile,
  updateLibraryItem,
  uploadLibraryFile,
} from '../../services/media.js';
import { uploadParts } from '../api/admin/media.js';

const router = Router();
const canView = requireCan('website.view');
const canEdit = requireCan('website.edit');
const canConsent = requireCan('consent.manage');

/** The filter row (§8.4), in the order and words the screen shows. */
const FILTER_LABELS = Object.freeze({
  all: 'Everything',
  website: 'Website images',
  field: 'Field photos you can use',
  documents: 'Documents',
});

const PEOPLE_LABELS = Object.freeze({
  none: 'No, nobody is in it',
  yes: 'Yes, people can be recognised in it',
  unknown: 'Not decided yet',
});
const RELATIONSHIP_LABELS = { self: 'The person shown', parent_or_guardian: 'Their parent or guardian' };
const SUBJECT_LABELS = { adult: 'adult', child: 'child' };

// Grid and preview sizes. Thumbnails are 400 px on the long edge (§8.4); the grid shows
// them 240 px wide and the panel 400 px, with the stored proportions so nothing jumps
// while they load. PDFs and SVG illustrations have no stored size, so they get a frame.
const GRID_W = 240;
// The no-script form sends every chosen file in one request, held in memory: a few
// at a time keeps that bounded (the script sends one per request instead).
const MAX_FORM_FILES = 5;
const PREVIEW_W = 400;

// ---------------------------------------------------------------------------------
// Helpers

function render(res, view, locals) {
  return res.renderPage(`admin/media/${view}`, locals, { layout: 'admin' });
}

function flash(req, type, message) {
  req.session.flash = { type, message };
}

/** A refused no-script upload goes back to its form with the reason as a flash. */
function backTo(where) {
  return (req, res, err) => {
    flash(req, 'error', err.message);
    res.redirect(303, where(req));
  };
}

/**
 * Field-level messages for a form, or null when the error is not about the input (it
 * is then rethrown for the error page). Service errors name their field in details.
 */
function formErrors(err) {
  if (err instanceof ZodError) {
    const out = {};
    for (const issue of err.issues) out[issue.path[0] ?? '_form'] ??= issue.message;
    return out;
  }
  if (err instanceof HttpError && err.status < 500 && err.status !== 404) return { [err.details?.field ?? '_form']: err.message };
  return null;
}

/** Dates in the staff time zone (§9.13). */
async function formatter() {
  const timeZone = await getSetting('staff_time_zone');
  const dateFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone });
  const dayFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
  return {
    date: (d) => (d ? dateFmt.format(d) : ''),
    // 'YYYY-MM-DD' calendar days (date columns) are not instants: format them as is.
    day: (iso) => (iso ? dayFmt.format(new Date(`${iso}T00:00:00Z`)) : ''),
  };
}

/** "17 KB", "2.4 MB": file sizes in the words people use. */
export function fileSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** width/height attributes for an <img> drawn `w` pixels wide. */
function boxFor(item, w) {
  if (!item.width || !item.height) return { width: w, height: Math.round((w * 3) / 4) };
  return { width: w, height: Math.max(1, Math.round((w * item.height) / item.width)) };
}

function cardView(item, fmt) {
  return {
    ...item,
    box: boxFor(item, GRID_W),
    addedText: fmt.date(item.createdAt),
    sizeText: fileSize(item.byteSize),
  };
}

function listHref(filter, q, page) {
  const params = new URLSearchParams();
  if (filter && filter !== 'all') params.set('filter', filter);
  if (q) params.set('q', q);
  if (page > 1) params.set('page', String(page));
  const qs = params.toString();
  return `/admin/media${qs ? `?${qs}` : ''}`;
}

/** Everything the detail page needs, worded for the screen. */
async function detailLocals(req, id, extra = {}) {
  const consentDetails = can(req.user, 'consent.manage');
  const [item, fmt] = await Promise.all([getLibraryItem(id, { consentDetails }), formatter()]);
  const picture = item.kind !== 'document';
  const linkable = consentDetails && picture && can(req.user, 'website.edit') ? await linkableConsents(item.id) : [];
  // Said up front, like Delete's "in use" block, rather than offering a form that can
  // only be refused (services/media.js replaceLibraryFile, §4 ¹).
  const replaceNeedsAdmin = item.canReplace && can(req.user, 'website.edit') && item.usedOn.some((u) => u.live) && (await liveChangesNeedAdmin(req.user));
  return {
    title: item.label.length > 80 ? `${item.label.slice(0, 77)}…` : item.label,
    item: {
      ...item,
      box: boxFor(item, PREVIEW_W),
      addedText: fmt.date(item.createdAt),
      takenText: fmt.date(item.takenAt),
      sizeText: fileSize(item.byteSize),
      sourceText: item.source ? `${item.source.projectName}, visit on ${fmt.day(item.source.visitDate)}` : null,
      consents: item.consents.map((c) => ({
        ...c,
        relationshipLabel: RELATIONSHIP_LABELS[c.relationship],
        subjectText: `${c.subjectName ?? (c.relationship === 'self' ? c.consenterName : 'Not named')} (${SUBJECT_LABELS[c.subjectKind]})`,
        obtainedText: fmt.date(c.obtainedAt),
        withdrawnText: fmt.date(c.withdrawnAt),
      })),
    },
    picture,
    canEdit: can(req.user, 'website.edit'),
    canConsent: consentDetails,
    replaceNeedsAdmin,
    framingNeedsAdmin: picture && can(req.user, 'website.edit') && item.usedOn.some((u) => u.live) && (await liveChangesNeedAdmin(req.user)),
    replaceInstead: REPLACE_INSTEAD[item.kind] ?? '',
    linkable: linkable.map((c) => ({
      id: c.id,
      label: `${c.consenterName}${c.subjectName ? ` for ${c.subjectName}` : ''} (${SUBJECT_LABELS[c.subjectKind]}), ${fmt.date(c.obtainedAt)}${c.projectName ? `, ${c.projectName}` : ''}${c.allowsPhoto ? '' : ': did not agree to photos'}${c.isExample ? ' (example)' : ''}`,
    })),
    peopleLabels: PEOPLE_LABELS,
    limits: { fullPx: LIBRARY_PX.full, thumbPx: LIBRARY_PX.thumb, imageMb: LIMITS.adminImage / (1024 * 1024), pdfMb: LIMITS.pdf / (1024 * 1024) },
    values: {
      altText: item.altText ?? '',
      caption: item.caption ?? '',
      credit: item.credit ?? '',
      focalX: item.focalX ?? '',
      focalY: item.focalY ?? '',
      peopleInPhoto: item.peopleInPhoto,
    },
    errors: {},
    ...extra,
  };
}

// ---------------------------------------------------------------------------------
// The grid

router.get('/media', canView, async (req, res) => {
  const [list, fmt] = await Promise.all([listLibrary(req.query), formatter()]);
  // The picker's own filter is not a tab on this screen.
  const filter = list.filter === 'picker' ? 'all' : list.filter;
  return render(res, 'index', {
    title: 'Photos & files',
    items: list.items.map((i) => cardView(i, fmt)),
    filter,
    q: list.q ?? '',
    total: list.total,
    page: list.page,
    pageCount: list.pageCount,
    prevHref: list.page > 1 ? listHref(filter, list.q, list.page - 1) : null,
    nextHref: list.page < list.pageCount ? listHref(filter, list.q, list.page + 1) : null,
    filters: LIBRARY_FILTERS.filter((f) => f !== 'picker').map((f) => ({ key: f, label: FILTER_LABELS[f], href: listHref(f, list.q, 1), current: f === filter })),
    canEdit: can(req.user, 'website.edit'),
    limits: { fullPx: LIBRARY_PX.full, thumbPx: LIBRARY_PX.thumb, imageMb: LIMITS.adminImage / (1024 * 1024), pdfMb: LIMITS.pdf / (1024 * 1024) },
  });
});

/**
 * The upload form without script (§8.4 "or use the button"): each file is stored as
 * sent, so an image must already be within the limits and free of camera data. With
 * script, public/js/admin/media.js takes over this form and resizes first.
 */
router.post('/media/upload', canEdit, uploadParts(MAX_FORM_FILES, { onError: backTo(() => '/admin/media') }), async (req, res) => {
  const files = req.files?.file ?? [];
  if (!files.length) {
    flash(req, 'error', 'Choose a file to upload first.');
    return res.redirect(303, '/admin/media');
  }
  const added = [];
  const problems = [];
  for (const f of files) {
    try {
      added.push((await uploadLibraryFile({ data: f.buffer }, { req })).item);
    } catch (err) {
      if (!(err instanceof HttpError) || err.status >= 500) throw err;
      problems.push(`${f.originalname || 'A file'}: ${err.message}`);
    }
  }
  if (problems.length) {
    flash(req, 'error', `${added.length ? `${added.length} added. ` : ''}Not added: ${problems.join(' ')}`);
    return res.redirect(303, '/admin/media');
  }
  if (added.length === 1) {
    flash(req, 'success', added[0].isPdf ? 'Added.' : 'Added. Now describe it for people who can’t see it.');
    return res.redirect(303, `/admin/media/${added[0].id}`);
  }
  flash(req, 'success', `${added.length} files added. Open each one to describe it.`);
  return res.redirect(303, '/admin/media');
});

// ---------------------------------------------------------------------------------
// One file

router.get('/media/:id', canView, async (req, res) => render(res, 'show', await detailLocals(req, req.params.id)));

router.post('/media/:id', canEdit, async (req, res) => {
  const body = req.body ?? {};
  try {
    await updateLibraryItem(
      req.params.id,
      {
        altText: body.altText ?? undefined,
        caption: body.caption ?? undefined,
        credit: body.credit ?? undefined,
        // Framing (DECISIONS §62): sent only by the form's Framing fields; "usual"
        // empties both.
        focalX: body.framing === 'usual' ? null : body.focalX,
        focalY: body.framing === 'usual' ? null : body.focalY,
        peopleInPhoto: body.peopleInPhoto,
        expectedUpdatedAt: body.expectedUpdatedAt,
      },
      { req },
    );
    flash(req, 'success', 'Saved.');
    return res.redirect(303, `/admin/media/${req.params.id}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    res.status(err.status === 409 ? 409 : 422);
    const locals = await detailLocals(req, req.params.id);
    return render(res, 'show', { ...locals, errors, values: { ...locals.values, ...pick(body, ['altText', 'caption', 'credit', 'focalX', 'focalY', 'peopleInPhoto']) } });
  }
});

function pick(obj, keys) {
  return Object.fromEntries(keys.filter((k) => typeof obj[k] === 'string').map((k) => [k, obj[k]]));
}

router.post('/media/:id/replace', canEdit, uploadParts(1, { onError: backTo((req) => `/admin/media/${encodeURIComponent(req.params.id)}`) }), async (req, res) => {
  const file = req.files?.file?.[0];
  if (!file) {
    flash(req, 'error', 'Choose the new file first.');
    return res.redirect(303, `/admin/media/${req.params.id}`);
  }
  try {
    const { changed } = await replaceLibraryFile(req.params.id, { data: file.buffer, thumb: req.files?.thumb?.[0]?.buffer ?? null }, { req });
    flash(req, 'success', changed ? 'Replaced. Every page using it now shows the new file. Check that the description still fits.' : 'That is the same file, so nothing changed.');
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500 || err.status === 404) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, `/admin/media/${req.params.id}`);
});

// Consent records (§8.4 "Linked consent records"). consent.js owns the rules: a link
// marks the picture as showing people, and may take it off the website.

router.post('/media/:id/consents', canEdit, canConsent, async (req, res) => {
  const item = await getLibraryItem(req.params.id);
  try {
    const out = await linkMedia(req.body?.consentId, { mediaIds: [item.id] }, { req });
    let message = 'Consent record linked.';
    if (out.nowPublic) message += ' This picture can now be used on the website.';
    if (out.nowHidden) message += ' This picture can no longer be used on the website, and the places that showed it now show another picture.';
    flash(req, 'success', message);
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500) throw err;
    flash(req, 'error', err.status === 404 ? 'Choose a consent record from the list.' : err.message);
  }
  return res.redirect(303, `/admin/media/${item.id}#consents`);
});

async function unlinkLocals(req) {
  const locals = await detailLocals(req, req.params.id);
  const consent = locals.item.consents.find((c) => c.id === req.params.consentId);
  if (!consent) throw new HttpError(404, 'not_found', 'That consent record is not linked to this file.');
  return { ...locals, title: 'Unlink a consent record', consent };
}

router.get('/media/:id/consents/:consentId/unlink', canEdit, canConsent, async (req, res) => render(res, 'unlink', await unlinkLocals(req)));

router.post('/media/:id/consents/:consentId/unlink', canEdit, canConsent, async (req, res) => {
  const { item, consent } = await unlinkLocals(req);
  try {
    const out = await unlinkMedia(consent.id, item.id, { req });
    flash(req, 'success', `Unlinked.${out.nowPublic ? ' This picture can now be used on the website.' : ''}${out.nowHidden ? ' This picture can no longer be used on the website.' : ''}`);
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, `/admin/media/${item.id}#consents`);
});

// Delete (§8.4: a soft delete, blocked while the item is in use). The confirmation is
// its own page so it works without script, and it says up front when deleting is
// blocked rather than offering a button that can only fail.

router.get('/media/:id/delete', canEdit, async (req, res) => {
  const locals = await detailLocals(req, req.params.id);
  return render(res, 'delete', { ...locals, title: 'Delete this file?' });
});

router.post('/media/:id/delete', canEdit, async (req, res) => {
  try {
    await deleteLibraryItem(req.params.id, { req });
  } catch (err) {
    if (!(err instanceof HttpError) || err.code !== 'media_in_use') throw err;
    res.status(409);
    const locals = await detailLocals(req, req.params.id);
    return render(res, 'delete', { ...locals, title: 'Delete this file?' });
  }
  flash(req, 'success', 'Deleted. It no longer appears in Photos & files.');
  return res.redirect(303, '/admin/media');
});

export default router;
