// AI99 Phase 3a — Phase 2R §16.2 correction 4: a failed refresh must not destroy
// previously observed evidence. All values below are synthetic.
import test from "node:test";
import assert from "node:assert/strict";

import {
  verifiedValue,
  verifiedEmpty,
  unavailable,
  stale,
  withheld,
  notSupported,
} from "../server/b2b/registry-field.ts";
import {
  OBSERVED_FIELD_ENVELOPE_VERSION,
  MAX_OBSERVATION_HISTORY,
  observeField,
  refreshObservedField,
  hasCurrentValue,
  lastKnownValueOr,
  currentStatus,
  observedFieldDigest,
} from "../server/b2b/registry-observation.ts";
import { isSha256Hex } from "../server/b2b/registry-canonical.ts";

const RESTRICTION = Object.freeze({
  code: "PERSONAL_IDENTIFIER_RESTRICTED",
  sourceUrl: "https://example.invalid/fixtures/access-policy",
});

function provenance(observedAt, overrides = {}) {
  return {
    jurisdiction: "EE",
    registerCode: "EE_ARIREGISTER",
    channel: "OPEN_DATA_BULK",
    sourceLocator: "https://example.invalid/fixtures/organization-1.json",
    observedAt,
    registerAsOf: null,
    restriction: null,
    ...overrides,
  };
}

const text = value => String(value);
const DAY_1 = "2026-01-01T00:00:00.000Z";
const DAY_2 = "2026-01-02T00:00:00.000Z";
const DAY_3 = "2026-01-03T00:00:00.000Z";
const DAY_4 = "2026-01-04T00:00:00.000Z";

const value = (name, observedAt) =>
  verifiedValue("organizationName", name, text, provenance(observedAt));

test("AI99 #3a correction4: a first observation opens the envelope in any status", () => {
  const seen = observeField("organizationName", value("Fixture Organization", DAY_1));
  assert.equal(seen.envelopeVersion, OBSERVED_FIELD_ENVELOPE_VERSION);
  assert.equal(seen.fieldKey, "organizationName");
  assert.equal(hasCurrentValue(seen), true);
  assert.equal(lastKnownValueOr(seen, null), "Fixture Organization");
  assert.deepEqual(seen.history, []);
  assert.ok(Object.isFrozen(seen));

  const missing = observeField("organizationName", unavailable("organizationName", provenance(DAY_1)));
  assert.equal(hasCurrentValue(missing), false);
  // Nothing was ever observed, so there is no last known value to offer.
  assert.equal(missing.lastKnownValue, null);
  assert.equal(lastKnownValueOr(missing, "FALLBACK"), "FALLBACK");
});

test("AI99 #3a correction4: a failed refresh preserves the last observed value", () => {
  let envelope = observeField("organizationName", value("Fixture Organization", DAY_1));

  for (const [observedAt, failure] of [
    [DAY_2, unavailable],
    [DAY_3, stale],
    [DAY_4, notSupported],
  ]) {
    envelope = refreshObservedField(envelope, failure("organizationName", provenance(observedAt)));
    // The register is not answering, so there is no current value...
    assert.equal(hasCurrentValue(envelope), false);
    assert.equal(envelope.current.value, null);
    // ...but the evidence we lawfully held is still here.
    assert.equal(lastKnownValueOr(envelope, null), "Fixture Organization");
    assert.equal(envelope.lastKnownValue.status, "VERIFIED_VALUE");
    assert.equal(envelope.lastKnownValue.provenance.observedAt, DAY_1);
  }
  assert.equal(currentStatus(envelope), "NOT_SUPPORTED");
  // Every superseded observation is retained, newest first.
  assert.deepEqual(envelope.history.map(entry => entry.status), [
    "STALE", "UNAVAILABLE", "VERIFIED_VALUE",
  ]);
  assert.deepEqual(envelope.history.map(entry => entry.provenance.observedAt), [
    DAY_3, DAY_2, DAY_1,
  ]);
});

test("AI99 #3a correction4: a withheld refresh preserves it too, with its restriction", () => {
  const first = observeField("nationalIdentityCode",
    verifiedValue("nationalIdentityCode", "SYNTHETIC-0001", text, provenance(DAY_1)));
  const held = refreshObservedField(first,
    withheld("nationalIdentityCode", provenance(DAY_2, { restriction: RESTRICTION })));
  assert.equal(held.current.status, "WITHHELD");
  assert.deepEqual(held.current.provenance.restriction, RESTRICTION);
  assert.equal(lastKnownValueOr(held, null), "SYNTHETIC-0001");
});

test("AI99 #3a correction4: a newer verified value replaces the last known value", () => {
  const first = observeField("organizationName", value("Fixture Organization", DAY_1));
  const failed = refreshObservedField(first, unavailable("organizationName", provenance(DAY_2)));
  const renamed = refreshObservedField(failed, value("Fixture Organization Two", DAY_3));

  assert.equal(hasCurrentValue(renamed), true);
  assert.equal(renamed.current.value, "Fixture Organization Two");
  assert.equal(lastKnownValueOr(renamed, null), "Fixture Organization Two");
  // The earlier name is not lost; it is a change event in the history.
  assert.deepEqual(renamed.history.map(entry => entry.value), [null, "Fixture Organization"]);
});

test("AI99 #3a correction4: an authoritative empty answer does not erase history", () => {
  const first = observeField("vatIdentifier",
    verifiedValue("vatIdentifier", "SYNTHETIC-VAT-1", text, provenance(DAY_1)));
  const emptied = refreshObservedField(first, verifiedEmpty("vatIdentifier", provenance(DAY_2)));

  // VERIFIED_EMPTY is the register's claim that there is no value now...
  assert.equal(emptied.current.status, "VERIFIED_EMPTY");
  assert.equal(hasCurrentValue(emptied), false);
  // ...and the prior observation stays available as history, never as "current".
  assert.equal(lastKnownValueOr(emptied, null), "SYNTHETIC-VAT-1");
  assert.equal(emptied.history.length, 1);
});

test("AI99 #3a correction4: a historical value is never readable as the current one", () => {
  const envelope = refreshObservedField(
    observeField("organizationName", value("Fixture Organization", DAY_1)),
    unavailable("organizationName", provenance(DAY_2)),
  );
  // There is exactly one way to read the current field, and it yields nothing.
  assert.equal(envelope.current.value, null);
  assert.equal(hasCurrentValue(envelope), false);
  // Reading the historical value requires naming it at the call site.
  assert.equal(lastKnownValueOr(envelope, "FALLBACK"), "Fixture Organization");
});

test("AI99 #3a correction4: re-applying an identical observation is idempotent", () => {
  const envelope = observeField("organizationName", value("Fixture Organization", DAY_1));
  const again = refreshObservedField(envelope, value("Fixture Organization", DAY_1));
  assert.equal(again, envelope, "an identical re-read must not append history");
  assert.deepEqual(again.history, []);
});

test("AI99 #3a correction4: out-of-order and conflicting observations fail closed", () => {
  const envelope = refreshObservedField(
    observeField("organizationName", value("Fixture Organization", DAY_2)),
    value("Fixture Organization Two", DAY_3),
  );
  assert.throws(
    () => refreshObservedField(envelope, value("Fixture Organization Three", DAY_1)),
    /cannot be applied out of order/,
  );
  // Two different claims at one instant: the register cannot say both.
  assert.throws(
    () => refreshObservedField(envelope, value("Fixture Organization Four", DAY_3)),
    /cannot share one observedAt/,
  );
});

test("AI99 #3a correction4: the envelope rejects a foreign field and a malformed observation", () => {
  const envelope = observeField("organizationName", value("Fixture Organization", DAY_1));
  assert.throws(
    () => refreshObservedField(envelope, verifiedValue("vatIdentifier", "X", text, provenance(DAY_2))),
    /belongs to a different field key/,
  );
  assert.throws(() => refreshObservedField(envelope, null), /well-formed field observation/);
  assert.throws(
    () => refreshObservedField(envelope, { ...envelope.current, value: null }),
    /well-formed field observation/,
  );
  assert.throws(() => refreshObservedField({}, value("x", DAY_2)), /current observation envelope/);
  assert.throws(() => observeField("", value("x", DAY_1)), /bounded field key/);
});

test("AI99 #3a correction4: bounded history cannot discard the last known value", () => {
  let envelope = observeField("organizationName", value("Fixture Organization", DAY_1));
  // Far more failures than the history bound.
  for (let day = 2; day <= MAX_OBSERVATION_HISTORY + 8; day += 1) {
    const observedAt = `2026-02-${String(day).padStart(2, "0")}T00:00:00.000Z`;
    envelope = refreshObservedField(envelope, unavailable("organizationName", provenance(observedAt)));
  }
  assert.equal(envelope.history.length, MAX_OBSERVATION_HISTORY);
  // The original VERIFIED_VALUE has aged out of the bounded history...
  assert.equal(envelope.history.some(entry => entry.status === "VERIFIED_VALUE"), false);
  // ...and is still retained in its own slot, which the bound never touches.
  assert.equal(lastKnownValueOr(envelope, null), "Fixture Organization");
  assert.equal(envelope.lastKnownValue.provenance.observedAt, DAY_1);
});

test("AI99 #3a correction4: the envelope digest changes if evidence is dropped", () => {
  const first = observeField("organizationName", value("Fixture Organization", DAY_1));
  const refreshed = refreshObservedField(first, unavailable("organizationName", provenance(DAY_2)));
  const digest = observedFieldDigest(refreshed);
  assert.ok(isSha256Hex(digest));
  assert.equal(observedFieldDigest(refreshed), digest);

  // An envelope that lost its history, or its last known value, is a different
  // chain and cannot pass as the same evidence.
  assert.notEqual(observedFieldDigest({ ...refreshed, history: [] }), digest);
  assert.notEqual(observedFieldDigest({ ...refreshed, lastKnownValue: null }), digest);
  assert.notEqual(observedFieldDigest(first), digest);
});
