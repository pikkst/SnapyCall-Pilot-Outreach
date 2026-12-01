# AI98 RD-02C — Pricing expiry remediation and renewal boundary

**Status:** Test remediation implemented and accepted by CTO on 2026-12-01; production tariff renewal remains a separate P0 decision.

## Root cause

All four server-owned November 2026 pricing policies in `server/research-price-policy.js` expired at `2026-12-01T00:00:00Z`. The existing `requireResearchPriceEnvelope()` rejects a policy when `policy.expiresAt.getTime() <= Date.now()`. This is the intended fail-closed behavior and predates RD-02C.

At Revision 7, both standard CI workflows reported 766 passed, 45 failed, 10 skipped. The dedicated PostgreSQL workflow reported 10 passed and one test file failing during module initialization because pricing had expired. These were not evidence of a database outage.

## Implemented solution

- The shared test-only helper `test/helpers/reviewed-research-clock.js` uses Node 22 mock timers for Date only, at the reviewed cohort instant `2026-11-18T18:00:00Z`. Ten pricing-dependent test files opt in explicitly; the helper restores the mock at file teardown. Real timers and PostgreSQL lock/transaction timing remain in use.
- No production clock injection, alternate pricing registry, new pricing API parameter, or environment override was introduced.
- `test/research-price-policy.test.js` checks all four model policies at the last valid millisecond, exact expiry and after expiry, including fail-closed readiness.
- The existing zero-yield PostgreSQL integration checks its disposable database target before fixture writes; the canonical integration workflow executes all 17 tests.
- `scripts/smoke.mjs` uses the real wall clock and checks the disabled research budget response against the server-owned tariff contract, including expired-policy behavior. Disabled research remains non-billable in either state.

## Verification and acceptance

CTO reviewed implementation commit `1907f9cdcc5b15bbf1251c2578727703dfd4c57e`.

| Workflow | Run | Result |
| --- | --- | --- |
| CI | [46640651305](https://github.com/pikkst/SnapyCall-Pilot-Outreach/actions/runs/46640651305) | SUCCESS — 862 passed, 0 failed, 17 integration tests skipped |
| Pilot app CI | [46640651315](https://github.com/pikkst/SnapyCall-Pilot-Outreach/actions/runs/46640651315) | SUCCESS — 862 passed, 0 failed, 17 integration tests skipped; build, typecheck, migration clean-start/upgrade, HTTP smoke passed |
| PostgreSQL integration | [46640651303](https://github.com/pikkst/SnapyCall-Pilot-Outreach/actions/runs/46640651303) | SUCCESS — 17 passed, 0 failed, 0 skipped |
| Staging read-only smoke | [46640651260](https://github.com/pikkst/SnapyCall-Pilot-Outreach/actions/runs/46640651260) | SUCCESS |

The dedicated integration workflow executes the 17 tests skipped in the regular test suite. This is synthetic/isolated engineering evidence, not historical real-data or production deployment acceptance. The subsequent documentation-only closeout requires its own applicable exact-HEAD CI evidence.

## Separate P0: production tariff renewal

The existing production registry, rates, billing versions, expiry dates and fail-closed enforcement are unchanged. Before renewed paid execution:

1. Verify current official pricing, availability, billing units and bounded usage capabilities for Claude Sonnet 4.6, GPT-4.1 mini, Gemini 3 Flash Preview with Tavily Basic, and Gemini 2.5 Flash.
2. Recalculate conservative reserves and review provider/account gates.
3. Obtain explicit owner/CTO approval of any changed tariff, price version, billing contract and expiry.
4. Implement renewal in a separately reviewed PR; preserve immutable historical approvals and cost controls.

No renewal, paid provider request, deployment, historical data access or shared database mutation is authorized by this document. Do not extend expiry merely to obtain green CI, change the production clock or disable expiry enforcement.
