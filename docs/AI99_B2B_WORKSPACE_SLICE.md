# AI99 — B2B organization workspace: first production vertical slice

Status: **IMPLEMENTED, AWAITING CTO REVIEW**, 2026-12-07. Flag-gated off by default; no migration applied to any shared or deployed database; no staging smoke run. Directive: AI99 B2B Workspace Implementation, [issue #225](https://github.com/pikkst/SnapyCall-Pilot-Outreach/issues/225). Branch `ai99/b2b-workspace-slice`. Migration `20261207120000_ai99_b2b_organization_discovery`.

This document describes what the slice does, what it deliberately refuses to do, and what a reviewer must decide separately. It is not a claim that anything is deployed.

## 1. What a partner can do

One new left-sidebar entry, `B2B`, in the **existing** partner application shell. It opens the B2B workspace in the same main content area every other tab uses. There is no second sidebar, no second application shell, and no change to any B2C navigation, route or workflow.

The workspace has the five directed sections:

| Section | What it shows |
| --- | --- |
| Overview | Campaign statistics, source coverage (including every source that is **not** invocable and why), recent activity |
| Company Discovery | The company-name search that creates and runs a campaign |
| Campaigns | Previous and in-flight searches, with their status and funnel |
| Results | Discovered organizations with their evidence, provenance and digests |
| Decision Makers | Visible, disabled, and stating why it is unavailable |

A search creates a campaign, runs it against the SEC EDGAR REST index, persists what it observed, and the results survive a reload. **Initial execution limit: 3 organizations per run**, enforced in the request contract, in the campaign row, and by a database CHECK constraint.

## 2. Result quality and the identity ceiling

Each stored organization carries: published name, entity type, registered address where the source supplies one, registration status, the SEC CIK **as a supplementary reference**, the exact source URL, the observation timestamp, an evidence qualification outcome, provenance and a response content digest, and an explicit registry-identifier status.

**The ceiling is `QUALIFIED_SUPPLEMENTARY_EVIDENCE`.** SEC EDGAR is not a business register. A CIK is a filer identifier, not a state registry identity, so:

- `supplementaryReferenceKind = "SEC_CIK"`, `supplementaryMayEstablishIdentity = false`;
- `registryIdentifier IS NULL`, `registryIdentified = false`, `registryIdentifierStatus = "UNRESOLVED_NO_IDENTITY_BEARING_SOURCE"`;
- the screen labels it "Supplementary reference (SEC_CIK)" and states "Not established" on the registry-identity line.

This is enforced in **three independent places**, so no single mistake can promote it:

1. **Application** — `b2bObservationRow` in `server/b2b-organization-campaign.js` throws `SUPPLEMENTARY_REFERENCE_NOT_AN_IDENTITY` rather than build such a row.
2. **Wire** — `publicB2bOrganization` nests the value under `supplementaryReference` with `mayEstablishRegistryIdentity` on every response.
3. **Database** — `B2bOrganizationObservation_supplementary_identity_check` rejects the INSERT outright.

A field the source did not answer is never blank. Every value passes through `b2bField` in `src/b2b-workspace.js`, which substitutes the register's own reason in words ("the source does not publish this", "we did not obtain one", and so on). A blank cell reads as "no value" when the honest answer is "we did not obtain one", so there are none.

An uninstrumented funnel stage is reported as `unknown`, never `0`. `b2bFunnelRows` returns `{ measured: false, count: null }` for an absent counter; a real zero is still a measurement and is shown as one.

## 3. Backend

### Modules

| Module | Responsibility |
| --- | --- |
| `server/b2b/registry-organization-query.ts` | NEW pure layer: the company-name query contract — the shared normalization plus the digest, and conjunctive token-prefix matching over candidate names |
| `server/b2b/registry-text.ts` | NEW pure layer: the free-text fold (`comparableText`), moved out of the digesting module so it carries no `node:crypto`; `registry-canonical.ts` re-exports it, so all sixteen existing callers are unchanged |
| `server/b2b/registry-organization-query-text.ts` | NEW pure layer: the **whole** query normalization — every bound, every refusal, the canonical form — with no digest, so the browser reads its comparison form out of the server's own normalization |
| `server/b2b/registry-sec-edgar.ts` | EDITED: `parseSecEdgarCandidateIndex` takes an optional `selects` predicate and reports `filtered` separately from `skipped` |
| `server/b2b-organization-discovery.js` | EDITED: accepts `selectsCandidate`, records `candidatesFilteredByQuery`, folds a `queryDigest` into the run digest |
| `server/b2b-organization-campaign.js` | NEW: campaign contract, request normalization, idempotent create, lease claim/commit/abandon, bounded funnel and reason counts, wire shapes, source coverage |
| `server/b2b-organization-run.js` | NEW: the only place the pure discovery run meets the database |
| `server/index.js` | EDITED: six flag-gated, tenant-scoped routes |
| `src/b2b-workspace.js` + `.d.ts` | NEW: the browser-side view contract, plain JS so it is Node-testable |
| `web/b2b-workspace.tsx` | NEW: the one screen |
| `web/main.tsx` | EDITED: one tab, one label, one mount, one exclusion — four surgical edits |

`server/b2b/` remains a closed, source-scanned pure layer: no transport, no filesystem, no `process.env`, no campaign or persistence concern. `test/b2b-offline-isolation.test.js` enforces that and now covers 26 modules.

### API

All six routes are gated on `B2B_ORGANIZATION_DISCOVERY_ENABLED === "true"` (503 `B2B_DISCOVERY_DISABLED` otherwise) and carry the existing `candidateReadScope` tenant middleware. Writes additionally carry `requireOrigin` and a dedicated 4/min `b2bRunLimiter`.

```text
GET  /api/b2b/overview
POST /api/b2b/campaigns                    (create + run)
POST /api/b2b/campaigns/:id/retry
GET  /api/b2b/campaigns
GET  /api/b2b/campaigns/:id
GET  /api/b2b/campaigns/:id/organizations
```

Every handler resolves `b2bWorkspaceScope` before touching the database, and that scope re-asserts the workspace named in the query against the middleware's resolved scope (403 `WORKSPACE_SCOPE_MISMATCH`). Every response echoes `workspaceId`, which is what lets a client that switched workspaces discard a stale answer.

### Idempotency, leases and retry

- **Create** is idempotent on `(workspaceId, ownerId, idempotencyKey)`. The `Partner` row is locked `FOR UPDATE` **before** the lookup, so two concurrent submissions of the same key produce one campaign. A key reused with a different query, ceiling or register is a 409 `B2B_IDEMPOTENCY_CONFLICT`, never a silent replay.
- **Two distinct leases.** The *register lease* is in-process and serializes one source's documented rate limit. The *campaign lease* is a database row (`runLeaseToken`/`runLeaseUntil`) that fences one attempt across processes; the commit is `updateMany` on the token and reports `LEASE_NOT_HELD` rather than overwriting a newer attempt's work.
- **Attempts are bounded** at `MAX_B2B_RUN_ATTEMPTS = 3`, then `ATTEMPTS_EXHAUSTED`.
- **An `AMBIGUOUS` outcome is never replayed automatically.** A run that threw — where it is not known whether the source was reached — is recorded as `AMBIGUOUS` with nothing stored, and the screen says exactly that rather than reporting an empty result.
- The campaign's stored query text is re-normalized at run time and its digest compared; a changed query contract refuses with 409 `B2B_QUERY_CONTRACT_CHANGED` rather than running a query the stored digest does not describe.

### The browser's pending key is bound to its query

Because a key is bound server-side to the query digest it was first seen with, a key is only reusable for *that* query. The workspace therefore remembers **which logical query** its pending key identifies, and reuses it only for that one:

- a submission that fails keeps its key, so retrying cannot start a second bounded run against the source;
- editing the search box to a different query gets a new key, because the old one belongs to the old query;
- retyping the same name with different spacing, case or punctuation is the *same* logical query, so it reuses the key and does not open a second campaign;
- a successful submission clears the key, and a workspace switch clears it with everything else.

A **bounded set** of at most `MAX_B2B_PENDING_SUBMISSIONS` pairs, not one slot. One slot was not enough: a partner who tried A, then B, then returned to A found A's key overwritten, minted a third key and opened a **duplicate campaign** for a search that already had one — and real partners do exactly that. Beyond the bound the oldest unresolved search is forgotten, which costs at most one extra campaign for a search nobody has returned to in eight attempts, and never a conflict.

Equality is decided by the server's own normalization, not a rule that resembles it: `registry-organization-query-text.ts` owns every bound, every refusal and the canonical form, and `normalizeOrganizationQuery` adds only the digest. The browser therefore reads its comparison form out of the same function the server normalizes with, so agreement is **structural** and no bound can be restated slightly differently on one side. An earlier version did restate them and got it wrong — it bounded the minimum length of the *canonical* form where the server bounds the *text*, so `"a-"` (accepted, canonical `"a"`) was called uncomparable and its retry minted a new key. `test/b2b-organization-query.test.js` asserts the agreement directly against `normalizeOrganizationQuery`.

Without this binding, a partner whose search failed and who then edited the query sent the old key with the new query and received `409 B2B_IDEMPOTENCY_CONFLICT` for a search they were entitled to run, with no way to clear it short of reloading. `test/b2b-workspace-submission.test.js` reproduces **both** superseded lifecycles as regression anchors — the unbound key that conflicted, and the single slot that duplicated — and drives every scenario through one running pending value, the way the component's ref behaves, rather than handing each step a snapshot the component would no longer hold.

### Membership

`lockActiveWorkspaceMembership(tx, …)` (`SELECT … FOR UPDATE`) runs **inside** the writing transaction, so a revocation cannot commit between authorization and the write. A revoked member's campaign stays `QUEUED` at attempt 0.

## 4. Data protection and observability

- The audit row written on campaign creation carries the **query digest only**, never the query text. The integration test asserts no audit row contains the fixture name or the source host.
- Funnel and reason counts are bounded allowlisted non-negative integers (`B2B_FUNNEL_KEYS`, `B2B_REASON_CODES`); an unknown key is dropped rather than stored.
- No personal data is collected, stored, logged or rendered. The screen reads no email, mailbox, phone or person field; `test/b2b-workspace-ui-contract.test.js` scans for those in code positions and fails on any.
- The CI artifact contains schema shape and constraint names only.

## 5. What this slice explicitly does not do

Per the directive's restrictions, and visible on the wire as `contactCollectionAuthorized: false` and `sendingEnabled: false`:

- **No paid calls.** No Tavily, no Gemini, no provider spend, no budget reservation. The only network destination is the SEC EDGAR REST index, which the capability catalogue records as non-blocking, documented, contract-free, credential-free and `monetaryCostCentsPerCall === 0`.
- **No Level 3 and no 20-organization pilot.** The ceiling is 3, including in the database.
- **No state-register access.** `b2bSourceCoverage()` reports all 50 state registers as `invocable: 0` with `COVERAGE_BLOCKS_INVOCATION`, and says so on screen.
- **No decision-maker discovery and no personal contact collection.** `decisionMakerDiscovery.available = false`, reason `NO_PERMITTED_SOURCE_FOR_REGISTERED_PERSONS`.
- **No B2C architecture change.** Four edits to `web/main.tsx`, additive changes to `server/index.js`, two new tables and one new relation field. No B2C table, route, contract or job is altered.
- **Acceptance is not sending.** `QUALIFIED_SUPPLEMENTARY_EVIDENCE` is not `CONTACT_ACCEPTED` and not `SEND_ELIGIBLE`. Discovering an organization is not permission to contact anyone at it, and the screen says so.

## 6. Database

Migration `20261207120000_ai99_b2b_organization_discovery` is additive only and wrapped in a single transaction with `lock_timeout = '5s'` and `statement_timeout = '60s'`. It adds two tables and alters no existing one. The table, index and FK DDL is exactly `prisma migrate diff` output; the CHECK constraints are added on top.

`B2bDiscoveryCampaign` — status, retry class, bounds (`maxOrganizations BETWEEN 1 AND 3`, `organizationsFound <= maxOrganizations`, non-negative counters, query and idempotency-key lengths), digest shape, and a lease-pair constraint (a token and its expiry are both present or both absent).

`B2bOrganizationObservation` — the supplementary-identity constraint described in §2, an identity-pair constraint, an outcome constraint admitting only the two `QUALIFIED_*` outcomes, a provenance constraint (`sourceUrl LIKE 'https://%'` plus three hex-64 digests), a name constraint, and a field-status constraint pairing every nullable value with its status (`("entityType" IS NULL) = ("entityTypeFieldStatus" <> 'VERIFIED_VALUE')`).

`REVOKE TRUNCATE … FROM PUBLIC` on both tables.

## 7. Verification

`.github/workflows/ai99-b2b-discovery-db.yml` runs a `[clean-start, upgrade]` matrix on a `postgres:17` service container. The upgrade leg applies every migration except this one, seeds real B2C data, proves the migration rolls back whole when a failure is injected before `COMMIT`, applies it, then asserts the pre-existing B2C row survived verbatim and that no B2B rows were invented. Both legs then assert this slice's tables do not drift from the datamodel and run the persisted-contract suite.

The drift gate is **scoped to this slice on purpose**: the repository already carries pre-existing drift in older AI98 tables (several indexes and two `updatedAt` defaults). The full diff is printed so a reviewer sees it; only drift in the two new tables fails the job.

Tests, by what they are for:

| File | Covers |
| --- | --- |
| `test/b2b-organization-query.test.js` | Query normalization, refusals, conservative matching, separator handling |
| `test/b2b-organization-campaign.test.js` | Request contract, idempotency matching, bounded funnel, run status, row building, coverage, wire shapes |
| `test/b2b-workspace-contract.test.js` | The eight view states, retry availability, field and address rendering, failure vocabulary, unmeasured funnel stages |
| `test/b2b-workspace-submission.test.js` | The search submission lifecycle against the real campaign backend, driven through one running pending value: a changed query gets a new key and no conflict, a resubmitted query reuses its key, a retyped name is one campaign, **A→B→A reuses A's key**, a long alternating sequence opens no duplicate, the remembered set is bounded, a workspace switch carries no key across tenants, and both superseded lifecycles are shown misbehaving |
| `test/b2b-workspace-ui-contract.test.js` | One sidebar entry and no second shell, B2C navigation untouched, five sections, no decorative control, every route tenant-scoped and origin-guarded, no person or mailbox rendered |
| `test/b2b-organization-persistence.postgres.integration.test.js` | Full run and provenance, audit redaction, idempotent replay, retry convergence, the attempt bound, cross-tenant refusal, revoked membership, stale-executor fencing, nine constraint violations, the ceiling refusal |
| `test/b2b-offline-isolation.test.js` | The pure layer stayed pure (26 modules) |

The integration test is gated on `B2B_TEST_POSTGRES === "isolated-ci"` and refuses any non-loopback database host.

## 8. Deployment requirements (separate approvals)

Nothing below has been done, and none of it is authorized by this slice:

1. `prisma migrate deploy` on an explicitly approved database. **Not run against staging or production.**
2. `B2B_ORGANIZATION_DISCOVERY_ENABLED=true` in that environment. Left `false` in `.env.example`; with the flag unset the routes answer 503 and no source is contacted.
3. A human-authenticated staging smoke of the six routes and the workspace.
4. Any widening of the 3-organization ceiling, any state-register access, and any decision-maker stage are separate CTO decisions, each requiring its own permission and legal review.
