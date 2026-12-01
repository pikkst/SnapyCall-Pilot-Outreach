# AI98 — Contact-evidence discovery, first bounded engineering slice

**Status:** Candidate for CTO review; no paid or live rollout authorization.  
**Baseline:** `0e234295949f64307588ee82c1b0cb6cca8715ce`.  
**Scope:** Founder/CTO priority on usable, independently qualified professional contacts; keep pricing renewal PR #202 separate.

## Root cause and narrow change

The 2026-11-20 root-cause audit identified profile-first discovery and inaccessible/nonpublishing sources as major problems. In current code the named-person source-enrichment prompt already favors explicit contact evidence, but the generic Gemini text-only discovery prompt has no equivalent preference. Moreover the manifest builder canonicalizes records by sourceId; these IDs are hashes in Tavily results. The old compactor assumed this canonical order was provider relevance rank and could discard a more relevant contact hint when all excerpts would not fit.

The change adds a generic discovery-only prompt preference for named professionals on public business pages explicitly offering professional contact or business inquiries. It also prioritizes contact-related citation hints before compaction discards records. Ranking is a deterministic scheduling hint, not evidence. The canonical manifest format/digest, source IDs, query, result limit, request count, token caps and exact source-subject path are retained. The selected subset is rebuilt and rehashed through the existing canonical helper. No organization/domain affiliation is inferred, and no contact field is accepted from a model response.

## Acceptance and evidence

Synthetic regression tests must establish that an explicitly contact-oriented cited page survives constrained compaction where the old canonical-ID truncation would drop it; the manifest is bounded, deterministic and still verifies. Unknown source IDs and injected email fields remain rejected, and outputs remain review-only. The existing independent reader/verifier, tenant boundaries, contact acceptance and send eligibility are unchanged. Existing mock transport tests continue to enforce one Tavily Basic retrieval, countTokens and at most one generation. No new provider calls or paid test traffic.

This is a narrow first implementation slice, NOT a measured improvement in email/contact yield, not a new domain-binding contract, and not a completed 100-contact pipeline. Historical aggregate data is not re-read here. The next controlled evaluation must compare qualified/reviewed outcomes against a baseline with lawful source scope and separate spend approval. Do not loosen proof rules or extend query/planning authorization to inflate counts.

## Release holds

- PR #202: Tavily/Gemini December pricing candidate remains fail-closed pending trusted account/billing evidence (especially Tavily hard cap, model entitlement and combined output billing bounds). Other providers remain deferred.
- No merge, deploy, paid call, real-data audit, automatic acceptance or outbound sending without separate authorization.
- No schema migration, new endpoint, new worker, extra retrieval, user-budget change or historical approval mutation.
- Exact-HEAD CI and CTO review required before rollout. Cost per qualified contact and distinct independently qualified pairs are the outcome metrics; a synthetic source-selection regression is not actual yield.
