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
