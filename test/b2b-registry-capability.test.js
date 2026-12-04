// AI99 Phase 3a slice 3 — versioned capability catalogue.
//
// Phase 2R §16.2 correction 1: capability state and observation state are
// different vocabularies and must not be interchangeable.
import test from "node:test";
import assert from "node:assert/strict";

import {
  CAPABILITY_SUPPORT_STATES,
  REGISTRY_ADAPTER_READINESS,
  REGISTRY_FIELD_KEYS,
  isCapabilitySupport,
  isRegistryFieldKey,
  isDocumentedFlag,
  defineRegistryCapability,
  fieldSupport,
  isUnconditionallySupported,
  liveAccessDocumentedAsPermitted,
  freshnessVerdict,
  capabilityDigest,
} from "../server/b2b/registry-capability.ts";
import {
  REGISTRY_CAPABILITY_CATALOGUE,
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

test("AI99 #3a slice3: no readiness state claims production usability", () => {
  assert.deepEqual([...REGISTRY_ADAPTER_READINESS], [
    "OFFLINE_CONTRACT_ONLY",
    "BLOCKED_PENDING_LEGAL_REVIEW",
    "NOT_A_SUITABLE_SOURCE",
    "NOT_IMPLEMENTABLE",
  ]);
  for (const readiness of REGISTRY_ADAPTER_READINESS) {
    assert.equal(/PRODUCTION|READY|LIVE|ENABLED/.test(readiness), false);
  }
  for (const capability of REGISTRY_CAPABILITY_CATALOGUE) {
    assert.ok(
      REGISTRY_ADAPTER_READINESS.includes(capability.readiness),
      `${capabilityKey(capability)} must declare a known readiness state`,
    );
    assert.ok(capability.readinessReason.length > 20, "a readiness reason is required");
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
  assert.equal(REGISTRY_CAPABILITY_CATALOGUE.length, 5);
  const keys = REGISTRY_CAPABILITY_CATALOGUE.map(capabilityKey);
  assert.deepEqual(keys, [
    "EE_ARIREGISTER:OPEN_DATA_BULK",
    "EE_ARIREGISTER:REGISTRY_REST",
    "UK_COMPANIES_HOUSE:REGISTRY_REST",
    "US_SEC_EDGAR:REGISTRY_REST",
    "EU_BRIS:MANUAL_PORTAL_ONLY",
  ]);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(findCapability("EE_ARIREGISTER", "OPEN_DATA_BULK"), EE_ARIREGISTER_OPEN_DATA);
  assert.equal(findCapability("EE_ARIREGISTER", "REGISTRY_SOAP"), null);
  assert.equal(findCapability("DE_HANDELSREGISTER", "REGISTRY_REST"), null);
  for (const capability of REGISTRY_CAPABILITY_CATALOGUE) {
    assert.ok(Object.isFrozen(capability));
    assert.ok(Object.isFrozen(capability.fields));
    assert.ok(capability.coverageLimitations.length >= 1, "coverage must be stated, never implied");
    assert.equal(capability.lastTermsReviewAt, "2026-12-04");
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
  assert.equal(isUnconditionallySupported(EE_ARIREGISTER_OPEN_DATA, "legalRepresentatives"), true);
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
  assert.equal(UK_COMPANIES_HOUSE_REST.readiness, "BLOCKED_PENDING_LEGAL_REVIEW");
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
  assert.equal(US_SEC_EDGAR_REST.readiness, "NOT_A_SUITABLE_SOURCE");
  assert.equal(fieldSupport(US_SEC_EDGAR_REST, "legalRepresentatives"), "NOT_SUPPORTED");
  assert.equal(fieldSupport(US_SEC_EDGAR_REST, "representationRights"), "NOT_SUPPORTED");
  assert.equal(US_SEC_EDGAR_REST.personalData.exposedFields.length, 0);
  assert.ok(
    US_SEC_EDGAR_REST.coverageLimitations.some(note => /not a register of US businesses/i.test(note)),
    "the limitation must be written down, not implied",
  );
  // Live access to EDGAR is documented as permitted, and readiness still
  // forbids it: the two are independent decisions.
  assert.equal(liveAccessDocumentedAsPermitted(US_SEC_EDGAR_REST), true);
  assert.notEqual(US_SEC_EDGAR_REST.readiness, "OFFLINE_CONTRACT_ONLY");
});

test("AI99 #3a slice3: unsupported coverage is enumerated explicitly", () => {
  const scopes = EXPLICITLY_UNSUPPORTED_COVERAGE.map(entry => entry.scope);
  assert.ok(scopes.some(scope => /US organization register/.test(scope)));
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
    registerDisplayName: "Fixture register",
    operator: "Fixture operator",
    channel: "OPEN_DATA_BULK",
    readiness: "OFFLINE_CONTRACT_ONLY",
    readinessReason: "A synthetic capability used only by this test suite.",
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
    [{ readiness: "PRODUCTION_READY" }, /adapter readiness state/],
    [{ readinessReason: "" }, /bounded readiness reason/],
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
  const expected = new Map([
    ["EE_ARIREGISTER:OPEN_DATA_BULK", "de961f7350d9df966d58ecc48319d296e8f6f3b7c04e3fe3ba0cb8d14a2597c7"],
    ["EE_ARIREGISTER:REGISTRY_REST", "9a15c4e65670f9b2e1b5340ee4fbaedcd85016fe730d03ca391dfccc339b3dff"],
    ["UK_COMPANIES_HOUSE:REGISTRY_REST", "fbc2d588274e81067796be5c2d05702cab21b4579388f90ee23b0666a1d0b17d"],
    ["US_SEC_EDGAR:REGISTRY_REST", "858c2272647f341207ab1b3fbc9781cef85948fb25141bb661278f9dd4d35800"],
    ["EU_BRIS:MANUAL_PORTAL_ONLY", "996a67c21d621283e500570df4881ef183e2af75139ac042bfef3613f2f99b34"],
  ]);
  for (const capability of REGISTRY_CAPABILITY_CATALOGUE) {
    const digest = capabilityDigest(capability);
    assert.ok(isSha256Hex(digest));
    assert.equal(digest, expected.get(capabilityKey(capability)), `digest for ${capabilityKey(capability)}`);
  }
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
