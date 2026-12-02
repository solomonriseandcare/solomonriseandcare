// Admin → Administration → Advanced tools → Activity history (§9.12): the audit log,
// read-only, newest first, with filters for who, what happened, the item and dates,
// and one page per entry. It sits in the top bar's Administration section (DECISIONS
// §60) and its filters are a list toolbar like the CRM's and Projects' (search-free:
// the most used filters on one row, the item behind "More filters", removable chips).
// This is phase 9's Activity history, with the additions of the one built on main
// carried into it (DECISIONS §59, §61).
//
// Admins only (§4 "Activity history: admin"; §21.1 #4 "an editor can't see the audit
// log"): every route here checks audit.view, after app.js has already turned away
// field-only accounts and visitors at the /admin gate. There are only GET routes: the
// log can be added to by the system and nothing else (§15), so a POST, PATCH or DELETE
// here finds no route.
//
// The filters are a plain GET form, so a filtered list works without JavaScript and
// can be bookmarked or linked to (?entityType=crm_record&entityId=12; the first
// version's ?itemType=…&itemId=…, ?action=crm.* and ?who=u12 still work). A value that
// doesn't parse comes back to the form with a message (status 400), never an error page.
// The query rules live in src/services/activity.js and the words in activity-labels.js.

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { filterChips } from '../../admin/filters.js';
import { actionLabel, actorText, areaByKey, entityLabel, familyLabel } from '../../services/activity-labels.js';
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
  staffTimeZone,
  timeFormatters,
  whatChoices,
  whoChoices,
} from '../../services/activity.js';

const router = Router();
const canView = requireCan('audit.view');

function render(res, view, locals) {
  return res.renderPage(`admin/activity/${view}`, locals, { layout: 'admin' });
}

/** Address of the list for a filter (and page). */
function listHref(filters, page = 1) {
  const qs = activityFilterParams(filters, page);
  return qs ? `/admin/activity?${qs}` : '/admin/activity';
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
  const { filters, values, errors, page } = parseActivityFilters(req.query);
  const refused = Object.keys(errors).length > 0;
  const timeZone = await staffTimeZone();
  const fmt = timeFormatters(timeZone);
  const [who, logOnly] = await Promise.all([whoChoices(), logOnlyChoices()]);
  // A refused filter shows no list: rows for "part of what you asked" would read as
  // the answer to all of it.
  const list = refused ? null : await listActivity(filters, { page, timeZone });
  const summary = describeActivityFilter(filters, who, fmt);
  const { chips, clearHref } = chipsFor(filters, who, fmt);
  if (refused) res.status(400);
  return render(res, 'index', {
    title: 'Activity history',
    values,
    errors,
    who,
    what: whatChoices(logOnly),
    items: itemKindChoices(logOnly),
    coverage: COVERAGE,
    timeZone,
    summary,
    chips,
    clearHref,
    // "More filters" holds the item; it opens while either part is set or refused.
    moreFiltersOn: ['entityType', 'entityId'].filter((k) => values[k] !== '' || errors[k]).length,
    anyFilter: summary.length > 0 || refused,
    pageSize: ACTIVITY_PAGE_SIZE,
    list: list && {
      total: list.total,
      page: list.page,
      pageCount: list.pageCount,
      prevHref: list.page > 1 ? listHref(filters, list.page - 1) : null,
      nextHref: list.page < list.pageCount ? listHref(filters, list.page + 1) : null,
      rows: list.rows.map((r) => ({ ...r, href: `/admin/activity/${r.id}`, whenText: fmt.short(r.at) })),
    },
  });
});

router.get('/activity/:id', canView, async (req, res) => {
  const entry = await getActivityEntry(req.params.id);
  if (!entry) throw new HttpError(404, 'not_found', 'That activity entry was not found.');
  return render(res, 'show', { title: `Activity entry ${entry.id}`, entry });
});

export default router;
