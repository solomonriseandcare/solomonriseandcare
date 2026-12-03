// The content-coverage test (§8.1, §21.1 #13): every visible string and image on every
// public page comes from the CMS or from a data record the admin edits elsewhere.
//
// Every public route is rendered with the seed and demo data (the routers are the list,
// so a page added later is covered without editing this file; dynamic addresses are
// filled with every record the site itself links to), and the HTML is parsed. A page
// fails when any of these sits outside an element carrying data-cms-key (a CMS block)
// or data-cms-source (a record such as "project:12"):
//   - a visible text node,
//   - an <img> (or <picture>, <canvas>, <video>, <object>, <embed>, <iframe>),
//   - an illustration: an <svg> that isn't hidden from assistive technology (icons
//     drawn next to words carry aria-hidden="true"; the §7.9 scenes are role="img").
// A record's marker is not a free pass ("Templates never hard-code visible text"):
// inside data-cms-source, each run of words must be one of the values stored for the
// site's records (a fixed "New this month" written into a project card fails).
// Text in attributes people read or hear (alt, title, aria-label, placeholder, a
// button's value), under any marker or none, and the meta description must equal a
// CMS block's published text with its {tokens} filled (inside a record, a stored
// value, such as a photo's description, also counts). The tab title is the site name,
// or the title pattern around a CMS page title or the name of the record the page shows.
//
// The allowed exceptions (§8.1) must be marked so they can't hide anything else:
// a number or date from data sits in an element with data-cms-data, and must look
// like a number or a date; the © year is a {year} token inside the footer's CMS
// block, so it needs no exception at all.
//
// The pages are rendered in every state that prints different words: as a visitor and
// as signed-in staff (the "Admin" menu label, the "Where does this number come from?"
// links), with example data shown and hidden (the empty-state sentences), with the
// owner's own entries filled in (people, partners, reports), the inquiry form sent
// back with errors and after a thank-you, the sign-in steps, the 404 page, and the page a
// form gets once its session has ended.

// Why it matters: the owner must be able to change every word the public sees from the
// admin, without a developer (§8.1). A hard-coded sentence in a template is a word the
// owner cannot fix, so this test treats it as a failure.
//
// Set-up: one database with seed-demo.sql, so every page has records to show. The
// before() hook syncs the CMS registry (as the server does at boot), builds the two
// rule sets (cmsRules: every published CMS text; recordRule: every text value stored
// in a record table) and crawls the site with discoverPages() from the routers. Each
// test renders the pages in one state with check(), which collects problems into
// `results`; report() prints one line per problem, naming the state, the page and the
// element, e.g. [visitor] /about: text "Our team" (section.team > h2). Fix such a
// failure by moving the words into a CMS key (src/content/registry.js) and marking the
// element with data-cms-key, not by loosening the rule.
//
// The last three tests check the rule itself: on a fixture, with the real matchers,
// and by planting hard-coded words into a real rendered page.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { createUser, csrfFrom, freshTotp, signedInCookie } from '../helpers/auth.js';
import { discoverPages, publicRoutes } from '../e2e/helpers/site-pages.js';
import { fillOwnerContent } from '../e2e/helpers/owner-content.js';

const { request, agent, db } = await createTestApp({ files: ['seed-demo.sql'] });
const { ROOT_DIR, default: config } = await import('../../src/config.js');
const cms = await import('../../src/services/cms.js');
const versions = await import('../../src/services/versions.js');
const { loadContent, syncRegistry } = cms;
const { REGISTRY } = await import('../../src/content/registry.js');
const { clearSettingsCache } = await import('../../src/services/settings.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');

// ---------------------------------------------------------------------------------
// The rule

const MARKERS = ['data-cms-key', 'data-cms-source'];
const DATA_MARKER = 'data-cms-data';
// Elements whose content is never shown as page text. <noscript> and <pre> are not
// here, and parsePage() parses their content as HTML rather than node-html-parser's
// default raw text: a <noscript> message is exactly what a visitor without JavaScript
// reads.
const SKIP = new Set(['head', 'script', 'style', 'template']);
const MEDIA = new Set(['img', 'picture', 'canvas', 'video', 'object', 'embed', 'iframe']);
// Attributes whose words people read (tooltips, alt text, placeholders) or hear
// (aria-label). Their element needs no marker: the words must simply be CMS text.
const READ_ATTRS = ['alt', 'title', 'aria-label', 'placeholder'];

const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';
// What a data-cms-data element may contain: a number, a percentage, or a date in one of
// the formats the site prints. Anything with words in it fails, so the data marker
// cannot be used to hide a sentence.
const DATA_VALUE = new RegExp(
  [
    '^[-+]?[\\d.,\\s]*\\d[\\d.,\\s]*%?$', // 1,234 · 87% · 3.5
    `^${MONTH}(\\s+\\d{1,2},)?\\s+\\d{4}$`, // Dec 1, 2026 · December 2026
    `^\\d{1,2}\\s+${MONTH}\\s+\\d{4}$`, // 1 Dec 2026
    '^\\d{4}(-\\d{2}){0,2}$', // 2026 · 2026-12 · 2026-12-01
  ].join('|'),
  'i',
);

// Parse without comments; script and style content is kept as raw text (and skipped).
const parsePage = (html) => parse(html, { comment: false, blockTextElements: { script: true, style: true } });

const TOKEN = /\{([a-z_]+)\}/gi;
// Tokens that only ever hold a number from data (§8.2), so "{count} photos" accepts
// "3 photos" but not "Some photos".
const NUMBER_TOKENS = new Set(['count', 'n', 'year', 'page', 'pages']);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A CMS text with {tokens} as a regex. The token named `capture` becomes the regex's
 * only group, so a caller can check what was filled in.
 */
function tokenRegex(text, capture) {
  const source = text
    .split(/(\{[a-z_]+\})/i)
    .map((part) => {
      const name = /^\{([a-z_]+)\}$/i.exec(part)?.[1];
      if (!name) return escapeRe(part);
      if (name === capture) return '(.+)';
      return NUMBER_TOKENS.has(name.toLowerCase()) ? '[-+]?\\d[\\d.,]*' : '.+?';
    })
    .join('');
  return new RegExp(`^${source}$`, 's');
}

// Words inside a record (data-cms-source) the record never stores as shown: they are
// made at the moment of rendering, and the database keeps only a hash (recovery codes)
// or an encrypted copy (the authenticator set-up key) (§15). Each must still look like
// what it is, so a sentence can't hide behind the marker.
const GENERATED_RECORDS = {
  recovery_codes: /^[a-z0-9]{4,}(?:-[a-z0-9]{4,})*$/i,
  mfa_key: /^[A-Z2-7]{4}(?: [A-Z2-7]{1,4})*$/,
};
const hasLetters = (s) => /\p{L}/u.test(s);

/** A short CSS-like path to an element, so a failure says where to look. */
function where(el) {
  const parts = [];
  for (let n = el; n && n.rawTagName; n = n.parentNode) {
    const tag = n.rawTagName.toLowerCase();
    if (tag === 'html' || tag === 'body') break;
    const id = n.getAttribute?.('id');
    const cls = (n.getAttribute?.('class') ?? '').trim().split(/\s+/).filter(Boolean)[0];
    parts.unshift(id ? `${tag}#${id}` : cls ? `${tag}.${cls}` : tag);
    if (id) break;
  }
  return parts.join(' > ');
}

const short = (s) => (s.length > 70 ? `${s.slice(0, 67)}…` : s);
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * The published CMS text as matchers, and the tab-title rule built from them.
 *
 * Each block's words become a matcher with every {token} free to be any value, so
 * "Show the {name} menu" accepts "Show the About menu". A block with no words of its
 * own once the tokens are taken out (the record pages' tab titles are just "{name}")
 * would accept anything at all, which once switched the attribute and tab-title
 * checks off without anyone noticing; such blocks are left out, and the only place
 * they are used, the tab title, is checked against the record on the page instead.
 */
async function cmsRules() {
  const { blocks } = await loadContent({ fresh: true });
  const textsOf = (key) => {
    const out = new Set();
    // Registry defaults too: a list item's field falls back to its declaration.
    const decl = REGISTRY.find((d) => d.key === key);
    const d = decl?.default;
    if (typeof d === 'string') out.add(squash(d));
    else if (d?.label) out.add(squash(d.label));
    else if (d?.alt) out.add(squash(d.alt));
    const b = blocks.get(key);
    for (const v of [b?.live, b?.draft]) {
      if (!v) continue;
      if (v.text) out.add(squash(v.text));
      if (v.image?.alt) out.add(squash(v.image.alt));
    }
    return out;
  };
  // The title pattern is checked only as a tab title (below): as a general matcher its
  // "{name} · Solomon Rise & Care Association" would let any words through in front.
  const TAB_ONLY = new Set(['global.meta.title_pattern']);
  const texts = new Set();
  for (const key of new Set([...REGISTRY.map((d) => d.key), ...blocks.keys()])) {
    if (!TAB_ONLY.has(key)) for (const t of textsOf(key)) texts.add(t);
  }

  const exact = new Set();
  const patterns = [];
  for (const t of texts) {
    if (!/\{[a-z_]+\}/i.test(t)) exact.add(t);
    else if (hasLetters(t.replace(TOKEN, ''))) patterns.push(tokenRegex(t));
  }
  const isCmsText = (value) => exact.has(squash(value)) || patterns.some((re) => re.test(squash(value)));

  // The layout (layouts/public.ejs) prints the site's full name, or the title pattern
  // with {name} set to the page's own title. That title is CMS text, or on a record's
  // page the record's name, which the page also shows inside its data-cms-source.
  const fullNames = textsOf('global.brand.full_name');
  const titlePatterns = [...textsOf('global.meta.title_pattern')].map((t) => tokenRegex(t, 'name'));
  const isTabTitle = (title, recordTexts) => {
    // The sign-in pages' layout prints their CMS title alone.
    if (fullNames.has(title) || isCmsText(title)) return true;
    return titlePatterns.some((re) => {
      const m = re.exec(title);
      if (!m) return false;
      if (m[1] === undefined) return true; // the owner's pattern has no {name}
      const name = squash(m[1]);
      return isCmsText(name) || recordTexts.has(name);
    });
  };
  return { isCmsText, isTabTitle };
}

// Tables whose text is not a record the admin edits elsewhere: the CMS itself (its
// words must carry data-cms-key, so they can't count as record values), and logs,
// sessions and settings, which no public page prints.
const NOT_RECORDS = new Set(['content_blocks', 'content_versions', 'content_lists', 'content_list_items', 'session', 'audit_log', 'email_log', 'settings']);

/**
 * Every value stored in the records a page can print, as the exact pieces a template
 * shows: the whole value, each of its lines, and for formatted text each run of words
 * between tags. Used inside data-cms-source regions, so a fixed phrase written into a
 * record's card ("New this month") is caught even though the card is a record.
 * @returns {Promise<(text: string) => boolean>}
 */
async function recordRule() {
  const values = new Set();
  // A label written as a title ("Hours worked") is lower-cased inside a sentence
  // ("with hours worked", inSentence in src/routes/public.js): still the record's words.
  const add = (v) => {
    values.add(v);
    values.add(v.charAt(0).toLowerCase() + v.slice(1));
  };
  const addString = (s) => {
    if (!s) return;
    add(squash(s));
    for (const line of s.split(/\n+/)) add(squash(line));
    if (/<[a-z/!]|&[#a-z0-9]+;/i.test(s)) {
      const root = parse(s);
      add(squash(root.text));
      const walk = (n) => {
        if (n.nodeType === 3) add(squash(n.text));
        for (const c of n.childNodes ?? []) walk(c);
      };
      walk(root);
    }
  };
  const addAny = (v) => {
    if (typeof v === 'string') addString(v);
    else if (Array.isArray(v)) v.forEach(addAny);
    else if (v && typeof v === 'object' && !(v instanceof Date) && !Buffer.isBuffer(v)) Object.values(v).forEach(addAny);
  };
  const columns = await db('information_schema.columns as c')
    .join('information_schema.tables as t', function on() {
      this.on('t.table_schema', 'c.table_schema').andOn('t.table_name', 'c.table_name');
    })
    .where({ 'c.table_schema': 'public', 't.table_type': 'BASE TABLE' })
    .whereIn('c.udt_name', ['text', 'varchar', 'bpchar', 'citext', 'json', 'jsonb'])
    .select('c.table_name as table', 'c.column_name as column');
  const byTable = new Map();
  for (const { table, column } of columns) {
    if (NOT_RECORDS.has(table)) continue;
    byTable.set(table, [...(byTable.get(table) ?? []), column]);
  }
  for (const [table, cols] of byTable) {
    for (const row of await db(table).select(cols)) Object.values(row).forEach(addAny);
  }
  // The US states list lives in code, not a table (src/data/countries.js).
  const { US_STATES } = await import('../../src/data/countries.js');
  for (const s of US_STATES) addString(s.name);
  values.delete('');
  return (text) => values.has(squash(text));
}

/**
 * Everything on a page that breaks the rule.
 * @param {string} html
 * @param {{
 *   isCmsText: (text: string) => boolean,
 *   isTabTitle: (title: string, recordTexts: Set<string>) => boolean,
 *   isRecordText: (text: string) => boolean,
 * }} rules
 * @returns {string[]} one line per problem
 */
// Walks the body once, carrying the nearest marker down the tree. Rules in short:
// under data-cms-key anything goes (the editor owns it); under data-cms-source each run
// of words must be a stored value; under data-cms-data it must look like a number or
// date; with no marker, no visible text, media or illustration is allowed. Readable
// attributes are checked everywhere.
function coverageProblems(html, { isCmsText, isTabTitle, isRecordText }) {
  const doc = parsePage(html);
  const problems = [];

  // What a record shows of itself (its name in the page heading), for the tab title.
  const recordTexts = new Set(doc.querySelectorAll('[data-cms-source]').map((el) => squash(el.text)));
  const title = squash(doc.querySelector('head > title')?.text);
  if (!title) problems.push('tab title: missing');
  else if (!isTabTitle(title, recordTexts)) problems.push(`tab title "${short(title)}" is not CMS text`);
  const description = doc.querySelector('head > meta[name="description"]')?.getAttribute('content');
  if (description != null && !isCmsText(description)) problems.push(`meta description "${short(description)}" is not CMS text`);

  // `region` is what the nearest marker says about the words below it: 'key' (a CMS
  // block: the editor owns every word), 'source' (a record: each word must be one of
  // its stored values) or null (unmarked: nothing may show). A block inside a record
  // wins, so a card's CMS label needs no record value.
  const walk = (node, region, source, dataMarked) => {
    if (node.nodeType === 3) {
      const text = squash(node.text);
      if (!text || region === 'key') return;
      if (dataMarked) {
        if (!DATA_VALUE.test(text)) problems.push(`text "${short(text)}" is marked as a data value but is not a number or date (${where(node.parentNode)})`);
        return;
      }
      if (region === 'source') {
        const generated = GENERATED_RECORDS[source.split(':')[0]];
        // Separators between a record's values ("·", ",", "(") carry no words.
        const ok = !hasLetters(text) || (generated ? generated.test(text) : isRecordText(text));
        if (!ok) problems.push(`text "${short(text)}" inside data-cms-source="${source}" is not a value of any record (${where(node.parentNode)})`);
        return;
      }
      problems.push(`text "${short(text)}" (${where(node.parentNode)})`);
      return;
    }
    if (node.nodeType !== 1) {
      for (const child of node.childNodes ?? []) walk(child, region, source, dataMarked);
      return;
    }
    const tag = node.rawTagName?.toLowerCase();
    if (SKIP.has(tag)) return;
    const attrs = node.attributes ?? {};
    let here = region;
    let hereSource = source;
    if (region !== 'key' && 'data-cms-key' in attrs) here = 'key';
    else if (region !== 'key' && 'data-cms-source' in attrs) {
      here = 'source';
      hereSource = attrs['data-cms-source'];
    }
    const hereData = dataMarked || DATA_MARKER in attrs;

    if (MEDIA.has(tag) && !here) problems.push(`<${tag}${attrs.src ? ` src="${attrs.src}"` : ''}> outside CMS content (${where(node)})`);
    if (tag === 'svg' && !here && attrs['aria-hidden'] !== 'true') problems.push(`illustration <svg> outside CMS content and not aria-hidden (${where(node)})`);
    // Read and heard words are checked under every marker: a marker tells the editor
    // where to send the owner, it doesn't make a hard-coded tooltip editable. Inside a
    // record they may be the record's own words (a photo's description as its alt).
    const readable = (value) => isCmsText(value) || (here === 'source' && isRecordText(value));
    for (const name of READ_ATTRS) {
      const value = attrs[name];
      if (value != null && squash(value) && !readable(value)) problems.push(`${name}="${short(squash(value))}" is not CMS text (${where(node)})`);
    }
    if (tag === 'input' && ['submit', 'button', 'reset'].includes(attrs.type) && attrs.value && !readable(attrs.value)) {
      problems.push(`button value "${short(attrs.value)}" is not CMS text (${where(node)})`);
    }
    // An inline SVG's own words (<title>, <text>) count as text like any other.
    for (const child of node.childNodes) walk(child, here, hereSource, hereData);
  };
  walk(doc.querySelector('body') ?? doc, null, null, false);
  return problems;
}

// ---------------------------------------------------------------------------------
// Rendering

const get = (path, cookie) => {
  const req = request.get(path);
  if (cookie) req.set('Cookie', cookie);
  return req;
};
const isHtml = (res) => /text\/html/.test(res.headers['content-type'] ?? '');

// Turns the show_example_data setting on or off and clears the settings cache, so the
// next request sees the change at once.
async function setShowExamples(on) {
  await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(on) });
  clearSettingsCache();
}

let rules; // { isCmsText, isTabTitle, isRecordText }, rebuilt whenever the stored words change
let routes;
let pages;
const results = []; // { state, path, status, statusOk, html, problems }

/**
 * Render one address in one state and record what breaks the rule.
 * @param {string} state a few words naming the state, for the failure message
 * @param {string} path
 * @param {{cookie?: string, expect?: number[], res?: import('supertest').Response}} [opts]
 */
// Pass `res` to check a response the test already has (a POST result or a page from a
// signed-in agent) instead of fetching the path again.
async function check(state, path, { cookie, expect = [200], res } = {}) {
  const r = res ?? (await get(path, cookie));
  results.push({
    state,
    path,
    status: r.status,
    statusOk: expect.includes(r.status),
    html: isHtml(r),
    problems: isHtml(r) ? coverageProblems(r.text, rules) : [],
  });
  return r;
}

// Token pages answer an unknown link with 410 Gone whoever asks, signed in or not.
const GONE_PATTERNS = ['/invite/:token', '/get-involved/universities/my/:token', '/unsubscribe/:token'];

const report = (rows) =>
  rows
    .flatMap((r) => r.problems.map((p) => `[${r.state}] ${r.path}: ${p}`))
    .join('\n');

before(async () => {
  // As server.js does at boot (§8.1): every declared key gets its published version 1,
  // so pages render from the database exactly as in production.
  await syncRegistry();
  // A problem with no funding, so the crawl also reaches the submission form (the demo
  // seed's problems all have funding and show the application form).
  const pillar = await db('pillars').orderBy('sort_order').first('id');
  await db('open_problems').insert({
    slug: 'coverage-no-funding',
    title: 'Coverage problem with no funding',
    summary: 'A summary.',
    details: 'Some details.',
    pillar_id: pillar.id,
    funding_available_usd: null,
    applications_open_at: db.raw("now() - interval '1 day'"),
    applications_close_at: db.raw("now() + interval '30 days'"),
    status: 'open',
    is_example: true,
  });
  rules = { ...(await cmsRules()), isRecordText: await recordRule() };
  routes = await publicRoutes(ROOT_DIR);
  // Records the site never links to: an invite link and an applicant's portal link
  // (§9.10) arrive by email, and an unknown token renders the "link no longer works"
  // page, which is public text too. A working portal page is checked word by word in
  // portal.test.js, which can issue a link through the real application flow.
  // Nothing on the site links to the Our work pages any more (Home's pillar buttons and
  // Our impact's Our work cards are gone), but they still answer, so check them too.
  const samples = {
    '/invite/:token': ['/invite/this-link-does-not-exist'],
    '/get-involved/universities/my/:token': ['/get-involved/universities/my/this-link-does-not-exist'],
    // A bad unsubscribe link answers 410 with the "This link doesn't work" page (email-mail
    // lane, R11); a good link's page is checked word by word in unsubscribe.test.js.
    '/unsubscribe/:token': ['/unsubscribe/this-link-does-not-exist'],
    '/our-work/:pillar': ['/our-work/education', '/our-work/basic-needs', '/our-work/job-creation'],
    // A business's page is reached from its map card (drawn by the tour's script, which
    // the crawl doesn't run) since the project page stopped linking to it.
    '/our-businesses/:slug': (await db('business_profiles').where({ is_published: true }).orderBy('id').pluck('slug')).slice(0, 1).map((s) => `/our-businesses/${s}`),
  };
  const found = await discoverPages({
    routes,
    samples,
    get: async (path) => {
      const res = await get(path);
      return { status: res.status, html: isHtml(res) && res.status === 200 ? res.text : null };
    },
  });
  assert.deepEqual(found.missing, [], 'every dynamic route has a page to render (a link on the site, or a sample here)');
  pages = found.pages;
});

// ---------------------------------------------------------------------------------
// Tests

// A guard on the crawl: if discoverPages() found too little, the later tests would
// pass while checking almost nothing.
test('the routers list every §6.3 page, and each dynamic route has real records to render', () => {
  const section63 = [
    '/',
    '/about',
    '/about/impact',
    '/about/accountability', // with Reports and documents (DECISIONS §152; /about/reports redirects here)
    '/contact',
    '/get-involved',
    '/get-involved/donate',
    '/get-involved/universities',
    '/privacy',
    '/accessibility',
    '/login',
  ];
  for (const path of section63) assert.ok(routes.includes(path), `${path} is a public route`);
  for (const pattern of ['/our-work/:pillar', '/our-businesses/:slug', '/projects/:slug']) {
    assert.ok(routes.includes(pattern), `${pattern} is a public route`);
    assert.ok(pages.some((p) => p.pattern === pattern && p.status === 200), `${pattern} has at least one published record to render`);
  }
  assert.ok(pages.some((p) => p.path.endsWith('/apply/coverage-no-funding') && p.status === 200), 'the submission form is crawled');
  assert.equal(pages.filter((p) => p.pattern === '/our-work/:pillar' && p.status === 200).length, 3, 'all three pillar pages');
});

test('as a visitor, with example data shown: every public page is CMS text or marked data', async () => {
  const start = results.length;
  for (const { path, pattern } of pages) {
    // Sign-in steps without a sign-in in progress redirect to /login (checked below with one).
    const expect = GONE_PATTERNS.includes(pattern) ? [410] : ['/mfa', '/mfa/recovery'].includes(pattern) ? [303] : [200];
    await check('visitor', path, { expect });
  }
  const rows = results.slice(start);
  assert.deepEqual(rows.filter((r) => !r.statusOk).map((r) => `${r.path} → ${r.status}`), [], 'every page answers');
  assert.ok(rows.filter((r) => r.html && r.status === 200).length >= 25, 'renders the whole site, not a handful of pages');
  assert.equal(report(rows), '', 'nothing visible outside the CMS');
});

test('as signed-in staff: the Admin menu label and the "where does this number come from?" links are CMS text', async () => {
  const { cookie } = await signedInCookie(['admin']);
  const start = results.length;
  for (const { path, pattern } of pages) {
    if (pattern && ['/login', '/mfa', '/mfa/recovery', '/invite', '/invite/:token'].includes(pattern)) continue; // a signed-in person is sent on
    await check('staff', path, { cookie, expect: GONE_PATTERNS.includes(pattern) ? [410] : [200] });
  }
  const rows = results.slice(start);
  assert.deepEqual(rows.filter((r) => !r.statusOk).map((r) => `${r.path} → ${r.status}`), []);
  // Figures with their staff-only source link are on project and Our work pages now.
  let linked = false;
  for (const { path } of pages.filter((pg) => /^\/(projects|our-work)\//.test(pg.path))) {
    if (/data-cms-key="impact\.results\.source_link"/.test((await get(path, cookie)).text)) linked = true;
  }
  assert.ok(linked, 'the staff-only link really rendered, so this pass checked it');
  assert.equal(report(rows), '', 'nothing visible outside the CMS');
});

// With examples hidden, lists come out empty and the pages print their empty-state
// sentences, which are words too. Example records' own pages now answer 404.
test('with example data hidden: the empty states are CMS text', async () => {
  await setShowExamples(false);
  try {
    const start = results.length;
    for (const { path, pattern } of pages) {
      if (['/mfa', '/mfa/recovery'].includes(pattern)) continue;
      // Example records are gone, so their addresses get the editable 404 page.
      await check('examples hidden', path, { expect: GONE_PATTERNS.includes(pattern) ? [410] : [200, 404] });
    }
    const rows = results.slice(start);
    assert.deepEqual(rows.filter((r) => !r.statusOk).map((r) => `${r.path} → ${r.status}`), []);
    assert.equal(report(rows), '', 'nothing visible outside the CMS');
  } finally {
    await setShowExamples(true);
  }
});

test('with the owner’s own entries filled in (contact person, board, footer email, partner, report): still CMS text or marked data', async () => {
  const { id } = await signedInCookie(['admin']);
  const { partnerItemId, documentId } = await fillOwnerContent({ db, cms, versions, userId: id });
  // The new words are CMS text and records now, so the rules are built again.
  rules = { ...(await cmsRules()), isRecordText: await recordRule() };
  const start = results.length;
  for (const path of ['/', '/about', '/about/accountability', '/contact', '/get-involved/donate']) await check('owner content', path);
  const rows = results.slice(start);
  const about = await get('/about');
  assert.match(about.text, new RegExp(`data-cms-key="about\\.partners\\.items\\.${partnerItemId}\\.name"`), 'the partner really rendered');
  assert.match((await get('/about/accountability')).text, new RegExp(`data-cms-source="document:${documentId}"`), 'the report really rendered');
  assert.equal((await get('/about/reports')).status, 301, 'the old Reports and documents page redirects to Accountability (DECISIONS §152)');
  assert.match((await get('/contact')).text, /Test Contact Person/, 'the contact person really rendered');
  assert.match(about.text, /href="mailto:test-contact@example.org"/, 'the footer email became a link');
  assert.equal(report(rows), '', 'nothing visible outside the CMS');
});

// The words a visitor sees only after posting: the error summary and field messages,
// and the thank-you flash. Rate limits are reset because one visitor posts many times.
test('the inquiry form sent back with errors, and its thank-you message, are CMS text', async () => {
  await resetRateLimits();
  const visitor = agent();
  const formPages = pages.filter((p) => p.status === 200 && /^\/(contact|get-involved(\/donate)?)$/.test(p.path)).map((p) => p.path);
  assert.equal(formPages.length, 3, 'the form is on Contact, Get involved and Donate');
  for (const path of formPages) {
    const page = await visitor.get(path).expect(200);
    const doc = parsePage(page.text);
    const form = doc.querySelector('form#inquiry-form');
    assert.ok(form, `${path} has the inquiry form`);
    const csrf = csrfFrom(page.text);

    // Nothing filled in: every required field's message and the summary at the top.
    // The form limit is five posts an hour per address (§15); this test is one visitor
    // posting many times on purpose.
    await resetRateLimits();
    // Sent in the page's own mode (Donate's steps, Get involved's open choice).
    const mode = form.querySelector('input[name="form_mode"]')?.getAttribute('value');
    const sentBack = await visitor.post('/inquiries').type('form').send({ _csrf: csrf, source_page: path, form_mode: mode }).expect(303);
    assert.match(sentBack.headers.location, new RegExp(`^${path}#inquiry-errors$`));
    const withErrors = await check('form sent back', path, { res: await visitor.get(path) });
    assert.match(withErrors.text, /data-cms-key="forms\.inquiry\.errors\.summary"/, 'the error summary really rendered');
  }

  // A complete inquiry: the redirect carries the thank-you as a flash message.
  await resetRateLimits();
  const path = '/contact';
  const page = await visitor.get(path).expect(200);
  const doc = parsePage(page.text);
  const firstValue = (name) => doc.querySelector(`input[name="${name}"]`)?.getAttribute('value');
  const sent = await visitor
    .post('/inquiries')
    .type('form')
    .send({
      _csrf: csrfFrom(page.text),
      source_page: path,
      form_ts: firstValue('form_ts'),
      // Contact's plain message form: no kind of inquiry, areas or support.
      form_mode: firstValue('form_mode'),
      name: 'Coverage Test',
      email: 'coverage-test@example.org',
      country: 'AU',
      message: 'A message sent by the content-coverage test.',
      consent: '1',
    })
    .expect(303);
  assert.equal(sent.headers.location, path);
  const thanked = await check('form thank-you', path, { res: await visitor.get(path) });
  assert.match(thanked.text, /class="flash/, 'the thank-you message really rendered');

  const rows = results.filter((r) => r.state.startsWith('form'));
  assert.equal(report(rows), '', 'nothing visible outside the CMS');
});

test('the sign-in steps (password refused, 6-digit code, recovery code, first-time set-up, recovery codes), the 404 page and the form-expired page are CMS text', async () => {
  await resetRateLimits();
  const visitor = agent();

  // A refused password renders the sign-in page again with its message.
  const login = await visitor.get('/login').expect(200);
  const refused = await visitor.post('/login').type('form').send({ _csrf: csrfFrom(login.text), email: 'nobody@example.org', password: 'not the password' });
  await check('sign-in refused', '/login (POST)', { res: refused, expect: [400, 401] });

  // Password accepted, code not yet given: the code and recovery-code pages.
  for (const [label, mfa] of [['code', true], ['first-time set-up', false]]) {
    const user = await createUser({ roles: ['admin'], mfa });
    const a = agent();
    const page = await a.get('/login').expect(200);
    await a.post('/login').type('form').send({ _csrf: csrfFrom(page.text), email: user.email, password: user.password }).expect(303);
    const mfaPage = await check(`sign-in ${label}`, '/mfa', { res: await a.get('/mfa') });
    if (mfa) await check(`sign-in ${label}`, '/mfa/recovery', { res: await a.get('/mfa/recovery') });
    else {
      // Finishing set-up shows the ten recovery codes, once (§15).
      const secret = parsePage(mfaPage.text).querySelector('#mfa-secret').text.replace(/\s+/g, '');
      const done = await a.post('/mfa').type('form').send({ _csrf: csrfFrom(mfaPage.text), code: await freshTotp(secret) });
      await check('sign-in recovery codes', '/mfa (POST, set-up done)', { res: done });
      assert.match(done.text, /id="recovery-codes"/, 'the recovery codes really rendered');
    }
  }

  await check('not found', '/this-page-does-not-exist', { expect: [404] });
  await check('not found', '/our-work/no-such-pillar', { expect: [404] });
  // A form sent after its session ended: the "form expired" page with its way back.
  const expired = await check('form expired', '/inquiries (POST, session ended)', {
    res: await agent().post('/inquiries').type('form').set('Referer', `${config.publicOrigin}/contact`).send({ _csrf: 'from-a-session-that-has-ended' }),
    expect: [403],
  });
  assert.match(expired.text, /data-cms-key="errors\.form_expired\.back"/, 'the way back really rendered');

  const rows = results.filter((r) => r.state.startsWith('sign-in') || r.state === 'not found' || r.state === 'form expired');
  assert.deepEqual(rows.filter((r) => !r.statusOk || !r.html).map((r) => `${r.path} → ${r.status}`), []);
  assert.equal(report(rows), '', 'nothing visible outside the CMS');
});

// A test of the test, with stub matchers: each `ok` body must pass and each `bad` body
// must be reported with the expected message.
test('the rule itself catches unmarked text, images, illustrations, attributes and fake data values', () => {
  const page = (body) => `<!doctype html><html><head><title>Home</title></head><body>${body}</body></html>`;
  const stub = {
    isCmsText: (s) => ['Home', 'Menu', 'Example'].includes(s) || /^As of .+$/.test(s),
    isTabTitle: (t, recordTexts) => t === 'Home' || recordTexts.has(t),
    isRecordText: (s) => ['Water tanks', 'Tank', 'Honiara'].includes(s),
  };
  const ok = [
    '<p data-cms-key="a">Hello</p>',
    '<article data-cms-source="project:1"><h3>Water tanks</h3><img src="/media/1" alt="Tank"></article>',
    '<article data-cms-source="project:1"><h3>Water tanks</h3> · <span>Honiara</span><span data-cms-key="b">Example</span></article>',
    '<img src="/img/x.svg" alt="" data-cms-key="b">',
    '<span data-cms-data>1,240</span> <time data-cms-data>Dec 1, 2026</time>',
    '<svg aria-hidden="true"><path d="M0 0"/></svg>',
    '<nav aria-label="Menu"><a data-cms-key="c" href="/">Home</a></nav>',
    '<ol data-cms-source="recovery_codes:new"><li>a1b2c-3d4e5</li></ol>',
  ];
  for (const body of ok) assert.deepEqual(coverageProblems(page(body), stub), [], body);
  const bad = [
    ['<p>Hard-coded words</p>', /text "Hard-coded words"/],
    ['<img src="/img/x.png" alt="Home">', /<img src="\/img\/x.png"> outside/],
    ['<svg role="img" aria-label="Home"><path d="M0 0"/></svg>', /illustration <svg>/],
    ['<button aria-label="Close this">×</button>', /aria-label="Close this"/],
    ['<span data-cms-data>Hard-coded words</span>', /marked as a data value but is not a number or date/],
    ['<noscript><p>Turn on JavaScript</p></noscript>', /text "Turn on JavaScript"/],
    ['<input type="submit" value="Send it">', /button value "Send it"/],
    // A record's card is not a free pass: fixed words in it can't be edited anywhere.
    ['<article data-cms-source="project:1"><h3>Water tanks</h3><span class="pill">New this month</span></article>', /text "New this month" inside data-cms-source="project:1"/],
    ['<article data-cms-source="project:1"><h3 title="Our founders started it">Water tanks</h3></article>', /title="Our founders started it" is not CMS text/],
    ['<main data-cms-key="a" aria-label="Main page content"><p>Hello</p></main>', /aria-label="Main page content" is not CMS text/],
    ['<ol data-cms-source="recovery_codes:new"><li>Keep these somewhere safe</li></ol>', /text "Keep these somewhere safe" inside data-cms-source/],
  ];
  for (const [body, re] of bad) assert.match(coverageProblems(page(body), stub).join('\n'), re, body);
  assert.match(coverageProblems('<html><head><title>Not from the CMS</title></head><body></body></html>', stub).join('\n'), /tab title/);
});

test('the real CMS matchers reject words no block holds, even with blocks made only of a {token}', () => {
  const { isCmsText, isTabTitle } = rules;
  // The record pages' tab titles are just "{name}" (project.meta.title,
  // businesses.profile.meta_title): as a matcher that accepted every string.
  for (const words of ['Hard-coded words', 'Site footer', 'Main page content', 'x']) assert.equal(isCmsText(words), false, words);
  assert.equal(isCmsText('Show the About menu'), true, 'a block with a {token} still matches when filled in');
  assert.equal(isCmsText('Field entries to review: 4'), true, 'a {count} takes a number');
  assert.equal(isCmsText('Field entries to review: several'), false, 'a {count} takes only a number');
  // Our impact's count line (impact.projects.position, DECISIONS §155): the page and the
  // number of pages are numbers too.
  assert.equal(isCmsText('Page 2 of 6'), true, 'a {page} and {pages} take numbers');
  assert.equal(isCmsText('Page 2 of 24 projects'), false, '{pages} takes only a number');

  const site = squash(REGISTRY.find((d) => d.key === 'global.brand.full_name').default);
  const pattern = REGISTRY.find((d) => d.key === 'global.meta.title_pattern').default;
  const tab = (name) => squash(pattern.replace('{name}', name));
  assert.equal(isTabTitle(site, new Set()), true, 'a page without a title of its own');
  assert.equal(isTabTitle(tab(squash(REGISTRY.find((d) => d.key === 'about.meta.title').default)), new Set()), true, 'a page title from the CMS');
  assert.equal(isTabTitle('Hard-coded tab title', new Set()), false);
  assert.equal(isTabTitle(tab('Hard-coded'), new Set()), false, 'the pattern with words no block or record holds');
  assert.equal(isTabTitle(tab('Rainwater tanks'), new Set(['Rainwater tanks'])), true, 'a record page titled with the record the page shows');
});

test('the real rule catches hard-coded words planted in a rendered page, including inside a project card', async () => {
  const CARD = /<article class="content-card project-card"[^>]*>/;
  let html;
  for (const { path, status } of pages) {
    if (status !== 200) continue;
    const res = await get(path);
    if (CARD.test(res.text)) {
      html = res.text;
      break;
    }
  }
  assert.ok(html, 'some page shows a project card to plant words in');
  assert.deepEqual(coverageProblems(html, rules), [], 'the page is clean before anything is planted');
  const card = CARD.exec(html)[0];
  const planted = html
    .replace(/<title>[^<]*<\/title>/, '<title>Hard-coded tab title</title>')
    .replace(/<main\b/, '<main aria-label="Main page content"')
    .replace(card, `${card}<span class="pill">New this month</span>`);
  const found = coverageProblems(planted, rules).join('\n');
  assert.match(found, /tab title "Hard-coded tab title"/);
  assert.match(found, /aria-label="Main page content"/);
  assert.match(found, /text "New this month" inside data-cms-source/);
});
