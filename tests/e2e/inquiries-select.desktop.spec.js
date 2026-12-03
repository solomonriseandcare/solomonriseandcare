// Inquiries in a real browser after the final polish (FINAL_POLISH_PROMPT R5, R6, R7, R10):
//   - Messages: the two dropdowns and Show; Select more with the keyboard (Archive with
//     the confirm dialog, then Unarchive in the Archived view, Move to Replied); Delete
//     through its confirmation page; axe and target size on ?select=1 at 390 and 1280 px;
//   - Contacts: Select more (Archive, then Show archived and Unarchive), axe on ?select=1;
//   - the public form: "Email me updates on {project}" follows the chosen project and is
//     recorded as a follow (a real, non-example project made for this run), on Get
//     involved (?project=) and on Donate (a featured project's radio, Where it's needed most).
// Desktop context for staff (§1.1); the database is read to check, and written only to
// make the real projects R10 needs (the demo seed's projects are all examples, which
// can never be followed; Donate's also needs a published pin and an approved entry).
//
// The Select more tests act on the demo seed's inquiries and contacts with the admin
// account, and check the outcome both on screen (the status toast) and in the database
// (archived_at, first_staff_response_at, the row gone after Delete). The two public-form
// tests need no sign-in: they fill the form as a visitor would.

import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { selectMoreKeyboard, selectMoreDone, selectMoreAxe } from './helpers/select-more.js';

test.afterAll(closeDb);

// The status message a bulk action leaves on the list it returns to.
const toast = (page) => page.locator('[data-toast]');

test.describe('Inquiries: dropdowns and Select more', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, 'admin');
  });

  // Filters apply only when Show is pressed (no surprise reload while choosing), and the
  // active filter is repeated as a chip above the list.
  test('Donor type and Message type with Show; the filters as chips (R5)', async ({ page }) => {
    await page.goto('/admin/inquiries');
    await page.getByLabel('Message type').selectOption('replied');
    expect(new URL(page.url()).searchParams.get('show'), 'no change until Show').toBeNull();
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Show', exact: true }).click()]);
    expect(new URL(page.url()).searchParams.get('show')).toBe('replied');
    await expect(page.locator('[data-filter-chip="show"]')).toContainText('Replied');
    for (const badge of await page.locator('.inq-list .inq-badge').allInnerTexts()) expect(badge).not.toBe('New');
  });

  // Archive and Unarchive are each other's undo. Moving a message to Replied also records
  // the first staff response time, which the response-time figures are built from.
  test('Messages: archive two with the keyboard, unarchive them under Archived, move one to Replied (R6)', async ({ page }) => {
    const { ids, focusHidden } = await selectMoreKeyboard(page, { path: '/admin/inquiries', action: 'archive', ticks: 2 });
    expect(focusHidden, 'focus never hidden under the bar').toEqual([]);
    await expect(toast(page)).toContainText('2 archived.');
    const archived = await query('select count(*)::int as n from inquiries where id = any($1::bigint[]) and archived_at is not null', [ids.map(Number)]);
    expect(archived[0].n).toBe(2);

    await selectMoreKeyboard(page, { path: '/admin/inquiries?show=archived', action: 'unarchive', ticks: 2 });
    await expect(toast(page)).toContainText('2 unarchived.');
    const back = await query('select count(*)::int as n from inquiries where id = any($1::bigint[]) and archived_at is null', [ids.map(Number)]);
    expect(back[0].n).toBe(2);

    const moved = await selectMoreKeyboard(page, { path: '/admin/inquiries?show=new', action: 'move', to: 'replied', ticks: 1 });
    await expect(toast(page)).toContainText('1 moved to Replied.');
    const [row] = await query('select first_staff_response_at from inquiries where id = $1', [Number(moved.ids[0])]);
    expect(row.first_staff_response_at).not.toBeNull();
  });

  // Delete is permanent, so it does not use the small confirm dialog: it goes to a full
  // confirmation page that names the count, and only that page's button deletes the row.
  test('Messages: Done turns selection off; Delete goes through its confirmation page (R6)', async ({ page }) => {
    await selectMoreKeyboard(page, { path: '/admin/inquiries', ticks: 1 });
    await selectMoreDone(page);
    const [victim] = await query('select id from inquiries where not is_spam and archived_at is null order by submitted_at desc, id desc limit 1');
    await page.goto('/admin/inquiries?select=1');
    await page.locator(`input[data-select-item][value="${victim.id}"]`).check();
    await Promise.all([page.waitForEvent('load'), page.locator('form[data-bulk-bar] button[value="delete"]').click()]);
    expect(new URL(page.url()).pathname).toBe('/admin/inquiries/bulk/confirm');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Delete 1 message for good?');
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Delete 1 message' }).click()]);
    await expect(toast(page)).toContainText('1 deleted.');
    expect(await query('select id from inquiries where id = $1', [victim.id])).toEqual([]);
  });

  // An archived contact leaves the list but is not lost: Show archived finds it, marked
  // with an Archived badge, and Unarchive brings it back.
  test('Contacts: archive one, find it under Show archived, unarchive it (R7)', async ({ page }) => {
    const { ids } = await selectMoreKeyboard(page, { path: '/admin/inquiries/contacts', action: 'archive', ticks: 1 });
    await expect(toast(page)).toContainText('1 archived.');
    await expect(page.locator(`input[data-select-item][value="${ids[0]}"]`)).toHaveCount(0);
    await page.goto('/admin/inquiries/contacts');
    await page.getByLabel('Show archived').check();
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Search', exact: true }).click()]);
    expect(new URL(page.url()).searchParams.get('archived')).toBe('1');
    await expect(page.locator('.inq-table .badge', { hasText: 'Archived' })).toHaveCount(1);
    await page.getByRole('button', { name: 'Select more' }).click();
    await page.locator(`input[data-select-item][value="${ids[0]}"]`).check();
    await Promise.all([page.waitForEvent('load'), page.locator('form[data-bulk-bar] button[value="unarchive"]').click()]);
    await expect(toast(page)).toContainText('1 unarchived.');
    const [row] = await query('select archived_at from crm_records where id = $1', [Number(ids[0])]);
    expect(row.archived_at).toBeNull();
  });

  test('axe and target size on ?select=1 at 390 and 1280 px (Messages, Archived, Contacts)', async ({ page }) => {
    for (const path of ['/admin/inquiries', '/admin/inquiries?show=archived', '/admin/inquiries/contacts']) {
      expect(await selectMoreAxe(page, path), path).toEqual([]);
    }
  });
});

// "Email me updates on {project}" only makes sense for a real project, so each test makes
// one (is_example = false) by copying the first project's type, area and place. The
// 3.5 s wait before sending is the spam time trap (src/services/spam.js minFillMs): a
// form sent less than 3 seconds after it was drawn is treated as a bot.
test.describe('the public form: Email me updates on {project} (R10)', () => {
  // The tick box appears only while a project is chosen. Sending the form with it ticked
  // must store the opt-in on the inquiry and start a project_followers row, which is what
  // the project update emails are sent from.
  test('the box follows the chosen project, and a tick is recorded as a follow', async ({ page }) => {
    const tag = randomBytes(4).toString('hex');
    const [real] = await query(
      `insert into projects (slug, name, project_type_id, focus_area_id, province_id, area_label, status, start_date, is_published, is_example, public_lat, public_lon)
       select $1, $2, project_type_id, focus_area_id, province_id, area_label, status, start_date, true, false, public_lat, public_lon
         from projects order by id limit 1
       returning id, slug, name`,
      [`e2e-follow-${tag}`, `Follow test water tank ${tag}`],
    );
    await page.goto(`/get-involved?project=${real.slug}`);
    const box = page.locator('[data-project-updates]');
    await expect(box).toBeVisible();
    await expect(box).toContainText(`Email me updates on ${real.name}`);
    await expect(page.locator('#inq-project_updates')).not.toBeChecked();
    // No project: the box goes (and is unticked); back to the project: it comes back.
    await page.locator('#inq-project').selectOption('');
    await expect(box).toBeHidden();
    await page.locator('#inq-project').selectOption(real.slug);
    await expect(box).toBeVisible();

    const drawnAt = Date.now();
    const email = `follow-${tag}@example.org`;
    await page.locator('#inq-type').selectOption({ label: 'Individual donor' });
    await page.locator('#inq-name').fill('Follow Tester');
    await page.locator('#inq-email').fill(email);
    await page.locator('#inq-country').selectOption('US');
    await page.locator('#inq-state').selectOption('UT');
    await page.locator('#inq-pillars-education').check();
    await page.locator('#inq-support-funding').check();
    await page.locator('#inq-giving_range').selectOption({ label: 'Prefer not to say' });
    await page.locator('#inq-message').fill(`Following the tank ${tag}.`);
    await page.locator('#inq-project_updates').check();
    await page.locator('#inq-consent').check();
    const wait = 3_500 - (Date.now() - drawnAt);
    if (wait > 0) await page.waitForTimeout(wait);
    await Promise.all([page.waitForEvent('load'), page.locator('#inquiry-form button[type="submit"]').click()]);
    const rows = await query(
      `select i.project_updates_opt_in, f.project_id from inquiries i join crm_contacts c on c.id = i.contact_id
         left join project_followers f on f.contact_id = c.id and f.stopped_at is null
        where c.email = $1`,
      [email],
    );
    expect(rows).toEqual([{ project_updates_opt_in: true, project_id: real.id }]);
  });

  // On Donate the project is a radio choice. "Where it's needed most" is no project, so
  // the box hides and is unticked, and choosing the project again must not tick it back
  // on by itself (consent is never assumed).
  test('Donate: choosing a project shows the box named after it, Where it’s needed most hides it, and a tick is a follow', async ({ page }) => {
    const tag = randomBytes(4).toString('hex');
    // A real project Donate lists: published, not an example, with a published map pin
    // and one approved entry (the "featured" rule of src/routes/public.js loadProjects).
    const [real] = await query(
      `insert into projects (slug, name, project_type_id, focus_area_id, province_id, area_label, status, start_date, is_published, is_example, public_lat, public_lon)
       select $1, $2, project_type_id, focus_area_id, province_id, area_label, status, start_date, true, false, public_lat, public_lon
         from projects order by id limit 1
       returning id, slug, name`,
      [`e2e-donate-${tag}`, `Donate test water tank ${tag}`],
    );
    await query(
      `insert into field_reports (id, project_id, entry_type, submitted_by, device_created_at, visit_date, note, gps_status, status, client_app_version)
       select gen_random_uuid(), $1, 'visit', (select id from users order by id limit 1), now(), srca_today() - 2, 'Donate e2e entry (test).', 'skipped', 'approved', 'test'`,
      [real.id],
    );
    const [pin] = await query(
      `insert into map_pins (project_id, status, tour_order, is_example, published_at) values ($1, 'published', 900, false, now()) returning id`,
      [real.id],
    );
    const [version] = await query(
      `insert into map_pin_versions (map_pin_id, version_no, card_text, art_key, change_note) values ($1, 1, 'A test tank for the Donate e2e.', 'tank', 'test') returning id`,
      [pin.id],
    );
    await query('update map_pins set published_version_id = $1 where id = $2', [version.id, pin.id]);

    await page.goto('/get-involved/donate');
    const box = page.locator('[data-project-updates]');
    await expect(box).toBeHidden();
    await page.locator(`#inq-project-${real.slug}`).check();
    await expect(box).toBeVisible();
    await expect(box).toContainText(`Email me updates on ${real.name}`);
    await expect(page.locator('#inq-project_updates')).not.toBeChecked();
    await page.locator('#inq-project_updates').check();
    // Where it's needed most: the box goes and is unticked; the project again: it is back, unticked.
    await page.locator('#inq-project-general').check();
    await expect(box).toBeHidden();
    await expect(page.locator('#inq-project_updates')).not.toBeChecked();
    await page.locator(`#inq-project-${real.slug}`).check();
    await expect(box).toBeVisible();
    await expect(page.locator('#inq-project_updates')).not.toBeChecked();

    const drawnAt = Date.now();
    const email = `donate-follow-${tag}@example.org`;
    await page.locator('input[name="ways"]').first().check();
    await page.locator('#inq-name').fill('Donate Follower');
    await page.locator('#inq-email').fill(email);
    await page.locator('#inq-country').selectOption('US');
    await page.locator('#inq-state').selectOption('UT');
    const range = page.locator('#inq-giving_range');
    if (await range.isVisible()) await range.selectOption({ label: 'Prefer not to say' });
    await page.locator('#inq-message').fill(`Sponsoring the tank ${tag}.`);
    await page.locator('#inq-project_updates').check();
    await page.locator('#inq-consent').check();
    const wait = 3_500 - (Date.now() - drawnAt);
    if (wait > 0) await page.waitForTimeout(wait);
    await Promise.all([page.waitForEvent('load'), page.locator('#inquiry-form button[type="submit"]').click()]);
    const rows = await query(
      `select i.project_updates_opt_in, i.project_id, f.project_id as followed from inquiries i join crm_contacts c on c.id = i.contact_id
         left join project_followers f on f.contact_id = c.id and f.stopped_at is null
        where c.email = $1`,
      [email],
    );
    expect(rows).toEqual([{ project_updates_opt_in: true, project_id: real.id, followed: real.id }]);
  });
});
