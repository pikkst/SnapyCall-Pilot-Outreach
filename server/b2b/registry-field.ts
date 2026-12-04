// Slice 1 — observation field primitives: FieldStatus, FieldProvenance,
// RegistryField and RegistryCollection.
//
// The central contract, from the accepted architecture: missing data is never
// converted into a verified empty value. Here that is enforced by the type
// system rather than by discipline. RegistryField is a discriminated union on
// `status`, so `value` is only reachable after narrowing to VERIFIED_VALUE; no
// consumer can read a value out of a WITHHELD, UNAVAILABLE, STALE or
// NOT_SUPPORTED field, because on those branches the property's type is `null`.
//
// Phase 2R §16.2 correction 1: these statuses describe a single OBSERVATION of
// one field from one register at one time. Adapter capability is a different
// vocabulary and lives in registry-capability.ts. They must never be mixed.
//
// `status` is deliberately NOT repeated inside FieldProvenance. The proposal in
// Phase 2R §7 placed it there; carrying it in two places allows the two to
// disagree, so the discriminant is the single source of truth.
//
// This module performs no I/O and holds no state.
import { canonicalDigest, isCanonicalInstant, isSha256Hex } from "./registry-canonical.ts";
import {
  isSupportedJurisdictionCode,
  registerMatchesJurisdiction,
} from "./registry-jurisdiction.ts";

/** The six observation states. Exactly one applies to any observed field. */
export const FIELD_STATUSES = Object.freeze([
  "VERIFIED_VALUE", // the register answered with a value
  "VERIFIED_EMPTY", // the register explicitly asserts there is no value
  "WITHHELD",       // a value exists but is legally restricted or redacted
  // Not obtained: retrieval failed, timed out, was refused, or the field was
  // simply absent from a source whose support for it is not established. It
  // never means "the register has no value" — that claim is VERIFIED_EMPTY.
  "UNAVAILABLE",
  "STALE",          // older than this register's declared freshness contract
  "NOT_SUPPORTED",  // this register/channel does not carry this field at all
] as const);

export type FieldStatus = (typeof FIELD_STATUSES)[number];

/** Statuses on which no current value may be exposed. */
export type AbsentFieldStatus = Exclude<FieldStatus, "VERIFIED_VALUE">;

export const REGISTRY_ACCESS_CHANNELS = Object.freeze([
  "OPEN_DATA_BULK",
  "REGISTRY_REST",
  "REGISTRY_SOAP",
  "MANUAL_PORTAL_ONLY",
  "UNAVAILABLE",  // established that this register offers no usable channel
  "UNKNOWN",      // not yet established; never read as "no channel exists"
] as const);

export type RegistryAccessChannel = (typeof REGISTRY_ACCESS_CHANNELS)[number];

/**
 * Why a field is restricted, as a stable code plus the operator statement that
 * imposes it. A restriction is never inferred: it is always traceable to a page.
 */
export interface FieldRestriction {
  readonly code: string;
  readonly sourceUrl: string;
}

export interface FieldProvenance {
  /**
   * Which field this observation is about. Unlike `status`, the field key has no
   * other representation inside the field object, so recording it here is the
   * only way to bind an observation to the field it was observed for: an
   * envelope or record can then refuse a foreign observation instead of
   * silently filing it under the wrong key.
   */
  readonly fieldKey: string;
  readonly jurisdiction: string;
  readonly registerCode: string;
  readonly channel: RegistryAccessChannel;
  /** Stable source record locator. Never a model-generated URL. */
  readonly sourceLocator: string | null;
  /** When we observed it. */
  readonly observedAt: string;
  /** The register's own effective/as-of timestamp, where it supplies one. */
  readonly registerAsOf: string | null;
  /** SHA-256 over the canonical field claim. */
  readonly evidenceDigest: string;
  readonly restriction: FieldRestriction | null;
}

export type RegistryField<T> =
  | {
      readonly status: "VERIFIED_VALUE";
      readonly value: T;
      readonly provenance: FieldProvenance;
    }
  | {
      readonly status: AbsentFieldStatus;
      readonly value: null;
      readonly provenance: FieldProvenance;
    };

/**
 * A collection needs its own shape, because an empty array is a CLAIM about the
 * register's answer and not an absence of one. VERIFIED_EMPTY carries `[]`;
 * every status other than VERIFIED_VALUE and VERIFIED_EMPTY carries `null`, so
 * "the register did not answer" can never be iterated as "there are none".
 *
 * `completeAsserted` is true only where the register positively states the set
 * is complete. It is forced to false whenever there are no items to be complete
 * about, so a failed refresh cannot look like an authoritative empty answer.
 */
export type RegistryCollection<T> =
  | {
      readonly status: "VERIFIED_VALUE";
      readonly items: readonly T[];
      readonly completeAsserted: boolean;
      readonly provenance: FieldProvenance;
    }
  | {
      readonly status: "VERIFIED_EMPTY";
      readonly items: readonly [];
      readonly completeAsserted: boolean;
      readonly provenance: FieldProvenance;
    }
  | {
      readonly status: Exclude<FieldStatus, "VERIFIED_VALUE" | "VERIFIED_EMPTY">;
      readonly items: null;
      readonly completeAsserted: false;
      readonly provenance: FieldProvenance;
    };

export function isFieldStatus(value: unknown): value is FieldStatus {
  return typeof value === "string" &&
    (FIELD_STATUSES as readonly string[]).includes(value);
}

export function isRegistryAccessChannel(value: unknown): value is RegistryAccessChannel {
  return typeof value === "string" &&
    (REGISTRY_ACCESS_CHANNELS as readonly string[]).includes(value);
}

// There is deliberately no local jurisdiction regex here. The previous
// /^[A-Z]{2}$/ accepted "EE" and "GB" but refused every state-qualified US
// code, so a capability row the catalogue builds as "US-CA" could not produce a
// single field observation: the entire US path, which is the primary market,
// was unreachable from this module. The canonical validator in
// registry-jurisdiction.ts is now the only answer to this question.
const REGISTER_CODE = /^[A-Z][A-Z0-9_]{2,47}$/;

/** Inputs a caller must supply to describe one observation's provenance. */
export interface ProvenanceInput {
  /**
   * Optional, and only ever a cross-check: when a caller states the field key
   * it must equal the key the field is being built for, so a provenance object
   * cannot be reused for a different field by accident.
   */
  readonly fieldKey?: string;
  readonly jurisdiction: string;
  readonly registerCode: string;
  readonly channel: RegistryAccessChannel;
  readonly sourceLocator?: string | null;
  readonly observedAt: string;
  readonly registerAsOf?: string | null;
  readonly restriction?: FieldRestriction | null;
}

function validatedRestriction(restriction: FieldRestriction | null | undefined): FieldRestriction | null {
  if (restriction == null) return null;
  if (typeof restriction !== "object" ||
      typeof restriction.code !== "string" ||
      !/^[A-Z][A-Z0-9_]{2,63}$/.test(restriction.code) ||
      typeof restriction.sourceUrl !== "string" ||
      !restriction.sourceUrl.startsWith("https://") ||
      restriction.sourceUrl.length > 2048) {
    throw new TypeError("A bounded field restriction code and https source URL are required");
  }
  return Object.freeze({ code: restriction.code, sourceUrl: restriction.sourceUrl });
}

/**
 * The canonical preimage of one field observation. `fieldKey` and the serialized
 * value are both length-prefixed, so no field name and value pair can collide
 * with a different pair. A null `serializedValue` means "no value observed", and
 * encodes distinctly from an observed empty string.
 */
export const FIELD_EVIDENCE_DOMAIN = "b2b.registry.field";

export function fieldEvidenceDigest(input: {
  readonly fieldKey: string;
  readonly status: FieldStatus;
  readonly serializedValue: string | null;
  readonly provenance: ProvenanceInput;
}): string {
  return canonicalDigest(FIELD_EVIDENCE_DOMAIN, [
    input.fieldKey,
    input.status,
    input.serializedValue,
    input.provenance.jurisdiction,
    input.provenance.registerCode,
    input.provenance.channel,
    input.provenance.sourceLocator ?? null,
    input.provenance.observedAt,
    input.provenance.registerAsOf ?? null,
    input.provenance.restriction?.code ?? null,
    // The statement that imposes the restriction is part of the claim: a
    // WITHHELD field attributed to one operator policy is different evidence
    // from the same field attributed to another, and covering only the code
    // would let the attributed source be swapped without changing the digest.
    input.provenance.restriction?.sourceUrl ?? null,
  ]);
}

function buildProvenance(
  fieldKey: string,
  status: FieldStatus,
  serializedValue: string | null,
  input: ProvenanceInput,
): FieldProvenance {
  if (typeof fieldKey !== "string" || !/^[a-zA-Z][a-zA-Z0-9_]{1,63}$/.test(fieldKey)) {
    throw new TypeError("A bounded field key is required");
  }
  if (input?.fieldKey !== undefined && input.fieldKey !== fieldKey) {
    throw new TypeError("A provenance input states a different field key");
  }
  if (!isSupportedJurisdictionCode(input?.jurisdiction) ||
      !REGISTER_CODE.test(input?.registerCode ?? "") ||
      !isRegistryAccessChannel(input?.channel) ||
      !isCanonicalInstant(input?.observedAt)) {
    throw new TypeError("Jurisdiction, register code, channel and observedAt are required");
  }
  if (!registerMatchesJurisdiction(input.registerCode, input.jurisdiction)) {
    // A register whose jurisdiction we know, paired with a different one, is a
    // contradiction: the observation would claim California's register answered
    // for New York. Accepting it would put an unfalsifiable provenance behind a
    // digest that looks sound.
    throw new TypeError("A field provenance states a jurisdiction its register does not issue for");
  }
  const locator = input.sourceLocator ?? null;
  if (locator !== null &&
      (typeof locator !== "string" || locator.length > 2048 ||
        !(locator.startsWith("https://") || locator.startsWith("urn:")))) {
    throw new TypeError("A source locator must be an https URL or a urn");
  }
  const asOf = input.registerAsOf ?? null;
  if (asOf !== null && !isCanonicalInstant(asOf)) {
    throw new TypeError("registerAsOf must be a canonical instant when present");
  }
  const restriction = validatedRestriction(input.restriction);
  return Object.freeze({
    fieldKey,
    jurisdiction: input.jurisdiction,
    registerCode: input.registerCode,
    channel: input.channel,
    sourceLocator: locator,
    observedAt: input.observedAt,
    registerAsOf: asOf,
    evidenceDigest: fieldEvidenceDigest({
      fieldKey, status, serializedValue,
      provenance: { ...input, sourceLocator: locator, registerAsOf: asOf, restriction },
    }),
    restriction,
  });
}

/**
 * How a value of type T is serialized into the canonical preimage. Required for
 * VERIFIED_VALUE so the digest is never computed over an implicit `String(x)`,
 * which would make `1` and `"1"` indistinguishable.
 */
export type ValueSerializer<T> = (value: T) => string;

export function verifiedValue<T>(
  fieldKey: string,
  value: T,
  serialize: ValueSerializer<T>,
  provenance: ProvenanceInput,
): RegistryField<T> {
  if (value === null || value === undefined) {
    throw new TypeError("VERIFIED_VALUE requires an actual observed value");
  }
  const serialized = serialize(value);
  if (typeof serialized !== "string") {
    throw new TypeError("A field value serializer must return a string");
  }
  return Object.freeze({
    status: "VERIFIED_VALUE" as const,
    value,
    provenance: buildProvenance(fieldKey, "VERIFIED_VALUE", serialized, provenance),
  });
}

/**
 * Build a field in one of the five absent states. There is deliberately no
 * parameter for a value: an absent field cannot carry one, by construction.
 */
export function absentField<T>(
  fieldKey: string,
  status: AbsentFieldStatus,
  provenance: ProvenanceInput,
): RegistryField<T> {
  // Widened deliberately: the type already excludes VERIFIED_VALUE, and this is
  // the runtime guard for a JavaScript caller that ignores the type.
  const requested: string = String(status);
  if (!isFieldStatus(requested) || requested === "VERIFIED_VALUE") {
    throw new TypeError("An absent field requires one of the five non-value statuses");
  }
  if (status === "WITHHELD" && provenance?.restriction == null) {
    // WITHHELD asserts that a value exists and is being held back. Without the
    // operator statement that imposes it, the claim is unfalsifiable.
    throw new TypeError("WITHHELD requires the restriction that imposes it");
  }
  return Object.freeze({
    status,
    value: null,
    provenance: buildProvenance(fieldKey, status, null, provenance),
  });
}

export const verifiedEmpty = <T>(fieldKey: string, provenance: ProvenanceInput): RegistryField<T> =>
  absentField<T>(fieldKey, "VERIFIED_EMPTY", provenance);
export const withheld = <T>(fieldKey: string, provenance: ProvenanceInput): RegistryField<T> =>
  absentField<T>(fieldKey, "WITHHELD", provenance);
export const unavailable = <T>(fieldKey: string, provenance: ProvenanceInput): RegistryField<T> =>
  absentField<T>(fieldKey, "UNAVAILABLE", provenance);
export const stale = <T>(fieldKey: string, provenance: ProvenanceInput): RegistryField<T> =>
  absentField<T>(fieldKey, "STALE", provenance);
export const notSupported = <T>(fieldKey: string, provenance: ProvenanceInput): RegistryField<T> =>
  absentField<T>(fieldKey, "NOT_SUPPORTED", provenance);

/** Hard bound on one observed collection, so an adapter cannot return unbounded rows. */
export const MAX_COLLECTION_ITEMS = 500;

export const COLLECTION_FOLD_DOMAIN = "b2b.registry.collection-fold";

/**
 * Digest over an ordered collection, computed as a left fold rather than by
 * concatenating every serialized item into one canonical part.
 *
 * Concatenation would break the bounded part length as soon as a collection
 * grew: two hundred member digests already exceed MAX_CANONICAL_PART_BYTES, and
 * spreading them as separate parts would exceed MAX_CANONICAL_PARTS. The fold
 * keeps every canonical part small while staying order-sensitive and injective:
 * each step hashes the previous accumulator together with one length-prefixed
 * item, so neither a reordering nor a shifted item boundary can collide.
 */
export function collectionItemsDigest<T>(
  items: readonly T[],
  serialize: ValueSerializer<T>,
): string {
  let accumulator = canonicalDigest(COLLECTION_FOLD_DOMAIN, ["count", String(items.length)]);
  for (const item of items) {
    const serialized = serialize(item);
    if (typeof serialized !== "string") {
      throw new TypeError("A collection item serializer must return a string");
    }
    accumulator = canonicalDigest(COLLECTION_FOLD_DOMAIN, [accumulator, serialized]);
  }
  return accumulator;
}

/**
 * The serialized claim an ANSWERED collection carries into its evidence digest.
 *
 * `completeAsserted` is folded in here rather than left outside the preimage.
 * It is a claim about the register's answer — "this is the whole set" — and an
 * unanswered-for claim is exactly what the evidence digest exists to pin down:
 * flipping it on a stored collection must not leave the digest still valid.
 *
 * VERIFIED_EMPTY encodes distinctly from VERIFIED_VALUE over an empty list,
 * which cannot arise anyway because `verifiedCollection` routes an empty array
 * to the explicit empty claim.
 */
function answeredCollectionClaim<T>(
  kind: "items" | "empty",
  items: readonly T[],
  completeAsserted: boolean,
  serialize: ValueSerializer<T>,
): string {
  const itemsPart = kind === "empty" ? "empty" : collectionItemsDigest(items, serialize);
  return canonicalDigest(COLLECTION_FOLD_DOMAIN, [
    itemsPart,
    completeAsserted ? "complete-asserted" : "completeness-not-asserted",
  ]);
}

export function verifiedCollection<T>(
  fieldKey: string,
  items: readonly T[],
  serialize: ValueSerializer<T>,
  provenance: ProvenanceInput,
  { completeAsserted = false }: { completeAsserted?: boolean } = {},
): RegistryCollection<T> {
  if (!Array.isArray(items) || items.length > MAX_COLLECTION_ITEMS) {
    throw new TypeError("A bounded observed collection is required");
  }
  if (items.length === 0) {
    // An empty array is only expressible as an explicit VERIFIED_EMPTY claim.
    return emptyCollection<T>(fieldKey, provenance, { completeAsserted });
  }
  const serialized = answeredCollectionClaim("items", items, completeAsserted, serialize);
  return Object.freeze({
    status: "VERIFIED_VALUE" as const,
    items: Object.freeze([...items]),
    completeAsserted,
    provenance: buildProvenance(fieldKey, "VERIFIED_VALUE", serialized, provenance),
  });
}

export function emptyCollection<T>(
  fieldKey: string,
  provenance: ProvenanceInput,
  { completeAsserted = false }: { completeAsserted?: boolean } = {},
): RegistryCollection<T> {
  const serialized = answeredCollectionClaim<T>(
    "empty", [], completeAsserted, () => "",
  );
  return Object.freeze({
    status: "VERIFIED_EMPTY" as const,
    items: Object.freeze([]) as readonly [],
    completeAsserted,
    provenance: buildProvenance(fieldKey, "VERIFIED_EMPTY", serialized, provenance),
  });
}

/**
 * A collection that was not answered. `items` is null and `completeAsserted` is
 * forced to false: a register that did not reply cannot also assert completeness.
 */
export function absentCollection<T>(
  fieldKey: string,
  status: Exclude<FieldStatus, "VERIFIED_VALUE" | "VERIFIED_EMPTY">,
  provenance: ProvenanceInput,
): RegistryCollection<T> {
  const requested: string = String(status);
  if (!isFieldStatus(requested) || requested === "VERIFIED_VALUE" || requested === "VERIFIED_EMPTY") {
    throw new TypeError("An absent collection requires WITHHELD, UNAVAILABLE, STALE or NOT_SUPPORTED");
  }
  if (status === "WITHHELD" && provenance?.restriction == null) {
    throw new TypeError("WITHHELD requires the restriction that imposes it");
  }
  return Object.freeze({
    status,
    items: null,
    completeAsserted: false as const,
    provenance: buildProvenance(fieldKey, status, null, provenance),
  });
}

/** True only for an observation that currently carries a value. */
export function hasValue<T>(
  field: RegistryField<T>,
): field is Extract<RegistryField<T>, { status: "VERIFIED_VALUE" }> {
  return field.status === "VERIFIED_VALUE";
}

/**
 * The only sanctioned way to read a field's value. Returns the fallback for
 * every absent status, so a caller cannot accidentally treat UNAVAILABLE as
 * empty: it has to name the fallback it wants at the call site.
 */
export function valueOr<T, F>(field: RegistryField<T>, fallback: F): T | F {
  return field.status === "VERIFIED_VALUE" ? field.value : fallback;
}

/**
 * Items of an answered collection, or the fallback. VERIFIED_EMPTY yields `[]`;
 * the unanswered statuses yield the fallback, never `[]`.
 */
export function itemsOr<T, F>(collection: RegistryCollection<T>, fallback: F): readonly T[] | F {
  if (collection.status === "VERIFIED_VALUE") return collection.items;
  if (collection.status === "VERIFIED_EMPTY") return collection.items;
  return fallback;
}

/**
 * A field observation is well-formed. This is a SHAPE check only: it says the
 * members are present and internally plausible, and it deliberately says
 * nothing about whether the stored digest actually covers them. Verifying that
 * requires the value serializer, and is `fieldIntegrityFailure` below.
 */
export function isWellFormedField<T>(field: RegistryField<T>): boolean {
  if (!field || !isFieldStatus(field.status)) return false;
  if (field.status === "VERIFIED_VALUE") {
    if (field.value === null || field.value === undefined) return false;
  } else if (field.value !== null) return false;
  const provenance = field.provenance;
  return !!provenance &&
    typeof provenance.fieldKey === "string" && provenance.fieldKey.length > 0 &&
    isSha256Hex(provenance.evidenceDigest) &&
    isCanonicalInstant(provenance.observedAt) &&
    isRegistryAccessChannel(provenance.channel) &&
    isSupportedJurisdictionCode(provenance.jurisdiction) &&
    REGISTER_CODE.test(provenance.registerCode ?? "") &&
    registerMatchesJurisdiction(provenance.registerCode, provenance.jurisdiction) &&
    (field.status !== "WITHHELD" || provenance.restriction !== null);
}

// ---------------------------------------------------------------------------
// Evidence digest integrity
//
// `provenance.evidenceDigest` is a claim about the field, and until now nothing
// could check it: every consumer asserted only that the string had the SHAPE of
// a SHA-256 digest. A caller could therefore take a VERIFIED_VALUE field,
// replace its value, its status, its register or the restriction behind a
// WITHHELD claim, and the result still presented a well-formed 64-hex digest
// that no builder questioned.
//
// Recomputing the digest closes that. It needs the same serializer that
// produced the value's canonical form, because the preimage covers the value
// itself and not an opaque rendering of it; so integrity is verified where the
// value's type is known — at the record builders, which own the serializers —
// rather than by a type-erased helper that would have to guess.
// ---------------------------------------------------------------------------

export type FieldIntegrityFailure =
  /** Members missing, mistyped or contradicting the status discriminant. */
  | "FIELD_MALFORMED"
  /** The serializer did not return a string for the stored value. */
  | "VALUE_NOT_SERIALIZABLE"
  /** Every member is well formed, and the stored digest does not cover them. */
  | "EVIDENCE_DIGEST_MISMATCH";

/** The provenance inputs exactly as they were canonicalized, read back off the field. */
function provenanceClaim(provenance: FieldProvenance): ProvenanceInput {
  return {
    jurisdiction: provenance.jurisdiction,
    registerCode: provenance.registerCode,
    channel: provenance.channel,
    sourceLocator: provenance.sourceLocator,
    observedAt: provenance.observedAt,
    registerAsOf: provenance.registerAsOf,
    restriction: provenance.restriction,
  };
}

/**
 * Why a field's stored evidence digest does not cover the field, or null when
 * it does. The serializer must be the one the field was built with.
 */
export function fieldIntegrityFailure<T>(
  field: RegistryField<T>,
  serialize: ValueSerializer<T>,
): FieldIntegrityFailure | null {
  if (!isWellFormedField(field) || typeof serialize !== "function") {
    return "FIELD_MALFORMED";
  }
  let serializedValue: string | null = null;
  if (field.status === "VERIFIED_VALUE") {
    try {
      serializedValue = serialize(field.value);
    } catch {
      return "VALUE_NOT_SERIALIZABLE";
    }
    if (typeof serializedValue !== "string") return "VALUE_NOT_SERIALIZABLE";
  }
  let recomputed: string;
  try {
    recomputed = fieldEvidenceDigest({
      fieldKey: field.provenance.fieldKey,
      status: field.status,
      serializedValue,
      provenance: provenanceClaim(field.provenance),
    });
  } catch {
    return "FIELD_MALFORMED";
  }
  return recomputed === field.provenance.evidenceDigest ? null : "EVIDENCE_DIGEST_MISMATCH";
}

/** True only when the field's stored digest actually covers its value and provenance. */
export function verifyFieldEvidence<T>(
  field: RegistryField<T>,
  serialize: ValueSerializer<T>,
): boolean {
  return fieldIntegrityFailure(field, serialize) === null;
}

/** A collection observation is well-formed. Shape only, as for `isWellFormedField`. */
export function isWellFormedCollection<T>(collection: RegistryCollection<T>): boolean {
  if (!collection || !isFieldStatus(collection.status)) return false;
  if (collection.status === "VERIFIED_VALUE") {
    if (!Array.isArray(collection.items) || collection.items.length === 0 ||
        collection.items.length > MAX_COLLECTION_ITEMS) return false;
  } else if (collection.status === "VERIFIED_EMPTY") {
    if (!Array.isArray(collection.items) || collection.items.length !== 0) return false;
  } else if (collection.items !== null || collection.completeAsserted !== false) return false;
  if (typeof collection.completeAsserted !== "boolean") return false;
  const provenance = collection.provenance;
  return !!provenance &&
    typeof provenance.fieldKey === "string" && provenance.fieldKey.length > 0 &&
    isSha256Hex(provenance.evidenceDigest) &&
    isCanonicalInstant(provenance.observedAt) &&
    isRegistryAccessChannel(provenance.channel) &&
    isSupportedJurisdictionCode(provenance.jurisdiction) &&
    REGISTER_CODE.test(provenance.registerCode ?? "") &&
    registerMatchesJurisdiction(provenance.registerCode, provenance.jurisdiction) &&
    (collection.status !== "WITHHELD" || provenance.restriction !== null);
}

/** The collection counterpart of `fieldIntegrityFailure`. */
export function collectionIntegrityFailure<T>(
  collection: RegistryCollection<T>,
  serialize: ValueSerializer<T>,
): FieldIntegrityFailure | null {
  if (!isWellFormedCollection(collection) || typeof serialize !== "function") {
    return "FIELD_MALFORMED";
  }
  let serializedValue: string | null = null;
  if (collection.status === "VERIFIED_VALUE" || collection.status === "VERIFIED_EMPTY") {
    try {
      serializedValue = answeredCollectionClaim(
        collection.status === "VERIFIED_EMPTY" ? "empty" : "items",
        collection.items ?? [],
        collection.completeAsserted,
        serialize,
      );
    } catch {
      return "VALUE_NOT_SERIALIZABLE";
    }
  }
  let recomputed: string;
  try {
    recomputed = fieldEvidenceDigest({
      fieldKey: collection.provenance.fieldKey,
      status: collection.status,
      serializedValue,
      provenance: provenanceClaim(collection.provenance),
    });
  } catch {
    return "FIELD_MALFORMED";
  }
  return recomputed === collection.provenance.evidenceDigest ? null : "EVIDENCE_DIGEST_MISMATCH";
}

export function verifyCollectionEvidence<T>(
  collection: RegistryCollection<T>,
  serialize: ValueSerializer<T>,
): boolean {
  return collectionIntegrityFailure(collection, serialize) === null;
}
