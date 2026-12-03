// Lets scripts/db-init.mjs run several db/ files inside ONE transaction.
//
// Each db/ file wraps itself in BEGIN ... COMMIT, so it is atomic when it runs alone
// (db:reset, or a person with psql). Sent inside an outer transaction, its COMMIT would
// end that transaction early, and a failure in a later file would leave a half-built
// production database that the initialiser then refuses to touch. So db-init blanks
// out each file's top-level BEGIN and COMMIT and runs everything between its own
// BEGIN and COMMIT. Any other transaction control (ROLLBACK, SAVEPOINT, COMMIT AND
// CHAIN, ...) is refused rather than guessed at.
//
// The scanner knows just enough SQL to find statement boundaries: '...' strings
// (E'...' with backslash escapes), "..." identifiers, -- and nested /* */ comments, and
// $tag$ ... $tag$ bodies, so the BEGIN/END of a function or DO block is never touched.
// Blanked statements become spaces of the same length with their newlines kept, so a
// Postgres error position still points at the right line of the original file.
//
// No dependencies: this file ships in the CloudShell bundle (scripts/cloudshell-bundle.mjs).
//
// Used by db-init.mjs for every file it runs (prepareFiles, the --phase section and
// --migrate). tests/api cover it through the migration and initialiser tests. It never
// talks to a database: it only rewrites text.

// A character that can be part of an identifier (letters, digits, _, $ and anything
// beyond ASCII, as Postgres allows). Used to tell E'...' from a column named "e" followed
// by a string, and a $tag$ from the "$" inside an identifier such as a$b.
const IDENT_CHAR = /[A-Za-z0-9_$\u0080-￿]/;
// A dollar-quote opener: $$ or $tag$, where tag starts with a letter or _ (so $1, a
// parameter, never matches).
const DOLLAR_TAG = /^\$(?:[A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/;

/** An "unterminated ..." error naming the line where the string or comment began. */
function scanError(file, sql, index, what) {
  const line = sql.slice(0, index).split('\n').length;
  return new Error(`db/${file}:${line}: unterminated ${what}`);
}

/**
 * Top-level statements of a SQL script, as [start, end) ranges where `end` is the
 * index of the terminating semicolon (or the end of the text).
 * @param {string} sql
 * @param {string} file for error messages
 * @returns {{start: number, end: number}[]}
 */
export function topLevelStatements(sql, file = 'sql') {
  const out = [];
  const n = sql.length;
  let start = 0;
  let i = 0;
  // One pass, left to right. Each branch skips a whole construct a semicolon may hide
  // in (comment, string, quoted identifier, dollar body); only a semicolon met outside
  // all of them ends a statement.
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === '-' && next === '-') {
      const nl = sql.indexOf('\n', i);
      i = nl === -1 ? n : nl + 1;
    } else if (c === '/' && next === '*') {
      // Postgres block comments nest (unlike C's), so depth is counted.
      const from = i;
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth += 1;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      if (depth > 0) throw scanError(file, sql, from, 'comment');
    } else if (c === "'") {
      const from = i;
      // E'...' allows backslash escapes; a plain '...' does not
      // (standard_conforming_strings is on by default).
      const escapes = (sql[i - 1] === 'E' || sql[i - 1] === 'e') && !IDENT_CHAR.test(sql[i - 2] ?? ' ');
      i += 1;
      for (;;) {
        if (i >= n) throw scanError(file, sql, from, 'string');
        if (escapes && sql[i] === '\\') {
          i += 2;
        } else if (sql[i] === "'") {
          if (sql[i + 1] === "'") i += 2;
          else break;
        } else {
          i += 1;
        }
      }
      i += 1;
    } else if (c === '"') {
      const from = i;
      i += 1;
      for (;;) {
        if (i >= n) throw scanError(file, sql, from, 'quoted identifier');
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') i += 2;
          else break;
        } else {
          i += 1;
        }
      }
      i += 1;
    } else if (c === '$' && !IDENT_CHAR.test(sql[i - 1] ?? ' ')) {
      // A function or DO body: skip straight to the matching closing tag, so the BEGIN,
      // END and semicolons inside PL/pgSQL are never seen as top-level statements.
      const m = DOLLAR_TAG.exec(sql.slice(i, i + 128));
      if (m) {
        const close = sql.indexOf(m[0], i + m[0].length);
        if (close === -1) throw scanError(file, sql, i, `dollar-quoted body ${m[0]}`);
        i = close + m[0].length;
      } else {
        i += 1; // $1 parameter or a $ inside an identifier
      }
    } else if (c === ';') {
      out.push({ start, end: i });
      start = i + 1;
      i += 1;
    } else {
      i += 1;
    }
  }
  if (sql.slice(start).trim()) out.push({ start, end: n });
  return out;
}

/**
 * A statement without leading whitespace and comments, collapsed to single spaces and
 * lower-cased, plus how many characters were skipped to reach it.
 */
function statementHead(text) {
  let skipped = 0;
  for (;;) {
    const rest = text.slice(skipped);
    const ws = /^\s*/.exec(rest)[0].length;
    const t = rest.slice(ws);
    if (t.startsWith('--')) {
      const nl = t.indexOf('\n');
      skipped += ws + (nl === -1 ? t.length : nl + 1);
    } else if (t.startsWith('/*')) {
      const close = t.indexOf('*/');
      skipped += ws + (close === -1 ? t.length : close + 2);
    } else {
      return { head: t.replace(/\s+/g, ' ').trim().toLowerCase(), offset: skipped + ws };
    }
  }
}

// Statement heads (from statementHead: lower case, single spaces) that may be blanked:
// exactly BEGIN [WORK|TRANSACTION] or START TRANSACTION, and COMMIT/END [WORK|TRANSACTION].
// Anything longer (BEGIN ISOLATION LEVEL ..., COMMIT AND CHAIN) falls through to OTHER_TX
// and is refused, because blanking it would silently change its meaning.
const OPEN = /^(?:begin(?: (?:work|transaction))?|start transaction)$/;
const CLOSE = /^(?:commit|end)(?: (?:work|transaction))?$/;
const OTHER_TX =/^(?:begin|start transaction|commit|end|rollback|abort|savepoint|release|prepare transaction)\b/;

/**
 * Blank out a script's own top-level BEGIN/COMMIT so it can run inside the caller's
 * transaction. The result has exactly the same length and line breaks as the input.
 * `opened` and `closed` let the caller check the file's shape (db-init requires a
 * --phase section to hold exactly one BEGIN ... COMMIT).
 * @param {string} sql
 * @param {string} file e.g. 'schema.sql', for error messages
 * @returns {{sql: string, opened: number, closed: number}}
 */
export function withoutOwnTransaction(sql, file) {
  const chars = sql.split('');
  let opened = 0;
  let closed = 0;
  for (const { start, end } of topLevelStatements(sql, file)) {
    const { head, offset } = statementHead(sql.slice(start, end));
    if (!head) continue;
    const isOpen = OPEN.test(head);
    const isClose = CLOSE.test(head);
    if (!isOpen && !isClose) {
      if (OTHER_TX.test(head)) {
        const line = sql.slice(0, start + offset).split('\n').length;
        throw new Error(
          `db/${file}:${line}: "${head.slice(0, 40)}" controls the transaction; db-init can only ` +
            'remove plain BEGIN and COMMIT. Change the file or run it by hand.',
        );
      }
      continue;
    }
    if (isOpen) opened += 1;
    else closed += 1;
    // Only the statement itself; comments before it stay as they were. The semicolon at
    // `end` is kept, leaving an empty statement, which Postgres accepts and ignores.
    for (let k = start + offset; k < end; k += 1) if (chars[k] !== '\n') chars[k] = ' ';
  }
  if (opened !== closed) {
    throw new Error(`db/${file}: found ${opened} BEGIN and ${closed} COMMIT at top level; they must pair up.`);
  }
  return { sql: chars.join(''), opened, closed };
}
