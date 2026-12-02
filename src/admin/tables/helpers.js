// Column builders and shared option lists for the Data screen's table descriptors
// (src/admin/tables.js, src/admin/tables/crm.js). Short on purpose: every table is
// described with them. The column fields they produce are documented at the top of
// src/admin/tables.js.

export const col = (name, label, type, extra = {}) => ({ name, label, type, ...extra });
export const idKey = (label = 'Number') => col('id', label, 'key', { readOnly: true });
export const uuidKey = (label = 'Identifier') => col('id', label, 'uuid', { readOnly: true, help: 'Made by the system or the phone.' });
export const text = (name, label, maxLength, extra) => col(name, label, 'text', { maxLength, ...extra });
export const longtext = (name, label, maxLength, extra) => col(name, label, 'longtext', { maxLength, ...extra });
export const int = (name, label, min, max, extra) => col(name, label, 'integer', { min, max, ...extra });
export const dec = (name, label, extra) => col(name, label, 'decimal', extra);
export const bool = (name, label, extra) => col(name, label, 'boolean', extra);
export const date = (name, label, extra) => col(name, label, 'date', extra);
export const when = (name, label, extra) => col(name, label, 'datetime', extra);
export const ref = (name, label, table, extra) => col(name, label, 'ref', { ref: table, ...extra });
export const choice = (name, label, options, extra) => col(name, label, 'choice', { options, ...extra });
export const secret = (name, label) => col(name, label, 'secret', { readOnly: true });
export const json = (name, label, extra) => col(name, label, 'json', extra);

export const createdAt = (label = 'Added') => when('created_at', label, { readOnly: true });
export const updatedAt = () => when('updated_at', 'Last changed', { readOnly: true });
export const stamps = () => [createdAt(), updatedAt()];
export const example = () => bool('is_example', 'Example data', { help: 'Sample data for the demo. The public site labels it “Example”.' });

/** The state columns every publishable record shares (§5.1, db/schema.sql). */
export const publishState = (versionsTable) => [
  ref('published_version_id', 'Version on the website', versionsTable, { readOnly: true }),
  ref('draft_version_id', 'Newest saved version', versionsTable, { readOnly: true }),
  ref('published_by', 'Published by', 'users', { readOnly: true }),
  when('published_at', 'Published', { readOnly: true }),
  ref('approval_requested_by', 'Sent for approval by', 'users', { readOnly: true }),
  when('approval_requested_at', 'Sent for approval', { readOnly: true }),
  longtext('approval_note', 'Note from the approver', 1000, { readOnly: true }),
];

/** The columns every *_versions table shares besides its own fields. */
export const versionMeta = (recordColumn, recordLabel, recordTable) => [
  idKey('Version number'),
  ref(recordColumn, recordLabel, recordTable, { required: true, fixed: true }),
  int('version_no', 'Version', 1, 2147483647, { readOnly: true }),
];
export const versionTail = () => [
  ref('created_by', 'Saved by', 'users', { readOnly: true }),
  text('change_note', 'Change note', 500, { help: 'Optional: what changed and why.' }),
  createdAt('Saved'),
];


// Relationship types of a CRM record (crm_records.relationship_type's CHECK).
export const RELATIONSHIP_TYPES = [
  ['donor', 'Individual donor'],
  ['funder', 'Funder'],
  ['business', 'Business'],
  ['university', 'University'],
  ['nonprofit', 'Nonprofit'],
  ['volunteer_mentor', 'Volunteer or mentor'],
  ['other', 'Other'],
];
