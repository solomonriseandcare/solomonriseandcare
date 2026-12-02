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
/** The change note metrics.createMetric gives a new number's first version. */
const CREATED_NOTE = 'First version';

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

/** sha256 of each client photo that exists on disk, by file name. */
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
  for (const m of METRICS) {
    const name = m.key ?? m.label;
    let row = m.key
      ? await db('metric_definitions').where({ key: m.key }).first()
      : await db('metric_definitions as md')
          .join('metric_definition_versions as v', 'v.id', 'md.published_version_id')
          .whereRaw('lower(v.label) = lower(?)', [m.label])
          .first('md.*');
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
      const ownText = live && isLoaderNote(live.change_note) && !draft;
      const cover = live?.cover_media_id ?? coverId ?? null;
      const textChanged = live && ((live.summary ?? '') !== p.summary || (live.goals ?? '') !== p.goals);
      const addCover = Boolean(coverId && live && !live.cover_media_id);
      if (ownText && (textChanged || addCover)) {
        note('project', p.name, textChanged ? 'write text' : 'add cover');
        if (opts.apply) {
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
        // Created as planned (no check-ins yet) and switched to active below, so the
        // plan starts from today rather than from a start date long past.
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
          { user },
        );
        projectId = out.project.id;
        // createProject made the slug from the name; this programme's address is fixed.
        await db('projects').where({ id: projectId }).update({ slug: p.slug });
        if (p.status === 'active') {
          await db.transaction(async (trx) => {
            await trx('projects').where({ id: projectId }).update({ status: 'active' });
            const generated = await generateForProject(projectId, { trx, backfill: false });
            await audit({ user, id: null, ip: null, headers: {}, get: () => undefined }, { action: 'project.update', entityType: 'project', entityId: projectId, before: { status: 'planned' }, after: { status: 'active', generatedCheckins: generated, note: 'Check-ins from today on only' } }, trx);
          });
        }
        await projects.saveProjectText(projectId, { summary: p.summary, goals: p.goals, coverMediaId: coverId ?? '' }, { user, changeNote: CHANGE_NOTE });
        await projects.publishProjectText(projectId, { user });
      }
    }

    // The deck's figures, as one approved baseline entry (once per project).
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
    const ours = block.isPlaceholder || isLoaderNote(liveNote);
    if (block.hasDraft) note('text', b.key, 'conflict (unpublished changes)');
    else if (liveText === b.value) note('text', b.key, 'same');
    else if (!ours) note('text', b.key, 'kept (edited)');
    else {
      note('text', b.key, 'publish');
      toPublish.push(b);
    }
  }
  if (opts.apply && toPublish.length) {
    for (const b of toPublish) await website.saveBlock(b.key, { textValue: b.value, changeNote: CHANGE_NOTE }, { user });
    await website.publishChanges({ keys: toPublish.map((b) => b.key) }, { user });
    clearCache();
  }

  log(opts.apply ? 'Done.' : 'Dry run: nothing was changed. Run again with --apply to make these changes.');
  return { applied: opts.apply, steps };
}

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
