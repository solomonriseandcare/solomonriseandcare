// The Data screen (§9.14, §21.1 #12): every table in src/admin/tables.js supports list,
// view, create, update and delete, or refuses with its documented reason; deleting a
// row other rows still use is refused with a plain message naming them; only admins
// get in. Also: tables.js describes every table and column the database really has,
// secrets never leave the database, publishable text is saved as new versions, every
// write is audited, and sign-in tables want a recent sign-in code.

// What the Data screen is: an admin-only, generic editor over every table, driven by
// the descriptors in src/admin/tables.js (one per table: its columns, which actions are
// offered, and a written reason for each one that is not). Writes do not go straight to
// SQL: src/services/data.js hands each one to the service the main screens use (users,
// projects, consent, CRM...), so their rules, side effects and audit entries still run.
//
// Set-up: one database for the file, with seed-demo.sql. Four sessions (admin, editor,
// viewer, field) come from signedInCookie(), so no sign-in pages are walked here; the
// CSRF token is read from /api/auth/session. The before() hook below builds one row in
// nearly every table (fx holds their ids) so each table has something to view, change
// and delete. The network is blocked by scripts/offline.mjs.
//
// Main groups: tables.js matches the real schema; only admins get in, with a recent
// MFA code; every table's list/view/create/update/delete works or refuses with its
// reason; writes keep the main screens' rules (in-use rows, last admin, drafts not
// overwritten, spam kept, optimistic locking); privacy (no personal values, addresses
// or exact GPS in audit_log); the no-JavaScript forms; and the partial-save warning.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie, csrfFrom } from '../helpers/auth.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const cms = await import('../../src/services/cms.js');
await cms.syncRegistry();
const { TABLES, TABLES_BY_NAME } = await import('../../src/admin/tables.js');
const users = await import('../../src/services/users.js');

// A ready signed-in session for these roles, with its CSRF token for API writes.
async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, roles };
}

// Request helpers: get() reads as a person, api() adds the CSRF header for JSON writes,
// form() posts a urlencoded form as a no-JavaScript browser would. decode() undoes the
// HTML escaping EJS applies so messages can be matched as plain text.
const get = (who, url) => request.get(url).set('Cookie', who.cookie);
const api = (who, method, url) => request[method](url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf);
const form = (who, url, body = {}) => api(who, 'post', url).type('form').send(body);
const enc = encodeURIComponent;
const decode = (html) => html.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

let admin;
let editor;
let viewer;
let field;
const fx = {};

const sha = () => createHash('sha256').update(randomBytes(16)).digest('hex');
// Fixture builders. They insert straight into the tables (not through the services)
// because these rows are only the background the Data screen acts on. Projects and
// reports are marked is_example so they never count toward public totals.
async function insertMedia(row) {
  const [m] = await db('media')
    .insert({ byte_size: 1000, sha256: sha(), review_status: 'approved', uploaded_by: admin.id, ...row })
    .returning('id');
  // A document's blob is a real PDF: publishing re-checks the stored file (R-DOCS PDF safety).
  await db('media_blobs').insert({ media_id: m.id, data: row.kind === 'document' ? Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n') : randomBytes(20) });
  return m.id;
}
async function insertProject(name, extra = {}) {
  const [p] = await db('projects')
    .insert({
      slug: `data-${randomBytes(4).toString('hex')}`,
      name,
      project_type_id: fx.schoolType.id,
      focus_area_id: fx.schoolType.default_focus_area_id,
      province_id: fx.province,
      area_label: 'Test area',
      status: 'active',
      start_date: '2026-01-01',
      is_example: true,
      ...extra,
    })
    .returning('id');
  return p.id;
}
async function insertReport(projectId) {
  const id = randomUUID();
  await db('field_reports').insert({
    id,
    project_id: projectId,
    entry_type: 'visit',
    submitted_by: fx.field1,
    device_created_at: new Date('2026-11-01T01:00:00Z'),
    visit_date: '2026-11-01',
    gps_status: 'skipped',
    client_app_version: 'test',
    is_example: true,
  });
  return id;
}
async function insertConsent(extra = {}) {
  const [c] = await db('consent_records')
    .insert({ consenter_name: 'Test Person', relationship: 'self', subject_kind: 'adult', allows_photo: true, allows_story: true, method: 'signed_paper', obtained_by: admin.id, obtained_at: new Date('2026-10-01T00:00:00Z'), is_example: true, ...extra })
    .returning('id');
  return c.id;
}

// One row in nearly every table, built once for the file. The CASES below refer to
// these ids, so the per-table tests can run in any order among themselves.
before(async () => {
  [admin, editor, viewer, field] = await Promise.all([session(['admin']), session(['editor']), session(['viewer']), session(['field'])]);
  fx.roles = Object.fromEntries((await db('roles').select('key', 'id')).map((r) => [r.key, r.id]));
  fx.pillars = await db('pillars').orderBy('id').pluck('id');
  fx.focusArea = (await db('focus_areas').orderBy('id').first('id')).id;
  fx.province = (await db('provinces').orderBy('id').first('id')).id;
  fx.schoolType = await db('project_types').where('name', 'like', 'School%').first('id', 'default_focus_area_id');
  fx.metrics = Object.fromEntries((await db('metric_definitions').select('key', 'id')).map((r) => [r.key, r.id]));
  fx.field1 = (await signedInCookie(['field'])).id;
  fx.field2 = (await signedInCookie(['field'])).id;
  fx.person = (await signedInCookie(['viewer'])).id;
  fx.person2 = (await signedInCookie(['viewer'])).id;

  fx.projA = await insertProject('Data test project A', { public_lat: -9.43, public_lon: 159.95 });
  // B has a map point: its pin's card is saved through the pin editor (§9.5 rule 3).
  fx.projB = await insertProject('Data test project B', { public_lat: -8.5, public_lon: 160.7 });
  fx.projC = await insertProject('Data test project C');

  const [rule] = await db('project_checkin_rules').insert({ project_id: fx.projA, name: 'Monthly visit', entry_type: 'visit', schedule: 'monthly', start_date: '2026-01-01' }).returning('id');
  const [rule2] = await db('project_checkin_rules').insert({ project_id: fx.projA, name: 'Yearly count', entry_type: 'visit', schedule: 'yearly', start_date: '2026-01-01' }).returning('id');
  fx.rule = rule.id;
  fx.rule2 = rule2.id;
  [fx.checkin1, fx.checkin2] = (await db('checkins').insert([{ rule_id: rule.id, due_date: '2027-02-01' }, { rule_id: rule.id, due_date: '2027-03-01' }]).returning('id')).map((r) => r.id);
  const [tr] = await db('checkin_template_rules').insert({ project_type_id: fx.schoolType.id, name: 'Template visit', entry_type: 'visit', schedule: 'monthly' }).returning('id');
  fx.templateRule = tr.id;

  fx.report1 = await insertReport(fx.projA);
  fx.report2 = await insertReport(fx.projA);
  fx.report3 = await insertReport(fx.projA);
  // A check-in the phone ticked (the Data screen doesn't add these, §21.1 #5).
  await db('field_report_checkins').insert({ report_id: fx.report2, checkin_id: fx.checkin1 });
  await db('field_report_revisions').insert({ report_id: fx.report1, version: 1, source: 'staff', base_version: 0, snapshot: JSON.stringify({ note: null }), created_by: admin.id });

  fx.consentStory = await insertConsent();
  fx.consentPhoto = await insertConsent({ allows_story: false });
  fx.siteImage = await insertMedia({ kind: 'site_image', mime_type: 'image/jpeg', width: 800, height: 600, alt_text: 'Test picture' });
  fx.fieldPhoto = await insertMedia({ kind: 'field_photo', mime_type: 'image/jpeg', width: 800, height: 600, review_status: 'pending' });
  fx.pdf = await insertMedia({ kind: 'document', mime_type: 'application/pdf' });
  fx.file1 = await insertMedia({ kind: 'document', mime_type: 'application/pdf' });
  fx.file2 = await insertMedia({ kind: 'document', mime_type: 'application/pdf' });

  const [story] = await db('stories').insert({ project_id: fx.projA, consent_record_id: fx.consentStory, status: 'draft', is_example: true }).returning('id');
  fx.story = story.id;
  const [bp] = await db('business_profiles').insert({ project_id: fx.projB, slug: `bp-${randomBytes(3).toString('hex')}`, started_on: '2026-01-01' }).returning('id');
  fx.profile = bp.id;
  const [pin] = await db('map_pins').insert({ project_id: fx.projB, status: 'draft', tour_order: 99, is_example: true }).returning('id');
  fx.pin = pin.id;
  // Two tags of the test's own for the project_tag_links case (the seeded ones may already be linked).
  [fx.tagA, fx.tagB] = (await db('project_tags').insert([{ name: 'Data tag A', slug: 'data-tag-a' }, { name: 'Data tag B', slug: 'data-tag-b' }]).returning('id')).map((r) => r.id);

  fx.textBlock = (await db('content_blocks').where({ block_type: 'text' }).orderBy('id').first('id')).id;
  fx.list = (await db('content_lists').orderBy('id').first('id')).id;

  const [rec] = await db('crm_records').insert({ display_name: 'Test Foundation', record_kind: 'organization', relationship_type: 'funder', country_code: 'US', is_example: true }).returning('id');
  fx.record = rec.id;
  const [contact] = await db('crm_contacts').insert({ record_id: rec.id, name: 'Lead Contact', email: `lead-${randomBytes(3).toString('hex')}@example.org` }).returning('id');
  fx.contact = contact.id;
  fx.inquiryType = (await db('inquiry_types').where({ key: 'funder' }).first('id')).id;
  const [inq] = await db('inquiries')
    .insert({ record_id: rec.id, contact_id: contact.id, inquiry_type_id: fx.inquiryType, country_code: 'US', message: 'Hello', consent_to_contact: true, source_page: '/contact', is_example: true })
    .returning('id');
  fx.inquiry = inq.id;
  fx.supportTypes = await db('support_types').orderBy('id').pluck('id');

  const [problem] = await db('open_problems').insert({ slug: 'data-problem', title: 'Data problem', summary: 'S', details: 'D', pillar_id: fx.pillars[0], is_example: true }).returning('id');
  fx.problem = problem.id;
  const [criterion] = await db('rubric_criteria').insert({ problem_id: problem.id, name: 'Impact', weight: 1 }).returning('id');
  fx.criterion = criterion.id;
  const application = (team) => ({
    problem_id: problem.id,
    record_id: rec.id,
    contact_id: contact.id,
    team_name: team,
    university_name: 'Test University',
    program: 'IS',
    team_size: 4,
    proposal_summary: 'We will help.',
    requested_amount_usd: 500,
    proposed_start: '2027-01-01',
    proposed_end: '2027-06-01',
    access_token_hash: sha(),
    access_token_expires_at: new Date('2027-12-01T00:00:00Z'),
    is_example: true,
  });
  [fx.application, fx.application2] = (await db('applications').insert([application('Team one'), application('Team two')]).returning('id')).map((r) => r.id);
  const [review] = await db('application_reviews').insert({ application_id: fx.application, reviewer_id: admin.id }).returning('id');
  fx.review = review.id;
  const [ms] = await db('milestones').insert({ application_id: fx.application, seq: 1, title: 'First step', due_date: '2027-02-01', amount_usd: 100 }).returning('id');
  fx.milestone = ms.id;
  const [ms2] = await db('milestones').insert({ application_id: fx.application, seq: 2, title: 'Second step', due_date: '2027-03-01', amount_usd: 100 }).returning('id');
  fx.milestone2 = ms2.id;
  const [pr] = await db('progress_reports').insert({ milestone_id: ms2.id, body: 'Done.' }).returning('id');
  fx.progressReport = pr.id;

  const [code] = await db('mfa_recovery_codes').insert({ user_id: fx.person2, code_hash: sha() }).returning('id');
  fx.recoveryCode = code.id;
  const [mail] = await db('email_log').insert({ to_email: 'someone@example.org', template_key: 'test', subject: 'Test email' }).returning('id');
  fx.email = mail.id;
  fx.invite = (await users.createInvite({ email: `invitee-${randomBytes(3).toString('hex')}@example.org`, roles: ['viewer'] }, null)).inviteId;
  fx.inviteRole = await db('invite_roles').first('invite_id', 'role_id');
  fx.audit = (await db('audit_log').orderBy('id').first('id')).id;
  // The redesign's tables (2026-12-02): rows the system or the field app writes.
  const helpRow = (n) => ({ id: randomUUID(), user_id: fx.field1, message: `Help message ${n}`, device_created_at: new Date(), client_app_version: 'test' });
  const [help1] = await db('field_help_messages').insert(helpRow(1)).returning('id');
  fx.helpMessage = help1.id;
  const [help2] = await db('field_help_messages').insert(helpRow(2)).returning('id');
  const [reply] = await db('field_help_replies').insert({ message_id: help2.id, author_id: admin.id, body: 'We sent a new link.' }).returning('id');
  fx.helpReply = reply.id;
  await db('page_view_counts').insert({ path: '/about', day: '2026-11-30', views: 3 });
  await db('aws_cost_cache').insert({ month: '2026-11-01', service: 'Amazon RDS', amount: '12.3400', fetched_at: new Date() });
  const [fetch] = await db('aws_cost_fetches').insert({ kind: 'scheduled', outcome: 'not_connected' }).returning('id');
  fx.costFetch = fetch.id;
  // Final polish (D10): rows for the read-only tables the lanes fill.
  fx.follower = (await db('project_followers').insert({ project_id: fx.projA, contact_id: fx.contact }).returning('id'))[0].id;
  fx.suppression = (await db('email_suppressions').insert({ email_hash: 'a'.repeat(64), category: 'news', source: 'staff' }).returning('id'))[0].id;
  fx.quarterlyReport = (await db('quarterly_reports').insert({ period_start: '2026-10-01', period_end: '2026-12-31', title: 'Q4 2026 (October to December)' }).returning('id'))[0].id;
  fx.aiRequest = (await db('ai_requests').insert({ purpose: 'quarterly_report', report_id: fx.quarterlyReport, status: 'ok' }).returning('id'))[0].id;
  await db('share_click_counts').insert({ day: '2026-11-30', platform: 'whatsapp', clicks: 3 });
});

// ---------------------------------------------------------------------------------
// What each table is exercised with: a new row (create), a change (update), or the
// existing row to use when the table doesn't add rows here. `soft` says the row stays
// after Delete (a withdrawal, a disabled account…).

const CASES = {
  users: () => ({ existing: String(fx.person), update: { display_name: 'Renamed person' }, soft: true }),
  user_preferences: () => ({ create: { user_id: fx.person, field_language: 'pis' }, update: { admin_text_size: 'large' } }),
  roles: () => ({ existing: String(fx.roles.viewer), update: { label: 'Viewer (read only)' } }),
  user_roles: () => ({ create: { user_id: fx.person2, role_id: fx.roles.editor }, update: { role_id: fx.roles.field } }),
  // Only ending a link sooner is offered (a later time would reopen it).
  invites: () => ({ existing: String(fx.invite), update: { expires_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString() }, soft: true }),
  invite_roles: () => ({ existing: `${fx.inviteRole.invite_id},${fx.inviteRole.role_id}` }),
  mfa_recovery_codes: () => ({ existing: String(fx.recoveryCode) }),
  session: () => ({}),
  pillars: () => ({ create: { key: 'test_pillar', name: 'Test pillar', page_slug: 'test-pillar', sort_order: 9 }, update: { name: 'Test pillar, renamed' } }),
  focus_areas: () => ({ create: { key: 'test_focus', name: 'Test focus', pillar_id: fx.pillars[0] }, update: { name: 'Test focus, renamed' } }),
  provinces: () => ({ create: { name: 'Test province' }, update: { name: 'Test province, renamed' } }),
  countries: () => ({ create: { code: 'ZZ', name: 'Testland' }, update: { name: 'Testland, renamed' } }),
  project_types: () => ({ create: { name: 'Test type', default_focus_area_id: fx.focusArea, sort_order: 50 }, update: { name: 'Test type, renamed' } }),
  inquiry_types: () => ({ create: { key: 'test_kind', label: 'Test kind' }, update: { label: 'Test kind, renamed' } }),
  support_types: () => ({ create: { key: 'test_support', label: 'Test support' }, update: { label: 'Test support, renamed' } }),
  giving_ranges: () => ({ create: { label: 'Test range' }, update: { label: 'Test range, renamed' } }),
  holidays: () => ({ create: { date: '2026-12-25', country_code: 'US', name: 'Christmas Day' }, update: { name: 'Christmas' } }),
  projects: () => ({
    create: {
      name: 'Data screen project',
      project_type_id: fx.schoolType.id,
      focus_area_id: fx.schoolType.default_focus_area_id,
      province_id: fx.province,
      area_label: 'Honiara area',
      start_date: '2026-01-05',
      is_example: true,
      version: { summary: 'A first summary.' },
    },
    update: { area_label: 'Auki area', version: { goals: 'Some goals.' } },
  }),
  project_versions: () => ({ create: { project_id: fx.projA, summary: 'Summary from the Data screen', change_note: 'Test' } }),
  project_assignments: () => ({ create: { project_id: fx.projA, user_id: fx.field1 }, update: { user_id: fx.field2 } }),
  project_tags: () => ({ create: { name: 'Test tag', slug: 'test-tag', sort_order: 9 }, update: { name: 'Test tag, renamed' } }),
  project_tag_links: () => ({ create: { project_id: fx.projC, tag_id: fx.tagA }, update: { tag_id: fx.tagB } }),
  business_profiles: () => ({
    create: { project_id: fx.projC, slug: 'data-screen-bakery', started_on: '2026-03-01', stage: 'training', version: { name: 'Data bakery', what_it_does: 'Bakes.' } },
    update: { stage: 'operating', version: { what_it_does: 'Bakes bread.' } },
  }),
  business_profile_versions: () => ({ create: { business_profile_id: fx.profile, name: 'Profile name' } }),
  checkin_template_rules: () => ({ create: { project_type_id: fx.schoolType.id, name: 'Data template check', entry_type: 'visit', schedule: 'monthly' }, update: { name: 'Data template check, renamed', photos_required: 1 } }),
  checkin_template_rule_metrics: () => ({ create: { rule_id: fx.templateRule, metric_definition_id: fx.metrics.attendance }, update: { metric_definition_id: fx.metrics.hours_worked } }),
  project_checkin_rules: () => ({ create: { project_id: fx.projA, name: 'Data rule', entry_type: 'visit', schedule: 'once' }, update: { name: 'Data rule, renamed' } }),
  project_checkin_rule_metrics: () => ({ create: { rule_id: fx.rule2, metric_definition_id: fx.metrics.attendance }, update: { metric_definition_id: fx.metrics.hours_worked } }),
  project_indicators: () => ({ create: { project_id: fx.projA, metric_definition_id: fx.metrics.attendance, required: true, sort_order: 10 }, update: { sort_order: 20 } }),
  project_indicator_website_off: () => ({ create: { project_id: fx.projA, metric_definition_id: fx.metrics.attendance } }),
  checkins: () => ({ create: { rule_id: fx.rule, due_date: '2027-05-01' }, update: { skipped_reason: 'School holiday' } }),
  metric_definitions: () => ({
    create: { unit: 'trees', value_type: 'integer', aggregation: 'sum', period: 'all_time', version: { label: 'Trees planted', definition_text: 'Each tree planted.' } },
    update: { unit: 'saplings', version: { dedupe_rule_text: 'Counted once.' } },
  }),
  metric_definition_versions: () => ({ create: { metric_definition_id: fx.metrics.attendance, label: 'Attendance', definition_text: 'Children present on the day.' } }),
  field_reports: () => ({
    // Refused: entries come from the field app (a made-up one could be approved by its maker).
    create: { project_id: fx.projA, entry_type: 'visit', submitted_by: fx.field1, device_created_at: '2026-11-02T01:00:00Z', visit_date: '2026-11-02', gps_status: 'skipped', client_app_version: 'test' },
    existing: fx.report3,
    update: { note: 'Edited on the Data screen' },
    soft: true,
    reason: 'Sent twice by mistake',
  }),
  field_report_checkins: () => ({
    create: { report_id: fx.report1, checkin_id: fx.checkin2 },
    existing: `${fx.report2},${fx.checkin1}`,
    update: { checkin_id: fx.checkin2 },
    reason: 'The other entry covers it',
  }),
  field_metric_values: () => ({ create: { report_id: fx.report1, metric_definition_id: fx.metrics.attendance, value: '12' }, update: { value: '15' } }),
  field_help_messages: () => ({
    create: { user_id: fx.field1, message: 'Made up', device_created_at: '2026-11-02T01:00:00Z', client_app_version: 'test' },
    existing: fx.helpMessage,
    update: { status: 'answered', answered_at: new Date().toISOString() },
  }),
  field_help_replies: () => ({ existing: String(fx.helpReply), update: { body: 'Changed' } }),
  field_report_revisions: async () => ({ existing: String((await db('field_report_revisions').orderBy('id').first('id')).id) }),
  consent_records: () => ({
    create: { consenter_name: 'Mere Example', relationship: 'self', subject_kind: 'adult', allows_photo: true, method: 'signed_paper', obtained_at: '2026-11-01T10:00' },
    update: { language: 'Pijin' },
    soft: true,
    reason: 'Asked in person on a visit',
  }),
  stories: () => ({ create: { project_id: fx.projA, consent_record_id: fx.consentStory, version: { title: 'A day at the school', body: 'Story text.' } }, update: { version: { body: 'Changed story text.' } }, soft: true }),
  story_versions: () => ({ create: { story_id: fx.story, title: 'Second title', body: 'Second body' } }),
  media: () => ({ existing: fx.siteImage, update: { alt_text: 'A new description' }, soft: true }),
  media_blobs: () => ({}),
  media_consents: () => ({ create: { media_id: fx.fieldPhoto, consent_record_id: fx.consentPhoto }, update: { consent_record_id: fx.consentStory } }),
  public_documents: () => ({ create: { title: 'Annual report', category: 'annual_report', media_id: fx.pdf, period_label: '2026' }, update: { title: 'Annual report 2026', is_published: true } }),
  content_blocks: () => ({ existing: String(fx.textBlock), update: { version: { text_value: 'Words from the Data screen' } } }),
  content_versions: () => ({ create: { block_id: fx.textBlock, text_value: 'Another draft' } }),
  content_lists: () => ({ existing: String(fx.list) }),
  content_list_items: () => ({ create: { list_id: fx.list }, update: { sort_order: 7 }, soft: true }),
  settings: () => ({ existing: 'field_upcoming_days', update: { value: 21 } }),
  map_pins: () => ({ create: { project_id: fx.projA, version: { card_text: 'Lessons under the trees', art_key: 'solar' } }, update: { is_example: true, version: { card_text: 'Lessons every day' } }, soft: true }),
  map_pin_versions: () => ({ create: { map_pin_id: fx.pin, card_text: 'Card text', art_key: 'tank' } }),
  // Contacts and their addresses are changed in Inquiries → Contacts only (view-only
  // here); deleting a contact here is the same privacy delete.
  crm_records: async () => {
    const [r] = await db('crm_records').insert({ display_name: 'Data Disposable Org', record_kind: 'organization', relationship_type: 'funder', country_code: 'US' }).returning('id');
    return { existing: String(r.id), create: { display_name: 'Data Org', record_kind: 'organization', relationship_type: 'funder', country_code: 'US' }, update: { status: 'contacted' } };
  },
  crm_contacts: () => ({ existing: String(fx.contact), create: { record_id: fx.record, name: 'Ann Example', email: 'ann.data@example.org' }, update: { phone: '+1 555 0100' } }),
  crm_contact_emails: async () => {
    const [e] = await db('crm_contact_emails').insert({ record_id: fx.record, email: `second-${process.pid}.data@example.org` }).returning('id');
    return { existing: String(e.id), create: { record_id: fx.record, email: 'second.data@example.org' }, update: { is_primary: true } };
  },
  crm_contact_phones: async () => {
    const [p] = await db('crm_contact_phones').insert({ record_id: fx.record, phone: '+677 555 0101' }).returning('id');
    return { existing: String(p.id), create: { record_id: fx.record, phone: '+677 555 0101' }, update: { is_primary: true } };
  },
  inquiries: () => ({
    create: { record_id: fx.record, contact_id: fx.contact, inquiry_type_id: fx.inquiryType, country_code: 'US', message: 'We would like to help.', consent_to_contact: true, source_page: '/contact' },
    update: { newsletter_opt_in: true },
  }),
  inquiry_pillars: () => ({ create: { inquiry_id: fx.inquiry, pillar_id: fx.pillars[0] }, update: { pillar_id: fx.pillars[1] } }),
  inquiry_support_types: () => ({ create: { inquiry_id: fx.inquiry, support_type_id: fx.supportTypes[0] }, update: { support_type_id: fx.supportTypes[1] } }),
  crm_notes: () => ({ create: { record_id: fx.record, kind: 'note', body: 'Called them.' }, update: { body: 'Called them back.' } }),
  open_problems: () => ({ create: { slug: 'test-problem', title: 'Test problem', summary: 'Short.', details: 'Long.', pillar_id: fx.pillars[0] }, update: { status: 'closed' } }),
  rubric_criteria: () => ({ create: { problem_id: fx.problem, name: 'Feasibility', weight: '1.5' }, update: { max_score: 10 } }),
  applications: () => ({ existing: String(fx.application2), update: { team_name: 'Team two, renamed' } }),
  application_files: () => ({ create: { application_id: fx.application, media_id: fx.file1 }, update: { media_id: fx.file2 } }),
  application_reviews: () => ({ create: { application_id: fx.application, reviewer_id: editor.id }, update: { recommendation: 'fund', overall_comment: 'Strong.' } }),
  review_scores: () => ({ create: { review_id: fx.review, criterion_id: fx.criterion, score: 4 }, update: { score: 5 } }),
  milestones: () => ({ create: { application_id: fx.application, seq: 3, title: 'Third step', due_date: '2027-04-01', amount_usd: '250' }, update: { status: 'approved' } }),
  progress_reports: () => ({ create: { milestone_id: fx.milestone, body: 'Halfway there.' }, update: { status: 'accepted' } }),
  progress_report_files: () => ({ create: { progress_report_id: fx.progressReport, media_id: fx.file1 }, update: { media_id: fx.file2 } }),
  audit_log: () => ({ existing: String(fx.audit) }),
  email_log: () => ({ existing: String(fx.email) }),
  page_view_counts: () => ({ existing: '/about,2026-11-30' }),
  aws_cost_cache: () => ({ existing: '2026-11-01,Amazon RDS' }),
  aws_cost_fetches: () => ({ existing: String(fx.costFetch) }),
  // Final polish (D10): hidden or read-only here.
  field_help_reply_drafts: () => ({}),
  project_followers: () => ({ existing: String(fx.follower) }),
  email_suppressions: () => ({ existing: String(fx.suppression) }),
  quarterly_reports: () => ({ existing: String(fx.quarterlyReport) }),
  ai_requests: () => ({ existing: String(fx.aiRequest) }),
  share_click_counts: () => ({}),
};

// Every Data screen write must leave a data.* row in the activity history, by this
// admin. A missing row means a write went around the audit (§9.14).
async function audited(action, table, key) {
  const row = await db('audit_log').where({ action, entity_type: table, entity_id: key }).orderBy('id', 'desc').first('id', 'actor_user_id');
  assert.ok(row, `${action} is in the activity history for ${table} ${key}`);
  assert.equal(row.actor_user_id, admin.id);
}

// A documented refusal: 405 not_offered with a sentence a person can act on (more than
// 20 characters), never a bare error.
const refused = (res, what) => {
  assert.equal(res.status, 405, `${what}: ${res.status} ${JSON.stringify(res.body)}`);
  assert.equal(res.body.error.code, 'not_offered');
  assert.ok(res.body.error.message.length > 20, 'the refusal says why');
};

// ---------------------------------------------------------------------------------

// The descriptors are hand-written, so these tests keep them honest against the live
// schema (information_schema and pg_constraint): a new migration that adds a table or
// column, or a CHECK list that changes, fails here until tables.js is updated.
describe('tables.js describes the whole database (§9.14)', () => {
  test('every table and every column, and nothing that is not there', async () => {
    const rows = await db('information_schema.columns')
      .where({ table_schema: 'public' })
      .whereIn('table_name', db('information_schema.tables').where({ table_schema: 'public', table_type: 'BASE TABLE' }).select('table_name'))
      .select('table_name', 'column_name', 'is_nullable', 'column_default', 'is_identity');
    const byTable = new Map();
    for (const r of rows) {
      if (!byTable.has(r.table_name)) byTable.set(r.table_name, []);
      byTable.get(r.table_name).push(r);
    }
    assert.deepEqual([...byTable.keys()].sort(), TABLES.map((t) => t.name).sort(), 'one descriptor per table');
    for (const t of TABLES) {
      const dbCols = byTable.get(t.name);
      assert.deepEqual(t.columns.map((c) => c.name).sort(), dbCols.map((c) => c.column_name).sort(), `${t.name}: columns`);
      for (const r of dbCols) {
        const c = t.columnsByName.get(r.column_name);
        const mustHave = r.is_nullable === 'NO' && r.column_default === null && r.is_identity !== 'YES';
        if (mustHave && !c.readOnly && c.type !== 'secret' && c.type !== 'boolean') assert.ok(c.required, `${t.name}.${c.name} is marked required`);
        if (c.required) assert.equal(r.is_nullable, 'NO', `${t.name}.${c.name} is required only when the database requires it`);
      }
    }
  });

  test('every choice offers exactly the values its column’s CHECK allows (check-in rules have no “Photos only”)', async () => {
    const rows = (await db.raw(`select conrelid::regclass::text as t, pg_get_constraintdef(oid) as def from pg_constraint where contype = 'c' and connamespace = 'public'::regnamespace`)).rows;
    let compared = 0;
    for (const t of TABLES) {
      for (const c of t.columns.filter((x) => x.type === 'choice')) {
        const re = new RegExp(`^CHECK \\(\\(${c.name} = ANY \\(ARRAY\\[(.*)\\]\\)\\)\\)$`);
        const m = rows.filter((r) => r.t === t.name).map((r) => re.exec(r.def)).find(Boolean);
        if (!m) continue; // no one-column list CHECK (a yes/no/empty choice on a boolean)
        const allowed = [...m[1].matchAll(/'([^']*)'::/g)].map((x) => x[1]).sort();
        assert.deepEqual(c.options.map(([v]) => v).sort(), allowed, `${t.name}.${c.name}`);
        compared += 1;
      }
    }
    assert.ok(compared > 30, `compared ${compared} choices`);
    assert.ok(!TABLES_BY_NAME.get('project_checkin_rules').columnsByName.get('entry_type').options.some(([v]) => v === 'photos'));
    assert.ok(TABLES_BY_NAME.get('field_reports').columnsByName.get('entry_type').options.some(([v]) => v === 'photos'));
  });

  test('every action is offered or has a written reason', () => {
    for (const t of TABLES) {
      for (const [action, v] of Object.entries(t.actions)) {
        assert.ok(v === true || (typeof v === 'string' && v.length > 20), `${t.name}.${action}`);
      }
      assert.ok(CASES[t.name], `the test exercises ${t.name}`);
    }
  });

  test('final polish (D10): unsent help replies are hidden; the five new record tables are read-only', async () => {
    for (const url of ['/api/admin/data/field_help_reply_drafts', `/api/admin/data/field_help_reply_drafts/${fx.helpMessage},${admin.id}`]) {
      const res = await api(admin, 'get', url);
      refused(res, url);
      assert.match(res.body.error.message, /private to the person writing them/);
    }
    for (const t of ['project_followers', 'email_suppressions', 'quarterly_reports', 'ai_requests', 'share_click_counts']) {
      for (const a of ['create', 'update', 'delete']) assert.notEqual(TABLES_BY_NAME.get(t).actions[a], true, `${t} ${a}`);
    }
    const follower = await api(admin, 'patch', `/api/admin/data/project_followers/${fx.follower}`).send({ stopped_at: new Date().toISOString() });
    refused(follower, 'project_followers update');
    const gone = await api(admin, 'delete', `/api/admin/data/email_suppressions/${fx.suppression}`).send({});
    refused(gone, 'email_suppressions delete');
    assert.ok(await db('email_suppressions').where({ id: fx.suppression }).first('id'), 'the suppression is still there');
  });

  test('LE C.1 #20: the retired require_publish_approval setting is never listed, opened or changed', async () => {
    assert.ok(await db('settings').where({ key: 'require_publish_approval' }).first('key'), 'the row is still in the database');
    const list = await api(admin, 'get', '/api/admin/data/settings?q=require_publish').expect(200);
    assert.equal(JSON.stringify(list.body).includes('require_publish_approval'), false);
    await api(admin, 'get', '/api/admin/data/settings/require_publish_approval').expect(404);
    await api(admin, 'patch', '/api/admin/data/settings/require_publish_approval').send({ value: 'true' }).expect(404);
    const page = await get(admin, '/admin/data/settings').expect(200);
    assert.doesNotMatch(page.text, /require_publish_approval/);
  });

  test('the §9.14 documented exceptions', () => {
    for (const a of ['create', 'update', 'delete']) assert.notEqual(TABLES_BY_NAME.get('audit_log').actions[a], true, `audit_log ${a}`);
    assert.equal(TABLES_BY_NAME.get('audit_log').actions.list, true);
    for (const a of ['list', 'view', 'create', 'update', 'delete']) {
      assert.notEqual(TABLES_BY_NAME.get('session').actions[a], true, `session ${a}`);
      assert.notEqual(TABLES_BY_NAME.get('media_blobs').actions[a], true, `media_blobs ${a}`);
    }
    for (const [table, col] of [
      ['users', 'password_hash'],
      ['users', 'mfa_secret_enc'],
      ['users', 'mfa_last_step'],
      ['invites', 'token_hash'],
      ['mfa_recovery_codes', 'code_hash'],
      ['applications', 'access_token_hash'],
    ]) {
      assert.equal(TABLES_BY_NAME.get(table).columnsByName.get(col).type, 'secret', `${table}.${col} is never shown`);
    }
  });
});

// Access: the table editor is for admins only, every request needs CSRF and a
// same-site Origin, and every table (reading included) needs a sign-in code from the
// last 15 minutes, because the Data screen can read and change anything.
describe('who may use it (§4)', () => {
  test('editors, viewers and field staff get 403 everywhere', async () => {
    for (const who of [editor, viewer, field]) {
      await get(who, '/api/admin/data').expect(403);
      await get(who, '/api/admin/data/pillars').expect(403);
      await get(who, `/api/admin/data/pillars/${fx.pillars[0]}`).expect(403);
      await api(who, 'post', '/api/admin/data/provinces').send({ name: 'Nope' }).expect(403);
      await api(who, 'patch', `/api/admin/data/pillars/${fx.pillars[0]}`).send({ name: 'Nope' }).expect(403);
      await api(who, 'delete', `/api/admin/data/provinces/${fx.province}`).send({}).expect(403);
      await get(who, '/admin/data/tables').expect(403);
      // Data insights (brief 2.9) are for admins and View only (a Website editor opens only
      // the Website since R23); the table editor is admins' alone.
      await get(who, '/admin/data').expect(who === viewer ? 200 : 403);
      await get(who, '/admin/data/pillars').expect(403);
      await form(who, '/admin/data/provinces', { _csrf: who.csrf, name: 'Nope' }).expect(403);
    }
    assert.equal(await db('provinces').where({ name: 'Nope' }).first('id'), undefined);
    assert.notEqual((await db('pillars').where({ id: fx.pillars[0] }).first('name')).name, 'Nope');
  });

  test('signed out: 401 for the API, the sign-in page for screens', async () => {
    await request.get('/api/admin/data/pillars').expect(401);
    const res = await request.get('/admin/data').expect(303);
    assert.match(res.headers.location, /^\/login/);
    const tables = await request.get('/admin/data/tables').expect(303);
    assert.match(tables.headers.location, /^\/login/);
  });

  test('a change without the CSRF token is refused', async () => {
    await request.post('/api/admin/data/provinces').set('Cookie', admin.cookie).send({ name: 'No token' }).expect(403);
    await request.post('/api/admin/data/provinces').set('Cookie', admin.cookie).set('X-CSRF-Token', admin.csrf).set('Origin', 'https://evil.example').send({ name: 'Cross site' }).expect(403);
    assert.equal(await db('provinces').whereIn('name', ['No token', 'Cross site']).first('id'), undefined);
  });

  test('every table, reading included, wants a sign-in code from the last 15 minutes; the list of tables does not', async () => {
    const stale = await session(['admin']);
    await db('session')
      .whereRaw("sess->>'userId' = ?", [String(stale.id)])
      .update({ sess: db.raw("jsonb_set(sess::jsonb, '{mfaAt}', to_jsonb(?::bigint))::json", [Date.now() - 60 * 60 * 1000]) });
    // Personal tables and plain reference tables alike, on the API and the screens.
    for (const path of ['/api/admin/data/crm_records', '/api/admin/data/users', '/api/admin/data/audit_log', '/api/admin/data/provinces', `/api/admin/data/pillars/${fx.pillars[0]}`, '/api/admin/data/users?pick=1']) {
      const res = await get(stale, path);
      assert.equal(res.status, 403, path);
      assert.equal(res.body.error.code, 'mfa_required', path);
      assert.equal(JSON.stringify(res.body).includes('@'), false, `${path} shows no address`);
    }
    for (const path of ['/admin/data/crm_records', '/admin/data/users', `/admin/data/pillars/${fx.pillars[0]}`]) {
      const page = await get(stale, path);
      assert.equal(page.status, 303, path);
      assert.equal(page.headers.location, `/mfa?next=${encodeURIComponent(path)}`);
    }
    const added = await api(stale, 'post', '/api/admin/data/provinces').send({ name: 'Stale and refused' });
    assert.equal(added.status, 403);
    assert.equal(await db('provinces').where({ name: 'Stale and refused' }).first('id'), undefined);
    // The list of tables (names and counts only) still opens.
    await get(stale, '/api/admin/data').expect(200);
    await get(stale, '/admin/data/tables').expect(200);
    // A fresh code opens them again.
    await get(admin, '/api/admin/data/crm_records').expect(200);
    await get(admin, '/admin/data/crm_records').expect(200);
  });

  test('sign-in tables want a sign-in code from the last 15 minutes (§15)', async () => {
    const stale = await session(['admin']);
    await db('session')
      .whereRaw("sess->>'userId' = ?", [String(stale.id)])
      .update({ sess: db.raw("jsonb_set(sess::jsonb, '{mfaAt}', to_jsonb(?::bigint))::json", [Date.now() - 60 * 60 * 1000]) });
    const res = await api(stale, 'post', '/api/admin/data/user_roles').send({ user_id: fx.person2, role_id: fx.roles.viewer });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'mfa_required');
    const page = await get(stale, '/admin/data/user_roles/new');
    assert.equal(page.status, 303);
    assert.match(page.headers.location, /^\/mfa\?next=/);
    // Reading asks too, and so do other tables (see the test above).
    assert.equal((await get(stale, '/api/admin/data/user_roles')).status, 403);
    // BB-5: Settings hold require_mfa_for_field, so a stale session can't turn it off.
    assert.equal(TABLES_BY_NAME.get('settings').sensitive, true);
    const before = (await db('settings').where({ key: 'require_mfa_for_field' }).first('value'))?.value;
    const off = await api(stale, 'patch', '/api/admin/data/settings/require_mfa_for_field').send({ value: false });
    assert.equal(off.status, 403);
    assert.equal(off.body.error.code, 'mfa_required');
    const edit = await get(stale, '/admin/data/settings/require_mfa_for_field/edit');
    assert.equal(edit.status, 303);
    assert.match(edit.headers.location, /^\/mfa\?next=/);
    assert.deepEqual((await db('settings').where({ key: 'require_mfa_for_field' }).first('value'))?.value, before, 'unchanged');
  });
});

// One generated test per table. For each action the descriptor offers, the API call
// must succeed and be audited; for each it does not, both the API and the screen must
// refuse with the written reason. `soft` cases check that Delete keeps the row (a
// withdrawal, a disabled account) instead of removing it.
describe('every table: list, view, create, update, delete or its documented reason (§21.1 #12)', () => {
  for (const t of TABLES) {
    test(t.name, async () => {
      const c = await CASES[t.name]();
      const base = `/api/admin/data/${t.name}`;

      // List and view (the API and the screens).
      if (t.actions.list === true) {
        const list = await get(admin, base).expect(200);
        assert.ok(Array.isArray(list.body.rows));
        await get(admin, `/admin/data/${t.name}`).expect(200);
      } else {
        refused(await get(admin, base), `${t.name} list`);
        const page = await get(admin, `/admin/data/${t.name}`).expect(200);
        assert.match(decode(page.text), /You can’t see these here/);
      }

      // Create, or the existing row to work on.
      let key = c.existing ?? null;
      if (t.actions.create === true) {
        const res = await api(admin, 'post', base).send(c.create);
        assert.equal(res.status, 201, `${t.name} create: ${JSON.stringify(res.body)}`);
        key = res.body.key;
        await audited('data.create', t.name, key);
        for (const [col, v] of Object.entries(c.create)) {
          if (col === 'version' || typeof v === 'object') continue;
          const got = res.body.values[col];
          if (col.endsWith('_at') && typeof v === 'string') continue; // shown in the staff time zone
          if (typeof got === 'string' && /^\d+(\.\d+)?$/.test(got)) assert.equal(Number(got), Number(v), `${t.name}.${col}`);
          else assert.equal(String(got), String(v), `${t.name}.${col}`);
        }
      } else {
        refused(await api(admin, 'post', base).send(c.create ?? { anything: 1 }), `${t.name} create`);
        await get(admin, `/admin/data/${t.name}/new`).expect(200);
        assert.equal((await form(admin, `/admin/data/${t.name}`, { _csrf: admin.csrf })).status, 405, `${t.name} create page`);
      }
      if (t.actions.view !== true) {
        refused(await get(admin, `${base}/x`), `${t.name} view`);
        refused(await api(admin, 'patch', `${base}/x`).send({}), `${t.name} update`);
        refused(await api(admin, 'delete', `${base}/x`).send({}), `${t.name} delete`);
        return;
      }
      assert.ok(key, `${t.name}: a row to work on`);
      const row = await get(admin, `${base}/${enc(key)}`);
      assert.equal(row.status, 200, `${t.name} view: ${JSON.stringify(row.body)}`);
      for (const col of t.columns.filter((x) => x.type === 'secret')) assert.ok(!Object.hasOwn(row.body.values, col.name), `${t.name}.${col.name} is never sent`);
      await get(admin, `/admin/data/${t.name}/${enc(key)}`).expect(200);

      // Update.
      if (t.actions.update === true) {
        await get(admin, `/admin/data/${t.name}/${enc(key)}/edit`).expect(200);
        const res = await api(admin, 'patch', `${base}/${enc(key)}`).send(c.update);
        assert.equal(res.status, 200, `${t.name} update: ${JSON.stringify(res.body)}`);
        assert.equal(res.body.changed, true, `${t.name}: the change was written`);
        key = res.body.key;
        await audited('data.update', t.name, key);
        for (const [col, v] of Object.entries(c.update)) {
          if (col === 'version' || col.endsWith('_at')) continue;
          const got = res.body.values[col];
          assert.equal(JSON.stringify(typeof v === 'number' && typeof got === 'string' ? Number(got) : got), JSON.stringify(v), `${t.name}.${col} changed`);
        }
        if (c.update.version) {
          const now = await get(admin, `${base}/${enc(key)}`).expect(200);
          for (const [col, v] of Object.entries(c.update.version)) assert.equal(now.body.version.values[col], v, `${t.name} text ${col} saved as a version`);
          assert.equal(now.body.version.pending, true, `${t.name}: the new text is a draft, not live`);
        }
      } else {
        refused(await api(admin, 'patch', `${base}/${enc(key)}`).send(c.update ?? {}), `${t.name} update`);
        await get(admin, `/admin/data/${t.name}/${enc(key)}/edit`).expect(200);
      }

      // Delete.
      if (t.actions.delete === true) {
        await get(admin, `/admin/data/${t.name}/${enc(key)}/delete`).expect(200);
        const res = await api(admin, 'delete', `${base}/${enc(key)}`).send(c.reason ? { reason: c.reason } : {});
        assert.equal(res.status, 200, `${t.name} delete: ${JSON.stringify(res.body)}`);
        await audited('data.delete', t.name, key);
        const after = await get(admin, `${base}/${enc(key)}`);
        if (c.soft) {
          assert.equal(res.body.soft, true, `${t.name}: a soft delete`);
          assert.equal(after.status, 200, `${t.name}: the row is kept`);
        } else {
          assert.equal(after.status, 404, `${t.name}: the row is gone`);
        }
      } else {
        refused(await api(admin, 'delete', `${base}/${enc(key)}`).send({}), `${t.name} delete`);
      }
    });
  }
});

// These two tests read what the per-table tests above left behind, so they rely on
// node:test running describe blocks in file order. They prove each write went through
// its service: the service's own audit action is present, and its side effects ran.
describe('writes go through the main screens’ services (§9.14)', () => {
  test('their own audit entries sit beside data.*, so their rules and side effects ran', async () => {
    const actions = new Set(await db('audit_log').where({ actor_user_id: admin.id }).distinct().pluck('action'));
    const expected = [
      'user.disable',
      'user.role_grant',
      'user.role_revoke',
      'project.create',
      'project.update',
      'project.assign',
      'project.unassign',
      'business.update',
      'checkin_template.create',
      'checkin_template.update',
      'checkin_template.delete',
      'checkin_rule.create',
      'checkin_rule.update',
      'checkin.skip',
      'metric.create',
      'metric.update',
      'report.staff_edit',
      'report.reject',
      'consent.create',
      'consent.withdraw',
      'media.update',
      'media.delete',
      'document.create',
      'document.update',
      'document.publish',
      'document.delete',
      'content.list_item_add',
      'content.list_item_remove',
      'settings.update',
      'pin.create',
      'pin.delete',
      // Contacts are view-only here; deleting one is the Inquiries privacy delete.
      'crm.record_delete',
    ];
    for (const a of expected) assert.ok(actions.has(a), `${a} was recorded by its service`);
  });

  test('side effects: a new project got its check-in line; a skipped check-in has its reason; a withdrawn consent hid its story', async () => {
    const created = await db('audit_log').where({ action: 'project.create', actor_user_id: admin.id }).orderBy('id').first('after');
    assert.ok(created.after.scheduleRuleId, 'createProject wrote its one check-in rule (brief 2.3: no plan templates)');
    const skipped = await db('checkins').where({ rule_id: fx.rule, due_date: '2027-05-01' }).first('id');
    assert.equal(skipped, undefined, 'the test check-in was deleted afterwards');
    const skip = await db('audit_log').where({ action: 'checkin.skip', actor_user_id: admin.id }).first('reason');
    assert.equal(skip.reason, 'School holiday');
    const withdrawn = await db('audit_log').where({ action: 'consent.withdraw', actor_user_id: admin.id }).first('reason');
    assert.equal(withdrawn.reason, 'Asked in person on a visit');
  });
});

// The rules a raw table editor would break: deleting rows others depend on, values the
// column cannot hold, the last-admin guard, overwriting published text, deleting spam,
// lost updates (expectedUpdatedAt), and withdrawals without a reason. Search input is
// also checked against SQL injection.
describe('the write rules', () => {
  test('deleting a row others still use is refused, naming them', async () => {
    const [pillar] = await db('pillars').insert({ key: 'used_pillar', name: 'Used pillar', page_slug: 'used-pillar' }).returning('id');
    await db('focus_areas').insert({ key: 'uses_pillar', name: 'Focus that uses it', pillar_id: pillar.id });
    const res = await api(admin, 'delete', `/api/admin/data/pillars/${pillar.id}`).send({});
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'in_use');
    assert.match(res.body.error.message, /can’t be deleted while other records still use it: 1 focus area \(“Focus that uses it”\)/);
    assert.equal(res.body.error.details.blockers[0].table, 'focus_areas');
    assert.ok(await db('pillars').where({ id: pillar.id }).first('id'), 'still there');

    // The screen says the same before anything is pressed, and offers no Delete button.
    const page = await get(admin, `/admin/data/pillars/${pillar.id}/delete`).expect(200);
    assert.match(decode(page.text), /It can’t be deleted yet/);
    assert.match(decode(page.text), /Focus that uses it/);
    assert.doesNotMatch(page.text, /button--danger">Delete</);
    const posted = await form(admin, `/admin/data/pillars/${pillar.id}/delete`, { _csrf: admin.csrf });
    assert.equal(posted.status, 409);
    assert.match(decode(posted.text), /can’t be deleted while other records still use it/);
  });

  test('a row reached only through a cascade still blocks (a project whose check-ins have entries)', async () => {
    const projectId = await insertProject('Cascade project');
    const [rule] = await db('project_checkin_rules').insert({ project_id: projectId, name: 'Visit', entry_type: 'visit', schedule: 'once', start_date: '2026-01-01' }).returning('id');
    const [checkin] = await db('checkins').insert({ rule_id: rule.id, due_date: '2026-02-01' }).returning('id');
    const other = await insertProject('Other project');
    const report = await insertReport(other);
    await db('field_report_checkins').insert({ report_id: report, checkin_id: checkin.id });
    const res = await api(admin, 'delete', `/api/admin/data/projects/${projectId}`).send({});
    assert.equal(res.status, 409);
    assert.match(res.body.error.message, /check-in covered by an entry/);
  });

  test('values are checked against their column, with plain messages', async () => {
    const res = await api(admin, 'post', '/api/admin/data/countries').send({ code: 'ABC', name: '' });
    assert.equal(res.status, 422);
    const fields = Object.fromEntries(res.body.error.details.fields.map((f) => [f.path, f.message]));
    assert.match(fields.code, /at most 2 characters/);
    assert.match(fields.name, /can’t be empty/);

    const dup = await api(admin, 'post', '/api/admin/data/countries').send({ code: 'US', name: 'Again' });
    assert.equal(dup.status, 409);
    assert.match(dup.body.error.message, /Another country already has this two-letter code/);

    const fk = await api(admin, 'post', '/api/admin/data/focus_areas').send({ key: 'orphan', name: 'Orphan', pillar_id: 9999 });
    assert.equal(fk.status, 422);
    assert.match(fk.body.error.message, /The chosen pillar doesn’t exist/);

    const check = await api(admin, 'post', '/api/admin/data/crm_records').send({ display_name: 'Partner', record_kind: 'organization', relationship_type: 'donor', country_code: 'US' });
    assert.equal(check.status, 405);
    assert.match(check.body.error.message, /Inquiries → Contacts/);
    assert.equal(await db('crm_records').where({ display_name: 'Partner' }).first('id'), undefined, 'nothing made');

    // A column the database keeps NOT NULL but fills by default: empty means the default
    // when adding, and can't be emptied afterwards.
    const added = await api(admin, 'post', '/api/admin/data/giving_ranges').send({ label: 'Default order', sort_order: null });
    assert.equal(added.status, 201);
    assert.equal(added.body.values.sort_order, 0);
    const emptied = await api(admin, 'patch', `/api/admin/data/giving_ranges/${added.body.key}`).send({ sort_order: '' });
    assert.equal(emptied.status, 422);
    assert.match(emptied.body.error.message, /can’t be empty/);

    const unknown = await api(admin, 'patch', `/api/admin/data/provinces/${fx.province}`).send({ password_hash: 'x' });
    assert.equal(unknown.status, 422);

    const secret = await api(admin, 'patch', `/api/admin/data/users/${admin.id}`).send({ password_hash: 'x', mfa_secret_enc: 'y' });
    assert.equal(secret.status, 422, 'secret columns can’t be written either');
  });

  test('a service’s rules still apply: the last admin can’t lose the role', async () => {
    const only = await api(admin, 'delete', `/api/admin/data/user_roles/${admin.id},${fx.roles.admin}`).send({});
    assert.equal(only.status, 409);
    assert.match(only.body.error.message, /only role\. To stop them signing in, disable their account instead/);
    await db('user_roles').insert({ user_id: admin.id, role_id: fx.roles.viewer });
    const admins = await db('user_roles').where({ role_id: fx.roles.admin }).select('user_id');
    // Leave exactly one active admin (this test's), then try to take its role away.
    await db('users').whereIn('id', admins.map((a) => a.user_id).filter((id) => id !== admin.id)).update({ status: 'disabled' });
    const res = await api(admin, 'delete', `/api/admin/data/user_roles/${admin.id},${fx.roles.admin}`).send({});
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'last_admin');
    await db('users').whereIn('id', admins.map((a) => a.user_id).filter((id) => id !== admin.id)).update({ status: 'active' });
  });

  test('publishable text is saved as a new draft version, never overwritten', async () => {
    const before = await db('projects').where({ id: fx.projB }).first('published_version_id', 'draft_version_id');
    const count = async () => Number((await db('project_versions').where({ project_id: fx.projB }).count({ n: '*' }))[0].n);
    const n0 = await count();
    await api(admin, 'patch', `/api/admin/data/projects/${fx.projB}`).send({ version: { summary: 'First words' } }).expect(200);
    await api(admin, 'patch', `/api/admin/data/projects/${fx.projB}`).send({ version: { summary: 'Second words' } }).expect(200);
    assert.equal(await count(), n0 + 2);
    const after = await db('projects').where({ id: fx.projB }).first('published_version_id', 'draft_version_id');
    assert.equal(after.published_version_id, before.published_version_id, 'what the public sees is unchanged');
    const first = await db('project_versions').where({ project_id: fx.projB }).orderBy('version_no').first('summary');
    assert.equal(first.summary, 'First words', 'the earlier version is kept as it was');
    const refusal = await api(admin, 'patch', `/api/admin/data/project_versions/${after.draft_version_id}`).send({ summary: 'Rewrite history' });
    assert.equal(refusal.status, 405);
  });

  test('marking an inquiry as spam goes through the CRM, which notes it on the timeline; spam is never deleted (§15)', async () => {
    const res = await api(admin, 'patch', `/api/admin/data/inquiries/${fx.inquiry}`).send({ is_spam: true });
    assert.equal(res.status, 200);
    assert.equal(res.body.values.is_spam, true);
    assert.ok(await db('crm_notes').where({ record_id: fx.record, inquiry_id: fx.inquiry }).first('id'), 'a timeline note');
    // The inquiry's page links to that note through both columns of the two-column reference.
    const page = await get(admin, `/admin/data/inquiries/${fx.inquiry}`).expect(200);
    assert.ok(page.text.includes(`/admin/data/crm_notes?record_id=${fx.record}&amp;inquiry_id=${fx.inquiry}`));

    const del = await api(admin, 'delete', `/api/admin/data/inquiries/${fx.inquiry}`).send({});
    refused(del, 'inquiry delete');
    assert.match(del.body.error.message, /suspected spam is never deleted/);
    const confirm = await get(admin, `/admin/data/inquiries/${fx.inquiry}/delete`).expect(200);
    assert.match(decode(confirm.text), /mark it as spam in Inquiries → Messages/);
    assert.doesNotMatch(confirm.text, /button--danger">Delete</);
    assert.ok(await db('inquiries').where({ id: fx.inquiry, is_spam: true }).first('id'), 'still there, still spam');
  });

  test('nothing changed, nothing written', async () => {
    const res = await api(admin, 'patch', `/api/admin/data/provinces/${fx.province}`).send({ name: (await db('provinces').where({ id: fx.province }).first('name')).name });
    assert.equal(res.status, 200);
    assert.equal(res.body.changed, false);
  });

  test('a change on top of someone else’s is refused (optimistic locking)', async () => {
    const row = await get(admin, `/api/admin/data/provinces/${fx.province}`).expect(200);
    await db('provinces').where({ id: fx.province }).update({ name: 'Changed meanwhile' });
    const res = await api(admin, 'patch', `/api/admin/data/provinces/${fx.province}`).send({ name: 'Mine', expectedUpdatedAt: row.body.values.updated_at });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'stale_update');
  });

  test('a delete that records a withdrawal asks why', async () => {
    const consent = await insertConsent();
    const res = await api(admin, 'delete', `/api/admin/data/consent_records/${consent}`).send({});
    assert.equal(res.status, 422);
    assert.match(res.body.error.message, /Please say why/);
    assert.equal((await db('consent_records').where({ id: consent }).first('withdrawn_at')).withdrawn_at, null);
  });

  test('search, filters and the reference picker', async () => {
    const found = await get(admin, '/api/admin/data/provinces?q=malai').expect(200);
    assert.ok(found.body.rows.some((r) => r.title === 'Malaita'));
    const filtered = await get(admin, `/api/admin/data/focus_areas?pillar_id=${fx.pillars[1]}`).expect(200);
    assert.ok(filtered.body.rows.length > 0);
    assert.ok(filtered.body.rows.every((r) => r.values.pillar_id === fx.pillars[1]));
    const pick = await get(admin, '/api/admin/data/countries?pick=1&q=solomon').expect(200);
    assert.deepEqual(pick.body.options[0], { value: 'SB', label: 'Solomon Islands · SB' });
    const injection = await get(admin, `/api/admin/data/provinces?q=${enc("'; drop table provinces; --")}`).expect(200);
    assert.equal(injection.body.total, 0);
    await get(admin, '/api/admin/data/provinces?sort=name&dir=asc&page=2').expect(200);
    await get(admin, '/api/admin/data/no_such_table').expect(404);
    await get(admin, '/api/admin/data/provinces/not-a-number').expect(404);
  });
});

// Things the review found the Data screen must not do, because a main screen owns
// them: making field entries in someone's name, editing reply-time stamps, deleting
// the system's timeline notes, reopening sign-up links. Then the privacy rules: a
// privacy delete removes everything a person sent, and audit_log names which personal
// fields changed but never stores their values, an address or an exact GPS point
// (the log is append-only, so anything written there outlives a deletion).
describe('what the Data screen leaves to the main screens (review findings)', () => {
  test('entries and the check-ins they cover come only from the field app (§21.1 #4, #5)', async () => {
    // Project B's one-time check-in wants 3 photos and a note; an entry on project A has neither.
    const [rule] = await db('project_checkin_rules').insert({ project_id: fx.projB, name: 'Needs photos', entry_type: 'visit', schedule: 'once', start_date: '2026-01-01', photos_required: 3, report_required: true }).returning('id');
    const [checkin] = await db('checkins').insert({ rule_id: rule.id, due_date: '2026-02-01' }).returning('id');
    const entry = await insertReport(fx.projA);
    refused(await api(admin, 'post', '/api/admin/data/field_report_checkins').send({ report_id: entry, checkin_id: checkin.id }), 'link to another project’s check-in');
    assert.equal(await db('field_report_checkins').where({ checkin_id: checkin.id }).first('report_id'), undefined);

    // An entry in a field worker's name, which its maker could then approve.
    const made = await api(admin, 'post', '/api/admin/data/field_reports').send({ project_id: fx.projA, entry_type: 'visit', submitted_by: fx.field1, device_created_at: '2026-11-02T01:00:00Z', visit_date: '2026-11-02', gps_status: 'skipped', client_app_version: 'made-up' });
    refused(made, 'entry made on the Data screen');
    assert.match(made.body.error.message, /come from Rise OnTheGo/);
    assert.equal(await db('field_reports').where({ client_app_version: 'made-up' }).first('id'), undefined);
  });

  test('“First answered” is set by a reply or a logged call, never typed, and “Sent” never moves (§9.4)', async () => {
    const res = await api(admin, 'patch', `/api/admin/data/inquiries/${fx.inquiry}`).send({ first_staff_response_at: '2026-11-01T10:00:00Z' });
    assert.equal(res.status, 422);
    assert.match(res.body.error.message, /First answered can’t be changed here/);
    assert.equal((await db('inquiries').where({ id: fx.inquiry }).first('first_staff_response_at')).first_staff_response_at, null);
    const edit = await get(admin, `/admin/data/inquiries/${fx.inquiry}/edit`).expect(200);
    assert.doesNotMatch(edit.text, /name="first_staff_response_at"/);

    // Reply times are counted from "Sent" (§9.2), so it is fixed once the inquiry exists.
    const before = (await db('inquiries').where({ id: fx.inquiry }).first('submitted_at')).submitted_at;
    const moved = await api(admin, 'patch', `/api/admin/data/inquiries/${fx.inquiry}`).send({ submitted_at: '2020-01-01T10:00:00Z' });
    assert.equal(moved.status, 422);
    assert.match(moved.body.error.message, /Sent can’t be changed here/);
    assert.deepEqual((await db('inquiries').where({ id: fx.inquiry }).first('submitted_at')).submitted_at, before);
    assert.doesNotMatch(edit.text, /name="submitted_at"/);
  });

  test('the CRM timeline keeps what the system wrote; only a written note can be deleted', async () => {
    const [rec] = await db('crm_records').insert({ display_name: 'Timeline Org', record_kind: 'organization', relationship_type: 'funder', country_code: 'US', is_example: true }).returning('id');
    const notes = await db('crm_notes')
      .insert(['status_change', 'email_out', 'call_or_meeting', 'assignment', 'system', 'note'].map((kind) => ({ record_id: rec.id, kind, body: `A ${kind}` })))
      .returning(['id', 'kind']);
    for (const n of notes.filter((x) => x.kind !== 'note')) {
      const res = await api(admin, 'delete', `/api/admin/data/crm_notes/${n.id}`).send({});
      assert.equal(res.status, 409, `${n.kind}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.error.code, 'kept');
      const page = await get(admin, `/admin/data/crm_notes/${n.id}/delete`).expect(200);
      assert.match(decode(page.text), /This one can’t be deleted/);
      assert.doesNotMatch(page.text, /button--danger">Delete</);
    }
    const note = notes.find((x) => x.kind === 'note');
    await api(admin, 'delete', `/api/admin/data/crm_notes/${note.id}`).send({}).expect(200);
    assert.equal(Number((await db('crm_notes').where({ record_id: rec.id }).count({ n: '*' }))[0].n), 5);
  });

  test('a business profile that was on the website is taken off it and kept, never deleted for good', async () => {
    const p = await db('business_profiles').where({ is_published: true }).first('id');
    assert.ok(p, 'seed-demo has a published business profile');
    const versions = async () => Number((await db('business_profile_versions').where({ business_profile_id: p.id }).count({ n: '*' }))[0].n);
    const n0 = await versions();
    const page = await get(admin, `/admin/data/business_profiles/${p.id}/delete`).expect(200);
    assert.match(decode(page.text), /taken off it and kept/);
    const res = await api(admin, 'delete', `/api/admin/data/business_profiles/${p.id}`).send({});
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.soft, true);
    assert.equal((await db('business_profiles').where({ id: p.id }).first('is_published')).is_published, false);
    assert.equal(await versions(), n0, 'its versions are kept');
    assert.ok(await db('audit_log').where({ action: 'business.unpublish', entity_id: String(p.id) }).first('id'), 'the Businesses screen’s own audit entry');
    // Already off the website, it stays for the record.
    const again = await api(admin, 'delete', `/api/admin/data/business_profiles/${p.id}`).send({});
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'kept');
    assert.match(decode((await get(admin, `/admin/data/business_profiles/${p.id}/delete`).expect(200)).text), /This one can’t be deleted/);
  });

  test('a sign-up link can only be made to end sooner, never reopened (§9.11)', async () => {
    const { inviteId } = await users.createInvite({ email: `reopen-${randomBytes(3).toString('hex')}@example.org`, roles: ['admin'] }, null);
    const until = async () => (await db('invites').where({ id: inviteId }).first('expires_at')).expires_at.getTime();
    const t0 = await until();
    const later = await api(admin, 'patch', `/api/admin/data/invites/${inviteId}`).send({ expires_at: '2099-01-01T00:00:00Z' });
    assert.equal(later.status, 422);
    assert.match(later.body.error.message, /only be made to end sooner/);
    assert.equal(await until(), t0);
    await api(admin, 'delete', `/api/admin/data/invites/${inviteId}`).send({}).expect(200);
    const ended = await until();
    assert.ok(ended <= Date.now());
    const reopen = await api(admin, 'patch', `/api/admin/data/invites/${inviteId}`).send({ expires_at: new Date(Date.now() + 3600 * 1000).toISOString() });
    assert.equal(reopen.status, 422, 'an ended link stays ended');
    assert.equal(await until(), ended);
  });

  test('a person who wrote in is changed in Inquiries → Contacts, not here', async () => {
    const res = await api(admin, 'delete', `/api/admin/data/crm_contacts/${fx.contact}`).send({});
    assert.equal(res.status, 405);
    assert.match(res.body.error.message, /Inquiries → Contacts/);
    assert.ok(await db('crm_contacts').where({ id: fx.contact }).first('id'));
  });

  test('deleting a contact here is the privacy delete: everything they sent goes, and no name, email or phone stays in the activity history', async () => {
    const tag = randomBytes(4).toString('hex');
    const name = `Forget Me ${tag}`;
    const email = `forget-${tag}@example.org`;
    const [rec] = await db('crm_records').insert({ display_name: name, record_kind: 'individual', relationship_type: 'donor', country_code: 'US' }).returning('id');
    const [person] = await db('crm_contacts').insert({ record_id: rec.id, name, email, phone: '+1 801 555 0199', is_primary: true }).returning('id');
    await db('crm_contact_emails').insert({ record_id: rec.id, email, is_primary: true });
    await db('crm_contact_phones').insert({ record_id: rec.id, phone: '+1 801 555 0199', is_primary: true });
    const [inq] = await db('inquiries').insert({ record_id: rec.id, contact_id: person.id, inquiry_type_id: fx.inquiryType, country_code: 'US', message: `Private ${tag}`, consent_to_contact: true, source_page: '/contact' }).returning('id');
    await db('crm_notes').insert({ record_id: rec.id, inquiry_id: inq.id, kind: 'note', body: `About ${tag}` });
    await api(admin, 'delete', `/api/admin/data/crm_records/${rec.id}`).send({}).expect(200);
    assert.equal(await db('inquiries').where({ id: inq.id }).first('id'), undefined, 'their messages went too');
    assert.equal(await db('crm_contact_emails').where({ email }).first('id'), undefined);
    const rows = await db('audit_log')
      .where((q) => q.whereIn('entity_type', ['crm_records', 'crm_record']).where('entity_id', String(rec.id)))
      .select('action', 'before', 'after');
    assert.deepEqual(rows.map((r) => r.action).sort(), ['crm.record_delete', 'data.delete']);
    for (const r of rows) assert.doesNotMatch(JSON.stringify([r.before, r.after]), new RegExp(`${tag}|555 0199`), `${r.action} keeps only counts`);
  });

  test('deleting an email record or an application keeps no address, subject, error or names in the activity history (privacy policy)', async () => {
    const tag = randomBytes(4).toString('hex');
    const PRIVATE = new RegExp(`${tag}|Jane Visitor`);
    const [mail] = await db('email_log')
      .insert({ to_email: `jane.visitor-${tag}@example.net`, template_key: 'inquiry_auto_reply', subject: `Thanks for writing to SRCA, Jane ${tag}`, status: 'failed', error: `Mailbox jane.visitor-${tag} is full`, related_type: 'inquiry', related_id: '5' })
      .returning('id');
    await api(admin, 'delete', `/api/admin/data/email_log/${mail.id}`).send({}).expect(200);
    const app = await db('applications')
      .where({ id: fx.application })
      .first('problem_id', 'record_id', 'contact_id', 'university_name', 'program', 'team_size', 'requested_amount_usd', 'proposed_start', 'proposed_end', 'access_token_expires_at', 'is_example');
    const [doomed] = await db('applications')
      .insert({ ...app, team_name: `Team ${tag}`, faculty_advisor: `Dr Jane Visitor ${tag}`, proposal_summary: `Proposal ${tag}`, access_token_hash: sha() })
      .returning('id');
    await api(admin, 'delete', `/api/admin/data/applications/${doomed.id}`).send({}).expect(200);

    const mailEntry = await db('audit_log').where({ action: 'data.delete', entity_type: 'email_log', entity_id: String(mail.id) }).first('before', 'after');
    assert.deepEqual(Object.keys(mailEntry.before).sort(), ['created_at', 'id', 'related_id', 'related_type', 'status', 'template_key']);
    assert.equal(mailEntry.before.status, 'failed', 'the non-personal values are kept');
    const appEntry = await db('audit_log').where({ action: 'data.delete', entity_type: 'applications', entity_id: String(doomed.id) }).first('before', 'after');
    assert.deepEqual(Object.keys(appEntry.before).sort(), ['contact_id', 'id', 'kind', 'problem_id', 'project_id', 'record_id', 'status']);
    for (const e of [mailEntry, appEntry]) assert.doesNotMatch(JSON.stringify([e.before, e.after]), PRIVATE);
    // Nor does the entry's page.
    const page = await get(admin, `/admin/activity?entityType=email_log&entityId=${mail.id}`).expect(200);
    const id = /data-activity-id="(\d+)"/.exec(page.text)[1];
    assert.doesNotMatch((await get(admin, `/admin/activity/${id}`).expect(200)).text, PRIVATE);
  });

  test('adding or changing an inquiry or a note keeps which fields changed, not the person’s details (privacy policy)', async () => {
    // The history is append-only, so values written there outlive the deletion the
    // policy promises (services/crm-model.js AUDIT_VALUE_COLUMNS, services/data.js auditDiff).
    const tag = randomBytes(4).toString('hex');
    const PRIVATE = new RegExp(`${tag}|555 0142`);
    const [rec] = await db('crm_records').insert({ display_name: `Kept Private ${tag}`, record_kind: 'individual', relationship_type: 'donor', country_code: 'US', region: 'UT' }).returning('id');
    const recordId = rec.id;
    const [person] = await db('crm_contacts').insert({ record_id: recordId, name: `Kept Private ${tag}`, email: `kept-${tag}@example.org`, role_title: `Role ${tag}` }).returning('id');
    const contactId = person.id;
    const inq = await api(admin, 'post', '/api/admin/data/inquiries').send({
      record_id: recordId,
      contact_id: contactId,
      inquiry_type_id: fx.inquiryType,
      country_code: 'US',
      organization_and_role: `Org ${tag}`,
      message: `A private message ${tag}`,
      consent_to_contact: true,
      source_page: '/get-involved/donate',
    });
    assert.equal(inq.status, 201, JSON.stringify(inq.body));
    const inquiryId = Number(inq.body.key);
    const i1 = await api(admin, 'patch', `/api/admin/data/inquiries/${inquiryId}`).send({ message: `Another private message ${tag}`, newsletter_opt_in: true });
    assert.equal(i1.status, 200, JSON.stringify(i1.body));

    const rows = await db('audit_log')
      .where((w) => w.whereIn('entity_type', ['inquiries', 'inquiry']).where('entity_id', String(inquiryId)))
      .orderBy('id')
      .select('action', 'entity_type', 'before', 'after');
    for (const r of rows) assert.doesNotMatch(JSON.stringify([r.before, r.after]), PRIVATE, `${r.action} ${r.entity_type}: ${JSON.stringify([r.before, r.after])}`);
    const update = (type) => rows.find((r) => r.action === 'data.update' && r.entity_type === type);

    // The inquiry: the message is named only.
    assert.ok(update('inquiries').after.changed.includes('message'));
    assert.equal(update('inquiries').after.message, undefined);
    assert.equal(update('inquiries').after.newsletter_opt_in, true);
    // Adding them: the kind of row and its links, not who it is.
    const created = rows.find((r) => r.action === 'data.create' && r.entity_type === 'inquiries');
    assert.equal(created.after.record_id, recordId);
    assert.equal(created.after.message, undefined);

    // A timeline note's text is the conversation with the person: added, changed and
    // deleted here, it is named, never copied.
    const note = await api(admin, 'post', '/api/admin/data/crm_notes').send({ record_id: recordId, kind: 'note', body: `Called them about ${tag}.` });
    assert.equal(note.status, 201, JSON.stringify(note.body));
    await api(admin, 'patch', `/api/admin/data/crm_notes/${note.body.key}`).send({ body: `Called them back about ${tag}.` }).expect(200);
    await api(admin, 'delete', `/api/admin/data/crm_notes/${note.body.key}`).send({}).expect(200);
    const noteRows = await db('audit_log').whereIn('entity_type', ['crm_notes', 'crm_note']).where('entity_id', String(note.body.key)).select('action', 'before', 'after');
    assert.ok(noteRows.length >= 2, JSON.stringify(noteRows.map((r) => r.action)));
    for (const r of noteRows) assert.doesNotMatch(JSON.stringify([r.before, r.after]), PRIVATE, `${r.action} on a note`);
    assert.ok(noteRows.find((r) => r.action === 'data.update').after.changed.includes('body'));

    // Any other table keeps its values, as before.
    const prov = await api(admin, 'post', '/api/admin/data/provinces').send({ name: `Audit province ${tag}` });
    assert.equal(prov.status, 201, JSON.stringify(prov.body));
    await api(admin, 'patch', `/api/admin/data/provinces/${prov.body.key}`).send({ name: `Audit province ${tag} renamed` }).expect(200);
    const provUpdate = await db('audit_log').where({ action: 'data.update', entity_type: 'provinces', entity_id: String(prov.body.key) }).first('before', 'after');
    assert.deepEqual(provUpdate.after.name, `Audit province ${tag} renamed`);
    assert.equal(provUpdate.after.changed, undefined);
  });

  test('a project’s exact spot and address, a phone and a help message are named in the activity history, never stored there (redesign I-5)', async () => {
    const proj = await insertProject('Safe house');
    const address = 'Behind the blue church, Lot 17';
    const res = await api(admin, 'patch', `/api/admin/data/projects/${proj}`).send({ address, exact_lat: '-9.435', exact_lon: '159.955' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const p = await db('projects').where({ id: proj }).first('public_lat', 'public_lon', 'address');
    assert.equal(p.address, address);
    assert.deepEqual([Number(p.public_lat), Number(p.public_lon)], [-9.44, 159.96], 'the public point follows the exact spot, rounded');
    const row = await db('audit_log').where({ action: 'data.update', entity_type: 'projects', entity_id: String(proj) }).orderBy('id', 'desc').first('before', 'after');
    for (const col of ['address', 'exact_lat', 'exact_lon']) assert.ok(row.after.changed.includes(col), `${col} is named`);
    const stored = JSON.stringify(row);
    // The minus sign keeps a timestamp such as …:29.435Z from passing for the latitude.
    assert.doesNotMatch(stored, /blue church|-9\.435|159\.955/, 'no address or exact spot in audit_log');

    const phone = '+677 7123 456';
    await api(admin, 'patch', `/api/admin/data/users/${fx.field2}`).send({ phone }).expect(200);
    const u = await db('audit_log').where({ action: 'data.update', entity_type: 'users', entity_id: String(fx.field2) }).orderBy('id', 'desc').first('before', 'after');
    assert.ok(u.after.changed.includes('phone'));
    assert.doesNotMatch(JSON.stringify(u), /7123 456/);

    const [m] = await db('field_help_messages')
      .insert({ id: randomUUID(), user_id: fx.field1, message: 'Secret trouble at home', phone: '+677 999', device_created_at: new Date(), client_app_version: 'test' })
      .returning('id');
    await api(admin, 'delete', `/api/admin/data/field_help_messages/${m.id}`).send({}).expect(200);
    const d = await db('audit_log').where({ action: 'data.delete', entity_type: 'field_help_messages', entity_id: m.id }).first('before');
    assert.ok(d, 'the delete is in the activity history');
    // The whole number with its space: a bare 999 also turns up in the row's random id
    // ("…fc499901…") or a timestamp, which made this check fail now and then.
    assert.doesNotMatch(JSON.stringify(d), /Secret trouble|677 999/);
    assert.equal(d.before.message, undefined);
    assert.equal(d.before.phone, undefined);
  });

  test('a person’s notification choices stay “the role’s default” when an admin changes something else on the form', async () => {
    const [u] = await db('users').insert({ email: `prefs-${randomBytes(3).toString('hex')}@example.org`, status: 'invited' }).returning('id');
    await db('user_preferences').insert({ user_id: u.id });
    const href = `/admin/data/user_preferences/${u.id}`;
    // A browser sends every select, the untouched ones empty.
    const saved = await form(admin, href, {
      _csrf: admin.csrf,
      notify_inquiries: '',
      notify_entries: 'false',
      notify_field_help: '',
      notify_applications: '',
      notify_weekly_summary: 'true',
      admin_text_size: 'large',
      field_language: 'pis',
      field_text_size: 'normal',
    });
    assert.equal(saved.status, 303, saved.text);
    const row = await db('user_preferences').where({ user_id: u.id }).first();
    assert.deepEqual(
      [row.notify_inquiries, row.notify_entries, row.notify_field_help, row.notify_applications, row.notify_weekly_summary, row.admin_text_size, row.field_language],
      [null, false, null, null, true, 'large', 'pis'],
    );
    const show = decode((await get(admin, href).expect(200)).text);
    assert.match(show, /Email me entries to review[\s\S]*?No/);
    const edit = (await get(admin, `${href}/edit`).expect(200)).text;
    assert.match(edit, /<option value="false" selected/);
    // JSON clients may send real booleans, and null for "the role's default".
    await api(admin, 'patch', `/api/admin/data/user_preferences/${u.id}`).send({ notify_inquiries: true, notify_entries: null }).expect(200);
    const again = await db('user_preferences').where({ user_id: u.id }).first('notify_inquiries', 'notify_entries');
    assert.deepEqual([again.notify_inquiries, again.notify_entries], [true, null]);
  });

  test('a new project keeps its exact spot, address and goal (the project service does not save them), never in the activity history', async () => {
    const base = {
      project_type_id: fx.schoolType.id,
      focus_area_id: fx.schoolType.default_focus_area_id,
      province_id: fx.province,
      area_label: 'Honiara area',
      start_date: '2026-01-05',
    };
    const res = await api(admin, 'post', '/api/admin/data/projects').send({
      ...base,
      name: 'Data screen safe house',
      address: 'Lot 42, behind the market',
      exact_lat: '-9.431234',
      exact_lon: '159.951234',
      progress_mode: 'goal',
      goal_metric_id: fx.metrics.attendance,
      goal_target: '150',
      goal_date: '2027-06-30',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const p = await db('projects').where({ id: Number(res.body.key) }).first();
    assert.equal(p.address, 'Lot 42, behind the market');
    assert.deepEqual([Number(p.exact_lat), Number(p.exact_lon), Number(p.public_lat), Number(p.public_lon)], [-9.431234, 159.951234, -9.43, 159.95]);
    assert.deepEqual([p.progress_mode, Number(p.goal_metric_id), Number(p.goal_target)], ['goal', Number(fx.metrics.attendance), 150]);
    const rows = await db('audit_log').where({ entity_id: String(p.id) }).whereIn('entity_type', ['projects', 'project']).select('before', 'after');
    assert.ok(rows.length >= 1);
    assert.doesNotMatch(JSON.stringify(rows), /behind the market|9\.4312|159\.9512/, 'no address or exact spot in audit_log');

    // Refused before the project exists: nothing is left behind half-made.
    const count = async () => (await db('projects').count({ n: '*' }))[0].n;
    const n0 = await count();
    for (const [body, field] of [
      [{ exact_lat: '-9.4' }, 'exact_lat'],
      [{ exact_lat: '-20', exact_lon: '160' }, 'exact_lat'],
      [{ progress_mode: 'goal', goal_metric_id: fx.metrics.attendance }, 'goal_metric_id'],
      [{ goal_target: '0' }, 'goal_target'],
      [{ goal_metric_id: 99999999 }, 'goal_metric_id'],
    ]) {
      const bad = await api(admin, 'post', '/api/admin/data/projects').send({ ...base, name: 'Refused project', ...body });
      assert.equal(bad.status, 422, `${JSON.stringify(body)}: ${JSON.stringify(bad.body)}`);
      assert.ok((bad.body.error.details?.fields ?? []).some((f) => f.path === field), `${JSON.stringify(body)} points at ${field}: ${JSON.stringify(bad.body.error)}`);
    }
    assert.equal(await count(), n0, 'no project was created by a refused form');

    // An update the database refuses says why in plain words.
    const upd = await api(admin, 'patch', `/api/admin/data/projects/${p.id}`).send({ exact_lat: null });
    assert.equal(upd.status, 422, JSON.stringify(upd.body));
    assert.match(JSON.stringify(upd.body.error), /both the exact latitude and longitude/);
  });

  test('public text is saved through its own editor’s rules (§9.14)', async () => {
    const [story] = await db('stories').insert({ project_id: fx.projA, consent_record_id: fx.consentStory, status: 'withdrawn', is_example: true }).returning('id');
    const res = await api(admin, 'patch', `/api/admin/data/stories/${story.id}`).send({ version: { title: 'New title', body: 'New body' } });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'story_withdrawn');
    assert.equal(await db('story_versions').where({ story_id: story.id }).first('id'), undefined);

    // A photo nobody consented to can't become a business's picture (Businesses screen rule).
    const photo = await insertMedia({ kind: 'field_photo', mime_type: 'image/jpeg', width: 800, height: 600, review_status: 'pending', people_in_photo: 'yes' });
    const pic = await api(admin, 'patch', `/api/admin/data/business_profiles/${fx.profile}`).send({ version: { name: 'Profile with a photo', photo_media_id: photo } });
    assert.equal(pic.status, 422);
    assert.equal(pic.body.error.code, 'media_not_usable');
    assert.equal(pic.body.error.details.fields[0].path, 'version.photo_media_id');
  });

  test('nothing is half-saved: refusals that can be known are found before anything is written', async () => {
    // A project whose first text is refused isn't made at all (no orphan, no duplicate on a retry).
    const projects = async () => Number((await db('projects').count({ n: '*' }))[0].n);
    const p0 = await projects();
    const bad = await api(admin, 'post', '/api/admin/data/projects').send({
      name: 'Orphan project',
      project_type_id: fx.schoolType.id,
      focus_area_id: fx.schoolType.default_focus_area_id,
      province_id: fx.province,
      area_label: 'Here',
      start_date: '2026-01-05',
      version: { summary: 'Text', cover_media_id: randomUUID() },
    });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.error.details.fields[0].path, 'version.cover_media_id');
    assert.equal(await projects(), p0);

    // A business profile whose text the Businesses screen refuses is taken back.
    const photo = await insertMedia({ kind: 'field_photo', mime_type: 'image/jpeg', width: 800, height: 600, review_status: 'pending', people_in_photo: 'yes' });
    const profile = await api(admin, 'post', '/api/admin/data/business_profiles').send({ project_id: fx.projC, slug: 'half-made', started_on: '2026-03-01', version: { name: 'Half made', photo_media_id: photo } });
    assert.equal(profile.status, 422, JSON.stringify(profile.body));
    assert.equal(profile.body.error.code, 'media_not_usable');
    assert.equal(await db('business_profiles').where({ slug: 'half-made' }).first('id'), undefined);

    // Contacts are view-only here (Inquiries → Contacts changes them): nothing is saved.
    const [rec] = await db('crm_records').insert({ display_name: 'Partial Org', record_kind: 'organization', relationship_type: 'funder', country_code: 'US', is_example: true }).returning('id');
    const crm = await api(admin, 'patch', `/api/admin/data/crm_records/${rec.id}`).send({ status: 'contacted' });
    assert.equal(crm.status, 405);
    assert.equal((await db('crm_records').where({ id: rec.id }).first('status')).status, 'new');
  });

  test('a change refused part-way says what was saved, and the saved part is audited', async () => {
    // Disabling the account (its own service) commits before the email clash is found.
    const person = (await signedInCookie(['viewer'])).id;
    const res = await api(admin, 'patch', `/api/admin/data/users/${person}`).send({ status: 'disabled', email: (await db('users').where({ id: admin.id }).first('email')).email });
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.match(res.body.error.message, /^Only part of this was saved: account\. The rest wasn’t: Another staff account already has this email address/);
    assert.deepEqual(res.body.error.details.saved, ['status']);
    assert.equal((await db('users').where({ id: person }).first('status')).status, 'disabled');
    const row = await db('audit_log').where({ action: 'data.update', entity_type: 'users', entity_id: String(person) }).orderBy('id', 'desc').first('after', 'actor_user_id');
    assert.ok(row, 'the saved part is in the activity history');
    assert.equal(row.after.partial, true);
    assert.equal(row.after.status, 'disabled');

    // The form says the same above the boxes, with the refusal next to its box.
    const other = (await signedInCookie(['viewer'])).id;
    const taken = (await db('users').where({ id: admin.id }).first('email')).email;
    const page = await form(admin, `/admin/data/users/${other}`, { _csrf: admin.csrf, email: taken, status: 'disabled' });
    assert.equal(page.status, 422);
    assert.match(decode(page.text), /Only part of this was saved: account\./);
    assert.match(decode(page.text), /Another staff account already has this email address/);
  });

  test('settings are explained without technical words (§2.9)', async () => {
    const edit = await get(admin, '/admin/data/settings/show_example_data/edit').expect(200);
    assert.doesNotMatch(edit.text, /JSON/);
    const bad = await form(admin, '/admin/data/settings/show_example_data', { _csrf: admin.csrf, value: 'yes please' });
    assert.equal(bad.status, 422);
    assert.match(decode(bad.text), /Type true or false, a number/);
    assert.doesNotMatch(bad.text, /JSON/);
  });
});

// The server-rendered forms work on their own (progressive enhancement, §16): add,
// change and delete by plain form posts, with errors shown beside the field.
describe('the screens, without JavaScript', () => {
  test('index lists every table with its row count', async () => {
    const page = await get(admin, '/admin/data/tables').expect(200);
    const text = decode(page.text);
    for (const t of TABLES) assert.ok(text.includes(t.label), `index shows ${t.label}`);
    assert.match(text, /Sign-in sessions are hidden/);
  });

  test('add, change and delete a province through the forms', async () => {
    const newPage = await get(admin, '/admin/data/provinces/new').expect(200);
    const created = await form(admin, '/admin/data/provinces', { _csrf: csrfFrom(newPage.text), name: 'Form province' });
    assert.equal(created.status, 303);
    const href = created.headers.location;
    assert.match(href, /^\/admin\/data\/provinces\/\d+$/);
    const show = await get(admin, href).expect(200);
    assert.match(decode(show.text), /Province added/);

    const edit = await get(admin, `${href}/edit`).expect(200);
    const expected = /name="expectedUpdatedAt" value="([^"]+)"/.exec(edit.text)[1];
    const saved = await form(admin, href, { _csrf: admin.csrf, name: 'Form province, renamed', expectedUpdatedAt: expected });
    assert.equal(saved.status, 303);
    assert.equal((await db('provinces').where({ id: Number(href.split('/').pop()) }).first('name')).name, 'Form province, renamed');

    const refused = await form(admin, href, { _csrf: admin.csrf, name: '' });
    assert.equal(refused.status, 422);
    assert.match(decode(refused.text), /Name can’t be empty/);

    const deleted = await form(admin, `${href}/delete`, { _csrf: admin.csrf, reason: 'Added by mistake' });
    assert.equal(deleted.status, 303);
    assert.equal(deleted.headers.location, '/admin/data/provinces');
    const audit = await db('audit_log').where({ action: 'data.delete', entity_type: 'provinces', entity_id: href.split('/').pop() }).first('reason');
    assert.equal(audit.reason, 'Added by mistake');
  });

  test('a publishable record’s form has its public text, saved as a draft', async () => {
    const edit = await get(admin, `/admin/data/projects/${fx.projA}/edit`).expect(200);
    assert.match(edit.text, /name="version\.summary"/);
    assert.match(edit.text, /name="_versionFields"/);
    const form1 = Object.fromEntries([...edit.text.matchAll(/<input class="control" id="[^"]+" name="([a-z_]+)" type="(?:text|date|number)" value="([^"]*)"/g)].map((m) => [m[1], decode(m[2])]));
    const selects = Object.fromEntries([...edit.text.matchAll(/<select class="control" id="[^"]+" name="([a-z_]+)"[^>]*>([\s\S]*?)<\/select>/g)].map((m) => [m[1], /<option value="([^"]*)" selected>/.exec(m[2])?.[1] ?? '']));
    const res = await form(admin, `/admin/data/projects/${fx.projA}`, { _csrf: admin.csrf, ...form1, ...selects, is_example: 'on', _versionFields: '1', 'version.summary': 'Typed in the form', 'version.goals': '', 'version.cover_media_id': '' });
    assert.equal(res.status, 303, decode(res.text).slice(0, 400));
    const p = await db('projects').where({ id: fx.projA }).first('draft_version_id', 'published_version_id');
    assert.equal((await db('project_versions').where({ id: p.draft_version_id }).first('summary')).summary, 'Typed in the form');
  });

  test('big tables get a search box instead of a dropdown', async () => {
    const page = await get(admin, '/admin/data/inquiries/new').expect(200);
    assert.match(page.text, /<select class="control" id="f-country_code" name="country_code"/, 'countries (under 300) are a dropdown');
    for (let i = 0; i < 301; i += 1) await db('provinces').insert({ name: `Bulk province ${i}` });
    const big = await get(admin, '/admin/data/projects/new').expect(200);
    assert.match(big.text, /name="province_id" type="text"[^>]*data-ref-search="\/api\/admin\/data\/provinces\?pick=1"/);
    assert.match(big.text, /\/js\/admin\/data\.js/);
  });

  test('a documented exception explains itself', async () => {
    const page = await get(admin, `/admin/data/audit_log/${fx.audit}/edit`).expect(200);
    assert.match(decode(page.text), /can only be added to, never changed/);
    const blobs = await get(admin, '/admin/data/media_blobs').expect(200);
    assert.match(decode(blobs.text), /added and replaced where they are used/);
  });

  test('every “usually changed on” link opens its screen, and an activity row opens its own entry', async () => {
    // A stale link here otherwise shows up only in the long accessibility walks.
    for (const t of TABLES.filter((x) => x.mainScreen)) {
      const res = await get(admin, t.mainScreen.href);
      assert.equal(res.status, 200, `${t.name}: ${t.mainScreen.href} answered ${res.status}`);
    }
    for (const t of TABLES.filter((x) => x.mainScreen?.rowHref)) {
      const key = String((await db(t.name).orderBy(t.key[0], 'desc').first(t.key[0]))[t.key[0]]);
      const href = t.mainScreen.rowHref.replace(':key', enc(key));
      await get(admin, href).expect(200);
      const page = decode((await get(admin, `/admin/data/${t.name}/${enc(key)}`).expect(200)).text);
      assert.ok(page.includes(`<a href="${href}">Open this entry in ${t.mainScreen.label}</a>`), `${t.name} row ${key} links to ${href}`);
    }
    assert.equal(TABLES_BY_NAME.get('audit_log').mainScreen.rowHref, '/admin/activity/:key');
  });

  test('secrets never reach a page', async () => {
    const hash = (await db('users').where({ id: admin.id }).first('password_hash')).password_hash;
    for (const url of ['/admin/data/users', `/admin/data/users/${admin.id}`, `/admin/data/users/${admin.id}/edit`]) {
      const page = await get(admin, url).expect(200);
      assert.ok(!page.text.includes(hash), `${url} has no password hash`);
      assert.doesNotMatch(page.text, /password_hash|mfa_secret_enc/);
    }
    const inv = await db('invites').where({ id: fx.invite }).first('token_hash');
    const page = await get(admin, `/admin/data/invites/${fx.invite}`).expect(200);
    assert.ok(!page.text.includes(inv.token_hash));
  });
});

// The rare late refusal. A temporary trigger, created with the superuser connection
// and dropped in finally, makes the database refuse the text after the record exists.
describe('a record a service made, whose text is then refused', () => {
  test('is kept, returns 201 with a warning, and the audit row says the text was not saved', async () => {
    // Every refusal a pre-check can see is caught before the record is made, so this
    // path needs one that arrives late (a race, a rule added afterwards). A trigger
    // stands in for it. The app's role has no DDL, so the trigger is made with the
    // superuser the test database itself was created with (DB_ADMIN_URL).
    const { default: knex } = await import('knex');
    const {
      rows: [{ name }],
    } = await db.raw('select current_database() as name');
    const url = new URL(process.env.DB_ADMIN_URL);
    url.pathname = `/${name}`;
    const su = knex({ client: 'pg', connection: url.toString(), pool: { min: 0, max: 1 } });
    try {
      await su.raw(
        "create function data_test_refuse() returns trigger language plpgsql as $$ begin if new.summary = 'REFUSE ME' then raise exception 'Refused by the test.'; end if; return new; end $$",
      );
      await su.raw('create trigger data_test_refuse before insert on project_versions for each row execute function data_test_refuse()');
      const res = await api(admin, 'post', '/api/admin/data/projects').send({
        name: 'Project with refused text',
        project_type_id: fx.schoolType.id,
        focus_area_id: fx.schoolType.default_focus_area_id,
        province_id: fx.province,
        area_label: 'Honiara area',
        start_date: '2026-01-05',
        version: { summary: 'REFUSE ME' },
      });
      assert.equal(res.status, 201);
      assert.match(res.body.warning, /was added, but its public text wasn’t saved\. .*Add the text with Change\./);
      assert.ok(await db('projects').where({ id: Number(res.body.key) }).first('id'), 'the record is kept');
      const entry = await db('audit_log').where({ action: 'data.create', entity_type: 'projects', entity_id: String(res.body.key) }).first('after');
      assert.equal(entry.after.textNotSaved, true);
    } finally {
      await su.raw('drop trigger if exists data_test_refuse on project_versions').catch(() => {});
      await su.raw('drop function if exists data_test_refuse()').catch(() => {});
      await su.destroy();
    }
  });
});
