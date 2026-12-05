# AI99 — Connecticut Registry Operator Clarification Inquiry (DRAFT, UNSENT)

**Status: DRAFT ONLY. NOT SENT. Sending requires explicit Founder authorization.**
**Directive:** CTO Engineering Directive — AI99 / PR #220 final documentation correction, §5.
**Authorization held:** preparation of this draft only. Sending, registering, creating an account,
requesting a credential, accepting terms, or any live data query remain **HOLD**.
**Date prepared:** 2026-12-06.
**Parent document:** [Phase 3R feasibility §12.13](AI99_PHASE3R_US_REGISTRY_FEASIBILITY.md).

---

## 1. Why this inquiry exists

Five Connecticut items are **UNKNOWN** after documentation-only research and cannot be resolved from
any source read. Four of them are eligibility gates that block every candidate state, and the fifth
is the cheapest available route to a value vocabulary that otherwise requires a live record read.

| Gate it closes | Feasibility reference |
| --- | --- |
| Licensing / commercial reuse conditions — gate 3 | §4.4, §12.3, §12.4 |
| Automated-access conditions — gate 2 | §4.4, §12.9 |
| Operating cost — gate 6 | §4.4, §7.2 |
| **PD-GATE-01** — entity-type vocabulary, now a personal-data precondition | §12.10.5 |
| **PD-GATE-02** — source-side field projection and whether it needs a credential | §12.10.5 |

**Asking is not a data query.** This inquiry requests no business records and no personal data. It
asks only about terms, conditions and documentation.

---

## 2. Official contact channel

### 2.1 Primary addressee — the data owner

The Business Master and Principals datasets are attributed to the **Office of the Secretary of the
State, Business Services Division** (`metadata.custom_fields.Agency.Agency`, matrix §4.1 A). Licence
scope, reuse conditions and the register's own value vocabularies are the data owner's to answer.

**OFFICIAL SOURCE FACT**, `portal.ct.gov/SOTS/Business-Services/BSD` and the Secretary of the
State's main contact directory, both read 2026-12-06:

| Item | Value |
| --- | --- |
| Unit | Secretary of the State, Business Services Division |
| **Email** | **`bsd@ct.gov`** — the page states "All emails receive a help desk ticket -- please email for faster customer service" |
| Support ticket | A "Create a Support Ticket" form is published: "Support tickets go directly to our office, and an agent will respond to you by email" |
| Phone | (860) 509-6002 (Business Services Division, from the official contact directory) |
| Physical address | 165 Capitol Avenue, Suite 1000, Hartford, CT 06106 |
| Mailing address | Secretary of the State, Business Services Division, P.O. Box 150470, Hartford, CT 06115-0470 |
| Hours | 8:30 am – 4:00 pm |

**Recommended channel: `bsd@ct.gov`, or the published support-ticket form.** The office's own page
states that email generates a help-desk ticket and asks to be contacted by email for faster service,
and that it "strongly discourages" mail and hand delivery. Either channel produces a written,
citable answer, which is what the gates require.

### 2.2 Secondary addressee — the portal operator

The portal itself is operated separately from the Secretary of the State. The only outside contact
channel published on the portal's own terms page is a footer link labelled "Contact Us" pointing to
`mailto:dapa@ct.gov` (**OFFICIAL SOURCE FACT**, `data.ct.gov/terms`, read 2026-12-06 — the page is
**silent** on licence terms, commercial use, automated access, rate limits, attribution,
redistribution and fees).

| Item | Value |
| --- | --- |
| Unit | Office of Policy and Management — Data and Policy Analytics (portal administrators) |
| **Email** | **`dapa@ct.gov`** — labelled only "Contact Us"; **no official source read designates it for API or licence questions** |
| Not a state channel | The portal's "Submit a Ticket" link goes to Socrata vendor support, **not** to Connecticut. It is not the operator channel and should not be used for these questions |

**Note the limitation.** `no-reply@data.ct.gov` appears in dataset metadata and is a no-reply
address. `dapa@ct.gov` is the only reachable portal-administrator address found on an official page.

### 2.3 Recommended routing

**Send §3 to `bsd@ct.gov` as the primary inquiry.** All five questions are put to the Secretary of
the State because the Secretary is the data owner and because questions 1, 4 and 5 are answerable
only by that office. Questions 2 and 3 concern the portal's technical access conditions and may be
redirected; §4 is a short companion for `dapa@ct.gov` to be sent **only if** the Secretary's office
redirects them, so that Connecticut is not asked the same question twice by two routes.

---

## 3. Primary inquiry — to the Secretary of the State, Business Services Division

**Send to:** `bsd@ct.gov`
**Subject:** Reuse and automated-access conditions — Connecticut Business Registry open datasets
(n7gp-d28j, ka36-64k6)

> Dear Business Services Division,
>
> I am writing to ask about the conditions that apply to reuse of two published Connecticut open
> datasets, before we make any use of them.
>
> We are a business-to-business software company. We are evaluating whether to use the Connecticut
> Business Registry open data to identify Connecticut organizations by industry classification,
> location and registration status, for our own commercial business-development purposes. We have
> not queried the datasets and will not do so until we understand the conditions that apply. The
> datasets we are asking about are:
>
> - **Connecticut Business Registry – Business Master**, dataset `n7gp-d28j`
> - **Connecticut Business Registry – Principals**, dataset `ka36-64k6`
>
> Five questions:
>
> **1. Commercial reuse rights under the "Public Domain" designation.** Both datasets carry a
> licence name of "Public Domain" in their portal metadata, with no linked licence text or terms. We
> would like to understand what that designation is intended to convey. Specifically: does it extend
> to commercial reuse of the data, and does it extend to the personal data contained in the
> Principals dataset — the names and officer-or-director designations of individuals? We are aware
> that a public-domain designation may speak only to rights in the compilation and may not address
> the use of personal data within it, so we would rather ask than assume.
>
> **2. Automated, bounded queries for commercial organization discovery.** Are automated queries to
> the SODA API permitted for this purpose? We are asking about bounded, filtered queries that return
> selected organization records — for example, active entities with a given NAICS code in a given
> county — rather than bulk downloads or full-register extraction. We do not intend to use the
> export or bulk endpoints. We presently observe only `robots.txt` with `Crawl-delay: 1`, and we
> understand a robots directive to be an access policy rather than a grant of permission, which is
> why we are asking directly.
>
> **3. Rate, volume, credential and contractual conditions.** Are there request-rate or volume
> limits you wish to state, whether or not they are published? Is an application token or other
> credential required or recommended for queries, and if so how is one obtained? Are there any
> contractual terms, registration requirements or terms of service that attach to API use beyond
> the portal's general terms?
>
> **4. Fees.** Is there any fee, now or contemplated, for API access, for bulk access, or for
> commercial use of these datasets? No price is published, and we do not want to treat the absence
> of a published fee as a statement that access is free.
>
> **5. Official value dictionaries.** Are official lists of permitted values published, or available
> on request, for the following columns?
>
> - `status` and `sub_status` on Business Master
> - **`business_type` on Business Master** — we are particularly interested in this one, because we
>   need to identify which values denote entities with legal personality separate from a natural
>   person, as distinct from sole proprietorships or trade-name registrations
> - `designation` on Principals, documented as "Whether designated an officer or director"
>
> A sixth question, if the Division is able to answer it: **does the Secretary of the State impose
> any restriction on using Business Registry data to contact the organizations or the individuals
> named in the register?** We ask because we would rather identify such a restriction before any
> use than after.
>
> A written answer, even a brief or partial one, would be very helpful. If any of these questions
> belongs to another office — for example the Office of Policy and Management for portal and API
> matters — we would be grateful to be pointed there.
>
> Thank you for your time.
>
> Kind regards,
> [SENDER NAME]
> [ROLE], [COMPANY NAME]
> [REPLY EMAIL] · [COMPANY WEBSITE]

---

## 4. Companion inquiry — to the Open Data portal administrators

**Send only if the Secretary of the State's office redirects questions 2 and 3.**
**Send to:** `dapa@ct.gov`
**Subject:** SODA API access conditions for data.ct.gov — rate limits, credentials, field selection

> Dear Open Data Portal Administrators,
>
> We are evaluating commercial use of two published Connecticut datasets — Connecticut Business
> Registry Business Master (`n7gp-d28j`) and Principals (`ka36-64k6`) — and the Secretary of the
> State's office has pointed us to you for the portal's technical access conditions. We have not
> queried the datasets yet.
>
> Four questions:
>
> 1. Are automated, bounded, filtered queries to the SODA API permitted for commercial use? We are
>    not asking about bulk or export endpoints, which we do not intend to use.
> 2. Are there request-rate, concurrency or daily-volume limits you wish to state? We currently
>    assume a self-imposed ceiling of one request per second per host, from `Crawl-delay: 1`.
> 3. Is an application token or an authenticated account required for API queries, or optional? We
>    ask because the current Socrata developer documentation describes queries against an endpoint
>    that "must be either authenticated by a user or marked with a valid application token", while
>    the portal does not appear to require one for simple reads.
> 4. **Is server-side field selection supported on these datasets** — that is, can a query specify
>    which columns are returned, so that columns we do not need are never transmitted? And does that
>    capability require a credential? We ask for a data-minimisation reason: we want to retrieve only
>    organization fields and to avoid receiving personal data and owner-characteristic fields at all,
>    rather than receiving them and discarding them.
> 5. Is there any fee, now or contemplated, for API or bulk access?
>
> Thank you for your help.
>
> Kind regards,
> [SENDER NAME]
> [ROLE], [COMPANY NAME]
> [REPLY EMAIL]

---

## 5. Constraints observed in drafting

| Constraint | How it is met |
| --- | --- |
| Accurate representation of purpose | States plainly that the purpose is commercial business development. Makes no claim of research, academic, journalistic or public-interest use |
| No impersonation | No Connecticut branding, no implied official status, no claim of an existing relationship. Sender identity is a placeholder for the Founder to complete |
| No personal data requested | Asks about terms, conditions and value dictionaries only. Requests no business records and no person records |
| No commitment made | Asks questions; accepts no terms, requests no credential, creates no account, registers nothing |
| No live query implied as done | States in both letters that the datasets have not been queried — which is true (§11) |
| Owner's personal details withheld | `[SENDER NAME]`, `[ROLE]`, `[COMPANY NAME]`, `[REPLY EMAIL]`, `[COMPANY WEBSITE]` are placeholders. **No personal email address appears in this draft and none should be substituted without the Founder's decision about which identity to use** |
| Honest about what we have observed | Names `robots.txt` and `Crawl-delay: 1` and states our reading of them, rather than implying permission was inferred |

---

## 6. What an answer would and would not close

| Answer received | Gate closed | Gate still open |
| --- | --- | --- |
| Q1 — commercial reuse confirmed | gate 3 licensing, for organization data | **Personal-data reuse under GDPR is not closed by any operator answer.** Art. 6 requires a basis the operator cannot supply (§12.3) |
| Q2 + Q3 — automated access confirmed | gate 2, and the pacing design becomes documented rather than self-imposed | Nothing about marketing reuse |
| Q4 — fee position stated | gate 6, and **F-4** in §13.1.1 becomes known | **F-3** upstream provider exposure and **F-6** total campaign budget are internal decisions, unaffected |
| Q5 — `business_type` dictionary supplied | **PD-GATE-01**, which converts phase 13.2a from blocked to conditional, and resolves technical gate 1 without a live read | PD-GATE-03's residual risk remains permanently |
| Companion Q4 — field selection confirmed without a credential | **PD-GATE-02**, enabling requirements R-2, R-3 and R-7 | PD-GATE-04 is a counsel question, not an operator one |

**Even a complete and favourable set of answers does not authorize implementation, live access or
outreach.** It closes four of the ten legal and access gates in §9.3. The GDPR analysis (§12.1), the
Art. 14 controls (§12.7.1), the Connecticut data-broker question (§12.11) and the Estonian §103¹
question (§12.12) are untouched by anything Connecticut's operator might say.

---

## 7. Next approval required

**Founder authorization to send §3.** Nothing else in this document is actionable. On authorization,
the only permitted actions are: complete the placeholder identity fields, send §3 to `bsd@ct.gov`,
and record the answer with its date and channel. Sending §4 requires a redirect from the Secretary's
office first. **No registration, credential request, account creation, terms acceptance or data
query is authorized by sending either letter.**
