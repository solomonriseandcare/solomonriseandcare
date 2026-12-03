// The University project board end to end (§9.10, §19 phase 7 check: "an E2E run from
// application through decision to a progress report passes"):
//
//   1. A visitor applies on their phone to an example open problem, with a PDF
//      proposal. The application creates a university CRM record and contact, and the
//      confirmation email with the private-page ("portal") link is logged; the link
//      opens the application.
//   2. A reviewer (an admin account since R23) scores it on every criterion of the
//      problem's scoring guide; the weighted score appears once that review is
//      submitted.
//   3. A second reviewer declares a conflict of interest: the page stops offering the
//      scoring form, the server refuses a score sent anyway (§4 note 2), and the
//      weighted score is unchanged.
//   4. An admin approves it with a note and adds two milestones. The first is due
//      within 14 days, so saving it moves it to "report due" through the daily job's
//      own function (§12) and the team is emailed; the second stays planned.
//   5. The applicant opens the newest link: the decision, the note and both
//      milestones with their due dates, amounts and states. Links that later emails
//      replaced no longer work. They send the due milestone's progress report with a
//      PDF and a phone photo (whose location data the page strips before upload).
//   6. The admin accepts the report: the milestone is approved, nothing is released
//      yet, and the team's page says so.
//
// Every step goes through the real pages; the database is only read, to check what
// was stored. The applicant follows links from their email: email_log says the email
// went out and the run's server log holds its text (helpers/email.js).
//
// It is also where the applicant's pages get their axe scans (§16, §21.2: every public
// page, zero serious or critical violations). a11y-public.spec.js finds pages by
// following the site's links, and nothing links to a private page, a link that no
// longer works, or a form sent back with errors; this run is the only one that holds
// a working link. Scanned on the phone, as the applicant uses them: the application
// form with its errors (as the page's script shows them, and as the server sends them
// back), the private page with a report form, a report sent back, and the page for a
// link that no longer works.
//
// Set-up: the phone project (Pixel 7) for the applicant, who never signs in (the
// private-page link is their only key); desktop staff contexts for two reviewer
// accounts made here (reviewer1, reviewer2) and the run's admin. Every staff browser is
// pushed onto `sessions` and closed in `finally`. One long test in named steps, because
// each step needs what the one before made (the application, its scores, its
// milestones, its report).

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { testUser } from './helpers/auth.js';
import { addAccount } from './helpers/accounts.js';
import { staffSession } from './helpers/admin.js';
import { seriousViolations } from './helpers/axe.js';
import { query, closeDb } from './helpers/db.js';
import { loggedEmail, portalPathIn } from './helpers/email.js';
import { addDays, siteDay } from './helpers/site.js';

test.afterAll(closeDb);

const SUBMIT_TIMEOUT_MS = 20_000;
// §15: a form sent less than 3 s after it was drawn is treated as spam (same thank-you,
// nothing stored), so the visitor takes at least this long, as a person would.
const HUMAN_FILL_MS = 3_500;
// A phone camera's original: a JPEG carrying GPS coordinates in its EXIF block.
const EXIF_GPS_PHOTO = readFileSync(new URL('../fixtures/photo-exif-gps.jpg', import.meta.url));
// The EXIF header's signature, searched for in the stored photo's bytes to prove the
// location data was stripped.
const EXIF_MARK = Buffer.from('Exif\0\0', 'latin1');

/**
 * A one-page PDF built in code, so the repository holds no document and each run's
 * proposal is its own file. Only its first bytes matter to the server (%PDF-, §15
 * magic-byte check); the rest makes it a file a PDF reader opens.
 * @param {string} line printable ASCII without parentheses or backslashes
 */
function onePagePdf(line) {
  const content = `BT /F1 16 Tf 72 720 Td (${line}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

/**
 * Submit a form and wait for the page the server answers with. Success on these pages
 * is always a redirect (303) to `to`; a refusal draws the form again (4xx) or sends the
 * visitor back to it, and is reported with what the page says rather than as a timeout.
 * Waits for the document to change, not for an address: several forms redirect back
 * to the page they are on.
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} button
 * @param {{to: string, what: string}} expected `to` is the path the 303 must lead to
 */
async function submitForm(page, button, { to, what }) {
  const navigated = page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame(), timeout: SUBMIT_TIMEOUT_MS });
  const posted = page.waitForResponse((r) => r.request().method() === 'POST' && r.request().isNavigationRequest(), { timeout: SUBMIT_TIMEOUT_MS });
  await button.click();
  const res = await posted;
  await navigated;
  await page.waitForLoadState();
  const location = res.status() === 303 ? new URL(res.headers().location, page.url()).pathname : null;
  if (location !== to) {
    const said = (await page.locator('.toast--error .toast__text, .notice--error, .field__error').allInnerTexts().catch(() => []))
      .map((t) => t.trim())
      .filter(Boolean)
      .join(' | ');
    throw new Error(`${what} did not go through: the server answered ${res.status()}${location ? ` and sent the browser to ${location}` : ''}${said ? `, saying "${said}"` : ''}.`);
  }
  // A staff action that redirects can still carry a refusal in its toast.
  await expect(page.locator('.toast--error'), `${what}: no error message`).toHaveCount(0);
}

/**
 * Post `fields` straight to a form's own address with the page's session, and expect
 * the server to send the visitor back to the form at `back`. Both forms here are
 * uploads, so their CSRF token rides in the action address (middleware/csrf.js). The
 * page's script, and the browser's required-field checks, would otherwise stop an
 * incomplete form before the server ever answers; the page the server sends back is
 * what a visitor without JavaScript sees (§6.3), and only this way can it be scanned.
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} form
 * @param {Record<string, string>} fields
 * @param {{back: string, baseURL: string}} expected
 */
async function postPastTheScript(page, form, fields, { back, baseURL }) {
  const action = await form.getAttribute('action');
  const res = await page.request.post(action, { multipart: fields, headers: { Origin: baseURL }, maxRedirects: 0 });
  expect(res.status(), 'the server sends the form back (a 429 means the run used up the form rate limit)').toBe(303);
  expect(new URL(res.headers().location, baseURL).pathname, 'back to the same form').toBe(back);
}

/** One review's weighted score in percent (§9.10): each score as a share of its maximum, weighted. */
const weightedPct = (scored) => {
  const weights = scored.reduce((sum, c) => sum + c.weight, 0);
  return (scored.reduce((sum, c) => sum + (c.weight * c.score) / c.max_score, 0) / weights) * 100;
};

test('a team applies with a PDF, is scored, approved with milestones, reports from its private page, and the report is accepted', async ({ page, browser, baseURL }) => {
  test.setTimeout(3 * 60_000);
  // The visitor's pages must run clean: no script errors, no CSP refusals (§15). A link
  // that no longer works answers 410 by design; Chromium logs that load as an error.
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/status of 410/.test(m.text())) pageErrors.push(m.text());
  });

  const tag = randomBytes(3).toString('hex');
  // Obvious test data, never a real person or university (§2.1); unique per run so
  // the CRM match is this run's own.
  const applicant = {
    name: 'Test Applicant',
    email: `e2e-applicant-${tag}@example.org`,
    team: `Example test team ${tag}`,
    university: `Example Test University ${tag}`,
    program: 'Information Systems (test data)',
    summary: `Example proposal ${tag}: interview the people who would keep the records, build a paper-and-phone version with them, test it for a month and write a one-page guide. (Test data.)`,
  };
  const decisionNote = `Approved in an end-to-end test (${tag}). Please send a short report for each milestone.`;
  const reportBody = `Example progress report ${tag}: the first version was tried twice and changed once after feedback. (Test data.)`;

  const [{ today }] = await query('select srca_today()::text as today');
  // Any example problem taking applications today that has a scoring guide: the
  // demo seed's two qualify (db/seed-demo.sql, phase 7); the spec doesn't name one.
  const [problem] = await query(
    `select p.id, p.slug, p.title
       from open_problems p
      where p.is_example and p.status = 'open'
        and p.applications_open_at <= now() and p.applications_close_at > now()
        and exists (select 1 from rubric_criteria rc where rc.problem_id = p.id)
      order by p.id
      limit 1`,
  );
  expect(problem, 'the demo seed has an example problem open for applications, with a scoring guide').toBeTruthy();
  const criteria = await query('select id, name, weight::float8 as weight, max_score from rubric_criteria where problem_id = $1 order by sort_order, id', [problem.id]);
  // Different scores per criterion, so a weighting mistake would show in the result.
  const scored = criteria.map((c, i) => ({ ...c, score: Math.max(0, c.max_score - 1 - (i % 3)) }));

  const sessions = [];
  try {
    const applyPath = `/get-involved/universities/apply/${problem.slug}`;
    await test.step('the application form passes axe with its errors shown, by the page and as the server sends it back', async () => {
      await page.goto(applyPath);
      const form = page.locator('#apply-form');
      // With the script: Send on an empty form lists every problem and posts nothing.
      await form.locator('button[type="submit"]').click();
      await expect(form.locator('#apply-errors')).toBeVisible();
      await expect(form.locator('#apply-errors')).toBeFocused();
      expect(await seriousViolations(page), 'the errors as the page shows them').toEqual([]);

      // Without it. No email in the post, so only the per-IP form limit counts it (one
      // of five an hour, rateLimits.js), never the applicant's own address below.
      const countApplications = async () => (await query('select count(*)::int as n from applications where problem_id = $1', [problem.id]))[0].n;
      const before = await countApplications();
      await postPastTheScript(page, form, { name: '' }, { back: applyPath, baseURL });
      expect(await countApplications(), 'a form sent back stores nothing').toBe(before);
      await page.goto(applyPath);
      // data-error-link is on the server's list only (the script builds plain links),
      // and a fresh page shows the script's list only after a Send.
      await expect(form.locator('#apply-errors [data-error-link="proposal"]')).toBeVisible();
      await expect(form.locator('#app-name')).toHaveAttribute('aria-invalid', 'true');
      expect(await seriousViolations(page), 'the errors as the server sends them back').toEqual([]);
    });

    let app;
    await test.step('a visitor applies to the example problem with a PDF proposal', async () => {
      await page.goto('/get-involved/universities');
      const card = page.locator(`article[data-cms-source="open_problem:${problem.id}"]`);
      await expect(card.locator('[data-cms-key="global.example_badge"]'), 'example problems carry the Example badge (§2.3)').toBeVisible();
      await card.locator('[data-cms-key="universities.problems.apply"]').click();
      await expect(page).toHaveURL((url) => url.pathname === `/get-involved/universities/apply/${problem.slug}`);
      const drawnAt = Date.now();

      const form = page.locator('#apply-form');
      await form.locator('#app-name').fill(applicant.name);
      await form.locator('#app-email').fill(applicant.email);
      await form.locator('#app-team_name').fill(applicant.team);
      await form.locator('#app-university').fill(applicant.university);
      await form.locator('#app-program').fill(applicant.program);
      await form.locator('#app-team_size').fill('4');
      await form.locator('#app-country').selectOption('US');
      // The state is asked for US universities only (the same rule as the inquiry form).
      await expect(form.locator('#app-state')).toBeVisible();
      await form.locator('#app-state').selectOption('UT');
      await form.locator('#app-proposal_summary').fill(applicant.summary);
      await form.locator('#app-requested_amount').fill('1,500');
      await form.locator('#app-proposed_start').fill(addDays(today, 30));
      await form.locator('#app-proposed_end').fill(addDays(today, 120));
      await form.locator('#app-proposal').setInputFiles({ name: `proposal-${tag}.pdf`, mimeType: 'application/pdf', buffer: onePagePdf(`Example proposal ${tag} - test data`) });
      await form.locator('#app-consent').check();

      const early = HUMAN_FILL_MS - (Date.now() - drawnAt);
      if (early > 0) await page.waitForTimeout(early);
      await submitForm(page, form.locator('button[type="submit"]'), { to: '/get-involved/universities', what: 'The application' });
      await expect(page.locator('.flash[data-cms-key="universities.apply.success"]')).toBeVisible();

      [app] = await query(
        `select a.id, a.status, a.is_example, a.team_size, a.requested_amount_usd::float8 as requested,
                r.relationship_type, r.record_kind, c.email::text as email, c.name as contact_name
           from applications a
           join crm_records r on r.id = a.record_id
           join crm_contacts c on c.id = a.contact_id
          where a.problem_id = $1 and a.team_name = $2`,
        [problem.id, applicant.team],
      );
      expect(app, 'the application was stored (a too-fast or flagged send is not)').toBeTruthy();
      // §9.10: the application creates (or matches) a university CRM record and contact;
      // an application to an example problem is example data (§2.3).
      expect(app).toMatchObject({ status: 'submitted', is_example: true, team_size: 4, requested: 1500, relationship_type: 'university', email: applicant.email, contact_name: applicant.name });
      const files = await query('select m.mime_type, m.keep_internal from application_files f join media m on m.id = f.media_id where f.application_id = $1', [app.id]);
      expect(files, 'the PDF is kept, private to staff').toEqual([{ mime_type: 'application/pdf', keep_internal: true }]);
    });

    let confirmationPath;
    await test.step('the confirmation email is logged with the portal link, and the link opens the application', async () => {
      const mail = await loggedEmail({ templateKey: 'applicant_confirmation', relatedType: 'application', relatedId: app.id });
      expect(mail.row).toMatchObject({ to_email: applicant.email, status: 'logged' });
      confirmationPath = portalPathIn(mail.text);
      expect(mail.text, 'the email carries the full address of the private page').toContain(`${baseURL}${confirmationPath}`);

      await page.goto(confirmationPath);
      await expect(page.locator('[data-cms-key="universities.portal.status.submitted"]')).toBeVisible();
      await expect(page.getByText(applicant.team, { exact: true })).toBeVisible();
      await expect(page.locator('[data-cms-key="global.example_badge"]').first()).toBeVisible();
    });

    const reviewPage = `/admin/board/applications/${app.id}`;
    const expectedPct = weightedPct(scored);
    await test.step('a reviewer scores every criterion and the weighted score appears', async () => {
      // R23: the board's reviewers are admins (board.score); the Website editor opens only the Website.
      addAccount('reviewer1', { roles: ['admin'], displayName: 'Test First Reviewer' });
      const editor = await staffSession(browser, 'reviewer1', { baseURL });
      sessions.push(editor);
      // Final polish R28: the board opens on Open problems (the Applications list is
      // gone), and the application is reached from its problem's own list.
      await editor.page.goto('/admin/board');
      await expect(editor.page).toHaveURL(/\/admin\/board\/problems$/);
      await Promise.all([
        editor.page.waitForURL(new RegExp(`/admin/board/problems/${problem.id}#applications$`)),
        editor.page.locator(`tr[data-problem-id="${problem.id}"] [data-applications-link]`).click(),
      ]);
      const listed = editor.page.locator(`#applications tr[data-application-id="${app.id}"]`);
      await expect(listed).toContainText(applicant.team);
      await expect(listed.locator('[data-waiting-for-you]')).toBeVisible();
      await Promise.all([editor.page.waitForURL(new RegExp(`${reviewPage}$`)), listed.getByRole('link', { name: applicant.team }).click()]);
      await expect(editor.page.locator('[data-weighted-score]'), 'no weighted score before a submitted review').not.toContainText('%');
      const form = editor.page.locator('form[data-review-form]');
      for (const c of scored) {
        await form.locator(`#score-${c.id}`).fill(String(c.score));
        await form.locator(`#comment-${c.id}`).fill(`Test comment on ${c.name}.`);
      }
      await form.locator('#recommendation-fund').check();
      await form.locator('#overall-comment').fill('A clear plan (test review).');
      await submitForm(editor.page, form.locator('button[value="submit"]'), { to: reviewPage, what: 'The editor’s review' });

      const shown = editor.page.locator('[data-weighted-score]');
      await expect(shown).toContainText('from 1 submitted review');
      const pct = Number((await shown.locator('.score-figure').innerText()).replace('%', ''));
      expect(pct, 'the weighted average of the criteria, to one decimal').toBeCloseTo(expectedPct, 1);
    });

    await test.step('a second reviewer declares a conflict of interest and cannot score', async () => {
      addAccount('reviewer2', { roles: ['admin'], displayName: 'Test Second Reviewer' });
      const second = await staffSession(browser, 'reviewer2', { baseURL });
      sessions.push(second);
      await second.page.goto(reviewPage);
      await expect(second.page.locator('form[data-review-form]'), 'a reviewer without a conflict is offered the scoring form').toBeVisible();
      const conflictForm = second.page.locator('form[data-conflict-form]');
      await conflictForm.locator('#conflict').check();
      await submitForm(second.page, conflictForm.locator('button[type="submit"]'), { to: reviewPage, what: 'Declaring the conflict of interest' });

      await expect(second.page.locator('#your-review .notice--warning')).toContainText('conflict of interest');
      await expect(second.page.locator('form[data-review-form]'), 'no scoring form once the conflict is declared').toHaveCount(0);
      await expect(second.page.locator('#reviews')).toContainText('Test Second Reviewer (you): declared a conflict of interest');

      // The page only hides the form; the server must refuse a score sent anyway.
      const csrf = await conflictForm.locator('input[name="_csrf"]').inputValue();
      const refused = await second.page.request.post(`${reviewPage}/review`, {
        form: { _csrf: csrf, intent: 'submit', recommendation: 'decline', ...Object.fromEntries(scored.map((c) => [`score_${c.id}`, '0'])) },
        headers: { Origin: baseURL },
        maxRedirects: 0,
      });
      expect(refused.status(), 'a score from someone who declared a conflict is refused').toBe(403);
      // A refused CSRF token is a 403 too, on the "form expired" page: this one must be
      // the application page refusing the score.
      expect(await refused.text()).toContain('You declared a conflict of interest, so you can’t score this application.');

      const reviews = await query(
        `select ar.reviewer_id, ar.conflict_of_interest, ar.submitted_at is not null as submitted,
                (select count(*) from review_scores rs where rs.review_id = ar.id) as scores
           from application_reviews ar
          where ar.application_id = $1
          order by ar.id`,
        [app.id],
      );
      expect(reviews).toEqual([
        { reviewer_id: testUser('reviewer1').id, conflict_of_interest: false, submitted: true, scores: scored.length },
        { reviewer_id: testUser('reviewer2').id, conflict_of_interest: true, submitted: false, scores: 0 },
      ]);
      await second.page.reload();
      const pct = Number((await second.page.locator('[data-weighted-score] .score-figure').innerText()).replace('%', ''));
      expect(pct, 'the conflicted reviewer adds nothing to the weighted score').toBeCloseTo(expectedPct, 1);
    });

    const milestones = [
      // Due inside the 14-day window: saving it moves it to "report due" at once.
      { title: `Example milestone one ${tag}`, description: 'First version tried with the people who would use it (test data).', dueOn: addDays(today, 10), amount: '500', amountText: '500' },
      { title: `Example milestone two ${tag}`, description: '', dueOn: addDays(today, 60), amount: '1,000', amountText: '1,000' },
    ];
    let admin;
    let decisionPath;
    await test.step('an admin approves the application with a note and adds its milestones', async () => {
      admin = await staffSession(browser, 'admin', { baseURL });
      sessions.push(admin);
      await admin.page.goto(reviewPage);
      const decision = admin.page.locator('form[data-decision-form]');
      await decision.locator('#decision-approve').check();
      await decision.locator('#decision-note').fill(decisionNote);
      await submitForm(admin.page, decision.locator('button[type="submit"]'), { to: reviewPage, what: 'The decision' });
      await expect(admin.page.locator('[data-application-status]')).toHaveAttribute('data-application-status', 'approved');

      const decided = await loggedEmail({ templateKey: 'applicant_decision', relatedType: 'application', relatedId: app.id });
      expect(decided.row).toMatchObject({ to_email: applicant.email, status: 'logged' });
      decisionPath = portalPathIn(decided.text);

      for (const m of milestones) {
        const adder = admin.page.locator('details#milestone-new');
        if ((await adder.getAttribute('open')) === null) await adder.locator('summary').click();
        await adder.locator('#milestone-new-title').fill(m.title);
        await adder.locator('#milestone-new-description').fill(m.description);
        await adder.locator('#milestone-new-due').fill(m.dueOn);
        await adder.locator('#milestone-new-amount').fill(m.amount);
        await submitForm(admin.page, adder.locator('button[type="submit"]'), { to: reviewPage, what: `Adding "${m.title}"` });
      }

      const stored = await query('select id, seq, title, due_date, amount_usd::float8 as amount, status from milestones where application_id = $1 order by seq', [app.id]);
      expect(stored.map((m) => [m.title, m.due_date, m.amount, m.status])).toEqual([
        [milestones[0].title, milestones[0].dueOn, 500, 'report_due'],
        [milestones[1].title, milestones[1].dueOn, 1000, 'planned'],
      ]);
      milestones.forEach((m, i) => Object.assign(m, { id: stored[i].id }));
      for (const m of milestones) {
        await expect(admin.page.locator(`[data-milestone-id="${m.id}"]`)).toHaveAttribute('data-milestone-status', m === milestones[0] ? 'report_due' : 'planned');
      }
      await expect(admin.page.locator('[data-total="committed"]')).toHaveText('$1,500');
      await expect(admin.page.locator('[data-total="released"]')).toHaveText('$0');
    });

    let portalPath;
    await test.step('the applicant opens the newest link and sees the decision and the milestones', async () => {
      const due = await loggedEmail({ templateKey: 'milestone_report_due', relatedType: 'milestone', relatedId: milestones[0].id });
      expect(due.row).toMatchObject({ to_email: applicant.email, status: 'logged' });
      expect(due.text).toContain(milestones[0].title);
      portalPath = portalPathIn(due.text);

      // Each email to the team carries a new link and the one before stops working
      // (services/portal.js issueToken): only a hash is stored, so a link can't be resent.
      for (const old of [confirmationPath, decisionPath]) {
        const res = await page.goto(old);
        expect(res?.status(), 'a replaced link answers "no longer works"').toBe(410);
        await expect(page.locator('[data-cms-key="universities.portal.invalid.title"]')).toBeVisible();
      }
      // Expired, replaced and unknown links all get this one page (routes/site/universities.js).
      expect(await seriousViolations(page), 'the page for a link that no longer works').toEqual([]);

      await page.goto(portalPath);
      await expect(page.locator('[data-cms-key="universities.portal.status.approved"]')).toBeVisible();
      await expect(page.locator('[data-cms-key="universities.portal.decision_heading"]')).toBeVisible();
      await expect(page.getByText(decisionNote)).toBeVisible();
      for (const m of milestones) {
        const card = page.locator(`#milestone-${m.id}`);
        await expect(card.locator('.content-card__title')).toHaveText(m.title);
        await expect(card.locator('[data-cms-key="universities.portal.milestone_due"]')).toContainText(siteDay(m.dueOn));
        await expect(card.locator('[data-cms-key="universities.portal.milestone_amount"]')).toContainText(m.amountText);
      }
      await expect(page.locator(`#milestone-${milestones[0].id} [data-cms-key="universities.portal.milestone_status.report_due"]`)).toBeVisible();
      await expect(page.locator(`#milestone-${milestones[1].id} [data-cms-key="universities.portal.milestone_status.planned"]`)).toBeVisible();
      await expect(page.locator(`#milestone-${milestones[0].id} form[data-report-form]`), 'the due milestone offers its report form').toBeVisible();
      expect(await seriousViolations(page), 'the private page with the decision, the milestones and a report form').toEqual([]);
    });

    await test.step('a progress report with its errors shown, by the page and as the server sends it back, passes axe', async () => {
      const card = page.locator(`#milestone-${milestones[0].id}`);
      const form = card.locator('form[data-report-form]');
      const summary = form.locator(`#report-${milestones[0].id}-errors`);
      await form.locator('button[type="submit"]').click();
      await expect(summary).toBeVisible();
      await expect(summary).toBeFocused();
      expect(await seriousViolations(page), 'the errors as the page shows them').toEqual([]);

      // Report posts have no rate limit; a working link is the whole permission.
      await postPastTheScript(page, form, { body: '' }, { back: portalPath, baseURL });
      const [{ n }] = await query('select count(*)::int as n from progress_reports where milestone_id = $1', [milestones[0].id]);
      expect(n, 'a report sent back stores nothing').toBe(0);
      await page.goto(portalPath);
      await expect(summary.locator('[data-error-link="body"]')).toBeVisible();
      await expect(form.locator(`#report-${milestones[0].id}-body`)).toHaveAttribute('aria-invalid', 'true');
      expect(await seriousViolations(page), 'the errors as the server sends them back').toEqual([]);
      // The messages were shown once (session-held, like the flash); the report below
      // starts from the form as the applicant first sees it.
      await page.goto(portalPath);
      await expect(summary).toBeHidden();
    });

    let report;
    await test.step('the applicant sends the due milestone’s progress report with a PDF and a photo', async () => {
      expect(EXIF_GPS_PHOTO.includes(EXIF_MARK), 'the fixture photo carries an EXIF block').toBe(true);
      const card = page.locator(`#milestone-${milestones[0].id}`);
      const form = card.locator('form[data-report-form]');
      await form.locator(`#report-${milestones[0].id}-body`).fill(reportBody);
      await form.locator(`#report-${milestones[0].id}-files`).setInputFiles([
        { name: `report-${tag}.pdf`, mimeType: 'application/pdf', buffer: onePagePdf(`Example progress report ${tag} - test data`) },
        { name: `site-photo-${tag}.jpg`, mimeType: 'image/jpeg', buffer: EXIF_GPS_PHOTO },
      ]);
      // The page redraws photos without their EXIF block before sending (§15 refuses
      // EXIF), and keeps Send disabled until that is done.
      const send = form.locator('button[type="submit"]');
      await expect(send).toBeEnabled();
      await submitForm(page, send, { to: portalPath, what: 'The progress report' });
      await expect(page.locator('.flash[data-cms-key="universities.portal.report.success"]')).toBeVisible();
      await expect(card.locator('[data-cms-key="universities.portal.milestone_status.report_submitted"]')).toBeVisible();
      await expect(card.locator('[data-cms-key="universities.portal.report.status.submitted"]')).toBeVisible();
      await expect(card.locator('form[data-report-form]'), 'one report per milestone: no second form while it waits').toHaveCount(0);

      [report] = await query('select id, status, body from progress_reports where milestone_id = $1', [milestones[0].id]);
      expect(report).toMatchObject({ status: 'submitted', body: reportBody });
      const files = await query(
        `select m.mime_type, m.keep_internal, mb.data
           from progress_report_files f
           join media m on m.id = f.media_id
           join media_blobs mb on mb.media_id = m.id
          where f.progress_report_id = $1
          order by m.mime_type`,
        [report.id],
      );
      expect(files.map((f) => [f.mime_type, f.keep_internal])).toEqual([
        ['application/pdf', true],
        ['image/jpeg', true],
      ]);
      expect(files[1].data.includes(EXIF_MARK), 'the stored photo has no EXIF block').toBe(false);
    });

    await test.step('the admin accepts the report and the milestone is approved', async () => {
      await admin.page.goto(reviewPage);
      const section = admin.page.locator(`#report-${report.id}`);
      await expect(section).toHaveAttribute('data-report-status', 'submitted');
      await expect(section).toContainText(reportBody);
      await section.locator(`#report-${report.id}-accept`).check();
      await submitForm(admin.page, section.locator('form[data-report-form] button[type="submit"]'), { to: reviewPage, what: 'Accepting the report' });

      await expect(admin.page.locator(`[data-milestone-id="${milestones[0].id}"]`)).toHaveAttribute('data-milestone-status', 'approved');
      await expect(admin.page.locator(`#report-${report.id}`)).toHaveAttribute('data-report-status', 'accepted');
      // Approved is not paid: releasing funds is a separate record (§9.10, §2.4).
      await expect(admin.page.locator('[data-total="released"]')).toHaveText('$0');

      const adminId = testUser('admin').id;
      const [milestone] = await query('select status, approved_by, approved_at is not null as has_approved_at, released_at from milestones where id = $1', [milestones[0].id]);
      expect(milestone).toEqual({ status: 'approved', approved_by: adminId, has_approved_at: true, released_at: null });
      const [reviewed] = await query('select status, reviewer_id, reviewed_at is not null as has_reviewed_at from progress_reports where id = $1', [report.id]);
      expect(reviewed).toEqual({ status: 'accepted', reviewer_id: adminId, has_reviewed_at: true });
      const [second] = await query('select status from milestones where id = $1', [milestones[1].id]);
      expect(second.status, 'the other milestone is untouched').toBe('planned');
    });

    await test.step('the team’s page shows the report accepted', async () => {
      const mail = await loggedEmail({ templateKey: 'progress_report_reviewed', relatedType: 'progress_report', relatedId: report.id });
      expect(mail.row).toMatchObject({ to_email: applicant.email, status: 'logged' });
      await page.goto(portalPathIn(mail.text));
      const card = page.locator(`#milestone-${milestones[0].id}`);
      await expect(card.locator('[data-cms-key="universities.portal.milestone_status.approved"]')).toBeVisible();
      await expect(card.locator('[data-cms-key="universities.portal.report.status.accepted"]')).toBeVisible();
      await expect(card.locator('form[data-report-form]')).toHaveCount(0);
    });

    expect(pageErrors, 'no script errors or CSP refusals on the visitor’s pages').toEqual([]);
  } finally {
    for (const s of sessions) await s.close();
  }
});
