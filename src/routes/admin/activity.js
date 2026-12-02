// Admin → Activity history (brief §2.8, §9.12): everything staff and the system
// changed, newest first. Chips Everything / Website / Projects / Inquiries / Team narrow
// it (Everything leaves out routine sign-ins); More filters holds the who / what /
// dates / item form (admins). Choosing a row opens what happened beside the list
// (?entry=…, server-drawn; split-panel.js swaps it in place): a website change as before
// and after with Undo, the reply that was sent, the entry approved, the invite sent.
// Each entry keeps its own page (/admin/activity/:id).
//
// Who sees it: admins everything (audit.view); editors only website changes
// (activity.website, overnight decision "editors may undo website changes they could
// publish"): no other chip, no More filters, any other entry is "not found". Viewers
// and field accounts never.
//
// The only write here is Undo (POST /admin/activity/:id/undo), which calls the website
// editor's undo service (src/services/website-undo.js); the log itself is only ever
// added to (§15). The filters are a plain GET form, so a filtered list works without
// JavaScript and can be bookmarked. The query rules live in src/services/activity.js
// and the words in activity-labels.js.

import { Router } from 'express';
import { pageHeaderLocals } from '../../admin/page-header-local.js';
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
  websiteUndo,
  whoChoices,
} from '../../services/activity.js';

const router = Router();
router.use(pageHeaderLocals);
const canView = requireAnyCan('audit.view', 'activity.website');

function render(res, view, locals) {
  return res.renderPage(`admin/activity/${view}`, locals, { layout: 'admin' });
}

/** Address of the list for a filter (and page), optionally with an entry's panel open. */
function listHref(filters, page = 1, { entry } = {}) {
  const qs = activityFilterParams(filters, page);
  const withEntry = entry ? `${qs ? `${qs}&` : ''}entry=${entry}` : qs;
  return withEntry ? `/admin/activity?${withEntry}` : '/admin/activity';
}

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

/** The chips' words for each filter (DECISIONS §60's list toolbars). */
function chipsFor(filters, who, fmt) {
  const person = (v) => [...who.people, ...who.others].find((o) => o.value === v)?.label ?? (/^\d+$/.test(v) ? `Staff account ${v}` : actorText(v));
  const whatText = (v) => {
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

router.get('/activity', canView, async (req, res) => {
  const scope = scopeFor(req.user);
  const parsed = parseActivityFilters(req.query);
  // Editors: website changes only, whatever the address asks for.
  const { filters, values, errors, page } = scope === 'website' ? { ...parsed, filters: { group: 'website' }, errors: {} } : parsed;
  const refused = Object.keys(errors).length > 0;
  const timeZone = await staffTimeZone();
  const fmt = timeFormatters(timeZone);
  const [who, logOnly] = scope === 'all' ? await Promise.all([whoChoices(), logOnlyChoices()]) : [{ people: [], others: [] }, { actions: [], types: [] }];
  // A refused filter shows no list: rows for "part of what you asked" would read as
  // the answer to all of it.
  const list = refused ? null : await listActivity(filters, { page, timeZone, user: req.user });
  const summaryFilters = { ...filters };
  delete summaryFilters.group;
  const summary = describeActivityFilter(summaryFilters, who, fmt);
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
router.get('/activity/:id/panel', canView, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const entry = await getActivityEntry(req.params.id, { user: req.user });
  if (!entry) throw new HttpError(404, 'not_found', 'That activity entry was not found.');
  res.set('Cache-Control', 'private, no-store');
  return res.render('admin/activity/_entry-panel', { entry, canUndo: can(req.user, 'website.publish'), returnTo: `/admin/activity?entry=${entry.id}` });
});

router.get('/activity/:id', canView, async (req, res) => {
  const entry = await getActivityEntry(req.params.id, { user: req.user });
  if (!entry) throw new HttpError(404, 'not_found', 'That activity entry was not found.');
  return render(res, 'show', { title: `Activity entry ${entry.id}`, entry, canUndo: can(req.user, 'website.publish') });
});

/**
 * Undo a website change (brief §2.8), through the website editor's undo service. Only
 * people who may publish the website; anything the service refuses comes back as a
 * plain message on the entry.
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
    if (!(err instanceof HttpError) || err.status >= 500) {
      logger.error({ err, auditId: entry.id }, 'undo failed');
      throw err;
    }
    req.session.flash = { type: 'error', message: err.message };
  }
  return res.redirect(303, back);
});

export default router;
