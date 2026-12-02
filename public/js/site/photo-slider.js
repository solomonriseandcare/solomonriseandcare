// The photo slider on project pages (user request, 2026-12-01). Without this module the
// photos are a row that scrolls sideways (CSS scroll snapping, one photo per view); it
// adds the previous and next arrows and the "{n} of {total}" count, keeps them in step
// with swiping and scrolling, and lets the left and right arrow keys move between photos
// while the row has focus.

const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

for (const root of document.querySelectorAll("[data-slider]")) {
  const track = root.querySelector("[data-slider-track]");
  const slides = track ? [...track.children] : [];
  const controls = root.querySelector("[data-slider-controls]");
  const prev = root.querySelector("[data-slider-prev]");
  const next = root.querySelector("[data-slider-next]");
  const count = root.querySelector("[data-slider-count]");
  if (slides.length < 2 || !controls || !prev || !next) continue;
  controls.hidden = false;
  root.classList.add("slider--ready");

  const template = count?.dataset.template ?? "{n} of {total}";
  let current = 0;
  const show = (i) => {
    current = Math.max(0, Math.min(slides.length - 1, i));
    // aria-disabled, not disabled: a button that disables itself while focused would drop
    // keyboard focus to the page (WCAG 2.4.3); this one stays focusable and does nothing.
    prev.setAttribute("aria-disabled", String(current === 0));
    next.setAttribute("aria-disabled", String(current === slides.length - 1));
    if (count) count.textContent = template.replace("{n}", String(current + 1)).replace("{total}", String(slides.length));
  };
  const go = (i) => {
    const target = Math.max(0, Math.min(slides.length - 1, i));
    track.scrollTo({ left: slides[target].offsetLeft - track.offsetLeft, behavior: reduce ? "auto" : "smooth" });
    show(target);
  };

  prev.addEventListener("click", () => { if (current > 0) go(current - 1); });
  next.addEventListener("click", () => { if (current < slides.length - 1) go(current + 1); });
  track.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") { e.preventDefault(); go(current + 1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); go(current - 1); }
  });
  // Swiping or scrolling the row by hand updates the count once it settles.
  let timer = 0;
  track.addEventListener("scroll", () => {
    clearTimeout(timer);
    timer = setTimeout(() => show(Math.round(track.scrollLeft / Math.max(1, track.clientWidth))), 80);
  }, { passive: true });
  show(0);
}

// The row of field updates under a project's dashboard (data-carousel): the arrows move
// it by about a screen's width of cards, and switch off at either end.
for (const root of document.querySelectorAll("[data-carousel]")) {
  const track = root.querySelector("[data-carousel-track]");
  const controls = root.querySelector("[data-carousel-controls]");
  const prev = root.querySelector("[data-carousel-prev]");
  const next = root.querySelector("[data-carousel-next]");
  if (!track || !controls || !prev || !next) continue;
  const update = () => {
    const max = track.scrollWidth - track.clientWidth;
    controls.hidden = max <= 2;
    // aria-disabled, as on the photo arrows, so focus never drops off a button at an end.
    prev.setAttribute("aria-disabled", String(track.scrollLeft <= 2));
    next.setAttribute("aria-disabled", String(track.scrollLeft >= max - 2));
  };
  const step = (dir) => {
    const card = track.firstElementChild;
    const gap = parseFloat(getComputedStyle(track).columnGap) || 0;
    const per = card ? card.getBoundingClientRect().width + gap : track.clientWidth;
    const n = Math.max(1, Math.floor((track.clientWidth + gap) / per));
    track.scrollBy({ left: dir * n * per, behavior: reduce ? "auto" : "smooth" });
  };
  prev.addEventListener("click", () => { if (prev.getAttribute("aria-disabled") !== "true") step(-1); });
  next.addEventListener("click", () => { if (next.getAttribute("aria-disabled") !== "true") step(1); });
  track.addEventListener("scroll", () => requestAnimationFrame(update), { passive: true });
  addEventListener("resize", update);
  update();
}
