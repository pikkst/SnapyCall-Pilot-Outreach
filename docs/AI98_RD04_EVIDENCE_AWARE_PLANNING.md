# AI98 RD-04 — Phase A evidence-aware discovery planning

**Status:** implementation candidate; offline verification only.  
**Baseline:** `1b9ef7e3e3b986a62b2c7775b937500f593d1d39`.  
**Parent:** #98.  
**Decision:** December 1 CTO directive authorizes Phase A, not merge, deployment or new live calls.

## Observed failure and actual runtime path

The isolated December 1 aggregate audit reported 62 observations, 48 shared-source blocks, 12 settled source jobs and zero qualified evidence. 18 of 36 source inspection attempts failed access (14 robots), and 18 produced no qualifying named-email evidence. The audit was scoped SQL, not the canonical CLI; it does not measure verifier false negatives or prove a provider is insufficient.

`POST /api/research-campaigns` persists the planner's query, task index, task key and planVersion under the owner/workspace lock. Full-run discovery claims the persisted query via `claimResearchTask` (ascending index); `runOneCampaignTask` sends it to the existing price-gated dual adapter. `researchTavilyGeminiCandidates` passes the exact query to `buildBoundedTavilySearchRequest` / Tavily Basic before Gemini extraction. The existing downstream hint prioritization is not enough if the retrieval query asks for generic profiles. No worker/provider replacement.

## Version and query contract

New campaigns use `ai98-contact-evidence-planner-v2`. Original user criteria are retained verbatim after existing trim normalization. Same six regions, four facet labels, 24 tasks and limit 10 per task. The first six tasks cover all six regions for independent consultants; the next six cover agency founders. The old region-major order reached only three regions in the first ten tasks; the new facet-major order covers six. Prioritizing these facets is a hypothesis, not measured yield.

Synthetic before:
`Find experienced AI automation consultants; [old planner: Find verified public professional profiles in United States and Canada; focus on independent consultants and freelance practitioners and exclude unsupported claims.]`

Synthetic after:
`Find experienced AI automation consultants; United States and Canada; independent consultants and freelance practitioners; official contact/team pages; public named business email`

Contact orientation is a retrieval hint, not proof of permission, identity, mailbox ownership or deliverability. Existing PR #203 Gemini prompt, strict output schema, source manifest and independent verification are unchanged. No request for generated email values, no changes to retrieval limit, countTokens, output cap, reserve or settlement.

V1 generation and adaptive keys/queries remain byte-compatible when selected by the persisted server-owned version. New adaptive tasks preserve contact intent under the 350-character ceiling, including compact fallback. Ten distinct source-type focuses (consulting services, staff directory, expert biography, speaker contact, advisor booking, founder profile, author contact, trainer biography, practice contact, association biography) cover all adaptive indexes 24..249 without round-number-only variations. The compact form retains the same focus, full original region/facet and user criteria. No task rewrite or historical approval mutation. The create endpoint validates input, checks the existing scoped idempotency record first, returns its persisted task count for an identical known-version request, and only plans a new campaign when absent. Changed criteria or unknown persisted version conflicts. No client-selectable planner version.

## Verification

Synthetic tests cover v1 snapshots/keys, v2 query and region/facet bounds, exact max length, unknown versions and immutable idempotency match, adaptive v1/v2 tasks, and the real bounded worker/adapter transport using mock posts for both versions. Existing budget, tenant and verifier suites remain unchanged. No live calls, no real data, no schema migration. Revision 2 adds an actual enabled HTTP campaign-create regression to the existing disposable PostgreSQL smoke: v2 create/replay, v1 replay with 25 persisted tasks and both approval rows, changed criteria and unknown-version conflicts, same-key owner/workspace isolation, whole-record immutability and unchanged spend/quota/lease snapshots. All paid/worker flags remain disabled, and the subprocess blocks any attempted AI transport with a marker asserted by the parent. Synthetic v1 adaptive snapshots cover every index at ordinary and maximum legal input lengths. Exact-HEAD CI and CTO review required.

## Phase B feasibility and subsequent holds

Current domain feedback consumes SOURCE_UNAVAILABLE + proposedSourceUrl; source-inspection failures can settle COMPLETED with null proposedSourceUrl. Persisted aggregate counters do not identify denied hosts. Do not fabricate domain provenance, misuse a successful proposedSourceUrl or put denied hostnames/URLs in general audit metadata. Phase B design-only proposal: [source availability feedback](AI98_RD03_SOURCE_AVAILABILITY_FEEDBACK_DESIGN.md). No schema or runtime changes authorized. Source scheduling and verifier behavior remain unchanged pending offline evaluation/CTO decision. P2-01 enabled HTTP native-search pricing rejection remains separately reviewable before final paid-release acceptance.

Phase D HOLD: same-cohort bounded comparison of source strategy, with separate approval for budget/scope and legal data handling; do not treat synthetic tests as measured contact yield.
