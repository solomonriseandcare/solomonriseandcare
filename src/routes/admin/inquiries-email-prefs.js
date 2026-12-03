// A contact's email choices (final polish R12, R15, R16), shown in the Contacts side
// panel (src/views/admin/inquiries/_contact-email-prefs.ejs) and on its own page:
//
//   GET  /admin/inquiries/contacts/:id/email-prefs          the panel as a page (crm.view)
//   POST /admin/inquiries/contacts/:id/news                 per person (crm.edit):
//        action=spoken_yes            Record a spoken yes (newsletter_opt_in, source
//                                     'staff', by, at). Refused while the address asked
//                                     to stop news, unless staff tick "They asked for news
//                                     again", which lifts that stop (source staff).
//        action=stop_news             Stop news: suppression `news`, source `staff`.
//        action=unsubscribe_request   Record an unsubscribe request (an "unsubscribe"
//                                     reply to contact@, R16): suppression `all`, source
//                                     `mailto`, so every news, project-update and
//                                     automatic email stops.
//   POST /admin/inquiries/contacts/:id/follows/:followId/stop   Stop one project's updates.
//
// Every change is audited `crm.news_consent` with ids only (D9); stopping a follow is
// `project.unfollow` (services/project-follow.js).
//
// contactEmailPrefs(recordId) is exported for the Contacts route, which passes it to the
// panel as `emailPrefs` (request to inbox); without it the panel links to the page here.
//
// Tables: crm_contacts (newsletter_opt_in and its source, by and at), crm_records,
// users (who recorded a spoken yes), email_suppressions (read through
// services/email-suppress.js, written by applyUnsubscribe and liftNewsSuppression),
// project_followers (listFollows, stopFollow), audit_log. Every POST changes one person
// on one record inside one transaction, then redirects (303) back to the panel or page
// with a flash message.
//
// Why a stop wins over the box: the website form is single opt-in (anyone can type any
// address), so only a staff member hearing the person ask again can lift a news stop.

import { Router } from 'express';
import { z } from 'zod';
import db from '../../db.js';
import { requireCan } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { audit } from '../../services/audit.js';
import { emailHash } from '../../services/email-links.js';
import { applyUnsubscribe, liftNewsSuppression, suppressionsFor } from '../../services/email-suppress.js';
import { listFollows, stopFollow } from '../../services/project-follow.js';
import { flash, isId, screenLocals } from '../../admin/inquiries-screen.js';

const router = Router();
const canView = requireCan('crm.view');
const canEdit = requireCan('crm.edit');

const NEWS_ACTIONS = Object.freeze(['spoken_yes', 'stop_news', 'unsubscribe_request']);

/**
 * The email choices of every person on a contact record.
 * @param {number|string} recordId
 * @returns {Promise<{recordId: number, people: Array<{id: number, name: string, email: string|null,
 *   news: {on: boolean, source: 'form'|'staff'|null, at: Date|null, by: string|null},
 *   stopped: {all: boolean, news: boolean, automatic: boolean, projectUpdates: boolean,
 *     projects: Array<{id: number, name: string}>, since: Date|null, sources: string[]},
 *   follows: Array<{id: number, projectId: number, projectName: string, since: Date}>}>}>}
 */
export async function contactEmailPrefs(recordId) {
  const rid = Number(recordId);
  const rows = await db('crm_contacts as c')
    .leftJoin('users as u', 'u.id', 'c.newsletter_opt_in_by')
    .where('c.record_id', rid)
    .orderBy([{ column: 'c.is_primary', order: 'desc' }, { column: 'c.id' }])
    .select('c.id', 'c.name', 'c.email', 'c.newsletter_opt_in', 'c.newsletter_opt_in_at', 'c.newsletter_opt_in_source', 'u.display_name as opt_in_by');
  const people = [];
  // Per person (a record holds few): the stops for their address's hash, and their
  // current follows. A project-update stop is either for every project (projectUpdates)
  // or for one project (projects, by name: the project_id foreign key keeps a stop only
  // while its project exists, so each one has a name).
  for (const r of rows) {
    const stops = r.email ? await suppressionsFor(emailHash(r.email)) : [];
    const has = (cat) => stops.some((s) => s.category === cat);
    const projectIds = stops.filter((s) => s.category === 'project_updates' && s.projectId !== null).map((s) => s.projectId);
    const projects = projectIds.length ? await db('projects').whereIn('id', projectIds).orderBy('name').select('id', 'name') : [];
    people.push({
      id: Number(r.id),
      name: r.name,
      email: r.email ?? null,
      news: { on: r.newsletter_opt_in === true, source: r.newsletter_opt_in_source ?? null, at: r.newsletter_opt_in_at ?? null, by: r.opt_in_by ?? null },
      stopped: {
        all: has('all'),
        news: has('news'),
        automatic: has('automatic'),
        projectUpdates: stops.some((s) => s.category === 'project_updates' && s.projectId === null),
        projects: projects.map((p) => ({ id: Number(p.id), name: p.name })),
        since: stops.length ? stops.at(-1).createdAt : null,
        sources: [...new Set(stops.map((s) => s.source))],
      },
      follows: (await listFollows({ contactId: r.id })).map((f) => ({ id: f.id, projectId: f.projectId, projectName: f.projectName, since: f.createdAt })),
    });
  }
  return { recordId: rid, people };
}

/**
 * The person, who must be on this record (a crafted form cannot reach a person on
 * another contact). Locked FOR UPDATE until the transaction ends.
 * @throws {HttpError} 404 when the person is not on this record
 */
async function personOn(trx, recordId, personId) {
  const person = await trx('crm_contacts').where({ id: personId, record_id: recordId }).forUpdate().first('id', 'email', 'newsletter_opt_in');
  if (!person) throw new HttpError(404, 'not_found', 'That person is not on this contact.');
  return person;
}

/**
 * Where to go back to: the panel (#email-prefs) or this page. Built from the route's own
 * id (already checked by isId), never from a URL in the body, so it cannot redirect
 * anywhere else.
 */
function backTo(req) {
  const id = req.params.id;
  return req.body?.back === 'page' ? `/admin/inquiries/contacts/${id}/email-prefs` : `/admin/inquiries/contacts/${id}#email-prefs`;
}

const newsSchema = z.object({
  person: z.string().regex(/^\d{1,15}$/, 'Choose a person.'),
  action: z.enum(NEWS_ACTIONS, { error: 'Choose what to record.' }),
  askedAgain: z.string().optional(),
});

// GET: the panel as its own page (crm.view). A non-numeric id falls through to the next
// route (next()), a missing record is a 404.
router.get('/inquiries/contacts/:id/email-prefs', canView, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const record = await db('crm_records').where({ id: req.params.id }).first('id', 'display_name');
  if (!record) throw new HttpError(404, 'not_found', 'That contact no longer exists.');
  return res.renderPage(
    'admin/inquiries/_contact-email-prefs',
    {
      title: `Email choices · ${record.display_name}`,
      ...(await screenLocals(req, 'contacts')),
      standalone: true,
      c: { id: record.id, name: record.display_name },
      emailPrefs: await contactEmailPrefs(record.id),
    },
    { layout: 'admin' },
  );
});

/**
 * POST: record one news choice for one person (crm.edit): spoken_yes, stop_news or
 * unsubscribe_request (see the header). One transaction: the person is locked, the
 * change made, and one `crm.news_consent` audit row written with ids only. A refused
 * spoken yes (a stop without "They asked for news again") writes nothing and says why.
 * A person with no address is a 422.
 */
router.post('/inquiries/contacts/:id/news', canEdit, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const parsed = newsSchema.safeParse({ person: String(req.body?.person ?? ''), action: req.body?.action, askedAgain: req.body?.askedAgain });
  if (!parsed.success) {
    flash(req, 'error', parsed.error.issues[0]?.message ?? 'Choose what to record.');
    return res.redirect(303, backTo(req));
  }
  const { person: personId, action, askedAgain } = parsed.data;
  const recordId = Number(req.params.id);
  let message;
  await db.transaction(async (trx) => {
    const person = await personOn(trx, recordId, Number(personId));
    if (!person.email) throw new HttpError(422, 'no_email', 'This person has no email address on file.');
    const hash = emailHash(person.email);
    const after = { change: action, contactId: Number(person.id) };
    if (action === 'spoken_yes') {
      const stops = await suppressionsFor(hash, trx);
      const stopped = stops.some((s) => s.category === 'news' || s.category === 'all');
      if (stopped && askedAgain !== '1') {
        message = { type: 'error', text: 'This address asked to stop news. Tick “They asked for news again” to record their new yes.' };
        return;
      }
      if (stopped) after.liftedStops = (await liftNewsSuppression(trx, hash)).removed;
      await trx('crm_contacts')
        .where({ id: person.id })
        .update({ newsletter_opt_in: true, newsletter_opt_in_at: trx.fn.now(), newsletter_opt_in_source: 'staff', newsletter_opt_in_by: req.user.id, updated_at: trx.fn.now() });
      message = { type: 'success', text: 'Recorded: they said yes to news. They will get the next news email.' };
    } else {
      const category = action === 'stop_news' ? 'news' : 'all';
      const source = action === 'stop_news' ? 'staff' : 'mailto';
      const r = await applyUnsubscribe(trx, { emailHash: hash, category, source }, { req, user: req.user, audited: false });
      Object.assign(after, { suppressionId: r.suppressionId, followsStopped: r.followsStopped });
      message = {
        type: 'success',
        text: action === 'stop_news' ? 'News stopped for this address.' : 'Unsubscribe request recorded: news, project updates and automatic emails to this address are stopped.',
      };
    }
    await audit(req, { action: 'crm.news_consent', entityType: 'crm_contact', entityId: Number(person.id), after }, trx);
  });
  flash(req, message.type, message.text);
  return res.redirect(303, backTo(req));
});

// POST: stop one project's updates for one person (crm.edit). The follow must belong
// to a person on this record (the join on record_id), else 404. Audited
// project.unfollow by stopFollow; stopping twice changes nothing.
router.post('/inquiries/contacts/:id/follows/:followId/stop', canEdit, async (req, res, next) => {
  if (!isId(req.params.id) || !isId(req.params.followId)) return next();
  const follow = await db('project_followers as f')
    .join('crm_contacts as c', 'c.id', 'f.contact_id')
    .where({ 'f.id': req.params.followId, 'c.record_id': req.params.id })
    .first('f.contact_id', 'f.project_id');
  if (!follow) throw new HttpError(404, 'not_found', 'That follow is not on this contact.');
  const stopped = await db.transaction((trx) => stopFollow(trx, { contactId: follow.contact_id, projectId: follow.project_id, reason: 'staff' }, { req, user: req.user }));
  flash(req, 'success', stopped ? 'Stopped: they will get no more updates on that project.' : 'They already get no updates on that project.');
  return res.redirect(303, backTo(req));
});

export default router;
