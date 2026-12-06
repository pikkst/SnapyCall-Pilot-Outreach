// AI99 Phase 3a slice 3 — versioned capability catalogue.
//
// Phase 2R §16.2 correction 1: capability state and observation state are
// different vocabularies and must not be interchangeable.
import test from "node:test";
import assert from "node:assert/strict";

import {
  CAPABILITY_SUPPORT_STATES,
  COVERAGE_LIFECYCLE_STATES,
  COVERAGE_STATES_BLOCKING_INVOCATION,
  COVERAGE_STATES_REQUIRING_RUNTIME,
  REGISTRY_FIELD_KEYS,
  SOURCE_INVOCATION_REFUSALS,
  isCapabilitySupport,
  isRegistryFieldKey,
  isDocumentedFlag,
  defineRegistryCapability,
  fieldSupport,
  isUnconditionallySupported,
  liveAccessDocumentedAsPermitted,
  isAssessed,
  mayInvokeSource,
  organizationOnlyInvocationPermitted,
  sourceInvocationRefusal,
  supportsLegalRepresentativeCharacterization,
  freshnessVerdict,
  capabilityDigest,
} from "../server/b2b/registry-capability.ts";
import {
  REGISTRY_CAPABILITY_CATALOGUE,
  REFERENCE_CAPABILITY_CATALOGUE,
  EE_ARIREGISTER_OPEN_DATA,
  EE_ARIREGISTER_REST,
  UK_COMPANIES_HOUSE_REST,
  US_SEC_EDGAR_REST,
  EU_BRIS_PORTAL,
  EXPLICITLY_UNSUPPORTED_COVERAGE,
  capabilityKey,
  findCapability,
} from "../server/b2b/registry-capability-catalogue.ts";
import { FIELD_STATUSES } from "../server/b2b/registry-field.ts";
import { isSha256Hex } from "../server/b2b/registry-canonical.ts";

test("AI99 #3a slice3: capability states share no member with observation states", () => {
  assert.deepEqual([...CAPABILITY_SUPPORT_STATES], [
    "SUPPORTED", "NOT_SUPPORTED", "CONDITIONAL", "UNKNOWN",
  ]);
  // The one shared name would be the §16.2 correction-1 mistake: capability
  // support must never be expressible as VERIFIED_VALUE or VERIFIED_EMPTY.
  for (const status of FIELD_STATUSES) {
    if (status === "NOT_SUPPORTED") continue;
    assert.equal(isCapabilitySupport(status), false, `${status} must not be a capability state`);
  }
  for (const support of CAPABILITY_SUPPORT_STATES) {
    if (support === "NOT_SUPPORTED") continue;
    assert.equal(
      (FIELD_STATUSES).includes(support), false,
      `${support} must not be an observation status`,
    );
  }
  // NOT_SUPPORTED is the single deliberate overlap, and it means the same thing
  // in both: this channel does not carry the field at all.
  assert.ok(isCapabilitySupport("NOT_SUPPORTED"));
});

test("AI99 #3a slice3: the coverage lifecycle is the only coverage vocabulary", () => {
  assert.deepEqual([...COVERAGE_LIFECYCLE_STATES], [
    "NOT_ASSESSED",
    "DOCUMENTATION_VERIFIED",
    "ACCESS_RESTRICTED",
    "CONTRACT_REQUIRED",
    "IMPLEMENTABLE",
    "IMPLEMENTED",
    "LIVE_VERIFIED",
    "NOT_SUPPORTED",
  ]);
  // The coverage vocabulary and the observation vocabulary stay separate: only
  // NOT_SUPPORTED is shared, and it means the same thing in both.
  for (const status of FIELD_STATUSES) {
    if (status === "NOT_SUPPORTED") continue;
    assert.equal(
      COVERAGE_LIFECYCLE_STATES.includes(status), false,
      `${status} must not be a coverage state`,
    );
  }
  for (const capability of REGISTRY_CAPABILITY_CATALOGUE) {
    assert.ok(
      COVERAGE_LIFECYCLE_STATES.includes(capability.coverage),
      `${capabilityKey(capability)} must declare a known coverage state`,
    );
    assert.ok(capability.coverageReason.length > 20, "a coverage reason is required");
    // A catalogue row is never evidence of a built or live adapter.
    assert.equal(
      COVERAGE_STATES_REQUIRING_RUNTIME.includes(capability.coverage), false,
      `${capabilityKey(capability)} must not claim a runtime adapter`,
    );
    // Phase 3b-B: invocability is now evaluated from the operator's own
    // documented terms rather than returning a flat false. What must hold for
    // EVERY row is that the answer is derived and consistent — a row that may
    // be invoked must carry documented permission, no contract, no credential
    // and a documented zero price, and a row that may not must name why.
    const refusal = sourceInvocationRefusal(capability);
    assert.equal(mayInvokeSource(capability), refusal === null);
    if (refusal === null) {
      assert.equal(liveAccessDocumentedAsPermitted(capability), true);
      assert.equal(capability.access.contractRequired, false);
      assert.equal(capability.access.credentialKind, "NONE");
      assert.equal(capability.access.monetaryCostCentsPerCall, 0);
      assert.equal(COVERAGE_STATES_BLOCKING_INVOCATION.includes(capability.coverage), false);
    } else {
      assert.ok(SOURCE_INVOCATION_REFUSALS.includes(refusal), refusal);
    }
  }
});

test("AI99 #3a slice3: field keys and documented flags are closed vocabularies", () => {
  assert.equal(REGISTRY_FIELD_KEYS.length, 18);
  assert.ok(isRegistryFieldKey("representativePersonEmail"));
  assert.equal(isRegistryFieldKey("beneficialOwners"), false, "beneficial ownership has no field");
  assert.equal(isRegistryFieldKey("organizationname"), false);
  for (const flag of [true, false, "UNKNOWN"]) assert.ok(isDocumentedFlag(flag));
  for (const flag of ["unknown", null, 0, "yes"]) assert.equal(isDocumentedFlag(flag), false);
});

test("AI99 #3a slice3: the catalogue holds one entry per register and channel", () => {
  assert.equal(REFERENCE_CAPABILITY_CATALOGUE.length, 5);
  assert.equal(REGISTRY_CAPABILITY_CATALOGUE.length, 55, "50 states plus 5 reference sources");
  const keys = REGISTRY_CAPABILITY_CATALOGUE.map(capabilityKey);
  assert.deepEqual(REFERENCE_CAPABILITY_CATALOGUE.map(capabilityKey), [
    "EE:EE_ARIREGISTER:OPEN_DATA_BULK",
    "EE:EE_ARIREGISTER:REGISTRY_REST",
    "GB:UK_COMPANIES_HOUSE:REGISTRY_REST",
    "US:US_SEC_EDGAR:REGISTRY_REST",
    "EU:EU_BRIS:MANUAL_PORTAL_ONLY",
  ]);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(findCapability("EE_ARIREGISTER", "OPEN_DATA_BULK"), EE_ARIREGISTER_OPEN_DATA);
  assert.equal(findCapability("EE_ARIREGISTER", "REGISTRY_SOAP"), null);
  assert.equal(findCapability("DE_HANDELSREGISTER", "REGISTRY_REST"), null);
  for (const capability of REGISTRY_CAPABILITY_CATALOGUE) {
    assert.ok(Object.isFrozen(capability));
    assert.ok(Object.isFrozen(capability.fields));
    assert.ok(capability.coverageLimitations.length >= 1, "coverage must be stated, never implied");
    // An assessed source records when its terms were reviewed; an unassessed
    // one must not pretend to have been reviewed at all.
    assert.equal(
      capability.lastTermsReviewAt,
      capability.coverage === "NOT_ASSESSED" ? null : "2026-12-04",
    );
  }
});

test("AI99 #3a slice3: a field key absent from the map is NOT_SUPPORTED, not UNKNOWN", () => {
  // BRIS declares no fields at all: there is no machine interface to carry any.
  assert.deepEqual(EU_BRIS_PORTAL.fields, {});
  for (const key of REGISTRY_FIELD_KEYS) {
    assert.equal(fieldSupport(EU_BRIS_PORTAL, key), "NOT_SUPPORTED");
    assert.equal(isUnconditionallySupported(EU_BRIS_PORTAL, key), false);
  }
});

test("AI99 #3a slice3: CONDITIONAL and UNKNOWN are not support", () => {
  assert.equal(fieldSupport(UK_COMPANIES_HOUSE_REST, "crossCompanyPersonIdentifier"), "CONDITIONAL");
  assert.equal(isUnconditionallySupported(UK_COMPANIES_HOUSE_REST, "crossCompanyPersonIdentifier"), false);
  assert.equal(fieldSupport(EE_ARIREGISTER_OPEN_DATA, "organizationEmail"), "UNKNOWN");
  assert.equal(isUnconditionallySupported(EE_ARIREGISTER_OPEN_DATA, "organizationEmail"), false);
  assert.equal(isUnconditionallySupported(EE_ARIREGISTER_OPEN_DATA, "registeredPersons"), true);
});

test("AI99 #3a slice3: the Estonian open-data channel records its documented gaps", () => {
  // Personal identification numbers were removed from the files on 2024-11-01:
  // the channel no longer carries the field at all.
  assert.equal(
    fieldSupport(EE_ARIREGISTER_OPEN_DATA, "representativeNationalIdentityCode"),
    "NOT_SUPPORTED",
  );
  assert.equal(fieldSupport(EE_ARIREGISTER_OPEN_DATA, "representativePersonEmail"), "NOT_SUPPORTED");
  // It is still the strongest source for representation rights.
  assert.equal(fieldSupport(EE_ARIREGISTER_OPEN_DATA, "representationRights"), "SUPPORTED");
  assert.equal(EE_ARIREGISTER_OPEN_DATA.licence.name, "CC BY 4.0");
  assert.equal(EE_ARIREGISTER_OPEN_DATA.licence.attributionRequired, true);
  // An open licence is not permission to market to the people in the data.
  assert.equal(EE_ARIREGISTER_OPEN_DATA.licence.marketingReusePermitted, "UNKNOWN");
});

test("AI99 #3a slice3: the Estonian REST person email stays uninterpretable", () => {
  // §16.1 item 2: the field exists, its semantics are undocumented, and it is
  // not eligible as named-person email evidence.
  assert.equal(fieldSupport(EE_ARIREGISTER_REST, "representativePersonEmail"), "UNKNOWN");
  assert.equal(isUnconditionallySupported(EE_ARIREGISTER_REST, "representativePersonEmail"), false);
  // The documented concurrency limit is one query per contract partner.
  assert.equal(EE_ARIREGISTER_REST.access.maxConcurrentRequests, 1);
  assert.equal(EE_ARIREGISTER_REST.access.maxResponsesPerDay, 50_000);
  assert.equal(EE_ARIREGISTER_REST.access.contractRequired, true);
  assert.match(EE_ARIREGISTER_REST.access.penaltyExposureNote, /EUR 10,000/);
  // Free of monetary charge is not free of exposure.
  assert.equal(EE_ARIREGISTER_REST.access.monetaryCostCentsPerCall, 0);
});

test("AI99 #3a slice3: the UK entry is blocked and its licence stays unknown", () => {
  assert.equal(UK_COMPANIES_HOUSE_REST.coverage, "ACCESS_RESTRICTED");
  assert.equal(supportsLegalRepresentativeCharacterization(UK_COMPANIES_HOUSE_REST), false);
  assert.equal(UK_COMPANIES_HOUSE_REST.licence.name, null);
  assert.equal(UK_COMPANIES_HOUSE_REST.licence.marketingReusePermitted, "UNKNOWN");
  assert.equal(UK_COMPANIES_HOUSE_REST.licence.bulkUseRestricted, true);
  // Access through the API exists, but permission is not documented.
  assert.equal(UK_COMPANIES_HOUSE_REST.access.automatedAccessPermitted, "UNKNOWN");
  assert.equal(liveAccessDocumentedAsPermitted(UK_COMPANIES_HOUSE_REST), false);
  assert.equal(UK_COMPANIES_HOUSE_REST.access.maxRequestsPerWindow, 600);
  assert.equal(UK_COMPANIES_HOUSE_REST.access.windowSeconds, 300);
  // Price is unknown, which is not the same as free.
  assert.equal(UK_COMPANIES_HOUSE_REST.access.monetaryCostCentsPerCall, null);
  // No representation-rights wording is available from this register.
  assert.equal(fieldSupport(UK_COMPANIES_HOUSE_REST, "representationRights"), "NOT_SUPPORTED");
  assert.equal(fieldSupport(UK_COMPANIES_HOUSE_REST, "organizationEmail"), "NOT_SUPPORTED");
});

test("AI99 #3a slice3: EDGAR is labelled as unsuitable, not as partial coverage", () => {
  // EDGAR stays a supplementary disclosure source: documented, but never a
  // state register and never counted as coverage of any state.
  assert.equal(US_SEC_EDGAR_REST.sourceFamily, "SUPPLEMENTARY_DISCLOSURE");
  assert.equal(US_SEC_EDGAR_REST.coverage, "DOCUMENTATION_VERIFIED");
  assert.equal(US_SEC_EDGAR_REST.jurisdiction, "US");
  assert.equal(supportsLegalRepresentativeCharacterization(US_SEC_EDGAR_REST), false);
  assert.equal(fieldSupport(US_SEC_EDGAR_REST, "registeredPersons"), "NOT_SUPPORTED");
  assert.equal(fieldSupport(US_SEC_EDGAR_REST, "representationRights"), "NOT_SUPPORTED");
  assert.equal(US_SEC_EDGAR_REST.personalData.exposedFields.length, 0);
  assert.ok(
    US_SEC_EDGAR_REST.coverageLimitations.some(note => /not a register of US businesses/i.test(note)),
    "the limitation must be written down, not implied",
  );
  // Live access to EDGAR is documented as permitted: no contract, no
  // credential, a documented zero price and no personal-data field exposure.
  // Phase 3b-B therefore makes it invocable, and the ONLY catalogue entry that
  // an organization-only run may invoke. That is a deliberate contract change
  // from Phase 3a's flat refusal, and it is why each condition is asserted
  // here rather than only the conclusion.
  assert.equal(liveAccessDocumentedAsPermitted(US_SEC_EDGAR_REST), true);
  assert.equal(US_SEC_EDGAR_REST.access.contractRequired, false);
  assert.equal(US_SEC_EDGAR_REST.access.credentialKind, "NONE");
  assert.equal(US_SEC_EDGAR_REST.access.monetaryCostCentsPerCall, 0);
  assert.deepEqual(US_SEC_EDGAR_REST.personalData.exposedFields, []);
  assert.equal(sourceInvocationRefusal(US_SEC_EDGAR_REST), null);
  assert.equal(mayInvokeSource(US_SEC_EDGAR_REST), true);
  assert.equal(organizationOnlyInvocationPermitted(US_SEC_EDGAR_REST), true);

  // The Estonian open-data files are lawfully invocable on access terms and
  // still NOT usable by an organization-only run, because they expose registry
  // personal data. The two questions must not collapse into one answer.
  assert.equal(mayInvokeSource(EE_ARIREGISTER_OPEN_DATA), true);
  assert.equal(organizationOnlyInvocationPermitted(EE_ARIREGISTER_OPEN_DATA), false);
  assert.ok(EE_ARIREGISTER_OPEN_DATA.personalData.exposedFields.length > 0);

  // Every other catalogue entry names its own blocker.
  assert.equal(sourceInvocationRefusal(UK_COMPANIES_HOUSE_REST), "COVERAGE_BLOCKS_INVOCATION");
  assert.equal(sourceInvocationRefusal(EE_ARIREGISTER_REST), "COVERAGE_BLOCKS_INVOCATION");
  assert.equal(sourceInvocationRefusal(EU_BRIS_PORTAL), "COVERAGE_BLOCKS_INVOCATION");
});

test("AI99 #3a slice3: unsupported coverage is enumerated explicitly", () => {
  const scopes = EXPLICITLY_UNSUPPORTED_COVERAGE.map(entry => entry.scope);
  assert.ok(scopes.some(scope => /US state organization register/.test(scope)));
  assert.ok(scopes.some(scope => /EU-wide/.test(scope)));
  assert.ok(scopes.some(scope => /Beneficial ownership/.test(scope)));
  for (const entry of EXPLICITLY_UNSUPPORTED_COVERAGE) {
    assert.ok(entry.reason.length > 20);
    assert.ok(Object.isFrozen(entry));
  }
});

test("AI99 #3a slice3: a capability declaration is validated, not trusted", () => {
  const valid = {
    capabilityVersion: "fixture-register-capability-v1",
    jurisdiction: "EE",
    registerCode: "FIXTURE_REGISTER",
    sourceFamily: "NATIONAL_BUSINESS_REGISTRY",
    registerDisplayName: "Fixture register",
    issuingAgencyName: "Fixture operator",
    officialSourceUrl: "https://fixture.invalid/register",
    channel: "OPEN_DATA_BULK",
    coverage: "DOCUMENTATION_VERIFIED",
    coverageReason: "A synthetic capability used only by this test suite.",
    legalRepresentativeCharacterizationSupported: "UNKNOWN",
    supportedEntityTypes: ["OÜ"],
    search: {
      byRegistryIdentifier: "SUPPORTED",
      byOrganizationName: "UNKNOWN",
      byCriteria: "NOT_SUPPORTED",
      byRepresentativeName: "NOT_SUPPORTED",
    },
    fields: { organizationName: "SUPPORTED" },
    access: {
      contractRequired: false,
      credentialKind: "NONE",
      automatedAccessPermitted: "UNKNOWN",
      automatedAccessSourceUrl: null,
      maxRequestsPerWindow: null,
      windowSeconds: null,
      maxConcurrentRequests: null,
      maxResponsesPerDay: null,
      monetaryCostCentsPerCall: null,
      penaltyExposureNote: null,
    },
    licence: {
      name: null, url: null,
      attributionRequired: "UNKNOWN", bulkUseRestricted: "UNKNOWN", marketingReusePermitted: "UNKNOWN",
    },
    freshness: { mode: "DAILY_BATCH", maxAcceptableAgeSeconds: 172_800 },
    personalData: { exposedFields: [], retentionObligationNote: null, deletionObligationNote: null },
    coverageLimitations: ["Synthetic fixture; covers nothing."],
    lastTermsReviewAt: "2026-12-04",
    adapterPolicyVersion: "b2b-registry-adapter-policy-v1",
  };
  assert.ok(Object.isFrozen(defineRegistryCapability(valid)));

  const cases = [
    [{ capabilityVersion: "Fixture-V1" }, /versioned capability identifier/],
    [{ jurisdiction: "ee" }, /jurisdiction and register code/],
    [{ registerCode: "fixture" }, /jurisdiction and register code/],
    [{ channel: "SCRAPE" }, /registry access channel/],
    [{ sourceFamily: "SCRAPED_DIRECTORY" }, /registry source family/],
    [{ coverage: "PRODUCTION_READY" }, /coverage lifecycle state/],
    // Neither built nor live coverage can be asserted in this phase at all.
    [{ coverage: "IMPLEMENTED" }, /asserts a runtime adapter/],
    [{ coverage: "LIVE_VERIFIED" }, /asserts a runtime adapter/],
    [{ coverageReason: "" }, /bounded coverage reason/],
    [{ legalRepresentativeCharacterizationSupported: "yes" }, /must be true, false or/],
    [{ lastTermsReviewAt: null }, /must record when its terms were reviewed/],
    // The §16.2 correction-1 mistake must be rejected outright.
    [{ fields: { organizationName: "VERIFIED_VALUE" } }, /capability support state/],
    [{ fields: { organizationName: "VERIFIED_EMPTY" } }, /capability support state/],
    [{ fields: { organizationName: "WITHHELD" } }, /capability support state/],
    [{ fields: { beneficialOwners: "SUPPORTED" } }, /Unknown registry field key/],
    [{ search: { ...valid.search, byRepresentativeName: "VERIFIED_VALUE" } }, /byRepresentativeName/],
    [{ search: { ...valid.search, byCriteria: undefined } }, /byCriteria/],
    [{ access: { ...valid.access, automatedAccessPermitted: "unknown" } }, /must be true, false or/],
    [{ access: { ...valid.access, automatedAccessSourceUrl: "http://x.invalid" } }, /https URL or null/],
    [{ access: { ...valid.access, maxResponsesPerDay: -1 } }, /non-negative integer or null/],
    [{ access: { ...valid.access, maxResponsesPerDay: 1.5 } }, /non-negative integer or null/],
    [{ access: { ...valid.access, credentialKind: "COOKIE" } }, /contractRequired and credentialKind/],
    [{ licence: { ...valid.licence, marketingReusePermitted: null } }, /must be true, false or/],
    [{ freshness: { mode: "SOMETIMES", maxAcceptableAgeSeconds: null } }, /documented freshness mode/],
    [{ personalData: { ...valid.personalData, exposedFields: ["nope"] } }, /known registry field keys/],
    // An empty limitation list would be a silent claim of complete coverage.
    [{ coverageLimitations: [] }, /coverage limitation is required/],
    [{ lastTermsReviewAt: "2026-13-01" }, /lastTermsReviewAt/],
    [{ lastTermsReviewAt: "2026-12-04T00:00:00.000Z" }, /lastTermsReviewAt/],
  ];
  for (const [override, expected] of cases) {
    assert.throws(
      () => defineRegistryCapability({ ...valid, ...override }),
      expected,
      `override ${JSON.stringify(Object.keys(override))} must be rejected`,
    );
  }
  assert.throws(() => defineRegistryCapability(null), /capability declaration object/);
});

test("AI99 #3a slice3: freshness drives STALE only where a threshold is documented", () => {
  const asOf = "2026-03-01T00:00:00.000Z";
  assert.equal(freshnessVerdict(EE_ARIREGISTER_OPEN_DATA, asOf, "2026-03-01T06:00:00.000Z"), "FRESH");
  assert.equal(freshnessVerdict(EE_ARIREGISTER_OPEN_DATA, asOf, "2026-03-02T23:00:00.000Z"), "FRESH");
  assert.equal(freshnessVerdict(EE_ARIREGISTER_OPEN_DATA, asOf, "2026-03-04T00:00:00.000Z"), "STALE");
  // No declared threshold means we do not invent one.
  assert.equal(freshnessVerdict(EE_ARIREGISTER_REST, asOf, "2030-01-01T00:00:00.000Z"), "UNKNOWN");
  // No register as-of time, an unparseable time, or a future as-of: all UNKNOWN.
  assert.equal(freshnessVerdict(EE_ARIREGISTER_OPEN_DATA, null, "2026-03-04T00:00:00.000Z"), "UNKNOWN");
  assert.equal(freshnessVerdict(EE_ARIREGISTER_OPEN_DATA, "yesterday", "2026-03-04T00:00:00.000Z"), "UNKNOWN");
  assert.equal(freshnessVerdict(EE_ARIREGISTER_OPEN_DATA, "2026-03-05T00:00:00.000Z", asOf), "UNKNOWN");
});

test("AI99 #3a slice3: capability digests are pinned so a silent edit is detectable", () => {
  // The reference and supplementary sources, plus four states spread across
  // the alphabet. Every state entry is also asserted distinct below, which is
  // what rules out a copy-paste row standing in for a state.
  const expected = new Map([
    ["EE:EE_ARIREGISTER:OPEN_DATA_BULK", "d3a76f805aa04a3c3f9caba3d190f20475c8df0275aa7531697329645add4861"],
    ["EE:EE_ARIREGISTER:REGISTRY_REST", "1591acc4f51618d6cd6c94b0308e44f215147b34e8beeea417f68f19fe247685"],
    ["GB:UK_COMPANIES_HOUSE:REGISTRY_REST", "e23b5ae5ecc859bf5a882598fa19afa26e7bfd05f21bfa7ddfb5e2d6ac882125"],
    ["US:US_SEC_EDGAR:REGISTRY_REST", "3261ec3d640ba05521a7faf0ff19a5eb4277e63289bdb3b5ec10a7f3ade8d04c"],
    ["EU:EU_BRIS:MANUAL_PORTAL_ONLY", "ea162f81d56733a0d64e247bcbfee7d8263c275ef5ab3837b182d8dfc69db9fb"],
    ["US-AL:US_AL_STATE_REGISTER:UNKNOWN", "f82733cee393d10c24edb8b9414b7e4f21b479a6ca0d35c051b38711a2c4b2c9"],
    ["US-CA:US_CA_STATE_REGISTER:UNKNOWN", "d68b0388bffd2afb05f325649442ef7c06063265da45cd4434c37c64eff42f71"],
    ["US-DE:US_DE_STATE_REGISTER:UNKNOWN", "9a007b86806a746acb95b48bb104ad7571c47969cec5e29c6f68bab482c3f7f6"],
    ["US-WY:US_WY_STATE_REGISTER:UNKNOWN", "c8945562b525e2eab27c3c695420fb8a2858db250ec599d66ab35fa8edc4b92c"],
  ]);
  const digests = new Set();
  for (const capability of REGISTRY_CAPABILITY_CATALOGUE) {
    const digest = capabilityDigest(capability);
    assert.ok(isSha256Hex(digest));
    digests.add(digest);
    const pinned = expected.get(capabilityKey(capability));
    if (pinned !== undefined) {
      assert.equal(digest, pinned, `digest for ${capabilityKey(capability)}`);
    }
  }
  assert.equal(digests.size, REGISTRY_CAPABILITY_CATALOGUE.length, "no two entries share a digest");
  // Any material change moves the digest, including a single field downgrade.
  const edited = {
    ...EE_ARIREGISTER_OPEN_DATA,
    fields: { ...EE_ARIREGISTER_OPEN_DATA.fields, representationRights: "UNKNOWN" },
  };
  assert.notEqual(capabilityDigest(edited), capabilityDigest(EE_ARIREGISTER_OPEN_DATA));
  // Key order in the field map does not.
  const reordered = {
    ...EE_ARIREGISTER_OPEN_DATA,
    fields: Object.fromEntries(Object.entries(EE_ARIREGISTER_OPEN_DATA.fields).reverse()),
  };
  assert.equal(capabilityDigest(reordered), capabilityDigest(EE_ARIREGISTER_OPEN_DATA));
});
