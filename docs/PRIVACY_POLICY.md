# Privacy policy: Draft for SRCA review

**Status: Draft for SRCA review.** This draft was written by the build team from what
the website actually does. It is not legal advice, and it states no legal fact about
SRCA (its registration, the laws that apply to it, or a named privacy officer) because
only SRCA can supply those. SRCA should review it, ideally with advice, before launch.

The public page `/privacy` shows the **Policy text** section below. It is seeded into
the website editor from this file (block `privacy.body` in
`src/content/pages/privacy.js`), so the owner can change it in the admin under
Website → All text & images → Privacy policy. A test
(`tests/api/public-pages.test.js`) fails if the seeded text and this section drift
apart. The "Draft for SRCA review" line at the top of the page is its own block
(`privacy.draft_notice`): clear it once SRCA has approved the policy.

## Questions for SRCA's reviewer

1. **How long should messages and contact records be kept?** The website keeps them
   until staff delete them (Admin → Data). Choose a period, and say it in "How long we
   keep it".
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

**Your consent.** Every form has a "You may contact me about this" box, which you must
tick before sending. We send you news only if you also tick the box asking for it, and
you can ask us to stop at any time.

**Internet addresses.** When you send a form, we keep your internet (IP) address only in
a scrambled form (a salted hash) that cannot be turned back into the address. We use it
to protect our forms from spam and abuse.

**Cookies.** This website uses no advertising or analytics cookies, so it does not ask
for cookie consent. It uses up to three cookies:

- **srca.sid** (essential) keeps your session. It is set when you open a page with a
  form, where it holds the security code that protects the form, and when staff sign
  in. It ends 12 hours after your last visit, or after 30 days for field staff using
  their phones.
- **srca_admin_prefs** (functional, staff only) remembers list filters in the staff
  area for 180 days.
- **srca_motion** (functional) remembers for one year whether you chose to reduce
  motion on the home page map.

**No tracking.** This website does not load fonts, scripts or images from other
companies, and it does not use analytics or advertising trackers.

**Who can see your information.** Only SRCA staff with a staff account can see the
messages you send. Staff accounts are protected by a password and a second sign-in
step. This website does not pass your information to anyone else.

**Services we use.** This website and its database are hosted by Amazon Web Services
(AWS) in Sydney, Australia. Emails we send, such as the automatic reply to your
message, go through Amazon's email service.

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
or delete it, or ask us to stop sending you news. Please use the form on our
[Contact page](/contact) and tell us what you would like us to do.

**Changes to this policy.** When this policy changes, we will update this page.

## How the website enforces this (for the reviewer)

| Statement | Where it is enforced |
|---|---|
| Consent box required on every form | Inquiry form validation and the `inquiries.consent_to_contact` check constraint (§2.6) |
| Newsletter only when ticked | `newsletter_opt_in` defaults to false and is set only from the form's box |
| IP addresses only as salted hashes | `hashIp()` in `src/services/audit.js` (SHA-256 with `IP_HASH_SALT`, §15) |
| Three cookies, no trackers | Session settings in `src/app.js`; no third-party hosts in the content security policy (§14, §15) |
| Staff-only access, second sign-in step | Roles and MFA (§4, §15) |
| Email log deleted after 180 days | Weekly job `email_log.prune` |
| Deleted information gone from backups within 7 days | RDS automated daily backups kept for 7 days (§15 Backups, §17) |
| Spam kept, never deleted | Spam filter in the CRM (§15) |
| Consent before photos and stories; withdrawal removes them | `v_media_public_usable`, `listPublicStories()` and the withdrawal cascade (§2.5, §9.9) |
| Area-level public locations | Coordinates rounded to 2 decimals (§2.7) |

### Note for the build team: deletions and the activity history

The activity history (`audit_log`) is append-only at the database level (§15): once a
row is written, not even an administrator can change or remove it. "You can ask us to
delete them" and the 7-day backup sentence therefore only hold if no deletion copies the
person's details into that history. When the Data screen (§9.14, phase 6) or the CRM
deletes an inquiry, a contact or a CRM record, its audit entry (`data.delete` or the
CRM's own action) must record
which row was deleted (table and id) but not the person's name, email, phone or message.
If the team decides to keep those details in the history instead, this policy must say
so in "How long we keep it" before launch.
