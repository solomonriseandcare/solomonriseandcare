// Final polish, foundation F7 and F9's layout seams: the CMS words the lanes build on
// (email categories and their unsubscribe lines, the new templates, the unsubscribe
// pages, the share section and page, the footer account link, the generic key-figure
// labels, the Home outro note, the project-updates box, the founders list) and the
// public layouts' brand-token link and empty partials.

// Set-up: one database (plain seed, CMS registry synced) and the app, used only by the
// last group to render two public pages. Most tests read the registry declarations
// and the email template list directly. They pin exact default wording on purpose:
// these sentences carry promises (who can stop which email, what the share buttons can
// and cannot do), so a change to them should be a conscious one.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';

const { db, request } = await createTestApp();
const cms = await import('../../src/services/cms.js');
const { REGISTRY, REGISTRY_BY_KEY, LISTS_BY_KEY } = await import('../../src/content/registry.js');
const emails = await import('../../src/content/pages/emails.js');
const { SHARE_PLATFORMS } = await import('../../src/content/pages/share.js');
const { registryCoverage } = await import('../../src/services/website-editor.js');
const { findTokenProblems } = await import('../../public/js/admin/email-tokens.js');

const def = (key) => {
  const b = REGISTRY_BY_KEY.get(key);
  assert.ok(b, `${key} is declared`);
  return b.default;
};

before(async () => {
  await cms.syncRegistry();
});

// Each email template belongs to exactly one category, and each category has one line
// after the footer. Only news, project updates and automatic emails get one-click
// unsubscribe; service and account emails say why they cannot be stopped. The lines
// live on the Emails page so a Website editor cannot edit them (editor-guards.test.js).
describe('email categories (design D5)', () => {
  // D5's list, word for word.
  const D5 = {
    news: ['quarterly_report'],
    project_updates: ['project_update'],
    automatic: ['inquiry_auto_reply', 'applicant_confirmation', 'submission_confirmation'],
    service: ['applicant_decision', 'milestone_report_due', 'progress_report_reviewed', 'portal_link'],
    staff: ['inquiry_notification', 'overdue_digest', 'field_help_notification', 'entries_to_review', 'application_notification'],
    personal: ['crm_reply', 'field_help_reply'],
    account: ['staff_invite', 'sign_in_alert', 'lockout_alert', 'lockout_alert_admin', 'wrong_code_alert', 'wrong_code_alert_admin'],
  };

  test('every template has the category D5 gives it', () => {
    const got = {};
    for (const t of emails.templates) {
      assert.ok(emails.EMAIL_CATEGORIES.includes(t.category), `${t.key}: "${t.category}" is a category`);
      (got[t.category] ??= []).push(t.key);
    }
    for (const c of emails.EMAIL_CATEGORIES) assert.deepEqual((got[c] ?? []).sort(), [...D5[c]].sort(), c);
    assert.deepEqual([...emails.ONE_CLICK_CATEGORIES].sort(), ['automatic', 'news', 'project_updates']);
  });

  test('one unsubscribe line per category (and the team inbox); a link only where the email can be stopped', () => {
    assert.deepEqual(Object.keys(emails.UNSUBSCRIBE_LINES).sort(), [...emails.EMAIL_CATEGORIES, 'team_inbox'].sort());
    assert.equal(emails.UNSUBSCRIBE_LINES.automatic, 'emails.common.unsubscribe');
    for (const [name, key] of Object.entries(emails.UNSUBSCRIBE_LINES)) {
      const b = REGISTRY_BY_KEY.get(key);
      assert.ok(b, key);
      assert.equal(b.page, 'Emails', `${key} is edited with the emails, never by a Website editor`);
      assert.equal(b.section, 'Every email');
      assert.equal(b.required, true);
      const hasLink = b.default.includes('{unsubscribe_link}');
      assert.equal(hasLink, ['news', 'project_updates', 'automatic', 'staff', 'personal'].includes(name), `${key}: link or not`);
      if (hasLink) assert.match(b.help, /never lost/, `${key}: the help says the link can't be removed`);
    }
    assert.match(def(emails.UNSUBSCRIBE_LINES.staff), /\{settings_link\}/);
    assert.match(def(emails.UNSUBSCRIBE_LINES.team_inbox), /Settings → Organization: \{settings_link\}$/);
    assert.match(def(emails.UNSUBSCRIBE_LINES.project_updates), /\{project\}/);
    assert.equal(def(emails.UNSUBSCRIBE_LINES.personal), 'Stop automatic emails from SRCA: {unsubscribe_link}');
    assert.equal(
      def(emails.UNSUBSCRIBE_LINES.service),
      'This email is about your application to SRCA’s University board, so it is sent even if you stopped other emails. To stop it, reply to this email.',
    );
    assert.equal(def(emails.UNSUBSCRIBE_LINES.account), 'This is a security email for SRCA staff and can’t be turned off.');
  });
});

// Each new template's default words use exactly the tokens it declares (the same check
// the Automatic emails editor runs while staff type).
describe('the new templates', () => {
  const NEW = ['lockout_alert', 'lockout_alert_admin', 'wrong_code_alert', 'wrong_code_alert_admin', 'project_update', 'quarterly_report'];

  test('each has a subject and message whose tokens the token check accepts as they are', () => {
    for (const key of NEW) {
      const t = emails.TEMPLATES_BY_KEY.get(key);
      assert.ok(t, key);
      const words = { subject: def(`emails.${key}.subject`), body: def(`emails.${key}.body`) };
      assert.deepEqual(findTokenProblems(words, t.tokens), { unknown: [], missing: [] }, key);
    }
  });

  test('the security alerts fill {reason} from their own words', () => {
    for (const key of ['lockout_alert', 'lockout_alert_admin']) {
      assert.equal(def(`emails.${key}.word_password`), 'wrong passwords');
      assert.equal(def(`emails.${key}.word_code`), 'wrong sign-in codes');
    }
  });

  test('a project update: the first email says why it came (R12), and every line is CMS words', () => {
    assert.equal(def(emails.PROJECT_UPDATE_LINES.firstNote), 'You asked for updates on {project}. Not you? Stop with one click.');
    for (const key of Object.values(emails.PROJECT_UPDATE_LINES)) assert.equal(REGISTRY_BY_KEY.get(key).section, emails.TEMPLATES_BY_KEY.get('project_update').label);
    assert.equal(emails.TEMPLATES_BY_KEY.get('project_update').tokens.project_link.url, true);
  });

  test('a quarterly report is its own words inside the template, and a test send is marked', () => {
    assert.equal(def('emails.quarterly_report.subject'), '{subject}');
    assert.match(def('emails.quarterly_report.body'), /\{report\}/);
    assert.equal(def(emails.QUARTERLY_TEST_PREFIX_KEY), '[Test]');
  });
});

// Public wording with a rule attached: the share buttons never promise a pre-filled
// post (Instagram and TikTok cannot do it), the share text fits in a post on X with
// its link, and every registry page is still edited somewhere.
describe('public words', () => {
  test('the unsubscribe pages are emails.* words on the Emails page (design D4, D5)', () => {
    const page = REGISTRY.filter((b) => b.key.startsWith('emails.unsubscribe_page.'));
    assert.ok(page.length >= 20);
    for (const b of page) assert.equal(b.page, 'Emails', b.key);
    assert.equal(def('emails.unsubscribe_page.stop_this'), 'Stop these emails');
    assert.equal(def('emails.unsubscribe_page.stop_all'), 'Stop all news and automatic emails from SRCA');
    assert.match(def('emails.unsubscribe_page.still_sent'), /University board application.*security emails for SRCA staff/);
    assert.match(def('emails.unsubscribe_page.invalid_reply'), /reply to any of our emails with the word “unsubscribe”/);
  });

  test('the share section and page (R41): the heading, a button per platform, the honest lines', () => {
    assert.equal(def('global.share.heading'), 'Help for free: share our message');
    assert.deepEqual(SHARE_PLATFORMS, ['facebook', 'whatsapp', 'instagram', 'tiktok', 'x', 'linkedin'], 'Julian added LinkedIn (R41)');
    for (const p of SHARE_PLATFORMS) assert.ok(def(`global.share.${p}`));
    assert.equal(def('global.share.facebook_note'), 'Facebook adds the picture and title; write your own words or paste the caption.');
    assert.equal(def('global.share.linkedin_note'), 'LinkedIn adds the picture and title; write your own words or paste the caption.');
    // The share page's own words are on its Website editor view; the footer's stay on Everywhere.
    assert.equal(REGISTRY_BY_KEY.get('share.how.linkedin').page, 'Share page');
    assert.equal(REGISTRY_BY_KEY.get('global.share.linkedin').page, 'Everywhere');
    assert.equal(def('global.share.caption_copied'), 'Caption copied: paste it in your post. Instagram and TikTok don’t let websites fill in a post for you.');
    assert.match(def('share.how.instagram'), /doesn’t let websites fill in a post/);
    assert.match(def('share.how.tiktok'), /doesn’t let websites fill in a post/);
    // No button promises a pre-filled post.
    for (const key of [...SHARE_PLATFORMS.map((p) => `global.share.${p}`), 'global.share.copy_link', 'global.share.download_flyer', 'global.share.copy_caption']) {
      assert.doesNotMatch(def(key), /post|fill/i, key);
    }
    // X counts the link as 23 characters: the words, a space and the link fit in 280.
    assert.ok(REGISTRY_BY_KEY.get('global.share.text').maxLength + 1 + 23 <= 280);
  });

  test('the account link is a Footer label, "Staff sign in" by default (R37)', () => {
    for (const k of ['login', 'admin', 'field_app']) assert.equal(REGISTRY_BY_KEY.get(`global.nav.${k}`).section, 'Footer', k);
    assert.equal(def('global.nav.login'), 'Staff sign in');
  });

  test('the key figures say only which figure they are (R32); the date line is the shared one', () => {
    ['education', 'water', 'jobs'].forEach((slot, i) => {
      const b = REGISTRY_BY_KEY.get(`impact.figures.${slot}`);
      assert.equal(b.label, `Words under figure ${i + 1}`);
      assert.doesNotMatch(b.help, /people served|Wash stations|employees/i, 'the help names no indicator');
    });
    assert.equal(def('impact.results.as_of'), 'As of {date}');
  });

  test('the Home outro explains the Example badge (D7) and the project box names the project (R10)', () => {
    assert.equal(def('home.outro.example_note'), 'Projects marked Example are samples, not real SRCA work.');
    assert.equal(def('forms.inquiry.project_updates'), 'Email me updates on {project}');
  });

  test('every registry page is still edited somewhere (Website editor or Automatic emails)', () => {
    assert.deepEqual(registryCoverage(), []);
  });
});

// The founders are a CMS list with two default items, created once by the first sync.
describe('the founders list (R57)', () => {
  test('declared with the two founders as its first items; no block sits under it', () => {
    const list = LISTS_BY_KEY.get('about.founders.items');
    assert.ok(list);
    assert.deepEqual(list.defaultItems.map((i) => [i.name, i.role]), [['Corey Lindley', 'Co-founder'], ['Janis Lindley', 'Co-founder']]);
    assert.deepEqual(list.defaultItems.map((i) => i.photo.src), ['/img/about/corey-lindley.jpg', '/img/about/janis-lindley.jpg']);
    assert.ok(!REGISTRY.some((b) => b.key.startsWith('about.founders.items.')));
    // The fixed cards stay until About draws the list (web, R57).
    assert.equal(def('about.founders.corey.name'), 'Corey Lindley');
  });

  test('the first sync creates it with both founders published', async () => {
    const rows = await db('content_blocks as b')
      .join('content_versions as v', 'v.id', 'b.published_version_id')
      .where('b.key', 'like', 'about.founders.items.%.name')
      .orderBy('b.id')
      .pluck('v.text_value');
    assert.deepEqual(rows, ['Corey Lindley', 'Janis Lindley']);
    const items = await db('content_list_items as i').join('content_lists as l', 'l.id', 'i.list_id').where('l.key', 'about.founders.items').pluck('i.status');
    assert.deepEqual(items, ['published', 'published']);
  });
});

// Stylesheet order matters: tokens.css must come after site.css (the brand colours win)
// and before the accent sheet (the owner's accent wins over the default).
describe('layouts (D12, F9)', () => {
  const sheets = (html) => parse(html).querySelectorAll('head link[rel="stylesheet"]').map((l) => l.getAttribute('href').split('?')[0]);

  for (const [layout, path] of [['public', '/about'], ['bare', '/login']]) {
    test(`${layout}: tokens.css comes after site.css and before the accent sheet, and loads`, async () => {
      const res = await request.get(path).expect(200);
      const hrefs = sheets(res.text);
      const at = (re) => hrefs.findIndex((h) => re.test(h));
      assert.ok(at(/^\/css\/site\.css$/) >= 0, hrefs.join(' '));
      assert.equal(at(/^\/css\/tokens\.css$/), at(/^\/css\/site\.css$/) + 1, hrefs.join(' '));
      assert.equal(at(/^\/brand/), at(/^\/css\/tokens\.css$/) + 1, hrefs.join(' '));
      await request.get('/css/tokens.css').expect(200);
    });
  }

  // Foundation request 10 (web, R41): the share section now renders between the
  // call-to-action band and the small links.
  test('the share section sits between the call-to-action band and the small links', async () => {
    const doc = parse((await request.get('/about').expect(200)).text);
    const footer = doc.querySelector('footer.site-footer');
    assert.equal(footer.childNodes.filter((n) => n.nodeType === 1).map((n) => n.getAttribute('class')).join(' | '), 'site-footer__cta | site-footer__share share | site-footer__base');
  });
});
