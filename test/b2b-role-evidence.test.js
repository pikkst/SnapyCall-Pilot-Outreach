// AI99 Phase 3a slice 7 — legal and commercial role evidence stay independent.
// All people, organizations, hosts and titles below are synthetic.
import test from "node:test";
import assert from "node:assert/strict";

import {
  AUTOMATABLE_REGISTRY_CHANNELS,
  COMMERCIAL_ROLE_DIMENSIONS,
  AFFILIATION_MATCHED_FORMS,
  EVIDENCE_STAGES,
  STRONGEST_MACHINE_STAGE,
  buildLegalRepresentativeEvidence,
  buildCommercialRoleEvidence,
  personRoleEvidence,
  canPromoteLegalRoleToCommercialRole,
  canPromoteCommercialTitleToLegalAuthority,
  requiresSeparateHumanApproval,
  classifyDecisionMakerEvidence,
} from "../server/b2b/b2b-role-evidence.ts";
import {
  EE_ARIREGISTER_OPEN_DATA,
  EU_BRIS_PORTAL,
  UK_COMPANIES_HOUSE_REST,
} from "../server/b2b/registry-capability-catalogue.ts";
import { absentField, verifiedValue } from "../server/b2b/registry-field.ts";
import { buildRegistryPersonRecord } from "../server/b2b/registry-record.ts";
import { isSha256Hex } from "../server/b2b/registry-canonical.ts";
import {
  EE_IDENTITY,
  FIXTURE_OBSERVED_AT,
  fixtureProvenance,
  fixtureRepresentative,
} from "./helpers/b2b-registry-fixtures.js";
import { organizationRegistryKey } from "../server/b2b/registry-identity.ts";

const ORGANIZATION_KEY = organizationRegistryKey(EE_IDENTITY);
const SOURCE = "urn:b2b-fixture:ee-open-data:row-1";
const HOST = "fixture-organization.example.invalid";

function legalEvidence(overrides = {}) {
  return buildLegalRepresentativeEvidence({
    organizationRegistryKey: ORGANIZATION_KEY,
    capability: EE_ARIREGISTER_OPEN_DATA,
    representative: fixtureRepresentative(),
    sourceLocator: SOURCE,
    observedAt: FIXTURE_OBSERVED_AT,
    ...overrides,
  });
}

function commercialEvidence(overrides = {}) {
  return buildCommercialRoleEvidence({
    roleDimension: "COMMERCIAL_DECISION_MAKER",
    organizationHost: HOST,
    personName: "Fixture Ostujuht",
    jobTitle: "Head of Procurement",
    affiliationSourceUrl: `https://${HOST}/about/team`,
    matchedForm: "LABELED_NAME_AND_TITLE",
    observedAt: FIXTURE_OBSERVED_AT,
    ...overrides,
  });
}

test("AI99 #3a slice7: legal evidence requires an automatable registry channel", () => {
  assert.deepEqual([...AUTOMATABLE_REGISTRY_CHANNELS], [
    "OPEN_DATA_BULK", "REGISTRY_REST", "REGISTRY_SOAP",
  ]);
  const ok = legalEvidence();
  assert.equal(ok.ok, true);
  assert.equal(ok.evidence.channel, "OPEN_DATA_BULK");

  // A manual portal cannot be lawfully automated, so it can never be evidence.
  const portal = legalEvidence({ capability: EU_BRIS_PORTAL });
  assert.equal(portal.ok, false);
  assert.equal(portal.reason, "CHANNEL_NOT_AUTOMATABLE");
  assert.equal(legalEvidence({ capability: null }).reason, "CHANNEL_NOT_AUTOMATABLE");
});

test("AI99 #3a slice7: legal evidence keeps the registered role verbatim", () => {
  const { evidence } = legalEvidence();
  assert.equal(evidence.roleDimension, "LEGAL_REPRESENTATIVE");
  assert.equal(evidence.registeredRoleCode, "JUHL");
  assert.equal(evidence.registeredRoleText, "Board member");
  assert.match(evidence.representationRightsText, /may represent the organization alone/);
  assert.equal(evidence.representationRightsStatus, "VERIFIED_VALUE");
  assert.equal(evidence.personName, "Fixture Esindaja");
  assert.equal(evidence.personComparisonKey, "fixture esindaja");
  assert.equal(evidence.sourceLocator, SOURCE);
  assert.ok(isSha256Hex(evidence.evidenceDigest));
  assert.ok(isSha256Hex(evidence.representativeEvidenceDigest));
  assert.ok(Object.isFrozen(evidence));
});

test("AI99 #3a slice7: a register without rights wording is recorded, not filled in", () => {
  const fields = { ...fixtureRepresentative() };
  delete fields.personVersion;
  delete fields.evidenceDigest;
  const noRights = buildRegistryPersonRecord({
    ...fields,
    representationRights: absentField("representationRights", "NOT_SUPPORTED",
      fixtureProvenance("representationRights")),
  });
  const { evidence } = legalEvidence({ representative: noRights });
  // A channel that publishes no rights wording is recorded as that status
  // rather than as an absence of restrictions.
  assert.equal(evidence.representationRightsStatus, "NOT_SUPPORTED");
  assert.equal(evidence.representationRightsText, null);
});

test("AI99 #3a slice7: a role code is read in its own register's vocabulary only", () => {
  // The fixture role code "JUHL" is Estonian. Presented against the UK
  // register it classifies as UNKNOWN_ROLE, because role semantics belong to
  // the register that published them and are never inherited by spelling.
  assert.equal(
    legalEvidence({ capability: UK_COMPANIES_HOUSE_REST }).reason,
    "ROLE_NEVER_IMPLIES_AUTHORITY",
  );
  // The same code against its own register is accepted, and the derived
  // category is carried alongside the verbatim code, never instead of it.
  const { evidence } = legalEvidence();
  assert.equal(evidence.registeredRoleCode, "JUHL");
  assert.equal(evidence.roleCategory, "LEGAL_REPRESENTATIVE");
  assert.ok(isSha256Hex(evidence.roleDigest));
});

test("AI99 #3a slice7: legal evidence needs an identified person and an exact role", () => {
  const fields = { ...fixtureRepresentative() };
  delete fields.personVersion;
  delete fields.evidenceDigest;

  const nameless = buildRegistryPersonRecord({
    ...fields,
    fullName: absentField("fullName", "UNAVAILABLE", fixtureProvenance("fullName")),
  });
  assert.equal(legalEvidence({ representative: nameless }).reason, "NO_IDENTIFIED_PERSON");

  const roleless = buildRegistryPersonRecord({
    ...fields,
    registeredRoleCode: absentField("registeredRoleCode", "UNAVAILABLE",
      fixtureProvenance("registeredRoleCode")),
  });
  assert.equal(legalEvidence({ representative: roleless }).reason, "NO_REGISTERED_ROLE");
  assert.equal(legalEvidence({ representative: null }).reason, "NO_IDENTIFIED_PERSON");
});

test("AI99 #3a slice7: a terminated representation is recorded, not silently current", () => {
  const terminated = legalEvidence({
    representative: fixtureRepresentative({ terminated: "2024-05-06" }),
  });
  assert.equal(terminated.ok, true);
  assert.equal(terminated.evidence.terminatedOn, "2024-05-06");
  assert.equal(terminated.evidence.representationCurrent, false);
  assert.equal(legalEvidence().evidence.representationCurrent, true);
});

test("AI99 #3a slice7: legal evidence validates its key, locator and time", () => {
  assert.equal(legalEvidence({ organizationRegistryKey: "nope" }).reason, "ORGANIZATION_KEY_UNUSABLE");
  assert.equal(legalEvidence({ sourceLocator: "http://x.invalid" }).reason, "SOURCE_LOCATOR_UNUSABLE");
  assert.equal(legalEvidence({ sourceLocator: "" }).reason, "SOURCE_LOCATOR_UNUSABLE");
  assert.equal(legalEvidence({ observedAt: "2026-06-01" }).reason, "OBSERVATION_TIME_UNUSABLE");
});

test("AI99 #3a slice7: commercial evidence requires the organization's own host", () => {
  const ok = commercialEvidence();
  assert.equal(ok.ok, true);
  assert.equal(ok.evidence.organizationHost, HOST);
  assert.equal(ok.evidence.jobTitle, "Head of Procurement");

  // A directory, aggregator or marketplace page fails the host check, so bulk
  // extraction of directory members has no path through this contract.
  for (const url of [
    "https://experts-directory.example.invalid/members/fixture-ostujuht",
    "https://marketplace.example.invalid/company/fixture",
    "https://social.example.invalid/in/fixture-ostujuht",
    `https://fixture-organization.example.invalid.evil.invalid/team`,
  ]) {
    const result = commercialEvidence({ affiliationSourceUrl: url });
    assert.equal(result.ok, false, `${url} must be refused`);
    assert.equal(result.reason, "SOURCE_NOT_ORGANIZATION_HOST");
  }
  // The www/apex pair of one site is the same site.
  assert.equal(
    commercialEvidence({ affiliationSourceUrl: `https://www.${HOST}/about/team` }).ok,
    true,
  );
  // Plain http is not an admissible source.
  assert.equal(
    commercialEvidence({ affiliationSourceUrl: `http://${HOST}/about/team` }).reason,
    "SOURCE_URL_UNUSABLE",
  );
  assert.equal(commercialEvidence({ affiliationSourceUrl: "not a url" }).reason, "SOURCE_URL_UNUSABLE");
});

test("AI99 #3a slice7: commercial evidence needs a verbatim name, title and form", () => {
  assert.deepEqual([...AFFILIATION_MATCHED_FORMS], [
    "LABELED_NAME_AND_TITLE", "JSONLD_PERSON", "ATTRIBUTABLE_MULTI_PERSON_BLOCK",
  ]);
  assert.deepEqual([...COMMERCIAL_ROLE_DIMENSIONS], [
    "COMMERCIAL_DECISION_MAKER", "OPERATIONAL_DECISION_MAKER",
  ]);
  assert.equal(commercialEvidence({ personName: "" }).reason, "NO_IDENTIFIED_PERSON");
  assert.equal(commercialEvidence({ jobTitle: "" }).reason, "NO_VERBATIM_TITLE");
  assert.equal(commercialEvidence({ jobTitle: "<b>Head</b>" }).reason, "NO_VERBATIM_TITLE");
  assert.equal(commercialEvidence({ matchedForm: "GUESSED" }).reason, "MATCHED_FORM_UNUSABLE");
  assert.equal(commercialEvidence({ roleDimension: "LEGAL_REPRESENTATIVE" }).reason, "MATCHED_FORM_UNUSABLE");
  assert.equal(commercialEvidence({ observedAt: "2026-06-01" }).reason, "OBSERVATION_TIME_UNUSABLE");
});

test("AI99 #3a slice7: the two dimensions are separate columns with separate digests", () => {
  const legal = legalEvidence().evidence;
  const commercial = commercialEvidence().evidence;
  const roles = personRoleEvidence({
    legalRepresentativeEvidence: legal,
    commercialRoleEvidence: commercial,
  });
  assert.equal(roles.legalRepresentativeEvidence, legal);
  assert.equal(roles.commercialRoleEvidence, commercial);
  assert.notEqual(legal.evidenceDigest, commercial.evidenceDigest);
  // There is no collapsed role field to conflate them.
  assert.deepEqual(Object.keys(roles).sort(), [
    "commercialRoleEvidence", "legalRepresentativeEvidence",
  ]);
  assert.equal("role" in roles, false);
  assert.equal("isDecisionMaker" in roles, false);

  // Neither column accepts the other's evidence.
  assert.throws(
    () => personRoleEvidence({
      legalRepresentativeEvidence: commercial, commercialRoleEvidence: null,
    }),
    /only legal-representative evidence/,
  );
  assert.throws(
    () => personRoleEvidence({
      legalRepresentativeEvidence: null, commercialRoleEvidence: legal,
    }),
    /only commercial-role evidence/,
  );
  // Either column may be empty, independently.
  assert.equal(
    personRoleEvidence({ legalRepresentativeEvidence: legal, commercialRoleEvidence: null })
      .commercialRoleEvidence,
    null,
  );
  assert.equal(personRoleEvidence({}).legalRepresentativeEvidence, null);
});

test("AI99 #3a slice7: neither role can be promoted into the other", () => {
  assert.equal(canPromoteLegalRoleToCommercialRole(), false);
  assert.equal(canPromoteCommercialTitleToLegalAuthority(), false);
  // A registry role text is not admissible as a commercial title, because the
  // commercial contract requires a document on the organization's own host.
  const fromRegistry = commercialEvidence({
    jobTitle: legalEvidence().evidence.registeredRoleText,
    affiliationSourceUrl: SOURCE.replace("urn:", "https://"),
  });
  assert.equal(fromRegistry.ok, false);
});

test("AI99 #3a slice7: the four stages stay distinct and acceptance is not machine-reachable", () => {
  assert.deepEqual([...EVIDENCE_STAGES], [
    "SOURCE_HINT", "QUALIFIED_EVIDENCE", "CONTACT_ACCEPTED", "SEND_ELIGIBLE",
  ]);
  assert.equal(STRONGEST_MACHINE_STAGE, "QUALIFIED_EVIDENCE");
  assert.equal(requiresSeparateHumanApproval("QUALIFIED_EVIDENCE"), false);
  assert.equal(requiresSeparateHumanApproval("CONTACT_ACCEPTED"), true);
  assert.equal(requiresSeparateHumanApproval("SEND_ELIGIBLE"), true);
});

test("AI99 #3a slice7: the machine verdict never exceeds qualified evidence", () => {
  const legal = legalEvidence().evidence;
  const commercial = commercialEvidence().evidence;
  const outcomes = new Set();

  const qualified = classifyDecisionMakerEvidence({
    roles: personRoleEvidence({
      legalRepresentativeEvidence: legal, commercialRoleEvidence: commercial,
    }),
    namedMailboxQualified: true,
    mailboxDomainMatchesOrganizationHost: true,
  });
  assert.equal(qualified.outcome, "QUALIFIED_EVIDENCE");
  outcomes.add(qualified.outcome);

  // No role evidence at all.
  outcomes.add(classifyDecisionMakerEvidence({
    roles: personRoleEvidence({}),
    namedMailboxQualified: true,
    mailboxDomainMatchesOrganizationHost: true,
  }).outcome);

  // A registered representative is not automatically a commercial contact.
  const legalOnly = classifyDecisionMakerEvidence({
    roles: personRoleEvidence({ legalRepresentativeEvidence: legal, commercialRoleEvidence: null }),
    namedMailboxQualified: true,
    mailboxDomainMatchesOrganizationHost: true,
  });
  assert.equal(legalOnly.outcome, "REVIEW_REQUIRED");
  assert.equal(legalOnly.reasonCode, "LEGAL_ROLE_WITHOUT_COMMERCIAL_AFFILIATION");

  // A mailbox on another domain is a review, neither acceptance nor rejection.
  assert.equal(
    classifyDecisionMakerEvidence({
      roles: personRoleEvidence({
        legalRepresentativeEvidence: null, commercialRoleEvidence: commercial,
      }),
      namedMailboxQualified: true,
      mailboxDomainMatchesOrganizationHost: false,
    }).reasonCode,
    "MAILBOX_DOMAIN_DIFFERS_FROM_ORGANIZATION_HOST",
  );
  assert.equal(
    classifyDecisionMakerEvidence({
      roles: personRoleEvidence({
        legalRepresentativeEvidence: null, commercialRoleEvidence: commercial,
      }),
      namedMailboxQualified: true,
      mailboxDomainMatchesOrganizationHost: null,
    }).reasonCode,
    "MAILBOX_DOMAIN_RELATIONSHIP_UNKNOWN",
  );
  // No qualified named mailbox: rejected, whatever the roles say.
  assert.equal(
    classifyDecisionMakerEvidence({
      roles: personRoleEvidence({
        legalRepresentativeEvidence: legal, commercialRoleEvidence: commercial,
      }),
      namedMailboxQualified: false,
      mailboxDomainMatchesOrganizationHost: true,
    }).reasonCode,
    "NO_QUALIFIED_NAMED_MAILBOX",
  );

  // Across every input, the machine never returns acceptance or sendability.
  for (const outcome of outcomes) {
    assert.equal(["CONTACT_ACCEPTED", "SEND_ELIGIBLE"].includes(outcome), false);
  }
});

test("AI99 #3a slice7: a registry person email never becomes named-mailbox evidence", () => {
  // The Estonian REST person-level email field exists but is uninterpretable.
  // A representative carrying one still produces legal evidence with no email,
  // because this contract has no email member at all.
  const withEmail = legalEvidence({
    representative: fixtureRepresentative({ personEmail: "fixture.person@example.invalid" }),
  });
  assert.equal(withEmail.ok, true);
  assert.equal(
    Object.keys(withEmail.evidence).some(key => /email|mailbox/i.test(key)),
    false,
  );
});
