// Canonical registry identity normalization — US-first revision.
//
// Accepted architecture §17.2 / proposal §13.2: a US registry identity is
//
//   state + issuing register/agency code + entity type + state-issued identifier
//
// which is the same four-part tuple the earlier revision used, with the
// jurisdiction now carrying the subdivision ("US-CA"). Country-only
// jurisdictions are untouched, so every Estonian and UK identity digest is
// byte-identical to the previous revision; the fixed vectors for them are
// unchanged and are asserted in the tests.
//
// DELIBERATE BREAKING CHANGE, recorded rather than silent:
//   `US_SEC_EDGAR` is no longer an identity-bearing register. A SEC CIK is a
//   disclosure-filer identifier, not a state-issued business registry
//   identifier, so the previous US identity semantics were wrong. EDGAR now
//   lives in the supplementary-disclosure namespace below, with its own digest
//   domain, and `normalizeRegistryIdentity` refuses it. Any CIK-derived
//   organizationRegistryKey produced by the previous revision is void; nothing
//   persisted it, because this layer has no persistence.
//   The normalization policy version is bumped to v2 to mark this.
//
// EIN is likewise not an identity: it is a federal tax identifier, is not
// guaranteed to appear in public state records, and must never be used as a
// primary key or as a cross-state merge key.
//
// Per-register normalization rules are only as strong as the documentation
// behind them. For the 50 state registers NO official identifier format has
// been verified yet, so normalization is deliberately minimal: case and
// surrounding whitespace only. In particular leading zeros are NOT stripped and
// separators are NOT removed, because we do not know whether they are
// significant in any given state. Two inputs that differ in punctuation stay
// two identities, which a human can reconcile; silently merging them could not
// be undone.
//
// This module performs no I/O and holds no state.
import { canonicalDigest, comparableText } from "./registry-canonical.ts";
import {
  type UsStateCode,
  US_STATE_REGISTER_CODES,
  isSupportedJurisdictionCode,
  isUsStateCode,
  jurisdictionOwningRegisterCode,
  usStateOfRegisterCode,
} from "./registry-jurisdiction.ts";

/** The exact version label of the accepted identity tuple, used as the digest domain. */
export const REGISTRY_IDENTITY_DOMAIN = "b2b-registry-identity-v1";
/** v2: US state registers added; SEC EDGAR removed from identity. See the header. */
export const IDENTITY_NORMALIZATION_POLICY_VERSION = "b2b-registry-normalization-v2";

/** National registers that can issue an organization identity. */
export const NATIONAL_REGISTER_CODES = Object.freeze([
  "EE_ARIREGISTER",
  "UK_COMPANIES_HOUSE",
] as const);

export type NationalRegisterCode = (typeof NATIONAL_REGISTER_CODES)[number];

/**
 * Registers known to exist that cannot supply an organization identity to us,
 * each with the reason. Listing them keeps the refusal explicit instead of
 * leaving a caller to wonder why its register is unknown.
 */
export const NON_IDENTITY_REGISTER_CODES: readonly { readonly code: string; readonly reason: string }[] =
  Object.freeze([
    Object.freeze({
      code: "EU_BRIS",
      reason: "A search layer over national registers with no documented machine interface.",
    }),
    Object.freeze({
      code: "US_SEC_EDGAR",
      reason: "A disclosure and filing system; a CIK is not a state-issued business registry identifier.",
    }),
    Object.freeze({
      code: "US_IRS_EIN",
      reason: "A federal tax identifier; never a state registry identity or a cross-state merge key.",
    }),
  ]);

/** Every register code that may supply an identity: the 50 states plus nationals. */
export const IDENTITY_REGISTER_CODES: readonly string[] = Object.freeze([
  ...US_STATE_REGISTER_CODES,
  ...NATIONAL_REGISTER_CODES,
]);

export interface NormalizedRegistryIdentifier {
  /** ISO 3166-2 style: "EE", "GB", "US-CA". State-qualified for US records. */
  readonly jurisdiction: string;
  /** The issuing register/agency slot, a separate axis from the jurisdiction. */
  readonly registerCode: string;
  readonly entityType: string;
  /** Exactly as the register issued it, never reformatted. */
  readonly sourceIdentifier: string;
  readonly normalizedIdentifier: string;
  readonly normalizationPolicyVersion: string;
}

export type IdentityNormalizationFailure =
  | "REGISTER_NOT_SUPPORTED"
  | "REGISTER_NOT_IDENTITY_BEARING"
  | "JURISDICTION_MISMATCH"
  | "IDENTIFIER_UNUSABLE"
  | "ENTITY_TYPE_UNUSABLE";

export type IdentityNormalizationResult =
  | { readonly ok: true; readonly identity: NormalizedRegistryIdentifier; readonly registryKey: string }
  | { readonly ok: false; readonly reason: IdentityNormalizationFailure };

export function isIdentityRegisterCode(value: unknown): value is string {
  return typeof value === "string" && IDENTITY_REGISTER_CODES.includes(value);
}

export function isNationalRegisterCode(value: unknown): value is NationalRegisterCode {
  return typeof value === "string" &&
    (NATIONAL_REGISTER_CODES as readonly string[]).includes(value);
}

/** A register we know about but that cannot carry an identity, with its reason. */
export function nonIdentityRegisterReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return NON_IDENTITY_REGISTER_CODES.find(entry => entry.code === value)?.reason ?? null;
}

/**
 * The jurisdiction a register code issues an IDENTITY for, or null if it issues
 * none.
 *
 * Register-to-jurisdiction ownership itself is answered once, in
 * registry-jurisdiction.ts, so field provenance, capability rows and identity
 * digests cannot drift apart on it. This function narrows that answer to the
 * identity question: a register that is not identity-bearing issues no identity
 * jurisdiction, which is why SEC EDGAR and the EIN namespace stay null here
 * even though EDGAR's capability row legitimately carries the country code
 * "US".
 */
export function jurisdictionOfRegisterCode(registerCode: unknown): string | null {
  if (!isIdentityRegisterCode(registerCode)) return null;
  return jurisdictionOwningRegisterCode(registerCode);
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

/**
 * A federal EIN shape, "##-#######". Recognized only so it can be REFUSED as a
 * registry identity; it is never normalized into one.
 */
export function looksLikeEin(value: unknown): boolean {
  return typeof value === "string" && /^\s*\d{2}-\d{7}\s*$/.test(value);
}

function normalizeStateIdentifier(sourceIdentifier: string): string | null {
  // Minimal by design: no state's official identifier format has been verified,
  // so nothing is stripped, padded or re-shaped. Case folding and whitespace
  // collapsing are the only transformations we can justify.
  const text = comparableText(sourceIdentifier, 48);
  if (text === null) return null;
  const upper = text.toLocaleUpperCase("en-US").replace(/\s+/g, " ").trim();
  if (!/^[A-Z0-9][A-Z0-9 .\-/]{0,47}$/.test(upper)) return null;
  // An EIN is not a state entity identifier, whichever field it arrives in.
  if (looksLikeEin(upper)) return null;
  return upper;
}

function normalizeIdentifier(
  registerCode: string,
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
  // A US state register: no verified format, so the conservative rule applies.
  return usStateOfRegisterCode(registerCode) === null ? null : normalizeStateIdentifier(sourceIdentifier);
}

/**
 * The accepted composite key:
 *   SHA256(canonical("b2b-registry-identity-v1",
 *     [jurisdiction, registerCode, entityType, normalizedIdentifier]))
 *
 * Each part is length-prefixed by the canonical encoder, so no combination of
 * field contents can collide with a different combination. The jurisdiction is
 * state-qualified for US records, so one identifier reused by two states is two
 * identities, and the issuing register is its own part, so two registers within
 * one state are also distinct.
 */
export function organizationRegistryKey(identity: {
  readonly jurisdiction: string;
  readonly registerCode: string;
  readonly entityType: string;
  readonly normalizedIdentifier: string;
}): string {
  const { jurisdiction, registerCode, entityType, normalizedIdentifier } = identity;
  if (!isSupportedJurisdictionCode(jurisdiction) ||
      !/^[A-Z][A-Z0-9_]{2,47}$/.test(registerCode) ||
      typeof entityType !== "string" || entityType.length < 1 || entityType.length > 32 ||
      typeof normalizedIdentifier !== "string" ||
      normalizedIdentifier.length < 1 || normalizedIdentifier.length > 64) {
    throw new TypeError("A complete normalized registry identity is required");
  }
  // Syntactic validity is not enough. Two semantic errors were reachable here
  // even though `normalizeRegistryIdentity` refuses both, because this function
  // is exported and is what `buildNormalizedRegistryRecord` keys records by:
  //
  //   1. A non-identity register. `{ jurisdiction: "US", registerCode:
  //      "US_SEC_EDGAR" }` produced a registry key, which is exactly the
  //      state-identity-versus-disclosure-filer confusion the v2 policy bump
  //      records as a deliberate breaking change.
  //   2. A register paired with a jurisdiction it does not issue for.
  //      `{ jurisdiction: "US-CA", registerCode: "US_NY_STATE_REGISTER" }`
  //      produced a stable, plausible-looking key for an organization that
  //      cannot exist, and two such keys would never collide with the real
  //      ones, so nothing downstream would ever notice.
  const owning = jurisdictionOfRegisterCode(registerCode);
  if (owning === null) {
    throw new TypeError("A registry key requires a register that issues identities");
  }
  if (owning !== jurisdiction) {
    throw new TypeError("A registry identity states a jurisdiction its register does not issue for");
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
  const fail = (reason: IdentityNormalizationFailure): IdentityNormalizationResult =>
    Object.freeze({ ok: false as const, reason });

  const registerCode = input?.registerCode;
  if (!isIdentityRegisterCode(registerCode)) {
    // A register we know cannot carry an identity gets the specific reason, so
    // "EDGAR is not a state register" is distinguishable from "unknown code".
    return fail(nonIdentityRegisterReason(registerCode) === null
      ? "REGISTER_NOT_SUPPORTED"
      : "REGISTER_NOT_IDENTITY_BEARING");
  }
  const jurisdiction = jurisdictionOfRegisterCode(registerCode);
  if (jurisdiction === null) return fail("REGISTER_NOT_SUPPORTED");
  if (input.jurisdiction !== undefined && input.jurisdiction !== jurisdiction) {
    // A caller asserting a different jurisdiction for a known register is a bug,
    // not something to silently correct.
    return fail("JURISDICTION_MISMATCH");
  }
  const entityType = normalizeEntityType(input.entityType);
  if (entityType === null) return fail("ENTITY_TYPE_UNUSABLE");
  const source = typeof input.sourceIdentifier === "string" ? input.sourceIdentifier.trim() : "";
  if (!source || source.length > 64) return fail("IDENTIFIER_UNUSABLE");
  const normalizedIdentifier = normalizeIdentifier(registerCode, source);
  if (normalizedIdentifier === null) return fail("IDENTIFIER_UNUSABLE");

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

/** Convenience for the US path: the state's register slot and jurisdiction. */
export function normalizeUsStateIdentity(input: {
  readonly state: UsStateCode;
  readonly entityType: string;
  readonly sourceIdentifier: string;
}): IdentityNormalizationResult {
  if (!isUsStateCode(input?.state)) {
    return Object.freeze({ ok: false as const, reason: "REGISTER_NOT_SUPPORTED" as const });
  }
  return normalizeRegistryIdentity({
    registerCode: `US_${input.state}_STATE_REGISTER`,
    entityType: input.entityType,
    sourceIdentifier: input.sourceIdentifier,
  });
}

// ---------------------------------------------------------------------------
// Supplementary, non-identity references
// ---------------------------------------------------------------------------

export const SUPPLEMENTARY_REFERENCE_DOMAIN = "b2b.registry.supplementary-reference";

export const SUPPLEMENTARY_REFERENCE_KINDS = Object.freeze([
  "SEC_CIK",
  "FEDERAL_EIN",
] as const);

export type SupplementaryReferenceKind = (typeof SUPPLEMENTARY_REFERENCE_KINDS)[number];

/**
 * A reference to an organization in a source that cannot establish its
 * identity. It deliberately has NO registry key and no path to one: relating it
 * to a state registry record is a mapping question that requires explicit
 * evidence.
 */
export interface SupplementaryOrganizationReference {
  readonly kind: SupplementaryReferenceKind;
  readonly normalizedValue: string;
  readonly sourceValue: string;
  readonly referenceDigest: string;
  /** Always false. Present so the rule is readable at the use site. */
  readonly mayEstablishRegistryIdentity: false;
}

/**
 * Build a supplementary reference. A CIK is normalized to the documented
 * ten-digit zero-padded form; an EIN keeps its two-dash-seven shape. Neither
 * yields an organizationRegistryKey.
 */
export function supplementaryOrganizationReference(input: {
  readonly kind: SupplementaryReferenceKind;
  readonly value: string;
}): SupplementaryOrganizationReference | null {
  if (!(SUPPLEMENTARY_REFERENCE_KINDS as readonly string[]).includes(input?.kind)) return null;
  const source = comparableText(input.value, 32);
  if (source === null) return null;
  let normalizedValue: string | null = null;
  if (input.kind === "SEC_CIK") {
    const digits = digitsOnly(source);
    if (digits === null || digits.length > 10) return null;
    const trimmed = digits.replace(/^0+/, "");
    normalizedValue = trimmed.length >= 1 ? trimmed.padStart(10, "0") : null;
  } else {
    const compact = source.replace(/\s+/g, "");
    normalizedValue = /^\d{2}-?\d{7}$/.test(compact)
      ? `${compact.replace(/-/g, "").slice(0, 2)}-${compact.replace(/-/g, "").slice(2)}`
      : null;
  }
  if (normalizedValue === null) return null;
  return Object.freeze({
    kind: input.kind,
    normalizedValue,
    sourceValue: source,
    referenceDigest: canonicalDigest(SUPPLEMENTARY_REFERENCE_DOMAIN, [
      input.kind, normalizedValue,
    ]),
    mayEstablishRegistryIdentity: false as const,
  });
}

/**
 * Constant false: neither a CIK nor an EIN may be used as a state registry
 * identifier. Exists so the prohibition is testable rather than documented.
 */
export function mayUseSupplementaryReferenceAsRegistryIdentifier(): false {
  return false;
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
