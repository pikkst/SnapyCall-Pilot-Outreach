# AI99 Phase 3b-B — B2B Organization Live Discovery Readiness

**Revision 4.** Six corrections in total across three review rounds. Revision 2 bound the lease
token to the server-issued lease, made a cancellation reach the transport, and corrected request
accounting to count real HTTP requests. Revision 3 stopped the call-context signal being
substituted through the transport-dependency seam and closed the paths that could strand the
register. Revision 4 closes the last of them: call-context validation now runs inside the
ownership-protected block. §10 records each finding and what changed. No discovery, parser,
projection, identity, qualification or capability architecture was changed in any revision.

**Status:** implemented and tested. One **Level 2** public-source technical smoke was executed
against an explicitly permitted source and **succeeded**, and was re-executed on revisions 2, 3
and 4.
**Level 3 (the twenty-organization pilot), merge, production deployment, paid execution and
sending remain on HOLD.**

**Baseline:** `main` at `3e0a4da897f3fec25a8fd9f31bdd5b7cf5a5baf8` (PR #221, Phase 3b-A, merged).

**Cost incurred: zero.** Every source reached documents a zero price, and the invocation gate
refuses any source whose price is not a documented `0`. No provider was called.

**Personal data processed: none.** The only source invoked declares no personal-data field
exposure, and an organization-only run refuses any source that does.

---

## 1. The three findings that shaped this phase

Each was established by inspecting the actual repository and the actual sources, not from
documentation.

### 1.1 CONFIRMED OBSERVATION — our own access-policy parser refused the whole Connecticut portal

`robotsPatternMatch` required a rule's path pattern to begin with `/`. A pattern beginning with
`*` was therefore treated as malformed, and because a malformed **selected** rule fails closed,
one such line made every path on that host unfetchable.

`data.ct.gov` serves three of them — `Disallow: */alt$`, `*/alt?`, `*/edit$` — so our gate refused
the entire portal while Connecticut's own policy allows `/resource/`. Verified by reading the live
policy document: before the fix `/resource/n7gp-d28j.json` evaluated to **refused**; after it,
**allowed**, while `*/alt`, `*/edit` and `/api/odata/` are still refused and rules malformed for
any other reason still fail closed.

This was a latent defect in the **B2C** research path too: any site whose policy uses a leading
wildcard was unreadable for reasons that had nothing to do with its policy.

### 1.2 CODE-CONFIRMED CONTRACT — Connecticut is not invocable, and that is correct

`mayInvokeSource()` returned a flat `false` with the note that it "states the rule a transport
would have to satisfy". Phase 3b-B is where a transport exists, so §3 writes the rule out. Applied
to the real catalogue:

| Source | Coverage | Invocable | Organization-only | Why |
| --- | --- | --- | --- | --- |
| **SEC EDGAR REST** | DOCUMENTATION_VERIFIED | **yes** | **yes** | permitted, no contract, no credential, price documented `0`, no personal-data exposure |
| Estonian open data | DOCUMENTATION_VERIFIED | yes | **no** | lawfully invocable, but exposes registry personal data |
| Estonian REST | CONTRACT_REQUIRED | no | no | coverage is itself a contract refusal |
| UK Companies House | ACCESS_RESTRICTED | no | no | coverage is itself an access refusal |
| EU BRIS | NOT_SUPPORTED | no | no | no usable source |
| **All 50 state rows, incl. Connecticut** | NOT_ASSESSED | **no** | no | nothing read; access permission UNKNOWN |

Connecticut's `automatedAccessPermitted` is UNKNOWN and Phase 3b-A recorded that **no official
source states that access is free**. UNKNOWN is not permission, so the fixed access-policy parser
does **not** make Connecticut invocable — and it should not. The directive's instruction for this
case was followed exactly: *"If Connecticut access remains unresolved, do not bypass the
restriction. Demonstrate the organization pipeline using another permitted source."*

### 1.3 CODE-CONFIRMED CONTRACT — no currently permitted source can supply a registry identifier

`NON_IDENTITY_REGISTER_CODES` already records that EDGAR "is a disclosure and filing system; a CIK
is not a state-issued business registry identifier", and `supplementaryOrganizationReference`
exists precisely for it, with `mayEstablishRegistryIdentity: false` and no `organizationRegistryKey`.

So the one source we may lawfully invoke **cannot establish an organization identity**. This is the
real constraint on a twenty-organization pilot, and it is a source-access and legal question rather
than an engineering one: the sources that can issue an identity (the state registers) are the ones
whose access is unresolved.

It is handled honestly rather than worked around — see §4.2. **Nothing in this phase substitutes a
CIK for a registry identifier.**

---

## 2. What was implemented

| File | Status | What it does |
| --- | --- | --- |
| `server/research-public-pages.js` | **modified** | leading-wildcard access-policy rules are matched instead of failing the host closed (§1.1) |
| `server/b2b/registry-capability.ts` | **modified** | `sourceInvocationRefusal()`, `mayInvokeSource()`, `organizationOnlyInvocationPermitted()`, `COVERAGE_STATES_BLOCKING_INVOCATION`, `SOURCE_INVOCATION_REFUSALS` |
| `server/b2b/registry-sec-edgar.ts` | **new, pure** | the EDGAR projection: key allowlist, named exclusions, field contracts, attributes, evidence digest, candidate index reader |
| `server/b2b/registry-organization-qualification.ts` | **new, pure** | versioned qualification, the two separate qualified levels, deterministic dedup keys, run counters |
| `server/b2b-registry-transport.js` | **new, I/O** | the bounded HTTPS JSON transport: capability gate, declared hosts, access policy, pinned DNS, caps, pacing, lease, retry classification, provenance |
| `server/b2b-organization-discovery.js` | **new, I/O** | the bounded run: candidates → independent retrieval → projection → qualification → dedup → the pilot view |
| `test/b2b-organization-discovery.test.js` | **new** | 18 tests, no network |
| `test/b2b-edgar-live-smoke.test.js` | **new** | the Level 2 smoke, skipped unless `B2B_LIVE_SMOKE=1` |
| `test/helpers/b2b-edgar-fixtures.js` | **new** | synthetic payloads and a transport stub |
| `test/ai98-rfc9309-robots.test.js`, `test/b2b-registry-capability.test.js`, `test/b2b-offline-isolation.test.js` | **modified** | regression coverage for §1.1 and §1.2, and the two new modules registered in the closed-layer list |

**No migration, no schema change, no API route, no provider call, no persistence.** §6 explains why.

### 2.1 Where the I/O edge lives, and why it is not in `server/b2b/`

`server/b2b/` is proven pure by a source scan: no module may import `node:https`, touch the
filesystem, or name a provider. That proof is what lets a reviewer read the evidence layer without
hunting for a branch that reaches the network, so it was kept. The transport therefore sits in
`server/` with the other I/O modules, and the two new **pure** modules stay inside the scanned
layer and are registered in its closed module list.

The practical consequence: `registry-sec-edgar.ts` projects a payload a caller already holds, and
every projection test runs with no socket.

### 2.2 What the transport reuses rather than reimplements

The SSRF defences are the existing ones: `isPublicIpv4` for address classification,
`resolvePublicAddress` for the validated-and-pinned lookup, `robotsAllows` for the access policy.
**There is no second SSRF implementation and no second access-policy parser.**

What it adds, because `retrieveCitedPublicPage` accepts only `text/html` and `text/plain` and a
registry speaks JSON: a JSON-only media-type allowlist, its own byte and time bounds, structured
failure classification, and the lease and pacing that `REGISTER_LEASE_TRUST_BOUNDARY` specifies.

### 2.3 The gate is an explicit authorization, not a feature flag

`authorizeRegistryRun()` takes a capability, the hosts the run may reach, a bounded **HTTP
request** count and the **token of a lease the server already issued**. A flag is ambient, and
ambient state is how an unauthorized run happens — so there is no flag here at all. Every
condition is re-checked per request rather than trusted from authorization time, because a run may
span minutes.

The lease implements the accepted contract: issued in-process by `issueRegisterLease()`, keyed by
register **plus contract identity**, fenced so a released holder cannot act, and released on
completion, failure and abort alike.

**The token is checked, not merely carried.** A caller issues the lease, puts that exact token in
its call context, and the run resolves it; an unknown, released or foreign-register token ends the
run before a socket exists. Resolving the token also transfers the release to the run, which
releases it exactly once on every exit path. The issuer owns the lease until a run accepts it, so a
refused authorization releases it rather than stranding the register.

**The request budget is in HTTP requests, not documents.** One document costs two GETs — its
access-policy read and the document itself — so the run reports `policyRequestsIssued`,
`dataRequestsIssued` and `httpRequestsIssued` separately, and the budget is enforced against the
last of the three. A budget that cannot fit both halves refuses before the policy read is spent.

**A cancellation reaches the socket.** The call context's `AbortSignal` is passed to every
transport request and combined with the request's own deadline, so neither displaces the other.
Abort is checked before each request and between candidates, an aborted request is classified
`AMBIGUOUS` and never replayed, and a cancelled run returns `ok: false` with
`failure: "RUN_ABORTED"` and presents no organizations — the stage counts remain for audit.

**Stated limit:** the lease is in-process, so it bounds concurrency within one process and not
across several. A cross-process lease needs shared state that is out of scope here.

---

## 3. The pipeline, and why the candidate source is the issuer's own index

The directive's own boundaries decided this. A model-generated name or URL is not independent
verification; a search snippet is not evidence; and paid calls need separate approval, while every
provider in this repository is paid.

So the candidate list is **the SEC's own company index** — free, documented, robots-allowed, no
personal data, published by the same issuer that serves the per-organization record. A candidate
name is therefore a source-cited fact from the start, and the per-organization request is a
genuinely independent second retrieval rather than a model's guess being confirmed.

```
company index (1 request)  →  candidates, deduplicated by CIK, bounded by the ceiling
      ↓  per candidate, one independent request to the authoritative issuer
submissions payload        →  projection under the accepted field contracts
      ↓
supplementary reference (SEC_CIK) — never an identity
      ↓
versioned qualification + deterministic dedup + provenance
      ↓
the reviewer-facing pilot view
```

**A provider-sourced candidate list is supported and deliberately unused.** `discoverOrganizations`
accepts caller-supplied candidates, so a Tavily or Gemini candidate can be fed in once that
spending is separately approved. It would arrive as a *candidate* and face exactly the same
independent retrieval, projection and qualification as any other — which is the point of the seam.

---

## 4. The acceptance contracts, unweakened

### 4.1 The capability row governs which fields may be published

`fieldSupport` defaults to **NOT_SUPPORTED** for an undeclared key, and EDGAR's row declares four
organization fields. The response carries more than that, and the extra facts are **not** promoted:
the SIC code, the former names and the state of incorporation are recorded as source **attributes**,
outside the field contract, exactly as the Connecticut slice records its own register-specific
columns.

| Response fact | Published as | Status in a real run |
| --- | --- | --- |
| `name` | `organizationName` | VERIFIED_VALUE |
| `addresses.business` | `registeredAddress` | VERIFIED_VALUE (no street line is taken) |
| `entityType` | `legalForm` | VERIFIED_VALUE |
| — (EDGAR publishes no status) | `entityStatus` | **UNAVAILABLE**, never VERIFIED_EMPTY |
| `sic`, `sicDescription` | attribute | not field evidence |
| `stateOfIncorporation` | attribute (`stateOfIncorporationHint`) | not an identity |
| `formerNames` | attribute (count only) | `alternativeNames` stays NOT_SUPPORTED |
| `website`, `investorWebsite` | **nothing** | excluded by policy; the field is NOT_SUPPORTED |
| `filings`, `ein`, `phones`, `tickers`, … | **nothing** | named exclusions with reasons |

A pinned test asserts that none of the excluded values appears anywhere in a projection.

### 4.2 Two qualified levels, because the identity question is real

| Outcome | Means |
| --- | --- |
| `QUALIFIED_ORGANIZATION_EVIDENCE` | an identity-bearing register issued an identifier; mergeable under `organizationRegistryKey`. **Unreachable from any currently permitted source.** |
| `QUALIFIED_SUPPLEMENTARY_EVIDENCE` | verified name and complete provenance from the authoritative issuer, but **no registry identifier**. The ceiling for EDGAR. |
| `REVIEW_REQUIRED` | ambiguity a machine must not resolve: a duplicate whose evidence disagrees, or two references sharing a name. |
| `REJECTED` | missing or unusable evidence, or broken provenance. |

This follows the AGENTS.md §4.5 discipline that acceptance levels are separate. The qualifier is
**source-independent**, so the Connecticut adapter will need no second qualifier when its access is
authorized — only an entry carrying an identity instead of a reference.

`organizationDiscoveryAuthorizesContact()` is a constant `false`: discovering an organization is
not permission to contact anyone at it.

### 4.3 Deduplication is deterministic and never name-keyed

The dedup key is derived from the identity axis the source can actually establish —
register + issued identifier where one exists, register + reference digest where it does not — with
the axis itself in the preimage, so **an EDGAR reference can never deduplicate against a state
registry record**. It is deliberately not derived from the name: two organizations may share one,
and one organization may be renamed.

Duplicates are **counted, not hidden**. An exact re-observation is counted and contributes nothing
further; the same organization with *different* evidence is `REVIEW_REQUIRED`, because one of the
two observations is wrong and a machine must not choose.

---

## 5. Level 2 smoke — the real-source evidence

**CONFIRMED OBSERVATION.** Executed from the owner's Windows development machine on **2026-12-06**,
local environment, no staging and no production involved.

| | |
| --- | --- |
| Source | SEC EDGAR, `www.sec.gov` (company index) and `data.sec.gov` (submissions) |
| Access basis | `automatedAccessPermitted: true`, no contract, no credential, documented price `0`; access policy read and honoured per request |
| HTTP requests | **8** — four documents (the index plus three organizations), each preceded by its own access-policy read. Two GETs per document is what the source actually served; revision 1 reported `4`, which was the document count. |
| Cost | **zero** |
| Personal data | **none**; the capability declares no personal-data exposure |
| Organizations retrieved | **3 / 3 requested** |
| Normalized / projected | **3** |
| Qualified | **3**, all `QUALIFIED_SUPPLEMENTARY_EVIDENCE` |
| Deduplicated | **3 distinct** dedup keys, 0 duplicates |
| Rejected / review | 0 / 0 |
| Reason counts | `REGISTRY_IDENTITY_NOT_ESTABLISHED: 3` — the honest and only reason |

Funnel, with every stage's own denominator:

```
candidatesOffered 3 → considered 3 → recordsRequested 3 → retrieved 3
  → projected 3 → qualified 3 ; duplicates 0 ; rejected 0 ; review 0
  → policyRequestsIssued 4 ; dataRequestsIssued 4 ; httpRequestsIssued 8
```

One projected organization, as a reviewer sees it (a real, public US filer):

```
organizationName          "Apple Inc."                (VERIFIED_VALUE)
jurisdiction              "US"
registryIdentifier        { unresolved: "UNRESOLVED_NO_IDENTITY_BEARING_SOURCE" }
supplementaryReference    { kind: "SEC_CIK", value: "0000320193",
                            mayEstablishRegistryIdentity: false }
organizationType          { code: "operating" }
registrationStatus        { unavailable: "UNAVAILABLE" }
registeredAddress         region "CA", locality "CUPERTINO", postalCode "95014", street null
verifiedOfficialWebsite   { unavailable: "NOT_SUPPORTED_BY_SOURCE" }
sourceUrl                 https://data.sec.gov/submissions/CIK0000320193.json
retrievedAt               2026-12-06T21:38:02.529Z
responseContentDigest     ca5b426d…1db780a
evidenceDigest            b75bbf45…bb5c4364
qualificationOutcome      QUALIFIED_SUPPLEMENTARY_EVIDENCE
registryIdentified        false
```

**Reproducible from committed code**, and skipped by default so CI never contacts a third party:

```powershell
$env:B2B_LIVE_SMOKE = "1"; node --test test/b2b-edgar-live-smoke.test.js
```

Three access-policy documents were also read (`data.ct.gov`, `www.sec.gov`, `data.sec.gov`), which
is the prerequisite for any fetch rather than data collection. **No Connecticut dataset row was
requested at any point.**

---

## 6. Existing application integration (directive §3.D)

**CONFIRMED OBSERVATION.** There is no B2B organization model, no B2B persistence and no B2B API
route in the repository. `prisma/schema.prisma` has 33 models and the only `organizationName` field
belongs to `PartnerUser`, a partner-profile field unrelated to this work. `server/index.js` carries
no B2B route.

Consequences, stated rather than assumed closed:

- **No migration was introduced.** A bounded run that returns values to its caller does not need
  persistence, and the directive is explicit that a migration must not be added unless persistence
  genuinely requires it.
- **The run's authorization boundary is the validated call context** — workspace, owner, approval,
  register lease token and a canonical observation time, all required. A pinned test asserts each.
- **Transactional membership revalidation is NOT implemented in this phase**, because it belongs to
  the route that would call the run, and no such route exists. This is a real gap for a persisted
  pilot and is listed in §8.
- **Idempotency** is addressed at the level this phase has: `organizationRunDigest()` derives a run
  identity from approval + workspace + source + candidate set, and a repeated run produces identical
  evidence digests, dedup keys and counters (pinned test).
- **Existing B2C behaviour and API compatibility are unchanged.** The one shared-module change is
  the access-policy fix in §1.1, which only ever makes a host's real policy readable instead of
  refusing the host wholesale, and which still refuses every path the policy names.

---

## 7. Validation

| Command | Result |
| --- | --- |
| `npm run typecheck` | **pass** (both `tsconfig.json` and `tsconfig.b2b.json`) |
| `npm run check` | **pass** |
| `npm run db:validate` | **pass** — schema valid, and no schema change was made |
| `npm test` | **1340 tests, 1263 pass, 3 fail, 74 skipped** — all three failures pre-existing |
| `npm run build` | **pass** (the chunk-size warning is pre-existing) |
| `npm run db:deploy` | **not run.** No migration, and the gate requires a verified disposable database |
| `node --test test/b2b-*.test.js` | **293 pass, 0 fail, 1 skipped** (the skipped one is the live smoke, run separately below) |
| `B2B_LIVE_SMOKE=1 node --test test/b2b-edgar-live-smoke.test.js` | **pass** (§5), re-run on revision 2 with a real server-issued lease and the corrected HTTP count, and again on revisions 3 and 4 |
| `git diff --check` | clean |

The three failing tests — `renewed Gemini discovery still requires account gate and a matching new
approval`, `enabled monitoring without a database fails closed` and `enqueue CLI refuses enabled
execution without explicit DB config` — are the pre-existing Prisma/`.env` environment-loading
issue, previously confirmed to fail identically on a clean baseline, and none of the three files
imports the B2B layer.

### 7.1 Required test coverage (directive §5)

| Required | Covered by |
| --- | --- |
| Valid organization records | `a valid submissions payload projects into an organization` |
| Invalid and malformed source responses | `a malformed payload is refused whole` (19 cases, each with its own bounded code) |
| Canonical identity normalization | `a CIK normalizes and never becomes an identity` |
| Duplicate organizations | `duplicates are counted, not hidden` |
| Conflicting registry identifiers | `a response for another organization is refused` (CIK mismatch), `two references sharing a name need review` |
| Ambiguous domains | `no website is ever accepted from this source` — no domain is admitted from EDGAR, so the ambiguity cannot arise |
| Pagination and repeated cursors | `the candidate index is bounded and collapses tickers` (a repeated CIK collapses to one candidate); Connecticut's keyset pagination remains covered by its own suite |
| Unexpected response columns | `keys outside the projection are never read` |
| SSRF and unsafe redirects | `a private address and a redirect are refused` (10 address ranges, IPv6-only, redirect, path traversal, undeclared host) |
| Robots/access-policy refusal | `the access policy is read first and obeyed` (refused, allowed-with-leading-wildcard, unreadable) |
| Timeout and retry classification | `failures carry a retry class` (every code in the bounded vocabulary) |
| Workspace isolation | `a run requires an authorized call context` |
| Revoked membership | same test, which also pins the documented gap (§6) |
| Concurrent duplicate discovery | `a run must present a live server-issued lease` (no second lease is issued while one is held; a stale holder is fenced at the request) |
| Idempotent retries | `the same request has the same identity and result` |
| Missing provenance | `an organization without provenance cannot qualify` (10 cases) |
| Unverified organization websites | `no website is ever accepted from this source` |
| **Lease authorization (revision 2)** | `a run must present a live server-issued lease` (7 refused token classes incl. a foreign register and a foreign contract version), `a run without a live lease makes no request` (made-up, released and foreign tokens each issue zero GETs; the live one is released exactly once) |
| **Cancellation (revision 2)** | `a cancelled run stops and releases its lease once` — aborted before the run, during the access-policy request, during the document request and between candidates; each asserts the signal reached the request function, that no further GET was issued, and that exactly that lease was released |
| **HTTP request accounting (revision 2)** | `the request budget counts every HTTP request` (a budget of one buys nothing and spends nothing; a budget of two buys exactly one document), `the reported HTTP count is the traffic the source saw` (the reported count equals the stub's own call log) |
| **Signal authority (revision 3)** | `the call-context signal cannot be substituted` — a decoy signal passed through the options cannot keep a cancelled run alive, and an already-aborted foreign signal cannot cancel a healthy one; the test inspects the signal object the request function actually received |
| **Lease ownership (revision 3)** | `no path past the lease transfer strands the register` (unreadable index, empty index, a thrown error, a foreign lease left untouched, then a later run that succeeds), plus the two refusal paths in `a non-invocable source is refused before any request` |
| **Context validation under ownership (revision 4)** | `a run requires an authorized call context` — five rejected contexts each held with a real lease (missing `workspaceId`, `ownerId`, `approvalId`, a non-canonical `observedAt`, a missing `AbortSignal`), each asserting the throw, zero requests and the accepted lease released; four unresolvable-token contexts refused with `LEASE_NOT_HELD`; an unknown token plus a malformed context leaving an incumbent lease live; then a later run that acquires, completes and releases |

All existing AI98 and AI99 regression tests are retained, and two Phase 3a assertions changed
deliberately with the contract (§1.2, and the closed-layer module list).

---

## 8. Remaining steps before a twenty-organization pilot

In the order they block.

1. **Decide what a pilot organization must carry.** A run against the only permitted source today
   yields a verified name, type, address and full provenance, with the registry identifier,
   registration status and official website explicitly unresolved. If a registry identifier is
   required, the pilot cannot proceed from EDGAR at all, and step 2 is the gate.
2. **Resolve one state register's access** — Connecticut is the furthest along and needs its
   `automatedAccessPermitted` established from the operator's own terms. The drafted operator
   inquiry is still unsent and needs Founder authorization. Only this unblocks
   `QUALIFIED_ORGANIZATION_EVIDENCE`.
3. **PD-GATE-01 … PD-GATE-04** remain open, as do the Connecticut data-broker question, P.A. 26-64
   §7(b), the GDPR Article 14 obligations and Estonia ECA §103¹.
4. **Decide whether the pilot's results must persist.** If yes: a reviewed migration with
   clean-start and upgrade verification, plus the transactional membership revalidation and the API
   route that §6 records as absent.
5. **Founder approval for Level 3**, which is separate from everything above.

## 9. What this phase does not change

No person discovery, no personal email collection, no email verification, no sending, no campaign
path, no B2C pipeline change, no provider switch, no paid execution, no production deployment, no
shared staging data, and no legal restriction bypassed. Connecticut remains structurally
non-invocable until its access is established.

**Merge, Level 3, production deployment, paid execution and sending remain on HOLD.**

---

## 10. The six corrections (revisions 2, 3 and 4)

Each finding is stated as the reviewer found it, then what the code now does. §10.1–10.3 are
revision 2, §10.4–10.5 revision 3, §10.6 revision 4. All six were local; no architecture changed,
and no acceptance or evidence contract was weakened.

### 10.1 P1 — the call context's lease token proved nothing

**Finding.** `validateCallContext()` checked that `registerLeaseToken` was present and well formed,
and `authorizeRegistryRun()` then minted a *new* server-side lease without ever comparing it to the
token the context carried. The trust boundary described a check that was not being made: any string
of the right shape passed, and the Level 2 smoke duly passed the invented `lease-live-smoke`.

**Correction.** `issueRegisterLease()` mints the lease server-side with an unguessable random token
and returns it; `resolveRegisterLease()` fail-closes on every axis a stale or foreign token differs
on — not a string, implausible length, never issued, already released, issued for another register,
issued for another contract version. `authorizeRegistryRun()` now *requires* `leaseToken` and
resolves it instead of minting, and `discoverOrganizations()` resolves `ctx.registerLeaseToken`
before anything is spent. `fetchRegistryJson()` re-resolves the token per request and checks the
fence and record identity, so a holder whose lease was released mid-run is fenced out before the
socket. The live smoke now issues its lease and carries that exact token.

**Residual limit, restated:** the lease is in-process. It is an authorization and a concurrency
bound, not a cross-process mutex.

### 10.2 P1 — a cancellation could not reach a request in flight

**Finding.** `discoverOrganizations()` validated `ctx.signal` and then never passed it to
`fetchRegistryJson()`, so a user's or an upper orchestrator's cancellation could not abort an
active network request, and the candidate loop could keep working after the initiating process was
cancelled.

**Correction.** The signal is threaded into every transport call. Abort is checked before each
request, again before the document request after the policy read and its pacing wait, and once per
candidate in the loop — so a cancellation during projection or qualification stops the *next*
retrieval rather than letting the run walk the list. In the socket layer the caller's signal is
combined with the request's own deadline via `AbortSignal.any`, so neither displaces the other: a
caller can still cancel, and a hung request is still bounded. An aborted request is classified
`AMBIGUOUS` and is never replayed. A cancelled run returns `ok: false`,
`failure: "RUN_ABORTED"` and presents no organizations, keeping its stage counts for audit, and
releases the lease exactly once on that path like any other.

### 10.3 P2 — the request counter was not counting HTTP requests

**Finding.** `fetchRegistryJson()` makes two HTTP GETs per document — `/robots.txt` and then the
document — but only the second was counted. The reported "4 requests" in revision 1 was in fact
**8** real GETs, so the metric and the `maxRequests` authorization understated real traffic by half,
which matters for rate limits, audit and any later cost accounting.

**Correction.** The lease carries `policyRequestsIssued`, `dataRequestsIssued` and
`httpRequestsIssued`; the budget is declared as `maxHttpRequests` and enforced against the real
HTTP count, requiring room for **both** halves before a policy read is spent — so a run can never
end mid-request with the policy read gone and nothing to show. A discovery run authorizes
`(ceiling + 1) * 2`. All three counters are reported in the funnel, read from the lease rather than
from the last response, and the old single `requestsIssued` field is gone rather than redefined.
§5's smoke row and funnel now state **8**, and a regression test compares the reported count with
the stub transport's own call log instead of with itself.

### 10.4 P1 (revision 3) — the authoritative signal could be substituted

**Finding.** `const transport = { signal: ctx.signal, ...transportOptions }` spread the options
*after* the signal, so a `transportOptions.signal` silently replaced the call context's. A caller —
or a test — could hand the transport a signal that never aborts and disable the cancellation path
that revision 2 had just installed, while every abort check in the orchestration still appeared to
pass.

**Correction.** `transportOptions` is the test-dependency seam — the DNS resolver, the request
function, the clock, the sleeper — and it is now kept separate from authorization: any `signal` in
it is **deleted**, not merged, and `ctx.signal` is applied last. The transport therefore only ever
receives the call context's own signal. Asserted in both directions: a decoy that never aborts
cannot keep a cancelled run alive, and an already-aborted foreign signal cannot cancel a run whose
context was never cancelled. The test inspects the signal object the request function actually
received rather than only the run's outcome.

### 10.5 P2 (revision 3) — an early return could strand the accepted lease

**Finding.** The source-invocability and organization-only refusals returned *before*
`resolveRegisterLease()`, so on those paths the run never accepted the lease and never released it.
The issuer was left holding a lease with no signal that it could let go, and because the lease is
keyed by register plus contract identity, the register stayed occupied for the life of the process:
one refused run would block every later run against that source.

**Correction.** The lease is resolved **first**, immediately after the call context is validated,
and every path from that point on — refused source, organization-only refusal, cancellation,
refused authorization, unreadable or empty index, a thrown error, normal completion — is inside the
single `try/finally` that releases it, exactly once. Resolving opens nothing, so the source
refusals still happen before a host is declared, a policy is read or a socket exists; only the
ownership moved. Two rules are preserved explicitly:

- **A foreign lease is never released.** If the token names no live lease *for this capability*,
  the run refuses and releases nothing. A test presents another register's live token, confirms the
  refusal, and confirms that register's lease is still live afterwards — a refusal must not become
  a way to free someone else's register.
- **The issuer owns the lease until a run accepts it.** A refused `authorizeRegistryRun()` releases
  the lease rather than stranding the register, and the test helper does the same.

The final case of the ownership test is the load-bearing one: after the unreadable index, the empty
index and the thrown error, a further run acquires a lease and completes. A stranded lease would
make that impossible, so the earlier assertions cannot pass vacuously.

**Observed, out of scope:** a malformed `candidates` argument (a non-array) throws a `TypeError`
out of the run rather than being refused with a bounded reason code. The lease is still released on
that path, which is what this correction had to guarantee, and the test pins it. Turning it into a
validated refusal would add a reason code, so it is left for a separate decision.

### 10.6 P2 (revision 4) — validation could throw before ownership was accepted

**Finding.** `validateCallContext(ctx)` was the first statement in the run, executing *before* the
lease was resolved. A caller holding a perfectly good server-issued lease but passing a malformed
context — no workspace, no approval, a non-canonical `observedAt`, no `AbortSignal` — threw straight
past the transfer, so the run never accepted the lease and never released it. Since the lease is
keyed by register plus contract identity, one such call left the register occupied for the life of
the process: the same stranding revision 3 closed for returns was still open for throws.

**Correction.** The order is now: inspect, resolve, transfer, then validate.

1. `presentedLeaseToken(ctx)` reads one optional property off the context and returns a string or
   nothing. It is deliberately the narrowest read in the file — not an object, no token; a property
   getter that throws, no token — because something has to reach the token before validation and
   that something must be incapable of either throwing or accepting anything.
2. `resolveRegisterLease()` must match it to a live lease **for this exact capability**. If it does
   not, the run refuses with `LEASE_NOT_HELD` and releases nothing, because it owns nothing.
3. Ownership is accepted only on that match, and only then does anything that can fail begin.
4. `validateCallContext(ctx)` runs as the first statement *inside* the `try`, so it still throws —
   a malformed context is a caller error, not a run outcome — but the `finally` releases the
   accepted lease exactly once on the way out. Validation still precedes every source access:
   each rejected-context test asserts zero HTTP requests.
5. An unknown or foreign lease is still never released. A test has an incumbent legitimately
   holding the register's lease while an intruder arrives with a made-up token *and* a broken
   context, and asserts the incumbent's lease is still live afterwards.

**One consequence, stated plainly.** A context that presents no resolvable token — a missing token,
a made-up token, `null`, or something that is not an object at all — is now refused with
`LEASE_NOT_HELD` *before* validation, so a caller who previously received a thrown validation error
for a malformed context receives a refusal result instead unless it holds a lease. Both outcomes are
fail-closed and neither consults the source; with a lease in hand, a malformed context throws
exactly as it always did. The alternative — validating first — is the defect being fixed, and
validating twice would mean deciding which copy is authoritative. Both behaviours are pinned by
tests so the boundary is visible rather than incidental.

### 10.7 Not done, deliberately

The fourth finding — that the candidate source is the issuer's index rather than a commercial
target group — is **next phase**, as the review directed. No new API, no Prisma migration and no
provider integration was started. The `candidates` parameter is the existing seam a controlled or
ICP-targeted list arrives through, and using a paid provider to build one remains a separate
decision.
