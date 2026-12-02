// Team, University board, Activity history and Settings draw their page header with the
// admin shell's partial (src/views/partials/admin/page-header.ejs, MASTER_PLAN §3.3) when
// the tree has it, and with the same markup and classes of their own otherwise
// (src/views/admin/_header.ejs). Decided once at startup.

import { existsSync } from 'node:fs';

export const SHELL_PAGE_HEADER = existsSync(new URL('../views/partials/admin/page-header.ejs', import.meta.url));

/** Router middleware: tells the views which header to draw. */
export function pageHeaderLocals(req, res, next) {
  res.locals.shellPageHeader = SHELL_PAGE_HEADER;
  next();
}
