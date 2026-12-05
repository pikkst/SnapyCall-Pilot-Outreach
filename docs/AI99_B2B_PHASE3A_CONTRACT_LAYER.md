# AI99 Phase 3a — deterministic offline registry contract layer

## Status

Five separate gates. Each is a distinct decision by a distinct party, and none of them implies the
next. They are listed separately because conflating them is how unreviewed work reaches production.

| Gate | State | Decided by / on |
| --- | --- | --- |
| Architecture acceptance | **ACCEPTED in principle** | CTO, 2026-12-04 (USA-first, all-fifty-state registry-first architecture) |
| Phase 3a implementation | **CORRECTED (revision 3), resubmitted for review** | Engineering, 2026-12-05 — the first review's five P1 / three P2 findings (§3a) and the second review's four P1 / one P2 findings (§3b) are corrected |
| CTO acceptance of the implementation | **NOT GRANTED** | Pending fresh review of the corrected exact HEAD. The second review returned PARTIAL CORRECTION ACCEPTANCE / NO-GO MERGE |
| Founder merge authorization | **NOT GRANTED** | PR #217 stays open; no merge is authorized |
| Production / staging authorization | **NOT GRANTED** | Separate gates, unchanged; see §6 |

**Scope authority:** the USA-first, all-fifty-state architecture accepted 2026-12-04
([Phase 2R feasibility report](AI99_PHASE2R_REGISTRY_FEASIBILITY.md) §17, §16.2 corrections and §16.3
authorization; [organization architecture proposal](AI99_B2B_ORGANIZATION_ARCHITECTURE_PROPOSAL.md) §13;
[architecture decision record](AI99_B2B_ARCHITECTURE_DECISION_RECORD.md) §8).

**Delivery location.** The implementation is delivered in **PR #217**, on branch
`ai99/b2b-architecture-decision-record`, together with the Phase 2 architecture documents that PR
opened with. That is a recorded fact about where the code is, not a claim that it is accepted. Note
that [the proposal's §11](AI99_B2B_ORGANIZATION_ARCHITECTURE_PROPOSAL.md) records, correctly for the
date it was written, that the repository then contained no B2B runtime code; §11a there records when
that ceased to be true. Neither statement is deleted.

This layer is types, pure functions and deterministic tests. It performs no I/O, touches no database,
and is not wired into any route, worker or campaign. Nothing in it can make a network request.

Two precise qualifications, because the earlier blanket phrasing ("holds no state", "no module takes
a URL") was not accurate and a reviewer should not have to discover that:

- **URLs are accepted as text, and are never fetched.** `sourceLocator` on a field provenance,
  `officialSourceUrl` on a capability, `restriction.sourceUrl`, and `documentUrl` on a parsed
  organization document are all recorded strings. No module resolves a host, opens a socket or reads
  a path; the Organization JSON-LD parser takes a document body the caller already holds.
- **One module holds two pieces of state.** `b2b-organization-jsonld.ts` keeps a `WeakSet` of the
  documents it produced, so the commercial-role contract can distinguish a parsed document from an
  object literal that resembles one, and — since revision 3 — a second `WeakSet` of the mailbox
  evidence the gate produced, for the same reason: a recomputable digest proves internal
  consistency, not origin. Both are weakly held, hold no document content, and are observable only
  through `isParserProducedDocument` and `isGateProducedMailboxEvidence`. Every other module holds
  no state.

## 1. Modules

| Module | Slice | Contract |
| --- | --- | --- |
| `server/b2b/registry-canonical.ts` | 2 | Length-prefixed canonical serialization, domain-separated SHA-256 digests, text and timestamp validators |
| `server/b2b/registry-field.ts` | 1 | `FieldStatus`, `FieldProvenance`, discriminated-union `RegistryField<T>`, `RegistryCollection<T>`, folded collection digests |
| `server/b2b/registry-observation.ts` | 1 / §16.2 #4 | Append-only `ObservedField<T>` and `ObservedCollection<T>` envelopes |
| `server/b2b/registry-jurisdiction.ts` | US-A | The fifty states, the federal district and territories as future extensions, state register slots, source families |
| `server/b2b/registry-identity.ts` | 2 / US-A, US-C | Per-register identifier normalization, `organizationRegistryKey`, supplementary non-identity references |
| `server/b2b/registry-capability.ts` | 3 | `CapabilitySupport` vocabulary, capability declaration, freshness verdict, capability digest |
| `server/b2b/registry-capability-catalogue.ts` | 3 / US-B | The fifty state rows plus five reference/supplementary records, and explicitly unsupported coverage |
| `server/b2b/registry-us-state-catalogue.ts` | US-B | Exactly one fail-closed `NOT_ASSESSED` entry per state, with a load-time completeness assertion |
| `server/b2b/registry-record.ts` | 4 | `NormalizedRegistryRecord`, `RegistryPersonRecord`, value objects, record digest, refresh |
| `server/b2b/registry-adapter.ts` | 4 / §16.2 #3, #6 | Read-only adapter contract, search criteria, call context, lease trust boundary |
| `server/b2b/registry-identity-mapping.ts` | 5 / US-C | Cross-register mapping evidence, cross-state registration relationships, collision classification, unregistered references |
| `server/b2b/registry-person-role.ts` | US-D | Source role codes kept verbatim, derived role categories, the authority gates |
| `server/b2b/registry-parse-ee-open-data.ts` | 6 | Offline parser for the Estonian open-data organization shape |
| `server/b2b/b2b-role-evidence.ts` | 7 | Independent legal-representative and commercial-role evidence, stage separation |
| `server/b2b/b2b-mailbox-class.ts` | 8 | Deterministic mailbox classification gate |
| `server/b2b/b2b-organization-jsonld.ts` | 8 | Organization JSON-LD extraction and the named-mailbox gate |

Type checking runs under a dedicated `tsconfig.b2b.json` (`strict`, `noUncheckedIndexedAccess`,
`verbatimModuleSyntax`, `erasableSyntaxOnly`, Node types only, no DOM), wired into `npm run typecheck`.
The modules are `.ts` with explicit `./x.ts` import specifiers so Node 22+ type stripping loads them
directly; tests are plain `.js` under `test/`, which the existing bare `node --test` already discovers.

## 2. The §16.2 corrections, and where each is implemented

1. **Capability state is not observation state.** `CapabilitySupport` is `SUPPORTED` / `NOT_SUPPORTED` /
   `CONDITIONAL` / `UNKNOWN`; `FieldStatus` keeps the six observation states. `defineRegistryCapability`
   rejects a `FieldStatus` value in `fields`, and a test asserts the two unions share no member but
   `NOT_SUPPORTED`, which means the same thing in both.
2. **Identity hashing is unambiguous.** Every digest preimage is built by `canonicalBytes`, which
   length-prefixes each part in UTF-8 bytes and encodes `null` as `~` and `""` as `0:`. Fixed vectors are
   pinned for the canonical encoding, the three register identities, the record digest and the five
   capability records.
3. **Person search matches the request contract.** `search.byRepresentativeName` is paired with
   `RepresentativeSearchCriteria` and `searchRepresentatives`. `assertAdapterMatchesCapability` rejects a
   declared-but-unimplemented operation and an implemented-but-undeclared one. `UNKNOWN` support is not
   invocable. The criteria require an `organizationScope`, so person enumeration across a register has no
   expressible request.
4. **Prior observations are preserved.** `refreshObservedField` / `refreshObservedCollection` push the
   previous observation onto bounded append-only history and carry `lastKnownValue` forward unless the new
   observation is itself verified. Bounded history cannot discard the last known value, which lives in its
   own slot. Out-of-order and same-instant-conflicting observations fail closed; an identical re-read is
   idempotent.
5. **Evidence digest canonicalization is specified.** Each contract has its own digest domain
   (`b2b.registry.field`, `b2b.registry.record`, `b2b.registry.identity-mapping`,
   `b2b.evidence.legal-representative`, `b2b.evidence.commercial-role`, …), so a field digest can never
   equal a record digest. Collection digests are a left fold, because concatenating member digests would
   breach the bounded canonical part length.
6. **The access lease is a type only.** `REGISTER_LEASE_TRUST_BOUNDARY` records that leases must be
   issued, keyed by register plus contract identity, fenced and released server-side, and that none of that
   is implemented in this phase. `assertNoLiveTransport` refuses an adapter carrying a transport-shaped
   member.
7. **Fixtures are synthetic only.** See §4.

All seven remain in force after the US correction and the P1/P2 corrections; §3 lists the invariants
a reviewer can check, and the full suite (197 tests) includes the pre-existing Estonian, UK and §16.2
regression tests unchanged in intent.

## 2a. The US-first correction

**A — jurisdiction primitives.** `US_STATE_CODES` is exactly the fifty states, frozen. The federal
district and the five territories are modelled in `FUTURE_US_JURISDICTIONS` with their kind, and are
excluded from the fifty: `isUsStateCode("DC")` is false and there is no DC catalogue entry. A
jurisdiction is a country plus an optional subdivision, serialized ISO 3166-2 style (`EE`, `GB`,
`US-CA`). The issuing register is a **separate axis**: `US_<ST>_STATE_REGISTER` names a register slot
in that state, not an agency, and a second register inside one state is a different source with a
different key.

The identity tuple is therefore state + issuing register + entity type + state-issued identifier, and
all four participate in the digest. Policy version moved to `b2b-registry-normalization-v2`, which is
**outside** the digest tuple, so the Estonian and UK vectors are byte-identical to the previous
revision:

| Identity | Registry key |
| --- | --- |
| `EE` / `EE_ARIREGISTER` / `OÜ` / `12345678` | `695d268e12771b643aaa97055653c19f53d9a33dc727f35e0f618921593b836d` (unchanged) |
| `GB` / `UK_COMPANIES_HOUSE` / `LTD` / `SC123456` | `5eb73b257f3446a458e598c9074639167e7d33c02503dfd69c712ebb91746a03` (unchanged) |
| `US-CA` / `US_CA_STATE_REGISTER` / `LLC` / `202512345678` | `7bdd4a7bc67422b0da08200456e22a8b3f564dcb3a71cd10f8c1022c5067fc96` |
| `US-DE` / `US_DE_STATE_REGISTER` / `LLC` / `202512345678` | `dab1d27459dfcf73a54b3282cd5e257d9bf42539b532af8cb6f4707b77ff6fb2` |

**Recorded breaking change.** `US_SEC_EDGAR` was an identity-bearing register in the previous revision
and is not one now: a CIK is a filer number, not a state-issued business identifier.
`normalizeRegistryIdentity` returns `REGISTER_NOT_IDENTITY_BEARING` for it, and the former EDGAR
identity vector is withdrawn rather than silently redefined. A CIK or EIN is available only as a
`SupplementaryOrganizationReference`, a type that has no registry key and no path to one. No
previously issued EE or GB key changes meaning.

**US state identifier normalization is fail-closed.** No state's official identifier format has been
verified, so normalization case-folds and collapses whitespace and does nothing else: no leading zero
is stripped, no separator is removed. `0001234` and `1234` stay two identities, and an EIN-shaped
string is refused in the identifier field.

**B — the fifty-state catalogue.** Exactly one row per state, every one `NOT_ASSESSED`, with no agency
name, URL, channel, fee, limit, contract requirement, credential kind, licence fact, freshness mode,
field support, search operation, entity type, exposed personal data or review date. This is
**enforced** by `defineRegistryCapability`, not merely declared in the file: each of those is a
separate rejection with its own message.

`contractRequired` is a `DocumentedFlag` (`true | false | "UNKNOWN"`), not a boolean, and
`"UNKNOWN"` is the only value a `NOT_ASSESSED` row may carry — **both** booleans are refused there.
`false` would assert the negative fact that no agreement is needed for lawful automated access, which
is a statement about terms nobody has read, and a Phase 3b consumer could read it as assurance that
nothing stands in the way. The same reasoning moved two assessed rows to `"UNKNOWN"`: the Companies
House terms-of-use page returns HTTP 404 (a self-service API key is not evidence that no contract is
required), and BRIS documents no machine interface, so its access terms were never read. Only the
Estonian open-data files (`false`, the operator permits automated use without an agreement), the
Estonian REST services (`true`, a signed RIK agreement) and EDGAR (`false`, documented open access)
keep an explicit answer. The field is inside the digested `access` object, so the Companies House,
BRIS and all fifty state digests moved and were re-pinned. The coverage lifecycle is the only coverage vocabulary — `NOT_ASSESSED`,
`DOCUMENTATION_VERIFIED`, `ACCESS_RESTRICTED`, `CONTRACT_REQUIRED`, `IMPLEMENTABLE`, `IMPLEMENTED`,
`LIVE_VERIFIED`, `NOT_SUPPORTED` — and the last two are refused outright in this phase, since no
adapter exists and nothing is live. A row is not an adapter: `mayInvokeSource` is `false` for every
entry in the catalogue. The reference rows moved onto the same vocabulary: EE open data
`DOCUMENTATION_VERIFIED`, EE REST `CONTRACT_REQUIRED`, Companies House `ACCESS_RESTRICTED`, EDGAR
`DOCUMENTATION_VERIFIED` in the `SUPPLEMENTARY_DISCLOSURE` family, BRIS `NOT_SUPPORTED` as a
`PORTAL_CATALOGUE`. Exactly fifty catalogue entries are in the `STATE_BUSINESS_REGISTRY` family, so
EDGAR cannot be counted as coverage of any state.

**C — cross-state semantics.** Formation in one state and foreign qualification in another are two
registrations with two identities. `buildRegistrationRelationship` records the relationship
(`FOREIGN_QUALIFICATION`, `DOMESTIC_FORMATION_REFERENCE`, `SUCCESSOR_REGISTRATION`) from a register's
own statement or an attributable human review only; it retains both keys, has no member that could
express a merge, and `relationshipPermitsMerge` is a constant `false`. A relationship is not a mapping
and cannot reach `MAPPED_BY_EVIDENCE`. The new review-only signals `SHARED_REGISTERED_AGENT`,
`SHARED_ORGANIZER` and `SHARED_EIN_LIKE_STRING` classify to `REVIEW_REQUIRED` and nothing stronger,
and an EIN is refused outright as a shared statutory mapping identifier.

**D — person-role semantics.** `PERSON_ROLE_CATEGORIES` keeps `REGISTERED_AGENT`,
`INCORPORATOR_OR_ORGANIZER`, `OFFICER`, `DIRECTOR`, `MANAGER`, `MEMBER`, `LEGAL_REPRESENTATIVE` and
`UNKNOWN_ROLE` as eight distinct members. The source's `registeredRoleCode` and `registeredRoleText`
survive verbatim with their effective dates, and the derived category sits beside them. Classification
is an explicit per-register table (`EE_ARIREGISTER|JUHL` is its only entry) with **no** heuristic: an
unmapped code is `UNKNOWN_ROLE`, including `REGISTERED AGENT`, `ORGANIZER`, `PRESIDENT` and `CEO` from
an unverified state register, and Estonian semantics are not inherited by an identically spelled code
from another register.

Worked examples, all asserted in `test/b2b-registry-person-role.test.js`:

| Source role code | Register | Category | Legal representation | Executive | Commercial |
| --- | --- | --- | --- | --- | --- |
| `REGISTERED AGENT` | `US_CA_STATE_REGISTER` | `UNKNOWN_ROLE` | refused `ROLE_NEVER_IMPLIES_AUTHORITY` | `false` | `false` |
| `INCORPORATOR` / `ORGANIZER` | `US_DE_STATE_REGISTER` | `UNKNOWN_ROLE` | refused `ROLE_NEVER_IMPLIES_AUTHORITY` | `false` | `false` |
| `PRESIDENT` | `US_DE_STATE_REGISTER` | `UNKNOWN_ROLE` | refused `ROLE_NEVER_IMPLIES_AUTHORITY` | `false` | `false` |
| `DIRECTOR` (as `OFFICER`/`DIRECTOR`/`MANAGER`/`MEMBER`) | any | source-defined | refused `ROLE_SEMANTICS_NOT_LEGAL_REPRESENTATION` | `false` | `false` |
| `JUHL` | `UK_COMPANIES_HOUSE` | `UNKNOWN_ROLE` | refused `ROLE_NEVER_IMPLIES_AUTHORITY` | `false` | `false` |
| `JUHL` | `EE_ARIREGISTER` | `LEGAL_REPRESENTATIVE` | accepted | `false` | `false` |
| `JUHL`, terminated `2024-05-06` | `EE_ARIREGISTER` | `LEGAL_REPRESENTATIVE` | recorded, `representationCurrent: false`, not current (`ROLE_TERMINATED`) | `false` | `false` |

A source whose documentation does not characterize legal representation cannot establish it even for a
role in that category: `legalRepresentativeCharacterizationSupported` is `"UNKNOWN"` for Companies
House and for every unassessed state, and `"UNKNOWN"` is not permission. The record's collection was
renamed `legalRepresentatives` → `registeredPersons` and its type `LegalRepresentativeRecord` →
`RegistryPersonRecord`, because a container named for legal representatives promotes a commercial
registered-agent company by naming alone. That moved two pinned digests, re-pinned in
`test/b2b-registry-record.test.js`.

**E — Estonia stays secondary.** The Estonian parser is documented and tested as a secondary
reference-jurisdiction parser; it defines no generic contract and adds no field of its own. No parser
exists for any US state, because writing one for an unverified source would be inventing its shape.
No B2C identity, discovery, email-verification, campaign or approval gate was touched.

## 3. Invariants a reviewer can check quickly

- An absent field cannot carry a value: on every status but `VERIFIED_VALUE` the `value` property's type
  is `null`, and `absentField` has no value parameter at all.
- `VERIFIED_EMPTY` (the register says none), `UNAVAILABLE` (not obtained), `NOT_SUPPORTED` (the channel has
  no such field) and `WITHHELD` (exists, restricted) never share a digest, and `WITHHELD` cannot be
  constructed without the operator statement that imposes it.
- A registry key is derived from the identity it belongs to, never accepted from a caller.
- The only automatic merge is an identical registry key. `MappingEvidenceKind` has no similarity member,
  and `CollisionSignals` has no confidence or score member, so no combination of signals can return
  `SAME_ORGANIZATION`. Shared hosts, shared addresses and similar names classify to `REVIEW_REQUIRED`.
- A record carries no person-level email field and no beneficial-ownership field: both are unrepresentable
  rather than merely unused.
- Legal and commercial role evidence are two nullable columns with separate sources and digests. There is
  no collapsed `role` field, and both promotion functions return a constant `false`.
- The strongest machine outcome is `QUALIFIED_EVIDENCE`. No function returns `CONTACT_ACCEPTED` or
  `SEND_ELIGIBLE`.
- Nothing qualifies on a detached verdict. The mailbox boundary is the gate's own
  `NamedMailboxEvidence`, which must be gate-produced in this process AND carry a digest that still
  covers it; a qualifying mailbox must name the same person and the same organization host as the
  commercial-role evidence, and must not cite the role's document URL with a different body.
- A person record names the one organization, register, jurisdiction and access channel its fourteen
  fields agree on, all four derived from the fields and the identity rather than accepted, and all
  four inside its digest preimage.
- Every observation an envelope retains — `current`, `lastKnownValue` / `lastAnswered` and each
  `history` entry — is verified against its own evidence digest before a record will build.
- Only `CANDIDATE_NAMED` mailboxes proceed. `ceo@`, `sales@`, `procurement@`, `membership@`, `press@`,
  `secretariat@` and their decorated forms (`sales-eu`, `info.ee`, `ceo-office`, `sales+lead`) are
  classified as role, department or generic mailboxes and rejected. A `firstname.lastname@` shape is a
  candidate and never evidence.
- No coverage state asserts production usability, by construction, and `IMPLEMENTED` / `LIVE_VERIFIED`
  cannot be declared at all in this phase.
- No legal or access fact is stored as a boolean that could stand in for "not established":
  `contractRequired`, `automatedAccessPermitted`, `attributionRequired`, `bulkUseRestricted`,
  `marketingReusePermitted` and `legalRepresentativeCharacterizationSupported` are all tri-states, and
  an unassessed source must carry `"UNKNOWN"` in every one of them.
- `test/b2b-offline-isolation.test.js` scans all 5,089 code lines of the sixteen modules: the only
  runtime import anywhere is `node:crypto`, every other import is a sibling `./x.ts`, and no module
  contains `fetch(`, `require(`, `import(`, a filesystem call, `process.env`, a Prisma/database,
  provider, HTTP-client, Express or campaign/sending reference.

## 3a. The P1 / P2 evidence-integrity correction (2026-12-05)

The first CTO review of this implementation returned **REQUEST CHANGES** with five P1 correctness
findings and three P2 contract-integrity findings. The architecture was accepted in principle; the
implementation was not accepted for merge. Each finding is corrected below, in the existing PR, with
no redesign and no competing implementation.

| Finding | Defect | Correction |
| --- | --- | --- |
| **P1-01** | `registry-field.ts` validated jurisdictions with a local `/^[A-Z]{2}$/`, which accepted `EE` and `GB` and refused every state-qualified `US-CA`. The entire US path — the primary market — could not produce a single field observation from a catalogue row | The local regex is gone. `isSupportedJurisdictionCode` in `registry-jurisdiction.ts` is now the one answer: country-only codes unchanged, a subdivision admitted only from that country's closed set, which for `US` is exactly the fifty states. `registerMatchesJurisdiction` additionally refuses a register paired with a jurisdiction it does not issue for |
| **P1-02** | `classifyDecisionMakerEvidence` derived presence with `roles?.commercialRoleEvidence !== null`, which is **true for `undefined`**. `roles` missing, `roles: null` and `roles: {}` each reported BOTH columns present, so with a qualified mailbox on a matching domain the function returned `QUALIFIED_EVIDENCE` for a person with no role evidence at all | Fail-closed and structural. Each column is `PRESENT` / `ABSENT` / `MISSING` / `MALFORMED`, validated against the full evidence shape, not a dimension tag. Missing and malformed inputs reject with distinct reason codes; an explicit `null` stays the ordinary absence the legal-only path depends on. The mailbox verdict must be a real boolean |
| **P1-03** | `organizationRegistryKey` checked only syntax. `{ jurisdiction: "US-CA", registerCode: "US_NY_STATE_REGISTER" }` produced a stable, plausible key for an organization that cannot exist, and `US_SEC_EDGAR` produced a key at all — bypassing the v2 policy's deliberate removal of CIK-derived identity | The register must be identity-bearing, and its owning jurisdiction must equal the stated one. `buildNormalizedRegistryRecord` inherits this, because it derives the record's key through the same function. The four pinned identity vectors are unchanged |
| **P1-04** | `buildRegistryPersonRecord` checked each of the fourteen fields against its own key only. A record could mix one register's name with another's role and a third's dates, and `readSourcePersonRole` then interpreted the whole of it in whichever capability's vocabulary it was handed | A person record now derives and carries `sourceJurisdiction` / `sourceRegisterCode` from its fields, all fourteen must agree, and the pair must be self-consistent. `readSourcePersonRole` and `buildLegalRepresentativeEvidence` refuse a record whose register is not the capability's, with `PERSON_FROM_ANOTHER_REGISTER`. Provenance is never inferred |
| **P1-05** | Every consumer asserted only that `evidenceDigest` had the SHAPE of a SHA-256 digest. A field whose value, status, provenance or restriction had been edited after construction still presented a well-formed 64-hex digest that no builder questioned | `fieldIntegrityFailure` / `collectionIntegrityFailure` recompute the digest from the field's own value and provenance. Both record builders run them for every member with that member's own serializer, and re-verify each registered person record in full. `isWellFormedField` is documented as a shape check only |
| **P2-01** | `restriction.sourceUrl` was outside the field digest preimage, so the operator statement attributed to a `WITHHELD` claim could be swapped without changing the digest | The restriction source URL is now part of the preimage, for fields and collections alike |
| **P2-02** | `buildRegistrationRelationship` took a bare 64-hex key and a six-character jurisdiction string as independent parameters. Nothing connected them, so a Delaware key could be recorded against `US-CA`, or against Estonia, or against nothing | Both sides now require a `NormalizedRegistryIdentifier`. The key is derived through `organizationRegistryKey`, both jurisdictions must be distinct US states, and a key the caller also supplies is a cross-check that must match. Both keys are still retained and the relationship still never merges |
| **P2-03** | `buildCommercialRoleEvidence` took `personName`, `jobTitle`, `affiliationSourceUrl` and `matchedForm` as caller-supplied strings. Nothing tied the name to the document, so an invented person and title on a real host URL canonicalized into evidence indistinguishable from extracted evidence | The parser now produces an `ExtractedOrganizationDocument` carrying the document URL, host, a digest over the exact body, and a parser-produced brand. The contract takes that document plus a comparison key, reads the name and verbatim title out of it, derives the matched form from the extractor, and binds the evidence to the document digest. There is no parameter a name or title can enter through |

### Related integrity gap closed in the same change

A collection's `completeAsserted` — the claim "this is the whole set" — was also outside its evidence
digest, so flipping it on a stored collection left the digest valid. It is now folded into the
answered-collection claim. This was not a numbered finding; it is reported here because leaving a
demonstrable undetectable-mutation hole while declaring P1-05 corrected would have been misleading.

### Digest vectors that moved, and why

Three preimage changes alter digests for affected observations. The identity vectors and the
canonical-encoding vectors are **unchanged**; the record and person vectors moved and were recomputed
once and re-pinned as constants in `test/b2b-registry-record.test.js`:

| Change | Effect |
| --- | --- |
| P2-01 restriction source URL in the field preimage | any `WITHHELD` field's digest |
| P1-05 `completeAsserted` in the answered-collection claim | any `VERIFIED_VALUE` / `VERIFIED_EMPTY` collection's digest |
| P1-04 source register in the person preimage | every `RegistryPersonRecord.evidenceDigest` |

No persisted data exists to migrate: this layer has no persistence, and Phase 3b is not started.

### Contract changes a caller would notice

Three signatures changed. All three are inside this unmerged PR, and nothing outside `server/b2b/`
and `test/` calls them:

- `buildCommercialRoleEvidence` takes `{ roleDimension, organizationHost, document, personComparisonKey, observedAt }`.
- `buildRegistrationRelationship` takes `statingIdentity` / `relatedIdentity` instead of bare keys and
  jurisdiction strings; the keys remain accepted as optional cross-checks.
- `RegistryPersonRecord` gains `sourceJurisdiction` and `sourceRegisterCode`, both derived.

## 3b. The revision 3 bounded evidence-contract completion (2026-12-05)

The second CTO review accepted and closed nine components and returned **five further findings** —
four P1 and one P2 — against the evidence boundaries rather than the architecture. Each is corrected
below, in the same PR, reusing the existing gate, classifier and verifier. No accepted component was
reopened or redesigned, and no new module was added: the layer is still the same sixteen files.

| Finding | Defect | Correction |
| --- | --- | --- |
| **R3-P1-01** (directive §2) | The qualification boundary was `namedMailboxQualified: boolean` plus a domain relationship — a verdict with no subject. It did not say whose mailbox had qualified, at which organization, or out of which document, so one person's qualified mailbox combined freely with another person's commercial-role evidence, or another organization's, or with no mailbox at all: a caller could pass `true` | `buildNamedMailboxEvidence` wraps the existing `gateNamedMailbox` — the gate still decides — and returns its verdict bound to the person the document names, the organization host and the document digest. `classifyDecisionMakerEvidence` takes that evidence instead of a boolean and requires the person key, the organization host and the document provenance to agree with the commercial-role evidence before anything qualifies |
| **R3-P1-02** (directive §3) | `buildRegistryPersonRecord` enforced one register and one jurisdiction across the fourteen person fields, but not one **access channel**. A record could carry an open-data name beside a REST role and present one provenance for evidence collected under two different source-access conditions | A person record derives and carries `sourceChannel`; all fourteen fields must agree on it, and it enters the person digest preimage. `readSourcePersonRole`, `buildLegalRepresentativeEvidence` and `buildNormalizedRegistryRecord` all refuse a record whose channel is not the one they are reading it in. Observations from separate channels stay separate records, each readable in its own channel |
| **R3-P1-03** (directive §4) | `readSourcePersonRole` is exported and reachable without the record builder, and it trusted three members of whatever object it was handed. A record whose `registeredRoleCode` had been replaced after construction produced a role — and from there legal-representation evidence — invisibly, because the role digest folds in the record's own `evidenceDigest` **string** rather than checking it | The reader calls `verifyRegistryPersonRecord` on the whole record first, reusing the record contract's own verifier rather than introducing a competing one, and refuses with `PERSON_RECORD_UNVERIFIED`. The refusal codes stay distinct: an unverifiable record, one from another register, one from another channel and one with no stated role are four different facts |
| **R3-P1-04** (directive §5) | A person record carried no organization at all, so nothing in it distinguished one organization's officer from another's. `buildNormalizedRegistryRecord` verified each nested person's own digest, which says the person is internally sound and nothing about whose it is: a structurally valid officer of another organization — or of another register — was admissible because its own digest verified | A person record is built FOR a `NormalizedRegistryIdentifier` and carries the derived `organizationRegistryKey`, which is part of its digest preimage, so re-labelling another organization's person breaks verification. The record builder requires four facts of every nested person: the organization key, the jurisdiction, the register, and the access channel of the observation carrying it |
| **R3-P2-01** (directive §6) | Only `current` was ever checked against its own evidence digest. `lastKnownValue`, `lastAnswered` and `history` are read as evidence — `lastKnownValueOr` and `lastAnsweredItemsOr` exist for that — so a retained observation whose value had been edited after the fact verified exactly like a sound one | `observedFieldIntegrityFailure` / `observedCollectionIntegrityFailure` apply the existing integrity check to every slot the envelope retains, and the record builder runs them for every member. `refreshNormalizedRegistryRecord` validates the merged record, so nothing enters history by going around the builder. The append-only semantics are untouched: a failed refresh still retains everything it held, and nothing is dropped or rewritten — an invalid retained observation makes the record refuse to build instead of being trusted |

### What revision 3 deliberately does NOT do

- **The legal-only path is not cross-checked against the mailbox person.** A register publishes a
  name in its own form and an organization's own page publishes another (`SMITH, JANE` against
  `Jane Smith`), so comparing those two comparison keys for equality would reject correct pairs, and
  matching them loosely would be the name-shaped inference the evidence contract forbids. A legal
  role with a named mailbox and no commercial affiliation therefore stays `REVIEW_REQUIRED`, where a
  human settles the identity. It cannot qualify either way. Binding a registry identity to a web
  host is a separate contract and is not in this phase.
- **Two different documents on the same corroborated host are admissible.** A contact page and a
  team page are both the organization's own, and each piece of evidence keeps its own provenance.
  What is refused is one URL cited by two claims whose bodies differ — the two cannot both be
  reading it.
- **No live email verification and no new pipeline**, per the directive. Nothing here performs DNS,
  MX or deliverability checks, and no module gained transport, persistence or a provider call.

### Digest vectors that moved in revision 3

Two further preimage members were added to `RegistryPersonRecord`, so the person and record vectors
moved again and were recomputed once and re-pinned in `test/b2b-registry-record.test.js`. The
identity vectors, the canonical-encoding vectors and the capability vectors are **unchanged**.

| Change | Effect |
| --- | --- |
| R3-P1-02 the one access channel the fourteen fields agree on | every `RegistryPersonRecord.evidenceDigest` |
| R3-P1-04 the organization the person was observed for, as its derived registry key | every `RegistryPersonRecord.evidenceDigest` |

Nothing is persisted, so there is nothing to migrate.

### Contract changes a caller would notice in revision 3

All of them are inside this unmerged PR, and nothing outside `server/b2b/` and `test/` calls them:

- `buildRegistryPersonRecord` takes `{ organization, fields }` instead of a bare field map.
- `RegistryPersonRecord` gains `organizationRegistryKey` and `sourceChannel`, both derived.
- `classifyDecisionMakerEvidence` takes `{ roles, mailboxEvidence }`. The `namedMailboxQualified` and
  `mailboxDomainMatchesOrganizationHost` parameters are gone; the domain relationship now travels on
  the gate's own evidence.
- `readSourcePersonRole` adds the refusals `PERSON_RECORD_UNVERIFIED` and
  `PERSON_FROM_ANOTHER_ACCESS_CHANNEL`; `buildLegalRepresentativeEvidence` adds those plus
  `PERSON_FROM_ANOTHER_ORGANIZATION`.
- New exports: `buildNamedMailboxEvidence`, `verifyNamedMailboxEvidence`,
  `isGateProducedMailboxEvidence`, `namedMailboxEvidenceDigest`,
  `legalRepresentativeEvidenceDigest`, `commercialRoleEvidenceDigest`,
  `observedFieldIntegrityFailure`, `observedCollectionIntegrityFailure`,
  `retainedCollectionObservations`. `gateNamedMailbox` itself is unchanged.

## 4. Fixture provenance

Every fixture was written by hand for these tests: `test/helpers/b2b-registry-fixtures.js`,
`test/fixtures/b2b/*.html` (see `test/fixtures/b2b/README.md`), and the payloads inline in
`test/b2b-registry-parse-ee-open-data.test.js`.

- No real registry record, organization, person, personal identifier, address or email address appears.
- Nothing was downloaded, scraped or derived from any register, open-data file or website.
- Field names are the registers' documented names, read during Phase 2R; all values are invented.
- Hosts use the reserved `.invalid` TLD, so no fixture can resolve. Identifiers are placeholder digits.

## 5. Coverage recorded as unsupported

`EXPLICITLY_UNSUPPORTED_COVERAGE` states, in code: US state organization register coverage (all fifty
rows are `NOT_ASSESSED`, no state official source has been verified and no state adapter exists; EDGAR
covers only SEC-reporting filers and is never counted as coverage of any state), EU-wide coverage
(BRIS documents no machine interface), UK officer data reuse (licence unresolved), and beneficial
ownership in every jurisdiction (out of scope; no capability, field or model). The Companies House
capability is `ACCESS_RESTRICTED` and no UK parser exists.

**Remaining gap, for the separate official-source feasibility matrix.** Nothing in this phase
establishes, for any state: the issuing agency, the official entity-search or bulk endpoint, whether
automated access is permitted, the identifier format, the entity-type vocabulary, the role vocabulary
and its legal meaning, fees, rate limits, licence and reuse terms, freshness, which person fields are
published, or whether a person listing is characterized as legal representation. Each of those is a
documented fact with a provenance URL and a review date that a row needs before it can leave
`NOT_ASSESSED`. Fifty states is fifty such reviews; this correction delivers the structure that makes
each one recordable, and no state assessment has been performed.

## 6. Still on hold

Persistence, migrations, registry transport, live registry or open-data access, RIK or Companies House
registration, real personal-data ingestion, paid provider calls, campaign execution, sending, merge,
staging activation and deployment all remain unauthorized and untouched. Phase 3b requires separate
authorization.
