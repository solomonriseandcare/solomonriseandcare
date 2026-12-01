# Map tour: prototype and port side by side

Appendix C asks for the ported Home tour to be opened beside the prototype "at
1440×900 and at 390×844", scrolled top to bottom, with timing, framing and
transitions matching apart from the porting map's changes. This is that check, as run
on 1 December 2026 (phase 5).

## How it was run

- **Prototype:** `tests/fixtures/prototype/index.html`, extracted byte for byte from the
  spec (Appendix C, spec lines 2543–3496 inclusive, the line break after `</html>`
  included). SHA-256 `0065adb333976e1d870963281b199873a3244c860a6e5eb8c6a90f723fc1d4a0`,
  as Appendix C states. For the comparison only, a scratch copy pointed its Google Fonts
  `<link>` at `/fonts/fonts.css` and its unpkg/jsDelivr scripts at
  `/vendor/maplibre-gl/maplibre-gl.js` and `/vendor/lenis/lenis.min.js`, the same files
  the site self-hosts. The fixture itself is unchanged. With no shared database it shows
  its six `EXAMPLES` pins.
- **Port:** Home on a local server with the demo seed (`npm run db:reset` then
  `npm run seed:demo`): the same six pins from §7.14, with the same coordinates, order,
  spans and texts.
- **Tooling:** Playwright (Chromium) at 1440×900 and 390×844, pixel ratio 1. Both pages
  were scrolled to the same scroll progress p (§7.3) and captured once the scroll
  smoothing had settled. For the two in-between frames (mid-intro, mid-flight) the
  160 ms magnetic snap was held off on both pages, so they show the camera at exactly
  that p instead of snapping on to the next stop.
- **Measured, not just looked at:** the HUD prints the camera centre to 0.01° and the
  scale bar, so it is a precise readout of the camera. At 41 evenly spaced scroll
  positions (p = 0, 0.025 … 1) on each viewport, these were compared between the two
  pages: camera centre, scale bar, which card is open, which pin is active, the
  headline's opacity and the outro's opacity.

## Result

Measured again after the phase's integration, on Home exactly as the site serves it
(the route now passes `site--map` and the tour's files; reset demo database): the same
result. The 20 pairs below were captured again after the review fixes (the active pin's
label placement, 44 px hero pills and "See project", card photos fetched as their stop
comes near), which change nothing in the camera, timing or transitions.

| Viewport | Positions | Camera centre | Scale bar | Open card | Active pin | Headline fade | Outro fade |
|---|---|---|---|---|---|---|---|
| 1440×900 | 41 | 41 equal | 41 equal | 41 equal | 41 equal | 41 equal | 41 equal |
| 390×844 | 41 | 41 equal | 41 equal | 41 equal | 41 equal | 41 equal | 41 equal |

Timing (where on the scroll each stop, flight and fade happens), framing (where the
camera points and how far it is zoomed) and the transitions between them are the
same on both. The track is the same length (T = 17.35 timeline units for six pins,
9,020 px at 900 px tall), because `buildTimeline`, `evalState`, the camera functions and
the easing are the prototype's code, moved into `public/js/map/core.js` unchanged.

### Re-checked at the phase 5 gate

The gate ran the check again independently, on a freshly reset and seeded database
(`npm run db:reset` twice, then `npm run seed:demo`), with its own script: 41 evenly
spaced positions plus the nine pictured below, so 50 per viewport, the snap held off at
every one. Every measure was equal at every position on both viewports (camera centre,
scale bar, open card, active pin, headline fade, outro fade: 50 of 50 each), the track
was the same height on both pages (9,020 px at 900 px tall, 8,459 px at 844 px), and
neither page logged an error. The gate's own screenshot pairs matched the ones below.

## The pairs

Prototype on the left, port on the right, in each image.

### 1440×900

| Position | Image | Notes |
|---|---|---|
| Top (p = 0) | ![](img/tour/desktop-top.jpg) | Same overview framing. Port: the site top bar replaces the prototype's header; the "Example data" chip moved into the hero; the hero adds the mission line, so it is taller; the pills are links to the Our work pages, 44 px tall like every control in the tour (§7.11) where the prototype's were 32 px labels; the "Reduce motion" toggle sits above the HUD. |
| Mid-intro | ![](img/tour/desktop-intro-mid.jpg) | The headline words slide apart and fade identically; pins pop in at the same moment. Port pins carry their stop numbers. |
| Stop 1 | ![](img/tour/desktop-stop-1.jpg) | Same camera and pin position beside the card. Port: numbered 22 px pin with its title shown, the connector line from the card's notch to a ring round the pin, the other pins dimmed, the number in the card's pill, "See project" (a 44 px link, §7.11), the "Example" badge on the picture. The picture is the demo seed's example photo, where the prototype draws its bakery scene: the port shows the pin's photo when there is one (§7.10) and the illustration otherwise. |
| Stop 2 | ![](img/tour/desktop-stop-2.jpg) | As stop 1; the port's card adds the metric line ("140 people · As of Oct 2, 2026"), so it is a little taller and, centred, starts a little higher. |
| Stop 3 | ![](img/tour/desktop-stop-3.jpg) | As stop 1. |
| Stop 4 | ![](img/tour/desktop-stop-4.jpg) | As stop 1 (the tighter span 240 frames Temotu the same on both). At 1440 wide every seed title fits beside its pin, before the rail. |
| Stop 5 | ![](img/tour/desktop-stop-5.jpg) | As stop 1. |
| Stop 6 | ![](img/tour/desktop-stop-6.jpg) | As stop 1; the right arrow is "Finish the tour" on both. |
| Mid-flight 1 → 2 | ![](img/tour/desktop-fly-1-2.jpg) | Same pull-back and route progress; the dashed route and its leading dot use the accent colour (coral by default). The port's active pin keeps its title label (§7.8). |
| Outro | ![](img/tour/desktop-outro.jpg) | Same closing frame, panel size and place. Port: the CMS's example wording and the three §7.12 buttons (Get involved · See featured projects · Back to the start). |

### 390×844

| Position | Image | Notes |
|---|---|---|
| Top | ![](img/tour/phone-top.jpg) | Same framing; the site's phone bar (logo and Menu); the mission line makes the hero taller. "Reduce motion" sits under the bar, because the HUD is hidden on phones and the bottom sheet uses the foot of the screen. |
| Mid-intro | ![](img/tour/phone-intro-mid.jpg) | Identical fade and slide. |
| Stop 1 | ![](img/tour/phone-stop-1.jpg) | Pin at the same point above the bottom sheet; the port's connector rises from the sheet's top edge, with the notch there. |
| Stop 2 | ![](img/tour/phone-stop-2.jpg) | As stop 1, but the pin's title ("Rainwater tanks for village schools") has no room beside the pin, so it sits centred above it, inside the screen and clear of the connector rising from below. |
| Stop 3 | ![](img/tour/phone-stop-3.jpg) | As stop 2: the title sits above the pin. |
| Stop 4 | ![](img/tour/phone-stop-4.jpg) | As stop 2: the title sits above the pin. |
| Stop 5 | ![](img/tour/phone-stop-5.jpg) | As stop 1: the short title fits beside the pin. |
| Stop 6 | ![](img/tour/phone-stop-6.jpg) | As stop 1: the title fits beside the pin. |
| Mid-flight 1 → 2 | ![](img/tour/phone-fly-1-2.jpg) | Same camera and route; the label of the pin the camera is flying to sits above it while it has no room beside it. |
| Outro | ![](img/tour/phone-outro.jpg) | Same frame; the three buttons wrap to two rows. |

### The real site's other states

| State | Image | Notes |
|---|---|---|
| Reduced motion (system setting or the toggle) | ![](img/tour/reduced-motion-stop-1.jpg) | No Lenis, no snapping, cards only fade, the camera cuts at mid-flight, no push-in, no word slide, no ping or cue animation (§7.11). The choice is kept in the `srca_motion` cookie. |
| Canvas renderer (slow connection) | ![](img/tour/canvas-fallback-stop-3.jpg) | With Data Saver or a 3G-or-slower connection MapLibre is never fetched (§7.12 rule 3); the canvas draws the same camera, and "Load detailed map" fetches MapLibre on request. Without WebGL the canvas stays and the button does not appear. |
| Editor (`?edit=1`) | ![](img/tour/edit-mode-static.jpg) | §7.1 "Edit mode": hero, cue and outro laid out one under another over the whole map, so every text can be clicked; nothing is driven by scrolling and nothing polls. |
| Without JavaScript | ![](img/tour/no-javascript.jpg) | The same static layout (`html:not(.js)`); the Featured list below is server-rendered and works. |
| Project page static map | ![](img/tour/project-static-map.jpg) | The canvas renderer framed on the project's public (rounded) location, with the area named under it (§6.3). |

## Differences, and why

Every difference is one the porting map lists or §7.8 / §7.11 / §7.12 adds:

- Site top bar instead of the prototype header; chip in the hero; no "Edit pins" (§6.1, §7.12 rule 1).
- Mission line in the hero; pills are links (§7.1, §7.13).
- Numbered pins, connector, notch, dimmed pins, the active pin's label, two-way hover highlight (§7.8).
- The active pin's label is always on (§7.8 rule 4), where the prototype showed a pin's
  label only on hover, so it must stay on the stage: it sits beside the pin, as the
  prototype drew it, while it fits before the stage's edge (before the rail, on
  desktop); otherwise it is centred above the pin, wrapping if it must, clear of the
  connector, which arrives from the side on desktop and from below on a phone. Measured
  on the demo seed: every stop's label is beside its pin at 1440×900; stops 2, 3 and 4
  put it above at 1024×768 and at 390×844.
- Every control in the tour is at least 44 px (§7.11): the hero's pills, which the
  prototype drew as 32 px labels, and "See project" on the cards and in the Featured
  list (the card is about 14 px taller for it).
- Card body: stop number, metric line, "See project"; "Example" badge on sample pins' pictures (§7.7, §2.3).
- Outro buttons (§7.12 rule 8); every visible word from the CMS (§7.13).
- Pictures come from the pin's data (consented photo, else illustration) (§7.10).
- "Reduce motion" toggle (§7.11); "Load detailed map" on slow connections (§7.12 rule 3).
- Keyboard and pointer (§7.11, §16): a pin is in the tab order only while it is wholly
  on the stage, below the top bar and not under the open card, and the stage clips
  (`overflow: clip`) instead of being a scroll container, so tabbing never scrolls the
  page to another stop or slides the map out of view. A pin with keyboard focus is not
  dimmed. After a card's arrows, "Finish the tour" and "Back to the start", focus moves
  to the same arrow on the new card (its title when that arrow is disabled), the outro's
  heading and the headline; "Load detailed map" hands focus to "Reduce motion". Labels
  brought up by hovering can be hovered themselves and Escape hides them (WCAG 1.4.13).
- A card's full-size photo is fetched as its stop comes near (one stop either side of
  the visitor), not with the page (§16 "no large downloads"); the Featured list the
  server drew is kept on first load, with its thumbnails' width and height.
- Accent colour from the Brand setting for pins, route, active rail dot, primary button and connector (§6.4).
- The top bar floats over the map as the prototype's header does, but turns solid
  `--deep` once the map has scrolled out from under it: over the light results and
  Featured sections (§6.4) the translucent gradient would leave the bar's words under
  WCAG's 4.5:1. Nothing changes while the tour is on screen.
- Staff previewing Home (`?preview=1`) see the ribbon "Preview — includes drafts"
  under the top bar (§9.5), clear of the tour's own controls.

One behaviour fix beyond the list, which does not change anything with six pins: the
prototype staggers the pins' pop-in by 0.07 of the intro per pin, which leaves an
eleventh pin and later at scale 0 for good. Past seven pins the stagger now shrinks so
the last pin lands as the intro ends; up to seven pins it is the prototype's.

## Also checked while comparing

- Rail, previous/next, pins and Featured "Show on map" all reach their stops; the live
  region says "Stop n of 6: title, area" at each hold and is cleared between stops.
- Hovering a card lights its pin, hovering a pin lights its card; the connector's
  accent pixels run the whole way from the card's notch to the pin.
- "Skip the map tour" and "See featured projects" move keyboard focus to Featured
  projects; "Show on map" from the list leaves focus on the stop's pin.
- The page polls `GET /api/public/map-pins` every 30 s with `If-None-Match` (304 when
  nothing changed); withdrawing a pin rebuilt the tour to five stops within one poll,
  and a visitor holding on a later stop stayed on the same project. The first poll asks
  with the embedded copy's ETag when the page carries one (`#pins-data[data-etag]`,
  printed from the route's `pinsEtag`), so it too is a 304 when nothing changed.
- Tabbing from "Skip the map tour" through the whole stage at the intro, every stop and
  the outro (1440×900, 1024×768, Pixel 7, Pixel 7 with reduced motion) never moved the
  page or the stage, and every pin that took focus was wholly in view.
- axe-core (Playwright): no serious or critical violations at the top of Home, at a
  stop on desktop and on a phone, or on a project page.
- First paint: on a throttled phone profile (2,000 ms latency, 50 kB/s, 4× CPU) the
  script-free layout is never painted: the `js` class is set before first contentful
  paint. The page transferred 204 kB there (MapLibre skipped) and 443 kB on a fast
  connection with MapLibre and Lenis, with no card photo fetched until its stop comes
  near.
