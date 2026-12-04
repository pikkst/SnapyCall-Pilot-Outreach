// Slice 2 — canonical registry identity normalization.
//
// Accepted architecture §12.2: the primary organization identity is a
// jurisdiction-qualified registry identity, not a website host. A registry
// identifier is unique only within its issuing register and jurisdiction.
//
// Normalization is per register, and every rule below is traceable to the
// operator documentation read in Phase 2R. Where the documentation does not pin
// a rule, this module FAILS CLOSED rather than guessing a format:
//
//   EE_ARIREGISTER        digits only; leading zeros stripped, because the
//                         official REST path parameter `registryCode` is typed
//                         as an integer, so "00012345" and "12345" denote the
//                         same entity. Length is NOT pinned: the documentation
//                         read does not state one, so a bounded 4-12 digits is
//                         accepted and no length is invented.
//   UK_COMPANIES_HOUSE    uppercase, exactly 8 alphanumeric characters, which is
//                         the form the register itself returns in
//                         `company_number`. A shorter input is REJECTED rather
//                         than zero-padded: the documentation read does not
//                         state a padding rule, and inventing one could map two
//                         different inputs onto one identity.
//   US_SEC_EDGAR          digits only, left-padded to 10, because the official
//                         submissions path is documented as
//                         `CIK##########.json` — a 10-digit zero-padded CIK.
//   EU_BRIS               NOT SUPPORTED for identity: no machine interface is
//                         documented, so no identifier can be retrieved from it.
//
// Changing any rule above requires a new normalizationPolicyVersion, so a
// silent rule change is detectable in persisted records later.
//
// This module performs no I/O and holds no state.
import { canonicalDigest, comparableText } from "./registry-canonical.ts";

/** The exact version label of the accepted identity tuple, used as the digest domain. */
export const REGISTRY_IDENTITY_DOMAIN = "b2b-registry-identity-v1";
export const IDENTITY_NORMALIZATION_POLICY_VERSION = "b2b-registry-normalization-v1";

export const SUPPORTED_REGISTER_CODES = Object.freeze([
  "EE_ARIREGISTER",
  "UK_COMPANIES_HOUSE",
  "US_SEC_EDGAR",
] as const);

export type SupportedRegisterCode = (typeof SUPPORTED_REGISTER_CODES)[number];

/** Registers known to exist but with no retrievable identifier for us. */
export const UNSUPPORTED_IDENTITY_REGISTER_CODES = Object.freeze([
  "EU_BRIS",
] as const);

const REGISTER_JURISDICTION: Readonly<Record<SupportedRegisterCode, string>> = Object.freeze({
  EE_ARIREGISTER: "EE",
  UK_COMPANIES_HOUSE: "GB",
  US_SEC_EDGAR: "US",
});

export interface NormalizedRegistryIdentifier {
  readonly jurisdiction: string;
  readonly registerCode: string;
  readonly entityType: string;
  /** Exactly as the register issued it, never reformatted. */
  readonly sourceIdentifier: string;
  readonly normalizedIdentifier: string;
  readonly normalizationPolicyVersion: string;
}

export type IdentityNormalizationFailure =
  | "REGISTER_NOT_SUPPORTED"
  | "JURISDICTION_MISMATCH"
  | "IDENTIFIER_UNUSABLE"
  | "ENTITY_TYPE_UNUSABLE";

export type IdentityNormalizationResult =
  | { readonly ok: true; readonly identity: NormalizedRegistryIdentifier; readonly registryKey: string }
  | { readonly ok: false; readonly reason: IdentityNormalizationFailure };

export function isSupportedRegisterCode(value: unknown): value is SupportedRegisterCode {
  return typeof value === "string" &&
    (SUPPORTED_REGISTER_CODES as readonly string[]).includes(value);
}

/**
 * Normalize the register's own entity-type vocabulary. Non-ASCII letters are
 * preserved, because Estonian legal forms such as "OÜ" and "MTÜ" are real
 * entity types and must not be mangled into ASCII. "/" is allowed for the same
 * reason: "A/S" is a real Nordic legal form, not punctuation to be stripped.
 *
 * The canonical encoder length-prefixes every part, so no character admitted
 * here can shift a boundary in the identity digest.
 */
function normalizeEntityType(value: unknown): string | null {
  const text = comparableText(value, 32);
  if (text === null) return null;
  const upper = text.normalize("NFKC").toLocaleUpperCase("en-US").replace(/\s+/g, "_");
  return /^[\p{Lu}\p{Lo}\p{Nd}][\p{Lu}\p{Lo}\p{Nd}_./\-]{0,31}$/u.test(upper) ? upper : null;
}

function digitsOnly(value: string): string | null {
  const compact = value.replace(/[\s.\-_/]/g, "");
  return /^\d{1,32}$/.test(compact) ? compact : null;
}

function normalizeIdentifier(
  registerCode: SupportedRegisterCode,
  sourceIdentifier: string,
): string | null {
  if (registerCode === "EE_ARIREGISTER") {
    const digits = digitsOnly(sourceIdentifier);
    if (digits === null) return null;
    // Integer-typed in the official REST contract, so leading zeros carry no
    // meaning. "0" alone is not an entity identifier.
    const trimmed = digits.replace(/^0+/, "");
    return /^\d{4,12}$/.test(trimmed) ? trimmed : null;
  }
  if (registerCode === "UK_COMPANIES_HOUSE") {
    const compact = sourceIdentifier.replace(/[\s\-_/]/g, "").toLocaleUpperCase("en-US");
    // Exactly the 8-character form the register returns. No padding is invented.
    return /^[A-Z0-9]{8}$/.test(compact) && /\d/.test(compact) ? compact : null;
  }
  // US_SEC_EDGAR: documented path shape is a 10-digit zero-padded CIK.
  const digits = digitsOnly(sourceIdentifier);
  if (digits === null || digits.length > 10) return null;
  const trimmed = digits.replace(/^0+/, "");
  return trimmed.length >= 1 ? trimmed.padStart(10, "0") : null;
}

/**
 * The accepted composite key:
 *   SHA256(canonical("b2b-registry-identity-v1",
 *     [jurisdiction, registerCode, entityType, normalizedIdentifier]))
 *
 * Each part is length-prefixed by the canonical encoder, so no combination of
 * field contents can collide with a different combination.
 */
export function organizationRegistryKey(identity: {
  readonly jurisdiction: string;
  readonly registerCode: string;
  readonly entityType: string;
  readonly normalizedIdentifier: string;
}): string {
  const { jurisdiction, registerCode, entityType, normalizedIdentifier } = identity;
  if (!/^[A-Z]{2}$/.test(jurisdiction) ||
      !/^[A-Z][A-Z0-9_]{2,47}$/.test(registerCode) ||
      typeof entityType !== "string" || entityType.length < 1 || entityType.length > 32 ||
      typeof normalizedIdentifier !== "string" ||
      normalizedIdentifier.length < 1 || normalizedIdentifier.length > 64) {
    throw new TypeError("A complete normalized registry identity is required");
  }
  return canonicalDigest(REGISTRY_IDENTITY_DOMAIN, [
    jurisdiction, registerCode, entityType, normalizedIdentifier,
  ]);
}

export function normalizeRegistryIdentity(input: {
  readonly registerCode: string;
  readonly jurisdiction?: string;
  readonly entityType: string;
  readonly sourceIdentifier: string;
}): IdentityNormalizationResult {
  if (!isSupportedRegisterCode(input?.registerCode)) {
    return Object.freeze({ ok: false as const, reason: "REGISTER_NOT_SUPPORTED" as const });
  }
  const registerCode = input.registerCode;
  const jurisdiction = REGISTER_JURISDICTION[registerCode];
  if (input.jurisdiction !== undefined && input.jurisdiction !== jurisdiction) {
    // A caller asserting a different jurisdiction for a known register is a bug,
    // not something to silently correct.
    return Object.freeze({ ok: false as const, reason: "JURISDICTION_MISMATCH" as const });
  }
  const entityType = normalizeEntityType(input.entityType);
  if (entityType === null) {
    return Object.freeze({ ok: false as const, reason: "ENTITY_TYPE_UNUSABLE" as const });
  }
  const source = typeof input.sourceIdentifier === "string"
    ? input.sourceIdentifier.trim() : "";
  if (!source || source.length > 64) {
    return Object.freeze({ ok: false as const, reason: "IDENTIFIER_UNUSABLE" as const });
  }
  const normalizedIdentifier = normalizeIdentifier(registerCode, source);
  if (normalizedIdentifier === null) {
    return Object.freeze({ ok: false as const, reason: "IDENTIFIER_UNUSABLE" as const });
  }
  const identity: NormalizedRegistryIdentifier = Object.freeze({
    jurisdiction,
    registerCode,
    entityType,
    sourceIdentifier: source,
    normalizedIdentifier,
    normalizationPolicyVersion: IDENTITY_NORMALIZATION_POLICY_VERSION,
  });
  return Object.freeze({
    ok: true as const,
    identity,
    registryKey: organizationRegistryKey(identity),
  });
}

/**
 * The last two labels of a host. Deterministic, but NOT a public-suffix-accurate
 * registrable domain: for "example.co.uk" this returns "co.uk". It exists only
 * as a review-only collision signal and is never an identity or a merge key.
 */
export function parentHostCandidate(host: unknown): string | null {
  if (typeof host !== "string" || host.length > 253) return null;
  const lower = host.toLocaleLowerCase("en-US");
  const bare = lower.startsWith("www.") ? lower.slice(4) : lower;
  const parts = bare.split(".");
  if (parts.length < 2 || parts.length > 12) return null;
  if (!parts.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  if (!/^[a-z]{2,63}$/.test(parts[parts.length - 1]!)) return null;
  return parts.slice(-2).join(".");
}
