# AI use disclosure (template)

The team fills this in before submitting the project and before handing the system to
SRCA (build spec §20). It records what the team used AI tools for and what the team did
itself, so the course staff and SRCA can judge the work honestly.

This is about the team's use of AI **while building** the system. AI **inside the
product** is a separate matter, described below so the two are not confused.

**AI inside the product (for the record).** Since the final polish (December 2026) the
admin's Inquiries → **Quarterly reports** can draft a quarterly report with the **Claude
API** (Anthropic, model `claude-opus-5-5`; `docs/DECISIONS.md` §124, `docs/AI_PLAN.md`
Feature 3):

- **Human approval:** the AI only drafts. An admin edits every word, sends a test to their
  own address, then sends with a fresh sign-in code; nothing the model writes leaves SRCA
  by itself.
- **Public-safe inputs only:** what SRCA's public website already shows (project
  summaries, public figures, approved updates, published consented stories with every name
  removed); never CRM data, recipients, notes, exact locations, unapproved entries or
  photos. Every number in a draft is filled in from SRCA's database, not written by the
  model.
- **The key** is `ANTHROPIC_API_KEY` in the production secret `srca/prod/app`, created and
  pasted there by Julian, with prepaid credit and a monthly spend limit; it is never in the
  code, a chat or a file. The admin switch **AI drafting** is off until the privacy page
  names Anthropic.
- **It works with the key unset:** the report is then drafted from a template of the same
  public facts, and nothing is sent to any AI service.
- The inquiry triage and draft replies the brief also asks for are still deferred
  (`docs/AI_PLAN.md`).

The team's use of AI tools to build this feature (for example Claude Code writing the
code from the plan) belongs in the tables below, like any other area.

**How to fill it in.** Replace every **[TEAM TO FILL]**. Be specific: name the file,
feature or document. "Used AI for the code" says less than "the CRM screens were
generated from our specification, then we reviewed them, tested the inquiry flow by hand
and changed the overdue rule". Say what was checked and how. If a row does not apply,
write "Not used" rather than deleting it.

## 1. Who filled this in

| Name | Role on the team | Date |
|---|---|---|
| [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] |

## 2. AI tools used

| Tool and model or version | Used by | Dates | Account (personal, course, other) |
|---|---|---|---|
| [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] |

## 3. What AI was used for, and what the team did

One row per area. "What the team did itself" covers decisions, writing, design, review
and testing done by people.

| Area | What AI was used for | What the team did itself | How the team checked the AI's work |
|---|---|---|---|
| Requirements and the build specification | [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] |
| Database design (normalization, ERD, SQL) | [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] |
| Application code (public site, admin, CRM, field app) | [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] |
| Automated tests | [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] |
| Logo and brand kit | [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] |
| Website text and placeholder copy | [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] |
| Photos and images | [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] |
| AWS deployment and DNS | [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] |
| Documentation (README, runbook, guides, this folder) | [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] |
| Accessibility and performance checks | [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] |
| Course deliverables (presentation, PDF, Excel workbook) | [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] |

## 4. What the repository itself records

Facts the team can check and quote, rather than recall:

- **Commits made with an AI coding assistant** carry a `Co-Authored-By:` line naming
  the assistant. Count and list them with
  `git log --grep='Co-Authored-By: Claude' --oneline`.
  Number of such commits on the submitted branch: [TEAM TO FILL]
- **The logo and brand kit** are labelled an AI first draft for the team to refine
  (build spec §6.5; `brand/BRAND_GUIDE.md`). What the team changed afterwards:
  [TEAM TO FILL]
- **The build specification** (`SRCA_build_prompt.md`, outside this repository) was
  written by: [TEAM TO FILL]

## 5. SRCA's information and AI tools

List anything SRCA gave the team (documents, photos, contact details, figures) that was
given to an AI tool, and why. If nothing was, write "None".

| What | Given to which tool | Why | SRCA aware or agreed (yes, no, date) |
|---|---|---|---|
| [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] |

No passwords, API keys, recovery codes or other secrets may be given to an AI tool. If
one was, rotate it (`docs/RUNBOOK.md`, "Rotating secrets") and record it here:
[TEAM TO FILL]

## 6. Statement

We confirm that this disclosure is complete and accurate, that every member of the
team has read it, and that we understand and can explain the work we submit.

| Team member | Agreed (initials and date) |
|---|---|
| [TEAM TO FILL] | [TEAM TO FILL] |
