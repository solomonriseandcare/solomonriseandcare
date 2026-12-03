// The CMS registry (§8.1): every editable public string, image and link, and every
// repeatable list, declared once with its plain-language label and default.
//
// Declarations live in one module per area under ./pages/ (home.js, about.js,
// forms.js, …) so each engineer owns a file and nobody edits a shared list. This
// module collects them in file-name order and validates them at import time, so a
// duplicate key or a malformed entry stops the app at boot instead of breaking a page.
//
// A page module exports:
//   export const blocks = [ { key, page, section, label, type, default, ... } ];
//   export const lists  = [ { key, page, label, maxItems, fields: [...], emptyKey, defaultItems } ];
//
// The words of the four fields in plain terms:
//   key      the stable name a template uses (cms.text('home.hero.kicker')); renaming it
//            orphans the stored text, so keys are never renamed lightly
//   page     the plain page name the editor groups by ("Home", "Everywhere"); also how a
//            Website editor view (services/website-editor.js) finds its blocks
//   section  the part of the page ("Top of page"), shown as a heading in the editor
//   type     text | rich_text (the §8.2 tag allowlist) | link | image
// The registry is the declaration; content_blocks holds the values. services/cms.js
// syncRegistry() inserts a row for every new key at boot, so code and database meet.
//
// Who imports it: services/cms.js (rendering, sync), services/approvals-website.js and
// website-editor.js (the editor), the content API route, and many tests. It is loaded
// once per process with a top-level await; the frozen arrays and maps are shared.

import { readdirSync } from 'node:fs';
import { z } from 'zod';

// Keys are dotted lower-case paths: "<page>.<section>.<name>", e.g. "home.hero.title".
// List item fields become "<list key>.<item id>.<field>" (§5.2), so list keys must
// not collide with block keys.
const KEY = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

// §8.8: a placeholder is shown to the public as a neutral sentence and must never
// leak editor notes such as "[Board names here]" or "TODO". Checked here, at boot,
// because the public page has no other chance to catch it.
const EDITOR_NOTE = /[[\]]|\bTODO\b|\bTBD\b|lorem ipsum/i;

// A self-hosted file only (§0, rule 6): no third-party image host, and nothing a
// browser could treat as anything but a path.
const STATIC_IMAGE = /^\/(img|brand)\/[A-Za-z0-9._/-]+$/;

const imageDefault = z
  .object({
    src: z.string().regex(STATIC_IMAGE).nullable(), // a static path under /img or /brand, or null for "no image yet"
    alt: z.string().max(500).default(''), // 500: the alt_text limit on content_versions
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    decorative: z.boolean().default(false),
  })
  .strict()
  .superRefine((img, ctx) => {
    if (img.src === null) return;
    // cms.img must emit width and height (§8.2) so the page doesn't shift as it loads
    // (§16), and a meaningful illustration needs a description (§8.3). versions.js only
    // checks the description when a library photo is chosen, so an illustration that
    // is never edited is checked here, at boot.
    if (!img.width || !img.height) ctx.addIssue({ code: 'custom', message: 'an illustration needs width and height' });
    if (!img.decorative && !img.alt.trim()) ctx.addIssue({ code: 'custom', message: 'an illustration needs alt text unless decorative is true' });
  });

const linkDefault = z.object({ label: z.string(), href: z.string() }).strict();

const DEFAULT_BY_TYPE = { text: z.string(), rich_text: z.string(), image: imageDefault, link: linkDefault };

// §8.7 "enforce maximum lengths": versions.js checks a block's max_length on every
// save, so a text without one could be saved at the 20,000-character column limit.
// Text and formatted text must say how long they may be; a link's label is a short
// phrase, so a link that does not say gets LINK_LABEL_MAX.
const LINK_LABEL_MAX = 80;
const NEEDS_MAX_LENGTH = new Set(['text', 'rich_text']);

// Give a link without a maxLength the default limit for its label.
function withLinkLimit(entry) {
  return entry.type === 'link' && entry.maxLength == null ? { ...entry, maxLength: LINK_LABEL_MAX } : entry;
}

/** The visible text of a default, for the length and editor-note checks. */
function visibleText(type, value) {
  if (type === 'link') return value?.label ?? '';
  if (type === 'image') return value?.alt ?? '';
  return typeof value === 'string' ? value : '';
}

// One block declaration. .strict() refuses an unknown property, so a misspelt option
// ("maxlength") stops the boot instead of being ignored. The superRefine checks the
// rules that span fields: the default fits the type and the length limit, text needs a
// limit, only text has a format, a placeholder reads as a public sentence.
const blockSchema = z
  .object({
    key: z.string().regex(KEY),
    page: z.string().min(1), // plain page name editors pick from, e.g. "Home", "Everywhere"
    section: z.string().min(1), // plain section name, e.g. "Top of page"
    label: z.string().min(1), // plain language, e.g. "Big headline at the top"
    type: z.enum(['text', 'rich_text', 'image', 'link']),
    default: z.unknown(),
    maxLength: z.number().int().positive().nullable().default(null),
    required: z.boolean().default(false),
    help: z.string().nullable().default(null),
    // Website editor: a text that must be a web address ('url': http(s), 'https_url':
    // https only), checked on save and at publish (cms.checkFormat).
    format: z.enum(['url', 'https_url']).nullable().default(null),
    // true = the default is an honest "needs SRCA content" placeholder (§8.8): seeded
    // with is_placeholder, shown publicly as a neutral sentence, badged in the editor.
    placeholder: z.boolean().default(false),
    // The placeholders the page fills in this text ("page", "pages"), for a text whose
    // page fills no others. With it, Publish warns about any other placeholder a draft
    // holds, which visitors would see as typed (approvals-website.js warningsFor,
    // DECISIONS §155). Left out (null), the page may fill more than its default shows
    // (Home's {how_many}), so nothing is warned about.
    fills: z.array(z.string().regex(/^[a-z_]+$/)).nullable().default(null),
  })
  .strict()
  .superRefine((b, ctx) => {
    const r = DEFAULT_BY_TYPE[b.type].safeParse(b.default);
    if (!r.success) {
      const why = r.error.issues.map((i) => i.message).join('; ');
      ctx.addIssue({ code: 'custom', path: ['default'], message: `default does not fit type "${b.type}" (${why})` });
    }
    if (NEEDS_MAX_LENGTH.has(b.type) && b.maxLength == null) {
      ctx.addIssue({ code: 'custom', path: ['maxLength'], message: `a ${b.type} block needs a maxLength` });
    }
    if (b.format && b.type !== 'text') ctx.addIssue({ code: 'custom', path: ['format'], message: 'only a text block has a format' });
    const max = withLinkLimit(b).maxLength;
    const shown = b.type === 'link' ? visibleText(b.type, b.default) : typeof b.default === 'string' ? b.default : '';
    if (max && shown.length > max) {
      ctx.addIssue({ code: 'custom', path: ['default'], message: `default is longer than maxLength ${max}` });
    }
    if (b.placeholder && EDITOR_NOTE.test(visibleText(b.type, b.default))) {
      ctx.addIssue({ code: 'custom', path: ['default'], message: 'a placeholder default must be a neutral public sentence (no brackets or TODO)' });
    }
    if (b.fills && b.type === 'image') ctx.addIssue({ code: 'custom', path: ['fills'], message: 'a picture has no placeholders to fill' });
    if (b.fills && b.type !== 'image') {
      for (const m of visibleText(b.type, b.default).matchAll(/\{([a-z_]+)\}/g)) {
        if (!b.fills.includes(m[1])) ctx.addIssue({ code: 'custom', path: ['fills'], message: `the default holds {${m[1]}}, which fills does not list` });
      }
    }
  })
  .transform(withLinkLimit);

// One field of a repeatable list (an item's name, photo, website…). Each item's field
// becomes its own block at run time, so a field has the same options as a block,
// except a default (an empty value of its type) and a placeholder flag.
const listFieldSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]*$/),
    label: z.string().min(1),
    type: z.enum(['text', 'rich_text', 'image', 'link']),
    maxLength: z.number().int().positive().nullable().default(null),
    required: z.boolean().default(false),
    help: z.string().nullable().default(null),
    format: z.enum(['url', 'https_url']).nullable().default(null),
  })
  .strict()
  .superRefine((f, ctx) => {
    if (NEEDS_MAX_LENGTH.has(f.type) && f.maxLength == null) {
      ctx.addIssue({ code: 'custom', path: ['maxLength'], message: `a ${f.type} field needs a maxLength` });
    }
    if (f.format && f.type !== 'text') ctx.addIssue({ code: 'custom', path: ['format'], message: 'only a text field has a format' });
  })
  .transform(withLinkLimit);

const listSchema = z
  .object({
    key: z.string().regex(KEY),
    page: z.string().min(1),
    label: z.string().min(1),
    maxItems: z.number().int().positive().nullable().default(null),
    fields: z.array(listFieldSchema).min(1),
    // Sentence shown when the list is empty, e.g. partners (§8.8); itself a block key.
    emptyKey: z.string().regex(KEY).nullable().default(null),
    // Items created (published) the first time the list is synced, for lists whose
    // starting items the spec gives, e.g. Donate → Ways to give (§6.3). Never re-added
    // after that, so an item the owner removed stays removed.
    defaultItems: z.array(z.record(z.string(), z.unknown())).default([]),
  })
  .strict()
  .superRefine((l, ctx) => {
    const fields = new Map(l.fields.map((f) => [f.name, f]));
    if (fields.size !== l.fields.length) ctx.addIssue({ code: 'custom', path: ['fields'], message: 'field names must be unique' });
    if (l.maxItems && l.defaultItems.length > l.maxItems) {
      ctx.addIssue({ code: 'custom', path: ['defaultItems'], message: `more default items than maxItems ${l.maxItems}` });
    }
    l.defaultItems.forEach((item, i) => {
      for (const [name, value] of Object.entries(item)) {
        const f = fields.get(name);
        if (!f) {
          ctx.addIssue({ code: 'custom', path: ['defaultItems', i, name], message: 'not a field of this list' });
          continue;
        }
        if (!DEFAULT_BY_TYPE[f.type].safeParse(value).success) {
          ctx.addIssue({ code: 'custom', path: ['defaultItems', i, name], message: `does not fit type "${f.type}"` });
        }
        const shown = f.type === 'link' ? visibleText(f.type, value) : typeof value === 'string' ? value : '';
        if (f.maxLength && shown.length > f.maxLength) {
          ctx.addIssue({ code: 'custom', path: ['defaultItems', i, name], message: `longer than maxLength ${f.maxLength}` });
        }
      }
      for (const f of l.fields) {
        if (f.required && !(f.name in item)) {
          ctx.addIssue({ code: 'custom', path: ['defaultItems', i, f.name], message: 'required field missing' });
        }
      }
    });
  });

// Load every page module in file-name order. "_page.js" sorts first and declares
// nothing; a module without blocks or lists contributes nothing. Any invalid entry
// throws here, with the file, index and key, which stops the server from starting.
const pagesDir = new URL('./pages/', import.meta.url);
const files = readdirSync(pagesDir)
  .filter((f) => f.endsWith('.js'))
  .sort();

const blocks = [];
const lists = [];
for (const file of files) {
  const mod = await import(new URL(file, pagesDir).href);
  const where = `src/content/pages/${file}`;
  for (const [i, raw] of (mod.blocks ?? []).entries()) {
    const r = blockSchema.safeParse(raw);
    if (!r.success) throw new Error(`${where} blocks[${i}] (${raw?.key}): ${r.error.issues.map((x) => `${x.path.join('.')} ${x.message}`).join('; ')}`);
    blocks.push(Object.freeze({ ...r.data, module: file }));
  }
  for (const [i, raw] of (mod.lists ?? []).entries()) {
    const r = listSchema.safeParse(raw);
    if (!r.success) throw new Error(`${where} lists[${i}] (${raw?.key}): ${r.error.issues.map((x) => `${x.path.join('.')} ${x.message}`).join('; ')}`);
    lists.push(Object.freeze({ ...r.data, module: file }));
  }
}

// Keys are unique across blocks and lists, in every module.
const seen = new Map();
for (const item of [...blocks, ...lists]) {
  if (seen.has(item.key)) {
    throw new Error(`CMS key "${item.key}" is declared twice (${seen.get(item.key)} and ${item.module})`);
  }
  seen.set(item.key, item.module);
}

// An item field's key is "<list key>.<item id>.<field>", so a block declared under a
// list's key could one day be mistaken for (or shadow) an item's field.
for (const l of lists) {
  const clash = blocks.find((b) => b.key.startsWith(`${l.key}.`));
  if (clash) throw new Error(`CMS key "${clash.key}" (${clash.module}) sits under list "${l.key}" (${l.module}); rename one`);
  if (l.emptyKey && !blocks.some((b) => b.key === l.emptyKey)) {
    throw new Error(`CMS list "${l.key}" (${l.module}) names emptyKey "${l.emptyKey}", which is not declared`);
  }
}

/** Every editable block, in module then declaration order. */
export const REGISTRY = Object.freeze(blocks);
/** Every repeatable list declaration. */
export const LISTS = Object.freeze(lists);
/** key → block declaration */
export const REGISTRY_BY_KEY = new Map(REGISTRY.map((b) => [b.key, b]));
/** key → list declaration */
export const LISTS_BY_KEY = new Map(LISTS.map((l) => [l.key, l]));

// The declaration rules themselves, so tests can prove a bad entry is refused without
// adding one to a page module.
export { blockSchema, listSchema };

export default REGISTRY;
