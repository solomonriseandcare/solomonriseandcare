// Admin → Activity history (§9.12): the audit log, read-only, newest first, with
// filters for who, what happened, the item and dates, and one page per entry.
//
// Admins only (§4 "Activity history: admin"; §21.1 #4 "an editor can't see the audit
// log"): every route here checks audit.view, after app.js has already turned away
// field-only accounts and visitors at the /admin gate. There are only GET routes: the
// log can be added to by the system and nothing else (§15), so a POST, PATCH or DELETE
// here finds no route.
//
// The filters are a plain GET form, so a filtered list works without JavaScript and
// can be bookmarked or linked to (?entityType=crm_record&entityId=12). A value that
// doesn't parse comes back to the form with a message (status 400), never an error page.
// The query rules live in src/services/activity.js and the words in activity-labels.js.

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import {
  ACTIVITY_PAGE_SIZE,
  activityFilterParams,
  describeActivityFilter,
  getActivityEntry,
  itemKindChoices,
  listActivity,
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

router.get('/activity', canView, async (req, res) => {
  const { filters, values, errors, page } = parseActivityFilters(req.query);
  const refused = Object.keys(errors).length > 0;
  const timeZone = await staffTimeZone();
  const fmt = timeFormatters(timeZone);
  const who = await whoChoices();
  // A refused filter shows no list: rows for "part of what you asked" would read as
  // the answer to all of it.
  const list = refused ? null : await listActivity(filters, { page, timeZone });
  const summary = describeActivityFilter(filters, who, fmt);
  if (refused) res.status(400);
  return render(res, 'index', {
    title: 'Activity history',
    values,
    errors,
    who,
    what: whatChoices(),
    items: itemKindChoices(),
    timeZone,
    summary,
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
