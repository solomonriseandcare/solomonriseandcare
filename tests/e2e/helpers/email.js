// Emails the run's server sent, for specs that follow a link the way a person would
// from their inbox (an applicant's private page, §9.10; an invite, §9.11).
//
//   const mail = await loggedEmail({ templateKey: 'applicant_confirmation', relatedType: 'application', relatedId: id });
//   mail.row      the email_log row: to_email, subject, status, related_type, related_id
//   mail.text     the plain-text message as rendered
//   await page.goto(portalPathIn(mail.text));
//
// Two records, read together. email_log is the system's own record that the email went
// out (§5.2: who, which template, what about), and deliberately holds no message text,
// since links in it are single-use secrets. The text exists only in the server's log:
// the run's server sends nothing (EMAIL_MODE=log, helpers/server.js) and, outside
// production, services/email.js logs each message in full just before writing its
// email_log row. So the row is found first, then the log line with the same recipient,
// template and subject; the newest one, because a link a later email replaced no
// longer works.

import { existsSync, readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { query } from './db.js';
import { serverLog } from './server.js';
import { readTarget } from './target.js';

// The log line is written before the row, but both follow the request that caused
// them; a few seconds covers emails sent after the response (portal "new link").
const WAIT_MS = 15_000;

// The private page's token: 43 base64url characters, which is 32 random bytes.
const PORTAL_PATH = /\/get-involved\/universities\/my\/[A-Za-z0-9_-]{43}/;

/** Every email the server logged in EMAIL_MODE=log, oldest first. */
function emailsInLog() {
  const file = serverLog(readTarget());
  if (!existsSync(file)) return [];
  const out = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"email"')) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.email?.templateKey && typeof entry.email.text === 'string') out.push(entry.email);
    } catch {
      // Not a JSON line (a stack trace printed by a crash): not an email.
    }
  }
  return out;
}

/**
 * The newest email_log row for a template (and what it was about), with its text.
 * Waits for both to appear; fails with what was found instead.
 * @param {{templateKey: string, relatedType?: string, relatedId?: number|string, to?: string}} where
 * @returns {Promise<{row: {id: number, to_email: string, subject: string, status: string, related_type: string|null, related_id: string|null}, text: string}>}
 */
export async function loggedEmail({ templateKey, relatedType, relatedId, to }) {
  const what = `the "${templateKey}" email${relatedType ? ` about ${relatedType} ${relatedId}` : ''}`;
  let row = null;
  await expect
    .poll(
      async () => {
        [row] = await query(
          `select id, to_email::text as to_email, subject, status, related_type, related_id
             from email_log
            where template_key = $1
              and ($2::text is null or related_type = $2)
              and ($3::text is null or related_id = $3)
              and ($4::text is null or to_email = $4::citext)
            order by id desc
            limit 1`,
          [templateKey, relatedType ?? null, relatedId == null ? null : String(relatedId), to ?? null],
        );
        return Boolean(row);
      },
      { message: `email_log has a row for ${what}`, timeout: WAIT_MS },
    )
    .toBe(true);

  let text = null;
  await expect
    .poll(
      () => {
        const sent = emailsInLog().filter((e) => e.templateKey === templateKey && String(e.to).toLowerCase() === row.to_email.toLowerCase() && e.subject === row.subject);
        text = sent.at(-1)?.text ?? null;
        return text !== null;
      },
      { message: `the server log holds the text of ${what} (subject "${row.subject}")`, timeout: WAIT_MS },
    )
    .toBe(true);
  return { row, text };
}

/**
 * The address of the applicant's private page in an email's text (§9.10), as a path,
 * so the browser opens it on the run's own server whatever host the email names.
 * @param {string} text
 */
export function portalPathIn(text) {
  const found = PORTAL_PATH.exec(text);
  if (!found) throw new Error(`No link to an application page in this email:\n${text}`);
  return found[0];
}
