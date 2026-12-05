# AI99 — First US Registry Adapter MVP Proposal (Connecticut)

**Phase:** 3R. **Status: PROPOSAL. Nothing in this document is implemented.**
**Baseline:** `356cb024a76bcf72d824c96a030ff6e8b6223313`.
**Date:** 2026-12-05.

**Companion documents:**
[50-state matrix](AI99_US_STATE_REGISTRY_MATRIX.md) — the evidence this design rests on ·
[Phase 3R feasibility and prioritization](AI99_PHASE3R_US_REGISTRY_FEASIBILITY.md) — why Connecticut ·
[Phase 3a contract layer](AI99_B2B_PHASE3A_CONTRACT_LAYER.md) — the contracts being reused

Evidence classes per [matrix §0](AI99_US_STATE_REGISTRY_MATRIX.md).

> **Read this first.** This proposal reuses the accepted adapter architecture and introduces no
> parallel registry identity model, no duplicate provider infrastructure and no alternative contact
> persistence system. Where the accepted contract cannot represent a documented source capability,
> the gap is identified in §4 and a bounded amendment is **proposed in documentation only**. The
> amendment is **not implemented**. Implementation, transport, live access, spending, staging,
> deployment and merge remain HOLD.

---

## 1. Selection

| Item | Value |
| --- | --- |
| Jurisdiction | `US-CT` (**CODE-CONFIRMED FACT**, `usStateJurisdictionCode`) |
| Register code | `US_CT_STATE_REGISTER` (**CODE-CONFIRMED FACT**, `usStateRegisterCode`) |
| Issuing agency | Office of the Secretary of the State, Business Services Division |
| Register | Connecticut Business Registry |
| Source family | `STATE_BUSINESS_REGISTRY` |
| Datasets used | `n7gp-d28j` Business Master · `ka36-64k6` Principals |
| Datasets deliberately **not** used | `qh2m-n44y` Agents (no declared licence; agents are excluded by directive §6), `ah3s-bes7` Filing History, `enwv-52we` Name Change History |
| Why Connecticut | [feasibility §4.5](AI99_PHASE3R_US_REGISTRY_FEASIBILITY.md) — revised weighted score **95.6**; the only verified state with a linked officer/director register plus an industry code |
| Status of the selection | **Conditional.** Three eligibility gates are unresolved for every candidate state — reuse permission, automated-access permission and access price are all UNKNOWN (feasibility §4.4) |

---

## 2. Authorized access method

| Item | Design | Basis |
| --- | --- | --- |
| Protocol | HTTPS only, SODA 2.x on `data.ct.gov` | `AGENTS.md` §4.3 |
| Endpoints | `GET /resource/n7gp-d28j.json` (organizations), `GET /resource/ka36-64k6.json` (principals), `GET /api/views/<id>.json` (capability self-check) | OFFICIAL SOURCE FACT |
| Explicitly forbidden endpoints | `/export` (whole-dataset download — not authorized and not needed), `/api/odata/` and `/OData.svc/` (**disallowed by `robots.txt`**), `/browse`, `/catalog`, `/facet` UI paths (disallowed) | OFFICIAL SOURCE FACT, matrix §4.0 |
| Application token | Server-side only, from existing secret handling. **Not obtained in this phase.** Required before any live call, because the documented alternative is "a much lower throttling limit for all requests originating from your IP address" | OFFICIAL SOURCE FACT |
| Credential kind | `RegistryAccessPolicy.credentialKind` = app token. Never client-side, never in a URL, never logged | `AGENTS.md` §4.6 |
| SSRF and DNS | Reuse the pinned-public-DNS retrieval discipline of `server/research-public-pages.js`: public IPs only, no private ranges, revalidated redirects | **CODE-CONFIRMED FACT** |
| Robots compliance | `Crawl-delay: 1` honoured per host as a hard self-imposed ceiling | OFFICIAL SOURCE FACT |
| Transport | **Not implemented in this proposal.** `assertNoLiveTransport` must keep passing until transport is separately approved | **CODE-CONFIRMED FACT**, `server/b2b/registry-adapter.ts:154` |

---

## 3. Organization discovery strategy

### 3.1 The shape of a campaign

A campaign begins from a **market definition**, not a company list — which is what makes this a
discovery adapter rather than a verification adapter:

> active Connecticut organizations whose `naics_code` is in a bounded allowlist, whose
> `billingstate` is `CT`, optionally narrowed by `billingcity` and by `date_registration` range.

Each criterion is independently documented in the Connecticut schema
([matrix §4.1 B](AI99_US_STATE_REGISTRY_MATRIX.md)).

### 3.2 Supported search criteria

| Criterion | Source column | SoQL mechanism | Expressible in the accepted contract today? |
| --- | --- | --- | --- |
| Exact registry identifier | `accountnumber`, `id` | equality | **yes** — `RegistrySearchCriteria.registryIdentifier` |
| Organization name | `name` | equality | **yes** — `organizationName` |
| Partial organization name | `name` | `starts_with`, `like` | partly — the contract has no prefix/substring distinction |
| Entity type | `business_type` | `in(...)` | **yes** — `entityTypes` |
| **Industry (NAICS)** | `naics_code`, `naics_sub_code` | `in(...)` | **no — gap G-1** |
| **Geography** | `billingcity`, `billingstate`, `billingpostalcode` | equality / `in(...)` | **no — gap G-2** |
| **Formation date range** | `date_registration` | `between … and` | **no — gap G-3** |
| **Active status** | `status`, `sub_status` | `in(...)` | **no — gap G-4** |
| Result paging | — | `page` object on `/query` | **no — gap G-5** |

### 3.3 The constraint that must survive the amendment

**CODE-CONFIRMED FACT.** `normalizeSearchCriteria` throws
`"A search must name an identifier or an organization name"`, with the comment
"A criteria-free search would be an enumeration request"
(`server/b2b/registry-adapter.ts`).

That refusal is correct and must not be removed. The amendment in §4 therefore does **not** permit
a criteria-free search; it replaces "must name an identifier or a name" with "must name at least
one **bounded selective** criterion", where a bounded selective criterion is defined so that
industry-plus-geography qualifies and an empty or wildcard-only criteria set still does not.

---

## 4. Contract gaps and the proposed bounded amendment

**Ten** gaps between the documented Connecticut capability and the accepted contract. Each states
the gap, the evidence, and the smallest amendment that would close it. **None is implemented.**
G-10 is new in revision 1, replacing revision 0's overstated claim that the whole retrieval-trust
boundary was missing (§6).

| # | Gap | Evidence | Proposed bounded amendment |
| --- | --- | --- | --- |
| **G-1** | No industry/activity filter in `RegistrySearchCriteria`. CT's `naics_code` is the single most valuable discovery lever found in the USA and cannot be expressed | **CODE-CONFIRMED FACT** + matrix §4.1 B | Add optional `activityCodes?: readonly string[]` with a bounded maximum, matched against the capability's `activityClassification` field support |
| **G-2** | No geographic filter | same | Add optional `geography?: { readonly region?: string; readonly locality?: string; readonly postalCode?: string }`, reusing `PostalAddress` member names rather than inventing new ones |
| **G-3** | No formation-date filter | same | Add optional `incorporatedBetween?: { readonly from: string; readonly to: string }`, ISO dates, both bounds required so an open-ended range cannot become enumeration |
| **G-4** | No entity-status filter | same | Add optional `entityStatuses?: readonly string[]`. **Cannot be populated until the CT `status` vocabulary is established** (feasibility §9.2 item 1) |
| **G-5** | No pagination cursor. `maxResults` is clamped to `MAX_SEARCH_RESULTS = 50` with no continuation | **CODE-CONFIRMED FACT**, `registry-adapter.ts:50,190` | Add an opaque, adapter-issued `continuation?: string` plus a campaign-level cap on total pages. 50 per response stays; the **campaign** gains a bounded total, so a 1 000-organization campaign is expressible without any single response growing |
| **G-6** | `normalizeSearchCriteria` rejects a criteria-set with neither identifier nor name, which is exactly the shape of a legitimate NAICS + geography query | **CODE-CONFIRMED FACT** | Redefine the precondition as "at least one bounded selective criterion", with an explicit predicate listing which criteria are selective. Wildcard-only and empty sets stay rejected. **This is the central amendment and the one most in need of review** |
| **G-7** | No field key for a source-declared person role label. CT's `designation` ("Whether designated an officer or director") has no `RegistryFieldKey`; `representationRights` is a different concept and CT has none | **CODE-CONFIRMED FACT**, `REGISTRY_FIELD_KEYS`; matrix §4.1 D | Add `registeredRoleLabel` to `REGISTRY_FIELD_KEYS`. The person record already carries `registeredRoleCode` and `registeredRoleText` fields, so only the **capability** vocabulary is missing |
| **G-8** | `RegistryAccessChannel` cannot cleanly classify SODA, which is a REST query interface onto a bulk open dataset. Mis-classifying it is not cosmetic: the accepted channel-consistency invariant refuses to combine observations from different channels | **CODE-CONFIRMED FACT**, `registry-field.ts:43-51` and `registry-record.ts` | Either add `OPEN_DATA_REST`, or rule that SODA is `REGISTRY_REST` and document it. A ruling is sufficient; a new value may not be needed. **CTO decision, not an engineering choice** |
| **G-9** | CT declares `state_or_territory_formation` — the formation *jurisdiction* — but not the counterpart register's identifier. `MAPPING_EVIDENCE_KINDS` offers `REGISTER_DECLARED_CROSS_REFERENCE`, which presumes a counterpart to point at | **CODE-CONFIRMED FACT**, `registry-identity-mapping.ts:55-61`; matrix §4.1 A | **No amendment proposed.** Foreign qualification stays an *attribute* of the CT record. Cross-state mapping to a specific other record remains UNKNOWN and review-only. See §8 |
| **G-10** | `RecordRetrievalMeta.sourceLocator` is **nullable**, there is no response-content digest member, and no retrieval host is validated against the capability's official host. So the digest binds *which locator was claimed*, not *what bytes returned* nor *from where* | **CODE-CONFIRMED FACT**, `registry-record.ts:498-505`, `registryRecordDigest` at `:663-683` | Require a non-null `sourceLocator` for registry-sourced records; add a `responseContentDigest` member; validate the locator's host against `capability.officialSourceUrl`. All three enter the digest preimage. See §6 |

**Also noted, needing no amendment:** `vatIdentifier` is `NOT_SUPPORTED` for every US state because
the United States has no VAT. The existing `NOT_SUPPORTED` status expresses this exactly.

---

## 5. Organization identity normalization

| Contract member | Connecticut source | Risk |
| --- | --- | --- |
| `jurisdiction` | constant `US-CT` | none |
| `registerCode` | constant `US_CT_STATE_REGISTER` | none |
| `entityType` | `business_type` | **Material.** `organizationRegistryKey` includes `entityType` (**CODE-CONFIRMED FACT**, `registry-identity.ts:216-221`), so if CT's `business_type` string form ever varies, the primary key changes and the same organization appears twice. The vocabulary is UNKNOWN. **A normalization policy and a pinned vocabulary are prerequisites, and until then this is the largest identity risk in the MVP** |
| `sourceIdentifier` | `accountnumber` — "Business ID number (Authoritative Legal Entity Identifier) Unique" — stored exactly as issued, never reformatted | Format UNKNOWN; normalization must be conservative |
| `normalizedIdentifier` | from `sourceIdentifier` under a declared `normalizationPolicyVersion` | must be pinned with test vectors before use |

**Not used as an identifier, by design:** `id` (documented as the *join* key for subsidiary
datasets, not the legal identifier), and any EIN-like string — Phase 2R §17.2 forbids EIN as a key,
and `SHARED_EIN_LIKE_STRING` is already a review-only collision signal
(**CODE-CONFIRMED FACT**, `registry-identity-mapping.ts:206-217`).

---

## 6. Trusted retrieval and evidence construction

This is the §9B boundary the directive requires the MVP to satisfy before any contact can become
qualified: **a canonical digest proves internal evidence integrity, not external source
authenticity.**

**Correction (revision 1).** Revision 0 described this boundary as though all of it were new. Most
of it already exists:

| Already implemented (**CODE-CONFIRMED FACT**) | Where |
| --- | --- |
| `RecordRetrievalMeta` with `channel`, `sourceLocator`, `observedAt`, `registerAsOf`, `capabilityVersion`, `adapterPolicyVersion` | `registry-record.ts:498` |
| All six members enter the record digest preimage | `registryRecordDigest`, `registry-record.ts:663-683` |
| `validateRetrieval` refuses an unknown access channel or a non-canonical instant | `registry-record.ts` |
| `WeakSet` origin brands prevent a caller forging a structurally valid record or mailbox evidence | `registry-record.ts`, `b2b-organization-jsonld.ts` |

**What is actually missing — three things, and only three:**

1. **`sourceLocator` is nullable.** A record can be built today with no locator at all. It must be
   non-null for a registry-sourced record.
2. **No response-content digest.** The preimage binds which locator was *claimed*, not what bytes
   came *back*. A digest of the response body must enter the preimage.
3. **No validated retrieval host.** Nothing ties a record to `data.ct.gov` rather than to any other
   origin. The locator's host must be validated against the capability's documented official host.

Required of any future implementation, therefore:

- A CT registry record may be constructed **only** by a parser that received bytes from a pinned,
  robots-compliant HTTPS retrieval of the capability's documented official host over a documented
  dataset path.
- The three missing members above join the existing six in the digest preimage.
- A record whose locator is absent, or whose host is not the documented official host, is **refused
  — not downgraded**.

The digest then proves "this evidence was built from those bytes"; the pinned retrieval proves the
origin. **Neither is sufficient alone. This is a requirement on future implementation, and closing
items 1–3 is part of the bounded amendment in §4, not a Phase 3a reopening.**

---

## 7. Paging, batching and duplicate handling

### 7.1 Paging

- 50 records per response (`MAX_SEARCH_RESULTS`, unchanged).
- Continuation via the opaque cursor proposed in G-5, with a campaign-level page cap.
- **Ordering is mandatory.** The platform warns that "as the page number rises, query performance
  will decrease drastically" and advises filters over deep paging. The adapter must order by the
  stable identifier and page by **identifier ranges**, not by offset, so a concurrent dataset
  refresh cannot silently skip or duplicate rows across pages.
- `/export` is never used.

### 7.2 Batching the principals join

CT principals live in a separate dataset keyed by `business_id`. The accepted contract already has
the right shape: `getRegisteredPersons(identifier, ctx)` is per-organization
(**CODE-CONFIRMED FACT**). One request per organization, paced at `Crawl-delay: 1`.

**Honest consequence:** that is one registry request per organization, so a 1 000-organization
campaign incurs ~1 000 principals requests and ~17 minutes of registry wall-clock at the pacing
ceiling (feasibility §7.3). A batched `business_id in (...)` query would be far more efficient and
is **not proposed**, because it would require loosening the per-organization scoping that keeps the
contract's no-enumeration guarantee legible. If the CTO wants the efficiency, it should be a
separate reviewed amendment with its own scoping argument.

### 7.3 Duplicate handling

- **Within Connecticut:** deduplication uses the canonical **`organizationRegistryKey`**
  (`registry-identity.ts:216` — jurisdiction + registerCode + **entityType** + normalizedIdentifier)
  compared through `isSameOrganization` (`registry-record.ts:878`). Identical keys →
  `SAME_ORGANIZATION`, "the one automatic merge" (**CODE-CONFIRMED FACT**, `COLLISION_OUTCOMES`).
  No other key, and no name/address heuristic, may deduplicate organizations.
  **Because the key includes `entityType` and CT's `business_type` vocabulary is UNKNOWN, an
  unstable entity-type string would split one organization into two keys — so the normalization
  risk in §5 is a dedup correctness risk, not merely an identity-tidiness one.**
- **Across states:** never merged on name, address, registered agent, website or EIN-like string.
  `SHARED_REGISTERED_AGENT`, `SHARED_POSTAL_ADDRESS`, `SIMILAR_COMPARABLE_NAME` and
  `SHARED_EIN_LIKE_STRING` are review-only signals and can only raise a review
  (**CODE-CONFIRMED FACT**: `CollisionSignals` has "no confidence, score, rank or model-assertion
  member").
- **Shared registered agents are expected to be common in Connecticut** — commercial agent services
  represent thousands of entities — so `SHARED_REGISTERED_AGENT` will fire often. It must never do
  anything but raise a review, and the MVP must not treat its frequency as a reason to weaken it.

---

## 8. Foreign qualification

**OFFICIAL SOURCE FACT.** Connecticut documents the distinction on the field itself:
`date_registration` is "For domestic businesses … the date the business was formed. For foreign
businesses … the date they registered in Connecticut", and `dissolution_date` "is also the
withdrawal date if a foreign registered entity".

Design:

- `state_or_territory_formation` ≠ `CT` → the CT record is a **foreign qualification**, modelled
  with the accepted `FOREIGN_QUALIFICATION` relationship
  (**CODE-CONFIRMED FACT**, `STATE_REGISTRATION_RELATIONSHIPS`).
- The CT registry identity is preserved independently. It is never merged into the formation
  state's record.
- `date_registration` is interpreted under the documented domestic/foreign rule and the
  interpretation is recorded, not inferred at read time.
- **Per G-9, no cross-state mapping is built.** CT names the formation *jurisdiction*, not the
  counterpart identifier, so there is nothing admissible to map to. The relationship is an
  attribute of the CT record; linking it to an actual Colorado or Delaware record stays
  review-only and UNKNOWN.

---

## 9. Freshness, rate-limit and cost-control policy

### 9.1 Freshness

| Item | Value |
| --- | --- |
| `RegistryFreshnessPolicy.mode` | `DAILY_BATCH` — "Update Frequency: Daily" (OFFICIAL SOURCE FACT) |
| `maxAcceptableAgeSeconds` | proposed 172 800 (48 h), i.e. two documented refresh cycles |
| Observed staleness signal | the dataset's own `rowsUpdatedAt` from `/api/views/<id>.json`, read as a capability self-check before a campaign |
| Per-record change detection | **NOT SUPPORTED.** `create_dt` is "Date this data set was last refreshed" — dataset-level, not per-record. No `:updated_at` column in the schema |
| Consequence | Incremental campaigns cannot be driven by a change feed. A re-run re-reads. **A per-record change feed is UNKNOWN and must not be assumed** |
| Stale handling | Reuse the accepted `STALE` field status and the append-only history semantics. **A failed refresh must never erase prior evidence** |

### 9.2 Rate limits

| Item | Value |
| --- | --- |
| Operator-published numeric limit | **UNKNOWN.** None published by the portal or the platform |
| Self-imposed ceiling | ≤1 request/second per host, from `Crawl-delay: 1`. **A self-imposed bound, explicitly not an operator-granted allowance** |
| Concurrency | 1 in-flight request per registry host |
| `429` handling | `RegistryOutcome` `RATE_LIMITED` with `retryAfterSeconds` from the response, honoured (**CODE-CONFIRMED FACT**, `registry-adapter.ts:41`) |
| Capability record | `maxRequestsPerWindow`, `windowSeconds`, `maxConcurrentRequests`, `maxResponsesPerDay` stay **`null`**, because documentation establishes none. They must not be filled with the self-imposed figure, which would misrepresent a self-restraint as an operator term |

### 9.3 Cost control

| Item | Value |
| --- | --- |
| Registry monetary cost | **`monetaryCostCentsPerCall` = `null` / UNKNOWN.** Correction P1-02: revision 0 recorded `0`. No official source publishes a price for `data.ct.gov`, **and none states that access is free**. Absence of a documented fee is not a documented zero, and the capability must not assert one |
| Consequence | **An UNKNOWN price must be established before any live call.** It is question 3 in the operator clarification list (feasibility §12.13) and a stop condition for the pilot (feasibility §13.4) |
| Budget ledger | **Not usable for registry calls while the price is UNKNOWN.** `server/research-budget.js` admits only "a separately validated provider-specific price contract"; a source with no established price has none, and inventing a zero tariff to satisfy the ledger would corrupt it |
| What does bound registry calls | a per-campaign registry-request cap plus the §9.2 pacing ceiling. **The per-register governance mechanism this needs does not exist yet** (Phase 2R §11.3; feasibility §6 conclusion 3) |
| Provider spend | unchanged: existing reserve/settle, immutable approval envelope, price version, idempotency, task leases |
| "Free" is not "no exposure" | Phase 2R §11.4 applies. Continuity risk is explicit: Connecticut reserves "the right to discontinue availability of content … at any time and for any reason" |

---

## 10. Failure and retry semantics

Mapped onto the accepted `RegistryOutcome` union (**CODE-CONFIRMED FACT**, `registry-adapter.ts:37-43`).

| Condition | Outcome | Retry |
| --- | --- | --- |
| Organization found | `FOUND` | — |
| Identifier absent from the dataset | `NOT_FOUND` with a reason code | no |
| HTTP 403 / 401 | `ACCESS_DENIED` | **no.** An access denial is honoured, never retried around, never re-attempted with different headers |
| HTTP 429 | `RATE_LIMITED` with `retryAfterSeconds` | after the stated delay, bounded attempts |
| HTTP 5xx, timeout, TLS failure | `SOURCE_UNAVAILABLE` | bounded backoff |
| Dataset schema changed (an expected column missing) | `SOURCE_UNAVAILABLE` with a distinct code | **no.** Fail closed. Never parse a changed schema on a best-effort basis |
| Capability declares the criterion unsupported | `NOT_SUPPORTED` | no |
| Response exceeds byte or time caps | `SOURCE_UNAVAILABLE` | no. Never promote a partial response to evidence (the rule `research-public-pages.js` already states) |
| Robots policy unreadable | refuse the call | no |

Every registry call is a leased task: claim, lease, atomic settle, stale-lease recovery, no replay
of ambiguous work — reusing the pattern in `server/research-person-source-executor.js`, with the
simplification that registry calls carry no billing ambiguity because they are unpriced.

---

## 11. Capability limitations to record honestly

A Connecticut `RegistryCapability` would declare, and must not overstate:

| Field | Status |
| --- | --- |
| `organizationName`, `legalForm`, `entityStatus`, `registeredAddress`, `incorporationDate`, `activityClassification`, `registeredPersons` | `SUPPORTED` |
| `alternativeNames` | `CONDITIONAL` — separate dataset |
| `organizationEmail` | `SUPPORTED` as a field, **restricted** as evidence: an organization inbox, classified `GENERIC_ORGANIZATION`, never promoted |
| `declaredWebsite`, `organizationPhone`, `representationRights`, `representativeEffectiveDates`, `representativePersonEmail`, `representativeNationalIdentityCode`, `representativeDateOfBirth`, `crossCompanyPersonIdentifier` | `NOT_SUPPORTED` |
| `vatIdentifier` | `NOT_SUPPORTED` — no VAT in the USA |
| `legalRepresentativeCharacterizationSupported` | **`UNKNOWN`.** CT publishes "officer or director"; whether that constitutes a legal-representative characterization under Connecticut law is not established and must not be assumed |
| `search.byCriteria` | `CONDITIONAL` — source supports it, the contract cannot yet express it (G-1…G-6) |
| `search.byRepresentativeName` | `CONDITIONAL` — source supports it, the contract requires organization scope |
| `licence.marketingReusePermitted` | **`UNKNOWN` — blocking gate 1 of 3** |
| `licence.attributionRequired`, `bulkUseRestricted` | `UNKNOWN` |
| `access.automatedAccessPermitted` | **`UNKNOWN` — blocking gate 2 of 3.** A permissive `robots.txt` is an access policy, not a permission, and must not be recorded as one |
| `access.monetaryCostCentsPerCall` | **`null` / `UNKNOWN` — blocking gate 3 of 3.** Not `0` |
| `access.*` other numeric limits | `null` — no operator quota is published |
| `coverage` | `DOCUMENTATION_VERIFIED`. **Not `IMPLEMENTABLE`**, because reuse permission, automated-access permission and access price are all UNKNOWN |
| `lastTermsReviewAt` | 2026-12-05 |

---

## 12. Synthetic fixture strategy

Offline, deterministic, synthetic only. **No real Connecticut record, name, address or email may
enter a fixture.** Fixture hosts use `.invalid`, matching the existing convention
(**CODE-CONFIRMED FACT**, `test/helpers/b2b-registry-fixtures.js`).

### 12.1 Organization fixtures

1. Domestic CT formation, active, with NAICS.
2. Foreign qualification (`state_or_territory_formation` = `DE`) — asserts `FOREIGN_QUALIFICATION`
   and asserts that **no** cross-state mapping is built (G-9).
3. Dissolved entity with `dissolution_date` — asserts status handling.
4. Foreign entity withdrawn, where `dissolution_date` carries the documented second meaning.
5. Missing `naics_code` — asserts the organization is still valid but not industry-qualified.
6. Missing/empty `accountnumber` — asserts refusal, not a synthesized key.
7. `business_type` in an unexpected form — asserts the identity-key stability risk in §5 is caught
   rather than silently producing a second key.
8. Oversized and malformed payloads — asserts byte caps and fail-closed parsing.
9. A response missing an expected column — asserts `SOURCE_UNAVAILABLE`, never best-effort parsing.

### 12.2 Principals fixtures

10. Officer designation, individual `type`.
11. Director designation.
12. `type` = business — asserts a principal that is an organization is **not** treated as a person.
13. Principal whose `business_id` does not match the parent organization — asserts the accepted
    organization-binding rejection (revision-3 finding R3-P1-04).
14. Principal from a different jurisdiction or register — asserts the accepted
    `PERSON_FROM_ANOTHER_REGISTER` refusal.
15. Principal observed through a different access channel — asserts
    `PERSON_FROM_ANOTHER_ACCESS_CHANNEL`.
16. Two principals with the same name in one organization — asserts namesakes do not merge.
17. Same name in two different organizations — asserts no cross-organization identity merge.
18. Principal with no `designation` — asserts `NO_SOURCE_ROLE_CODE`.

### 12.3 Mailbox and role fixtures

19. CT `business_email_address` present — asserts `GENERIC_ORGANIZATION` and refusal to promote.
20. CT Agents `email` present — asserts an agent mailbox never becomes decision-maker evidence.
21. Registry principal + a leadership-page person with the same name on a corroborated host —
    **asserts `REVIEW_REQUIRED`, not `QUALIFIED`** (feasibility §5.4). This is the fixture that
    pins the deliberate throughput cost in place.
22. Registry principal with **no** website evidence — asserts
    `LEGAL_ROLE_WITHOUT_COMMERCIAL_AFFILIATION`.
23. Commercial role + `CANDIDATE_NAMED` mailbox, same person, same document — asserts
    `COMMERCIAL_AFFILIATION_AND_NAMED_MAILBOX`.

### 12.4 Access, discovery and regression fixtures

24. `429` with `Retry-After` → `RATE_LIMITED`; `403` → `ACCESS_DENIED` with **no** retry.
25. Criteria-free search → still refused after the G-6 amendment.
26. Wildcard-only criteria → still refused.
27. NAICS + geography criteria → accepted once G-1/G-2/G-6 land, and refused before.
28. Open-ended date range → refused (G-3 requires both bounds).
29. Paging across an identifier range with a simulated mid-campaign refresh → asserts no skipped or
    duplicated organization.
30. Capability self-check where `rowsUpdatedAt` exceeds `maxAcceptableAgeSeconds` → asserts `STALE`
    handling and that prior evidence is **not** erased.
31. A record offered without retrieval provenance → refused (§6).
32. A record whose retrieval host is not `data.ct.gov` → refused (§6).

**All existing regression tests must keep passing unchanged:** the fifty-state catalogue tests, B2C
tests, mailbox classification tests and offline isolation tests. `assertNoLiveTransport` must keep
passing, and the 50 catalogue rows stay `NOT_ASSESSED` until a separately approved step changes
them.

---

## 13. Integration requirements against the accepted Phase 3a contracts

| Requirement | Satisfied by | Status |
| --- | --- | --- |
| Reuse `RegistryAdapter` | `searchOrganizations`, `getOrganization`, `getRegisteredPersons`, optional `searchRepresentatives` all fit Connecticut as designed | **yes, no change** |
| Reuse the registry identity model | `NormalizedRegistryIdentifier` + `organizationRegistryKey` | **yes**, subject to the `entityType` normalization risk in §5 |
| Reuse the capability catalogue | one CT row, fail-closed defaults preserved | **yes**, change deferred per directive §10 |
| Reuse the observation envelope and append-only history | `ObservedField` / `ObservedCollection`, `STALE` status | **yes, no change** |
| Reuse role separation | two independent dimensions; registry roles never become commercial roles | **yes, no change** |
| Reuse the mailbox gate | `gateNamedMailbox` + `buildNamedMailboxEvidence`, `CANDIDATE_NAMED` only | **yes, no change** |
| Reuse identity mapping and collision outcomes | `FOREIGN_QUALIFICATION`, review-only signals | **yes, no change** |
| Reuse budget, quota, price policy, workspace access, security | per feasibility §6 | **yes**, with the two decisions flagged there |
| No parallel registry identity model | none introduced | **confirmed** |
| No duplicate provider infrastructure | website and leadership-page retrieval reuse the existing B2C modules | **confirmed** |
| No alternative contact persistence | none introduced; no persistence at all is proposed | **confirmed** |
| Contract amendments | ten gaps in §4, proposed in documentation only | **not implemented** |

---

## 14. What this proposal explicitly does not do

- It does not implement an adapter, a parser, a transport or a test.
- It does not change `server/b2b/`, `test/`, `prisma/`, `web/` or any B2C module.
- It does not change the runtime capability catalogue; all 50 rows stay `NOT_ASSESSED`.
- It does not apply the §4 amendment.
- It does not create an account, obtain an application token, accept any terms, or make any live
  registry call.
- It does not claim any yield, conversion or cost figure as measured.
- It does not propose live email verification, campaign execution or sending.
- It does not propose collecting individuals from third-party directories.
- It does not reopen Phase 3a.

**Merge, deployment, paid execution, live access and staging remain HOLD pending renewed CTO
acceptance and explicit Founder authorization.**
