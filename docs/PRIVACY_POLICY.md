# Privacy policy: Draft for SRCA review

**Status: Draft for SRCA review.** This draft was written by the build team from what
the website actually does. It is not legal advice, and it states no legal fact about
SRCA (its registration, the laws that apply to it, or a named privacy officer) because
only SRCA can supply those. SRCA should review it, ideally with advice, before launch.

The public page `/privacy` shows the **Policy text** section below. It is seeded into
the website editor from this file (block `privacy.body` in
`src/content/pages/privacy.js`), so the owner can change it in the admin under
Website → Privacy (the Website editor's page list). A test
(`tests/api/public-pages.test.js`) fails if the seeded text and this section drift
apart. The "Draft for SRCA review" line at the top of the page is its own block
(`privacy.draft_notice`): clear it once SRCA has approved the policy.

## Questions for SRCA's reviewer

1. **How long should messages and contact records be kept?** The website keeps them
   until staff delete them (Inquiries → Contacts → Delete this contact, or Data →
   Tables). Choose a period, and say it in "How long we keep it".
2. **Which privacy laws apply?** Most donors are in the United States and SRCA works in
   the Solomon Islands. The draft names no law and makes no compliance claim.
3. **Who answers privacy questions?** The draft points to the Contact page form. Name a
   person or role if SRCA prefers.
4. **Hosting and backups.** The draft says the site is hosted by Amazon Web Services in
   Sydney, Australia (the planned production region, `ap-southeast-2`), and that deleted
   information stays in the automatic daily database backups for up to 7 days (the
   planned backup setting, §15). Confirm both once the site is deployed.
5. **Newsletter.** The form records an opt-in, but SRCA has no newsletter yet. Keep or
   remove that paragraph.
6. **Staff and field app pages (since the admin redesign).** The policy speaks to
   website visitors, and every statement in it stays true for them. Two things concern
   only staff and field workers: the staff and field app pages show satellite imagery
   loaded from Esri (the map provider sees the viewer's internet address and the map
   area, never a name; DECISIONS §68), and field workers' phones hold the exact
   locations and addresses of their own projects (DECISIONS §69). The public pages
   load nothing from another company; "No tracking" says so and names Esri for the
   staff and field pages. The redesign also dropped the staff-only `srca_admin_prefs`
   cookie (staff list filters are no longer remembered), so the policy lists three
   cookies. Decide whether SRCA wants a separate note for staff and field workers.

## Policy text

**Who we are.** This website belongs to Solomon Rise & Care Association (SRCA), a
nonprofit charitable association in the Solomon Islands. To ask about this policy or
about your information, please use the form on our [Contact page](/contact).

**What we collect when you send us a message.** Our message form asks for your name,
email address and country (and your state, if you live in the United States), the
areas and kinds of support you are interested in, and your message. Depending on who
you are, it may also ask for your organization and role, your university and program,
or a giving range. Your phone number is optional. We also record which page you sent
the form from, and when.

**Why we collect it.** We use it to reply to you, to pass your message to the right
person on our team, and to keep a record of our conversation with you. We ask only for
what we need to do that.

**Your consent.** Every form has a “You may contact me about this” box, which you must
tick before sending. We send you news only if you also tick the box asking for it, and
you can ask us to stop at any time.

**Emails we send you.** When you send a form, we send you an automatic reply. If a form
is about one project and you tick "Email me updates on" that project, we email you when
there is news from it, at most once a day. Every news email, project update and automatic
email from us has a link at the bottom to stop emails like it, or all three kinds, and
your email program's own unsubscribe button works too. Our replies to your messages have
a link at the bottom to stop our automatic emails. Emails about your own application to
our University board, and security emails for SRCA staff accounts, are about your own
application or account, so they still come; to stop an application email, reply to it.

**When you ask us to stop.** We keep a scrambled form of your email address (a SHA-256
hash) on a list of addresses we must not email, so that we never email you again by
mistake, even after your other details are deleted. The list holds no names or other
details, and the scrambled form cannot simply be turned back into your address.

**Internet addresses.** When you send a form, we keep your internet (IP) address only in
a scrambled form (a salted hash) that cannot be turned back into the address. We use it
to protect our forms from spam and abuse.

**Cookies.** This website uses no advertising or analytics cookies, so it does not ask
for cookie consent. It uses up to three cookies (on the live site the first two are named
with a __Host- prefix, which tells your browser to send them only to this website):

- **srca.csrf** (essential) is set when you open a page with a form. Together with a
  code in the form, it protects the form from being sent by another website. It ends
  24 hours after you last opened a form.
- **srca.sid** (essential) keeps your session. It is set when staff sign in, and when a
  form you sent has to be shown to you again. It ends 12 hours after your last visit
  (24 hours for a form), or after 30 days for field staff using their phones, and staff
  sign in again at least once a week (field staff every 90 days).
- **srca_motion** (functional) remembers for one year whether you chose to reduce
  motion on the home page map.

**No tracking.** The public pages of this website do not load fonts, scripts or images
from other companies, and the website does not use analytics or advertising trackers.
Only the pages for SRCA staff and field staff load satellite map images from Esri,
which sees the viewer's internet address and the map area shown.

**Who can see your information.** Only SRCA staff with a staff account can see the
messages you send. Staff accounts are protected by a password and a second sign-in
step. This website does not pass your information to anyone else.

**Services we use.** This website and its database are hosted by Amazon Web Services
(AWS) in Sydney, Australia. Emails we send, such as the automatic reply to your
message, go through Amazon's email service. To help us write our quarterly report, the
public figures and the text of stories already published on our website, without names,
are sent to Anthropic to draft a quarterly report that a staff member edits. Your
messages, contact details and other personal information are never sent to Anthropic.

**How long we keep it.** We keep your messages and contact details for as long as we
need them to work with you, and you can ask us to delete them at any time. When we
delete your information, copies stay in our automatic daily backups for up to 7 days
before they are gone. Messages that our spam checks flag are set aside for staff to
check rather than deleted, so a real message is never lost. Records of the emails we
send are deleted after 180 days.

**Photos and stories.** Photos of people and personal stories appear on this website
only with the consent of everyone shown, or of a parent or guardian for a child. Each
consent records who gave it and when. If consent is withdrawn, the photo or story is
removed from the website straight away. Project locations are shown at area level only:
exact locations recorded by our field staff are seen only by our staff.

**Your choices.** You can ask us what information we hold about you, ask us to correct
or delete it, or ask us to stop sending you news. To stop emails, use the link at the
bottom of the email, where there is one, or reply to it with the word "unsubscribe". For anything
else, please use the form on our [Contact page](/contact) and tell us what you would
like us to do.

**Changes to this policy.** When this policy changes, we will update this page.

## How the website enforces this (for the reviewer)

| Statement | Where it is enforced |
|---|---|
| Consent box required on every form | Inquiry form validation and the `inquiries.consent_to_contact` check constraint (§2.6) |
| Newsletter only when ticked | `newsletter_opt_in` defaults to false and is set only from the form's box |
| IP addresses only as salted hashes | `hashIp()` in `src/services/audit.js` (SHA-256 with `IP_HASH_SALT`, §15) |
| Three cookies, no trackers | Session settings in `src/app.js`, the visitor form token in `src/middleware/csrf.js` (DECISIONS §92) and the map tour's Reduce motion choice in `public/js/map/tour.js`; `tests/api/public-pages.test.js` checks the policy's list against every cookie the responses and browser scripts set; no third-party hosts in the public pages' content security policy (§14, §15); the satellite map's host is allowed only on staff and field app pages (`src/middleware/csp.js`, DECISIONS §68; `tests/api/public-privacy-guard.test.js`) |
| Page views counted with no personal data | `page_view_counts (path, day, views)` and the row's `created_at` only: no cookie, IP address, user agent or session (`src/middleware/pageViews.js`, DECISIONS §88; `tests/api/page-views.test.js`) |
| Staff-only access, second sign-in step | Roles and MFA (§4, §15) |
| Email log deleted after 180 days | Weekly job `email_log.prune` |
| Deleted information gone from backups within 7 days | RDS automated daily backups kept for 7 days (§15 Backups, §17) |
| Spam kept, never deleted | Spam filter in the CRM (§15) |
| Consent before photos and stories; withdrawal removes them | `v_media_public_usable`, `listPublicStories()` and the withdrawal cascade (§2.5, §9.9) |
| Area-level public locations | Coordinates rounded to 2 decimals (§2.7); a project's exact spot and address are staff-only columns from which a database trigger derives the rounded public point, and no public view, page, API or download reads them (DECISIONS §69; `tests/api/public-privacy-guard.test.js`) |

### Note for the build team: deletions and the activity history

The activity history (`audit_log`) is append-only at the database level (§15): once a
row is written, not even an administrator can change or remove it. "You can ask us to
delete them" and the 7-day backup sentence therefore only hold if nothing copies the
person's details into that history. The website keeps to that rule for CRM records,
contacts, inquiries and timeline notes, and, when they are deleted, for email records
and university applications:

- **Deleting** one on Data → Tables (§9.14) or in Inquiries → Contacts (Delete this
  contact, admins, with a fresh sign-in code) records which rows went (table and id, or
  the counts), never their contents (`data.delete`, `crm.record_delete`, and
  `crm.contact_delete` in older rows). The same holds for a record of an email we
  sent (`email_log`: the kind of email, its status and what it was about are kept; the
  address, subject and any error text are not) and for a university application (its
  problem, record, contact, status, project and kind, application or submission; not
  the team's or advisor's names or the proposal). The delete form asks staff not to
  name the person in the reason, which is kept for good.
- **Adding or changing** one records which fields were set or changed, by name, and
  keeps the values only of fields that say nothing about the person: status, kind
  (person or organization), relationship type, owner, flags such as "suspected spam" or
  "wants the newsletter", links to other rows, and times (`data.create`, `data.update`,
  `crm.record_update`, `crm.contact_update`; `crm.partner_update` only in rows written
  before the redesign removed the partner listing). A contact's emails and phone numbers
  (`crm_contact_emails`, `crm_contact_phones`) are recorded by name only, and a merge
  (`crm.merge`) records the two contacts' ids and how many rows moved. A name, email
  address, phone number, role, country or state, giving range, message, organization,
  public partner name or website, or the text of a note is recorded only as "changed".
  The list of fields whose values may be kept is `AUDIT_VALUE_COLUMNS` in
  `src/services/crm.js`; a field added later is recorded by name only until it is
  listed there.

Tests: `tests/api/data-screen.test.js` and `tests/api/crm.test.js` ("the activity
history names what changed, never the person's details").

Two things outside the activity history still hold a person's details after their CRM
record is deleted, and the policy already covers both: the email log keeps the
recipient's address for 180 days ("Records of the emails we send are deleted after 180
days"), and the daily backups keep everything for up to 7 days. If SRCA decides to keep
personal details in the activity history after all, this policy must say so in "How
long we keep it" before launch.
