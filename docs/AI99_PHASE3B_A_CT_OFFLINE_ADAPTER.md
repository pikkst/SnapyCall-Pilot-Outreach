# AI99 Phase 3b-A — First Connecticut Registry Adapter, Offline Implementation

**Status:** offline implementation complete and under review; **revision 2** applies the CTO
follow-up review's bounded correction (P1-04, §12) on top of revision 1's query-integrity
correction (§11). **Live access, real personal data, paid execution, persistence, staging,
deployment and merge remain on HOLD.**

**Revision 2 scope** (follow-up review on HEAD `5ec646f92bca59a62ed99689efde76d6502b5af5`, which
accepted P1-01 … P1-03, the exact-HEAD CI and the restricted-runtime evidence, and left P1-04
open): a clause value must be the **canonical form** of its criterion, not merely a form that
normalizes to it (§12). No change to the discovery, parser, pagination, identity or capability
architecture.

**Revision 1 scope** (directive on HEAD `5cd13f7b5a0622a4a8f13c1181e9da5cdfbfe6ec`): complete the
canonical query-plan validation at the consuming boundary (§11), preserve the enumeration refusal
there, add the adversarial regression suite, and reconcile the projection documentation (§5). The
accepted architecture is unchanged: no redesign of the registry-first adapter, the criteria
contract, the identity model, the date semantics, the synthetic vocabulary boundary, the
source-side projection, the observation and record digests, the offline isolation, or the
fifty-state `NOT_ASSESSED` catalogue.

**Baseline:** `main` at `53d7f353cefd6b31f19737815f5ec3aaa189bca9` (PR #220, documentation-only,
merged with applicable main-push CI verified).

**Scope:** the smallest justified subset of the documented Connecticut contract gaps needed for
bounded **organization-only** discovery, demonstrated end to end against synthetic fixtures:

> bounded discovery criteria → query construction → synthetic registry response → normalized
> organization identity → verified organization record → deduplication → deterministic continuation

**No actual registry record was retrieved.** No Connecticut dataset was queried in this phase. No
credential was created. Every fixture value is synthetic and contains no real person's information.

Sources of truth this slice implements against, rather than restates:
[Phase 3R feasibility](AI99_PHASE3R_US_REGISTRY_FEASIBILITY.md) (§12.10 minimisation, PD-GATE-01 …
PD-GATE-04), [state registry matrix](AI99_US_STATE_REGISTRY_MATRIX.md) §4.1 (the documented
Connecticut schema), [adapter MVP proposal](AI99_US_REGISTRY_ADAPTER_MVP_PROPOSAL.md) §4 (gaps
G-1 … G-10).

---

## 1. Changed files

| File | Change |
| --- | --- |
| `server/b2b/registry-adapter.ts` | **Amended**: `RegistrySearchCriteria` gains four optional narrowing criteria and a continuation; `normalizeSearchCriteria` gains the selectivity precondition; `searchCriteriaDigest` added |
| `server/b2b/registry-ct-dataset.ts` | **New**: dataset identity, the projection allowlist, the named exclusions, the fail-closed column check, the fixture-only vocabulary, PD-GATE-01 … PD-GATE-04 in code. **Revision 1**: the three-category column disposition and `ctProjectionPolicyStatement()`; the known-vocabulary index (`findCtVocabulary`) a consuming boundary re-checks a clause against |
| `server/b2b/registry-ct-query.ts` | **New**: criteria → frozen query plan → canonical encoding; plan digest. **Revision 1**: `assertProjectedPlan` completed into the full canonical-plan validator; the closed clause table `CT_WHERE_TERM_SPECS`; the bounded failure vocabulary `CT_PLAN_FAILURES`. **Revision 2**: `assertCanonicalClauseValues` / `canonicalCriterionValues` and the `FILTER_VALUE_NOT_CANONICAL` code, so a clause value must be the canonical form the criteria contract emits (§12) |
| `server/b2b/registry-ct-parse.ts` | **New**: synthetic page → canonical records plus Connecticut attributes; page evidence digest |
| `server/b2b/registry-ct-discovery.ts` | **New**: keyset continuation, deduplication, terminal conditions, and the non-dispatchable adapter object |
| `server/b2b/registry-ct-fixture-capability.ts` | **New**: the synthetic, explicitly non-dispatchable capability descriptor. **Revision 1**: `CT_CAPABILITY_SCOPE` and `ctFieldsWithheldByProjectionPolicy()`, so a `NOT_SUPPORTED` that is our policy is distinguishable from one that is the source's limit |
| `test/helpers/b2b-ct-fixtures.js` | **New**: synthetic rows, pages, retrieval metadata and criteria |
| `test/b2b-ct-discovery-criteria.test.js` | **New** — 10 tests |
| `test/b2b-ct-query-projection.test.js` | **New** — 11 tests (**revision 1**: 2 added for the reconciled projection policy and the withheld-field distinction; 2 existing assertions strengthened — see §11.4) |
| `test/b2b-ct-query-plan-integrity.test.js` | **New in revision 1** — 12 tests after revision 2. Every one bypasses the planner and submits a hand-built plan, with a correctly recomputed digest, to the consuming boundary. **Revision 2**: the canonical-clause-value case, whose `bent()` helper asserts both digests are consistent with the forged plan first |
| `test/b2b-ct-record-parse.test.js` | **New** — 13 tests |
| `test/b2b-ct-pagination.test.js` | **New** — 9 tests |
| `test/b2b-ct-offline-isolation.test.js` | **New** — 6 tests |
| `test/b2b-offline-isolation.test.js` | **Updated**: the closed module list and count now name the five new modules |
| `test/b2b-registry-adapter.test.js` | **Updated**: one assertion's expected message, for the G-6 amendment (behaviour unchanged — see §3) |

**Not touched:** `prisma/`, any migration, `server/index.js`, any provider adapter, any budget or
quota module, any Candidate or B2C path, `render.yaml`, `.github/`, `web/`,
`server/b2b/registry-us-state-catalogue.ts`, `server/b2b/registry-capability-catalogue.ts`.

---

## 2. Nine-gap disposition

The directive's nine priorities map onto the MVP proposal's documented gaps as follows. **Four of
the ten documented gaps are deliberately not implemented, and each refusal has a reason.**

| # | Gap | Disposition | Where / why |
| --- | --- | --- | --- |
| 1 | **G-1** industry filter | **IMPLEMENTED** | `activityCodes`, bounded at 12, mapped to `naics_code in (…)`. `naics_sub_code` is projected but not filtered — recorded as a limitation, not a silent gap |
| 2 | **G-2** geography filter | **IMPLEMENTED** | `geography.{region,locality,postalCode}`, reusing `PostalAddress` member names. `region` is **narrowing, not selective** (§3) |
| 3 | **G-4** entity-status filter | **IMPLEMENTED (contract) / BLOCKED (production values)** | The criterion and its clause exist and are tested. The `status` value domain is UNKNOWN, so the planner refuses any value a supplied vocabulary does not establish, and only a `FIXTURE_ONLY` vocabulary exists. `supports()` answers **false** for the real register |
| 4 | **G-3** registration-date filter | **IMPLEMENTED, with the semantics separated** | `incorporatedBetween`, both bounds required, span bounded at 3660 days. The domestic/foreign correction is in §4 and is the substantive finding of this slice |
| 5 | **G-5** bounded pagination | **IMPLEMENTED** | Keyset by `accountnumber`, opaque adapter-issued cursor bound to criteria and projection policy, 50 rows per response, 20-organization run ceiling, 32-page hard ceiling |
| 6 | **G-6** selective-criteria validation | **IMPLEMENTED** | `isSelectiveCriteriaSet` replaces "an identifier or a name". §3 states what did and did not change |
| 7 | Deterministic CT identity | **IMPLEMENTED, residual risk unchanged** | `normalizeUsStateIdentity` is reused unchanged; the state identifier normalization is the existing conservative one. The `entityType`-in-the-key risk (MVP §5) is **not closed** — see §6 |
| 8 | Source-side projection policy | **IMPLEMENTED (offline) / UNVERIFIED (source)** | §5. The policy is structural; whether the source honours it is **PD-GATE-02** |
| 9 | Synthetic parsing and record construction | **IMPLEMENTED** | Reuses the accepted field, observation, identity and record contracts and adds no field of its own |
| — | **G-7** `registeredRoleLabel` field key | **DEFERRED** | A person-role amendment. Requirement R-4 excludes the Principals dataset from an organization-only pilot, so it is not needed now, as the directive anticipated |
| — | **G-8** SODA channel classification | **BLOCKED — CTO decision** | The MVP records this as a ruling, not an engineering choice. The fixture capability therefore declares `channel: "UNKNOWN"`, the fail-closed value. Useful consequence: the accepted channel-consistency invariant means a record built in this slice can never be combined with observations from a real, classified channel |
| — | **G-9** cross-state register mapping | **NOT IMPLEMENTED, as proposed** | Foreign qualification stays an attribute of the Connecticut record; no counterpart identifier is claimed |
| — | **G-10** retrieval trust (3 parts) | **IMPLEMENTED AT THE CT LAYER / DEFERRED IN THE SHARED CONTRACT** | All three — non-null locator, response-content digest, validated host — are enforced in `registry-ct-parse.ts`. They are **not** added to `RecordRetrievalMeta`, because that would change `registryRecordDigest`'s preimage for every register and invalidate every record digest already issued, including the Estonian pinned vectors. The shared-contract half is a reviewed amendment, not a side effect of this slice |

---

## 3. What the criteria amendment did and did not change

**It did not relax the Phase 3a refusal.** Phase 3a threw
`"A search must name an identifier or an organization name"`, commented "A criteria-free search
would be an enumeration request". That reasoning is now `isSelectiveCriteriaSet`.

| | Criteria |
| --- | --- |
| **SELECTIVE** — can carry a search alone | `registryIdentifier`, `organizationName`, `activityCodes`, `geography.locality`, `geography.postalCode` |
| **NARROWING** — only reduce a slice something else selected | `entityTypes`, `entityStatuses`, `incorporatedBetween`, `geography.region` |

A criteria set must carry at least one selective criterion. So industry-plus-locality qualifies, and
"every active LLC in Connecticut formed since 2020" — four filters and no selection — is still
refused, which is the same enumeration request Phase 3a refused.

`geography.region` is narrowing rather than selective on purpose: a state-wide region filter against
a single-state register selects nothing at all.

**One existing test assertion was updated**, in `test/b2b-registry-adapter.test.js`: the two cases
it asserts are still refused and still refused for the same reason, and only the message changed.
No test was weakened, and no test was changed to accommodate runtime behaviour.

---

## 4. The domestic-versus-foreign correction

**OFFICIAL SOURCE FACT** (matrix §4.1 A, from the operator's own column descriptions):
`date_registration` is "For domestic businesses … the date the business was formed. For foreign
businesses … the date they registered in Connecticut."

Writing that column into `incorporationDate` unconditionally would assert a **formation date for
every foreign-qualified entity in the register**. Deciding which meaning applies needs the
`state_or_territory_formation` value domain — which is **UNKNOWN** (matrix §4.1 A).

Implemented consequence:

| Resolution | When | `incorporationDate` |
| --- | --- | --- |
| `DOMESTIC_FORMATION_DATE` | the formation-jurisdiction value is one a supplied vocabulary establishes as Connecticut | `VERIFIED_VALUE` |
| `FOREIGN_CT_REGISTRATION_DATE` | the value is established and is not Connecticut | `UNAVAILABLE` — we do not have the formation date, which is not the same as the register having none |
| `UNRESOLVED` | the vocabulary establishes nothing, **which is the real Connecticut position today** | `UNAVAILABLE` |

So with no verified vocabulary **no record in a real run would ever carry a formation date**. That is
the fail-closed answer, and it is why the capability declares `incorporationDate` `CONDITIONAL`
rather than `SUPPORTED`. The date itself is not discarded: it is reported as
`attributes.registrationDate` alongside what it actually means.

---

## 5. Projection evidence

| Property | Evidence |
| --- | --- |
| Exact allowlist on every plan | `CT_PROJECTED_COLUMNS`, frozen and sorted; `assertProjectedPlan` requires it **index by index**, so a reordered projection and one with a duplicated allowed column are refused as well as a widened or truncated one, and so is a plan built under a different policy version or digest |
| No wildcard query constructible | No code path emits `*`; the encoder always emits `$select` from the allowlist |
| No clause on an unprojected column | `term()` throws: a filter on a column we refused to retrieve would still have the source read it for us |
| Excluded columns unreachable | Tested per column across all five exclusion groups, against the `$select` value and the whole request line |
| Only the Business Master is plannable | `mayPlanQueryAgainstDataset`; the Principals and Agents dataset ids are named so the refusal is testable by identifier rather than by absence |
| Bulk and non-JSON paths refused | `/export`, OData, browse/catalog/facet, and `.csv`/`.tsv`/`.xlsx`/`.xml`/`.geojson`/`.rdf` |
| No raw caller SoQL | Every clause is built from a structured term list; no parameter accepts a fragment |
| Safe values | Values are emitted as SoQL literals with single quotes doubled, then percent-encoded. Filter-value hygiene (wildcards, query syntax, markup, control characters) is **defence in depth**, not the control |
| Fail-closed on an unnamed column | `unexpectedColumns` → the **whole page** is refused and the run stops (R-8). Column **names** only are reported; no response value appears in the failure |
| Deterministic | Fixed parameter order and a plan digest: the same criteria produce a byte-identical request line |

**Exclusions applied source-side, by group:** protected characteristics (the five diversity
self-certifications), natural-person attributes (`citizenship`, `formation_place`), all street-level
and records/mailing addresses, `business_email_address`, and columns unnecessary for the purpose.

### The canonical projection policy — 13-versus-15 reconciled

The §12.10.4 prose summarises its allowlist as "**Thirteen** of 63 columns", but the table
**enumerates fifteen column names**. The enumeration is the policy and the count is a miscount. The
enumerated column set is unchanged; only the arithmetic in the prose was wrong.

The second half of the same confusion was treating everything outside the projection as one
category. It is three, and `ctColumnDisposition()` returns which:

| Disposition | Count | What it means | Carries a reason? |
| --- | --- | --- | --- |
| `DOCUMENTED_AND_PROJECTED` | **15** | The source documents the column (matrix §4.1, from the operator's own metadata read 2026-12-05) and this access path asks for it | n/a |
| `DOCUMENTED_AND_EXCLUDED_BY_POLICY` | **25** | The source documents it, we read the documentation, and our own §12.10 minimisation policy declines to collect it | **Yes** — one of five allowlisted reason codes, per column |
| `NOT_ENUMERATED_AVAILABILITY_UNKNOWN` | **23** | Inside the operator's own 63-column count, but never enumerated by the matrix: what it carries is **UNKNOWN to us** | No — we have no fact about it to reason from |

So **48 of 63 columns are not requested**, of which 25 are a minimisation decision and 23 are simply
unassessed. Both groups are excluded by the allowlist equally firmly — an unnamed column is not
projected — but reporting the third group as a minimisation decision would overstate what was
assessed, and reporting it as "excluded for cause" would be false.

The exact accepted projection, in canonical order, is the **policy**, bound to
`CT_PROJECTION_POLICY_VERSION` = `us-ct-organization-only-projection-v1` and to
`ctProjectionPolicyDigest()`, which every query plan carries and
`assertProjectedPlan` re-derives:

`accountnumber`, `billingcity`, `billingpostalcode`, `billingstate`, `business_type`,
`country_formation`, `date_registration`, `dissolution_date`, `id`, `naics_code`,
`naics_sub_code`, `name`, `state_or_territory_formation`, `status`, `sub_status`

`ctProjectionPolicyStatement()` returns all of the above as data — the projection, the exclusion
groups with their reasons, the three counts, the arithmetic, and `notAStatementAbout` — so the
documentation and the tests read the same source rather than agreeing by hand.

### What the projected-view modelling does NOT say

The capability descriptor is declared for the Business Master **as projected**, because the accepted
`FieldStatus` vocabulary has no value for "the channel carries this field and our own policy
declines to collect it". Revision 1 keeps that modelling and makes it unmistakable rather than
introducing a global `FieldStatus` value for one dataset's projection:

- `CT_CAPABILITY_SCOPE` is `ONE_DATASET_PROJECTED_VIEW`, asserted by test.
- the register display name says "projected view", and `coverageLimitations` names the policy
  version and the fields the raw dataset does carry.
- `ctFieldsWithheldByProjectionPolicy()` names the **two** fields whose `NOT_SUPPORTED` is ours —
  `organizationEmail` (`business_email_address`, `MAILBOX`) and `alternativeNames`
  (`business_name_in_state_country`, `NOT_NECESSARY_FOR_PURPOSE`) — so a reviewer can tell them from
  a `NOT_SUPPORTED` that is a fact about the source (`vatIdentifier`: the United States has no VAT)
  or about R-4 (the representative fields: the Principals and Agents datasets are not queried).

A field this projection does not carry is **not** a field the source lacks, and nothing in the
descriptor may be read as a statement about what the Business Master as a whole can answer.

---

## 6. Residual risks this slice does not close

1. **PD-GATE-01 — organization-only is NOT ESTABLISHED.** `business_type`'s value domain is
   UNKNOWN, so requirement R-1 cannot be written and it is not established that any query returns
   only legal persons. `organizationOnlyAssurance()` returns the single value `NOT_ESTABLISHED`
   with the open gate codes, so **no code path can claim otherwise**.
2. **PD-GATE-02 — source-side projection is unverified.** The current Socrata documentation is
   SODA3-only and states that queries "must be either authenticated by a user or marked with a valid
   application token"; the SODA 2.1 `$select` query-string form this slice encodes is no longer
   documented on the pages read. The assumption is named (`queryDialect`) so it is falsifiable, and
   it may require a credential this project is not authorized to create.
3. **PD-GATE-03 — residual, permanently.** `name` may denote a natural person for any entity type
   whose legal character is misclassified, and the error is undetectable from the record alone.
4. **PD-GATE-04 — unresolved.** Whether surfacing a discovered contact to a workspace user is a
   disclosure to another recipient under Art. 14(3)(c) is a question for counsel.
5. **`entityType` is part of the registry key.** `organizationRegistryKey` includes it, so an
   unstable `business_type` string would split one organization into two keys. The vocabulary is
   UNKNOWN, so **this is a deduplication-correctness risk, not merely an identity-tidiness one**,
   and it is unchanged by this slice.
6. **Snapshot consistency is NOT_ESTABLISHED.** The dataset is documented as refreshed daily with no
   per-record change timestamp. Keyset paging **bounds** the resulting skew without eliminating it;
   `duplicatesDropped` is reported rather than hidden.
7. **The shared record digest does not cover `identity.sourceIdentifier`.** `registryRecordDigest`
   binds the derived `organizationRegistryKey` and the normalization policy version but not the
   as-issued identifier, so editing it alone leaves a record's own digest verifying. This is a
   **pre-existing property of the accepted Phase 3a contract**, pinned by a test so it is not
   rediscovered, and covered within this slice by the page evidence digest. Changing the shared
   preimage would invalidate every record digest already issued, so it is reported, not altered.
8. **`FieldStatus` has no minimisation state.** There is no value for "the channel carries this
   field and our own policy declines to collect it". Rather than invent one, the capability is
   declared for the **projected view** — under which the excluded columns genuinely are not carried
   — and the underlying dataset's possession of them is stated in `coverageLimitations`.
   **Revision 1: the CTO accepted this modelling on the condition that it cannot be mistaken for a
   statement about the entire source's capabilities, and explicitly declined a new global
   `FieldStatus` for it.** `CT_CAPABILITY_SCOPE`, the register display name and
   `ctFieldsWithheldByProjectionPolicy()` carry that condition (§5). The residual gap is unchanged:
   the accepted vocabulary still cannot express a withheld field, so the distinction lives in a
   Connecticut-local report rather than in the type.

---

## 7. Legal and compliance handoff

Every Phase 3R gate is carried forward unchanged. Nothing below is waived by a passing synthetic
test, and a green suite is evidence about this code, not about permission.

### Connecticut data-broker registration — the time-sensitive item

**Connecticut Public Act 26-64, Section 7(b)** contains the data-broker registration exemptions and
exceptions. Counsel must assess them against SnapyCall's **actual** processing and commercial
delivery model — registry discovery **plus** web enrichment **plus** delivery of discovered contacts
to paying workspace customers — and specifically whether that model is "selling or licensing
brokered personal data to another person".

- **The bar on selling or licensing without registration begins 2027-01-01.**
- A registration-and-fee obligation **cannot be satisfied retroactively**, so this assessment cannot
  silently slip.
- **Neither mandatory registration nor exemption may be inferred without qualified legal
  assessment.** §7(b) is where that assessment starts; it is not a conclusion.
- The statutory text could not be retrieved: `cga.ct.gov` is unreachable from the development
  network (feasibility §12.9.1) and the one mirror tried refuses automated fetches. Obtaining §7(b)
  needs another route.

### Carried forward

| Gate | Status |
| --- | --- |
| GDPR Art. 6 lawful basis | Unresolved. A legitimate-interests assessment is not written |
| GDPR Art. 14 transparency | Three independent deadlines, whichever falls first (feasibility §12.7.1). A future outreach email cannot be the sole delivery mechanism, and contacts that never receive outreach are the uncovered majority |
| GDPR Art. 21 objection and suppression | No enforcement control exists (EC-2, EC-4, EC-7 have no counterpart today) |
| Estonia Electronic Communications Act §103¹ | Applicability to cross-border B2B direct marketing unresolved; natural-person versus legal-person treatment differs |
| Controller/processor responsibility | Unresolved, and it conditions PD-GATE-04 |
| PD-GATE-01 … PD-GATE-04 | All open (§6) |
| Source licence, automated access, pricing | "Public Domain" is a bare label with no linked instrument. Automated-access permission, commercial reuse, redistribution, bulk use and **marketing reuse** are all UNKNOWN. **No official source states that access is free**, so no price is recorded as zero |
| Operator inquiry | **Unsent.** It remains a draft and may be sent only after explicit Founder authorization |

### Financial boundary

The six quantities stay distinct, and the proposed **$1.50 provider reservation ceiling does not
establish a complete cost**: actual provider expenditure, upstream billing exposure
(`externalSpendHardCapped: false`), registry access cost (UNKNOWN), email verification cost and the
total approved budget are separate. **No total approved campaign budget exists** while upstream
exposure is uncapped and registry cost is unknown. This slice spends nothing and reserves nothing.

### Acceptance and sending remain separate

`SOURCE_HINT` ≠ `QUALIFIED_EVIDENCE` ≠ `CONTACT_ACCEPTED` ≠ `SEND_ELIGIBLE`. This slice produces
**organization records only**. It produces no contact, no mailbox and no person: requirement R-5
keeps `business_email_address` off the allowlist entirely, and requirement R-4 means
`getRegisteredPersons` refuses with a distinct code rather than awaiting a transport.

---

## 8. Offline isolation evidence

| Claim | How it is established |
| --- | --- |
| No outbound HTTP, filesystem, database, provider or sending edge | The existing layer-wide source scan, extended to the five new modules in its closed module list; plus a Connecticut-specific scan for the names a transport for *this* source would need |
| No live registry execution | Every adapter operation returns a refusal. `assertNoLiveTransport` and `assertAdapterMatchesCapability` both pass; `mayInvokeSource` returns false for every capability in the layer |
| No provider dispatch | The fixture capability is absent from `REGISTRY_CAPABILITY_CATALOGUE`; `findCapability("US_CT_STATE_REGISTER", "UNKNOWN")` and `findUsStateCapability("CT")` both still return the **NOT_ASSESSED** row |
| The fifty-state catalogue is unassessed | All 50 rows still `NOT_ASSESSED`; `unassessedUsStates().length === 50`. Connecticut is **not** promoted to IMPLEMENTABLE, IMPLEMENTED or LIVE_VERIFIED |
| No persistence, schema or migration | None added. The run state is a value a caller threads through pure calls |
| No contact creation and no sending path | No person record, mailbox or candidate is constructible from this slice |
| No B2C regression | No B2C module touched; the full suite's only failures are pre-existing (§9) |

---

## 9. Validation

| Command | Result |
| --- | --- |
| `npm run typecheck` | **pass** (both `tsconfig.json` and `tsconfig.b2b.json`) |
| `npm run check` | **pass** |
| `npm run db:validate` | **pass** — schema valid, and no schema change was made |
| `npm test` | **revision 2: 1313 tests, 1237 pass, 3 fail, 73 skipped** (revision 1: 1312 / 1236 / 3 / 73; initial submission: 1299 / 1223 / 3 / 73) — all three failures are pre-existing. The 73 skips are the existing database-gated suites, which skip without an approved disposable database |
| `npm run build` | **pass** (the chunk-size warning is pre-existing) |
| `npm run db:deploy` | **not run.** This slice needs no migration and the gate requires a verified disposable database |

The three failing tests — `renewed Gemini discovery still requires account gate and a matching new
approval`, `enabled monitoring without a database fails closed`, and `enqueue CLI refuses enabled
execution without explicit DB config` — were **confirmed to fail identically on the clean baseline
at `53d7f35`**, and re-confirmed for revision 1 to fail identically on `5cd13f7` with the
revision's work stashed (`git stash push --include-untracked -- server/b2b <the three CT test
files>`, the three suites run, then `git stash pop`). They are the pre-existing Prisma/`.env`
environment-loading issue the CTO assigned to a separate engineering task, and none of the three
files imports the B2B layer. **It is worth noting for that task that the mechanism makes those
fail-closed guards ineffective on any machine with a local `.env`, which is a correctness question
and not only test hygiene.**

New tests added: **61** across six files (47 in the initial submission, 13 more in revision 1,
1 more in revision 2).

Per-file: `b2b-ct-discovery-criteria` 10, `b2b-ct-query-projection` 11,
`b2b-ct-record-parse` 13, `b2b-ct-pagination` 9, `b2b-ct-offline-isolation` 6,
`b2b-ct-query-plan-integrity` 12.

All **269** `test/b2b-*.test.js` tests pass, which is the discovery-criteria, parser, pagination,
identity, capability, observation and plan-integrity surface this slice touches.

---

## 10. Smallest subsequent step toward a real organization-only pilot

Not an adapter change. **One bounded, separately authorized metadata read** against
`https://data.ct.gov/api/views/n7gp-d28j.json` plus a single projected one-row query, which would
close three things at once:

1. whether the encoded dialect is accepted, and whether projection requires a credential
   (**PD-GATE-02**);
2. the `business_type`, `status` and `state_or_territory_formation` value domains, which are what
   **PD-GATE-01**, the entity-status filter and the domestic/foreign resolution all wait on;
3. whether an unknown column in a projection errors or is silently ignored, which is what
   requirement R-8 could not be designed from documentation.

The cheaper route to the first two is the operator inquiry, which is already drafted and unsent.
**Either route is a separate authorization**: live access, credential creation and personal-data
processing are all on hold, and the legal gates in §7 are not addressed by either.

---

## 11. Revision 1 — the completed query-plan trust boundary

### 11.1 The finding

`assertProjectedPlan` checked projection length, allowlisted membership, and digest consistency.
That is not a trust boundary. `encodeCtDiscoveryQuery` and `parseCtDiscoveryPage` both accept a
plan as a VALUE, and the plan digest is **unkeyed**: anyone who can build a plan can recompute it.
A caller could therefore hand-build a malformed plan, recompute `planDigest`, and submit it
directly — bypassing every rule that lived only in `planCtDiscoveryQuery`.

The corollary is the design rule revision 1 implements: **a matching digest never substitutes for
semantic validation**, so the digest is checked **last** and every rule below holds without it.

### 11.2 What the boundary now validates

One function — the existing `assertProjectedPlan`, extended, not a second validator — called by the
encoder, by the page parser, and by the planner on its own output, so a planner change the validator
would refuse fails at the planner rather than one layer later.

| Property | Rule | Refusal code |
| --- | --- | --- |
| Plan version | exactly `us-ct-query-plan-v1` | `PLAN_VERSION_UNKNOWN` |
| Dataset identity | exactly the Business Master; the Principals and Agents ids are refused by identifier | `DATASET_NOT_PERMITTED` |
| Dataset path | exactly `CT_BUSINESS_MASTER_PATH`, and not a refused path shape | `PATH_REFUSED` |
| Query dialect | a member of `CT_QUERY_DIALECTS` | `QUERY_DIALECT_NOT_SUPPORTED` |
| Projection | the allowlist index by index (order **and** uniqueness), under the exact policy version and digest | `PROJECTION_NOT_APPLIED` |
| Order by | the state-issued legal identifier only | `ORDER_NOT_CANONICAL` |
| Order direction | a member of `CT_ORDER_DIRECTIONS` (`ASC`) | `ORDER_NOT_CANONICAL` |
| Limit | integer, ≥ 1, ≤ `MAX_SEARCH_RESULTS` | `LIMIT_UNUSABLE` |
| Page index | integer, 0 … `CT_MAX_PAGE_INDEX` | `PAGE_INDEX_UNUSABLE` |
| Keyset boundary | already-normalized register identifier shape | `CURSOR_BOUNDARY_UNUSABLE` |
| Clause vocabulary | every clause's origin is in `CT_WHERE_TERM_SPECS`, at most once each, in canonical order | `WHERE_TERM_NOT_PERMITTED` |
| Clause column and operator | exactly the pair its origin permits; the column is projected | `WHERE_TERM_NOT_PERMITTED` / `PROJECTION_NOT_APPLIED` |
| Operator value cardinality | `EQUALS`/`>` one, `BETWEEN` two, `IN` 1 … the contract's bound | `WHERE_VALUE_CARDINALITY` |
| Filter values | re-normalized through the **accepted criteria contract**: wildcards, query-hostile characters, markup, control characters, length bounds, duplicate list values | `FILTER_VALUE_NOT_SAFE` |
| Filter value **form** | each clause value is byte-identical to the value that contract emits for it (**revision 2**, §12) | `FILTER_VALUE_NOT_CANONICAL` |
| Selective criterion | at least one, by the same `SELECTIVE_CRITERION_NAMES` the criteria contract uses | `ENUMERATION_REFUSED` |
| Criteria binding | `criteriaDigest` recomputed from the clauses the plan actually carries | `CRITERIA_BINDING_MISMATCH` |
| Continuation binding | page index, keyset boundary and boundary clause agree, or none of the three is present | `CONTINUATION_BINDING_INCONSISTENT` |
| Date semantics | `MIXED…` exactly when a `date_registration` clause is present | `DATE_SEMANTICS_INCONSISTENT` |
| Vocabulary | fixture-only provenance **and** a version `findCtVocabulary` knows | `VOCABULARY_NOT_USABLE` |
| Entity type / status values | established by the vocabulary the plan itself names | `ENTITY_TYPE_NOT_IN_VOCABULARY` / `ENTITY_STATUS_NOT_IN_VOCABULARY` |
| Region | Connecticut, as the canonical token | `REGION_NOT_THIS_REGISTER` / `REGION_NOT_CANONICAL` |
| Plan digest | **last**, over the whole plan | `PLAN_DIGEST_MISMATCH` |

`CT_PLAN_FAILURES` is the bounded allowlisted vocabulary of those codes, and every refusal message
is a constant: no caller-supplied filter value is interpolated into an error, so a refusal can be
counted and logged without putting source data or a probe string into a log (AGENTS.md §4.6).

Three design choices are worth a reviewer's attention:

1. **The clause table is the single source of truth.** `CT_WHERE_TERM_SPECS` maps each criterion
   origin to its column, operator, value bounds and selectivity. `term()` builds every clause from
   it and the validator checks every clause against it, so the planner cannot emit a shape the
   boundary refuses and the boundary cannot refuse a shape the planner emits. `selective` is read
   from `SELECTIVE_CRITERION_NAMES` rather than restated, so the enumeration refusal here cannot
   drift from the one in `normalizeSearchCriteria`.
2. **Criteria are reconstructed, not re-declared.** The validator rebuilds the criteria set the
   clauses describe and runs it back through `normalizeSearchCriteria` / `searchCriteriaDigest`.
   That reuses the whole accepted contract — bounds, hygiene, dedup, sorting, selectivity — instead
   of implementing a second query-validation framework, and it is what makes `criteriaDigest` a
   check: a plan whose clauses were edited to filter one market while its digest binds another is
   refused, because otherwise a run opened for market A would ingest organizations only market B
   ever selected.
3. **What the boundary admits is exactly what the planner could have built.** Pinned by test: a
   hand-built plan with both digests correctly recomputed is accepted **only** when it is
   byte-identical to `planCtDiscoveryQuery`'s output for those criteria, with the same plan digest
   and the same request line.

### 11.3 Two behaviour changes this required

Both tighten; neither relaxes anything.

1. **A page index and a keyset boundary must be supplied together.** Previously a plan could carry
   a boundary on page 0, which is a contradiction — the first page of a search has no predecessor —
   and would resume mid-register while the run's accounting said nothing had been returned yet.
   Now refused at the planner and at the boundary (`CONTINUATION_BINDING_INCONSISTENT`).
2. **A region filter must be the canonical token `CT`.** Previously `"ct"` was silently rewritten
   to `"CT"`, which left the clause saying something the criteria digest — taken over the criteria
   as normalized — did not, so the plan could not be reconciled with itself at the consuming
   boundary. Now refused with `REGION_NOT_CANONICAL`, which names the token to send. `"NY"`,
   `"MA"`, `"CA"` are unchanged: still `REGION_NOT_THIS_REGISTER`.

### 11.4 Adversarial regression evidence

`test/b2b-ct-query-plan-integrity.test.js`, 12 tests after revision 2 (11 in revision 1; the
twelfth is §12's). Every case **bypasses the planner**, builds
the plan by hand, **recomputes the plan digest**, and asserts that BOTH consuming entry points —
`assertProjectedPlan` and `encodeCtDiscoveryQuery` — refuse with the same bounded code. The
directive's sixteen required rejections, and where each is covered:

| # | Required rejection | Covered by |
| --- | --- | --- |
| 1 | Projection with duplicate allowed columns | `the projection cannot be widened, narrowed or reordered` |
| 2 | Projection with missing required columns | same |
| 3 | Reordered noncanonical projection | same |
| 4 | Modified dataset identifier | `the dataset, the path and the dialect are exact` |
| 5 | Modified dataset path | same (sibling dataset, `/export`, `.csv`, OData, browse) |
| 6 | Unsupported query dialect | same |
| 7 | Unauthorized order-by column | `ordering, limit and paging are bounded` (including a projected column) |
| 8 | Invalid order direction | same |
| 9 | Excessive or invalid limit | same (51, 5000, 0, −1, 2.5, NaN, ∞, `"50"`, null) |
| 10 | Empty where clause | `enumeration is refused at the consuming boundary` |
| 11 | Narrowing-only where clause | same (each narrowing criterion alone, and all four together) |
| 12 | Unsupported operator | `the clause vocabulary is closed` (and a supported operator on the wrong origin) |
| 13 | Incorrect operator value count | same (and an `IN` list past the contract's bound) |
| 14 | Invalid page or keyset boundary | `ordering, limit and paging are bounded` |
| 15 | Inconsistent criteria or continuation binding | `criteria and continuation bindings must hold` (edited clauses, dropped clause, foreign digest, each half-state of paging, a boundary clause disagreeing with the plan, understated date semantics) |
| 16 | Caller-modified plans carrying a correctly recomputed digest | **every case above**, plus `a recomputed digest never substitutes for semantics` and the vocabulary tests, where the adversary recomputes the **criteria** digest too and is still refused |

Beyond the sixteen: a clause on an excluded column, an origin outside the table, a non-structured
clause, duplicated and reordered clauses, unsafe and unnormalized filter values, an unknown
vocabulary version, a non-fixture provenance, a real-looking `business_type` or `status` with both
digests recomputed, and the noncanonical region token. The parser boundary is shown to refuse the
same plans fail-closed (`PLAN_NOT_PROJECTED`, no row read).

**Determinism preserved**, pinned by `legitimate plans still encode deterministically`: six criteria
shapes plus a continued page each produce a byte-identical request line and plan digest across
builds, in fixed parameter order, with no wildcard; and clause order follows the canonical table
rather than the order the criteria arrived in.

**Two existing assertions were strengthened, not relaxed.** In `b2b-ct-query-projection.test.js`
the tamper loop now asserts a specific `CtPlanError.code` per tamper instead of matching one of
three message substrings, and a `{ planDigest }` tamper was added; and one plan built with
`{ afterIdentifier }` alone now passes `{ pageIndex: 1, afterIdentifier }`, per §11.3 item 1. Its
expected `$where` string is unchanged.

### 11.5 What revision 1 does NOT change

No live transport, registry access, business record, personal data, credential, persistence,
Prisma/schema/migration, candidate path, provider execution, paid request, B2C path, UI or API
surface, staging activation or deployment. No unrelated Prisma/`.env` test was modified and no
existing untracked file was deleted. PD-GATE-01 … PD-GATE-04, the source-access and licensing
uncertainty, the Connecticut data-broker question, P.A. 26-64 §7(b), the GDPR obligations, Estonia
ECA §103¹, the operator-inquiry authorization, the registry price uncertainty and the
provider-reservation separation are all carried forward untouched (§7).

**Successful offline execution authorizes no registry request. Merge and live execution remain on
HOLD.**

---

## 12. Revision 2 — a clause value must be canonical, not merely normalizable

### 12.1 The finding (P1-04), and that it reproduced

`searchCriteriaDigest` normalizes **before** it hashes. The digest is therefore a statement about
what a criteria set *means*, not about the bytes a plan carries: `comparableText` applies NFKC,
collapses runs of whitespace and trims, and `boundedFilterList` sorts and de-duplicates. Revision
1's boundary reconstructed criteria from the clauses and compared that digest — so a clause whose
value merely *normalized to* the right value matched a digest nobody had tampered with, while
`encodeCtDiscoveryQuery` wrote the request line from the clause's own bytes.

Reproduced offline before the fix, each with the plan digest recomputed and the planner's own
criteria digest left untouched — so neither digest was wrong:

| Forged clause value | Pre-fix verdict | `$where` the encoder emitted |
| --- | --- | --- |
| `'Fixture  City'` (doubled space) | accepted | `billingcity = 'Fixture  City'` |
| `'  Fixture City  '` | accepted | `billingcity = '  Fixture City  '` |
| `'Ｆixture City'` (NFKC fullwidth) | accepted | `billingcity = 'Ｆixture City'` |
| `['541512', '541511']` (sorted set, permuted) | accepted | `naics_code in ('541512', '541511')` |

The consequence is the one the review names: the criteria digest stopped uniquely describing the
query actually emitted, and because that digest is the identity a pagination cursor is bound to,
two materially different request lines could page as one search.

### 12.2 The correction

`assertCanonicalClauseValues` in `server/b2b/registry-ct-query.ts`, inside the **existing**
boundary — no new validator, no new layer, no architectural change:

- the criteria the clauses describe are normalized once through the accepted
  `normalizeSearchCriteria` (previously that call was buried inside `searchCriteriaDigest`);
- each clause's values are then compared, **position by position**, with the exact values that
  normalized set holds for that origin, via `canonicalCriterionValues`;
- any difference is refused with the new bounded code `FILTER_VALUE_NOT_CANONICAL`.

Three properties of the fix worth a reviewer's attention:

1. **Reuse, not restatement.** The expected value is whatever the accepted contract emits. Nothing
   about NFKC, whitespace or sort order is restated here, so this check cannot drift from the
   normalizer, and it covers list **order** and value **form** with the same comparison.
2. **Fail-closed, not canonicalizing**, as the review recommends. A non-canonical value is refused;
   it is never rewritten. Rewriting would make the boundary a second normalizer — a place where a
   plan's meaning changes after its digest was taken — which is the shape of the bug, not its fix.
3. **The keyset boundary is deliberately exempt** from this comparison: it is adapter-issued paging
   state, outside the criteria digest by design, and it is checked instead against
   `isCanonicalKeysetBoundary` and against `afterIdentifier` (`CONTINUATION_BINDING_INCONSISTENT`).

The digest comparison now runs immediately **before** this check, so the reason codes stay specific:
clauses naming values the digest does not cover are a `CRITERIA_BINDING_MISMATCH` (a different
search), and clauses naming the right values in a form the digest cannot distinguish are
`FILTER_VALUE_NOT_CANONICAL` (the same search, not the query that was described). Both checks are
mandatory and neither depends on the other.

### 12.3 Regression evidence

`a clause value must be canonical, not merely normalizable`, in the existing adversarial file. Every
case uses the new `bent()` helper, which asserts **both digests are consistent with the forged
plan** before submitting it — so no refusal below can be a digest refusal:

| Required case | Covered |
| --- | --- |
| Leading/trailing whitespace | `'  Fixture City  '`; also a padded identifier and a padded postal code |
| Repeated whitespace | `'Fixture  City'`; also a doubled space in an organization name; also an interior tab and a newline |
| Unicode NFKC variant | fullwidth `Ｆ`, a non-breaking space, and a postal code in fullwidth digits |
| Unsorted IN values, **same value set** | a permutation of the planner's own `activityCodes` list and of its `entityStatuses` list, with the value set asserted identical (`[...permuted].sort()` deep-equals `[...sorted].sort()`) and the criteria digest asserted equal to the planner's |
| All of the above with recomputed `criteriaDigest` and `planDigest` | `bent()` asserts both, every case |

Two cases turned out to be refused **earlier and on stronger grounds**, and are asserted as what
they are rather than reshaped to the new code: a padded `entityTypes`/`entityStatuses` value is not
a member of the plan's named vocabulary at all (`ENTITY_TYPE_NOT_IN_VOCABULARY` /
`ENTITY_STATUS_NOT_IN_VOCABULARY`), and a padded formation bound is not a date — `isCanonicalDate`
is applied to the raw value, so there is no normalization leniency there to exploit
(`FILTER_VALUE_NOT_SAFE`). The permuted-list cases are what prove the new check for the two
vocabulary-bound origins, since membership passes and only order differs.

**Fail-closed at both consuming boundaries**, pinned by the same test: `encodeCtDiscoveryQuery`
throws, and `parseCtDiscoveryPage` returns `ok: false` with `PLAN_NOT_PROJECTED` and reads no row.
**Nothing legitimate was narrowed**: every canonical criteria shape still passes both entry points,
and every clause value a criterion produces is asserted to already be its own canonical form.

**The review's note about the earlier test is accepted and fixed.** Revision 1's
`unsorted in-list` case also changed *which* values were named, so it passed on the digest check
and never exercised ordering. It is kept — a clause naming an uncovered value is a real case — but
renamed `in-list naming an uncovered value` and commented for what it actually proves, and the
same-value-set permutation it was mistaken for is now covered explicitly.

### 12.4 What revision 2 does NOT change

One bounded correction inside PR #221. No discovery, parser, pagination, identity or capability
architecture change; no planner redesign; no change to the criteria contract itself. No live
transport, registry access, business record, personal data, credential, persistence,
Prisma/schema/migration, candidate path, provider execution, paid request, B2C path, UI or API
surface, staging activation or deployment. No unrelated Prisma/`.env` test was modified and no
existing untracked file was deleted. Every legal and financial gate in §7 is carried forward
untouched.

**Merge, live registry access, personal-data processing, paid requests and deployment remain on
HOLD.**
