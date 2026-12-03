// Example projects on the live site (final polish R39, call 20, D7): db/seed-demo.sql's
// phase 10 and the switch "Show example projects on the website".
//
// The database is built the way production's is: schema and seed, then the demo seed's
// earlier phases (2-9, which production already has), then what production adds on top
// (SRCA's own projects and indicator wording, example data switched off). On it:
//   - phase 10 stops clearly, changing nothing, while phase 2's example account is
//     missing; db-init refuses the whole file on a database with real projects;
//   - `db-init --seed-demo-only --phase 10` changes no row outside the new example
//     projects and their own rows (every table compared row for row, metric
//     definitions and their versions included), and a second run, alone or as part of
//     the whole file, changes nothing at all;
//   - the ten projects are where the plan says: one in each province and Honiara, at
//     points on land or within 2 km of it in the map's own coastline, inside the box,
//     with 2-4 indicators, 4-10 approved entries over the last twelve months, goals
//     reading 40-90 %, a picture with nobody in it, and a featured pin;
//   - with both switches off nothing example reaches the website, the admin's waiting
//     lists, the inquiry form or the field app; with "Show example projects on the
//     website" on, the tour shows them badged (and says what the badge means beside
//     SRCA's own stop), their figures, goals and pictures are public, and the totals,
//     Donate, the inquiry form, follows and the field app stay real-only.
// The public pages themselves (Our impact, project pages) are web's (R56,
// tests/api/web-example-projects.test.js); the checks of them here run because
// src/routes/public.js applies exampleProjectVisible (merged at integration).
//
// How it sets up: createTestApp() builds this file's own database from schema and seed.
// The file then opens a second, superuser connection (su) to that same database to run
// SQL the way production's tools do: asOwner() runs a script as srca_owner, and dbInit()
// runs scripts/db-init.mjs in a child process with the superuser standing in for the
// RDS master user. The db-init tests need DB_ADMIN_URL on this machine (db-init allows
// --no-tls only for localhost) and skip otherwise. The describes run in order and build
// on each other: the first loads phase 10, the later ones read what it loaded and flip
// the two switches, so they skip with it (needsPhase10) rather than fail on rows that
// were never loaded. snapshot() checksums every table so "changes nothing" is proven row
// for row, not by spot checks.
// Why it matters: seed-demo.sql's phase 10 runs against the live database. One wrong
// row would change SRCA's real projects, totals or indicator wording, and an example
// figure reaching the real totals or the field app would misreport SRCA's work.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { createUser } from '../helpers/auth.js';
import { impactPages } from '../helpers/impact.js';
import { registerTeardown } from '../helpers/testDb.js';
import { DB_DIR, ROOT_DIR } from '../../scripts/lib/dbsetup.mjs';
import { BOUNDS, KM, PATHS, proj, rings } from '../../public/js/map/coastline.js';
import { PROJECTS as SRCA_PROGRAMMES } from '../../scripts/srca-projects/data.js';

const { request, db, dbName } = await createTestApp();
const { setSetting } = await import('../../src/services/settings.js');
const { listPublicPins, listPins, ART_KEYS } = await import('../../src/services/pins.js');
const { ENTRIES_WAITING_WHERE } = await import('../../src/services/badges.js');
const { getBootstrap } = await import('../../src/services/sync.js');
const { listPublicProjects } = await import('../../src/services/crm.js');
const { recordFollow } = await import('../../src/services/project-follow.js');
// An admin: SRCA's own entry below is theirs, and the field app's bootstrap is read as them.
const admin = await createUser({ roles: ['admin'] });
const adminUser = { id: admin.id, roles: ['admin'] };

/** The ten projects of phase 10, in tour order. */
const SLUGS = [
  'hand-washing-stations-choiseul-bay',
  'gizo-fish-market-stall',
  'kia-kindergarten-classroom',
  'maluu-copra-and-cocoa-dryer',
  'tulagi-homework-club',
  'visale-home-repairs',
  'west-honiara-carpentry-workshop',
  'tigoa-rainwater-tanks',
  'ulawa-school-library',
  'vanikoro-cyclone-ready-homes',
];
const PROVINCES = ['Central', 'Choiseul', 'Guadalcanal', 'Isabel', 'Makira-Ulawa', 'Malaita', 'Rennell and Bellona', 'Temotu', 'Western', 'Honiara (capital territory)'];

const SEED = readFileSync(path.join(DB_DIR, 'seed-demo.sql'), 'utf8');
/** seed-demo.sql without its phase 10 section: what production already has. */
const BEFORE_PHASE_10 = SEED.replace(/^-- =+\n-- BEGIN phase 10\b[\s\S]*?^-- END phase 10\n-- =+\n?/m, '');
assert.ok(BEFORE_PHASE_10.length < SEED.length && !/BEGIN phase 10/.test(BEFORE_PHASE_10), 'phase 10 cut out');

// A superuser connection to the same database, for running SQL files as srca_owner.
const adminUrl = new URL(process.env.DB_ADMIN_URL);
const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(adminUrl.hostname);
// The describes after the first read the rows phase 10 loads there. Without loopback that
// load is skipped, so they skip too, saying why, instead of failing on missing projects.
const needsPhase10 = { skip: !loopback && 'needs phase 10, loaded through db-init on localhost' };
adminUrl.pathname = `/${dbName}`;
const su = new pg.Client({ connectionString: adminUrl.toString(), application_name: 'srca-test-example-projects' });
await su.connect();
registerTeardown(() => su.end());
// q() reads through the superuser connection; asOwner() runs a script as srca_owner,
// the role production's migrations and seeds run as, and always resets the role after.
const q = async (sql, params) => (await su.query(sql, params)).rows;
async function asOwner(sql) {
  await su.query('set role srca_owner');
  try {
    await su.query(sql);
  } finally {
    await su.query('reset role');
  }
}

// db-init as production runs it (the superuser stands in for the RDS master user).
const env = {
  PATH: process.env.PATH,
  DB_HOST: adminUrl.hostname.replace(/^\[|\]$/g, ''),
  DB_PORT: adminUrl.port || '5432',
  DB_NAME: dbName,
  SRCA_MASTER_USER: decodeURIComponent(adminUrl.username),
  SRCA_MASTER_PASSWORD: decodeURIComponent(adminUrl.password),
};
const dbInit = (...args) => spawnSync(process.execPath, ['scripts/db-init.mjs', '--no-tls', ...args], { cwd: ROOT_DIR, env, encoding: 'utf8', timeout: 60_000 });

// Rows that belong to phase 10's projects, per table; every other table must not change.
const OWN = `(select id from projects where slug = any($1::text[]))`;
const PHASE_10_ROWS = {
  projects: `slug = any($1::text[])`,
  project_versions: `project_id in ${OWN}`,
  project_tag_links: `project_id in ${OWN}`,
  project_indicators: `project_id in ${OWN}`,
  field_reports: `project_id in ${OWN}`,
  field_metric_values: `report_id in (select id from field_reports where project_id in ${OWN})`,
  media: `id::text like 'eaa00000-%'`,
  media_blobs: `media_id::text like 'eaa00000-%'`,
  business_profiles: `project_id in ${OWN}`,
  business_profile_versions: `business_profile_id in (select id from business_profiles where project_id in ${OWN})`,
  map_pins: `project_id in ${OWN}`,
  map_pin_versions: `map_pin_id in (select id from map_pins where project_id in ${OWN})`,
};

/**
 * Every table's row count and a checksum of its rows. With `withoutPhase10`, phase 10's
 * own rows are left out, so the result can be compared with a database that has none;
 * with `onlyPhase10`, only they are counted.
 */
async function snapshot({ withoutPhase10 = false, onlyPhase10 = false } = {}) {
  const tables = (await q(`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by relname`))
    .map((r) => r.relname)
    .filter((t) => !onlyPhase10 || PHASE_10_ROWS[t]);
  const out = {};
  for (const t of tables) {
    const where = withoutPhase10 && PHASE_10_ROWS[t] ? `where not (${PHASE_10_ROWS[t]})` : onlyPhase10 ? `where ${PHASE_10_ROWS[t]}` : '';
    const params = where.includes('$1') ? [SLUGS] : [];
    const [row] = await q(`select count(*)::int as n, md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as sum from ${su.escapeIdentifier(t)} t ${where}`, params);
    out[t] = `${row.n} ${row.sum}`;
  }
  return out;
}

/** Production's own rows on top of the demo seed: SRCA's wording, a real project with a pin, example data off. */
async function productionRows() {
  await asOwner(`
    update settings set value = 'false'::jsonb where key = 'show_example_data';
    update settings set value = 'false'::jsonb where key = 'show_example_projects';
    insert into metric_definition_versions (metric_definition_id, version_no, label, definition_text, dedupe_rule_text, change_note)
    select md.id, (select max(x.version_no) from metric_definition_versions x where x.metric_definition_id = md.id) + 1,
           initcap(replace(md.key, '_', ' ')), 'SRCA''s own definition (test).', 'SRCA''s own rule (test).', 'SRCA text (test)'
      from metric_definitions md where md.key in ('people_served', 'employees', 'wash_stations_built');
    update metric_definitions md
       set published_version_id = v.id, draft_version_id = v.id, is_public = true, approved_at = coalesce(md.approved_at, now())
      from metric_definition_versions v
     where v.metric_definition_id = md.id and v.change_note = 'SRCA text (test)';
    insert into projects (slug, name, project_type_id, focus_area_id, province_id, area_label, public_lat, public_lon,
                          status, start_date, is_published, is_example)
    select 'real-wash-stations', 'Real wash stations', pt.id, fa.id, pr.id, 'Honiara', -9.44, 159.98, 'active', srca_today() - 200, true, false
      from project_types pt, focus_areas fa, provinces pr
     where pt.name = 'Water well or tank' and fa.key = 'water' and pr.name = 'Honiara (capital territory)';
    insert into project_versions (project_id, version_no, summary)
    select id, 1, 'A real programme (test).' from projects where slug = 'real-wash-stations';
    update projects p set published_version_id = v.id, draft_version_id = v.id, published_at = now()
      from project_versions v where v.project_id = p.id and p.slug = 'real-wash-stations';
    insert into field_reports (id, project_id, entry_type, submitted_by, device_created_at, visit_date, gps_status, status, reviewed_at, client_app_version)
    select 'fe000000-0000-4000-8000-000000000001', p.id, 'visit', u.id, now() - interval '20 days', srca_today() - 20, 'unavailable', 'approved', now(), 'test'
      from projects p, users u where p.slug = 'real-wash-stations' and u.id = ${Number(admin.id)};
    insert into field_metric_values (report_id, metric_definition_id, value)
    select 'fe000000-0000-4000-8000-000000000001', id, 12 from metric_definitions where key = 'wash_stations_built';
    insert into map_pins (project_id, status, tour_order, published_at)
    select id, 'published', 7, now() from projects where slug = 'real-wash-stations';
    insert into map_pin_versions (map_pin_id, version_no, card_text, art_key)
    select mp.id, 1, 'A real stop (test).', 'tank' from map_pins mp join projects p on p.id = mp.project_id where p.slug = 'real-wash-stations';
    update map_pins mp set published_version_id = v.id, draft_version_id = v.id
      from map_pin_versions v where v.map_pin_id = mp.id and mp.published_version_id is null;
  `);
}

// ---------------------------------------------------------------------------------
// Loading phase 10

// Loading phase 10 the production way: through db-init with --seed-demo-only --phase 10,
// on a database that already has production's own rows (productionRows()).
describe('phase 10 of db/seed-demo.sql, loaded the production way', () => {
  test('stops with a clear message, changing nothing, while phase 2’s example account is missing', async (t) => {
    if (!loopback) return t.skip('DB_ADMIN_URL is not on this machine; db-init allows --no-tls only for localhost');
    const before = await snapshot();
    const res = dbInit('--seed-demo-only', '--phase', '10');
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stderr, /phase 10 needs phase 2's example field account field\.demo@example\.org/);
    assert.match(res.stderr, /Nothing was changed/);
    assert.deepEqual(await snapshot(), before);
  });

  test('on a production-like database it changes nothing outside the new example projects and their own rows', async (t) => {
    if (!loopback) return t.skip('DB_ADMIN_URL is not on this machine');
    await asOwner(BEFORE_PHASE_10);
    await productionRows();
    const before = await snapshot();

    // The whole file is refused there: its phase 9 changes real indicator rows.
    const whole = dbInit('--seed-demo-only');
    assert.equal(whole.status, 2, whole.stdout + whole.stderr);
    assert.match(whole.stderr, /holds 1 real project, so the whole of db\/seed-demo\.sql is not loaded/);
    assert.match(whole.stderr, /--seed-demo-only --phase 10/);
    assert.deepEqual(await snapshot(), before, 'the refused run changed nothing');

    // So is any other single phase (review: `--phase 9` re-pointed SRCA's three
    // indicators at example text). Only phase 10 is known to leave real rows alone.
    for (const phase of ['9', '2']) {
      const one = dbInit('--seed-demo-only', '--phase', phase);
      assert.equal(one.status, 2, one.stdout + one.stderr);
      assert.match(one.stderr, new RegExp(`holds 1 real project, so phase ${phase} of db/seed-demo\\.sql is not loaded`));
      assert.match(one.stderr, /Only phase 10 may be added to a database with real projects: --seed-demo-only --phase 10/);
      assert.doesNotMatch(one.stdout, /Running db\/seed-demo\.sql/);
      assert.deepEqual(await snapshot(), before, `the refused phase ${phase} changed nothing`);
    }

    const res = dbInit('--seed-demo-only', '--phase', '10');
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /Mode: {3}add phase 10 of seed-demo\.sql/);
    assert.match(res.stdout, /Running db\/seed-demo\.sql \(phase 10\) as srca_owner/);

    // Row for row: every table outside phase 10's own rows, metric definitions and their
    // versions included, is exactly as it was.
    const after = await snapshot({ withoutPhase10: true });
    for (const table of Object.keys(before)) assert.equal(after[table], before[table], `${table} is unchanged outside phase 10's rows`);
    assert.ok(after.metric_definitions && after.metric_definition_versions && after.users && after.crm_records);

    const counts = (await q(
      `select (select count(*)::int from projects where slug = any($1::text[]) and is_example) as projects,
              (select count(*)::int from field_reports where project_id in ${OWN} and is_example) as entries,
              (select count(*)::int from map_pins where project_id in ${OWN} and is_example and status = 'published') as pins,
              (select count(*)::int from business_profiles where project_id in ${OWN} and is_example and is_published) as businesses,
              (select count(*)::int from media where id::text like 'eaa00000-%' and is_example) as pictures`,
      [SLUGS],
    ))[0];
    assert.deepEqual(counts, { projects: 10, entries: 69, pins: 10, businesses: 3, pictures: 10 });
  });

  test('runs a second time without changing anything, alone and as part of the whole file', async (t) => {
    if (!loopback) return t.skip('DB_ADMIN_URL is not on this machine');
    const before = await snapshot();
    const again = dbInit('--seed-demo-only', '--phase', '10');
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.deepEqual(await snapshot(), before, 'phase 10 alone, again');

    // The whole file (as a local demo database loads it, bypassing db-init's refusal):
    // phase 10's rows stay as they are. Its phase 9 does move SRCA's three indicators
    // back to its example text, which is why db-init refuses the whole file here.
    const phase10 = await snapshot({ onlyPhase10: true });
    const indicators = await q(`select key, published_version_id from metric_definitions order by key`);
    await asOwner(SEED);
    assert.deepEqual(await snapshot({ onlyPhase10: true }), phase10, 'the whole file leaves phase 10’s rows alone');
    assert.notDeepEqual(await q(`select key, published_version_id from metric_definitions order by key`), indicators, 'phase 9 changes real indicator rows');
    const whole = await snapshot();
    await asOwner(SEED);
    assert.deepEqual(await snapshot(), whole, 'the whole file, a second time');
  });

  test('a second run never undoes an admin’s edit: a removed pin or tag stays removed', async (t) => {
    if (!loopback) return t.skip('DB_ADMIN_URL is not on this machine');
    const pinOf = (slug) => `(select id from map_pins where project_id = (select id from projects where slug = '${slug}'))`;
    const project = (slug) => `(select id from projects where slug = '${slug}')`;
    const tag = (slug) => `(select id from project_tags where slug = '${slug}')`;
    // An admin takes Gizo's pin off the map (pins are soft-deleted, as Recently deleted
    // does with a deleted project's pin), removes Visale's second tag and Kia's only one.
    await asOwner(`
      update map_pins set deleted_at = now() where id = ${pinOf('gizo-fish-market-stall')};
      delete from project_tag_links where project_id = ${project('visale-home-repairs')} and tag_id = ${tag('job-creation')};
      delete from project_tag_links where project_id = ${project('kia-kindergarten-classroom')};
    `);
    try {
      const before = await snapshot();
      const again = dbInit('--seed-demo-only', '--phase', '10');
      assert.equal(again.status, 0, again.stdout + again.stderr);
      assert.deepEqual(await snapshot(), before, 'no row changed: the pin and the tags stay removed, nothing else moved');
      const [live] = await q(`select count(*)::int as n from map_pins where project_id = ${project('gizo-fish-market-stall')} and deleted_at is null`);
      assert.equal(live.n, 0, 'no new live pin for Gizo');
      assert.ok(!(await listPublicPins()).some((p) => p.project.slug === 'gizo-fish-market-stall'));
    } finally {
      await asOwner(`
        update map_pins set deleted_at = null where id = ${pinOf('gizo-fish-market-stall')};
        insert into project_tag_links (project_id, tag_id) values
          (${project('visale-home-repairs')}, ${tag('job-creation')}), (${project('kia-kindergarten-classroom')}, ${tag('education')});
      `);
    }
  });

  test('stops, changing nothing, when a focus area or a project tag it reads is missing', async (t) => {
    if (!loopback) return t.skip('DB_ADMIN_URL is not on this machine');
    const cases = [
      [`update focus_areas set key = 'shelter-renamed' where key = 'shelter'`, `update focus_areas set key = 'shelter' where key = 'shelter-renamed'`,
        /phase 10 needs these focus areas \(by key\), which this database lacks: shelter\. Nothing was changed\./],
      [`update project_tags set slug = 'education-renamed' where slug = 'education'`, `update project_tags set slug = 'education' where slug = 'education-renamed'`,
        /phase 10 needs these project tags \(by slug\), which this database lacks: education\. Nothing was changed\./],
    ];
    for (const [rename, back, message] of cases) {
      await asOwner(rename);
      try {
        const before = await snapshot();
        const res = dbInit('--seed-demo-only', '--phase', '10');
        assert.equal(res.status, 1, res.stdout + res.stderr);
        assert.match(res.stderr, message);
        assert.deepEqual(await snapshot(), before);
      } finally {
        await asOwner(back);
      }
    }
  });

  test('db-init --phase: only with --seed-demo-only, only a phase the file has', () => {
    const lone = dbInit('--phase', '10', '--host', 'localhost');
    assert.equal(lone.status, 1);
    assert.match(lone.stderr, /--phase only goes with --seed-demo-only/);
    const bad = dbInit('--seed-demo-only', '--phase', 'ten', '--host', 'localhost');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /--phase needs a phase number/);
  });

  test('db-init --phase refuses a phase the file does not have (exit 2)', async (t) => {
    if (!loopback) return t.skip('DB_ADMIN_URL is not on this machine');
    const res = dbInit('--seed-demo-only', '--phase', '4');
    assert.equal(res.status, 2, res.stdout + res.stderr);
    assert.match(res.stderr, /db\/seed-demo\.sql has no phase 4 \(its phases: 2, 3, 5, 6, 7, 8, 9, 10\)/);
  });
});

// ---------------------------------------------------------------------------------
// What phase 10 holds

// What phase 10 holds: ten example projects placed and filled the way the plan says,
// with area-level points only (no exact spot or address, §2.7).
describe('the ten example projects', needsPhase10, () => {
  const rows = () =>
    q(
      `select p.slug, p.name, p.public_lat::float as lat, p.public_lon::float as lon, p.exact_lat, p.address, p.is_example,
              p.is_published, p.status, pr.name as province, p.goal_metric_id
         from projects p join provinces pr on pr.id = p.province_id
        where p.slug = any($1::text[]) order by p.slug`,
      [SLUGS],
    );

  test('one in each of the nine provinces and Honiara, every root row an example', async () => {
    const list = await rows();
    assert.equal(list.length, 10);
    assert.deepEqual(list.map((p) => p.province).sort(), [...PROVINCES].sort());
    for (const p of list) {
      assert.equal(p.is_example, true, p.slug);
      assert.equal(p.is_published, true, p.slug);
      assert.equal(p.status, 'active', p.slug);
      // Area level only: no exact spot or address (§2.7), so no trigger can move the point.
      assert.equal(p.exact_lat, null, p.slug);
      assert.equal(p.address, null, p.slug);
    }
    const own = await q(
      `select (select count(*)::int from field_reports where project_id in ${OWN} and not is_example)
            + (select count(*)::int from media where id::text like 'eaa00000-%' and not is_example)
            + (select count(*)::int from map_pins where project_id in ${OWN} and not is_example)
            + (select count(*)::int from business_profiles where project_id in ${OWN} and not is_example) as real_rows,
              (select count(*)::int from project_assignments where project_id in ${OWN}) as assignments,
              (select count(*)::int from project_checkin_rules where project_id in ${OWN}) as checkin_rules`,
      [SLUGS],
    );
    assert.deepEqual(own[0], { real_rows: 0, assignments: 0, checkin_rules: 0 });
  });

  test('every example point lies on land or within 2 km of it, inside the map’s box, and no two share a point', async () => {
    // The map's own Natural Earth coastline (public/js/map/coastline.js), in its
    // projected units (KM km each); the Solomon Islands part only.
    const islands = rings(PATHS.split('|')[0]).map((r) => r.map(([lon, lat]) => proj(lon, lat)));
    const inside = ([x, y], ring) => {
      let c = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
      }
      return c;
    };
    const toEdge = ([x, y], [ax, ay], [bx, by]) => {
      const dx = bx - ax;
      const dy = by - ay;
      const l = dx * dx + dy * dy;
      const u = l ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l)) : 0;
      return Math.hypot(x - (ax + u * dx), y - (ay + u * dy));
    };
    const examples = await q(`select slug, public_lat::float as lat, public_lon::float as lon from projects where is_example and public_lat is not null`);
    assert.ok(examples.length >= 16, 'phase 2’s six and phase 10’s ten');
    for (const p of examples) {
      assert.ok(p.lat >= BOUNDS.lat0 && p.lat <= BOUNDS.lat1 && p.lon >= BOUNDS.lon0 && p.lon <= BOUNDS.lon1, `${p.slug} is inside the map's box`);
      const pt = proj(p.lon, p.lat);
      const onLand = islands.some((ring) => inside(pt, ring));
      const km = Math.min(...islands.flatMap((ring) => ring.slice(1).map((b, k) => toEdge(pt, ring[k], b)))) * KM;
      assert.ok(onLand || km <= 2, `${p.slug} (${p.lat}, ${p.lon}) is ${km.toFixed(2)} km from land`);
    }
    const points = examples.map((p) => `${p.lat},${p.lon}`);
    assert.equal(new Set(points).size, points.length, 'no two example projects share a point');

    // Nor with SRCA's own projects: those in this database and the programmes
    // scripts/load-srca-projects.mjs loads in production (all in Honiara), and phase
    // 10's stay at least 2 km from each, so no example stands on or next to a real
    // place. (Honiara's pins still touch on the map at the tour's zoom, as SRCA's own
    // do with each other, 1.5 km apart: accepted, examples-decisions.)
    const real = [
      ...(await q(`select slug, public_lat::float as lat, public_lon::float as lon from projects where not is_example and public_lat is not null`)),
      ...SRCA_PROGRAMMES.filter((p) => p.lat != null).map((p) => ({ slug: `srca:${p.slug}`, lat: p.lat, lon: p.lon })),
    ];
    assert.ok(real.length >= 9, 'the database’s real project and SRCA’s eight programmes');
    const km = (a, b) => {
      const rad = Math.PI / 180;
      const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
      return Math.hypot(x, (b.lat - a.lat) * rad) * 6371;
    };
    // Known: phase 2's Honiara bakery (loaded in production long before R39) sits on
    // SRCA's school-fees point. Phase 10 may not change it (it changes no row outside
    // its own projects); the hand-over asks an admin to move that example's point.
    const KNOWN = new Set(['bakery-training-kitchen|srca:school-fees']);
    for (const e of examples) {
      for (const r of real) {
        if (KNOWN.has(`${e.slug}|${r.slug}`)) continue;
        assert.notEqual(`${e.lat},${e.lon}`, `${r.lat},${r.lon}`, `${e.slug} shares a point with ${r.slug}`);
        if (!SLUGS.includes(e.slug)) continue;
        assert.ok(km(e, r) >= 2, `${e.slug} (${e.lat}, ${e.lon}) is ${km(e, r).toFixed(2)} km from ${r.slug} (${r.lat}, ${r.lon})`);
      }
    }
  });

  test('2-4 indicators each, the goal among them; 4-10 approved entries over the last twelve months; three waiting', async () => {
    const list = await q(
      `select p.slug,
              (select count(*)::int from project_indicators i where i.project_id = p.id) as indicators,
              exists (select 1 from project_indicators i where i.project_id = p.id and i.metric_definition_id = p.goal_metric_id) as goal_is_indicator,
              (select count(*)::int from field_reports r where r.project_id = p.id and r.status = 'approved') as approved,
              (select count(*)::int from field_reports r where r.project_id = p.id and r.status = 'pending_review') as waiting,
              (select count(*)::int from field_reports r where r.project_id = p.id and r.status = 'approved' and r.reviewed_by is not null) as reviewed_by_someone,
              (select srca_today() - min(r.visit_date) from field_reports r where r.project_id = p.id) as oldest_days,
              (select srca_today() - max(r.visit_date) from field_reports r where r.project_id = p.id and r.status = 'approved') as newest_days
         from projects p where p.slug = any($1::text[]) order by p.slug`,
      [SLUGS],
    );
    for (const p of list) {
      assert.ok(p.indicators >= 2 && p.indicators <= 4, `${p.slug}: ${p.indicators} indicators`);
      assert.equal(p.goal_is_indicator, true, `${p.slug}: its goal is one of its indicators`);
      assert.ok(p.approved >= 4 && p.approved <= 10, `${p.slug}: ${p.approved} approved entries`);
      assert.equal(p.reviewed_by_someone, 0, `${p.slug}: reviewed_by is null on example rows`);
      assert.ok(p.oldest_days <= 365, `${p.slug}: entries within the last twelve months`);
      assert.ok(p.newest_days <= 60, `${p.slug}: a recent approved entry`);
    }
    assert.equal(list.reduce((n, p) => n + p.waiting, 0), 3);
  });

  test('each has a picture with nobody in it as its cover and on an approved entry, and a featured pin with one of the six illustrations', async () => {
    const list = await q(
      `select p.slug, m.people_in_photo, m.review_status, m.is_example, m.alt_text, m.credit, r.status as entry_status,
              v.art_key, v.card_text, mp.status as pin_status, mp.tour_order, mp.is_example as pin_example
         from projects p
         join project_versions pv on pv.id = p.published_version_id
         join media m on m.id = pv.cover_media_id
         join field_reports r on r.id = m.report_id
         join map_pins mp on mp.project_id = p.id and mp.deleted_at is null
         join map_pin_versions v on v.id = mp.published_version_id
        where p.slug = any($1::text[])
        order by mp.tour_order`,
      [SLUGS],
    );
    assert.deepEqual(list.map((p) => p.slug), SLUGS, 'in tour order');
    const real = (await q(`select max(tour_order) as m from map_pins where deleted_at is null and not is_example`))[0].m;
    for (const p of list) {
      assert.equal(p.people_in_photo, 'none', p.slug);
      assert.equal(p.review_status, 'approved', p.slug);
      assert.equal(p.is_example, true, p.slug);
      assert.equal(p.entry_status, 'approved', p.slug);
      assert.match(p.alt_text, /^Example illustration: /, p.slug);
      assert.match(p.credit, /^Example illustration/, p.slug);
      assert.ok(ART_KEYS.includes(p.art_key), `${p.slug}: ${p.art_key}`);
      assert.ok(p.card_text.trim().length > 0 && p.card_text.length <= 280, p.slug);
      assert.equal(p.pin_status, 'published', p.slug);
      assert.equal(p.pin_example, true, p.slug);
      assert.ok(p.tour_order > real, `${p.slug} comes after SRCA's own stops`);
    }
  });
});

// ---------------------------------------------------------------------------------
// The switches (D7)

const WEB_GATES = readFileSync(path.join(ROOT_DIR, 'src', 'routes', 'public.js'), 'utf8').includes('exampleProjectVisible');
// Read once phase 10 is loaded (the describe above loads it).
let namesRead;
const names = async () => (namesRead ??= await q(`select slug, name from projects where slug = any($1::text[])`, [SLUGS]));

// Set both example switches at once: show_example_data (all example rows) and
// show_example_projects (only the ten projects, D7).
async function switches({ data = false, projects }) {
  await setSetting('show_example_data', data, null);
  await setSetting('show_example_projects', projects, null);
}

/** The home page's tour: its stops (from #pins-data), the outro and the hero chip. */
async function home() {
  const res = await request.get('/').expect(200);
  const html = parse(res.text);
  const pins = JSON.parse(html.querySelector('#pins-data').textContent).features.map((f) => f.properties);
  const note = html.querySelector('#outro-note');
  return {
    html: res.text,
    pins,
    outroKey: html.querySelector('#outro-p').getAttribute('data-cms-key'),
    noteShown: Boolean(note) && !note.hasAttribute('hidden'),
    note: note?.textContent.trim(),
    chip: Boolean(html.querySelector('.kick .chip')),
  };
}

// How many example entries sit in the staff waiting lists, and the public totals view,
// for proving neither moves when the switches change.
const waitingExampleEntries = async () => (await q(`select count(*)::int as n from field_reports fr where ${ENTRIES_WAITING_WHERE} and fr.is_example`))[0].n;
const publicTotals = () => q(`select metric_definition_id, value::text, source_report_count, is_example from v_public_results order by metric_definition_id`);

// Production today: both switches off, so no example row may reach any public page,
// staff waiting list, form or the field app.
describe('with both switches off (production today)', needsPhase10, () => {
  test('nothing example reaches the website, the waiting lists, the inquiry form or the field app', async () => {
    await switches({ projects: false });
    assert.deepEqual((await listPublicPins()).map((p) => p.project.slug), ['real-wash-stations']);
    const api = await request.get('/api/public/map-pins').expect(200);
    assert.deepEqual(api.body.features.map((f) => f.properties.isExample), [false]);
    const page = await home();
    assert.deepEqual(page.pins.map((p) => p.title), ['Real wash stations']);
    assert.equal(page.outroKey, 'home.outro.text');
    assert.equal(page.noteShown, false);
    assert.equal(page.chip, false);
    for (const { name } of await names()) assert.ok(!page.html.includes(name), `${name} is not on Home`);

    assert.equal(await waitingExampleEntries(), 0, 'To review and its badge leave example entries out');
    assert.ok((await listPublicProjects()).every((p) => !p.isExample), 'the inquiry form offers no example project');
    const { body } = await getBootstrap(adminUser);
    assert.ok(body.projects.length > 0 && body.projects.every((p) => !p.isExample), 'the field app has no example project');

    // The pin editor says why an example pin is off the map.
    const problems = (await listPins()).filter((p) => SLUGS.includes(p.projectSlug)).map((p) => p.problems.map((x) => x.code));
    assert.equal(problems.length, 10);
    // (Its entries are hidden too, so it also waits for an approved entry.)
    for (const codes of problems) assert.ok(codes.includes('examples_hidden'), codes.join(', '));
  });

  test('the public pages show no example project', { skip: !WEB_GATES && 'web (R56) gates the pages; checked once src/routes/public.js uses exampleProjectVisible' }, async () => {
    // Every page of the list (12 cards a page, DECISIONS §154).
    const impact = { text: (await impactPages(request)).map((d) => d.raw).join('\n') };
    for (const { name } of await names()) assert.ok(!impact.text.includes(name), `${name} is not on Our impact`);
    await request.get(`/projects/${SLUGS[0]}`).expect(404);
  });
});

// D7: "Show example projects on the website" shows the ten on the map tour and their
// own pages, badged, while every total and form stays real-only.
describe('with “Show example projects on the website” on (example data still off)', needsPhase10, () => {
  test('the tour shows every example stop with its Example badge beside SRCA’s own, and says what the badge means', async () => {
    await switches({ projects: false });
    const offTotals = await publicTotals();
    await switches({ projects: true });

    const pins = await listPublicPins();
    const bySlug = new Map(pins.map((p) => [p.project.slug, p]));
    for (const slug of SLUGS) {
      assert.ok(bySlug.has(slug), `${slug} is a stop`);
      const pin = bySlug.get(slug);
      assert.equal(pin.isExample, true, `${slug} carries the Example badge`);
      assert.ok(pin.photo?.id, `${slug} shows its picture`);
      assert.ok(pin.metric?.valueText, `${slug} shows its first public figure`);
    }
    assert.equal(bySlug.get('real-wash-stations').isExample, false);
    assert.equal(bySlug.get('gizo-fish-market-stall').projectUrl, '/our-businesses/gizo-fish-market-stall', 'an example business’s own page');
    assert.ok(pins.filter((p) => p.isExample).length >= 16, 'phase 2’s six too');

    const page = await home();
    assert.equal(page.pins.length, pins.length);
    for (const p of page.pins) {
      // "Help with this project" only on SRCA's own stop (D7).
      assert.equal(p.projectSlug, p.title === 'Real wash stations' ? 'real-wash-stations' : null, p.title);
    }
    assert.equal(page.chip, true);
    assert.equal(page.outroKey, 'home.outro.text', 'example stops beside SRCA’s own keep the usual words');
    assert.equal(page.noteShown, true);
    assert.equal(page.note, 'Projects marked Example are samples, not real SRCA work.');

    // The pin editor no longer warns.
    for (const p of (await listPins()).filter((x) => SLUGS.includes(x.projectSlug))) assert.deepEqual(p.problems, [], p.projectSlug);

    // Their figures, goals and pictures are public; the organisation's totals are not moved.
    assert.deepEqual(await publicTotals(), offTotals, 'Our impact’s totals and the impact numbers stay real-only');
    const read = await q(
      `select p.slug,
              (select count(*)::int from v_project_results r where r.project_id = p.id and r.value is not null) as figures,
              g.public_goal_pct, g.public_goal_is_example,
              (select count(*)::int from v_media_public_usable u where u.media_id = pv.cover_media_id) as cover_usable
         from projects p
         join project_versions pv on pv.id = p.published_version_id
         join v_project_goal_progress g on g.project_id = p.id
        where p.slug = any($1::text[]) order by p.slug`,
      [SLUGS],
    );
    for (const p of read) {
      assert.ok(p.figures >= 1, `${p.slug} has public figures`);
      assert.ok(p.public_goal_pct >= 40 && p.public_goal_pct <= 90, `${p.slug}'s goal reads ${p.public_goal_pct} %`);
      assert.equal(p.public_goal_is_example, true, p.slug);
      assert.equal(p.cover_usable, 1, `${p.slug}'s cover is public`);
    }
  });

  test('Donate, the inquiry form, follows, the waiting lists and the field app stay real-only', async () => {
    await switches({ projects: true });
    const donate = await request.get('/get-involved/donate').expect(200);
    for (const { name } of await names()) assert.ok(!donate.text.includes(name), `${name} is not a Donate choice`);
    assert.ok((await listPublicProjects()).every((p) => !p.isExample), 'the inquiry form offers no example project');
    const [project] = await q(`select id from projects where slug = $1`, [SLUGS[0]]);
    const follow = await db.transaction((trx) => recordFollow(trx, { projectId: project.id, contactId: 1 }));
    assert.deepEqual(follow, { followed: false, reason: 'not_followable' });
    assert.equal(await waitingExampleEntries(), 0);
    const { body } = await getBootstrap(adminUser);
    assert.ok(body.projects.every((p) => !p.isExample), 'the field app keeps srca_show_example_data()');
  });

  test('the public pages show the example projects, badged', { skip: !WEB_GATES && 'web (R56) gates the pages; checked once src/routes/public.js uses exampleProjectVisible' }, async () => {
    await switches({ projects: true });
    // Every page of the list (12 cards a page, DECISIONS §154).
    const impact = { text: (await impactPages(request)).map((d) => d.raw).join('\n') };
    for (const { name } of await names()) assert.ok(impact.text.includes(name.replace(/'/g, '&#39;')) || impact.text.includes(name), `${name} is on Our impact`);
    const page = await request.get(`/projects/${SLUGS[0]}`).expect(200);
    assert.match(page.text, /data-cms-key="global\.example_badge"/);
  });

  test('switched off again, the example stops leave the tour', async () => {
    await switches({ projects: false });
    assert.deepEqual((await listPublicPins()).map((p) => p.project.slug), ['real-wash-stations']);
  });
});
