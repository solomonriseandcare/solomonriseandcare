// Admin → Activity history (brief §2.8, §9.12): everything staff and the system
// changed, newest first. Chips Everything / Website / Projects / Inquiries / Team narrow
// it (Everything leaves out routine sign-ins); More filters holds the who / what /
// dates / item form (admins). Choosing a row opens what happened beside the list
// (?entry=…, server-drawn; split-panel.js swaps it in place): a website change as before
// and after with Undo, the reply that was sent, the entry approved, the invite sent.
// Each entry keeps its own page (/admin/activity/:id).
//
// Who sees it: admins, everything (audit.view). The code also keeps a narrower scope,
// 'website' (activity.website without audit.view: website changes only, no other chip,
// no More filters, any other entry "not found"), built when Website editors had it
// (DECISIONS §84). Since final polish D4 / DECISIONS §113, activity.website is an
// admin capability too, so today every person who can open this screen sees everything
// and the 'website' branches below are dormant; they come back to life only if
// activity.website is given to another role in middleware/roles.js. Website editors,
// View only and field accounts can't open it (403 page).
//
// How it is wired: src/app.js mounts this router under /admin (after sign-in, CSRF and
// requireRole(admin, editor, viewer)); requireAnyCan below narrows it to those two
// capabilities. Addresses:
//   GET  /activity              the list: ?group=, ?who=, ?what=, ?entityType=, ?entityId=,
//                               ?from=, ?to=, ?page=, and ?entry=<id> for the panel
//   GET  /activity/:id/panel    one entry's panel alone, for public/js/admin/split-panel.js
//   GET  /activity/:id          one entry on its own page
//   POST /activity/:id/undo     Undo a website change (website.publish)
// Tables: reads audit_log (with users for names) and, for the panel's details, the rows
// an entry is about (services/activity-detail.js). Undo writes through
// services/website-undo.js, which adds its own content.undo row.
//
// The only write here is Undo (POST /admin/activity/:id/undo), which calls the website
// editor's undo service (src/services/website-undo.js); the log itself is only ever
// added to (§15). The filters are a plain GET form, so a filtered list works without
// JavaScript and can be bookmarked. The query rules live in src/services/activity.js
// and the words in activity-labels.js.

import { Router } from 'express';
import { requireAnyCan } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { can } from '../../middleware/roles.js';
import logger from '../../logger.js';
import { filterChips } from '../../admin/filters.js';
import { ACTIVITY_GROUPS, actionLabel, actorText, areaByKey, entityLabel, familyLabel } from '../../services/activity-labels.js';
import {
  ACTIVITY_PAGE_SIZE,
  COVERAGE,
  activityFilterParams,
  describeActivityFilter,
  getActivityEntry,
  itemKindChoices,
  itemText,
  listActivity,
  logOnlyChoices,
  parseActivityFilters,
  scopeFor,
  staffTimeZone,
  timeFormatters,
  whatChoices,
  OWN_ENTRY_FILTER,
  OWN_ENTRY_LABEL,
  websiteUndo,
  whoChoices,
} from '../../services/activity.js';

const router = Router();
// Either capability opens the screen; scopeFor (services/activity.js) then decides how
// much of the log the person sees.
const canView = requireAnyCan('audit.view', 'activity.website');

// Draw an activity view inside the admin layout (renderPage adds the shell: sidebar,
// top bar, flash toast).
function render(res, view, locals) {
  return res.renderPage(`admin/activity/${view}`, locals, { layout: 'admin' });
}

/** Address of the list for a filter (and page), optionally with an entry's panel open. */
function listHref(filters, page = 1, { entry } = {}) {
  const qs = activityFilterParams(filters, page);
  const withEntry = entry ? `${qs ? `${qs}&` : ''}entry=${entry}` : qs;
  return withEntry ? `/admin/activity?${withEntry}` : '/admin/activity';
}

// An audit_log id: a whole number of at most 15 digits (bigint ids, safe in JavaScript).
const isId = (v) => /^\d{1,15}$/.test(String(v ?? ''));

/** The chips: Everything and the four groups (brief §2.8). */
function groupChips(filters) {
  const rest = { ...filters };
  delete rest.group;
  return [
    { key: '', label: 'Everything', href: listHref(rest), current: !filters.group },
    ...ACTIVITY_GROUPS.map((g) => ({ key: g.key, label: g.label, href: listHref({ ...rest, group: g.key }), current: filters.group === g.key })),
  ];
}

/**
 * The chips' words for each filter (DECISIONS §60's list toolbars): one removable chip
 * per filter that is on ("Who: Ana Admin", "From: Dec 1, 2026"), each linking to the
 * list without it, and a "Clear all" link. admin/filters.js filterChips builds them from
 * this list of keys, labels and wording functions.
 * @param {object} filters parsed filters (parseActivityFilters)
 * @param {{people: object[], others: object[]}} who whoChoices(), to name a person
 * @param {ReturnType<typeof timeFormatters>} fmt for the dates
 */
function chipsFor(filters, who, fmt) {
  const person = (v) => [...who.people, ...who.others].find((o) => o.value === v)?.label ?? (/^\d+$/.test(v) ? `Staff account ${v}` : actorText(v));
  const whatText = (v) => {
    if (v === OWN_ENTRY_FILTER) return OWN_ENTRY_LABEL;
    if (v.startsWith('area:')) return `Anything in ${areaByKey(v.slice(5))?.label ?? v}`;
    if (v.endsWith('.*')) return `Everything about ${familyLabel(v.slice(0, -2)) ?? v}`;
    const a = actionLabel(v);
    return a.known ? a.label : `${a.label} (${v})`;
  };
  return filterChips(
    filters,
    [
      { key: 'who', label: 'Who', text: person },
      { key: 'what', label: 'What happened', text: whatText },
      { key: 'from', label: 'From', text: fmt.day },
      { key: 'to', label: 'To', text: fmt.day },
      { key: 'entityType', label: 'Kind of item', text: (v) => entityLabel(v).label },
      // The number only means something with its kind: removing the kind removes both.
      { key: 'entityId', label: 'Item', text: (v) => itemText(filters.entityType, v, { full: true }) },
    ],
    (f) => {
      const rest = { ...f };
      if (rest.entityType === undefined) delete rest.entityId;
      return listHref(rest);
    },
  );
}

/**
 * The Activity history list. Steps: read the filters from the address (never throws:
 * refused fields come back as messages); read the Who and What happened choices
 * (admins); read one page of rows unless a filter was refused (then 400 and no list);
 * describe the filter in words for the line above the list; and, with ?entry=<id>, read
 * that entry for the panel beside the list. Everything is drawn by the server, so a
 * filtered list works without JavaScript and can be bookmarked.
 */
router.get('/activity', canView, async (req, res) => {
  const scope = scopeFor(req.user);
  const parsed = parseActivityFilters(req.query);
  // Editors: website changes only, whatever the address asks for.
  const { filters, values, errors, page } = scope === 'website' ? { ...parsed, filters: { group: 'website' }, errors: {} } : parsed;
  const refused = Object.keys(errors).length > 0;
  const timeZone = await staffTimeZone();
  const fmt = timeFormatters(timeZone);
    // The form's lists: every staff account and the other actor labels, and the actions
    // and item kinds the log holds that no label names yet (logOnlyChoices).
  const [who, logOnly] = scope === 'all' ? await Promise.all([whoChoices(), logOnlyChoices()]) : [{ people: [], others: [] }, { actions: [], types: [] }];
  // A refused filter shows no list: rows for "part of what you asked" would read as
  // the answer to all of it.
  const list = refused ? null : await listActivity(filters, { page, timeZone, user: req.user });
  const summaryFilters = { ...filters };
  delete summaryFilters.group;
  const summary = describeActivityFilter(summaryFilters, who, fmt);
    // The group chip (Everything / Website / …) is its own row of links, so it is not
    // repeated among the removable filter chips (filtered out below).
  const { chips, clearHref } = chipsFor(filters, who, fmt);
  const entryId = isId(req.query.entry) ? Number(req.query.entry) : null;
  const entry = entryId ? await getActivityEntry(entryId, { timeZone, user: req.user }) : null;
  if (refused) res.status(400);
  return render(res, 'index', {
    title: 'Activity history',
    scope,
    groups: scope === 'all' ? groupChips(filters) : [],
    group: filters.group ?? null,
    values,
    errors,
    who,
    what: whatChoices(logOnly),
    items: itemKindChoices(logOnly),
    coverage: COVERAGE,
    timeZone,
    summary,
    chips: chips.filter((c) => !/^group/.test(c.key ?? '')),
    clearHref,
    // "More filters" opens while any of its filters is on or refused.
    moreFiltersOn: ['who', 'what', 'from', 'to', 'entityType', 'entityId'].filter((k) => values[k] !== '' || errors[k]).length,
    // "Filter by item", inside it, opens only while the item filter itself is on or refused.
    itemFiltersOn: ['entityType', 'entityId'].filter((k) => values[k] !== '' || errors[k]).length,
    anyFilter: summary.length > 0 || refused,
    pageSize: ACTIVITY_PAGE_SIZE,
    entry,
    entryMissing: entryId !== null && !entry,
    canUndo: can(req.user, 'website.publish'),
    list: list && {
      total: list.total,
      page: list.page,
      pageCount: list.pageCount,
      prevHref: list.page > 1 ? listHref(filters, list.page - 1) : null,
      nextHref: list.page < list.pageCount ? listHref(filters, list.page + 1) : null,
      rows: list.rows.map((r) => ({
        ...r,
        href: `/admin/activity/${r.id}`,
        panelHref: `${listHref(filters, list.page, { entry: r.id })}#entry`,
        whenText: fmt.short(r.at),
        selected: entry?.id === r.id,
      })),
    },
  });
});

/** The entry's panel alone, for split-panel.js (no layout, never cached). */
// A non-numeric id falls through (next) to the routes below, which answer 404. The
// panel is drawn without the layout, so split-panel.js can drop it in beside the list.
router.get('/activity/:id/panel', canView, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const entry = await getActivityEntry(req.params.id, { user: req.user });
  if (!entry) throw new HttpError(404, 'not_found', 'That activity entry was not found.');
  res.set('Cache-Control', 'private, no-store');
  return res.render('admin/activity/_entry-panel', { entry, canUndo: can(req.user, 'website.publish'), returnTo: `/admin/activity?entry=${entry.id}` });
});

// One entry on its own page: when, who, what happened, the item (linked to where it is
// worked on), the reason, the request reference and the Before / After table. A
// non-numeric or unknown id answers the 404 page (getActivityEntry returns null).
router.get('/activity/:id', canView, async (req, res) => {
  const entry = await getActivityEntry(req.params.id, { user: req.user });
  if (!entry) throw new HttpError(404, 'not_found', 'That activity entry was not found.');
  return render(res, 'show', { title: `Activity entry ${entry.id}`, entry, canUndo: can(req.user, 'website.publish') });
});

/**
 * Undo a website change (brief §2.8), through the website editor's undo service. Only
 * people who may publish the website; anything the service refuses comes back as a
 * plain message on the entry.
 *
 * Steps: the entry must exist and be one this person may see (404 otherwise); they must
 * hold website.publish (403); the entry's undo state (undoStateFor) must allow it, else
 * its reason is the flash. The service then does the undo in its own transaction (a
 * block's earlier version restored and published, a list item taken off or put back, a
 * list's order restored, a document unpublished or republished), refuses a change that
 * was changed again since or already undone (409, shown as the message), writes a
 * content.undo audit row and clears the public site's content cache. The form carries
 * the CSRF token like every POST; the shared confirm dialog asks first when JavaScript
 * runs. Back to the entry's panel with what happened.
 */
router.post('/activity/:id/undo', canView, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const entry = await getActivityEntry(req.params.id, { user: req.user });
  if (!entry) throw new HttpError(404, 'not_found', 'That activity entry was not found.');
  const back = `/admin/activity?entry=${entry.id}#entry`;
  if (!can(req.user, 'website.publish')) throw new HttpError(403, 'forbidden', 'Only people who can publish the website can undo a change.');
  const mod = await websiteUndo();
  // The website editor's service: undoChange(auditId, actor, {req}) (or its other name,
  // undoWebsiteChange(auditId, {req, user}), MASTER_PLAN §3.18).
    // Pick whichever of the service's two names exists (undoChange is the one in use).
  const undo = mod?.undoChange
    ? (id) => mod.undoChange(id, req.user, { req })
    : mod?.undoWebsiteChange
      ? (id) => mod.undoWebsiteChange(id, { req, user: req.user })
      : null;
  if (!entry.undo?.possible || !undo) {
    req.session.flash = { type: 'error', message: entry.undo?.reason ?? 'This change can’t be undone here. Change it back in Website.' };
    return res.redirect(303, back);
  }
  try {
    const out = await undo(entry.id);
    req.session.flash = { type: 'success', message: out?.message ?? 'Undone: the earlier version is live again.' };
  } catch (err) {
        // A refusal the service wrote for people (409 changed_since, already_undone, 422
        // cannot_undo, 404) is the message; anything else is logged and reaches the error page.
    if (!(err instanceof HttpError) || err.status >= 500) {
      logger.error({ err, auditId: entry.id }, 'undo failed');
      throw err;
    }
    req.session.flash = { type: 'error', message: err.message };
  }
  return res.redirect(303, back);
});

export default router;
