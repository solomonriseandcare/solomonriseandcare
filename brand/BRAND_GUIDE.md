# Solomon Rise & Care Association: brand guide

**Version 1 (December 2026). An AI first draft for the team to refine.** It merges the
student team's logo and brand guide (November 2026) with the build specification's brand
rules (§6.4, §6.5). SRCA staff and community partners review the identity before public
launch (see [Cultural review](#9-cultural-review)).

---

## 1. Which rules apply where

The team's guide and the build specification agree on most things. Where they differ:

| Topic | Logo artwork | Website (the spec wins) | Print and documents |
|---|---|---|---|
| Colours | The logo's own three colours: Sunrise Gold, Forest Green, Deep Ocean ([§3.1](#31-logo-colours)) | The site palette in [§3.2](#32-website-palette) (deep, lagoon, coral, sand, paper…) | The logo colours; the black logo for one-colour jobs |
| Fonts | The wordmark is drawn as shapes (outlined from Figtree), never typed | Figtree for text, Instrument Serif for display headings, both self-hosted | The team's guide suggests Noto Sans; Figtree also works. The team decides |
| Header logo | The team's guide puts the full logo in the header | The site shows the white icon on its dark top bar, with the name beside it as live text (`src/content/pages/global.js`). At the bar's 32 px height the full logo would be about 107 px wide, far under its minimum ([§2.5](#25-minimum-sizes)) | |

In short: **the logo files keep the logo's colours; the website keeps the spec's palette
and fonts; on dark backgrounds the website uses the white logo.**

---

## 2. The logo

### 2.1 Concept (from the team)

A sunrise over three rising pillars on a shared baseline. The three pillars stand for
SRCA's three pillars: **education, basic human needs and job creation**. The shared
baseline stands for work grounded in community. The shapes are deliberately abstract:
they don't reproduce a clan, provincial, traditional or sacred motif, and the colours
don't copy the national flag's diagonal band or stars.

### 2.2 What changed from the team's files, and why

Only what §6.5 requires. Shapes, positions, sizes, colours and letter spacing are the
team's.

1. **Thicker sun rays.** The rays were 4 units wide; they are now 7, the same weight as
   the baseline. At 4, a ray was about 1 px wide when the icon is shown 32 px wide,
   under §6.5's 1.5 px floor; at 7 it is 1.9 px. We thickened the rays rather than
   dropping them from a small favicon variant, so there is one mark at every size. At
   16 px the rays and the sun read as one gold sunrise shape.
2. **The wordmark is drawn as shapes, not typed text.** The team's file asked for Noto
   Sans as live text, which looks different on every computer that lacks the font (and an
   image on a web page can't load fonts at all). Noto Sans wasn't available to the build
   without adding a package, so the letters were outlined from **Figtree** (Bold for the
   name, SemiBold for "ASSOCIATION"), the website's own font, at the team's sizes,
   positions and letter spacing. To use Noto Sans instead, the team can re-outline the
   name in Figma or Illustrator and save over the SVGs in `brand/`.
3. **Tidier canvases.** The full logo's canvas is 568 units wide instead of 900, so it
   ends a margin after the word "Care" (the extra width pushed the menu aside in the top
   bar). The icon's canvas is square (120 × 120) and centred on the mark, so square
   favicons and app icons come out balanced.

For the team to consider in Figma: the team's file puts extra space before the gold "&"
but not after it, so the gaps around it differ slightly.

### 2.3 Versions and backgrounds

| File | Use it on |
|---|---|
| `logo-full.svg` (colour) | White, `--paper` and `--sand` backgrounds |
| `logo-full-white.svg` | Dark backgrounds (`--deep` and similar): large dark areas such as page tops and the footer, and calm, dark areas of photos |
| `logo-full-black.svg` | One-colour printing, photocopies, stamps, engraving |
| `logo-icon.svg`, `-white`, `-black` | The same backgrounds, wherever the full logo would be under its minimum size ([§2.5](#25-minimum-sizes)): the site's top bar, app icons, social avatars, small badges and stamps |

Never put the colour logo on `--deep`: its Deep Ocean wordmark is only 1.44:1 there and
disappears.

### 2.4 Clear space

Keep a gap around the logo at least as wide as **the sun's diameter**: about one fifth of
the logo's height (31 of 170 units on the full logo, 26 of 120 on the icon). Keep text,
borders, edges of cards and busy imagery out of it.

### 2.5 Minimum sizes

| Lockup | Screen | Print |
|---|---|---|
| Full logo | 320 px wide | 56 mm wide |
| Icon | 24 px | 8 mm |

Each minimum is the smallest size at which **no part of the logo, letters included, is
thinner than 1 px on screen** (a thinner line is drawn as a faint, partly filled pixel)
**or 0.5 pt (0.18 mm) in print** (twice the 0.25 pt line that print shops usually give as
their limit, so the logo survives cheap printers and photocopies). Below them, use the
icon.

The thinnest parts, measured on the outlines:

| Part | Width (logo units) | At the minimum size |
|---|---|---|
| "ASSOCIATION" (Figtree SemiBold): the curves of the S, the bars of the A and T, the tops of O and C | 1.8 to 1.9 of the full logo's 568 (upright stems 2.1) | 1.02 px at 320 px; 0.18 mm at 56 mm |
| The name (Figtree Bold): the bar of each "e" | 4.2 | 2.4 px; 0.42 mm |
| The mark in the full logo: sun rays and baseline | 8.3 | 4.7 px; 0.81 mm |
| The icon: sun rays and baseline | 7 of 120 | 1.4 px at 24 px, 1.9 px at 32 px; 0.47 mm at 8 mm |

**§6.5's rule** (no stroke under 1.5 px at 32 px) is about the mark, and the icon is the
lockup shown at that size: there its rays and baseline are 1.9 px. Lettering can't meet
the rule at that size. In a full logo 32 px tall the "ASSOCIATION" strokes would be
0.34 px and even the name's 0.79 px, which is why the full logo has the larger minimum
and the icon stands in below it. (The first draft of this guide gave 180 px and 38 mm,
measured on the mark alone; at those sizes the "ASSOCIATION" strokes are 0.58 px and
0.12 mm.)

`tests/api/brand-files.test.js` measures every shape in every logo file, the outlined
letters included, and fails if anything is under these floors at the minimum sizes, or
under 1.5 px on the icon at 32 px. To allow a smaller full logo, the team can thicken
"ASSOCIATION" in Figma (Bold instead of SemiBold, or a larger size), save over the SVGs,
bump the version ([§8](#8-files)), and lower the minimums here and in the test's
`MIN_SIZE` to what it then accepts.

§6.5 asks for PNGs of every file at 16, 32, 48, 180 and 192 px too. The full-logo PNGs at
those widths exist for completeness but are under the minimum, so don't use them: take
the 512 or 1024 px file and show it no narrower than 320 px. Favicons and app icons are
built for 16–32 px and tested at their real size.

### 2.6 Do and don't

**Do**
- Use the files as supplied; scale them only proportionally.
- Choose the version by background (§2.3) and keep the clear space (§2.4).
- Test the logo at its real output size.

**Don't**
- Stretch, rotate, crop, outline, add shadows or glows, or put it in a new shape.
- Change individual colours, or tint it with gradients or effects.
- Retype the name in a font to "recreate" the logo, or rearrange the mark and name.
- Put it over busy photos, or on backgrounds with weak contrast.
- Add flags, traditional or sacred patterns, or borrowed cultural motifs.

---

## 3. Colour

Contrast ratios below are WCAG 2.2 relative-luminance ratios, recomputed for this guide.
AA needs 4.5:1 for normal text, 3:1 for large text (24 px, or 18.5 px bold) and for
icons and graphics that carry meaning. Text inside a logo has no contrast requirement,
but the backgrounds in §2.3 keep the logo clearly visible anyway.

### 3.1 Logo colours

Use these for the logo and print materials. They are **not** the website palette.

| Name | Hex | Used for | On white | On `--paper` | On `--sand` | On `--deep` |
|---|---|---|---|---|---|---|
| Sunrise Gold | `#F2C14E` | Sun, "&" | 1.68:1 | 1.63:1 | 1.35:1 | 10.27:1 |
| Forest Green | `#287A57` | Outer pillars, "ASSOCIATION" | 5.23:1 | 5.09:1 | 4.22:1 | 3.29:1 |
| Deep Ocean | `#123A52` | Middle pillar, baseline, wordmark | 11.98:1 | 11.64:1 | 9.66:1 | 1.44:1 |

Sunrise Gold is for shapes and highlights only, never for text on light backgrounds.
(The team's guide gave Deep Ocean on white as 8.94:1; the measured ratio is 11.98:1, so
the conclusion, "passes AA", stands.) The team's guide also lists Mist `#EAF2F3` and Ink
`#153746` for documents; the website doesn't use them.

### 3.2 Website palette

The site uses exactly these CSS variables (§6.4), whatever colours the logo has.

```
--deep #041e26   --lagoon #5fd3c6   --coral #ff6b57   --sand #efe6d3   --paper #fbfcfa
--ink #0b2f38    --muted #557079    --text #e8f2f0    --text2 #a7c3c1  --line #d3e0dd
--r 18px         --accent: var(--coral)
```

Light content sections use `--paper` with `--ink` text; the map and page tops use
`--deep`.

| Foreground on background | Ratio | Use |
|---|---|---|
| `--ink` on `--paper` | 13.81:1 | Body text |
| `--ink` on `--sand` | 11.45:1 | Text on sand sections |
| `--muted` on `--paper` | 5.13:1 | Secondary text (AA) |
| `--muted` on `--sand` | 4.25:1 | **Large text only**: use `--ink` for small text on sand |
| `--text` on `--deep` | 15.09:1 | Text on dark areas |
| `--text2` on `--deep` | 9.20:1 | Secondary text on dark areas |
| `--lagoon` on `--deep` | 9.53:1 | Links, focus ring on dark areas |
| `--coral` on `--deep` | 6.15:1 | Accents on dark areas |
| `--coral` on `--paper` | 2.72:1 | **Fills, icons, lines and large display text only**, never small text (§6.4) |
| `#2b0d07` on `--coral` | 6.44:1 | Primary button text |
| Pill `#a8392a` on `#ffe8e2` | 5.45:1 | Pills |
| Error `#b3261e` on `--paper` | 6.35:1 | Error messages |
| `--ink` on note `#eef6f4` | 12.94:1 | Notes and hover backgrounds |
| White on `--deep` | 17.23:1 | The white icon on the top bar; the white logo on other dark areas |

Focus ring: 2 px solid `--lagoon` with a 3 px offset on dark backgrounds; a 2 px `--ink`
ring on light ones.

**Accent colour (Website → Brand).** The admin accepts a new accent only if it reaches
3:1 against both `--paper` and `--deep`, and switches button text between `#2b0d07` and
white to keep 4.5:1. Of the logo colours, only Forest Green passes (5.09:1 on paper,
3.29:1 on deep), if the team wants the site to echo the logo.

---

## 4. Typography

| Where | Font | Licence | Notes |
|---|---|---|---|
| Website text and interface headings | **Figtree** 400–700 | SIL Open Font License 1.1 | Body 16 px / 1.55; UI headings 700 |
| Website display headings | **Instrument Serif** 400, regular and italic | SIL Open Font License 1.1 | Inner-page titles `clamp(44px, 7vw, 96px)` |
| Logo wordmark | Figtree Bold and SemiBold, **outlined into shapes** | as above | Never retyped |
| Documents (team guide) | Noto Sans | SIL Open Font License 1.1 | The team decides between Noto Sans and Figtree |

Both website fonts are free and **self-hosted** from `public/fonts/` (latin subset, with
their licence files); no page loads fonts from Google or any other outside server.

For Pijin or local-language materials, have fluent local speakers review the wording, and
don't assume one translation fits every community (team guide).

---

## 5. One-colour print

- Use `logo-full-black.pdf` or `logo-icon-black.pdf`: vector, so they scale to any size
  above the minimum, in one solid colour with no gradients or tints. Every shape is a
  solid fill or a stroke. The thinnest are the letters of "ASSOCIATION" (1.8 units of
  568, [§2.5](#25-minimum-sizes)), and they set the full logo's print minimum.
- For a single spot colour (for example only green ink), print the black file in that
  ink.
- For white ink, or a logo knocked out of a dark printed area, use the white files. The
  white PDFs and PNGs have a transparent background, so they look blank on a white screen.
- Keep at least the minimum print size (56 mm wide for the full logo, 8 mm for the icon).
  There the thinnest letter strokes are 0.18 mm (0.5 pt) and the sun rays 0.81 mm (full
  logo) or 0.47 mm (icon). For anything smaller, such as a pen or a small stamp, use the icon.
- Cheap printers and photocopies: prefer black on white paper; avoid printing the logo
  over photos.

---

## 6. Photos and illustrations

**Consent comes first.** These rules are built into the admin and the field app (§2.5,
§9.9); the guide repeats them so everyone knows why.

- Every photo and story records **who gave consent and when**. A photo of identifiable
  people goes public only when every person shown has a consent that allows it.
- **No identifiable children without a parent's or guardian's consent.** Never use a
  child's image to apply emotional pressure.
- People can say no, and can **withdraw consent later**; the item then disappears from
  every public place at once.
- Collect only what is needed; don't show anything that pinpoints a family's home.

**Style**
- Natural light, honest colour, real context: learning, clean water, safe shelter,
  training, local businesses at work.
- **People as active participants**, with dignity, never as props. No pity imagery, no
  staged hardship, no intrusive close-ups.
- No stock photos, and no "tribal" patterns, shells, flags or sacred symbols used as
  decoration.
- Don't place the logo over busy parts of a photo.
- Keep files small for slow connections: the admin resizes uploads to 1600 px and makes
  thumbnails, and nothing on the site needs video to be understood.

**Illustrations.** When there's no consented photo, the site uses its six flat
illustrations (§7.9): original scenes with no faces and no cultural motifs. They share
the site palette, not the logo colours.

---

## 7. Writing

- **Voice (team guide):** respectful, clear, hopeful, practical and accountable. Describe
  people as partners with agency; be specific about what SRCA does.
- **Never invent facts.** No made-up history, leadership, partners, funding, figures or
  locations. Unknown details stay as "needs SRCA content" placeholders until SRCA
  supplies them.
- **Results come from data.** Every number on the site is calculated from approved field
  entries and shows "As of {date}". Separate goals from achieved results.
- **Giving.** The site takes no payments: "Donate" leads to the inquiry form and the team
  replies with giving options. Never promise or imply that a gift is tax-deductible;
  people may ask about it in their message.
- **Example data is always labelled "Example".**
- **Tagline:** SRCA's own tagline is "Rising Together, Caring Forever" (supplied by SRCA,
  December 2026). It replaces the team's earlier suggestion, "Learn. Live well. Rise
  together." Like all site text, it is editable in the admin.
- Suggested button wording from the team's guide: "Support the work", "Explore a
  partnership".

---

## 8. Files

| Where | What |
|---|---|
| `brand/logo-full.svg`, `logo-full-black.svg`, `logo-full-white.svg` | Full logo sources (editable SVG) |
| `brand/logo-icon.svg`, `logo-icon-black.svg`, `logo-icon-white.svg` | Icon sources (editable SVG) |
| `brand/BRAND_GUIDE.md`, `brand/LICENSE.md` | This guide; ownership |
| `public/brand/v1/<file>.svg` | The same six SVGs, served at `/brand/v1/…` |
| `public/brand/v1/<file>-<width>.png` | PNG at 16, 32, 48, 180, 192, 512 and 1024 px wide (transparent) |
| `public/brand/v1/<file>.pdf` | One-page vector PDF of each |
| `public/brand/v1/favicon.svg`, `favicon-32.png` | Browser tab icon (the colour icon on a white rounded tile, so it shows on light and dark tabs) |
| `public/brand/v1/apple-touch-icon.png` | 180 px, opaque, for iPhone and iPad home screens |
| `public/brand/v1/icon-192.png`, `icon-512.png`, `icon-512-maskable.png` | App icons; the maskable one keeps the mark inside Android's safe circle |
| `public/field/icons/` | The field app's copies of the app icons, plus `icon.svg` for its top bar |
| Media library | The six SVGs, seeded as website images, so Website → Brand can pick one |

**Making new files.** `npm run brand:export` renders everything above from `brand/*.svg`
(with Playwright) and refreshes the logos section of `db/seed.sql`. After editing the
SVGs in Figma or Illustrator, save them over `brand/*.svg` (keep the `viewBox`, `<title>`
and `<desc>`, and outline any text), then run it.
`node scripts/brand-export.mjs --outline` rebuilds the SVGs themselves from the team's
artwork in code, and overwrites hand edits.

**When the artwork changes, bump the version.** Browsers keep files under `/brand/` for a
year, so a changed logo needs new addresses: set `BRAND_VERSION` to `v2` in
`scripts/brand-export.mjs`, run the export, and point the logo default in
`src/content/pages/global.js` and the favicon links at `/brand/v2/`. Keep `v1` in place
for pages and emails that still link to it. The script refuses to overwrite a published
version with different artwork.

---

## 9. Cultural review

The Solomon Islands are culturally and linguistically diverse. Before public launch,
SRCA staff and community partners should review the logo, colours, illustrations and
wording, and the team should change anything they find inappropriate. This guide is a
first draft for that review, not a final identity.
