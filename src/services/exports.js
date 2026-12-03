// Data → Download a spreadsheet (brief 2.9: "at the bottom, CSV downloads: inquiries,
// contacts, field entries, projects"). Whole files, moved here from the CRM's filtered
// exports (DECISIONS "CSV downloads move to Data"), plus the hosting costs (final
// polish R33):
//
//   inquiries  every real message (suspected spam left out) received in the period,
//              with its replies                                    capability crm.export
//   contacts   everyone SRCA has heard from, always complete       capability crm.export
//   entries    every approved field entry whose work fell in the period, with one
//              column per indicator                                capability data.manage
//   projects   every live project, its progress and its approved results, always
//              complete                                            capability data.manage
//   hosting-costs  each month's AWS cost by service, as copied from Cost Explorer
//              (aws_cost_cache; no AWS call)                       capability data.manage
//
// Final polish: drafts and projects in Recently deleted are left out of the entries
// and projects files (D8); archived messages and contacts are in their files, marked
// in an "Archived" column (D2). A custom period carries its dates (R30).
// What the files leave out, on purpose: a CSV leaves the system once downloaded, so
// nothing staff-only about places or people goes in it: no exact point, address or
// entry/photo GPS, no story entries or who a story is about, no IP hash, and no
// suspected spam. Example rows are included and marked in an "Example" column, as the
// staff lists show them.
//
// Every cell goes through services/csv.js, which starts formula-like text with an
// apostrophe so a spreadsheet never runs visitor-typed text as a formula. The route
// counts and streams from one REPEATABLE READ snapshot, so the audit's row count is
// exactly the file's.
//
// Who calls it: routes/admin/data.js (the confirmation page counts with countExport; the
// POST builds the file with exportFile and streams it with services/csv.js sendCsv) and
// the Data page's download card (downloadList). Spending & traffic links the
// hosting-costs file too.
//
// Each SPECS entry describes one file:
//   one, many, title, description   words for the page and the confirmation
//   capability                      who may download it (checked again by the route)
//   usesRange                       whether the page's period limits the rows
//   personal                        false: the confirmation says it holds no names
//   action, entityType              the audit entry written before the first byte
//   base(conn, env)                 the FROM and WHERE: the rows that count (also counted)
//   prepare(conn, env)              optional: extra reads before the file starts (the
//                                   indicator columns, project progress)
//   select(qb, conn, env)           joins, columns and order, added to base
//   columns(extra)                  the CSV columns: header and key or value(row)
// Tables read: inquiries, crm_records, crm_contacts, crm_contact_emails/phones,
// crm_notes, inquiry_* lookups, field_reports, field_metric_values, metric_definitions
// (+versions), projects, focus_areas, pillars, provinces, project_tags, project_assignments,
// users (names only), media (a count), aws_cost_cache. Nothing is written here.

import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
import { STATUS_LABELS, RECORD_KIND_LABELS } from './crm.js';
import { ENTRY_TYPE_LABELS } from './checkins.js';
import { progressFor, periodQuery, CUSTOM_RANGE } from './insights.js';
import { cursorRows, csvFilename } from './csv.js';
import { liveProjectSql } from './project-state.js';
import { categoryFor, COST_CATEGORIES } from './costs.js';

export const EXPORT_KINDS = Object.freeze(['inquiries', 'contacts', 'entries', 'projects', 'hosting-costs']);

// SQL: the entry `fr` belongs to a live project (not a draft, not in Recently deleted, D8).
const LIVE_REPORT_SQL = `exists (select 1 from projects lp where lp.id = fr.project_id and ${liveProjectSql('lp')})`;
const COST_CATEGORY_LABELS = Object.freeze(Object.fromEntries(COST_CATEGORIES.map((c) => [c.key, c.label])));
/**
 * Postgres numeric arrives as a string: a number for the file, so a negative amount stays
 * -12.34 rather than becoming text ('-12.34, see csv.js). Credits and refunds themselves
 * are already left out of aws_cost_cache when it is copied (services/costs.js).
 */
const amountOf = (v) => {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// Plain words for the coded values the files show.
// An admin's adjustment (DECISIONS §159) is in the entries file as Kind "Adjustment",
// its signed amount kept as a number (-6 stays -6) and its reason in Notes.
const ENTRY_LABELS = Object.freeze({
  ...ENTRY_TYPE_LABELS,
  photos: ENTRY_TYPE_LABELS.photos ?? 'Photos only',
  adjustment: ENTRY_TYPE_LABELS.adjustment ?? 'Adjustment',
});
const PROJECT_STATUS = Object.freeze({ planned: 'Planned', active: 'Active', completed: 'Completed', paused: 'Paused' });
const yesNo = (b) => (b ? 'Yes' : 'No');

/** "YYYY-MM-DD HH:MM" on the staff clock: a form every spreadsheet reads as a date. */
// `column` and `as` are fixed strings written in this file, never from a request; the
// time zone is a bound value.
const stamp = (conn, column, tz, as) => conn.raw(`to_char(${column} at time zone ?, 'YYYY-MM-DD HH24:MI') as ${as}`, [tz]);

/**
 * SQL: inquiry `alias` has waited longer than the reply limit: not answered, not
 * archived (D2: an archived message is never Late) and received before the business-day
 * cut-off (the rule the CRM's list and the digest share).
 */
const overdueSql = (alias, clock) => ({
  sql: `(${alias}.first_staff_response_at is null and ${alias}.archived_at is null and ${alias}.submitted_at < ?)`,
  bindings: [clock.submittedBefore],
});

/** The indicators that have a value in the file's rows, in their public order. */
// One query: every indicator with at least one value in the entries the filter keeps.
// Its label is the published version's (or the key while none is published).
async function indicatorColumns(conn, reportFilter) {
  const q = conn('field_metric_values as fmv')
    .join('field_reports as fr', 'fr.id', 'fmv.report_id')
    .join('metric_definitions as md', 'md.id', 'fmv.metric_definition_id')
    .leftJoin('metric_definition_versions as v', 'v.id', 'md.published_version_id')
    .modify(reportFilter)
    .distinct('md.id', conn.raw('coalesce(v.label, md.key) as label'), 'md.unit', 'md.public_order', 'md.aggregation')
    .orderBy([{ column: 'md.public_order' }, { column: 'md.id' }]);
  return q;
}

// "Households reached (households)": the label and its unit, as the column heading.
const metricHeader = (m) => `${m.label} (${m.unit})`;

// The five files (fields explained in the header).
const SPECS = Object.freeze({
  inquiries: {
    one: 'inquiry',
    many: 'inquiries',
    title: 'Inquiries',
    description: 'Every message, with its answers',
    capability: 'crm.export',
    usesRange: true,
    action: 'crm.export_csv',
    entityType: 'crm_export',
    base: (conn, { win }) => {
      // Real messages only; the period is by arrival time ([since, until) instants on the staff clock).
      // All time has no first day here: its window starts at the first real inquiry, which
      // leaves out example inquiries while examples are hidden, and the file keeps them.
      const q = conn('inquiries as i').where('i.is_spam', false);
      if (win) {
        if (win.key !== 'all') q.andWhere('i.submitted_at', '>=', win.since);
        q.andWhere('i.submitted_at', '<', win.until);
      }
      return q;
    },
    select: (qb, conn, { clock }) => {
      const tz = clock.calendar.tz;
      const overdue = overdueSql('i', clock);
      return qb
        .join('crm_records as r', 'r.id', 'i.record_id')
        .join('crm_contacts as c', 'c.id', 'i.contact_id')
        .leftJoin('inquiry_types as t', 't.id', 'i.inquiry_type_id')
        .leftJoin('projects as p', 'p.id', 'i.project_id')
        .leftJoin('giving_ranges as g', 'g.id', 'i.giving_range_id')
        .leftJoin('countries as co', 'co.code', 'i.country_code')
        // ip_hash is left out: it identifies nobody to staff and exists only to spot
        // repeat spam inside the app.
        .select(
          'i.id',
          'i.record_id',
          'r.display_name as record_name',
          'r.status as record_status',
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
          'i.is_example',
          conn.raw('(i.archived_at is not null) as archived'),
          conn.raw(`(select string_agg(pl.name, '; ' order by pl.sort_order, pl.id) from inquiry_pillars ip join pillars pl on pl.id = ip.pillar_id where ip.inquiry_id = i.id) as pillars`),
          conn.raw(`(select string_agg(st.label, '; ' order by st.id) from inquiry_support_types ist join support_types st on st.id = ist.support_type_id where ist.inquiry_id = i.id) as support_types`),
          // Every reply staff sent for this message, oldest first, separated by a ---- line.
          conn.raw(`(select string_agg(n.body, E'\\n\\n----\\n\\n' order by n.created_at, n.id) from crm_notes n where n.inquiry_id = i.id and n.kind = 'email_out') as replies`),
          conn.raw(`${overdue.sql} as awaiting`, overdue.bindings),
          stamp(conn, 'i.submitted_at', tz, 'received'),
          stamp(conn, 'i.first_staff_response_at', tz, 'first_response'),
          stamp(conn, 'i.auto_reply_sent_at', tz, 'auto_reply_sent'),
        )
        .orderBy([
          { column: 'i.submitted_at', order: 'desc' },
          { column: 'i.id', order: 'desc' },
        ]);
    },
    columns: () => [
      { header: 'Inquiry number', key: 'id' },
      { header: 'Received', key: 'received' },
      { header: 'Contact number', key: 'record_id' },
      { header: 'Contact', key: 'record_name' },
      { header: 'Contact status', value: (r) => STATUS_LABELS[r.record_status] ?? r.record_status },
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
      { header: 'Staff replies', key: 'replies' },
      { header: 'Archived', key: 'archived' },
      { header: 'Example', key: 'is_example' },
    ],
  },

  contacts: {
    one: 'contact',
    many: 'contacts',
    title: 'Contacts',
    description: 'Everyone SRCA has heard from',
    capability: 'crm.export',
    usesRange: false,
    action: 'crm.export_csv',
    entityType: 'crm_export',
    // Every contact except one that exists only because of suspected spam (made by its
    // own first message, and no message on it is genuine): the CRM's own list leaves
    // those out the same way, and the file promises no suspected spam. A contact staff
    // added by hand stays, even if a later message to it was caught as spam.
    base: (conn) =>
      conn('crm_records as r').where((w) =>
        w
          .whereExists(conn('inquiries as gi').whereRaw('gi.record_id = r.id').andWhere('gi.is_spam', false).select(conn.raw('1')))
          .orWhereRaw('not coalesce(r.created_at = (select min(fi.submitted_at) from inquiries fi where fi.record_id = r.id), false)'),
      ),
    // The email and phone lists (crm_contact_emails / crm_contact_phones).
    select: (qb, conn, { clock }) => {
      const tz = clock.calendar.tz;
      // People on the contact (crm_contacts) are the fallback for a contact whose lists
      // are still empty (intake written by an older version of the app).
      const legacyEmails = `(select string_agg(c.email::text, '; ' order by c.is_primary desc, c.id) from crm_contacts c where c.record_id = r.id and c.email is not null)`;
      const legacyPhones = `(select string_agg(c.phone, '; ' order by c.is_primary desc, c.id) from crm_contacts c where c.record_id = r.id and c.phone is not null)`;
      const emails = `coalesce((select string_agg(e.email::text, '; ' order by e.is_primary desc, e.id) from crm_contact_emails e where e.record_id = r.id), ${legacyEmails})`;
      const phones = `coalesce((select string_agg(f.phone, '; ' order by f.is_primary desc, f.id) from crm_contact_phones f where f.record_id = r.id), ${legacyPhones})`;
      return qb
        .leftJoin('inquiry_types as t', 't.key', 'r.relationship_type')
        .leftJoin('countries as co', 'co.code', 'r.country_code')
        .select(
          'r.id',
          'r.display_name',
          'r.record_kind',
          'r.status',
          'r.region',
          'r.is_example',
          conn.raw('(r.archived_at is not null) as archived'),
          'co.name as country_name',
          conn.raw('coalesce(t.label, r.relationship_type) as type_label'),
          conn.raw(`${emails} as emails`),
          conn.raw(`${phones} as phones`),
          conn.raw('(select count(*)::int from inquiries ci where ci.record_id = r.id and not ci.is_spam) as inquiry_count'),
          conn.raw('exists (select 1 from crm_contacts nc where nc.record_id = r.id and nc.newsletter_opt_in) as newsletter'),
          stamp(conn, 'r.created_at', tz, 'first_heard'),
          stamp(conn, 'r.last_activity_at', tz, 'last_heard'),
        )
        .orderBy([
          { column: 'r.last_activity_at', order: 'desc' },
          { column: 'r.id', order: 'desc' },
        ]);
    },
    columns: () => [
      { header: 'Contact number', key: 'id' },
      { header: 'Name', key: 'display_name' },
      { header: 'Person or organization', value: (r) => RECORD_KIND_LABELS[r.record_kind] ?? r.record_kind },
      { header: 'Kind', key: 'type_label' },
      { header: 'Status', value: (r) => STATUS_LABELS[r.status] ?? r.status },
      { header: 'Main email', value: (r) => (r.emails ? r.emails.split('; ')[0] : '') },
      { header: 'Other emails', value: (r) => (r.emails ? r.emails.split('; ').slice(1).join('; ') : '') },
      { header: 'Main phone', value: (r) => (r.phones ? r.phones.split('; ')[0] : '') },
      { header: 'Other phones', value: (r) => (r.phones ? r.phones.split('; ').slice(1).join('; ') : '') },
      { header: 'Country', key: 'country_name' },
      { header: 'State or region', key: 'region' },
      { header: 'Inquiries', key: 'inquiry_count' },
      { header: 'First heard from', key: 'first_heard' },
      { header: 'Last heard from', key: 'last_heard' },
      { header: 'Wants the newsletter', key: 'newsletter' },
      { header: 'Archived', key: 'archived' },
      { header: 'Example', key: 'is_example' },
    ],
  },

  entries: {
    one: 'entry',
    many: 'entries',
    title: 'Field entries',
    description: 'Every approved entry with its numbers',
    capability: 'data.manage',
    usesRange: true,
    action: 'data.export_csv',
    entityType: 'data_export',
    // Approved entries only, never story entries (they carry who a story is about).
    // The rows the entries file covers, shared by the count, the rows and the indicator
    // columns so all three always agree. The period is by visit_date (the day the work was
    // done, a calendar day, both ends included), not by when the entry arrived. All time
    // has no first day: its window starts at the first entry to arrive (insights.js
    // rangeWindow), but work is done before it arrives, and SRCA's baseline program data
    // (dated 2026-11-30) is left out of that start, so a first day would drop real rows.
    filter: ({ win }) => (qb) => {
      qb.where('fr.status', 'approved').andWhereNot('fr.entry_type', 'story').andWhereRaw(LIVE_REPORT_SQL);
      if (win) {
        if (win.key !== 'all') qb.andWhere('fr.visit_date', '>=', win.from);
        qb.andWhere('fr.visit_date', '<=', win.to);
      }
    },
    base: (conn, env) => conn('field_reports as fr').modify(SPECS.entries.filter(env)),
    prepare: async (conn, env) => ({ metrics: await indicatorColumns(conn, SPECS.entries.filter(env)) }),
    select: (qb, conn, { clock }) => {
      const tz = clock.calendar.tz;
      // No gps_*, no review comment, nothing about who a story is about.
      return qb
        .join('projects as p', 'p.id', 'fr.project_id')
        .join('users as su', 'su.id', 'fr.submitted_by')
        .leftJoin('users as ru', 'ru.id', 'fr.reviewed_by')
        .select(
          'fr.id',
          'p.name as project_name',
          'fr.entry_type',
          conn.raw('fr.visit_date::text as visit_date'),
          conn.raw('coalesce(nullif(su.display_name, \'\'), su.email::text) as sent_by'),
          conn.raw('coalesce(nullif(ru.display_name, \'\'), ru.email::text) as approved_by'),
          'fr.note',
          'fr.is_example',
          conn.raw('(select count(*)::int from media m where m.report_id = fr.id and m.deleted_at is null) as photos'),
          conn.raw('exists (select 1 from field_report_checkins frc where frc.report_id = fr.id) as answered_todo'),
          // { "<indicator id>": value } for this entry; columns() turns it into one column per indicator.
          conn.raw('(select jsonb_object_agg(v.metric_definition_id::text, v.value) from field_metric_values v where v.report_id = fr.id) as metric_values'),
          stamp(conn, 'fr.received_at', tz, 'received'),
          stamp(conn, 'fr.reviewed_at', tz, 'approved_on'),
        )
        .orderBy([
          { column: 'fr.visit_date', order: 'desc' },
          { column: 'fr.received_at', order: 'desc' },
        ]);
    },
    columns: ({ metrics }) => [
      { header: 'Entry number', key: 'id' },
      { header: 'Project', key: 'project_name' },
      { header: 'Kind', value: (r) => ENTRY_LABELS[r.entry_type] ?? r.entry_type },
      { header: 'Date of the work', key: 'visit_date' },
      { header: 'Sent by', key: 'sent_by' },
      { header: 'Received', key: 'received' },
      { header: 'Approved by', key: 'approved_by' },
      { header: 'Approved on', key: 'approved_on' },
      { header: 'Notes', key: 'note' },
      { header: 'Photos', key: 'photos' },
      { header: 'Answered a To do item', value: (r) => yesNo(r.answered_todo) },
      { header: 'Example', key: 'is_example' },
      ...metrics.map((m) => ({ header: metricHeader(m), value: (r) => r.metric_values?.[String(m.id)] ?? '' })),
    ],
  },

  projects: {
    one: 'project',
    many: 'projects',
    title: 'Projects',
    description: 'All projects, their progress and results',
    capability: 'data.manage',
    usesRange: false,
    action: 'data.export_csv',
    entityType: 'data_export',
    // Live projects only. Published and unpublished both, with an "On the website" column.
    base: (conn) => conn('projects as p').whereRaw(liveProjectSql('p')),
    prepare: async (conn) => ({
      metrics: await indicatorColumns(conn, (qb) => qb.where('fr.status', 'approved').andWhereRaw(LIVE_REPORT_SQL)),
      // Today's progress of every project (goal or ongoing), read on the export's snapshot.
      progress: await progressFor(null, { conn }),
    }),
    select: (qb, conn) =>
      // Never exact_lat / exact_lon / address: the public area (area_label) only.
      qb
        .join('focus_areas as f', 'f.id', 'p.focus_area_id')
        .join('pillars as pl', 'pl.id', 'f.pillar_id')
        .join('provinces as pr', 'pr.id', 'p.province_id')
        .select(
          'p.id',
          'p.name',
          'p.status',
          'p.area_label',
          'p.is_published',
          'p.is_example',
          'pl.name as pillar_name',
          'f.name as focus_name',
          'pr.name as province_name',
          conn.raw('p.start_date::text as start_date'),
          conn.raw('p.end_date::text as end_date'),
          conn.raw(`(select string_agg(t.name, '; ' order by t.name) from project_tag_links l join project_tags t on t.id = l.tag_id where l.project_id = p.id) as tags`),
          conn.raw(`(select string_agg(coalesce(nullif(u.display_name, ''), u.email::text), '; ' order by u.display_name) from project_assignments a join users u on u.id = a.user_id where a.project_id = p.id) as team`),
          // Adjustments (DECISIONS §159) are not entries: not counted, never the last update.
          conn.raw(`(select count(*)::int from field_reports fr where fr.project_id = p.id and fr.status = 'approved' and fr.entry_type <> 'adjustment') as approved_entries`),
          conn.raw(`(select count(*)::int from field_reports fr where fr.project_id = p.id and fr.status = 'pending_review') as waiting`),
          conn.raw(`(select max(fr.visit_date)::text from field_reports fr where fr.project_id = p.id and fr.status = 'approved' and fr.entry_type <> 'adjustment') as last_update`),
          // Each indicator's approved result, by its own rule: sum, max, or the latest value.
          // A summed percentage is averaged (one decimal), never added, by the same unit test
          // as v_public_results and Data → Indicators (indicator-readings.js), so the file
          // never shows 170% where the screens show 85%. An adjustment's signed amount is
          // part of a sum (floored at 0, as every figure is); latest and max skip it.
          conn.raw(`(select jsonb_object_agg(x.metric_id::text, x.total) from (
              select v.metric_definition_id as metric_id,
                     case md.aggregation
                       when 'sum' then case when lower(btrim(md.unit)) in ('percent', '%') then trim_scale(round(avg(v.value), 1)) else greatest(sum(v.value), 0) end
                       when 'max' then max(v.value) filter (where fr.entry_type <> 'adjustment')
                       else (array_agg(v.value order by fr.visit_date desc, fr.received_at desc) filter (where fr.entry_type <> 'adjustment'))[1]
                     end as total
                from field_metric_values v
                join field_reports fr on fr.id = v.report_id and fr.status = 'approved'
                join metric_definitions md on md.id = v.metric_definition_id
               where fr.project_id = p.id
               group by v.metric_definition_id, md.aggregation, md.unit) x) as metric_totals`),
        )
        .orderBy([{ column: 'p.name' }, { column: 'p.id' }]),
    columns: ({ metrics, progress }) => [
      { header: 'Project number', key: 'id' },
      { header: 'Name', key: 'name' },
      { header: 'Status', value: (r) => PROJECT_STATUS[r.status] ?? r.status },
      { header: 'Area of work', key: 'pillar_name' },
      { header: 'Focus', key: 'focus_name' },
      { header: 'Tags', key: 'tags' },
      { header: 'Province', key: 'province_name' },
      { header: 'Place', key: 'area_label' },
      { header: 'Started', key: 'start_date' },
      { header: 'Ends', key: 'end_date' },
      { header: 'On the website', value: (r) => (r.is_published ? 'Showing' : 'Not showing') },
      { header: 'Field team', key: 'team' },
      { header: 'Progress', value: (r) => progress.get(Number(r.id))?.label ?? '' },
      { header: 'Goal indicator', value: (r) => progress.get(Number(r.id))?.indicatorLabel ?? '' },
      { header: 'Goal target', value: (r) => progress.get(Number(r.id))?.max ?? '' },
      { header: 'Goal date', value: (r) => progress.get(Number(r.id))?.targetDate ?? '' },
      { header: 'Approved toward goal', value: (r) => progress.get(Number(r.id))?.value ?? '' },
      { header: 'Approved entries', key: 'approved_entries' },
      { header: 'Last approved update', key: 'last_update' },
      { header: 'Entries waiting for review', key: 'waiting' },
      { header: 'Example', key: 'is_example' },
      ...metrics.map((m) => ({ header: metricHeader(m), value: (r) => r.metric_totals?.[String(m.id)] ?? '' })),
    ],
  },

  // Final polish R33 (call 18): the monthly figures behind Spending & traffic, from
  // the daily copy (aws_cost_cache). Never calls AWS. Amounts are written as numbers
  // (a credit or refund stays a negative number); only text cells are neutralised.
  'hosting-costs': {
    one: 'cost line',
    many: 'cost lines',
    title: 'Hosting costs',
    description: 'What the website cost on AWS each month, by service',
    capability: 'data.manage',
    usesRange: false,
    personal: false,
    action: 'data.export_csv',
    entityType: 'data_export',
    base: (conn) => conn('aws_cost_cache as c'),
    select: (qb, conn, { clock }) =>
      qb
        .select(
          conn.raw('c.month::text as month'),
          'c.service',
          'c.amount',
          'c.currency',
          'c.is_estimated',
          stamp(conn, 'c.fetched_at', clock.calendar.tz, 'fetched'),
        )
        .orderBy([{ column: 'c.month', order: 'desc' }, { column: 'c.amount', order: 'desc' }, { column: 'c.service' }]),
    columns: () => [
      { header: 'Month', value: (r) => String(r.month).slice(0, 7) },
      { header: 'Category', value: (r) => COST_CATEGORY_LABELS[categoryFor(r.service)] ?? 'Other' },
      { header: 'AWS service', key: 'service' },
      { header: 'Amount (USD)', value: (r) => amountOf(r.amount) },
      { header: 'Currency', key: 'currency' },
      { header: 'Month still running (estimate)', key: 'is_estimated' },
      { header: 'Copied from AWS', key: 'fetched' },
    ],
  },
});

/**
 * One download's definition, or a 404.
 * @param {string} kind
 */
export function exportSpec(kind) {
  if (!EXPORT_KINDS.includes(kind)) throw new HttpError(404, 'not_found', 'There is no download with that name.');
  return SPECS[kind];
}

/** How many rows the file will have. */
// `conn` is the transaction the file will be read in, so the count matches it exactly.
export async function countExport(conn, kind, env) {
  const row = await exportSpec(kind).base(conn, env).count({ n: '*' }).first();
  return Number(row?.n ?? 0);
}

/**
 * The file's columns and rows, from the same connection (a REPEATABLE READ snapshot).
 * @returns {Promise<{ columns: import('./csv.js').CsvColumn[], rows: AsyncGenerator<object> }>}
 */
export async function exportFile(trx, kind, env) {
  const spec = exportSpec(kind);
  const extra = spec.prepare ? await spec.prepare(trx, env) : {};
  // Not awaited: a query builder runs when awaited, and cursorRows needs its SQL.
  const query = spec.select(spec.base(trx, env), trx, { ...env, ...extra });
  return { columns: spec.columns(extra), rows: cursorRows(trx, query) };
}

/**
 * "srca-inquiries-last-3-months-2026-12-01.csv"; a custom period carries its dates:
 * "srca-inquiries-2026-09-01-to-2026-11-30-2026-12-01.csv".
 */
export function exportFilename(kind, win, today) {
  if (!win) return csvFilename('srca', kind, today);
  const range = win.key === CUSTOM_RANGE ? `${win.from}-to-${win.to}` : win.short.replace(/\s+/g, '-');
  return csvFilename('srca', kind, range, today);
}

/**
 * The download card's rows for this person: only those they may download. Each link
 * keeps the page's period (a custom one with its dates).
 * @param {object} user
 * @param {{ key: string, short: string, from?: string, to?: string }} win
 */
export function downloadList(user, win) {
  return EXPORT_KINDS.filter((kind) => can(user, SPECS[kind].capability)).map((kind) => {
    const s = SPECS[kind];
    return {
      kind,
      title: s.title,
      description: s.description,
      usesRange: s.usesRange,
      rangeNote: s.usesRange ? `(${win.short})` : kind === 'hosting-costs' ? '(every month copied)' : '(all of them)',
      href: `/admin/data/download/${kind}?${periodQuery(win)}`,
    };
  });
}
