// Home's first stage (§16 "Home loads in two stages"; docs/PERFORMANCE.md), started at
// first paint.
//
// Loaded from <head> as a module, this file runs once the render-blocking stylesheets
// have arrived: browsers hold module scripts until then. It then asks for the tour
// (tour.js) and every module tour.js imports, all at once: the imports as
// modulepreload, so they don't wait for tour.js to arrive and be read first.
//
// Why not load tour.js from <head> directly: on the §16 3G preset every byte fetched
// beside the stylesheets delays the first paint, and the tour's 32 kB of JavaScript
// pushed Home's heading past 5 s. The cost: the canvas map draws about 0.5 s later
// than with tour.js in <head> (docs/PERFORMANCE.md, "Home: what was tried"), because
// the tour now shares the link with the web fonts, asked for at the same moment. It
// is still drawn before Lenis and MapLibre (tour.js adds those after `load`, when the
// browser is idle, §7.12 rule 3). The modulepreloads matter: importing tour.js alone
// would find its imports only once it had arrived, a second round trip, and the map
// was not drawn within 10 s that way.
//
// tour.js and its imports are asked for without ?v=: the server marks /js/** without
// it no-cache with an ETag (src/app.js), so a repeat visit revalidates them in one
// round trip (304s, all at once) and a deploy never pairs a new tour.js with an old
// module. tests/api/budgets.test.js checks IMPORTS against tour.js's real imports.

/** Every module tour.js imports, directly or through another (static imports only). */
export const IMPORTS = ['./coastline.js', './core.js', './art.js', './canvas.js', './connector.js'];

// Only Home has the tour's #stage; anywhere else this file does nothing. The preload
// links are same-origin module files, which the strict CSP's script-src allows; the
// dynamic import() is the same file the server would otherwise have listed.
if (document.getElementById('stage')) {
  for (const path of IMPORTS) {
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = new URL(path, import.meta.url).pathname;
    document.head.append(link);
  }
  import('./tour.js');
}
