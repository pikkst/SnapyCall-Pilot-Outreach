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

The directive asks for the shortest evidence-backed path to a working, commercially useful USA B2B
discovery pipeline. Six findings determine it.

1. **Portal scraping is not a US strategy.** Twenty of fifty state registry portals returned an
   explicit automated-access block to a single plain GET; four more served JavaScript-only shells
   (**MEASURED OBSERVATION**, 2026-12-05). §11 forbids bypassing any of it. The registry-first,
   open-data-first architecture already accepted is not merely preferable — it is the only lawful
   option at scale.
2. **Only five states publish their register as machine-readable open data**: Colorado,
   Connecticut, New York, Oregon, Pennsylvania. The other 45 are **UNKNOWN**, not unsupported.
3. **Connecticut is the only state found that can serve the whole discovery funnel.** It is alone
   in publishing an organization register *and* a linked officer/director principals register, both
   daily and both declared Public Domain, with a NAICS code on the organization record. Its
   weighted score is 96.4 against 76.4 for the runner-up (§4).
4. **No US state register publishes a person email. None publishes the company website either.**
   This is uniform across all five verified states and across California's documented field list.
   The registry supplies organization identity, industry, geography and officer *names*; email
   attribution must come from the organization's own site through the accepted named-mailbox gate.
   Any US plan that assumes a registry email field is unimplementable.
5. **The accepted adapter contract cannot currently express a US discovery query.** The contract
   was deliberately built to refuse enumeration, and the side effect is that a bounded
   "NAICS + state + active" query — the exact query that makes Connecticut valuable — has neither
   an identifier nor an organization name and is therefore rejected by
   `normalizeSearchCriteria` (**CODE-CONFIRMED FACT**). Nine contract gaps are documented in the
   MVP proposal; a bounded amendment is proposed and **not implemented**.
6. **The blocking gate is legal, not technical.** `licence.marketingReusePermitted` is **UNKNOWN**
   for all five states. A Public Domain label on a dataset says nothing about whether personal data
   drawn from it may be used for commercial outreach. No state may move to `IMPLEMENTABLE` until
   that is resolved by legal review.

**Recommendation:** primary adapter **Connecticut**; fallback **Colorado**, for organization
discovery only. Both recommendations are conditional on the legal gate in §9.3, and neither
authorizes any implementation.

---

## 3. Business objective mapped to evidence

The directive's pipeline, with what this research establishes about each stage. "Registry" means
the five verified states.

| # | Stage | Can the registry serve it? | Evidence |
| --- | --- | --- | --- |
| 1 | Organization discovery | **Yes, in CT and CO.** CT by NAICS + geography + status + formation date; CO by geography + status + type + formation date | Matrix §4.1 B, §4.2 B |
| 2 | Registry identity verification | **Yes, in all five.** CT has the strongest documented semantics, incl. domestic-vs-foreign on the field | Matrix §4.1 A |
| 3 | Organization qualification | **Partly.** CT alone supports industry qualification from the register. Size, revenue and headcount: **absent everywhere** | Matrix §5.1 |
| 4 | Official website identification | **No. Zero of five states publish a company URL** | Matrix §5.2 |
| 5 | Decision-maker discovery | **Partly, in CT only**, and coarsely: `designation` is "Whether designated an officer or director" — no title. Partly in NY (`chairman_name`). Not at all in CO | Matrix §4.1 D, §4.3 |
| 6 | Email attribution | **No. Zero of five states publish a person email** | Matrix §5.2 |
| 7 | Email verification | Out of scope — not authorized, and no cost is established | §7.4 |
| 8 | Human approval | Unchanged. Existing separate approval controls apply | `AGENTS.md` §4.5 |

**INFERENCE.** The registry carries stages 1–3 and contributes *names* to stage 5. Stages 4, 6 and
the commercial-role half of 5 must be served by the organization's own website through the existing
approved search-provider and public-page infrastructure. That division of labour is the single most
important design consequence of this phase, and it is precisely the two-independent-role-dimensions
model the accepted architecture already encodes — which is a corroboration, not a coincidence.

**The directive's requirement that "the first registry adapter must support a meaningful discovery
workflow, not merely verification of already-known company identifiers" is satisfied by
Connecticut and by no other verified state on its own terms:** CT is the only one where a campaign
can begin from a *market definition* ("active manufacturers in Hartford County") rather than from a
list of companies someone already had.

---

## 4. Progressive state prioritization

### 4.1 Candidate set

The five states with a verified machine-readable register. No state with an unverified route is
scored, because scoring it would require inventing facts. California, Texas and Florida are
**explicitly excluded from scoring** and the reasons are recorded in matrix §3.4 — not because they
are poor candidates but because this phase established nothing about them.

### 4.2 Weights, and the one adjustment

The directive's weights are used unchanged except for one documented adjustment.

| Dimension | Directive weight | Used | Note |
| --- | --- | --- | --- |
| Organization discovery capability | 25 % | **29.4 %** | renormalized |
| Identity / organization data completeness | 15 % | **17.6 %** | renormalized |
| Relevant management-role availability | 15 % | **17.6 %** | renormalized |
| **Commercial market relevance** | 15 % | **excluded** | see below |
| Operating cost | 15 % | **17.6 %** | renormalized |
| Integration complexity | 10 % | **11.8 %** | renormalized |
| Data freshness | 5 % | **5.9 %** | renormalized |

**Justification for the adjustment, as §4 requires.** The directive states: "If commercial demand
cannot be established from reliable evidence, record it as `UNKNOWN`. Do not invent market
relevance or automatically assign a favorable score."

This phase established **no** evidence about the target customer's demand distribution across US
states. There is no customer-demand dataset, no pilot, and no approved research into it. Scoring
the dimension for any state would be invention; scoring it identically for all five would silently
assert that state markets are equivalent, which is also a claim without evidence.

Therefore **commercial market relevance is recorded as UNKNOWN for all five states** and its 15 %
is redistributed proportionally across the six dimensions that *do* have evidence. The ranking
below is explicitly a ranking on **source capability, cost and freshness only**. If the Founder or
CTO supplies demand evidence, the dimension can be scored and the ranking must be recomputed — and
it could change the answer, because Connecticut is a small state.

**This is the most significant limitation of the recommendation in §4.5 and it is deliberately not
buried.** Connecticut wins on source quality. Whether Connecticut is where the customers are is
unknown.

### 4.3 Scores

Each dimension scored 0–5 against the matrix evidence, then weighted.

| Dimension (weight) | CT | CO | NY | OR | PA |
| --- | --- | --- | --- | --- | --- |
| Organization discovery (29.4) | **5** — NAICS + geo + status + date | 4 — geo + status + type + date, no industry | 3 — geo + type + date, no industry, status not a field | 3 — geo + type + date, no industry | 2 — county/city + type + date; primary dataset is counts |
| Identity completeness (17.6) | **5** — 63 cols, ALEI, domestic/foreign on the field | 4 — 35 cols, formation jurisdiction | 3 — 30 cols, no formation place, no dissolution | 3 — 19 cols | 2 — 22 cols |
| Management roles (17.6) | **4** — officer/director principals, linked; no title | 1 — registered agents only | 2 — `chairman_name` only; fill rate UNKNOWN | 3 — `associated_name_type` exists, vocabulary UNKNOWN | 2 — `party_type`, vocabulary UNKNOWN |
| Commercial market relevance | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| Operating cost (17.6) | **5** — no documented fee | **5** | **5** | **5** | **5** |
| Integration complexity (11.8) | **5** — one platform, documented join key | **5** — single dataset | **5** | **5** | 4 — depends on a derived filtered view |
| Data freshness (5.9) | **5** — daily | **5** — daily | 2 — monthly | 4 — weekly | 3 — monthly |
| **Weighted total** | **96.4** | **76.4** | **67.0** | **72.9** | **56.4** |

### 4.4 Mandatory eligibility gates

These are pass/fail and apply regardless of score. **A high score must never override an
unresolved legal or access restriction.**

| Gate | CT | CO | NY | OR | PA |
| --- | --- | --- | --- | --- | --- |
| 1. Established official access route | **PASS** | **PASS** | **PASS** | **PASS** | PASS (derived view) |
| 2. Established automated-access conditions | **PASS with residual** — `robots.txt` permits the record path, `Crawl-delay: 1`; no numeric quota published | PASS with residual | PASS with residual | PASS with residual | PASS with residual |
| 3. Sufficiently clear licensing / reuse conditions | **FAIL — marketing reuse UNKNOWN** | **FAIL** — plus terms reserve the right to compel termination of use | **FAIL** — no licence declared at all | **FAIL** — no licence on the usable dataset | **FAIL** — licence clearest of the five, marketing reuse still UNKNOWN |
| 4. Documented organization identity semantics | **PASS — strongest** | PASS | PASS | PASS | PARTIAL |
| 5. Credible discovery or verification use case | **PASS — discovery** | PASS — discovery, organizations only | PASS — verification | PASS — verification | PARTIAL |
| 6. Understandable operating costs and limitations | **PASS** | **PASS** | **PASS** | **PASS** | **PASS** |

**Gate 3 fails for every candidate.** No state is `IMPLEMENTABLE` today. The recommendation below
is a *conditional* recommendation of which state to prepare, not a clearance to build.

### 4.5 Recommendation

**Primary: Connecticut** — `US-CT`, Office of the Secretary of the State, Business Services
Division; Connecticut Business Registry via the `data.ct.gov` SODA API, datasets `n7gp-d28j`
(Business Master) and `ka36-64k6` (Principals).

Chosen because it is the only verified state that can run the funnel end to end: industry-based
organization discovery, the strongest documented identity semantics, a linked officer/director
register, daily refresh, a declared Public Domain licence on both datasets needed, and no
documented fee. It scored 96.4 of a possible 100 on the evidence-backed dimensions.

**Fallback: Colorado** — `US-CO`, Colorado Department of State; "Business Entities in Colorado"
`4ykn-tg5h` via `data.colorado.gov`.

Chosen on score (76.4) and on scale: a daily-refreshed register of corporations and LLCs since
1864, with 1 327 227 records at initial publish. **Its limitation must be stated whenever it is
named: Colorado publishes no officers or directors at all — only registered agents — and under §6 a
registered agent never automatically qualifies as a decision-maker.** A Colorado adapter therefore
delivers stages 1–3 of the pipeline and hands 100 % of decision-maker discovery to website
evidence. It is a fallback for *organization discovery*, not a substitute for Connecticut.

**Not recommended for first implementation:** Oregon (72.9 — strong lead on
`associated_name_type`, vocabulary undocumented), New York (67.0 — monthly, no declared licence),
Pennsylvania (56.4 — counts dataset, derived view dependency).

**Both recommendations are conditional on eligibility gate 3.** Neither authorizes implementation,
live access, account creation or spending.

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
| `server/research-budget.js` (247 L) | Owner-wide provider-agnostic monetary ledger; `MIN_MONTHLY_USD_CENTS = 100`, `MAX = 100 000`; reserve/settle; "Only a separately validated provider-specific price contract may pass a worst-case reservation here" | **High, reuse as-is** for provider spend | **A zero-cost registry call has no price contract and must not be forced through the ledger.** Registry quota needs its own governance (Phase 2R §11.3 already records this gap) | Immutable approval envelope; feature flags are not spending authorization |
| `server/research-quota.js` (226 L) | Durable conservative attempt reservations; `RESEARCH_DAILY_USER_WORKSPACE_LIMIT = 2`, `RESEARCH_DAILY_WORKSPACE_LIMIT = 1000`, `RESEARCH_MAX_CANDIDATES = 20`, `RESEARCH_MAX_USER_CONCURRENCY = 3`, `RESEARCH_MAX_WORKSPACE_CONCURRENCY = 5`, `RESEARCH_LEASE_SECONDS = 120`; membership lock held while reserving both scopes | **High** for provider calls | **Blocking mismatch: `RESEARCH_MAX_CANDIDATES = 20` and a default of 2 attempts per user per day cannot express a 500- or 1 000-organization campaign.** Needs an explicit quota-policy decision, not a quiet constant change | Either scope hitting its limit rolls back both. Must stay transactional |
| `server/research-price-policy.js` (461 L) | Server-owned exact provider tariffs; historical windows retain original price versions; pending windows not dispatchable | **High, reuse as-is** | A registry source needs a `monetaryCostCentsPerCall` of zero recorded in the **capability**, not a tariff in this registry | No caller-supplied price, env override or fallback may enable a pending tariff |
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
2. **The cost and quota layer needs a decision, not code.** `RESEARCH_MAX_CANDIDATES = 20` and a
   2-attempts-per-user-per-day default are incompatible with the 500- and 1 000-organization
   scenarios the directive asks to model. Raising a constant quietly would be exactly the
   "hardcoded shortcut" `AGENTS.md` §2 forbids. Flagged as a CTO decision point (§10).
3. **Registry access has no home in the budget ledger and should not be forced into one.** A
   zero-fee source has no tariff; its governance belongs in the capability's `access` record and in
   a per-register pacing mechanism that does not exist yet — the gap Phase 2R §11.3 already
   recorded and which this phase confirms for the USA.

---

## 7. Cost and funnel feasibility

### 7.1 Cost model structure

| Cost class | Fixed or variable | Documented or estimated | Value |
| --- | --- | --- | --- |
| Registry access (CT SODA) | variable per call | **documented absence** — no fee stated on any source read | **$0.00**, UNKNOWN whether a quota exists |
| Bulk-data acquisition | — | not applicable | **$0.00** — the MVP does not download bulk data (§5 of the MVP proposal) |
| Search provider (website + leadership page) | variable per organization | **documented in code** | see §7.2 |
| LLM processing | variable, bundled | **documented in code** | bundled in the same envelope |
| Official website retrieval | variable | own egress | **~$0.00** marginal; bounded by `MAX_PUBLIC_HTML_BYTES = 512 KiB` |
| Email verification | variable | **UNKNOWN** | not authorized; no provider approved; **not modelled** |
| Free allowances | — | **UNKNOWN** | no portal publishes a free-tier allowance |

### 7.2 The only prices that exist

**CODE-CONFIRMED FACT**, `server/research-price-policy.js`, read at baseline on 2026-12-05. These
are **worst-case reservation ceilings**, which is what the budget ledger reserves — not measured
spend.

| Price version | `enforcementReady` | `expiresAt` | `worstCaseCents` | Dispatchable on 2026-12-05? |
| --- | --- | --- | --- | --- |
| `tavily-basic-gemini3-flash-preview-2026-12-01` | true | 2027-01-01 | **3** | **yes** |
| `gemini3-native-google-search-2026-12-03` | true | 2027-01-01 | **2** | **yes** (`externalSpendHardCapped: false`) |
| `tavily-basic-gemini3-flash-preview-2026-11-18` | true | 2026-12-01 | 3 | no — expired |
| `anthropic-sonnet-4-6-web-search-2026-11-16` | true | 2026-12-01 | 400 | no — expired |
| `anthropic-sonnet-4-6-web-search-2026-12-01` | **false** | 2027-01-01 | 400 | no — not enforcement-ready |
| `openai-gpt-4.1-mini-web-search-2026-11-16` | true | 2026-12-01 | 150 | no — expired |
| `openai-gpt-4.1-mini-web-search-2026-12-01` | **false** | 2027-01-01 | 150 | no — not enforcement-ready |
| `gemini-2.5-flash-grounded-prompt-2026-11-16` | true | 2026-12-01 | 200 | no — expired |

**INFERENCE.** As of 2026-12-05 the only dispatchable envelopes are the two Gemini ones, at 2–3 ¢
worst case per call. Every scenario below is therefore priced at **3 ¢ per provider call**, the
conservative choice of the two. Note that `gemini3NativeGooglePolicy` carries
`externalSpendHardCapped: false`, so it is not a hard upstream invoice cap — a real constraint the
cost model must not paper over.

### 7.3 Illustrative scenarios

**Every number in this table is a worst-case reservation ceiling computed from code-confirmed
tariffs under the labelled assumptions. None is a measured cost. No yield, conversion or
qualification rate is claimed, because none has been measured.**

Assumptions, all explicit:

- **A1.** Registry calls cost nothing. Documented absence of a fee, not a documented zero.
- **A2.** Two provider calls per organization: one to identify the official website, one to read a
  leadership page. **Pure assumption** — the real figure depends on retry behaviour and is UNKNOWN.
- **A3.** 3 ¢ worst case per provider call (§7.2).
- **A4.** No retries. Any retry adds 3 ¢. Retry rate UNKNOWN.
- **A5.** No email-verification cost, because none is authorized.
- **A6.** Registry pacing of ≤1 request/second per host, derived from `Crawl-delay: 1`.

| Scenario | Registry calls | Provider calls | Worst-case reservation | Registry wall-clock floor at A6 |
| --- | --- | --- | --- | --- |
| 100 organizations | 1 discovery + 100 person reads = 101 | 200 | **$6.00** | ~101 s |
| 500 organizations | 1 + 500 = 501 | 1 000 | **$30.00** | ~501 s (~8.4 min) |
| 1 000 organizations | 1 + 1 000 = 1 001 | 2 000 | **$60.00** | ~1 001 s (~17 min) |

Against the budget contract: `MAX_MONTHLY_USD_CENTS = 100 000` ($1 000), so all three scenarios sit
inside the monthly ceiling (**CODE-CONFIRMED FACT**). Against the quota contract they do **not**
fit: `RESEARCH_MAX_CANDIDATES = 20` and `RESEARCH_DAILY_WORKSPACE_LIMIT = 1000` mean the
1 000-organization scenario at two calls each needs 2 000 attempts and exceeds the daily workspace
limit outright. **This is a hard blocker for the 500- and 1 000-organization scenarios and it is a
policy decision, not an implementation detail** (§10).

### 7.4 Bounded pilot design — the 13 metrics

Measurable definitions with explicit denominators, per `AGENTS.md` §7 RD-01 rules. **All values
are `unknown`, and uninstrumented data stays `unknown`, never zero.**

| # | Metric | Denominator | Value |
| --- | --- | --- | --- |
| 1 | Organizations discovered | registry discovery responses in the campaign | unknown |
| 2 | Unique organizations after dedup | metric 1, keyed by `jurisdiction + registerCode + sourceIdentifier` | unknown |
| 3 | Registry-verified organizations | metric 2 passing `verifyNormalizedRegistryRecord` | unknown |
| 4 | Qualified organizations | metric 3 passing campaign qualification (NAICS + status + geography) | unknown |
| 5 | Official websites identified | metric 4 with a corroborated host | unknown |
| 6 | Named decision-makers discovered | metric 5 with commercial-role evidence on that host | unknown |
| 7 | Attributable professional emails discovered | metric 6 with a `CANDIDATE_NAMED` mailbox on an inspected document | unknown |
| 8 | Verified decision-maker emails | metric 7 — **not measurable**: live email verification is unauthorized | unknown |
| 9 | Human-approved contacts | metric 7 reaching `CONTACT_ACCEPTED` by human decision | unknown |
| 10 | Total campaign cost | settled owner spend for the campaign | unknown |
| 11 | Cost per qualified organization | metric 10 ÷ metric 4 | unknown |
| 12 | Cost per verified decision-maker email | metric 10 ÷ metric 8 | unknown — blocked by metric 8 |
| 13 | End-to-end pipeline duration | campaign start → last qualified evidence | unknown |

Rejection-reason counts must be preserved at every stage as bounded allowlisted codes, with
distinct old and new codes kept distinct (`AGENTS.md` §7 RD-01). The stages where this phase
predicts the largest losses — website corroboration (5), and the registry-to-website person
identity step (6→7, which §5.4 routes to `REVIEW_REQUIRED` by design) — are exactly where the
reason codes must be most granular. **That prediction is an UNTESTED HYPOTHESIS and is recorded as
one, not as a forecast.**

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

**How the proposed MVP satisfies it.** The accepted implementation already brands parser-produced
documents and gate-produced mailbox evidence with `WeakSet` origin marks, so a caller cannot forge
a structurally valid evidence object (**CODE-CONFIRMED FACT**, `registry-record.ts`,
`b2b-organization-jsonld.ts`). The US MVP extends the same discipline to a new boundary and
specifies it in the MVP proposal §6: a registry record may only be constructed by a parser that
received bytes from a **pinned, robots-compliant, HTTPS retrieval of the documented official
host**, and the retrieval provenance — host, URL, status, content digest, retrieval time — enters
the digest preimage. The digest then proves "this evidence was built from that retrieval", and the
retrieval boundary proves the source. Neither alone is sufficient; the MVP requires both.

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

### 9.3 Legal gates outstanding

1. **Connecticut marketing / commercial reuse of the register — UNKNOWN. The binding gate.**
2. Reuse of principal personal data, including residence addresses, for commercial contact.
3. Whether "Public Domain" on a Socrata dataset constitutes a reuse grant, or only describes
   copyright in the compilation.
4. US outreach law applicable to B2B email — out of scope here and a separate gate entirely.
5. Colorado's required application disclaimer and its reserved right to compel termination of use,
   should Colorado be implemented.

---

## 10. CTO decision points

1. **Rule on the metadata-endpoint judgement call** (matrix §1.3). If metadata endpoints are
   outside the authorization boundary, all field-level findings in matrix §4 downgrade to UNKNOWN.
2. **Accept or reject Connecticut as primary and Colorado as fallback**, noting that commercial
   market relevance is UNKNOWN for both and that the ranking is a source-quality ranking only.
3. **Commission the Connecticut legal review** (§9.3 item 1). Nothing proceeds without it.
4. **Decide the quota policy** for 500- and 1 000-organization campaigns.
   `RESEARCH_MAX_CANDIDATES = 20` currently makes them impossible.
5. **Approve or reject the bounded contract amendment** in MVP proposal §4.
6. **Decide whether to authorize step 7** — one bounded live read to establish CT vocabularies.
7. **Decide whether to spend effort re-checking Texas, Florida and California** from another network
   path, given they are the three largest markets and this phase established nothing about them.
8. **Supply demand evidence, or confirm that state-level market relevance stays UNKNOWN** and the
   ranking stands on source quality alone.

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
