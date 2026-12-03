// Chart tooltips for Data and Spending & traffic (an optional extra: every number is
// already in the chart's summary line and its "Show the numbers" table, which are the
// keyboard and screen-reader way in). Hovering a column shows its label and value in
// one shared tip. Positioned through CSSOM (el.style), which the CSP allows; the markup
// has no style attributes. Guarded by a flag on <html> so a second copy of this module
// does nothing.
//
// Runs on Data (src/views/admin/data/insights.ejs) and Spending & traffic. It finds the
// marks by event delegation: any element inside a .chart with a data-tip attribute (the
// columns.ejs partial writes the text there on the server). It sends nothing to the
// server. Without JavaScript the charts, summaries and tables are all still there.

const root = document.documentElement;
if (!root.dataset.chartTips) {
  root.dataset.chartTips = '1';
  let tip = null;

  // One shared tip element, made on first hover and hidden from assistive technology (the
  // same words are in the chart's table).
  const ensureTip = () => {
    if (tip) return tip;
    tip = document.createElement('div');
    tip.className = 'chart-tip';
    tip.setAttribute('aria-hidden', 'true');
    tip.setAttribute('role', 'presentation');
    tip.hidden = true;
    document.body.append(tip);
    return tip;
  };

  const hide = () => {
    if (tip) tip.hidden = true;
  };

  // Show the tip above the hovered mark, kept inside the window (4px from each edge).
  document.addEventListener('pointerover', (event) => {
    const mark = event.target instanceof Element ? event.target.closest('.chart [data-tip]') : null;
    if (!mark) return;
    const t = ensureTip();
    t.textContent = mark.getAttribute('data-tip');
    t.hidden = false;
    const box = mark.getBoundingClientRect();
    const tipBox = t.getBoundingClientRect();
    const x = Math.max(4, Math.min(window.innerWidth - tipBox.width - 4, box.left + box.width / 2 - tipBox.width / 2));
    const y = Math.max(4, box.top - tipBox.height - 6);
    t.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  });

  document.addEventListener('pointerout', (event) => {
    const mark = event.target instanceof Element ? event.target.closest('.chart [data-tip]') : null;
    if (mark) hide();
  });

  // Escape hides the tip (WCAG 1.4.13: content on hover can be dismissed); so does scrolling.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hide();
  });
  window.addEventListener('scroll', hide, { passive: true });
}
