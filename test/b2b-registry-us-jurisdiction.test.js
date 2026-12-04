// AI99 Phase 3a — US jurisdiction primitives and the fifty-state catalogue.
//
// The accepted architecture (Phase 2R §17, proposal §13, ADR §8) makes the
// United States the primary market and each of the fifty states a distinct
// subnational jurisdiction. These tests hold the structural consequences:
// exactly fifty states, the issuing register as its own axis, DC and the
// territories outside the count, and every unverified state fail-closed.
//
// Nothing here contacts a register. Every value is either our own code or a
// synthetic identifier.
import test from "node:test";
import assert from "node:assert/strict";

import {
  FUTURE_US_JURISDICTIONS,
  IDENTITY_BEARING_SOURCE_FAMILIES,
  REGISTRY_SOURCE_FAMILIES,
  US_STATE_CODES,
  US_STATE_NAMES,
  US_STATE_REGISTER_CODES,
  familyMaySupplyRegistryIdentity,
  isFutureUsJurisdictionCode,
  isJurisdictionCode,
  isUsStateCode,
  jurisdictionCode,
  parseJurisdictionCode,
  usStateJurisdictionCode,
  usStateOfRegisterCode,
  usStateRegisterCode,
} from "../server/b2b/registry-jurisdiction.ts";
import {
  US_STATE_CAPABILITIES,
  US_STATE_COUNT,
  findUsStateCapability,
  unassessedUsStates,
} from "../server/b2b/registry-us-state-catalogue.ts";
import {
  REGISTRY_CAPABILITY_CATALOGUE,
  EE_ARIREGISTER_OPEN_DATA,
  EE_ARIREGISTER_REST,
  EU_BRIS_PORTAL,
  UK_COMPANIES_HOUSE_REST,
  US_SEC_EDGAR_REST,
  capabilityKey,
} from "../server/b2b/registry-capability-catalogue.ts";
import {
  REGISTRY_FIELD_KEYS,
  defineRegistryCapability,
  fieldSupport,
  isAssessed,
  isDocumentedFlag,
  liveAccessDocumentedAsPermitted,
  mayInvokeSource,
  supportsLegalRepresentativeCharacterization,
} from "../server/b2b/registry-capability.ts";

test("AI99 #3a US-A: there are exactly fifty state jurisdictions, each distinct", () => {
  assert.equal(US_STATE_COUNT, 50);
  assert.equal(US_STATE_CODES.length, 50);
  assert.equal(new Set(US_STATE_CODES).size, 50, "no state code appears twice");
  assert.equal(Object.keys(US_STATE_NAMES).length, 50, "every state has a name");
  for (const state of US_STATE_CODES) {
    assert.match(state, /^[A-Z]{2}$/);
    assert.ok(isUsStateCode(state));
    assert.ok(US_STATE_NAMES[state].length > 3, `${state} must have a name`);
  }
  assert.equal(new Set(Object.values(US_STATE_NAMES)).size, 50, "no name appears twice");
  // The ones that are famously easy to miss, and the ones easy to invent.
  for (const state of ["AK", "HI", "DE", "WY", "CA", "NY", "TX"]) {
    assert.ok(isUsStateCode(state), `${state} must be one of the fifty`);
  }
});

test("AI99 #3a US-A: DC and the territories are modelled, and are not states", () => {
  assert.deepEqual(
    FUTURE_US_JURISDICTIONS.map(entry => entry.code),
    ["DC", "PR", "VI", "GU", "AS", "MP"],
  );
  assert.equal(
    FUTURE_US_JURISDICTIONS.find(entry => entry.code === "DC").kind,
    "FEDERAL_DISTRICT",
    "the federal district is not a territory and not a state",
  );
  for (const entry of FUTURE_US_JURISDICTIONS) {
    assert.equal(isUsStateCode(entry.code), false, `${entry.code} must not count as a state`);
    assert.ok(isFutureUsJurisdictionCode(entry.code), `${entry.code} must be a recorded extension`);
    assert.equal(findUsStateCapability(entry.code), null, `${entry.code} must have no entry`);
    assert.ok(entry.name.length > 3);
  }
  // They are excluded from the fifty, not forgotten: each is nameable.
  assert.equal(FUTURE_US_JURISDICTIONS.length, 6);
  assert.equal(isFutureUsJurisdictionCode("CA"), false);
});

test("AI99 #3a US-A: the issuing register is an axis of its own, not the state", () => {
  for (const state of US_STATE_CODES) {
    const code = usStateRegisterCode(state);
    // The register code identifies a slot in that state, and the jurisdiction
    // code is a separate value. Neither is derivable from the other by string
    // equality, so a state cannot be mistaken for its register.
    assert.equal(usStateJurisdictionCode(state), `US-${state}`);
    assert.equal(code, `US_${state}_STATE_REGISTER`);
    assert.notEqual(code, usStateJurisdictionCode(state));
    assert.equal(usStateOfRegisterCode(code), state);
  }
  assert.equal(US_STATE_REGISTER_CODES.length, 50);
  assert.equal(new Set(US_STATE_REGISTER_CODES).size, 50);
  assert.equal(usStateOfRegisterCode("US_DC_STATE_REGISTER"), null);
  assert.equal(usStateOfRegisterCode("EE_ARIREGISTER"), null);
  assert.equal(usStateOfRegisterCode(null), null);
  // A state may later expose more than one register; the slot code does not
  // claim to be the only one, and a second code is a different source.
  assert.notEqual(usStateRegisterCode("CA"), "US_CA_SECOND_REGISTER");

  // Jurisdiction codes round-trip in ISO 3166-2 style and country-only codes
  // are unchanged, which is why the Estonian and UK identity vectors hold.
  assert.equal(jurisdictionCode({ country: "US", subdivision: "CA" }), "US-CA");
  assert.equal(jurisdictionCode({ country: "EE", subdivision: null }), "EE");
  assert.deepEqual(parseJurisdictionCode("US-CA"), { country: "US", subdivision: "CA" });
  assert.deepEqual(parseJurisdictionCode("EE"), { country: "EE", subdivision: null });
  for (const bad of ["us-ca", "US-", "US-CALIF", "USA", "", null, "US-CA-X"]) {
    assert.equal(isJurisdictionCode(bad), false, `${JSON.stringify(bad)} is not a jurisdiction`);
  }
});

test("AI99 #3a US-B: the catalogue holds exactly one entry per state", () => {
  assert.equal(US_STATE_CAPABILITIES.length, 50);
  const byState = new Map();
  for (const entry of US_STATE_CAPABILITIES) {
    assert.equal(entry.sourceFamily, "STATE_BUSINESS_REGISTRY");
    const state = usStateOfRegisterCode(entry.registerCode);
    assert.ok(isUsStateCode(state), `${entry.registerCode} must belong to a state`);
    assert.equal(entry.jurisdiction, `US-${state}`);
    assert.equal(byState.has(state), false, `${state} must appear exactly once`);
    byState.set(state, entry);
  }
  assert.equal(byState.size, 50);
  for (const state of US_STATE_CODES) {
    assert.ok(byState.has(state), `${state} must have a catalogue entry`);
    assert.equal(findUsStateCapability(state), byState.get(state));
  }
  // The states are part of the one catalogue, not a parallel list.
  const keys = new Set(REGISTRY_CAPABILITY_CATALOGUE.map(capabilityKey));
  for (const entry of US_STATE_CAPABILITIES) assert.ok(keys.has(capabilityKey(entry)));
});

test("AI99 #3a US-B: an unassessed state source is supported by nothing", () => {
  assert.equal(unassessedUsStates().length, 50, "no state has been verified yet");
  for (const entry of US_STATE_CAPABILITIES) {
    assert.equal(entry.coverage, "NOT_ASSESSED");
    assert.equal(isAssessed(entry), false);
    // Not invocable, not live, and not permitted.
    assert.equal(mayInvokeSource(entry), false);
    assert.equal(liveAccessDocumentedAsPermitted(entry), false);
    assert.equal(entry.access.automatedAccessPermitted, "UNKNOWN");
    assert.equal(entry.channel, "UNKNOWN", "no channel has been established");
    // Nothing is invented: no agency, no URL, no review date, no entity types.
    assert.equal(entry.registerDisplayName, null);
    assert.equal(entry.issuingAgencyName, null);
    assert.equal(entry.officialSourceUrl, null);
    assert.equal(entry.lastTermsReviewAt, null);
    assert.deepEqual([...entry.supportedEntityTypes], []);
    // No fee, no limit, no term, no licence fact, no freshness.
    assert.equal(entry.access.monetaryCostCentsPerCall, null);
    assert.equal(entry.access.maxRequestsPerWindow, null);
    assert.equal(entry.access.maxResponsesPerDay, null);
    assert.equal(entry.access.credentialKind, "UNKNOWN");
    // Whether lawful automated access needs an agreement is unread, not
    // answered "no": `false` here would be a false assurance to a later
    // consumer that no contract stands in the way.
    assert.equal(entry.access.contractRequired, "UNKNOWN");
    assert.equal(entry.licence.name, null);
    assert.equal(entry.licence.marketingReusePermitted, "UNKNOWN");
    assert.equal(entry.freshness.mode, "UNKNOWN");
    assert.equal(entry.freshness.maxAcceptableAgeSeconds, null);
    // No field is supported, and no search operation is declared.
    assert.deepEqual(entry.fields, {});
    for (const key of REGISTRY_FIELD_KEYS) {
      assert.equal(fieldSupport(entry, key), "NOT_SUPPORTED");
    }
    for (const operation of Object.values(entry.search)) assert.equal(operation, "UNKNOWN");
    // No personal data is claimed to be exposed, and legal representation is
    // not characterized, so the role gate can never pass for this source.
    assert.deepEqual([...entry.personalData.exposedFields], []);
    assert.equal(entry.legalRepresentativeCharacterizationSupported, "UNKNOWN");
    assert.equal(supportsLegalRepresentativeCharacterization(entry), false);
    assert.ok(entry.coverageReason.length > 40, "the reason must be written down");
    assert.ok(entry.coverageLimitations.length >= 1);
  }
});

test("AI99 #3a US-B: NOT_ASSESSED is enforced, not merely declared", () => {
  const unassessed = findUsStateCapability("CA");
  // Each of these is a fact that could only come from an official source we
  // have not read. The validator refuses them rather than trusting the file.
  const forbidden = [
    [{ issuingAgencyName: "California Secretary of State" }, /cannot name issuingAgencyName/],
    [{ registerDisplayName: "Business Search" }, /cannot name registerDisplayName/],
    [{ officialSourceUrl: "https://bizfileonline.invalid/search" }, /cannot name officialSourceUrl/],
    [{ lastTermsReviewAt: "2026-12-04" }, /cannot carry a terms review date/],
    [{ fields: { organizationName: "SUPPORTED" } }, /cannot declare field support/],
    [{ search: { ...unassessed.search, byOrganizationName: "SUPPORTED" } }, /cannot declare a search operation/],
    [{ access: { ...unassessed.access, automatedAccessPermitted: true } }, /cannot declare access facts/],
    [{ access: { ...unassessed.access, monetaryCostCentsPerCall: 0 } }, /cannot declare access facts/],
    [{ access: { ...unassessed.access, maxRequestsPerWindow: 10 } }, /cannot declare access facts/],
    [{ access: { ...unassessed.access, credentialKind: "API_KEY" } }, /cannot declare access facts/],
    // Both booleans are refused: "no contract required" is as much a claim
    // about unread terms as "a contract is required" is.
    [{ access: { ...unassessed.access, contractRequired: false } }, /cannot declare access facts/],
    [{ access: { ...unassessed.access, contractRequired: true } }, /cannot declare access facts/],
    [{ licence: { ...unassessed.licence, name: "CC BY 4.0" } }, /cannot declare licence facts/],
    [{ licence: { ...unassessed.licence, bulkUseRestricted: false } }, /cannot declare licence facts/],
    [{ freshness: { mode: "REAL_TIME", maxAcceptableAgeSeconds: null } }, /cannot declare freshness/],
    [{ legalRepresentativeCharacterizationSupported: true }, /cannot characterize legal representation/],
    [{ personalData: { ...unassessed.personalData, exposedFields: ["registeredPersons"] } },
      /cannot declare exposed personal data/],
    [{ supportedEntityTypes: ["LLC"] }, /cannot declare entity types/],
  ];
  for (const [override, expected] of forbidden) {
    assert.throws(
      () => defineRegistryCapability({ ...unassessed, ...override }),
      expected,
      `override ${JSON.stringify(Object.keys(override))} must be rejected`,
    );
  }
  // "UNKNOWN" is the only admissible value in this lifecycle state.
  assert.ok(defineRegistryCapability({
    ...unassessed,
    access: { ...unassessed.access, contractRequired: "UNKNOWN" },
  }));
  // A non-flag value is refused by the shared documented-flag check first.
  for (const bad of [null, "unknown", 0, "yes"]) {
    assert.throws(
      () => defineRegistryCapability({
        ...unassessed,
        access: { ...unassessed.access, contractRequired: bad },
      }),
      /access\.contractRequired must be true, false or/,
    );
  }

  // And a row can never claim a built or live adapter in this phase.
  for (const coverage of ["IMPLEMENTED", "LIVE_VERIFIED"]) {
    assert.throws(
      () => defineRegistryCapability({ ...unassessed, coverage }),
      /asserts a runtime adapter/,
    );
  }
});

test("AI99 #3a US-B: EDGAR is supplementary and is not state coverage", () => {
  assert.deepEqual([...REGISTRY_SOURCE_FAMILIES], [
    "STATE_BUSINESS_REGISTRY",
    "NATIONAL_BUSINESS_REGISTRY",
    "SUPPLEMENTARY_DISCLOSURE",
    "PORTAL_CATALOGUE",
  ]);
  assert.deepEqual([...IDENTITY_BEARING_SOURCE_FAMILIES], [
    "STATE_BUSINESS_REGISTRY", "NATIONAL_BUSINESS_REGISTRY",
  ]);
  assert.equal(familyMaySupplyRegistryIdentity("SUPPLEMENTARY_DISCLOSURE"), false);
  assert.equal(familyMaySupplyRegistryIdentity("PORTAL_CATALOGUE"), false);
  assert.equal(familyMaySupplyRegistryIdentity("STATE_BUSINESS_REGISTRY"), true);
  assert.equal(familyMaySupplyRegistryIdentity("ANYTHING_ELSE"), false);

  // EDGAR sits in its own family, carries no state jurisdiction, and is not
  // one of the fifty state entries.
  assert.equal(US_SEC_EDGAR_REST.sourceFamily, "SUPPLEMENTARY_DISCLOSURE");
  assert.equal(familyMaySupplyRegistryIdentity(US_SEC_EDGAR_REST.sourceFamily), false);
  assert.equal(usStateOfRegisterCode(US_SEC_EDGAR_REST.registerCode), null);
  assert.equal(US_STATE_CAPABILITIES.includes(US_SEC_EDGAR_REST), false);
  const stateFamilyEntries = REGISTRY_CAPABILITY_CATALOGUE.filter(
    entry => entry.sourceFamily === "STATE_BUSINESS_REGISTRY",
  );
  assert.equal(stateFamilyEntries.length, 50, "EDGAR must not be counted as state coverage");
});

test("AI99 #3a US-B: the contract requirement is unknown for all fifty states", () => {
  for (const entry of US_STATE_CAPABILITIES) {
    assert.equal(
      entry.access.contractRequired, "UNKNOWN",
      `${capabilityKey(entry)} must not assert whether a contract is required`,
    );
  }
  // The assessed sources keep an explicit answer only where official
  // documentation gave one: the Estonian open-data files are documented as
  // usable without an agreement, the Estonian REST services require a signed
  // RIK agreement, and the two sources whose terms were never readable stay
  // unknown rather than assumed open.
  assert.equal(EE_ARIREGISTER_OPEN_DATA.access.contractRequired, false);
  assert.equal(EE_ARIREGISTER_REST.access.contractRequired, true);
  assert.equal(UK_COMPANIES_HOUSE_REST.access.contractRequired, "UNKNOWN");
  assert.equal(EU_BRIS_PORTAL.access.contractRequired, "UNKNOWN");
  assert.equal(US_SEC_EDGAR_REST.access.contractRequired, false);
  for (const entry of REGISTRY_CAPABILITY_CATALOGUE) {
    assert.ok(
      isDocumentedFlag(entry.access.contractRequired),
      `${capabilityKey(entry)} must state the contract requirement as a documented flag`,
    );
  }
});
