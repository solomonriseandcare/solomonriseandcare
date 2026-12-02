// The "arrives in a later phase" screen for sidebar items whose area is not built yet
// (an item with `placeholder: {soon}` in src/admin/nav/<area>.js; today only Spending &
// traffic). It answers the item's address and every address under it behind the
// item's own capability, so the sidebar never leads to a 404 and the permission rules
// are already testable. The area's owner removes `placeholder` when its router lands.

import { Router } from 'express';
import { requireCan, requireAnyCan } from '../../middleware/auth.js';
import { ADMIN_NAV } from '../../admin/nav.js';

/**
 * @param {ReadonlyArray<import('../../admin/nav.js').NavItem>} [items] exported for tests
 */
export function placeholderRouter(items = ADMIN_NAV.filter((i) => i.placeholder)) {
  const router = Router();
  for (const item of items) {
    const base = item.href.slice('/admin'.length);
    const caps = item.capabilities;
    const guard = caps.length === 1 ? requireCan(caps[0]) : requireAnyCan(...caps);
    router.get([base, `${base}/{*rest}`], guard, (req, res) =>
      res.renderPage('admin/placeholder', { title: item.label, area: { label: item.label, soon: item.placeholder?.soon ?? null } }, { layout: 'admin' }),
    );
  }
  return router;
}

export default placeholderRouter();
