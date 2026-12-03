// server.js refuses to start on a database that lacks a column or trigger this version
// reads (missingColumns(), missingTriggers()), so a deploy never runs half-working on an
// unmigrated database (FINAL_POLISH_PROMPT.md D10). The lists are written by hand; this
// test reads every migration from 2026-12-04 on and fails when one adds a column, a
// table or a trigger the lists do not name, so they cannot silently fall behind.
// (Earlier files predate the rule: their lines were chosen by hand, one per table.)

// Why it matters for tonight's deploy: if the new code started on a production database
// that had not had its migration run yet, pages would fail one by one with SQL errors.
// Instead server.js checks for the columns and triggers it needs and refuses to start,
// so Elastic Beanstalk keeps the old version serving.
//
// Set-up: none; the test reads server.js and the migration files as text, with a small
// parser (migrationAdds) whose own test is the second one below. A failure names the
// column, table or trigger to add to server.js's lists.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DB_DIR, ROOT_DIR } from '../../scripts/lib/dbsetup.mjs';

const DIR = path.join(DB_DIR, 'migrations');
const FROM = '2026-12-04';
const FILES = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && f.slice(0, 10) >= FROM)
  .sort();
const SERVER = readFileSync(path.join(ROOT_DIR, 'server.js'), 'utf8');

/** The SQL without -- comments, so commented-out text never counts. */
const code = (sql) => sql.replace(/--[^\n]*/g, '');

/** [table, column] pairs of server.js's missingColumns() list. */
function neededColumns() {
  const body = /async function missingColumns\(\)\s*\{([\s\S]*?)\n\}/.exec(SERVER)?.[1];
  assert.ok(body, 'server.js has missingColumns()');
  return [...body.matchAll(/\['([a-z_]+)',\s*'([a-z_]+)'\]/g)].map((m) => [m[1], m[2]]);
}

/** [table, trigger] pairs of server.js's missingTriggers() list. */
function neededTriggers() {
  const body = /async function missingTriggers\(\)\s*\{([\s\S]*?)\n\}/.exec(SERVER)?.[1];
  assert.ok(body, 'server.js has missingTriggers()');
  return [...body.matchAll(/\['([a-z_]+)',\s*'([a-z_]+)',\s*'[^']*',\s*'([^']+)'\]/g)].map((m) => [m[1], m[2], m[3]]);
}

/** What a migration adds: columns by `alter table … add column`, tables, triggers. */
function migrationAdds(sql) {
  const text = code(sql);
  const columns = [];
  for (const stmt of text.split(';')) {
    const alter = /\balter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?(?:public\.)?([a-z_]+)\b/i.exec(stmt);
    if (!alter) continue;
    for (const m of stmt.matchAll(/\badd\s+column\s+(?:if\s+not\s+exists\s+)?([a-z_]+)/gi)) columns.push([alter[1], m[1]]);
  }
  const tables = [...text.matchAll(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z_]+)/gi)].map((m) => m[1]);
  const triggers = [...text.matchAll(/\bcreate\s+trigger\s+([a-z_]+)\s[\s\S]*?\bon\s+(?:public\.)?([a-z_]+)/gi)]
    .map((m) => [m[2], m[1]])
    .filter(([, name]) => !name.endsWith('_set_updated_at'));
  return { columns, tables, triggers };
}

// One test per migration file and per kind of change; a trigger must also name the
// migration file that creates it, so the start-up error can tell staff which file to run.
describe('server.js start-up checks cover the newest migrations', () => {
  test(`there is at least one migration from ${FROM} on`, () => {
    assert.ok(FILES.includes('2026-12-04-final-polish.sql'), FILES.join(', '));
  });

  test('the parser finds what a migration adds', () => {
    const got = migrationAdds(`
      -- alter table nope add column ignored int;
      alter table projects
        add column if not exists is_draft boolean not null default false,
        add column deleted_at timestamptz;
      create table if not exists project_followers (id bigint);
      create trigger t_x before update on field_reports for each row execute function f();
      create trigger x_set_updated_at before update on y for each row execute function set_updated_at();`);
    assert.deepEqual(got, {
      columns: [['projects', 'is_draft'], ['projects', 'deleted_at']],
      tables: ['project_followers'],
      triggers: [['field_reports', 't_x']],
    });
  });

  for (const file of FILES) {
    const adds = migrationAdds(readFileSync(path.join(DIR, file), 'utf8'));

    test(`${file}: every added column is in missingColumns()`, () => {
      const have = new Set(neededColumns().map(([t, c]) => `${t}.${c}`));
      const missing = adds.columns.map(([t, c]) => `${t}.${c}`).filter((k) => !have.has(k));
      assert.deepEqual(missing, [], 'add these to missingColumns() in server.js');
    });

    test(`${file}: every new table has a line in missingColumns()`, () => {
      const tables = new Set(neededColumns().map(([t]) => t));
      assert.deepEqual(adds.tables.filter((t) => !tables.has(t)), [], 'add one of its columns to missingColumns() in server.js');
    });

    test(`${file}: every trigger it creates is in missingTriggers()`, () => {
      const have = neededTriggers();
      const missing = adds.triggers.filter(([t, name]) => !have.some(([ht, hn, hf]) => ht === t && hn === name && hf === file));
      assert.deepEqual(missing, [], 'add these to missingTriggers() in server.js');
    });
  }
});
