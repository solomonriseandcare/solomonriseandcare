// Sending email (§13). Every message the system sends goes through sendEmail(), which
//   1. reads the template's published subject and message from the CMS (§8.6), so the
//      owner can reword any email without a developer,
//   2. fills its {tokens} and builds a plain-text and a simple HTML copy,
//   3. delivers it according to EMAIL_MODE: `log` (local default) writes it to the log,
//      `ses` sends it through Amazon SES v2,
//   4. records the attempt in email_log (who, which template, sent or failed), the
//      record staff check when someone says an email never arrived; a weekly job
//      prunes it after 180 days (§12).
//
// Email is a side effect of a request (an invite, an inquiry), never its purpose, so
// delivery problems are recorded and returned, never thrown: a slow or failing SES must
// not turn "invite saved" into an error page. Only programming mistakes (an unknown
// template, a malformed call) throw, so tests catch them.

import path from 'node:path';
import ejs from 'ejs';
import { z } from 'zod';
import config, { ROOT_DIR } from '../config.js';
import db from '../db.js';
import logger from '../logger.js';
import { REGISTRY_BY_KEY } from '../content/registry.js';
import { loadContent } from './cms.js';
import { templates, TEMPLATES_BY_KEY } from '../content/pages/emails.js';

export { templates as EMAIL_TEMPLATES };

const LAYOUT = path.join(ROOT_DIR, 'src', 'views', 'email', 'layout.ejs');
const FOOTER_KEY = 'emails.common.footer';

// The AWS SDK's own timeouts are long. A person pressing "Send invite" should wait
// at most 10 s for SES before the page tells them the email could not be sent.
const SES_TIMEOUT_MS = 10_000;

const sendSchema = z
  .object({
    to: z.email().max(254),
    templateKey: z.string().refine((k) => TEMPLATES_BY_KEY.has(k), 'unknown email template'),
    data: z.record(z.string(), z.union([z.string(), z.number(), z.null(), z.undefined()])).default({}),
    // What the email was about, for email_log (e.g. { type: 'invite', id: 12 }).
    related: z
      .object({ type: z.string().min(1).max(40), id: z.union([z.string().max(100), z.number().int()]) })
      .optional(),
  })
  .strict();

// ---------------------------------------------------------------------------------
// Template text

/**
 * The published subject, message and footer for a template, from the CMS's content
 * snapshot (services/cms.js: the live version of each block, cached 30 s and cleared
 * when something is published). Live words only, never someone's unpublished draft:
 * emails also go out from jobs, where there is no editor or preview mode. A key the
 * CMS has not synced yet, or a snapshot that cannot be read, falls back to the
 * registry default, which is a complete, sendable email; better the default words
 * than a lost invite.
 * @param {string} templateKey
 * @returns {Promise<{subject: string, body: string, footer: string}>}
 */
export async function getTemplateText(templateKey) {
  const keys = [`emails.${templateKey}.subject`, `emails.${templateKey}.body`, FOOTER_KEY];
  let blocks = new Map();
  try {
    ({ blocks } = await loadContent());
  } catch (err) {
    logger.warn({ err, templateKey }, 'email: could not read published template text; using defaults');
  }
  const pick = (key) => {
    const entry = blocks.get(key);
    const text = entry?.type === 'text' ? entry.live?.text : null;
    return text && text.trim() ? text : REGISTRY_BY_KEY.get(key).default;
  };
  return { subject: pick(keys[0]), body: pick(keys[1]), footer: pick(keys[2]) };
}

// ---------------------------------------------------------------------------------
// Rendering

const TOKEN = /\{([a-z_]+)\}/g;
// A web address in text the template author typed. Trailing punctuation is left out
// so "…at https://x.org." does not link the full stop.
const URL_IN_TEXT = /https?:\/\/[^\s<>"]*[^\s<>".,;:!?)'\]]/g;

/** One-line value: collapses line breaks so a name cannot add lines to a message. */
const oneLine = (v) => String(v ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();

/** Value for a token, per its declaration (multiline tokens keep their line breaks). */
function tokenValue(tpl, name, data) {
  const decl = tpl.tokens[name];
  const raw = data[name];
  if (raw === undefined || raw === null) return '';
  return decl.multiline ? String(raw).replace(/\r\n?/g, '\n').trim() : oneLine(raw);
}

/**
 * Split a template string into literal text and declared tokens. Braces that are not
 * a declared token (an editor typing "{example}") stay as literal text.
 */
function parts(tpl, text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (!Object.hasOwn(tpl.tokens, m[1])) continue;
    if (m.index > last) out.push({ literal: text.slice(last, m.index) });
    out.push({ token: m[1] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ literal: text.slice(last) });
  return out;
}

/** Text with line breaks as nodes. */
function textNodes(text) {
  const nodes = [];
  text.split('\n').forEach((line, i) => {
    if (i > 0) nodes.push({ t: 'br' });
    if (line) nodes.push({ t: 'text', v: line });
  });
  return nodes;
}

/** Literal template text: addresses the author typed become links. */
function literalNodes(text) {
  const nodes = [];
  let last = 0;
  for (const m of text.matchAll(URL_IN_TEXT)) {
    if (m.index > last) nodes.push(...textNodes(text.slice(last, m.index)));
    nodes.push({ t: 'a', href: m[0], v: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) nodes.push(...textNodes(text.slice(last)));
  return nodes;
}

/**
 * Fill the template's tokens and build the plain-text and HTML copies.
 * Exported for tests and for the preview on the Emails screen (§8.6).
 * @param {string} templateKey
 * @param {Record<string, string|number|null|undefined>} [data] token values
 * @param {{subject?: string, body?: string, footer?: string}} [text] words to use
 *   instead of the published ones (the Emails screen previews a draft this way)
 * @returns {Promise<{subject: string, text: string, html: string}>}
 */
export async function renderEmail(templateKey, data = {}, text) {
  const tpl = TEMPLATES_BY_KEY.get(templateKey);
  if (!tpl) throw new Error(`Unknown email template "${templateKey}" (see src/content/pages/emails.js)`);
  const words = { ...(await getTemplateText(templateKey)), ...(text ?? {}) };

  const missing = Object.keys(tpl.tokens).filter(
    (name) => (words.subject + words.body).includes(`{${name}}`) && (data[name] === undefined || data[name] === null),
  );
  if (missing.length) logger.warn({ templateKey, missing }, 'email: tokens without a value are left blank');

  const fillPlain = (s) => parts(tpl, s).map((p) => (p.literal !== undefined ? p.literal : tokenValue(tpl, p.token, data))).join('');

  // A subject is one header line: no line breaks, whatever the editor or a value holds.
  const subject = oneLine(fillPlain(words.subject)).slice(0, 200);
  const body = fillPlain(words.body.replace(/\r\n?/g, '\n')).trim();
  const footer = oneLine(words.footer);
  const plain = `${body}\n\n--\n${footer}\n`;

  // HTML: blank lines in the template separate paragraphs; inside a paragraph a line
  // break is <br>. Only the template's own text and `url` tokens can become links.
  const paragraphs = words.body
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n[ \t]*\n+/)
    .map((para) =>
      parts(tpl, para).flatMap((p) => {
        if (p.literal !== undefined) return literalNodes(p.literal);
        const v = tokenValue(tpl, p.token, data);
        if (tpl.tokens[p.token].url && /^https?:\/\//.test(v)) return [{ t: 'a', href: v, v }];
        return textNodes(v);
      }),
    )
    .filter((nodes) => nodes.length);

  const html = await ejs.renderFile(LAYOUT, { subject, paragraphs, footer, lang: 'en' });
  return { subject, text: plain, html };
}

// ---------------------------------------------------------------------------------
// Delivery

let sesClient = null;
let testOverride = null;

/**
 * Test seam: deliver with a stand-in SES client and/or a different mode, so the SES
 * path is exercised without AWS. Only allowed under NODE_ENV=test. Pass nothing to
 * restore the configured behaviour.
 * @param {{mode?: 'log'|'ses', sesClient?: {send: Function}}} [override]
 */
export function setEmailTransportForTests(override) {
  if (!config.isTest) throw new Error('setEmailTransportForTests is only available in tests');
  testOverride = override ?? null;
}

async function getSes() {
  const mod = await sesModule();
  if (testOverride?.sesClient) return { client: testOverride.sesClient, SendEmailCommand: mod.SendEmailCommand };
  // Credentials come from the default provider chain: the Beanstalk instance profile
  // in production (§17), never keys in the environment or code.
  sesClient ??= new mod.SESv2Client({ region: config.aws.region, maxAttempts: 2 });
  return { client: sesClient, SendEmailCommand: mod.SendEmailCommand };
}

// Loaded on first use so local development and tests (EMAIL_MODE=log) never pay for
// the AWS SDK at boot.
let sesModulePromise = null;
const sesModule = () => (sesModulePromise ??= import('@aws-sdk/client-sesv2'));

// Reserved example domains (RFC 2606/6761) can never receive mail. Demo data uses
// them, and sending there through SES would only produce bounces, which count against
// the account's sending reputation; such emails are logged instead.
const RESERVED = /@(?:[^@]+\.)?(?:example\.(?:com|org|net)|[^@]*\.(?:example|test|invalid|localhost))$/i;

/**
 * Send one email built from a template.
 *
 * Never throws for delivery problems: the result says what happened and email_log
 * keeps the record. Call it after the transaction that created what the email is
 * about has committed, so nobody is emailed a link to something that was rolled back.
 *
 * @param {object} msg
 * @param {string} msg.to                 recipient address
 * @param {string} msg.templateKey        a key from src/content/pages/emails.js
 * @param {Record<string, string|number|null|undefined>} [msg.data] token values
 * @param {{type: string, id: string|number}} [msg.related] what the email is about
 * @returns {Promise<{id: number|null, status: 'logged'|'sent'|'failed', providerMessageId: string|null, error: string|null}>}
 */
export async function sendEmail(msg) {
  const { to, templateKey, data, related } = sendSchema.parse(msg);
  const mode = testOverride?.mode ?? config.email.mode;

  let rendered;
  let status;
  let providerMessageId = null;
  let error = null;
  try {
    rendered = await renderEmail(templateKey, data);
  } catch (err) {
    logger.error({ err, templateKey }, 'email: could not render');
    rendered = { subject: `(${templateKey})`, text: '', html: '' };
    status = 'failed';
    error = 'The email could not be prepared.';
  }

  if (!status && (mode === 'log' || RESERVED.test(to))) {
    status = 'logged';
    if (mode === 'ses') error = 'Not sent: example address that cannot receive email.';
    // Log mode exists so developers can read what would have been sent (and follow an
    // invite link) without SES. Message text can hold single-use links, so production
    // logs carry only who/what, never the body (CONVENTIONS: no tokens in logs).
    logger.info(
      {
        email: {
          to,
          templateKey,
          subject: rendered.subject,
          ...(config.isProd ? {} : { text: rendered.text }),
        },
      },
      mode === 'log' ? 'email (EMAIL_MODE=log, not sent)' : 'email to an example address (not sent)',
    );
  } else if (!status) {
    // External API call: Amazon SES v2 SendEmail (§13, §14). This is the one place the
    // app hands mail to the outside world; SES signs it with the domain's DKIM keys so
    // it is delivered as solomonriseandcare.org. A failure (sandbox recipient not
    // verified, throttling, network) is recorded below and the caller carries on.
    try {
      const { client, SendEmailCommand } = await getSes();
      const out = await client.send(
        new SendEmailCommand({
          FromEmailAddress: config.email.from,
          Destination: { ToAddresses: [to] },
          Content: {
            Simple: {
              Subject: { Data: rendered.subject, Charset: 'UTF-8' },
              Body: {
                Text: { Data: rendered.text, Charset: 'UTF-8' },
                Html: { Data: rendered.html, Charset: 'UTF-8' },
              },
            },
          },
        }),
        { abortSignal: AbortSignal.timeout(SES_TIMEOUT_MS) },
      );
      status = 'sent';
      providerMessageId = out?.MessageId ?? null;
    } catch (err) {
      status = 'failed';
      error = `${err?.name ?? 'Error'}: ${err?.message ?? 'unknown error'}`.slice(0, 500);
      // The address stays out of the log; email_log has it under this attempt's row.
      logger.error({ err, templateKey }, 'email: SES send failed');
    }
  }

  let id = null;
  try {
    const [row] = await db('email_log')
      .insert({
        to_email: to,
        template_key: templateKey,
        subject: rendered.subject,
        status,
        provider_message_id: providerMessageId,
        error,
        related_type: related?.type ?? null,
        related_id: related ? String(related.id) : null,
      })
      .returning('id');
    id = row.id;
  } catch (err) {
    logger.error({ err, templateKey, status }, 'email: could not write email_log');
  }

  return { id, status, providerMessageId, error };
}

// §12: email_log keeps 180 days. It holds recipients' addresses (visitors and
// applicants, not just staff), so it is kept only as long as staff need it to answer
// "did that email go out?"; the CRM and the audit log keep the lasting history.
export const EMAIL_LOG_KEEP_DAYS = 180;

/**
 * The weekly prune (src/jobs/email.js). A plain delete by age, so running it twice
 * removes nothing more; ix_email_log_created_at keeps it an index range scan.
 * @returns {Promise<{deleted: number}>}
 */
export async function pruneEmailLog() {
  const deleted = await db('email_log')
    .where('created_at', '<', db.raw('now() - make_interval(days => ?)', [EMAIL_LOG_KEEP_DAYS]))
    .delete();
  return { deleted };
}

export default sendEmail;
