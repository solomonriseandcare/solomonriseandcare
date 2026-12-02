// What goes into dist/srca-web.zip (scripts/zip.mjs), as plain functions so the rules
// can be tested without building an archive (tests/api/zip-bundle.test.js).
//
// The bundle is built from the committed tree, never by walking the folder. A checkout
// can hold things that must never ship: .claude/worktrees/* (other checkouts, each with
// its own .env and a node_modules symlink), a local .env, test output. A folder walk
// with an exclude list only skips the copies at the top (`.env` and `node_modules/*`
// match the root ones), and `zip -r` follows symlinks into whatever they point at
// (harden note D3). So the rules are an allowlist:
//   1. only files under BUNDLE_ROOTS are packed;
//   2. symlinks and submodules are refused, wherever they are;
//   3. anything FORBIDDEN (secrets, other checkouts, dependencies, git data, build and
//      test output) is refused even under an allowed root;
//   4. the finished archive is listed again and checked against the same rules.

/**
 * Top-level entries that belong in the bundle: what Elastic Beanstalk runs (package
 * files, Procfile, server.js, src/, public/, db/, certs/, .platform/, .ebextensions/)
 * and what the course hand-in shows (docs, tests, infra, scripts, brand, twa). Adding a
 * new top-level folder to the repository means adding it here, on purpose.
 */
export const BUNDLE_ROOTS = Object.freeze([
  '.ebextensions',
  '.platform',
  '.env.example',
  '.gitignore',
  'Procfile',
  'README.md',
  'brand',
  'certs',
  'db',
  'docs',
  'infra',
  'package-lock.json',
  'package.json',
  'playwright.config.js',
  'public',
  'scripts',
  'server.js',
  'src',
  'tests',
  'twa',
]);

/** Paths that must never be in the bundle, whatever folder they sit in. */
export const FORBIDDEN = Object.freeze([
  // Secrets: .env and its variants (.env.local, .env.production, …), but not the
  // committed template .env.example, which holds names only.
  { test: (p) => /(^|\/)\.env(\.(?!example$)[^/]*)?$/.test(p), reason: 'an environment file (secrets)' },
  { test: (p) => /(^|\/)\.claude(\/|$)/.test(p), reason: 'Claude Code data (other checkouts, local settings)' },
  { test: (p) => /(^|\/)node_modules(\/|$)/.test(p), reason: 'installed dependencies (Beanstalk runs npm ci)' },
  { test: (p) => /(^|\/)\.git(\/|$)/.test(p), reason: 'git data' },
  { test: (p) => /^(dist|test-results|playwright-report|\.scratch)(\/|$)/.test(p), reason: 'build, scratch or test output' },
  { test: (p) => /\.(key|p12|pfx)$/.test(p) || (/\.pem$/.test(p) && p !== 'certs/rds-global-bundle.pem'), reason: 'a private key or certificate' },
  { test: (p) => /(^|\/)\.DS_Store$/.test(p), reason: 'Finder metadata' },
]);

/** Why a path may not be packed, or null when it may. */
export function forbiddenReason(path) {
  return FORBIDDEN.find((rule) => rule.test(path))?.reason ?? null;
}

const rootOf = (path) => path.split('/')[0];

/**
 * Parse `git ls-tree -r -z --full-tree HEAD` output: NUL-separated lines of
 * "<mode> <type> <object>\t<path>".
 * @param {string} output
 * @returns {Array<{mode: string, type: string, path: string}>}
 */
export function parseLsTree(output) {
  return output
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf('\t');
      const [mode, type] = line.slice(0, tab).split(' ');
      return { mode, type, path: line.slice(tab + 1) };
    });
}

/**
 * Decide what to pack from the committed tree.
 * @param {Array<{mode: string, type: string, path: string}>} entries
 * @returns {{ files: string[], refused: Array<{path: string, reason: string}>, skipped: string[] }}
 *   refused: not allowed anywhere in the repository (the build stops);
 *   skipped: outside BUNDLE_ROOTS (left out, listed so nobody is surprised)
 */
export function planBundle(entries) {
  const files = [];
  const refused = [];
  const skipped = [];
  for (const { mode, type, path } of entries) {
    const reason =
      mode === '120000' ? 'a symbolic link' : type === 'commit' || mode === '160000' ? 'a git submodule' : forbiddenReason(path);
    if (reason) refused.push({ path, reason });
    else if (!BUNDLE_ROOTS.includes(rootOf(path))) skipped.push(path);
    else files.push(path);
  }
  return { files, refused, skipped };
}

/**
 * Check a finished archive's listing (`unzip -Z1`) against the plan: every entry is a
 * planned file or a folder above one, nothing forbidden slipped in, nothing is missing.
 * @param {string[]} names entry names, folders ending in '/'
 * @param {string[]} planned the files planBundle chose
 * @returns {string[]} problems; empty when the archive is clean
 */
export function checkArchive(names, planned) {
  const files = new Set(planned);
  const folders = new Set();
  for (const f of planned) {
    const parts = f.split('/');
    for (let i = 1; i < parts.length; i += 1) folders.add(`${parts.slice(0, i).join('/')}/`);
  }
  const problems = [];
  const present = new Set(names);
  for (const name of names) {
    const reason = forbiddenReason(name.replace(/\/$/, ''));
    if (reason) problems.push(`${name}: ${reason}`);
    else if (!files.has(name) && !folders.has(name)) problems.push(`${name}: not a planned file`);
  }
  for (const f of planned) if (!present.has(f)) problems.push(`${f}: missing from the archive`);
  return problems;
}

/**
 * Symlink entries in `zipinfo` (`unzip -Z`) output: their mode starts with "l".
 * @param {string} zipinfo
 * @returns {string[]} the offending lines
 */
export function symlinkLines(zipinfo) {
  return zipinfo.split('\n').filter((line) => /^l[rwxsStT-]{9}\s/.test(line));
}
