// AI99 B2B workspace — the organization query's text fold, with no digest.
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
// digests, and digesting needs `node:crypto`. So the fold — the part both sides
// need — lives here, with no crypto and no dependency of any kind, and that
// module imports it. There is exactly one implementation; this is where it is.
//
// This module performs no I/O and holds no state.

/**
 * Bounds. A query is a company name a human typed, not a document: the length
 * cap is the index's own name cap, and the token cap keeps the per-row match a
 * fixed small amount of work no matter what arrives.
 */
export const MAX_ORGANIZATION_QUERY_LENGTH = 120;
export const MAX_ORGANIZATION_QUERY_TOKENS = 12;
export const MIN_ORGANIZATION_QUERY_LENGTH = 2;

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
 * The comparison identity of a raw query string, or `null` if it has none.
 *
 * This answers one question — "are these the same logical query?" — for a caller
 * that holds a raw string and no normalized query, which is the browser's
 * situation before it has sent anything.
 *
 * IT AGREES WITH THE SERVER'S `canonical` FOR EVERY QUERY THE SERVER ACCEPTS,
 * and it does so without repeating the server's refusal logic:
 *
 *   - The server folds `comparableText(raw)` — NFKC, whitespace collapsed,
 *     trimmed — and then tokenizes that. This function tokenizes `raw` directly.
 *     Those give the same tokens, because `NFKD(NFKC(x))` is `NFKD(x)` (both
 *     forms apply the same compatibility decomposition, and the tokenizer
 *     re-decomposes), and because collapsing or trimming whitespace cannot
 *     change a split on runs of non-alphanumeric characters.
 *   - A query the server would refuse need not agree. It creates no campaign, so
 *     no key is ever bound to it, and a refused query cannot cause a reuse that
 *     matters. The refusals with a bound of their own — nothing usable, too many
 *     tokens, too long, too short — return `null` here too, and `null` compares
 *     equal to nothing.
 *
 * It does NOT reimplement the server's refusal reasons. It has no opinion on
 * control characters or markup, because those are not folds: they are reasons
 * the server rejects a submission outright, before any key is examined.
 *
 * `test/b2b-organization-query.test.js` asserts that agreement directly against
 * `normalizeOrganizationQuery`, so it is a checked property and not a claim.
 */
export function organizationQueryComparison(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // Bounded before folding, which is the only step whose cost grows with the
  // input. The server refuses at the same point.
  if (value.length > MAX_ORGANIZATION_QUERY_LENGTH * 4) return null;
  const tokens = organizationQueryTokens(value, MAX_ORGANIZATION_QUERY_TOKENS + 1);
  // No usable token, or more than the contract allows: the server refuses both,
  // so there is no identity here to compare against.
  if (tokens.length === 0 || tokens.length > MAX_ORGANIZATION_QUERY_TOKENS) return null;
  const canonical = tokens.join(" ");
  // The same two length bounds the server applies, on the same basis: a
  // canonical form is never longer than the text it was folded from, so a
  // canonical outside these bounds means the text was too.
  if (canonical.length < MIN_ORGANIZATION_QUERY_LENGTH) return null;
  if (canonical.length > MAX_ORGANIZATION_QUERY_LENGTH) return null;
  return canonical;
}
