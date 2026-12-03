// The project states every reader agrees on (D7, D8; F9).
//
// Live (D8): a project is live when it is not a draft and not in Recently deleted:
// `not is_draft and deleted_at is null`. Drafts and deleted projects leave every
// reader: field bootstrap, check-ins, All projects, badges, Data, follows, emails, AI,
// flyers and the public numbers. Public pages need no extra filter (the migration's
// CHECKs keep drafts and deleted projects unpublished); everything else applies
// LIVE_PROJECT_SQL or liveProjectSql(alias) in the file it owns.
//
// Example projects (D7, call 20): on the public site an example project shows when
// either switch is on: show_example_data (local seeds) or show_example_projects (the
// Website page's "Show example projects on the website"). exampleProjectVisible(column)
// is that rule for a JS-side query. It is for the public site's project cards, pages,
// map pins and business profiles only: totals, key figures, donations, follows, emails,
// the AI report, flyers, the field app, badges, Data and the CRM never admit example
// rows this way (public-safe.js filters `not is_example` explicitly).
//
// srca_show_example_data() and srca_show_example_projects() are SQL functions
// (db/schema.sql) that read the two settings, so the rule is evaluated in the database
// at query time and every page agrees the moment an admin flips a switch.
//
// Security: these helpers build SQL text by interpolation (an alias or a column name),
// so they accept only a plain identifier and throw otherwise. They are always called
// with constants from code, never with request input. No tables are written.

import db from '../db.js';

// Aliases and column names are code constants; checked anyway because they are
// interpolated into SQL.
const IDENT = /^[a-z_][a-z0-9_]*$/;
const COLUMN = /^([a-z_][a-z0-9_]*\.)?[a-z_][a-z0-9_]*$/;

/**
 * The live rule for a projects alias, as a SQL fragment.
 * @param {string} [alias] the alias projects has in the query (default p)
 * @returns {string} e.g. "(not p.is_draft and p.deleted_at is null)"
 */
export function liveProjectSql(alias = 'p') {
  if (!IDENT.test(alias)) throw new Error(`Not a table alias: ${alias}`);
  return `(not ${alias}.is_draft and ${alias}.deleted_at is null)`;
}

/** The live rule on `projects as p` (D8). */
export const LIVE_PROJECT_SQL = liveProjectSql('p');

/**
 * Whether a project row is live. Accepts database rows (is_draft, deleted_at) and
 * view models (isDraft, deletedAt).
 * @param {{is_draft?: boolean, deleted_at?: Date|string|null, isDraft?: boolean, deletedAt?: Date|string|null}|null|undefined} project
 */
export function isLiveProject(project) {
  if (!project) return false;
  const draft = project.is_draft ?? project.isDraft ?? false;
  const deletedAt = project.deleted_at ?? project.deletedAt ?? null;
  return !draft && deletedAt == null;
}

/**
 * The public-site example rule for one is_example column (D7), as a SQL fragment.
 * @param {string} [column] e.g. 'p.is_example'
 */
export function exampleProjectVisibleSql(column = 'p.is_example') {
  if (!COLUMN.test(column)) throw new Error(`Not a column: ${column}`);
  return `(srca_show_example_data() or srca_show_example_projects() or not ${column})`;
}

/**
 * The same rule as a knex raw for .where()/.andWhere() (D7). Public site only: project
 * cards, project pages, map pins and business profiles.
 * @param {string} [column]
 */
export function exampleProjectVisible(column = 'p.is_example') {
  return db.raw(exampleProjectVisibleSql(column));
}
