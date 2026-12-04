# AI99 Phase 3a — deterministic offline registry contract layer

**Status:** implementation submitted for CTO review. Offline only.
**Baseline / accepted architecture HEAD:** `5cbd64bf111a16a2a153e0561fe99ccdafb3810c`.
**Scope authority:** [Phase 2R feasibility report](AI99_PHASE2R_REGISTRY_FEASIBILITY.md) §16.2 corrections and
§16.3 authorization; [organization architecture proposal](AI99_B2B_ORGANIZATION_ARCHITECTURE_PROPOSAL.md);
[architecture decision record](AI99_B2B_ARCHITECTURE_DECISION_RECORD.md).

This layer is types, pure functions and deterministic tests. It performs no I/O, holds no state,
touches no database, and is not wired into any route, worker or campaign. Nothing in it can make a
network request: no module takes a URL, path, stream or client parameter.

## 1. Modules

| Module | Slice | Contract |
| --- | --- | --- |
| `server/b2b/registry-canonical.ts` | 2 | Length-prefixed canonical serialization, domain-separated SHA-256 digests, text and timestamp validators |
| `server/b2b/registry-field.ts` | 1 | `FieldStatus`, `FieldProvenance`, discriminated-union `RegistryField<T>`, `RegistryCollection<T>`, folded collection digests |
| `server/b2b/registry-observation.ts` | 1 / §16.2 #4 | Append-only `ObservedField<T>` and `ObservedCollection<T>` envelopes |
| `server/b2b/registry-identity.ts` | 2 | Per-register identifier normalization, `organizationRegistryKey` |
| `server/b2b/registry-capability.ts` | 3 | `CapabilitySupport` vocabulary, capability declaration, freshness verdict, capability digest |
| `server/b2b/registry-capability-catalogue.ts` | 3 | The five versioned capability records and explicitly unsupported coverage |
| `server/b2b/registry-record.ts` | 4 | `NormalizedRegistryRecord`, `LegalRepresentativeRecord`, value objects, record digest, refresh |
| `server/b2b/registry-adapter.ts` | 4 / §16.2 #3, #6 | Read-only adapter contract, search criteria, call context, lease trust boundary |
| `server/b2b/registry-identity-mapping.ts` | 5 | Cross-register mapping evidence, collision classification, unregistered references |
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
- No readiness state asserts production usability, by construction.

## 4. Fixture provenance

Every fixture was written by hand for these tests: `test/helpers/b2b-registry-fixtures.js`,
`test/fixtures/b2b/*.html` (see `test/fixtures/b2b/README.md`), and the payloads inline in
`test/b2b-registry-parse-ee-open-data.test.js`.

- No real registry record, organization, person, personal identifier, address or email address appears.
- Nothing was downloaded, scraped or derived from any register, open-data file or website.
- Field names are the registers' documented names, read during Phase 2R; all values are invented.
- Hosts use the reserved `.invalid` TLD, so no fixture can resolve. Identifiers are placeholder digits.

## 5. Coverage recorded as unsupported

`EXPLICITLY_UNSUPPORTED_COVERAGE` states, in code: US organization register coverage (EDGAR covers only
SEC-reporting filers; state registers are not integrated), EU-wide coverage (BRIS documents no machine
interface), UK officer data reuse (licence unresolved), and beneficial ownership in every jurisdiction
(out of scope; no capability, field or model). The UK capability is
`BLOCKED_PENDING_LEGAL_REVIEW` and no UK parser exists.

## 6. Still on hold

Persistence, migrations, registry transport, live registry or open-data access, RIK or Companies House
registration, real personal-data ingestion, paid provider calls, campaign execution, sending, merge,
staging activation and deployment all remain unauthorized and untouched. Phase 3b requires separate
authorization.
