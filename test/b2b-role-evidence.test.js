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
  FIXTURE_ORGANIZATION_HOST,
  FIXTURE_TEAM_PAGE_URL,
  fixtureDocumentPersonKey,
  fixtureOrganizationDocument,
  fixtureProvenance,
  fixtureRepresentative,
} from "./helpers/b2b-registry-fixtures.js";
import { organizationRegistryKey } from "../server/b2b/registry-identity.ts";
import { extractOrganizationDocument } from "../server/b2b/b2b-organization-jsonld.ts";

const ORGANIZATION_KEY = organizationRegistryKey(EE_IDENTITY);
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
  // The role code "JUHL" is Estonian. OBSERVED FROM the UK register and read
  // with the UK capability it classifies as UNKNOWN_ROLE, because role
  // semantics belong to the register that published them and are never
  // inherited by spelling.
  const asUkRecord = fixtureRepresentative({
    jurisdiction: "GB", registerCode: "UK_COMPANIES_HOUSE", channel: "REGISTRY_REST",
  });
  assert.equal(
    legalEvidence({ capability: UK_COMPANIES_HOUSE_REST, representative: asUkRecord }).reason,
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

test("AI99 #3a P1-02: no malformed or incomplete role input can qualify", () => {
  const legal = legalEvidence().evidence;
  const commercial = commercialEvidence().evidence;
  // The mailbox inputs are held at their most permissive: a qualified named
  // mailbox on a matching domain. Those two say nothing about a role, so if any
  // of these inputs qualifies, it qualifies on no role evidence at all.
  const classify = roles => classifyDecisionMakerEvidence({
    roles,
    namedMailboxQualified: true,
    mailboxDomainMatchesOrganizationHost: true,
  });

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
      namedMailboxQualified: true,
      mailboxDomainMatchesOrganizationHost: true,
    }).reasonCode,
    "NO_ROLE_EVIDENCE",
  );
  // The mailbox gate's own verdict must be a real boolean, and the domain
  // relationship a boolean or null: a truthy string is not a verdict.
  for (const verdict of [undefined, null, "QUALIFIED", 1]) {
    assert.equal(
      classifyDecisionMakerEvidence({
        roles: personRoleEvidence({
          legalRepresentativeEvidence: legal, commercialRoleEvidence: commercial,
        }),
        namedMailboxQualified: verdict,
        mailboxDomainMatchesOrganizationHost: true,
      }).reasonCode,
      "MAILBOX_GATE_VERDICT_MALFORMED",
    );
  }
  assert.equal(
    classifyDecisionMakerEvidence({
      roles: personRoleEvidence({
        legalRepresentativeEvidence: legal, commercialRoleEvidence: commercial,
      }),
      namedMailboxQualified: true,
      mailboxDomainMatchesOrganizationHost: "yes",
    }).reasonCode,
    "MAILBOX_DOMAIN_RELATIONSHIP_MALFORMED",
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
