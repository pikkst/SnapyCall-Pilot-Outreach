// Synthetic fixtures for the AI99 B2B registry contracts.
//
// FIXTURE PROVENANCE: every value in this file was written by hand for these
// tests. There are no real registry records, no real organizations, no real
// people, no real personal identifiers and no real email addresses here, and
// nothing was downloaded from any register. Hosts use the reserved `.invalid`
// TLD so a fixture can never resolve, and identifiers use obvious placeholder
// digits.
import {
  absentField,
  verifiedCollection,
  verifiedValue,
  emptyCollection,
  absentCollection,
} from "../../server/b2b/registry-field.ts";
import {
  observeCollection,
  observeField,
} from "../../server/b2b/registry-observation.ts";
import { normalizeRegistryIdentity } from "../../server/b2b/registry-identity.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildNamedMailboxEvidence,
  extractOrganizationDocument,
} from "../../server/b2b/b2b-organization-jsonld.ts";
import { comparisonKey } from "../../server/b2b/registry-canonical.ts";
import {
  boundedCodedValue,
  boundedPostalAddress,
  buildRegistryPersonRecord,
  buildNormalizedRegistryRecord,
  serializeCodedValue,
  serializeRegistryPerson,
  serializeNameElements,
  serializePartialDateOfBirth,
  serializePostalAddress,
  serializeRepresentationRights,
  serializeText,
  serializeActivityCode,
} from "../../server/b2b/registry-record.ts";

export const FIXTURE_OBSERVED_AT = "2026-06-01T12:00:00.000Z";
export const FIXTURE_REGISTER_AS_OF = "2026-06-01T00:00:00.000Z";
export const FIXTURE_SOURCE = "urn:b2b-fixture:ee-open-data:row-1";
export const FIXTURE_RESTRICTION = Object.freeze({
  code: "OPEN_DATA_NO_PERSONAL_IDENTIFIER",
  sourceUrl: "https://registry.example.invalid/fixtures/open-data-terms",
});

function fixtureIdentity({
  registerCode = "EE_ARIREGISTER",
  jurisdiction = undefined,
  entityType = "OÜ",
  sourceIdentifier = "11000001",
} = {}) {
  const result = normalizeRegistryIdentity({
    registerCode,
    ...(jurisdiction === undefined ? {} : { jurisdiction }),
    entityType,
    sourceIdentifier,
  });
  if (!result.ok) throw new Error(`fixture identity must normalize: ${result.reason}`);
  return result.identity;
}

export const EE_IDENTITY = fixtureIdentity();

/** A second organization in the SAME register, for cross-organization tests. */
export const EE_OTHER_IDENTITY = fixtureIdentity({ sourceIdentifier: "11000002" });

/** One organization in a second country's register, for cross-register tests. */
export const GB_IDENTITY = fixtureIdentity({
  registerCode: "UK_COMPANIES_HOUSE",
  jurisdiction: "GB",
  entityType: "LTD",
  sourceIdentifier: "12000001",
});

/** One US state identity, for the cross-register tests. */
export function fixtureStateIdentity(state, sourceIdentifier = "C1000001") {
  return fixtureIdentity({
    registerCode: `US_${state}_STATE_REGISTER`,
    jurisdiction: `US-${state}`,
    entityType: "LLC",
    sourceIdentifier,
  });
}

export { fixtureIdentity };

export function fixtureProvenance(fieldKey, overrides = {}) {
  return {
    fieldKey,
    jurisdiction: "EE",
    registerCode: "EE_ARIREGISTER",
    channel: "OPEN_DATA_BULK",
    sourceLocator: FIXTURE_SOURCE,
    observedAt: FIXTURE_OBSERVED_AT,
    registerAsOf: FIXTURE_REGISTER_AS_OF,
    restriction: null,
    ...overrides,
  };
}

/**
 * A representative with every field explicitly observed, as the contract
 * requires.
 *
 * `organization` is the identity the person was observed FOR, and the record is
 * keyed by it. `jurisdiction` and `registerCode` default to that identity's,
 * because a person record carries the one register all fourteen of its fields
 * were observed from and the record builder requires the organization to own
 * that register: a test that reads a person with a US state capability must
 * build the person from that state's register and that state's organization.
 * They stay separate parameters so a test can deliberately make them disagree.
 *
 * `overrides` replaces individual fields after the defaults, for the negative
 * cases: a field from another channel, another register, or a tampered digest.
 */
export function fixtureRepresentative({
  fullName = "Fixture Esindaja",
  roleCode = "JUHL",
  roleText = "Board member",
  observedAt = FIXTURE_OBSERVED_AT,
  terminated = null,
  personEmail = null,
  channel = "OPEN_DATA_BULK",
  organization = EE_IDENTITY,
  jurisdiction = organization.jurisdiction,
  registerCode = organization.registerCode,
  overrides = {},
} = {}) {
  const at = key => fixtureProvenance(key, { observedAt, channel, jurisdiction, registerCode });
  return buildRegistryPersonRecord({
    organization,
    fields: {
      fullName: verifiedValue("fullName", fullName, serializeText, at("fullName")),
      nameElements: verifiedValue("nameElements", {
        given: fullName.split(" ")[0] ?? null,
        family: fullName.split(" ").slice(1).join(" ") || null,
      }, serializeNameElements, at("nameElements")),
      registeredRoleCode: verifiedValue("registeredRoleCode", roleCode, serializeText, at("registeredRoleCode")),
      registeredRoleText: verifiedValue("registeredRoleText", roleText, serializeText, at("registeredRoleText")),
      representationRights: verifiedValue("representationRights", {
        normalRuleText: "Each board member may represent the organization alone.",
        specialConditionsText: null,
        soleRepresentation: null,
        jointRepresentationGroups: null,
      }, serializeRepresentationRights, at("representationRights")),
      appointedOn: verifiedValue("appointedOn", "2020-02-03", serializeText, at("appointedOn")),
      terminatedOn: terminated === null
        ? absentField("terminatedOn", "VERIFIED_EMPTY", at("terminatedOn"))
        : verifiedValue("terminatedOn", terminated, serializeText, at("terminatedOn")),
      dateOfBirth: absentField("dateOfBirth", "NOT_SUPPORTED", at("dateOfBirth")),
      nationality: absentField("nationality", "NOT_SUPPORTED", at("nationality")),
      countryOfResidence: absentField("countryOfResidence", "NOT_SUPPORTED", at("countryOfResidence")),
      serviceAddress: absentField("serviceAddress", "NOT_SUPPORTED", at("serviceAddress")),
      // Removed from the open-data files: the channel does not carry it, and the
      // restriction that imposes that is recorded.
      nationalIdentityCode: absentField("nationalIdentityCode", "WITHHELD",
        fixtureProvenance("nationalIdentityCode", {
          observedAt, channel, jurisdiction, registerCode, restriction: FIXTURE_RESTRICTION,
        })),
      crossCompanyPersonIdentifier: absentField(
        "crossCompanyPersonIdentifier", "NOT_SUPPORTED", at("crossCompanyPersonIdentifier"),
      ),
      registryPersonEmail: personEmail === null
        ? absentField("registryPersonEmail", "NOT_SUPPORTED", at("registryPersonEmail"))
        : verifiedValue("registryPersonEmail", personEmail, serializeText, at("registryPersonEmail")),
      ...overrides,
    },
  });
}

/**
 * A complete synthetic organization record. `absent` lets a test turn any
 * member into a named absent status without restating the whole record.
 */
export function fixtureRecord({
  identity = EE_IDENTITY,
  observedAt = FIXTURE_OBSERVED_AT,
  registerAsOf = FIXTURE_REGISTER_AS_OF,
  channel = "OPEN_DATA_BULK",
  name = "Fixture Organization OÜ",
  representatives = undefined,
  absent = {},
} = {}) {
  const at = key => fixtureProvenance(key, {
    observedAt, channel, registerAsOf,
    jurisdiction: identity.jurisdiction,
    registerCode: identity.registerCode,
  });
  // A person record is now observed FOR an organization, so the record's own
  // people default to this record's identity rather than to the EE fixture.
  const people = representatives ?? [fixtureRepresentative({
    observedAt, channel, organization: identity,
  })];
  const field = (key, build) => {
    const status = absent[key];
    if (status) {
      return observeField(key, absentField(key, status, status === "WITHHELD"
        ? fixtureProvenance(key, { observedAt, channel, registerAsOf, restriction: FIXTURE_RESTRICTION })
        : at(key)));
    }
    return observeField(key, build());
  };
  const collection = (key, build) => {
    const status = absent[key];
    if (status === "VERIFIED_EMPTY") return observeCollection(key, emptyCollection(key, at(key)));
    if (status) {
      return observeCollection(key, absentCollection(key, status, status === "WITHHELD"
        ? fixtureProvenance(key, { observedAt, channel, registerAsOf, restriction: FIXTURE_RESTRICTION })
        : at(key)));
    }
    return observeCollection(key, build());
  };

  return buildNormalizedRegistryRecord({
    identity,
    organizationName: field("organizationName",
      () => verifiedValue("organizationName", name, serializeText, at("organizationName"))),
    alternativeNames: collection("alternativeNames",
      () => emptyCollection("alternativeNames", at("alternativeNames"))),
    legalForm: field("legalForm", () => verifiedValue("legalForm",
      boundedCodedValue("OU", "Osaühing"), serializeCodedValue, at("legalForm"))),
    entityStatus: field("entityStatus", () => verifiedValue("entityStatus",
      boundedCodedValue("R", "Registered"), serializeCodedValue, at("entityStatus"))),
    registeredAddress: field("registeredAddress", () => verifiedValue("registeredAddress",
      boundedPostalAddress({
        country: "EE", locality: "Fixture City", street: "Fixture Street 1",
        postalCode: "10000", formatted: "Fixture Street 1, Fixture City 10000, EE",
      }), serializePostalAddress, at("registeredAddress"))),
    activityClassification: collection("activityClassification",
      // The channel's support for activity codes is not established, so an
      // absence is recorded as "not obtained", never as an empty answer.
      () => absentCollection("activityClassification", "UNAVAILABLE", at("activityClassification"))),
    incorporationDate: field("incorporationDate",
      () => verifiedValue("incorporationDate", "2015-04-05", serializeText, at("incorporationDate"))),
    vatIdentifier: field("vatIdentifier",
      () => absentField("vatIdentifier", "NOT_SUPPORTED", at("vatIdentifier"))),
    organizationEmail: field("organizationEmail",
      () => absentField("organizationEmail", "NOT_SUPPORTED", at("organizationEmail"))),
    organizationPhone: field("organizationPhone",
      () => absentField("organizationPhone", "NOT_SUPPORTED", at("organizationPhone"))),
    declaredWebsite: field("declaredWebsite",
      () => absentField("declaredWebsite", "NOT_SUPPORTED", at("declaredWebsite"))),
    registeredPersons: collection("registeredPersons", () => verifiedCollection(
      "registeredPersons", people, serializeRegistryPerson,
      at("registeredPersons"), { completeAsserted: true },
    )),
    retrieval: {
      channel,
      sourceLocator: FIXTURE_SOURCE,
      observedAt,
      registerAsOf,
      capabilityVersion: "ee-ariregister-open-data-capability-v1",
      adapterPolicyVersion: "b2b-registry-adapter-policy-v1",
    },
  });
}

/**
 * A person record observed from one US state's register, for the tests that
 * read a role in a state capability's vocabulary.
 */
export function fixtureStateRepresentative(state, options = {}) {
  return fixtureRepresentative({
    organization: fixtureStateIdentity(state),
    channel: "OPEN_DATA_BULK",
    ...options,
  });
}

/** The exact body of one labeled synthetic fixture page. Never fetched. */
export const readFixtureHtml = name => readFileSync(
  fileURLToPath(new URL(`../fixtures/b2b/${name}`, import.meta.url)),
  "utf8",
);

export const FIXTURE_ORGANIZATION_HOST = "fixture-organization.example.invalid";
export const FIXTURE_TEAM_PAGE_URL =
  `https://${FIXTURE_ORGANIZATION_HOST}/about/team`;

/**
 * The parser-produced document the commercial-role contract reads evidence out
 * of. Built from the labeled synthetic team page, never fetched: the parser
 * takes a body the caller already holds.
 */
export function fixtureOrganizationDocument({
  html = readFixtureHtml("organization-positive.html"),
  documentUrl = FIXTURE_TEAM_PAGE_URL,
} = {}) {
  const document = extractOrganizationDocument({ html, documentUrl });
  if (document === null) throw new Error("fixture document must parse");
  return document;
}

/** The parser's own comparison key for a person the fixture document names. */
export function fixtureDocumentPersonKey(name) {
  return comparisonKey(name);
}

/** A second organization's own page, on its own host. */
export const FIXTURE_OTHER_ORGANIZATION_HOST = "fixture-association.example.invalid";
export const FIXTURE_OTHER_CONTACTS_URL =
  `https://${FIXTURE_OTHER_ORGANIZATION_HOST}/contacts`;

/** The host of the cross-host fixture page, whose people use off-domain mailboxes. */
export const FIXTURE_GROUP_HOST = "fixture-group.example.invalid";
export const FIXTURE_GROUP_TEAM_URL = `https://${FIXTURE_GROUP_HOST}/team`;

/**
 * The mailbox gate's own evidence for one person in a parser-produced document.
 *
 * It exists because the decision-maker classifier no longer accepts a boolean:
 * a qualifying mailbox has to arrive as evidence naming the person, the
 * organization and the document it was read out of, and only the gate can
 * produce it.
 */
export function fixtureMailboxEvidence({
  document = fixtureOrganizationDocument(),
  personName = "Fixture Ostujuht",
  organizationHost = FIXTURE_ORGANIZATION_HOST,
  observedAt = FIXTURE_OBSERVED_AT,
} = {}) {
  const result = buildNamedMailboxEvidence({
    document,
    personComparisonKey: comparisonKey(personName),
    organizationHost,
    observedAt,
  });
  if (!result.ok) {
    throw new Error(`fixture mailbox evidence must build: ${result.reason}`);
  }
  return result.evidence;
}

export { serializeActivityCode };
