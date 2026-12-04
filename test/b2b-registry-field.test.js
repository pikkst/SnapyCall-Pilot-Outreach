// AI99 Phase 3a slice 1 — observation field primitives.
//
// The contract under test: missing data is never convertible into a verified
// empty value, and no absent status can carry a readable value.
import test from "node:test";
import assert from "node:assert/strict";

import {
  FIELD_STATUSES,
  REGISTRY_ACCESS_CHANNELS,
  MAX_COLLECTION_ITEMS,
  FIELD_EVIDENCE_DOMAIN,
  isFieldStatus,
  isRegistryAccessChannel,
  fieldEvidenceDigest,
  verifiedValue,
  absentField,
  verifiedEmpty,
  withheld,
  unavailable,
  stale,
  notSupported,
  verifiedCollection,
  emptyCollection,
  absentCollection,
  hasValue,
  valueOr,
  itemsOr,
  isWellFormedField,
  isWellFormedCollection,
  collectionItemsDigest,
  fieldIntegrityFailure,
  verifyFieldEvidence,
  collectionIntegrityFailure,
  verifyCollectionEvidence,
} from "../server/b2b/registry-field.ts";
import { canonicalBytes, isSha256Hex } from "../server/b2b/registry-canonical.ts";
import { US_STATE_CODES } from "../server/b2b/registry-jurisdiction.ts";

const OBSERVED_AT = "2026-01-02T03:04:05.678Z";

/** Synthetic provenance. No real registry record or personal data is used. */
function provenance(overrides = {}) {
  return {
    jurisdiction: "EE",
    registerCode: "EE_ARIREGISTER",
    channel: "OPEN_DATA_BULK",
    sourceLocator: "https://example.invalid/fixtures/organization-1.json",
    observedAt: OBSERVED_AT,
    registerAsOf: null,
    restriction: null,
    ...overrides,
  };
}

const RESTRICTION = Object.freeze({
  code: "PERSONAL_IDENTIFIER_RESTRICTED",
  sourceUrl: "https://example.invalid/fixtures/access-policy",
});

const text = value => String(value);

test("AI99 #3a slice1: the six observation statuses are fixed and closed", () => {
  assert.deepEqual([...FIELD_STATUSES], [
    "VERIFIED_VALUE",
    "VERIFIED_EMPTY",
    "WITHHELD",
    "UNAVAILABLE",
    "STALE",
    "NOT_SUPPORTED",
  ]);
  assert.ok(Object.isFrozen(FIELD_STATUSES));
  for (const status of FIELD_STATUSES) assert.ok(isFieldStatus(status));
  for (const bogus of ["SUPPORTED", "CONDITIONAL", "UNKNOWN", "verified_value", "", null, 1]) {
    assert.equal(isFieldStatus(bogus), false, `${String(bogus)} must not be a FieldStatus`);
  }
});

test("AI99 #3a slice1: access channels are closed and separate from statuses", () => {
  assert.deepEqual([...REGISTRY_ACCESS_CHANNELS], [
    "OPEN_DATA_BULK",
    "REGISTRY_REST",
    "REGISTRY_SOAP",
    "MANUAL_PORTAL_ONLY",
    "UNAVAILABLE",
    "UNKNOWN",
  ]);
  assert.ok(isRegistryAccessChannel("MANUAL_PORTAL_ONLY"));
  assert.equal(isRegistryAccessChannel("SCRAPE"), false);
  // "UNAVAILABLE" is the only name shared with FieldStatus, and it is a
  // different vocabulary: a channel is not an observation.
  assert.equal(isFieldStatus("OPEN_DATA_BULK"), false);
});

test("AI99 #3a slice1: every status is constructible and serializes exactly once", () => {
  const built = new Map();
  built.set("VERIFIED_VALUE", verifiedValue("legalName", "Fixture Organization", text, provenance()));
  built.set("VERIFIED_EMPTY", verifiedEmpty("tradeName", provenance()));
  built.set("WITHHELD", withheld("personalIdentifier", provenance({ restriction: RESTRICTION })));
  built.set("UNAVAILABLE", unavailable("registryAddress", provenance()));
  built.set("STALE", stale("statusCode", provenance()));
  built.set("NOT_SUPPORTED", notSupported("officerList", provenance()));

  assert.deepEqual([...built.keys()], [...FIELD_STATUSES]);
  const digests = new Set();
  for (const [status, field] of built) {
    assert.equal(field.status, status);
    assert.ok(Object.isFrozen(field), `${status} field must be frozen`);
    assert.ok(isWellFormedField(field), `${status} field must be well-formed`);
    assert.ok(isSha256Hex(field.provenance.evidenceDigest));
    // Provenance never repeats the discriminant: one source of truth only.
    assert.equal("status" in field.provenance, false);
    digests.add(field.provenance.evidenceDigest);
  }
  // Six distinct statuses over different field keys produce six distinct digests.
  assert.equal(digests.size, 6);
});

test("AI99 #3a slice1: an absent field has no readable value on any status", () => {
  for (const status of FIELD_STATUSES.filter(s => s !== "VERIFIED_VALUE")) {
    const field = absentField("legalName", status, provenance(
      status === "WITHHELD" ? { restriction: RESTRICTION } : {},
    ));
    assert.equal(field.value, null, `${status} must carry a null value`);
    assert.equal(hasValue(field), false);
    assert.equal(valueOr(field, "FALLBACK"), "FALLBACK");
  }
  const present = verifiedValue("legalName", "Fixture Organization", text, provenance());
  assert.equal(hasValue(present), true);
  assert.equal(valueOr(present, "FALLBACK"), "Fixture Organization");
});

test("AI99 #3a slice1: VERIFIED_EMPTY, UNAVAILABLE and NOT_SUPPORTED never collapse together", () => {
  const empty = verifiedEmpty("tradeName", provenance());
  const missing = unavailable("tradeName", provenance());
  const unsupported = notSupported("tradeName", provenance());

  // Identical field key, identical provenance inputs, three different claims.
  assert.notEqual(empty.provenance.evidenceDigest, missing.provenance.evidenceDigest);
  assert.notEqual(empty.provenance.evidenceDigest, unsupported.provenance.evidenceDigest);
  assert.notEqual(missing.provenance.evidenceDigest, unsupported.provenance.evidenceDigest);

  // And none of them is readable as a value.
  for (const field of [empty, missing, unsupported]) {
    assert.equal(valueOr(field, undefined), undefined);
  }
});

test("AI99 #3a slice1: VERIFIED_VALUE rejects a missing value and a bad serializer", () => {
  assert.throws(() => verifiedValue("legalName", null, text, provenance()), /actual observed value/);
  assert.throws(() => verifiedValue("legalName", undefined, text, provenance()), /actual observed value/);
  assert.throws(
    () => verifiedValue("legalName", "x", () => 42, provenance()),
    /serializer must return a string/,
  );
});

test("AI99 #3a slice1: VERIFIED_VALUE cannot be reached through absentField", () => {
  assert.throws(() => absentField("legalName", "VERIFIED_VALUE", provenance()), /five non-value statuses/);
  assert.throws(() => absentField("legalName", "SUPPORTED", provenance()), /five non-value statuses/);
});

test("AI99 #3a slice1: a withheld personal identifier requires the restriction imposing it", () => {
  // Phase 2R: a personal identifier that the register redacts is WITHHELD, and
  // the claim is only admissible with the operator statement behind it.
  assert.throws(() => withheld("personalIdentifier", provenance()), /requires the restriction/);
  assert.throws(
    () => absentCollection("representatives", "WITHHELD", provenance()),
    /requires the restriction/,
  );

  const field = withheld("personalIdentifier", provenance({ restriction: RESTRICTION }));
  assert.equal(field.status, "WITHHELD");
  assert.equal(field.value, null);
  assert.deepEqual(field.provenance.restriction, RESTRICTION);
  assert.ok(Object.isFrozen(field.provenance.restriction));

  // A missing identifier is a different claim from a withheld one.
  const missing = unavailable("personalIdentifier", provenance());
  assert.notEqual(field.provenance.evidenceDigest, missing.provenance.evidenceDigest);
  assert.equal(missing.provenance.restriction, null);
});

test("AI99 #3a slice1: a restriction must be a stable code with an https statement URL", () => {
  for (const restriction of [
    { code: "lowercase_code", sourceUrl: RESTRICTION.sourceUrl },
    { code: "OK_CODE", sourceUrl: "http://example.invalid/policy" },
    { code: "OK_CODE", sourceUrl: "" },
    { code: "", sourceUrl: RESTRICTION.sourceUrl },
  ]) {
    assert.throws(
      () => withheld("personalIdentifier", provenance({ restriction })),
      /bounded field restriction code and https source URL/,
    );
  }
});

test("AI99 #3a slice1: provenance inputs are validated, never coerced", () => {
  assert.throws(() => verifiedValue("", "x", text, provenance()), /bounded field key/);
  assert.throws(() => verifiedValue("9bad", "x", text, provenance()), /bounded field key/);
  assert.throws(() => verifiedValue("a".repeat(65), "x", text, provenance()), /bounded field key/);
  assert.throws(
    () => verifiedValue("legalName", "x", text, provenance({ jurisdiction: "ee" })),
    /Jurisdiction, register code, channel and observedAt/,
  );
  assert.throws(
    () => verifiedValue("legalName", "x", text, provenance({ registerCode: "ee_ariregister" })),
    /Jurisdiction, register code, channel and observedAt/,
  );
  assert.throws(
    () => verifiedValue("legalName", "x", text, provenance({ channel: "PORTAL" })),
    /Jurisdiction, register code, channel and observedAt/,
  );
  for (const observedAt of ["2026-01-02", "2026-01-02T03:04:05Z", "2026-13-02T03:04:05.678Z", ""]) {
    assert.throws(
      () => verifiedValue("legalName", "x", text, provenance({ observedAt })),
      /Jurisdiction, register code, channel and observedAt/,
      `observedAt ${observedAt} must be rejected`,
    );
  }
  assert.throws(
    () => verifiedValue("legalName", "x", text, provenance({ registerAsOf: "2026-01-02" })),
    /registerAsOf must be a canonical instant/,
  );
  for (const sourceLocator of ["http://example.invalid/a", "ftp://example.invalid", "example.invalid"]) {
    assert.throws(
      () => verifiedValue("legalName", "x", text, provenance({ sourceLocator })),
      /must be an https URL or a urn/,
    );
  }
  // A locator is optional: an open-data row may be identified by a urn.
  assert.equal(
    verifiedValue("legalName", "x", text, provenance({ sourceLocator: null })).provenance.sourceLocator,
    null,
  );
  assert.equal(
    verifiedValue("legalName", "x", text, provenance({ sourceLocator: "urn:fixture:row:1" }))
      .provenance.sourceLocator,
    "urn:fixture:row:1",
  );
});

test("AI99 #3a slice1: the field digest is domain-separated and injective", () => {
  const base = {
    fieldKey: "legalName",
    status: "VERIFIED_VALUE",
    serializedValue: "Fixture Organization",
    provenance: provenance(),
  };
  const digest = fieldEvidenceDigest(base);
  assert.ok(isSha256Hex(digest));
  assert.equal(fieldEvidenceDigest(base), digest, "the digest must be deterministic");

  // Domain separation: the same tuple under another domain is a different digest.
  assert.equal(FIELD_EVIDENCE_DOMAIN, "b2b.registry.field");
  assert.ok(canonicalBytes(FIELD_EVIDENCE_DOMAIN, ["legalName"]).includes(FIELD_EVIDENCE_DOMAIN));

  // Every component of the claim changes the digest.
  const variants = [
    { ...base, fieldKey: "tradeName" },
    { ...base, status: "STALE" },
    { ...base, serializedValue: "Fixture Organizatio" },
    { ...base, serializedValue: null },
    { ...base, provenance: provenance({ jurisdiction: "FI" }) },
    { ...base, provenance: provenance({ registerCode: "UK_COMPANIES_HOUSE" }) },
    { ...base, provenance: provenance({ channel: "REGISTRY_REST" }) },
    { ...base, provenance: provenance({ sourceLocator: null }) },
    { ...base, provenance: provenance({ observedAt: "2026-01-02T03:04:05.679Z" }) },
    { ...base, provenance: provenance({ registerAsOf: OBSERVED_AT }) },
    { ...base, provenance: provenance({ restriction: RESTRICTION }) },
  ];
  const seen = new Set([digest]);
  for (const variant of variants) {
    const next = fieldEvidenceDigest(variant);
    assert.equal(seen.has(next), false, `digest collision for ${JSON.stringify(Object.keys(variant))}`);
    seen.add(next);
  }
});

test("AI99 #3a slice1: a shifted boundary between field key and value cannot collide", () => {
  // The §16.2 correction: "ab"+"c" and "a"+"bc" must not hash alike.
  const left = fieldEvidenceDigest({
    fieldKey: "ab", status: "VERIFIED_VALUE", serializedValue: "c", provenance: provenance(),
  });
  const right = fieldEvidenceDigest({
    fieldKey: "a", status: "VERIFIED_VALUE", serializedValue: "bc", provenance: provenance(),
  });
  assert.notEqual(left, right);
});

test("AI99 #3a slice1: a digest over a typed value is not the digest over its text", () => {
  const asNumber = verifiedValue("employeeCount", 1, v => `n:${v}`, provenance());
  const asText = verifiedValue("employeeCount", "1", v => `s:${v}`, provenance());
  assert.notEqual(asNumber.provenance.evidenceDigest, asText.provenance.evidenceDigest);
});

test("AI99 #3a slice1: an unanswered collection is null, never an empty list", () => {
  for (const status of ["UNAVAILABLE", "STALE", "NOT_SUPPORTED"]) {
    const collection = absentCollection("representatives", status, provenance());
    assert.equal(collection.status, status);
    assert.equal(collection.items, null, `${status} items must be null`);
    assert.equal(collection.completeAsserted, false);
    assert.equal(itemsOr(collection, "FALLBACK"), "FALLBACK");
  }
  const held = absentCollection("representatives", "WITHHELD", provenance({ restriction: RESTRICTION }));
  assert.equal(held.items, null);
  assert.equal(itemsOr(held, "FALLBACK"), "FALLBACK");

  for (const status of ["VERIFIED_VALUE", "VERIFIED_EMPTY", "SUPPORTED"]) {
    assert.throws(
      () => absentCollection("representatives", status, provenance()),
      /requires WITHHELD, UNAVAILABLE, STALE or NOT_SUPPORTED/,
    );
  }
});

test("AI99 #3a slice1: an explicitly empty collection is a claim and is iterable", () => {
  const empty = emptyCollection("representatives", provenance());
  assert.equal(empty.status, "VERIFIED_EMPTY");
  assert.deepEqual(empty.items, []);
  assert.deepEqual(itemsOr(empty, "FALLBACK"), []);
  assert.notEqual(
    empty.provenance.evidenceDigest,
    absentCollection("representatives", "UNAVAILABLE", provenance()).provenance.evidenceDigest,
  );
});

test("AI99 #3a slice1: a verified collection is bounded, frozen and order-sensitive", () => {
  const items = ["ROLE_A", "ROLE_B"];
  const collection = verifiedCollection("roles", items, text, provenance(), { completeAsserted: true });
  assert.equal(collection.status, "VERIFIED_VALUE");
  assert.deepEqual(collection.items, items);
  assert.equal(collection.completeAsserted, true);
  assert.ok(Object.isFrozen(collection.items));

  // The stored items are a copy: later caller mutation cannot rewrite evidence.
  items.push("ROLE_C");
  assert.deepEqual(collection.items, ["ROLE_A", "ROLE_B"]);

  const reordered = verifiedCollection("roles", ["ROLE_B", "ROLE_A"], text, provenance(), {
    completeAsserted: true,
  });
  assert.notEqual(collection.provenance.evidenceDigest, reordered.provenance.evidenceDigest);

  assert.throws(
    () => verifiedCollection("roles", new Array(MAX_COLLECTION_ITEMS + 1).fill("ROLE_A"), text, provenance()),
    /bounded observed collection/,
  );
  assert.throws(() => verifiedCollection("roles", "ROLE_A", text, provenance()), /bounded observed collection/);
});

test("AI99 #3a slice1: an empty verified collection becomes an explicit VERIFIED_EMPTY claim", () => {
  const collection = verifiedCollection("roles", [], text, provenance());
  assert.equal(collection.status, "VERIFIED_EMPTY");
  assert.deepEqual(collection.items, []);
  assert.equal(
    collection.provenance.evidenceDigest,
    emptyCollection("roles", provenance()).provenance.evidenceDigest,
  );
});

test("AI99 #3a slice1: isWellFormedField rejects a hand-built inconsistent field", () => {
  const good = verifiedValue("legalName", "Fixture Organization", text, provenance());
  assert.ok(isWellFormedField(good));

  // A value smuggled onto an absent status.
  assert.equal(isWellFormedField({ ...unavailable("legalName", provenance()), value: "x" }), false);
  // A VERIFIED_VALUE with nothing in it.
  assert.equal(isWellFormedField({ ...good, value: null }), false);
  // A WITHHELD field with its restriction stripped out.
  const held = withheld("personalIdentifier", provenance({ restriction: RESTRICTION }));
  assert.equal(
    isWellFormedField({ ...held, provenance: { ...held.provenance, restriction: null } }),
    false,
  );
  // A non-digest in the digest slot, and a non-instant observedAt.
  assert.equal(
    isWellFormedField({ ...good, provenance: { ...good.provenance, evidenceDigest: "not-a-digest" } }),
    false,
  );
  assert.equal(
    isWellFormedField({ ...good, provenance: { ...good.provenance, observedAt: "2026-01-02" } }),
    false,
  );
  assert.equal(isWellFormedField({ ...good, status: "SUPPORTED" }), false);
  assert.equal(isWellFormedField(null), false);
});

test("AI99 #3a slice1: provenance records the field key it belongs to", () => {
  // The field key has no other representation in the field object, so an
  // envelope or record can only reject a foreign observation if it is recorded.
  const field = verifiedValue("legalName", "Fixture Organization", text, provenance());
  assert.equal(field.provenance.fieldKey, "legalName");
  assert.equal(unavailable("tradeName", provenance()).provenance.fieldKey, "tradeName");
  assert.equal(emptyCollection("roles", provenance()).provenance.fieldKey, "roles");
  assert.equal(
    isWellFormedField({ ...field, provenance: { ...field.provenance, fieldKey: "" } }),
    false,
  );
});

test("AI99 #3a slice1: a collection digest is a bounded, order-sensitive fold", () => {
  // Concatenating every serialized item into one canonical part would exceed
  // the bounded part length well inside MAX_COLLECTION_ITEMS, so the digest is
  // folded item by item instead.
  const many = new Array(MAX_COLLECTION_ITEMS).fill(null).map((_, index) => "a".repeat(64) + index);
  const big = verifiedCollection("roles", many, text, provenance());
  assert.equal(big.status, "VERIFIED_VALUE");
  assert.ok(isSha256Hex(big.provenance.evidenceDigest));

  // Order matters, item boundaries cannot shift, and the count is part of it.
  const digestOf = items =>
    collectionItemsDigest(items, text);
  assert.notEqual(digestOf(["a", "b"]), digestOf(["b", "a"]));
  assert.notEqual(digestOf(["ab", "c"]), digestOf(["a", "bc"]));
  assert.notEqual(digestOf([]), digestOf([""]));
  assert.equal(digestOf(["a", "b"]), digestOf(["a", "b"]));
  assert.throws(() => collectionItemsDigest(["a"], () => 1), /serializer must return a string/);
});

// ---------------------------------------------------------------------------
// P1-01 — jurisdiction provenance
// ---------------------------------------------------------------------------

test("AI99 #3a P1-01: field provenance accepts state-qualified US jurisdictions", () => {
  // The whole US path was previously unreachable from this module: the local
  // /^[A-Z]{2}$/ accepted "EE" and refused every "US-XX" the catalogue builds.
  for (const state of US_STATE_CODES) {
    const field = verifiedValue("organizationName", "Fixture", text, provenance({
      jurisdiction: `US-${state}`,
      registerCode: `US_${state}_STATE_REGISTER`,
      channel: "UNKNOWN",
    }));
    assert.equal(field.provenance.jurisdiction, `US-${state}`);
    assert.ok(isWellFormedField(field));
    assert.ok(verifyFieldEvidence(field, text));
  }
  // The three codes the directive names, and the two pre-existing countries.
  for (const [jurisdiction, registerCode] of [
    ["US-CA", "US_CA_STATE_REGISTER"],
    ["US-DE", "US_DE_STATE_REGISTER"],
    ["US-NY", "US_NY_STATE_REGISTER"],
    ["EE", "EE_ARIREGISTER"],
    ["GB", "UK_COMPANIES_HOUSE"],
  ]) {
    assert.ok(verifiedValue("organizationName", "Fixture", text, provenance({
      jurisdiction, registerCode, channel: "UNKNOWN",
    })));
  }

  // Malformed subdivisions and unsupported jurisdiction values.
  for (const jurisdiction of [
    "US-DC", "US-PR", "US-ZZ", "US-CAL", "US-0", "US-", "-CA",
    "EE-XX", "GB-ENG", "us-ca", "USCA", "US_CA", "US-CA-X", "", null, undefined, 42,
  ]) {
    assert.throws(
      () => verifiedValue("organizationName", "Fixture", text, provenance({
        jurisdiction, registerCode: "US_CA_STATE_REGISTER", channel: "UNKNOWN",
      })),
      /Jurisdiction, register code, channel and observedAt|does not issue for/,
      `jurisdiction ${String(jurisdiction)} must be rejected`,
    );
  }

  // Register/jurisdiction mismatch: the exact case from the finding.
  assert.throws(
    () => verifiedValue("organizationName", "Fixture", text, provenance({
      jurisdiction: "US-CA", registerCode: "US_NY_STATE_REGISTER", channel: "UNKNOWN",
    })),
    /states a jurisdiction its register does not issue for/,
  );
  assert.throws(
    () => verifiedValue("organizationName", "Fixture", text, provenance({
      jurisdiction: "GB", registerCode: "EE_ARIREGISTER",
    })),
    /states a jurisdiction its register does not issue for/,
  );
  assert.throws(
    () => verifiedValue("organizationName", "Fixture", text, provenance({
      jurisdiction: "US", registerCode: "US_CA_STATE_REGISTER", channel: "UNKNOWN",
    })),
    /states a jurisdiction its register does not issue for/,
  );
  // A register with no established owner constrains nothing, so EDGAR's own
  // country-only capability row still produces observations.
  assert.ok(verifiedValue("organizationName", "Fixture", text, provenance({
    jurisdiction: "US", registerCode: "US_SEC_EDGAR", channel: "REGISTRY_REST",
  })));
});

// ---------------------------------------------------------------------------
// P2-01 — the restriction source URL is part of the claim
// ---------------------------------------------------------------------------

test("AI99 #3a P2-01: the restriction source URL changes the evidence digest", () => {
  const withRestriction = sourceUrl => withheld("nationalIdentityCode", provenance({
    restriction: { code: RESTRICTION.code, sourceUrl },
  }));
  const first = withRestriction("https://example.invalid/fixtures/access-policy");
  const second = withRestriction("https://example.invalid/fixtures/other-policy");
  // Identical inputs produce identical digests.
  assert.equal(
    withRestriction("https://example.invalid/fixtures/access-policy").provenance.evidenceDigest,
    first.provenance.evidenceDigest,
  );
  // A different attributed statement is different evidence.
  assert.notEqual(second.provenance.evidenceDigest, first.provenance.evidenceDigest);
  // The code still participates too, independently of the URL.
  assert.notEqual(
    withheld("nationalIdentityCode", provenance({
      restriction: { code: "OTHER_RESTRICTION", sourceUrl: RESTRICTION.sourceUrl },
    })).provenance.evidenceDigest,
    withheld("nationalIdentityCode", provenance({ restriction: RESTRICTION }))
      .provenance.evidenceDigest,
  );
  // And it is covered for a collection as well as a field.
  assert.notEqual(
    absentCollection("alternativeNames", "WITHHELD", provenance({
      restriction: { code: RESTRICTION.code, sourceUrl: "https://example.invalid/a" },
    })).provenance.evidenceDigest,
    absentCollection("alternativeNames", "WITHHELD", provenance({
      restriction: { code: RESTRICTION.code, sourceUrl: "https://example.invalid/b" },
    })).provenance.evidenceDigest,
  );
});

// ---------------------------------------------------------------------------
// P1-05 — evidence digest integrity, one mutation category at a time
// ---------------------------------------------------------------------------

test("AI99 #3a P1-05: a verified field's digest validates against its own value", () => {
  const field = verifiedValue("organizationName", "Fixture Organization OÜ", text, provenance());
  assert.equal(fieldIntegrityFailure(field, text), null);
  assert.ok(verifyFieldEvidence(field, text));
  // Every absent status is verifiable too.
  for (const status of ["VERIFIED_EMPTY", "UNAVAILABLE", "STALE", "NOT_SUPPORTED"]) {
    assert.ok(verifyFieldEvidence(absentField("organizationName", status, provenance()), text));
  }
  assert.ok(verifyFieldEvidence(
    withheld("nationalIdentityCode", provenance({ restriction: RESTRICTION })), text,
  ));
  // A serializer other than the one the field was built with does not verify:
  // the digest covers the value's canonical form, not an arbitrary rendering.
  assert.equal(fieldIntegrityFailure(field, value => `x${value}`), "EVIDENCE_DIGEST_MISMATCH");
  // A serializer that is not a function, or throws, or returns a non-string.
  assert.equal(fieldIntegrityFailure(field, null), "FIELD_MALFORMED");
  assert.equal(fieldIntegrityFailure(field, () => { throw new Error("no"); }), "VALUE_NOT_SERIALIZABLE");
  assert.equal(fieldIntegrityFailure(field, () => 42), "VALUE_NOT_SERIALIZABLE");
});

test("AI99 #3a P1-05: every mutation category is rejected", () => {
  const field = verifiedValue("organizationName", "Fixture Organization OÜ", text, provenance());
  const restricted = withheld("nationalIdentityCode", provenance({ restriction: RESTRICTION }));
  const mutate = (base, changes) => ({ ...base, ...changes });
  const mutateProvenance = (base, changes) => ({
    ...base, provenance: { ...base.provenance, ...changes },
  });

  // 1. VALUE mutation with the stored digest left alone.
  assert.equal(
    fieldIntegrityFailure(mutate(field, { value: "Another Organization OÜ" }), text),
    "EVIDENCE_DIGEST_MISMATCH",
  );
  // The empty string is a different value from the observed one, not an absence.
  assert.equal(
    fieldIntegrityFailure(mutate(field, { value: "" }), text),
    "EVIDENCE_DIGEST_MISMATCH",
  );

  // 2. STATUS mutation. Downgrading a verified value to an absent status, and
  // promoting an absent field to VERIFIED_VALUE, are both detected.
  assert.equal(
    fieldIntegrityFailure(mutate(field, { status: "STALE", value: null }), text),
    "EVIDENCE_DIGEST_MISMATCH",
  );
  const unavailableField = absentField("organizationName", "UNAVAILABLE", provenance());
  assert.equal(
    fieldIntegrityFailure(
      mutate(unavailableField, { status: "VERIFIED_VALUE", value: "Invented" }), text,
    ),
    "EVIDENCE_DIGEST_MISMATCH",
  );
  // VERIFIED_EMPTY and UNAVAILABLE are different claims and do not share a digest.
  assert.equal(
    fieldIntegrityFailure(mutate(unavailableField, { status: "VERIFIED_EMPTY" }), text),
    "EVIDENCE_DIGEST_MISMATCH",
  );

  // 3. PROVENANCE mutation, member by member.
  for (const changes of [
    { jurisdiction: "GB", registerCode: "UK_COMPANIES_HOUSE" },
    { registerCode: "UK_COMPANIES_HOUSE", jurisdiction: "GB" },
    { channel: "REGISTRY_REST" },
    { sourceLocator: "https://example.invalid/fixtures/other.json" },
    { sourceLocator: null },
    { observedAt: "2026-01-02T03:04:05.679Z" },
    { registerAsOf: "2026-01-01T00:00:00.000Z" },
    { fieldKey: "legalName" },
  ]) {
    assert.equal(
      fieldIntegrityFailure(mutateProvenance(field, changes), text),
      "EVIDENCE_DIGEST_MISMATCH",
      `provenance mutation ${JSON.stringify(changes)} must be rejected`,
    );
  }

  // 4. RESTRICTION mutation: the code, the attributed statement, and removal.
  assert.equal(
    fieldIntegrityFailure(mutateProvenance(restricted, {
      restriction: { code: "OTHER_RESTRICTION", sourceUrl: RESTRICTION.sourceUrl },
    }), text),
    "EVIDENCE_DIGEST_MISMATCH",
  );
  assert.equal(
    fieldIntegrityFailure(mutateProvenance(restricted, {
      restriction: { code: RESTRICTION.code, sourceUrl: "https://example.invalid/other" },
    }), text),
    "EVIDENCE_DIGEST_MISMATCH",
  );
  // Dropping the restriction from a WITHHELD field fails the shape check first:
  // WITHHELD without its imposing statement is not a well-formed field at all.
  assert.equal(
    fieldIntegrityFailure(mutateProvenance(restricted, { restriction: null }), text),
    "FIELD_MALFORMED",
  );
  // Adding a restriction where none was observed is also detected.
  assert.equal(
    fieldIntegrityFailure(mutateProvenance(field, { restriction: RESTRICTION }), text),
    "EVIDENCE_DIGEST_MISMATCH",
  );

  // 5. The digest itself, replaced with a well-shaped lie. This is the case
  //    every consumer previously accepted, because it only checked the shape.
  assert.equal(
    fieldIntegrityFailure(mutateProvenance(field, { evidenceDigest: "0".repeat(64) }), text),
    "EVIDENCE_DIGEST_MISMATCH",
  );
  assert.equal(
    fieldIntegrityFailure(mutateProvenance(field, { evidenceDigest: "nope" }), text),
    "FIELD_MALFORMED",
  );
});

test("AI99 #3a P1-05: a collection's items and completeness claim are both covered", () => {
  const items = ["Fixture Alias One", "Fixture Alias Two"];
  const collection = verifiedCollection("alternativeNames", items, text, provenance(), {
    completeAsserted: true,
  });
  assert.ok(verifyCollectionEvidence(collection, text));
  assert.ok(isWellFormedCollection(collection));

  // Items mutated, digest untouched.
  assert.equal(
    collectionIntegrityFailure({ ...collection, items: ["Fixture Alias One"] }, text),
    "EVIDENCE_DIGEST_MISMATCH",
  );
  assert.equal(
    collectionIntegrityFailure({ ...collection, items: [...items].reverse() }, text),
    "EVIDENCE_DIGEST_MISMATCH",
  );
  // The completeness CLAIM is part of the evidence: flipping it must not leave
  // the digest valid, because "this is the whole set" is itself an assertion.
  assert.equal(
    collectionIntegrityFailure({ ...collection, completeAsserted: false }, text),
    "EVIDENCE_DIGEST_MISMATCH",
  );
  assert.notEqual(
    verifiedCollection("alternativeNames", items, text, provenance(), { completeAsserted: false })
      .provenance.evidenceDigest,
    collection.provenance.evidenceDigest,
  );
  // Including on an explicitly empty answer.
  assert.notEqual(
    emptyCollection("alternativeNames", provenance(), { completeAsserted: true })
      .provenance.evidenceDigest,
    emptyCollection("alternativeNames", provenance(), { completeAsserted: false })
      .provenance.evidenceDigest,
  );
  assert.equal(
    collectionIntegrityFailure({
      ...emptyCollection("alternativeNames", provenance(), { completeAsserted: true }),
      completeAsserted: false,
    }, text),
    "EVIDENCE_DIGEST_MISMATCH",
  );
  // An unanswered collection cannot be promoted into an answered one.
  const unanswered = absentCollection("alternativeNames", "UNAVAILABLE", provenance());
  assert.ok(verifyCollectionEvidence(unanswered, text));
  assert.equal(
    collectionIntegrityFailure({
      ...unanswered, status: "VERIFIED_VALUE", items: ["Invented"], completeAsserted: false,
    }, text),
    "EVIDENCE_DIGEST_MISMATCH",
  );
  assert.equal(
    collectionIntegrityFailure({ ...unanswered, status: "VERIFIED_EMPTY", items: [] }, text),
    "EVIDENCE_DIGEST_MISMATCH",
  );
  // And the shape rules still hold independently of the digest.
  assert.equal(isWellFormedCollection({ ...unanswered, items: [] }), false);
  assert.equal(isWellFormedCollection({ ...unanswered, completeAsserted: true }), false);
  assert.equal(isWellFormedCollection(null), false);
});
