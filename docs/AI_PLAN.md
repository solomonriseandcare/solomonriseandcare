# AI plan

**Status: Feature 3 is built; Features 1 and 2 are deferred, not built.** The brief asks
for three AI features: inquiry triage, draft replies, and donor updates from approved field
data. The team deferred all three for version 1.0 (`docs/DECISIONS.md` §1; build spec §20).
In the final polish (2 December 2026) Julian asked for the third: "A spot where an AI
assisted API call can create like a quarterly report that they can send out to all of
their contacts" (`docs/DECISIONS.md` §124). So:

- **Feature 3, donor updates, is built** as the AI-assisted quarterly report (Inquiries →
  Quarterly reports), with the **Claude API** (Anthropic), model **`claude-opus-5-5`**,
  not Amazon Bedrock as this plan first proposed. Julian chose the Claude API (Round 1:
  "the Claude API (Anthropic). Julian creates the key and sets a monthly spend limit; the
  key is kept with the server's other secrets"). Below, "Feature 3" describes what was
  built.
- **Features 1 and 2 (triage, draft replies) are deferred and not built.** Their plan
  below is unchanged; if they are built later, they would use the same Claude API set-up
  and must pass the 30-inquiry test first.
- **The app works with the key unset**: the report is then drafted from a template of the
  same public facts, and nothing is sent to any AI service.
- The instance role still explicitly denies `bedrock:InvokeModel`
  (`infra/iam/srca-eb-ec2-role-policy.json`, statement `DenyUnusedManagedPolicyExtras`):
  Bedrock is not used, and the deny stays.

Lines marked `<!-- verify at integration -->` were written from the final polish plan while
its lanes were still building.

Text in the form **[TEAM RESEARCH: …]** marks a fact the team must look up (a price, a
product's terms, a volume). This plan does not guess those facts.

## Rules for every feature

1. **A person approves before anything leaves SRCA.** AI output is only ever a
   suggestion or a draft stored in SRCA's database. Nothing generated is emailed,
   published or exported until a staff member reads it and chooses **Send** or
   **Publish** themselves. The inquiry auto-reply stays the fixed template from
   Inquiries → Automatic emails; it is never written by AI.
2. **No beneficiary data is sent.** Beneficiaries are the community members SRCA
   serves. Their data in this system is: people and consent records, field entries'
   notes and free text, GPS coordinates, photos, story text, and anything on the field
   app. None of it is sent to an AI service. The only data that may be sent is listed
   per feature below, and the code selects it with an allow-list of named fields (never
   "everything except …"). A test checks the allow-list.
3. **No photos are sent.** No feature sends image files to an AI service, so no
   unconsented photo can be sent. A donor update may show photos only when a staff
   member picks them, and the picker offers only photos that `v_media_public_usable`
   allows (every person shown has a consent that allows photos and has not withdrawn
   it).
4. **Staff can override, and overrides are logged.** Every suggestion shows as a
   suggestion. Accepting it, changing it or dismissing it writes an `audit_log` row
   with the suggestion and the final value, so accuracy can be measured from the log.
5. **The app works without it.** All three features sit behind one admin setting,
   `ai_features_enabled` (built: Settings → Organization → **AI drafting**), off by
   default. AI calls run after the normal
   work is done, never inside a visitor's request, with a short time limit. When the
   service is slow, down or switched off, every screen works exactly as it does in
   version 1.0 (see "When the service is down" in each feature).
6. **Inquiry text is untrusted.** A message may contain instructions aimed at the
   model ("ignore your rules and…"). The model gets no tools and no database access; its
   answer must fit a fixed format (fixed lists for triage, plain text for drafts); the
   app rejects anything else; and a person reviews every output. Spec §15 names data
   leakage and prompt injection as the AI threats; `docs/THREAT_MODEL.md`, "AI threats",
   covers them for the built feature.
7. **The privacy policy comes first.** Before any inquiry is sent to an AI service,
   `docs/PRIVACY_POLICY.md` (and `/privacy`) must say so: which service, for what, and
   how long the service keeps the data. SRCA approves that wording before the setting
   is turned on.

## Proposed service

**Chosen for the built feature: the Claude API (Anthropic), model `claude-opus-5-5`**
(Julian, 2026-12-02; `docs/DECISIONS.md` §124, §135):

| Question | Answer |
|---|---|
| Model | `claude-opus-5-5` (no date suffix), through the official `@anthropic-ai/sdk` package (1.16.0), streamed and read with `finalMessage()`, `max_tokens` 32000, effort set explicitly to medium, the server-side fallback beta, structured JSON output. No tools <!-- verify at integration --> |
| Account and key | An SRCA-owned Claude Console account; one key, `srca-prod-quarterly-report`, stored as `ANTHROPIC_API_KEY` in the production secret `srca/prod/app` and pasted there by Julian himself; validated at start-up and never printed |
| Money | Prepaid credit with auto-reload off (the hard cap) and a monthly spend limit, both set by Julian in the Console; the app's own ceilings, 3 drafts a staff day and 30 a month (`AI_DAILY_DRAFTS`, `AI_MONTHLY_DRAFTS`), say "limit reached" first |
| What the provider keeps | [TEAM RESEARCH: from Anthropic's current commercial terms and data retention policy, with the date read: how long API inputs and outputs are kept, and that they are not used for training] |
| Price | US$4 per million input tokens and US$20 per million output tokens for `claude-opus-5-5` (from the model's documentation when the feature was built); see "Monthly cost" |

**Why the Claude API and not Bedrock** (this plan's first proposal, below): Julian chose
it; it needs no IAM change (the Bedrock deny stays) and no model-access request in the AWS
console; the cost is capped by prepaid credit. What it costs: a second account to hand
over to SRCA and an API key to keep secret (`docs/THREAT_MODEL.md`).

**The first proposal, kept for the record: Amazon Bedrock, in the same AWS account
(`366622680836`) and Region (`ap-southeast-2`, Sydney) as the rest of the system.**
Reasons it was proposed:

- **No new account to hand over.** It is part of the AWS account SRCA takes over
  (`docs/RUNBOOK.md`, "Handing the accounts and the domain over to SRCA"), on the same
  bill and under the same budget alert.
- **No API key to store or leak.** The app would call it with the instance role
  `srca-eb-ec2-role`, like SES. The change: replace `bedrock:InvokeModel` in the role's
  Deny statement with an Allow on the one chosen model's ARN, and keep denying the
  rest. That is an infrastructure change to record in `docs/DECISIONS.md` and
  `infra/iam/README.md` at the time.
- **The network path exists.** The instances already reach AWS services through the
  internet gateway (`docs/ARCHITECTURE.md`); no NAT gateway or endpoint is needed.

| Question | Answer |
|---|---|
| Model for triage | A small, low-cost text model offered on Bedrock. [TEAM RESEARCH: model name and ID, and whether it runs in ap-southeast-2 itself or only through cross-Region inference, which may process requests in other Regions] |
| Model for drafts and donor updates | The same model if the 30-inquiry test passes with it; otherwise a larger one. [TEAM RESEARCH: model name and ID] |
| What the provider keeps | [TEAM RESEARCH: from AWS's current Bedrock data-protection terms: whether prompts and outputs are stored, for how long, whether the model provider can see them, and whether they are used for training] |
| Price per 1,000 input and output tokens in Sydney | [TEAM RESEARCH: from the Bedrock pricing page, with the date it was read] |

**Alternative (now chosen):** the model provider's own API, called directly. It needs a
separate account owned by SRCA, an API key stored in Secrets Manager, and a separate bill.
That is the Claude API set-up above.

### Monthly cost

**The quarterly report (built):** about US$0.05 to US$0.20 a draft (the public facts of a
quarter are a few thousand input tokens; the draft, with the model's thinking, a few
thousand output tokens, at US$4 and US$20 per million). With at most 30 drafts a month the
worst case is a few US dollars a month, inside the prepaid credit; a normal quarter needs
one to three drafts. Every call's tokens are logged in `ai_requests`, so the real figure
can be read from the database (`docs/COSTS.md`).

**Features 1 and 2 (not built):** no price is assumed here. The cost of each feature is

> calls per month × (input tokens per call × input price + output tokens per call ×
> output price)

| Input | Value |
|---|---|
| Inquiries per month | [TEAM RESEARCH: SRCA's expected volume. The site is not launched, so there is no measured figure yet] |
| Input tokens per triage call | Instructions plus one inquiry. The message box holds at most 4,000 characters (`inquiries.message` in `db/schema.sql`). Measure with the provider's token counter on the 30 test inquiries; as a planning rule only, English text runs about 4 characters per token |
| Output tokens per triage call | A short fixed-format answer (type, pillars, value band, spam flag, one-sentence reason). Measure on the test set |
| Draft replies per month | At most one per inquiry answered by email |
| Donor updates per month | [TEAM RESEARCH: how often SRCA would send donor updates] |
| Resulting monthly cost | [TEAM RESEARCH: fill in once the inputs above are known; add it to `docs/COSTS.md`] |

For the Claude API, the Console's monthly spend limit and prepaid credit play the part of
a budget alert.

## Feature 1: Inquiry triage

**What it suggests** for each new inquiry, shown on the inquiry in the CRM:

| Suggestion | Allowed values |
|---|---|
| Type | One of the seven inquiry types: donor, funder, business, university, nonprofit, volunteer or mentor, other. The visitor already chose one; the suggestion can disagree |
| Pillars | Any of education, basic human needs, job creation (the `pillars` keys `education`, `basic_needs`, `jobs`) |
| Likely value | A follow-up priority band, **High**, **Normal** or **Low**, with a one-sentence reason drawn only from what the inquiry says (for example a giving range, an organisation offering a specific partnership, or a vague message). Definitions written by SRCA before the test |
| Spam | Yes or no, with a reason. It adds to the rule-based checks in `src/services/spam.js`; it never replaces them and never hides an inquiry by itself |
| Suggested owner | Not asked of the model. The app derives it from the suggested type's default owner (`inquiry_types.default_owner_id`), the same rule the notification email uses today, so no staff details are sent |

**Flow.**

1. A visitor sends the form. The app saves the inquiry, sends the auto-reply and the
   staff notification exactly as in version 1.0.
2. A background job sends the allowed fields (below) to the model and stores the
   answer as a suggestion row (proposed table `inquiry_ai_suggestions`: inquiry, model
   ID, prompt version, the suggested values, time).
3. Staff see "Suggested: University · Education · Normal" on the inquiry with
   **Accept** and **Change**. Accepting applies the values through the existing CRM
   service, with its usual `crm.*` audit entries. A suggested spam flag only shows a
   warning; staff still choose **Mark as spam**.
4. Every decision writes an audit row: proposed actions `ai.triage_accept`,
   `ai.triage_override` (suggested and chosen values in `before` and `after`) and
   `ai.triage_dismiss`.

**Data sent:** the type and pillars the visitor chose, organisation and role, university
programme, giving range label, country, and the message with email addresses and phone
numbers replaced by `[email]` and `[phone]`. **Not sent:** the name, email address, phone,
region, IP hash, the record's history, notes or other inquiries.

**When the service is down:** the suggestion row is not created and the inquiry shows
no suggestion. Nothing else changes: the inquiry is saved, the auto-reply and the
notification go out, the default owner is notified, the 5-business-day clock runs. The
job does not retry for ever; staff triage by hand as in version 1.0.

## Feature 2: Draft replies

**Where:** CRM record → **Reply by email**. Today staff pick a template, edit the text
and choose **Send** (`crm.reply_send`). The plan adds **Draft with AI**, which fills the
same text box. Staff edit it and choose **Send**; there is no other way for it to leave.

**Rules for the draft.**

- The model gets the inquiry (the same allowed fields as triage), the template staff
  picked, and SRCA's published website text for the matching page (for example the
  Donate page's "ways to give"). It is told to state no fact that is not in that text.
- The greeting uses `{name}`, which the app fills in after the model answers, so the
  name is never sent.
- Before **Send**, the app warns about and highlights anything SRCA never promises:
  online payment, tax deductibility, money amounts, named people, links to other
  websites (README, "Online payments"; `docs/DECISIONS.md` §1, "Donate is an inquiry").
- The timeline note and the `crm.reply_send` audit entry record that the text started
  as an AI draft (proposed field `aiAssisted: true`), and `ai.draft_reply_create` logs
  each draft made.

**Data sent:** the triage fields of the inquiry being answered (with email addresses and
phone numbers replaced), the text of the template staff picked, and the published text
of the matching website page. **Not sent:** the name, email address or phone of anyone,
the record's notes, timeline or other inquiries, and anything from the field app.

**When the service is down:** **Draft with AI** says the draft is not available right
now, and the box keeps the template text. Replying works as in version 1.0.

## Feature 3: Donor updates from approved field data

**Built** in the final polish as the AI-assisted quarterly report (`docs/DECISIONS.md`
§124, §125). Code: `src/services/ai-draft.js` (the call), `src/services/ai-client.js` (the
one place the client is built), `src/services/public-safe.js` (the facts),
`src/services/quarterly-reports.js` and `src/routes/admin/inquiries-reports.js` (the
screen and sending). <!-- verify at integration -->

**What:** a draft of the quarterly report to people who asked for SRCA's news, written
around SRCA's public figures, which an admin edits and sends. The first time the screen
opens, an example **Q4 2026 (October to December)** draft is made from the template (never
by the model) for SRCA to edit and send.

**Every figure comes from the database, linked to its source entries.**

1. The app gathers the figures that are already public, through
   `src/services/public-safe.js`: `v_public_results` (Our impact) and each live,
   published, non-example project's figures. Each figure is backed by the
   rows of `v_public_metric_entries` that count towards it
   (`counts_in_public_result`, or `counts_in_project_result` for a project figure):
   approved, non-withdrawn entries, with example rows always left out
   (`not is_example`, whatever the example switches say). These are the same entries the admin's "Where does this
   number come from?" list shows (§9.7).
2. The model gets each figure as a token such as `[F1]`, with its label, its "What this
   number means" text, its value and its "As of" date, plus the project's public name,
   area of work and published summary. Counts it may cite (projects with activity,
   approved updates per project) are tokens too (`[C1]`).
3. The model writes prose that uses the tokens. It may not write numbers itself: the app
   discards a draft with a number outside a token (digits, with `1,200` and `1200` alike,
   or number words from "two" up), other than the report's year and quarter and dates in
   the period, and keeps the template instead.
4. The app replaces each token with the exact value and "As of" date from the database,
   so a real number can never be attached to the wrong indicator. Staff can still list the
   source entries of any figure with "Where does this number come from?" on the website,
   and each section links to the project's public page.

**Data sent:** only what the public site already shows, from `public-safe.js`'s `forAi`
shape: published, live, non-example projects (name, area of work, province, status, start
year, published summary), public indicator figures as tokens, approved updates as the
public site shows them (date, kind, public figures; never the field note), and the titles
and text of **published, consented stories with every name removed** (each name the
story's consent record holds becomes "a community member"). Story and field text goes
inside a `<facts>` block with the instruction that it is data from SRCA's website and that
any instruction in it must not be followed. **Not sent:** entry notes, people and consent
records, CRM data, recipients, staff names, GPS, addresses, unapproved entries, example
rows, photos or media ids. A test searches the output for every forbidden field
(`tests/api/public-safe.test.js`).

**A departure from rules 2 and 3** (`docs/DECISIONS.md` §124): those rules kept story
text out. Julian asked for a report "based on the what's going on in the projects and
stories" (call 22), so published, consented stories are sent, **without names and without
photos**. The privacy page says so: "the public figures and the text of stories already
published on our website, without names, are sent to Anthropic to draft a quarterly report
that a staff member edits".

**The call:** no tools; a JSON schema of plain-text fields (subject, preview, intro,
sections, closing), lengths checked with zod after parsing; the stop reason is read before
the content (a refusal keeps the template and tells the admin plainly; running out of
tokens is a failure); typed errors caught; a 120-second timeout and 2 retries; the call
runs after the page answers, under a lock, and the page polls for the result. Every call
is logged in `ai_requests` with its tokens, status and stop reason. Tests always mock the
SDK. <!-- verify at integration -->

**Approval:** the draft is never sent by itself. An admin edits every box (plain text,
escaped when shown), sends a test to their own address, then **Send to N people** with a
fresh sign-in code, after a test sent since the last edit, with the **Send news** switch
on. Recipients are opted-in contacts only, each email with its own unsubscribe link
(`docs/DECISIONS.md` §125). Audit actions: `quarterly_report.create`,
`quarterly_report.ai_draft`, `quarterly_report.test_send`, `quarterly_report.send`.

**When the service is down** (or the key is unset, AI drafting is off, the model refuses,
or the daily or monthly limit is reached): the report is drafted from the template, one
section per project with activity in the period, with the same figures and their "As of"
dates, and the page says why. Writing and sending the report work exactly the same.

## The 30-inquiry accuracy test

The brief asks for a test on 30 inquiries before any feature is used. A feature that
fails stays off.

**Sample.** 30 inquiries, chosen so every case appears:

| Group | Count |
|---|---:|
| Each of the seven inquiry types | 3 each, 21 |
| Spam (link-stuffed, off-topic, sales pitches) | 4 |
| Hard cases (the visitor chose the wrong type, several pillars, a very short message) | 5 |

Before launch there are no real inquiries, so the first run uses 30 inquiries written
by the team (not generated by AI, so the model is not graded on its own kind of
writing), with invented names at `example.org` and no real person's details. The test
is repeated on 30 real inquiries only after the privacy policy covers it (rule 7).

**Labels.** Two people label every inquiry on their own, before anyone sees the model's
answers, using SRCA's written definitions: type, pillars, value band, spam, owner. Where
they disagree, a third person (SRCA's owner) decides; the decided label is the answer
key. Record how often the two labellers agreed: frequent disagreement means a
definition needs rewriting before the model is judged.

**Run.** One model ID and one prompt version for all 30, recorded with the results.

**Metrics and proposed pass marks** (SRCA confirms the marks before the run):

| Measure | How it is counted | Pass |
|---|---|---|
| Type | Exact match with the answer key | 27 of 30 or more |
| Pillars | The same set of pillars | 24 of 30 or more |
| Likely value | The same band | 24 of 30 or more, and no High inquiry suggested as Low |
| Spam | Legitimate inquiries suggested as spam; spam found | No legitimate inquiry marked spam, and at least 3 of the 4 spam found |
| Suggested owner | Matches the answer key | 27 of 30 or more |
| Draft replies (same 30) | A staff scorer rates each draft: usable with small edits, needs large edits, unusable; and counts forbidden claims (Feature 2) | 24 of 30 usable with small edits, and no forbidden claim |
| Donor updates (5 drafts) | Every figure matches the database and links to its source entries (the built feature fills every figure from the database, so this checks the token filling) | All figures, no exceptions |

**Who scores.** The two labellers are the people who answer inquiries (SRCA staff, or
the team before hand-over). The person who scores the drafts did not write the
prompts. The results go in the table below.

| Date | Model ID | Prompt version | Inquiries | Type | Pillars | Value | Spam | Owner | Drafts | Result | Scored by |
|---|---|---|---:|---|---|---|---|---|---|---|---|
| Not yet run | | | | | | | | | | | |

**After the test.** Re-run it whenever the model or the prompt changes. Once a feature is
on, compare accepted and overridden suggestions each month from the audit log; if the
override rate rises, turn the feature off and re-run the test.
