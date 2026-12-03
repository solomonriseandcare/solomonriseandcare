// Inquiries on a phone (brief §5.3 "axe and contrast checks on every new screen at phone
// and desktop sizes"; the desktop checks are in a11y-staff.desktop.spec.js): every
// Inquiries screen an admin opens, at Pixel 7 size, with
//   - axe (WCAG 2.0/2.1/2.2 A and AA): no serious or critical violations;
//   - target size: at least 24×24 px (WCAG 2.5.8, with its exceptions; helpers/axe.js);
//   - the phone layout: a message's or contact's own address shows that one item with
//     "All messages" / "All contacts" to go back, and nothing is wider than the screen.
// The database is only read (to find a message and two contacts to open).

import { test, expect } from '@playwright/test';
import { scanLog, smallTargets } from './helpers/axe.js';
import { signIn } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';

test.afterAll(closeDb);

// Problems are collected for every screen first and asserted once at the end, so one
// failing run lists every screen that has a problem instead of stopping at the first.
// Moderate and minor axe findings are attached to the report (scanLog), not failed on.
test('every Inquiries screen on a phone: axe, target size, no sideways scrolling', async ({ page }, testInfo) => {
  test.setTimeout(3 * 60_000);
  const log = scanLog(testInfo);
  const problems = [];
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await signIn(page, 'admin');
  const [message] = await query('select id from inquiries where not is_spam order by submitted_at desc, id desc limit 1');
  const two = await query('select r.id from crm_records r where exists (select 1 from inquiries i where i.record_id = r.id and not i.is_spam) order by r.id limit 2');
  expect(message, 'the demo seed has a message').toBeTruthy();
  expect(two.length, 'the demo seed has two contacts').toBe(2);

  const screens = [
    ['Messages', '/admin/inquiries'],
    ['a message', `/admin/inquiries/messages/${message.id}`],
    ['Contacts', '/admin/inquiries/contacts'],
    ['a contact', `/admin/inquiries/contacts/${two[0].id}`],
    ['Messages → Archived', '/admin/inquiries?show=archived'],
    ['Messages → Select more', '/admin/inquiries?select=1'],
    ['Delete a message?', `/admin/inquiries/bulk/confirm?action=delete&ids=${message.id}`],
    ['Contacts → Select more', '/admin/inquiries/contacts?select=1&archived=1'],
    ['Delete these contacts?', `/admin/inquiries/contacts/bulk/confirm?action=delete&ids=${two[0].id}&ids=${two[1].id}`],
    ['+ Add a contact', '/admin/inquiries/contacts/new'],
    ['Automatic emails', '/admin/inquiries/emails'],
    ['an email’s wording (its own screen)', '/admin/inquiries/emails/inquiry_auto_reply'],
    ['the lines at the bottom of every email', '/admin/inquiries/emails/common'],
    ['the unsubscribe page’s words', '/admin/inquiries/emails/unsubscribe_page'],
    ['Settings → Organization', '/admin/settings/organization'],
  ];
  for (const [label, path] of screens) {
    const res = await page.goto(path);
    expect(res.status(), `${label} opens`).toBe(200);
    await page.evaluate(() => window.scrollTo(0, 0));
    problems.push(...(await log.scan(page, label)));
    for (const t of await smallTargets(page, { min: 24 })) problems.push(`${label}: target smaller than 24×24 px: ${t}`);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (wide > 1) problems.push(`${label}: the page scrolls sideways by ${wide} px`);
  }

  // On a phone the list and the open item cannot sit side by side, so an item's own
  // address shows only that item and a link back to the list.
  // One item at a time on a phone, with the way back.
  await page.goto(`/admin/inquiries/messages/${message.id}`);
  await expect(page.locator('#inq-detail')).toBeVisible();
  await expect(page.locator('.inq-list-col')).toBeHidden();
  await expect(page.getByRole('link', { name: 'All messages', exact: true })).toBeVisible();
  await page.goto(`/admin/inquiries/contacts/${two[0].id}`);
  await expect(page.locator('#contact-detail')).toBeVisible();
  await expect(page.getByRole('link', { name: 'All contacts', exact: true })).toBeVisible();

  await log.report();
  expect(errors).toEqual([]);
  expect(problems).toEqual([]);
});
