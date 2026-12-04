// Canonical serialization and digest encoding for every B2B registry contract.
//
// Phase 2R §16.2 correction 2 and 5: delimiter concatenation without escaping or
// length boundaries is prohibited, because "AB" + "|" + "C" and "A" + "|" + "BC"
// would otherwise hash identically. Every part is therefore length-prefixed in
// UTF-8 bytes, which makes the encoding self-delimiting and injective: no choice
// of input content can produce a collision through delimiter confusion.
//
// Encoding, version "b2b-canonical-v1":
//
//   encodePart(null)      = "~"
//   encodePart(string s)  = <UTF-8 byte length of s> ":" s
//   canonical(domain, ps) = concat(encodePart(["b2b-canonical-v1", domain, ...ps]))
//
// A null part and an empty-string part encode differently ("~" versus "0:"), so a
// missing value can never canonicalize to the same bytes as a present empty one.
// Parts are concatenated with no separator because each is already self-delimiting.
//
// This module performs no I/O and holds no state.
import { createHash } from "node:crypto";

export const CANONICAL_VERSION = "b2b-canonical-v1";

/** Hard bound on one canonical part, so an untrusted field cannot be unbounded. */
export const MAX_CANONICAL_PART_BYTES = 8192;
/** Hard bound on the number of parts in one canonical tuple. */
export const MAX_CANONICAL_PARTS = 64;

export type CanonicalPart = string | null;

function encodePart(part: CanonicalPart): string {
  if (part === null) return "~";
  if (typeof part !== "string") {
    throw new TypeError("Canonical parts must be strings or null");
  }
  const bytes = Buffer.byteLength(part, "utf8");
  if (bytes > MAX_CANONICAL_PART_BYTES) {
    throw new TypeError("Canonical part exceeds the bounded byte length");
  }
  return `${bytes}:${part}`;
}

/**
 * Build the exact canonical byte string for a domain-separated tuple.
 * `domain` is a required domain separator: two different contracts never share a
 * preimage space, so a record digest can never equal a field digest by accident.
 */
export function canonicalBytes(domain: string, parts: readonly CanonicalPart[]): string {
  if (typeof domain !== "string" || domain.length < 3 || domain.length > 120 ||
      !/^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)*$/.test(domain)) {
    throw new TypeError("A bounded lowercase canonical domain separator is required");
  }
  if (!Array.isArray(parts) || parts.length > MAX_CANONICAL_PARTS) {
    throw new TypeError("Canonical tuple exceeds the bounded part count");
  }
  let out = encodePart(CANONICAL_VERSION) + encodePart(domain);
  for (const part of parts) out += encodePart(part);
  return out;
}

/** SHA-256 hex digest of the canonical encoding. Lowercase, 64 characters. */
export function canonicalDigest(domain: string, parts: readonly CanonicalPart[]): string {
  return createHash("sha256")
    .update(canonicalBytes(domain, parts), "utf8")
    .digest("hex");
}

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

/** A lowercase, accent-folded comparison key. Never an identity key on its own. */
export function comparisonKey(value: string): string {
  return value.normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLocaleLowerCase("en-US")
    .replace(/[.,'’"()–—/&+]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * SHA-256 over a whole text body, outside the canonical tuple encoding.
 *
 * The canonical encoder bounds each part at MAX_CANONICAL_PART_BYTES because
 * its parts are field values. A fetched document body is not a field value and
 * is legitimately far larger, so it is reduced to a digest FIRST and the digest
 * is what enters a canonical tuple. No domain separator is needed or wanted
 * here: the result is only ever used as a part inside a domain-separated tuple.
 */
export function contentDigest(value: string): string {
  if (typeof value !== "string") {
    throw new TypeError("A content digest requires text");
  }
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** Strict ISO-8601 UTC instant with millisecond precision, round-trip verified. */
export function isCanonicalInstant(value: unknown): value is string {
  return typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value;
}

/** Strict calendar date, round-trip verified. Registers supply dates, not instants. */
export function isCanonicalDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  // Parse first: an impossible month would make Date invalid, and calling
  // toISOString() on an invalid Date throws instead of returning false.
  const at = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(at)) return false;
  return new Date(at).toISOString().slice(0, 10) === value;
}
