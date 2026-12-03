// Inquiries → Quarterly reports (final polish R14, call 22): the list with New report,
// one report's page (the words in plain-text boxes, a preview in the email's layout,
// Draft with AI, Send a test to me, Send to N people), the AI status the page polls,
// and the Send confirmation behind a fresh sign-in code. Admins only (news.manage).
// The work is in src/services/quarterly-reports.js and ai-draft.js.
//
// Routes (under /admin; every one needs news.manage):
//   GET  /admin/inquiries/reports                the list (writes nothing)
//   POST /admin/inquiries/reports                New report for a quarter
//   POST /admin/inquiries/reports/example        Make the example report (only while
//                                                there is no report at all)
//   GET  /admin/inquiries/reports/:id            one report
//   POST /admin/inquiries/reports/:id            save the words
//   GET  /admin/inquiries/reports/:id/status     JSON polled by public/js/admin/reports.js
//   POST /admin/inquiries/reports/:id/draft      Draft with AI (answers at once)
//   POST /admin/inquiries/reports/:id/test       Send a test to me
//   POST /admin/inquiries/reports/:id/stop       Stop sending
//   GET  /admin/inquiries/reports/:id/send       the confirmation (sign-in code from the
//   POST /admin/inquiries/reports/:id/send       last 15 minutes, checked on both)
// Every POST answers with a redirect (303) and a flash message, or redraws the form with
// its errors (422, or 409 for a send that is blocked or whose count changed).
// Long work (the AI call, the send loop) runs after the answer (qr.inBackground).

import { Router } from 'express';
import { requireCan, requireRecentMfa } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { flash, formErrors, inquiryTabs, isId, lastOf, screenLocals } from '../../admin/inquiries-screen.js';
import { aiAvailability, draftLimits, outcomeMessage, SECTIONS_MAX, SUBJECT_MAX, PREVIEW_MAX, HEADING_MAX, TEXT_MAX } from '../../services/ai-draft.js';
import * as qr from '../../services/quarterly-reports.js';

const router = Router();
const canManage = requireCan('news.manage');
const recentMfa = requireRecentMfa(15);
const BASE = '/admin/inquiries/reports';

/** Locals every report screen gets; the Quarterly reports tab shows here even before the nav switch. */
async function locals(req) {
  const base = await screenLocals(req, 'reports');
  const messagesTab = base.tabs.find((t) => t.key === 'messages');
  return { ...base, tabs: inquiryTabs('reports', messagesTab?.count ?? 0, { showReports: true }) };
}

// The :id from the URL as a number, or a 404 for anything that is not an id.
function reportId(req) {
  if (!isId(req.params.id)) throw new HttpError(404, 'not_found', 'That report was not found.');
  return Number(req.params.id);
}

// ---------------------------------------------------------------------------------
// The list and New report

// A page view writes nothing: the example report is made only by its own button
// (POST .../example below), which the list shows while there is no report.
router.get('/inquiries/reports', canManage, async (req, res) => {
  const [reports, quarters] = await Promise.all([qr.listReports(), qr.quarterOptions()]);
  return res.renderPage('admin/inquiries/reports/list', { title: 'Quarterly reports', ...(await locals(req)), reports, quarters, errors: {}, values: {} }, { layout: 'admin' });
});

router.post('/inquiries/reports', canManage, async (req, res) => {
  try {
    const id = await qr.createReport({ quarter: lastOf(req.body?.quarter) }, { req });
    flash(req, 'success', 'Report started from this quarter’s public figures. Edit it, then send a test to yourself.');
    return res.redirect(303, `${BASE}/${id}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    const [reports, quarters] = await Promise.all([qr.listReports(), qr.quarterOptions()]);
    res.status(422);
    return res.renderPage('admin/inquiries/reports/list', { title: 'Quarterly reports', ...(await locals(req)), reports, quarters, errors, values: { quarter: lastOf(req.body?.quarter) } }, { layout: 'admin' });
  }
});

// Make the example report (R14, call 22). Declared before the /:id routes, which would
// answer 404 for "example". When a report already exists (someone else was quicker, or
// an old page), nothing is made and the list says so.
router.post('/inquiries/reports/example', canManage, async (req, res) => {
  const id = await qr.ensureExampleReport({ req });
  if (!id) {
    flash(req, 'info', 'There already is a report, so no example was made.');
    return res.redirect(303, BASE);
  }
  flash(req, 'success', 'Example report made from what the public website shows. Edit it, then send a test to yourself.');
  return res.redirect(303, `${BASE}/${id}`);
});

// ---------------------------------------------------------------------------------
// One report

/**
 * Draw one report's page: its words (or the typed values after a refused save), the AI
 * card (switch, set-up, limits, last outcome), the Send card (numbers, blockers or the
 * Send button, or progress and Stop while sending) and the preview. A preview that
 * cannot be drawn shows a short message instead of failing the page.
 */
async function renderReport(req, res, id, { values = null, errors = {}, status = 200 } = {}) {
  const report = await qr.getReport(id);
  const [ai, limits, lastAi, numbers, preview] = await Promise.all([
    aiAvailability(),
    draftLimits(),
    qr.latestAiRequest(id),
    qr.recipientNumbers(id),
    qr.previewEmail(report, '(their name)').catch((err) => {
      req.log?.warn({ err }, 'quarterly report: preview could not be drawn');
      return null;
    }),
  ]);
  const blockers = await qr.sendBlockers(report, { numbers });
  // A send that "Send news" being switched off has paused (it carries on when it is back on).
  const paused = report.status === 'sending' && blockers.some((b) => b.code === 'news_off');
  const shown = values ?? {
    title: report.title,
    subject: report.subject,
    preview: report.preview,
    intro: report.body.intro,
    closing: report.body.closing,
    sections: report.body.sections,
  };
  // One empty section to add, up to the limit.
  const sections = [...shown.sections];
  const blank = (s, i) => !String(s.heading ?? '').trim() && !String(s.body ?? '').trim() && !errors[`heading_${i}`] && !errors[`body_${i}`];
  while (sections.length && blank(sections.at(-1), sections.length - 1)) sections.pop();
  if (qr.isEditable(report) && sections.length < SECTIONS_MAX) sections.push({ heading: '', body: '', project: null });
  res.status(status);
  return res.renderPage(
    'admin/inquiries/reports/report',
    {
      title: `${report.title} · Quarterly reports`,
      ...(await locals(req)),
      report,
      values: { ...shown, sections },
      errors,
      editable: qr.isEditable(report),
      ai: { ...ai, limits, last: lastAi ? { ...lastAi, message: outcomeMessage(lastAi) } : null },
      numbers,
      blockers,
      paused,
      preview,
      max: { subject: SUBJECT_MAX, preview: PREVIEW_MAX, heading: HEADING_MAX, text: TEXT_MAX, sections: SECTIONS_MAX },
      base: BASE,
    },
    { layout: 'admin' },
  );
}

router.get('/inquiries/reports/:id', canManage, async (req, res) => renderReport(req, res, reportId(req)));

// POST: save the words. `seen` (the updated_at the form was drawn from) guards against
// overwriting someone else's save; a report that started sending or is drafting is 409.
router.post('/inquiries/reports/:id', canManage, async (req, res) => {
  const id = reportId(req);
  const input = qr.editInput(req.body ?? {});
  try {
    const out = await qr.saveReport(id, input, { req, seen: lastOf(req.body?.seen) });
    flash(req, 'success', out.changed ? 'Saved. Send a new test to yourself before you send it.' : 'Nothing had changed.');
    return res.redirect(303, `${BASE}/${id}#report-words`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderReport(req, res, id, { values: input, errors, status: err.status ?? 422 });
  }
});

/** The small JSON the page polls while Claude drafts or the report sends. */
router.get('/inquiries/reports/:id/status', canManage, async (req, res) => {
  const report = await qr.getReport(reportId(req));
  const [lastAi, newsOn] = await Promise.all([qr.latestAiRequest(report.id), report.status === 'sending' ? qr.newsSendingOn() : true]);
  res.json({
    status: report.status,
    statusLabel: report.statusLabel,
    source: report.source,
    updatedAt: report.updatedAt,
    ai: lastAi ? { status: lastAi.status, message: outcomeMessage(lastAi)?.text ?? null } : null,
    sending: { sent: report.sentCount, target: report.recipientCount, failed: report.failedCount, paused: newsOn ? null : 'switched_off' },
  });
});

// POST: Draft with AI. startAiDraft checks the switch, the set-up and the limits and
// marks the report Drafting; the Claude call runs after the redirect. A refusal (switch
// off, limit reached, not a draft) becomes the flash message, not an error page.
router.post('/inquiries/reports/:id/draft', canManage, async (req, res) => {
  const id = reportId(req);
  try {
    const out = await qr.startAiDraft(id, { req });
    if (out.requestId) {
      const requestId = out.requestId;
      qr.inBackground('ai_draft', () => qr.finishAiDraft(requestId));
      flash(req, 'success', 'Claude is writing a draft. This page shows it when it is ready, usually within a minute.');
    } else {
      flash(req, 'success', 'Claude is already writing a draft for this report.');
    }
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500 || err.status === 404) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, `${BASE}/${id}#ai-draft`);
});

// POST: Send a test to me (the signed-in admin's own address only). The flash says
// what happened: sent, capped (which cap), held (mail not ready) or failed.
router.post('/inquiries/reports/:id/test', canManage, async (req, res) => {
  const id = reportId(req);
  try {
    const out = await qr.sendTest(id, { req });
    if (out.status === 'sent' || out.status === 'logged') flash(req, 'success', 'Test sent to your own email address. Read it in your inbox before you send it to everyone.');
    else if (out.status === 'capped' && out.cap === 'per_address') flash(req, 'error', 'The test was not sent: your address has had the most quarterly report emails allowed in a day. Try again tomorrow.');
    else if (out.status === 'capped') flash(req, 'error', 'The test was not sent: SRCA’s limit for these emails was reached. Try again later.');
    else if (out.status === 'held') flash(req, 'error', 'The test was not sent because email isn’t ready yet (the sending address isn’t set up). It is noted in the email log.');
    else flash(req, 'error', 'The test could not be sent. Check the email log, then try again.');
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500 || err.status === 404) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, `${BASE}/${id}#send`);
});

/** Stop a send in progress (no sign-in code: stopping must be quick). A later Send carries on. */
router.post('/inquiries/reports/:id/stop', canManage, async (req, res) => {
  const id = reportId(req);
  const out = await qr.stopSend(id, { req });
  if (out.stopped) flash(req, 'success', `Sending stopped. ${out.sent} of ${out.target ?? 0} people have the report. Press Send again to send it to the rest.`);
  else flash(req, 'success', 'This report is not sending, so there was nothing to stop.');
  return res.redirect(303, `${BASE}/${id}#send`);
});

// ---------------------------------------------------------------------------------
// Send: a confirmation page with a fresh sign-in code (D1), the POST checks it too

// Draw the Send confirmation: the exact number still to send, or the blockers.
async function renderSend(req, res, id, { errors = {}, cap = '', status = 200 } = {}) {
  const report = await qr.getReport(id);
  const numbers = await qr.recipientNumbers(id);
  const blockers = await qr.sendBlockers(report, { numbers });
  res.status(status);
  return res.renderPage('admin/inquiries/reports/send', { title: `Send ${report.title} · Quarterly reports`, ...(await locals(req)), report, numbers, blockers, errors, cap, base: BASE }, { layout: 'admin' });
}

router.get('/inquiries/reports/:id/send', canManage, recentMfa, async (req, res) => renderSend(req, res, reportId(req)));

/**
 * POST: Send. `cap` (optional) sends to at most that many now; `expected` is the count
 * the confirmation showed, and startSend refuses (409 count_changed) if it moved, so
 * the admin never sends to a number they did not see. On success the loop starts after
 * the redirect; the 5-minute job carries it on after a restart.
 */
router.post('/inquiries/reports/:id/send', canManage, recentMfa, async (req, res) => {
  const id = reportId(req);
  const capRaw = String(lastOf(req.body?.cap) ?? '').trim();
  const expectedRaw = String(lastOf(req.body?.expected) ?? '').trim();
  if (capRaw && (!/^\d{1,6}$/.test(capRaw) || Number(capRaw) < 1)) {
    return renderSend(req, res, id, { errors: { cap: 'Enter a whole number of people, 1 or more, or leave it empty to send to everyone.' }, cap: capRaw, status: 422 });
  }
  try {
    const out = await qr.startSend(id, { req, cap: capRaw ? Number(capRaw) : null, expected: /^\d{1,7}$/.test(expectedRaw) ? Number(expectedRaw) : null });
    qr.inBackground('send', () => qr.runSendLoop(id));
    flash(req, 'success', `Sending to ${out.planned} ${out.planned === 1 ? 'person' : 'people'}, about one a second. You can leave this page: sending carries on.`);
    return res.redirect(303, `${BASE}/${id}#send`);
  } catch (err) {
    if (!(err instanceof HttpError) || err.status !== 409) throw err;
    return renderSend(req, res, id, { errors: { _form: err.message }, cap: capRaw, status: 409 });
  }
});

export default router;
