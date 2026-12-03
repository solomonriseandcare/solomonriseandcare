// Roles and capabilities, transcribed from the §4 table. Routes ask "can this user do
// X?" (can(user, 'crm.export')) instead of listing roles, so the permission table
// lives in exactly one place and a change to §4 is a one-line edit here.
//
// Capabilities only answer the role question. Data-level rules from §4 still belong
// in the services: field accounts see only assigned projects, nobody approves their
// own field entry or scores an application where they declared a conflict (§4 ²).
//
// Who reads it: middleware/auth.js (requireRole, requireCan, requireAnyCan), the admin
// sidebar and redirects (src/admin/nav.js shows only the areas a person can open),
// views and services that hide a button the person may not use (can), and the error
// handler's 403 page ("who can open this"). A person's
// roles come from user_roles, read fresh on every request by loadUser.
//
// In short: admin can do everything; Website editor (`editor`) sees and edits only the
// Website; View only (`viewer`) reads most screens and changes nothing; Field staff
// (`field`) use only the field app. Roles add up: "View only + field app" is two roles.

/** The four role keys, as seeded in the `roles` table (§5.2). */
export const ROLES = Object.freeze({
  ADMIN: 'admin',
  EDITOR: 'editor',
  VIEWER: 'viewer',
  FIELD: 'field',
});

const { ADMIN, EDITOR, VIEWER, FIELD } = ROLES;

/**
 * The words staff see for each role (Team, invites, Settings). The keys are unchanged
 * underneath: "Field staff" is `field`, "View only" is `viewer`, "Website editor" is
 * `editor`. Final polish (D4, R23; Clint and Jaemin: "let's replace the view only role
 * with Website editor"): Website editor is offered when inviting; View only stays for
 * the accounts that already hold it and is no longer offered.
 */
export const ROLE_LABELS = Object.freeze({
  [ADMIN]: 'Admin',
  [EDITOR]: 'Website editor',
  [VIEWER]: 'View only',
  [FIELD]: 'Field staff',
});

/** The order roles are listed in (most to least access in the staff site, then the field app). */
export const ROLE_ORDER = Object.freeze([ADMIN, EDITOR, VIEWER, FIELD]);

/** The roles the Invite form offers (Field staff, Admin, Website editor; final polish R23). */
export const INVITE_ROLES = Object.freeze([FIELD, ADMIN, EDITOR]);

/** Roles that may open the staff admin at /admin (field-only accounts may not, §21.1 4). */
export const ADMIN_SITE_ROLES = Object.freeze([ADMIN, EDITOR, VIEWER]);

/**
 * Capability → roles that hold it. Each line cites its §4 row. "view" cells in the
 * table become a separate `.view` capability.
 */
export const CAPABILITIES = Object.freeze({
  // Field app (assigned projects and businesses only); admin for testing.
  'field.use': [ADMIN, FIELD],
  // May use the admin shell: their own Settings tabs and the Admin guide. The Dashboard
  // itself is dashboard.view (below); a Website editor holds this and the website.*
  // capabilities only (final polish D4, R23: "Website editor should only be able to see
  // the website tab and edit the website").
  'admin.home': [ADMIN, EDITOR, VIEWER],
  // Edit website text, images, navigation, brand, emails, documents (viewer: view).
  'website.view': [ADMIN, EDITOR, VIEWER],
  'website.edit': [ADMIN, EDITOR],
  // Publish website changes, stories, business profiles, pins. When the setting
  // "Require approval before publishing" is on, an editor's publish becomes "Send for
  // approval" (§4 ¹, §8.5); the publish route checks that setting, not this map.
  'website.publish': [ADMIN, EDITOR],
  // Approving an editor's change in Approvals.
  'website.approve': [ADMIN],
  // Projects, businesses, check-in plans, field-team assignments (viewer: view).
  'projects.view': [ADMIN, VIEWER],
  'projects.edit': [ADMIN],
  // Metric definitions: edit and approve (viewer: view).
  'metrics.view': [ADMIN, VIEWER],
  'metrics.edit': [ADMIN],
  'metrics.approve': [ADMIN],
  // Review field entries: approve, needs changes, reject (viewer: view).
  'entries.view': [ADMIN, VIEWER],
  'entries.review': [ADMIN],
  // Consent records: view, add, and record a withdrawal. Viewers have no access at all,
  // because consent records name community members and children.
  'consent.manage': [ADMIN],
  // CRM.
  'crm.view': [ADMIN, VIEWER],
  'crm.edit': [ADMIN],
  'crm.export': [ADMIN],
  // University project board.
  'board.view': [ADMIN],
  'board.manage': [ADMIN],
  'board.score': [ADMIN],
  // Team: invite, roles, disable, reset MFA, sign out devices.
  'team.manage': [ADMIN],
  // Data screen (§9.14), Activity history (audit log), Settings.
  'data.manage': [ADMIN],
  'audit.view': [ADMIN],
  'settings.manage': [ADMIN],
  // Redesign (2026-12): Data insights shows what admins and viewers can read; Spending &
  // traffic is for the people who run the organization (admins, and viewers read-only);
  // only an admin spends money on a fresh Cost Explorer reading. The website part of the
  // Activity history (with Undo) is the admins' now that a Website editor sees only the
  // Website (final polish D4: "Activity Undo closes when activity.website drops editor").
  'insights.view': [ADMIN, VIEWER],
  'spending.view': [ADMIN, VIEWER],
  'spending.refresh': [ADMIN],
  'activity.website': [ADMIN],
  // Final polish (2026-12; FINAL_POLISH_PROMPT D4): the Dashboard as its own capability
  // (admins and View only; a Website editor's /admin goes to the Website instead), the
  // Projects → Recently deleted bin (Delete, Restore, Delete for good: admins), and the
  // quarterly news report (Inquiries → Quarterly reports: admins).
  'dashboard.view': [ADMIN, VIEWER],
  'projects.delete': [ADMIN],
  'news.manage': [ADMIN],
});

/**
 * Does the user hold at least one of the roles?
 * @param {{roles?: string[]}|null|undefined} user
 * @param {...string} roles
 * @returns {boolean}
 */
export function hasRole(user, ...roles) {
  if (!user || !Array.isArray(user.roles)) return false;
  return roles.some((r) => user.roles.includes(r));
}

/**
 * Is the user allowed this capability? Unknown capability names throw, so a typo in a
 * route fails loudly in tests instead of silently denying (or allowing) everyone.
 * @param {{roles?: string[]}|null|undefined} user
 * @param {keyof typeof CAPABILITIES} capability
 * @returns {boolean}
 */
export function can(user, capability) {
  const roles = CAPABILITIES[capability];
  if (!roles) throw new Error(`Unknown capability "${capability}" (see src/middleware/roles.js)`);
  return hasRole(user, ...roles);
}

/**
 * Every capability the user holds, e.g. for passing to a view or the field bootstrap
 * (no caller in src/ uses it at present).
 * @param {{roles?: string[]}|null|undefined} user
 * @returns {string[]}
 */
export function capabilitiesOf(user) {
  return Object.keys(CAPABILITIES).filter((c) => can(user, c));
}

/**
 * A person's roles in words, in ROLE_ORDER: ['admin', 'field'] → 'Admin, Field staff'.
 * Unknown keys are shown as they are, so a role added in the database is never hidden.
 * @param {string[]|null|undefined} roles
 * @returns {string}
 */
export function roleLabels(roles) {
  const list = [...new Set(roles ?? [])];
  const rank = (r) => (ROLE_ORDER.includes(r) ? ROLE_ORDER.indexOf(r) : ROLE_ORDER.length);
  return list
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .map((r) => ROLE_LABELS[r] ?? r)
    .join(', ');
}
