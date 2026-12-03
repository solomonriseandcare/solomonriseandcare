// Markup for the scroll-map tour (§7.7, §7.9): the focus-area icons, the six
// illustrations and the card body, ported from the Appendix C prototype.
//
// Kept apart from the maths (core.js) because three surfaces drew the same card: the
// tour, the Featured list under it, and the admin pin editor's live preview, which
// §9.5 requires to be "the real card component". Since the redesign only the tour
// draws it in the browser (the list and the editor are gone; the server-side twins of
// the icons are src/views/partials/public/tour-icon.ejs). Everything here builds HTML
// strings and touches no DOM, so Node tests (tests/api/image-framing.test.js) import it.
//
// Security: the strings this file returns go into innerHTML in tour.js, so every value
// from data is escaped with esc() (& < > " '), URLs are only ever built from values
// that clean() (core.js) has already matched against strict patterns, and nothing here
// writes a style attribute or an event handler (the CSP forbids both).
//
// The icon set, palm(), scene() and ART are the prototype's lines unchanged (§7.9:
// original flat scenes, no faces, no cultural motifs). The scenes reference the shared
// gradients and the #palm symbol, so every page that shows one holds them once in a
// hidden <svg class="svg-defs"> (src/views/partials/public/tour-svg-defs.ejs).
//
// Every value that comes from data passes through esc() before it reaches markup
// (§7.7: "Set text with textContent, or escape & < > \" '").

// HTML-escape text for element content and quoted attribute values.
export const esc = s => String(s).replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c]);

/**
 * Fill a CMS text's {tokens} (§8.2). The words are the owner's, read from the page's
 * #tour-strings data, so the tour never hard-codes a visible sentence (§7.12 rule 7).
 * An unknown token stays visible, as the server's fillTokens leaves it: a template
 * bug should show, not vanish. Returns plain text: escape it before it goes in markup.
 * @param {string} text
 * @param {Record<string, string|number>} [vars]
 */
export const fill = (text, vars = {}) => String(text ?? "").replace(/\{([a-z_]+)\}/g, (m, k) => (Object.hasOwn(vars, k) ? String(vars[k]) : m));

/* ---------- Icons (prototype) ---------- */
// I wraps path data in a 24 px stroke icon, aria-hidden because the text beside it
// says the same thing. PILLARS keys are the focus areas' keys (focus_areas.key).
export const I = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const PILLARS = {
 edu:{name:"Education", icon:I('<path d="M4 5.5c2.6-1 5.2-.8 8 1v12c-2.8-1.8-5.4-2-8-1zM20 5.5c-2.6-1-5.2-.8-8 1v12c2.8-1.8 5.4-2 8-1z"/>')},
 water:{name:"Basic needs: clean water", icon:I('<path d="M12 3.5C8.5 8 6 11.1 6 14a6 6 0 0 0 12 0c0-2.9-2.5-6-6-10.5z"/>')},
 shelter:{name:"Basic needs: shelter", icon:I('<path d="M4 11l8-6.5 8 6.5M6.5 9.5V19h11V9.5M10 19v-5h4v5"/>')},
 jobs:{name:"Job creation", icon:I('<path d="M4 9l1.5-4.5h13L20 9c0 1.4-1.2 2.5-2.6 2.5S14.7 10.4 14.7 9c0 1.4-1.2 2.5-2.7 2.5S9.3 10.4 9.3 9c0 1.4-1.2 2.5-2.7 2.5S4 10.4 4 9zM5.5 11.5V19h13v-7.5M10 19v-4h4v4"/>')}
};
export const PINI = I('<path d="M12 21s6-5.6 6-11a6 6 0 0 0-12 0c0 5.4 6 11 6 11z"/><circle cx="12" cy="10" r="2.2"/>');
export const ARROW = d => I(d ? '<path d="M5 12h14M13 6l6 6-6 6"/>' : '<path d="M19 12H5M11 6l-6 6 6 6"/>');
export const UPDOWN = d => I(d ? '<path d="M12 5v14M6 13l6 6 6-6"/>' : '<path d="M12 19V5M6 11l6-6 6 6"/>');

/* ---------- Illustrations (placeholders until consented photos are approved) ---------- */
// palm places the shared #palm symbol (x, y, scale, flip, rotation). scene wraps a
// drawing as a role="img" SVG with a spoken description; the keys of ART are the six
// map_pin_versions.art_key values the database allows.
export const palm = (x, y, s = 1, f = 1, r = 0) => `<use href="#palm" transform="translate(${x} ${y}) rotate(${r}) scale(${s * f} ${s})"/>`;
export const scene = (label, body) => `<svg viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Illustration: ${label}">${body}</svg>`;
export const ART = {
 bakery: {name:"Bakery", svg:() => scene("bakery with loaves on a shelf and a glowing oven", `<rect width="400" height="240" fill="url(#gWall)"/>
  <rect x="28" y="36" width="116" height="84" rx="6" fill="url(#gDay)"/><rect x="28" y="92" width="116" height="28" fill="url(#gSea)"/>
  <rect x="28" y="36" width="116" height="84" rx="6" fill="none" stroke="#8a5a3c" stroke-width="6"/><path d="M86 36v84" stroke="#8a5a3c" stroke-width="4"/>
  <rect x="168" y="66" width="208" height="8" rx="2" fill="#8a5a3c"/>
  ${[196, 240, 284, 328].map(x => `<ellipse cx="${x}" cy="56" rx="19" ry="11" fill="#d98b3f"/><path d="M${x - 9} 52l6 6M${x - 1} 50l6 6M${x + 7} 52l5 5" stroke="#f6c98a" stroke-width="2" stroke-linecap="round"/>`).join("")}
  <rect x="250" y="94" width="122" height="80" rx="10" fill="#433530"/><rect x="264" y="108" width="94" height="42" rx="6" fill="url(#gGlow)"/><rect x="276" y="158" width="70" height="5" rx="2.5" fill="#9b8a80"/>
  <rect y="168" width="400" height="10" fill="#a8724a"/><rect y="176" width="400" height="64" fill="#8a5a3c"/>
  <ellipse cx="110" cy="170" rx="50" ry="11" fill="#f2e2c8"/><ellipse cx="110" cy="166" rx="44" ry="8" fill="#fff6e8"/>
  <rect x="156" y="152" width="78" height="11" rx="5.5" fill="#c99a6a" transform="rotate(-8 195 157)"/>`)},
 tank: {name:"Rainwater tank", svg:() => scene("school building with a gutter feeding a rainwater tank", `<rect width="400" height="240" fill="url(#gDay)"/><circle cx="332" cy="50" r="22" fill="#fff6d8"/>
  <path d="M0 150C60 112 120 120 170 132C230 100 300 104 400 140V240H0Z" fill="#3f8f68"/><path d="M0 178C90 162 200 170 400 162V240H0Z" fill="#5fae72"/>
  ${palm(30, 176, .8, -1)}
  <rect x="62" y="110" width="150" height="70" fill="#f3e6cb"/><rect x="62" y="110" width="150" height="9" fill="#e1cfac"/>
  <path d="M50 112H224L204 82H70Z" fill="#a9c0c4"/><path d="M84 84v26M100 84v26M116 84v26M132 84v26M148 84v26M164 84v26M180 84v26M196 84v26" stroke="#8ba5aa" stroke-width="2"/>
  <rect x="78" y="130" width="34" height="24" rx="2" fill="#2f6f7c"/><rect x="162" y="130" width="34" height="24" rx="2" fill="#2f6f7c"/><rect x="124" y="134" width="26" height="46" fill="#8a5a3c"/>
  <path d="M50 113H238V128" fill="none" stroke="#5c7d84" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>
  <ellipse cx="286" cy="188" rx="52" ry="7" fill="#000" opacity=".12"/>
  <rect x="244" y="104" width="84" height="80" fill="#2c6f86"/><ellipse cx="286" cy="184" rx="42" ry="9" fill="#235a6d"/><rect x="244" y="104" width="20" height="80" fill="#fff" opacity=".12"/>
  <path d="M244 126q42 8 84 0M244 146q42 8 84 0M244 166q42 8 84 0" fill="none" stroke="#3f88a2" stroke-width="3"/><ellipse cx="286" cy="104" rx="42" ry="9" fill="#4a93ad"/>
  <path d="M318 174h14v6" stroke="#9fb3b8" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M332 186c-3 5-4 7-4 9a4 4 0 0 0 8 0c0-2-1-4-4-9z" fill="#5fc4dc"/>
  ${palm(372, 198, 1.1)}`)},
 house: {name:"Raised house", svg:() => scene("raised house with roof tie-downs beside the sea at dusk", `<rect width="400" height="240" fill="url(#gDusk)"/><circle cx="78" cy="70" r="26" fill="#fff0cc" opacity=".9"/>
  <rect y="150" width="400" height="90" fill="url(#gSea)"/><path d="M0 162h400M0 182h400" stroke="#fde1ba" stroke-opacity=".25" stroke-width="2"/>
  <path d="M140 240C170 194 250 174 400 168V240Z" fill="#e8d3a3"/>
  <path d="M206 188v-30M236 188v-30M300 188v-30M330 188v-30" stroke="#5a3d2b" stroke-width="6" stroke-linecap="round"/>
  <rect x="196" y="150" width="146" height="10" fill="#6b4b33"/><rect x="204" y="108" width="130" height="44" fill="#e7cf9f"/>
  <path d="M218 108v44M232 108v44M300 108v44M314 108v44" stroke="#d2b47e" stroke-width="2"/>
  <rect x="258" y="122" width="22" height="30" fill="#4a3324"/><rect x="214" y="120" width="26" height="16" fill="#3a2a20"/><rect x="298" y="120" width="26" height="16" fill="#3a2a20"/>
  <path d="M190 112H348L292 62H246Z" fill="#7a5436"/><path d="M202 104H336M214 93H324M226 82H312M238 71H300" stroke="#94693f" stroke-width="3"/>
  <path d="M196 112L178 190M342 112L360 190" stroke="#ff6b57" stroke-width="3"/><path d="M172 191h12M354 191h12" stroke="#5a3d2b" stroke-width="4"/>
  <path d="M262 160l-6 28M278 160l6 28M259 170h22M257 180h26" stroke="#5a3d2b" stroke-width="3"/>
  ${palm(165, 214, 1.15, 1, -6)}${palm(386, 200, .9, -1)}`)},
 solar: {name:"Solar classroom", svg:() => scene("long classroom with solar panels on the roof and a lit window", `<rect width="400" height="240" fill="url(#gMorn)"/><circle cx="340" cy="54" r="24" fill="#fff4cf"/>
  <path d="M0 168C80 150 160 158 240 150C300 146 350 150 400 156V240H0Z" fill="#4f9f6c"/><path d="M0 202C120 188 260 198 400 190V240H0Z" fill="#62b27b"/>
  <rect x="70" y="112" width="250" height="66" fill="#f4ead4"/><rect x="70" y="170" width="250" height="8" fill="#d9c7a2"/><path d="M58 114H332L312 86H78Z" fill="#9b6b48"/>
  ${[0, 1, 2, 3, 4].map(i => { const x = 92 + i * 44; return `<path d="M${x} 108L${x + 38} 108L${x + 34} 90L${x + 6} 90Z" fill="#20435a"/><path d="M${x + 3} 99H${x + 36}M${x + 19} 108L${x + 20} 90" stroke="#5a8aa6" stroke-width="1.5"/>`; }).join("")}
  ${[88, 138, 238, 286].map((x, i) => `<rect x="${x}" y="126" width="32" height="30" rx="2" fill="${i === 2 ? "#ffd27a" : "#2d5f6b"}"/><path d="M${x} 133h32M${x} 140h32M${x} 147h32" stroke="${i === 2 ? "#f2b14e" : "#79a9b2"}" stroke-width="2"/>`).join("")}
  <rect x="190" y="128" width="32" height="50" fill="#8a5a3c"/>
  ${palm(30, 190, .95)}${palm(374, 194, 1.05, -1)}`)},
 canoe: {name:"Canoe with books", svg:() => scene("outrigger canoe carrying a crate of books across a lagoon", `<rect width="400" height="240" fill="url(#gDay)"/>
  <path d="M40 122C70 106 120 106 150 122Z" fill="#3f8f68"/>${palm(92, 120, .35)}${palm(114, 121, .3, -1)}
  <path d="M286 124C306 114 348 114 372 124Z" fill="#3f8f68"/>${palm(330, 122, .32)}
  <rect y="122" width="400" height="118" fill="url(#gLagoon)"/>
  <path d="M30 150h60M250 140h80M60 222h90M300 214h60" stroke="#effcf8" stroke-opacity=".55" stroke-width="2" stroke-linecap="round"/>
  <ellipse cx="205" cy="206" rx="118" ry="7" fill="#0d5a67" opacity=".25"/>
  <path d="M150 176L170 150M244 177L264 150" stroke="#5a3d2b" stroke-width="3"/><rect x="146" y="145" width="138" height="7" rx="3.5" fill="#8a5a3c"/>
  <path d="M84 172Q205 182 326 172Q300 198 205 200Q110 198 84 172Z" fill="#7a4e2f"/><path d="M84 172Q205 182 326 172" fill="none" stroke="#a87048" stroke-width="3"/>
  <rect x="180" y="148" width="56" height="30" rx="3" fill="#c9915a"/><rect x="180" y="148" width="56" height="7" fill="#b07b48"/>
  <rect x="186" y="136" width="8" height="14" fill="#ff6b57"/><rect x="196" y="133" width="9" height="17" fill="#2c6f86"/><rect x="207" y="138" width="7" height="12" fill="#f2c14e"/><rect x="216" y="134" width="9" height="16" fill="#3f8f68"/><rect x="227" y="137" width="6" height="13" fill="#efe6d3"/>
  <path d="M292 146L262 198" stroke="#5a3d2b" stroke-width="4" stroke-linecap="round"/><ellipse cx="258" cy="205" rx="5" ry="11" transform="rotate(30 258 205)" fill="#5a3d2b"/>`)},
 coconut: {name:"Coconut oil", svg:() => scene("bottles of coconut oil and coconut halves on a table under palms", `<rect width="400" height="240" fill="url(#gMorn)"/>
  <path d="M0 172C120 152 260 162 400 152V240H0Z" fill="#4f9f6c"/>${palm(56, 178, 1.25)}${palm(118, 172, .9, -1)}${palm(374, 166, 1.1, -1)}
  <path d="M166 170v46M354 170v46" stroke="#6b4529" stroke-width="7"/><rect x="150" y="160" width="220" height="11" rx="2" fill="#8a5a3c"/>
  ${[[190, 58], [222, 66], [256, 58]].map(([x, h]) => `<rect x="${x - 12}" y="${174 - h}" width="24" height="${h - 14}" rx="5" fill="#f4d374"/><rect x="${x - 5}" y="${160 - h}" width="10" height="16" rx="2" fill="#f4d374"/><rect x="${x - 6}" y="${156 - h}" width="12" height="6" rx="2" fill="#2c6f86"/><rect x="${x - 12}" y="${186 - h}" width="24" height="14" fill="#fbfcfa"/><rect x="${x - 8}" y="${178 - h}" width="4" height="${h - 26}" rx="2" fill="#fff" opacity=".45"/>`).join("")}
  <circle cx="322" cy="149" r="11" fill="#7a5233"/><path d="M284 160a14 14 0 0 1 28 0Z" fill="#6b4529"/><path d="M287 160a11 11 0 0 1 22 0Z" fill="#fbf6ea"/>
  <path d="M326 160a14 14 0 0 1 28 0Z" fill="#6b4529"/><path d="M329 160a11 11 0 0 1 22 0Z" fill="#fbf6ea"/>`)}
};

/* ---------- Porting additions: photo, number, metric line, "See project" (§7.7, §7.8) ---------- */

// The same number and date shapes the server prints for figures (formatFigure in
// src/services/metrics.js, formatDay in src/services/checkins.js), so a card and the
// project page it links to never disagree about "1,250" or "Dec 1, 2026". UTC, because
// an "as of" date is a calendar day, not an instant (CONVENTIONS: dates are strings).
const NUMBER_FMT = [0, 1].map(d => new Intl.NumberFormat("en-US", {maximumFractionDigits: d}));
const DAY_FMT = new Intl.DateTimeFormat("en-US", {month: "short", day: "numeric", year: "numeric", timeZone: "UTC"});
const PERCENT = /^\s*(percent|%)\s*$/i;

/**
 * "{value} {unit} · As of {date}" for a pin's first public metric (§7.7). Only ever
 * called with a value that came from approved field entries (§2.2): the server sends
 * metric: null otherwise, and the card leaves the line out. The server's own display
 * text wins when it sent one; the formatting here covers a record without it (the pin
 * editor's preview of a value typed in the browser).
 * @param {{value: number, unit: string, asOf: string, valueText?: string, unitText?: string, asOfText?: string}} m
 * @param {string} template the CMS text home.tour.metric_line
 */
export function metricText(m, template) {
 const n = Number(m.value), percent = PERCENT.test(m.unit || "");
 const value = m.valueText || NUMBER_FMT[Number.isInteger(n) ? 0 : 1].format(n) + (percent ? "%" : "");
 const unit = m.valueText ? m.unitText || "" : percent ? "" : m.unit || "";
 const day = m.asOfText || (/^\d{4}-\d{2}-\d{2}$/.test(m.asOf) ? DAY_FMT.format(new Date(m.asOf + "T00:00:00Z")) : m.asOf);
 // An empty unit (a percentage) would leave "87%  · As of …"; squeeze the gap.
 return fill(template, {value, unit, date: day}).replace(/\s+/g, " ").replace(/\s+·/, " ·").trim();
}

// §8.4: a thumbnail is the photo scaled to 400 px on its long edge, never enlarged
// (the same rule as photoView in src/routes/public.js).
const THUMB_PX = 400;

/**
 * A pin's picture. Porting map: "/_blob/{photo}" becomes "/media/{id}?size=…", which
 * answers only while the photo is publicly usable (§11.4). The server sends a photo only
 * when it is usable and its consent is confirmed (§7.10), so clean() records consent
 * with it. Cards use the full size (porting map); list items pass "thumb" (§16:
 * thumbnails in lists). The alt text is the photo's own description, else the title.
 *
 * §16 asks for explicit width and height: they come from the photo's own size when the
 * record carries it (photoW/photoH), scaled down for a thumbnail.
 *
 * `defer` (the tour's cards) writes the address to data-src instead of src. Every card
 * sits inside the viewport, hidden only by visibility, so loading="lazy" would still
 * fetch all of them with the page; tour.js sets src as each card's stop comes near
 * (§16: initial load under 1 MB, no large downloads for in-country visitors).
 * @param {object} r a record from clean()
 * @param {"full"|"thumb"} [size]
 * @param {boolean} [defer]
 */
export const artHTML = (r, size = "full", defer = false) => {
 if (!(r.photo && r.consent)) return ART[r.art].svg();
 const k = size === "thumb" ? Math.min(1, THUMB_PX / Math.max(r.photoW, r.photoH)) : 1;
 const dims = r.photoW && r.photoH ? ` width="${Math.round(r.photoW * k)}" height="${Math.round(r.photoH * k)}"` : "";
 const src = `/media/${esc(r.photo)}?size=${size}`;
 // Framing (DECISIONS §62): site.css's classes, as on every other picture (no style
 // attribute: the CSP forbids it).
 const f = r.photoFocus;
 const cls = f ? ` class="cms-framed cms-fx-${f[0]} cms-fy-${f[1]}"` : "";
 return `<img${cls} ${defer ? `data-src="${src}"` : `src="${src}"`} alt="${esc(r.photoAlt || r.title)}"${dims}${defer ? "" : ' loading="lazy"'} decoding="async">`;
};

/**
 * The "Example" badge on a sample pin's picture (§2.3: the public site badges every
 * sample record). It sits over the figure so the card keeps the prototype's layout.
 * @param {{isExample: boolean}} p
 * @param {string} label the CMS text global.example_badge
 */
export const exampleBadge = (p, label) => p.isExample && label ? `<span class="badge badge--example fig-badge" data-cms-key="global.example_badge">${esc(label)}</span>` : "";

// The opening words of every sample picture's description in db/seed-demo.sql.
const EXAMPLE_WORDS = /^\s*example illustration\s*:\s*/i;
/**
 * A picture description without the opening "Example illustration:" that the sample
 * pictures' descriptions carry (db/seed-demo.sql), its first letter then capitalised;
 * null when nothing else is left. tour.js uses it on the cards' pictures while an admin
 * has the example labels off (DECISIONS §153). Any other value comes back unchanged.
 * The server's twin for the pages is withoutExampleWords in src/middleware/cmsLocals.js
 * (tests/api/example-labels.test.js checks they agree).
 * @param {string|null|undefined} alt
 */
export const withoutExampleWords = alt => {
 if (typeof alt !== "string" || !EXAMPLE_WORDS.test(alt)) return alt;
 const rest = alt.replace(EXAMPLE_WORDS, "");
 return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : null;
};

/**
 * The card body shared by tour cards (tag h2), Featured list items (h3) and the pin
 * editor's preview (only the tour remains): the prototype's cardBody plus the porting
 * map's three additions,
 * the stop number in the pill (§7.8: the same number as the pin, decorative for screen
 * readers, which hear "Stop n of N" from the live region instead), the metric line and
 * "See project". Each .st child is one step of the shutter's staggered reveal, in the
 * order §7.7 lists: pill, title, where, description, metric, more (then the footer).
 * @param {object} p a record from clean()
 * @param {string} tag heading tag
 * @param {string} idp id prefix; the heading id is `${idp}-${p.id}`
 * @param {number} [n] stop number from 1; 0 leaves it out
 * @param {{seeProject?: string, metricLine?: string}} [words] CMS texts
 */
// The two links: "See project" (the project or business page; p.url passed clean()'s
// same-site pattern) and "Help with this project" (/get-involved?project=slug), which
// the server leaves out (slug null) for an example project shown only by the switch.
// Both point at the card's heading with aria-describedby, so a screen reader hears
// which project each link is for.
export const cardBody = (p, tag, idp, n = 0, words = {}) => `<p class="pill st">${n ? `<span class="num" aria-hidden="true">${n}</span>` : ""}${PILLARS[p.pillar].icon}${esc(p.focusName || PILLARS[p.pillar].name)}</p>
  <${tag} class="st" id="${idp}-${esc(p.id)}">${esc(p.title || "Untitled pin")}</${tag}><p class="where st">${PINI}${esc(p.area || "Area not set")}</p><p class="desc st">${esc(p.desc)}</p>${p.metric && words.metricLine ? `
  <p class="metric st" data-cms-key="home.tour.metric_line">${esc(metricText(p.metric, words.metricLine))}</p>` : ""}${(p.url && words.seeProject) || (p.slug && words.help) ? `
  <p class="more st">${p.url && words.seeProject ? `<a href="${esc(p.url)}" aria-describedby="${idp}-${esc(p.id)}" data-cms-key="home.featured.see_project">${esc(words.seeProject)}</a>` : ""}${p.slug && words.help ? `<a class="help" href="/get-involved?project=${esc(p.slug)}" aria-describedby="${idp}-${esc(p.id)}" data-cms-key="project.help.label">${esc(words.help)}</a>` : ""}</p>` : ""}`;
