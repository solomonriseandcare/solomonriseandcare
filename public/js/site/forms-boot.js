// The inquiry form's script, after the first paint (LE C.1 #16; docs/PERFORMANCE.md
// "Still open": the pages with the form were the slowest, and forms.js was fetched
// beside the CSS and ran before the first paint).
//
// Like Home's boot.js: a module runs only once the render-blocking stylesheets have
// arrived, so this small file asks for forms.js then, and forms.js no longer competes
// with the CSS. The form works without it (every field shown, the server checks
// everything); forms.js only upgrades it.
//
// forms.js is asked for without ?v=: the server marks /js/** without it no-cache with an
// ETag (src/app.js), so a repeat visit revalidates it and a deploy never pairs a new
// form with an old script.
//
// Included by the inquiry form partial (views/partials/public/inquiry-form.ejs) on
// Contact, Get involved, Donate and the University board. On a page without the form the
// import never happens, so those pages download nothing more. The import path is
// relative to this file, so it resolves under /js/site/.

if (document.querySelector('form[data-inquiry-form]')) import('./forms.js');
