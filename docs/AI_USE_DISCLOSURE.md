# AI use disclosure (template)

The team fills this in before submitting the project and before handing the system to
SRCA (build spec §20). It records what the team used AI tools for and what the team did
itself, so the course staff and SRCA can judge the work honestly.

This is about the team's use of AI **while building** the system. The AI features the
brief asks for inside the product (triage, draft replies, donor updates) are deferred;
their plan is `docs/AI_PLAN.md`.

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
