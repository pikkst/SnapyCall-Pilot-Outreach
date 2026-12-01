# AI98 RD-02C — Historical Audit Execution Readiness

**Status:** Engineering preparation only. READ-ONLY.  
**Branch:** `ai98/rd02c-audit-execution-readiness`  
**Baseline commit:** `2d25cff6036ebb41598d7e878056d68ba3c4b58d` (Merge PR #200)  
**Current HEAD:** `953b6ee` (RD-02C Revision 6) + Revision 7 P1-04/P1-05/P1-06 corrections

This document prepares the secure, reproducible execution path for the historical research funnel audit. It does **not** execute the audit against any real campaign data. Engineering readiness is not historical audit execution approval.

## Related documents

- `docs/AI98_RD02B_HISTORICAL_AUDIT_EXECUTION.md` — reconstructability matrix and measurement template (reused, not duplicated).
- `docs/AI98_RD02C_AUDIT_ROLE_PROVISIONING.md` — restricted role provisioning, verification, revocation.
- `docs/AI98_CONTACT_DISCOVERY_ROOT_CAUSE_AUDIT.md`
- `docs/AI98_EVIDENCE_AWARE_DISCOVERY_RFC.md`
- `docs/AI98_DISCOVERY_BENCHMARK_PLAN.md`
- `docs/AI98_AUTONOMOUS_CONTACT_PIPELINE.md`
- `docs/LOCAL_DEVELOPMENT.md`

## 1. Execution path (reused, unchanged)

The audit reuses the existing RD-01 path and creates no parallel diagnostic API, CLI, loader, or reducer. The loader owns the database transaction; the pure reducer executes after the snapshot is returned:

```
research:funnel-baseline
  -> loadResearchFunnelSnapshot()       (loader: owns the RepeatableRead +
                                         READ ONLY database transaction;
                                         checkAuditDatabase() inside it)
  -> summarizeResearchFunnel()          (pure reducer: runs on the returned
                                         snapshot, no database access)
```

The executable path is `scripts/research-funnel-baseline.mjs` (`research:funnel-baseline`). It loads the snapshot and reduces it. No database write, no provider call.

## 2. Execution manifest template

Unknown values remain explicitly `UNAPPROVED` and block execution. The manifest is bound before any execution and is reviewed by the CTO. `repositoryCommit` must be bound to the exact audited repository commit (the PR HEAD at execution time), not merely the baseline.

```yaml
manifestVersion: AI98-RD02C-v1
repository: pikkst/SnapyCall-Pilot-Outreach
repositoryCommit: UNAPPROVED           # exact audited repository commit SHA
auditImplementation: RD01C-preflight + RD01B-loader + RD01A-reducer

# --- Infrastructure (bound by CTO before execution) ---
environment: UNAPPROVED            # local-read-only | staging-read-only only; production outside supported contract
neonProjectId: shiny-forest-27088168
neonBranchId: UNAPPROVED           # production br-noisy-pond-baz3n52r | pilot-staging br-autumn-math-baamjbne | isolated branch (requires approval)
connectionTarget: UNAPPROVED       # verified server/database identity, not a connection string
databaseName: snapycall_pilot
restrictedAuditRole: audit_reader

# --- Campaign scope (supplied via approved control-plane record, never discovered by enumeration) ---
workspaceId: UNAPPROVED
ownerId: UNAPPROVED
campaignId: UNAPPROVED             # November 20 campaign; the Nov 18 backup branch predates it and is not a valid snapshot

# --- Operator ---
authorizedOperator: UNAPPROVED
executionDate: UNAPPROVED

# --- Output scope (sanitized aggregates only) ---
approvedOutput:
  - sanitized aggregate metrics with denominators
  - allowlisted reason-code counts
  - reconstructability and confidence/status labels per measurement
  - SUPPORTED / PARTIAL / UNKNOWN classifications

# --- Safety ---
expectedProviderCalls: 0
expectedDataMutations: 0
abortOn:
  - database identity mismatch
  - role privilege mismatch (including role membership, column write, outside-set write, ownership)
  - read_only transaction mismatch
  - membership or ownership mismatch
  - non-terminal campaign
  - incomplete bounded snapshot where a complete metric is required
  - any request to emit personal or raw source data
```

## 3. Historical dataset feasibility assessment

Evaluated in order, per the directive:

| # | Option | Assessment |
|---|---|---|
| 1 | Existing staging dataset (`pilot-staging`) | `UNAPPROVED / BLOCKED`. Staging contains a November 20 campaign only as an unverified observation. The directive states staging must not be assumed to contain the exact authorized historical production campaign. No campaign identifier may be discovered through unrestricted database enumeration. |
| 2 | Separately approved isolated audit branch | `PENDING CTO`. Requires CTO authorization of a Neon branch containing the relevant historical snapshot, the branch ID, and verified connection identity. Not created or restored during this phase. |
| 3 | Explicitly authorized local snapshot | `PENDING CTO`. Requires separate authorization, data minimization, and access controls on a disposable local PostgreSQL. Not created during this phase. |

The November 18 backup branch (`br-polished-leaf-bazvvfj7`) predates the target November 20 campaign and must not be treated as a valid snapshot without evidence.

**Conclusion:** Historical dataset availability is explicitly identified as blocked pending CTO authorization of the environment, database identity, branch, workspace, owner, and campaign ID. The synthetic rehearsal (Section 6) uses fictitious fixtures only and is not a reconstruction of historical production data.

## 4. Security and contract verification scope

Verified against the existing execution path in a disposable PostgreSQL environment with synthetic fixtures:

### Database security
- Incorrect database identity fails closed (`AUDIT_DATABASE_IDENTITY_MISMATCH`).
- Incorrect role identity fails closed (`AUDIT_DATABASE_IDENTITY_MISMATCH`).
- Privileged database-owner credentials rejected (`rolsuper`, `rolbypassrls`, etc.).
- Write-capable audit roles rejected (no INSERT/UPDATE/DELETE/TRUNCATE at table or column level).
- Inherited elevated privileges rejected (`rolcreaterole`, `rolcreatedb`, `rolreplication`, schema/database CREATE, `rolinherit`).
- Role membership rejected (SET ROLE escalation path; audit role must not be a member of any role).
- Table ownership rejected (audit role must not own any table).
- Write privileges outside the audit table set rejected.
- Unsupported environments rejected (`ALLOWED_ENVIRONMENTS = local-read-only, staging-read-only`).
- Incompatible database schemas rejected (`AUDIT_SCHEMA_INCOMPATIBLE`).
- Missing required SELECT privileges fail safely (loader query errors propagate; no data exposed).
- Audit execution uses a read-only repeatable-read transaction (`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ` + `SET TRANSACTION READ ONLY`).

### Tenant isolation
- Incorrect workspace rejected (`WORKSPACE_ACCESS_REVOKED`).
- Incorrect owner rejected (`WORKSPACE_ACCESS_REVOKED`).
- Revoked membership rejected (`WORKSPACE_ACCESS_REVOKED`).
- Foreign campaign identifiers rejected (`CAMPAIGN_NOT_FOUND`).
- Non-terminal campaigns rejected (`CAMPAIGN_NOT_TERMINAL`).
- Cross-tenant reservations and audit events excluded (workspaceId/ownerId filters; `relevantAudits` metadata filtering).

### Data completeness
- Truncated observations are not reported as complete (`completeness.complete` false at >250 rows).
- Missing reservation records remain unknown (`reservationCompleteness.missing`).
- Unreconciled billing is not reported as actual provider expenditure (`chargedCents` null → `totalChargedCents` unknown).
- Missing historical telemetry remains unknown rather than zero.
- Repeated source attempts are not incorrectly counted as unique people (distinct name/category Set).
- Audit output contains no personal email addresses, personal names, raw page content, secrets, or provider payloads.
- Truncated tasks, source jobs, reservations, and batch items propagate incomplete states into dependent report metrics.
- Authoritative total counts are used as denominators where available.

### Execution bounds
- Observations: capped at 250; `take: 251` detects truncation; total count fetched via `count()`.
- Tasks: capped at 100; truncation reported via `taskCompleteness`.
- Source jobs: capped at 100; truncation reported via `sourceJobCompleteness`.
- Spend reservations: bounded by distinct `spendReservationId` values from source jobs; capped at 100.
- Contact batch items: nested within the single campaign batch; capped at 1000.
- Audit events: capped at 5000; truncation reported via `auditCompleteness`.

The snapshot implementation bounds total execution cost, memory consumption, and transaction duration for the audit path.

## 5. Synthetic end-to-end rehearsal

A deterministic synthetic campaign reproduces the known failure pattern without touching historical data:

- 17 observations, 17 inspected (terminal triage statuses)
- 10 source-search attempts
- Zero named-email evidence, zero qualified evidence
- Terminal `PARTIAL` campaign state, full-run `PARTIAL` with `SOURCE_CONTINUATION_BUDGET_EXHAUSTED`

The fixture is synthetic, not a reconstruction of historical production data. A zero-yield fixture is not proof of the historical root cause. Zero-yield early stop and continuation-budget exhaustion are distinct stop reasons and are not conflated.

Scenarios covered:
- **Positive control:** named-email evidence present, qualified evidence counted.
- **Negative control:** zero evidence, zero qualified (the known failure pattern).
- **Incomplete data:** >251 truncated observations, missing reservations, truncated audits → dependent metrics `unknown`.

The rehearsal runs the existing loader and reducer against the fixture using the restricted role in a disposable PostgreSQL environment. Covered by `test/research-funnel-audit-synthetic-rehearsal.postgres.integration.test.js` (skipped unless `AI98_TEST_POSTGRES=isolated-ci`).

## 6. Report contract

Every metric includes value, denominator, source, reconstructability, and confidence/completeness status. Classifications: `SUPPORTED`, `PARTIAL`, `UNKNOWN`. No historical telemetry is manufactured; no speculative queries are added to eliminate unknown values.

Reporting domains: discovery, source retrieval, email inspection, qualification, budget, termination.

The final report distinguishes confirmed observations, code-confirmed contracts, inferences, and untested hypotheses.

## 7. Remaining authorization requirements (CTO decision)

The following remain explicitly prohibited without separate CTO approval and are NOT performed in this phase:

- Production database access for historical campaign data.
- Shared staging database mutations.
- Neon branch creation, restoration, reset or deletion.
- Shared database role provisioning.
- Historical campaign execution using real personal data.
- Paid provider requests.
- New paid research campaigns.
- Budget increases.
- Automatic contact acceptance or email sending.
- Production deployment, PR merge, or unrelated refactoring.

**Required next CTO decision:** authorize the isolated audit environment, restricted role provisioning (`audit_reader`), verified database/branch identity, and exact historical campaign scope (workspace, owner, campaign ID), followed by controlled RD-02C execution.

**GO / NO-GO:** NO-GO for real-data execution until the manifest fields above are bound by the CTO. GO for synthetic rehearsal and security regression verification in a disposable environment.

### Revision 3 verification boundary

The canonical PostgreSQL integration workflow serializes fixture files because privilege regression tests temporarily grant rights to the shared synthetic audit role. It provisions only the approved audit tables. The loopback fixture target is checked before writes. Source-job truncation invalidates reservation completeness; actual observation counts and returned sample counts are distinct. Termination reporting uses allowlisted persisted full-run codes and reports unsupported/missing evidence as UNKNOWN. The exact-HEAD workflow results, not this document, establish test execution.

The runtime `tickFullRunStages()` maps a continuation `EXHAUSTED` result to `PARTIAL` via `transitionFullRunStage()`. The synthetic zero-yield rehearsal uses that persisted transition, not a fabricated zero-yield-stop event. The explicit `SOURCE_ZERO_YIELD_EARLY_STOP` is a distinct runtime path. Supported termination codes are interpreted only in their matching terminal state; unsupported combinations remain UNKNOWN.

### Pricing expiry dependency — deterministic offline verification

The existing approved November 2026 pricing policies expired at 2026-12-01T00:00:00Z. This is a separate operational authorization issue; the production registry and fail-closed expiry enforcement are unchanged. The affected offline research test files now explicitly use a reviewed cohort Date clock through a test-only helper, including real PostgreSQL quality-stop tests using the disposable CI service. Real transaction/lock timing remains enabled. The pricing boundary test exercises the last valid millisecond, exact expiry and post-expiry readiness for all four models. Neither this test clock nor the historical audit authorizes any billable provider request or renewed tariff. Current rates and provider capabilities require separate review and explicit owner approval.
