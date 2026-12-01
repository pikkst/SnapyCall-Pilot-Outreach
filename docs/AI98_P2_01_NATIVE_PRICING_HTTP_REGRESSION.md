# AI98 P2-01 — Enabled native-search pricing rejection

**Status:** test-only implementation candidate; exact-HEAD CI and CTO review required.
**Baseline:** `f2eda77dcc2cd77b88a66282a865eb4d0c3c6a19` (PR #204 merged, main-push CI 3/3 success).
**Scope:** #98 / PR #202 follow-up, separate from RD-04 and Phase B.

The legacy `POST /api/discovery/ai-research` requires `nativeSearchOnly: true` before BYOK decryption or any transaction reserving money, quota, or lease. The active December Tavily Basic + Gemini 3 text tariff is not a native Google grounding tariff. Existing unit tests exercise the registry and the original HTTP smoke exercises disabled feature behavior; neither alone demonstrates the enabled legacy route's guard ordering.

Extend the existing disposable PostgreSQL HTTP smoke without changing production code. A second local process on port 4358 shares only the isolated CI DB and synthetic auth/encryption keys. The existing mock preload enforces the exact disposable URL (both direct and normal), explicit integration-only mode and disabled execution/inspection workers. It freezes Date only at 2026-12-15T12:00:00Z, within the reviewed December window; the original process stays on real time with the legacy flag disabled. All outbound fetch calls in the enabled-negative process are rejected and marked, including any caught error; no provider credentials or real paid requests are used.

Positive control: authenticated budget projection reports Gemini 3, READY, 3 cents, December ledger, 500 cents available. Negative control: submit the enabled native endpoint using a valid encrypted synthetic BYOK key, then a deliberately invalid ciphertext. Both must return 503 RESEARCH_PRICING_UNAVAILABLE (not disabled-feature, auth, expired-price, key-unavailable, or quota responses). The corrupt-key case discriminates price guard ordering before decryption. All spend reservations, spend-month rows, quota, leases and audit events must match the pre-request snapshot. The existing two-request abuse limit remains unchanged; no provider dispatch marker permitted. Restore the fixture key and stop the process in finally; retain the earlier disabled-feature and v1/v2 idempotency smoke.

No runtime pricing, registry, approval, budget, migration, provider or verifier change. This proves an HTTP negative boundary, not provider invoice correctness or account entitlement. Paid-release acceptance still needs CTO review, Founder authorization, applicable deployment checks and separately approved live evaluation.
