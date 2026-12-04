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
//   - There is no "PRODUCTION_READY" readiness state in this phase, by
//     construction. §16.1 item 7 gates all registry personal-data processing
//     behind jurisdiction-specific legal review, and §16.1 item 1 blocks the UK
//     adapter outright. A catalogue entry cannot therefore claim production
//     usability; adding such a state is a separate reviewed decision.
//
// This module performs no I/O and holds no state.
import { canonicalDigest, comparableText, isCanonicalDate } from "./registry-canonical.ts";
import { type RegistryAccessChannel, isRegistryAccessChannel } from "./registry-field.ts";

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
 * How far an adapter may be used. No member asserts production readiness: in
 * Phase 3a every entry is either contract-only, legally blocked, or not
 * implementable on current official evidence.
 */
export const REGISTRY_ADAPTER_READINESS = Object.freeze([
  "OFFLINE_CONTRACT_ONLY",        // types and fixtures only; no live access authorized
  "BLOCKED_PENDING_LEGAL_REVIEW", // a named legal question must be answered first
  "NOT_A_SUITABLE_SOURCE",        // an interface exists but cannot satisfy our contracts
  "NOT_IMPLEMENTABLE",            // no documented machine interface exists for us
] as const);

export type RegistryAdapterReadiness = (typeof REGISTRY_ADAPTER_READINESS)[number];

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
  "legalRepresentatives",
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
  readonly contractRequired: boolean;
  readonly credentialKind: "NONE" | "API_KEY" | "USERNAME_PASSWORD" | "BEARER_TOKEN";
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
  readonly jurisdiction: string;
  readonly registerCode: string;
  readonly registerDisplayName: string;
  readonly operator: string;
  readonly channel: RegistryAccessChannel;
  readonly readiness: RegistryAdapterReadiness;
  /** Why it is not usable beyond offline contracts. Required, never empty. */
  readonly readinessReason: string;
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
  /** ISO-8601 calendar date of our last review of the operator's terms. */
  readonly lastTermsReviewAt: string;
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
 */
export function defineRegistryCapability(input: RegistryCapability): RegistryCapability {
  if (!input || typeof input !== "object") {
    throw new TypeError("A capability declaration object is required");
  }
  if (!CAPABILITY_VERSION.test(input.capabilityVersion ?? "")) {
    throw new TypeError("A lowercase versioned capability identifier is required");
  }
  if (!/^[A-Z]{2}$/.test(input.jurisdiction ?? "") || !REGISTER_CODE.test(input.registerCode ?? "")) {
    throw new TypeError("A jurisdiction and register code are required");
  }
  if (!isRegistryAccessChannel(input.channel)) {
    throw new TypeError("A known registry access channel is required");
  }
  if (!(REGISTRY_ADAPTER_READINESS as readonly string[]).includes(input.readiness)) {
    throw new TypeError("A known adapter readiness state is required");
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
  for (const flag of ["automatedAccessPermitted"] as const) {
    if (!isDocumentedFlag(input.access?.[flag])) {
      throw new TypeError(`access.${flag} must be true, false or "UNKNOWN"`);
    }
  }
  for (const flag of ["attributionRequired", "bulkUseRestricted", "marketingReusePermitted"] as const) {
    if (!isDocumentedFlag(input.licence?.[flag])) {
      throw new TypeError(`licence.${flag} must be true, false or "UNKNOWN"`);
    }
  }
  if (typeof input.access?.contractRequired !== "boolean" ||
      !["NONE", "API_KEY", "USERNAME_PASSWORD", "BEARER_TOKEN"].includes(input.access?.credentialKind)) {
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
  if (!isCanonicalDate(input.lastTermsReviewAt)) {
    throw new TypeError("lastTermsReviewAt must be a calendar date we actually reviewed");
  }
  if (!Array.isArray(input.supportedEntityTypes)) {
    throw new TypeError("supportedEntityTypes must be a list, possibly empty");
  }

  return Object.freeze({
    capabilityVersion: input.capabilityVersion,
    jurisdiction: input.jurisdiction,
    registerCode: input.registerCode,
    registerDisplayName: requireBoundedNote(input.registerDisplayName, "register display name", 120),
    operator: requireBoundedNote(input.operator, "operator name", 120),
    channel: input.channel,
    readiness: input.readiness,
    readinessReason: requireBoundedNote(input.readinessReason, "readiness reason"),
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
    capability.channel,
    capability.readiness,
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
