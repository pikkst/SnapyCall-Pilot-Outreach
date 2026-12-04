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
  STATE_REGISTRATION_RELATIONSHIPS,
  buildRegistrationRelationship,
  relationshipPermitsMerge,
} from "../server/b2b/registry-identity-mapping.ts";
import { normalizeRegistryIdentity, parentHostCandidate } from "../server/b2b/registry-identity.ts";
import { comparisonKey, isSha256Hex } from "../server/b2b/registry-canonical.ts";

const OBSERVED_AT = "2026-06-01T12:00:00.000Z";
const SOURCE = "https://registry.example.invalid/fixtures/cross-reference/1";

const identity = (registerCode, entityType, sourceIdentifier) => {
  const result = normalizeRegistryIdentity({ registerCode, entityType, sourceIdentifier });
  assert.equal(result.ok, true);
  return result.identity;
};
const key = (registerCode, entityType, sourceIdentifier) => {
  const result = normalizeRegistryIdentity({ registerCode, entityType, sourceIdentifier });
  assert.equal(result.ok, true);
  return result.registryKey;
};

// A business formed in Delaware and qualified to transact business in
// California: one business, two registrations, two state-issued identifiers.
const DE_FORMATION_IDENTITY = identity("US_DE_STATE_REGISTER", "LLC", "7654321");
const CA_QUALIFICATION_IDENTITY = identity("US_CA_STATE_REGISTER", "LLC", "202598765432");
const DE_FORMATION = key("US_DE_STATE_REGISTER", "LLC", "7654321");
const CA_QUALIFICATION = key("US_CA_STATE_REGISTER", "LLC", "202598765432");
// The same identifier string issued by two different state registers.
const CA_SHARED_NUMBER = key("US_CA_STATE_REGISTER", "LLC", "7654321");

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

// ---------------------------------------------------------------------------
// Cross-state registrations
// ---------------------------------------------------------------------------

test("AI99 #3a US-C: a foreign qualification stays a separate registration", () => {
  assert.deepEqual([...STATE_REGISTRATION_RELATIONSHIPS], [
    "FOREIGN_QUALIFICATION",
    "DOMESTIC_FORMATION_REFERENCE",
    "SUCCESSOR_REGISTRATION",
  ]);
  // Two registrations, two identities, with no mapping and no signal: they do
  // not collapse on their own.
  assert.notEqual(DE_FORMATION, CA_QUALIFICATION);
  const unrelated = classifyIdentityCollision(DE_FORMATION, CA_QUALIFICATION);
  assert.equal(unrelated.outcome, "DISTINCT_ORGANIZATIONS");

  const relationship = buildRegistrationRelationship({
    relationship: "FOREIGN_QUALIFICATION",
    statingIdentity: CA_QUALIFICATION_IDENTITY,
    relatedIdentity: DE_FORMATION_IDENTITY,
    // Optional cross-checks: a caller that already holds the keys may assert
    // them, and a mismatch is an error rather than a silent correction.
    statingOrganizationRegistryKey: CA_QUALIFICATION,
    relatedOrganizationRegistryKey: DE_FORMATION,
    evidenceKind: "REGISTER_DECLARED_CROSS_REFERENCE",
    sourceLocator: SOURCE,
    observedAt: OBSERVED_AT,
  });
  // Both keys are retained, labelled by role, and neither is rewritten.
  assert.equal(relationship.statingOrganizationRegistryKey, CA_QUALIFICATION);
  assert.equal(relationship.relatedOrganizationRegistryKey, DE_FORMATION);
  assert.equal(relationship.statingJurisdiction, "US-CA");
  assert.equal(relationship.relatedJurisdiction, "US-DE");
  assert.ok(isSha256Hex(relationship.evidenceDigest));
  assert.ok(Object.isFrozen(relationship));
  // A relationship is strictly weaker than identity: it never merges.
  assert.equal(relationshipPermitsMerge(relationship), false);
  assert.equal("canonicalOrganizationRegistryKey" in relationship, false);
  assert.equal("mergedInto" in relationship, false);
  // And a relationship is not a mapping, so it cannot reach the collision
  // classifier's MAPPED_BY_EVIDENCE path by accident.
  assert.equal(
    classifyIdentityCollision(DE_FORMATION, CA_QUALIFICATION, { mappings: [relationship] }).outcome,
    "DISTINCT_ORGANIZATIONS",
  );
});

test("AI99 #3a US-C: a relationship needs a register statement or a named reviewer", () => {
  const valid = {
    relationship: "FOREIGN_QUALIFICATION",
    statingIdentity: CA_QUALIFICATION_IDENTITY,
    relatedIdentity: DE_FORMATION_IDENTITY,
    evidenceKind: "REGISTER_DECLARED_CROSS_REFERENCE",
    sourceLocator: SOURCE,
    observedAt: OBSERVED_AT,
  };
  assert.ok(buildRegistrationRelationship(valid));
  const cases = [
    [{ relationship: "SAME_COMPANY" }, /state registration relationship/],
    // A shared number is not a foreign qualification.
    [{ evidenceKind: "SHARED_STATUTORY_IDENTIFIER" }, /register statement or an attributable review/],
    [{ evidenceKind: "HUMAN_REVIEWED" }, /attributable reviewer and note/],
    [{ relatedIdentity: CA_QUALIFICATION_IDENTITY }, /two distinct registrations/],
    [
      { relatedIdentity: identity("US_CA_STATE_REGISTER", "LLC", "202500000001") },
      /two different jurisdictions/,
    ],
    [{ sourceLocator: "http://registry.invalid/x" }, /https URL or a urn/],
    [{ observedAt: "2026-06-01" }, /canonical observedAt/],
    [{ reviewedBy: "Reviewer" }, /belong only to a human-reviewed relationship/],
    // A key a caller asserts must be the key the identity actually produces.
    [
      { statingOrganizationRegistryKey: DE_FORMATION },
      /stating registry key does not match/,
    ],
    [
      { relatedOrganizationRegistryKey: CA_QUALIFICATION },
      /related registry key does not match/,
    ],
  ];
  for (const [override, expected] of cases) {
    assert.throws(
      () => buildRegistrationRelationship({ ...valid, ...override }),
      expected,
      `override ${JSON.stringify(Object.keys(override))} must be rejected`,
    );
  }
  // An attributable human review is admissible.
  const reviewed = buildRegistrationRelationship({
    ...valid,
    evidenceKind: "HUMAN_REVIEWED",
    reviewedBy: "fixture-reviewer",
    reviewNote: "The California filing names the Delaware formation on its face.",
  });
  assert.equal(reviewed.evidenceKind, "HUMAN_REVIEWED");
  assert.equal(relationshipPermitsMerge(reviewed), false);
});

test("AI99 #3a P2-02: both sides need an independently verified state identity", () => {
  const valid = {
    relationship: "FOREIGN_QUALIFICATION",
    statingIdentity: CA_QUALIFICATION_IDENTITY,
    relatedIdentity: DE_FORMATION_IDENTITY,
    evidenceKind: "REGISTER_DECLARED_CROSS_REFERENCE",
    sourceLocator: SOURCE,
    observedAt: OBSERVED_AT,
  };
  assert.ok(buildRegistrationRelationship(valid));

  // A fabricated identity: a well-formed-looking object whose register does not
  // issue for the jurisdiction beside it. Previously a bare 64-hex key and a
  // six-character jurisdiction string were accepted independently, so nothing
  // connected the key to the jurisdiction it was recorded against.
  const fabricated = {
    ...CA_QUALIFICATION_IDENTITY,
    jurisdiction: "US-NY",
  };
  assert.throws(
    () => buildRegistrationRelationship({ ...valid, statingIdentity: fabricated }),
    /stating registry identity states a jurisdiction its register does not issue for/,
  );
  assert.throws(
    () => buildRegistrationRelationship({ ...valid, relatedIdentity: fabricated }),
    /related registry identity states a jurisdiction its register does not issue for/,
  );

  // A jurisdiction that is not one of the fifty states, on either side. A
  // foreign qualification is a US state-register concept; no national
  // register's equivalent has been established.
  for (const side of ["statingIdentity", "relatedIdentity"]) {
    for (const other of [
      identity("EE_ARIREGISTER", "OÜ", "11000001"),
      identity("UK_COMPANIES_HOUSE", "LTD", "SC123456"),
    ]) {
      assert.throws(
        () => buildRegistrationRelationship({ ...valid, [side]: other }),
        /must name one of the fifty US states/,
        `${side} must not accept ${other.jurisdiction}`,
      );
    }
  }

  // Missing, non-object and incomplete identities.
  for (const bad of [undefined, null, 42, "US-CA", {}, { jurisdiction: "US-CA" }]) {
    assert.throws(
      () => buildRegistrationRelationship({ ...valid, statingIdentity: bad }),
      /stating registry identity/,
      `${JSON.stringify(bad)} must not be an identity`,
    );
  }
  // An identity whose identifier or entity type is unusable cannot be keyed.
  assert.throws(
    () => buildRegistrationRelationship({
      ...valid,
      statingIdentity: { ...CA_QUALIFICATION_IDENTITY, normalizedIdentifier: "" },
    }),
    /complete normalized registry identity/,
  );
  assert.throws(
    () => buildRegistrationRelationship({
      ...valid,
      statingIdentity: { ...CA_QUALIFICATION_IDENTITY, registerCode: "US_SEC_EDGAR" },
    }),
    /does not issue for|register that issues identities/,
  );

  // Both sides verified and distinct: the relationship still never merges, and
  // both keys stay retained and labelled.
  const built = buildRegistrationRelationship(valid);
  assert.equal(built.statingOrganizationRegistryKey, CA_QUALIFICATION);
  assert.equal(built.relatedOrganizationRegistryKey, DE_FORMATION);
  assert.equal(built.statingJurisdiction, "US-CA");
  assert.equal(built.relatedJurisdiction, "US-DE");
  assert.equal(relationshipPermitsMerge(built), false);
  assert.equal(mayTreatAsOneOrganization(
    classifyIdentityCollision(CA_QUALIFICATION, DE_FORMATION, { mappings: [built] }),
  ), false);
});

test("AI99 US-C: the same number in two state registers is two identities", () => {
  // Identical normalized identifier, different issuing state register.
  assert.notEqual(DE_FORMATION, CA_SHARED_NUMBER);
  assert.equal(
    classifyIdentityCollision(DE_FORMATION, CA_SHARED_NUMBER).outcome,
    "DISTINCT_ORGANIZATIONS",
  );
  // Even with every available signal raised at once.
  const every = classifyIdentityCollision(DE_FORMATION, CA_SHARED_NUMBER, {
    signals: { codes: [...COLLISION_SIGNAL_CODES] },
  });
  assert.equal(every.outcome, "REVIEW_REQUIRED");
  assert.equal(mayTreatAsOneOrganization(every), false);
});

test("AI99 #3a US-C: agent, organizer and EIN signals are review-only", () => {
  // Added for the US registers, at exactly the same strength as the others: a
  // commercial registered agent serves tens of thousands of unrelated
  // companies, and one person organizes many LLCs.
  for (const code of ["SHARED_REGISTERED_AGENT", "SHARED_ORGANIZER", "SHARED_EIN_LIKE_STRING"]) {
    assert.ok(COLLISION_SIGNAL_CODES.includes(code), `${code} must be a known signal`);
    const classification = classifyIdentityCollision(DE_FORMATION, CA_QUALIFICATION, {
      signals: { codes: [code] },
    });
    assert.equal(classification.outcome, "REVIEW_REQUIRED", `${code} must only raise a review`);
    assert.equal(mayTreatAsOneOrganization(classification), false);
  }
  // An EIN is explicitly not a cross-state merge key, so it cannot even be
  // supplied as a shared statutory identifier.
  assert.throws(
    () => buildRegistryIdentityMapping({
      firstOrganizationRegistryKey: DE_FORMATION,
      secondOrganizationRegistryKey: CA_QUALIFICATION,
      evidenceKind: "SHARED_STATUTORY_IDENTIFIER",
      statutoryIdentifier: "12-3456789",
      sourceLocator: SOURCE,
      observedAt: OBSERVED_AT,
    }),
    /federal EIN is not an admissible statutory mapping identifier/,
  );
  // A VAT identifier observed in both records still is admissible.
  assert.ok(buildRegistryIdentityMapping({
    firstOrganizationRegistryKey: EE_ONE,
    secondOrganizationRegistryKey: UK_ONE,
    evidenceKind: "SHARED_STATUTORY_IDENTIFIER",
    statutoryIdentifier: "EE101234567",
    sourceLocator: SOURCE,
    observedAt: OBSERVED_AT,
  }));
});
