// AI99 B2B workspace — the organization query's normalization, with no digest.
//
// WHY THIS IS A MODULE OF ITS OWN.
//
// Two places need to know whether two company-name queries are the same logical
// query. The server needs it to normalize, digest and match. The browser needs
// it for one narrow decision: whether a pending idempotency key still belongs to
// what is now in the search box. If the browser decided that with its own fold,
// there would be two definitions of "the same query" that could disagree, and
// the symptom would be a partner seeing `B2B_IDEMPOTENCY_CONFLICT` for a search
// they had every right to run.
//
// `registry-organization-query.ts` cannot be imported by the browser, because it
// digests, and digesting needs `node:crypto`. So the WHOLE normalization — every
// bound, every refusal and the canonical form — lives here, and that module adds
// only the digest on top.
//
// THAT IS THE POINT OF THE SPLIT. The browser does not apply a comparison rule
// that resembles the server's; it calls the server's own normalization and reads
// the canonical form out of it. Agreement is structural, so the two sides cannot
// drift and no bound can be restated slightly differently in one of them. An
// earlier version of this module did restate them, and got it wrong: it bounded
// the minimum length of the CANONICAL form, where the server bounds the TEXT.
// A canonical form may be shorter than its text — "a-" normalizes to text "a-"
// and canonical "a" — so the server accepted queries this module called
// uncomparable, and a retry of such a query minted a new idempotency key and
// could open a duplicate campaign.
//
// This module performs no I/O and holds no state.
import { comparableText } from "./registry-text.ts";

/**
 * Bounds. A query is a company name a human typed, not a document: the length
 * cap is the index's own name cap, and the token cap keeps the per-row match a
 * fixed small amount of work no matter what arrives.
 */
export const MAX_ORGANIZATION_QUERY_LENGTH = 120;
export const MAX_ORGANIZATION_QUERY_TOKENS = 12;
export const MIN_ORGANIZATION_QUERY_LENGTH = 2;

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

/** A normalized query without its digest: everything but the one crypto step. */
export interface OrganizationQueryTextForm {
  /** Exactly what the partner typed, normalized for storage and display. */
  readonly text: string;
  /** The comparison form: folded, punctuation-stripped, token order preserved. */
  readonly canonical: string;
  readonly tokens: readonly string[];
}

export type OrganizationQueryTextResult =
  | { readonly ok: true; readonly query: OrganizationQueryTextForm }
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
export function organizationQueryTokens(text: string, maxTokens: number): string[] {
  const folded = text
    .normalize("NFKD")
    // Combining marks, so "Å" and "A" compare equal.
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
 *
 * This is the whole contract. `normalizeOrganizationQuery` wraps it and adds the
 * digest; nothing else decides what a query means.
 */
export function normalizeOrganizationQueryText(
  value: unknown,
): OrganizationQueryTextResult {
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
  // The minimum is a bound on the TEXT, not on the canonical form. A canonical
  // form can be shorter than its text, so bounding it here instead would refuse
  // queries the contract accepts.
  if (text.length < MIN_ORGANIZATION_QUERY_LENGTH) {
    return { ok: false, refusal: "QUERY_TOO_SHORT" };
  }
  const allTokens = organizationQueryTokens(text, MAX_ORGANIZATION_QUERY_TOKENS + 1);
  if (allTokens.length === 0) return { ok: false, refusal: "QUERY_NO_USABLE_TOKEN" };
  if (allTokens.length > MAX_ORGANIZATION_QUERY_TOKENS) {
    return { ok: false, refusal: "QUERY_TOO_MANY_TOKENS" };
  }
  const tokens = Object.freeze([...allTokens]);
  return {
    ok: true,
    query: Object.freeze({ text, canonical: tokens.join(" "), tokens }),
  };
}

/**
 * The comparison identity of a raw query string, or `null` if it has none.
 *
 * This answers one question — "are these the same logical query?" — for a caller
 * that holds a raw string and no normalized query, which is the browser's
 * situation before it has sent anything.
 *
 * It is the server's own canonical form, read off the server's own
 * normalization, so it agrees with the stored query digest by construction. It
 * is `null` for exactly the queries the server refuses, and `null` compares
 * equal to nothing, so a refused query can neither reuse a key nor have one
 * bound to it.
 */
export function organizationQueryComparison(value: unknown): string | null {
  const result = normalizeOrganizationQueryText(value);
  return result.ok ? result.query.canonical : null;
}
