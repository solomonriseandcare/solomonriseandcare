// Inquiries: a regression from the overnight sweep (area "inbox") that only a browser
// shows. "+ Add an email" / "+ Add a phone number" clone a <template> row and rewrite
// its __KEY__ (public/js/admin/inquiries.js), but not its aria-label: the template must
// therefore name its input "Email (new)" / "Phone number (new)" itself. Before the fix
// every added row was announced "Email 1", like the contact's first saved address
// (WCAG 2.4.6, 4.1.2). Desktop, as staff use it; the database is only read.

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';

test.afterAll(closeDb);

test('rows added with "+ Add" are named "(new)", not after the first saved row', async ({ page }) => {
  await signIn(page, 'admin');
  const [contact] = await query(
    `select r.id from crm_records r
      where r.archived_at is null and exists (select 1 from crm_contact_emails e where e.record_id = r.id)
      order by r.id limit 1`,
  );
  expect(contact, 'a contact with an address in the demo seed').toBeTruthy();
  await page.goto(`/admin/inquiries/contacts/${contact.id}`);

  const form = page.locator('form[data-contact-form]');
  const emailRows = form.locator('[data-rows="email"] input.inq-row__value');
  const before = await emailRows.count();
  await expect(emailRows.first()).toHaveAccessibleName('Email 1');
  await form.getByRole('button', { name: '+ Add an email' }).click();
  await expect(emailRows).toHaveCount(before + 1);
  await expect(emailRows.last()).toHaveAccessibleName('Email (new)');
  await expect(emailRows.last()).toBeFocused();

  const phoneRows = form.locator('[data-rows="phone"] input.inq-row__value');
  const phonesBefore = await phoneRows.count();
  await form.getByRole('button', { name: '+ Add a phone number' }).click();
  await expect(phoneRows).toHaveCount(phonesBefore + 1);
  await expect(phoneRows.last()).toHaveAccessibleName('Phone number (new)');
});
