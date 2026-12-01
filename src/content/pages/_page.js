// Shared builders for the page modules in this folder. Declares no keys itself (the
// registry loads every file here, and finds no `blocks` in this one).
//
// Every public page gets the same four blocks under the same names, so templates and
// the visual editor can rely on them without looking each page up:
//   <prefix>.meta.title        browser tab and search results (the layout adds the site name)
//   <prefix>.meta.description  search results and link previews
//   <prefix>.hero.title        the page's main heading (h1)
//   <prefix>.hero.intro        the sentence or two under it

/**
 * @param {{ prefix: string, page: string, title: string, description: string,
 *   heading?: string, intro?: string }} p
 * @returns {object[]} registry block declarations
 */
export function pageBasics({ prefix, page, title, description, heading, intro }) {
  const blocks = [
    {
      key: `${prefix}.meta.title`,
      page,
      section: 'Search results and browser tab',
      label: 'Page title in the browser tab',
      type: 'text',
      default: title,
      maxLength: 60,
      required: true,
      help: 'Short, so it fits in a browser tab. The site name is added after it.',
    },
    {
      key: `${prefix}.meta.description`,
      page,
      section: 'Search results and browser tab',
      label: 'Short description shown in search results',
      type: 'text',
      default: description,
      maxLength: 160,
      required: true,
      help: 'One or two sentences. Search engines and shared links show it under the title.',
    },
  ];
  if (heading !== undefined) {
    blocks.push({
      key: `${prefix}.hero.title`,
      page,
      section: 'Top of page',
      label: 'Main heading',
      type: 'text',
      default: heading,
      maxLength: 90,
      required: true,
    });
  }
  if (intro !== undefined) {
    blocks.push({
      key: `${prefix}.hero.intro`,
      page,
      section: 'Top of page',
      label: 'Introduction under the main heading',
      type: 'text',
      default: intro,
      maxLength: 400,
      required: false,
    });
  }
  return blocks;
}

/** A "needs SRCA content" formatted-text block (§8.8) with a neutral public sentence. */
export function placeholderRich({ key, page, section, label, sentence, help }) {
  return { key, page, section, label, type: 'rich_text', default: `<p>${sentence}</p>`, maxLength: 6000, placeholder: true, help };
}

/** A section heading. */
export function heading({ key, page, section, text, label = 'Section heading' }) {
  return { key, page, section, label, type: 'text', default: text, maxLength: 90, required: true };
}

/**
 * Seed copy that the spec gives word for word (§6.3), shared by the pages that use it.
 * Facts only from §1.1; nothing here may be embellished (§2.1).
 */
export const SEED = Object.freeze({
  mission:
    'Solomon Rise & Care Association (SRCA) is a nonprofit charitable association in the Solomon Islands, established in 2025. We work in three areas: education; basic human needs such as clean water and shelter; and job creation.',
  jobCreation:
    'We start small businesses and hire people from the community, so they learn to hold a job before running a business of their own.',
});
