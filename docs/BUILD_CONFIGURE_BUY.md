# Build, configure or buy

For each of the three areas the brief names (the CRM, site management and email), this
compares three ways to meet SRCA's requirements:

- **Build:** the system in this repository, built for SRCA (version 1.0).
- **Configure:** set up a general tool SRCA already has, or could run for free, to do
  the job (for example spreadsheets and forms, or an open-source package installed on
  hosting).
- **Buy:** subscribe to a product made for the job.

Costs come from `docs/COSTS.md` (AWS prices checked on 2026-12-01) and
`docs/infrastructure.md`. **SRCA's budget is not known** (Appendix B of the build spec
says so), so nothing here says what SRCA can afford. Text in the form
**[TEAM RESEARCH: …]** marks a fact the team must look up, such as a product's price;
this document invents no vendor prices and no facts about SRCA.

## What the build costs, and what it shares

The whole system runs on one AWS environment: about **US$68 to US$105 a month**, US$71
in a typical month (`docs/COSTS.md`). Most of that, US$65.84, is fixed: the load
balancer, the database with its storage, one instance and its public addresses. That
same environment also runs the parts no bought CRM or site builder replaces:

- the **offline field app** that records visits, figures, photos and consents on
  low-cost phones without signal (build spec §10);
- the **public results**, computed only from approved field entries with "As of" dates
  (spec §2, rule 2);
- the **consent cascade**: one withdrawal removes a person's photos and stories from
  every public place at once (spec §9.9).

So the CRM and the website editor add almost nothing to the bill: they use the same
instance and database. Their only own cost is SES email, US$0.03 to US$0.80 a month at
200 to 5,000 emails (`docs/COSTS.md`). Buying a CRM or a site builder adds its
subscription **on top of** the hosting the field app needs anyway.

Non-AWS costs that apply whichever option is chosen (`docs/COSTS.md`, "SRCA's budget and
costs outside AWS"): Google Workspace (about US$7 a month, or US$0 with Google for
Nonprofits), the domain registration and Cloudflare.

## The CRM

Requirements (Appendix B, "Lite CRM"): records for partners, donors and submitters;
notes and extra contacts; an owner; the five statuses; filters by type, status, pillar
and owner; admin-only CSV; auto-reply and owner email; spam and rate limits;
repeat-submitter matching; the 5-business-day flag; create, read, update and delete on
every table.

| | Build (this system) | Configure (for example a spreadsheet and form in Google Workspace) | Buy (a CRM product for nonprofits) |
|---|---|---|---|
| Monthly cost | US$0 beyond the AWS environment; SES from US$0.03 | US$0 beyond Google Workspace, which SRCA has for email | [TEAM RESEARCH: two or three products, their price per user per month, and whether they offer nonprofit pricing SRCA qualifies for] |
| Fit | Every Appendix B item is built and tested (`docs/REQUIREMENTS_STATUS.md`, "Lite CRM"). The inquiry form, the CRM and the audit log share one database | A form can collect inquiries into a sheet. Repeat-submitter matching, the 5-business-day flag with US holidays, spam rules, admin-only export with an MFA re-check and an audit log would need scripts written and maintained by someone | [TEAM RESEARCH: for each product, whether it covers the five statuses, the 5-business-day flag, owner routing, admin-only export and an audit log, and how the website form would send inquiries into it] |
| Maintainability | Needs someone who can maintain Node.js, PostgreSQL and AWS (`docs/RUNBOOK.md`). Tests, the runbook and the admin guide are written for that person | The tool is maintained by Google; the sheet's structure and any scripts are maintained by SRCA | The vendor maintains the product; SRCA maintains the setup and the link from the website form |
| Data and consent | Inquiries stay in SRCA's own database, exportable as CSV | Inquiries sit in SRCA's Google account | Inquiries sit with the vendor: [TEAM RESEARCH: data location, export, and terms] |

## Site management

Requirements (Appendix B, "Site management" and "Public site"): edit pages, results,
business profiles and stories; drafts published by an editor or admin; version history;
results calculated from approved data; everything on the public site editable by a
non-technical owner; WCAG 2.2 AA; fast on slow phones.

| | Build (this system) | Configure (an open-source content system installed on hosting) | Buy (a hosted website builder) |
|---|---|---|---|
| Monthly cost | US$0 beyond the AWS environment | [TEAM RESEARCH: hosting for the content system, if it does not run on the existing environment] | [TEAM RESEARCH: two or three builders and their monthly plans] |
| Fit | Built and tested: the visual editor, versions, approval, media library with consent locks, and figures that only approved entries can change (`docs/REQUIREMENTS_STATUS.md`, "Site management") | Pages, drafts and versions are standard. Figures from approved field data, consent-aware photos and the example-data switch would need a custom plugin reading the field app's database | Pages and drafts are standard. The same figures and consent rules would need the builder to pull data from the field app, if it can at all: [TEAM RESEARCH: does it support embedding live data, and how] |
| Maintainability | Same maintainer as the CRM; one codebase | Updates and plugin security fixes are SRCA's job | The vendor maintains it; SRCA keeps the field app separately |
| Performance on slow phones | Measured against the §16 budgets (`docs/PERFORMANCE.md`) | Depends on theme and plugins | [TEAM RESEARCH: page weight of a typical page] |

## Email

Two kinds of email are involved:

- **Mail the system sends:** invites, inquiry auto-replies, staff notifications, the
  daily digest, CRM replies, applicant emails. Built on SES.
- **People's own mailboxes:** staff read and write mail in Google Workspace
  (`docs/infrastructure.md`). That is the same under every option.

Donor newsletters are **not built**: the form records a newsletter opt-in, but nothing
sends newsletters.

| | Build (SES, as built) | Configure (send the system's mail through Google Workspace) | Buy (an email or newsletter service) |
|---|---|---|---|
| Monthly cost | US$0.16 per 1,000 emails: US$0.03 to US$0.80 at 200 to 5,000 a month (`docs/COSTS.md`) | US$0 beyond Workspace | [TEAM RESEARCH: two or three services, their monthly price at SRCA's expected volume, and nonprofit pricing] |
| Fit | DKIM, SPF (MAIL FROM `mail.solomonriseandcare.org`) and DMARC are in place (`docs/RUNBOOK.md`, "Email authentication"); every send is in `email_log`; production access granted | [TEAM RESEARCH: Workspace's sending limits and terms for mail sent by an application] | Strong for newsletters (lists, unsubscribe handling, templates). For the system's own mail it would replace SES with no gain at this volume |
| Maintainability | Part of the AWS account; nothing extra to renew | A Workspace account's password or app access to manage | Another account and bill to hand over |

## Recommendation

**Keep what is built for the CRM and site management, keep SES for the mail the system
sends, and keep Google Workspace for people's mailboxes. Revisit "buy" only for donor
newsletters, when SRCA starts sending them.**

- **Cost.** The CRM and the website editor share the environment the field app needs
  anyway, so they add only SES's few cents a month to the US$68 to US$105 range.
  Buying either adds a subscription on top of that range, per user for most CRMs
  ([TEAM RESEARCH: the figures from the tables above]). Because SRCA's budget is not
  known, the cheapest option that meets the requirements is the safer choice.
- **Fit.** SRCA's distinctive requirements (results only from approved field data, the
  consent cascade, the example-data switch, the 5-business-day flag, one audit log) all
  depend on the field data and the consent records being in the same database as the
  CRM and the website. A bought tool would need custom integration code to meet them,
  which removes most of the reason to buy it.
- **Maintainability.** This is the build's weak point. Custom code needs a maintainer
  after the student team leaves. The mitigations are in place: one small codebase,
  automated tests, `docs/RUNBOOK.md`, `docs/ADMIN_GUIDE.md`, and CSV exports and the
  Data screen as a way out. Who that maintainer will be is not known:
  [TEAM RESEARCH: who at SRCA, or which volunteer or contractor, maintains the system
  after hand-over, and what that costs].

**What would change this recommendation.** If nobody can maintain the code, a bought
CRM and site builder become the better choice for those two areas, with the field app
kept only if someone can still run it. If SRCA starts regular donor newsletters, buy a
newsletter service for them and keep SES for the system's own mail.
