// Phase 2R §16.2 correction 4 — append-only observation envelope.
//
// The fail-closed rule from slice 1 stands: a STALE, UNAVAILABLE, WITHHELD or
// NOT_SUPPORTED observation exposes no current value. That rule on its own,
// however, would let a failed refresh destroy evidence we lawfully held: last
// week's VERIFIED_VALUE would be overwritten by today's timeout and be gone.
//
// This envelope separates the three questions a reviewer actually asks:
//
//   current        what the register says now, with its own status
//   lastKnownValue the most recent VERIFIED_VALUE ever observed, retained
//                  across every later failure, and replaced only by a newer
//                  VERIFIED_VALUE
//   history        the superseded observations, newest first, append-only and
//                  bounded
//
// Because lastKnownValue is held in its own slot, bounding `history` can never
// discard the last successful observation. `current` is never silently promoted
// from history: a caller that wants the historical value has to ask for it by
// name, so "we saw this once" can never be read as "the register says this now".
//
// This module performs no I/O and holds no state.
import { canonicalDigest } from "./registry-canonical.ts";
import {
  type FieldIntegrityFailure,
  type RegistryField,
  type RegistryCollection,
  type FieldStatus,
  type ValueSerializer,
  collectionIntegrityFailure,
  fieldIntegrityFailure,
  isFieldStatus as isFieldStatusValue,
  isWellFormedField,
} from "./registry-field.ts";

export const OBSERVED_FIELD_ENVELOPE_VERSION = "b2b-observed-field-v1";

/** Bound on retained superseded observations. lastKnownValue is held outside it. */
export const MAX_OBSERVATION_HISTORY = 16;

export type VerifiedField<T> = Extract<RegistryField<T>, { status: "VERIFIED_VALUE" }>;

export interface ObservedField<T> {
  readonly envelopeVersion: typeof OBSERVED_FIELD_ENVELOPE_VERSION;
  readonly fieldKey: string;
  readonly current: RegistryField<T>;
  /** Retained across failed refreshes. Null only if no value was ever observed. */
  readonly lastKnownValue: VerifiedField<T> | null;
  /** Superseded observations, newest first. Append-only, oldest dropped at the bound. */
  readonly history: readonly RegistryField<T>[];
}

function requireWellFormed<T>(fieldKey: string, observation: RegistryField<T>): RegistryField<T> {
  if (typeof fieldKey !== "string" || !/^[a-zA-Z][a-zA-Z0-9_]{1,63}$/.test(fieldKey)) {
    throw new TypeError("A bounded field key is required");
  }
  if (!observation || !isWellFormedField(observation)) {
    throw new TypeError("An observation envelope requires a well-formed field observation");
  }
  if (observation.provenance.fieldKey !== fieldKey) {
    // Filing one field's observation under another field's key would attach real
    // provenance to a claim it does not support.
    throw new TypeError("An observation belongs to a different field key");
  }
  return observation;
}

/** Open an envelope on the first observation of a field, whatever its status. */
export function observeField<T>(
  fieldKey: string,
  observation: RegistryField<T>,
): ObservedField<T> {
  const current = requireWellFormed(fieldKey, observation);
  return Object.freeze({
    envelopeVersion: OBSERVED_FIELD_ENVELOPE_VERSION,
    fieldKey,
    current,
    lastKnownValue: current.status === "VERIFIED_VALUE" ? (current as VerifiedField<T>) : null,
    history: Object.freeze([]) as readonly RegistryField<T>[],
  });
}

/**
 * Apply a newer observation.
 *
 * - The previous `current` is pushed onto `history`; nothing is overwritten.
 * - `lastKnownValue` is carried forward unchanged unless the new observation is
 *   itself VERIFIED_VALUE. A STALE or UNAVAILABLE refresh therefore cannot erase
 *   it, which is the invariant correction 4 requires.
 * - Re-applying the identical observation is idempotent: the same envelope is
 *   returned and no duplicate history entry accumulates, so a retried read
 *   cannot inflate the record.
 * - An out-of-order observation throws. Silently reordering evidence would make
 *   `current` depend on retrieval scheduling rather than on the register.
 */
export function refreshObservedField<T>(
  envelope: ObservedField<T>,
  observation: RegistryField<T>,
): ObservedField<T> {
  if (!envelope || envelope.envelopeVersion !== OBSERVED_FIELD_ENVELOPE_VERSION) {
    throw new TypeError("A current observation envelope is required");
  }
  const next = requireWellFormed(envelope.fieldKey, observation);
  const previous = envelope.current;

  if (next.provenance.observedAt < previous.provenance.observedAt) {
    throw new TypeError("An observation cannot be applied out of order");
  }
  if (next.provenance.evidenceDigest === previous.provenance.evidenceDigest) {
    return envelope;
  }
  if (next.provenance.observedAt === previous.provenance.observedAt) {
    // Same instant, different claim: the register cannot be made to say two
    // things at one time, and we will not pick a winner.
    throw new TypeError("Two different observations cannot share one observedAt");
  }

  const history = Object.freeze([previous, ...envelope.history].slice(0, MAX_OBSERVATION_HISTORY));
  return Object.freeze({
    envelopeVersion: OBSERVED_FIELD_ENVELOPE_VERSION,
    fieldKey: envelope.fieldKey,
    current: next,
    lastKnownValue: next.status === "VERIFIED_VALUE"
      ? (next as VerifiedField<T>)
      : envelope.lastKnownValue,
    history,
  });
}

/** True only when the register currently answers with a value. */
export function hasCurrentValue<T>(envelope: ObservedField<T>): boolean {
  return envelope.current.status === "VERIFIED_VALUE";
}

/**
 * The last value ever observed, or the fallback. Deliberately a separate call
 * from reading `current`: a caller has to decide, at its own call site, that a
 * historical value is admissible for what it is doing.
 */
export function lastKnownValueOr<T, F>(envelope: ObservedField<T>, fallback: F): T | F {
  return envelope.lastKnownValue === null ? fallback : envelope.lastKnownValue.value;
}

export function currentStatus<T>(envelope: ObservedField<T>): FieldStatus {
  return envelope.current.status;
}

export const OBSERVED_FIELD_DIGEST_DOMAIN = "b2b.registry.observed-field";

/**
 * Digest over the envelope's evidence chain: the current claim, the retained
 * last-known claim and every superseded claim, in order. A refresh that dropped
 * history would change this digest, so evidence loss is detectable.
 */
export function observedFieldDigest<T>(envelope: ObservedField<T>): string {
  return canonicalDigest(OBSERVED_FIELD_DIGEST_DOMAIN, [
    envelope.envelopeVersion,
    envelope.fieldKey,
    envelope.current.provenance.evidenceDigest,
    envelope.lastKnownValue?.provenance.evidenceDigest ?? null,
    String(envelope.history.length),
    ...envelope.history.map(entry => entry.provenance.evidenceDigest),
  ]);
}

// ---------------------------------------------------------------------------
// The collection counterpart. Same invariant, same reason: a refresh that fails
// must not destroy the member list we lawfully held, and an unanswered refresh
// must not be readable as "the set is now empty".
// ---------------------------------------------------------------------------

export type AnsweredCollection<T> = Extract<
  RegistryCollection<T>,
  { status: "VERIFIED_VALUE" | "VERIFIED_EMPTY" }
>;

export interface ObservedCollection<T> {
  readonly envelopeVersion: typeof OBSERVED_FIELD_ENVELOPE_VERSION;
  readonly fieldKey: string;
  readonly current: RegistryCollection<T>;
  /**
   * The most recent answered collection — VERIFIED_VALUE or the register's
   * explicit VERIFIED_EMPTY claim. Retained across later failures.
   */
  readonly lastAnswered: AnsweredCollection<T> | null;
  readonly history: readonly RegistryCollection<T>[];
}

function isAnswered<T>(collection: RegistryCollection<T>): collection is AnsweredCollection<T> {
  return collection.status === "VERIFIED_VALUE" || collection.status === "VERIFIED_EMPTY";
}

function requireWellFormedCollection<T>(
  fieldKey: string,
  collection: RegistryCollection<T>,
): RegistryCollection<T> {
  if (typeof fieldKey !== "string" || !/^[a-zA-Z][a-zA-Z0-9_]{1,63}$/.test(fieldKey)) {
    throw new TypeError("A bounded field key is required");
  }
  if (!collection || !isFieldStatusValue(collection.status) || !collection.provenance) {
    throw new TypeError("An observation envelope requires a well-formed collection observation");
  }
  if (collection.provenance.fieldKey !== fieldKey) {
    throw new TypeError("An observation belongs to a different field key");
  }
  if (isAnswered(collection)) {
    if (!Array.isArray(collection.items)) {
      throw new TypeError("An answered collection must carry an items array");
    }
    if (collection.status === "VERIFIED_EMPTY" && collection.items.length !== 0) {
      throw new TypeError("A VERIFIED_EMPTY collection cannot carry items");
    }
  } else if (collection.items !== null || collection.completeAsserted !== false) {
    throw new TypeError("An unanswered collection must carry null items and assert nothing");
  }
  return collection;
}

export function observeCollection<T>(
  fieldKey: string,
  collection: RegistryCollection<T>,
): ObservedCollection<T> {
  const current = requireWellFormedCollection(fieldKey, collection);
  return Object.freeze({
    envelopeVersion: OBSERVED_FIELD_ENVELOPE_VERSION,
    fieldKey,
    current,
    lastAnswered: isAnswered(current) ? current : null,
    history: Object.freeze([]) as readonly RegistryCollection<T>[],
  });
}

export function refreshObservedCollection<T>(
  envelope: ObservedCollection<T>,
  collection: RegistryCollection<T>,
): ObservedCollection<T> {
  if (!envelope || envelope.envelopeVersion !== OBSERVED_FIELD_ENVELOPE_VERSION) {
    throw new TypeError("A current observation envelope is required");
  }
  const next = requireWellFormedCollection(envelope.fieldKey, collection);
  const previous = envelope.current;
  if (next.provenance.observedAt < previous.provenance.observedAt) {
    throw new TypeError("An observation cannot be applied out of order");
  }
  if (next.provenance.evidenceDigest === previous.provenance.evidenceDigest) {
    return envelope;
  }
  if (next.provenance.observedAt === previous.provenance.observedAt) {
    throw new TypeError("Two different observations cannot share one observedAt");
  }
  return Object.freeze({
    envelopeVersion: OBSERVED_FIELD_ENVELOPE_VERSION,
    fieldKey: envelope.fieldKey,
    current: next,
    lastAnswered: isAnswered(next) ? next : envelope.lastAnswered,
    history: Object.freeze([previous, ...envelope.history].slice(0, MAX_OBSERVATION_HISTORY)),
  });
}

/** Items of the current collection if it was answered, else the fallback. */
export function currentItemsOr<T, F>(envelope: ObservedCollection<T>, fallback: F): readonly T[] | F {
  return isAnswered(envelope.current) ? envelope.current.items : fallback;
}

/**
 * Items of the last answered collection, or the fallback. A separate call from
 * reading the current one, for the same reason as `lastKnownValueOr`.
 */
export function lastAnsweredItemsOr<T, F>(
  envelope: ObservedCollection<T>,
  fallback: F,
): readonly T[] | F {
  return envelope.lastAnswered === null ? fallback : envelope.lastAnswered.items;
}

export const OBSERVED_COLLECTION_DIGEST_DOMAIN = "b2b.registry.observed-collection";

export function observedCollectionDigest<T>(envelope: ObservedCollection<T>): string {
  return canonicalDigest(OBSERVED_COLLECTION_DIGEST_DOMAIN, [
    envelope.envelopeVersion,
    envelope.fieldKey,
    envelope.current.provenance.evidenceDigest,
    envelope.lastAnswered?.provenance.evidenceDigest ?? null,
    String(envelope.history.length),
    ...envelope.history.map(entry => entry.provenance.evidenceDigest),
  ]);
}

// ---------------------------------------------------------------------------
// Retained-observation integrity
//
// R3-P2-01: the envelope is append-only, and until now only `current` was ever
// checked against its own evidence digest. `lastKnownValue` and `history` are
// read as evidence too — `lastKnownValueOr` and `lastAnsweredItemsOr` exist for
// exactly that — so a retained observation whose value had been edited after
// the fact was indistinguishable from a sound one, and the envelope digest
// covered only the claim string it presented.
//
// These helpers apply the SAME integrity check the current observation already
// gets, to every slot the envelope retains. They change nothing about the
// append-only semantics: a failed refresh still retains everything it held, and
// nothing here drops or rewrites a retained observation. They only answer
// whether a retained observation may be trusted, so a caller can refuse an
// invalid one instead of reading it.
// ---------------------------------------------------------------------------

/** Which retained slot an integrity failure was found in. */
export type ObservationSlot = "current" | "lastKnownValue" | "lastAnswered" | "history";

export interface ObservationIntegrityFailure {
  readonly slot: ObservationSlot;
  /** The history position, or null for a single-observation slot. */
  readonly index: number | null;
  readonly failure: FieldIntegrityFailure;
}

const integrityFailure = (
  slot: ObservationSlot,
  index: number | null,
  failure: FieldIntegrityFailure,
): ObservationIntegrityFailure => Object.freeze({ slot, index, failure });

/** A retained observation filed under another field key is not this field's evidence. */
const slotKeyMismatch = (
  fieldKey: string,
  observation: { readonly provenance?: { readonly fieldKey?: string } } | null,
): boolean => observation?.provenance?.fieldKey !== fieldKey;

/**
 * Why any observation this envelope retains fails its own evidence digest, or
 * null when every one of them holds. The serializer must be the one the field's
 * values were built with, exactly as for `fieldIntegrityFailure`.
 */
export function observedFieldIntegrityFailure<T>(
  envelope: ObservedField<T>,
  serialize: ValueSerializer<T>,
): ObservationIntegrityFailure | null {
  if (!envelope || envelope.envelopeVersion !== OBSERVED_FIELD_ENVELOPE_VERSION ||
      typeof envelope.fieldKey !== "string" || !Array.isArray(envelope.history)) {
    return integrityFailure("current", null, "FIELD_MALFORMED");
  }
  const slots: readonly (readonly [ObservationSlot, number | null, RegistryField<T> | null])[] = [
    ["current", null, envelope.current],
    ["lastKnownValue", null, envelope.lastKnownValue],
    ...envelope.history.map((entry, index) =>
      ["history" as const, index, entry] as const),
  ];
  for (const [slot, index, observation] of slots) {
    // A null lastKnownValue is the ordinary "never observed a value" state.
    if (observation === null) continue;
    if (slotKeyMismatch(envelope.fieldKey, observation)) {
      return integrityFailure(slot, index, "FIELD_MALFORMED");
    }
    if (slot === "lastKnownValue" && observation.status !== "VERIFIED_VALUE") {
      // The slot asserts a value was observed; any other status contradicts it.
      return integrityFailure(slot, index, "FIELD_MALFORMED");
    }
    const failure = fieldIntegrityFailure(observation, serialize);
    if (failure !== null) return integrityFailure(slot, index, failure);
  }
  return null;
}

/** The collection counterpart. `lastAnswered` replaces `lastKnownValue`. */
export function observedCollectionIntegrityFailure<T>(
  envelope: ObservedCollection<T>,
  serialize: ValueSerializer<T>,
): ObservationIntegrityFailure | null {
  if (!envelope || envelope.envelopeVersion !== OBSERVED_FIELD_ENVELOPE_VERSION ||
      typeof envelope.fieldKey !== "string" || !Array.isArray(envelope.history)) {
    return integrityFailure("current", null, "FIELD_MALFORMED");
  }
  const slots: readonly (readonly [ObservationSlot, number | null, RegistryCollection<T> | null])[] = [
    ["current", null, envelope.current],
    ["lastAnswered", null, envelope.lastAnswered],
    ...envelope.history.map((entry, index) =>
      ["history" as const, index, entry] as const),
  ];
  for (const [slot, index, observation] of slots) {
    if (observation === null) continue;
    if (slotKeyMismatch(envelope.fieldKey, observation)) {
      return integrityFailure(slot, index, "FIELD_MALFORMED");
    }
    if (slot === "lastAnswered" && !isAnswered(observation)) {
      return integrityFailure(slot, index, "FIELD_MALFORMED");
    }
    const failure = collectionIntegrityFailure(observation, serialize);
    if (failure !== null) return integrityFailure(slot, index, failure);
  }
  return null;
}

/**
 * Every observation this envelope retains, in slot order, so a caller that must
 * validate the items inside a retained collection can reach them all without
 * knowing the envelope's internal shape. Order is current, last answered, then
 * history newest first; `lastAnswered` is skipped when it is the same object as
 * `current`, which is the usual case for an answered refresh.
 */
export function retainedCollectionObservations<T>(
  envelope: ObservedCollection<T>,
): readonly (readonly [ObservationSlot, number | null, RegistryCollection<T>])[] {
  const slots: (readonly [ObservationSlot, number | null, RegistryCollection<T>])[] = [
    ["current", null, envelope.current],
  ];
  if (envelope.lastAnswered !== null && envelope.lastAnswered !== envelope.current) {
    slots.push(["lastAnswered", null, envelope.lastAnswered]);
  }
  envelope.history.forEach((entry, index) => slots.push(["history", index, entry]));
  return Object.freeze(slots);
}
