// The field app's name (DECISIONS §151): Julian named it "Rise On The Go". People see
// that name on the phone (the install prompt and the app list read the manifest's name,
// the home screen its short_name "Rise", which is short enough not to be cut off; the tab
// title, the sign-in gate and the top bar read strings.json "app.name", the same in
// English and Pijin because it is a name) and in the staff sign-in page.
//
// What the rename must not touch is pinned here too: the addresses (/field/), the Android
// package id, the IndexedDB name, the shell cache names and the BroadcastChannel name.
// A phone already in use keeps its data and its installed app only because those stay
// exactly as they were; changing one is a migration, not a rename.
//
// How it sets up: nothing to set up. It reads files from the repository and imports the
// field app's strings module and two CMS registry files, which touch no database, so it
// starts no app and needs no test database.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { t, setLanguage, allStrings, LANGUAGES } from '../../public/field/strings.js';
import { blocks as authBlocks } from '../../src/content/pages/auth.js';
import { blocks as globalBlocks } from '../../src/content/pages/global.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const NAME = 'Rise On The Go';

describe('the field app is called Rise On The Go (DECISIONS §151)', () => {
  test('the manifest: name "Rise On The Go", short_name "Rise" (a home-screen label that fits)', () => {
    const manifest = JSON.parse(read('public/field/manifest.webmanifest'));
    assert.equal(manifest.name, NAME);
    assert.equal(manifest.short_name, 'Rise');
    // Android cuts launcher labels at about 12 characters; the full name is 14.
    assert.ok(manifest.short_name.length <= 12, 'the short name is not cut off on a home screen');
  });

  test('the page title and app.name, the same in English and Pijin (a name, not translated)', () => {
    assert.match(read('public/field/index.html'), /<title>Rise On The Go<\/title>/);
    const strings = allStrings();
    assert.deepEqual(LANGUAGES, ['en', 'pis']);
    for (const lang of LANGUAGES) {
      assert.equal(strings[lang]['app.name'], NAME, lang);
      setLanguage(lang);
      // app.js sets document.title, the gate's heading and the gate's top bar from this.
      assert.equal(t('app.name'), NAME, lang);
    }
    setLanguage('en');
  });

  test('the old name is gone from everything the phone shows', () => {
    for (const rel of ['public/field/index.html', 'public/field/manifest.webmanifest']) {
      assert.doesNotMatch(read(rel), /SRCA Field/i, rel);
    }
    const strings = allStrings();
    for (const lang of LANGUAGES) {
      for (const [key, value] of Object.entries(strings[lang])) {
        assert.doesNotMatch(JSON.stringify(value), /SRCA Field|the SRCA field app/i, `${lang} ${key}`);
      }
    }
  });

  test('the staff sign-in page and the footer link for field staff name it', () => {
    const block = (list, key) => list.find((b) => b.key === key);
    assert.equal(block(authBlocks, 'auth.login.intro').default, 'Sign in to the SRCA admin or Rise On The Go.');
    assert.match(block(authBlocks, 'auth.login.no_field_notice').default, /can't use Rise On The Go/);
    assert.equal(block(globalBlocks, 'global.nav.field_app').default, NAME);
  });

  test('what did not change: the addresses, the package id and the names the phone stores under', () => {
    const manifest = JSON.parse(read('public/field/manifest.webmanifest'));
    assert.equal(manifest.id, '/field/');
    assert.equal(manifest.start_url, '/field/');
    assert.equal(manifest.scope, '/field/');
    // The Android wrapper's package id: the TWA config (twa/ is not touched by the
    // rename) and the server's default for /.well-known/assetlinks.json.
    assert.equal(JSON.parse(read('twa/twa-manifest.preview.json')).packageId, 'org.solomonriseandcare.field');
    assert.match(read('src/config.js'), /TWA_PACKAGE_NAME: z\.string\(\)[^\n]*\.default\('org\.solomonriseandcare\.field'\)/);
    // IndexedDB, the shell caches and the channel between tabs and the worker.
    assert.match(read('public/field/idb.js'), /^const DB_NAME = 'srca-field';$/m);
    const sw = read('public/field/sw.js');
    assert.match(sw, /^const SHELL_CACHE = `srca-field-shell-v\$\{APP_VERSION\}`;$/m);
    assert.ok(sw.includes("n.startsWith('srca-field-shell-v')"), 'old shell caches are still found by their prefix');
    assert.match(read('public/field/sync.js'), /^export const CHANNEL_NAME = 'srca-field';$/m);
  });
});
