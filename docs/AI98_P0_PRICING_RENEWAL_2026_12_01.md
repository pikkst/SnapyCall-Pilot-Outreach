# AI98 P0 — December 2026 pricing and model lifecycle review

**Status:** Founder approved the bounded Tavily + Gemini renewal and attested account prerequisites on 2026-12-01; only that December window is enabled in the draft implementation. CTO review, merge, deployment and paid execution remain separate holds. NOT dispatch authorization.  
**Reviewed on:** 2026-12-01  
**Baseline:** `0e234295949f64307588ee82c1b0cb6cca8715ce` (RD-02C merged and deployed to the authorized public pilot/staging service).  
**Related:** #98, #201, [expiry remediation](AI98_RD02C_PRICING_EXPIRY_REMEDIATION.md).

## Decision required

Restore the lowest-cost existing bounded Tavily + Gemini 3 Flash Preview route first, subject to the existing owner/operator account prerequisites and confirmation of the exact model and billing bounds. Do not silently renew Gemini 2.5 Flash. The remaining two native search routes can be renewed on a short, separately approved validity window once their billing caps are confirmed.

The implementation adds dated candidate windows in the existing exact-model price registry; only Tavily + Gemini 3 is enabled in December on this branch, subject to all runtime gates. No owner budget, database, provider key, feature flag or sending permission is changed. No paid calls were made; public documentation and repository code are evidence, not account-specific entitlement or invoice certification.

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

`server/research-price-policy.js` remains the sole approved registry. `requireResearchPriceEnvelope()` rejects expired or unapproved tariffs. The four November registry windows still expire at 2026-12-01T00:00:00Z. The three December windows start at that boundary and end at 2027-01-01T00:00:00Z; only the bounded dual-provider tariff is enabled. Gemini 2.5 has no successor window.

- **Tavily + Gemini:** `server/research-provider-adapters.js` builds exactly one Basic retrieval with auto parameters, answer, raw content and images disabled. The bounded text route has an exact model check, trusted countTokens preflight (16,384 input tokens), minimal thinking and 2,048 max output tokens. `server/research-campaign-worker.js` requires the existing operator-owned Tavily key, enablement and account-cap verification before dispatch; `server/research-person-source-executor.js` uses the existing authorization and reservation contracts. Retain all these gates. Google billing FAQ describes GetTokens as unbilled; verify applicability to the exact REST countTokens method and that input counting/combined thinking+output cap is still applicable to this account/model before approval. Do not infer free generation or account entitlement from public pricing.
- **OpenAI:** `searchWithOpenAI()` sends Responses web_search (non-preview), max_tool_calls=3 and max_output_tokens=3200. The official request contract limits total built-in calls. Public model context is 1,047,576, while the old policy assumes 1,024,000 (nominal 1M + 24k fixed search content). Conservative renewal candidate: model context plus all three fixed search token blocks = 1,071,576 input tokens, without assuming these blocks are excluded from context. Existing $1.50 reserve remains above the recomputed ceiling. Confirm aggregate billable input and tool-call units, standard tier only; if not bounded, retain HOLD.
- **Anthropic:** `server/ai-research.js` sends Messages API web_search_20250305 with max_uses=3, max_tokens=3200. Published context is 1M at standard token rates; web search charges $10/1,000 plus content tokens. Confirm total billable input scope across the single request (including search-generated content and any internal iterations), standard rates and no premium. Do not use nominal context alone as proof of aggregate billing cap.
- **Gemini 2.5:** native adapter sends google_search and thinkingBudget:0 for this model; this is not a reviewed Gemini 3.5 Flash-Lite payload or billing contract. Preserve expired old entry for historical evidence/tests, never renew it or silently substitute the recommended replacement. New model support is separate engineering work, with new pricing and owner approval.

## 3. Candidate monetary envelopes (Founder-approved values, activation pending)

Use the existing BigInt integer-ceiling math. Do not rely on free credits, estimated yield, or provider response telemetry for refunds. Founder approved candidate validity ending **2027-01-01T00:00:00Z**, preceding the announced OpenAI retirement. This does not certify unresolved billing bounds or account entitlement. CTO must review the evidence before any activation.

| Route | Modeled amount | Proposed reserve cents | Proposed priceVersion | Existing billingContractVersion |
| --- | ---: | ---: | --- | --- |
| Tavily + Gemini 3 Flash Preview | ceil(0.8c) + ceil(0.8192c) + ceil(0.6144c) = 3c | 3 | tavily-basic-gemini3-flash-preview-2026-12-01 | tavily-basic-gemini3-text-v1 |
| OpenAI GPT-4.1 mini | old modeled ceiling 45c; candidate 1,071,576 input + 3,200 output + 3 searches = ceil(46.37504c) = 47c | 150 | openai-gpt-4.1-mini-web-search-2026-12-01 | openai-web-search-responses-v1 |
| Anthropic Sonnet 4.6 | ceil(300c + 4.8c + 3c) = 308c, conditional on aggregate input bound | 400 | anthropic-sonnet-4-6-web-search-2026-12-01 | anthropic-web-search-20250305-v1 |
| Gemini 2.5 Flash | No candidate | HOLD | No new version | Historical only |

For the first route, 100 reserved attempts cost at most $3 under the modeled contract; the other two reserve $150/$400 respectively. These are application reservation envelopes, not actual invoiced amounts, guaranteed source yields, or approval of 100 billable calls. Do not increase per-campaign or per-owner limits, provider calls, quotas, or source collection scope. Retain existing billingContractVersion only when the exact billing contract is confirmed unchanged; version it separately if semantics change.

## 4. Implementation and remaining activation gate

- Founder confirmed all three candidate envelopes and expiry; Gemini 2.5 Flash stays blocked.
- The existing registry now contains immutable dated versions per exact provider/model. The resolver selects exactly one current window, applies the existing enforcementReady and cost ceiling checks, and never falls back to expired or disabled records. Original November windows and version identifiers are unchanged, preserving historical test and settlement contracts. Date values are stored as immutable strings and the existing Date-valued envelope is returned as a detached object. There is no environment/browser override, separate dispatch registry, or new API.
- December Gemini/Tavily enforcementReady is true following the explicit Founder account attestation and documented billing contract (section 5). OpenAI and Anthropic remain false pending aggregate native-search billing bounds and account evidence. No provider console access, invoice verification or paid test is claimed.
- Tests validate the actual candidate values against the existing integer ceiling functions, exact date boundaries, refusal of forged caller approval, no preflight reservations or key decryption, immutable old/new version fencing, and Gemini 2.5 / replacement denial. Historical test clock is unchanged because old windows are still historical, not renewed.
- Existing Tavily operator credential/enablement/account-cap gates, workspace/owner, quotas, budget, approvals, conservative settlement and no-replay contracts remain unchanged.
- Before enabling any candidate, attach trusted account/model and cap evidence and close the unresolved billing contract conditions in section 2. Then change only the reviewed candidate enforcementReady state (and contract/version if evidence requires correction), add positive renewed-window and negative expiry/version/account-gate tests, reconcile the explicit pending-state tests with the accepted policy, rerun exact-HEAD CI, and obtain CTO review. Do not authorize renewal if proof is incomplete. Do not retroactively alter historical approvals.
- Separate Founder merge, deployment, historical data access and paid execution authorization required. No migration expected. RD-03/RD-04 remain held.

**Current decision:** single-route activation implemented on draft branch, pending exact-HEAD CI and CTO review. No merge, deployment or spending authorization.

## 5. Priority activation evidence — 2026-12-01

Founder priority: restore only the existing low-cost Tavily + Gemini route first. OpenAI and Anthropic candidates stay disabled; Gemini 2.5 stays retired. No alternative provider integration is needed for this recovery.

### Tavily control-plane evidence

Owner-provided dashboard screenshot on 2026-12-01 shows Researcher, 0/1,000 credits used, Pay as you go OFF, and an existing key. Tavily's [billing and usage FAQ](https://help.tavily.com/articles/8298987937-billing-credits-usage-limits) confirms the free-plan hard stop without paid overage and one credit per Basic search. This closes the account-plan/cap question for the shown account, not the identity of the deployed credential. Operator must confirm the Render TAVILY_API_KEY is from that account and the existing enablement/account-cap flags accurately attest it. Do not copy the screenshot, API key, or personal account identifiers into the repository. No paid overage or new key is required.

### Gemini documented request and billing evidence

- [Exact model](https://aistudio.google.com/docs/models/gemini-3-flash-preview): text output and model limits above the existing 16,384 input / 2,048 output application caps.
- [Standard pricing](https://aistudio.google.com/docs/pricing#gemini-3-flash-preview): $0.50 per million text input tokens, $3.00 per million output tokens including thinking; no changed rate in the proposed window as of review date.
- [GenerateContent thinking guide](https://aistudio.google.com/docs/thinking?generate-content=true#thinking-levels): minimal is supported for this exact model, and the guide's token-limit note covers combined thinking and visible output. [Billing FAQ](https://aistudio.google.com/docs/billing#is-gettokens-billed) states token-count requests are not billed. The [Google developer forum REST clarification](https://discuss.ai.google.dev/t/gemini-api-counttokens/188451) corroborates that countTokens is the relevant REST endpoint. The adapter sends one text-only countTokens preflight and at most one non-streaming generation, no grounding/tools/cache, no replay. Published contract evidence supports the 3-cent conservative reservation, not an actual invoice or proof of current account entitlement.
- Google AI Studio account could not be inspected with available browser permissions. Existing BYOK key/project access, applicable standard billing/data-use terms, and the deployed Tavily key-to-account binding remain operator verification items. Do not claim a current provider execution from historical successful campaigns or model catalog availability alone.

### Single-route activation evidence and release gate

On 2026-12-01 the Founder explicitly attested that Render uses the same Researcher Tavily account key, PAYG is off, and the SnapyCall Gemini API account has exact gemini-3-flash-preview access and appropriate standard paid API data-use terms. This is operator attestation, not independent inspection of credentials or a paid provider response. No key or flag was changed. Runtime still requires the existing Tavily key, enablement and account-cap flags, owner budget, quota, immutable approvals and leases.

The December dual-provider window alone is enabled, with the original 3c reservation, unchanged billingContractVersion, new priceVersion and approved January 1 expiry. November approvals cannot authorize December reservations; historical state is unchanged. The native one-query research endpoint uses the same existing pricing guard with nativeSearchOnly=true, so it cannot use the dual-provider tariff to authorize native Google grounding. The separately flagged historical one-shot diagnostic is unchanged and not authorized by this renewal.

Tests retain historical fixtures, cover December admission and exact January expiry, disabled other models, immutable stale approvals, mocked discovery/source claim and account-cap rejection before any spend, and real-clock disabled HTTP readiness for both Gemini models. No new paid traffic is introduced. CI and CTO review precede separate Founder merge/deployment approval. First live research smoke requires a separately approved bounded budget and scope.
