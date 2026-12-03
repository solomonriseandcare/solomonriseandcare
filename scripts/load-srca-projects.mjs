#!/usr/bin/env node
// Load SRCA's real programmes onto the website in place of the example data
// (scripts/srca-projects/data.js holds every word and number, with its source).
//
//   node scripts/load-srca-projects.mjs                      # dry run: prints the plan
//   node scripts/load-srca-projects.mjs --apply              # does it
//   node scripts/load-srca-projects.mjs --apply --as owner@example.org
//   node scripts/load-srca-projects.mjs --apply --content-dir /path/to/client-materials
//
// What it does, each step through the app's own services so the admin shows it like
// any other change (version history, Activity history):
//   1. Turns "Show example data" off, so every example project, pin, story, entry and
//      figure leaves the website (they stay in the database; turning it on brings them
//      back).
//   2. Writes what each number means (replacing "Needs SRCA definition"), creates the
//      two numbers SRCA counts that the seed has no row for (wash stations, microloans),
//      and approves the ones with figures for the website.
//   3. Adds the eight programmes as published projects with their tags, public text and
//      (when the client photos are in the media library) cover photos; active ones get
//      their check-in plan for the future only, so nothing starts out overdue.
//   4. Records the deck's figures as one approved baseline entry per programme, dated
//      AS_OF and naming its source, so "Where does this number come from?" finds it.
//   5. Features three programmes on the map.
//   6. Publishes the website text the client-content loader leaves open (no amounts).
//
// Safe to run again, and a later run brings this loader's own earlier words up to date
// without touching anything a person changed: a project whose address (slug) exists
// is not created again, and its name and area change only while they still hold a
// value this file loaded before (EARLIER in data.js), its summary, goals and map card
// only while the live version is this loader's (its change note) with no draft on
// top; a figure is recorded once and a pin created once per project; number text
// changes only while it still holds the seed's placeholder, this loader's own words,
// or (a number this loader created) its untouched first version; and website text only
// while it is a placeholder or this loader's own text with nothing unpublished on top. Run the
// client-content loader first (it publishes SRCA's mission, history and photos), then
// this one.
//
// Runs against whatever database the app's configuration points at: .env locally, or
// DB_* variables with NODE_ENV unset in a CloudShell VPC environment, like
// create-admin (infra/README.md step (j2)). The actor is an active admin: the one
// named by --as, or the only active admin when there is exactly one.
//
// Why a real admin account here, when load-client-content acts as "command line": the
// project, metric and pin services check capabilities (for example website.publish to
// show a project on the website) and record created_by, so they need a user. Every
// change then shows in Activity history under that admin's name.
//
// Tables (most through the services; the exceptions are marked "direct"):
//   settings              show_example_data (setSetting)
//   metric_definitions and metric_definition_versions   text, settings, approval
//   projects, project_versions, project_tags links, project_checkin_rules, checkins,
//     business_profiles (createProject, given the fixed slug; the planned-to-active
//     switch is a direct update, audited by hand)
//   field_reports, field_metric_values   the baseline entries (direct inserts, audited
//     as 'entry.baseline'; client_app_version 'srca-program-data' marks them as this
//     loader's, which is how a re-run knows a figure is already recorded)
//   map_pins, map_pin_versions   createPin, updatePin
//   content_blocks, content_versions   saveBlock, publishChanges (in one transaction,
//     the blocks locked and checked again first)
//   audit_log             every step
// Reads media and v_media_public_usable to find usable cover photos by SHA-256.
//
// Not one transaction: each step commits on its own, so a failure part-way leaves the
// earlier steps done. Re-running is the recovery, because every step checks what is
// already there first; a programme a stopped run left half-made (created, but its text
// never published) is finished by the next run. Tested by
// tests/api/srca-projects.test.js and tests/api/sweep-scripts.test.js.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { AS_OF, BLOCKS, CHANGE_NOTE, CLIENT_APP_VERSION, EARLIER, METRICS, PROJECTS, SOURCE, isLoaderNote } from './srca-projects/data.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_CONTENT_DIR = path.resolve(ROOT, '..', 'team-inputs', 'client-materials');

const USAGE = `Load SRCA's real programmes, figures and remaining website text.

Usage: node scripts/load-srca-projects.mjs [--dry-run | --apply] [--as EMAIL] [--content-dir DIR]

  --dry-run          Print the plan and change nothing (the default).
  --apply            Make the changes.
  --as EMAIL         The admin recorded as making them (default: the only active admin).
  --content-dir DIR  The client materials (photos/ inside) used to find cover photos
                     already in the media library. Default: ${DEFAULT_CONTENT_DIR}`;

// The setup placeholder (db/seed.sql), and the example text the demo seed gives the
// numbers it puts on the website (db/seed-demo.sql phase 9): both are replaced by
// SRCA's own words.
const PLACEHOLDER_METRIC_TEXT = /^\s*(needs srca definition|example text for the demonstration)/i;
/** A timestamp as milliseconds (null stays null), to compare updated_at values. */
const time = (d) => (d ? new Date(d).getTime() : null);
/** The change note metrics.createMetric gives a new number's first version. */
const CREATED_NOTE = 'First version';

/** Parse the options; dry run is the default and only --apply writes. */
function parse(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      apply: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      as: { type: 'string' },
      'content-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.apply && values['dry-run']) throw new Error('Choose --apply or --dry-run, not both.');
  return { apply: values.apply, as: values.as ?? null, contentDir: values['content-dir'] ?? DEFAULT_CONTENT_DIR, help: values.help };
}

/**
 * sha256 of each client photo that exists on disk, by file name. The photo is matched
 * in the media library by these bytes, never by file name, so a cover is only ever a
 * photo the client-content loader (or a person) actually put in the library.
 */
function photoHashes(contentDir) {
  const out = new Map();
  for (const name of new Set(PROJECTS.map((p) => p.photo).filter(Boolean))) {
    for (const file of [path.join(contentDir, 'photos', name), path.join(contentDir, name)]) {
      if (existsSync(file)) {
        out.set(name, createHash('sha256').update(readFileSync(file)).digest('hex'));
        break;
      }
    }
  }
  return out;
}

/**
 * Plan (and with --apply, make) every change, printing one line per item: the step
 * (settings, number, project, figures, map, text), the outcome, and the item.
 * Exported for tests/api/srca-projects.test.js, which runs it on a test database.
 * @param {string[]} [argv]
 * @param {{log?: (line: string) => void}} [io]
 * @returns {Promise<{applied: boolean, steps: Array<{step: string, item: string, outcome: string}>}>}
 */
export async function main(argv = process.argv.slice(2), { log = console.log } = {}) {
  const opts = parse(argv);
  if (opts.help) {
    log(USAGE);
    return { applied: false, steps: [] };
  }
  const { default: db } = await import('../src/db.js');
  const { setSetting, getSetting } = await import('../src/services/settings.js');
  const metrics = await import('../src/services/metrics.js');
  const projects = await import('../src/services/projects.js');
  const { generateForProject } = await import('../src/services/checkins.js');
  const pins = await import('../src/services/pins.js');
  const website = await import('../src/services/approvals-website.js');
  const { audit } = await import('../src/services/audit.js');
  const { clearCache, syncRegistry } = await import('../src/services/cms.js');

  const steps = [];
  const note = (step, item, outcome) => {
    steps.push({ step, item, outcome });
    log(`  ${opts.apply ? '' : '[dry run] '}${step.padEnd(9)} ${outcome.padEnd(10)} ${item}`);
  };

  // --- The actor -----------------------------------------------------------------
  // Active admins only (a disabled or still-invited account cannot act). distinct
  // because a user with several roles joins once per role row.
  const admins = await db('users as u')
    .join('user_roles as ur', 'ur.user_id', 'u.id')
    .join('roles as r', 'r.id', 'ur.role_id')
    .where({ 'u.status': 'active', 'r.key': 'admin' })
    .modify((q) => {
      if (opts.as) q.whereRaw('lower(u.email) = lower(?)', [opts.as]);
    })
    .distinct('u.id', 'u.email', 'u.display_name');
  if (admins.length !== 1) {
    throw new Error(
      opts.as
        ? `No active admin has the email ${opts.as}.`
        : `Name the admin to record these changes under with --as EMAIL (${admins.length} active admins found).`,
    );
  }
  const roles = await db('user_roles as ur').join('roles as r', 'r.id', 'ur.role_id').where('ur.user_id', admins[0].id).pluck('r.key');
  const user = { id: admins[0].id, email: admins[0].email, displayName: admins[0].display_name, roles };
  log(`${opts.apply ? 'Loading' : 'Planning'} SRCA's programmes as ${user.email} (${SOURCE}).`);

  // --- 1. Example data off --------------------------------------------------------
  if (await getSetting('show_example_data')) {
    if (opts.apply) await setSetting('show_example_data', false, user);
    note('settings', 'Show example data', 'turn off');
  } else note('settings', 'Show example data', 'already off');

  // --- 2. Numbers -----------------------------------------------------------------
  const pillarIds = new Map((await db('pillars').select('id', 'key')).map((p) => [p.key, p.id]));
  /** metric id by data.js name (key for seed metrics, label for created ones) */
  const metricIds = new Map();
  // Seed numbers are found by their fixed key. Numbers this loader creates have no key
  // in data.js; they are found by the key createMetric gave them (createdKey), so a
  // number staff renamed in the admin is still found, and failing that by their
  // published label (case-insensitive), for one created under another key. `name`
  // stays the label for them, so the figures below refer to them as before.
  for (const m of METRICS) {
    const name = m.key ?? m.label;
    let row = m.key
      ? await db('metric_definitions').where({ key: m.key }).first()
      : ((m.createdKey && (await db('metric_definitions').where({ key: m.createdKey }).first())) ??
        (await db('metric_definitions as md')
          .join('metric_definition_versions as v', 'v.id', 'md.published_version_id')
          .whereRaw('lower(v.label) = lower(?)', [m.label])
          .first('md.*')));
    if (!row && m.existing) throw new Error(`The seed's number "${m.key}" is missing.`);
    if (!row) {
      note('number', name, 'create');
      if (!opts.apply) continue;
      const s = m.settings;
      const created = await metrics.createMetric(
        { label: m.label, definitionText: m.definitionText, dedupeRuleText: m.dedupeRuleText, unit: s.unit, valueType: s.valueType, aggregation: s.aggregation, period: s.period, pillarId: pillarIds.get(s.pillarKey) ?? null, publicOrder: m.order ?? 0 },
        { user },
      );
      row = await db('metric_definitions').where({ id: created.id }).first();
    } else {
      const live = row.published_version_id ? await db('metric_definition_versions').where({ id: row.published_version_id }).first() : null;
      // A number this loader created (no seed key) that nobody has edited still holds its
      // only version, "First version" (metrics.createMetric's note), so it is ours too.
      const untouchedCreated =
        !m.key &&
        live?.change_note === CREATED_NOTE &&
        Number((await db('metric_definition_versions').where({ metric_definition_id: row.id }).count('* as n').first()).n) === 1;
      // "Ours" means nobody has written this number's text yet: still the seed's
      // placeholder, this loader's own earlier words, or our untouched first version.
      // Only then is the text replaced; a waiting draft is never written over.
      const ours = live && (PLACEHOLDER_METRIC_TEXT.test(live.definition_text ?? '') || isLoaderNote(live.change_note) || untouchedCreated);
      const same = live && live.label === m.label && live.definition_text === m.definitionText && (live.dedupe_rule_text ?? null) === (m.dedupeRuleText ?? null);
      const draft = row.draft_version_id && row.draft_version_id !== row.published_version_id;
      if (same) note('number', name, 'same text');
      else if (!ours || draft) note('number', name, 'kept (edited)');
      else {
        note('number', name, 'write text');
        if (opts.apply) {
          await metrics.saveMetricText(row.id, { label: m.label, definitionText: m.definitionText, dedupeRuleText: m.dedupeRuleText }, { user, changeNote: CHANGE_NOTE });
          await metrics.publishMetricText(row.id, { user });
        }
      }
    }
    metricIds.set(name, row?.id ?? null);
    // Approved numbers go on Our impact. updateMetricSettings is sent every current
    // setting unchanged except isPublic and publicOrder, so nothing else moves (and the
    // approval is not cleared, which happens only when the counting rule changes).
    if (m.approve && row) {
      // Public, and placed on Our impact's table unless staff have set a position.
      const order = row.public_order === 0 && m.order ? m.order : row.public_order;
      if (!row.is_public || order !== row.public_order) {
        note('number', name, row.is_public ? `position ${order}` : 'make public');
        if (opts.apply) {
          await metrics.updateMetricSettings(
            row.id,
            { unit: row.unit, valueType: row.value_type, currency: row.currency, aggregation: row.aggregation, period: row.period, pillarId: row.pillar_id, isPublic: true, publicOrder: order },
            { user },
          );
        }
      }
      if (!row.approved_at || !row.is_public) {
        note('number', name, 'approve');
        if (opts.apply) await metrics.approveMetric(row.id, { user });
      }
    } else if (m.approve) note('number', name, 'approve');
  }

  // --- 3–5. Programmes ------------------------------------------------------------
  const hashes = photoHashes(opts.contentDir);
  const types = new Map((await db('project_types').select('id', 'name')).map((t) => [t.name, t.id]));
  const foci = new Map((await db('focus_areas').select('id', 'key')).map((f) => [f.key, f.id]));
  const provinces = new Map((await db('provinces').select('id', 'name')).map((p) => [p.name, p.id]));
  const tagIds = new Map((await db('project_tags').select('id', 'slug')).map((t) => [t.slug, t.id]));

  // A new active programme is created as planned (no check-ins yet) and switched to
  // active here, so its plan starts from today rather than from a start date long past.
  // generateForProject skips projects that are not active, so the planned project got
  // no check-ins; backfill: false writes only due dates from today (STAFF_TZ,
  // srca_today()) on, so nothing starts out overdue. Also used to finish a programme an
  // interrupted run left planned (below).
  const activate = (projectId) =>
    db.transaction(async (trx) => {
      await trx('projects').where({ id: projectId }).update({ status: 'active' });
      const generated = await generateForProject(projectId, { trx, backfill: false });
      await audit({ user, id: null, ip: null, headers: {}, get: () => undefined }, { action: 'project.update', entityType: 'project', entityId: projectId, before: { status: 'planned' }, after: { status: 'active', generatedCheckins: generated, note: 'Check-ins from today on only' } }, trx);
    });

  // A programme is known by its slug (its web address), fixed in data.js.
  for (const p of PROJECTS) {
    const existing = await db('projects').where({ slug: p.slug }).first();
    // A cover only from the media library, and only while the website may show it.
    let coverId = null;
    if (p.photo && hashes.has(p.photo)) {
      const m = await db('media as m').join('v_media_public_usable as u', 'u.media_id', 'm.id').where('m.sha256', hashes.get(p.photo)).first('m.id');
      coverId = m?.id ?? null;
    }
    let projectId = existing?.id ?? null;
    if (existing) {
      // This loader's own earlier words are brought up to date; a person's edits are
      // left alone. Name and area: only while they still hold a value this file loaded
      // before (EARLIER). Summary, goals and cover: only while the live text is this
      // loader's (its change note) and no draft is waiting.
      const details = {};
      if (existing.name !== p.name && (EARLIER.names[p.slug] ?? []).includes(existing.name)) details.name = p.name;
      if (existing.area_label !== p.area && EARLIER.areas.includes(existing.area_label)) details.area_label = p.area;
      if (Object.keys(details).length) {
        note('project', p.name, 'update details');
        if (opts.apply) {
          await db.transaction(async (trx) => {
            await trx('projects').where({ id: existing.id }).update(details);
            const before = Object.fromEntries(Object.keys(details).map((k) => [k, existing[k]]));
            await audit({ user, id: null, ip: null, headers: {}, get: () => undefined }, { action: 'project.update', entityType: 'project', entityId: existing.id, before, after: { ...details, note: CHANGE_NOTE } }, trx);
          });
        }
      }
      // Photos can arrive after the project (the client-content loader adds them): a
      // project still showing this loader's text with no cover gets its cover then.
      const live = existing.published_version_id ? await db('project_versions').where({ id: existing.published_version_id }).first() : null;
      const draft = existing.draft_version_id && existing.draft_version_id !== existing.published_version_id;
      // Unfinished: an earlier run stopped part-way through creating this programme
      // (after createProject, before its text was published), leaving it on the website
      // with no text. It has never had live text, and either no draft or only this
      // loader's own. It is finished now: switched to active if data.js says so and it
      // is still planned, and its text saved and published. A draft a person wrote on it
      // is left alone, as on any project.
      const draftNote = draft ? (await db('project_versions').where({ id: existing.draft_version_id }).first('change_note'))?.change_note : null;
      const unfinished = !live && (!draft || isLoaderNote(draftNote));
      const ownText = unfinished || (live && isLoaderNote(live.change_note) && !draft);
      const cover = live?.cover_media_id ?? coverId ?? null;
      const textChanged = live && ((live.summary ?? '') !== p.summary || (live.goals ?? '') !== p.goals);
      const addCover = Boolean(coverId && live && !live.cover_media_id);
      if (ownText && (unfinished || textChanged || addCover)) {
        note('project', p.name, unfinished ? 'finish' : textChanged ? 'write text' : 'add cover');
        if (opts.apply) {
          if (unfinished && p.status === 'active' && existing.status === 'planned') await activate(existing.id);
          await projects.saveProjectText(existing.id, { summary: p.summary, goals: p.goals, coverMediaId: cover ?? '' }, { user, changeNote: CHANGE_NOTE });
          await projects.publishProjectText(existing.id, { user });
        }
      } else if (textChanged) note('project', p.name, 'kept (edited)');
      else if (!Object.keys(details).length) note('project', p.name, 'exists');
    } else {
      note('project', p.name, `add (${p.status})`);
      for (const [what, map, k] of [['kind', types, p.type], ['focus area', foci, p.focus], ['province', provinces, p.province]]) {
        if (!map.has(k)) throw new Error(`Unknown ${what} "${k}" for ${p.slug}.`);
      }
      const missingTag = p.tags.find((t) => !tagIds.has(t));
      if (missingTag) throw new Error(`Unknown tag "${missingTag}" for ${p.slug}.`);
      if (opts.apply) {
        // Created as planned (no check-ins yet) and switched to active below (activate),
        // so the plan starts from today rather than from a start date long past. The
        // fixed address (p.slug) is set in createProject's own transaction, so a run
        // that stops after it still finds the programme by that address next time.
        const out = await projects.createProject(
          {
            name: p.name,
            projectTypeId: types.get(p.type),
            focusAreaId: foci.get(p.focus),
            provinceId: provinces.get(p.province),
            areaLabel: p.area,
            publicLat: p.lat,
            publicLon: p.lon,
            status: p.status === 'active' ? 'planned' : p.status,
            startDate: p.startDate,
            isPublished: true,
            isExample: false,
            tagsSent: '1',
            tagIds: p.tags.map((t) => tagIds.get(t)),
          },
          { user, slug: p.slug },
        );
        projectId = out.project.id;
        // Each of the next steps commits on its own. A run that stops between them
        // leaves the programme unfinished, and the next run finishes it (see
        // `unfinished` above).
        if (p.status === 'active') await activate(projectId);
        await projects.saveProjectText(projectId, { summary: p.summary, goals: p.goals, coverMediaId: coverId ?? '' }, { user, changeNote: CHANGE_NOTE });
        await projects.publishProjectText(projectId, { user });
      }
    }

    // The deck's figures, as one approved baseline entry (once per project). Inserted
    // directly, not through the field-entry services: there is no phone, no GPS
    // (gps_status 'skipped') and no review step, because the user approved these
    // figures for public use (DECISIONS §47). visit_date AS_OF dates the figures; the
    // note and review comment name the source, so "Where does this number come from?"
    // leads to it. Staff can withdraw or correct it like any entry.
    if (p.figures.length) {
      const already = projectId
        ? await db('field_reports').where({ project_id: projectId, client_app_version: CLIENT_APP_VERSION }).first('id')
        : null;
      if (already) note('figures', p.name, 'recorded');
      else {
        note('figures', `${p.name}: ${p.figures.map((f) => `${f.value} ${f.what}`).join('; ')}`, 'record');
        if (opts.apply) {
          await db.transaction(async (trx) => {
            const [report] = await trx('field_reports')
              .insert({
                project_id: projectId,
                entry_type: p.entryType,
                submitted_by: user.id,
                device_created_at: trx.fn.now(),
                visit_date: AS_OF,
                note: `Programme totals from SRCA’s own records: ${p.figures.map((f) => `${f.value} ${f.what}`).join('; ')}. Source: ${SOURCE}.`,
                gps_status: 'skipped',
                status: 'approved',
                reviewed_at: trx.fn.now(),
                review_comment: `Baseline from ${SOURCE}, entered when the website was set up.`,
                client_app_version: CLIENT_APP_VERSION,
                is_example: false,
              })
              .returning('id');
            for (const f of p.figures) {
              const metricId = metricIds.get(f.metric);
              if (!metricId) throw new Error(`Number "${f.metric}" not found for ${p.slug}.`);
              await trx('field_metric_values').insert({ report_id: report.id, metric_definition_id: metricId, value: f.value });
            }
            await audit(
              { user, id: null, ip: null, headers: {}, get: () => undefined },
              { action: 'entry.baseline', entityType: 'field_report', entityId: report.id, after: { projectId, asOf: AS_OF, source: SOURCE, figures: p.figures } },
              trx,
            );
          });
        }
      }
    }

    // On the map (the tour shows only projects with an approved entry).
    if (p.pin) {
      const pin = projectId ? await db('map_pins').where({ project_id: projectId }).whereNull('deleted_at').first() : null;
      if (pin) {
        // The card's words, brought up to date while they are still this loader's.
        const live = pin.published_version_id ? await db('map_pin_versions').where({ id: pin.published_version_id }).first() : null;
        const draft = pin.draft_version_id && pin.draft_version_id !== pin.published_version_id;
        // Rewritten only while the card is this loader's own, published, with no draft:
        // a card a person edited, unpublished or has a draft on is reported and left.
        const changed = live && ((live.card_title ?? null) !== p.pin.title || (live.card_text ?? '') !== p.pin.text);
        if (!changed) note('map', p.name, 'pinned');
        else if (!isLoaderNote(live.change_note) || draft || pin.status !== 'published') note('map', p.name, 'kept (edited)');
        else {
          note('map', p.name, 'write card');
          if (opts.apply) {
            await pins.updatePin(pin.id, { cardTitle: p.pin.title, cardText: p.pin.text, updatedAt: new Date(pin.updated_at).toISOString(), changeNote: CHANGE_NOTE, status: 'published' }, { user });
          }
        }
      } else {
        note('map', p.name, 'feature');
        if (opts.apply) {
          // The pin sits on the project's area-level point (2 decimals, about 1 km),
          // never an exact location. photoConsentConfirmed is true only with a cover
          // photo, which v_media_public_usable has already cleared for public use.
          await pins.createPin(
            {
              projectId,
              cardTitle: p.pin.title,
              cardText: p.pin.text,
              span: 330,
              artKey: p.pin.art,
              photoMediaId: coverId,
              photoConsentConfirmed: Boolean(coverId),
              lat: p.lat,
              lon: p.lon,
              status: 'published',
              changeNote: CHANGE_NOTE,
            },
            { user },
          );
        }
      }
    }
  }

  // --- 6. Website text ------------------------------------------------------------
  // The CMS rows exist once the app has started on this database; syncing here (as the
  // app does at boot, and idempotent) makes a fresh database work too.
  if (opts.apply) await syncRegistry();
  const toPublish = [];
  for (const b of BLOCKS) {
    const known = await db('content_blocks').where({ key: b.key }).first('id');
    if (!known) {
      note('text', b.key, 'publish');
      toPublish.push(b);
      continue;
    }
    const block = await website.getBlock(b.key);
    const liveText = block.live?.textValue ?? null;
    const liveNote = block.live ? (await db('content_versions').where({ id: block.live.versionId }).first('change_note'))?.change_note : null;
    // Same rule as the client-content loader: replace only a placeholder or this
    // loader's own text, and never a block with unpublished changes.
    const ours = block.isPlaceholder || isLoaderNote(liveNote);
    if (block.hasDraft) note('text', b.key, 'conflict (unpublished changes)');
    else if (liveText === b.value) note('text', b.key, 'same');
    else if (!ours) note('text', b.key, 'kept (edited)');
    else {
      note('text', b.key, 'publish');
      // The state this plan was made from, checked again under lock before writing.
      toPublish.push({ ...b, planned: { liveVersionId: block.live?.versionId ?? null, draftVersionId: block.draft?.versionId ?? null, updatedAt: time(block.updatedAt) } });
    }
  }
  // Saved and published in one transaction, as the client-content loader does: the
  // planned blocks are locked (in id order, as publishChanges locks them) and read
  // again, and if anyone saved or published one since the plan above, nothing is
  // written and the run stops. An editor's save is never replaced or published under
  // this loader's note; running again plans from what is there now (a block with a
  // waiting draft is reported as a conflict and left alone).
  if (opts.apply && toPublish.length) {
    const keys = toPublish.map((b) => b.key);
    await db.transaction(async (trx) => {
      await trx('content_blocks').whereIn('key', keys).orderBy('id').forUpdate().pluck('id');
      for (const b of toPublish) {
        const now = await website.getBlock(b.key, { trx });
        const same = b.planned
          ? (now.live?.versionId ?? null) === b.planned.liveVersionId && (now.draft?.versionId ?? null) === b.planned.draftVersionId && time(now.updatedAt) === b.planned.updatedAt
          : !now.hasDraft; // planned with no row: with --apply, syncRegistry has run, so only a key the registry does not declare (getBlock refuses it above)
        if (!same) throw new Error(`${b.key} changed in the editor while this was running, so no website text was changed. Look at it, then run this again.`);
      }
      for (const b of toPublish) await website.saveBlock(b.key, { textValue: b.value, changeNote: CHANGE_NOTE }, { user, trx });
      await website.publishChanges({ keys }, { user, trx });
    });
    clearCache();
  }

  log(opts.apply ? 'Done.' : 'Dry run: nothing was changed. Run again with --apply to make these changes.');
  return { applied: opts.apply, steps };
}

// Run from the command line (not when a test imports main). The pool is closed either
// way so the process can exit; only the error's message is printed.
const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  main()
    .then(async () => {
      await (await import('../src/db.js')).closeDb();
    })
    .catch(async (err) => {
      console.error(`\nload-srca-projects failed: ${err.message}`);
      try {
        await (await import('../src/db.js')).closeDb();
      } catch {
        // the pool may never have opened
      }
      process.exitCode = 1;
    });
}
