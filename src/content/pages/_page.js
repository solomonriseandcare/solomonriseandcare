// Shared builders for the page modules in this folder. Declares no keys itself (the
// registry loads every file here, and finds no `blocks` in this one).
//
// Every public page gets the same four blocks under the same names, so templates and
// the visual editor can rely on them without looking each page up:
//   <prefix>.meta.title        browser tab and search results (the layout adds the site name)
//   <prefix>.meta.description  search results and link previews
//   <prefix>.hero.title        the page's main heading (h1)
//   <prefix>.hero.intro        the sentence or two under it: empty by default, so the
//                              banner shows the heading alone until staff add one
//   <prefix>.hero.image        the photo behind the heading (pages given an `image`)
//
// Also home of the hero photo sizes and their WebP copies (HERO_WIDTHS,
// heroVariantPath), shared by services/cms.js (cms.img's <picture>) and
// scripts/make-hero-variants.mjs, and of the §6.3 seed sentences (SEED).

/**
 * @param {{ prefix: string, page: string, title: string, description: string,
 *   heading?: string, image?: {src: string, width: number, height: number} }} p
 *   image: the banner photo's file under /img/heroes (a starting point: staff can
 *   choose another from the media library in the editor)
 * @returns {object[]} registry block declarations
 */
export function pageBasics({ prefix, page, title, description, heading, image }) {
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
  if (heading !== undefined) {
    blocks.push({
      key: `${prefix}.hero.intro`,
      page,
      section: 'Top of page',
      label: 'Introduction under the main heading',
      type: 'text',
      default: '',
      maxLength: 400,
      required: false,
      help: 'Optional. Leave it empty to show the heading on its own.',
    });
  }
  if (image) {
    blocks.push({
      key: `${prefix}.hero.image`,
      page,
      section: 'Top of page',
      label: 'Photo behind the main heading',
      type: 'image',
      // Darkened behind the heading, so it is decoration: the heading says what the page is.
      default: { src: image.src, alt: '', width: image.width, height: image.height, decorative: true },
      help: 'A wide photo works best; it is darkened so the heading stays readable. Use a photo the people in it agreed to share.',
    });
  }
  return blocks;
}

// Banner photos under public/img/heroes, cropped from SRCA's own photos (the people in
// them agreed to their use). Width and height let cms.img reserve the space (§8.2).
const HERO_SIZES = {
  about: [1400, 787],
  accessibility: [1400, 787],
  accountability: [1400, 787],
  'basic-needs': [1400, 787],
  businesses: [1400, 787],
  contact: [1400, 787],
  donate: [1400, 787],
  education: [1400, 787],
  'get-involved': [1400, 788],
  impact: [1600, 1200],
  'job-creation': [1400, 787],
  privacy: [1400, 787],
  universities: [1400, 787],
};

/**
 * Widths of the WebP copies made of every starting banner photo by
 * scripts/make-hero-variants.mjs (§16 "Images and caching"). cms.img offers the copies
 * that exist through <picture>/srcset, so the browser fetches the smallest one as wide
 * as the screen; the JPEG stays as the fallback.
 */
export const HERO_WIDTHS = Object.freeze([640, 960, 1400]);

/** '/img/heroes/about.jpg', 960 → '/img/heroes/about-960.webp' (shared with the script). */
export function heroVariantPath(src, width) {
  return src.replace(/\.jpg$/, `-${width}.webp`);
}

/** The banner photo `name` (a file in public/img/heroes) for pageBasics' `image`. */
export function heroImage(name) {
  const size = HERO_SIZES[name];
  if (!size) throw new Error(`No banner photo called "${name}" in public/img/heroes`);
  return { src: `/img/heroes/${name}.jpg`, width: size[0], height: size[1] };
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
