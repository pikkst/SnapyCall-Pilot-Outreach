// Slice 5 — cross-register identity mapping and collision classification.
//
// Deliverable 9 rules, made structural:
//
//   - The ONLY automatic merge in the system is an identical
//     organizationRegistryKey. Nothing else merges, ever.
//   - A cross-register relationship is EVIDENCE, not identity. Both registry
//     keys are retained and neither is rewritten.
//   - `MappingEvidenceKind` deliberately has no INFERRED_FROM_SIMILARITY
//     member, so the type system cannot express a similarity merge. There is
//     likewise no field anywhere in this module for a model's confidence, a
//     name-similarity score or a search-result rank: those are not weak
//     evidence here, they are unrepresentable.
//   - Collision signals (a shared host, a similar name, a shared address)
//     classify to REVIEW_REQUIRED and nothing stronger. A single host routinely
//     serves several legal entities and a shared office address is ordinary.
//
// This module performs no I/O and holds no state.
import {
  canonicalDigest,
  comparableText,
  isCanonicalInstant,
  isSha256Hex,
} from "./registry-canonical.ts";

export const IDENTITY_MAPPING_VERSION = "b2b-registry-identity-mapping-v1";

/**
 * The admissible reasons for relating two registry identities.
 *
 * REGISTER_DECLARED_CROSS_REFERENCE — one register itself publishes the other
 *   register's identifier for the entity.
 * SHARED_STATUTORY_IDENTIFIER — both records carry the same statutory
 *   identifier issued by an authority (for example a VAT identifier), observed
 *   in each register rather than inferred.
 * HUMAN_REVIEWED — a named human decided, and the decision is attributable.
 */
export const MAPPING_EVIDENCE_KINDS = Object.freeze([
  "REGISTER_DECLARED_CROSS_REFERENCE",
  "SHARED_STATUTORY_IDENTIFIER",
  "HUMAN_REVIEWED",
] as const);

export type MappingEvidenceKind = (typeof MAPPING_EVIDENCE_KINDS)[number];

export function isMappingEvidenceKind(value: unknown): value is MappingEvidenceKind {
  return typeof value === "string" &&
    (MAPPING_EVIDENCE_KINDS as readonly string[]).includes(value);
}

export interface RegistryIdentityMapping {
  readonly mappingVersion: typeof IDENTITY_MAPPING_VERSION;
  /** Both keys are retained. Ordering is canonical, so the relation is symmetric. */
  readonly firstOrganizationRegistryKey: string;
  readonly secondOrganizationRegistryKey: string;
  readonly evidenceKind: MappingEvidenceKind;
  /** Where the relationship was observed, or the review record. */
  readonly sourceLocator: string;
  /** Present only for SHARED_STATUTORY_IDENTIFIER, and observed in both records. */
  readonly statutoryIdentifier: string | null;
  /** Present only for HUMAN_REVIEWED: an attributable reviewer and their note. */
  readonly reviewedBy: string | null;
  readonly reviewNote: string | null;
  readonly observedAt: string;
  readonly evidenceDigest: string;
}

export const IDENTITY_MAPPING_DIGEST_DOMAIN = "b2b.registry.identity-mapping";

export interface RegistryIdentityMappingInput {
  readonly firstOrganizationRegistryKey: string;
  readonly secondOrganizationRegistryKey: string;
  readonly evidenceKind: MappingEvidenceKind;
  readonly sourceLocator: string;
  readonly statutoryIdentifier?: string | null;
  readonly reviewedBy?: string | null;
  readonly reviewNote?: string | null;
  readonly observedAt: string;
}

/**
 * Build a mapping. A mapping relates two DISTINCT keys: relating a key to
 * itself is meaningless, and the same-key case is already the one automatic
 * merge, so it is rejected rather than silently accepted.
 */
export function buildRegistryIdentityMapping(
  input: RegistryIdentityMappingInput,
): RegistryIdentityMapping {
  if (!input || typeof input !== "object") {
    throw new TypeError("A mapping input object is required");
  }
  const { firstOrganizationRegistryKey: a, secondOrganizationRegistryKey: b } = input;
  if (!isSha256Hex(a) || !isSha256Hex(b)) {
    throw new TypeError("A mapping requires two organization registry keys");
  }
  if (a === b) {
    throw new TypeError("A mapping relates two distinct registry keys");
  }
  if (!isMappingEvidenceKind(input.evidenceKind)) {
    throw new TypeError("A mapping requires an admissible evidence kind");
  }
  const sourceLocator = comparableText(input.sourceLocator, 2048);
  if (sourceLocator === null ||
      !(sourceLocator.startsWith("https://") || sourceLocator.startsWith("urn:"))) {
    throw new TypeError("A mapping source locator must be an https URL or a urn");
  }
  if (!isCanonicalInstant(input.observedAt)) {
    throw new TypeError("A mapping requires a canonical observedAt");
  }

  const statutoryIdentifier = input.statutoryIdentifier == null
    ? null : comparableText(input.statutoryIdentifier, 64);
  if (input.evidenceKind === "SHARED_STATUTORY_IDENTIFIER") {
    if (statutoryIdentifier === null) {
      throw new TypeError("A shared-statutory-identifier mapping must name the identifier");
    }
  } else if (statutoryIdentifier !== null) {
    throw new TypeError("A statutory identifier belongs only to a shared-identifier mapping");
  }

  const reviewedBy = input.reviewedBy == null ? null : comparableText(input.reviewedBy, 128);
  const reviewNote = input.reviewNote == null ? null : comparableText(input.reviewNote, 400);
  if (input.evidenceKind === "HUMAN_REVIEWED") {
    if (reviewedBy === null || reviewNote === null) {
      // An unattributable human decision is not reviewable later.
      throw new TypeError("A human-reviewed mapping requires an attributable reviewer and note");
    }
  } else if (reviewedBy !== null || reviewNote !== null) {
    throw new TypeError("Reviewer fields belong only to a human-reviewed mapping");
  }

  // Canonical ordering, so the same relationship has one digest whichever way
  // the caller supplied the pair.
  const [first, second] = a < b ? [a, b] : [b, a];
  const evidenceDigest = canonicalDigest(IDENTITY_MAPPING_DIGEST_DOMAIN, [
    IDENTITY_MAPPING_VERSION,
    first,
    second,
    input.evidenceKind,
    sourceLocator,
    statutoryIdentifier,
    reviewedBy,
    reviewNote,
    input.observedAt,
  ]);
  return Object.freeze({
    mappingVersion: IDENTITY_MAPPING_VERSION,
    firstOrganizationRegistryKey: first,
    secondOrganizationRegistryKey: second,
    evidenceKind: input.evidenceKind,
    sourceLocator,
    statutoryIdentifier,
    reviewedBy,
    reviewNote,
    observedAt: input.observedAt,
    evidenceDigest,
  });
}

export function mappingRelates(
  mapping: RegistryIdentityMapping,
  leftKey: string,
  rightKey: string,
): boolean {
  const [first, second] = leftKey < rightKey ? [leftKey, rightKey] : [rightKey, leftKey];
  return mapping.firstOrganizationRegistryKey === first &&
    mapping.secondOrganizationRegistryKey === second;
}

// ---------------------------------------------------------------------------
// Collision classification
// ---------------------------------------------------------------------------

export const COLLISION_OUTCOMES = Object.freeze([
  "SAME_ORGANIZATION",      // identical registry keys: the one automatic merge
  "MAPPED_BY_EVIDENCE",     // distinct keys related by an admissible mapping
  "REVIEW_REQUIRED",        // signals suggest a relationship; a human decides
  "DISTINCT_ORGANIZATIONS", // nothing relates them
] as const);

export type CollisionOutcome = (typeof COLLISION_OUTCOMES)[number];

export const COLLISION_SIGNAL_CODES = Object.freeze([
  "SHARED_PARENT_HOST",
  "SIMILAR_COMPARABLE_NAME",
  "SHARED_POSTAL_ADDRESS",
  "SHARED_ORGANIZATION_EMAIL",
] as const);

export type CollisionSignalCode = (typeof COLLISION_SIGNAL_CODES)[number];

/**
 * Observable, deterministic signals only.
 *
 * Note what cannot be expressed: there is no confidence, score, rank or
 * model-assertion member. A similarity signal can raise a review and can never
 * do anything else, so there is nothing for a score to weight.
 */
export interface CollisionSignals {
  readonly codes: readonly CollisionSignalCode[];
}

export interface CollisionClassification {
  readonly outcome: CollisionOutcome;
  readonly signals: readonly CollisionSignalCode[];
  /** The mapping that justified MAPPED_BY_EVIDENCE, where there is one. */
  readonly mappingDigest: string | null;
  readonly reasonCode: string;
}

/**
 * Classify two registry identities.
 *
 * The decision order is deliberate and total:
 *   1. identical keys              -> SAME_ORGANIZATION
 *   2. an admissible mapping       -> MAPPED_BY_EVIDENCE (both keys retained)
 *   3. any similarity signal       -> REVIEW_REQUIRED
 *   4. otherwise                   -> DISTINCT_ORGANIZATIONS
 *
 * No path returns SAME_ORGANIZATION for distinct keys, so no combination of
 * signals can produce a merge.
 */
export function classifyIdentityCollision(
  leftKey: string,
  rightKey: string,
  {
    signals = { codes: [] },
    mappings = [],
  }: {
    readonly signals?: CollisionSignals;
    readonly mappings?: readonly RegistryIdentityMapping[];
  } = {},
): CollisionClassification {
  if (!isSha256Hex(leftKey) || !isSha256Hex(rightKey)) {
    throw new TypeError("Collision classification requires two organization registry keys");
  }
  const codes = Object.freeze([...new Set(signals?.codes ?? [])].filter(code =>
    (COLLISION_SIGNAL_CODES as readonly string[]).includes(code),
  )) as readonly CollisionSignalCode[];

  if (leftKey === rightKey) {
    return Object.freeze({
      outcome: "SAME_ORGANIZATION" as const,
      signals: codes,
      mappingDigest: null,
      reasonCode: "IDENTICAL_REGISTRY_KEY",
    });
  }
  const mapping = (mappings ?? []).find(entry => mappingRelates(entry, leftKey, rightKey));
  if (mapping) {
    return Object.freeze({
      outcome: "MAPPED_BY_EVIDENCE" as const,
      signals: codes,
      mappingDigest: mapping.evidenceDigest,
      reasonCode: `MAPPED_${mapping.evidenceKind}`,
    });
  }
  if (codes.length > 0) {
    return Object.freeze({
      outcome: "REVIEW_REQUIRED" as const,
      signals: codes,
      mappingDigest: null,
      reasonCode: "COLLISION_SIGNALS_REQUIRE_HUMAN_REVIEW",
    });
  }
  return Object.freeze({
    outcome: "DISTINCT_ORGANIZATIONS" as const,
    signals: codes,
    mappingDigest: null,
    reasonCode: "NO_RELATIONSHIP_OBSERVED",
  });
}

/** True only where the two records may be treated as one organization. */
export function mayTreatAsOneOrganization(classification: CollisionClassification): boolean {
  return classification.outcome === "SAME_ORGANIZATION";
}

// ---------------------------------------------------------------------------
// Organizations with no register, or no lawful access path
// ---------------------------------------------------------------------------

export const UNREGISTERED_ORGANIZATION_KIND = "UNREGISTERED_OR_REGISTRY_UNAVAILABLE";

export const UNREGISTERED_REASON_CODES = Object.freeze([
  "NO_REGISTER_FOR_JURISDICTION",
  "REGISTER_NOT_MACHINE_ACCESSIBLE",
  "REGISTER_ACCESS_NOT_AUTHORIZED",
  "ORGANIZATION_NOT_FOUND_IN_REGISTER",
] as const);

export type UnregisteredReasonCode = (typeof UNREGISTERED_REASON_CODES)[number];

/**
 * A reference for an organization we could not identify in any register. It
 * deliberately carries no registry key: there is nothing to key it by, and
 * fabricating one would make it indistinguishable from a verified record.
 */
export interface UnregisteredOrganizationRef {
  readonly kind: typeof UNREGISTERED_ORGANIZATION_KIND;
  readonly reasonCode: UnregisteredReasonCode;
  readonly observedAt: string;
  readonly note: string | null;
}

export function unregisteredOrganizationRef(input: {
  readonly reasonCode: UnregisteredReasonCode;
  readonly observedAt: string;
  readonly note?: string | null;
}): UnregisteredOrganizationRef {
  if (!(UNREGISTERED_REASON_CODES as readonly string[]).includes(input?.reasonCode)) {
    throw new TypeError("An unregistered reference requires a known reason code");
  }
  if (!isCanonicalInstant(input.observedAt)) {
    throw new TypeError("An unregistered reference requires a canonical observedAt");
  }
  return Object.freeze({
    kind: UNREGISTERED_ORGANIZATION_KIND,
    reasonCode: input.reasonCode,
    observedAt: input.observedAt,
    note: input.note == null ? null : comparableText(input.note, 400),
  });
}

/**
 * Promote an unregistered reference to a registry identity.
 *
 * The only admissible input is a registry key actually derived from a register
 * record. A provider citation, a website, a model assertion or a search result
 * has no path through this function, because there is no parameter that could
 * carry one (deliverable 9 rule 6).
 */
export function promoteUnregisteredToRegistryKey(
  ref: UnregisteredOrganizationRef,
  organizationRegistryKey: string,
): string {
  if (ref?.kind !== UNREGISTERED_ORGANIZATION_KIND) {
    throw new TypeError("Only an unregistered reference can be promoted");
  }
  if (!isSha256Hex(organizationRegistryKey)) {
    throw new TypeError("Promotion requires a registry key derived from a register record");
  }
  return organizationRegistryKey;
}
