// What the three Inquiries routers share (src/routes/admin/inquiries*.js): the tabs with
// the Messages count, who may do what, dates in the staff time zone, and turning a
// service refusal into messages beside the form's fields.

import { ZodError } from 'zod';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
import { BADGE_TEXT, tabPending } from './nav.js';
import { item as inquiriesArea } from './nav/inquiries.js';
import { inquiryCounts } from '../services/crm.js';
import { staffFormatter } from '../services/crm-model.js';

export const INQUIRIES_GUIDE = 'answering-an-inquiry';

/**
 * The tabs (brief 2.5; final polish R14 adds Quarterly reports for admins). `count` =
 * messages not answered yet (the sidebar badge's rule), in the sidebar's words (nav.js
 * BADGE_TEXT). `showReports`: the person may run the news report (news.manage).
 */
export function inquiryTabs(current, count, { showReports = false } = {}) {
  return [
    { key: 'messages', label: 'Messages', href: '/admin/inquiries', count: count || null, countText: count ? BADGE_TEXT.inquiries(count) : null, current: current === 'messages' },
    { key: 'contacts', label: 'Contacts', href: '/admin/inquiries/contacts', count: null, current: current === 'contacts' },
    { key: 'emails', label: 'Automatic emails', href: '/admin/inquiries/emails', count: null, current: current === 'emails' },
    ...(showReports ? [{ key: 'reports', label: 'Quarterly reports', href: '/admin/inquiries/reports', count: null, current: current === 'reports' }] : []),
  ];
}

/** Locals every Inquiries page gets. */
export async function screenLocals(req, current) {
  let waiting = 0;
  try {
    waiting = (await inquiryCounts()).waiting;
  } catch (err) {
    req.log?.warn({ err }, 'inquiries: could not count new messages');
  }
  // Like the sidebar badge, the count is only for people who can answer (crm.edit):
  // viewers see none (FA-14).
  return {
    tabs: inquiryTabs(current, can(req.user, 'crm.edit') ? waiting : 0, { showReports: can(req.user, 'news.manage') && !tabPending(inquiriesArea, 'reports') }),
    currentTab: current,
    newCount: waiting,
    guideAnchor: INQUIRIES_GUIDE,
    fmt: await staffFormatter(),
    perms: {
      canEdit: can(req.user, 'crm.edit'),
      canManageSettings: can(req.user, 'settings.manage'),
      canPublish: can(req.user, 'website.publish'),
      canDelete: can(req.user, 'data.manage'),
      canManageNews: can(req.user, 'news.manage'),
    },
  };
}

/**
 * Field messages for a form, or null when the error is not about the input (rethrown
 * for the error page). Service errors name their field in `details.field`.
 */
export function formErrors(err) {
  if (err instanceof ZodError) {
    const out = {};
    for (const issue of err.issues) out[issue.path.join('.') || '_form'] ??= issue.message;
    return out;
  }
  if (err instanceof HttpError && err.status < 500 && err.status !== 404 && err.status !== 403) {
    if (err.details?.fields) return { ...err.details.fields };
    return { [err.details?.field ?? '_form']: err.message };
  }
  if (err instanceof HttpError && err.status === 502) return { [err.details?.field ?? '_form']: err.message };
  return null;
}

export function flash(req, type, message) {
  req.session.flash = { type, message };
}

/**
 * The flash after a staff reply or email (sendContactEmail's result). A held email
 * (house rule 19, call 32: MAIL_FROM blank, SES in the sandbox or paused) is kept in the
 * history but did not leave SRCA, so it never reads "sent".
 * @param {{status: string, to: string}} r
 * @param {string} noun   'Reply' or 'Email'
 * @param {string} where  'with the message' or 'in the history'
 * @returns {{type: 'success'|'info', message: string}}
 */
export function replyFlash(r, noun, where) {
  if (r.status === 'held') return { type: 'info', message: `${noun} saved ${where}. Email isn't set up yet, so it was not sent. It does not count as an answer.` };
  if (r.status === 'logged') return { type: 'success', message: `${noun} saved ${where}. This server writes emails to its log instead of sending them.` };
  return { type: 'success', message: `${noun} sent to ${r.to}. It is kept ${where}.` };
}

/** Only numeric addresses are ids; anything else is someone else's route. */
export const isId = (v) => /^\d{1,15}$/.test(String(v ?? ''));

/** The last value of a field that may arrive more than once. */
export const lastOf = (v) => (Array.isArray(v) ? v.at(-1) : v);
