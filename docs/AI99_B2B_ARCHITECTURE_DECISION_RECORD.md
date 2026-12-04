# AI99 — B2B Company and Decision-Maker Engine: Architecture Decision Record

**Status:** audit record. Its Phase 1 comparison (§1) and Phase 2 audit (§2) stand; its decision
sections (§3, §6) are superseded by
[AI99 B2B Organization architecture proposal](AI99_B2B_ORGANIZATION_ARCHITECTURE_PROPOSAL.md),
which generalizes "company" to "organization" under the confirmed business scope and adds the
directory boundary, decision-maker relationship contract, provider reuse matrix and budget design.
Read that proposal for the decisions; read this record for the evidence behind them.
Source-backed registry findings, which change the organization identity key from a website host
to a jurisdiction-qualified registry identity, are in
[AI99 Phase 2R registry feasibility](AI99_PHASE2R_REGISTRY_FEASIBILITY.md).
**Scope of this document:** CTO directive Phase 1 (LeadScout architecture comparison) and
Phase 2 (SnapyCall implementation-level audit). Read-only; no runtime code changes.
**SnapyCall baseline inspected:** `79de8dccca0f9dfee6882a802df78bbcb608becd` (branch `main`).
**Reference repository inspected:** `pikkst/LeadScout-Pro-AI` at `88db906695db6f2d5da8dbd065d81ec2f14ab62d`
(public, shallow read-only clone, 2026-12-04). TypeScript/Express/Prisma.
**Environment:** local offline inspection of checked-out source only. No provider calls,
no database writes, no staging or production access.

Evidence classes used below: **CODE-CONFIRMED CONTRACT** (read in the cited file),
**INFERENCE** (derived from code but not directly asserted there),
**UNTESTED HYPOTHESIS** (design proposal needing validation).

---

## 1. Phase 1 — LeadScout-Pro-AI architecture comparison

### 1.1 `findLeads()`

CODE-CONFIRMED CONTRACT — `server/services/ai.service.ts:221-248` (reference repo).

| Property | LeadScout behavior |
| --- | --- |
| Transport | One `generateContent` call, `tools: [{ googleSearch: {} }]`, `temperature: 0.1` |
| Input | `city`, `country`, `focus` (focus mapped through a hardcoded `FOCUS_LEAD_PROMPTS` table) |
| Output per lead | `name`, `website`, `category`, `email`, `description`, `estimatedValue` |
| Source of URL | the model's own JSON — grounding metadata is never read |
| Source of email | the model's own JSON; the prompt explicitly requests `info@`, `hello@`, `office@` or a department mailbox |
| Validation | `typeof` checks on three strings plus an integer floor on `estimatedValue` |
| Citation | none persisted |
| Spend control | none at the call site |

**Not reusable.** This violates four distinct SnapyCall contracts simultaneously: model-generated
URLs as trusted citations, model-generated email addresses, generic/shared inboxes promoted as
contacts, and an unbudgeted provider call. SnapyCall's equivalent must be
`searchWithBoundedTavily` + `extractWithGemini3TextOnly`, where the model may only reference a
`sourceId` from an immutable provider manifest
(`server/research-evidence.js:142-195`, `server/research-provider-adapters.js:745-812`).

The reusable *idea* is the campaign input shape: industry focus, geography, and a city-level
fan-out (`findMajorCities`, `server/services/ai.service.ts:157-175`) to widen coverage. SnapyCall's
deterministic planner (`server/research-campaign-planner.js:38-93`) already performs the same
fan-out role without a provider call, and is the correct place for B2B geography/industry
partitioning. LeadScout's `findMajorCities` is itself an unbudgeted LLM call and must not be copied.

### 1.2 `verifyEmail()`

CODE-CONFIRMED CONTRACT — `server/services/ai.service.ts:176-210` (reference repo).

The model is asked to "search for this email on the official domain", and the result is accepted as
`isAuthentic: result.isAuthentic === true && confidence >= 60`. There is no independent HTTP fetch,
no robots check, no response URL, no evidence digest, and no person-to-mailbox association. The
threshold 60 is a magic constant with no stated derivation.

**Must be replaced entirely.** AGENTS.md §4 forbids relying on an LLM assertion for evidence.
SnapyCall's replacement already exists and is stronger in every dimension:
`retrieveCitedPublicPage` (`server/research-public-pages.js:308-377`) performs the fetch under
pinned-DNS/SSRF protection, RFC 9309 robots evaluation, single-canonical-redirect limits, media-type
and byte caps; `classifyExplicitPersonEmailPage`
(`server/candidate-direct-email-evidence.js:27-151`) then requires a labeled name and labeled email
in the *same* document, or an explicit JSON-LD `Person` with a matching name, and emits a SHA-256
evidence digest. Its strongest outcome is `REVIEW_REQUIRED`, never `verified`.

### 1.3 `enrichLead()`

CODE-CONFIRMED CONTRACT — `server/services/ai.service.ts:433-470` (reference repo).

Returns `companySize`, `employeeCount`, `techStack`, `recentNews` and — critically —
`decisionMakers: Array<{ name, title }>` straight from one LLM call with `googleSearch`, persisted
as a JSON blob in `Lead.enrichmentData` (reference repo `prisma/schema.prisma:105`).

**Must be replaced.** A model-asserted person/title pair with no citation is exactly what the
directive §7 prohibits ("A person mentioned in an AI-generated answer is not automatically a
verified employee or decision-maker"). The *output shape* is nonetheless a useful target contract:
company size, industry, and a role-bearing person list are the fields B2B qualification needs. The
B2B engine must produce the same fields with per-field provenance and an independently inspected
source, and must keep advisory model output separate from qualification input.

### 1.4 Lead / Account / Contact schema

CODE-CONFIRMED CONTRACT — reference repo `prisma/schema.prisma:87-205`.

| Model | Identity | Tenancy |
| --- | --- | --- |
| `Lead` | `@@unique([website, email])`, non-unique `@@index([domain])` | none — `assignedAgentId` / `createdById` are nullable `SetNull` attributions, not access boundaries |
| `Account` | `@@unique([domain])`, `domain` nullable | `ownerId` nullable `SetNull` |
| `Contact` | no unique constraint on `(accountId, email)` — only `@@index` | `ownerId` nullable `SetNull` |

Three structural defects relative to SnapyCall:

1. **No tenant boundary.** Every row is in one global pipeline. SnapyCall requires
   `workspaceId` on every research row plus membership revalidation under row lock
   (`server/workspace-access.js:9-45`).
2. **Company identity is only a normalized host string.** `normalizeDomain`
   (reference repo `server/utils/normalize.ts:3-14`) lowercases, strips scheme/`www.`/path. It does
   not reject IP literals, credentials, ports, non-HTTPS, or suffixes, and does not distinguish a
   registrable domain from a subdomain. `Account.domain` is unique but nullable, so unlimited
   `NULL`-domain accounts can coexist.
3. **`Contact.email` is not unique per account**, so the same decision-maker can be inserted
   repeatedly.

**Partly reusable as a concept.** The Account (company) / Contact (person-at-company) split is the
right shape for B2B and is what SnapyCall currently lacks — `Candidate`
(`prisma/schema.prisma:9-47`) is person-only with `kind` defaulting to `"EXPERT"` and no company
dimension. The *constraints* must be rebuilt: workspace-scoped composite uniqueness, non-nullable
identity keys, and a verified-domain collision check.

### 1.5 Existing deduplication behavior

CODE-CONFIRMED CONTRACT — reference repo `server/routes/leads.routes.ts:136-155`.

Bulk import loops per lead and runs `prisma.lead.findFirst({ where: { OR: [{ email }, { domain }] } })`,
then `prisma.lead.create(...)` — a read-then-write with **no transaction and no row lock**. Two
concurrent imports of the same company both observe "not found" and both insert; the
`@@unique([website, email])` constraint does not stop them because `website` strings differ
(`http` vs `https`, trailing slash, differing path). Fuzzy matching at
`server/routes/leads.routes.ts:458` additionally merges on
`cName.includes(qName.slice(0, 6))` — a six-character name prefix match, which is precisely the
"merge companies based solely on similar names" the directive §6 forbids.

**Must be replaced.** SnapyCall's established pattern is a `$transaction` with
`SELECT ... FOR UPDATE` on the parent row plus a database composite unique key, as in
`server/index.js:1612-1636` (campaign creation) and
`server/research-person-source-executor.js:171-300` (job claim).

### 1.6 Company qualification

CODE-CONFIRMED CONTRACT — reference repo `server/routes/qualification.routes.ts`,
`Lead.aiScore` / `aiScoreReason` (reference repo `prisma/schema.prisma:103-104`).

Two unrelated mechanisms exist: (a) a human CRM qualification playbook (BANT / MEDDPICC / SPICED
stage and criterion CRUD), and (b) an `aiScore` 0-100 written from a model call. Neither is a
deterministic, reproducible, versioned company qualification: the playbook is manual, and the score
is a non-reproducible model output stored as if it were data.

**Not reusable as implementation.** The framework vocabulary is a useful reference for the
human-review UI only. Directive §6 requires deterministic versioned qualification with AI scores
advisory; that must be new SnapyCall code.

### 1.7 Decision-maker discovery

CODE-CONFIRMED CONTRACT — there is no decision-maker discovery stage in the reference repo. The
only person-level production is `enrichLead().decisionMakers` (§1.3), an uncited model assertion
stored in a JSON column, never promoted into `Contact`. `Contact` rows are created from CRM
operations and lead conversion, not from research.

**Nothing to reuse.** Phase 5 is net-new work in SnapyCall.

### 1.8 Summary table — reuse decision per reference behavior

| Reference behavior | Decision | SnapyCall replacement |
| --- | --- | --- |
| `findLeads()` single grounded LLM call | **Replace** | `searchWithBoundedTavily` → manifest → `extractWithGemini3TextOnly` with company schema |
| Model-supplied `website` | **Replace** | provider-cited URL via `publicCitationUrl` + independent `retrieveCitedPublicPage` readback |
| Model-supplied `email` | **Replace** | `classifyExplicitPersonEmailPage`-style labeled/JSON-LD evidence with digest |
| `verifyEmail()` confidence ≥ 60 | **Replace** | independent page inspection; terminal state `REVIEW_REQUIRED` |
| `enrichLead()` field shape | **Reuse shape only** | per-field provenance, advisory AI separated from qualification |
| `findMajorCities()` LLM geography fan-out | **Replace** | deterministic planner partitions |
| Account/Contact split | **Reuse concept** | workspace-scoped company + decision-maker observation models |
| `normalizeDomain()` | **Replace** | strict HTTPS-only registrable-domain normalization with rejects |
| Bulk-import dedup (`findFirst` + `create`) | **Replace** | `$transaction` + `FOR UPDATE` + composite unique key |
| Six-character name-prefix merge | **Reject outright** | verified domain identity only; name similarity never merges |
| Qualification playbook vocabulary | **Reference only** | deterministic versioned policy |
| `aiScore` persisted as data | **Replace** | advisory, non-qualifying, clearly labeled |

---

## 2. Phase 2 — SnapyCall implementation-level audit

### 2.1 Provider adapter capabilities and pricing contracts

CODE-CONFIRMED CONTRACT.

Adapters in `server/research-provider-adapters.js`:

| Adapter | Line | Shape |
| --- | --- | --- |
| `searchWithOpenAI` | 70 | `/v1/responses`, `web_search` tool, ≤3 searches, URL citations read from `annotations` |
| `searchWithGemini` | 104 | `generateContent` + `google_search`, grounding metadata |
| `searchWithBoundedTavily` | 597 | `api.tavily.com/search`, `search_depth: "basic"`, `include_raw_content: false`, `max_results ≤ 20` |
| `extractWithGemini3TextOnly` | 406 | text-only extraction over a frozen manifest, no tools |
| `runBoundedTavilyGemini3Stages` | 745 | composes retrieval + extraction, no retries |

Pricing (`server/research-price-policy.js:7-181`) is a frozen server-owned registry keyed
`provider:model` with per-window `priceVersion`, `validFrom`/`expiresAt`, `enforcementReady`, and
`worstCaseCents`. `requireResearchPriceEnvelope` (line 237) selects exactly one time window and
fails closed. Registry entries present: `anthropic:claude-sonnet-4-6`, `openai:gpt-4.1-mini`,
`gemini:gemini-3-flash-preview`, `gemini:gemini-2.5-flash`, plus the separate
`gemini3NativeGooglePolicy` (line 167).

**Capability gaps relevant to B2B, confirmed by reading the adapters, not documentation:**

- **G-1. The extraction schema is person-only.** `candidateSchema`
  (`server/research-evidence.js:6-11`) is `{ name, category, sourceUrl, rationale }` with
  `category` a `z.enum` of exactly `AI_AUTOMATION | COACHING | MARKETING_GROWTH | BUSINESS_STRATEGY`.
  `normalizeBoundedRetrievalEvidence` (line 142) routes every candidate through it. There is no way
  to express a company (name + website + domain + country + industry + description) in the current
  evidence contract. A B2B company evidence contract is required.
- **G-2. The Gemini prompt is person-only and B2C-category-bound.**
  `buildGemini3TextOnlyPayload` (`server/research-provider-adapters.js:226-305`) hardcodes
  "Extract named professional experts" and the same four categories, and
  `validGemini3TextOnlyPayload` (line 320) pins `maxOutputTokens === 2048`,
  `responseMimeType === "application/json"`, `thinkingLevel === "minimal"` and an exact key set.
  A B2B payload builder must be a sibling function; editing this one would change B2C behavior and
  invalidate the countTokens preflight contract.
- **G-3. `validatedSourceSubject`** (line 210) requires exactly two keys `{ name, category }` with
  `category` in the B2C enum. A B2B targeted lookup subject is `{ personName, companyName, domain }`
  — structurally different. Sibling validator required.
- **G-4. No `Organization` JSON-LD extraction.**
  `server/research-structured-person-evidence.js` exports only `explicitJsonLdPersonEmail` (line 71)
  and `explicitJsonLdMultiPersonContacts` (line 84); `retrieveCitedPublicPage` surfaces only
  `structuredPerson` / `structuredContacts` (`server/research-public-pages.js:359-370`). Independent
  company-identity verification (directive §5.3) therefore has no structured signal today and must
  either add an `Organization` extractor or rely on deterministic text/`<title>`/domain agreement.
- **G-5. The non-personal-mailbox blocklist is B2C-shaped.** `PERSONAL_MAILBOX`
  (`server/candidate-direct-email-evidence.js:10`) excludes
  `info|contact|hello|office|team|support|business|booking|bookings|partners|partnerships`. It does
  **not** exclude `sales`, `marketing`, `procurement`, `purchasing`, `orders`, `accounts`,
  `billing`, `invoices`, `hr`, `jobs`, `careers`, `press`, `media`, `legal`, `admin`, `enquiries`,
  `inquiries`, `noreply`, `no-reply`. Directive §8 category B (department mailbox) is therefore
  **not** currently separable from category C (named decision-maker mailbox). This is the single
  most important evidence gap for B2B: reusing the classifier unchanged would admit `sales@` as a
  qualified decision-maker email.
- **G-6. No price envelope is registered for a B2B tariff.** Any B2B provider execution needs its
  own `priceVersion` and `billingContractVersion` entry, reviewed separately. Not in scope for
  Phase 3.

### 2.2 Campaign worker and full-run orchestration

CODE-CONFIRMED CONTRACT.

`ResearchFullRun` (`prisma/schema.prisma:605-633`) is one immutable approval envelope spanning
discovery, source enrichment and public-page inspection, with `status` driven by
`tickFullRunStages` / `transitionFullRunStage` (`server/research-full-run-stages.js:23,637`) and a
worker started at `startFullRunStageWorker` (line 884). `validateFullRunScope`
(`server/research-full-run-contract.js:7-41`) enforces
`maxTotalWorstCaseCents === discovery + maxSourceCalls × worstCaseCents` with hard caps
`MAX_TOTAL_CENTS = 50_000`, `MAX_SOURCE_CALLS = 250`, `MAX_PUBLIC_PAGES = 250`, and requires three
explicit confirmation booleans.

**Reuse point:** the stage-machine shape and the "sum of stage ceilings" invariant transfer directly.

**Gap G-7:** the contract's stage names and the `ResearchFullRun` columns are B2C-specific
(`maxEmailInspectionPages`, `SOURCE_RUNNING`, `DISCOVERY`). A B2B run needs independently
identifiable stages (directive §2). Overloading `ResearchFullRun.status` with B2B stage names would
make B2C stage assertions in `server/research-full-run-stages.js` ambiguous and would break the
"do not combine B2B and B2C statistics" requirement at the data layer. A separate B2B approval
table is the correct choice.

### 2.3 Current Candidate acceptance contract

CODE-CONFIRMED CONTRACT.

`Candidate` (`prisma/schema.prisma:9-47`): `kind` defaults `"EXPERT"` and is only ever written as
`"EXPERT"` (`server/index.js:2513`, `server/research-observation-contact-intake.js:141`).
Uniqueness is `@@unique([workspaceId, emailNormalized])` and `@@unique([workspaceId, discoveryKey])`.
`researchCitationUrl` is explicitly commented as not an identity or contact proof.
`contactReviewed`, `profileReviewed`, `suppressed`, `removedAt` are separate human-review columns.

Acceptance is a distinct endpoint — `POST /api/research-campaigns/:id/observations/:observationId/accept-contact`
(`server/index.js:1958`) — behind `candidateReadScope` + `requireOrigin`, and the batch path at
`/qualified-contacts/approve-batch` (line 2007) is gated by `AI_CONTACT_BATCH_ENABLED`.

**Reuse point:** `Candidate` can hold B2B decision-maker contacts after human acceptance by using a
distinct `kind` value, preserving one workspace contact table and one suppression/removal path.
**Gap G-8:** `Candidate.category` is a free-form `String` in the database but is validated against
the four B2C categories everywhere upstream; B2B company/industry must not be written into
`category` without an explicit decision. `Candidate` has no company/domain column, so a
decision-maker's employer cannot currently be persisted at the contact level.

### 2.4 Evidence provenance and public-page reader restrictions

CODE-CONFIRMED CONTRACT — `server/research-public-pages.js`.

`retrieveCitedPublicPage` (line 308): `publicCitationUrl` gate → `/robots.txt` fetch with
independent `resolvePublicAddress` per request → RFC 9309 evaluation (`robotsAllows`, line 160) →
second independent DNS resolution before the document fetch (explicit DNS-rebinding defence) →
`pinnedHttps` with `MAX_PUBLIC_HTML_BYTES = 512 KiB` → at most one canonical www/apex redirect
(`canonicalPublicProfileRedirect`, line 292), never two → `text/html` or `text/plain` with UTF-8
only, no content encoding → text byte cap. Failures are fixed non-sensitive codes
(`PUBLIC_PAGE_ROBOTS_REJECTED`, `PUBLIC_PAGE_REDIRECT_REJECTED`, `PUBLIC_PAGE_CONTENT_REJECTED`
with `contentFailureSubtype` ∈ `status|encoding|mime`, `PUBLIC_PAGE_TOO_LARGE`).

**This module is fully generic and is the single highest-value reuse point for B2B.** It takes a URL
and returns `{ url, text, linkedContactUrl?, structuredPerson?, structuredContacts? }` with no
person or campaign coupling. Company-website verification and decision-maker page reads must both go
through it unchanged.

Manifest integrity: `buildBoundedRetrievalManifest` (`server/research-evidence.js:88`) sorts records
by `sourceId`, rejects opaque `vertexaisearch.cloud.google.com/grounding-api-redirect/` URLs, and
hashes a canonical `bounded-retrieval-v1` envelope. Consumers re-derive the digest rather than trust
it (`server/research-provider-adapters.js:690-700`). Generic and reusable for B2B unchanged.

### 2.5 Database uniqueness and tenant boundaries

CODE-CONFIRMED CONTRACT.

Workspace-scoped composite uniqueness is the established pattern:
`ResearchCampaign @@unique([workspaceId, ownerId, idempotencyKey])` (line 316),
`ResearchCampaignTask @@unique([campaignId, taskIndex])` and `([campaignId, taskKey])` (lines 344-345),
`ResearchCampaignObservation @@unique([campaignId, evidenceKey])` (line 392),
`ResearchCampaignSource @@unique([campaignId, normalizedUrlHash])` (line 599).
Lease columns (`leaseToken`, `leaseUntil`) are documented as fencing tokens (lines 332-334).
Authorization is `requireWorkspaceMembership` for reads and `lockActiveWorkspaceMembership`
(`SELECT ... FOR UPDATE` on `PartnerMembership`) for writes — explicitly because a `findUnique`
under READ COMMITTED does not prevent concurrent revocation (`server/workspace-access.js:36-45`).

**Reuse point:** copy the exact pattern. Every new B2B table carries `workspaceId` + `ownerId`,
composite unique keys rooted at `campaignId`, and all writes go through
`lockActiveWorkspaceMembership` inside `$transaction`.

### 2.6 Budget reservation and uncertain-spend recovery

CODE-CONFIRMED CONTRACT.

`reserveOwnerSpend` (`server/research-budget.js:55-99`): `SELECT ... FOR UPDATE` on
`ResearchOwnerBudget` → idempotent on `reservationId` with a conflict check on
`(ownerId, workspaceId, monthUtc, reservedCents)` → month-row upsert →
`reserved + (settled − historicalExcluded) + worstCase > limit` ⇒ `ResearchBudgetExceeded`.
`settleOwnerSpend` (line 105) re-takes the owner lock, refuses `chargedCents > reservedCents`,
is replay-safe, and the comment states uncertain upstream outcomes charge the **full** reservation.
`BoundedResearchStageError` (`server/research-provider-adapters.js:817`) carries
`billableCallPossible: true`, `automaticRetryAllowed: false` and a static phase label; the person
source executor blocks on `RUNNING`/`PAUSED` jobs with `SOURCE_JOB_UNSETTLED`
(`server/research-person-source-executor.js:264-275`).

**Reuse point:** B2B must use these same functions. No new ledger.

### 2.7 Existing migrations and test fixtures

CODE-CONFIRMED CONTRACT. 42 migration directories plus `migration_lock.toml`
(latest `20261203160000_ai98_retrieval_mode`). 139 entries under `test/`, `node:test` + `node:assert/strict`,
run by `npm test` (`node --test`). CI (`.github/workflows/ai98-210-disposable-privileges.yml`) runs a
PostgreSQL 17 service with a `clean-start` / `upgrade` migration matrix and a restricted runtime role.

**Note for Phase 3:** `.github/workflows/ai98-210-disposable-privileges.yml:166-172` pins an exact
`# pass 54` for `node --test --test-name-pattern='AI98 #210 restricted runtime:' test/ai98-zero-yield-postgres.integration.test.js`
(commit `2324b00` moved it from 48 to 54). CODE-CONFIRMED: that guard is scoped to one file and one
name pattern, so new B2B test files do not affect it. It only needs updating if a B2B change adds
tests matching that pattern in that file.

### 2.8 UI/API campaign response contracts

CODE-CONFIRMED CONTRACT. All campaign endpoints live in `server/index.js` under
`/api/research-campaigns…`, each with: feature-flag check → `req.candidateScope === null` ⇒ 403 →
`partnerIdentity(req)` ⇒ 401 → `where: { id, workspaceId, ownerId }`. Writes add `requireOrigin`.
Responses consistently carry `providerCallsAuthorized: false` and `sendingEnabled: false`
(e.g. `server/index.js:1659-1663`). The React client is a single `web/main.tsx` (4488 lines).

**Reuse point:** mount B2B endpoints under a distinct prefix (`/api/b2b-campaigns…`) with the same
middleware chain and the same explicit negative authorization flags, so that no existing B2C
response contract changes.

---

## 3. Architecture decision

### D-1. Two engines, separate tables, shared infrastructure

B2B gets its own campaign/observation tables and its own approval envelope. It reuses, unchanged:
`workspace-access.js`, `research-budget.js`, `research-quota.js`, `research-price-policy.js`
(with a new registry entry when paid execution is authorized), `research-public-pages.js`,
`buildBoundedRetrievalManifest` / `publicCitationUrl`, and the Tavily/Gemini transport adapters.

Rationale: §2.2 and §2.5 show stage status and uniqueness are campaign-rooted. A shared table with a
discriminator column would make every existing B2C stage query and funnel denominator conditional,
which directly conflicts with "Do not modify existing B2C behavior" and "Do not combine B2B and B2C
statistics".

### D-2. A sibling evidence contract, never an edit to `candidateSchema`

Gaps G-1/G-2/G-3 mean the person schema and prompt cannot be widened. New module
`server/research-company-evidence.js` with a company candidate schema and a company payload builder,
reusing `publicCitationUrl` and `buildBoundedRetrievalManifest` for integrity.

### D-3. Organization identity = jurisdiction-qualified registry identity; website is secondary

**Superseded by CTO acceptance of Phase 2R on 2026-12-04.** The primary key is
`organizationRegistryKey`, derived from jurisdiction, register code, entity type and the
normalized identifier issued by that register, using the canonical identity encoding specified in
the Phase 2R review addendum. A registrable domain is only a secondary association and collision
signal; it is never the organization identity. Where no suitable register or lawful access path
exists, retain an explicit `UNREGISTERED_OR_REGISTRY_UNAVAILABLE` state. Conflicts across distinct
registry keys require `REVIEW_REQUIRED`; no name/domain/address similarity merge is allowed.

### D-4. Department mailboxes must be rejected before any B2B email evidence ships

Gap G-5 is a correctness blocker for Phase 6, not a nicety. The B2B named-mailbox test must be a new
deterministic allow/deny function with its own positive and negative fixtures, and
`classifyExplicitPersonEmailPage` must not be reused for B2B until that function gates it.
Company inboxes are retained only as company-level observations and are never decision-maker
evidence.

### D-5. Phase 3 scope boundary

Phase 3 delivers deterministic, offline-testable company discovery: planning, evidence
normalization, domain normalization, idempotent persistence, authorization, and API — with
`providerCallsAuthorized: false` everywhere and no price envelope registered. No provider call is
reachable from B2B code paths in Phase 3.

---

## 4. Identified gaps — consolidated

| ID | Gap | Phase | Severity |
| --- | --- | --- | --- |
| G-1 | Evidence contract cannot express a company | 3 | blocker |
| G-2 | Gemini payload/prompt is person-and-B2C-category bound | 3 | blocker |
| G-3 | `validatedSourceSubject` shape is person-only | 5 | blocker for Phase 5 |
| G-4 | No `Organization` JSON-LD extraction for company identity | 3/4 | high |
| G-5 | Mailbox blocklist admits `sales@`, `procurement@`, … as "personal" | 6 | blocker for Phase 6 |
| G-6 | No B2B price envelope / `billingContractVersion` | pre-staging | blocker for paid run |
| G-7 | `ResearchFullRun` stages are B2C-specific | 3 | design |
| G-8 | `Candidate` has no company/domain column; `category` is B2C-validated | 6/human acceptance | high |

## 5. Risk

- **Security/tenancy:** mitigated by reusing `lockActiveWorkspaceMembership` + composite unique keys
  (§2.5). Any new B2B table that omits `workspaceId` is a cross-tenant defect by construction.
- **Cost:** no B2B paid path exists; G-6 keeps it fail-closed. `requireResearchPriceEnvelope` throws
  for unregistered `provider:model`, so a premature B2B executor cannot dispatch.
- **Legal/data protection:** company inboxes and decision-maker names are personal data in several
  jurisdictions. `QUALIFIED_EVIDENCE` / `CONTACT_ACCEPTED` / `SEND_ELIGIBLE` stay distinct; nothing
  in this record authorizes outreach.
- **B2C regression:** the decision to add sibling modules rather than widen `candidateSchema`,
  `buildGemini3TextOnlyPayload` or `ResearchFullRun` is what keeps B2C behavior byte-identical.
- **Reference-repo claims:** all LeadScout statements above are from one shallow clone at a single
  commit. If that repository has since changed, §1 must be re-verified.

## 6. CTO decision status — 2026-12-04

The earlier open-decision list is historical. Decisions now closed:

1. **D-1 accepted:** separate B2B tables and approval envelope; shared infrastructure only.
2. **D-2 accepted:** sibling company evidence contract; do not widen the B2C `candidateSchema`.
3. **D-3 superseded:** registry-first identity per Phase 2R §9; verified domain is secondary only.
4. **G-4 accepted:** deterministic `Organization` JSON-LD extraction is included in Phase 3a.
5. **G-8 deferred:** Candidate integration remains deferred until the human-acceptance lifecycle audit. Do not change Candidate or introduce a competing contact table in Phase 3a.
6. **Phase gates accepted:** Phase 3a is offline-only; persistence/API, registry transport, live access, paid execution and staging each require separate authorization.
7. **B2C isolation accepted:** no changes to existing B2C candidate schemas, pipeline behavior, statistics or provider contracts.

See the Phase 2R review addendum in the feasibility report for accepted source limitations, unresolved legal/access gates and required contract refinements.


## 7. CTO Phase 2R acceptance — 2026-12-04

**Decision: ACCEPT PHASE 2R FINDINGS / AUTHORIZE PHASE 3A OFFLINE CONTRACT IMPLEMENTATION WITH REQUIRED DESIGN CORRECTIONS.**

The registry-first identity model supersedes the earlier domain-first D-3 decision. The seven unresolved questions remain explicit capability/legal gates; none may be converted into a positive capability by inference.

Phase 3a is limited to deterministic, offline, synthetic-fixture implementation. It must not access a registry, process real registry personal data, persist data, alter Candidate, or dispatch providers.

The binding corrections and acceptance conditions are recorded in `AI99_PHASE2R_REGISTRY_FEASIBILITY.md` §16. If an implementation decision conflicts with that section, §16 governs this phase.


## 8. CTO market decision — USA primary, progressive all-50-state coverage

**Accepted 2026-12-04.** The primary commercial market is the United States. Target coverage is all 50 states delivered progressively. Estonia is a secondary reference jurisdiction; it is not the first commercial-market adapter by default.

The Phase 3a scope is amended by feasibility report §17:
- all 50 states represented in the offline jurisdiction/capability catalogue;
- canonical identity is state + issuing agency/register + entity type + state-issued identifier;
- foreign qualification is a separate state record with evidence-backed cross-state mapping;
- EIN and SEC CIK are not universal state registry identifiers;
- registered agents and organizers are not presumed to be decision-makers;
- management roles retain source-specific semantics;
- SEC EDGAR is supplementary disclosure data, not a universal business registry;
- live adapters are rolled out only after official-source feasibility, legal access and commercial priority review.

The 50-state capability matrix is a source-feasibility deliverable. A catalogue entry is not evidence of live coverage. Phase 3a remains offline and synthetic-only. All §16 restrictions remain in force; no real registry access, personal-data ingestion, transport, persistence, migration, paid execution, staging, merge or deployment is authorized.
