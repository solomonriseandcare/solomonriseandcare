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
  // Admin redesign (Julian, 2026-12-01; overnight defaults "Roles (no permission
  // changes)"): Data insights for everyone who could see the underlying data before;
  // Spending & traffic for admins and viewers; the Activity history's website changes
  // (and Undo) for the people who can publish them.
  'insights.view': [ADMIN, EDITOR, VIEWER],
  'spending.view': [ADMIN, VIEWER],
  'spending.refresh': [ADMIN],
  'activity.website': [ADMIN, EDITOR],
});

/** Role names as the admin shows them (the sidebar's person block, Team). */
export const ROLE_LABELS = Object.freeze({ admin: 'Admin', editor: 'Website editor', viewer: 'View only', field: 'Field staff' });

/** Most powerful first: a person with several roles is labelled by the first. */
export const ROLE_ORDER = Object.freeze(['admin', 'editor', 'viewer', 'field']);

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
