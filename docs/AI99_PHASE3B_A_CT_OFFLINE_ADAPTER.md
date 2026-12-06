# AI99 Phase 3b-A — First Connecticut Registry Adapter, Offline Implementation

**Status:** offline implementation complete and under review. **Live access, real personal data,
paid execution, persistence, staging, deployment and merge remain on HOLD.**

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
| `server/b2b/registry-ct-dataset.ts` | **New**: dataset identity, the projection allowlist, the named exclusions, the fail-closed column check, the fixture-only vocabulary, PD-GATE-01 … PD-GATE-04 in code |
| `server/b2b/registry-ct-query.ts` | **New**: criteria → frozen query plan → canonical encoding; plan digest; projection assertion |
| `server/b2b/registry-ct-parse.ts` | **New**: synthetic page → canonical records plus Connecticut attributes; page evidence digest |
| `server/b2b/registry-ct-discovery.ts` | **New**: keyset continuation, deduplication, terminal conditions, and the non-dispatchable adapter object |
| `server/b2b/registry-ct-fixture-capability.ts` | **New**: the synthetic, explicitly non-dispatchable capability descriptor |
| `test/helpers/b2b-ct-fixtures.js` | **New**: synthetic rows, pages, retrieval metadata and criteria |
| `test/b2b-ct-discovery-criteria.test.js` | **New** — 10 tests |
| `test/b2b-ct-query-projection.test.js` | **New** — 9 tests |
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
| Exact allowlist on every plan | `CT_PROJECTED_COLUMNS`, frozen and sorted; `assertProjectedPlan` refuses a plan that does not carry it exactly, and refuses one built under a different policy digest |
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

### Correction to feasibility §12.10.4

The §12.10.4 prose summarises its allowlist as "**Thirteen** of 63 columns", but the table
**enumerates fifteen column names**. The enumeration is the policy and the count is a miscount: the
implementation projects **15** columns and the named exclusions are **48**, not 50. The enumerated
column set is unchanged — only the arithmetic in the prose was wrong. `ctProjectionCoverage()`
reports projected, named-exclusion and unenumerated-remainder counts so the arithmetic is checkable
rather than asserted.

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
   — and the underlying dataset's possession of them is stated in `coverageLimitations`. **This
   modelling choice should be confirmed or replaced by the CTO**, not inherited.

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
| `npm test` | **1299 tests: 1223 pass, 3 fail, 73 skipped** — all three failures are pre-existing. The 73 skips are the existing database-gated suites, which skip without an approved disposable database |
| `npm run build` | **pass** (the chunk-size warning is pre-existing) |
| `npm run db:deploy` | **not run.** This slice needs no migration and the gate requires a verified disposable database |

The three failing tests — `renewed Gemini discovery still requires account gate and a matching new
approval`, `enabled monitoring without a database fails closed`, and `enqueue CLI refuses enabled
execution without explicit DB config` — were **confirmed to fail identically on the clean baseline
at `53d7f35`** with this branch's work stashed. They are the pre-existing Prisma/`.env`
environment-loading issue the CTO assigned to a separate engineering task, and none of the three
files imports the B2B layer. **It is worth noting for that task that the mechanism makes those
fail-closed guards ineffective on any machine with a local `.env`, which is a correctness question
and not only test hygiene.**

New tests added: **47** across five files.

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
