# AI98 P0 — December 2026 pricing and model lifecycle review

**Status:** Proposed decision record; NOT dispatch authorization.  
**Reviewed on:** 2026-12-01  
**Baseline:** `0e234295949f64307588ee82c1b0cb6cca8715ce` (RD-02C merged and deployed to the authorized public pilot/staging service).  
**Related:** #98, #201, [expiry remediation](AI98_RD02C_PRICING_EXPIRY_REMEDIATION.md).

## Decision required

Restore the lowest-cost existing bounded Tavily + Gemini 3 Flash Preview route first, subject to the existing owner/operator account prerequisites and confirmation of the exact model and billing bounds. Do not silently renew Gemini 2.5 Flash. The remaining two native search routes can be renewed on a short, separately approved validity window once their billing caps are confirmed.

This document changes no executable code, active registry, owner budget, database, provider key, feature flag or sending permission. No paid calls were made; public documentation and repository code are evidence, not account-specific entitlement or invoice certification.

## 1. Verified published rates and model lifecycle

Standard synchronous API rates, USD, no free-tier discount or subscription subsidy assumed.

| Exact provider/model | Input / 1M tokens | Output / 1M tokens | Retrieval charge | Lifecycle and decision |
| --- | ---: | ---: | ---: | --- |
| Gemini `gemini-3-flash-preview` + Tavily Basic | $0.50 | $3.00 including thinking | $0.008 per Basic credit, one credit per search | Legacy model with published pricing; conditional renewal, prioritize existing route. Confirm existing account availability. |
| Anthropic `claude-sonnet-4-6` | $3.00 | $15.00 | $10 / 1,000 web searches | Active; earliest stated retirement 2027-02-17. Conditional renewal. |
| OpenAI `gpt-4.1-mini` | $0.40 | $1.60 | $10 / 1,000 non-preview searches; 8,000 input tokens charged per search | Underlying snapshot deprecated; published shutdown 2027-01-14. Short bridge only, no automatic replacement. |
| Google `gemini-2.5-flash` | Historical rates not valid for renewal | Historical rates not valid for renewal | Old grounded-prompt unit cannot authorize replacement | **HOLD.** Effective 2026-12-01 requests route to `gemini-3.5-flash-lite` at its rates, according to Google. New exact-model and billing contract review required. |

Official sources consulted 2026-12-01:
- Google [Gemini API pricing](https://aistudio.google.com/docs/pricing#gemini-3-flash-preview), [exact Gemini 3 Flash Preview model](https://aistudio.google.com/docs/models/gemini-3-flash-preview), [deprecations and automatic 2.5 Flash routing](https://aistudio.google.com/docs/deprecations), [billing FAQ](https://aistudio.google.com/docs/billing#is-gettokens-billed), [thinking](https://aistudio.google.com/docs/thinking).
- Tavily [pricing](https://www.tavily.com/pricing), [Basic vs Advanced](https://help.tavily.com/articles/6938147944-basic-vs-advanced-search-what-s-the-difference), [credits and usage](https://help.tavily.com/articles/8298987937-billing-credits-usage-limits).
- OpenAI [exact model pricing and context](https://developers.openai.com/api/docs/models/gpt-4.1-mini), [tool pricing](https://developers.openai.com/api/docs/pricing), [Responses request contract](https://developers.openai.com/api/reference/resources/responses/methods/create), [deprecations](https://developers.openai.com/api/docs/deprecations).
- Anthropic [Sonnet 4.6 model](https://platform.claude.com/docs/en/models/sonnet-4-6/overview), [web search pricing and max_uses](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool), [deprecations](https://platform.claude.com/docs/en/about-claude/model-deprecations).

## 2. Code-confirmed request contracts

`server/research-price-policy.js` remains the sole approved registry. `requireResearchPriceEnvelope()` rejects expired or unapproved tariffs. The current registry expires all four at 2026-12-01T00:00:00Z.

- **Tavily + Gemini:** `server/research-provider-adapters.js` builds exactly one Basic retrieval with auto parameters, answer, raw content and images disabled. The bounded text route has an exact model check, trusted countTokens preflight (16,384 input tokens), minimal thinking and 2,048 max output tokens. `server/research-campaign-worker.js` requires the existing operator-owned Tavily key, enablement and account-cap verification before dispatch; `server/research-person-source-executor.js` uses the existing authorization and reservation contracts. Retain all these gates. Google billing FAQ describes GetTokens as unbilled; verify applicability to the exact REST countTokens method and that input counting/combined thinking+output cap is still applicable to this account/model before approval. Do not infer free generation or account entitlement from public pricing.
- **OpenAI:** `searchWithOpenAI()` sends Responses web_search (non-preview), max_tool_calls=3 and max_output_tokens=3200. The official request contract limits total built-in calls. Public model context is 1,047,576, while the old policy assumes 1,024,000 (nominal 1M + 24k fixed search content). Conservative renewal candidate: model context plus all three fixed search token blocks = 1,071,576 input tokens, without assuming these blocks are excluded from context. Existing $1.50 reserve remains above the recomputed ceiling. Confirm aggregate billable input and tool-call units, standard tier only; if not bounded, retain HOLD.
- **Anthropic:** `server/ai-research.js` sends Messages API web_search_20250305 with max_uses=3, max_tokens=3200. Published context is 1M at standard token rates; web search charges $10/1,000 plus content tokens. Confirm total billable input scope across the single request (including search-generated content and any internal iterations), standard rates and no premium. Do not use nominal context alone as proof of aggregate billing cap.
- **Gemini 2.5:** native adapter sends google_search and thinkingBudget:0 for this model; this is not a reviewed Gemini 3.5 Flash-Lite payload or billing contract. Preserve expired old entry for historical evidence/tests, never renew it or silently substitute the recommended replacement. New model support is separate engineering work, with new pricing and owner approval.

## 3. Candidate monetary envelopes (not approved)

Use the existing BigInt integer-ceiling math. Do not rely on free credits, estimated yield, or provider response telemetry for refunds. Candidate validity ends **2027-01-01T00:00:00Z**, a proposed 30-day review window that precedes the announced OpenAI retirement; owner/CTO must explicitly approve it and recheck source evidence before activation.

| Route | Modeled amount | Proposed reserve cents | Proposed priceVersion | Existing billingContractVersion |
| --- | ---: | ---: | --- | --- |
| Tavily + Gemini 3 Flash Preview | ceil(0.8c) + ceil(0.8192c) + ceil(0.6144c) = 3c | 3 | tavily-basic-gemini3-flash-preview-2026-12-01 | tavily-basic-gemini3-text-v1 |
| OpenAI GPT-4.1 mini | old modeled ceiling 45c; candidate 1,071,576 input + 3,200 output + 3 searches = ceil(46.37504c) = 47c | 150 | openai-gpt-4.1-mini-web-search-2026-12-01 | openai-web-search-responses-v1 |
| Anthropic Sonnet 4.6 | ceil(300c + 4.8c + 3c) = 308c, conditional on aggregate input bound | 400 | anthropic-sonnet-4-6-web-search-2026-12-01 | anthropic-web-search-20250305-v1 |
| Gemini 2.5 Flash | No candidate | HOLD | No new version | Historical only |

For the first route, 100 reserved attempts cost at most $3 under the modeled contract; the other two reserve $150/$400 respectively. These are application reservation envelopes, not actual invoiced amounts, guaranteed source yields, or approval of 100 billable calls. Do not increase per-campaign or per-owner limits, provider calls, quotas, or source collection scope. Retain existing billingContractVersion only when the exact billing contract is confirmed unchanged; version it separately if semantics change.

## 4. Implementation gate after explicit approval

1. Confirm exact accounts/model entitlement, standard billing, rate/usage bounds, and operator Tavily account cap using trusted control-plane evidence without exposing credentials. No paid call for this check unless separately authorized. Where an enforceable billing ceiling cannot be established, leave the affected tariff expired.
2. Update only the authorized exact registry entries, with new version and approved expiry. Maintain current fail-closed wall-clock enforcement; do not extend historical approval expiries, rewrite approvals, bypass priceVersion equality, or silently replay historical attempts. Existing old approvals remain immutable and cannot authorize new-price dispatch.
3. Reconcile test-only fixtures and date clocks to the approved tariff version. Keep historical contract tests for Gemini 2.5 and expiry, explicit old-versus-new priceVersion rejection, boundary rejection and absence of paid calls when authorization/cap fails. Do not simply replace expected values to hide runtime defects. Preserve settlement semantics and no automatic fallback.
4. Verify canonical worker/approval/continuation/full-run paths, exact model allowlists and UI readiness. Existing synthetic PostgreSQL suite and main CI must pass with 0 integration skips in the dedicated workflow. HTTP smoke must check real-clock readiness. No new migration is expected for unchanged registry shapes.
5. CTO reviews exact implementation HEAD and test evidence. Separate Founder merge and deployment authorization. Real-data audit and any paid smoke require their own scope and approval.

## 5. Pending decisions

- Approve conditional renewal of the three exact existing routes, or only the low-cost Tavily + Gemini route.
- Approve proposed expiry or select a shorter reviewed window.
- Confirm account-specific entitlement/cap evidence, unresolved aggregate billing bounds and exact countTokens/combined output cap. If unavailable, keep corresponding route fail-closed.
- Keep Gemini 2.5 Flash blocked; schedule a separately reviewed Gemini 3.5 Flash-Lite migration and GPT-4.1 mini successor assessment before its retirement.

RD-02C historical real-data execution remains separately held. RD-03/RD-04 implementation remains gated by the historical audit. No paid benchmark, outreach sending, deployment or provider migration is authorized here.
