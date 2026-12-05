# AI99 Phase 3R — USA Registry Feasibility, State Prioritization and First B2B Discovery Adapter Selection

**Directive:** CTO Engineering Directive — AI99 Phase 3R, GitHub issue #219.
**Decision under which this was produced:** GO REGISTRY FEASIBILITY RESEARCH / DOCUMENTATION ONLY /
RUNTIME IMPLEMENTATION HOLD.
**Baseline:** `356cb024a76bcf72d824c96a030ff6e8b6223313` — accepted `main`, the merge commit of
PR #217, merged 2026-12-05T20:42:20Z.
**Branch:** `ai99/phase3r-us-registry-feasibility`.
**Date:** 2026-12-05.
**Changes to runtime, schema, migrations, Candidate, B2C or the capability catalogue:** none.

**Companion documents:**
[50-state matrix](AI99_US_STATE_REGISTRY_MATRIX.md) — the evidence ·
[First adapter MVP proposal](AI99_US_REGISTRY_ADAPTER_MVP_PROPOSAL.md) — the design ·
[Phase 2R](AI99_PHASE2R_REGISTRY_FEASIBILITY.md) ·
[Phase 3a contract layer](AI99_B2B_PHASE3A_CONTRACT_LAYER.md) ·
[Architecture proposal](AI99_B2B_ORGANIZATION_ARCHITECTURE_PROPOSAL.md) ·
[ADR](AI99_B2B_ARCHITECTURE_DECISION_RECORD.md)

Evidence classes are those defined in [the matrix §0](AI99_US_STATE_REGISTRY_MATRIX.md): CODE-CONFIRMED
FACT, OFFICIAL SOURCE FACT, MEASURED OBSERVATION, INFERENCE, UNKNOWN.

---

## 1. Entry gate

| Gate item | Result |
| --- | --- |
| Accepted main baseline | `356cb024a76bcf72d824c96a030ff6e8b6223313`, confirmed as PR #217's merge commit |
| Main-push CI for that commit | **6 / 6 `success`**: Render production build smoke, CI, Staging read-only smoke, Pilot app CI, GitHub Pages mobile preview, AI98. No failing or pending required check |
| `AGENTS.md` | read at the start of this task; §4 contracts and §7 research rules applied throughout |
| Accepted AI99 documents reviewed | architecture proposal, ADR, Phase 2R feasibility (incl. §17 USA amendment), Phase 3a contract layer |
| Existing `server/b2b/` contracts inspected | 16 modules, 7 596 lines, read-only (**CODE-CONFIRMED FACT**) |
| Branch created from the verified baseline | `ai99/phase3r-us-registry-feasibility` at `356cb02` |
| Phase 3a implementation work | **not reopened.** No file under `server/b2b/` or `test/` was modified |

The entry gate passed, so research proceeded.

---

## 2. Executive summary — the answer to the directive's actual question

> **Revision 1 (2026-12-06).** Corrections P1-01, P1-02, P1-03 and P2-01 are applied throughout
> and itemised in §12. Three claims in revision 0 were wrong or overstated and are corrected here
> rather than quietly adjusted: the registry access price (was treated as $0, is **UNKNOWN**), the
> automated-access eligibility gate (was PASS, is **UNRESOLVED**), and the quota constraint (was
> described as a blocker on the basis of a constant I had misread — it is not a blocker, see §6).

The directive asks for the shortest evidence-backed path to a working, commercially useful USA B2B
discovery pipeline. Six findings determine it.

1. **Portal scraping cannot be relied on as the primary US discovery route.** Twenty of fifty state
   registry portals returned an explicit automated-access block to a single plain GET, and four more
   served JavaScript-only shells — on one date, from one network (**MEASURED OBSERVATION**,
   2026-12-05). §11 forbids bypassing an observed block, so those twenty are closed to this system
   as observed. Ten states produced no usable observation, so this is **not** a nationwide finding
   and no permanent nationwide access condition is inferred from it. It corroborates the accepted
   registry-first design without being the proof of it.
2. **Only five states were established to publish their register as machine-readable open data**:
   Colorado, Connecticut, New York, Oregon, Pennsylvania. The other 45 have **no established
   machine-readable coverage** — which is an absence of evidence from a bounded catalogue search,
   not evidence of absence.
3. **Connecticut is the only state found whose source capability can serve the whole funnel.** It
   is alone in publishing an organization register *and* a linked officer/director principals
   register, both daily and both declared Public Domain, with a NAICS code on the organization
   record. Revised weighted score **95.6** against 71.4 for the runner-up (§4).
4. **No inspected state schema publishes a person email, and none publishes the company website.**
   This holds across all six schemas inspected (CO, CT, NY, OR, PA, plus California's documented
   field list). It is a documented absence **in inspected schemas**; availability in the 44
   uninspected states is **UNKNOWN**. The design consequence is unaffected for the actual
   candidates: email attribution must come from the organization's own verified host through the
   accepted named-mailbox gate, so a plan assuming a registry email field **in Connecticut or
   Colorado** is unimplementable.
5. **The accepted adapter contract cannot currently express a US discovery query.** The contract
   deliberately refuses enumeration, and the side effect is that a bounded "NAICS + state + active"
   query — the exact query that makes Connecticut valuable — has neither an identifier nor an
   organization name and is rejected by `normalizeSearchCriteria` (**CODE-CONFIRMED FACT**). Nine
   gaps are documented in the MVP proposal; a bounded amendment is proposed and **not implemented**.
6. **Three gates block every candidate, and all three are unresolved.** Marketing/commercial reuse
   permission, automated-access permission, and access price are each **UNKNOWN** for all five
   states. No state may become `IMPLEMENTABLE`. The binding path is legal and operator
   clarification, not engineering.

**Recommendation:** primary adapter **Connecticut**, conditional; fallback **Colorado**, conditional
and for organization discovery only. Neither authorizes any implementation, and both are
recommendations of *which source to prepare*, not clearance to build.

---

## 3. Business objective mapped to evidence

The directive's pipeline, with what this research establishes about each stage. "Registry" means the
five states whose datasets were inspected; nothing in this table speaks to uninspected states.

| # | Stage | Can the inspected registries serve it? | Evidence |
| --- | --- | --- | --- |
| 1 | Organization discovery | **Yes, in CT and CO.** CT by NAICS + geography + status + formation date; CO by geography + status + type + formation date | Matrix §4.1 B, §4.2 B |
| 2 | Registry identity verification | **Yes, in all five.** CT has the strongest documented semantics, incl. domestic-vs-foreign on the field | Matrix §4.1 A |
| 3 | Organization qualification | **Partly.** CT alone supports industry qualification from the register. Size, revenue and headcount absent from all five inspected schemas | Matrix §5.1 |
| 4 | Official website identification | **No.** No URL column in any of the five inspected schemas | Matrix §5.2 |
| 5 | Decision-maker discovery | **Partly, in CT only**, and coarsely: `designation` is "Whether designated an officer or director" — no title. Partly in NY (`chairman_name`). Not at all in CO | Matrix §4.1 D, §4.3 |
| 6 | Email attribution | **No.** No person-email column in any of the five inspected schemas | Matrix §5.2 |
| 7 | Email verification | Out of scope — not authorized, and no cost is established | §7.4 |
| 8 | Human approval | Unchanged. Existing separate approval controls apply | `AGENTS.md` §4.5 |

**INFERENCE.** The registry carries stages 1–3 and contributes *names* to stage 5. Stages 4, 6 and
the commercial-role half of 5 must be served by the organization's own website through the existing
approved search-provider and public-page infrastructure. That division of labour is the most
important design consequence of this phase, and it is the two-independent-role-dimensions model the
accepted architecture already encodes — corroboration, not coincidence.

**The directive's requirement that "the first registry adapter must support a meaningful discovery
workflow, not merely verification of already-known company identifiers" is satisfied by
Connecticut's source capability and by no other verified state on its own terms:** CT is the only
one where a campaign can begin from a *market definition* ("active manufacturers in Hartford
County") rather than from a list of companies someone already had.

---

## 4. Progressive state prioritization

### 4.1 Candidate set

The five states with a verified machine-readable register. No state with an unverified route is
scored, because scoring it would require inventing facts. California, Texas and Florida are
**excluded from scoring** for the reasons in matrix §3.4 — not because they are poor candidates but
because this phase established nothing about them.

### 4.2 Weights, and the two excluded dimensions

The directive's weights are used unchanged except that **two dimensions are excluded as UNKNOWN**
and their weight redistributed proportionally across the dimensions that have evidence.

| Dimension | Directive weight | Used | Note |
| --- | --- | --- | --- |
| Organization discovery capability | 25 % | **35.7 %** | renormalized |
| Identity / organization data completeness | 15 % | **21.4 %** | renormalized |
| Relevant management-role availability | 15 % | **21.4 %** | renormalized |
| **Commercial market relevance** | 15 % | **excluded — UNKNOWN** | no demand evidence exists |
| **Operating cost** | 15 % | **excluded — UNKNOWN** | no access price is established |
| Integration complexity | 10 % | **14.3 %** | renormalized |
| Data freshness | 5 % | **7.1 %** | renormalized |

**Why commercial market relevance is excluded.** The directive states: "If commercial demand cannot
be established from reliable evidence, record it as `UNKNOWN`. Do not invent market relevance or
automatically assign a favorable score." This phase established no evidence about the target
customer's demand distribution across US states. Scoring it for any state would be invention;
scoring it identically for all five would silently assert that state markets are equivalent, which
is also a claim without evidence.

**Why operating cost is excluded (correction P1-02).** Revision 0 scored all five states 5/5 on
operating cost, reasoning that no fee is documented. That was wrong. **No official source
establishes a price for any of the five registers, and no official source states that access is
free.** Absence of a documented fee is not a documented zero price. The honest status is therefore
`UNKNOWN`, and an UNKNOWN dimension cannot contribute a favourable score any more than market
relevance can.

**Consequence, stated plainly.** The revised ranking rests on **70 %** of the basis the directive
specified. Two of the seven dimensions — 30 % of the intended weight, including the whole of the
commercial and cost axes — carry no evidence. The ranking is therefore a **source-capability and
freshness ranking**, and its authority is correspondingly narrower than a full scorecard's would
be. It should be read as "which source is technically best prepared", not "which source is
commercially best".

### 4.3 Revised scores

Each dimension scored 0–5 against the matrix evidence, then weighted. Scores are unchanged from
revision 0; only the weights and the excluded dimensions changed.

| Dimension (weight) | CT | CO | NY | OR | PA |
| --- | --- | --- | --- | --- | --- |
| Organization discovery (35.7) | **5** — NAICS + geo + status + date | 4 — geo + status + type + date, no industry | 3 — geo + type + date, no industry, status not a field | 3 — geo + type + date, no industry | 2 — county/city + type + date; primary dataset is counts |
| Identity completeness (21.4) | **5** — 63 cols, ALEI, domestic/foreign on the field | 4 — 35 cols, formation jurisdiction | 3 — 30 cols, no formation place, no dissolution | 3 — 19 cols | 2 — 22 cols |
| Management roles (21.4) | **4** — officer/director principals, linked; no title | 1 — registered agents only | 2 — `chairman_name` only; fill rate UNKNOWN | 3 — `associated_name_type` exists, vocabulary UNKNOWN | 2 — `party_type`, vocabulary UNKNOWN |
| Commercial market relevance | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| Operating cost | **UNKNOWN** | **UNKNOWN** | **UNKNOWN** | **UNKNOWN** | **UNKNOWN** |
| Integration complexity (14.3) | **5** — one platform, documented join key | **5** — single dataset | **5** | **5** | 4 — depends on a derived filtered view |
| Data freshness (7.1) | **5** — daily | **5** — daily | 2 — monthly | 4 — weekly | 3 — monthly |
| **Revised weighted total** | **95.6** | **71.4** | **60.0** | **67.1** | **47.1** |
| *Revision 0 total, for comparison* | *96.4* | *76.4* | *67.0* | *72.9* | *56.4* |

**The ordering is unchanged** — CT > CO > OR > NY > PA — and every score fell, because removing a
dimension on which all five scored full marks removes a uniform bonus. The gap between Connecticut
and the field widened slightly. The ordering's stability under this correction is mild evidence
that it is driven by genuine capability differences rather than by the excluded dimensions.

### 4.4 Mandatory eligibility gates — reconciled

Pass/fail, applied regardless of score. **A high score must never override an unresolved legal or
access restriction.** Revision 0 recorded gates 2 and 6 as PASS; correction P1-03 and P1-02
reconcile them with what the matrix actually establishes.

| Gate | CT | CO | NY | OR | PA |
| --- | --- | --- | --- | --- | --- |
| 1. Established official access route | **PASS** | **PASS** | **PASS** | **PASS** | PASS (derived view) |
| 2. Established automated-access conditions | **UNRESOLVED** | **UNRESOLVED** | **UNRESOLVED** | **UNRESOLVED** | **UNRESOLVED** |
| 3. Sufficiently clear licensing / reuse conditions | **FAIL** | **FAIL** — terms also reserve the right to compel termination of use | **FAIL** — no licence declared | **FAIL** — no licence on the usable dataset | **FAIL** — clearest of the five, marketing reuse still UNKNOWN |
| 4. Documented organization identity semantics | **PASS — strongest** | PASS | PASS | PASS | PARTIAL |
| 5. Credible discovery or verification use case | **PASS — discovery** | PASS — discovery, organizations only | PASS — verification | PASS — verification | PARTIAL |
| 6. Understandable operating costs and limitations | **UNRESOLVED** | **UNRESOLVED** | **UNRESOLVED** | **UNRESOLVED** | **UNRESOLVED** |

**Gate 2 (correction P1-03).** Revision 0 said "PASS with residual", citing `robots.txt` and
`Crawl-delay: 1`. That conflated an access *policy* with an access *permission*. A robots directive
tells a crawler which paths it may request; it is not a grant of rights and it is not commercial
reuse permission. The matrix records `access.automatedAccessPermitted` as `UNKNOWN` for all five
states, and the scorecard must say the same. What **is** established is narrower and still useful:
the record and metadata paths are not disallowed by robots, the OData paths are, and `Crawl-delay: 1`
gives a defensible self-imposed pacing ceiling. None of that satisfies gate 2.

**Gate 6 (correction P1-02).** The *limitations* are reasonably understood — no published quota, a
documented refresh cadence, a reserved right of discontinuation. The *cost* is not: no price is
published and no source says access is free. A gate requiring "understandable operating costs"
cannot pass while the cost is UNKNOWN.

**No state passes all six gates. Three gates are unresolved for every candidate.** Connecticut is a
conditional candidate pending gates 2, 3 and 6 — not pending one gate, as revision 0 implied.

### 4.5 Recommendation — conditional

**Primary: Connecticut** — `US-CT`, Office of the Secretary of the State, Business Services
Division; Connecticut Business Registry via the `data.ct.gov` SODA API, datasets `n7gp-d28j`
(Business Master) and `ka36-64k6` (Principals).

Chosen because it is the only verified state whose **source capability** can run the funnel end to
end: industry-based organization discovery, the strongest documented identity semantics, a linked
officer/director register, daily refresh, and a declared Public Domain licence on both datasets
needed. Revised score 95.6 on the evidence-backed dimensions.

**Fallback: Colorado** — `US-CO`, Colorado Department of State; "Business Entities in Colorado"
`4ykn-tg5h` via `data.colorado.gov`. Chosen on score (71.4) and scale: a daily-refreshed register
of corporations and LLCs since 1864, 1 327 227 records at initial publish. **Its limitation must be
restated whenever it is named: Colorado publishes no officers or directors at all — only registered
agents — and under directive §6 a registered agent never automatically qualifies as a
decision-maker.** A Colorado adapter delivers stages 1–3 and hands 100 % of decision-maker
discovery to website evidence. It is a fallback for *organization discovery*, not a substitute for
Connecticut.

**Not recommended for first implementation:** Oregon (67.1 — strong lead on `associated_name_type`,
vocabulary undocumented), New York (60.0 — monthly, no declared licence), Pennsylvania (47.1 —
counts dataset, derived-view dependency).

**Both recommendations are conditional on eligibility gates 2, 3 and 6, all unresolved.** Neither
authorizes implementation, live access, account creation or spending.

---

## 5. Decision-maker discovery strategy

### 5.1 The two dimensions stay two dimensions

The accepted architecture holds two independent role dimensions that may never be collapsed: a
**legal/registered** role evidenced by a register, and a **commercial** role evidenced by the
organization's own corroborated host (**CODE-CONFIRMED FACT**, `server/b2b/b2b-role-evidence.ts`).
US evidence makes that separation load-bearing rather than theoretical.

Connecticut's `designation` tells us a person is "designated an officer or director". It does not
say they buy anything, run anything, or hold any particular office. A CT principal is therefore
**legal-dimension evidence only**. It is a high-quality, officially published *starting name* — and
on its own it is not a decision-maker.

### 5.2 Source comparison

| Source | What it establishes | What it must never establish | Status |
| --- | --- | --- | --- |
| Registry-published management roles (CT `designation`, NY `chairman_name`) | A named person holds a registered officer/director position in a named organization, per the state | A commercial role, buying authority, a current title, or a mailbox | Verified available in CT; partial in NY |
| Registered agents (all five states), incorporators, organizers | A statutory service-of-process contact | **Never a decision-maker, automatically or otherwise** (§6, Phase 2R §17.3) | Verified available; **excluded by policy** |
| Registry-declared organization website | — | — | **Does not exist in any verified state** |
| Official organization website discovery | A candidate host for the organization | Identity on its own; the host must be corroborated | Requires existing approved search providers |
| Organization JSON-LD | Structured organization and person claims from the organization's own document | Anything on an uncorroborated host | Implemented offline, synthetic fixtures (**CODE-CONFIRMED FACT**, `server/b2b/b2b-organization-jsonld.ts`) |
| Official leadership / team pages | A commercial role in the organization's own words, plus a named mailbox | A role for a person the page does not name | Implemented offline via the accepted gate |
| Existing approved search providers | Candidate URLs with provider-supplied citations | A URL the provider did not cite (**CODE-CONFIRMED FACT**, `ResearchEvidenceUnavailableError`) | Reusable, see §8 |
| Named professional email attribution | An exact person-to-mailbox association on an inspected allowed source | Ownership from name shape, proximity or organization alone | Implemented offline, `buildNamedMailboxEvidence` |
| Third-party expert / member directories | — | — | **Forbidden by §6.** Not proposed, not designed for, not used |

### 5.3 The proposed flow, and where it stops

1. **Registry discovery** — bounded CT query by NAICS + state + active status → organization
   records with ALEI identity.
2. **Registry person read** — `getRegisteredPersons(identifier)` → CT principals for that one
   organization, scoped by identifier, never enumerated.
3. **Website identification** — approved search provider → candidate host; corroboration required
   before any evidence is built on it.
4. **Commercial role evidence** — the organization's own leadership page or Organization JSON-LD on
   the corroborated host → a commercial role in the organization's own words.
5. **Named-mailbox evidence** — the accepted gate on that same host → `CANDIDATE_NAMED` only.
6. **Classification** — `classifyDecisionMakerEvidence` over both dimensions.
7. **Stop.** The strongest machine stage reachable is `QUALIFIED_EVIDENCE`
   (**CODE-CONFIRMED FACT**, `STRONGEST_MACHINE_STAGE`). `CONTACT_ACCEPTED` and `SEND_ELIGIBLE`
   remain separate human decisions under existing controls.

### 5.4 The hard part, named rather than glossed

**Cross-document person identity is unsolved and must stay unsolved by machine.** The registry
gives `SMITH, JANE` in `lastname`/`firstname` form. The company's leadership page gives
"Jane Smith, VP Operations". Treating those as the same person requires either string equality —
which rejects correct pairs — or fuzzy name matching, which is exactly the name-shaped inference
the accepted contracts forbid.

The accepted revision-3 implementation already resolves this the only safe way: it does **not**
cross-check the registry person key against the mailbox person key, and that path yields
`REVIEW_REQUIRED` rather than `QUALIFIED` (**CODE-CONFIRMED FACT**,
`server/b2b/b2b-role-evidence.ts`). Phase 3R proposes **no change** to that. Consequence, stated
plainly: **a CT principal who also appears on the company's leadership page will reach a human
reviewer, not an automatic qualification.** That is the correct outcome and it is a deliberate
throughput cost.

### 5.5 Mailbox restrictions — preserved verbatim

No generic organization inboxes. No department inboxes. No role aliases. No guessed email
permutations. No unsupported person-to-email association. These are enforced by the accepted
classifier, which admits only `CANDIDATE_NAMED` (**CODE-CONFIRMED FACT**,
`server/b2b/b2b-mailbox-class.ts`), and `firstname.lastname@` shape is never evidence of ownership.

Two US-specific instances follow directly from the matrix:

- Connecticut's `business_email_address` is an organization mailbox. It must be classified
  `GENERIC_ORGANIZATION` and may never be promoted, despite arriving from an official state register.
- Connecticut's Agents dataset `email` is a registered agent's mailbox. It is excluded twice over:
  as an agent (§6) and as a mailbox not attributable to a decision-maker.

---

## 6. Existing pipeline reuse — analysis only

Read-only inspection. **No existing B2C implementation was modified.**

| Existing component | Current responsibility (CODE-CONFIRMED) | Potential B2B reuse | Required adaptation | Security / contract constraints |
| --- | --- | --- | --- | --- |
| `server/research-provider-adapters.js` (827 L) | Provider-specific search envelopes; normalizes all output through `research-evidence.js`; "provider metadata is the only source of trusted URLs"; raises `ResearchEvidenceUnavailableError` when citations are absent | **High** — website identification (stage 4) and leadership-page discovery | B2B query shapes (organization + role intent) instead of person-centric prompts | A billed response without citations is not a transport failure and never authorizes promoting model-generated URLs |
| `server/research-public-pages.js` (377 L) | Read-only bounded HTTPS retrieval of provider-cited pages; pinned DNS; no private IPs; "exactly one revalidated HTTPS canonical redirect on the same site"; `MAX_PUBLIC_HTML_BYTES = 512 KiB`; robots policy reads bounded separately at 128 KiB | **High, reuse as-is** — fetching organization websites and leadership pages | None for websites. **Registry hosts need per-host pacing honouring `Crawl-delay: 1`**, which this module does not currently express | SSRF protection, byte/time caps, robots compliance (`AGENTS.md` §4.3). Must not be loosened for registry hosts |
| `server/research-budget.js` (247 L) | Owner-wide provider-agnostic monetary ledger; `MIN_MONTHLY_USD_CENTS = 100`, `MAX = 100 000`; reserve/settle; "Only a separately validated provider-specific price contract may pass a worst-case reservation here" | **High, reuse as-is** for provider spend | **A registry call of UNKNOWN price has no validated price contract and therefore cannot pass this ledger at all.** Until a price is established — including an official statement that access is free — registry calls have no admissible reservation. Their governance belongs in the capability's `access` record plus a per-register mechanism that does not exist yet (Phase 2R §11.3) | Immutable approval envelope; feature flags are not spending authorization |
| `server/research-quota.js` (226 L) | Durable conservative attempt reservations. **CODE-CONFIRMED**: `RESEARCH_DAILY_USER_WORKSPACE_LIMIT = 2` is the **default** `dailyLimit` when no preference is stored (`research-quota.js:37`, `index.js:804`), not a cap; `RESEARCH_MAX_USER_DAILY_LIMIT = 1000` is the per-user hard ceiling; `RESEARCH_DAILY_WORKSPACE_LIMIT = 1000` the workspace ceiling; `RESEARCH_MAX_CANDIDATES = 20` bounds the user-configurable **`maxCandidates` preference** in `validateResearchPreferences` (default stored value 10) and bounds **candidates**, not attempts and not organizations; `RESEARCH_MAX_USER_CONCURRENCY = 3`, `RESEARCH_MAX_WORKSPACE_CONCURRENCY = 5`, `RESEARCH_LEASE_SECONDS = 120` | **High, reuse as-is** for provider attempts | **None. Correction P2-01: revision 0 claimed a blocking mismatch; that was a misreading of two constants** (a default read as a cap, and a candidate ceiling read as an attempt ceiling). The real ceilings are 1 000 attempts/user/day and 1 000/workspace/day, which accommodate the 100-organization scenario comfortably and the 1 000-organization scenario across ≥2 days. **No constant needs changing** | Either scope hitting its limit rolls back both. Must stay transactional |
| `server/research-price-policy.js` (461 L) | Server-owned exact provider tariffs; historical windows retain original price versions; pending windows not dispatchable | **High, reuse as-is** for providers | A registry source's `monetaryCostCentsPerCall` must be recorded in the **capability** as `null` / UNKNOWN — **not** as zero, and not as a tariff in this registry | No caller-supplied price, env override or fallback may enable a pending tariff |
| `server/research-person-source-executor.js` (825 L) | Claim + owner budget reservation + quota as one atomic transaction; task leases; price envelope required | **High as a pattern** for a registry source-inspection task | Registry tasks are unpriced; the atomic claim/lease/settle shape still applies | No replay of ambiguous possibly-billed work; stale-lease recovery |
| `server/research-linked-contact-proof.js` (63 L) | Verifies an explicitly named personal mailbox on a cited profile or one linked same-host contact document; "Linking alone is not identity proof" | **High** — conceptually the B2C twin of the accepted B2B mailbox gate | None. The B2B path already has `buildNamedMailboxEvidence` | Never promote a company inbox, infer an email, or concatenate text across pages |
| `server/candidate-direct-email-evidence.js` (251 L) | Strict deterministic named-email classification; explicit non-personal mailbox denylist | **Medium** — the denylist and normalization rules are directly comparable to `b2b-mailbox-class.ts` | None. Do not merge the two; B2B has its own accepted classifier | "A directly attributed PUBLIC profile observation, not mailbox ownership" |
| `server/research-structured-person-evidence.js` | JSON-LD person/email evidence for B2C | **Medium** — the B2B Organization JSON-LD extractor is the sibling | None | LLM assertions are never evidence |
| `server/workspace-access.js` (45 L) | `requireWorkspaceMembership`, `lockActiveWorkspaceMembership`; "Admin authentication does not implicitly authorize access to partner data" | **High, reuse as-is and mandatory** | None | Every affected read/write needs membership checks incl. post-fetch revalidation; revoked membership handling |
| `server/security.js` | Security boundaries | **High, reuse as-is** | None | Admin-vs-partner privilege separation |
| `server/research-full-run-stages.js`, `research-person-source-plan.js` | Full-run orchestration; person-source queue, claim, bounded inspections | **High as the orchestration host** | A registry stage ahead of the existing person stages | Reuse existing orchestration; do not build a parallel pipeline (`AGENTS.md` §2) |
| Campaign observability / reason codes | Bounded allowlisted reason-code counts | **High, reuse as-is** | New registry reason codes added to the allowlist | No secrets, personal emails, raw pages or third-party PII in logs, tests, CI artifacts or PRs |

**Three reuse conclusions.**

1. **Website, email and approval infrastructure is reusable essentially as-is.** Stages 4–8 of the
   US pipeline need no new infrastructure, which is why the registry adapter is the only genuinely
   new component.
2. **The existing quota layer is adequate and needs no change — correction P2-01.** Revision 0
   asserted a blocking mismatch and asked for a quota-policy decision. That ask is **withdrawn**.
   It rested on two misreadings of `server/research-quota.js`: `RESEARCH_DAILY_USER_WORKSPACE_LIMIT
   = 2` is the *default* preference value, not a ceiling (the ceiling is
   `RESEARCH_MAX_USER_DAILY_LIMIT = 1000`), and `RESEARCH_MAX_CANDIDATES = 20` bounds the
   user-configurable `maxCandidates` **preference** — a candidate count — not provider attempts and
   not organizations discovered. The real ceilings are 1 000 attempts per user per day and 1 000 per
   workspace per day. **Existing B2C quota, candidate and campaign limits are preserved unchanged,
   and the bounded 20-organization pilot in §13 fits inside them with no modification.**
3. **Registry access has no admissible home in the budget ledger while its price is UNKNOWN.** The
   ledger admits only a "separately validated provider-specific price contract". A source whose
   price is unestablished has no such contract, and inventing a zero tariff to satisfy the ledger
   would corrupt it. Governance belongs in the capability's `access` record plus a per-register
   pacing mechanism that does not exist yet — the gap Phase 2R §11.3 recorded and this phase
   confirms for the USA.

---

## 7. Cost and funnel feasibility

> **Revision 1.** This section is rewritten under corrections P1-02 and P2-01. Revision 0 priced
> registry access at $0.00, used a single discovery call per campaign, and conflated four different
> counters. All three are corrected below.

### 7.1 The four counters, kept separate

Revision 0 used "calls" loosely. These are four different quantities with four different limits,
and conflating them is how a capacity model becomes wrong.

| Counter | What it counts | What bounds it |
| --- | --- | --- |
| **Registry result count** | organization rows returned by a discovery query | `MAX_SEARCH_RESULTS = 50` per response (**CODE-CONFIRMED**, `registry-adapter.ts:50`) |
| **Registry requests** | HTTPS requests to the registry host: discovery pages + per-organization principal reads | the self-imposed `Crawl-delay: 1` pacing ceiling; **no operator quota is published** |
| **Provider attempts** | search-provider / LLM calls, each reserved through `reserveResearchAttempt` | `RESEARCH_MAX_USER_DAILY_LIMIT = 1000` per user per day; `RESEARCH_DAILY_WORKSPACE_LIMIT = 1000` per workspace per day; concurrency 3 / 5 |
| **Candidate count** | Candidate rows a run may produce | the `maxCandidates` preference, itself capped by `RESEARCH_MAX_CANDIDATES = 20` (default stored value 10) |

A campaign attempt is not a provider attempt: one organization may consume several provider
attempts and produce zero or one candidate. **Nothing in this section proposes changing any of
these bounds.**

### 7.2 Cost model structure

| Cost class | Fixed or variable | Documented or estimated | Value |
| --- | --- | --- | --- |
| **Registry access (CT SODA)** | variable per request | **neither** — no price published, and no official statement that access is free | **UNKNOWN** |
| Bulk-data acquisition | — | not applicable | **$0.00** — the MVP downloads no bulk data; `/export` is never called |
| Search provider (website + leadership page) | variable per organization | **documented in code** | §7.3 |
| LLM processing | variable, bundled | **documented in code** | bundled in the same envelope |
| Official website retrieval | variable | own egress | marginal, bounded by `MAX_PUBLIC_HTML_BYTES = 512 KiB` |
| Email verification | variable | **UNKNOWN** | not authorized; no provider approved; **not modelled** |
| Free allowances | — | **UNKNOWN** | no portal publishes a free-tier allowance |

**The registry line is the correction.** Revision 0 recorded `$0.00` with the note "documented
absence of a fee". A documented absence of a fee is not a documented price of zero. Until an
official source establishes the price — which may well turn out to be free — the registry operating
cost of every candidate state is **UNKNOWN**, and every total below is a **provider-only** figure
with an unquantified registry component on top.

### 7.3 The only prices that exist

**CODE-CONFIRMED FACT**, `server/research-price-policy.js`, read at baseline. These are **worst-case
reservation ceilings**, which is what the budget ledger reserves — not measured spend.

| Price version | `enforcementReady` | `expiresAt` | `worstCaseCents` | Dispatchable 2026-12-06? |
| --- | --- | --- | --- | --- |
| `tavily-basic-gemini3-flash-preview-2026-12-01` | true | 2027-01-01 | **3** | **yes** |
| `gemini3-native-google-search-2026-12-03` | true | 2027-01-01 | **2** | **yes** (`externalSpendHardCapped: false`) |
| `tavily-basic-gemini3-flash-preview-2026-11-18` | true | 2026-12-01 | 3 | no — expired |
| `anthropic-sonnet-4-6-web-search-2026-11-16` | true | 2026-12-01 | 400 | no — expired |
| `anthropic-sonnet-4-6-web-search-2026-12-01` | **false** | 2027-01-01 | 400 | no — not enforcement-ready |
| `openai-gpt-4.1-mini-web-search-2026-11-16` | true | 2026-12-01 | 150 | no — expired |
| `openai-gpt-4.1-mini-web-search-2026-12-01` | **false** | 2027-01-01 | 150 | no — not enforcement-ready |
| `gemini-2.5-flash-grounded-prompt-2026-11-16` | true | 2026-12-01 | 200 | no — expired |

Only the two Gemini envelopes are dispatchable, at 2–3 ¢ worst case. Scenarios below use **3 ¢**,
the conservative one. `gemini3NativeGooglePolicy` carries `externalSpendHardCapped: false`, so it is
not a hard upstream invoice cap — a real constraint the model must not paper over.

### 7.4 Hypothetical capacity models

**These are hypothetical capacity models, not approved execution targets.** No campaign of any size
is authorized. Every figure is a worst-case provider reservation ceiling computed from
code-confirmed tariffs under the labelled assumptions, plus an **UNKNOWN** registry cost. No yield,
conversion or qualification rate is claimed, because none has been measured.

Assumptions, all explicit and all conditional:

- **A1 (conditional).** Registry requests incur no fee. **This is NOT established** — see §7.2. If
  the registry turns out to be priced, every total below is wrong and the model must be rebuilt.
- **A2.** Two provider attempts per organization admitted to enrichment: one to identify the
  official website, one to read a leadership page. **Pure assumption**; the real figure depends on
  retry behaviour and is UNKNOWN.
- **A3.** 3 ¢ worst case per provider attempt (§7.3).
- **A4.** No retries. Each retry adds one provider attempt and 3 ¢. Retry rate UNKNOWN.
- **A5.** No email-verification cost, because none is authorized.
- **A6.** Registry pacing ≤1 request/second per host, from `Crawl-delay: 1`.
- **A7.** Every discovered organization is admitted to enrichment. Unrealistic — qualification will
  reject some — so provider figures are upper bounds.

| Scenario | Registry result count | Registry requests (pages + principals) | Provider attempts | Provider reservation | Registry cost | Registry wall-clock floor | Fits daily provider ceilings? |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 100 organizations | 100 | ⌈100/50⌉ = 2 pages + 100 = **102** | 200 | **$6.00** | UNKNOWN | ~102 s | **yes**, one day |
| 500 organizations | 500 | 10 pages + 500 = **510** | 1 000 | **$30.00** | UNKNOWN | ~510 s (~8.5 min) | **exactly at** both 1 000/day ceilings — only if the workspace does nothing else that day |
| 1 000 organizations | 1 000 | 20 pages + 1 000 = **1 020** | 2 000 | **$60.00** | UNKNOWN | ~1 020 s (~17 min) | **no** — needs ≥2 days at 1 000 attempts/day |

Pagination is now modelled: discovery is ⌈N/50⌉ requests, not one. Principal batching is one
request per organization, because `getRegisteredPersons(identifier, ctx)` is per-organization by
contract (**CODE-CONFIRMED**) and the MVP proposal deliberately declines to propose a batched
`business_id in (...)` query.

Against the budget contract, `MAX_MONTHLY_USD_CENTS = 100 000` ($1 000), so all three provider
reservations sit inside the monthly ceiling (**CODE-CONFIRMED FACT**). Against the quota contract,
all three are expressible within existing limits — the 1 000-organization case simply spans two or
more days. **No constant requires changing for any of them.**

### 7.5 Funnel metrics — the 13 definitions

Measurable definitions with explicit denominators, per `AGENTS.md` §7 RD-01. **All values are
`unknown`; uninstrumented data stays `unknown`, never zero.**

| # | Metric | Denominator | Value |
| --- | --- | --- | --- |
| 1 | Organizations discovered | registry result count across the campaign's discovery pages | unknown |
| 2 | Unique organizations after dedup | metric 1 deduplicated by the canonical **`organizationRegistryKey`** (**CODE-CONFIRMED**, `registry-identity.ts:216` — jurisdiction + registerCode + **entityType** + normalizedIdentifier), via `isSameOrganization` (`registry-record.ts:878`) | unknown |
| 3 | Registry-verified organizations | metric 2 whose record passes `isWellFormedRecordDigest` (`registry-record.ts:943`) — the record builder additionally runs the private `assertRecordEvidence` on construction | unknown |
| 4 | Qualified organizations | metric 3 passing campaign qualification (NAICS + status + geography) | unknown |
| 5 | Official websites identified | metric 4 with a corroborated host | unknown |
| 6 | Named decision-makers discovered | metric 5 with commercial-role evidence on that host | unknown |
| 7 | Attributable professional emails discovered | metric 6 with a `CANDIDATE_NAMED` mailbox on an inspected document | unknown |
| 8 | Verified decision-maker emails | metric 7 — **not measurable**: live email verification is unauthorized | unknown |
| 9 | Human-approved contacts | metric 7 reaching `CONTACT_ACCEPTED` by human decision | unknown |
| 10 | Total campaign cost | settled owner spend for the campaign, **provider-only**; the registry component is UNKNOWN | unknown |
| 11 | Cost per qualified organization | metric 10 ÷ metric 4 | unknown |
| 12 | Cost per verified decision-maker email | metric 10 ÷ metric 8 | unknown — blocked by metric 8 |
| 13 | End-to-end pipeline duration | campaign start → last qualified evidence | unknown |

Metric 2 carries a correction: revision 0 keyed dedup on "jurisdiction + registerCode +
sourceIdentifier", which is **not** the canonical key. The real key includes `entityType` and uses
`normalizedIdentifier`, which matters because **Connecticut's `business_type` vocabulary is
UNKNOWN** — so an unstable entity-type string would split one organization into two keys. That makes
the entityType normalization risk in MVP proposal §5 a *dedup correctness* risk, not merely an
identity-tidiness one.

Rejection-reason counts must be preserved at every stage as bounded allowlisted codes, with distinct
old and new codes kept distinct (`AGENTS.md` §7 RD-01). The stages where this phase predicts the
largest losses — website corroboration (4→5) and the registry-to-website person identity step (6→7,
which §5.4 routes to `REVIEW_REQUIRED` by design) — are where the reason codes must be most
granular. **That prediction is an UNTESTED HYPOTHESIS and is recorded as one, not as a forecast.**

---

## 8. Preserved evidence trust boundaries

### 8.1 Cross-document person identity

The accepted boundary: identical person names and organization hosts do not independently establish
that two records describe the same individual.

**How the proposed MVP satisfies it before any contact can become qualified.** It does not attempt
the merge. A CT registry principal and a website person are held as two separate observations in
two separate role dimensions. `classifyDecisionMakerEvidence` requires the mailbox person and the
role person to agree **within the commercial dimension** — where both come from the same
corroborated host and the same document provenance — and the registry dimension is never used to
satisfy a mailbox association (**CODE-CONFIRMED FACT**, `server/b2b/b2b-role-evidence.ts`).

Namesakes and conflicting affiliation evidence therefore cannot produce an automatic qualification:
the registry-to-website link is a human judgement, surfaced as `REVIEW_REQUIRED`. **No new runtime
safeguard is proposed and Phase 3a is not reopened.**

### 8.2 Trusted commercial evidence construction

The accepted boundary: a canonical digest proves internal evidence integrity, not external source
authenticity.

**What the accepted implementation already does** (**CODE-CONFIRMED FACT**, corrected in
revision 1). More of this boundary exists than revision 0 implied:

- Parser-produced documents and gate-produced mailbox evidence carry `WeakSet` origin marks, so a
  caller cannot forge a structurally valid evidence object (`registry-record.ts`,
  `b2b-organization-jsonld.ts`).
- `RecordRetrievalMeta` **already exists** (`registry-record.ts:498`) with `channel`,
  `sourceLocator`, `observedAt`, `registerAsOf`, `capabilityVersion`, `adapterPolicyVersion`.
- All six of those members **already enter the digest preimage** (`registryRecordDigest`,
  `registry-record.ts:663-683`), and `validateRetrieval` already refuses an unknown channel or a
  non-canonical instant.

**What is genuinely missing, stated precisely.** Three things, and only three:

1. `sourceLocator` is **nullable**, so a record can be built today with no locator at all.
2. There is **no response-content digest** member, so the preimage binds *which locator was
   claimed* but not *what bytes came back*.
3. There is **no validated retrieval host**, so nothing ties the record to `data.ct.gov` rather
   than to any other origin.

Closing those three is what the MVP proposal §6 specifies: a non-null locator on the documented
official host, plus a response-content digest, both inside the preimage. The digest would then
prove "this evidence was built from those bytes"; the pinned, robots-compliant retrieval would
prove the origin. Neither is sufficient alone.

**This is specified as a requirement on future implementation, not implemented here.** Phase 3a is
not reopened to add it (§11).

---

## 9. Implementation sequence and outstanding gates

### 9.1 Proposed sequence

| Step | Work | Authorization needed |
| --- | --- | --- |
| 0 | CTO review of this phase: accept the matrix, rule on the metadata-endpoint judgement call (matrix §1.3), accept or reject the Connecticut recommendation | CTO decision |
| 1 | **Legal review of Connecticut marketing/commercial reuse and personal-data reuse** | Legal gate — blocks everything after it |
| 2 | Bounded contract amendment for the nine documented gaps (MVP proposal §4), still offline and synthetic-fixture-only | CTO approval of the amendment |
| 3 | CT capability catalogue row populated to `DOCUMENTATION_VERIFIED` with every unestablished slot `null`/`UNKNOWN` | CTO approval |
| 4 | CT adapter against synthetic fixtures only; no transport | CTO approval |
| 5 | Per-register pacing and quota governance decision (§6 conclusion 2, Phase 2R §11.3) | CTO decision |
| 6 | Registry transport with pinned DNS, SSRF protection, byte/time caps and `Crawl-delay: 1` pacing | Separate approval |
| 7 | One bounded live read of CT metadata and a **single** small record query to establish status/designation vocabularies | **Separate explicit authorization** — not covered by Phase 3R |
| 8 | Bounded pilot to populate the 13 metrics | Separate approval, with legal sign-off from step 1 |

**Steps 1 and 2 are the critical path.** Step 7 is the smallest possible live step and is called out
separately because establishing the CT `status` and `designation` vocabularies is the one thing that
cannot be done from documentation and that every status and role filter depends on.

### 9.2 Technical gates outstanding

1. CT `status` / `sub_status` / `business_type` / `designation` value vocabularies — UNKNOWN.
2. Whether any per-record change timestamp exists on CT — UNKNOWN; affects freshness policy.
3. Any numeric rate limit on any portal — UNKNOWN for all five states.
4. `RegistryAccessChannel` classification of SODA — contract ambiguity, MVP proposal gap G-8.
5. Nine adapter contract gaps — MVP proposal §4.
6. Quota policy for multi-hundred-organization campaigns — §6 conclusion 2.
7. Per-register pacing mechanism — does not exist.
8. Texas, Florida and California re-check from a different network path.

### 9.3 Legal and access gates outstanding

Superseded in detail by the Connecticut legal feasibility assessment in §12. In summary, three
gates are unresolved for every candidate state:

1. **Marketing / commercial reuse permission — UNKNOWN.** The binding gate (§12.4).
2. **Automated-access permission — UNKNOWN.** No source grants it; robots directives are not a
   grant (§4.4 gate 2).
3. **Access price — UNKNOWN.** No source establishes one, and none states that access is free
   (§4.4 gate 6, §7.2).

Plus, specific to the candidates:

4. Reuse of principal personal data for commercial contact, and the decision **not** to ingest
   residence addresses at all (§12.6).
5. Whether "Public Domain" on a Socrata dataset is a reuse grant or only describes copyright in the
   compilation (§12.3).
6. Colorado's required application disclaimer and its reserved right to compel termination of use,
   should Colorado be implemented.

---

## 10. CTO decision points

Revision 1 **withdraws** revision 0's item 4 (quota policy). That ask rested on a misreading of two
constants; existing B2C limits are adequate and are preserved unchanged (§6 conclusion 2).

1. **Accept or reject Connecticut as conditional primary and Colorado as conditional fallback**,
   noting that the ranking rests on 70 % of the directive's intended basis because commercial
   market relevance and operating cost are both UNKNOWN.
2. **Commission qualified legal counsel** on the §12.9 questions. Nothing proceeds without it, and
   the §12 assessment is explicitly **not** legal sign-off.
3. **Authorize a registry-operator clarification request** to the Connecticut Secretary of the
   State / CT Open Data on the §12.9 operator questions — licence scope, automated-access
   conditions, access price, and any personal-data reuse restriction. These are the cheapest
   possible way to close three gates at once, and asking is not a live data query.
4. **Approve or reject the bounded contract amendment** in MVP proposal §4 (ten gaps).
5. **Rule on gap G-8** — whether SODA is `REGISTRY_REST` or needs a new `OPEN_DATA_REST` channel.
6. **Decide whether to authorize one bounded live read** to establish the CT `status` and
   `designation` vocabularies (sequence step 7). Every status and role filter depends on it, and it
   cannot be done from documentation.
7. **Approve or reject the bounded 20-organization pilot policy** in §13 — subject to §12 legal
   clearance, which it does not substitute for.
8. **Decide whether to re-check Texas, Florida and California** from another network path, given
   they are the three largest markets and this phase established nothing about them.
9. **Supply demand evidence, or confirm that state-level market relevance stays UNKNOWN** and the
   ranking stands on source capability alone.

---

## 11. Phase 3R restriction compliance

| Restriction | Compliance |
| --- | --- |
| Live business-record queries | None. No `/resource/`, `rows.csv` or `/export` endpoint was called |
| Registry API execution | None. Metadata endpoints only; see matrix §1.3 for the line applied and flagged |
| Automated portal scraping | None. One GET per state landing page, no form submitted, no retry against a refusing host |
| Access restrictions bypassed | **None.** 20 states' blocks, Colorado SOS's 403 and Florida's 403 were all honoured. No user-agent spoofing, no retry, no alternative route attempted |
| Bulk-data downloads | None |
| Account creation, API-key creation | None |
| Contract or subscription acceptance | None |
| Real personal-data ingestion | None. No business record and no person record was retrieved |
| Paid provider requests | None |
| Live email verification | None |
| Registry adapter / transport implementation | None |
| Database persistence, Prisma, schema, migrations | None |
| Candidate changes | None |
| B2C runtime changes | None. §6 is read-only analysis |
| Campaign execution, email sending | None |
| Staging activation, deployment, merge | None |
| Runtime capability catalogue | **Unchanged.** `server/b2b/registry-us-state-catalogue.ts` not modified; all 50 rows remain `NOT_ASSESSED` |
| Phase 3a reopened | **No.** No file under `server/b2b/` or `test/` modified |
| Third-party inventories as authority | **None.** Used only as leads; every claim traces to a `.gov` source or a recorded measurement |

**Phase 3b, adapter implementation, live access, paid execution, staging, deployment and merge
remain HOLD.**

---

## 12. Connecticut legal feasibility assessment

**This is an engineering assessment of official source material. It is not legal advice and it is
not legal sign-off.** It records what official sources state, what follows from them, and what
requires qualified counsel or registry-operator clarification. Where a source could not be read,
that is recorded as UNKNOWN rather than filled in.

### 12.1 Why GDPR applies at all

**OFFICIAL SOURCE FACT** (GDPR Art. 3(1), EUR-Lex consolidated text): the Regulation applies to
processing "in the context of the activities of an establishment of a controller or a processor in
the Union" and "regardless of whether the processing takes place in the Union or not." The text
does not condition this on where the data subjects are.

**INFERENCE.** The controller here is EU-established. Therefore **processing US professionals'
personal data is in scope of the GDPR**, notwithstanding that every data subject is in the United
States and every source is a US public register. US law does not displace this; it adds to it.
Connecticut compliance and GDPR compliance are **cumulative, not alternative**. This is the single
most consequential legal finding in this section, and it means the applicable standard is the
stricter of the two at every stage.

**OFFICIAL SOURCE FACT** (Art. 4(1)): personal data is "any information relating to an identified
or identifiable natural person", identifiable "directly or indirectly, in particular by reference
to an identifier such as a name". A Connecticut principal's first and last name, with their
officer-or-director designation and their organization, is therefore personal data. The register
being public does not change that.

### 12.2 Stage-by-stage legal separation

The directive requires that a legal basis for one stage must not automatically authorize another.
Mapping the pipeline accordingly:

| Stage | Personal data involved? | Candidate basis | Assessment |
| --- | --- | --- | --- |
| 1. Organization discovery | **No** — organization name, NAICS, status, address, identifier | n/a for GDPR | Organization data is not personal data. **The cleanest stage; a pilot confined to it processes no personal data at all** |
| 2. Registry identity verification | **No** | n/a | Same as stage 1 |
| 3. Personal-data enrichment (CT principals) | **Yes** — names, designation, addresses | Art. 6(1)(f) legitimate interests, subject to the balancing test | **Requires** an Art. 14 notice, a documented balancing assessment, and data minimisation (§12.6). First point at which GDPR duties attach |
| 4. Email attribution (website evidence) | **Yes** — name + work mailbox | Art. 6(1)(f) | Separate purpose from stage 3 and needs its own justification. Discovering a mailbox is not authority to use it |
| 5. Email verification | **Yes** | Art. 6(1)(f) | Not authorized; involves disclosing the address to a third-party processor, triggering Chapter V if that processor is outside the EU |
| 6. Contact acceptance | **Yes** | human decision under existing controls | Unchanged by this analysis |
| 7. Commercial email sending | **Yes** | Art. 6(1)(f) **plus** CAN-SPAM, **plus** the absolute Art. 21(2) objection right | **The strictest stage.** A lawful basis for stages 1–4 confers nothing here |

`AGENTS.md` §4.5 already encodes exactly this separation —
`SOURCE_HINT` ≠ `QUALIFIED_EVIDENCE` ≠ `CONTACT_ACCEPTED` ≠ `SEND_ELIGIBLE` — so the existing
contract structure is already the right shape for the legal requirement.

### 12.3 Dataset reuse and the "Public Domain" label

**OFFICIAL SOURCE FACT** (matrix §4.1 E): the Business Master and Principals datasets each declare
`license.name` = "Public Domain", with `termsLink` null. The Agents dataset declares no licence.
`data.ct.gov/terms` disclaims warranty and reserves discontinuation, and is **silent** on automated
access, rate limits, commercial use, redistribution and attribution. `portal.ct.gov/datapolicy` is a
Data and Policy Analytics landing page with no reuse terms.

**INFERENCE, offered for counsel to confirm or reject.** A public-domain designation speaks to
rights in the *compilation* — copyright and database rights. It does not purport to authorize any
particular *processing* of personal data contained in the compilation, and under GDPR it cannot:
Art. 6 requires a basis for the processing, which a licence does not supply. So "Public Domain" is
best read as removing one obstacle (IP) while leaving the data-protection question entirely open.
**UNKNOWN:** whether Connecticut intends the designation to carry any reuse permission at all.

### 12.4 Commercial and marketing reuse — the binding gate

**UNKNOWN, and unresolved after this phase.** No official Connecticut source read states that the
register may be used for commercial solicitation of the people in it. The matrix records
`licence.marketingReusePermitted` as UNKNOWN, and nothing in this section changes that.

Two sources that would have addressed it could not be read: `cga.ct.gov` refused connections
(`ECONNREFUSED 159.247.160.63:443`) on four attempts from two independent clients, so **neither the
Connecticut Data Privacy Act statutory text nor the Connecticut FOIA text was read.** That is a
material gap, not a null result, and §12.9 routes it to counsel.

### 12.5 Connecticut Data Privacy Act — partially established

Read: the Connecticut Attorney General's CTDPA page (`portal.ct.gov/ag/...`), a secondary official
summary. **The statute itself was not read** (§12.4).

| Item | Finding | Class |
| --- | --- | --- |
| Applicability | Applies to persons conducting business in CT or targeting products/services to CT residents that "Controlled or processed the personal data of at least 35,000 consumers, excluding data processed solely to complete payment transactions" or "Offered consumers' personal data for sale in trade or commerce" | OFFICIAL SOURCE FACT (AG page) |
| **"Consumer" scope — the decisive question** | The AG page states the Act "does not protect an individual acting in an employment context, such as applying for a job", and protects residents "acting in an individual or household context". **It does not address a person acting in a commercial or business-owner capacity.** Whether a company officer named in the register is a "consumer" is therefore **UNRESOLVED** | UNKNOWN |
| Personal data | "any information that can be linked to an identifiable individual, excluding publicly available information" | OFFICIAL SOURCE FACT (AG page) |
| "Publicly available information" | **No definition on the AG page**, and the statutory definition was not read. Whether a state business register counts is **UNKNOWN** — and it is the hinge on which CTDPA applicability to this use case turns | UNKNOWN |
| Opt-out rights | Sale of personal data; targeted advertising; profiling with legal or significant effect | OFFICIAL SOURCE FACT (AG page) |
| Assessments | Required before processing presenting "a heightened risk of harm", including targeted advertising, sale, and profiling | OFFICIAL SOURCE FACT (AG page) |
| Direct marketing / commercial email provision | None on the AG page; statutory position **UNKNOWN** | UNKNOWN |

**INFERENCE.** Two independent CTDPA exits may exist — the commercial-context question and the
publicly-available-information exclusion — and **neither is established**. Prudent engineering
assumption: design as though CTDPA applies, since the cost of doing so (minimisation, opt-out
honouring, assessment) is work the GDPR requires anyway.

### 12.6 Data minimisation — what will not be collected

**OFFICIAL SOURCE FACT** (Art. 5(1)(c)): personal data must be "adequate, relevant and limited to
what is necessary in relation to the purposes for which they are processed".

Applying that to the Connecticut Principals schema, the following are **excluded by design** and
must be dropped at the parser, not merely left unused:

| Field | Decision | Reason |
| --- | --- | --- |
| `residence_address`, `residence_street_address*`, `residence_city`, `residence_state`, `residence_zip_code`, `residence_country`, `residence_internationaladdress` | **Never ingested** | Home addresses of private individuals. Not necessary for any pipeline stage. The directive forbids collecting them |
| CT Agents dataset in its entirety (incl. `agent_phone`, `email`) | **Never ingested** | Agents are excluded as decision-makers by directive §6, and the dataset declares no licence |
| `woman_owned_organization`, `veteran_owned_organization`, `minority_owned_organization`, `organization_is_lgbtqi_owned`, `org_owned_by_person_s_with` | **Never ingested** | **OFFICIAL SOURCE FACT** (Art. 9(1)): processing data revealing "racial or ethnic origin" or "a natural person's sex life or sexual orientation" is prohibited absent an Art. 9(2) condition. These flags are organization attributes but can reveal Art. 9 categories about identifiable owners. Not necessary for any stage, and Art. 35(3)(b) would additionally point at a DPIA for large-scale special-category processing |
| `business_email_address` | Ingested as an organization attribute, **never promoted** to contact evidence | Generic organization inbox; excluded by the accepted mailbox classifier |
| `date_of_birth`, national identity codes | Not present in CT, and **not sought** in any state | Unnecessary |

What **is** necessary for stage 3: principal given name, family name, `designation`, `type`
(individual vs business), and the `business_id` join key. That is the whole set.

### 12.7 Transparency and objection obligations

| Obligation | Official text | Engineering consequence |
| --- | --- | --- |
| Art. 14(1)–(2) notice, data not obtained from the subject | Must provide controller identity, purposes and legal basis, categories of personal data, recipients, storage period, "the legitimate interests pursued by the controller", and "(f) from which source the personal data originate, and if applicable, whether it came from publicly accessible sources" | A standing public privacy notice naming the Connecticut register as the source, plus the Art. 6(1)(f) interest, must exist **before** stage 3 runs |
| Art. 14(3)(a)–(b) timing | "at the latest within one month"; and where the data are used to communicate with the subject, "at the latest at the time of the first communication to that data subject" | The notice must be delivered **in the first outreach email itself**. This is a hard design requirement on the sending stage |
| Art. 14(5)(b) exemption | Applies where notice "proves impossible or would involve a disproportionate effort", "including making the information publicly available" | May reduce the burden for stage 3, but **cannot** be relied on for stage 7, where 14(3)(b) bites directly |
| Art. 21(2)–(3) objection | "Where personal data are processed for direct marketing purposes, the data subject shall have the right to object at any time"; on objection "the personal data shall no longer be processed for such purposes" | **Absolute. No balancing test** — the balancing in 21(1) does not apply to direct marketing. An objection must stop processing for marketing, permanently |
| Art. 21(4) | The right must be "explicitly brought to the attention of the data subject" at the latest at the first communication | The objection right must be stated in the first email, alongside the Art. 14 notice |
| Art. 5(1)(d)–(e) | accuracy, "kept up to date"; storage "no longer than is necessary" | A retention and refresh policy is mandatory, not optional. The CT register's daily cadence supports accuracy; §9.1 of the MVP proposal sets the staleness bound |
| Art. 5(2) | the controller "shall be responsible for, and be able to demonstrate compliance" | The balancing assessment and the retention policy must be written down, not merely followed |

**The GDPR objection right is stricter than the CAN-SPAM opt-out and subsumes it.** Honouring
Art. 21(2) permanently and immediately satisfies the CAN-SPAM 10-business-day rule by construction,
so a single suppression mechanism built to the GDPR standard covers both.

### 12.8 CAN-SPAM — established, and less restrictive than GDPR

**OFFICIAL SOURCE FACTS** (FTC compliance guide; 15 U.S.C. §§7702, 7704, 7706, 7707; 16 C.F.R. 316):

| Item | Finding |
| --- | --- |
| **Prior consent** | **Not required.** CAN-SPAM is an opt-out regime. FTC: "While you don't need to get members' consent to send them marketing emails." "Affirmative consent" (§7702(1)) appears only as a narrow exemption from the advertisement-label duty |
| **B2B** | **No exemption.** FTC: "The law makes no exception for business-to-business email" |
| Header and from-line | §7704(a)(1): must not be "materially false or materially misleading"; must identify who initiated the message |
| Subject line | §7704(a)(2): must not be "likely to mislead a recipient, acting reasonably under the circumstances" |
| Advertisement identification | §7704(a)(5)(A)(i): "clear and conspicuous identification that the message is an advertisement or solicitation" |
| Physical address | §7704(a)(5)(A)(iii): "a valid physical postal address of the sender" |
| Opt-out mechanism | §7704(a)(3)(A): "a functioning return electronic mail address or other Internet-based mechanism", working "for no less than 30 days after the transmission of the original message" |
| Opt-out deadline | §7704(a)(4)(A)(i): no "more than 10 business days after the receipt of such request" |
| Address transfer after opt-out | §7704(a)(4)(A)(iv) prohibits selling, leasing, exchanging or transferring the address; FTC: "you can't sell or transfer their email addresses, even in the form of a mailing list" |
| **Harvesting** | §7704(b)(1)(A)(i) targets addresses "obtained using an automated means from an Internet website … operated by another person" where the site stated it "will not give, sell, or otherwise transfer addresses", requiring "actual knowledge, or knowledge fairly implied"; §7704(b)(1)(A)(ii) targets "combining names, letters, or numbers into numerous permutations" |
| Penalties | FTC: "Each separate email in violation of the CAN-SPAM Act is subject to penalties of up to $53,088" (figure from a January 2024 page edit; **not verified as current**) |
| Enforcement | FTC; and §7706(f) state attorneys general "as parens patriae" |
| Preemption | §7707(b)(1): supersedes state statutes expressly regulating commercial email "except to the extent that any such statute … prohibits falsity or deception"; §7707(b)(2) preserves non-email-specific state law (trespass, contract, tort, fraud, computer crime) |

**Two findings worth drawing out.** First, the harvesting prohibition is **directly relevant** and
the accepted architecture already satisfies it twice over: §7704(b)(1)(A)(ii)'s permutation
prohibition is precisely what the accepted "no guessed email permutations" rule forbids, and
§7704(b)(1)(A)(i) is why robots and site-notice compliance is a legal matter and not merely good
manners. Second, **CAN-SPAM preemption does not help**: it displaces state *email* statutes, not
the CTDPA or the GDPR, so the strictest applicable standard remains the GDPR's.

### 12.9 Questions requiring qualified counsel or operator clarification

**For the Connecticut Secretary of the State / CT Open Data** (operator clarification; asking is not
a data query, and closes three gates at once):

1. What is the intended scope of the "Public Domain" designation on `n7gp-d28j` and `ka36-64k6` —
   does it extend to commercial reuse, and to reuse of the personal data in the Principals dataset?
2. Are there conditions on automated access to the SODA API beyond `robots.txt`, and is there a
   request-rate or volume limit the operator wishes to state?
3. Is there any fee, now or contemplated, for API or bulk access?
4. Does the Secretary of the State impose any restriction on using register data to solicit the
   persons named in it?
5. What are the permitted values of `status`, `sub_status`, `business_type` and `designation`?
   (Technical, but the cheapest route to resolving §9.2 item 1 without a live record read.)

**For qualified legal counsel:**

6. Does the CTDPA's "consumer" definition exclude an individual acting in a commercial or
   business-owner capacity, as distinct from the employment context the AG page names?
7. Does the CTDPA's "publicly available information" exclusion cover a state business register, and
   does compiling register data with website data defeat that exclusion?
8. Does Connecticut law or FOIA restrict commercial reuse or resale of register records? (Statutory
   text unread — `cga.ct.gov` unreachable.)
9. Is Art. 6(1)(f) legitimate interests a sustainable basis for stages 3, 4 and 7 against US-based
   professionals, and what does the balancing assessment need to contain?
10. Can the Art. 14(5)(b) disproportionate-effort exemption be relied on for stage 3, given that
    stage 7 requires notice at first communication regardless?
11. Does any ePrivacy/PECR-equivalent consent requirement in the controller's own member state
    apply to B2B email sent to non-EU recipients, over and above the GDPR?
12. Does engaging a non-EU email-verification processor (stage 5) trigger Chapter V, and which
    transfer mechanism applies?
13. Is a DPIA required under Art. 35 for systematic registry-plus-web enrichment at scale?
14. Does the published penalty figure of $53,088 per email remain current for 2026?

### 12.10 Engineering conclusion

**Stages 1 and 2 process no personal data and are the only stages this assessment can clear on
engineering grounds** — subject still to the licence, access and price gates, which are commercial
and not resolved by this section. **Every stage from 3 onward requires legal clearance that does not
exist.** The §13 pilot is therefore designed so that its personal-data stages can be switched off
independently of its organization stages.

---

## 13. Proposed bounded pilot policy — maximum 20 organizations

**Proposal only. Not authorized, not implemented, and subject to §12 legal clearance, which it does
not substitute for.** It preserves every existing authorization, quota and budget control and
**requires no change to any B2C constant**.

### 13.1 Ceilings

| Ceiling | Value | Basis |
| --- | --- | --- |
| Organizations discovered (registry result count) | **20** | directive §4 maximum |
| Registry discovery requests | **1** | ⌈20/50⌉ = 1 page at `MAX_SEARCH_RESULTS = 50` |
| Registry person requests | **≤20** | one per organization; `getRegisteredPersons` is per-organization by contract |
| **Total registry requests** | **≤21** | sum of the two above; a hard campaign cap, not a target |
| Registry request pacing | **≤1 / second / host** | self-imposed, from `Crawl-delay: 1` |
| Organizations admitted to enrichment | **≤20** | no fan-out beyond the discovered set |
| Search-provider requests | **≤40** | assumption A2: ≤2 per organization |
| LLM calls | **≤40** | bundled in the same envelopes; no separate call |
| Retry attempts | **≤10 total** for the campaign | bounded, and each consumes one provider attempt |
| **Total provider attempts** | **≤50** | 40 + 10 retries. Against `RESEARCH_MAX_USER_DAILY_LIMIT = 1000` and `RESEARCH_DAILY_WORKSPACE_LIMIT = 1000`, this is 5 % of one day's allowance |
| Candidate count | **≤20** | exactly `RESEARCH_MAX_CANDIDATES`; the `maxCandidates` preference set to 20, its existing permitted maximum |
| Concurrency | **1** | well inside `RESEARCH_MAX_USER_CONCURRENCY = 3` |
| **Financial reservation** | **≤150 ¢ ($1.50)** | 50 attempts × 3 ¢ worst case, reserved through the existing ledger |
| **Total approved spend** | **≤150 ¢ ($1.50)**, provider-only | plus an **UNKNOWN** registry cost, which must be established before the pilot runs |

**No constant changes.** The pilot fits inside every existing ceiling, and the `maxCandidates`
preference of 20 is already permitted by `validateResearchPreferences`.

### 13.2 Staging, so the legal gates bind independently

| Phase | Stages | Personal data | Precondition |
| --- | --- | --- | --- |
| **13.2a** | 1–2: organization discovery and registry identity verification | **none** | licence, access and price gates resolved (§4.4) |
| **13.2b** | 3: registry principals | **yes** | 13.2a complete **and** §12 legal clearance for stage 3 |
| **13.2c** | 4: website and email attribution | **yes** | 13.2b complete **and** clearance for stage 4 |
| **13.2d** | 6–7: acceptance and sending | **yes** | separate Founder authorization and the existing sending controls. **Not part of this pilot proposal** |

Phase 13.2a is the one that can be cleared without a personal-data decision, and it is where the
genuinely uncertain engineering questions live — does the NAICS filter select the right
organizations, is the identity key stable, does pagination behave. **Running 13.2a alone would
retire most of the technical risk at zero personal-data exposure**, and that is the recommended
first step.

### 13.3 What the pilot measures

The 13 metrics in §7.5, with denominators at pilot scale. Phase 13.2a populates metrics 1–4 only;
metrics 5–9 require 13.2c; metric 8 stays unmeasurable while email verification is unauthorized.

### 13.4 Stop conditions

Abort and report, do not retry: any `ACCESS_DENIED`; any `RATE_LIMITED` beyond one honoured
`Retry-After`; any schema-shape change; any registry response exceeding byte or time caps; the
retry budget reaching 10; the financial reservation reaching 150 ¢; or any registry cost becoming
known and non-zero.

### 13.5 Preserved controls

Owner budget reserve/settle with an immutable approval envelope and price version; daily and
concurrency quota reservations under the existing transactional membership lock; task leases with
stale-lease recovery and no replay of ambiguous possibly-billed work; workspace membership checks
with post-fetch revalidation; bounded allowlisted reason codes with no personal data in logs, test
output, CI artifacts or PRs; and the unchanged separation of `QUALIFIED_EVIDENCE` from
`CONTACT_ACCEPTED` and `SEND_ELIGIBLE`.

---

## 14. Revision 1 correction summary

| Finding | What revision 0 said | What revision 1 says | Where |
| --- | --- | --- | --- |
| **P1-01** evidence scope | "Portal-scraping discovery is not a viable architecture for the United States"; "It can never deliver the email"; "No state register examined publishes the organization's website" | Scoped to the evidence: blocks are **observed HTTP restrictions on one date from one network**, binding as observed, legally UNKNOWN, and not nationwide; schema absences are scoped to the **six inspected schemas**, with the other 44 states UNKNOWN. Registry-first is corroborated, not proven | matrix §2, §3.3, §5.2, §7 items 9–11; feasibility §2, §3 |
| **P1-02** unknown operating cost | Registry cost `$0.00`, "documented absence of a fee"; operating cost scored **5/5** for all five states; gate 6 **PASS** | Registry cost **UNKNOWN** — no price published and no statement that access is free. Operating cost **excluded** from the scorecard as UNKNOWN; weights renormalized to 70 %; **ranking recalculated**; gate 6 **UNRESOLVED**; scenarios carry an explicit unquantified registry component and a conditional assumption A1 | matrix §4.0, §4.1 C, §5.1, §7, §8; feasibility §4.2, §4.3, §4.4, §7.2, §7.4 |
| **P1-03** automated access | Gate 2 **"PASS with residual"**, citing `robots.txt` and `Crawl-delay: 1` | Gate 2 **UNRESOLVED**. A robots directive is an access *policy*, not a permission, and not commercial reuse permission. `automatedAccessPermitted` stays UNKNOWN; no state may become `IMPLEMENTABLE` on three unresolved gates | matrix §4.0, §8; feasibility §4.4 |
| **P2-01** dedup key | metric 2 keyed on "jurisdiction + registerCode + sourceIdentifier" | The canonical **`organizationRegistryKey`** (jurisdiction + registerCode + **entityType** + normalizedIdentifier) via `isSameOrganization`. Because CT's `business_type` vocabulary is UNKNOWN, the entityType normalization risk is a **dedup correctness** risk | feasibility §7.5; MVP §5, §7.3 |
| **P2-01** counters | "calls" used loosely for everything | Four separate counters defined with their separate limits: registry result count, registry requests, provider attempts, candidate count | feasibility §7.1 |
| **P2-01** scenarios | one discovery call; no pagination | ⌈N/50⌉ discovery pages + one principal request per organization; registry-request totals 102 / 510 / 1 020; labelled **hypothetical capacity models**, not execution targets | feasibility §7.4 |
| **P2-01** quota claim | "`RESEARCH_MAX_CANDIDATES = 20` and a 2-attempts-per-user-per-day default cannot express a 500- or 1 000-organization campaign"; a quota-policy decision was requested | **Withdrawn — the claim was wrong.** `…USER_WORKSPACE_LIMIT = 2` is a *default*, not a cap (ceiling is `RESEARCH_MAX_USER_DAILY_LIMIT = 1000`); `RESEARCH_MAX_CANDIDATES = 20` bounds the `maxCandidates` *preference*, i.e. candidates, not attempts. Existing limits are adequate and **preserved unchanged** | feasibility §6, §7.1, §10 |
| **P2-01** invented function | metric 3 cited `verifyNormalizedRegistryRecord` | **No such export exists.** The real API is `isWellFormedRecordDigest` (`registry-record.ts:943`), plus the private `assertRecordEvidence` run by the builders. All other cited functions were re-verified against the repository and do exist | feasibility §7.5 |
| **P2-01** retrieval provenance | implied the whole retrieval-provenance boundary was new | **`RecordRetrievalMeta` already exists** and all six members already enter the digest preimage. Only three things are missing: a non-null locator, a response-content digest, and a validated host | feasibility §8.2; MVP §6 |
| **§3** legal research | deferred to a future review | Connecticut legal feasibility assessment added: GDPR applies via Art. 3(1); stage separation; minimisation exclusions; Art. 14/21 obligations; CAN-SPAM established; CTDPA partial (statute unreachable); 14 questions for counsel and the operator | feasibility §12 |
| **§4** pilot policy | none | Bounded 20-organization pilot with 13 separate ceilings, staged so personal-data phases gate independently; **no B2C constant changes** | feasibility §13 |
