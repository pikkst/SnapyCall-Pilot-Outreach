# AI98 — Named-source evidence context preservation

## Scope and evidence

Baseline: `af0eedfd2b7df016689480c9954650a464337119`. December 2 pilot-staging isolated audit: 41 observations, 16 shared-source rejection outcomes (39.0%), 20 source jobs, 42 primary inspection attempts, 21 unavailable, 20 without attributable named email, 1 verified. Four source jobs had zero matching cited URLs. The earlier December 1 baseline had 48/62 shared-source rejection, 18/36 source access failures and zero verified. These are historical unmatched cohorts, not causal estimates. No raw personal data or provider payload is retained in this report.

**Code-confirmed limitation:** `fitGemini3RetrievalEvidence` preserves only a prefix of each title/excerpt, including in the exact-subject source-enrichment path. Canonical source-ID order controls subset selection for that path. An exact full name in a valid provider-cited excerpt can be lost before extraction even if the record remains in the compact manifest. This is a reproducible synthetic failure mode, not proof that it caused the four zero-URL jobs: historical aggregate telemetry does not reconstruct upstream manifests, compact prompts or extractor output.

## Small candidate correction

Use literal, boundary-aware full-name matching only as a deterministic retrieval hint. Preserve a contiguous name-centered excerpt/title window when the exact name would otherwise be truncated, and retain name-bearing sources ahead of unrelated sources if subset compaction is necessary. Original URL/sourceId binding, canonical child digest, input token ceiling, countTokens, output limit and exact subject validation remain unchanged. No new paid request, inferred name or email, fallback candidate, source acceptance or contact qualification. Generic discovery ordering and prefix behavior remain unchanged. Namesakes, unsupported identity and access policy still require the existing independent verifier.

The synthetic regression exercises the actual 16,384 approved input ceiling, lower forced subset ceiling, off-target longer-name collision, deterministic manifest, unchanged original source, and rejected off-target/unknown source and email fields. No live yield claim. Synthetic fixtures only.

Revision 2 (P1-01): exact-name hint boundaries include Unicode combining marks and reject adjacent hyphenated or apostrophe-joined name components. Hyphen-minus, U+2010 and U+2011 are name joiners; em dashes, spaced hyphens and ordinary punctuation remain delimiters. Standalone ASCII or curly apostrophe-s possessive context remains supported. Matching remains literal and case-insensitive, without rewriting source text or changing downstream identity validation. Synthetic regressions cover both title/excerpt boundaries, an earlier compound-name collision preceding the genuine target, and forced subset competition against compound/combining-mark collisions. Generic discovery regression coverage is retained. No claim of live yield improvement.

## Next bounded comparison (proposed, not executed)

Founder authorized paid testing on December 2. Chat mode connector has no authenticated write/execute route for the research endpoint. Do not copy BYOK keys, create an unapproved runner or bypass the existing claim/approval ledger. After CTO review, exact-HEAD CI, separately authorized merge/deploy, use a fresh campaign through the existing authenticated UI. Keep query, target 100, Tavily Basic + Gemini 3 Flash Preview, 10 discovery and 20 source calls, 3 cents per call / 90 cents total ceiling, current early stop, sending disabled. Do not replay old approved jobs. Stop on billing uncertainty; no automatic retry.

Compare 1) final qualified evidence, 2) shared-source rejection per persisted observation, 3) zero-citation jobs per attempted source job, 4) access failure per primary inspection attempt, 5) qualified evidence by job reason, 6) conservative cost per qualified evidence (undefined at zero). Compare both historical cohorts; report time/provider drift and different observations as limitations. Independently audit results without PII. No statistical claim from a single run.

If zero-citation persists, next evaluate a matched, separately bounded source-strategy experiment with an explicit aggregate distinction between retrieval-empty, compacted-away and extractor-no-match. Do not infer this breakdown from current telemetry. Keep Phase B persistence, broad domain exclusions, verifier acceptance, production scheduler and provider/price changes held. Source-level lookup and contact acceptance remain separate.
