// AI99 Phase 3a slice 5 — cross-register identity mapping and collision
// classification. All keys below come from synthetic identities.
import test from "node:test";
import assert from "node:assert/strict";

import {
  IDENTITY_MAPPING_VERSION,
  MAPPING_EVIDENCE_KINDS,
  COLLISION_OUTCOMES,
  COLLISION_SIGNAL_CODES,
  UNREGISTERED_REASON_CODES,
  isMappingEvidenceKind,
  buildRegistryIdentityMapping,
  mappingRelates,
  classifyIdentityCollision,
  mayTreatAsOneOrganization,
  unregisteredOrganizationRef,
  promoteUnregisteredToRegistryKey,
} from "../server/b2b/registry-identity-mapping.ts";
import { normalizeRegistryIdentity, parentHostCandidate } from "../server/b2b/registry-identity.ts";
import { comparisonKey, isSha256Hex } from "../server/b2b/registry-canonical.ts";

const OBSERVED_AT = "2026-06-01T12:00:00.000Z";
const SOURCE = "https://registry.example.invalid/fixtures/cross-reference/1";

const key = (registerCode, entityType, sourceIdentifier) => {
  const result = normalizeRegistryIdentity({ registerCode, entityType, sourceIdentifier });
  assert.equal(result.ok, true);
  return result.registryKey;
};

const EE_ONE = key("EE_ARIREGISTER", "OÜ", "11000001");
const EE_TWO = key("EE_ARIREGISTER", "OÜ", "11000002");
const UK_ONE = key("UK_COMPANIES_HOUSE", "LTD", "11000001");

function mapping(overrides = {}) {
  return buildRegistryIdentityMapping({
    firstOrganizationRegistryKey: EE_ONE,
    secondOrganizationRegistryKey: UK_ONE,
    evidenceKind: "REGISTER_DECLARED_CROSS_REFERENCE",
    sourceLocator: SOURCE,
    observedAt: OBSERVED_AT,
    ...overrides,
  });
}

test("AI99 #3a slice5: the evidence vocabulary cannot express a similarity merge", () => {
  assert.deepEqual([...MAPPING_EVIDENCE_KINDS], [
    "REGISTER_DECLARED_CROSS_REFERENCE",
    "SHARED_STATUTORY_IDENTIFIER",
    "HUMAN_REVIEWED",
  ]);
  for (const forbidden of [
    "INFERRED_FROM_SIMILARITY", "SIMILAR_NAME", "SHARED_WEBSITE", "AI_CONFIDENCE",
    "SEARCH_RESULT_SIMILARITY", "SHARED_ADDRESS",
  ]) {
    assert.equal(isMappingEvidenceKind(forbidden), false, `${forbidden} must be unrepresentable`);
    assert.throws(
      () => mapping({ evidenceKind: forbidden }),
      /admissible evidence kind/,
    );
  }
});

test("AI99 #3a slice5: a mapping keeps both keys and is symmetric", () => {
  const forward = mapping();
  assert.equal(forward.mappingVersion, IDENTITY_MAPPING_VERSION);
  assert.ok(isSha256Hex(forward.evidenceDigest));
  // Both identifiers are retained; neither is rewritten into the other.
  assert.deepEqual(
    [forward.firstOrganizationRegistryKey, forward.secondOrganizationRegistryKey].sort(),
    [EE_ONE, UK_ONE].sort(),
  );
  const reversed = mapping({
    firstOrganizationRegistryKey: UK_ONE,
    secondOrganizationRegistryKey: EE_ONE,
  });
  assert.equal(reversed.evidenceDigest, forward.evidenceDigest);
  assert.ok(mappingRelates(forward, UK_ONE, EE_ONE));
  assert.ok(mappingRelates(forward, EE_ONE, UK_ONE));
  assert.equal(mappingRelates(forward, EE_ONE, EE_TWO), false);
  assert.ok(Object.isFrozen(forward));
});

test("AI99 #3a slice5: a mapping is validated and never self-relating", () => {
  assert.throws(
    () => mapping({ secondOrganizationRegistryKey: EE_ONE }),
    /relates two distinct registry keys/,
  );
  assert.throws(() => mapping({ firstOrganizationRegistryKey: "nope" }), /two organization registry keys/);
  assert.throws(() => mapping({ sourceLocator: "http://x.invalid" }), /https URL or a urn/);
  assert.throws(() => mapping({ sourceLocator: "" }), /https URL or a urn/);
  assert.throws(() => mapping({ observedAt: "2026-06-01" }), /canonical observedAt/);
  assert.throws(() => buildRegistryIdentityMapping(null), /mapping input object/);
});

test("AI99 #3a slice5: a shared statutory identifier must be named, and only there", () => {
  const shared = mapping({
    evidenceKind: "SHARED_STATUTORY_IDENTIFIER",
    statutoryIdentifier: "EE000000000",
  });
  assert.equal(shared.statutoryIdentifier, "EE000000000");
  assert.throws(
    () => mapping({ evidenceKind: "SHARED_STATUTORY_IDENTIFIER" }),
    /must name the identifier/,
  );
  // A statutory identifier cannot be smuggled onto another evidence kind.
  assert.throws(
    () => mapping({ statutoryIdentifier: "EE000000000" }),
    /belongs only to a shared-identifier mapping/,
  );
});

test("AI99 #3a slice5: a human-reviewed mapping must be attributable", () => {
  const reviewed = mapping({
    evidenceKind: "HUMAN_REVIEWED",
    reviewedBy: "reviewer_fixture",
    reviewNote: "Both records cite the same statutory filing in the fixture set.",
    sourceLocator: "urn:b2b-fixture:review:1",
  });
  assert.equal(reviewed.reviewedBy, "reviewer_fixture");
  assert.throws(
    () => mapping({ evidenceKind: "HUMAN_REVIEWED", reviewedBy: "reviewer_fixture" }),
    /attributable reviewer and note/,
  );
  assert.throws(
    () => mapping({ evidenceKind: "HUMAN_REVIEWED", reviewNote: "Decided." }),
    /attributable reviewer and note/,
  );
  // Reviewer fields cannot be attached to a register-declared mapping.
  assert.throws(
    () => mapping({ reviewedBy: "reviewer_fixture", reviewNote: "x" }),
    /belong only to a human-reviewed mapping/,
  );
});

test("AI99 #3a slice5: identical keys are the only automatic merge", () => {
  assert.deepEqual([...COLLISION_OUTCOMES], [
    "SAME_ORGANIZATION", "MAPPED_BY_EVIDENCE", "REVIEW_REQUIRED", "DISTINCT_ORGANIZATIONS",
  ]);
  const same = classifyIdentityCollision(EE_ONE, EE_ONE);
  assert.equal(same.outcome, "SAME_ORGANIZATION");
  assert.equal(same.reasonCode, "IDENTICAL_REGISTRY_KEY");
  assert.ok(mayTreatAsOneOrganization(same));

  const distinct = classifyIdentityCollision(EE_ONE, EE_TWO);
  assert.equal(distinct.outcome, "DISTINCT_ORGANIZATIONS");
  assert.equal(mayTreatAsOneOrganization(distinct), false);
});

test("AI99 #3a slice5: no combination of signals can produce a merge", () => {
  const every = classifyIdentityCollision(EE_ONE, EE_TWO, {
    signals: { codes: [...COLLISION_SIGNAL_CODES] },
  });
  assert.equal(every.outcome, "REVIEW_REQUIRED");
  assert.equal(every.reasonCode, "COLLISION_SIGNALS_REQUIRE_HUMAN_REVIEW");
  assert.equal(mayTreatAsOneOrganization(every), false);
  assert.equal(every.mappingDigest, null);
  // Unknown signal codes are dropped rather than honoured.
  const unknown = classifyIdentityCollision(EE_ONE, EE_TWO, {
    signals: { codes: ["AI_CONFIDENCE", "SEARCH_RESULT_RANK"] },
  });
  assert.equal(unknown.outcome, "DISTINCT_ORGANIZATIONS");
  assert.deepEqual(unknown.signals, []);
});

test("AI99 #3a slice5: identical domains belonging to different legal entities never merge", () => {
  // Two separate registry records that publish the same website host. A host
  // routinely serves several legal entities, so this is a review signal only.
  const host = "www.example.invalid";
  const otherHost = "shop.example.invalid";
  assert.equal(parentHostCandidate(host), parentHostCandidate(otherHost));

  const classification = classifyIdentityCollision(EE_ONE, EE_TWO, {
    signals: { codes: ["SHARED_PARENT_HOST", "SHARED_ORGANIZATION_EMAIL"] },
  });
  assert.equal(classification.outcome, "REVIEW_REQUIRED");
  assert.equal(mayTreatAsOneOrganization(classification), false);
  // Both keys survive the classification untouched.
  assert.notEqual(EE_ONE, EE_TWO);
});

test("AI99 #3a slice5: a similar name on the same host is still two organizations", () => {
  // The comparison key is identical, which is exactly why it is not a merge key.
  assert.equal(
    comparisonKey("Fixture Organization OÜ"),
    comparisonKey("fixture  organization  oü"),
  );
  const classification = classifyIdentityCollision(EE_ONE, EE_TWO, {
    signals: { codes: ["SIMILAR_COMPARABLE_NAME", "SHARED_POSTAL_ADDRESS"] },
  });
  assert.equal(classification.outcome, "REVIEW_REQUIRED");
});

test("AI99 #3a slice5: an admissible mapping relates without merging", () => {
  const classification = classifyIdentityCollision(EE_ONE, UK_ONE, { mappings: [mapping()] });
  assert.equal(classification.outcome, "MAPPED_BY_EVIDENCE");
  assert.equal(classification.reasonCode, "MAPPED_REGISTER_DECLARED_CROSS_REFERENCE");
  assert.equal(classification.mappingDigest, mapping().evidenceDigest);
  // Mapped is still not the same organization.
  assert.equal(mayTreatAsOneOrganization(classification), false);
  // A mapping for another pair does not apply.
  assert.equal(
    classifyIdentityCollision(EE_ONE, EE_TWO, { mappings: [mapping()] }).outcome,
    "DISTINCT_ORGANIZATIONS",
  );
});

test("AI99 #3a slice5: the same identifier in two registers is two organizations", () => {
  // EE 11000001 and UK 11000001 normalize to different identities, and without
  // a mapping they are simply distinct.
  assert.notEqual(EE_ONE, UK_ONE);
  assert.equal(classifyIdentityCollision(EE_ONE, UK_ONE).outcome, "DISTINCT_ORGANIZATIONS");
  assert.throws(() => classifyIdentityCollision("nope", UK_ONE), /two organization registry keys/);
});

test("AI99 #3a slice5: an organization with no register carries no fabricated key", () => {
  assert.deepEqual([...UNREGISTERED_REASON_CODES], [
    "NO_REGISTER_FOR_JURISDICTION",
    "REGISTER_NOT_MACHINE_ACCESSIBLE",
    "REGISTER_ACCESS_NOT_AUTHORIZED",
    "ORGANIZATION_NOT_FOUND_IN_REGISTER",
  ]);
  const ref = unregisteredOrganizationRef({
    reasonCode: "REGISTER_NOT_MACHINE_ACCESSIBLE",
    observedAt: OBSERVED_AT,
    note: "No machine interface is documented for this jurisdiction's register.",
  });
  assert.equal(ref.kind, "UNREGISTERED_OR_REGISTRY_UNAVAILABLE");
  assert.equal("organizationRegistryKey" in ref, false);
  assert.ok(Object.isFrozen(ref));
  assert.throws(
    () => unregisteredOrganizationRef({ reasonCode: "LOOKS_SMALL", observedAt: OBSERVED_AT }),
    /known reason code/,
  );
  assert.throws(
    () => unregisteredOrganizationRef({ reasonCode: "NO_REGISTER_FOR_JURISDICTION", observedAt: "2026-06-01" }),
    /canonical observedAt/,
  );
});

test("AI99 #3a slice5: promotion requires a register-derived key", () => {
  const ref = unregisteredOrganizationRef({
    reasonCode: "ORGANIZATION_NOT_FOUND_IN_REGISTER",
    observedAt: OBSERVED_AT,
  });
  assert.equal(promoteUnregisteredToRegistryKey(ref, EE_ONE), EE_ONE);
  // A provider citation, a website or a model assertion has no path through:
  // nothing but a registry key is accepted.
  for (const notAKey of [
    "https://directory.example.invalid/fixture-organization",
    "example.invalid",
    "high confidence",
    "",
    null,
  ]) {
    assert.throws(
      () => promoteUnregisteredToRegistryKey(ref, notAKey),
      /registry key derived from a register record/,
      `${String(notAKey)} must not promote an organization`,
    );
  }
  assert.throws(() => promoteUnregisteredToRegistryKey({}, EE_ONE), /unregistered reference/);
});
