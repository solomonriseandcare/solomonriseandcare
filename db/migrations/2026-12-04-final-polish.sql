-- =============================================================================
-- SRCA migration: the final polish (FINAL_POLISH_PROMPT.md §4 D10)
-- =============================================================================
-- Brings a database migrated up to 2026-12-03-users-last-seen-updated-at.sql to
-- db/schema.sql at the commit that added this file. Apply it AFTER
-- 2026-12-02-admin-field-redesign.sql and 2026-12-03-users-last-seen-updated-at.sql
-- (2026-12-02-team-inbox.sql may come before or after), with the runner, which records
-- it in schema_migrations and refuses a second run (infra/DB_INIT.md, "Applying a
-- migration"):
--
--   node scripts/db-init.mjs --migrate db/migrations/2026-12-04-final-polish.sql
--
-- Apply it BEFORE deploying the app version that needs it: server.js missingColumns()
-- and missingTriggers() refuse to start without it. Once this file is on main it is
-- frozen (the runner records its SHA-256): a later fix goes in a new dated file.
--
-- The app version deployed before it keeps working on the migrated database: every
-- change adds a nullable column, a column with a default, a new table, a CHECK the old
-- code already satisfies, a widened CHECK, or a view whose rows are unchanged while
-- show_example_projects is false (the row this file writes) and no project is a draft
-- or deleted (the old app makes neither). One CHECK is replaced by a trigger
-- (item 13): the old app refuses self-approval in code, so for it nothing changes.
--
-- What changes (every difference to db/schema.sql; [lane] = who reads it):
--   projects
--     1. is_draft (default false), deleted_at, deleted_by -> users,
--        deleted_was_published, deleted_pin_id -> map_pins on delete set null (what
--        Restore puts back); CHECKs projects_draft_not_published and
--        projects_deleted_not_published; indexes on drafts, deleted rows and the two
--        foreign keys                                             [projects, field, all]
--   inquiries, contacts and notes
--     2. inquiries.archived_at, archived_by -> users, project_updates_opt_in
--        (default false)                                                  [inbox]
--     3. crm_records.archived_at, archived_by -> users                       [inbox]
--     4. crm_contacts.newsletter_opt_in_source ('form' | 'staff'),
--        newsletter_opt_in_by -> users; DATA: 'form' for every contact already
--        opted in (they ticked the box: the only way before)              [email]
--     5. crm_notes.board_only (default false); DATA: true for the University board
--        notes services/board.js and the portal wrote (the rule of
--        services/crm-model.js isBoardNote)                         [board, inbox]
--   field app help
--     6. field_help_messages.read_at, read_by, pinned_at, pinned_by -> users; DATA:
--        read_at = answered_at for answered messages                       [team]
--     7. new table field_help_reply_drafts (message, author, body <= 5000), both
--        foreign keys on delete cascade                                    [team]
--   email out
--     8. new table project_followers (one per person and project; watermark
--        last_sent_through)                                         [email, inbox]
--     9. new table email_suppressions (email_hash, category, project_id, source;
--        unique nulls not distinct)                                        [email]
--    10. email_log_status_check gains 'suppressed' and 'held'              [email]
--    11. new tables quarterly_reports and ai_requests                [email/report]
--    12. new table share_click_counts (R41's optional counter; LinkedIn included)  [web, data]
--   reports and documents (R-DOCS, call 34)
--    12a. public_documents.description (1-300), document_date, period_year
--        (1900-2100), sort_order (default 0); public_documents_category_check gains
--        'financial_statement' and 'donor_report'. Nothing is backfilled.  [web/docs]
--   field entries
--    13. the CHECK field_reports_no_self_approval is DROPPED and replaced by the
--        trigger field_reports_self_approval_admin_only: an admin may approve an
--        entry they sent; anyone else is refused (23514, constraint named), checked
--        only at the approval transition                       [projects, data]
--   example projects and the live-project rule (D7, D8)
--    14. function srca_show_example_projects() (false when the row is missing)
--    15. views replaced, same columns in the same order: v_checkins,
--        v_project_progress, v_public_metrics, v_public_metric_entries,
--        v_public_results, v_pillar_metric_entries, v_pillar_results,
--        v_business_figures, v_media_public_usable, v_project_latest_photo,
--        v_project_goal_progress. Project-level views admit example projects while
--        the switch is on; the totals stay real-only; drafts and deleted projects
--        leave the public numbers.                              [web, examples]
--   settings
--    16. show_example_projects = false where missing (an admin's value is kept)
--    16a. index ix_audit_log_unknown_signin (Activity's unknown-email rows)  [team]
--   grants and triggers
--    17. <table>_set_updated_at for the new tables with updated_at; srca_app
--        SELECT/INSERT/UPDATE/DELETE and srca_readonly SELECT on every new table,
--        srca_app USAGE on their identity sequences; EXECUTE on the new function;
--        srca_app keeps no write on any view.
--
-- Settings with defaults in code need no row (key_figures, share_kit,
-- news_sending_enabled, project_updates_enabled, ai_features_enabled). Flyers are
-- media rows of kind site_image (no new kind).
--
-- How it runs, like db/schema.sql: one transaction, as srca_owner. Safe to run again
-- by hand (psql): every step checks first and the data steps are guarded, so a second
-- run changes nothing. On a database built from db/schema.sql at the commit that added
-- this file it changes no column, constraint, index, trigger, function, view or grant
-- (tests/api/db-migrate.test.js); tests/api/final-polish-migration.test.js runs it on a
-- database put back into the state before it, twice.

begin;
-- Call 30: give up on a lock after 2 s rather than queue every page behind us. Nothing
-- is changed then; run it again (at a quieter time if it repeats).
set local lock_timeout = '2s';
set local role srca_owner;

-- Refuse to run on anything that is not an SRCA database with the 2026-12-02 and
-- 2026-12-03 migrations.
do $$
begin
  if to_regclass('public.projects') is null or to_regclass('public.field_reports') is null
     or to_regclass('public.crm_contacts') is null or to_regclass('public.settings') is null then
    raise exception 'This is not an initialised SRCA database (projects, field_reports, crm_contacts or settings is missing).';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'srca_app')
     or not exists (select 1 from pg_roles where rolname = 'srca_readonly') then
    raise exception 'This is not an SRCA database server (the role srca_app or srca_readonly is missing).';
  end if;
  if to_regclass('public.field_help_messages') is null or to_regclass('public.v_project_goal_progress') is null then
    raise exception 'Apply 2026-12-02-admin-field-redesign.sql first (field_help_messages is missing).';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.users'::regclass and tgname = 'users_set_updated_at'
                  and pg_get_triggerdef(oid) like '%last_seen_at%') then
    raise exception 'Apply 2026-12-03-users-last-seen-updated-at.sql first.';
  end if;
end;
$$;

-- Every ALTER TABLE needs an ACCESS EXCLUSIVE lock held until COMMIT, and item 15
-- replaces views. Take them all here, before any change, views first (a query locks the
-- views it names before their base tables, so taking a table first could deadlock with
-- a public page; 2026-12-02-admin-field-redesign.sql). Locking a view also locks the
-- tables it reads. Then the least-read tables, and projects last.
lock table v_public_results, v_project_results, v_pillar_results, v_pillar_metric_entries, v_public_metric_entries,
           v_public_metrics, v_project_progress, v_checkins, v_project_goal_progress, v_business_figures,
           v_project_latest_photo, v_media_public_usable,
           crm_notes, crm_contacts, crm_records, inquiries, email_log, field_help_messages, public_documents,
           field_reports, projects
  in access exclusive mode;


-- -----------------------------------------------------------------------------
-- 1. projects: drafts and Recently deleted (Projects, R18-R19)
-- -----------------------------------------------------------------------------
alter table projects
  add column if not exists is_draft boolean not null default false,
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by bigint
    constraint projects_deleted_by_fkey references users (id),
  add column if not exists deleted_was_published boolean,
  add column if not exists deleted_pin_id bigint
    constraint projects_deleted_pin_id_fkey references map_pins (id) on delete set null;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.projects'::regclass and conname = 'projects_draft_not_published') then
    alter table projects add constraint projects_draft_not_published check (not (is_draft and is_published));
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.projects'::regclass and conname = 'projects_deleted_not_published') then
    alter table projects add constraint projects_deleted_not_published check (not (deleted_at is not null and is_published));
  end if;
end;
$$;

create index if not exists ix_projects_drafts on projects (updated_at desc) where is_draft;
create index if not exists ix_projects_deleted on projects (deleted_at) where deleted_at is not null;
create index if not exists ix_projects_deleted_by on projects (deleted_by);
create index if not exists ix_projects_deleted_pin_id on projects (deleted_pin_id);


-- -----------------------------------------------------------------------------
-- 2-5. Inquiries, contacts and notes (Inbox, Email, Board)
-- -----------------------------------------------------------------------------
alter table inquiries
  add column if not exists archived_at timestamptz,
  add column if not exists archived_by bigint
    constraint inquiries_archived_by_fkey references users (id),
  add column if not exists project_updates_opt_in boolean not null default false;
create index if not exists ix_inquiries_archived_by on inquiries (archived_by);
create index if not exists ix_inquiries_archived on inquiries (archived_at) where archived_at is not null;

alter table crm_records
  add column if not exists archived_at timestamptz,
  add column if not exists archived_by bigint
    constraint crm_records_archived_by_fkey references users (id);
create index if not exists ix_crm_records_archived_by on crm_records (archived_by);
create index if not exists ix_crm_records_archived on crm_records (archived_at) where archived_at is not null;

alter table crm_contacts
  add column if not exists newsletter_opt_in_source text
    constraint crm_contacts_newsletter_opt_in_source_check check (newsletter_opt_in_source in ('form', 'staff')),
  add column if not exists newsletter_opt_in_by bigint
    constraint crm_contacts_newsletter_opt_in_by_fkey references users (id);
create index if not exists ix_crm_contacts_newsletter_opt_in_by on crm_contacts (newsletter_opt_in_by);
-- 4. DATA: before this release the only way to opt in was ticking the box on a form.
update crm_contacts set newsletter_opt_in_source = 'form'
 where newsletter_opt_in and newsletter_opt_in_source is null;

alter table crm_notes
  add column if not exists board_only boolean not null default false;
-- 5. DATA: the University board lines already in contacts' histories (the rule of
--    services/crm-model.js isBoardNote: board.js "University board: … approved/declined
--    the application …" and the portal's "… (application #N)." / "(submission #N).").
update crm_notes set board_only = true
 where not board_only
   and kind = 'system'
   and (body like 'University board:%' or body ~ '\((application|submission) #[0-9]+\)\.$');


-- -----------------------------------------------------------------------------
-- 6-7. Field app help: read, pinned, reply drafts (Team, R24)
-- -----------------------------------------------------------------------------
alter table field_help_messages
  add column if not exists read_at timestamptz,
  add column if not exists read_by bigint
    constraint field_help_messages_read_by_fkey references users (id),
  add column if not exists pinned_at timestamptz,
  add column if not exists pinned_by bigint
    constraint field_help_messages_pinned_by_fkey references users (id);
create index if not exists ix_field_help_messages_read_by on field_help_messages (read_by);
create index if not exists ix_field_help_messages_pinned_by on field_help_messages (pinned_by);
-- 6. DATA: a message someone answered has been read.
update field_help_messages set read_at = answered_at
 where status = 'answered' and answered_at is not null and read_at is null;

create table if not exists field_help_reply_drafts (
  message_id  uuid not null constraint field_help_reply_drafts_message_id_fkey references field_help_messages (id) on delete cascade,
  author_id   bigint not null constraint field_help_reply_drafts_author_id_fkey references users (id) on delete cascade,
  body        text not null constraint field_help_reply_drafts_body_check check (char_length(body) <= 5000),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz(3) not null default now(),
  constraint field_help_reply_drafts_pkey primary key (message_id, author_id)
);
create index if not exists ix_field_help_reply_drafts_author_id on field_help_reply_drafts (author_id);


-- -----------------------------------------------------------------------------
-- 8-12. Email out and sharing (Email, Web)
-- -----------------------------------------------------------------------------
create table if not exists project_followers (
  id                 bigint generated always as identity primary key,
  project_id         bigint not null constraint project_followers_project_id_fkey references projects (id) on delete cascade,
  contact_id         bigint not null constraint project_followers_contact_id_fkey references crm_contacts (id) on delete cascade,
  inquiry_id         bigint constraint project_followers_inquiry_id_fkey references inquiries (id) on delete set null,
  stopped_at         timestamptz,
  stop_reason        text constraint project_followers_stop_reason_check check (char_length(stop_reason) between 1 and 200),
  last_sent_through  timestamptz not null default now(),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz(3) not null default now(),
  constraint project_followers_project_contact_key unique (project_id, contact_id)
);
create index if not exists ix_project_followers_contact_id on project_followers (contact_id);
create index if not exists ix_project_followers_inquiry_id on project_followers (inquiry_id);

create table if not exists email_suppressions (
  id          bigint generated always as identity primary key,
  email_hash  text not null constraint email_suppressions_email_hash_check check (email_hash ~ '^[0-9a-f]{64}$'),
  category    text not null constraint email_suppressions_category_check
                check (category in ('all', 'news', 'project_updates', 'automatic')),
  project_id  bigint constraint email_suppressions_project_id_fkey references projects (id) on delete cascade,
  source      text not null constraint email_suppressions_source_check
                check (source in ('link', 'one_click', 'staff', 'mailto')),
  created_at  timestamptz not null default now(),
  constraint email_suppressions_project_only_for_updates check (project_id is null or category = 'project_updates'),
  constraint email_suppressions_hash_category_project_key unique nulls not distinct (email_hash, category, project_id)
);
create index if not exists ix_email_suppressions_project_id on email_suppressions (project_id);

-- 10. Two more email_log statuses. Replaced only while it lacks them, so a second run
--     changes nothing.
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.email_log'::regclass
                  and conname = 'email_log_status_check' and pg_get_constraintdef(oid) like '%''held''%') then
    alter table email_log drop constraint if exists email_log_status_check;
    alter table email_log add constraint email_log_status_check
      check (status in ('logged', 'sent', 'failed', 'suppressed', 'held'));
  end if;
end;
$$;

create table if not exists quarterly_reports (
  id                  bigint generated always as identity primary key,
  period_start        date not null,
  period_end          date not null,
  title               text not null constraint quarterly_reports_title_check check (char_length(title) between 1 and 200),
  subject             text constraint quarterly_reports_subject_check check (char_length(subject) <= 300),
  preview             text constraint quarterly_reports_preview_check check (char_length(preview) <= 300),
  body                jsonb not null default '{}'::jsonb,
  status              text not null default 'draft' constraint quarterly_reports_status_check
                        check (status in ('draft', 'drafting', 'sending', 'sent', 'cancelled')),
  source              text not null default 'template' constraint quarterly_reports_source_check
                        check (source in ('template', 'ai', 'written')),
  model               text constraint quarterly_reports_model_check check (char_length(model) <= 100),
  prompt_version      text constraint quarterly_reports_prompt_version_check check (char_length(prompt_version) <= 40),
  facts_snapshot      jsonb,
  test_sent_at        timestamptz,
  test_sent_to_user   bigint constraint quarterly_reports_test_sent_to_user_fkey references users (id),
  edited_after_test   boolean not null default false,
  recipient_count     integer constraint quarterly_reports_recipient_count_check check (recipient_count >= 0),
  sent_count          integer not null default 0 constraint quarterly_reports_sent_count_check check (sent_count >= 0),
  failed_count        integer not null default 0 constraint quarterly_reports_failed_count_check check (failed_count >= 0),
  created_by          bigint constraint quarterly_reports_created_by_fkey references users (id),
  updated_by          bigint constraint quarterly_reports_updated_by_fkey references users (id),
  sent_by             bigint constraint quarterly_reports_sent_by_fkey references users (id),
  started_at          timestamptz,
  finished_at         timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz(3) not null default now(),
  constraint quarterly_reports_period_check check (period_end >= period_start)
);
create index if not exists ix_quarterly_reports_status on quarterly_reports (status);
create index if not exists ix_quarterly_reports_test_sent_to_user on quarterly_reports (test_sent_to_user);
create index if not exists ix_quarterly_reports_created_by on quarterly_reports (created_by);
create index if not exists ix_quarterly_reports_updated_by on quarterly_reports (updated_by);
create index if not exists ix_quarterly_reports_sent_by on quarterly_reports (sent_by);
comment on column quarterly_reports.body is
  'Intentional jsonb exception (final polish R14): the report text (intro, sections[], closing), read and written whole.';
comment on column quarterly_reports.facts_snapshot is
  'Intentional jsonb exception (final polish R14): the public-safe facts a draft was made from, kept whole for the record.';

create table if not exists ai_requests (
  id                bigint generated always as identity primary key,
  purpose           text not null constraint ai_requests_purpose_check check (char_length(purpose) between 1 and 60),
  report_id         bigint constraint ai_requests_report_id_fkey references quarterly_reports (id) on delete set null,
  model             text constraint ai_requests_model_check check (char_length(model) <= 100),
  status            text not null default 'queued' constraint ai_requests_status_check
                      check (status in ('queued', 'ok', 'refused', 'failed', 'fallback_used')),
  stop_reason       text constraint ai_requests_stop_reason_check check (char_length(stop_reason) <= 60),
  refusal_category  text constraint ai_requests_refusal_category_check check (char_length(refusal_category) <= 100),
  input_tokens      integer constraint ai_requests_input_tokens_check check (input_tokens >= 0),
  output_tokens     integer constraint ai_requests_output_tokens_check check (output_tokens >= 0),
  error_class       text constraint ai_requests_error_class_check check (char_length(error_class) <= 100),
  created_by        bigint constraint ai_requests_created_by_fkey references users (id),
  created_at        timestamptz not null default now(),
  finished_at       timestamptz
);
create index if not exists ix_ai_requests_created_at on ai_requests (created_at desc);
create index if not exists ix_ai_requests_report_id on ai_requests (report_id);
create index if not exists ix_ai_requests_created_by on ai_requests (created_by);

create table if not exists share_click_counts (
  day         date not null,
  platform    text not null,
  clicks      integer not null default 0,
  created_at  timestamptz not null default now(),
  constraint share_click_counts_pkey primary key (day, platform),
  constraint share_click_counts_platform_check
    check (platform in ('facebook', 'whatsapp', 'instagram', 'tiktok', 'x', 'linkedin', 'copy_link')),
  constraint share_click_counts_clicks_check check (clicks >= 0)
);
-- LinkedIn joined the share buttons (Julian, R41; integration, web-requests 10): a
-- database that ran an earlier copy of this file gets the wider CHECK; replaced only
-- while it lacks 'linkedin', so a second run changes nothing.
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.share_click_counts'::regclass
                  and conname = 'share_click_counts_platform_check' and pg_get_constraintdef(oid) like '%''linkedin''%') then
    alter table share_click_counts drop constraint if exists share_click_counts_platform_check;
    alter table share_click_counts add constraint share_click_counts_platform_check
      check (platform in ('facebook', 'whatsapp', 'instagram', 'tiktok', 'x', 'linkedin', 'copy_link'));
  end if;
end;
$$;


-- -----------------------------------------------------------------------------
-- 12a. Reports and documents (R-DOCS, Julian 2026-12-02, call 34)
-- -----------------------------------------------------------------------------
-- Two more kinds of document, a one-line description, the date on the document, the
-- year it belongs to and its place within its year. Existing rows stay valid: the five
-- old kinds stay allowed, every new column is nullable or has a default, and nothing is
-- backfilled. The old app ignores the columns; a document of a new kind is not shown on
-- its Accountability page.
alter table public_documents
  add column if not exists description text
    constraint public_documents_description_check check (char_length(description) between 1 and 300),
  add column if not exists document_date date,
  add column if not exists period_year smallint
    constraint public_documents_period_year_check check (period_year between 1900 and 2100),
  add column if not exists sort_order integer not null default 0;

-- Any CHECK that lists the old five kinds is replaced (on a database built from
-- db/schema.sql its name is public_documents_category_check).
do $$
declare
  c record;
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.public_documents'::regclass and conname = 'public_documents_category_check'
                    and pg_get_constraintdef(oid) like '%''financial_statement''%'
                    and pg_get_constraintdef(oid) like '%''donor_report''%') then
    for c in
      select conname from pg_constraint
       where conrelid = 'public.public_documents'::regclass and contype = 'c'
         and pg_get_constraintdef(oid) like '%category%'
         and pg_get_constraintdef(oid) like '%''where_the_money_goes''%'
    loop
      execute format('alter table public_documents drop constraint %I', c.conname);
    end loop;
    alter table public_documents add constraint public_documents_category_check
      check (category in ('where_the_money_goes', 'annual_report', 'governance', 'legal', 'policy', 'financial_statement', 'donor_report'));
  end if;
end;
$$;


-- -----------------------------------------------------------------------------
-- 13. Self-approval: admins only (Projects R20, Julian's Round 2 answer)
-- -----------------------------------------------------------------------------
create or replace function field_reports_self_approval_admin_only() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' or old.status is distinct from 'approved' or old.reviewed_by is distinct from new.reviewed_by then
    if not exists (select 1
                     from user_roles ur
                     join roles r on r.id = ur.role_id
                    where ur.user_id = new.reviewed_by and r.key = 'admin') then
      raise exception 'Only an admin may approve an entry they sent themselves.'
        using errcode = 'check_violation', constraint = 'field_reports_self_approval_admin_only';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists field_reports_self_approval_admin_only on field_reports;
create trigger field_reports_self_approval_admin_only
  before insert or update of status, reviewed_by on field_reports
  for each row when (new.status = 'approved' and new.reviewed_by = new.submitted_by)
  execute function field_reports_self_approval_admin_only();
-- The trigger is in place before the CHECK goes, inside one transaction.
alter table field_reports drop constraint if exists field_reports_no_self_approval;


-- -----------------------------------------------------------------------------
-- 14-15. Example projects and the live-project rule (D7, D8): function and views
-- -----------------------------------------------------------------------------
create or replace function srca_show_example_projects() returns boolean
language sql
stable
as $$
  select coalesce(
    (select case when jsonb_typeof(s.value) = 'boolean' then (s.value)::boolean end
     from public.settings s
     where s.key = 'show_example_projects'),
    false);
$$;

-- Views (text identical to db/schema.sql; same columns in the same order, so CREATE OR
-- REPLACE keeps every view built on them).
create or replace view v_checkins as
with today as (select srca_today() as d, srca_show_example_data() as show_examples,
                      srca_show_example_projects() as show_example_projects)
select
  c.id,
  c.rule_id,
  r.project_id,
  p.name                       as project_name,
  p.status                     as project_status,
  p.is_example                 as project_is_example,
  r.name                       as rule_name,
  r.entry_type,
  r.schedule,
  r.interval_count,
  r.photos_required,
  r.report_required,
  array(select m.metric_definition_id
        from project_checkin_rule_metrics m
        where m.rule_id = r.id
        order by m.metric_definition_id) as metric_definition_ids,
  r.counts_toward_completion,
  r.weight,
  r.is_active                  as rule_is_active,
  (r.is_active
   or coalesce(c.due_date <= r.end_date, false)
   or cov.approved_count > 0
   or cov.waiting_count > 0)   as is_tracked,
  c.due_date,
  r.due_window_days,
  c.due_date + r.due_window_days as due_by,  -- the last day before it turns overdue
  c.skipped_at,
  c.skipped_by,
  c.skipped_reason,
  cov.approved_count           as approved_report_count,
  -- More than one covering entry is the "same check-in" conflict of §9.7.
  cov.waiting_count            as waiting_report_count,
  case
    when c.skipped_at is not null               then 'skipped'
    when cov.approved_count > 0                 then 'done'
    when cov.waiting_count > 0                  then 'submitted'
    when c.due_date + r.due_window_days < t.d   then 'overdue'
    when c.due_date <= t.d                      then 'due'
    else 'upcoming'
  end                          as state,
  c.due_date - t.d             as days_until_due,  -- negative once past; for "Due Fri", "In 9 days"
  t.d                          as today,
  case
    when c.skipped_at is not null               then 'skipped'
    when cov.public_approved_count > 0          then 'done'
    when c.due_date + r.due_window_days < t.d   then 'overdue'
    when c.due_date <= t.d                      then 'due'
    else 'upcoming'
  end                          as public_state,
  (r.is_active
   or coalesce(c.due_date <= r.end_date, false)
   or cov.public_approved_count > 0)  as is_public_tracked,
  (cov.public_approved_count > 0
   and cov.real_approved_count = 0)   as public_done_by_example
from checkins c
join project_checkin_rules r on r.id = c.rule_id
join projects p on p.id = r.project_id
cross join today t
cross join lateral (
  select (count(*) filter (where fr.status = 'approved'))::int as approved_count,
         (count(*) filter (where fr.status in ('pending_review', 'needs_changes')))::int as waiting_count,
         (count(*) filter (where fr.status = 'approved'
                             and (t.show_examples or not fr.is_example
                                  or (t.show_example_projects and p.is_example))))::int as public_approved_count,
         (count(*) filter (where fr.status = 'approved' and not fr.is_example))::int as real_approved_count
  from field_report_checkins frc
  join field_reports fr on fr.id = frc.report_id
  where frc.checkin_id = c.id
) cov;

create or replace view v_project_progress as
with ci as (
  select
    c.project_id,
    sum(c.weight) filter (where c.counts_toward_completion and c.state <> 'skipped') as completion_weight,
    sum(c.weight) filter (where c.counts_toward_completion and c.state = 'done')      as done_weight,
    sum(c.weight) filter (where c.counts_toward_completion and c.state = 'submitted') as submitted_weight,
    count(*) filter (where c.state in ('done', 'submitted')
                       and c.due_date > (c.today - interval '12 months')::date and c.due_date <= c.today) as kept_12m,
    count(*) filter (where c.state = 'done'
                       and c.due_date > (c.today - interval '12 months')::date and c.due_date <= c.today) as done_12m,
    count(*) filter (where c.state = 'overdue'
                       and c.due_date > (c.today - interval '12 months')::date) as overdue_12m,
    count(*) filter (where c.state = 'overdue') as overdue_count,
    min(c.due_date) filter (where c.state in ('upcoming', 'due')) as next_due_date,
    -- is_public_tracked implies is_tracked, so the WHERE below keeps every public row.
    sum(c.weight) filter (where c.is_public_tracked and c.counts_toward_completion
                            and c.public_state <> 'skipped') as public_completion_weight,
    sum(c.weight) filter (where c.is_public_tracked and c.counts_toward_completion
                            and c.public_state = 'done') as public_done_weight,
    bool_or(c.public_done_by_example) filter (where c.is_public_tracked and c.counts_toward_completion
                                                and c.public_state = 'done') as public_completion_example,
    count(*) filter (where c.is_public_tracked and c.public_state = 'done'
                       and c.due_date > (c.today - interval '12 months')::date and c.due_date <= c.today) as public_done_12m,
    count(*) filter (where c.is_public_tracked and c.public_state = 'overdue'
                       and c.due_date > (c.today - interval '12 months')::date) as public_overdue_12m,
    bool_or(c.public_done_by_example) filter (where c.is_public_tracked and c.public_state = 'done'
                                                and c.due_date > (c.today - interval '12 months')::date
                                                and c.due_date <= c.today) as public_on_schedule_example,
    min(c.due_date) filter (where c.is_public_tracked and c.public_state in ('upcoming', 'due')) as public_next_due_date
  from v_checkins c
  where c.is_tracked
  group by c.project_id
),
not_yet_generated as (
  select r.project_id, sum(r.weight) as weight
  from project_checkin_rules r
  join projects p on p.id = r.project_id
  cross join lateral checkin_due_dates(r.start_date, r.first_due_offset_days, r.schedule, r.interval_count,
                                       least(r.end_date, p.end_date)) as d(due_date)
  where r.counts_toward_completion
    and r.is_active
    and p.status <> 'completed'
    and (d.due_date > srca_today()
         or (p.status = 'planned'
             and not exists (select 1
                               from checkins x
                               join project_checkin_rules rx on rx.id = x.rule_id
                              where rx.project_id = p.id and x.due_date <= srca_today())))
    and not exists (select 1 from checkins x where x.rule_id = r.id and x.due_date = d.due_date)
    and (r.schedule <> 'once'
         or not exists (select 1
                          from checkins x
                         where x.rule_id = r.id
                           and (x.skipped_at is null
                                or exists (select 1
                                             from field_report_checkins f
                                             join field_reports fr on fr.id = f.report_id
                                            where f.checkin_id = x.id
                                              and fr.status in ('approved', 'pending_review', 'needs_changes')))))
  group by r.project_id
),
completion_rules as (
  select distinct r.project_id from project_checkin_rules r where r.counts_toward_completion
),
approved as (
  select fr.project_id,
         count(*)::int as approved_report_count,
         max(fr.visit_date) as last_approved_visit_date,
         (count(*) filter (where s.show_examples or not fr.is_example
                                 or (s.show_example_projects and p.is_example)))::int as public_approved_report_count,
         max(fr.visit_date) filter (where s.show_examples or not fr.is_example
                                          or (s.show_example_projects and p.is_example)) as public_last_approved_visit_date,
         max(fr.visit_date) filter (where not fr.is_example) as real_last_approved_visit_date
  from field_reports fr
  join projects p on p.id = fr.project_id
  cross join (select srca_show_example_data() as show_examples, srca_show_example_projects() as show_example_projects) s
  where fr.status = 'approved'
  group by fr.project_id
),
calc as (
  select
    p.id as project_id,
    (not p.is_draft and p.deleted_at is null) as is_live,
    cr.project_id is not null as has_completion,
    coalesce(ci.completion_weight, 0) + coalesce(ng.weight, 0) as total_weight,
    coalesce(ci.done_weight, 0) as done_weight,
    coalesce(ci.submitted_weight, 0) as submitted_weight,
    coalesce(ci.kept_12m, 0) as kept_12m,
    coalesce(ci.done_12m, 0) as done_12m,
    coalesce(ci.overdue_12m, 0) as overdue_12m,
    coalesce(ci.overdue_count, 0)::int as overdue_count,
    ci.next_due_date,
    coalesce(a.approved_report_count, 0) as approved_report_count,
    a.last_approved_visit_date,
    coalesce(ci.public_completion_weight, 0) + coalesce(ng.weight, 0) as public_total_weight,
    coalesce(ci.public_done_weight, 0) as public_done_weight,
    coalesce(ci.public_completion_example, false) as public_completion_example,
    coalesce(ci.public_done_12m, 0) as public_done_12m,
    coalesce(ci.public_overdue_12m, 0) as public_overdue_12m,
    coalesce(ci.public_on_schedule_example, false) as public_on_schedule_example,
    ci.public_next_due_date,
    coalesce(a.public_approved_report_count, 0) as public_approved_report_count,
    a.public_last_approved_visit_date,
    coalesce(a.public_last_approved_visit_date > a.real_last_approved_visit_date
             or (a.public_last_approved_visit_date is not null and a.real_last_approved_visit_date is null),
             false) as public_last_update_is_example
  from projects p
  left join ci on ci.project_id = p.id
  left join not_yet_generated ng on ng.project_id = p.id
  left join completion_rules cr on cr.project_id = p.id
  left join approved a on a.project_id = p.id
),
pct as (
  select
    calc.*,
    case when has_completion and total_weight > 0
         then round(100.0 * done_weight / total_weight)::int end as completion_pct,
    case when has_completion and total_weight > 0
         then round(100.0 * (done_weight + submitted_weight) / total_weight)::int end as completion_pct_with_submitted,
    case when kept_12m + overdue_12m > 0
         then round(100.0 * kept_12m / (kept_12m + overdue_12m))::int end as on_schedule_pct,
    case when has_completion and public_total_weight > 0
         then round(100.0 * public_done_weight / public_total_weight)::int end as public_completion_pct,
    case when public_done_12m + public_overdue_12m > 0
         then round(100.0 * public_done_12m / (public_done_12m + public_overdue_12m))::int end as public_on_schedule_pct
  from calc
)
select
  project_id,
  case when has_completion then 'completion' else 'on_schedule' end as progress_kind,
  completion_pct,
  completion_pct_with_submitted,
  on_schedule_pct,
  -- The bar to draw, whichever kind applies (§10.2: approved solid, waiting striped).
  -- On-schedule already counts submitted check-ins, so both values match for it.
  case when has_completion then completion_pct else on_schedule_pct end as progress_pct,
  case when has_completion then completion_pct_with_submitted else on_schedule_pct end as progress_pct_with_submitted,
  next_due_date,
  overdue_count,
  approved_report_count,
  last_approved_visit_date,
  -- The public site's reading (see the header): Project board, project and Our work
  -- pages, and later the map. Only for a live project (final polish D8): a draft or a
  -- project in Recently deleted has no public reading.
  case when is_live then (case when has_completion then public_completion_pct else public_on_schedule_pct end) end as public_progress_pct,
  is_live and (case when has_completion then public_completion_example else public_on_schedule_example end) as public_progress_is_example,
  case when is_live then public_next_due_date end as public_next_due_date,
  case when is_live then public_approved_report_count else 0 end as public_approved_report_count,
  case when is_live then public_last_approved_visit_date end as public_last_approved_visit_date,
  is_live and public_last_update_is_example as public_last_update_is_example
from pct;

create or replace view v_public_metrics as
select
  md.id,
  md.key,
  mv.label,
  mv.definition_text,
  mv.dedupe_rule_text,
  md.unit,
  md.value_type,
  md.currency,
  md.aggregation,
  md.period,
  md.pillar_id,
  pl.key as pillar_key,
  md.is_example,
  lower(btrim(md.unit)) in ('percent', '%') as is_percent
from metric_definitions md
join metric_definition_versions mv on mv.id = md.published_version_id
left join pillars pl on pl.id = md.pillar_id
where md.is_public
  and md.approved_at is not null
  and md.retired_at is null
  -- Example indicators also while example projects are shown (final polish D7): the
  -- totals views leave them out again.
  and (srca_show_example_data() or srca_show_example_projects() or not md.is_example);

create or replace view v_public_metric_entries as
with pool as (
  select
    fmv.metric_definition_id,
    fmv.report_id,
    r.project_id,
    fmv.value,
    r.visit_date,
    r.received_at,
    (r.is_example or p.is_example) as is_example,
    -- May the value feed the organisation-wide figures (counts_in_public_result)? With
    -- example data off, never an example row, even while example projects are shown.
    (srca_show_example_data() or not (r.is_example or p.is_example or m.is_example)) as in_totals,
    m.aggregation,
    m.period
  from field_metric_values fmv
  join v_public_metrics m on m.id = fmv.metric_definition_id
  join field_reports r on r.id = fmv.report_id
  join projects p on p.id = r.project_id
  where r.status = 'approved'
    -- Live projects only (final polish D8): a draft's or a deleted project's figures
    -- leave the public numbers (and come back on Restore).
    and not p.is_draft
    and p.deleted_at is null
    -- Example entries and projects while example data is on; example projects (all their
    -- approved entries) while "Show example projects on the website" is on (D7).
    and (srca_show_example_data()
         or (not r.is_example and not p.is_example)
         or (p.is_example and srca_show_example_projects()))
),
windowed as (
  select
    pool.*,
    -- The organisation-wide window is set by the values that may feed it, so an example
    -- project's newer entry never moves a real figure's period.
    case when pool.period <> 'all_time' then
      date_trunc(pool.period, (max(pool.visit_date) filter (where pool.in_totals)
                                 over (partition by pool.metric_definition_id))::timestamp)::date
    end as result_period_start,
    case when pool.period <> 'all_time' then
      date_trunc(pool.period, (max(pool.visit_date) over (partition by pool.metric_definition_id, pool.project_id))::timestamp)::date
    end as project_period_start
  from pool
),
flagged as (
  select
    w.*,
    (w.result_period_start is null or w.visit_date >= w.result_period_start) as in_result_period,
    (w.project_period_start is null or w.visit_date >= w.project_period_start) as in_project_period
  from windowed w
),
ranked as (
  select
    f.*,
    -- Partitioning by the window flag ranks the values inside the window apart from
    -- the older ones, which never count.
    row_number() over (partition by f.metric_definition_id, f.project_id, f.in_result_period
                       order by f.visit_date desc, f.received_at desc, f.report_id desc) as result_recency,
    row_number() over (partition by f.metric_definition_id, f.project_id, f.in_project_period
                       order by f.visit_date desc, f.received_at desc, f.report_id desc) as project_recency,
    max(f.value) filter (where f.in_result_period and f.in_totals) over (partition by f.metric_definition_id) as result_max,
    max(f.value) filter (where f.in_project_period) over (partition by f.metric_definition_id, f.project_id) as project_max
  from flagged f
)
select
  metric_definition_id,
  report_id,
  project_id,
  value,
  visit_date,
  received_at,
  is_example,
  result_period_start,
  project_period_start,
  in_totals and in_result_period and case aggregation
    when 'sum'    then true
    when 'latest' then result_recency = 1
    when 'max'    then value = result_max
  end as counts_in_public_result,
  in_project_period and case aggregation
    when 'sum'    then true
    when 'latest' then project_recency = 1
    when 'max'    then value = project_max
  end as counts_in_project_result
from ranked;

create or replace view v_public_results as
with totals as (
  select
    e.metric_definition_id,
    sum(e.value) as sum_value,
    avg(e.value) as avg_value,
    max(e.value) as max_value,
    max(e.visit_date) as as_of_date,
    min(e.result_period_start) as period_start,
    -- One value per entry and metric (field_metric_values' primary key), so rows are entries.
    count(*)::int as source_report_count,
    bool_or(e.is_example) as includes_example
  from v_public_metric_entries e
  where e.counts_in_public_result
    and (srca_show_example_data() or not e.is_example)  -- real-only totals (final polish D7)
  group by e.metric_definition_id
)
select
  m.id as metric_definition_id,
  m.key,
  m.label,
  m.definition_text,
  m.dedupe_rule_text,
  m.unit,
  m.value_type,
  m.currency,
  m.aggregation,
  m.period,
  m.pillar_id,
  m.pillar_key,
  case
    when m.aggregation = 'max' then t.max_value
    when m.is_percent          then trim_scale(round(t.avg_value, 1))
    else t.sum_value
  end as value,
  t.as_of_date,
  t.period_start,
  coalesce(t.source_report_count, 0) as source_report_count,
  m.is_example or coalesce(t.includes_example, false) as is_example
from v_public_metrics m
left join totals t on t.metric_definition_id = m.id
where srca_show_example_data() or not m.is_example;

create or replace view v_pillar_metric_entries as
with pool as (
  select
    fa.pillar_id,
    e.metric_definition_id,
    e.report_id,
    e.project_id,
    e.value,
    e.visit_date,
    e.received_at,
    e.is_example,
    e.project_period_start,
    m.aggregation,
    max(e.project_period_start) over (partition by fa.pillar_id, e.metric_definition_id) as pillar_period_start
  from v_public_metric_entries e
  join v_public_metrics m on m.id = e.metric_definition_id
  join projects p on p.id = e.project_id
  join focus_areas fa on fa.id = p.focus_area_id
  where e.counts_in_project_result
    and m.pillar_id is null
    -- Pillar figures are totals: real-only while example data is off (final polish D7).
    and (srca_show_example_data() or not e.is_example)
    and (srca_show_example_data() or not m.is_example)
),
in_period as (
  select pool.*, max(pool.value) over (partition by pool.pillar_id, pool.metric_definition_id) as top_value
  from pool
  -- all_time metrics have no period (null), which "not distinct" treats as equal.
  where pool.project_period_start is not distinct from pool.pillar_period_start
)
select
  pillar_id,
  metric_definition_id,
  report_id,
  project_id,
  value,
  visit_date,
  received_at,
  is_example,
  project_period_start as period_start
from in_period
where aggregation <> 'max' or value = top_value;

create or replace view v_pillar_results as
with totals as (
  select
    e.pillar_id,
    e.metric_definition_id,
    sum(e.value) as sum_value,
    avg(e.value) as avg_value,
    max(e.value) as max_value,
    max(e.visit_date) as as_of_date,
    min(e.period_start) as period_start,
    count(*)::int as source_report_count,
    bool_or(e.is_example) as includes_example
  from v_pillar_metric_entries e
  where srca_show_example_data() or not e.is_example
  group by e.pillar_id, e.metric_definition_id
)
select
  t.pillar_id,
  m.id as metric_definition_id,
  m.key,
  m.label,
  m.definition_text,
  m.dedupe_rule_text,
  m.unit,
  m.value_type,
  m.currency,
  m.aggregation,
  m.period,
  m.pillar_key,  -- null: these metrics have no pillar of their own
  case
    when m.aggregation = 'max' then t.max_value
    when m.is_percent          then trim_scale(round(t.avg_value, 1))
    else t.sum_value
  end as value,
  t.as_of_date,
  t.period_start,
  t.source_report_count,
  m.is_example or t.includes_example as is_example
from totals t
join v_public_metrics m on m.id = t.metric_definition_id
where srca_show_example_data() or not m.is_example;

create or replace view v_business_figures as
with latest as (
  select distinct on (r.project_id, md.key)
    r.project_id,
    md.key,
    fmv.value,
    r.visit_date,
    r.id as report_id,
    r.is_example
  from field_metric_values fmv
  join metric_definitions md on md.id = fmv.metric_definition_id
  join field_reports r on r.id = fmv.report_id
  where md.key in ('employees', 'self_sustaining_progress')
    and r.status = 'approved'
    and (srca_show_example_data() or not r.is_example
         or (srca_show_example_projects()
             and exists (select 1 from projects xp where xp.id = r.project_id and xp.is_example)))
  order by r.project_id, md.key, r.visit_date desc, r.received_at desc, r.id desc
)
select
  bp.id          as business_profile_id,
  bp.project_id,
  bp.slug,
  e.value        as employees,
  e.visit_date   as employees_as_of,
  e.report_id    as employees_report_id,
  coalesce(e.is_example, false) as employees_is_example,
  s.value        as self_sustaining_progress,
  s.visit_date   as self_sustaining_progress_as_of,
  s.report_id    as self_sustaining_progress_report_id,
  coalesce(s.is_example, false) as self_sustaining_progress_is_example,
  bp.is_example or p.is_example as is_example
from business_profiles bp
join projects p on p.id = bp.project_id
left join latest e on e.project_id = bp.project_id and e.key = 'employees'
left join latest s on s.project_id = bp.project_id and s.key = 'self_sustaining_progress'
where srca_show_example_data() or (not bp.is_example and not p.is_example)
   or (p.is_example and srca_show_example_projects());

create or replace view v_media_public_usable as
select m.id as media_id
from media m
where m.deleted_at is null
  and m.review_status = 'approved'
  and not m.keep_internal
  -- Example media while example data is on; an example project's own media (its
  -- entries' photos, its cover, its pin and business photos) while example projects are
  -- shown (final polish D7).
  and (srca_show_example_data() or not m.is_example
       or (srca_show_example_projects()
           and exists (
             select 1
             from projects xp
             where xp.is_example and not xp.is_draft and xp.deleted_at is null
               and (exists (select 1 from field_reports xr where xr.id = m.report_id and xr.project_id = xp.id)
                    or exists (select 1 from project_versions xv where xv.project_id = xp.id and xv.cover_media_id = m.id)
                    or exists (select 1 from map_pins xm join map_pin_versions xmv on xmv.map_pin_id = xm.id
                                where xm.project_id = xp.id and xmv.photo_media_id = m.id)
                    or exists (select 1 from business_profiles xb join business_profile_versions xbv on xbv.business_profile_id = xb.id
                                where xb.project_id = xp.id and xbv.photo_media_id = m.id)))))
  and (
    (m.kind = 'site_image'
     and not exists (
       select 1
       from media_consents mc
       join consent_records cr on cr.id = mc.consent_record_id
       where mc.media_id = m.id
         and (not cr.allows_photo or cr.withdrawn_at is not null)))
    or (m.kind = 'field_photo'
        and (m.people_in_photo = 'none'
             or (m.people_in_photo = 'yes'
                 and exists (select 1 from media_consents mc where mc.media_id = m.id)))
        and not exists (
          select 1
          from media_consents mc
          join consent_records cr on cr.id = mc.consent_record_id
          where mc.media_id = m.id
            and (not cr.allows_photo or cr.withdrawn_at is not null)))
    or (m.kind = 'document'
        and exists (select 1 from public_documents d where d.media_id = m.id and d.is_published))
  );

create or replace view v_project_latest_photo as
select distinct on (r.project_id)
  r.project_id,
  m.id as media_id,
  m.taken_at,
  m.alt_text,
  m.width,
  m.height,
  m.is_example or r.is_example as is_example
from media m
join v_media_public_usable u on u.media_id = m.id
join field_reports r on r.id = m.report_id
where m.kind = 'field_photo'
  and r.status = 'approved'
  and (srca_show_example_data() or not r.is_example
       or (srca_show_example_projects()
           and exists (select 1 from projects xp where xp.id = r.project_id and xp.is_example)))
order by r.project_id, coalesce(m.taken_at, m.created_at) desc, m.id desc;

create or replace view v_project_goal_progress as
with goal as (
  select
    p.id as project_id,
    p.progress_mode,
    p.goal_metric_id,
    p.goal_target,
    p.goal_date,
    extract(year from p.start_date)::int as start_year,
    p.is_example as project_is_example,
    -- Only a live project has a public reading (final polish D8). Drafts and deleted
    -- projects are never published (CHECKs), so this restates that rule here.
    (p.is_published and not p.is_draft and p.deleted_at is null) as project_is_published,
    coalesce(p.progress_mode = 'goal' and md.id is not null and p.goal_target > 0, false) as goal_countable,
    coalesce(pv.label, dv.label, md.key) as goal_label,
    md.unit as goal_unit,
    md.value_type as goal_value_type,
    md.aggregation as goal_aggregation,
    coalesce(md.is_example, false) as metric_is_example
  from projects p
  left join metric_definitions md on md.id = p.goal_metric_id
  left join metric_definition_versions pv on pv.id = md.published_version_id
  left join metric_definition_versions dv on dv.id = md.draft_version_id
),
reading as (
  select
    g.*,
    t.total,
    coalesce(t.includes_example, false) as includes_example
  from goal g
  cross join (select srca_show_example_data() as show_examples, srca_show_example_projects() as show_example_projects) s
  left join lateral (
    select
      case when g.goal_aggregation = 'sum' then sum(a.value)
           else (array_agg(a.value order by a.visit_date desc, a.received_at desc, a.report_id desc))[1]
      end as total,
      bool_or(a.is_example) as includes_example
    from (select v.value, r.is_example, r.visit_date, r.received_at, r.id as report_id
            from field_reports r
            join field_metric_values v on v.report_id = r.id and v.metric_definition_id = g.goal_metric_id
           where r.project_id = g.project_id
             and r.status = 'approved'
             and (s.show_examples or not (r.is_example or g.project_is_example)
                  or (s.show_example_projects and g.project_is_example))) a
  ) t on g.goal_countable
)
select
  g.project_id,
  g.progress_mode,
  g.goal_metric_id,
  g.goal_target,
  g.goal_date,
  g.start_year,
  g.goal_countable,
  g.goal_label,
  g.goal_unit,
  g.goal_value_type,
  case when g.goal_countable then coalesce(g.total, 0) end as goal_total,
  case when g.goal_countable
       then least(100, greatest(0, floor(100 * coalesce(g.total, 0) / g.goal_target)))::int end as goal_pct,
  (g.goal_countable and g.project_is_published) as public_goal_shown,
  case when g.goal_countable and g.project_is_published then g.goal_label end as public_goal_label,
  case when g.goal_countable and g.project_is_published then coalesce(g.total, 0) end as public_goal_total,
  case when g.goal_countable and g.project_is_published
       then least(100, greatest(0, floor(100 * coalesce(g.total, 0) / g.goal_target)))::int end as public_goal_pct,
  (g.goal_countable and g.project_is_published
   and (g.project_is_example or g.metric_is_example or g.includes_example)) as public_goal_is_example,
  g.goal_aggregation
from reading g;


-- -----------------------------------------------------------------------------
-- 16. Settings (a reference row; an admin's own value is never overwritten)
-- -----------------------------------------------------------------------------
insert into settings (key, value) values ('show_example_projects', 'false') on conflict (key) do nothing;


-- -----------------------------------------------------------------------------
-- 16a. Activity: sign-in tries with an unknown email, grouped by place and day (Team
-- R27, team review finding 11). The list reads those rows once per page view; this
-- partial index keeps that read to the tries themselves as the audit log grows.
-- -----------------------------------------------------------------------------
create index if not exists ix_audit_log_unknown_signin on audit_log (ip_hash, at desc)
  where action = 'auth.login_failure' and reason = 'unknown account' and entity_id is null;


-- -----------------------------------------------------------------------------
-- 17. Triggers and grants (§5.4)
-- -----------------------------------------------------------------------------
-- updated_at triggers for every table that has updated_at and no trigger yet
-- (field_help_reply_drafts, project_followers, quarterly_reports): db/schema.sql's loop.
do $$
declare
  t text;
begin
  for t in
    select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attname = 'updated_at' and not a.attisdropped
     where n.nspname = 'public' and c.relkind = 'r'
       and not exists (select 1 from pg_trigger g where g.tgrelid = c.oid and g.tgname = c.relname || '_set_updated_at')
     order by c.relname
  loop
    execute format(
      'create trigger %I before update on %I for each row when (old.* is distinct from new.*) execute function set_updated_at()',
      t || '_set_updated_at', t);
  end loop;
end;
$$;

-- The new tables, as for every table (the default privileges already give these to
-- tables srca_owner creates; stated so a reader sees them). Granting again is a no-op.
grant select, insert, update, delete on
  field_help_reply_drafts, project_followers, email_suppressions, quarterly_reports, ai_requests, share_click_counts
to srca_app;
grant usage, select on sequence
  project_followers_id_seq, email_suppressions_id_seq, quarterly_reports_id_seq, ai_requests_id_seq
to srca_app;
grant select on
  field_help_reply_drafts, project_followers, email_suppressions, quarterly_reports, ai_requests, share_click_counts
to srca_readonly;
grant execute on function srca_show_example_projects() to srca_app, srca_readonly;

-- Views are outputs: no INSERT, UPDATE or DELETE for srca_app on any view.
do $$
declare
  v record;
begin
  for v in
    select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'v'
     order by c.relname
  loop
    execute format('revoke insert, update, delete on %I from srca_app', v.relname);
  end loop;
end;
$$;


-- -----------------------------------------------------------------------------
-- Check the result before committing
-- -----------------------------------------------------------------------------
do $$
declare
  missing text;
begin
  select string_agg(want, ', ') into missing
    from (values
      ('projects.is_draft'), ('projects.deleted_at'), ('projects.deleted_by'), ('projects.deleted_was_published'),
      ('projects.deleted_pin_id'), ('inquiries.archived_at'), ('inquiries.archived_by'), ('inquiries.project_updates_opt_in'),
      ('crm_records.archived_at'), ('crm_records.archived_by'), ('crm_contacts.newsletter_opt_in_source'),
      ('crm_contacts.newsletter_opt_in_by'), ('crm_notes.board_only'), ('field_help_messages.read_at'),
      ('field_help_messages.read_by'), ('field_help_messages.pinned_at'), ('field_help_messages.pinned_by'),
      ('public_documents.description'), ('public_documents.document_date'), ('public_documents.period_year'),
      ('public_documents.sort_order')) as w(want)
   where not exists (
     select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name || '.' || c.column_name = w.want);
  if missing is not null then
    raise exception 'Migration check failed: columns missing: %', missing;
  end if;

  select string_agg(want, ', ') into missing
    from (values ('field_help_reply_drafts'), ('project_followers'), ('email_suppressions'), ('quarterly_reports'),
                 ('ai_requests'), ('share_click_counts')) as w(want)
   where to_regclass('public.' || w.want) is null;
  if missing is not null then
    raise exception 'Migration check failed: tables missing: %', missing;
  end if;

  select string_agg(want, ', ') into missing
    from (values
      ('projects_draft_not_published'), ('projects_deleted_not_published'), ('projects_deleted_by_fkey'),
      ('projects_deleted_pin_id_fkey'), ('inquiries_archived_by_fkey'), ('crm_records_archived_by_fkey'),
      ('crm_contacts_newsletter_opt_in_source_check'), ('crm_contacts_newsletter_opt_in_by_fkey'),
      ('field_help_messages_read_by_fkey'), ('field_help_messages_pinned_by_fkey'),
      ('email_log_status_check'), ('email_suppressions_hash_category_project_key'),
      ('email_suppressions_project_only_for_updates'), ('project_followers_project_contact_key'),
      ('quarterly_reports_status_check'), ('ai_requests_status_check'), ('share_click_counts_platform_check'),
      ('public_documents_description_check'), ('public_documents_period_year_check')) as w(want)
   where not exists (select 1 from pg_constraint k
                      join pg_namespace n on n.oid = k.connamespace
                     where n.nspname = 'public' and k.conname = w.want and k.convalidated);
  if missing is not null then
    raise exception 'Migration check failed: constraints missing or not validated: %', missing;
  end if;

  if exists (select 1 from pg_constraint where conrelid = 'public.field_reports'::regclass
              and conname = 'field_reports_no_self_approval') then
    raise exception 'Migration check failed: field_reports_no_self_approval is still there';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.field_reports'::regclass
                  and tgname = 'field_reports_self_approval_admin_only') then
    raise exception 'Migration check failed: the self-approval trigger is missing';
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.email_log'::regclass
                  and conname = 'email_log_status_check' and pg_get_constraintdef(oid) like '%''suppressed''%'
                  and pg_get_constraintdef(oid) like '%''held''%') then
    raise exception 'Migration check failed: email_log_status_check was not widened';
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.public_documents'::regclass
                  and conname = 'public_documents_category_check' and pg_get_constraintdef(oid) like '%''donor_report''%') then
    raise exception 'Migration check failed: public_documents_category_check was not widened';
  end if;

  select string_agg(want, ', ') into missing
    from (values
      ('field_help_reply_drafts', 'field_help_reply_drafts_set_updated_at'),
      ('project_followers', 'project_followers_set_updated_at'),
      ('quarterly_reports', 'quarterly_reports_set_updated_at')) as w(tbl, want)
   where not exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || w.tbl)::regclass and g.tgname = w.want);
  if missing is not null then
    raise exception 'Migration check failed: triggers missing: %', missing;
  end if;

  -- Staff-only and personal data never feeds a view (the 2026-12-02 list, plus the new
  -- private columns).
  select string_agg(distinct u.view_name || ' reads ' || u.table_name || '.' || u.column_name, ', ') into missing
    from information_schema.view_column_usage u
   where u.view_schema = 'public'
     and ((u.table_name = 'projects' and u.column_name in ('exact_lat', 'exact_lon', 'address'))
          or (u.table_name = 'field_reports' and u.column_name in ('about_name', 'gps_lat', 'gps_lon', 'gps_accuracy_m', 'note', 'review_comment'))
          or (u.table_name = 'media' and u.column_name in ('gps_lat', 'gps_lon'))
          or (u.table_name = 'users' and u.column_name = 'phone')
          or (u.table_name = 'field_help_messages' and u.column_name in ('message', 'phone'))
          or u.table_name in ('field_help_reply_drafts', 'email_suppressions', 'project_followers', 'quarterly_reports', 'ai_requests')
          or (u.table_name = 'crm_contact_emails' and u.column_name = 'email')
          or (u.table_name = 'crm_contact_phones' and u.column_name = 'phone')
          or (u.table_name = 'crm_records' and u.column_name = 'notes'));
  if missing is not null then
    raise exception 'Migration check failed: a view reads staff-only columns: %', missing;
  end if;

  select string_agg(t, ', ') into missing
    from unnest(array['field_help_reply_drafts', 'project_followers', 'email_suppressions', 'quarterly_reports',
                      'ai_requests', 'share_click_counts']) as t
   where not (has_table_privilege('srca_app', 'public.' || t, 'SELECT')
              and has_table_privilege('srca_app', 'public.' || t, 'INSERT')
              and has_table_privilege('srca_app', 'public.' || t, 'UPDATE')
              and has_table_privilege('srca_app', 'public.' || t, 'DELETE')
              and has_table_privilege('srca_readonly', 'public.' || t, 'SELECT'));
  if missing is not null then
    raise exception 'Migration check failed: grants missing on: %', missing;
  end if;

  select string_agg(c.relname || ' (' || p.priv || ')', ', ' order by c.relname, p.priv) into missing
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join (values ('INSERT'), ('UPDATE'), ('DELETE')) as p(priv)
   where n.nspname = 'public' and c.relkind = 'v'
     and (has_table_privilege('srca_app', c.oid, p.priv)
          or (p.priv <> 'DELETE' and has_any_column_privilege('srca_app', c.oid, p.priv)));
  if missing is not null then
    raise exception 'Migration check failed: srca_app can write to views: %', missing;
  end if;

  if exists (select 1 from crm_contacts where newsletter_opt_in and newsletter_opt_in_source is null) then
    raise exception 'Migration check failed: an opted-in contact has no newsletter_opt_in_source';
  end if;
  if not exists (select 1 from settings where key = 'show_example_projects') then
    raise exception 'Migration check failed: the show_example_projects setting is missing';
  end if;
end;
$$;

commit;
