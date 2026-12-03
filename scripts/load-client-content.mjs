#!/usr/bin/env node
// Publish SRCA's own website text and load its photos (the content pack of 2026-12-01,
// team-inputs/client-materials; TEAM_INPUTS.md §4a).
//
//   npm run content:client                                  # dry run: prints what would change
//   npm run content:client -- --apply                       # does it
//   npm run content:client -- --apply --content-dir /path/to/client-materials
//   npm run content:client -- --apply --text-only           # text only, no photos
//   npm run content:client -- --apply --photos-only         # photos only, no text
//   node scripts/load-client-content.mjs --list-files       # the files a run reads (no database)
//
// Text: scripts/client-content/content.js holds SRCA's words (committed, reviewable;
// About's mission and history edited for one voice, DECISIONS §48), plus the founding
// year from the spec's starting text, which it reads from the page code. Each block gets
// a NEW CMS VERSION through the app's own services (approvals-website saveBlock →
// publishChanges, the owner's "Publish changes"), so it shows in "See earlier
// versions", "Restore" brings the earlier text back, and Activity history records it
// under 'command line (client content)'. The board and leadership list
// (about.board.members) gets no one: the founders have their own section on About (Our
// founders, with their photos in public/img/about), so BOARD.items is empty and the list
// is only read, never written. Seed files are never touched.
//
// Photos: read at run time from <content-dir>/photos (photos.json, the JPEGs and their
// 400 px thumbs/), so they never enter git. Each goes through media.js
// uploadLibraryFile, the library's own checks (type from the bytes, EXIF/XMP/IPTC
// refused, at most 1600 px, matching thumbnail, field lengths), as an approved website
// image with SRCA's description, caption and credit. SRCA's consent for these images was
// confirmed through the team on 2026-12-01 (docs/DECISIONS.md §46). Photos marked
// internal, not for the website or duplicate, and the founders' portrait, are skipped
// without being read.
//
// Safe to run again:
// - A block whose live text already equals the target is left alone ('same').
// - The loader only publishes over text nobody has edited: the code's starting text or
//   its own earlier text (no author, and its change note). Text a person published
//   since, including a Restore, is left alone and reported ('edited', exit status 1);
//   --overwrite-edits replaces it deliberately. (A block marked keepOwnerText would keep
//   text someone wrote quietly, as 'kept'; no block is marked at present.)
// - A block with unpublished changes in the editor is never touched ('conflict').
// - A board member in BOARD.items (none at present) is not added twice if already
//   listed, and one removed in the editor is not added again.
// - A photo is matched on its SHA-256: one already in the library is not added again,
//   and one staff removed from the library is never brought back.
// Everything is checked before anything is written. The text and the list are written
// in one transaction that first locks the planned blocks and checks nobody changed them
// since the plan; if someone did, nothing is written ("run it again").
//
// Runs against whatever database the app's configuration points at: .env locally, or
// DB_* variables with NODE_ENV unset in a CloudShell VPC environment, like
// create-admin (infra/README.md step (j2)).
//
// Tables, all through the app's services (never raw writes):
//   reads   content_blocks, content_versions (who wrote the live text), content_lists
//           and its items, media (sha256, deleted_at) to find photos already loaded
//   writes  content_versions and content_blocks (saveBlock, publishChanges), the board
//           list's items (addItem; none at present), media and media_blobs
//           (uploadLibraryFile), media's alt text and caption (updateLibraryItem), and
//           audit_log rows under ACTOR_LABEL
// Then cms.clearCache() so this process's cache is fresh; the running app's own cache
// refreshes within 30 seconds, which is when visitors see the new text.
//
// Tested by tests/api/client-content.test.js (main() is exported for it).

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ACTOR_LABEL, BLOCKS, BOARD, CHANGE_NOTE, HELD_BACK, PHOTO_CREDIT, PHOTO_TEXT, PHOTOS_NEVER_LOADED, isLoaderNote } from './client-content/content.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Where the team keeps SRCA's materials, next to the repository (never inside it). */
export const DEFAULT_CONTENT_DIR = path.resolve(ROOT, '..', 'team-inputs', 'client-materials');

const USAGE = `Publish SRCA's own website text and load its photos into the media library.

Usage: npm run content:client -- [--dry-run | --apply] [--content-dir DIR]
                                 [--text-only | --photos-only] [--overwrite-edits] [--verbose]
       node scripts/load-client-content.mjs --list-files [--content-dir DIR]

  --dry-run          Print what would change and change nothing (the default).
  --apply            Make the changes.
  --content-dir DIR  The folder with photos/photos.json (or photos.json itself).
                     Default: ${DEFAULT_CONTENT_DIR}
  --text-only        Leave the photos out (no content folder needed).
  --photos-only      Leave the text and the board list out.
  --overwrite-edits  Also replace text someone published in the editor since (normally
                     left alone and reported as "edited"). Never touches unpublished
                     changes.
  --list-files       Print the files a run reads, relative to the content folder (one
                     per line, for zip -@), and stop. Needs no database.
  --verbose          Also print each block's full new text.`;

// A bad command line: the CLI prints the message and the usage text (exit status 1).
class UsageError extends Error {}

/**
 * Parse the options (strict: an unknown option is a UsageError) and refuse the
 * combinations that make no sense. Dry run is the default; only --apply writes.
 */
function parse(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        apply: { type: 'boolean' },
        'dry-run': { type: 'boolean' },
        'content-dir': { type: 'string' },
        'text-only': { type: 'boolean' },
        'photos-only': { type: 'boolean' },
        'overwrite-edits': { type: 'boolean' },
        'list-files': { type: 'boolean' },
        verbose: { type: 'boolean', short: 'v' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (err) {
    throw new UsageError(err.message);
  }
  if (values.apply && values['dry-run']) throw new UsageError('Use --dry-run or --apply, not both.');
  if (values['text-only'] && values['photos-only']) throw new UsageError('Use --text-only or --photos-only, not both.');
  if (values['list-files'] && (values.apply || values['text-only'] || values['photos-only'] || values['overwrite-edits'])) {
    throw new UsageError('--list-files only prints file names; use it with --content-dir alone.');
  }
  if (values['photos-only'] && values['overwrite-edits']) throw new UsageError('--overwrite-edits is about text; --photos-only leaves the text out.');
  return {
    apply: Boolean(values.apply),
    contentDir: path.resolve(values['content-dir'] ?? DEFAULT_CONTENT_DIR),
    textOnly: Boolean(values['text-only']),
    photosOnly: Boolean(values['photos-only']),
    overwriteEdits: Boolean(values['overwrite-edits']),
    listFiles: Boolean(values['list-files']),
    verbose: Boolean(values.verbose),
    help: Boolean(values.help),
  };
}

// ---------------------------------------------------------------------------------
// Text helpers

/**
 * Formatted text as a reader sees it, for summaries and comparisons. Not a sanitiser:
 * it only strips tags and decodes the five entities the CMS writes, so two HTML
 * versions of the same words compare equal (used to prove sanitising kept every word,
 * and to search for HELD_BACK markers).
 */
function plain(html) {
  return String(html ?? '')
    .replace(/<\/(p|li)>|<br\s*\/?>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

// Report helpers: shorten a text to a line, quote it, format a count, pad a column, and
// turn a timestamp into milliseconds so two readings of updated_at compare exactly.
const cut = (text, max = 100) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const quote = (text) => (text ? `“${cut(text)}”` : '(empty)');
const num = (n) => n.toLocaleString('en-GB');
const pad = (s, n) => String(s).padEnd(n);
const time = (d) => (d ? new Date(d).getTime() : null);

// ---------------------------------------------------------------------------------
// Photos manifest (files only: no database)

/** The folder holding photos.json: <dir>/photos, or <dir> itself. */
function photosDirOf(contentDir) {
  if (existsSync(path.join(contentDir, 'photos', 'photos.json'))) return path.join(contentDir, 'photos');
  if (existsSync(path.join(contentDir, 'photos.json'))) return contentDir;
  throw new Error(`No photos.json in ${contentDir} or its photos/ folder. Pass --content-dir, or --text-only to publish the text alone.`);
}

/** Why a photos.json entry is not loaded, or null to load it. */
function skipReason(entry) {
  if (PHOTOS_NEVER_LOADED.includes(entry.file)) return 'founders’ portrait: About uses the founders’ own photos (public/img/about)';
  const note = String(entry.note ?? '');
  if (entry.pillar === 'internal' || /internal/i.test(note)) return 'internal: not for the website';
  if (/duplicate/i.test(note)) return `duplicate (${note})`;
  if (entry.recommended_for_website !== true) return 'not marked for the website in photos.json';
  return null;
}

/**
 * Read and check photos.json: a list whose every entry names a plain .jpg file in the
 * same folder (the name pattern rules out "../" and other paths), with no name twice.
 * @returns {{dir: string, file: string, list: object[]}}
 */
function readManifest(contentDir) {
  const dir = photosDirOf(contentDir);
  const file = path.join(dir, 'photos.json');
  let list;
  try {
    list = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`${file} could not be read as JSON: ${err.message}`);
  }
  if (!Array.isArray(list)) throw new Error(`${file} should be a list of photos.`);
  const seen = new Set();
  for (const [i, e] of list.entries()) {
    if (!e || typeof e.file !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.jpe?g$/i.test(e.file)) {
      throw new Error(`${file} entry ${i + 1} has no usable "file" name (a .jpg in the same folder).`);
    }
    if (seen.has(e.file)) throw new Error(`${file} lists ${e.file} twice.`);
    seen.add(e.file);
  }
  return { dir, file, list };
}

/**
 * The files a run reads, relative to the content folder: photos.json, then each photo
 * it loads and its thumbnail. Skipped photos are not listed, so they need not be copied
 * anywhere (infra/README.md (j2) zips exactly these).
 */
function filesToRead(contentDir, manifest) {
  const rel = (f) => path.relative(contentDir, f).split(path.sep).join('/');
  const out = [rel(manifest.file)];
  const missing = [];
  for (const entry of manifest.list) {
    if (skipReason(entry)) continue;
    const full = path.join(manifest.dir, entry.file);
    if (!existsSync(full) || !statSync(full).isFile()) missing.push(rel(full));
    else out.push(rel(full));
    const thumb = path.join(manifest.dir, 'thumbs', entry.file);
    if (existsSync(thumb) && statSync(thumb).isFile()) out.push(rel(thumb));
  }
  if (missing.length) throw new Error(`photos.json lists photos to load that are not in ${manifest.dir}: ${missing.join(', ')}`);
  return out;
}

// photos.json's people_in_photo, as the library's choices. Anything else (missing, or
// "maybe") becomes 'unknown', the library's "not said". For a website image this is a
// record only: v_media_public_usable hides a site_image only when a linked consent was
// withdrawn or does not allow photos (SRCA's consent for this pack: DECISIONS §46).
const PEOPLE = { yes: 'yes', none: 'none' };

/** Read and check one photo to load (the library's own checks, before any write). */
function preparePhoto(dir, entry, media) {
  const out = { file: entry.file, pillar: entry.pillar ?? null };
  const full = path.join(dir, entry.file);
  if (!existsSync(full) || !statSync(full).isFile()) return { ...out, action: 'error', reason: `file not found: ${full}` };
  const data = readFileSync(full);
  const thumbPath = path.join(dir, 'thumbs', entry.file);
  const thumb = existsSync(thumbPath) ? readFileSync(thumbPath) : null;
  const sha256 = createHash('sha256').update(data).digest('hex');
  if (entry.sha256 && entry.sha256 !== sha256) return { ...out, action: 'error', reason: 'the file is not the one photos.json describes (SHA-256 differs)' };
  const altText = String(entry.alt_text ?? '').trim();
  if (!altText) return { ...out, action: 'error', reason: 'photos.json gives it no alt_text' };
  let info;
  try {
    ({ info } = media.checkLibraryUpload(data, thumb));
  } catch (err) {
    return { ...out, action: 'error', reason: err.message };
  }
  const fields = {
    altText,
    caption: entry.caption ?? null,
    credit: entry.credit || PHOTO_CREDIT,
    peopleInPhoto: PEOPLE[entry.people_in_photo] ?? 'unknown',
  };
  // The library's field rules (lengths, choices), so a bad entry stops the run before
  // anything is written instead of failing half-way through the photos.
  const checked = media.uploadFieldsSchema.safeParse(fields);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    return { ...out, action: 'error', reason: `${issue.path.join('.') || 'a field'} in photos.json: ${issue.message}` };
  }
  return {
    ...out,
    sha256,
    data,
    thumb,
    width: info.width,
    height: info.height,
    fields,
    consentsListed: Array.isArray(entry.consents) ? entry.consents.length : 0,
  };
}

// ---------------------------------------------------------------------------------
// Main

// Set once the app's database module is imported, so the CLI knows whether there is a
// pool to close (--help and --list-files never open one).
let dbLoaded = false;

const EDITED_NOTE = 'someone published other text in the editor since; left alone (--overwrite-edits replaces it)';

/**
 * Plan, print and (with --apply) make the changes.
 * @param {string[]} [argv]
 * @param {{log?: (line: string) => void, onPlanned?: (plan: object) => Promise<void>|void}} [opts]
 *   onPlanned: runs after the plan is printed and before anything is written (tests use
 *   it to change the database in between)
 * @returns {Promise<{apply: boolean, blocks: object[], board: object[], photos: object[],
 *   heldBack: object[], counts: object, needsAttention: boolean, help?: boolean, files?: string[]}>}
 */
export async function main(argv = process.argv.slice(2), { log = console.log, onPlanned } = {}) {
  const opts = parse(argv);
  const empty = { apply: false, blocks: [], board: [], photos: [], heldBack: [], counts: {}, needsAttention: false };
  if (opts.help) {
    log(USAGE);
    return { ...empty, help: true };
  }
  // The photo list is read (and checked) before the database is touched, so a missing
  // or malformed photos.json stops the run at once.
  const manifest = opts.textOnly ? null : readManifest(opts.contentDir);
  if (opts.listFiles) {
    const files = filesToRead(opts.contentDir, manifest);
    for (const f of files) log(f);
    return { ...empty, files };
  }
  const withText = !opts.photosOnly;

  // Imported only now, so --help, --list-files and a missing content folder need no
  // database (and so a test has chosen its database before config.js reads DB_NAME).
  const { default: config } = await import('../src/config.js');
  const { default: db } = await import('../src/db.js');
  dbLoaded = true;
  const { REGISTRY_BY_KEY, LISTS_BY_KEY } = await import('../src/content/registry.js');
  const cms = await import('../src/services/cms.js');
  const website = await import('../src/services/approvals-website.js');
  const media = await import('../src/services/media.js');
  const { scriptRequest } = await import('../src/services/audit.js');

  // --- The text: checked against the registry before the database is read ---------
  // Every problem is collected first and reported together, so one run shows all that
  // needs fixing in content.js. Rich text is sanitised here exactly as the CMS will
  // sanitise it on save, so the length check and the "same" comparison below use the
  // stored form.
  const problems = [];
  const prepared = (withText ? BLOCKS : []).map((b) => {
    const decl = REGISTRY_BY_KEY.get(b.key);
    if (!decl) {
      problems.push(`${b.key}: no such block in src/content/pages/*.js`);
      return null;
    }
    if (decl.type !== b.type) problems.push(`${b.key}: the registry says ${decl.type}, the content says ${b.type}`);
    const value = b.type === 'rich_text' ? cms.sanitizeRich(b.value) : b.value;
    if (b.type === 'rich_text' && plain(value) !== plain(b.value)) problems.push(`${b.key}: sanitising changed the words; check the HTML`);
    const length = b.type === 'rich_text' ? cms.richTextLength(value) : value.length;
    if (decl.maxLength && length > decl.maxLength) problems.push(`${b.key}: ${length} characters, the limit is ${decl.maxLength}`);
    if (!plain(value)) problems.push(`${b.key}: empty`);
    if (!isLoaderNote(b.note)) problems.push(`${b.key}: its change note does not mark it as the loader's`);
    for (const h of HELD_BACK) {
      if (h.marker && plain(value).toLowerCase().includes(h.marker.toLowerCase())) problems.push(`${b.key}: contains held-back text (${h.what})`);
    }
    return { key: b.key, type: b.type, from: b.from, note: b.note, keepOwnerText: Boolean(b.keepOwnerText), value, length, decl };
  });
  if (problems.length) throw new Error(`The client content does not fit the website:\n  ${problems.join('\n  ')}`);

  // --- Plan the blocks ----------------------------------------------------------------
  const missing = [];
  for (const b of prepared) if (!(await db('content_blocks').where({ key: b.key }).first('id'))) missing.push(b.key);
  if (withText && !(await db('content_lists').where({ key: BOARD.listKey }).first('id'))) missing.push(BOARD.listKey);
  if (missing.length) {
    throw new Error(`Not in the database yet: ${missing.join(', ')}. Start the app once against this database (it adds every block when it starts), then run this again.`);
  }

  // Each block's plan is made from its live version, its draft (if any) and who wrote
  // the live version. Nothing is written in this loop.
  const blocks = [];
  for (const b of prepared) {
    const block = await website.getBlock(b.key);
    if (block.type !== b.type) throw new Error(`${b.key} is stored as ${block.type}, not ${b.type}; nothing was changed.`);
    if (block.maxLength && b.length > block.maxLength) throw new Error(`${b.key}: ${b.length} characters, the database's limit is ${block.maxLength}; nothing was changed.`);
    const live = block.live?.textValue ?? null;
    // Who wrote the live version: nobody (the code's starting text, or this loader's
    // earlier text) or a person (an edit, an approval, a Restore).
    const origin = block.live ? await db('content_versions').where({ id: block.live.versionId }).first('created_by', 'change_note') : null;
    const untouched = !origin || (origin.created_by == null && (origin.change_note === cms.STARTING_NOTE || isLoaderNote(origin.change_note)));
    const entry = {
      key: b.key,
      page: block.page,
      section: block.section,
      type: b.type,
      from: b.from,
      changeNote: b.note,
      value: b.value,
      before: live,
      wasPlaceholder: block.isPlaceholder,
      length: b.length,
      maxLength: block.maxLength,
      // The state the plan was made from, checked again under lock before writing.
      planned: { liveVersionId: block.live?.versionId ?? null, draftVersionId: block.draft?.versionId ?? null, updatedAt: time(block.updatedAt) },
      updatedAt: block.updatedAt,
    };
    const liveText = b.type === 'rich_text' ? plain(live) : String(live ?? '').trim();
    // The decision ladder, first match wins:
    //   same      the live text already is the target
    //   conflict  a draft with other text waits in the editor (never touched)
    //   kept      keepOwnerText and a person wrote non-empty live text (none marked now)
    //   edited    a person published other text, and no --overwrite-edits
    //   publish   save:false when the target is already the draft, else save then publish
    if (live === b.value) blocks.push({ ...entry, action: 'same' });
    else if (block.draft && block.draft.textValue !== b.value) {
      blocks.push({ ...entry, action: 'conflict', note: `unpublished changes are waiting in the editor${block.approval ? ' for approval' : ''}; publish or discard them, then run this again` });
    } else if (b.keepOwnerText && !untouched && liveText) blocks.push({ ...entry, action: 'kept', note: 'someone wrote this introduction in the editor; left alone' });
    else if (!b.keepOwnerText && !untouched && !opts.overwriteEdits) blocks.push({ ...entry, action: 'edited', note: EDITED_NOTE });
    else if (block.draft) blocks.push({ ...entry, action: 'publish', save: false, note: 'this text is already saved as a draft; it is published' });
    else if (untouched || b.keepOwnerText) blocks.push({ ...entry, action: 'publish', save: true });
    else blocks.push({ ...entry, action: 'publish', save: true, note: 'replaces text someone published in the editor (--overwrite-edits)' });
  }

  // --- Plan the board and leadership list -----------------------------------------------
  const listDecl = LISTS_BY_KEY.get(BOARD.listKey);
  // A list item's field as text: 'live' is what visitors see, 'current' is the newest
  // (the draft when there is one, else live).
  const textOf = (blk, which) => String(blk?.[which]?.textValue ?? '').trim();
  const board = [];
  let adding = 0;
  if (withText) {
    const list = await website.getList(BOARD.listKey);
    const removed = await website.removedItems(BOARD.listKey);
    for (const m of BOARD.items) {
      const match = list.items.find((it) => textOf(it.fields.name, 'current') === m.name);
      if (match) {
        const liveSame = textOf(match.fields.name, 'live') === m.name && textOf(match.fields.role, 'live') === m.role;
        const draftSame = textOf(match.fields.name, 'current') === m.name && textOf(match.fields.role, 'current') === m.role;
        if (match.status === 'published' && liveSame) board.push({ ...m, action: 'same', itemId: match.id });
        else if (match.status === 'draft' && draftSame) board.push({ ...m, action: 'publish', itemId: match.id, note: 'already added as a draft; it is published' });
        else board.push({ ...m, action: 'conflict', itemId: match.id, note: 'the list already has this name with other details or unpublished changes; left as it is' });
      } else if (removed.some((r) => String(r.title).trim() === m.name)) {
        board.push({ ...m, action: 'removed', note: 'removed from the list in the editor earlier; not added again' });
      } else {
        board.push({ ...m, action: 'add' });
      }
    }
    adding = board.filter((m) => m.action === 'add').length;
    if (listDecl.maxItems && list.items.length + adding > listDecl.maxItems) {
      throw new Error(`${BOARD.listKey} can hold ${listDecl.maxItems} items; adding ${adding} would pass that. Nothing was changed.`);
    }
  }

  // --- Plan the photos ------------------------------------------------------------------
  const photos = [];
  if (manifest) {
    const bySha = new Map();
    for (const entry of manifest.list) {
      const reason = skipReason(entry);
      if (reason) {
        photos.push({ file: entry.file, pillar: entry.pillar ?? null, action: 'skip', reason });
        continue;
      }
      // The team's corrections to photos.json's words, if any (PHOTO_TEXT).
      const ph = preparePhoto(manifest.dir, { ...entry, ...(PHOTO_TEXT[entry.file] ?? {}) }, media);
      if (ph.action === 'error') {
        photos.push(ph);
        continue;
      }
      if (bySha.has(ph.sha256)) {
        photos.push({ ...ph, action: 'skip', reason: `the same picture as ${bySha.get(ph.sha256)}` });
        continue;
      }
      bySha.set(ph.sha256, ph.file);
      // Every library row with these exact bytes, deleted ones included (a deleted row
      // means staff removed it: never add it back). BOARD_FILE_SQL leaves out files
      // attached to the university project board, which share the media table.
      const rows = await db('media as m')
        .where({ 'm.sha256': ph.sha256, 'm.kind': 'site_image' })
        .whereRaw(`not ${media.BOARD_FILE_SQL}`)
        .orderBy('m.created_at')
        .select('m.id', 'm.deleted_at', 'm.alt_text', 'm.caption');
      const kept = rows.find((r) => !r.deleted_at);
      // A photo already loaded keeps its words, unless they are still photos.json's own
      // and the team has corrected them since (PHOTO_TEXT): then the correction is made.
      const fix = PHOTO_TEXT[entry.file];
      const wordsDiffer = kept && ((kept.alt_text ?? '') !== ph.fields.altText || (kept.caption ?? null) !== (ph.fields.caption ?? null));
      const stillOriginal = kept && (kept.alt_text ?? '') === String(entry.alt_text ?? '').trim() && (kept.caption ?? null) === (entry.caption ?? null);
      if (kept && fix && wordsDiffer && stillOriginal) photos.push({ ...ph, action: 'reword', mediaId: kept.id });
      else if (kept) photos.push({ ...ph, action: 'same', mediaId: kept.id });
      else if (rows.length) photos.push({ ...ph, action: 'removed', mediaId: rows[0].id, reason: 'removed from the library by staff earlier; not added again' });
      else photos.push({ ...ph, action: 'add' });
    }
  }

  // --- Report the plan ------------------------------------------------------------------
  const photoErrors = photos.filter((p) => p.action === 'error');
  const counts = {
    blocksToPublish: blocks.filter((b) => b.action === 'publish').length,
    blocksSame: blocks.filter((b) => b.action === 'same').length,
    blocksConflict: blocks.filter((b) => b.action === 'conflict').length,
    blocksEdited: blocks.filter((b) => b.action === 'edited').length,
    blocksKept: blocks.filter((b) => b.action === 'kept').length,
    itemsToAdd: adding,
    itemsToPublish: board.filter((m) => m.action === 'publish').length,
    itemsSame: board.filter((m) => m.action === 'same').length,
    photosToAdd: photos.filter((p) => p.action === 'add').length,
    photosToReword: photos.filter((p) => p.action === 'reword').length,
    photosSame: photos.filter((p) => p.action === 'same').length,
    photosSkipped: photos.filter((p) => p.action === 'skip' || p.action === 'removed').length,
    photoErrors: photoErrors.length,
  };

  log(`SRCA client content: ${opts.apply ? 'APPLY' : 'DRY RUN (nothing is changed; add --apply to make these changes)'}`);
  log(`Database: ${config.db.name} on ${config.db.host}:${config.db.port}`);
  log('');
  if (withText) {
    log(`Website text (${blocks.length} blocks, new versions published as “${ACTOR_LABEL}”)`);
    for (const b of blocks) {
      const where = `${b.page} › ${b.section}`;
      if (b.action === 'same') {
        log(`  ${pad('same', 9)} ${pad(b.key, 34)} ${where}: the text is already live`);
        continue;
      }
      log(`  ${pad(b.action, 9)} ${pad(b.key, 34)} ${where}${b.note ? ` (${b.note})` : ''}`);
      const before = b.type === 'rich_text' ? plain(b.before) : String(b.before ?? '');
      log(`            now: ${b.wasPlaceholder ? '[needs-content placeholder] ' : ''}${quote(before)}`);
      const after = b.type === 'rich_text' ? plain(b.value) : b.value;
      log(`            new: ${quote(after)} (${num(b.length)} of ${num(b.maxLength)} characters; from ${b.from})`);
      if (opts.verbose) log(`            full: ${b.value}`);
    }
    log('');
    if (board.length) {
      log(`Board and leadership members (${BOARD.listKey}), without photos`);
      for (const m of board) log(`  ${pad(m.action, 9)} ${m.name}, ${m.role}${m.note ? ` (${m.note})` : ''}`);
    } else {
      log(`Board and leadership members (${BOARD.listKey}): none, the founders are on About › Our founders`);
    }
  } else {
    log('Website text and board list: left out (--photos-only)');
  }
  log('');
  if (manifest) {
    log(`Photos (${manifest.file}, ${manifest.list.length} listed), as approved website images credited “${PHOTO_CREDIT}”`);
    for (const p of photos) {
      if (p.action === 'skip' || p.action === 'error' || p.action === 'removed') {
        log(`  ${pad(p.action, 9)} ${pad(p.file, 34)} ${p.reason}`);
      } else {
        const consents = p.consentsListed ? ` (photos.json lists ${p.consentsListed} consent record(s); add them in People & consent)` : '';
        log(`  ${pad(p.action, 9)} ${pad(p.file, 34)} ${p.width}×${p.height}, people: ${p.fields.peopleInPhoto}, ${quote(p.fields.altText)}${consents}`);
      }
    }
  } else {
    log('Photos: left out (--text-only)');
  }
  log('');
  log('Held back until SRCA confirms (never published by this script):');
  for (const h of HELD_BACK) log(`  - ${h.what}`);
  log('');

  const needsAttention = counts.blocksConflict > 0 || counts.blocksEdited > 0 || photoErrors.length > 0 || board.some((m) => m.action === 'conflict');
  const result = { apply: opts.apply, blocks, board, photos: photos.map(({ data, thumb, ...p }) => p), heldBack: HELD_BACK, counts, needsAttention };

  if (photoErrors.length) {
    log(`${photoErrors.length} photo(s) can’t be loaded as they are (listed above). Fix them in the content folder and run this again.${opts.apply ? ' Nothing was changed.' : ''}`);
    return result;
  }
  const textWork = counts.blocksToPublish + counts.itemsToAdd + counts.itemsToPublish;
  if (!opts.apply) {
    log(`Would publish ${counts.blocksToPublish} block(s), add ${counts.itemsToAdd} and publish ${counts.itemsToAdd + counts.itemsToPublish} list item(s), and load ${counts.photosToAdd} photo(s)${counts.photosToReword ? ` and correct the words of ${counts.photosToReword}` : ''}. ${counts.blocksSame + counts.itemsSame + counts.photosSame} already done, ${counts.blocksEdited + counts.blocksKept + counts.blocksConflict} block(s) left alone, ${counts.photosSkipped} photo(s) skipped.`);
    return result;
  }
  if (!textWork && !counts.photosToAdd && !counts.photosToReword) {
    log(needsAttention ? 'Nothing was changed. Some items need a person (listed above).' : 'Nothing to change: everything is already in place.');
    return result;
  }
  if (onPlanned) await onPlanned(result);

  // --- Apply ---------------------------------------------------------------------------
  // The command line acts with the owner's authority (it already holds the app's
  // database login, like create-admin), so publishChanges applies the owner's §8.7
  // guardrails. It is nobody's account: versions record no author and audit rows carry
  // ACTOR_LABEL.
  const req = scriptRequest(ACTOR_LABEL);
  const actor = { id: null, roles: ['admin'] };
  const changedWhileRunning = (what) =>
    new Error(`${what} changed in the editor while this was running, so nothing was changed. Look at it, then run this again.`);
  let published = 0;
  if (textWork) {
    const toPublish = blocks.filter((x) => x.action === 'publish');
    await db.transaction(async (trx) => {
      // Lock the planned blocks (in id order, as publishChanges does) and check that
      // nobody saved or published them since the plan: a save that lands in between
      // must not be replaced, and a draft that changed must not be published under
      // this script's name.
      if (toPublish.length) {
        await trx('content_blocks').whereIn('key', toPublish.map((b) => b.key)).orderBy('id').forUpdate().pluck('id');
      }
      for (const b of toPublish) {
        const now = await website.getBlock(b.key, { trx });
        const same =
          (now.live?.versionId ?? null) === b.planned.liveVersionId &&
          (now.draft?.versionId ?? null) === b.planned.draftVersionId &&
          time(now.updatedAt) === b.planned.updatedAt &&
          (b.save || now.draft?.textValue === b.value);
        if (!same) throw changedWhileRunning(b.key);
      }
      if (board.some((m) => m.action === 'add' || m.action === 'publish')) {
        // The list row is the lock "Add an item" takes, so nobody adds the same member meanwhile.
        await trx('content_lists').where({ key: BOARD.listKey }).forUpdate().first('id');
        const listNow = await website.getList(BOARD.listKey, { trx });
        for (const m of board) {
          const it = listNow.items.find((x) => (m.action === 'publish' ? x.id === m.itemId : textOf(x.fields.name, 'current') === m.name));
          if (m.action === 'add' && it) throw changedWhileRunning(`${BOARD.listKey} (${m.name})`);
          if (m.action === 'publish' && !(it?.status === 'draft' && textOf(it.fields.name, 'current') === m.name && textOf(it.fields.role, 'current') === m.role)) {
            throw changedWhileRunning(`${BOARD.listKey} (${m.name})`);
          }
        }
      }

      const keys = [];
      for (const b of toPublish) {
        if (b.save) {
          await website.saveBlock(b.key, { textValue: b.value, changeNote: b.changeNote, expectedUpdatedAt: new Date(b.updatedAt).toISOString() }, { req, user: actor, trx });
        }
        keys.push(b.key);
      }
      const fieldKeys = (itemId) => listDecl.fields.map((f) => `${BOARD.listKey}.${itemId}.${f.name}`);
      for (const m of board) {
        if (m.action === 'add') {
          const { item } = await website.addItem(BOARD.listKey, { name: m.name, role: m.role }, { req, user: actor, trx, changeNote: CHANGE_NOTE });
          m.itemId = item.id;
          keys.push(...fieldKeys(item.id));
        } else if (m.action === 'publish') {
          keys.push(...fieldKeys(m.itemId));
        }
      }
      const out = await website.publishChanges({ keys }, { req, user: actor, trx });
      published = out.published;
    });
    // Check what visitors will now see.
    for (const b of toPublish) {
      const now = await website.getBlock(b.key);
      if (now.live?.textValue !== b.value) throw new Error(`${b.key} did not end up live as expected; check it in the editor.`);
      b.action = 'published';
    }
    for (const m of board.filter((x) => x.action === 'add' || x.action === 'publish')) m.action = 'published';
  }

  // Photos come after the text transaction, one upload at a time, each in its own
  // transaction inside media.js. A failure part-way leaves the earlier photos loaded;
  // a second run finds them by SHA-256 ('same') and carries on with the rest.
  let loaded = 0;
  for (const p of photos.filter((x) => x.action === 'add')) {
    const { item, duplicate } = await media.uploadLibraryFile({ data: p.data, thumb: p.thumb, fields: p.fields }, { req });
    p.mediaId = item.id;
    p.action = duplicate ? 'same' : 'loaded';
    if (!duplicate) loaded += 1;
  }
  let reworded = 0;
  for (const p of photos.filter((x) => x.action === 'reword')) {
    await media.updateLibraryItem(p.mediaId, { altText: p.fields.altText, caption: p.fields.caption ?? '' }, { req });
    p.action = 'reworded';
    reworded += 1;
  }
  cms.clearCache();

  result.blocks = blocks;
  result.board = board;
  result.photos = photos.map(({ data, thumb, ...p }) => p);
  result.counts = { ...counts, published, photosLoaded: loaded, photosReworded: reworded };
  log(`Done: ${published} change(s) published (${blocks.filter((b) => b.action === 'published').length} block(s), ${board.filter((m) => m.action === 'published').length} list item(s)) and ${loaded} photo(s) loaded${reworded ? `, ${reworded} photo(s) reworded` : ''}.`);
  if (published) log('Visitors see the new text within 30 seconds. Every change is in Activity history and can be undone from "See earlier versions".');
  if (needsAttention) log('Some items were left alone (listed above). Deal with them, then run this again.');
  return result;
}

// ---------------------------------------------------------------------------------
// Command line

// import.meta.main is Node 24's; the path comparison covers an older Node in CloudShell.
const runDirectly = import.meta.main ?? (Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url));
if (runDirectly) {
  try {
    const result = await main();
    if (result.needsAttention) process.exitCode = 1;
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`${err.message}\n\n${USAGE}`);
    } else {
      // Plain message only: error objects can carry query parameters.
      console.error(`load-client-content failed: ${err.message}`);
    }
    process.exitCode = 1;
  } finally {
    if (dbLoaded) await (await import('../src/db.js')).closeDb();
  }
}
