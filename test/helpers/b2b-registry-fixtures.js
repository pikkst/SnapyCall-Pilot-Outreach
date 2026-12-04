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
import {
  boundedCodedValue,
  boundedPostalAddress,
  buildLegalRepresentativeRecord,
  buildNormalizedRegistryRecord,
  serializeCodedValue,
  serializeLegalRepresentative,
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

export const EE_IDENTITY = (() => {
  const result = normalizeRegistryIdentity({
    registerCode: "EE_ARIREGISTER",
    entityType: "OÜ",
    sourceIdentifier: "11000001",
  });
  if (!result.ok) throw new Error("fixture identity must normalize");
  return result.identity;
})();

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

/** A representative with every field explicitly observed, as the contract requires. */
export function fixtureRepresentative({
  fullName = "Fixture Esindaja",
  roleCode = "JUHL",
  roleText = "Board member",
  observedAt = FIXTURE_OBSERVED_AT,
  terminated = null,
  personEmail = null,
  channel = "OPEN_DATA_BULK",
} = {}) {
  const at = key => fixtureProvenance(key, { observedAt, channel });
  return buildLegalRepresentativeRecord({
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
      fixtureProvenance("nationalIdentityCode", { observedAt, channel, restriction: FIXTURE_RESTRICTION })),
    crossCompanyPersonIdentifier: absentField(
      "crossCompanyPersonIdentifier", "NOT_SUPPORTED", at("crossCompanyPersonIdentifier"),
    ),
    registryPersonEmail: personEmail === null
      ? absentField("registryPersonEmail", "NOT_SUPPORTED", at("registryPersonEmail"))
      : verifiedValue("registryPersonEmail", personEmail, serializeText, at("registryPersonEmail")),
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
  representatives = [fixtureRepresentative({ observedAt, channel })],
  absent = {},
} = {}) {
  const at = key => fixtureProvenance(key, { observedAt, channel, registerAsOf });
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
    legalRepresentatives: collection("legalRepresentatives", () => verifiedCollection(
      "legalRepresentatives", representatives, serializeLegalRepresentative,
      at("legalRepresentatives"), { completeAsserted: true },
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

export { serializeActivityCode };
