// AI99 Phase 3b-A — the synthetic, NON-DISPATCHABLE Connecticut capability.
//
// Why this exists at all: a record cannot be built without a capability, since
// every field observation's provenance and every record's retrieval metadata
// carry the capability and adapter policy versions. Exercising the accepted
// contracts offline therefore needs a capability descriptor for Connecticut.
//
// Why it is NOT in the catalogue: the fifty-state catalogue stays NOT_ASSESSED
// in runtime, and Connecticut is not promoted to IMPLEMENTABLE, IMPLEMENTED or
// LIVE_VERIFIED. `US_STATE_CAPABILITIES` is untouched by this slice, this
// module is not imported by `registry-capability-catalogue.ts`, and nothing
// looks this descriptor up by state: `findUsStateCapability("CT")` still
// returns the NOT_ASSESSED row, which is the answer production code gets.
//
// What its coverage state means. DOCUMENTATION_VERIFIED is defensible and
// narrow: the operator's own metadata endpoints were read on 2026-12-05 and the
// column names, descriptions, licence labels and update frequency below come
// from them (matrix §4.1, OFFICIAL SOURCE FACT). It says the documentation was
// read. It says nothing about permission, and every access, licence and
// marketing-reuse fact below is UNKNOWN precisely because reading a schema
// establishes none of them.
//
// Two modelling decisions a reviewer should check, rather than inherit:
//
//   1. CHANNEL IS "UNKNOWN", DELIBERATELY. Gap G-8 — whether Socrata SODA is
//      `OPEN_DATA_BULK` or `REGISTRY_REST` — is recorded as a CTO decision, not
//      an engineering choice, so this slice does not make it. UNKNOWN is the
//      fail-closed value, and it has a useful structural consequence: the
//      accepted channel-consistency invariant means a record built here can
//      never be combined with observations from a real, classified channel.
//
//   2. THIS DESCRIBES THE PROJECTED VIEW, NOT THE RAW DATASET. The accepted
//      `FieldStatus` and `CapabilitySupport` vocabularies have no value for
//      "the channel carries it and our own minimisation policy declines to
//      collect it". Rather than invent one, the capability is declared for the
//      access path that actually exists here — the Business Master as seen
//      through the §12.10 projection — under which `organizationEmail` and the
//      alternative-name column genuinely are not carried. The underlying
//      dataset DOES carry them, and `coverageLimitations` says so. The missing
//      vocabulary value is reported as a finding, not papered over.
//
//      Revision 1: the CTO accepted this modelling on the condition that it
//      cannot be read as a statement about the whole source, and declined a new
//      global FieldStatus value for it. `CT_CAPABILITY_SCOPE` and
//      `ctFieldsWithheldByProjectionPolicy` below carry that condition, so a
//      reviewer can tell a NOT_SUPPORTED that is OUR policy from one that is a
//      fact about the register without reading this comment.
import {
  type RegistryCapability,
  defineRegistryCapability,
} from "./registry-capability.ts";
import {
  CT_BUSINESS_MASTER_DATASET_ID,
  CT_PROJECTED_COLUMNS,
  CT_PROJECTION_POLICY_VERSION,
  excludedColumnReasonCode,
} from "./registry-ct-dataset.ts";

/** Matches the accepted Phase 3a adapter policy version, unchanged. */
const ADAPTER_POLICY_VERSION = "b2b-registry-adapter-policy-v1";

/** The date the operator metadata and terms behind every value here were read. */
const TERMS_REVIEWED_AT = "2026-12-05";

/**
 * Stated as a constant so a test asserts it rather than a reader trusting a
 * comment. No code path in this slice may treat this capability as invocable.
 */
export const CT_FIXTURE_CAPABILITY_DISPATCHABLE = false;

/**
 * What this descriptor describes, as a constant a test can assert.
 *
 * Revision 1 accepts the projected-view modelling only on the condition that it
 * cannot be mistaken for a statement about the whole source. Three things carry
 * that condition: this constant, the register display name, and
 * `ctFieldsWithheldByProjectionPolicy` below, which names the fields whose
 * NOT_SUPPORTED is OUR policy rather than the register's limit.
 */
export const CT_CAPABILITY_SCOPE = "ONE_DATASET_PROJECTED_VIEW" as const;

export interface CtWithheldField {
  /** The accepted capability field name this concerns. */
  readonly field: string;
  /** The Business Master column it would have come from. */
  readonly column: string;
  /** The exclusion reason code that column carries in the projection policy. */
  readonly reasonCode: string;
}

/**
 * The fields this capability declares NOT_SUPPORTED because WE do not ask for
 * them, not because the register does not have them.
 *
 * This is the distinction the accepted `FieldStatus` vocabulary cannot express,
 * reported as bounded data for exactly the two fields it applies to rather than
 * by adding a global vocabulary value. Every other NOT_SUPPORTED on this
 * descriptor is a fact about the source or about R-4: `vatIdentifier` because
 * the United States has no VAT, the representative fields because the
 * Principals and Agents datasets are not queried at all.
 *
 * A reviewer reading `organizationEmail: "NOT_SUPPORTED"` should be able to
 * find out which kind it is without reading a comment, which is what this is
 * for.
 */
export function ctFieldsWithheldByProjectionPolicy(): readonly CtWithheldField[] {
  return Object.freeze([
    Object.freeze({
      field: "organizationEmail",
      column: "business_email_address",
      reasonCode: excludedColumnReasonCode("business_email_address") ?? "UNKNOWN",
    }),
    Object.freeze({
      field: "alternativeNames",
      column: "business_name_in_state_country",
      reasonCode: excludedColumnReasonCode("business_name_in_state_country") ?? "UNKNOWN",
    }),
  ]);
}

export const US_CT_BUSINESS_MASTER_PROJECTED: RegistryCapability = defineRegistryCapability({
  capabilityVersion: "us-ct-business-master-projected-capability-v1",
  jurisdiction: "US-CT",
  registerCode: "US_CT_STATE_REGISTER",
  sourceFamily: "STATE_BUSINESS_REGISTRY",
  registerDisplayName: "Connecticut Business Registry — Business Master, projected view",
  issuingAgencyName: "Office of the Secretary of the State, Business Services Division",
  officialSourceUrl: "https://data.ct.gov/d/n7gp-d28j",
  // Gap G-8 is a CTO decision; UNKNOWN is the fail-closed value until it is made.
  channel: "UNKNOWN",
  coverage: "DOCUMENTATION_VERIFIED",
  coverageReason:
    "The operator's dataset metadata was read on 2026-12-05 and the column semantics are " +
    "documented, but automated-access permission, commercial and marketing reuse, pricing " +
    "and the status, entity-type and formation-jurisdiction value domains are all UNKNOWN, " +
    "and PD_GATE_01 through PD_GATE_04 are open. No adapter may be dispatched.",
  // Connecticut's principals dataset publishes only `designation`, "whether
  // designated an officer or director". Being listed as an officer is not the
  // register characterizing someone as a legal representative.
  legalRepresentativeCharacterizationSupported: false,
  // The `business_type` domain is not published, so no entity type is claimed.
  // This empty list IS requirement R-1's unsatisfied state (PD_GATE_01).
  supportedEntityTypes: [],
  search: {
    byRegistryIdentifier: "SUPPORTED",
    byOrganizationName: "SUPPORTED",
    byCriteria: "SUPPORTED",
    // Not assessed by this slice rather than absent at the source: R-4 excludes
    // the Principals dataset entirely, so no person-search claim is made. The
    // accepted contract reads anything but SUPPORTED or CONDITIONAL as "do not
    // implement", which is the behaviour wanted here.
    byRepresentativeName: "UNKNOWN",
  },
  fields: {
    organizationName: "SUPPORTED",
    // `business_name_in_state_country` and the Name Change History dataset are
    // both off the projection.
    alternativeNames: "NOT_SUPPORTED",
    legalForm: "SUPPORTED",
    entityStatus: "SUPPORTED",
    // City, region and postal code only. No street line is projected (R-6).
    registeredAddress: "SUPPORTED",
    activityClassification: "SUPPORTED",
    // Resolvable only for a record whose formation jurisdiction is established
    // to be Connecticut: for a foreign entity `date_registration` is the
    // Connecticut registration date, not the formation date.
    incorporationDate: "CONDITIONAL",
    // The United States has no VAT. True of all fifty states.
    vatIdentifier: "NOT_SUPPORTED",
    // `business_email_address` is off the projection allowlist entirely (R-5).
    organizationEmail: "NOT_SUPPORTED",
    organizationPhone: "NOT_SUPPORTED",
    declaredWebsite: "NOT_SUPPORTED",
    // R-4: the Principals and Agents datasets are not queried at all.
    registeredPersons: "NOT_SUPPORTED",
    representationRights: "NOT_SUPPORTED",
    representativeEffectiveDates: "NOT_SUPPORTED",
    representativeNationalIdentityCode: "NOT_SUPPORTED",
    representativeDateOfBirth: "NOT_SUPPORTED",
    representativePersonEmail: "NOT_SUPPORTED",
    crossCompanyPersonIdentifier: "NOT_SUPPORTED",
  },
  access: {
    contractRequired: "UNKNOWN",
    credentialKind: "UNKNOWN",
    automatedAccessPermitted: "UNKNOWN",
    automatedAccessSourceUrl: null,
    maxRequestsPerWindow: null,
    windowSeconds: null,
    maxConcurrentRequests: null,
    maxResponsesPerDay: null,
    // Not 0. No official source states that access is free, and an absence of a
    // published fee is not a documented zero price.
    monetaryCostCentsPerCall: null,
    penaltyExposureNote: null,
  },
  licence: {
    // The dataset metadata's own `license.name`. A bare label with no linked
    // instrument: `termsLink` is null, so the licence URL stays unknown.
    name: "Public Domain",
    url: null,
    attributionRequired: "UNKNOWN",
    bulkUseRestricted: "UNKNOWN",
    marketingReusePermitted: "UNKNOWN",
  },
  freshness: {
    // The operator documents "Daily" on the Business Master.
    mode: "DAILY_BATCH",
    // Our own threshold for a once-a-day dataset, not a register statement.
    maxAcceptableAgeSeconds: 172_800,
  },
  personalData: {
    // Both are personal data for an unknown fraction of records: `name` is a
    // natural person's name wherever the register covers sole proprietorships
    // or trade names (M-1, PD_GATE_03), and a billing locality plus postal code
    // tied to such a record is that person's. Projecting no street line reduces
    // this; it does not remove it.
    exposedFields: ["organizationName", "registeredAddress"],
    retentionObligationNote:
      "No operator statement governing reuse of personal data from these datasets was found. " +
      "Retention and deletion must be set before any ingestion.",
    deletionObligationNote:
      "No retention period is documented. GDPR Art. 5(1)(e) and Art. 17 obligations are " +
      "unaddressed by the source and remain ours.",
  },
  coverageLimitations: [
    "NON-DISPATCHABLE: this descriptor exists only to exercise the accepted contracts " +
      "against synthetic fixture data, and is absent from the fifty-state catalogue, " +
      "every row of which stays NOT_ASSESSED.",
    "It describes the Business Master as seen through the " + CT_PROJECTION_POLICY_VERSION +
      " projection, not the raw dataset: " + String(CT_PROJECTED_COLUMNS.length) + " of 63 " +
      "columns. The raw dataset does carry an organization mailbox and alternative names, " +
      "which this access path does not request.",
    "Automated-access permission, commercial reuse, redistribution and marketing reuse are " +
      "all UNKNOWN. A portal access policy is not a grant of reuse rights.",
    "The status, sub-status, entity-type, designation and formation-jurisdiction value " +
      "domains are UNKNOWN and are not enumerated from records in this phase.",
    "Source-side projection is unverified on dataset " + CT_BUSINESS_MASTER_DATASET_ID +
      " and may require a credential this project is not authorized to create (PD_GATE_02).",
    "The access channel classification is an open CTO decision (gap G-8), so it is UNKNOWN.",
    "Formation in Connecticut and foreign qualification here remain separate records, and " +
      "no cross-state mapping to a counterpart register is claimed.",
  ],
  lastTermsReviewAt: TERMS_REVIEWED_AT,
  adapterPolicyVersion: ADAPTER_POLICY_VERSION,
});

/**
 * The capability a caller must pass to the offline Connecticut pipeline.
 *
 * A separate accessor rather than direct use of the constant, so that every
 * entry point to the pipeline passes through one refusal: if this descriptor
 * were ever marked dispatchable, every offline path would fail at once instead
 * of silently becoming live.
 */
export function ctFixtureCapability(): RegistryCapability {
  if (CT_FIXTURE_CAPABILITY_DISPATCHABLE) {
    throw new TypeError(
      "The Connecticut fixture capability is not dispatchable and must not be made so here",
    );
  }
  return US_CT_BUSINESS_MASTER_PROJECTED;
}
