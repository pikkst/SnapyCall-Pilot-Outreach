// Free-text normalization for every B2B registry contract, with no digest.
//
// WHY THIS IS SEPARATE FROM registry-canonical.ts. Canonicalization digests, and
// digesting needs node:crypto, which a browser bundle cannot have. The text fold
// is the one part of the contract the workspace UI also needs: it has to decide
// whether what is now in the search box is the same logical query a pending
// idempotency key was issued for, and it must reach that decision exactly the
// way the server reaches its query digest. Two folds that could disagree would
// surface as a conflict on a search the partner is entitled to run.
//
// So the fold lives here, importing nothing at all, and registry-canonical.ts
// re-exports it. There is one implementation; this is where it is.
//
// This module performs no I/O and holds no state.

/**
 * Normalize free text for comparison and canonicalization: NFKC, collapsed
 * whitespace, trimmed. Returns null when the input cannot be used, so callers
 * must decide explicitly rather than silently canonicalizing an empty string.
 */
export function comparableText(value: unknown, maxLength = 400): string | null {
  if (typeof value !== "string") return null;
  const text = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!text || text.length > maxLength ||
      // Control characters and markup indicate the value was never plain text.
      /[\u0000-\u001f\u007f-\u009f<>]/.test(text)) return null;
  return text;
}
