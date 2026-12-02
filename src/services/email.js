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
// Every email ends with the team signature (Inquiries → Automatic emails, brief 2.5):
// the settings text with {name} filled with the signed-in person who sends a reply
// (`signer`), or "The SRCA team" on automatic emails, and SRCA's logo when the signature
// shows it (an inline attachment, so nothing loads from anywhere). Emails are sent from
// MAIL_FROM (contact@solomonriseandcare.org) with MAIL_REPLY_TO as Reply-To.
//
// The digest of overdue work (§12) is assembled here too, at the bottom of this file,
// because it is nothing but an email built from data other areas own.
//
// Email is a side effect of a request (an invite, an inquiry), never its purpose, so
// delivery problems are recorded and returned, never thrown: a slow or failing SES must
// not turn "invite saved" into an error page. Only programming mistakes (an unknown
// template, a malformed call) throw, so tests catch them.

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import ejs from 'ejs';
import { z } from 'zod';
import config, { ROOT_DIR } from '../config.js';
import db from '../db.js';
import logger from '../logger.js';
import { REGISTRY_BY_KEY } from '../content/registry.js';
import { loadContent } from './cms.js';
import { getSetting } from './settings.js';
import { responseOverdueCutoff } from './holidays.js';
import { emailCapReached } from './emailCaps.js';
import { templates, TEMPLATES_BY_KEY, DIGEST_LINES, DIGEST_MAX_LINES } from '../content/pages/emails.js';

export { templates as EMAIL_TEMPLATES };

const LAYOUT = path.join(ROOT_DIR, 'src', 'views', 'email', 'layout.ejs');
const FOOTER_KEY = 'emails.common.footer';

// The AWS SDK's own timeouts are long. A person pressing "Send invite" should wait
// at most 10 s for SES before the page tells them the email could not be sent.
const SES_TIMEOUT_MS = 10_000;

/** {name} in the signature of an automatic email (no one signed in sends it). */
export const AUTOMATIC_SIGNER = 'The SRCA team';
/** The Content-ID of the logo attached inline (<img src="cid:srca-logo">). */
export const LOGO_CONTENT_ID = 'srca-logo';
/** The signature until an admin saves one (settings email_signature). */
export const DEFAULT_SIGNATURE = '{name}\nSolomon Rise & Care Association\nRising together, caring forever.\n+677 756 6868 · contact@solomonriseandcare.org\nsolomonriseandcare.org';
const LOGO_FILE = path.join(ROOT_DIR, 'public', 'brand', 'v1', 'logo-icon-192.png');
let logoBytes = null;
const readLogo = async () => (logoBytes ??= await readFile(LOGO_FILE));

const sendSchema = z
  .object({
    to: z.email().max(254),
    templateKey: z.string().refine((k) => TEMPLATES_BY_KEY.has(k), 'unknown email template'),
    data: z.record(z.string(), z.union([z.string(), z.number(), z.null(), z.undefined()])).default({}),
    // What the email was about, for email_log (e.g. { type: 'invite', id: 12 }).
    related: z
      .object({ type: z.string().min(1).max(40), id: z.union([z.string().max(100), z.number().int()]) })
      .optional(),
    // Who signs a reply ({name} in the signature): the signed-in person's display name.
    // Absent on automatic emails, which are signed "The SRCA team".
    signer: z.string().trim().max(120).nullable().optional(),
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
  const words = await liveTexts(keys, templateKey);
  return { subject: words.get(keys[0]), body: words.get(keys[1]), footer: words.get(keys[2]) };
}

/**
 * Live text of CMS text keys, each falling back to its registry default (see
 * getTemplateText for why).
 * @param {string[]} keys
 * @param {string} templateKey for the warning only
 * @returns {Promise<Map<string, string>>}
 */
async function liveTexts(keys, templateKey) {
  let blocks = new Map();
  try {
    ({ blocks } = await loadContent());
  } catch (err) {
    logger.warn({ err, templateKey }, 'email: could not read published template text; using defaults');
  }
  return new Map(
    keys.map((key) => {
      const entry = blocks.get(key);
      const text = entry?.type === 'text' ? entry.live?.text : null;
      return [key, text && text.trim() ? text : REGISTRY_BY_KEY.get(key).default];
    }),
  );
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

// ---------------------------------------------------------------------------------
// The signature (brief 2.5)

/** A setting, or its fallback when this build's settings do not know the key yet. */
async function settingOr(key, fallback) {
  try {
    const v = await getSetting(key);
    return v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}

const EMAIL_IN_TEXT = /[^\s@<>"'(),;:[\]]+@[^\s@<>"'(),;:[\]]+\.[a-z]{2,}/gi;

/** Literal signature text: web addresses and email addresses the admin typed become links. */
function signatureLiteralNodes(text) {
  const hits = [];
  for (const m of text.matchAll(URL_IN_TEXT)) hits.push({ index: m.index, end: m.index + m[0].length, node: { t: 'a', href: m[0], v: m[0] } });
  for (const m of text.matchAll(EMAIL_IN_TEXT)) {
    const end = m.index + m[0].length;
    if (!hits.some((h) => m.index < h.end && end > h.index)) hits.push({ index: m.index, end, node: { t: 'a', href: `mailto:${m[0]}`, v: m[0] } });
  }
  hits.sort((a, b) => a.index - b.index);
  const nodes = [];
  let last = 0;
  for (const h of hits) {
    if (h.index > last) nodes.push({ t: 'text', v: text.slice(last, h.index) });
    nodes.push(h.node);
    last = h.end;
  }
  if (last < text.length) nodes.push({ t: 'text', v: text.slice(last) });
  return nodes;
}

/**
 * The signature of one email: the settings text (or an unsaved `text`, for the preview)
 * with {name} filled by `signer` (a reply) or "The SRCA team" (automatic emails).
 * @param {string|null} signer
 * @param {{text?: string, logo?: boolean}} [opts]
 * @returns {Promise<{lines: string[], html: Array<Array<{t, v, href?}>>, logo: boolean}>}
 *   lines: the plain-text lines; html: the same lines as nodes (the signer's name is
 *   always plain text, never a link)
 */
export async function signatureFor(signer, { text, logo } = {}) {
  const raw = text ?? (await settingOr('email_signature', DEFAULT_SIGNATURE));
  const showLogo = logo ?? Boolean(await settingOr('email_signature_logo', true));
  const who = oneLine(signer) || AUTOMATIC_SIGNER;
  const templateLines = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd());
  while (templateLines.length && !templateLines.at(-1)) templateLines.pop();
  while (templateLines.length && !templateLines[0]) templateLines.shift();
  if (!templateLines.length) return { lines: [], html: [], logo: false };
  const lines = templateLines.map((l) => l.replaceAll('{name}', who));
  const html = templateLines.map((l) =>
    l.split('{name}').flatMap((part, i) => [...(i > 0 ? [{ t: 'text', v: who }] : []), ...signatureLiteralNodes(part)]),
  );
  return { lines, html, logo: showLogo };
}

/**
 * Fill the template's tokens and build the plain-text and HTML copies.
 * Exported for tests and for the preview on the Emails screen (§8.6).
 * @param {string} templateKey
 * @param {Record<string, string|number|null|undefined>} [data] token values
 * @param {{subject?: string, body?: string, footer?: string}} [text] words to use
 *   instead of the published ones (the Emails screen previews a draft this way)
 * @param {{signer?: string|null, signature?: {text?: string, logo?: boolean}}} [opts]
 *   signer: who signs a reply ({name} in the signature); signature: unsaved signature
 *   settings, for the preview
 * @returns {Promise<{subject: string, text: string, html: string, logo: boolean, signatureLines: string[]}>}
 */
export async function renderEmail(templateKey, data = {}, text, { signer = null, signature } = {}) {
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
  const sig = await signatureFor(signer, signature ?? {});
  const plain = `${body}\n\n${sig.lines.length ? `${sig.lines.join('\n')}\n\n` : ''}--\n${footer}\n`;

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

  const signatureBlock = sig.lines.length ? { lines: sig.html, logo: sig.logo, contentId: LOGO_CONTENT_ID } : null;
  const html = await ejs.renderFile(LAYOUT, { subject, paragraphs, signature: signatureBlock, footer, lang: 'en' });
  return { subject, text: plain, html, logo: Boolean(signatureBlock?.logo), signatureLines: sig.lines };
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

/** MAIL_FROM, with MAIL_FROM_NAME as the display name when MAIL_FROM is a bare address. */
export function fromAddress() {
  const from = config.email.from;
  const name = config.email.fromName ?? null;
  return name && !/[<>]/.test(from) ? `"${name}" <${from}>` : from;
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

// Anything shaped like an address, wherever it sits in an error's text.
const ADDRESS_IN_TEXT = /[^\s@<>"'(),;:[\]]+@[^\s@<>"'(),;:[\]]+/g;

/**
 * An error as the application log may show it. Delivery errors quote the recipient
 * back: SES in the sandbox (§13) rejects every unverified address with "…failed the
 * check in region …: visitor@…", and a Postgres row error's detail lists the whole
 * email_log row. Visitors' and applicants' addresses must not reach CloudWatch
 * (CONVENTIONS: never log personal data), so the log gets the kind of error and its
 * message with addresses masked, never the raw object (whose other properties, such
 * as `detail` or the SDK's response, are not ours to vet). email_log.error keeps the
 * full text, next to the address it already holds and only for its 180 days.
 * @param {unknown} err
 */
export function loggableError(err) {
  return {
    name: err?.name ?? 'Error',
    code: err?.code ?? err?.Code,
    httpStatus: err?.$metadata?.httpStatusCode,
    message: String(err?.message ?? '').replace(ADDRESS_IN_TEXT, '[address]').slice(0, 300),
  };
}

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
 * @param {string|null} [msg.signer]      who signs a reply ({name} in the signature)
 * @returns {Promise<{id: number|null, status: 'logged'|'sent'|'failed'|'capped', providerMessageId: string|null, error: string|null}>}
 *   'capped': not sent and not logged, because a public form's email went over its cap
 *   (services/emailCaps.js)
 */
export async function sendEmail(msg) {
  const { to, templateKey, data, related, signer } = sendSchema.parse(msg);
  const mode = testOverride?.mode ?? config.email.mode;

  // Emails a public form can trigger are capped per address and overall (harden notes
  // SB-6, F5). The log line names the template and what it was about, never the address.
  const cap = await emailCapReached(templateKey, to);
  if (cap) {
    logger.warn({ templateKey, cap, related }, 'email: not sent, over its sending cap');
    return { id: null, status: 'capped', providerMessageId: null, error: null };
  }

  let rendered;
  let status;
  let providerMessageId = null;
  let error = null;
  let sesError = null;
  try {
    rendered = await renderEmail(templateKey, data, undefined, { signer: signer ?? null });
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
          logo: Boolean(rendered.logo),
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
      const command = async (r, withLogo) =>
        new SendEmailCommand({
          FromEmailAddress: fromAddress(),
          ...(config.email.replyTo ? { ReplyToAddresses: [config.email.replyTo] } : {}),
          Destination: { ToAddresses: [to] },
          Content: {
            Simple: {
              Subject: { Data: r.subject, Charset: 'UTF-8' },
              Body: {
                Text: { Data: r.text, Charset: 'UTF-8' },
                Html: { Data: r.html, Charset: 'UTF-8' },
              },
              ...(withLogo
                ? {
                    Attachments: [
                      {
                        RawContent: await readLogo(),
                        FileName: 'srca-logo.png',
                        ContentType: 'image/png',
                        ContentDisposition: 'INLINE',
                        ContentId: LOGO_CONTENT_ID,
                        ContentTransferEncoding: 'BASE64',
                      },
                    ],
                  }
                : {}),
            },
          },
        });
      let out;
      try {
        out = await client.send(await command(rendered, rendered.logo), { abortSignal: AbortSignal.timeout(SES_TIMEOUT_MS) });
      } catch (err) {
        const code = err?.$metadata?.httpStatusCode;
        // SES refused an email with the inline logo (an account that rejects attachments):
        // send it once more without, so the email still arrives.
        if (!rendered.logo || !(code >= 400 && code < 500)) throw err;
        const plain = await renderEmail(templateKey, data, undefined, { signer: signer ?? null, signature: { logo: false } });
        out = await client.send(await command(plain, false), { abortSignal: AbortSignal.timeout(SES_TIMEOUT_MS) });
        error = 'Sent without the logo: Amazon SES refused the attachment.';
      }
      status = 'sent';
      providerMessageId = out?.MessageId ?? null;
    } catch (err) {
      status = 'failed';
      error = `${err?.name ?? 'Error'}: ${err?.message ?? 'unknown error'}`.slice(0, 500);
      sesError = err;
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
    logger.error({ error: loggableError(err), templateKey, status }, 'email: could not write email_log');
  }
  // Logged after the email_log write so the line carries the row's id: whoever reads
  // the log finds the recipient there, and the address never enters the log itself.
  if (sesError) logger.error({ error: loggableError(sesError), templateKey, emailLogId: id }, 'email: SES send failed');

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

// ---------------------------------------------------------------------------------
// The weekly digest (§9.4, §12: Mondays 08:00 staff time, job digest.send)
//
// One email per person, listing what waits on them:
//   - inquiries with no staff response after the Settings response limit (5 business
//     days by default), to the person who would be notified about that inquiry today:
//     its record's owner, else its type's default owner, else the Settings notification
//     address, else every active admin (crm.notificationRecipients, the one routing rule);
//   - overdue check-ins, counted per project. Projects have no owner, so these go to
//     the people who hear about unowned inquiries: the notification address, or the
//     admins.
// Minimal data (§15): an inquiry appears as its number, kind and dates, never the
// sender's name, address, organization or message; staff open the staff site for those.
// A person with nothing waiting gets no email.

const DIGEST_TEMPLATE = 'overdue_digest';

const DIGEST_DAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const DIGEST_DAY_YEAR = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** "Mon, Dec 7" (or "Mon, Dec 7, 2025" outside the current year) for a 'YYYY-MM-DD' day. */
function digestDay(iso, today) {
  const d = new Date(`${iso}T00:00:00Z`);
  return (iso.slice(0, 4) === today.slice(0, 4) ? DIGEST_DAY : DIGEST_DAY_YEAR).format(d);
}

/**
 * One line of digest wording with its {tokens} filled. Each line of the list stays one
 * line whatever the owner typed or a project is called, so the list keeps its shape.
 * Braces that are not a value here stay visible, as everywhere in the CMS: a typo
 * shows up in the email instead of silently dropping words.
 */
function fillLine(text, vars) {
  return oneLine(text.replace(TOKEN, (m, name) => (Object.hasOwn(vars, name) ? oneLine(vars[name]) : m)));
}

function capped(lines, words) {
  if (lines.length <= DIGEST_MAX_LINES) return lines;
  return [...lines.slice(0, DIGEST_MAX_LINES), fillLine(words.get(DIGEST_LINES.moreLine), { count: lines.length - DIGEST_MAX_LINES })];
}

/**
 * The {summary} token: one block per kind of item, plain lines that read the same in
 * text and HTML. `words` holds the live DIGEST_LINES phrases (src/content/pages/emails.js).
 */
function digestSummary({ inquiries, projects, days, calendar, today, words }) {
  const say = (name, vars) => fillLine(words.get(DIGEST_LINES[name]), vars);
  const blocks = [];
  if (inquiries.length) {
    const lines = inquiries.map((i) =>
      say('inquiryLine', {
        inquiry_number: i.id,
        inquiry_kind: i.is_example ? say('exampleInquiryKind', { inquiry_kind: i.type_label }) : i.type_label,
        received_on: digestDay(calendar.dayOf(i.submitted_at), today),
        reply_due: digestDay(calendar.responseDueDate(i.submitted_at, days), today),
      }),
    );
    const heading = days === 1 ? say('inquiriesHeadingOne', { count: inquiries.length }) : say('inquiriesHeading', { days, count: inquiries.length });
    blocks.push([heading, ...capped(lines, words)].join('\n'));
  }
  if (projects.length) {
    const total = projects.reduce((n, p) => n + p.overdue, 0);
    const lines = projects.map((p) => {
      const project = p.project_is_example ? say('exampleProject', { project: p.project_name }) : p.project_name;
      const date = digestDay(p.oldest_due, today);
      return p.overdue === 1 ? say('checkinLineOne', { project, date }) : say('checkinLine', { project, count: p.overdue, date });
    });
    const heading = projects.length === 1 ? say('checkinsHeadingOne', { count: total }) : say('checkinsHeading', { count: total, projects: projects.length });
    blocks.push([heading, ...capped(lines, words)].join('\n'));
  }
  return blocks.join('\n\n');
}

/**
 * What today's digest would say, per recipient, without sending anything (the job,
 * tests, and any future "preview" button share it).
 * @param {{now?: Date}} [opts] the clock for the inquiry rule; check-ins use the
 *   database's staff day (v_checkins), the same one admin Home counts with
 * @returns {Promise<{date: string, days: number, recipients: Array<{to: string, name: string,
 *   inquiryCount: number, checkinCount: number, projectCount: number,
 *   data: {name: string, summary: string, inquiry_count: number, checkin_count: number, link: string}}>}>}
 *   `data` is the overdue_digest template's tokens.
 */
export async function buildOverdueDigest({ now = new Date() } = {}) {
  // Owners are retired (Inquiries, brief 2.5): every overdue item goes to the team inbox,
  // else every active admin. (Replaced by the Monday summary in services/notify.js.)
  const notificationRecipients = async () => {
    const inbox = await settingOr('notification_email', null);
    if (inbox) return [inbox];
    const admins = await db('users as u')
      .join('user_roles as ur', 'ur.user_id', 'u.id')
      .join('roles as r', 'r.id', 'ur.role_id')
      .where({ 'r.key': 'admin', 'u.status': 'active' })
      .distinct('u.email')
      .orderBy('u.email');
    return admins.map((a) => a.email);
  };
  const [cutoff, showExamples, words] = await Promise.all([
    responseOverdueCutoff({ now }),
    getSetting('show_example_data'),
    liveTexts(Object.values(DIGEST_LINES), DIGEST_TEMPLATE),
  ]);
  const { calendar, days, submittedBefore } = cutoff;
  const today = calendar.today(now);
  // Example rows (§2.3) are staff-visible while the setting shows them, labelled as
  // examples; once it is off at launch, they stop costing anyone attention.
  const realOnly = (column) => (q) => (showExamples ? q : q.where(column, false));

  const [inquiries, projects] = await Promise.all([
    db('inquiries as i')
      .join('crm_records as r', 'r.id', 'i.record_id')
      .join('inquiry_types as t', 't.id', 'i.inquiry_type_id')
      .whereNull('i.first_staff_response_at')
      .where('i.is_spam', false)
      .where('i.submitted_at', '<', submittedBefore)
      .modify(realOnly('i.is_example'))
      .orderBy([{ column: 'i.submitted_at' }, { column: 'i.id' }])
      .select('i.id', 'i.submitted_at', 'i.is_example', 't.label as type_label', db.raw('null::bigint as owner_id')),
    // The same rows admin Home's "Check-ins overdue" card counts.
    db('v_checkins')
      .where({ state: 'overdue', is_tracked: true, project_status: 'active' })
      .modify(realOnly('project_is_example'))
      .groupBy('project_id', 'project_name', 'project_is_example')
      .select('project_id', 'project_name', 'project_is_example', db.raw('count(*)::int as overdue'), db.raw('min(due_date)::text as oldest_due'))
      .orderByRaw('min(due_date), project_name, project_id'),
  ]);

  const buckets = new Map(); // lower-cased address → { to, inquiries, projects }
  const bucket = (to) => {
    const key = to.toLowerCase();
    if (!buckets.has(key)) buckets.set(key, { to, inquiries: [], projects: [] });
    return buckets.get(key);
  };
  const routed = new Map(); // owner id (0: none) → addresses
  const recipientsFor = async (ownerId) => {
    const key = ownerId ?? 0;
    if (!routed.has(key)) routed.set(key, await notificationRecipients(ownerId ?? null));
    return routed.get(key);
  };
  for (const row of inquiries) for (const to of await recipientsFor(row.owner_id)) bucket(to).inquiries.push(row);
  if (projects.length) for (const to of await recipientsFor(null)) bucket(to).projects.push(...projects);

  const people = buckets.size
    ? await db('users')
        .whereIn(db.raw('lower(email::text)'), [...buckets.keys()])
        .where({ status: 'active' })
        .select(db.raw('lower(email::text) as email'), 'display_name')
    : [];
  const names = new Map(people.map((p) => [p.email, p.display_name]));
  // Someone with only inquiries waiting lands on the CRM list filtered to overdue
  // inquiries (the same filter as Home's red card); anyone with check-ins too lands on
  // Home, which has a card for each.
  const crmLink = `${config.publicBaseUrl}/admin/inquiries?show=new`;
  const homeLink = `${config.publicBaseUrl}/admin`;

  return {
    date: today,
    days,
    recipients: [...buckets].map(([key, b]) => {
      // The Settings notification address can be a shared inbox with no staff account,
      // and so no name to greet.
      const name = names.get(key) || oneLine(words.get(DIGEST_LINES.sharedInboxGreeting));
      const inquiryCount = b.inquiries.length;
      const checkinCount = b.projects.reduce((n, p) => n + p.overdue, 0);
      return {
        to: b.to,
        name,
        inquiryCount,
        checkinCount,
        projectCount: b.projects.length,
        data: {
          name,
          summary: digestSummary({ inquiries: b.inquiries, projects: b.projects, days, calendar, today, words }),
          inquiry_count: inquiryCount,
          checkin_count: checkinCount,
          link: checkinCount ? homeLink : crmLink,
        },
      };
    }),
  };
}

/**
 * The 08:00 digest job. Safe to run twice in a day (a restart, a second instance after
 * the job lock is released, "run now"): a person whose digest for this staff day is
 * already in email_log as sent or logged is skipped, while one that failed is tried
 * again.
 * @param {{now?: Date}} [opts]
 * @returns {Promise<{date: string, sent: number, skipped: number, failed: number}>}
 */
export async function sendOverdueDigest({ now = new Date() } = {}) {
  const digest = await buildOverdueDigest({ now });
  const related = { type: 'digest', id: digest.date };
  const out = { date: digest.date, sent: 0, skipped: 0, failed: 0 };
  if (!digest.recipients.length) return out;
  const already = new Set(
    (
      await db('email_log')
        .where({ template_key: DIGEST_TEMPLATE, related_type: related.type, related_id: related.id })
        .whereIn('status', ['sent', 'logged'])
        .select(db.raw('lower(to_email) as to_email'))
    ).map((r) => r.to_email),
  );
  for (const r of digest.recipients) {
    if (already.has(r.to.toLowerCase())) {
      out.skipped += 1;
      continue;
    }
    // One at a time: a digest goes to a handful of staff, and SES's per-second sending
    // limit is low while the account is new.
    const res = await sendEmail({ to: r.to, templateKey: DIGEST_TEMPLATE, data: r.data, related });
    if (res.status === 'failed') out.failed += 1;
    else out.sent += 1;
  }
  return out;
}

/** The summary's building blocks, for services/notify.js (the Monday summary). */
export const digestParts = Object.freeze({ liveTexts, fillLine, digestDay, capped, oneLine, DIGEST_TEMPLATE });

export default sendEmail;
