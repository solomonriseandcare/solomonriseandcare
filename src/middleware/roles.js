// Roles and capabilities, transcribed from the §4 table. Routes ask "can this user do
// X?" (can(user, 'crm.export')) instead of listing roles, so the permission table
// lives in exactly one place and a change to §4 is a one-line edit here.
//
// Capabilities only answer the role question. Data-level rules from §4 still belong
// in the services: field accounts see only assigned projects, nobody approves their
// own field entry or scores an application where they declared a conflict (§4 ²).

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
 * underneath: "Field staff" is `field`, "View only" is `viewer`. `editor` stays for the
 * accounts that already hold it, shown as "Website editor", and is not offered when
 * inviting someone new (DECISIONS: "Role names in the redesign").
 */
export const ROLE_LABELS = Object.freeze({
  [ADMIN]: 'Admin',
  [EDITOR]: 'Website editor',
  [VIEWER]: 'View only',
  [FIELD]: 'Field staff',
});

/** The order roles are listed in (most to least access in the staff site, then the field app). */
export const ROLE_ORDER = Object.freeze([ADMIN, EDITOR, VIEWER, FIELD]);

/** The roles the Invite form offers (Field staff, Admin, View only; brief: Team). */
export const INVITE_ROLES = Object.freeze([FIELD, ADMIN, VIEWER]);

/** Roles that may open the staff admin at /admin (field-only accounts may not, §21.1 4). */
export const ADMIN_SITE_ROLES = Object.freeze([ADMIN, EDITOR, VIEWER]);

/**
 * Capability → roles that hold it. Each line cites its §4 row. "view" cells in the
 * table become a separate `.view` capability.
 */
export const CAPABILITIES = Object.freeze({
  // Field app (assigned projects and businesses only); admin for testing.
  'field.use': [ADMIN, FIELD],
  // Admin home and dashboards.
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
  'projects.view': [ADMIN, EDITOR, VIEWER],
  'projects.edit': [ADMIN, EDITOR],
  // Metric definitions: edit and approve (editor and viewer: view).
  'metrics.view': [ADMIN, EDITOR, VIEWER],
  'metrics.edit': [ADMIN],
  'metrics.approve': [ADMIN],
  // Review field entries: approve, needs changes, reject (viewer: view).
  'entries.view': [ADMIN, EDITOR, VIEWER],
  'entries.review': [ADMIN, EDITOR],
  // Consent records: view, add, and record a withdrawal. Viewers have no access at all,
  // because consent records name community members and children.
  'consent.manage': [ADMIN, EDITOR],
  // CRM.
  'crm.view': [ADMIN, EDITOR, VIEWER],
  'crm.edit': [ADMIN, EDITOR],
  'crm.export': [ADMIN],
  // University project board. Editors must see applications to score them.
  'board.view': [ADMIN, EDITOR],
  'board.manage': [ADMIN],
  'board.score': [ADMIN, EDITOR],
  // Team: invite, roles, disable, reset MFA, sign out devices.
  'team.manage': [ADMIN],
  // Data screen (§9.14), Activity history (audit log), Settings.
  'data.manage': [ADMIN],
  'audit.view': [ADMIN],
  'settings.manage': [ADMIN],
  // Redesign (2026-12): new screens, no change to who may do what before. Data insights
  // shows what admin, editor and viewer could already read; Spending & traffic is for
  // the people who run the organization (admins, and viewers read-only); only an admin
  // spends money on a fresh Cost Explorer reading; editors see the website part of the
  // Activity history (the changes they could publish).
  'insights.view': [ADMIN, EDITOR, VIEWER],
  'spending.view': [ADMIN, VIEWER],
  'spending.refresh': [ADMIN],
  'activity.website': [ADMIN, EDITOR],
  // Final polish (2026-12; FINAL_POLISH_PROMPT D4). Added without narrowing anyone yet:
  // the Dashboard as its own capability (admins and View only; the Website editor is
  // narrowed to the Website by the team lane, which moves the Dashboard onto this), the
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
 * Every capability the user holds, e.g. for passing to a view or the field bootstrap.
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
