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

import db from '../db.js';
import { ROLE_LABELS, ROLE_ORDER } from '../middleware/roles.js';
import { mfaRequired, normalizeEmail } from './users.js';
import { clockFormat } from '../admin/format.js';

/** The choices of "They will be" (Invite) and Change role. */
export const ROLE_CHOICES = Object.freeze([
  Object.freeze({ value: 'field', label: 'Field staff', help: 'Uses the field app on a phone to send entries for their projects.' }),
  Object.freeze({ value: 'admin', label: 'Admin', help: 'Everything, including Team, Settings and Data.' }),
  Object.freeze({ value: 'editor', label: 'Website editor', help: 'Edits and publishes the website. Can\u2019t open the other parts of the admin.' }),
  Object.freeze({ value: 'viewer', label: 'View only', help: 'Reads the admin without changing anything.', existingOnly: true }),
]);
export const INVITE_CHOICES = Object.freeze(ROLE_CHOICES.filter((c) => !c.existingOnly).map((c) => c.value));

/** A person's main role: the first of theirs in ROLE_ORDER. */
function mainRole(roles) {
  return ROLE_ORDER.find((r) => (roles ?? []).includes(r)) ?? null;
}

/** ['viewer', 'field'] → "View only + field app"; [] → "No role yet". */
export function roleText(roles) {
  const main = mainRole(roles);
  if (!main) return 'No role yet';
  return main !== 'field' && main !== 'admin' && roles.includes('field') ? `${ROLE_LABELS[main]} + field app` : ROLE_LABELS[main];
}

/** The radio choice and the "also field" tick for a set of roles. */
export function choiceForRoles(roles) {
  const main = mainRole(roles) ?? 'field';
  return { role: main, alsoField: main !== 'field' && main !== 'admin' && roles.includes('field') };
}

/** The roles a choice grants: field → [field]; admin → [admin]; viewer/editor (+ field). */
export function rolesForChoice(role, alsoField) {
  if (role === 'field' || role === 'admin') return [role];
  return alsoField ? [role, 'field'] : [role];
}

/** "John Kiko" → "JK"; "julian@example.org" → "JU". */
export function initialsOf(name, email) {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${words[0][0]}${words.at(-1)[0]}`.toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return String(email ?? '?').split('@')[0].slice(0, 2).toUpperCase() || '?';
}

/**
 * "Now" (under 5 minutes), "Today, 10:42", "Yesterday", "Nov 26", "Nov 26, 2025" or
 * "Never", in the staff time zone; with `withApp`, " (field app)" / " (admin)".
 */
export function lastActiveText(at, app, { timeZone, now = new Date(), withApp = false } = {}) {
  if (!at) return 'Never';
  const when = new Date(at);
  const where = withApp && app ? ` (${app === 'field' ? 'field app' : 'admin'})` : '';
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

/** The later of last_seen_at and last_login_at, with where it was. */
function lastActive(row) {
  const seen = row.last_seen_at ? new Date(row.last_seen_at) : null;
  const login = row.last_login_at ? new Date(row.last_login_at) : null;
  if (seen && (!login || seen >= login)) return { at: seen, app: row.last_seen_app ?? null };
  return { at: login, app: null };
}

/**
 * The newest unaccepted invite for each address, with the roles it will grant. Read here
 * for display only; invites are created through services/users.js.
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

function peopleQuery() {
  return db('users as u')
    .leftJoin('user_roles as ur', 'ur.user_id', 'u.id')
    .leftJoin('roles as r', 'r.id', 'ur.role_id')
    .groupBy('u.id')
    .select(
      ...PEOPLE_COLUMNS,
      db.raw(`coalesce(array_agg(r.key order by r.key) filter (where r.key is not null), '{}') as roles`),
      db.raw('(select count(*)::int from project_assignments pa where pa.user_id = u.id) as project_count'),
    );
}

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
    lockedUntil: row.locked_until && new Date(row.locked_until).getTime() > Date.now() ? row.locked_until : null,
    lastActiveAt: active.at,
    lastActiveApp: active.app,
    createdAt: row.created_at,
    invite,
  };
}

/**
 * Everyone who can sign in, active first, then invited, then deactivated, by name.
 * @returns {Promise<Array<ReturnType<typeof toPerson>>>}
 */
export async function listPeople() {
  const rows = await peopleQuery().orderByRaw("(u.status = 'disabled'), (u.status = 'invited'), lower(coalesce(u.display_name, u.email::text))");
  const invites = await latestInvites(rows.filter((r) => r.status === 'invited').map((r) => normalizeEmail(r.email)));
  return rows.map((r) => toPerson(r, r.status === 'invited' ? (invites.get(normalizeEmail(r.email)) ?? null) : null));
}

/**
 * One person for the panel: + projects (field staff's assignments), entries sent, and
 * sign-in set-up. Null when there is no such account.
 * @param {number|string} id
 */
export async function getPerson(id) {
  if (!/^\d{1,15}$/.test(String(id ?? ''))) return null;
  const row = await peopleQuery().where('u.id', Number(id)).first();
  if (!row) return null;
  const invite = row.status === 'invited' ? ((await latestInvites([normalizeEmail(row.email)])).get(normalizeEmail(row.email)) ?? null) : null;
  const person = toPerson(row, invite);
  const [projects, entries, needed] = await Promise.all([
    db('project_assignments as pa').join('projects as p', 'p.id', 'pa.project_id').where('pa.user_id', person.id).orderByRaw('lower(p.name)').select('p.id', 'p.name'),
    db('field_reports')
      .where('submitted_by', person.id)
      .first(
        db.raw('count(*)::int as sent'),
        db.raw("(count(*) filter (where status = 'needs_changes'))::int as sent_back"),
        db.raw("(count(*) filter (where status = 'pending_review'))::int as waiting"),
      ),
    person.status === 'active' ? mfaRequired({ id: person.id, roles: person.roles, mfaEnabled: person.mfaEnabled }) : Promise.resolve(!person.fieldOnly),
  ]);
  return {
    ...person,
    projects: projects.map((p) => ({ id: Number(p.id), name: p.name })),
    entries: { sent: entries?.sent ?? 0, sentBack: entries?.sent_back ?? 0, waiting: entries?.waiting ?? 0 },
    signIn: { mfaOn: person.mfaEnabled, needed: Boolean(needed) },
  };
}
