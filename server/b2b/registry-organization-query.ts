// AI99 B2B workspace — the organization name query contract.
//
// WHY A SEPARATE CONTRACT, AND WHY IT IS PURE.
//
// A partner types a company name. That string then decides which candidate rows
// of an issuer's own index a bounded run will retrieve, so it is part of the
// evidence trail: the same query must select the same candidates, and the query
// recorded against a stored result must be the query that produced it. That
// makes it a contract rather than a convenience, and a contract belongs where it
// can be tested without a socket, a database or a clock.
//
// WHAT MATCHING IS, AND WHAT IT IS DELIBERATELY NOT.
//
// Matching is a conservative token-prefix test over the issuer's own published
// name for the row. Every token of the normalized query must prefix some token
// of the normalized candidate name. That is all.
//
//   - It is NOT fuzzy. No edit distance, no phonetics, no synonym list, no
//     stemming. A near miss is a miss, because a near miss here would mean
//     retrieving and presenting an organization the partner did not ask for and
//     then having to explain why it is in their results.
//   - It is NOT a relevance score. There is no ranking signal to invent: the
//     index order is the issuer's, and a run takes the first N rows that match.
//     Inventing a score would imply a judgement no source supports.
//   - It does NOT reach past the name. The index publishes a name, a ticker and
//     a reference number per row; only the name is matched, because the other
//     two are not what a partner typed.
//
// THE QUERY IS NOT EVIDENCE OF ANYTHING. A match means one index row's published
// name is consistent with what was typed. It establishes no identity, no
// relevance to the partner's market, and no fact about the organization. The
// per-organization record is still retrieved independently from the issuer and
// still faces the full projection and qualification contracts.
//
// This module performs no I/O and holds no state.
import { canonicalDigest, comparableText } from "./registry-canonical.ts";
// The whole normalization — every bound, every refusal and the canonical form —
// lives in a crypto-free sibling, because the browser needs the same definition
// of "the same query" and cannot import a module that digests. This module adds
// the digest and the candidate-name matching on top of it, and nothing else
// decides what a query means.
import {
  normalizeOrganizationQueryText,
  organizationQueryTokens,
  type OrganizationQueryRefusal,
} from "./registry-organization-query-text.ts";

export const ORGANIZATION_QUERY_VERSION = "b2b-organization-name-query-v1" as const;
export const ORGANIZATION_QUERY_DIGEST_DOMAIN = "b2b.organization.name-query";

export {
  MAX_ORGANIZATION_QUERY_LENGTH,
  MAX_ORGANIZATION_QUERY_TOKENS,
  MIN_ORGANIZATION_QUERY_LENGTH,
  ORGANIZATION_QUERY_REFUSALS,
  organizationQueryComparison,
  type OrganizationQueryRefusal,
} from "./registry-organization-query-text.ts";

/** The longest candidate name this contract will read. The index's own bound. */
export const MAX_ORGANIZATION_NAME_LENGTH = 200;
/** Tokens read from one candidate name. Beyond this a name is not matched further. */
export const MAX_ORGANIZATION_NAME_TOKENS = 32;

export interface NormalizedOrganizationQuery {
  readonly queryVersion: typeof ORGANIZATION_QUERY_VERSION;
  /** Exactly what the partner typed, normalized for storage and display. */
  readonly text: string;
  /** The comparison form: folded, punctuation-stripped, token order preserved. */
  readonly canonical: string;
  readonly tokens: readonly string[];
  /** Stable identity of the comparison form, for idempotency and audit. */
  readonly queryDigest: string;
}

export type OrganizationQueryResult =
  | { readonly ok: true; readonly query: NormalizedOrganizationQuery }
  | { readonly ok: false; readonly refusal: OrganizationQueryRefusal };


/**
 * Normalize a partner's company-name query, or refuse it with a reason, and
 * identify the result with a digest.
 *
 * Every bound and every refusal belongs to `normalizeOrganizationQueryText`.
 * This adds the digest, which is the only step that needs crypto and therefore
 * the only reason the browser cannot call this function directly. Because the
 * browser reads its comparison form out of the SAME normalization, the two
 * sides cannot disagree about what one query is.
 */
export function normalizeOrganizationQuery(value: unknown): OrganizationQueryResult {
  const folded = normalizeOrganizationQueryText(value);
  if (!folded.ok) return folded;
  const { text, canonical, tokens } = folded.query;
  return {
    ok: true,
    query: Object.freeze({
      queryVersion: ORGANIZATION_QUERY_VERSION,
      text,
      canonical,
      tokens,
      queryDigest: canonicalDigest(ORGANIZATION_QUERY_DIGEST_DOMAIN, [
        ORGANIZATION_QUERY_VERSION,
        canonical,
      ]),
    }),
  };
}

/**
 * Does one candidate name satisfy the query?
 *
 * Every query token must prefix some name token. Conjunctive on purpose: adding
 * a word to a query must never widen the result set, which is what a partner
 * narrowing a search expects and the opposite of what a disjunctive match does.
 */
export function organizationQueryMatches(
  query: NormalizedOrganizationQuery,
  candidateName: unknown,
): boolean {
  if (!query || typeof query !== "object" || !Array.isArray(query.tokens) ||
      query.tokens.length === 0) {
    return false;
  }
  const name = comparableText(candidateName, MAX_ORGANIZATION_NAME_LENGTH);
  if (name === null) return false;
  const nameTokens = organizationQueryTokens(name, MAX_ORGANIZATION_NAME_TOKENS);
  if (nameTokens.length === 0) return false;
  for (const token of query.tokens) {
    let found = false;
    for (const nameToken of nameTokens) {
      if (nameToken.startsWith(token)) { found = true; break; }
    }
    if (!found) return false;
  }
  return true;
}

/**
 * A predicate bound to one query, for a caller that scans an index.
 *
 * Returned as a function so the index parser never has to know what a query is:
 * it applies a predicate to a name it has already normalized, and this module
 * stays the only place that defines what matching means.
 */
export function organizationQueryPredicate(
  query: NormalizedOrganizationQuery,
): (candidateName: unknown) => boolean {
  return candidateName => organizationQueryMatches(query, candidateName);
}
