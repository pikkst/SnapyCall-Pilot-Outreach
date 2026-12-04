# AI99 Phase 3a — deterministic offline registry contract layer

**Status:** implementation plus the bounded US-jurisdiction correction, submitted for CTO review. Offline only.
**Scope authority:** the USA-first, all-fifty-state architecture accepted 2026-12-04
([Phase 2R feasibility report](AI99_PHASE2R_REGISTRY_FEASIBILITY.md) §17, §16.2 corrections and §16.3
authorization; [organization architecture proposal](AI99_B2B_ORGANIZATION_ARCHITECTURE_PROPOSAL.md) §13;
[architecture decision record](AI99_B2B_ARCHITECTURE_DECISION_RECORD.md) §8).

This layer is types, pure functions and deterministic tests. It performs no I/O, holds no state,
touches no database, and is not wired into any route, worker or campaign. Nothing in it can make a
network request: no module takes a URL, path, stream or client parameter.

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

All seven remain in force after the US correction; §3 lists the invariants a reviewer can check, and
the full suite (182 tests) includes the pre-existing Estonian, UK and §16.2 regression tests unchanged
in intent.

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
- `test/b2b-offline-isolation.test.js` scans all 4,069 code lines of the sixteen modules: the only
  runtime import anywhere is `node:crypto`, every other import is a sibling `./x.ts`, and no module
  contains `fetch(`, `require(`, `import(`, a filesystem call, `process.env`, a Prisma/database,
  provider, HTTP-client, Express or campaign/sending reference.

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
