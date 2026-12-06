# AI99 — B2B Organization and Decision-Maker Engine: Architecture Proposal

**Status:** proposal. Awaiting CTO review. **No runtime implementation has started.**
**Supersedes:** the decision sections (§3, §6) of
[AI99 B2B architecture decision record](AI99_B2B_ARCHITECTURE_DECISION_RECORD.md), which this
proposal generalizes from "company" to "organization". That record's Phase 1 comparison (§1) and
Phase 2 audit facts (§2) are unchanged and remain the evidence base here.
**Baseline:** `79de8dccca0f9dfee6882a802df78bbcb608becd` (branch `main`).
**Authorization state:** no deployment, no paid provider request, no live campaign, no email
sending, no B2C behavior change.

Evidence classes: **CODE-CONFIRMED CONTRACT** (read in the cited file at the baseline),
**INFERENCE**, **UNTESTED HYPOTHESIS**.

---

## 0. The scope constraint that shapes everything below

The confirmed scope puts an expert directory or professional portal **in** scope as an
*organizational prospect*, and puts **out** of scope "individual experts listed in directories as
independent leads", "bulk extraction of directory members" and "building a personal expert
database".

A naive B2B pipeline violates this by construction: the cheapest way to find named people with
public emails is to read a directory's member listings. The architecture must therefore make that
impossible rather than merely discourage it.

**Proposed hard rule — R-1 (directory boundary).** A decision-maker observation may only be created
from a document served by the **organization's own independently verified host**. A third-party
directory listing, member page, aggregator profile or marketplace page can contribute to
*organization* discovery and never to *person* discovery.

Consequences, all of which are desirable:

- Reading a directory yields the directory operator as a prospect, plus that operator's own
  leadership page as the only person source. Its members are never persisted as people.
- Person-to-organization affiliation evidence becomes strong by construction: a person named on the
  organization's own site is evidence of affiliation, which is what the directive requires.
- "No bulk extraction" is enforced by a source-host check, not by a quota.
- INFERENCE: yield per organization drops, because some organizations do not publish leadership.
  That is the correct trade under "never weaken evidence requirements to improve yield".

R-1 is the single most important item for the CTO to accept or reject, because deliverables 1, 2
and 3 all depend on it.

---

## 1. Deliverable 1 — Final Organization domain model proposal

### 1.1 Why `Organization`, not `Company`

Requirement 1 asks for a generalized Organization model. CODE-CONFIRMED: the existing `Candidate`
model (`prisma/schema.prisma:9-47`) is person-only — `kind` defaults to `"EXPERT"` and is only ever
written as `"EXPERT"` (`server/index.js:2513`,
`server/research-observation-contact-intake.js:141`) — and there is no organization-level entity
anywhere in the schema. Nothing is being generalized away; this is net-new.

### 1.2 Identity

**Proposal.** Organization identity is a **normalized public HTTPS host**, derived from a provider
citation and then independently corroborated.

- It is explicitly **not** a business registry identifier and **not** a public-suffix-accurate
  registrable domain. CODE-CONFIRMED: no registry adapter exists in this repository, and no public
  suffix list is vendored or depended on — `package.json` dependencies are `@prisma/client`,
  `bcryptjs`, `cookie-parser`, `express`, `express-rate-limit`, `helmet`, `react`, `react-dom`,
  `zod`, `dotenv`. Claiming either would be false provenance.
- Normalization reuses `publicCitationUrl` (`server/research-evidence.js:13-30`), so IP literals,
  credentials, ports, non-HTTPS URLs and non-public suffixes can never become an identity, and then
  strips exactly one leading `www.` label.
- The persisted key behind the unique constraint is `sha256(["b2b-organization-host-v1", host])` —
  fixed width and index-friendly, with the plain host stored alongside so the key stays auditable.

**Organization names never establish identity and never merge two organizations.** This is the
explicit rejection of the reference repository's six-character name-prefix merge
(reference repo `server/routes/leads.routes.ts:458`).

**Host ambiguity is reported, never resolved automatically.** Two hosts sharing their last two
labels (`example.com` and `shop.example.com`) are persisted as distinct organizations with a
`collisionHost` pointer and `REVIEW_REQUIRED`. Known multi-tenant publisher parents
(`wixsite.com`, `myshopify.com`, `github.io`, …) live in an explicit reviewable allowlist, where a
shared parent carries no evidence of shared identity, and a bare publisher host is never an
organization identity.

### 1.3 Organization type — campaign-configurable, server-owned vocabulary

Requirement 6 asks for configurable organization type; AGENTS.md requires reproducible
qualification. Free-text types would make metrics and qualification irreproducible; a hardcoded
enum would violate "do not hardcode".

**Proposal:** a server-owned **versioned vocabulary**, with each campaign selecting any subset:

| Code | Covers |
| --- | --- |
| `COMMERCIAL_COMPANY` | companies and commercial organizations |
| `PROFESSIONAL_ASSOCIATION` | professional associations, industry groups |
| `DIRECTORY_OR_PORTAL` | expert directories, professional portals (as prospects — see R-1) |
| `TRAINING_OR_EDUCATION` | training and educational organizations |
| `PARTNERSHIP_NETWORK` | partnership and professional networks |
| `OTHER_ORGANIZATION` | carries a bounded free-text `typeLabel`; never qualification input |

Persisted with `organizationTypePolicyVersion`, so a later vocabulary change never retroactively
reinterprets an existing observation. Industry stays bounded free text (no enum), geography stays
campaign input, and organization size stays bounded free text.

UNTESTED HYPOTHESIS: a deterministic type classifier working from page text alone will be
unreliable. Proposal: in Phase 3 the type is **campaign-declared targeting input plus an advisory
extracted claim**, and it is not a qualification criterion until a labeled fixture set measures it.

### 1.4 Proposed model shapes (names and columns, not yet migrations)

`B2bOrganizationCampaign` — `workspaceId`, `ownerId`, `idempotencyKey`, `planVersion`, `query`,
`industry?`, `organizationSize?`, `targetedTypes`, `organizationTypePolicyVersion`,
`criteriaJson` + `criteriaDigest`, `exclusionPolicyDigest`, `targetOrganizationCount`,
`maxOrganizationObservations`, `status`, timestamps.
`@@unique([workspaceId, ownerId, idempotencyKey])`.

`B2bOrganizationDiscoveryTask` — campaign FK, `taskIndex`, `taskKey`, `query`, `region`, `facet`,
`resultLimit`, `status`, `attempts`, `leaseToken`, `leaseUntil`, `nextAttemptAt`, `lastErrorCode`,
`observedCount`, `completedAt`.
`@@unique([campaignId, taskIndex])`, `@@unique([campaignId, taskKey])`.

`B2bOrganizationObservation` — campaign FK, task FK, `workspaceId`, `organizationHost`,
`organizationIdentityKey`, `parentHost`, `parentHostShared`, `hasSubdomain`, `collisionHost?`,
`name`, `industry`, `description`, `declaredType`, `typeLabel?`,
`organizationTypePolicyVersion`, `countryClaim?` + `countryProvenance?` + `countryVerified`, then
two deliberately separate groups — **immutable citation** (`citationUrl`, `citationSourceId`,
`citationProvider`, `citationObservedAt`, `retrievalManifestDigest`) and **independent resolution**
(`websiteUrl`, `domainProvenance`, `resolvedSourceUrl?`, `identityStatus`, `identityCode?`,
`identityMatchedForm?`, `identityEvidenceDigest?`, `identityVerifiedAt?`) — plus `status`,
`statusReason?`, `reviewRequired`, `observedAt`.
`@@unique([campaignId, organizationIdentityKey])` is the database-level protection against
concurrent duplicate organization creation.

Outcome vocabulary, as the directive proposed and with no extra state machine:
`DISCOVERED`, `QUALIFIED`, `REJECTED`, `REVIEW_REQUIRED`, `DUPLICATE`, `SOURCE_UNAVAILABLE`.

### 1.5 Identity corroboration (not qualification)

Independent readback goes through `retrieveCitedPublicPage`
(`server/research-public-pages.js:308-377`) **unchanged** — robots evaluation, DNS resolved
independently per request, one canonical `www`/apex redirect only, `text/html` or `text/plain` in
UTF-8 only, 512 KiB cap. CODE-CONFIRMED: that function takes a URL and returns
`{ url, text, linkedContactUrl?, structuredPerson?, structuredContacts? }` with no person or
campaign coupling, so it is reusable as-is.

Corroboration test: the document is served by the organization's own host **and** the claimed
organization name appears in it as whole tokens. A second comparison with a trailing legal form
removed (`Ltd`, `GmbH`, `OÜ`-class tokens from an explicit list) is permitted, and which comparison
matched is recorded in the outcome and folded into the evidence digest, so a reviewer can see it.

CODE-CONFIRMED gap (G-4 in the audit record): there is no `Organization` JSON-LD extractor —
`server/research-structured-person-evidence.js` exports only `explicitJsonLdPersonEmail` (line 71)
and `explicitJsonLdMultiPersonContacts` (line 84). See open decision 3.

---

## 2. Deliverable 2 — Decision-maker relationship contract

### 2.1 A relationship, not an attribute

Requirement 4 asks to preserve organization-to-decision-maker relationships. Proposal:
`B2bDecisionMakerObservation` with a non-nullable foreign key to `B2bOrganizationObservation`, so a
person observation cannot exist without the organization whose host sourced it. That is what makes
R-1 checkable at the database level: there is no code path that creates a person without an
organization host to compare against.

### 2.2 Fields

| Field | Contract |
| --- | --- |
| `fullName` | NFKC-normalized, bounded; rejects control characters, markup, `@`, `://` |
| `exactJobTitle` | **verbatim** from the source document, never rewritten |
| `roleFamily` | derived deterministically from `exactJobTitle` against a versioned pattern set; **advisory**, with `roleFamilyPolicyVersion` persisted |
| `organizationId` | required foreign key |
| `personIdentityKey` | `sha256(["b2b-person-host-v1", organizationHost, comparableName])` |
| `citationUrl`, `citationSourceId` | immutable original provider citation |
| `affiliationSourceUrl` | the independently retrieved document; **must be on the organization's verified host** (R-1) |
| `affiliationProvenance` | `ORG_OWN_HOST_LEADERSHIP_PAGE` \| `ORG_OWN_HOST_TEAM_PAGE` \| `ORG_OWN_HOST_CONTACT_PAGE` \| `ORG_OWN_HOST_STRUCTURED_PERSON` |
| `affiliationEvidenceDigest` | SHA-256 over version, host, comparable name, verbatim title, resolved URL and matched form |
| `identityCollisionStatus` | `UNIQUE` \| `NAMESAKE_ON_SAME_HOST` \| `AMBIGUOUS_TITLE_CONFLICT` |
| `status` | `DISCOVERED` \| `AFFILIATION_CORROBORATED` \| `REVIEW_REQUIRED` \| `REJECTED` \| `SOURCE_UNAVAILABLE` |
| `observedAt` | timestamp |

`@@unique([organizationId, personIdentityKey])` prevents concurrent duplicate person creation for
one organization.

### 2.3 Role families

Campaign-relevant, matched against the verbatim title: founder / co-founder; CEO / managing
director; owner / director; board member; head of sales; business development director; partnerships
director; procurement / purchasing manager; association chair / secretary general / executive
director; training director / head of programmes; plus `OTHER_DECISION_MAKER`. The campaign selects
which families it wants; the engine records the family it matched and the pattern-set version.
A role family is never evidence of authority and never gates acceptance on its own.

### 2.4 Namesakes and conflicts — explicit

- Two different people with the same comparable name on the same host ⇒ both
  `NAMESAKE_ON_SAME_HOST` and `REVIEW_REQUIRED`; neither is accepted.
- One name carrying two conflicting titles on the same host ⇒ `AMBIGUOUS_TITLE_CONFLICT`,
  `REVIEW_REQUIRED`.
- A person named only in a provider excerpt and never found on the organization's own host ⇒
  `REJECTED`, reason `NO_INDEPENDENT_AFFILIATION_EVIDENCE`. CODE-CONFIRMED precedent: the existing
  person pipeline already refuses to treat a provider citation as identity proof
  (`prisma/schema.prisma:25`, `355`, `363`).

CODE-CONFIRMED gap (G-3): `validatedSourceSubject`
(`server/research-provider-adapters.js:210-224`) requires exactly `{ name, category }` with
`category` in the four B2C expertise values, so the existing targeted-lookup subject cannot express
`{ personName, organizationName, host }`. A sibling validator is required; the existing one must not
be widened.

---

## 3. Deliverable 3 — Evidence and email attribution contract

### 3.1 The blocking gap, restated precisely

CODE-CONFIRMED CONTRACT — `server/candidate-direct-email-evidence.js:10`:

```
const PERSONAL_MAILBOX = /^(?!info$|contact$|hello$|office$|team$|support$|business$|booking$|bookings$|partners$|partnerships$)[a-z0-9][a-z0-9._%+-]*$/i;
```

This does not exclude `sales`, `marketing`, `procurement`, `purchasing`, `orders`, `accounts`,
`billing`, `invoices`, `hr`, `jobs`, `careers`, `press`, `media`, `legal`, `admin`, `enquiries`,
`inquiries`, `noreply`, `no-reply`, `membership`, `secretariat`, `registrar` or `admissions`.
Several of those are exactly the department mailboxes a B2B prospect publishes. Reusing this
classifier unchanged would admit `sales@example.com` as a qualified decision-maker email — the
explicit out-of-scope item "treating generic company inboxes as verified decision-maker emails".

### 3.2 Proposed mailbox classification gate

New deterministic, versioned module `server/b2b-mailbox-class.js`.
`classifyOrganizationMailbox(localPart)` returns one of:

- `GENERIC_ORGANIZATION` — directive category A (`info@`, `hello@`, `office@`, `contact@`)
- `DEPARTMENT` — directive category B (`sales@`, `procurement@`, `membership@`, `press@`, …)
- `ROLE_ALIAS` — `ceo@`, `director@`, `chair@`: a role, not a person; **not** category C
- `CANDIDATE_NAMED` — none of the above

`ROLE_ALIAS` is separated out because `ceo@example.com` is seductive and still is not a named
person; it cannot satisfy "exact person-to-mailbox association".

`CANDIDATE_NAMED` means only "not generic, not department, not a role alias". It is **not** evidence
of ownership. In particular, a local part that looks like `firstname.lastname@` is never treated as
evidence — that is permutation inference, which AGENTS.md §4 forbids.

### 3.3 Attribution, after the gate

Only `CANDIDATE_NAMED` proceeds. Attribution then requires all of:

1. The document is independently retrieved by `retrieveCitedPublicPage` and served by the
   organization's **verified own host** (R-1).
2. The exact named decision-maker and the exact mailbox are explicitly associated in that **same**
   document — a labeled `Name:` / `Email:` pair, a JSON-LD `Person` whose name matches, or a fully
   attributable multi-`Person` block where every person has a unique name and mailbox.
   CODE-CONFIRMED: `classifyExplicitPersonEmailPage`
   (`server/candidate-direct-email-evidence.js:27-151`) already implements exactly these three
   cases, including the shared-page ambiguity rejections, and it duck-types its first argument as
   `{ name, email, expertProfileUrl }` — so it is reusable for B2B **behind** the §3.2 gate, without
   modification.
3. Source URL, retrieval time, provenance label and a SHA-256 evidence digest are persisted.
4. The mailbox domain's relationship to the organization host is recorded as
   `mailboxDomainMatchesOrganizationHost`. A mismatch is **`REVIEW_REQUIRED`, neither acceptance nor
   rejection**: a group that mails from a different domain is common, and only a human can settle it.

Prohibited, restated for the record: no permutation inference; no LLM-supplied address; no
acceptance from DNS/MX or deliverability; no conflation of domain validity, mailbox deliverability
and personal identity; no namesake acceptance; no promotion of a shared inbox.

### 3.4 Organization mailboxes are retained separately

`B2bOrganizationMailboxObservation` stores `GENERIC_ORGANIZATION`, `DEPARTMENT` and `ROLE_ALIAS`
mailboxes at organization level with their own provenance and digest. They are legitimate
organization-level contact observations, are never decision-maker evidence, and are never counted in
the decision-maker metrics of deliverable 7.

### 3.5 Acceptance remains separate

`QUALIFIED_EVIDENCE` → `CONTACT_ACCEPTED` → `SEND_ELIGIBLE` stay three distinct gates, and the
engine's strongest machine outcome is `QUALIFIED_EVIDENCE`. CODE-CONFIRMED precedent: acceptance is
already a separate endpoint (`server/index.js:1958`), and the batch path is behind its own flag
(`server/index.js:2007-2009`). Nothing in this proposal changes either.

---

## 4. Deliverable 4 — Provider reuse matrix

CODE-CONFIRMED, from reading each module at the baseline.

| Existing module / export | Reuse verdict | Why |
| --- | --- | --- |
| `research-public-pages.js` → `retrieveCitedPublicPage`, `robotsAllows`, `resolvePublicAddress`, `canonicalPublicProfileRedirect`, `supportedPublicTextMediaType` | **Reuse unchanged** | fully generic; no person or campaign coupling |
| `research-evidence.js` → `publicCitationUrl` | **Reuse unchanged** | pure URL contract |
| `research-evidence.js` → `buildBoundedRetrievalManifest`, `normalizeBoundedRetrievalEvidence` | **Reuse for integrity only** | digest re-derivation and the opaque-grounding-redirect rejection are generic; the person-shaped candidate list they emit is discarded |
| `research-evidence.js` → `candidateSchema`, `normalizeResearchEvidence` | **Do not reuse, do not widen** | pins a person `name` and the four B2C expertise categories (lines 6-11) |
| `research-provider-adapters.js` → `searchWithBoundedTavily`, `buildBoundedTavilySearchRequest`, `normalizeBoundedTavilySearch` | **Reuse unchanged** | query / `max_results` / `exclude_domains` bounds are subject-agnostic, and it already re-enforces exclusions locally after the provider responds |
| `research-provider-adapters.js` → `extractWithGemini3TextOnly`, `buildGemini3CountTokensRequest`, `requireGemini3CountTokensWithinBudget` | **Reuse unchanged** | `validGemini3TextOnlyPayload` (line 320) validates *structure*, so a B2B payload of identical shape passes the existing countTokens preflight |
| `research-provider-adapters.js` → `buildGemini3TextOnlyPayload`, `validatedSourceSubject`, `fitGemini3RetrievalEvidence` | **Sibling required** | prompt and subject are person-and-B2C-category bound (lines 210-305); editing them changes B2C behavior and the reviewed payload contract |
| `research-provider-adapters.js` → `runBoundedTavilyGemini3Stages`, `BoundedResearchStageError` | **Reuse the pattern; sibling composer** | the uncertain-spend semantics (`billableCallPossible`, `automaticRetryAllowed: false`, static phase labels) must be copied exactly |
| `research-provider-adapters.js` → `searchWithOpenAI`, `searchWithGemini` | **Available, not proposed for B2B** | native-grounding paths; the bounded Tavily→Gemini path yields a provider manifest, which R-1 and §1.2 both depend on |
| `research-person-source-evidence.js` → `classifyPersonSourceInspectionFailure` | **Reuse unchanged** | maps reader errors onto a static allowlist; no person coupling |
| `candidate-direct-email-evidence.js` → `classifyExplicitPersonEmailPage` | **Reuse behind the §3.2 gate** | duck-typed and strict; unsafe for B2B only because of the mailbox blocklist |
| `research-structured-person-evidence.js` | **Reuse for people; gap for organizations** | no `Organization` extractor (G-4) |
| `research-source-domain-feedback.js` → `isBoundedSourceDomain`, `repeatedUnavailableSourceDomains` | **Reuse unchanged** | host validation and failure-based suppression are subject-agnostic |
| `workspace-access.js` (all exports) | **Reuse unchanged** | tenancy must not be re-implemented |
| `research-budget.js`, `research-quota.js` | **Reuse unchanged** | see deliverable 5 |
| `research-price-policy.js` | **Reuse mechanism; new registry entry required** | `requireResearchPriceEnvelope` fails closed for an unregistered `provider:model`, so B2B paid execution is structurally impossible until a reviewed entry exists (G-6) |
| `research-campaign-planner.js` | **Sibling required** | its regions and facets describe individual professionals, and `campaignInput` has no industry, type, size or exclusion fields |
| `research-full-run-contract.js`, `research-full-run-stages.js` | **Reuse the invariant; sibling tables** | stage names and `ResearchFullRun` columns are B2C-specific (G-7) |
| `research-funnel-baseline.js` | **Sibling required** | its denominators are person observations; mixing engines there would break requirement 7 |

---

## 5. Deliverable 5 — Budget and quota integration design

### 5.1 The distinction that matters

Requirement 7 asks for independent **metrics**. It does not ask for an independent **wallet**, and
there is only one real one. Proposal: **one shared monetary budget, one shared daily attempt quota,
strictly separate counters and separate approval envelopes.**

### 5.2 Monetary ledger — reuse unchanged

CODE-CONFIRMED (`server/research-budget.js:55-144`): `reserveOwnerSpend` takes
`SELECT ... FOR UPDATE` on `ResearchOwnerBudget`, is idempotent on `reservationId` with a conflict
check over `(ownerId, workspaceId, monthUtc, reservedCents)`, and rejects when
`reserved + (settled − historicalExcluded) + worstCase > limit`. `settleOwnerSpend` re-takes the
owner lock, refuses `chargedCents > reservedCents`, and is replay-safe.

B2B uses these functions and the `ResearchSpendReservation` / `ResearchSpendMonth` tables **as-is**.
A separate B2B ledger would let the two engines jointly exceed the owner's real monthly limit, which
is a worse outcome than shared accounting.

### 5.3 Quota — reuse unchanged, with one decision to confirm

CODE-CONFIRMED (`server/research-quota.js`): `reserveResearchAttempt` and `reserveResearchLease` are
workspace- and user-scoped, with `RESEARCH_DAILY_USER_WORKSPACE_LIMIT = 2`,
`RESEARCH_DAILY_WORKSPACE_LIMIT = 1000`, `RESEARCH_MAX_USER_CONCURRENCY = 3`,
`RESEARCH_MAX_WORKSPACE_CONCURRENCY = 5`, `RESEARCH_LEASE_SECONDS = 120` and
`RESEARCH_MIN_DISPATCH_INTERVAL_MS = 35_000`.

Proposal: B2B consumes the same daily quota and the same concurrency and pacing limits, so one
workspace cannot run two engines at full rate against the same providers. See open decision 4.

### 5.4 Approval envelope — new table, same invariant

`B2bOrganizationRunApproval`, modelled on `ResearchFullRun` (`prisma/schema.prisma:605-633`) and
`validateFullRunScope` (`server/research-full-run-contract.js:7-41`), with
`maxTotalWorstCaseCents` required to equal the exact sum of its stage ceilings:

| Stage ceiling | Billable | Bound |
| --- | --- | --- |
| `maxOrganizationDiscoveryCalls` | yes | × `worstCasePerCallCents` |
| `maxOrganizationIdentityPages` | no (page read) | page count only |
| `maxDecisionMakerDiscoveryCalls` | yes | × `worstCasePerCallCents` |
| `maxDecisionMakerPages` | no | page count only |
| `maxMailboxEvidencePages` | no | page count only |

Plus immutable `provider`, `model`, `priceVersion`, `worstCasePerCallCents`, monotonic
`startedCalls` / `committedWorstCaseCents`, `expiresAt`, and the three explicit confirmation
booleans (`confirmPublicInspection`, `confirmNoAutomaticRetry`, `confirmNoAutomaticSending`).
Page-read ceilings are kept separate from monetary ceilings because a page read costs nothing and
still needs a hard bound — that is the existing `maxEmailInspectionPages` pattern.

### 5.5 Uncertain spend

Copied exactly, not reinvented: a dispatched-then-failed call raises a `BoundedResearchStageError`
equivalent carrying `billableCallPossible: true`, `automaticRetryAllowed: false` and a static phase
label; the work item parks in `RUNNING` / `PAUSED`; a new dispatch is blocked by an
`UNSETTLED`-equivalent code until reconciliation; and settlement charges the **full** reservation
when billing is ambiguous. CODE-CONFIRMED precedent:
`server/research-person-source-executor.js:264-275`,
`server/research-provider-adapters.js:770-812`.

### 5.6 Price envelope

A new `researchPricePolicyRegistry` entry with its own `priceVersion` and
`billingContractVersion`, registered with `enforcementReady: false` until billing and account
evidence has been reviewed. Until then `requireResearchPriceEnvelope` throws for the B2B
combination and no B2B provider call is dispatchable regardless of feature flags. AGENTS.md §4.2:
feature flags are not spending authorization.

---

## 6. Deliverable 6 — Database migration proposal, and whether it is necessary

### 6.1 Is any migration necessary?

**For the architecture audit and for the first implementation slice: no.** The deterministic
contracts — host normalization and identity keys, the organization evidence contract over a provider
manifest, the B2B extraction payload, the planner, the mailbox classification gate, and the identity
and affiliation classifiers — are all pure functions, fully testable offline against labeled
fixtures with zero schema change. That is proposed as Phase 3a.

**For durable, idempotent, concurrency-safe observations: yes.** "Prevent concurrent duplicate
organization creation" cannot be satisfied without a database unique constraint; a read-then-write
check is exactly the reference repository's defect
(reference repo `server/routes/leads.routes.ts:141-152`). That is Phase 3b.

### 6.2 Could existing tables carry B2B instead?

Assessed honestly, because adding tables is not free.

| Option | Assessment |
| --- | --- |
| Add an `engine` discriminator to `ResearchCampaign` / `ResearchCampaignObservation` | **Rejected.** `ResearchCampaignObservation` (`prisma/schema.prisma:349-397`) carries roughly twenty person- and email-specific columns that would be permanently NULL for organizations; `@@unique([campaignId, evidenceKey])` would have to encode organization identity inside a person key; and every existing stage query, worker and funnel denominator across `research-full-run-stages.js`, `research-person-source-*.js`, `research-email-triage-worker.js` and `research-funnel-baseline.js` would need a new filter, where a single missed filter silently mixes engines — breaking requirement 7 at the data layer and risking B2C regression. |
| Reuse `Candidate` for decision-makers via a new `kind` | **Deferred, not rejected.** Attractive for one workspace contact table with one suppression and removal path (`server/candidate-removal.js`), but `Candidate` has no organization or host column and its `category` is validated against the four B2C values upstream (G-8). This is open decision 5, and it only arises at human acceptance, not during discovery. |
| New additive tables | **Proposed.** |

### 6.3 Proposed migration shape

One migration, **strictly additive**: `CREATE TABLE` × 4 (`B2bOrganizationCampaign`,
`B2bOrganizationDiscoveryTask`, `B2bOrganizationObservation`, `B2bDecisionMakerObservation`), plus
`B2bOrganizationMailboxObservation` and `B2bOrganizationRunApproval` when deliverables 3 and 5
land. No `ALTER` on any existing table, no data backfill, and no change to any existing constraint
or index. The only schema-file change outside the new models is a Prisma back-relation field on
`Partner`, which is virtual and creates no column.

Consequences: clean-start and upgrade migration paths are both trivially safe; no stopped or
approved campaign history is rewritten; and `prisma migrate deploy` against a disposable database
is the only verification needed, which stays a reviewed write per AGENTS.md §5.

Verification planned for the migration PR: `npm run db:validate`, then `npm run db:deploy` against
an explicitly approved disposable local database only, plus the CI `clean-start` / `upgrade` matrix
in `.github/workflows/ai98-210-disposable-privileges.yml`.

---

## 7. Deliverable 7 — Independent B2B funnel metrics (design)

A sibling of `research-funnel-baseline.js`, never a change to it. Every denominator derives from
persisted rows, uninstrumented data is `unknown` and never zero, and no counter is shared with B2C.

| Counter | Source |
| --- | --- |
| Organizations discovered | `B2bOrganizationObservation` count |
| Organizations independently verified | `identityStatus = IDENTITY_CORROBORATED` |
| Organizations qualified | `status = QUALIFIED` (Phase 4) |
| Duplicate organizations | `status = DUPLICATE` plus unique-constraint rejections |
| Decision-makers discovered | `B2bDecisionMakerObservation` count |
| Decision-maker identities corroborated | `status = AFFILIATION_CORROBORATED` |
| Public named emails observed | mailbox observations classed `CANDIDATE_NAMED` |
| Qualified decision-maker emails | passed §3.3 in full |
| Human-accepted contacts | acceptance records only; absent ⇒ `unknown`, not 0 |
| Rejection reasons | bounded allowlisted reason-code counts |
| Provider calls and cost | `ResearchSpendReservation` rows scoped to the B2B approval |
| Unresolved work / reconciliation | `RUNNING` / `PAUSED` work items and unsettled reservations |

Primary metric: **qualified decision-maker emails per completed approved B2B campaign.**

---

## 8. Phase 3 implementation plan (for approval; not started)

### Phase 3a — deterministic contracts, no schema change, no provider call

| File | Contents |
| --- | --- |
| `server/b2b-organization-identity.js` | host normalization, identity key, name normalization, host-collision classification |
| `server/b2b-organization-evidence.js` | organization evidence contract over a verified provider manifest; derives the official host from the trusted manifest record, so an invented URL can never become a citation |
| `server/b2b-organization-retrieval.js` | B2B extraction payload, structurally identical to the person payload so the existing countTokens preflight validates it |
| `server/b2b-campaign-planner.js` | deterministic region × source-facet partitioning; campaign-configurable industry, type, size and keywords; criteria and exclusion digests; exclusions applied deterministically at intake rather than trusted to the provider |
| `server/b2b-organization-verification.js` | identity readback classification over `retrieveCitedPublicPage`, with an injectable retriever |
| `server/b2b-mailbox-class.js` | the §3.2 gate, shipped early because deliverable 3 is blocked on it |

Tests: positive, negative, malformed and ambiguous fixtures for each module — rejection of IP,
credential, port and non-HTTPS hosts; multi-tenant parent hosts; shared-parent collision; forged
manifest digest; model-invented URL; uncited `sourceId`; duplicate source and host claims; overlong
and control-character fields; every mailbox class including `ROLE_ALIAS`; name-token boundary cases;
legal-form matching; and each reader failure code.

### Phase 3b — persistence, authorization, API (requires the §6.3 migration)

The additive migration; intake inside `$transaction` with `lockActiveWorkspaceMembership` and
`SELECT ... FOR UPDATE` on the campaign row; `/api/b2b-campaigns…` endpoints behind a new
`AI_B2B_RESEARCH_ENABLED` flag using the same middleware chain and the same explicit
`providerCallsAuthorized: false` and `sendingEnabled: false` response fields; plus cross-workspace
isolation, revoked-membership, concurrent-duplicate and malformed-input tests.

### Explicitly deferred

Phases 4-7 (qualification, decision-maker discovery, email verification, metrics implementation),
any provider dispatch, any price-registry entry, any UI, and Phase 9 staging.

### Not required by this plan

`npm run db:deploy` is not needed for Phase 3a at all. No live retrieval, no paid call and no
production or staging access is needed for either slice.

---

## 9. Risk

- **Scope compliance:** R-1 is the mechanism that keeps directory members out of the database. If
  the CTO rejects R-1, deliverables 1-3 need rework before any implementation, because nothing else
  in the design prevents bulk member extraction.
- **Evidence:** G-5 (the mailbox blocklist) is a correctness blocker. Shipping any B2B email
  evidence before `b2b-mailbox-class.js` exists would admit department inboxes as decision-maker
  emails.
- **Cost:** structurally fail-closed — with no registered B2B price envelope,
  `requireResearchPriceEnvelope` throws, flags or not.
- **Tenancy:** every proposed table carries `workspaceId`, and all writes reuse
  `lockActiveWorkspaceMembership`. A B2B table without `workspaceId` would be a cross-tenant defect
  by construction.
- **B2C regression:** avoided by siblings over edits throughout; the only touch to an existing
  schema object is a virtual Prisma back-relation on `Partner`.
- **Legal:** decision-maker names and professional mailboxes are personal data. Purpose, retention
  and access must be defined before the first B2B observation is persisted — that belongs in the
  Phase 3b PR, not later.
- **Yield:** INFERENCE — R-1 plus the mailbox gate will produce materially fewer qualified emails
  per organization than the reference repository's approach. That is the intended trade; any
  measured claim about yield would require a matched-cohort experiment, which is not authorized.

## 10. Open CTO decisions

1. **R-1 (directory boundary):** accept that decision-makers may only be sourced from the
   organization's own verified host?
2. **Organization type:** accept the server-owned versioned vocabulary with an
   `OTHER_ORGANIZATION` free-text label, rather than fully free-text types?
3. **G-4:** add an `Organization` JSON-LD extractor in Phase 3, or accept deterministic
   name-on-own-host agreement as sufficient identity corroboration for the MVP?
4. **Quota:** shared daily quota and concurrency with B2C (proposed), or a separate B2B quota?
5. **G-8:** at human acceptance, a new `Candidate.kind` with added organization columns, or a
   separate B2B contact table?
6. Confirm that Phase 3a may start on acceptance of this proposal, and that Phase 3b's additive
   migration is reviewed in its own PR.

## 11. Status of work in this session

Under the previous directive, which marked Phase 3 "GO IMPLEMENTATION", deterministic Phase 3
modules and an additive migration had been drafted. On receipt of the scope confirmation requiring
CTO review before runtime implementation, that work was **removed from the repository and is not
part of any pull request**. The repository contains no B2B runtime code, no schema change and no
migration. This proposal and the audit record are documentation only.

## 11a. Supersession of §11 (recorded 2026-12-05)

§11 above is **historically accurate for the date it was written** and is kept unaltered. It no
longer describes the repository, and the difference matters to a reviewer reading either document on
its own.

What changed, and what did not:

- **Changed.** Phase 3a was subsequently authorized as a deterministic, offline, synthetic-fixture
  implementation ([feasibility report](AI99_PHASE2R_REGISTRY_FEASIBILITY.md) §16.3, §17.7). That
  implementation now exists in the repository, in PR #217, as `server/b2b/` plus its tests and
  fixtures. The statement "the repository contains no B2B runtime code" is therefore superseded as of
  the Phase 3a implementation commits.
- **Unchanged.** There is still **no schema change and no migration**. Prisma, Candidate and the B2C
  runtime are untouched, and the layer is not reachable from any route, worker, provider or campaign.
  The second and third clauses of §11 remain true.
- **Unchanged.** Nothing about the above is an acceptance. The implementation's own status, the five
  separate gates it sits behind, and the corrections made after the first and second CTO reviews are
  recorded in [the Phase 3a contract-layer document](AI99_B2B_PHASE3A_CONTRACT_LAYER.md) §3a and
  §3b. The second review accepted nine components, held merge, and returned five further findings
  against the evidence boundaries; those are corrected in the same PR. PR #217 is open and unmerged.


---

## 12. CTO amendment — registry-first global organization discovery

**Decision status: ACCEPTED by CTO on 2026-12-04.** This section is authoritative and supersedes conflicting proposals in §§1.2, 1.4, 1.5, 2, 5, 6.1, 8 and 10. The business scope remains organization discovery and outreach to those organizations' decision-makers. Individual directory members are not leads.

### 12.1 Accepted product decisions

| Dimension | Accepted decision |
| --- | --- |
| Registry strategy | **Registry-first.** Official public registers are the primary source of organization identity and registered representatives wherever a suitable register and lawful access path exist. |
| Geographic architecture | **Global adapters.** A jurisdiction-aware adapter interface; coverage is explicitly recorded per jurisdiction and register. |
| Initial reference implementation | **Estonia first**, using official register sources after a source-access and terms feasibility audit. |
| People in scope | Both **legal representatives** and **commercial/operational decision-makers**. |
| Directory boundary | A directory/portal is an organizational prospect. Its listed experts or members are not individual leads and must not be bulk extracted. |
| Email | Registry-sourced organization contact details are not automatically personal decision-maker email evidence. A named person's email needs its own explicit attribution evidence. |

Registry-first is a source-priority rule, not a claim that one global registry API exists or that every country exposes the same fields. Where no suitable register or lawful access path exists, the adapter must report coverage/access limitations. Search-engine or provider results may identify a candidate organization, but cannot independently promote it to registry-verified status.

### 12.2 Organization identity contract — registry identity first

The primary identity key is no longer a normalized website host.

Use a jurisdiction-qualified registry identity:

**organizationRegistryKey = SHA256(["b2b-registry-identity-v1", jurisdiction, registerCode, entityType, normalizedRegistryIdentifier])**

Requirements:

- Preserve the exact source identifier and its normalized form.
- Preserve jurisdiction, register code, entity type, source record URL or stable source locator, observation timestamp and evidence digest.
- A registry identifier is unique only within its issuing register and jurisdiction; never assume global uniqueness.
- Names, trading names and website domains are attributes/evidence, not primary identity keys.
- A domain can be absent, shared, changed or host multiple legal entities. Domain similarity must never merge registry identities.
- Conflicting registry identifiers or cross-register mappings are REVIEW_REQUIRED, not silently merged.
- For organizations that are not represented in a suitable official register, retain a distinct UNREGISTERED_OR_REGISTRY_UNAVAILABLE / review outcome. Do not silently downgrade an uncorroborated web result to registry-verified.

The former host-derived identity proposal is retained only as a secondary website association and collision signal. It is not the authoritative organization identity.

### 12.3 Registry adapter contract

Introduce a provider-neutral, jurisdiction-aware registry adapter interface. It must expose capabilities rather than pretending all registries return the same data:

- jurisdiction and register code;
- supported entity types;
- supported discovery/search operation;
- stable registry identifier and entity type;
- organization name and legal status where available;
- official registered address and activity/classification where available;
- legal representatives and representation-rights data where available;
- source record locator, source timestamp and retrieval provenance;
- field-level availability, access restrictions and known coverage limitations.

Each field must carry source provenance and observed-at information. Missing, withheld, stale, unavailable and verified-empty values must remain distinct. The adapter must not manufacture a person, role, email or representation right from absent fields.

Do not assume that an official register provides a named person's email. Classify email evidence independently:

- registry-provided organization mailbox → organization contact only;
- explicitly person-attributed registry email → candidate named email, still subject to the named-person evidence gate and applicable use restrictions;
- email found on an organization's verified official website → independently sourced person-email evidence only when the page explicitly associates that email with that person;
- inferred or generated email → rejected.

### 12.4 People and authority contract

Persist two independent relationship/role dimensions:

1. LEGAL_REPRESENTATIVE — sourced from the official register, with the exact registered role and representation-rights wording, effective dates where supplied, source record and observed time.
2. COMMERCIAL_DECISION_MAKER / OPERATIONAL_DECISION_MAKER — sourced from the organization's own verified official host with exact title and affiliation evidence.

A person may hold both classifications, but one does not imply the other. A registered board member is not automatically the buyer or commercial decision-maker. A commercial title is not proof of legal authority.

Beneficial ownership data is not required for the MVP. Do not collect it by default; add it only after a separately justified purpose, lawful basis, source-access review and explicit scope approval.

### 12.5 Discovery and corroboration order

1. Registry adapter searches or retrieves organizations within its supported jurisdiction and permitted query surface.
2. Registry identity is normalized and persisted with source provenance.
3. Official website association is independently corroborated where available; the website is not the identity key.
4. Legal representatives and representation rights are extracted only from register fields/documents that explicitly support them.
5. Commercial/operational decision-makers are discovered from the organization's own verified host. Third-party directory/member pages remain excluded as person sources.
6. Provider search may help discover candidate registry records or official pages, but a provider citation alone cannot establish registry identity, legal representation, person affiliation or named email ownership.
7. Registry and official-site conflicts are surfaced for review; do not resolve by model confidence.

### 12.6 Global coverage and legal/access controls

Global adapter architecture does not imply global data coverage. Maintain a versioned registry capability catalogue with, at minimum:

- jurisdiction;
- register identifier and entity types;
- official access method (API, bulk/open data, portal/manual, unavailable);
- authentication and contractual prerequisites;
- permitted purposes and reuse restrictions;
- rate limits and data freshness;
- personal-data fields exposed;
- retention/deletion obligations;
- adapter implementation and policy version;
- last verified access/terms review.

No scraping, automated browser access, API integration, bulk download or provider dispatch is authorized merely because a register is publicly viewable. Each adapter requires a source-specific terms, licensing, privacy and technical feasibility review before live access. Public visibility is not blanket permission for reuse or marketing.

### 12.7 Budget and quota decision

- One shared owner monetary ledger and existing spend reservation/settlement/reconciliation remain mandatory.
- B2B and B2C metrics remain independent.
- Provider daily usage is counted against a shared owner/workspace ceiling, with separate B2B and B2C counters.
- Any B2B sub-allocation is bounded by the shared ceiling; the sum of allocations cannot exceed it.
- B2B receives its own immutable approval envelope and price/billing contract version before any provider dispatch.
- This amendment does not authorize paid provider execution.

### 12.8 Revised phase plan and immediate engineering assignment

**Phase 2R — registry feasibility and source contract audit (next task; read-only):**

1. Inventory official register sources for Estonia and the global adapter architecture. Start with the Estonian Business Register and identify official access channels, API/bulk-data availability, authentication/contract prerequisites, terms, pricing, rate limits, exposed representative fields and update semantics.
2. Produce a jurisdiction capability matrix. Include at least Estonia, EU cross-border/BRIS, UK Companies House and US SEC EDGAR, but clearly distinguish company-register coverage from listed-company disclosure databases; do not present SEC EDGAR as a universal US business register.
3. Verify which sources actually expose legal representatives, representation rights, entity identifiers, organization emails and named personal emails. Mark unavailable or legally restricted fields explicitly.
4. Propose the TypeScript registry adapter interface and normalized source-record contract. No production implementation or live provider calls.
5. Define registry identity, cross-register collision, legal-representative and commercial-decision-maker contracts, including field-level provenance and temporal validity.
6. Update the architecture proposal and ADR with source-backed findings, exact official documentation URLs, access restrictions and unresolved gaps.

**Phase 2R restrictions:** read-only source research and offline design only. No account registration, contract acceptance, API key creation, scraping, bulk download, live registry API requests, paid calls, database changes, runtime code, merge, deployment or campaign execution.

**Phase 3a — deterministic offline contracts:** may begin only after CTO acceptance of Phase 2R. It will include registry identity normalization, capability/record schemas, Organization JSON-LD extraction, registry/website evidence classification, legal-role and commercial-role separation, and mailbox classes with offline fixtures only.

**Phase 3b — persistence and API:** separate CTO authorization and PR, with additive migrations, tenant isolation, database uniqueness, idempotency and recovery.

Phases for qualification, decision-maker discovery, email verification, metrics, isolated acceptance and staging follow the accepted dependency order. Staging remains subject to explicit Founder authorization.

### 12.9 Superseded open decisions

The following decisions are now closed:

- R-1: directory boundary accepted; third-party directory members are never person leads.
- Organization type vocabulary: versioned server-owned vocabulary accepted.
- Organization JSON-LD: include in Phase 3a.
- Quota: shared owner/workspace ceiling and shared wallet, separate engine counters and bounded allocations.
- Candidate integration: deferred until the human-acceptance lifecycle audit; do not change Candidate now.
- Phase 3a: requires Phase 2R source feasibility and architecture acceptance first.

**Current authorization:** Phase 2R read-only registry feasibility audit is authorized. No runtime, schema, live source access or spend authorization is granted.


---

## 13. Phase 2R findings incorporated

Read-only registry source research was completed on 2026-12-04 under the §12.8 Phase 2R
authorization. Full evidence, official documentation URLs, field matrices, the adapter interface and
the normalized record contract are in
[AI99 Phase 2R registry feasibility](AI99_PHASE2R_REGISTRY_FEASIBILITY.md). The findings that change
or confirm sections of this proposal:

**Confirms §12.1 (registry-first) with one sequencing constraint.** Estonian open data is the only
examined path that is simultaneously contract-free, explicitly automation-permitted, licensed
(CC BY 4.0) and carrying registry-card representatives with roles, dates and representation-rights
text. The Estonian REST and XML services need a signed RIK agreement first, because RIK's terms of
use clause 2.3 prohibits "automated scripts, programs or tools" outside four named exceptions, and
the General Conditions clause 10.3 allow a contractual penalty of up to €10 000 per violation.
Reading the Estonian portal with our public-page reader is therefore not an available access path at
all.

**Confirms §12.2 (registry identity first).** Every examined register issues a stable identifier
(`ariregistri_kood`, `company_number`, `CIK`); none guarantees cross-register uniqueness. The
composite key stands.

**Narrows §12.6 (global coverage).** BRIS has **no documented machine interface** — it is a
Commission-run search layer over national registers with a human document-basket workflow, so EU
coverage must be built register by register. SEC EDGAR is a disclosure system for SEC-reporting
filers with **no structured officers or directors dataset**, so a separate state-level adapter would
be required for any broader US coverage, and US coverage must be recorded as `NOT_SUPPORTED` rather
than implied.

**Sharpens §3 (email contract).** No examined register classifies a mailbox as departmental, so the
§3.2 mailbox gate remains entirely our own work. Companies House and EDGAR expose **no email field
at all**. Estonia exposes a company-level email, and is the only source anywhere with a
person-level `email` field — whose semantics are UNKNOWN and which therefore cannot satisfy the
named-email gate until resolved.

**Adds a transport requirement not previously identified.** Neither existing HTTP path can carry
registry access: `pinnedHttps` is GET-only with no authorization header and a `text/html`
content-type gate, and `trustedResearchPost` is JSON-only with no DNS pinning or host allowlist. A
third, separately security-reviewed transport is required, and it belongs in its own PR.

**Refines §12.7 (budget and quota).** Registry calls are not provider-billable, so they cannot be
expressed as spend reservations at all — `reserveOwnerSpend` requires `worstCaseCents >= 1`. They
need non-monetary count ceilings in the approval envelope, and per-register rather than per-workspace
pacing: Estonia's documented limit of **one concurrent query per contract partner** cannot be met by
workspace-level concurrency of 5, and the existing 35-second minimum dispatch interval would make
Companies House's 600 requests per 5 minutes unreachable.

**One legal gate remains open.** No examined operator page authorizes marketing reuse of registry
personal data. Public availability of a director's name is not a lawful basis for contacting them,
and this research found no operator statement supplying one. That is a gate before the first
accepted registry-sourced contact.


---

## 13. CTO market-priority amendment — USA-first, progressive 50-state coverage

**Accepted by CTO on 2026-12-04.** This section supersedes earlier Estonia-first or Estonia-reference-first rollout language where it conflicts with the primary-market decision. Registry-first identity, global adapter architecture, source-specific legal/access gates and B2C isolation remain unchanged.

### 13.1 Market decision

- Primary commercial market: United States.
- Required target: all 50 US states, with progressive, evidence-backed rollout.
- Phase 3a must represent all 50 states in the jurisdiction/capability model, but must not implement 50 live adapters.
- Estonia is a secondary reference jurisdiction, not the initial commercial priority.
- EU/UK remain later expansion targets; UK data reuse remains blocked pending licensing clarity.
- DC and US territories are future jurisdiction extensions, not part of the 50-state acceptance count.

### 13.2 US legal-entity identity

US company formation and qualification records are state-issued. The canonical state registry identity is:

`state + issuingAgency/registerCode + entityType + normalizedStateEntityIdentifier`

Do not treat EIN or SEC CIK as a universal state registry key. Preserve each foreign qualification record separately and map it to another state record only with explicit corroborating evidence. Never merge by name, address, domain, registered agent or inferred EIN alone.

### 13.3 Role semantics

Keep `REGISTERED_AGENT`, `INCORPORATOR_OR_ORGANIZER`, source-defined `OFFICER`, `DIRECTOR`, `MANAGER`, `MEMBER`, `LEGAL_REPRESENTATIVE`, and `COMMERCIAL/OPERATIONAL_DECISION_MAKER` distinct. A registered agent or formation organizer is not automatically a company leader or buyer. Preserve exact source role wording and effective dates.

### 13.4 Rollout policy

The 50-state capability matrix is the prerequisite to choosing the first live adapter. Prioritize using customer demand, source completeness, legal automated-access permission, operating cost, freshness and integration complexity. Every state capability claim must be verified against official agency documentation. Third-party inventories are discovery aids only.

SEC EDGAR is a separate supplementary disclosure source for reporting entities, not a universal US business register. It must not be used as a substitute for state-issued identities.

### 13.5 Phase 3a implementation order

1. US state and issuing-agency jurisdiction primitives.
2. Canonical state registry identity and fixed hash vectors.
3. Capability catalogue with all 50 states represented.
4. Normalized registry record and field-level provenance.
5. Cross-state foreign-qualification mapping and collision review.
6. Separate registered-agent, organizer, source-defined management, legal-representative and commercial-decision-maker roles.
7. Synthetic Organization JSON-LD extraction as secondary website evidence.
8. Mailbox classification and named-person email evidence gates.
9. Synthetic-only tests covering all 50 capability entries, unknown states/sources, collisions, role confusion, stale evidence and the existing Phase 2R §16 invariants.

No real registry records, personal data, live endpoints, scraping, bulk downloads, registry transport, persistence, migrations, Candidate changes, provider execution, staging, merge or deployment are authorized in Phase 3a.

---

## 12. Phase 3R — US source feasibility resolved (2026-12-05)

The USA source-feasibility question this proposal left open is answered in
[AI99_PHASE3R_US_REGISTRY_FEASIBILITY.md](AI99_PHASE3R_US_REGISTRY_FEASIBILITY.md), with evidence
in [AI99_US_STATE_REGISTRY_MATRIX.md](AI99_US_STATE_REGISTRY_MATRIX.md) and a first-adapter design
in [AI99_US_REGISTRY_ADAPTER_MVP_PROPOSAL.md](AI99_US_REGISTRY_ADAPTER_MVP_PROPOSAL.md).

Two findings bear directly on this proposal's architecture, and both corroborate it:

- **The two independent role dimensions are not optional for the US candidate states.** None of
  the six inspected state schemas publishes a person email, and the richest role data among them
  (Connecticut) distinguishes only officer from director. A commercial decision-maker role can
  therefore only come from the organization's own corroborated host, exactly as this proposal
  specifies. Uninspected states' schemas are UNKNOWN.
- **Registry-first is corroborated, on narrower grounds than first stated.** Twenty of fifty state
  portals returned an explicit automated-access block on one date from one network, and four more
  served JavaScript-only shells; ten produced no usable observation. That makes portal scraping
  unusable as the *primary* US discovery route — unavailable in at least 40 % of states and
  unverified in a further 20 % — without establishing a permanent nationwide access condition.

Phase 3b, adapter implementation, live access, paid execution, staging, deployment and merge remain
HOLD.
