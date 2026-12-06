// Slice 3 — versioned registry capability catalogue types.
//
// Phase 2R §16.2 correction 1: capability state is NOT observation state. What
// an adapter is able to retrieve, and what one register answered about one
// organization at one moment, are different questions with different
// vocabularies. `FieldStatus` (VERIFIED_VALUE, VERIFIED_EMPTY, …) therefore
// never appears in a capability; capabilities use `CapabilitySupport`
// (SUPPORTED, NOT_SUPPORTED, CONDITIONAL, UNKNOWN) exclusively. The two unions
// share no member name, so a mix-up is a type error rather than a plausible
// value.
//
// Two further properties are deliberate:
//
//   - UNKNOWN is a first-class member. Phase 2R left several questions open
//     (the UK API data-reuse licence, EE charging above the documented daily
//     ceiling, exact field nullability). Those must stay UNKNOWN rather than
//     being optimistically recorded as supported.
//   - Coverage uses the accepted lifecycle vocabulary from §17.5:
//     NOT_ASSESSED, DOCUMENTATION_VERIFIED, ACCESS_RESTRICTED,
//     CONTRACT_REQUIRED, IMPLEMENTABLE, IMPLEMENTED, LIVE_VERIFIED,
//     NOT_SUPPORTED. The last two cannot be declared in Phase 3a at all: no
//     adapter is implemented and nothing is live, so `defineRegistryCapability`
//     refuses them. A catalogue row is never evidence of live coverage.
//   - NOT_ASSESSED is fail-closed and strictly so: an unassessed entry may not
//     name an agency, a URL, a price, a limit, a term, a licence, a field or a
//     freshness mode, and may not declare any search operation. That is what
//     keeps fifty state rows from becoming fifty invented data sheets.
//
// This module performs no I/O and holds no state.
import { canonicalDigest, comparableText, isCanonicalDate } from "./registry-canonical.ts";
import { type RegistryAccessChannel, isRegistryAccessChannel } from "./registry-field.ts";
import {
  type RegistrySourceFamily,
  isJurisdictionCode,
  isRegistrySourceFamily,
} from "./registry-jurisdiction.ts";

/** Capability vocabulary. Shares no member with FieldStatus, by design. */
export const CAPABILITY_SUPPORT_STATES = Object.freeze([
  "SUPPORTED",      // documented and retrievable through this channel
  "NOT_SUPPORTED",  // the register/channel does not carry it at all
  "CONDITIONAL",    // retrievable only under a stated condition (contract, scope)
  "UNKNOWN",        // not established from official documentation; never assumed
] as const);

export type CapabilitySupport = (typeof CAPABILITY_SUPPORT_STATES)[number];

export function isCapabilitySupport(value: unknown): value is CapabilitySupport {
  return typeof value === "string" &&
    (CAPABILITY_SUPPORT_STATES as readonly string[]).includes(value);
}

/**
 * The accepted coverage lifecycle (§17.5). It answers "how far has this source
 * actually been taken", and it is the only coverage vocabulary: a row in the
 * catalogue is not an adapter, and an adapter is not live coverage.
 */
export const COVERAGE_LIFECYCLE_STATES = Object.freeze([
  "NOT_ASSESSED",           // no official source verified; everything UNKNOWN
  "DOCUMENTATION_VERIFIED", // official documentation read; no adapter exists
  "ACCESS_RESTRICTED",      // a named access or licence question blocks use
  "CONTRACT_REQUIRED",      // lawful automated access needs a signed agreement
  "IMPLEMENTABLE",          // verified, lawful and testable; not yet built
  "IMPLEMENTED",            // an adapter exists (not reachable in Phase 3a)
  "LIVE_VERIFIED",          // verified against the live source (not in Phase 3a)
  "NOT_SUPPORTED",          // no usable source for us on current evidence
] as const);

export type CoverageLifecycleState = (typeof COVERAGE_LIFECYCLE_STATES)[number];

/** States that assert a built or live adapter. Unreachable in this phase. */
export const COVERAGE_STATES_REQUIRING_RUNTIME: readonly CoverageLifecycleState[] = Object.freeze([
  "IMPLEMENTED", "LIVE_VERIFIED",
]);

export function isCoverageLifecycleState(value: unknown): value is CoverageLifecycleState {
  return typeof value === "string" &&
    (COVERAGE_LIFECYCLE_STATES as readonly string[]).includes(value);
}

/** True only for a state that claims live coverage of real records. */
export function coverageClaimsLiveSource(coverage: CoverageLifecycleState): boolean {
  return coverage === "LIVE_VERIFIED";
}

/** The field vocabulary a capability may speak about. */
export const REGISTRY_FIELD_KEYS = Object.freeze([
  "organizationName",
  "alternativeNames",
  "legalForm",
  "entityStatus",
  "registeredAddress",
  "activityClassification",
  "incorporationDate",
  "vatIdentifier",
  "organizationEmail",
  "organizationPhone",
  "declaredWebsite",
  "registeredPersons",
  "representationRights",
  "representativeEffectiveDates",
  "representativeNationalIdentityCode",
  "representativeDateOfBirth",
  "representativePersonEmail",
  "crossCompanyPersonIdentifier",
] as const);

export type RegistryFieldKey = (typeof REGISTRY_FIELD_KEYS)[number];

export function isRegistryFieldKey(value: unknown): value is RegistryFieldKey {
  return typeof value === "string" &&
    (REGISTRY_FIELD_KEYS as readonly string[]).includes(value);
}

/** A tri-state that must never silently collapse to false. */
export type DocumentedFlag = boolean | "UNKNOWN";

export function isDocumentedFlag(value: unknown): value is DocumentedFlag {
  return value === true || value === false || value === "UNKNOWN";
}

export interface RegistrySearchCapability {
  readonly byRegistryIdentifier: CapabilitySupport;
  readonly byOrganizationName: CapabilitySupport;
  /** Faceted or multi-criteria discovery, as opposed to an exact lookup. */
  readonly byCriteria: CapabilitySupport;
  /**
   * §16.2 correction 3: this is invocable only through the adapter's
   * `searchRepresentatives(RepresentativeSearchCriteria)` operation, which
   * exists precisely so that an advertised capability has a request contract.
   * An adapter that declares anything but NOT_SUPPORTED here must implement it.
   */
  readonly byRepresentativeName: CapabilitySupport;
}

export interface RegistryAccessPolicy {
  /**
   * Whether lawful automated access needs a signed agreement with the
   * operator. A tri-state, like every other legal/access fact here: an
   * unassessed source has read no terms, and `false` would assert the
   * negative fact that no contract is required. Only an explicit `true` or
   * `false` backed by official documentation is admissible.
   */
  readonly contractRequired: DocumentedFlag;
  readonly credentialKind: "NONE" | "API_KEY" | "USERNAME_PASSWORD" | "BEARER_TOKEN" | "UNKNOWN";
  readonly automatedAccessPermitted: DocumentedFlag;
  /** The operator statement that establishes the line above. Never inferred. */
  readonly automatedAccessSourceUrl: string | null;
  readonly maxRequestsPerWindow: number | null;
  readonly windowSeconds: number | null;
  readonly maxConcurrentRequests: number | null;
  readonly maxResponsesPerDay: number | null;
  /** 0 means documented as free. null means UNKNOWN, never assumed free. */
  readonly monetaryCostCentsPerCall: number | null;
  readonly penaltyExposureNote: string | null;
}

export interface RegistryLicencePolicy {
  /** null means UNKNOWN. An unknown licence is never treated as open. */
  readonly name: string | null;
  readonly url: string | null;
  readonly attributionRequired: DocumentedFlag;
  readonly bulkUseRestricted: DocumentedFlag;
  readonly marketingReusePermitted: DocumentedFlag;
}

export interface RegistryFreshnessPolicy {
  readonly mode: "REAL_TIME" | "DAILY_BATCH" | "PERIODIC" | "UNKNOWN";
  /** Drives the STALE observation status. null means we cannot judge staleness. */
  readonly maxAcceptableAgeSeconds: number | null;
}

export interface RegistryPersonalDataPolicy {
  readonly exposedFields: readonly RegistryFieldKey[];
  readonly retentionObligationNote: string | null;
  readonly deletionObligationNote: string | null;
}

export interface RegistryCapability {
  readonly capabilityVersion: string;
  /** ISO 3166-2 style. State-qualified for a US state register ("US-CA"). */
  readonly jurisdiction: string;
  /** The issuing register slot, a separate axis from the jurisdiction. */
  readonly registerCode: string;
  readonly sourceFamily: RegistrySourceFamily;
  /** Null while UNKNOWN. Never a placeholder name. */
  readonly registerDisplayName: string | null;
  /** The issuing agency, recorded separately. Null while UNKNOWN. */
  readonly issuingAgencyName: string | null;
  /** The official entity-search or documentation URL. Null while UNKNOWN. */
  readonly officialSourceUrl: string | null;
  readonly channel: RegistryAccessChannel;
  readonly coverage: CoverageLifecycleState;
  /** Why the source sits at that coverage state. Required, never empty. */
  readonly coverageReason: string;
  /**
   * Whether the source's own documentation characterizes a listed person as a
   * legal representative. "UNKNOWN" is not permission: the role contracts
   * refuse to derive legal authority from an officer or agent listing unless
   * this is explicitly true.
   */
  readonly legalRepresentativeCharacterizationSupported: DocumentedFlag;
  /** Entity types this register issues identifiers for, in its own vocabulary. */
  readonly supportedEntityTypes: readonly string[];
  readonly search: RegistrySearchCapability;
  /** Per-field support. A key absent from this map is NOT_SUPPORTED. */
  readonly fields: Readonly<Partial<Record<RegistryFieldKey, CapabilitySupport>>>;
  readonly access: RegistryAccessPolicy;
  readonly licence: RegistryLicencePolicy;
  readonly freshness: RegistryFreshnessPolicy;
  readonly personalData: RegistryPersonalDataPolicy;
  /** Honest coverage statement. Never implied, always written down. */
  readonly coverageLimitations: readonly string[];
  /**
   * The date we last reviewed this operator's own terms. Null means never
   * reviewed, which is only admissible while coverage is NOT_ASSESSED.
   */
  readonly lastTermsReviewAt: string | null;
  readonly adapterPolicyVersion: string;
}

const CAPABILITY_VERSION = /^[a-z][a-z0-9-]{4,63}$/;
const REGISTER_CODE = /^[A-Z][A-Z0-9_]{2,47}$/;

function requireBoundedNote(value: unknown, label: string, maxLength = 400): string {
  const text = comparableText(value, maxLength);
  if (text === null) throw new TypeError(`A bounded ${label} is required`);
  return text;
}

function requireOptionalCount(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100_000_000) {
    throw new TypeError(`${label} must be a non-negative integer or null`);
  }
  return value;
}

function requireOptionalHttpsUrl(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !value.startsWith("https://") || value.length > 2048) {
    throw new TypeError(`${label} must be an https URL or null`);
  }
  return value;
}

/**
 * Validate and freeze a capability declaration.
 *
 * Every tri-state and every documented limit must be stated explicitly: there
 * are no defaults, because a default would be an assumption about an operator's
 * terms that nobody reviewed.
 *
 * Two rules do the heavy lifting for the fifty-state catalogue:
 *   - IMPLEMENTED and LIVE_VERIFIED are refused outright in this phase.
 *   - NOT_ASSESSED is enforced, not merely declared: an unassessed entry cannot
 *     carry an agency, URL, review date, licence fact, limit, price, field
 *     support, freshness mode or search operation.
 */
export function defineRegistryCapability(input: RegistryCapability): RegistryCapability {
  if (!input || typeof input !== "object") {
    throw new TypeError("A capability declaration object is required");
  }
  if (!CAPABILITY_VERSION.test(input.capabilityVersion ?? "")) {
    throw new TypeError("A lowercase versioned capability identifier is required");
  }
  if (!isJurisdictionCode(input.jurisdiction) || !REGISTER_CODE.test(input.registerCode ?? "")) {
    throw new TypeError("A jurisdiction and register code are required");
  }
  if (!isRegistrySourceFamily(input.sourceFamily)) {
    throw new TypeError("A known registry source family is required");
  }
  if (!isRegistryAccessChannel(input.channel)) {
    throw new TypeError("A known registry access channel is required");
  }
  if (!isCoverageLifecycleState(input.coverage)) {
    throw new TypeError("A known coverage lifecycle state is required");
  }
  if (COVERAGE_STATES_REQUIRING_RUNTIME.includes(input.coverage)) {
    // Nothing is built and nothing is live in Phase 3a, so neither state can be
    // asserted here at all.
    throw new TypeError(`Coverage ${input.coverage} asserts a runtime adapter, which Phase 3a has none of`);
  }
  if (!isDocumentedFlag(input.legalRepresentativeCharacterizationSupported)) {
    throw new TypeError('legalRepresentativeCharacterizationSupported must be true, false or "UNKNOWN"');
  }
  for (const key of ["byRegistryIdentifier", "byOrganizationName", "byCriteria", "byRepresentativeName"] as const) {
    if (!isCapabilitySupport(input.search?.[key])) {
      throw new TypeError(`search.${key} must be a capability support state`);
    }
  }
  const fields: Partial<Record<RegistryFieldKey, CapabilitySupport>> = {};
  for (const [key, support] of Object.entries(input.fields ?? {})) {
    if (!isRegistryFieldKey(key)) throw new TypeError(`Unknown registry field key: ${key}`);
    if (!isCapabilitySupport(support)) {
      throw new TypeError(`Field ${key} must declare a capability support state`);
    }
    // A FieldStatus value here is exactly the §16.2 correction-1 mistake.
    fields[key] = support;
  }
  for (const flag of ["contractRequired", "automatedAccessPermitted"] as const) {
    if (!isDocumentedFlag(input.access?.[flag])) {
      throw new TypeError(`access.${flag} must be true, false or "UNKNOWN"`);
    }
  }
  for (const flag of ["attributionRequired", "bulkUseRestricted", "marketingReusePermitted"] as const) {
    if (!isDocumentedFlag(input.licence?.[flag])) {
      throw new TypeError(`licence.${flag} must be true, false or "UNKNOWN"`);
    }
  }
  if (!["NONE", "API_KEY", "USERNAME_PASSWORD", "BEARER_TOKEN", "UNKNOWN"].includes(input.access?.credentialKind)) {
    throw new TypeError("An access policy with contractRequired and credentialKind is required");
  }
  if (!["REAL_TIME", "DAILY_BATCH", "PERIODIC", "UNKNOWN"].includes(input.freshness?.mode)) {
    throw new TypeError("A documented freshness mode is required");
  }
  if (!Array.isArray(input.personalData?.exposedFields) ||
      !input.personalData.exposedFields.every(isRegistryFieldKey)) {
    throw new TypeError("personalData.exposedFields must list known registry field keys");
  }
  if (!Array.isArray(input.coverageLimitations) || input.coverageLimitations.length === 0) {
    // An empty list would be a silent claim of complete coverage.
    throw new TypeError("At least one explicit coverage limitation is required");
  }
  if (input.lastTermsReviewAt !== null && !isCanonicalDate(input.lastTermsReviewAt)) {
    throw new TypeError("lastTermsReviewAt must be a calendar date we actually reviewed, or null");
  }
  if (!Array.isArray(input.supportedEntityTypes)) {
    throw new TypeError("supportedEntityTypes must be a list, possibly empty");
  }

  if (input.coverage === "NOT_ASSESSED") {
    // Fail-closed, and checked rather than trusted. Each clause below is a fact
    // that could only come from an official source we have not read yet.
    if (input.lastTermsReviewAt !== null) {
      throw new TypeError("An unassessed source cannot carry a terms review date");
    }
    for (const key of ["registerDisplayName", "issuingAgencyName", "officialSourceUrl"] as const) {
      if (input[key] !== null) {
        throw new TypeError(`An unassessed source cannot name ${key}`);
      }
    }
    if (Object.values(fields).some(support => support !== "UNKNOWN")) {
      throw new TypeError("An unassessed source cannot declare field support");
    }
    if (Object.values(input.search).some(support => support !== "UNKNOWN")) {
      throw new TypeError("An unassessed source cannot declare a search operation");
    }
    if (input.access.automatedAccessPermitted !== "UNKNOWN" ||
        input.access.automatedAccessSourceUrl !== null ||
        // Not `false`: that would assert that no contract is required, which
        // is a fact about terms nobody has read.
        input.access.contractRequired !== "UNKNOWN" ||
        input.access.credentialKind !== "UNKNOWN" ||
        input.access.maxRequestsPerWindow !== null || input.access.windowSeconds !== null ||
        input.access.maxConcurrentRequests !== null || input.access.maxResponsesPerDay !== null ||
        input.access.monetaryCostCentsPerCall !== null) {
      throw new TypeError("An unassessed source cannot declare access facts");
    }
    if (input.licence.name !== null || input.licence.url !== null ||
        input.licence.attributionRequired !== "UNKNOWN" ||
        input.licence.bulkUseRestricted !== "UNKNOWN" ||
        input.licence.marketingReusePermitted !== "UNKNOWN") {
      throw new TypeError("An unassessed source cannot declare licence facts");
    }
    if (input.freshness.mode !== "UNKNOWN" || input.freshness.maxAcceptableAgeSeconds !== null) {
      throw new TypeError("An unassessed source cannot declare freshness");
    }
    if (input.legalRepresentativeCharacterizationSupported !== "UNKNOWN") {
      throw new TypeError("An unassessed source cannot characterize legal representation");
    }
    if (input.personalData.exposedFields.length > 0) {
      throw new TypeError("An unassessed source cannot declare exposed personal data");
    }
    if (input.supportedEntityTypes.length > 0) {
      throw new TypeError("An unassessed source cannot declare entity types");
    }
  } else if (input.lastTermsReviewAt === null) {
    throw new TypeError("An assessed source must record when its terms were reviewed");
  }

  return Object.freeze({
    capabilityVersion: input.capabilityVersion,
    jurisdiction: input.jurisdiction,
    registerCode: input.registerCode,
    sourceFamily: input.sourceFamily,
    registerDisplayName: input.registerDisplayName === null
      ? null : requireBoundedNote(input.registerDisplayName, "register display name", 120),
    issuingAgencyName: input.issuingAgencyName === null
      ? null : requireBoundedNote(input.issuingAgencyName, "issuing agency name", 160),
    officialSourceUrl: requireOptionalHttpsUrl(input.officialSourceUrl, "officialSourceUrl"),
    channel: input.channel,
    coverage: input.coverage,
    coverageReason: requireBoundedNote(input.coverageReason, "coverage reason"),
    legalRepresentativeCharacterizationSupported: input.legalRepresentativeCharacterizationSupported,
    supportedEntityTypes: Object.freeze([...input.supportedEntityTypes].map(
      type => requireBoundedNote(type, "entity type", 32),
    )),
    search: Object.freeze({ ...input.search }),
    fields: Object.freeze(fields),
    access: Object.freeze({
      contractRequired: input.access.contractRequired,
      credentialKind: input.access.credentialKind,
      automatedAccessPermitted: input.access.automatedAccessPermitted,
      automatedAccessSourceUrl: requireOptionalHttpsUrl(
        input.access.automatedAccessSourceUrl, "access.automatedAccessSourceUrl",
      ),
      maxRequestsPerWindow: requireOptionalCount(input.access.maxRequestsPerWindow, "access.maxRequestsPerWindow"),
      windowSeconds: requireOptionalCount(input.access.windowSeconds, "access.windowSeconds"),
      maxConcurrentRequests: requireOptionalCount(input.access.maxConcurrentRequests, "access.maxConcurrentRequests"),
      maxResponsesPerDay: requireOptionalCount(input.access.maxResponsesPerDay, "access.maxResponsesPerDay"),
      monetaryCostCentsPerCall: requireOptionalCount(
        input.access.monetaryCostCentsPerCall, "access.monetaryCostCentsPerCall",
      ),
      penaltyExposureNote: input.access.penaltyExposureNote === null
        ? null : requireBoundedNote(input.access.penaltyExposureNote, "penalty exposure note"),
    }),
    licence: Object.freeze({
      name: input.licence.name === null ? null : requireBoundedNote(input.licence.name, "licence name", 120),
      url: requireOptionalHttpsUrl(input.licence.url, "licence.url"),
      attributionRequired: input.licence.attributionRequired,
      bulkUseRestricted: input.licence.bulkUseRestricted,
      marketingReusePermitted: input.licence.marketingReusePermitted,
    }),
    freshness: Object.freeze({
      mode: input.freshness.mode,
      maxAcceptableAgeSeconds: requireOptionalCount(
        input.freshness.maxAcceptableAgeSeconds, "freshness.maxAcceptableAgeSeconds",
      ),
    }),
    personalData: Object.freeze({
      exposedFields: Object.freeze([...input.personalData.exposedFields]),
      retentionObligationNote: input.personalData.retentionObligationNote === null
        ? null : requireBoundedNote(input.personalData.retentionObligationNote, "retention note"),
      deletionObligationNote: input.personalData.deletionObligationNote === null
        ? null : requireBoundedNote(input.personalData.deletionObligationNote, "deletion note"),
    }),
    coverageLimitations: Object.freeze([...input.coverageLimitations].map(
      limitation => requireBoundedNote(limitation, "coverage limitation"),
    )),
    lastTermsReviewAt: input.lastTermsReviewAt,
    adapterPolicyVersion: requireBoundedNote(input.adapterPolicyVersion, "adapter policy version", 64),
  });
}

/** A field key absent from the map is NOT_SUPPORTED, never UNKNOWN. */
export function fieldSupport(
  capability: RegistryCapability,
  fieldKey: RegistryFieldKey,
): CapabilitySupport {
  return capability.fields[fieldKey] ?? "NOT_SUPPORTED";
}

/** True only for SUPPORTED. CONDITIONAL and UNKNOWN both require a decision. */
export function isUnconditionallySupported(
  capability: RegistryCapability,
  fieldKey: RegistryFieldKey,
): boolean {
  return fieldSupport(capability, fieldKey) === "SUPPORTED";
}

/**
 * Whether live access to this register is permitted on current documentation.
 * Only an explicit `true` with a cited operator statement qualifies: UNKNOWN is
 * never permission, and nothing in Phase 3a is live regardless of the answer.
 */
export function liveAccessDocumentedAsPermitted(capability: RegistryCapability): boolean {
  return capability.access.automatedAccessPermitted === true &&
    capability.access.automatedAccessSourceUrl !== null;
}

/**
 * Whether anything about this source may be invoked or described as supported.
 * An unassessed source answers false to every question, so a fifty-row
 * catalogue cannot be read as fifty usable sources.
 */
export function isAssessed(capability: RegistryCapability): boolean {
  return capability.coverage !== "NOT_ASSESSED";
}

/**
 * The coverage states that are themselves a refusal: a named access, licence
 * or contract question blocks use, or there is no usable source at all.
 */
export const COVERAGE_STATES_BLOCKING_INVOCATION: readonly CoverageLifecycleState[] =
  Object.freeze(["NOT_ASSESSED", "ACCESS_RESTRICTED", "CONTRACT_REQUIRED", "NOT_SUPPORTED"]);

/**
 * The bounded reasons a source may not be invoked, so a refusal can be counted
 * and logged without naming a host, a URL or a payload.
 */
export const SOURCE_INVOCATION_REFUSALS = Object.freeze([
  "COVERAGE_BLOCKS_INVOCATION",
  "AUTOMATED_ACCESS_NOT_DOCUMENTED",
  "CONTRACT_REQUIREMENT_NOT_RESOLVED",
  "CREDENTIAL_REQUIRED",
  "PRICE_NOT_DOCUMENTED_AS_FREE",
] as const);

export type SourceInvocationRefusal = (typeof SOURCE_INVOCATION_REFUSALS)[number];

/**
 * Why this source may not be invoked, or `null` when every access condition is
 * satisfied.
 *
 * Phase 3a returned a flat `false` here with the note that this "states the
 * rule a transport would have to satisfy". Phase 3b-B is where a transport
 * exists, so the rule is now written out and evaluated. Every condition is a
 * DOCUMENTED fact about the operator's own terms, and every tri-state resolves
 * against invocation:
 *
 *   - an unassessed source has read no terms, and a source whose coverage is
 *     itself an access, licence or contract refusal stays refused;
 *   - `automatedAccessPermitted` must be an explicit `true` WITH the operator
 *     statement that establishes it — UNKNOWN is never permission;
 *   - `contractRequired` must be an explicit `false`; UNKNOWN is not "no";
 *   - `credentialKind` must be NONE, because this project holds no registry
 *     credential and is not authorized to create one;
 *   - the price must be a documented `0`. `null` means UNKNOWN, and an unknown
 *     price is a possible charge, so it cannot be spent without an approval
 *     envelope this function cannot see.
 *
 * What it deliberately does NOT decide: whether a run is authorized, budgeted,
 * leased, paced or organization-only. Those are the transport's and the
 * orchestrator's, and an authorized run must satisfy all of them as well.
 */
export function sourceInvocationRefusal(
  capability: RegistryCapability,
): SourceInvocationRefusal | null {
  if (!capability || typeof capability !== "object") return "COVERAGE_BLOCKS_INVOCATION";
  if (COVERAGE_STATES_BLOCKING_INVOCATION.includes(capability.coverage)) {
    return "COVERAGE_BLOCKS_INVOCATION";
  }
  if (!liveAccessDocumentedAsPermitted(capability)) return "AUTOMATED_ACCESS_NOT_DOCUMENTED";
  if (capability.access.contractRequired !== false) return "CONTRACT_REQUIREMENT_NOT_RESOLVED";
  if (capability.access.credentialKind !== "NONE") return "CREDENTIAL_REQUIRED";
  if (capability.access.monetaryCostCentsPerCall !== 0) return "PRICE_NOT_DOCUMENTED_AS_FREE";
  return null;
}

export function mayInvokeSource(capability: RegistryCapability): boolean {
  return sourceInvocationRefusal(capability) === null;
}

/**
 * The additional condition an ORGANIZATION-ONLY run imposes: the source must
 * document no personal-data field exposure at all.
 *
 * Separate from `mayInvokeSource` on purpose. Access legality and data
 * minimisation are different questions, and a source can be lawfully
 * invocable while carrying registry personal data that this phase is not
 * authorized to process — the Estonian open-data files are exactly that case.
 * Keeping them apart means neither answer can be mistaken for the other.
 */
export function organizationOnlyInvocationPermitted(capability: RegistryCapability): boolean {
  return mayInvokeSource(capability) &&
    Array.isArray(capability.personalData?.exposedFields) &&
    capability.personalData.exposedFields.length === 0;
}

/** True only where the source's own documentation characterizes legal representation. */
export function supportsLegalRepresentativeCharacterization(capability: RegistryCapability): boolean {
  return capability.legalRepresentativeCharacterizationSupported === true;
}

export type FreshnessVerdict = "FRESH" | "STALE" | "UNKNOWN";

/**
 * Derive the freshness verdict that drives the STALE observation status, from
 * the register's own as-of time. Without a declared maximum age, the answer is
 * UNKNOWN: we do not invent a staleness threshold for someone else's register.
 */
export function freshnessVerdict(
  capability: RegistryCapability,
  registerAsOf: string | null,
  now: string,
): FreshnessVerdict {
  const maxAge = capability.freshness.maxAcceptableAgeSeconds;
  if (maxAge === null || registerAsOf === null) return "UNKNOWN";
  const asOf = Date.parse(registerAsOf);
  const at = Date.parse(now);
  if (!Number.isFinite(asOf) || !Number.isFinite(at)) return "UNKNOWN";
  // A register claiming to be current in the future is not evidence of freshness.
  if (asOf > at) return "UNKNOWN";
  return (at - asOf) / 1000 > maxAge ? "STALE" : "FRESH";
}

export const CAPABILITY_DIGEST_DOMAIN = "b2b.registry.capability";

/**
 * Digest over the whole declaration, so a capability edit that was not
 * accompanied by a version bump is detectable in review and in tests.
 */
export function capabilityDigest(capability: RegistryCapability): string {
  return canonicalDigest(CAPABILITY_DIGEST_DOMAIN, [
    capability.capabilityVersion,
    capability.adapterPolicyVersion,
    capability.jurisdiction,
    capability.registerCode,
    capability.sourceFamily,
    capability.channel,
    capability.coverage,
    capability.issuingAgencyName,
    capability.officialSourceUrl,
    String(capability.legalRepresentativeCharacterizationSupported),
    JSON.stringify(capability.search),
    // Sorted, so object key order cannot change the digest.
    JSON.stringify(Object.entries(capability.fields).sort(([a], [b]) => (a < b ? -1 : 1))),
    JSON.stringify(capability.access),
    JSON.stringify(capability.licence),
    JSON.stringify(capability.freshness),
    JSON.stringify(capability.personalData),
    JSON.stringify(capability.coverageLimitations),
    capability.lastTermsReviewAt,
  ]);
}
