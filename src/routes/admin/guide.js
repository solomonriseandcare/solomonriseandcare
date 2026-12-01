// /admin/guide: docs/ADMIN_GUIDE.md shown inside the admin (§9.1), so the owner reads
// the same guide the team maintains in the repository and the "?" tips can link to
// its headings.
//
// The renderer is deliberately tiny (headings, paragraphs, flat lists, bold, links):
// the guide is plain-language prose, and a full Markdown library would be a new
// dependency plus an HTML-passthrough feature we would have to switch off. Everything
// is escaped first and only the few tags below are produced afterwards, so nothing in
// the file can inject markup.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import config, { ROOT_DIR } from '../../config.js';
import { requireCan } from '../../middleware/auth.js';

const GUIDE_FILE = path.join(ROOT_DIR, 'docs', 'ADMIN_GUIDE.md');

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Heading id used by the "?" tips: "Approving a field entry" → "approving-a-field-entry". */
export function slugify(text) {
  return (
    String(text)
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'section'
  );
}

// Same-site paths, in-page anchors, web and mail links only: javascript:, data: and
// protocol-relative (//host) addresses are shown as plain text instead.
const SAFE_HREF = /^(https?:\/\/|mailto:|\/(?!\/)|#)/i;

/** Inline markup on already-escaped text: [label](href) and **bold**. */
function inline(escaped) {
  return escaped
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, href) => {
      // href was escaped with the rest of the line, so it is already safe inside quotes;
      // the scheme check reads the unescaped form so "&amp;" cannot hide a scheme.
      const raw = href.replace(/&amp;/g, '&');
      if (!SAFE_HREF.test(raw)) return label;
      const rel = /^https?:\/\//i.test(raw) ? ' rel="noopener"' : '';
      return `<a href="${href}"${rel}>${label}</a>`;
    })
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}

/**
 * Render the guide's Markdown subset to HTML. Unsupported syntax is shown as text.
 * @param {string} markdown
 * @returns {{ html: string, headings: Array<{level: number, id: string, text: string}> }}
 */
export function renderMarkdown(markdown) {
  const out = [];
  const headings = [];
  const usedIds = new Map();
  let para = [];
  let list = null; // { tag: 'ul'|'ol', items: string[][] }

  const flushPara = () => {
    if (para.length) out.push(`<p>${inline(escapeHtml(para.join(' ')))}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) {
      const items = list.items.map((lines) => `<li>${inline(escapeHtml(lines.join(' ')))}</li>`).join('');
      out.push(`<${list.tag}>${items}</${list.tag}>`);
    }
    list = null;
  };

  for (const rawLine of String(markdown).replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trimEnd();
    let m;
    if (!line.trim()) {
      flushPara();
      flushList();
    } else if ((m = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line))) {
      flushPara();
      flushList();
      const level = m[1].length;
      const text = m[2];
      let id = slugify(text);
      // Repeated headings still need distinct anchors.
      const n = usedIds.get(id) ?? 0;
      usedIds.set(id, n + 1);
      if (n) id = `${id}-${n + 1}`;
      headings.push({ level, id, text });
      out.push(`<h${level} id="${id}">${inline(escapeHtml(text))}</h${level}>`);
    } else if ((m = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line))) {
      flushPara();
      const tag = m[1] ? 'ul' : 'ol';
      if (list && list.tag !== tag) flushList();
      list ??= { tag, items: [] };
      list.items.push([m[3]]);
    } else if (list) {
      // A wrapped line continues the current list item.
      list.items[list.items.length - 1].push(line.trim());
    } else {
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return { html: out.join('\n'), headings };
}

let cached = null;

/** Read and render the guide. Cached in production, where the file cannot change. */
async function loadGuide() {
  if (cached && config.isProd) return cached;
  const md = await readFile(GUIDE_FILE, 'utf8');
  cached = renderMarkdown(md);
  return cached;
}

const router = Router();

router.get('/guide', requireCan('admin.home'), async (req, res) => {
  const guide = await loadGuide();
  // The file's own "# Title" becomes the page heading, placed above the list of
  // topics so the heading order stays h1 → h2 (WCAG, §16).
  const first = guide.headings[0];
  const hasTitle = first?.level === 1;
  return res.renderPage(
    'admin/guide',
    {
      title: 'Admin guide',
      guideTitle: hasTitle ? first.text : 'Admin guide',
      guideHtml: hasTitle ? guide.html.replace(/^<h1 [^>]*>.*?<\/h1>\n?/, '') : guide.html,
      contents: guide.headings.filter((h) => h.level === 2),
      tip: 'Step-by-step help for common tasks. Use the list of topics to jump to one.',
    },
    { layout: 'admin' },
  );
});

export default router;
