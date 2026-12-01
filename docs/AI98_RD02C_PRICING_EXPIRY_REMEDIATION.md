# AI98 RD-02C — Pricing Policy Expiry Remediation Proposal

**Status:** Proposal — awaiting CTO approval.  
**Branch:** `ai98/rd02c-audit-execution-readiness`  
**HEAD:** `953b6ee` (Revision 6) + Revision 7 P1 corrections

## Problem

All server-owned pricing policies in `server/research-price-policy.js` expire at
`2026-12-01T00:00:00Z`. The `requireResearchPriceEnvelope()` function enforces
`policy.expiresAt.getTime() <= Date.now()` as a fail-closed gate. Once the current
date passes the expiry, every provider/model combination returns
`ResearchPricingUnavailable`, blocking all paid research execution paths.

This expiry exists on the original RD-02C baseline and is not a Regression 7
regression. The 47 pre-existing CI test failures are all caused by this expiry.

## Constraints (non-negotiable)

- **Do not extend production pricing validity without explicit CTO authorization.**
- **Do not disable expiry enforcement.**
- **Do not alter production clocks.**
- **Do not invoke paid providers.**
- **Do not skip affected tests to obtain green CI.**
- Production fail-closed pricing enforcement must be preserved.

## Remediation Scope

### 1. Deterministic test clocks or trusted test fixtures

Tests that exercise pricing approval need deterministic time control. Options:

**Option A — Test clock injection:** Add an optional `now` parameter to
`requireResearchPriceEnvelope` and `researchPriceReadiness` that defaults to
`Date.now()`. Tests pass a fixed `now` before expiry to verify approval logic,
and a fixed `now` after expiry to verify fail-closed behavior.

**Option B — Trusted test fixtures:** Create a separate test-only pricing
registry with far-future expiry dates, imported only in test files. The
production registry remains unchanged.

**Recommendation:** Option A (test clock injection) — minimal surface, no
parallel registry, production code unchanged except optional parameter.

### 2. Explicit expiry-boundary tests

Add tests covering:
- Pricing valid when `now < expiresAt` (approval succeeds).
- Pricing invalid when `now >= expiresAt` (fail-closed, `ResearchPricingUnavailable`).
- Boundary case: `now === expiresAt` (fail-closed per `<=` comparison).
- `researchPriceReadiness` returns `MODEL_PRICING_UNAVAILABLE` after expiry.
- Worker preflight rejects paid calls after expiry.

### 3. Preservation of production fail-closed pricing enforcement

No changes to `server/research-price-policy.js` production logic. The
`expiresAt` dates remain at `2026-12-01T00:00:00Z`. The fail-closed comparison
`policy.expiresAt.getTime() <= Date.now()` remains unchanged.

### 4. Current provider tariff verification

Verify that the 4 existing tariffs (Claude Sonnet 4.6, OpenAI GPT-4.1-mini,
Gemini 3 Flash Preview, Gemini 2.5 Flash) are still the current approved rates
before any renewal. This requires:
- Cross-checking against provider official pricing pages.
- Confirming `worstCaseCents` reserves are conservative (above modeled cost).
- Confirming `billingContractVersion` matches the reviewed contract.

### 5. Separate approval of any renewed pricing policies

Renewal requires:
- CTO approval of new `expiresAt` dates.
- Updated `priceVersion` strings.
- Review of `worstCaseCents` against current provider rates.
- New `billingContractVersion` if contract terms changed.
- Separate PR with explicit CTO sign-off.

## Files Affected

| File | Change |
|------|--------|
| `server/research-price-policy.js` | Optional `now` parameter in `requireResearchPriceEnvelope` and `researchPriceReadiness` (production-safe, default `Date.now()`) |
| `test/research-price-policy.test.js` | Expiry-boundary tests using injected `now` |
| `test/research-campaign-worker.test.js` | Expiry-aware worker preflight tests |
| `test/research-approved-run.test.js` | Expiry-aware approval tests |
| `docs/AI98_RD02C_PRICING_EXPIRY_REMEDIATION.md` | This proposal |

## Delivery Gate

1. CTO approval of this proposal.
2. Implementation of test clock injection (production-safe).
3. Expiry-boundary tests added and passing.
4. All existing tests pass with deterministic `now` before expiry.
5. Separate CTO approval for any renewed production pricing policies.

## What Is NOT In Scope

- Extending `expiresAt` in production pricing registry.
- Disabling or weakening the `<=` expiry comparison.
- Changing system clock or mocking `Date.now()` globally.
- Invoking paid providers for verification.
- Skipping or disabling failing tests.