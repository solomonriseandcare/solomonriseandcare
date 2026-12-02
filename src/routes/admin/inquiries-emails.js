// Inquiries → Automatic emails (brief 2.5): the thank-you reply on/off and "reply to every
// inquiry within n working days" (admins), the wording of every automatic email (saved
// and in use at once; admins and editors), and the team signature added to every email
// with its live preview (admins). Everyone with staff access reads it all.

import { Router } from 'express';
import { ZodError } from 'zod';
import config from '../../config.js';
import { requireCan } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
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
  const row = (t) => ({ key: t.key, label: t.label, sentTo: t.sentTo, subject: t.key === COMMON.key ? null : liveText(blocks.get(`emails.${t.key}.subject`)) });
  return { main: EMAIL_GROUPS.main.map(emailTemplateFor).filter(Boolean).map(row), other: EMAIL_GROUPS.other.map(emailTemplateFor).filter(Boolean).map(row) };
}

const fromLine = () => {
  const from = config.email.from ?? '';
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from;
  return { from: address, replyTo: config.email.replyTo ?? address };
};

async function renderEmails(req, res, { tpl = null, values = {}, errors = {}, warnings = null, held = false, status = 200, settingsValues = null, signatureValues = null } = {}) {
  const me = signerName(req.user) ?? 'you';
  const [rows, autoReply, replyWithin, signature, logo] = await Promise.all([
    emailRows(),
    settingOr('auto_reply_enabled', true),
    settingOr('inquiry_response_business_days', 5),
    settingOr('email_signature', ''),
    settingOr('email_signature_logo', true),
  ]);
  const sigText = signatureValues?.signature ?? signature;
  const sigLogo = signatureValues ? signatureValues.logo : logo;
  const preview = await signatureFor(me, { text: sigText, logo: sigLogo });

  let editor = null;
  if (tpl) {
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
    const field = (key) => {
      const b = blocks.get(key);
      return b ? { key, label: b.label, help: b.help, maxLength: b.maxLength, required: b.required, anchor: b.anchor, value: values[key] ?? liveText(b), seen: new Date(b.updatedAt).toISOString(), multiline: !/\.subject$/.test(key) && (key.endsWith('.body') || key === 'emails.common.footer' || (b.maxLength ?? 0) > 300) } : null;
    };
    const extras = keys.filter(isExtraKey).map(field).filter(Boolean);
    editor = {
      tpl,
      tokens: Object.entries(tpl.tokens).map(([name, t]) => ({ name, label: t.label })),
      tokenJson: tpl.tokens,
      fields: keys.filter((k) => !isExtraKey(k)).map(field).filter(Boolean),
      extras: extras.length ? { ...(EXTRA_SECTIONS[tpl.key] ?? EXTRA_DEFAULT), fields: extras } : null,
      warnings: warnings ?? tokenWarnings(tpl, words),
      held,
      preview: emailPreview,
      signedBySender: SIGNED_BY_SENDER.includes(tpl.key),
      versions: keys
        .filter((k) => blocks.has(k))
        .map((k) => ({
          key: k,
          label: blocks.get(k).label,
          rows: (versions.get(k) ?? []).map((v) => ({ id: v.id, versionNo: v.version_no, text: v.text_value, by: v.by_name ?? 'Set up with the website', at: v.created_at, inUse: v.id === blocks.get(k).live?.versionId })),
        }))
        .filter((v) => v.rows.length > 1),
    };
  }
  res.status(status);
  return res.renderPage(
    'admin/inquiries/emails',
    {
      title: tpl ? `${tpl.label} · Automatic emails` : 'Automatic emails',
      ...(await screenLocals(req, 'emails')),
      rows,
      sender: fromLine(),
      settings: { autoReply: settingsValues ? settingsValues.autoReply : autoReply, replyWithin: settingsValues?.replyWithin ?? replyWithin },
      signature: { text: sigText, logo: sigLogo, preview, me },
      editor,
      values,
      errors,
    },
    { layout: 'admin' },
  );
}

router.get('/inquiries/emails', canView, async (req, res) => renderEmails(req, res));

// ---------------------------------------------------------------------------------
// Reply settings and the signature (admins)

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

router.post('/inquiries/emails/settings', canManage, async (req, res) => {
  const autoReply = lastOf(req.body?.autoReply) === 'on' || lastOf(req.body?.autoReply) === '1';
  const raw = String(lastOf(req.body?.replyWithin) ?? '').trim();
  const replyWithin = Number(raw);
  if (!/^\d{1,2}$/.test(raw) || replyWithin < 1 || replyWithin > 30) {
    return renderEmails(req, res, { errors: { replyWithin: 'Enter a number of working days from 1 to 30.' }, settingsValues: { autoReply, replyWithin: raw }, status: 422 });
  }
  try {
    await setSettings({ auto_reply_enabled: autoReply, inquiry_response_business_days: replyWithin }, req.user, { req });
  } catch (err) {
    const errors = settingsErrors(err, { auto_reply_enabled: 'autoReply', inquiry_response_business_days: 'replyWithin' });
    if (!errors) throw err;
    return renderEmails(req, res, { errors, settingsValues: { autoReply, replyWithin: raw }, status: 422 });
  }
  flash(req, 'success', 'Reply settings saved.');
  return res.redirect(303, '/admin/inquiries/emails#reply-settings');
});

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
// One email's wording

function templateFrom(req) {
  const key = String(req.params.template ?? '');
  const tpl = /^[a-z_]{1,40}$/.test(key) ? emailTemplateFor(key) : null;
  if (!tpl) throw new HttpError(404, 'not_found', 'That email was not found.');
  return tpl;
}

router.get('/inquiries/emails/:template', canView, async (req, res) => renderEmails(req, res, { tpl: templateFrom(req) }));

router.post('/inquiries/emails/:template', canPublish, async (req, res) => {
  const tpl = templateFrom(req);
  const keys = emailKeys(tpl);
  const values = {};
  const seen = {};
  for (const key of keys) {
    const v = lastOf(req.body?.[key]);
    if (v !== undefined) values[key] = String(v);
    const s = lastOf(req.body?.[`seen.${key}`]);
    if (s) seen[key] = String(s);
  }
  if (lastOf(req.body?.action) === 'preview') return renderEmails(req, res, { tpl, values });
  try {
    const out = await saveWording(tpl, values, { req, seen, acceptTokens: lastOf(req.body?.accept_tokens) === '1' });
    flash(req, 'success', out.published ? 'Saved. The next emails use these words.' : 'Nothing had changed.');
    return res.redirect(303, `/admin/inquiries/emails/${tpl.key}#email-editor`);
  } catch (err) {
    if (err instanceof HttpError && err.code === 'token_problems') return renderEmails(req, res, { tpl, values, warnings: err.details.warnings, held: true, status: 422 });
    if (err instanceof HttpError && [409, 422].includes(err.status)) return renderEmails(req, res, { tpl, values, errors: err.details?.fields ?? { _form: err.message }, status: err.status });
    throw err;
  }
});

router.post('/inquiries/emails/:template/restore', canPublish, async (req, res) => {
  const tpl = templateFrom(req);
  const out = await restoreWording(tpl, lastOf(req.body?.versionId), { req });
  flash(req, 'success', `Version ${out.versionNo} is back and in use.`);
  return res.redirect(303, `/admin/inquiries/emails/${tpl.key}#email-editor`);
});

export default router;
