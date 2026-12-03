// Inquiries → Automatic emails (brief 2.5; final polish R8, R9): the list of every
// automatic email (the four main ones, then the others, the lines at the bottom of every
// email and the unsubscribe page's words), where they are sent from, and the team
// signature with its live preview (admins). Each email's wording opens on its own screen
// (R9): subject and message first, Save as the first (default) button with its
// "Saved." line beside it, Preview after it, earlier versions below.
//
// The thank-you reply switch and "reply within n working days" moved to Settings →
// Organization (R8); POST /admin/inquiries/emails/settings is gone (a POST there is a 404).
//
// Who: everyone with crm.view reads. Saving wording needs crm.view and website.publish
// (design D4: the area capability in front of website.publish); the staff account emails
// (invites, security alerts) also need settings.manage (saveCapabilities). The signature
// is settings.manage.
//
// Routes (mounted under /admin, after the sign-in and role guards):
//   GET  /admin/inquiries/emails                    the list and the signature (crm.view)
//   POST /admin/inquiries/emails/signature          save the signature (settings.manage)
//   GET  /admin/inquiries/emails/:template          one email's screen (crm.view)
//   POST /admin/inquiries/emails/:template          Save, or Preview (action=preview)
//   POST /admin/inquiries/emails/:template/restore  "Use this version"
// The work is in services/email-wording.js (wording) and services/settings.js
// (signature, audited there). Views: admin/inquiries/emails.ejs and email-edit.ejs
// (with _email-editor.ejs); client script public/js/admin/inquiries.js (the live
// token warnings, the signature preview, focus on "Saved.").

import { Router } from 'express';
import { ZodError } from 'zod';
import config from '../../config.js';
import { requireCan } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { can } from '../../middleware/roles.js';
import { getSetting, setSettings } from '../../services/settings.js';
import { signatureFor } from '../../services/email.js';
import { signerName } from '../../services/crm-model.js';
import {
  COMMON,
  EMAIL_GROUPS,
  EXTRA_DEFAULT,
  EXTRA_SECTIONS,
  SIGNED_BY_SENDER,
  emailKeys,
  emailTemplateFor,
  isExtraKey,
  liveText,
  previewWording,
  restoreWording,
  saveCapabilities,
  saveWording,
  tokenWarnings,
  wordingBlocks,
  wordingVersions,
  wordsOf,
} from '../../services/email-wording.js';
import { flash, lastOf, screenLocals } from '../../admin/inquiries-screen.js';

const router = Router();
const canView = requireCan('crm.view');
const canManage = requireCan('settings.manage');
const canPublish = requireCan('website.publish');

// A setting, or `fallback` when it can't be read: the screen still opens.
async function settingOr(key, fallback) {
  try {
    return await getSetting(key);
  } catch {
    return fallback;
  }
}

/** The four main emails, then the others, each with its label, recipient and subject. */
async function emailRows() {
  const all = [...EMAIL_GROUPS.main, ...EMAIL_GROUPS.other].map(emailTemplateFor).filter(Boolean);
  const blocks = await wordingBlocks(all.flatMap(emailKeys));
  const subjectOf = (t) => (blocks.has(`emails.${t.key}.subject`) ? liveText(blocks.get(`emails.${t.key}.subject`)) : null);
  const row = (t) => ({ key: t.key, label: t.label, sentTo: t.sentTo, subject: t.key === COMMON.key ? null : subjectOf(t) });
  return { main: EMAIL_GROUPS.main.map(emailTemplateFor).filter(Boolean).map(row), other: EMAIL_GROUPS.other.map(emailTemplateFor).filter(Boolean).map(row) };
}

// "Emails are sent from X, and replies come back to Y": the bare address out of
// MAIL_FROM (which may be "Name <address>"), and MAIL_REPLY_TO or the same address.
const fromLine = () => {
  const from = config.email.from ?? '';
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from;
  return { from: address, replyTo: config.email.replyTo ?? address };
};

/** May this person save this email's words? (saveCapabilities, design D4) */
const maySave = (user, tpl) => saveCapabilities(tpl).every((c) => can(user, c));

/**
 * Draw Automatic emails: the list and the signature card. `signatureValues` are the
 * typed values after a refused save, so the person's words are not lost; the preview is
 * signed with the signed-in person's own name.
 */
async function renderEmails(req, res, { errors = {}, status = 200, signatureValues = null } = {}) {
  const me = signerName(req.user) ?? 'you';
  const [rows, signature, logo] = await Promise.all([emailRows(), settingOr('email_signature', ''), settingOr('email_signature_logo', true)]);
  const sigText = signatureValues?.signature ?? signature;
  const sigLogo = signatureValues ? signatureValues.logo : logo;
  const preview = await signatureFor(me, { text: sigText, logo: sigLogo });
  res.status(status);
  return res.renderPage(
    'admin/inquiries/emails',
    {
      title: 'Automatic emails',
      ...(await screenLocals(req, 'emails')),
      rows,
      sender: fromLine(),
      signature: { text: sigText, logo: sigLogo, preview, me },
      errors,
    },
    { layout: 'admin' },
  );
}

/**
 * One email's own screen (R9). `note` is the outcome of the last save or restore, drawn
 * beside Save (role="status", focused by inquiries.js) instead of in the status line at
 * the top of the page, so it shows where the person is looking.
 */
async function renderEditor(req, res, { tpl, values = {}, errors = {}, warnings = null, held = false, status = 200 }) {
  const me = signerName(req.user) ?? 'you';
  let note = null;
  if (req.session?.flash) {
    note = req.session.flash;
    delete req.session.flash;
  }
  const keys = emailKeys(tpl);
  const blocks = await wordingBlocks(keys);
  const versions = await wordingVersions(keys);
  const words = wordsOf(tpl, blocks, values);
  let emailPreview = null;
  try {
    emailPreview = await previewWording(tpl, words, { signer: SIGNED_BY_SENDER.includes(tpl.key) ? me : null });
  } catch (err) {
    req.log?.warn({ err, template: tpl.key }, 'email preview could not be drawn');
  }
  // One form field per block: its CMS label, help and limits, the typed value (after a
  // refused save or a Preview) or the live words, and `seen` (the block's updated_at)
  // for the stale-edit check. Long texts and anything already on several lines get a
  // textarea; subjects never do.
  const field = (key) => {
    const b = blocks.get(key);
    return b
      ? {
          key,
          label: b.label,
          help: b.help,
          maxLength: b.maxLength,
          required: b.required,
          anchor: b.anchor,
          value: values[key] ?? liveText(b),
          seen: new Date(b.updatedAt).toISOString(),
          multiline: !/\.subject$/.test(key) && (key.endsWith('.body') || key === 'emails.common.footer' || (b.maxLength ?? 0) > 300 || /\n/.test(liveText(b))),
        }
      : null;
  };
  const main = keys.filter((k) => !isExtraKey(k)).map(field).filter(Boolean);
  const extras = keys.filter(isExtraKey).map(field).filter(Boolean);
  // A screen with no subject and message (the unsubscribe page) edits its words directly.
  const fields = main.length ? main : extras;
  const allFields = [...main, ...extras];
  const editor = {
    tpl,
    tokens: Object.entries(tpl.tokens).map(([name, t]) => ({ name, label: t.label })),
    tokenJson: tpl.tokens,
    fields,
    extras: main.length && extras.length ? { ...(EXTRA_SECTIONS[tpl.key] ?? EXTRA_DEFAULT), fields: extras } : null,
    warnings: warnings ?? tokenWarnings(tpl, words),
    held,
    preview: emailPreview,
    signedBySender: SIGNED_BY_SENDER.includes(tpl.key),
    canSave: maySave(req.user, tpl),
    adminOnly: tpl.category === 'account',
    firstField: allFields[0]?.anchor ?? null,
    bodyField: allFields.find((f) => f.key.endsWith('.body'))?.anchor ?? allFields[0]?.anchor ?? null,
    note,
    versions: keys
      .filter((k) => blocks.has(k))
      .map((k) => ({
        key: k,
        label: blocks.get(k).label,
        rows: (versions.get(k) ?? []).map((v) => ({ id: v.id, versionNo: v.version_no, text: v.text_value, by: v.by_name ?? 'Set up with the website', at: v.created_at, inUse: v.id === blocks.get(k).live?.versionId })),
      }))
      .filter((v) => v.rows.length > 1),
  };
  res.status(status);
  return res.renderPage(
    'admin/inquiries/email-edit',
    {
      title: `${tpl.label} · Automatic emails`,
      ...(await screenLocals(req, 'emails')),
      // The outcome is drawn beside Save, not in the status line at the top.
      flash: null,
      editor,
      values,
      errors,
    },
    { layout: 'admin' },
  );
}

// GET: the list of emails and the signature. Anyone who can read the CRM.
router.get('/inquiries/emails', canView, async (req, res) => renderEmails(req, res));

// ---------------------------------------------------------------------------------
// The signature (admins)

/**
 * A refused settings save (a ZodError or a 400 from setSettings) as form errors keyed by
 * field (`map`: setting key → field name); null for any other error, which the caller
 * rethrows (a 500).
 */
function settingsErrors(err, map) {
  if (err instanceof ZodError || (err instanceof HttpError && err.status === 400)) {
    const out = {};
    for (const issue of err.issues ?? err.details?.issues ?? []) {
      const key = map[issue.path?.[0]] ?? '_form';
      out[key] ??= issue.message;
    }
    if (!Object.keys(out).length) out._form = err.message;
    return out;
  }
  return null;
}

// POST: save the signature and whether the logo shows (settings.manage). setSettings
// validates (at most 10 lines; services/settings.js) and audits. A refused save redraws
// the screen with 422 and the typed words; success redirects (303) to the card.
router.post('/inquiries/emails/signature', canManage, async (req, res) => {
  const signature = String(lastOf(req.body?.signature) ?? '');
  const logo = lastOf(req.body?.logo) === 'on' || lastOf(req.body?.logo) === '1';
  try {
    await setSettings({ email_signature: signature, email_signature_logo: logo }, req.user, { req });
  } catch (err) {
    const errors = settingsErrors(err, { email_signature: 'signature', email_signature_logo: 'logo' });
    if (!errors) throw err;
    return renderEmails(req, res, { errors, signatureValues: { signature, logo }, status: 422 });
  }
  flash(req, 'success', 'Signature saved. It is added to every email from now on.');
  return res.redirect(303, '/admin/inquiries/emails#signature');
});

// ---------------------------------------------------------------------------------
// One email's wording, on its own screen (R9)

// The template named in the URL, or a 404. The key's shape is checked first, so only
// a plain lower-case key ever reaches the lookup.
function templateFrom(req) {
  const key = String(req.params.template ?? '');
  const tpl = /^[a-z_]{1,40}$/.test(key) ? emailTemplateFor(key) : null;
  if (!tpl) throw new HttpError(404, 'not_found', 'That email was not found.');
  return tpl;
}

/** After the route's own guards: the account emails also need settings.manage (D4). */
function mustSave(req, tpl) {
  if (!maySave(req.user, tpl)) throw new HttpError(403, 'forbidden', 'Only an admin can change the words of staff invites and security alerts.');
}

const editorHref = (tpl, hash = '') => `/admin/inquiries/emails/${tpl.key}${hash}`;

// GET: one email's screen. Read-only boxes for anyone who may not save it.
router.get('/inquiries/emails/:template', canView, async (req, res) => renderEditor(req, res, { tpl: templateFrom(req) }));

/**
 * POST: Save (publishes at once) or Preview (draws the typed words, saves nothing).
 * Needs crm.view and website.publish, plus settings.manage for account emails. Only the
 * email's own block keys are read from the body. Outcomes: 303 back to the screen with
 * "Saved." beside Save; 422 with the token warnings and "Keep these words anyway"; 422
 * for a box left empty or too long; 409 when someone else saved first.
 */
router.post('/inquiries/emails/:template', canView, canPublish, async (req, res) => {
  const tpl = templateFrom(req);
  mustSave(req, tpl);
  const keys = emailKeys(tpl);
  const values = {};
  const seen = {};
  for (const key of keys) {
    const v = lastOf(req.body?.[key]);
    if (v !== undefined) values[key] = String(v);
    const s = lastOf(req.body?.[`seen.${key}`]);
    if (s) seen[key] = String(s);
  }
  if (lastOf(req.body?.action) === 'preview') return renderEditor(req, res, { tpl, values });
  try {
    const out = await saveWording(tpl, values, { req, seen, acceptTokens: lastOf(req.body?.accept_tokens) === '1' });
    flash(req, 'success', out.published ? 'Saved. The next emails use these words.' : 'Nothing had changed.');
    return res.redirect(303, editorHref(tpl, '#email-saved'));
  } catch (err) {
    if (err instanceof HttpError && err.code === 'token_problems') return renderEditor(req, res, { tpl, values, warnings: err.details.warnings, held: true, status: 422 });
    if (err instanceof HttpError && [409, 422].includes(err.status)) return renderEditor(req, res, { tpl, values, errors: err.details?.fields ?? { _form: err.message }, status: err.status });
    throw err;
  }
});

// POST: put an earlier version back and publish it (same capabilities as Save). A
// version that is not one of this email's blocks is a 404.
router.post('/inquiries/emails/:template/restore', canView, canPublish, async (req, res) => {
  const tpl = templateFrom(req);
  mustSave(req, tpl);
  const out = await restoreWording(tpl, lastOf(req.body?.versionId), { req });
  flash(req, 'success', `Version ${out.versionNo} is back and in use.`);
  return res.redirect(303, editorHref(tpl, '#email-saved'));
});

export default router;
