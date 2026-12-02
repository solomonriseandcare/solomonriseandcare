// CRM → Export (§9.4 "Export CSV"): three spreadsheet files, Records, Contacts and
// Inquiries, each limited by the filter the CRM list is showing.
//
//   GET  /admin/crm/export/:kind?<filter>   the confirmation page: how many rows, which
//                                          filter, and a Download button (§9.4 "a
//                                          confirmation dialog states the row count")
//   POST /admin/crm/export/:kind?<filter>   the file itself, streamed
//
// :kind is records, contacts or inquiries. The CRM list links its export buttons to the
// GET page with its own query string (crm.recordFilterParams), so "the current filter"
// travels in the address and the person sees exactly what they are about to download.
//
// Like Team's actions, the question is a page rather than only a pop-up: it works
// without JavaScript, and it gives the MFA re-check somewhere to come back to. Both
// steps are admin only (§4 "Export the CRM to CSV": admin) and re-check MFA when the
// last check is older than 15 minutes (§9.4, §15): the GET so that /mfa returns to the
// page, the POST because it is the request that actually hands over the data. Each
// download writes `crm.export_csv` to the audit log with the filter and the row count
// (§9.4, §15) before the first byte is sent, so a download that is cut off is still on
// record.
//
// Which rows: the filter is services/crm.js's own (parseRecordFilters,
// applyRecordFilter, applyInquiryFilter), the code behind the list on screen, so a file
// can never hold rows the list doesn't.
//   - Records: the records the list shows, every one (no pages).
//   - Contacts: every contact of those records.
//   - Inquiries: those records' inquiries that meet the filter's inquiry parts (area of
//     work, dates received, waiting for a reply, suspected spam), as the Spam tab and
//     the list's own matching do: each record in Records is there because of the
//     inquiries in Inquiries.
// Example rows are included and marked in an "Example" column, as the list shows them:
// staff lists and exports keep example rows whatever show_example_data says, so they
// can be found and tidied; only the figures that ask for attention (the CRM's Replies
// panel, the 08:00 digest) drop them while example data is hidden (docs/CONVENTIONS.md,
// Business days).

import { Router } from 'express';
import { z } from 'zod';
import db from '../../db.js';
import { requireCan, requireRecentMfa } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { audit } from '../../services/audit.js';
import { staffToday } from '../../services/checkins.js';
import {
  RECORD_KIND_LABELS,
  STATUS_LABELS,
  applyInquiryFilter,
  applyRecordFilter,
  crmClock,
  inquiryLookups,
  parseRecordFilters,
  recordFilterParams,
  spamReasonForStaff,
} from '../../services/crm.js';
import { csvFilename, cursorRows, sendCsv } from '../../services/csv.js';

const router = Router();
const canExport = requireCan('crm.export');
const recentMfa = requireRecentMfa(15);

// ---------------------------------------------------------------------------------
// The three files

/**
 * SQL: inquiry `alias` has waited longer than the response limit (§9.4): not spam, not
 * answered, and received before services/holidays.js's cut-off, the one rule the list's
 * badge, the record page and the digest share. `alias` is a constant here, never input.
 */
function overdueSql(alias, clock) {
  return {
    sql: `(not ${alias}.is_spam and ${alias}.first_staff_response_at is null and ${alias}.submitted_at < ?)`,
    bindings: [clock.submittedBefore],
  };
}

/** "YYYY-MM-DD HH:MM" on the staff clock: a form every spreadsheet reads as a date. */
const stamp = (conn, column, clock, as) => conn.raw(`to_char(${column} at time zone ?, 'YYYY-MM-DD HH24:MI') as ${as}`, [clock.calendar.tz]);

/**
 * Each export: its plain-language name, its rows (`base`: the filter alone, which the
 * count uses too, so the confirmation page and the audit count the file's rows), the
 * columns it adds (`select`) and the file's columns. `env` is { f, clock, user }.
 */
const EXPORTS = Object.freeze({
  records: {
    one: 'record',
    many: 'records',
    title: 'Download records',
    base: (conn, { f, clock, user }) => applyRecordFilter(conn('crm_records as r'), f, clock, { user }),
    select: (qb, conn, { clock }) => {
      const overdue = overdueSql('ai', clock);
      return qb
        .leftJoin('users as u', 'u.id', 'r.owner_id')
        .leftJoin('inquiry_types as t', 't.key', 'r.relationship_type')
        .leftJoin('countries as co', 'co.code', 'r.country_code')
        .joinRaw('left join lateral (select c.name, c.email, c.phone from crm_contacts c where c.record_id = r.id order by c.is_primary desc, c.id limit 1) as pc on true')
        .select(
          'r.id',
          'r.display_name',
          'r.record_kind',
          'r.status',
          'r.region',
          'r.show_as_partner',
          'r.public_name',
          'r.public_website',
          'r.is_example',
          'co.name as country_name',
          'pc.name as contact_name',
          'pc.email as contact_email',
          'pc.phone as contact_phone',
          conn.raw('coalesce(t.label, r.relationship_type) as type_label'),
          conn.raw('coalesce(u.display_name, u.email::text) as owner_name'),
          // §9.4 "Pillars of interest (from their inquiries)", as the list shows them.
          conn.raw(`(select string_agg(p.name, '; ' order by p.sort_order, p.id) from pillars p
            where exists (select 1 from inquiry_pillars ip join inquiries pi on pi.id = ip.inquiry_id
                          where ip.pillar_id = p.id and pi.record_id = r.id and not pi.is_spam)) as pillars`),
          conn.raw('(select count(*) from inquiries ci where ci.record_id = r.id and not ci.is_spam) as inquiry_count'),
          conn.raw(`exists (select 1 from inquiries ai where ai.record_id = r.id and ${overdue.sql}) as awaiting`, overdue.bindings),
          stamp(conn, 'r.last_activity_at', clock, 'last_activity'),
          stamp(conn, 'r.created_at', clock, 'added'),
        )
        .orderBy([
          { column: 'r.last_activity_at', order: 'desc' },
          { column: 'r.id', order: 'desc' },
        ]);
    },
    columns: [
      { header: 'Record number', key: 'id' },
      { header: 'Name', key: 'display_name' },
      { header: 'Person or organization', value: (r) => RECORD_KIND_LABELS[r.record_kind] ?? r.record_kind },
      { header: 'Type', key: 'type_label' },
      { header: 'Status', value: (r) => STATUS_LABELS[r.status] ?? r.status },
      { header: 'Owner', key: 'owner_name' },
      { header: 'Areas of work they asked about', key: 'pillars' },
      { header: 'Waiting too long for a reply', key: 'awaiting' },
      { header: 'Main contact', key: 'contact_name' },
      { header: 'Main contact email', key: 'contact_email' },
      { header: 'Main contact phone', key: 'contact_phone' },
      { header: 'Country', key: 'country_name' },
      { header: 'State or region', key: 'region' },
      { header: 'Inquiries', key: 'inquiry_count' },
      { header: 'Last activity', key: 'last_activity' },
      { header: 'Added', key: 'added' },
      { header: 'Shown on the website as a partner', key: 'show_as_partner' },
      { header: 'Name on the website', key: 'public_name' },
      { header: 'Partner website', key: 'public_website' },
      { header: 'Example', key: 'is_example' },
    ],
  },

  contacts: {
    one: 'contact',
    many: 'contacts',
    title: 'Download contacts',
    base: (conn, { f, clock, user }) => applyRecordFilter(conn('crm_contacts as c').join('crm_records as r', 'r.id', 'c.record_id'), f, clock, { user }),
    select: (qb, conn, { clock }) =>
      qb
        .select(
          'c.id',
          'c.record_id',
          'r.display_name as record_name',
          'c.name',
          'c.email',
          'c.phone',
          'c.role_title',
          'c.is_primary',
          'c.newsletter_opt_in',
          'r.is_example',
          stamp(conn, 'c.newsletter_opt_in_at', clock, 'newsletter_since'),
          stamp(conn, 'c.created_at', clock, 'added'),
        )
        // Grouped by record, in the Records file's order, main contact first.
        .orderBy([
          { column: 'r.last_activity_at', order: 'desc' },
          { column: 'r.id', order: 'desc' },
          { column: 'c.is_primary', order: 'desc' },
          { column: 'c.id', order: 'asc' },
        ]),
    columns: [
      { header: 'Contact number', key: 'id' },
      { header: 'Record number', key: 'record_id' },
      { header: 'Record', key: 'record_name' },
      { header: 'Name', key: 'name' },
      { header: 'Email', key: 'email' },
      { header: 'Phone', key: 'phone' },
      { header: 'Role or title', key: 'role_title' },
      { header: 'Main contact', key: 'is_primary' },
      { header: 'Wants the newsletter', key: 'newsletter_opt_in' },
      { header: 'Newsletter since', key: 'newsletter_since' },
      { header: 'Added', key: 'added' },
      { header: 'Example', key: 'is_example' },
    ],
  },

  inquiries: {
    one: 'inquiry',
    many: 'inquiries',
    title: 'Download inquiries',
    // The Spam tab's query shape (crm.listSpam): the inquiry's own conditions, then its record's.
    base: (conn, { f, clock, user }) =>
      applyRecordFilter(applyInquiryFilter(conn('inquiries as i').join('crm_records as r', 'r.id', 'i.record_id'), f, clock), f, clock, { user }),
    select: (qb, conn, { clock }) => {
      const overdue = overdueSql('i', clock);
      return qb
        .join('crm_contacts as c', 'c.id', 'i.contact_id')
        .leftJoin('inquiry_types as t', 't.id', 'i.inquiry_type_id')
        .leftJoin('projects as p', 'p.id', 'i.project_id')
        .leftJoin('giving_ranges as g', 'g.id', 'i.giving_range_id')
        .leftJoin('countries as co', 'co.code', 'i.country_code')
        // ip_hash is left out on purpose: it identifies nobody to staff and exists only
        // to spot repeat spam inside the app (§15 privacy, "minimal data").
        .select(
          'i.id',
          'i.record_id',
          'r.display_name as record_name',
          'c.name as contact_name',
          'c.email as contact_email',
          't.label as type_label',
          'p.name as project_name',
          'i.organization_and_role',
          'i.university_program',
          'g.label as giving_range',
          'i.ways_to_give',
          'co.name as country_name',
          'i.region',
          'i.message',
          'i.newsletter_opt_in',
          'i.source_page',
          'i.is_spam',
          'i.spam_reason',
          'i.is_example',
          conn.raw(
            `(select string_agg(pl.name, '; ' order by pl.sort_order, pl.id) from inquiry_pillars ip join pillars pl on pl.id = ip.pillar_id where ip.inquiry_id = i.id) as pillars`,
          ),
          conn.raw(
            `(select string_agg(st.label, '; ' order by st.id) from inquiry_support_types ist join support_types st on st.id = ist.support_type_id where ist.inquiry_id = i.id) as support_types`,
          ),
          conn.raw(`${overdue.sql} as awaiting`, overdue.bindings),
          stamp(conn, 'i.submitted_at', clock, 'received'),
          stamp(conn, 'i.first_staff_response_at', clock, 'first_response'),
          stamp(conn, 'i.auto_reply_sent_at', clock, 'auto_reply_sent'),
        )
        .orderBy([
          { column: 'i.submitted_at', order: 'desc' },
          { column: 'i.id', order: 'desc' },
        ]);
    },
    columns: [
      { header: 'Inquiry number', key: 'id' },
      { header: 'Received', key: 'received' },
      { header: 'Record number', key: 'record_id' },
      { header: 'Record', key: 'record_name' },
      { header: 'From', key: 'contact_name' },
      { header: 'Email', key: 'contact_email' },
      { header: 'Kind of inquiry', key: 'type_label' },
      { header: 'Project', key: 'project_name' },
      { header: 'Organization and role', key: 'organization_and_role' },
      { header: 'University and program', key: 'university_program' },
      { header: 'Giving range', key: 'giving_range' },
      { header: 'Ways to give', key: 'ways_to_give' },
      { header: 'Areas of work', key: 'pillars' },
      { header: 'Ways to help', key: 'support_types' },
      { header: 'Country', key: 'country_name' },
      { header: 'State or region', key: 'region' },
      { header: 'Message', key: 'message' },
      { header: 'Wants the newsletter', key: 'newsletter_opt_in' },
      { header: 'Sent from page', key: 'source_page' },
      { header: 'First staff reply', key: 'first_response' },
      { header: 'Waiting too long for a reply', key: 'awaiting' },
      { header: 'Automatic reply sent', key: 'auto_reply_sent' },
      { header: 'Suspected spam', key: 'is_spam' },
      // The sentence the record page shows, not the stored rule name (§2.9 plain
      // language); "Suspected spam" is the column to filter on.
      { header: 'Why it looks like spam', key: 'spam_reason', value: (r) => spamReasonForStaff(r.spam_reason) },
      { header: 'Example', key: 'is_example' },
    ],
  },
});

/** The export names, in the order the CRM screen offers them. */
export const EXPORT_KINDS = Object.freeze(Object.keys(EXPORTS));

const kindSchema = z.enum(EXPORT_KINDS);

function exportFor(kind) {
  const parsed = kindSchema.safeParse(kind);
  if (!parsed.success) throw new HttpError(404, 'not_found', 'There is no export with that name.');
  return EXPORTS[parsed.data];
}

/** The filter and clock for one request (the list's own parser, §9.4). */
async function exportEnv(query, user) {
  return { f: parseRecordFilters(query), clock: await crmClock(), user };
}

async function countRows(conn, spec, env) {
  const { n } = await spec.base(conn, env).count({ n: '*' }).first();
  return n;
}

/**
 * How many rows each file would have for a CRM list query, for a screen that wants to
 * show the counts itself (the confirmation page shows its own).
 * @param {Record<string, unknown>} query
 * @param {{ user?: {id: number}|null }} [opts]
 * @returns {Promise<{records: number, contacts: number, inquiries: number}>}
 */
export async function exportCounts(query, { user = null } = {}) {
  const env = await exportEnv(query, user);
  const counts = await Promise.all(EXPORT_KINDS.map((kind) => countRows(db, EXPORTS[kind], env)));
  return Object.fromEntries(EXPORT_KINDS.map((kind, i) => [kind, counts[i]]));
}

// ---------------------------------------------------------------------------------
// Pages

const DAY_TEXT = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const dayText = (iso) => DAY_TEXT.format(new Date(`${iso}T00:00:00Z`));

/** The filter in the owner's words, one phrase per part (§2.9). */
async function describeFilter(f, user) {
  const parts = [];
  const { types, pillars } = await inquiryLookups();
  if (f.spam) parts.push('suspected spam only');
  if (f.q) parts.push(`search "${f.q}"`);
  if (f.type) parts.push(`type ${types.find((t) => t.key === f.type)?.label ?? f.type}`);
  if (f.status) parts.push(`status ${STATUS_LABELS[f.status]}`);
  if (f.pillar) parts.push(`asked about ${pillars.find((p) => p.key === f.pillar)?.name ?? f.pillar}`);
  if (f.owner === 'none') parts.push('nobody owns them yet');
  else if (f.owner === 'me' || (f.owner !== undefined && f.owner === user?.id)) parts.push('owned by you');
  else if (f.owner !== undefined) {
    const owner = await db('users').where({ id: f.owner }).first('display_name', 'email');
    parts.push(`owned by ${owner?.display_name || owner?.email || 'someone who no longer has an account'}`);
  }
  if (f.awaiting) parts.push('waiting too long for a reply');
  else if (f.waiting) parts.push('waiting for a first reply');
  if (f.from && f.to) parts.push(`inquiries received from ${dayText(f.from)} to ${dayText(f.to)}`);
  else if (f.from) parts.push(`inquiries received on or after ${dayText(f.from)}`);
  else if (f.to) parts.push(`inquiries received on or before ${dayText(f.to)}`);
  return parts;
}

const plural = (n, spec) => `${n.toLocaleString('en-US')} ${n === 1 ? spec.one : spec.many}`;

// How Node reports a download the other end stopped reading.
const CLIENT_GONE = new Set(['ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_DESTROYED', 'EPIPE', 'ECONNRESET']);

router.get('/crm/export/:kind', canExport, recentMfa, async (req, res) => {
  const spec = exportFor(req.params.kind);
  const env = await exportEnv(req.query, req.user);
  const [count, described] = await Promise.all([countRows(db, spec, env), describeFilter(env.f, req.user)]);
  const params = recordFilterParams(env.f);
  const qs = params ? `?${params}` : '';
  const lines = [
    count === 0
      ? `No ${spec.many} match this filter, so the file will only have column headings.`
      : `The file will have ${plural(count, spec)}.`,
    described.length ? `Filter: ${described.join('; ')}.` : 'No filter is set: the file covers the whole CRM, leaving out suspected spam.',
    'It holds names, email addresses and messages. Keep it somewhere safe, share it only with people who need it, and delete it when you are done.',
    'Text that starts with = + - or @ begins with an apostrophe in the file, so a spreadsheet never runs it as a formula.',
  ];
  // Team's confirmation page: one look and one no-script flow for every "are you sure"
  // in the admin (CONVENTIONS "Admin shell").
  return res.renderPage(
    'admin/team/confirm',
    {
      title: spec.title,
      heading: `Download ${spec.many} as a spreadsheet file (CSV)?`,
      lines,
      action: `/admin/crm/export/${req.params.kind}${qs}`,
      button: 'Download the file',
      danger: false,
      cancelHref: `/admin/crm${qs}`,
      cancelLabel: 'Back to the CRM list',
      fields: {},
    },
    { layout: 'admin' },
  );
});

router.post('/crm/export/:kind', canExport, recentMfa, async (req, res) => {
  const kind = req.params.kind;
  const spec = exportFor(kind);
  const env = await exportEnv(req.query, req.user);
  // "me" is written down as the person, so the entry still says whose records they
  // were if it is read after that person's records have been handed on.
  const filter = env.f.owner === 'me' ? { ...env.f, owner: req.user.id } : env.f;
  try {
    // REPEATABLE READ: the count taken first and the rows streamed after it come from
    // one snapshot, so the audit's row count is exactly the file's. Read only, so a
    // slow download can hold a connection but never a lock anyone else waits on.
    await db.transaction(
      async (trx) => {
        const rowCount = await countRows(trx, spec, env);
        const today = await staffToday({ trx });
        // Written on its own connection and committed before the file starts, so the
        // entry stays even if the download is cut off or this transaction rolls back.
        await audit(req, {
          action: 'crm.export_csv',
          entityType: 'crm_export',
          entityId: kind,
          after: { export: kind, filter, rowCount },
        });
        const rows = cursorRows(trx, spec.select(spec.base(trx, env), trx, env));
        await sendCsv(res, { filename: csvFilename('srca-crm', kind, today), columns: spec.columns, rows });
      },
      { isolationLevel: 'repeatable read', readOnly: true },
    );
  } catch (err) {
    // The person closed the tab or cancelled the download: nothing to answer, and not
    // a fault worth an error-level log line. The audit entry already says it was asked
    // for. A database error mid-file carries its own code and still reaches the error
    // handler, which logs it and cuts the connection so the browser marks it failed.
    if (CLIENT_GONE.has(err?.code)) {
      req.log?.info({ kind, code: err.code }, 'CRM export download stopped before the end');
      return;
    }
    throw err;
  }
});

export default router;
