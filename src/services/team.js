// Team → People (brief §2.6, prototype #a-team): read models for the list (name, role,
// projects, last active) and one person's panel (email, phone, role, projects, last
// activity, sign-in set-up, entries sent), and the role choice of Invite and Change
// role. The rules that change accounts (invites, roles, status, sessions) and their
// audit rows stay in services/users.js.
//
// Roles (final polish R23; Clint and Jaemin: "let's replace the view only role with
// Website editor. Website editor should only be able to see the website tab and edit
// the website"): Invite offers Field staff (field), Admin (admin) and Website editor
// (editor). View only (viewer) accounts keep their role; Change role offers it only to
// someone who already has it. Website editor and View only may also work in the field
// app ("Also works in the field app" adds field).
//
// Who calls it: src/routes/admin/team.js (every Team screen) and
// src/services/field-help.js (initialsOf, for the Field app help list's avatars). Nothing
// here writes: it only reads users, user_roles and roles, invites and invite_roles,
// project_assignments and projects, and field_reports (counts only). The audited writes
// are services/users.js's (createInvite, setUserRoles, setUserStatus and the rest).
//
// The main flow: the People tab calls listPeople() for the table; choosing a person calls
// getPerson(id) for the panel; the routes turn both into words with roleText and
// lastActiveText. A person's "main role" is the first of theirs in ROLE_ORDER (admin,
// editor, viewer, field), so someone holding ['viewer', 'field'] reads as "View only +
// field app" and is offered View only with "Also works in the field app" ticked.
//
// Surprising on purpose:
//   - While someone is invited (status 'invited'), the role shown is the one their newest
//     invite will grant (invite_roles), not user_roles: roles are granted only when the
//     invite is accepted (services/users.js acceptInvite), so user_roles is empty until then.
//   - "Projects" is "All" for anyone who works in the admin. Only field staff are limited
//     to their assignments (project_assignments); admins see every project anyway.
//   - Times ("Last active") are written in the staff time zone (settings.staff_time_zone,
//     Pacific/Guadalcanal in production), never the server's.

import db from '../db.js';
import { ROLE_LABELS, ROLE_ORDER } from '../middleware/roles.js';
import { mfaRequired, normalizeEmail } from './users.js';
import { clockFormat } from '../admin/format.js';

/**
 * The choices of "They will be" (Invite) and Change role, with the help line under each.
 * Order matters: it is the order of the chips on Invite someone and Change role. The
 * value is the roles.key a choice grants (rolesForChoice adds 'field' for "Also works in
 * the field app"); `existingOnly` hides View only from Invite (final polish R23) and from
 * Change role unless the person already holds it (routes/admin/team.js heldRoles).
 */
export const ROLE_CHOICES = Object.freeze([
  Object.freeze({ value: 'field', label: 'Field staff', help: 'Uses Rise OnTheGo on a phone to send entries for their projects.' }),
  Object.freeze({ value: 'admin', label: 'Admin', help: 'Everything, including Team, Settings and Data.' }),
  Object.freeze({ value: 'editor', label: 'Website editor', help: 'Edits and publishes the website. Can\u2019t open the other parts of the admin.' }),
  Object.freeze({ value: 'viewer', label: 'View only', help: 'Reads the admin without changing anything.', existingOnly: true }),
]);
// The values Invite someone accepts (routes/admin/team.js inviteSchema): every choice but
// View only. Change role builds its own list per person.
export const INVITE_CHOICES = Object.freeze(ROLE_CHOICES.filter((c) => !c.existingOnly).map((c) => c.value));

/**
 * A person's main role: the first of theirs in ROLE_ORDER (admin, editor, viewer, field),
 * or null when they hold none (an invited account before acceptance, say).
 * @param {string[]|null|undefined} roles role keys
 * @returns {string|null}
 */
function mainRole(roles) {
  return ROLE_ORDER.find((r) => (roles ?? []).includes(r)) ?? null;
}

/**
 * A set of roles in the Team screen's words: ['viewer', 'field'] → "View only + Rise
 * OnTheGo"; ['admin', 'field'] → "Admin" (admins open the field app anyway, so the extra
 * role is not worth saying); [] → "No role yet". Also used by the invite email
 * (routes/admin/team.js roleNames) and the person panel's "Invited as …" line.
 * @param {string[]} roles
 * @returns {string}
 */
export function roleText(roles) {
  const main = mainRole(roles);
  if (!main) return 'No role yet';
    // "+ Rise OnTheGo" only for Website editor and View only: field staff are in the field
    // app already, and an admin may use it without the role.
  return main !== 'field' && main !== 'admin' && roles.includes('field') ? `${ROLE_LABELS[main]} + Rise OnTheGo` : ROLE_LABELS[main];
}

/**
 * The radio choice and the "Also works in the field app" tick that a set of roles reads
 * as, for drawing Change role with the person's current roles selected. No role at all
 * starts on Field staff, the most common choice.
 * @param {string[]} roles
 * @returns {{role: string, alsoField: boolean}}
 */
export function choiceForRoles(roles) {
  const main = mainRole(roles) ?? 'field';
  return { role: main, alsoField: main !== 'field' && main !== 'admin' && roles.includes('field') };
}

/**
 * The roles a choice grants: field → [field]; admin → [admin]; viewer or editor, plus
 * field when "Also works in the field app" is ticked. The tick is ignored for Field staff
 * and Admin, which is why the form can always send it (the no-JavaScript case).
 * @param {string} role one of ROLE_CHOICES' values (the caller has checked it)
 * @param {boolean} alsoField
 * @returns {string[]} role keys for services/users.js setUserRoles or createInvite
 */
export function rolesForChoice(role, alsoField) {
  if (role === 'field' || role === 'admin') return [role];
  return alsoField ? [role, 'field'] : [role];
}

/**
 * The two letters in a person's avatar: first and last name's initials ("John Kiko" →
 * "JK"), the first two letters of a one-word name, or of the email's local part when
 * there is no name yet ("julian@example.org" → "JU"). The avatar is aria-hidden, so
 * these letters are decoration only; the name is always written beside it.
 * @param {string|null} name display_name
 * @param {string|null} email
 * @returns {string}
 */
export function initialsOf(name, email) {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${words[0][0]}${words.at(-1)[0]}`.toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return String(email ?? '?').split('@')[0].slice(0, 2).toUpperCase() || '?';
}

/**
 * "Now" (under 5 minutes), "Today, 10:42", "Yesterday", "Nov 26", "Nov 26, 2025" or
 * "Never", in the staff time zone; with `withApp`, " (field app)" / " (admin)".
 *
 * "Today" and "Yesterday" compare calendar days in `timeZone` (en-CA formats a day as
 * YYYY-MM-DD, which sorts and compares as text), not 24-hour spans: at 00:30 in Honiara
 * something from 23:50 the evening before is "Yesterday". The year is shown only when it
 * is not this year. A time in the future (a clock that runs fast) skips "Now" and is
 * named by its day.
 * @param {Date|string|null} at the instant (lastActive().at)
 * @param {'admin'|'field'|null} app where it was (users.last_seen_app)
 * @param {{timeZone: string, now?: Date, withApp?: boolean}} opts
 * @returns {string}
 */
export function lastActiveText(at, app, { timeZone, now = new Date(), withApp = false } = {}) {
  if (!at) return 'Never';
  const when = new Date(at);
  const where = withApp && app ? ` (${app === 'field' ? 'Rise OnTheGo' : 'admin'})` : '';
  if (now.getTime() - when.getTime() < 5 * 60_000 && now >= when) return `Now${where}`;
  const day = (d) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const today = day(now);
  const yesterday = day(new Date(now.getTime() - 86_400_000));
  const d = day(when);
  if (d === today) return `Today, ${clockFormat(timeZone).format(when)}${where}`;
  if (d === yesterday) return `Yesterday${where}`;
  const sameYear = d.slice(0, 4) === today.slice(0, 4);
  return `${new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }).format(when)}${where}`;
}

/**
 * The later of last_seen_at and last_login_at, with where it was. last_seen_at is
 * written at most once every 5 minutes per session (services/users.js touchLastSeen,
 * DECISIONS §82) with last_seen_app; a field session lasts 30 days, so the last sign-in
 * alone would go stale. An older account with only a sign-in time has no "where".
 * @param {{last_seen_at?: Date|null, last_login_at?: Date|null, last_seen_app?: string|null}} row
 * @returns {{at: Date|null, app: string|null}}
 */
function lastActive(row) {
  const seen = row.last_seen_at ? new Date(row.last_seen_at) : null;
  const login = row.last_login_at ? new Date(row.last_login_at) : null;
  if (seen && (!login || seen >= login)) return { at: seen, app: row.last_seen_app ?? null };
  return { at: login, app: null };
}

/**
 * The newest unaccepted invite for each address, with the roles it will grant. Read here
 * for display only; invites are created through services/users.js.
 *
 * DISTINCT ON (email) with the newest first keeps one row per address, open or not:
 * `open` says whether its link still works (expires_at in the future; a withdrawn or
 * replaced link has had its expires_at moved to the moment it ended). The roles come from
 * invite_roles joined to roles, as an array of keys ('{}' when none). Both email columns
 * are citext, so the match ignores capitals; the map is keyed by normalizeEmail (trimmed,
 * lower case) so callers look up a user's address the same way.
 * @param {string[]} emails
 * @returns {Promise<Map<string, {id: number, roles: string[], expiresAt: Date, open: boolean}>>}
 */
export async function latestInvites(emails) {
  if (!emails.length) return new Map();
  const rows = await db('invites as i')
    .whereIn('i.email', emails)
    .whereNull('i.accepted_at')
    .distinctOn('i.email')
    .orderBy([{ column: 'i.email' }, { column: 'i.created_at', order: 'desc' }, { column: 'i.id', order: 'desc' }])
    .select(
      'i.id',
      'i.email',
      'i.expires_at',
      db.raw('i.expires_at > now() as open'),
      db.raw(`coalesce((select array_agg(r.key) from invite_roles ir join roles r on r.id = ir.role_id where ir.invite_id = i.id), '{}') as roles`),
    );
  return new Map(rows.map((r) => [normalizeEmail(r.email), { id: r.id, roles: r.roles, expiresAt: r.expires_at, open: r.open }]));
}

// The users columns the list and the panel read. Never the password hash, the MFA
// secret or recovery codes: those stay in services/users.js.
const PEOPLE_COLUMNS = [
  'u.id',
  'u.email',
  'u.display_name',
  'u.status',
  'u.phone',
  'u.mfa_enabled',
  'u.locked_until',
  'u.last_login_at',
  'u.last_seen_at',
  'u.last_seen_app',
  'u.created_at',
];

/**
 * One row per account with its role keys and how many projects it is assigned to. LEFT
 * JOINs keep people with no role yet (invited accounts); the FILTER drops the null that a
 * person with no roles would otherwise put in the array. project_count counts the
 * assignments to projects that are not in Recently deleted (drafts count: an admin may
 * assign staff before launch). A deleted project's assignment rows stay for Restore.
 * @returns {import('knex').Knex.QueryBuilder}
 */
function peopleQuery() {
  return db('users as u')
    .leftJoin('user_roles as ur', 'ur.user_id', 'u.id')
    .leftJoin('roles as r', 'r.id', 'ur.role_id')
    .groupBy('u.id')
    .select(
      ...PEOPLE_COLUMNS,
      db.raw(`coalesce(array_agg(r.key order by r.key) filter (where r.key is not null), '{}') as roles`),
      db.raw('(select count(*)::int from project_assignments pa join projects p on p.id = pa.project_id where pa.user_id = u.id and p.deleted_at is null) as project_count'),
    );
}

/**
 * A database row (peopleQuery) as the screens use it, with words already chosen.
 * @param {object} row
 * @param {{id: number, roles: string[], expiresAt: Date, open: boolean}|null} invite the
 *   newest invite, for invited accounts only
 */
function toPerson(row, invite = null) {
  const roles = row.roles ?? [];
  // While invited, the role shown is the one the invite will grant.
  const shownRoles = row.status === 'invited' && invite?.roles?.length ? invite.roles : roles;
  const fieldOnly = shownRoles.length > 0 && shownRoles.every((r) => r === 'field');
  const name = row.display_name?.trim() || row.email;
  const active = lastActive(row);
  return {
    id: Number(row.id),
    email: row.email,
    name,
    displayName: row.display_name ?? null,
    initials: initialsOf(row.display_name, row.email),
    status: row.status,
    phone: row.phone ?? null,
    roles,
    shownRoles,
    roleText: roleText(shownRoles),
    fieldOnly,
    projectCount: row.project_count ?? 0,
    // Anyone who works in the admin sees every project (only field staff are assigned).
    projectsText: fieldOnly ? (row.project_count ? String(row.project_count) : 'None') : 'All',
    mfaEnabled: row.mfa_enabled,
        // Only a lock that has not run out yet. The full lock picture (wrong passwords per
        // place, the account-wide ceiling) is services/users.js lockState, added by the route.
    lockedUntil: row.locked_until && new Date(row.locked_until).getTime() > Date.now() ? row.locked_until : null,
    lastActiveAt: active.at,
    lastActiveApp: active.app,
    createdAt: row.created_at,
    invite,
  };
}

/**
 * Everyone who can sign in, active first, then invited, then deactivated, by name.
 * The ORDER BY sorts on two booleans (false before true) and then the name, or the
 * email when there is no name, case-insensitively. Invites are read in one query for all
 * invited people, never one per row. Example accounts are listed like any other: they
 * are real sign-in accounts.
 * @returns {Promise<Array<ReturnType<typeof toPerson>>>}
 */
export async function listPeople() {
  const rows = await peopleQuery().orderByRaw("(u.status = 'disabled'), (u.status = 'invited'), lower(coalesce(u.display_name, u.email::text))");
  const invites = await latestInvites(rows.filter((r) => r.status === 'invited').map((r) => normalizeEmail(r.email)));
  return rows.map((r) => toPerson(r, r.status === 'invited' ? (invites.get(normalizeEmail(r.email)) ?? null) : null));
}

/**
 * One person for the panel: + projects (field staff's assignments), entries sent, and
 * sign-in set-up. Null when there is no such account (or the id is not a whole number,
 * checked before any query so a hand-typed address can't reach the database).
 *
 * "Entries sent" counts field_reports by submitted_by: all of them, then those sent back
 * (needs_changes) and those waiting (pending_review). Sign-in set-up says whether this
 * account must use a sign-in code: services/users.js mfaRequired decides for every
 * status (always for staff and for anyone with a code app; for field-only accounts the
 * require_mfa_for_field setting, off by default, DECISIONS §44 and §130). It is asked
 * with the roles shown (an invited person's are their invite's, which is what accepting
 * checks; a deactivated account keeps its user_roles). The three reads run in parallel.
 * @param {number|string} id
 */
export async function getPerson(id) {
  if (!/^\d{1,15}$/.test(String(id ?? ''))) return null;
  const row = await peopleQuery().where('u.id', Number(id)).first();
  if (!row) return null;
  const invite = row.status === 'invited' ? ((await latestInvites([normalizeEmail(row.email)])).get(normalizeEmail(row.email)) ?? null) : null;
  const person = toPerson(row, invite);
  const [projects, entries, needed] = await Promise.all([
        // Assigned projects by name, leaving out Recently deleted (their assignment rows
        // remain for Restore). Drafts stay listed: staff may be assigned before launch.
    db('project_assignments as pa').join('projects as p', 'p.id', 'pa.project_id').where('pa.user_id', person.id).whereNull('p.deleted_at').orderByRaw('lower(p.name)').select('p.id', 'p.name'),
    db('field_reports')
      .where('submitted_by', person.id)
      .first(
        db.raw('count(*)::int as sent'),
        db.raw("(count(*) filter (where status = 'needs_changes'))::int as sent_back"),
        db.raw("(count(*) filter (where status = 'pending_review'))::int as waiting"),
      ),
    mfaRequired({ id: person.id, email: person.email, roles: person.shownRoles, mfaEnabled: person.mfaEnabled }),
  ]);
  return {
    ...person,
    projects: projects.map((p) => ({ id: Number(p.id), name: p.name })),
    entries: { sent: entries?.sent ?? 0, sentBack: entries?.sent_back ?? 0, waiting: entries?.waiting ?? 0 },
    signIn: { mfaOn: person.mfaEnabled, needed: Boolean(needed) },
  };
}
