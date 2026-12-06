// AI99 Phase 3b-B — versioned organization qualification and deterministic
// deduplication.
//
// SOURCE-INDEPENDENT ON PURPOSE. This module knows nothing about EDGAR or
// Connecticut. It takes an organization that some adapter has already projected
// and answers two questions: what level of evidence does it carry, and have we
// already seen this organization in this run. Written this way so the
// Connecticut adapter needs no second qualifier when its access is authorized —
// only an entry carrying a registry identity instead of a reference.
//
// THE LEVELS ARE SEPARATE, AND THE SEPARATION IS THE CONTRACT.
//
// AGENTS.md §4.5 holds that SOURCE_HINT, QUALIFIED_EVIDENCE, CONTACT_ACCEPTED
// and SEND_ELIGIBLE are four different things. The organization side needs the
// same discipline, because the sources that are lawfully reachable today are
// not the sources that can establish an identity:
//
//   - QUALIFIED_ORGANIZATION_EVIDENCE requires an identity-bearing register. It
//     means a state- or nationally-issued identifier was observed, so the
//     organization can be filed under an `organizationRegistryKey` and merged
//     across runs.
//   - QUALIFIED_SUPPLEMENTARY_EVIDENCE is the ceiling for a source that issues
//     no identity. The name and the provenance are verified and the facts came
//     from the authoritative issuer, but there is no registry identifier, so the
//     organization is NOT a registry-identified organization and may never be
//     merged with one. A CIK is the case this exists for.
//   - REVIEW_REQUIRED is for ambiguity a machine must not resolve: two
//     references carrying the same organization name, or a duplicate whose
//     facts disagree with the first one seen.
//   - REJECTED is for missing or unusable evidence and broken provenance.
//
// Nothing here qualifies anything for sending. Discovering an organization is
// not permission to contact anyone at it, and this module has no notion of a
// person, a mailbox or a campaign.
//
// DETERMINISM. Two runs over the same inputs in the same order produce the same
// outcomes, the same duplicate verdicts and the same counters. The dedup key is
// derived, never supplied, and duplicates are COUNTED rather than hidden.
//
// This module performs no I/O and holds no state: a run's seen-set is a value
// the caller threads through.
import { canonicalDigest, comparisonKey, isSha256Hex } from "./registry-canonical.ts";

export const ORGANIZATION_QUALIFICATION_POLICY_VERSION =
  "b2b-organization-qualification-v1" as const;

export const ORGANIZATION_QUALIFICATION_OUTCOMES = Object.freeze([
  "QUALIFIED_ORGANIZATION_EVIDENCE",
  "QUALIFIED_SUPPLEMENTARY_EVIDENCE",
  "REVIEW_REQUIRED",
  "REJECTED",
] as const);

export type OrganizationQualificationOutcome =
  (typeof ORGANIZATION_QUALIFICATION_OUTCOMES)[number];

/**
 * The bounded reason vocabulary. Every reason is a code, never a value from a
 * source, so a run's reason counts can be logged and audited without putting
 * an organization name, a locator or a payload into a log (AGENTS.md §4.6).
 */
export const ORGANIZATION_QUALIFICATION_REASONS = Object.freeze([
  "NAME_NOT_VERIFIED",
  "JURISDICTION_UNKNOWN",
  "PROVENANCE_INCOMPLETE",
  "EVIDENCE_DIGEST_UNVERIFIED",
  "REGISTRY_IDENTITY_NOT_ESTABLISHED",
  "DUPLICATE_OF_EARLIER_IN_RUN",
  "DUPLICATE_WITH_CONFLICTING_EVIDENCE",
  "NAME_SHARED_WITH_ANOTHER_REFERENCE",
  "IDENTIFIER_CONFLICT",
] as const);

export type OrganizationQualificationReason =
  (typeof ORGANIZATION_QUALIFICATION_REASONS)[number];

export const ORGANIZATION_DEDUP_DOMAIN = "b2b.organization.dedup-key";

/**
 * What a qualifier needs from an organization, whatever adapter produced it.
 *
 * `registryIdentifier` is the identity-bearing identifier or `null`. `null` is
 * not a defect — it is the honest answer for a source that issues none — and it
 * is exactly what caps the outcome at supplementary evidence.
 */
export interface QualifiableOrganization {
  readonly registerCode: string;
  readonly jurisdiction: string;
  /** A state- or nationally-issued identifier, or null when the source issues none. */
  readonly registryIdentifier: string | null;
  /** The non-identity reference, when that is all the source can offer. */
  readonly referenceDigest: string | null;
  readonly organizationName: string | null;
  readonly nameVerified: boolean;
  readonly sourceLocator: string | null;
  readonly observedAt: string | null;
  readonly responseContentDigest: string | null;
  readonly evidenceDigest: string;
  readonly evidenceDigestVerified: boolean;
}

export interface OrganizationQualification {
  readonly policyVersion: typeof ORGANIZATION_QUALIFICATION_POLICY_VERSION;
  readonly outcome: OrganizationQualificationOutcome;
  readonly reasons: readonly OrganizationQualificationReason[];
  readonly dedupKey: string;
  readonly duplicate: boolean;
  /** True only for QUALIFIED_ORGANIZATION_EVIDENCE: a mergeable registry identity. */
  readonly registryIdentified: boolean;
}

/**
 * The deduplication key.
 *
 * Derived from the identity axis the source can actually establish: the
 * register plus its issued identifier where one exists, and the register plus
 * the reference digest where it does not. The two never collide, because the
 * axis is part of the preimage — so an EDGAR reference can never deduplicate
 * against a state registry record, which is the same refusal
 * `mayEstablishRegistryIdentity: false` makes at the identity layer.
 *
 * Deliberately NOT derived from the organization name. Two organizations may
 * share a name, and one organization may be renamed, so a name-keyed dedup
 * would both merge distinct organizations and split one.
 */
export function organizationDedupKey(organization: QualifiableOrganization): string {
  const identifier = organization.registryIdentifier;
  if (typeof identifier === "string" && identifier.length > 0) {
    return canonicalDigest(ORGANIZATION_DEDUP_DOMAIN, [
      "REGISTRY_IDENTITY", organization.registerCode, identifier,
    ]);
  }
  return canonicalDigest(ORGANIZATION_DEDUP_DOMAIN, [
    "SUPPLEMENTARY_REFERENCE", organization.registerCode,
    organization.referenceDigest ?? "",
  ]);
}

/** A run's accumulated view. A value the caller threads through; never global. */
export interface OrganizationRunState {
  readonly seen: ReadonlyMap<string, { readonly evidenceDigest: string; readonly nameKey: string }>;
  readonly nameKeys: ReadonlyMap<string, string>;
  readonly qualified: number;
  readonly duplicates: number;
  readonly rejected: number;
  readonly reviewRequired: number;
}

export function emptyOrganizationRunState(): OrganizationRunState {
  return Object.freeze({
    seen: new Map(),
    nameKeys: new Map(),
    qualified: 0,
    duplicates: 0,
    rejected: 0,
    reviewRequired: 0,
  });
}

/**
 * Qualify one organization against a run's state, returning the verdict and the
 * next state. Pure: the same inputs always produce the same pair.
 */
export function qualifyOrganization(
  organization: QualifiableOrganization,
  state: OrganizationRunState = emptyOrganizationRunState(),
): { readonly qualification: OrganizationQualification; readonly state: OrganizationRunState } {
  const reasons: OrganizationQualificationReason[] = [];
  const dedupKey = organizationDedupKey(organization);
  const nameKey = typeof organization.organizationName === "string"
    ? comparisonKey(organization.organizationName)
    : "";

  // --- evidence that must be present at all --------------------------------
  if (!organization.nameVerified || nameKey === "") reasons.push("NAME_NOT_VERIFIED");
  if (typeof organization.jurisdiction !== "string" || organization.jurisdiction.length === 0) {
    reasons.push("JURISDICTION_UNKNOWN");
  }
  if (typeof organization.sourceLocator !== "string" ||
      !organization.sourceLocator.startsWith("https://") ||
      typeof organization.observedAt !== "string" || organization.observedAt.length === 0 ||
      !isSha256Hex(organization.responseContentDigest)) {
    // Provenance is not decoration: without a locator, a time and a digest over
    // the bytes read, the organization cannot be re-derived or audited at all.
    reasons.push("PROVENANCE_INCOMPLETE");
  }
  if (!organization.evidenceDigestVerified || !isSha256Hex(organization.evidenceDigest)) {
    reasons.push("EVIDENCE_DIGEST_UNVERIFIED");
  }

  const fatal = reasons.length > 0;

  // --- duplication, counted and never hidden -------------------------------
  const earlier = state.seen.get(dedupKey);
  const duplicate = earlier !== undefined;
  if (duplicate) {
    reasons.push(earlier.evidenceDigest === organization.evidenceDigest
      ? "DUPLICATE_OF_EARLIER_IN_RUN"
      // The same organization observed twice with different evidence is not a
      // duplicate to drop: one of the two observations is wrong, or the source
      // changed mid-run, and a machine must not pick.
      : "DUPLICATE_WITH_CONFLICTING_EVIDENCE");
  }

  // --- ambiguity across organizations --------------------------------------
  const nameHolder = nameKey === "" ? undefined : state.nameKeys.get(nameKey);
  const nameCollision = nameHolder !== undefined && nameHolder !== dedupKey;
  if (nameCollision) reasons.push("NAME_SHARED_WITH_ANOTHER_REFERENCE");

  // --- the identity ceiling ------------------------------------------------
  const registryIdentified = typeof organization.registryIdentifier === "string" &&
    organization.registryIdentifier.length > 0;
  if (!registryIdentified) reasons.push("REGISTRY_IDENTITY_NOT_ESTABLISHED");

  let outcome: OrganizationQualificationOutcome;
  if (fatal) {
    outcome = "REJECTED";
  } else if (duplicate &&
      reasons.includes("DUPLICATE_WITH_CONFLICTING_EVIDENCE")) {
    outcome = "REVIEW_REQUIRED";
  } else if (nameCollision) {
    outcome = "REVIEW_REQUIRED";
  } else if (duplicate) {
    // An exact re-observation is a duplicate, not a finding. It is counted and
    // contributes nothing further to the run.
    outcome = registryIdentified
      ? "QUALIFIED_ORGANIZATION_EVIDENCE"
      : "QUALIFIED_SUPPLEMENTARY_EVIDENCE";
  } else {
    outcome = registryIdentified
      ? "QUALIFIED_ORGANIZATION_EVIDENCE"
      : "QUALIFIED_SUPPLEMENTARY_EVIDENCE";
  }

  const qualification: OrganizationQualification = Object.freeze({
    policyVersion: ORGANIZATION_QUALIFICATION_POLICY_VERSION,
    outcome,
    reasons: Object.freeze([...reasons]),
    dedupKey,
    duplicate,
    registryIdentified: outcome === "QUALIFIED_ORGANIZATION_EVIDENCE",
  });

  // --- the next state ------------------------------------------------------
  const seen = new Map(state.seen);
  const nameKeys = new Map(state.nameKeys);
  if (outcome !== "REJECTED" && !duplicate) {
    seen.set(dedupKey, { evidenceDigest: organization.evidenceDigest, nameKey });
    if (nameKey !== "" && !nameKeys.has(nameKey)) nameKeys.set(nameKey, dedupKey);
  }
  return {
    qualification,
    state: Object.freeze({
      seen,
      nameKeys,
      qualified: state.qualified +
        (outcome === "QUALIFIED_ORGANIZATION_EVIDENCE" ||
          outcome === "QUALIFIED_SUPPLEMENTARY_EVIDENCE" ? (duplicate ? 0 : 1) : 0),
      duplicates: state.duplicates + (duplicate ? 1 : 0),
      rejected: state.rejected + (outcome === "REJECTED" ? 1 : 0),
      reviewRequired: state.reviewRequired + (outcome === "REVIEW_REQUIRED" ? 1 : 0),
    }),
  };
}

/**
 * Whether an outcome may be presented to a reviewer as a discovered
 * organization. Both qualified levels may; neither authorizes contacting
 * anyone, and the caller must still carry the level forward so that
 * supplementary evidence is never displayed as a registry-identified
 * organization.
 */
export function mayPresentToReviewer(outcome: OrganizationQualificationOutcome): boolean {
  return outcome === "QUALIFIED_ORGANIZATION_EVIDENCE" ||
    outcome === "QUALIFIED_SUPPLEMENTARY_EVIDENCE";
}

/**
 * Constant false. Discovering an organization never authorizes contacting
 * anyone at it: acceptance and sending are separate decisions with their own
 * approval and legal controls. Exists so the prohibition is testable rather
 * than only documented.
 */
export function organizationDiscoveryAuthorizesContact(): false {
  return false;
}
