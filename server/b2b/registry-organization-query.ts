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

export const ORGANIZATION_QUERY_VERSION = "b2b-organization-name-query-v1" as const;
export const ORGANIZATION_QUERY_DIGEST_DOMAIN = "b2b.organization.name-query";

/**
 * Bounds. A query is a company name a human typed, not a document: the length
 * cap is the index's own name cap, and the token cap keeps the per-row match a
 * fixed small amount of work no matter what arrives.
 */
export const MAX_ORGANIZATION_QUERY_LENGTH = 120;
export const MAX_ORGANIZATION_QUERY_TOKENS = 12;
export const MIN_ORGANIZATION_QUERY_LENGTH = 2;

/** The longest candidate name this contract will read. The index's own bound. */
export const MAX_ORGANIZATION_NAME_LENGTH = 200;
/** Tokens read from one candidate name. Beyond this a name is not matched further. */
export const MAX_ORGANIZATION_NAME_TOKENS = 32;

/**
 * Why a query string was refused. Bounded and allowlisted, so a refusal can be
 * counted and returned without echoing what the partner typed.
 */
export const ORGANIZATION_QUERY_REFUSALS = Object.freeze([
  "QUERY_NOT_TEXT",
  "QUERY_TOO_SHORT",
  "QUERY_TOO_LONG",
  "QUERY_NO_USABLE_TOKEN",
  "QUERY_TOO_MANY_TOKENS",
] as const);

export type OrganizationQueryRefusal = (typeof ORGANIZATION_QUERY_REFUSALS)[number];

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
 * Fold a name or a query to its comparison tokens.
 *
 * Case and diacritics are folded, and anything that is not a letter or a digit
 * becomes a token boundary. That is what makes "ACME, Inc." and "acme inc"
 * compare equal while keeping the fold explainable: no character is deleted in a
 * way that could join two words into one, because every non-alphanumeric run
 * separates rather than disappears.
 */
function comparisonTokens(text: string, maxTokens: number): string[] {
  const folded = text
    .normalize("NFKD")
    // Combining marks, so "Ã…" and "A" compare equal.
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
  const tokens: string[] = [];
  for (const token of folded.split(/[^a-z0-9]+/)) {
    if (token === "") continue;
    if (tokens.length >= maxTokens) break;
    tokens.push(token);
  }
  return tokens;
}

/**
 * Normalize a partner's company-name query, or refuse it with a reason.
 *
 * Refusal is a first-class outcome rather than an exception: the caller is an
 * HTTP route answering a person, and "that query has no letters or digits in it"
 * is information, not a server error.
 */
export function normalizeOrganizationQuery(value: unknown): OrganizationQueryResult {
  if (typeof value !== "string") return { ok: false, refusal: "QUERY_NOT_TEXT" };
  if (value.length > MAX_ORGANIZATION_QUERY_LENGTH * 4) {
    // Bounded before normalization, which is the only step whose cost grows
    // with the input, so an oversized string is refused without being folded.
    return { ok: false, refusal: "QUERY_TOO_LONG" };
  }
  const text = comparableText(value, MAX_ORGANIZATION_QUERY_LENGTH);
  if (text === null) {
    // `comparableText` refuses control characters, markup and over-length text
    // alike. Distinguish the one case a partner can act on from the rest.
    const collapsed = typeof value === "string" ? value.trim() : "";
    if (collapsed.length > MAX_ORGANIZATION_QUERY_LENGTH) {
      return { ok: false, refusal: "QUERY_TOO_LONG" };
    }
    return { ok: false, refusal: "QUERY_NOT_TEXT" };
  }
  if (text.length < MIN_ORGANIZATION_QUERY_LENGTH) {
    return { ok: false, refusal: "QUERY_TOO_SHORT" };
  }
  const allTokens = comparisonTokens(text, MAX_ORGANIZATION_QUERY_TOKENS + 1);
  if (allTokens.length === 0) return { ok: false, refusal: "QUERY_NO_USABLE_TOKEN" };
  if (allTokens.length > MAX_ORGANIZATION_QUERY_TOKENS) {
    return { ok: false, refusal: "QUERY_TOO_MANY_TOKENS" };
  }
  const tokens = Object.freeze([...allTokens]);
  const canonical = tokens.join(" ");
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
  const nameTokens = comparisonTokens(name, MAX_ORGANIZATION_NAME_TOKENS);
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
