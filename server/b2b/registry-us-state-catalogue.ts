// The fifty-state US registry capability catalogue.
//
// The accepted architecture (Phase 2R §17, proposal §13, ADR §8) makes the
// United States the primary market and each of the fifty states a distinct
// subnational jurisdiction with its own business-entity register. This module
// is the structural consequence of that decision: exactly one catalogue entry
// per state, so that no state is silently absent and no state is silently
// implied to be covered.
//
// Every entry starts fail-closed at NOT_ASSESSED, and nothing here is a data
// sheet:
//
//   - No agency name, no official URL, no API or bulk availability, no fee, no
//     term, no rate limit, no field support, no freshness mode and no access
//     permission is stated for any state. All of those are null or UNKNOWN,
//     and `defineRegistryCapability` enforces that for NOT_ASSESSED rather
//     than trusting this file.
//   - `registerCode` is a register SLOT identifier of our own
//     (`US_<ST>_STATE_REGISTER`), not a claim about which agency runs the
//     register or how many registers a state has. A state that turns out to
//     expose more than one register gets additional codes.
//   - A row is not an adapter. Fifty rows are fifty open questions, and the
//     coverage lifecycle is the only thing that says otherwise. IMPLEMENTED
//     and LIVE_VERIFIED cannot be declared in Phase 3a at all.
//
// Filling a row in requires reading that state's own official source and
// recording the provenance URL and review date on the entry. That work is the
// separate official-source feasibility matrix, which this phase does not do.
//
// The District of Columbia and the territories are deliberately NOT here: they
// are outside the fifty-state scope and are modelled as future extensions in
// `registry-jurisdiction.ts`. SEC EDGAR is likewise not here: it is a
// supplementary disclosure source in its own family and is never counted as
// coverage of any state.
//
// This module performs no I/O and holds no state.
import {
  type RegistryCapability,
  defineRegistryCapability,
} from "./registry-capability.ts";
import {
  type UsStateCode,
  US_STATE_CODES,
  US_STATE_NAMES,
  usStateJurisdictionCode,
  usStateRegisterCode,
} from "./registry-jurisdiction.ts";

export const US_STATE_CAPABILITY_VERSION = "us-state-register-capability-v1";
const ADAPTER_POLICY_VERSION = "b2b-registry-adapter-policy-v1";

/** The number of distinct state jurisdictions the accepted architecture names. */
export const US_STATE_COUNT = 50;

/**
 * Build the fail-closed entry for one state.
 *
 * The only state-specific values are the jurisdiction code, the register slot
 * code and the state's name inside the coverage reason. Everything a real
 * assessment would establish stays unknown.
 */
export function unassessedUsStateCapability(state: UsStateCode): RegistryCapability {
  const name = US_STATE_NAMES[state];
  return defineRegistryCapability({
    capabilityVersion: US_STATE_CAPABILITY_VERSION,
    jurisdiction: usStateJurisdictionCode(state),
    registerCode: usStateRegisterCode(state),
    sourceFamily: "STATE_BUSINESS_REGISTRY",
    registerDisplayName: null,
    issuingAgencyName: null,
    officialSourceUrl: null,
    channel: "UNKNOWN",
    coverage: "NOT_ASSESSED",
    coverageReason:
      `No official ${name} business-entity register source has been verified. The issuing ` +
      "agency, official URL, access terms, fields, freshness and permission are unknown and " +
      "must be established from that state's own documentation before anything is claimed.",
    legalRepresentativeCharacterizationSupported: "UNKNOWN",
    supportedEntityTypes: [],
    search: {
      byRegistryIdentifier: "UNKNOWN",
      byOrganizationName: "UNKNOWN",
      byCriteria: "UNKNOWN",
      byRepresentativeName: "UNKNOWN",
    },
    fields: {},
    access: {
      contractRequired: "UNKNOWN",
      credentialKind: "UNKNOWN",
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
      `No ${name} official register source has been verified; this row is an open question.`,
      "No adapter, transport or credential exists for this state.",
      "Whether automated access is permitted at all is unknown and must not be assumed.",
      "Formation in this state and foreign qualification elsewhere remain separate records.",
    ],
    lastTermsReviewAt: null,
    adapterPolicyVersion: ADAPTER_POLICY_VERSION,
  });
}

/**
 * Exactly one entry per state, in the frozen state-code order.
 *
 * The length assertion runs at module load: a state dropped from or duplicated
 * in `US_STATE_CODES` fails every import of this module rather than quietly
 * shrinking the catalogue.
 */
export const US_STATE_CAPABILITIES: readonly RegistryCapability[] = Object.freeze(
  US_STATE_CODES.map(state => unassessedUsStateCapability(state)),
);

const distinctJurisdictions = new Set(US_STATE_CAPABILITIES.map(entry => entry.jurisdiction));
const distinctRegisters = new Set(US_STATE_CAPABILITIES.map(entry => entry.registerCode));
if (US_STATE_CAPABILITIES.length !== US_STATE_COUNT ||
    distinctJurisdictions.size !== US_STATE_COUNT ||
    distinctRegisters.size !== US_STATE_COUNT) {
  throw new Error(
    "The US state catalogue must hold exactly 50 distinct state jurisdictions and register slots",
  );
}

/** The entry for one state, or null for anything that is not one of the fifty. */
export function findUsStateCapability(state: unknown): RegistryCapability | null {
  if (typeof state !== "string") return null;
  return US_STATE_CAPABILITIES.find(
    entry => entry.jurisdiction === `US-${state}`,
  ) ?? null;
}

/** States whose official source has not been verified. Currently all fifty. */
export function unassessedUsStates(): readonly string[] {
  return Object.freeze(
    US_STATE_CAPABILITIES
      .filter(entry => entry.coverage === "NOT_ASSESSED")
      .map(entry => entry.jurisdiction),
  );
}
