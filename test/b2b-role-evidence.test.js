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
  GB_IDENTITY,
  FIXTURE_GROUP_HOST,
  FIXTURE_GROUP_TEAM_URL,
  FIXTURE_OBSERVED_AT,
  FIXTURE_ORGANIZATION_HOST,
  FIXTURE_OTHER_CONTACTS_URL,
  FIXTURE_OTHER_ORGANIZATION_HOST,
  FIXTURE_TEAM_PAGE_URL,
  fixtureDocumentPersonKey,
  fixtureMailboxEvidence,
  fixtureOrganizationDocument,
  fixtureProvenance,
  fixtureRepresentative,
  readFixtureHtml,
} from "./helpers/b2b-registry-fixtures.js";
import { organizationRegistryKey } from "../server/b2b/registry-identity.ts";
import {
  buildNamedMailboxEvidence,
  extractOrganizationDocument,
  isGateProducedMailboxEvidence,
  namedMailboxEvidenceDigest,
  verifyNamedMailboxEvidence,
} from "../server/b2b/b2b-organization-jsonld.ts";

const ORGANIZATION_KEY = organizationRegistryKey(EE_IDENTITY);
const GB_ORGANIZATION_KEY = organizationRegistryKey(GB_IDENTITY);

/** The fourteen observed fields of a built record, without its derived members. */
function personFields(person) {
  const fields = { ...person };
  for (const derived of [
    "personVersion", "evidenceDigest", "organizationRegistryKey",
    "sourceJurisdiction", "sourceRegisterCode", "sourceChannel",
  ]) delete fields[derived];
  return fields;
}

const buildPerson = (fields, organization = EE_IDENTITY) =>
  buildRegistryPersonRecord({ organization, fields });
const SOURCE = "urn:b2b-fixture:ee-open-data:row-1";
const HOST = FIXTURE_ORGANIZATION_HOST;
const PROCUREMENT = fixtureDocumentPersonKey("Fixture Ostujuht");

/**
 * A minimal synthetic team page, so a test can vary one detail — a missing job
 * title, an unnamed person, a different host — without a fixture file per case.
 * Nothing here was downloaded; every value is written by hand.
 */
function syntheticTeamPage(people) {
  return `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "Fixture Organization OÜ",
    employee: people,
  })}</script></head><body></body></html>`;
}

const readFixture = readFixtureHtml;
const fixtureTeamPageHtml = () => readFixtureHtml("organization-positive.html");

/**
 * A second organization's own page, on its own host, naming a person with the
 * same name as the first organization's. Written by hand, like every fixture.
 */
const otherOrganizationHtml = () => syntheticTeamPage([{
  "@type": "Person",
  name: "Fixture Ostujuht",
  jobTitle: "Head of Procurement",
  email: `fixture.ostujuht@${FIXTURE_OTHER_ORGANIZATION_HOST}`,
}]);

/**
 * Both columns for one person on the cross-host fixture page: the organization
 * serves the page, and the person's mailbox is at an unrelated mail provider.
 */
function groupPageEvidence() {
  const document = fixtureOrganizationDocument({
    html: readFixtureHtml("organization-cross-host.html"),
    documentUrl: FIXTURE_GROUP_TEAM_URL,
  });
  const personComparisonKey = fixtureDocumentPersonKey("Fixture Osakonnajuht");
  const commercial = buildCommercialRoleEvidence({
    roleDimension: "OPERATIONAL_DECISION_MAKER",
    organizationHost: FIXTURE_GROUP_HOST,
    document,
    personComparisonKey,
    observedAt: FIXTURE_OBSERVED_AT,
  });
  if (!commercial.ok) throw new Error(`fixture role evidence must build: ${commercial.reason}`);
  return {
    commercial: commercial.evidence,
    mailbox: fixtureMailboxEvidence({
      document,
      personName: "Fixture Osakonnajuht",
      organizationHost: FIXTURE_GROUP_HOST,
    }),
  };
}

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

/**
 * The commercial contract no longer accepts a name, a title, a URL or a matched
 * form from its caller: all four are read out of a parser-produced document. A
 * test varies the DOCUMENT, which is the point of the correction.
 */
function commercialEvidence(overrides = {}) {
  const { documentUrl, html, ...rest } = overrides;
  const document = "document" in overrides
    ? overrides.document
    : fixtureOrganizationDocument({
        ...(html === undefined ? {} : { html }),
        ...(documentUrl === undefined ? {} : { documentUrl }),
      });
  delete rest.document;
  return buildCommercialRoleEvidence({
    roleDimension: "COMMERCIAL_DECISION_MAKER",
    organizationHost: HOST,
    document,
    personComparisonKey: PROCUREMENT,
    observedAt: FIXTURE_OBSERVED_AT,
    ...rest,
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
  const fields = personFields(fixtureRepresentative());
  const noRights = buildPerson({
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
  // The role code "JUHL" is Estonian. OBSERVED FROM the UK register and read
  // with the UK capability it classifies as UNKNOWN_ROLE, because role
  // semantics belong to the register that published them and are never
  // inherited by spelling.
  const asUkRecord = fixtureRepresentative({
    organization: GB_IDENTITY, channel: "REGISTRY_REST",
  });
  assert.equal(
    legalEvidence({
      capability: UK_COMPANIES_HOUSE_REST,
      representative: asUkRecord,
      organizationRegistryKey: GB_ORGANIZATION_KEY,
    }).reason,
    "ROLE_NEVER_IMPLIES_AUTHORITY",
  );
  // An Estonian record read with the UK capability is a different failure and
  // must not be answered as a role judgement at all: the capability is the
  // vocabulary, so the record has to have come from the register it describes.
  assert.equal(
    legalEvidence({ capability: UK_COMPANIES_HOUSE_REST }).reason,
    "PERSON_FROM_ANOTHER_REGISTER",
  );
  assert.equal(
    legalEvidence({ capability: EE_ARIREGISTER_OPEN_DATA, representative: asUkRecord }).reason,
    "PERSON_FROM_ANOTHER_REGISTER",
  );
  // The same code against its own register is accepted, and the derived
  // category is carried alongside the verbatim code, never instead of it.
  const { evidence } = legalEvidence();
  assert.equal(evidence.registeredRoleCode, "JUHL");
  assert.equal(evidence.roleCategory, "LEGAL_REPRESENTATIVE");
  assert.ok(isSha256Hex(evidence.roleDigest));
});

test("AI99 #3a slice7: legal evidence needs an identified person and an exact role", () => {
  const fields = personFields(fixtureRepresentative());

  const nameless = buildPerson({
    ...fields,
    fullName: absentField("fullName", "UNAVAILABLE", fixtureProvenance("fullName")),
  });
  assert.equal(legalEvidence({ representative: nameless }).reason, "NO_IDENTIFIED_PERSON");

  const roleless = buildPerson({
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

  assert.equal(ok.evidence.affiliationSourceUrl, FIXTURE_TEAM_PAGE_URL);
  // The evidence is bound to the exact document it was read out of.
  const document = fixtureOrganizationDocument();
  assert.equal(ok.evidence.documentDigest, document.documentDigest);
  assert.equal(ok.evidence.documentContentDigest, document.contentDigest);
  // The form is the parser's, not the caller's.
  assert.equal(ok.evidence.matchedForm, "JSONLD_PERSON");

  // A directory, aggregator or marketplace page fails the host check, so bulk
  // extraction of directory members has no path through this contract. The same
  // body served from another host is still that other host's page.
  for (const url of [
    "https://experts-directory.example.invalid/members/fixture-ostujuht",
    "https://marketplace.example.invalid/company/fixture",
    "https://social.example.invalid/in/fixture-ostujuht",
    "https://fixture-organization.example.invalid.evil.invalid/team",
  ]) {
    const result = commercialEvidence({ documentUrl: url });
    assert.equal(result.ok, false, `${url} must be refused`);
    assert.equal(result.reason, "SOURCE_NOT_ORGANIZATION_HOST");
  }
  // The www/apex pair of one site is the same site.
  assert.equal(commercialEvidence({ documentUrl: `https://www.${HOST}/about/team` }).ok, true);
  // Plain http is not an admissible source: the parser refuses to produce a
  // document for one at all, so there is nothing to build evidence from.
  assert.equal(
    extractOrganizationDocument({
      html: syntheticTeamPage([]), documentUrl: `http://${HOST}/about/team`,
    }),
    null,
  );
  assert.equal(
    extractOrganizationDocument({ html: syntheticTeamPage([]), documentUrl: "not a url" }),
    null,
  );
});

test("AI99 #3a P2-03: commercial evidence is bound to a parser-produced document", () => {
  const document = fixtureOrganizationDocument();
  // A caller cannot assert a name or a title: there is no parameter for either.
  const accepted = commercialEvidence();
  assert.equal(accepted.evidence.personName, "Fixture Ostujuht");
  assert.equal(accepted.evidence.jobTitle, "Head of Procurement");
  for (const key of ["personName", "jobTitle", "affiliationSourceUrl", "matchedForm"]) {
    const result = buildCommercialRoleEvidence({
      roleDimension: "COMMERCIAL_DECISION_MAKER",
      organizationHost: HOST,
      document,
      personComparisonKey: PROCUREMENT,
      observedAt: FIXTURE_OBSERVED_AT,
      // An unsupported value supplied under the old parameter name is simply
      // not read: the evidence still carries what the document said.
      [key]: "Chief Executive Officer",
    });
    assert.equal(result.ok, true);
    assert.equal(result.evidence.personName, "Fixture Ostujuht");
    assert.equal(result.evidence.jobTitle, "Head of Procurement");
    assert.equal(result.evidence.affiliationSourceUrl, FIXTURE_TEAM_PAGE_URL);
    assert.equal(result.evidence.matchedForm, "JSONLD_PERSON");
  }

  // A hand-built object that merely looks like a document is refused, even with
  // a digest that recomputes correctly: a digest proves consistency, not origin.
  const forged = {
    ...document,
    organizations: [{
      ...document.organizations[0],
      people: [{
        name: "Fabricated Person",
        comparisonKey: fixtureDocumentPersonKey("Fabricated Person"),
        jobTitle: "Chief Executive Officer",
        mailbox: null,
        affiliationProperty: "employee",
      }],
    }],
  };
  assert.equal(
    buildCommercialRoleEvidence({
      roleDimension: "COMMERCIAL_DECISION_MAKER",
      organizationHost: HOST,
      document: forged,
      personComparisonKey: fixtureDocumentPersonKey("Fabricated Person"),
      observedAt: FIXTURE_OBSERVED_AT,
    }).reason,
    "DOCUMENT_NOT_PARSER_PRODUCED",
  );
  for (const notADocument of [null, undefined, {}, "https://x.invalid/team"]) {
    assert.equal(
      commercialEvidence({ document: notADocument }).reason,
      "DOCUMENT_NOT_PARSER_PRODUCED",
    );
  }

  // A person the document does not name produces no evidence.
  assert.equal(
    commercialEvidence({ personComparisonKey: fixtureDocumentPersonKey("Absent Person") }).reason,
    "PERSON_NOT_IN_DOCUMENT",
  );
  assert.equal(commercialEvidence({ personComparisonKey: null }).reason, "PERSON_NOT_IN_DOCUMENT");

  // Two organization nodes naming the same person: which affiliation applies is
  // the question, so the lookup refuses rather than picking one.
  const twice = `<!doctype html><html><head>` +
    `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org", "@type": "Organization", name: "Fixture One",
      employee: [{ "@type": "Person", name: "Fixture Ostujuht", jobTitle: "Head of Procurement" }],
    })}</script>` +
    `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org", "@type": "Organization", name: "Fixture Two",
      employee: [{ "@type": "Person", name: "Fixture Ostujuht", jobTitle: "Head of Sales" }],
    })}</script></head><body></body></html>`;
  assert.equal(
    commercialEvidence({ html: twice }).reason,
    "PERSON_AMBIGUOUS_IN_DOCUMENT",
  );

  // Changing the body changes the document digest, and so the evidence digest,
  // even when the extracted person and title are identical.
  const other = fixtureOrganizationDocument({
    html: syntheticTeamPage([
      { "@type": "Person", name: "Fixture Ostujuht", jobTitle: "Head of Procurement" },
    ]),
  });
  assert.notEqual(other.contentDigest, document.contentDigest);
  assert.notEqual(
    commercialEvidence({ document: other }).evidence.evidenceDigest,
    accepted.evidence.evidenceDigest,
  );
});

test("AI99 #3a slice7: commercial evidence needs a verbatim name, title and form", () => {
  assert.deepEqual([...AFFILIATION_MATCHED_FORMS], [
    "LABELED_NAME_AND_TITLE", "JSONLD_PERSON", "ATTRIBUTABLE_MULTI_PERSON_BLOCK",
  ]);
  assert.deepEqual([...COMMERCIAL_ROLE_DIMENSIONS], [
    "COMMERCIAL_DECISION_MAKER", "OPERATIONAL_DECISION_MAKER",
  ]);
  // A person the document names without a job title is not commercial evidence:
  // the title is the affiliation, and there is no way to supply a missing one.
  assert.equal(
    commercialEvidence({
      html: syntheticTeamPage([{ "@type": "Person", name: "Fixture Ostujuht" }]),
    }).reason,
    "NO_VERBATIM_TITLE",
  );
  // Markup in a title means the value was never plain text.
  assert.equal(
    commercialEvidence({
      html: syntheticTeamPage([
        { "@type": "Person", name: "Fixture Ostujuht", jobTitle: "<b>Head</b>" },
      ]),
    }).reason,
    "NO_VERBATIM_TITLE",
  );
  // A person the parser refused for want of a name is not in the document, so
  // there is nothing to look up.
  assert.equal(
    commercialEvidence({
      html: syntheticTeamPage([{ "@type": "Person", jobTitle: "Head of Procurement" }]),
    }).reason,
    "PERSON_NOT_IN_DOCUMENT",
  );
  assert.equal(commercialEvidence({ roleDimension: "LEGAL_REPRESENTATIVE" }).reason, "MATCHED_FORM_UNUSABLE");
  assert.equal(commercialEvidence({ roleDimension: "GUESSED" }).reason, "MATCHED_FORM_UNUSABLE");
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
  // commercial contract reads its title out of a document on the organization's
  // own host and has no parameter a registry role could enter through.
  const registryRoleText = legalEvidence().evidence.registeredRoleText;
  assert.equal(registryRoleText, "Board member");
  const fromRegistry = commercialEvidence({
    document: fixtureOrganizationDocument({
      html: syntheticTeamPage([
        { "@type": "Person", name: "Fixture Esindaja", jobTitle: registryRoleText },
      ]),
    }),
    personComparisonKey: PROCUREMENT,
  });
  // The register's person is not in the organization's own document, so the
  // registry role cannot be carried across.
  assert.equal(fromRegistry.ok, false);
  assert.equal(fromRegistry.reason, "PERSON_NOT_IN_DOCUMENT");
  // Even the registry source locator cannot stand in for the document URL:
  // there is no parameter for one.
  assert.equal(SOURCE.startsWith("urn:"), true);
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
  const mailbox = fixtureMailboxEvidence();
  const outcomes = new Set();

  const qualified = classifyDecisionMakerEvidence({
    roles: personRoleEvidence({
      legalRepresentativeEvidence: legal, commercialRoleEvidence: commercial,
    }),
    mailboxEvidence: mailbox,
  });
  assert.equal(qualified.outcome, "QUALIFIED_EVIDENCE");
  outcomes.add(qualified.outcome);

  // No role evidence at all.
  outcomes.add(classifyDecisionMakerEvidence({
    roles: personRoleEvidence({}),
    mailboxEvidence: mailbox,
  }).outcome);

  // A registered representative is not automatically a commercial contact.
  const legalOnly = classifyDecisionMakerEvidence({
    roles: personRoleEvidence({ legalRepresentativeEvidence: legal, commercialRoleEvidence: null }),
    mailboxEvidence: mailbox,
  });
  assert.equal(legalOnly.outcome, "REVIEW_REQUIRED");
  assert.equal(legalOnly.reasonCode, "LEGAL_ROLE_WITHOUT_COMMERCIAL_AFFILIATION");
  outcomes.add(legalOnly.outcome);

  // A mailbox on another domain is a review, neither acceptance nor rejection.
  // Both columns are about the same person on the same host; only the mailbox
  // domain differs, which is common and legitimate.
  const offDomain = groupPageEvidence();
  const domainReview = classifyDecisionMakerEvidence({
    roles: personRoleEvidence({
      legalRepresentativeEvidence: null, commercialRoleEvidence: offDomain.commercial,
    }),
    mailboxEvidence: offDomain.mailbox,
  });
  assert.equal(domainReview.outcome, "REVIEW_REQUIRED");
  assert.equal(domainReview.reasonCode, "MAILBOX_DOMAIN_DIFFERS_FROM_ORGANIZATION_HOST");
  assert.equal(offDomain.mailbox.mailboxDomainMatchesOrganizationHost, false);
  outcomes.add(domainReview.outcome);

  // No qualified named mailbox: rejected, whatever the roles say.
  assert.equal(
    classifyDecisionMakerEvidence({
      roles: personRoleEvidence({
        legalRepresentativeEvidence: legal, commercialRoleEvidence: commercial,
      }),
      mailboxEvidence: null,
    }).reasonCode,
    "NO_QUALIFIED_NAMED_MAILBOX",
  );

  // Across every input, the machine never returns acceptance or sendability.
  for (const outcome of outcomes) {
    assert.equal(["CONTACT_ACCEPTED", "SEND_ELIGIBLE"].includes(outcome), false);
  }
});

test("AI99 #3a P1-02: no malformed or incomplete role input can qualify", () => {
  const legal = legalEvidence().evidence;
  const commercial = commercialEvidence().evidence;
  const mailbox = fixtureMailboxEvidence();
  // The mailbox input is held at its most permissive: the gate's own QUALIFIED
  // evidence for the person the commercial evidence names. That says nothing
  // about a ROLE, so if any of these inputs qualifies, it qualifies on no role
  // evidence at all.
  const classify = roles => classifyDecisionMakerEvidence({ roles, mailboxEvidence: mailbox });

  // `roles` absent entirely, and explicitly null. Both previously reported BOTH
  // columns present, because `undefined !== null` is true.
  assert.deepEqual(classify(undefined), {
    outcome: "REJECTED", reasonCode: "ROLE_EVIDENCE_MISSING",
  });
  assert.deepEqual(classify(null), {
    outcome: "REJECTED", reasonCode: "ROLE_EVIDENCE_NULL",
  });
  // An empty object states neither column.
  assert.deepEqual(classify({}), {
    outcome: "REJECTED", reasonCode: "ROLE_EVIDENCE_INCOMPLETE",
  });
  // One column stated, the other missing, in both directions.
  assert.equal(
    classify({ legalRepresentativeEvidence: legal }).reasonCode,
    "ROLE_EVIDENCE_INCOMPLETE",
  );
  assert.equal(
    classify({ commercialRoleEvidence: commercial }).reasonCode,
    "ROLE_EVIDENCE_INCOMPLETE",
  );
  // Explicitly undefined is missing, not absent.
  assert.equal(
    classify({ legalRepresentativeEvidence: legal, commercialRoleEvidence: undefined }).reasonCode,
    "ROLE_EVIDENCE_INCOMPLETE",
  );
  // Explicit nulls are a real, stated absence: no role evidence.
  assert.deepEqual(
    classify({ legalRepresentativeEvidence: null, commercialRoleEvidence: null }),
    { outcome: "REJECTED", reasonCode: "NO_ROLE_EVIDENCE" },
  );

  // Values that are not evidence at all, in either column.
  for (const notEvidence of [
    "COMMERCIAL_DECISION_MAKER",
    true,
    42,
    {},
    { roleDimension: "COMMERCIAL_DECISION_MAKER" },
    { ...commercial, evidenceDigest: "nope" },
    { ...commercial, documentDigest: undefined },
    { ...legal, roleDimension: "COMMERCIAL_DECISION_MAKER" },
    // Revision 3: the digest is recomputed, so an edited member is detected
    // even though every member is still well shaped.
    { ...commercial, jobTitle: "Chief Executive" },
    { ...commercial, personComparisonKey: "someone else" },
  ]) {
    assert.equal(
      classify({ legalRepresentativeEvidence: null, commercialRoleEvidence: notEvidence }).reasonCode,
      "ROLE_EVIDENCE_MALFORMED",
      `${JSON.stringify(notEvidence)} must not count as commercial evidence`,
    );
  }
  for (const notEvidence of [
    { ...legal, evidenceVersion: "forged" },
    { ...legal, organizationRegistryKey: "nope" },
    { ...legal, personName: "" },
    { ...commercial, roleDimension: "LEGAL_REPRESENTATIVE" },
    // Revision 3: recomputed, so an edited member is detected even though
    // every member is still well shaped.
    { ...legal, registeredRoleCode: "CEO" },
    { ...legal, appointedOn: "2001-01-01" },
    { ...legal, sourceLocator: "urn:b2b-fixture:somewhere-else" },
  ]) {
    assert.equal(
      classify({ legalRepresentativeEvidence: notEvidence, commercialRoleEvidence: null }).reasonCode,
      "ROLE_EVIDENCE_MALFORMED",
    );
  }

  // A named mailbox without any role evidence stays rejected.
  assert.equal(
    classifyDecisionMakerEvidence({
      roles: personRoleEvidence({}),
      mailboxEvidence: mailbox,
    }).reasonCode,
    "NO_ROLE_EVIDENCE",
  );
  assert.equal(
    classifyDecisionMakerEvidence(null).reasonCode,
    "ROLE_EVIDENCE_INPUT_MALFORMED",
  );

  // Legal-only and commercial-only separation is preserved exactly.
  assert.equal(
    classify(personRoleEvidence({
      legalRepresentativeEvidence: legal, commercialRoleEvidence: null,
    })).reasonCode,
    "LEGAL_ROLE_WITHOUT_COMMERCIAL_AFFILIATION",
  );
  assert.deepEqual(
    classify(personRoleEvidence({
      legalRepresentativeEvidence: null, commercialRoleEvidence: commercial,
    })),
    { outcome: "QUALIFIED_EVIDENCE", reasonCode: "COMMERCIAL_AFFILIATION_AND_NAMED_MAILBOX" },
  );
});

// ---------------------------------------------------------------------------
// Revision 3 P1-01 — the mailbox evidence is bound to the same decision-maker
// ---------------------------------------------------------------------------

test("AI99 #3a R3-P1-01: same-person role and mailbox evidence qualifies", () => {
  const commercial = commercialEvidence().evidence;
  const mailbox = fixtureMailboxEvidence();
  // The two were produced independently, from the two contracts, and agree on
  // all three bound facts.
  assert.equal(mailbox.personComparisonKey, commercial.personComparisonKey);
  assert.equal(mailbox.organizationHost, commercial.organizationHost);
  assert.equal(mailbox.documentDigest, commercial.documentDigest);
  assert.equal(mailbox.documentContentDigest, commercial.documentContentDigest);
  assert.equal(mailbox.outcome, "QUALIFIED");
  // The mailbox is a named person's, on the organization's own host, and the
  // pairing came from the organization's own document.
  assert.equal(mailbox.mailboxClass, "CANDIDATE_NAMED");
  assert.equal(mailbox.mailboxAddress, "fixture.ostujuht@fixture-organization.example.invalid");

  assert.deepEqual(
    classifyDecisionMakerEvidence({
      roles: personRoleEvidence({
        legalRepresentativeEvidence: null, commercialRoleEvidence: commercial,
      }),
      mailboxEvidence: mailbox,
    }),
    { outcome: "QUALIFIED_EVIDENCE", reasonCode: "COMMERCIAL_AFFILIATION_AND_NAMED_MAILBOX" },
  );
});

test("AI99 #3a R3-P1-01: a different person's mailbox cannot qualify a role", () => {
  // Both people are named on the SAME page, by the same organization, each with
  // their own mailbox. That is exactly the case the boolean boundary could not
  // see: one person's qualified mailbox combined with another's role.
  const commercial = commercialEvidence().evidence;
  const otherPerson = fixtureMailboxEvidence({ personName: "Fixture Turundusjuht" });
  assert.notEqual(otherPerson.personComparisonKey, commercial.personComparisonKey);
  assert.equal(otherPerson.outcome, "QUALIFIED");
  assert.equal(otherPerson.organizationHost, commercial.organizationHost);

  assert.deepEqual(
    classifyDecisionMakerEvidence({
      roles: personRoleEvidence({
        legalRepresentativeEvidence: null, commercialRoleEvidence: commercial,
      }),
      mailboxEvidence: otherPerson,
    }),
    { outcome: "REJECTED", reasonCode: "MAILBOX_PERSON_DIFFERS_FROM_ROLE_PERSON" },
  );
  // And in the other direction: the other person's own role with the first
  // person's mailbox.
  const otherRole = commercialEvidence({
    personComparisonKey: fixtureDocumentPersonKey("Fixture Turundusjuht"),
  }).evidence;
  assert.deepEqual(
    classifyDecisionMakerEvidence({
      roles: personRoleEvidence({
        legalRepresentativeEvidence: null, commercialRoleEvidence: otherRole,
      }),
      mailboxEvidence: fixtureMailboxEvidence(),
    }),
    { outcome: "REJECTED", reasonCode: "MAILBOX_PERSON_DIFFERS_FROM_ROLE_PERSON" },
  );
  // Each person qualifies with their OWN mailbox, so the rejection is about the
  // pairing and not about either piece of evidence.
  assert.equal(
    classifyDecisionMakerEvidence({
      roles: personRoleEvidence({
        legalRepresentativeEvidence: null, commercialRoleEvidence: otherRole,
      }),
      mailboxEvidence: otherPerson,
    }).outcome,
    "QUALIFIED_EVIDENCE",
  );
});

test("AI99 #3a R3-P1-01: a different organization's mailbox cannot qualify a role", () => {
  // A second organization's own contacts page, on its own host, with its own
  // named person. Both pieces of evidence are sound; they are about two
  // different organizations.
  const otherOrganization = fixtureMailboxEvidence({
    document: fixtureOrganizationDocument({
      html: otherOrganizationHtml(),
      documentUrl: FIXTURE_OTHER_CONTACTS_URL,
    }),
    personName: "Fixture Ostujuht",
    organizationHost: FIXTURE_OTHER_ORGANIZATION_HOST,
  });
  const commercial = commercialEvidence().evidence;
  assert.equal(otherOrganization.personComparisonKey, commercial.personComparisonKey);
  assert.notEqual(otherOrganization.organizationHost, commercial.organizationHost);
  assert.equal(otherOrganization.outcome, "QUALIFIED");

  assert.deepEqual(
    classifyDecisionMakerEvidence({
      roles: personRoleEvidence({
        legalRepresentativeEvidence: null, commercialRoleEvidence: commercial,
      }),
      mailboxEvidence: otherOrganization,
    }),
    { outcome: "REJECTED", reasonCode: "MAILBOX_ORGANIZATION_DIFFERS_FROM_ROLE_ORGANIZATION" },
  );

  // One document URL cited by two claims with two different bodies is a
  // provenance conflict, not a second opinion. The mailbox evidence here is the
  // gate's own, over a page whose body differs from the one the role was read
  // from, at the same URL.
  const edited = fixtureMailboxEvidence({
    document: fixtureOrganizationDocument({
      html: `${fixtureTeamPageHtml()}<!-- edited -->`,
    }),
  });
  assert.equal(edited.documentUrl, commercial.affiliationSourceUrl);
  assert.notEqual(edited.documentContentDigest, commercial.documentContentDigest);
  assert.deepEqual(
    classifyDecisionMakerEvidence({
      roles: personRoleEvidence({
        legalRepresentativeEvidence: null, commercialRoleEvidence: commercial,
      }),
      mailboxEvidence: edited,
    }),
    { outcome: "REJECTED", reasonCode: "MAILBOX_DOCUMENT_PROVENANCE_CONFLICT" },
  );
});

test("AI99 #3a R3-P1-01: a detached positive mailbox flag establishes nothing", () => {
  const commercial = commercialEvidence().evidence;
  const roles = personRoleEvidence({
    legalRepresentativeEvidence: null, commercialRoleEvidence: commercial,
  });
  const real = fixtureMailboxEvidence();

  // The old boundary: a boolean, and a caller that simply says true. There is
  // no such parameter any more, so the mailbox slot is unstated and the input
  // is incomplete rather than permissive.
  assert.equal(
    classifyDecisionMakerEvidence({
      roles,
      namedMailboxQualified: true,
      mailboxDomainMatchesOrganizationHost: true,
    }).reasonCode,
    "MAILBOX_EVIDENCE_MISSING",
  );
  assert.equal(
    classifyDecisionMakerEvidence({ roles, mailboxEvidence: undefined }).reasonCode,
    "MAILBOX_EVIDENCE_MISSING",
  );

  // Hand-built objects that state a positive verdict, including a complete copy
  // of real evidence and a copy carrying a correctly recomputed digest. Neither
  // was produced by the gate, and the digest alone cannot say otherwise.
  const forgedDigest = namedMailboxEvidenceDigest({
    ...real, personComparisonKey: commercial.personComparisonKey,
  });
  for (const forged of [
    true,
    "QUALIFIED",
    1,
    {},
    { outcome: "QUALIFIED" },
    { ...real },
    { ...real, evidenceDigest: forgedDigest },
    { ...real, outcome: "QUALIFIED", reasonCode: "NAMED_MAILBOX_ON_ORGANIZATION_HOST" },
  ]) {
    assert.equal(
      classifyDecisionMakerEvidence({ roles, mailboxEvidence: forged }).reasonCode,
      "MAILBOX_GATE_VERDICT_MALFORMED",
      `${JSON.stringify(forged)} must not count as a mailbox verdict`,
    );
  }
  // A spread copy carries every member and still verifies as a digest; it is
  // the ORIGIN check that refuses it.
  assert.equal(verifyNamedMailboxEvidence({ ...real }), true);
  assert.equal(isGateProducedMailboxEvidence({ ...real }), false);
  assert.equal(isGateProducedMailboxEvidence(real), true);

  // The gate's own evidence, mutated after it was produced, no longer verifies.
  const mutated = Object.freeze({ ...real, mailboxAddress: "ceo@fixture-organization.example.invalid" });
  assert.equal(verifyNamedMailboxEvidence(mutated), false);

  // And the real thing qualifies, so the test is not passing by refusing
  // everything.
  assert.equal(
    classifyDecisionMakerEvidence({ roles, mailboxEvidence: real }).outcome,
    "QUALIFIED_EVIDENCE",
  );
});

test("AI99 #3a R3-P1-01: the gate refuses to produce evidence it did not reach", () => {
  const document = fixtureOrganizationDocument();
  const build = overrides => buildNamedMailboxEvidence({
    document,
    personComparisonKey: PROCUREMENT,
    organizationHost: HOST,
    observedAt: FIXTURE_OBSERVED_AT,
    ...overrides,
  });

  // A department, generic or role-alias mailbox produces no evidence at all,
  // with the gate's own reason code.
  const association = fixtureOrganizationDocument({
    html: readFixture("organization-department-mailboxes.html"),
    documentUrl: FIXTURE_OTHER_CONTACTS_URL,
  });
  for (const [name, reason] of [
    ["Fixture Juhataja", "ROLE_ALIAS_MAILBOX"],
    ["Fixture Mueguijuht", "DEPARTMENT_MAILBOX"],
  ]) {
    const result = buildNamedMailboxEvidence({
      document: association,
      personComparisonKey: fixtureDocumentPersonKey(name),
      organizationHost: FIXTURE_OTHER_ORGANIZATION_HOST,
      observedAt: FIXTURE_OBSERVED_AT,
    });
    assert.equal(result.ok, false, `${name} must produce no evidence`);
    assert.equal(result.reason, reason);
  }
  // A person the document does not name, a person with no mailbox, a document
  // the parser did not produce, a third-party host and an unusable instant.
  assert.equal(build({ personComparisonKey: "nobody here" }).reason, "PERSON_NOT_IN_DOCUMENT");
  assert.equal(
    build({ personComparisonKey: fixtureDocumentPersonKey("Fixture Asutaja") }).reason,
    "NO_MAILBOX_ON_PAGE",
  );
  assert.equal(build({ document: { ...document } }).reason, "DOCUMENT_NOT_PARSER_PRODUCED");
  assert.equal(build({ document: null }).reason, "DOCUMENT_NOT_PARSER_PRODUCED");
  assert.equal(
    build({ organizationHost: "directory.example.invalid" }).reason,
    "SOURCE_NOT_ORGANIZATION_HOST",
  );
  assert.equal(build({ observedAt: "2026-06-01" }).reason, "OBSERVATION_TIME_UNUSABLE");
  assert.equal(build({ organizationHost: "not a host" }).reason, "SOURCE_NOT_ORGANIZATION_HOST");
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
