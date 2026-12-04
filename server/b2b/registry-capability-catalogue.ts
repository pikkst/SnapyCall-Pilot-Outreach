// Slice 3 — the versioned capability catalogue.
//
// Every value below is traceable to the operator documentation read during
// Phase 2R (see docs/AI99_PHASE2R_REGISTRY_FEASIBILITY.md deliverables 1-6).
// Three rules governed how it was filled in:
//
//   1. SUPPORTED only where a documentation page we actually read names the
//      field or the operation. Where a page was not read, the entry is UNKNOWN.
//      UNKNOWN is never upgraded by plausibility.
//   2. NOT_SUPPORTED means the channel does not carry the field at all. It is
//      not the same claim as "this organization has no such value", which is an
//      observation and lives in the FieldStatus vocabulary.
//   3. No entry is production-usable. §16.1 item 7 gates every processing of
//      registry personal data behind jurisdiction-specific legal review, and
//      §16.1 item 1 blocks the UK adapter until API data-reuse rights,
//      including officer personal data, are established.
//
// Phase 2R deliverable 5 expressed per-channel support using FieldStatus names
// (VERIFIED_VALUE, WITHHELD). §16.2 correction 1 rejects that, so the mapping
// applied here is: a documented field becomes SUPPORTED; a field the channel
// does not carry at all — including Estonian personal identification codes,
// removed from the open-data files on 2024-11-01 — becomes NOT_SUPPORTED; and
// redaction of a field that does exist stays an observation-time WITHHELD with
// its restriction, never a capability value.
//
// This module performs no I/O and holds no state.
import {
  type RegistryCapability,
  defineRegistryCapability,
} from "./registry-capability.ts";
import { US_STATE_CAPABILITIES } from "./registry-us-state-catalogue.ts";

const ADAPTER_POLICY_VERSION = "b2b-registry-adapter-policy-v1";
/** The date the operator terms behind every entry were last reviewed. */
const TERMS_REVIEWED_AT = "2026-12-04";

export const EE_ARIREGISTER_OPEN_DATA = defineRegistryCapability({
  capabilityVersion: "ee-ariregister-open-data-capability-v1",
  jurisdiction: "EE",
  registerCode: "EE_ARIREGISTER",
  sourceFamily: "NATIONAL_BUSINESS_REGISTRY",
  registerDisplayName: "Estonian Business Register — open data files",
  issuingAgencyName: "Centre of Registers and Information Systems (RIK)",
  officialSourceUrl: "https://avaandmed.ariregister.rik.ee/en/downloading-open-data",
  channel: "OPEN_DATA_BULK",
  coverage: "DOCUMENTATION_VERIFIED",
  coverageReason:
    "Operator documentation was read and automated use of the open-data files is permitted " +
    "without a contract, but no adapter exists, Phase 3a authorizes no download, and processing " +
    "registry personal data is gated on jurisdiction-specific legal review.",
  // The register's own card names the persons entitled to represent the entity.
  legalRepresentativeCharacterizationSupported: true,
  supportedEntityTypes: ["OÜ", "AS", "MTÜ", "SA", "TÜ", "UÜ", "FIE"],
  search: {
    byRegistryIdentifier: "SUPPORTED",
    byOrganizationName: "SUPPORTED",
    byCriteria: "CONDITIONAL",
    // The register exposes no person-search interface for this channel. A local
    // index over the persons-on-registry-card dataset would be our own index,
    // not a capability of the register, so it is not claimed here.
    byRepresentativeName: "NOT_SUPPORTED",
  },
  fields: {
    organizationName: "SUPPORTED",
    alternativeNames: "UNKNOWN",
    legalForm: "SUPPORTED",
    entityStatus: "SUPPORTED",
    registeredAddress: "SUPPORTED",
    activityClassification: "UNKNOWN",
    incorporationDate: "UNKNOWN",
    vatIdentifier: "UNKNOWN",
    // The General data set lists "Contacts" without detail, and no email or
    // phone field appears in any of the eight datasets' documented field lists.
    organizationEmail: "UNKNOWN",
    organizationPhone: "UNKNOWN",
    declaredWebsite: "UNKNOWN",
    registeredPersons: "SUPPORTED",
    representationRights: "SUPPORTED",
    representativeEffectiveDates: "SUPPORTED",
    // Removed from the open-data files on 2024-11-01: the channel no longer
    // carries the field at all.
    representativeNationalIdentityCode: "NOT_SUPPORTED",
    representativeDateOfBirth: "UNKNOWN",
    representativePersonEmail: "NOT_SUPPORTED",
    crossCompanyPersonIdentifier: "NOT_SUPPORTED",
  },
  access: {
    contractRequired: false,
    credentialKind: "NONE",
    automatedAccessPermitted: true,
    automatedAccessSourceUrl: "https://avaandmed.ariregister.rik.ee/en/downloading-open-data",
    maxRequestsPerWindow: null,
    windowSeconds: null,
    maxConcurrentRequests: null,
    maxResponsesPerDay: null,
    monetaryCostCentsPerCall: 0,
    penaltyExposureNote: null,
  },
  licence: {
    name: "CC BY 4.0",
    url: "https://creativecommons.org/licenses/by/4.0/legalcode",
    attributionRequired: true,
    bulkUseRestricted: false,
    // The operator states that disclosure does not mean anything may be done
    // with the data and that GDPR must be taken into account.
    marketingReusePermitted: "UNKNOWN",
  },
  freshness: {
    mode: "DAILY_BATCH",
    // Our own threshold for a once-a-day dataset, not a register statement.
    maxAcceptableAgeSeconds: 172_800,
  },
  personalData: {
    exposedFields: ["registeredPersons", "representationRights", "representativeEffectiveDates"],
    retentionObligationNote:
      "Operator terms of service: GDPR applies to reuse; data subjects may object and request " +
      "deletion where no Article 6 basis exists.",
    deletionObligationNote:
      "No retention period is documented for reused open data; a retention and deletion policy " +
      "must be set before any ingestion.",
  },
  coverageLimitations: [
    "Estonian legal entities only; no coverage of any other jurisdiction.",
    "Files carry only entities currently in the register, in liquidation or in bankruptcy.",
    "Personal identification numbers were removed from the files on 2024-11-01.",
    "Daily batch, not real time; a change made today is not visible today.",
    "No email field appears in the documented field lists of the eight datasets.",
    "The register exposes no person-search interface for this channel.",
    "The staleness threshold is our own policy for a daily dataset, not an operator statement.",
  ],
  lastTermsReviewAt: TERMS_REVIEWED_AT,
  adapterPolicyVersion: ADAPTER_POLICY_VERSION,
});

export const EE_ARIREGISTER_REST = defineRegistryCapability({
  capabilityVersion: "ee-ariregister-rest-capability-v1",
  jurisdiction: "EE",
  registerCode: "EE_ARIREGISTER",
  sourceFamily: "NATIONAL_BUSINESS_REGISTRY",
  registerDisplayName: "Estonian Business Register — REST services",
  issuingAgencyName: "Centre of Registers and Information Systems (RIK)",
  officialSourceUrl: "https://avaandmed.ariregister.rik.ee/en/terms-service",
  channel: "REGISTRY_REST",
  coverage: "CONTRACT_REQUIRED",
  coverageReason:
    "Automated access requires a signed RIK agreement, which is not authorized; the operator's " +
    "General Conditions impose a penalty for automated access without one.",
  legalRepresentativeCharacterizationSupported: true,
  supportedEntityTypes: ["OÜ", "AS", "MTÜ", "SA", "TÜ", "UÜ", "FIE"],
  search: {
    byRegistryIdentifier: "SUPPORTED",
    byOrganizationName: "SUPPORTED",
    byCriteria: "UNKNOWN",
    // GET /person/representationRights is documented as a person-level query,
    // so this capability has a real request contract behind it.
    byRepresentativeName: "SUPPORTED",
  },
  fields: {
    organizationName: "SUPPORTED",
    alternativeNames: "SUPPORTED",
    legalForm: "SUPPORTED",
    entityStatus: "SUPPORTED",
    registeredAddress: "SUPPORTED",
    activityClassification: "SUPPORTED",
    incorporationDate: "SUPPORTED",
    vatIdentifier: "SUPPORTED",
    organizationEmail: "SUPPORTED",
    organizationPhone: "SUPPORTED",
    declaredWebsite: "SUPPORTED",
    registeredPersons: "SUPPORTED",
    representationRights: "SUPPORTED",
    representativeEffectiveDates: "SUPPORTED",
    representativeNationalIdentityCode: "SUPPORTED",
    representativeDateOfBirth: "SUPPORTED",
    // The field exists on personsOnCard, but whether it is the person's own
    // mailbox or a company address repeated onto the person record is not
    // documented. It stays UNKNOWN and never satisfies named-email evidence.
    representativePersonEmail: "UNKNOWN",
    crossCompanyPersonIdentifier: "SUPPORTED",
  },
  access: {
    contractRequired: true,
    credentialKind: "API_KEY",
    automatedAccessPermitted: true,
    automatedAccessSourceUrl: "https://avaandmed.ariregister.rik.ee/en/terms-service",
    maxRequestsPerWindow: null,
    windowSeconds: null,
    // Documented as one simultaneous query per contract partner: the adapter
    // must be strictly serialized per contract, not merely rate limited.
    maxConcurrentRequests: 1,
    maxResponsesPerDay: 50_000,
    monetaryCostCentsPerCall: 0,
    penaltyExposureNote:
      "Operator General Conditions set a penalty of up to EUR 10,000 per violation of the " +
      "prohibition on automated access without an agreement.",
  },
  licence: {
    name: null,
    url: null,
    attributionRequired: "UNKNOWN",
    bulkUseRestricted: "UNKNOWN",
    marketingReusePermitted: "UNKNOWN",
  },
  freshness: {
    mode: "REAL_TIME",
    // Documented as real time, but no as-of timestamp is published that a
    // staleness threshold could be evaluated against.
    maxAcceptableAgeSeconds: null,
  },
  personalData: {
    exposedFields: [
      "registeredPersons", "representationRights", "representativeEffectiveDates",
      "representativeNationalIdentityCode", "representativeDateOfBirth",
      "representativePersonEmail", "crossCompanyPersonIdentifier",
    ],
    retentionObligationNote:
      "Contract terms govern reuse; national identity codes and dates of birth are directly " +
      "identifying and must not be ingested before legal review.",
    deletionObligationNote:
      "No retention period is established; deletion obligations must be settled with the " +
      "operator before any ingestion.",
  },
  coverageLimitations: [
    "Estonian legal entities only; no coverage of any other jurisdiction.",
    "A signed operator agreement is a precondition; no agreement exists.",
    "Documented ceiling of 50,000 query answers per day per contract partner.",
    "One simultaneous query per contract partner; concurrency cannot be raised by tuning.",
    "Whether any volume above the documented daily ceiling is available or charged is unknown.",
    "The person-level email field's semantics are undocumented and it is not eligible as evidence.",
    "Exact field nullability and types were not retrieved; no machine specification was fetched.",
  ],
  lastTermsReviewAt: TERMS_REVIEWED_AT,
  adapterPolicyVersion: ADAPTER_POLICY_VERSION,
});

export const UK_COMPANIES_HOUSE_REST = defineRegistryCapability({
  capabilityVersion: "uk-companies-house-rest-capability-v1",
  jurisdiction: "GB",
  registerCode: "UK_COMPANIES_HOUSE",
  sourceFamily: "NATIONAL_BUSINESS_REGISTRY",
  registerDisplayName: "Companies House — Public Data API",
  issuingAgencyName: "Companies House",
  officialSourceUrl:
    "https://developer-specs.company-information.service.gov.uk/guides/rateLimiting",
  channel: "REGISTRY_REST",
  coverage: "ACCESS_RESTRICTED",
  // The register publishes officers and their roles, but the pages read carry
  // no statement that a listed officer legally represents the company.
  legalRepresentativeCharacterizationSupported: "UNKNOWN",
  coverageReason:
    "The licence governing reuse of API data, including officer personal data, is unresolved: the " +
    "developer hub carries no licence link and its terms-of-use page returns HTTP 404.",
  supportedEntityTypes: [],
  search: {
    byRegistryIdentifier: "SUPPORTED",
    byOrganizationName: "SUPPORTED",
    byCriteria: "UNKNOWN",
    byRepresentativeName: "UNKNOWN",
  },
  fields: {
    organizationName: "SUPPORTED",
    alternativeNames: "UNKNOWN",
    legalForm: "UNKNOWN",
    entityStatus: "UNKNOWN",
    registeredAddress: "UNKNOWN",
    activityClassification: "UNKNOWN",
    incorporationDate: "UNKNOWN",
    vatIdentifier: "NOT_SUPPORTED",
    organizationEmail: "NOT_SUPPORTED",
    organizationPhone: "UNKNOWN",
    declaredWebsite: "UNKNOWN",
    registeredPersons: "SUPPORTED",
    // The officers resource carries an officer_role enumeration but no
    // representation-rights wording.
    representationRights: "NOT_SUPPORTED",
    representativeEffectiveDates: "SUPPORTED",
    representativeNationalIdentityCode: "NOT_SUPPORTED",
    // Documented as month and year only.
    representativeDateOfBirth: "SUPPORTED",
    representativePersonEmail: "NOT_SUPPORTED",
    crossCompanyPersonIdentifier: "CONDITIONAL",
  },
  access: {
    // The developer hub's terms-of-use page returns HTTP 404, so whether
    // lawful automated access needs an agreement was never established. A
    // self-service API key is not evidence that no contract is required.
    contractRequired: "UNKNOWN",
    credentialKind: "API_KEY",
    // Access is available through the API, but the operator reserves the right
    // to ban applications without notice, so permission is not documented.
    automatedAccessPermitted: "UNKNOWN",
    automatedAccessSourceUrl:
      "https://developer-specs.company-information.service.gov.uk/guides/rateLimiting",
    maxRequestsPerWindow: 600,
    windowSeconds: 300,
    maxConcurrentRequests: null,
    maxResponsesPerDay: null,
    // The pages read state neither a price nor that access is free.
    monetaryCostCentsPerCall: null,
    penaltyExposureNote:
      "Operator guidance warns that applications exceeding or bypassing limits may be banned " +
      "without notice.",
  },
  licence: {
    name: null,
    url: null,
    attributionRequired: "UNKNOWN",
    // Operator guidance states the searchable databases are not intended as a
    // source for bulk downloads.
    bulkUseRestricted: true,
    marketingReusePermitted: "UNKNOWN",
  },
  freshness: {
    mode: "UNKNOWN",
    maxAcceptableAgeSeconds: null,
  },
  personalData: {
    exposedFields: [
      "registeredPersons", "representativeEffectiveDates",
      "representativeDateOfBirth", "crossCompanyPersonIdentifier",
    ],
    retentionObligationNote:
      "The operator's personal information charter was not read; retention obligations for reused " +
      "officer data are unestablished.",
    deletionObligationNote: null,
  },
  coverageLimitations: [
    "UK registered entities only.",
    "No representation-rights wording is available from this register.",
    "Dates of birth are published as month and year only.",
    "The reuse licence for API data, including officer personal data, is unknown.",
    "Entity-type vocabulary was not enumerated from the documentation read.",
    "No adapter may be implemented against this register until reuse rights are established.",
  ],
  lastTermsReviewAt: TERMS_REVIEWED_AT,
  adapterPolicyVersion: ADAPTER_POLICY_VERSION,
});

export const US_SEC_EDGAR_REST = defineRegistryCapability({
  capabilityVersion: "us-sec-edgar-rest-capability-v1",
  jurisdiction: "US",
  registerCode: "US_SEC_EDGAR",
  // A supplementary disclosure source, never state registry coverage and never
  // a substitute for a state-issued identity. It is not counted as coverage of
  // any of the fifty states.
  sourceFamily: "SUPPLEMENTARY_DISCLOSURE",
  registerDisplayName: "SEC EDGAR — disclosure and filing APIs",
  issuingAgencyName: "U.S. Securities and Exchange Commission",
  officialSourceUrl: "https://www.sec.gov/edgar/sec-api-documentation",
  channel: "REGISTRY_REST",
  coverage: "DOCUMENTATION_VERIFIED",
  coverageReason:
    "The documentation was read: EDGAR is a disclosure and filing system for SEC-reporting " +
    "entities, not a business register, it issues no state entity identifier, and it publishes " +
    "no structured officers or directors dataset.",
  legalRepresentativeCharacterizationSupported: false,
  supportedEntityTypes: [],
  search: {
    byRegistryIdentifier: "SUPPORTED",
    byOrganizationName: "CONDITIONAL",
    byCriteria: "NOT_SUPPORTED",
    byRepresentativeName: "NOT_SUPPORTED",
  },
  fields: {
    organizationName: "SUPPORTED",
    entityStatus: "UNKNOWN",
    registeredAddress: "UNKNOWN",
    legalForm: "UNKNOWN",
    organizationEmail: "NOT_SUPPORTED",
    organizationPhone: "UNKNOWN",
    declaredWebsite: "NOT_SUPPORTED",
    // Person names appear only as free text inside filing documents. Free text
    // inside a filing is not a structured representative dataset.
    registeredPersons: "NOT_SUPPORTED",
    representationRights: "NOT_SUPPORTED",
    representativeEffectiveDates: "NOT_SUPPORTED",
    representativeNationalIdentityCode: "NOT_SUPPORTED",
    representativeDateOfBirth: "NOT_SUPPORTED",
    representativePersonEmail: "NOT_SUPPORTED",
    crossCompanyPersonIdentifier: "NOT_SUPPORTED",
  },
  access: {
    contractRequired: false,
    credentialKind: "NONE",
    automatedAccessPermitted: true,
    automatedAccessSourceUrl: "https://www.sec.gov/about/webmaster-frequently-asked-questions",
    maxRequestsPerWindow: 10,
    windowSeconds: 1,
    maxConcurrentRequests: null,
    maxResponsesPerDay: null,
    monetaryCostCentsPerCall: 0,
    penaltyExposureNote:
      "The operator states that an automated tool used outside the acceptable policy will be " +
      "managed.",
  },
  licence: {
    name: "US government content, free to access and reuse",
    url: "https://www.sec.gov/edgar/sec-api-documentation",
    attributionRequired: "UNKNOWN",
    bulkUseRestricted: false,
    marketingReusePermitted: "UNKNOWN",
  },
  freshness: {
    mode: "PERIODIC",
    maxAcceptableAgeSeconds: null,
  },
  personalData: {
    exposedFields: [],
    retentionObligationNote: null,
    deletionObligationNote: null,
  },
  coverageLimitations: [
    "Covers only SEC-reporting filers, funds and individuals making SEC filings.",
    "Not a register of US businesses; the great majority of US organizations never appear.",
    "No structured officers or directors dataset exists.",
    "Broader US coverage would require state-level registers: 50+ sources with no common interface.",
    "US organization register coverage is therefore NOT_SUPPORTED, not partially covered.",
  ],
  lastTermsReviewAt: TERMS_REVIEWED_AT,
  adapterPolicyVersion: ADAPTER_POLICY_VERSION,
});

export const EU_BRIS_PORTAL = defineRegistryCapability({
  capabilityVersion: "eu-bris-portal-capability-v1",
  jurisdiction: "EU",
  registerCode: "EU_BRIS",
  sourceFamily: "PORTAL_CATALOGUE",
  registerDisplayName: "BRIS — Find a company (European e-Justice Portal)",
  issuingAgencyName: "European Commission",
  officialSourceUrl: null,
  channel: "MANUAL_PORTAL_ONLY",
  coverage: "NOT_SUPPORTED",
  legalRepresentativeCharacterizationSupported: false,
  coverageReason:
    "No machine interface is documented on any page read: the published workflow is a human one. " +
    "This records the absence of documented access, not a claim that none can ever exist.",
  supportedEntityTypes: [],
  search: {
    byRegistryIdentifier: "NOT_SUPPORTED",
    byOrganizationName: "NOT_SUPPORTED",
    byCriteria: "NOT_SUPPORTED",
    byRepresentativeName: "NOT_SUPPORTED",
  },
  // Deliberately empty: every field key absent from this map resolves to
  // NOT_SUPPORTED, which is the correct answer for a channel with no machine
  // interface. Nothing here is UNKNOWN-by-omission.
  fields: {},
  access: {
    // No machine interface is documented, so no access terms were read and the
    // contract question is unanswered rather than answered "no".
    contractRequired: "UNKNOWN",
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
    name: null,
    url: null,
    attributionRequired: "UNKNOWN",
    bulkUseRestricted: "UNKNOWN",
    marketingReusePermitted: "UNKNOWN",
  },
  freshness: {
    mode: "UNKNOWN",
    maxAcceptableAgeSeconds: null,
  },
  personalData: {
    exposedFields: [],
    retentionObligationNote: null,
    deletionObligationNote: null,
  },
  coverageLimitations: [
    "A search layer over national registers, not a data source of its own.",
    "Covers limited-liability companies, their branches and SEs in the EU plus IS, LI and NO.",
    "No API, web service or bulk interface is documented.",
    "Useful only as a catalogue of national register links; EU coverage must be built register by register.",
  ],
  lastTermsReviewAt: TERMS_REVIEWED_AT,
  adapterPolicyVersion: ADAPTER_POLICY_VERSION,
});

/**
 * The reference-jurisdiction and supplementary entries: Estonia and the UK are
 * secondary reference jurisdictions, EDGAR is a supplementary disclosure
 * source and BRIS is a portal catalogue. None of them is US state coverage.
 */
export const REFERENCE_CAPABILITY_CATALOGUE: readonly RegistryCapability[] = Object.freeze([
  EE_ARIREGISTER_OPEN_DATA,
  EE_ARIREGISTER_REST,
  UK_COMPANIES_HOUSE_REST,
  US_SEC_EDGAR_REST,
  EU_BRIS_PORTAL,
]);

/**
 * The whole catalogue: the fifty US state register slots first, because the
 * accepted architecture makes them the primary market, then the reference and
 * supplementary sources.
 */
export const REGISTRY_CAPABILITY_CATALOGUE: readonly RegistryCapability[] = Object.freeze([
  ...US_STATE_CAPABILITIES,
  ...REFERENCE_CAPABILITY_CATALOGUE,
]);

/**
 * Catalogue lookup key. The jurisdiction is part of the key because a US state
 * register is identified by state AND issuing register, which are separate
 * axes: two states could name their register slot alike without being the
 * same source.
 */
export function capabilityKey(capability: RegistryCapability): string {
  return `${capability.jurisdiction}:${capability.registerCode}:${capability.channel}`;
}

export function findCapability(
  registerCode: string,
  channel: string,
): RegistryCapability | null {
  return REGISTRY_CAPABILITY_CATALOGUE.find(
    capability => capability.registerCode === registerCode && capability.channel === channel,
  ) ?? null;
}

/**
 * Scopes with no usable register adapter, stated rather than implied. Every
 * jurisdiction absent from the catalogue is likewise unsupported, and so is
 * every catalogue row still at NOT_ASSESSED.
 */
export const EXPLICITLY_UNSUPPORTED_COVERAGE: readonly { readonly scope: string; readonly reason: string }[] =
  Object.freeze([
    Object.freeze({
      scope: "US state organization register coverage",
      reason:
        "All fifty state register slots are catalogued at NOT_ASSESSED: no state official " +
        "source has been verified and no state adapter exists. EDGAR covers only SEC-reporting " +
        "filers and is never counted as coverage of any state.",
    }),
    Object.freeze({
      scope: "EU-wide organization coverage",
      reason: "BRIS documents no machine interface; each national register needs its own review.",
    }),
    Object.freeze({
      scope: "UK officer data reuse",
      reason: "The API data-reuse licence, including officer personal data, is unresolved.",
    }),
    Object.freeze({
      scope: "Beneficial ownership, every jurisdiction",
      reason: "Out of scope by directive; no capability, field or model exists for it.",
    }),
  ]);
