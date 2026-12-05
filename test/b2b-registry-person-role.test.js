// AI99 Phase 3a — source-specific person-role semantics.
//
// US state registers publish registered agents, incorporators/organizers,
// officers, directors, managers and members, and those roles mean different
// things. These tests hold the separations: the source's own code and wording
// survive verbatim, our category is derived and fail-closed, and no listing is
// promoted into legal representation, executive authority or commercial
// decision-making.
//
// Every person, role code and organization below is synthetic.
import test from "node:test";
import assert from "node:assert/strict";

import {
  NEVER_AUTHORITATIVE_CATEGORIES,
  PERSON_ROLE_CATEGORIES,
  SOURCE_ROLE_CATEGORY_MAP,
  classifySourceRole,
  isNeverAuthoritativeCategory,
  isPersonRoleCategory,
  readSourcePersonRole,
  roleMayEstablishCommercialDecisionMaking,
  roleMayEstablishExecutiveAuthority,
  roleMayEstablishLegalRepresentation,
  roleSemanticsAreLegalRepresentation,
} from "../server/b2b/registry-person-role.ts";
import {
  EE_ARIREGISTER_OPEN_DATA,
  UK_COMPANIES_HOUSE_REST,
} from "../server/b2b/registry-capability-catalogue.ts";
import { findUsStateCapability } from "../server/b2b/registry-us-state-catalogue.ts";
import { absentField } from "../server/b2b/registry-field.ts";
import {
  buildRegistryPersonRecord,
  verifyRegistryPersonRecord,
} from "../server/b2b/registry-record.ts";
import {
  buildLegalRepresentativeEvidence,
  buildCommercialRoleEvidence,
  canPromoteLegalRoleToCommercialRole,
  canPromoteCommercialTitleToLegalAuthority,
} from "../server/b2b/b2b-role-evidence.ts";
import { isSha256Hex } from "../server/b2b/registry-canonical.ts";
import {
  EE_IDENTITY,
  EE_OTHER_IDENTITY,
  FIXTURE_OBSERVED_AT,
  FIXTURE_ORGANIZATION_HOST,
  fixtureDocumentPersonKey,
  fixtureOrganizationDocument,
  fixtureProvenance,
  fixtureRepresentative,
  fixtureStateIdentity,
} from "./helpers/b2b-registry-fixtures.js";
import { organizationRegistryKey } from "../server/b2b/registry-identity.ts";

const ORGANIZATION_KEY = organizationRegistryKey(EE_IDENTITY);
const SOURCE = "urn:b2b-fixture:ee-open-data:row-1";
const LATER = "2026-07-01T12:00:00.000Z";

/** The fourteen observed fields of a built record, without its derived members. */
function personFields(person) {
  const fields = { ...person };
  for (const derived of [
    "personVersion", "evidenceDigest", "organizationRegistryKey",
    "sourceJurisdiction", "sourceRegisterCode", "sourceChannel",
  ]) delete fields[derived];
  return fields;
}

/**
 * A person record with a chosen verbatim role code and effective dates,
 * observed from a chosen register.
 *
 * The register is explicit because a person record now carries the one register
 * all fourteen of its fields came from, and `readSourcePersonRole` requires
 * that register to be the one whose capability interprets the role: the
 * capability IS the vocabulary, so reading an Estonian record in California's
 * vocabulary is a provenance error rather than a classification result.
 */
function personWithRole(roleCode, {
  text = "Fixture role wording",
  terminated = null,
  organization = EE_IDENTITY,
  channel = "OPEN_DATA_BULK",
  overrides = {},
} = {}) {
  return fixtureRepresentative({
    roleCode, roleText: text, terminated, organization, channel, overrides,
  });
}

/**
 * The same, observed from one US state's register.
 *
 * The channel is UNKNOWN because that is what every state catalogue row
 * declares: the rows are NOT_ASSESSED, so no state's access channel is
 * established, and a fixture claiming an open-data bulk observation from one of
 * them would assert a source condition the capability does not describe. The
 * role reader now requires the record's channel to be the capability's, so the
 * fixture has to be honest about which channel it claims.
 */
const statePersonWithRole = (state, roleCode, options = {}) => personWithRole(roleCode, {
  channel: "UNKNOWN",
  ...options,
  organization: fixtureStateIdentity(state),
});

test("AI99 #3a US-D: the role categories are closed and keep every role apart", () => {
  assert.deepEqual([...PERSON_ROLE_CATEGORIES], [
    "REGISTERED_AGENT",
    "INCORPORATOR_OR_ORGANIZER",
    "OFFICER",
    "DIRECTOR",
    "MANAGER",
    "MEMBER",
    "LEGAL_REPRESENTATIVE",
    "UNKNOWN_ROLE",
  ]);
  // Eight distinct members: none is an alias of another, so no two roles can
  // be collapsed by assignment.
  assert.equal(new Set(PERSON_ROLE_CATEGORIES).size, 8);
  for (const category of PERSON_ROLE_CATEGORIES) assert.ok(isPersonRoleCategory(category));
  for (const bad of ["representative", "AGENT", "", null, 0]) {
    assert.equal(isPersonRoleCategory(bad), false);
  }
  // A registered agent, an organizer and an unclassified role can never carry
  // authority of any kind.
  assert.deepEqual([...NEVER_AUTHORITATIVE_CATEGORIES], [
    "REGISTERED_AGENT", "INCORPORATOR_OR_ORGANIZER", "UNKNOWN_ROLE",
  ]);
  for (const category of NEVER_AUTHORITATIVE_CATEGORIES) {
    assert.ok(isNeverAuthoritativeCategory(category));
  }
  assert.equal(isNeverAuthoritativeCategory("LEGAL_REPRESENTATIVE"), false);
});

test("AI99 #3a US-D: an unmapped role code stays unknown, never guessed", () => {
  // No US state source has been verified, so no US role code is classified.
  // These are exactly the codes a heuristic would be tempted by.
  for (const code of [
    "REGISTERED AGENT", "AGENT", "AGT", "ORGANIZER", "INCORPORATOR",
    "PRESIDENT", "CEO", "DIRECTOR", "MANAGER", "MEMBER", "OFFICER",
  ]) {
    assert.equal(
      classifySourceRole("US_CA_STATE_REGISTER", code), "UNKNOWN_ROLE",
      `${code} must not be classified from an unverified register`,
    );
  }
  // The mapping is keyed by register, so Estonian semantics are not inherited
  // by an identically spelled code from another register.
  assert.deepEqual(Object.keys(SOURCE_ROLE_CATEGORY_MAP), ["EE_ARIREGISTER|JUHL"]);
  assert.equal(classifySourceRole("EE_ARIREGISTER", "JUHL"), "LEGAL_REPRESENTATIVE");
  assert.equal(classifySourceRole("UK_COMPANIES_HOUSE", "JUHL"), "UNKNOWN_ROLE");
  assert.equal(classifySourceRole("US_CA_STATE_REGISTER", "JUHL"), "UNKNOWN_ROLE");
  // Nothing is derived from case, whitespace or absence.
  assert.equal(classifySourceRole("EE_ARIREGISTER", "juhl"), "UNKNOWN_ROLE");
  assert.equal(classifySourceRole("EE_ARIREGISTER", ""), "UNKNOWN_ROLE");
  assert.equal(classifySourceRole(null, "JUHL"), "UNKNOWN_ROLE");
  assert.equal(classifySourceRole("EE_ARIREGISTER", null), "UNKNOWN_ROLE");
});

test("AI99 #3a US-D: source role labels and effective dates survive normalization", () => {
  const person = statePersonWithRole("CA", "REGISTERED AGENT", {
    text: "Registered Agent (commercial)",
  });
  const read = readSourcePersonRole({ capability: findUsStateCapability("CA"), person });
  assert.equal(read.ok, true);
  const role = read.role;
  // Verbatim, with its original spacing, case and parentheses.
  assert.equal(role.sourceRoleCode, "REGISTERED AGENT");
  assert.equal(role.sourceRoleText, "Registered Agent (commercial)");
  // The derived category sits beside the verbatim values, never over them.
  assert.equal(role.category, "UNKNOWN_ROLE");
  assert.equal(role.registerCode, "US_CA_STATE_REGISTER");
  assert.equal(role.jurisdiction, "US-CA");
  assert.ok(isSha256Hex(role.roleDigest));
  assert.ok(Object.isFrozen(role));

  // Effective dates survive, both ends.
  const terminated = readSourcePersonRole({
    capability: findUsStateCapability("CA"),
    person: statePersonWithRole("CA", "MANAGER", { terminated: "2024-05-06" }),
  }).role;
  assert.equal(terminated.effectiveTo, "2024-05-06");
  assert.equal(typeof terminated.effectiveFrom, "string");
  assert.notEqual(terminated.effectiveFrom, null);
  // A different code, wording or date is a different role digest.
  assert.notEqual(terminated.roleDigest, role.roleDigest);
  assert.notEqual(
    readSourcePersonRole({
      capability: findUsStateCapability("CA"),
      person: statePersonWithRole("CA", "MANAGER"),
    }).role.roleDigest,
    terminated.roleDigest,
  );

  // No verified role code means no role at all, which is a different fact from
  // a role we could not classify.
  const caProvenance = key => fixtureProvenance(key, {
    jurisdiction: "US-CA", registerCode: "US_CA_STATE_REGISTER", channel: "UNKNOWN",
  });
  const roleless = buildRegistryPersonRecord({
    organization: fixtureStateIdentity("CA"),
    fields: {
      ...personFields(statePersonWithRole("CA", "MANAGER")),
      registeredRoleCode: absentField("registeredRoleCode", "UNAVAILABLE",
        caProvenance("registeredRoleCode")),
    },
  });
  assert.equal(
    readSourcePersonRole({ capability: findUsStateCapability("CA"), person: roleless }).reason,
    "NO_SOURCE_ROLE_CODE",
  );
  assert.equal(readSourcePersonRole({ capability: null, person }).reason, "CAPABILITY_UNUSABLE");

  // P1-04: a record observed from one register, read with another register's
  // capability, is refused rather than reclassified in the wrong vocabulary.
  assert.equal(
    readSourcePersonRole({ capability: findUsStateCapability("NY"), person }).reason,
    "PERSON_FROM_ANOTHER_REGISTER",
  );
  assert.equal(
    readSourcePersonRole({ capability: EE_ARIREGISTER_OPEN_DATA, person }).reason,
    "PERSON_FROM_ANOTHER_REGISTER",
  );
  // A record that never went through the person builder has no derived source
  // register at all, so it cannot be interpreted either. P1-04: the reader now
  // verifies the WHOLE record first, so this is an integrity refusal rather
  // than a provenance mismatch.
  assert.equal(
    readSourcePersonRole({
      capability: findUsStateCapability("CA"),
      person: { ...person, sourceRegisterCode: undefined },
    }).reason,
    "PERSON_RECORD_UNVERIFIED",
  );
});

test("AI99 #3a US-D: a registered agent or organizer satisfies no authority gate", () => {
  const capability = findUsStateCapability("DE");
  for (const code of ["REGISTERED AGENT", "INCORPORATOR", "ORGANIZER", "PRESIDENT"]) {
    const person = statePersonWithRole("DE", code);
    const role = readSourcePersonRole({ capability, person }).role;
    // The category refuses it first, so the refusal does not depend on the
    // capability flag being set correctly.
    assert.equal(role.category, "UNKNOWN_ROLE");
    assert.deepEqual(roleSemanticsAreLegalRepresentation(role, capability), {
      ok: false, reason: "ROLE_NEVER_IMPLIES_AUTHORITY",
    });
    assert.deepEqual(roleMayEstablishLegalRepresentation(role, capability), {
      ok: false, reason: "ROLE_NEVER_IMPLIES_AUTHORITY",
    });
    // Executive authority and commercial decision-making are refused for every
    // registry role, whatever the title says.
    assert.equal(roleMayEstablishExecutiveAuthority(role), false);
    assert.equal(roleMayEstablishCommercialDecisionMaking(role), false);
    // And the evidence contract refuses it, so nothing downstream sees it as a
    // legal representative. Three independent refusals, each on its own
    // ground, and none of them reachable past:
    //
    //   1. Read with its OWN state capability: Delaware is NOT_ASSESSED, so its
    //      channel is UNKNOWN and no evidence can be drawn from it at all.
    assert.equal(
      buildLegalRepresentativeEvidence({
        organizationRegistryKey: ORGANIZATION_KEY,
        capability,
        representative: person,
        sourceLocator: SOURCE,
        observedAt: FIXTURE_OBSERVED_AT,
      }).reason,
      "CHANNEL_NOT_AUTOMATABLE",
      `${code} must not satisfy the legal-representative contract`,
    );
    //   2. Read with another register's capability: refused on provenance,
    //      before any role judgement is reached.
    assert.equal(
      buildLegalRepresentativeEvidence({
        organizationRegistryKey: ORGANIZATION_KEY,
        capability: EE_ARIREGISTER_OPEN_DATA,
        representative: person,
        sourceLocator: SOURCE,
        observedAt: FIXTURE_OBSERVED_AT,
      }).reason,
      "PERSON_FROM_ANOTHER_REGISTER",
      `${code} from Delaware must not be read in Estonia's vocabulary`,
    );
    //   3. The same role code OBSERVED FROM an automatable register, read with
    //      that register's own capability: refused on the role itself. This is
    //      the refusal that does not depend on the state rows being unassessed.
    assert.equal(
      buildLegalRepresentativeEvidence({
        organizationRegistryKey: ORGANIZATION_KEY,
        capability: EE_ARIREGISTER_OPEN_DATA,
        representative: personWithRole(code),
        sourceLocator: SOURCE,
        observedAt: FIXTURE_OBSERVED_AT,
      }).reason,
      "ROLE_NEVER_IMPLIES_AUTHORITY",
      `${code} must be refused on the role itself, not only on the channel`,
    );
  }
});

test("AI99 #3a US-D: a source that does not characterize representation cannot establish it", () => {
  // The UK register publishes officers but its documentation does not
  // characterize a listed officer as the company's legal representative, and
  // every unassessed state is UNKNOWN. Neither is permission.
  assert.equal(UK_COMPANIES_HOUSE_REST.legalRepresentativeCharacterizationSupported, "UNKNOWN");
  assert.equal(findUsStateCapability("TX").legalRepresentativeCharacterizationSupported, "UNKNOWN");
  // A role carrying our LEGAL_REPRESENTATIVE category, presented against a
  // source that does not characterize representation, is still refused.
  const role = Object.freeze({
    roleVersion: "b2b-person-role-v1",
    registerCode: UK_COMPANIES_HOUSE_REST.registerCode,
    jurisdiction: UK_COMPANIES_HOUSE_REST.jurisdiction,
    sourceRoleCode: "DIRECTOR",
    sourceRoleText: "Director",
    category: "LEGAL_REPRESENTATIVE",
    effectiveFrom: "2024-01-01",
    effectiveTo: null,
    roleDigest: "0".repeat(64),
  });
  assert.deepEqual(roleSemanticsAreLegalRepresentation(role, UK_COMPANIES_HOUSE_REST), {
    ok: false, reason: "SOURCE_DOES_NOT_CHARACTERIZE_LEGAL_REPRESENTATION",
  });
  // A role from one register judged against another is refused as such.
  assert.deepEqual(roleSemanticsAreLegalRepresentation(role, EE_ARIREGISTER_OPEN_DATA), {
    ok: false, reason: "ROLE_FROM_ANOTHER_REGISTER",
  });
  // An officer/manager/member title is not legal representation on its own.
  for (const category of ["OFFICER", "DIRECTOR", "MANAGER", "MEMBER"]) {
    assert.deepEqual(
      roleSemanticsAreLegalRepresentation(
        { ...role, registerCode: "EE_ARIREGISTER", jurisdiction: "EE", category },
        EE_ARIREGISTER_OPEN_DATA,
      ),
      { ok: false, reason: "ROLE_SEMANTICS_NOT_LEGAL_REPRESENTATION" },
    );
  }
});

test("AI99 #3a US-D: a terminated appointment is recorded, and is not current", () => {
  const role = readSourcePersonRole({
    capability: EE_ARIREGISTER_OPEN_DATA,
    person: personWithRole("JUHL", { terminated: "2024-05-06" }),
  }).role;
  assert.equal(role.category, "LEGAL_REPRESENTATIVE");
  // Its semantics are representation, so the fact is recordable...
  assert.deepEqual(roleSemanticsAreLegalRepresentation(role, EE_ARIREGISTER_OPEN_DATA), { ok: true });
  // ...but it is not current representation.
  assert.deepEqual(roleMayEstablishLegalRepresentation(role, EE_ARIREGISTER_OPEN_DATA), {
    ok: false, reason: "ROLE_TERMINATED",
  });
  const { evidence } = buildLegalRepresentativeEvidence({
    organizationRegistryKey: ORGANIZATION_KEY,
    capability: EE_ARIREGISTER_OPEN_DATA,
    representative: personWithRole("JUHL", { terminated: "2024-05-06" }),
    sourceLocator: SOURCE,
    observedAt: FIXTURE_OBSERVED_AT,
  });
  assert.equal(evidence.terminatedOn, "2024-05-06");
  assert.equal(evidence.representationCurrent, false);
  assert.equal(evidence.roleCategory, "LEGAL_REPRESENTATIVE");
});

test("AI99 #3a US-D: the commercial dimension stays separately evidenced", () => {
  // A registry role never crosses into the commercial contract, and a
  // commercial title never crosses into legal authority. Both directions are
  // constant refusals, not policy checks.
  assert.equal(canPromoteLegalRoleToCommercialRole(), false);
  assert.equal(canPromoteCommercialTitleToLegalAuthority(), false);
  const role = readSourcePersonRole({
    capability: EE_ARIREGISTER_OPEN_DATA,
    person: personWithRole("JUHL"),
  }).role;
  assert.equal(roleMayEstablishCommercialDecisionMaking(role), false);
  assert.equal(roleMayEstablishExecutiveAuthority(role), false);
  // Commercial evidence takes no registry role: its input is a document served
  // by the organization's own host, and there is no parameter for a role — nor
  // for a person's name or title, which are read out of that document.
  const commercial = buildCommercialRoleEvidence({
    roleDimension: "COMMERCIAL_DECISION_MAKER",
    organizationHost: FIXTURE_ORGANIZATION_HOST,
    document: fixtureOrganizationDocument(),
    personComparisonKey: fixtureDocumentPersonKey("Fixture Ostujuht"),
    observedAt: FIXTURE_OBSERVED_AT,
  });
  assert.equal(commercial.ok, true);
  assert.equal(commercial.evidence.jobTitle, "Head of Procurement");
  assert.equal("registeredRoleCode" in commercial.evidence, false);
  assert.equal("roleCategory" in commercial.evidence, false);
  // There is no parameter a registry role could be supplied through: passing
  // one changes nothing about the evidence produced.
  const withRoleAttempt = buildCommercialRoleEvidence({
    roleDimension: "COMMERCIAL_DECISION_MAKER",
    organizationHost: FIXTURE_ORGANIZATION_HOST,
    document: fixtureOrganizationDocument(),
    personComparisonKey: fixtureDocumentPersonKey("Fixture Ostujuht"),
    observedAt: FIXTURE_OBSERVED_AT,
    registeredRoleCode: role.sourceRoleCode,
    roleCategory: role.category,
  });
  assert.equal(withRoleAttempt.evidence.evidenceDigest, commercial.evidence.evidenceDigest);
  assert.equal("registeredRoleCode" in withRoleAttempt.evidence, false);
});

// ---------------------------------------------------------------------------
// Revision 3 P1-03 — the role reader verifies the whole record first
// ---------------------------------------------------------------------------

test("AI99 #3a R3-P1-03: a tampered person record cannot be read through the role reader", () => {
  // These calls go DIRECTLY to the reader, bypassing the person-record builder
  // and the organization record, which is the path that previously trusted
  // three members of whatever object it was handed.
  const capability = EE_ARIREGISTER_OPEN_DATA;
  const person = fixtureRepresentative();
  assert.equal(readSourcePersonRole({ capability, person }).ok, true);

  // The role value itself, replaced after construction. The role digest folds
  // in the record's own `evidenceDigest` STRING, so without verifying the
  // record the mutation was invisible and produced a valid-looking role.
  const mutatedRole = {
    ...person,
    registeredRoleCode: { ...person.registeredRoleCode, value: "CEO" },
  };
  assert.equal(
    readSourcePersonRole({ capability, person: mutatedRole }).reason,
    "PERSON_RECORD_UNVERIFIED",
  );
  // And it reaches no further: no legal-representation evidence comes out of it.
  const asEvidence = buildLegalRepresentativeEvidence({
    organizationRegistryKey: ORGANIZATION_KEY,
    capability,
    representative: mutatedRole,
    sourceLocator: SOURCE,
    observedAt: FIXTURE_OBSERVED_AT,
  });
  assert.equal(asEvidence.ok, false);
  assert.equal(asEvidence.reason, "PERSON_RECORD_UNVERIFIED");

  // Every other shape of tampering, each refused by the one verifier rather
  // than by a second implementation of the question.
  for (const [label, tampered] of [
    ["an invalid field digest", {
      ...person,
      fullName: {
        ...person.fullName,
        provenance: { ...person.fullName.provenance, evidenceDigest: "0".repeat(64) },
      },
    }],
    ["an edited record digest", { ...person, evidenceDigest: "0".repeat(64) }],
    ["an edited observation time", {
      ...person,
      appointedOn: {
        ...person.appointedOn,
        provenance: { ...person.appointedOn.provenance, observedAt: LATER },
      },
    }],
    ["an inconsistent provenance summary", { ...person, sourceRegisterCode: "EE_ARIREGISTER_V2" }],
    ["a forged organization key", { ...person, organizationRegistryKey: "0".repeat(64) }],
    ["a missing version", { ...person, personVersion: undefined }],
    ["no record at all", {}],
  ]) {
    assert.equal(
      readSourcePersonRole({ capability, person: tampered }).reason,
      "PERSON_RECORD_UNVERIFIED",
      `${label} must not be interpreted`,
    );
  }
});

test("AI99 #3a R3-P1-03: a record from another access channel is not read in this one", () => {
  // The capability describes one channel's vocabulary, completeness and access
  // terms. The record agrees with it on register and jurisdiction and differs
  // only on the channel it was observed through.
  const person = fixtureRepresentative({ channel: "REGISTRY_REST" });
  assert.equal(person.sourceRegisterCode, "EE_ARIREGISTER");
  assert.equal(person.sourceJurisdiction, "EE");
  assert.equal(person.sourceChannel, "REGISTRY_REST");

  assert.equal(
    readSourcePersonRole({ capability: EE_ARIREGISTER_OPEN_DATA, person }).reason,
    "PERSON_FROM_ANOTHER_ACCESS_CHANNEL",
  );
  assert.equal(
    buildLegalRepresentativeEvidence({
      organizationRegistryKey: ORGANIZATION_KEY,
      capability: EE_ARIREGISTER_OPEN_DATA,
      representative: person,
      sourceLocator: SOURCE,
      observedAt: FIXTURE_OBSERVED_AT,
    }).reason,
    "PERSON_FROM_ANOTHER_ACCESS_CHANNEL",
  );
  // The bulk record is read in the bulk capability, so each observation stays
  // readable in its own channel rather than being merged into one claim.
  assert.equal(
    readSourcePersonRole({
      capability: EE_ARIREGISTER_OPEN_DATA,
      person: fixtureRepresentative({ channel: "OPEN_DATA_BULK" }),
    }).ok,
    true,
  );
});

test("AI99 #3a R3-P1-03: legal evidence is refused for another organization", () => {
  // The registry key and the representative arrive as separate parameters, so
  // nothing but this check connects them.
  const otherOrganizationPerson = fixtureRepresentative({ organization: EE_OTHER_IDENTITY });
  assert.ok(verifyRegistryPersonRecord(otherOrganizationPerson));
  const result = buildLegalRepresentativeEvidence({
    organizationRegistryKey: ORGANIZATION_KEY,
    capability: EE_ARIREGISTER_OPEN_DATA,
    representative: otherOrganizationPerson,
    sourceLocator: SOURCE,
    observedAt: FIXTURE_OBSERVED_AT,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "PERSON_FROM_ANOTHER_ORGANIZATION");
  // Filed under its own organization, the same record is accepted, so the
  // refusal is about the pairing rather than about the record.
  const own = buildLegalRepresentativeEvidence({
    organizationRegistryKey: organizationRegistryKey(EE_OTHER_IDENTITY),
    capability: EE_ARIREGISTER_OPEN_DATA,
    representative: otherOrganizationPerson,
    sourceLocator: SOURCE,
    observedAt: FIXTURE_OBSERVED_AT,
  });
  assert.equal(own.ok, true);
  assert.equal(own.evidence.organizationRegistryKey, organizationRegistryKey(EE_OTHER_IDENTITY));
});
