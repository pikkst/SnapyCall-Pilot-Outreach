// AI99 Phase 3b-B — the bounded organization discovery run.
//
// WHAT THIS IS. One pass of the pipeline the directive specifies: discover
// candidates, independently retrieve each candidate's record from the
// authoritative issuer, project it under the accepted field contracts,
// establish what identity the source can actually support, deduplicate
// deterministically, qualify under a versioned policy, and keep provenance for
// every accepted organization. It is a function over a call context. It writes
// nothing, persists nothing, and schedules nothing.
//
// WHY THE CANDIDATE SOURCE IS THE ISSUER'S OWN INDEX, AND NOT A PROVIDER.
//
// The directive's own boundary is that a model-generated company name or URL is
// not independent verification and that a search snippet is not evidence. It
// also forbids paid calls without separate approval, and every provider in this
// repository is paid. Both point the same way: the candidate list is the SEC's
// own company index, which is free, documented, robots-allowed, carries no
// personal data, and is published by the same issuer that serves the
// per-organization record. So a candidate name here is a source-cited fact from
// the start, and the per-organization request is a genuinely independent second
// retrieval of the same organization — not a model's guess being confirmed.
//
// A PROVIDER-SOURCED CANDIDATE IS SUPPORTED AND NOT USED. `discoverOrganizations`
// accepts a caller-supplied candidate list, so a Tavily or Gemini candidate can
// be fed in once that spending is separately approved. It would arrive as a
// CANDIDATE and face exactly the same independent retrieval, projection and
// qualification as any other, which is the point of the seam.
//
// WHAT IS DELIBERATELY ABSENT. No person, no mailbox, no email, no campaign, no
// persistence, no schema, no API route, no provider call, no spend. Discovering
// an organization authorizes none of those, and `organizationDiscoveryAuthorizesContact`
// is a constant false so the rule is testable.
import { validateCallContext } from "./b2b/registry-adapter.ts";
import {
  organizationOnlyInvocationPermitted,
  sourceInvocationRefusal,
} from "./b2b/registry-capability.ts";
import { canonicalDigest, contentDigest } from "./b2b/registry-canonical.ts";
import {
  emptyOrganizationRunState,
  mayPresentToReviewer,
  qualifyOrganization,
} from "./b2b/registry-organization-qualification.ts";
import {
  MAX_SEC_EDGAR_CANDIDATES,
  MAX_SEC_EDGAR_INDEX_BYTES,
  MAX_SEC_EDGAR_SUBMISSIONS_BYTES,
  SEC_EDGAR_INDEX_HOST,
  SEC_EDGAR_INDEX_PATH,
  SEC_EDGAR_SUBMISSIONS_HOST,
  parseSecEdgarCandidateIndex,
  parseSecEdgarOrganization,
  secEdgarSubmissionsPath,
  verifySecEdgarOrganization,
} from "./b2b/registry-sec-edgar.ts";
import {
  RegistryTransportError,
  authorizeRegistryRun,
  closeRegistryRun,
  fetchRegistryJson,
  retryClassOf,
} from "./b2b-registry-transport.js";

export const ORGANIZATION_DISCOVERY_VERSION = "b2b-organization-discovery-v1";
export const ORGANIZATION_RUN_DIGEST_DOMAIN = "b2b.organization.discovery-run";

/** The pilot ceiling. A run may ask for fewer and never for more. */
export const MAX_PILOT_ORGANIZATIONS = 20;

/**
 * Why a run, or one candidate inside it, produced nothing. Bounded and
 * allowlisted: a stage count may be logged, a source value may not.
 */
export const DISCOVERY_STAGE_FAILURES = Object.freeze([
  "SOURCE_NOT_INVOCABLE",
  "CANDIDATE_INDEX_UNREADABLE",
  "CANDIDATE_INDEX_EMPTY",
  "CANDIDATE_PATH_UNUSABLE",
  "RECORD_NOT_RETRIEVED",
  "RECORD_NOT_PROJECTED",
  "RECORD_DIGEST_UNVERIFIED",
  "REQUEST_BUDGET_EXHAUSTED",
]);

/**
 * The funnel, with every stage's own denominator.
 *
 * Named after the AI98 rule that an uninstrumented stage is `unknown` and never
 * zero: each of these is actually counted at the point it happens, so a
 * reviewer can see where a run lost organizations rather than inferring it from
 * the final number.
 */
function emptyFunnel() {
  return {
    candidatesOffered: 0,
    candidatesSkippedByIndex: 0,
    candidatesConsidered: 0,
    recordsRequested: 0,
    recordsRetrieved: 0,
    recordsProjected: 0,
    organizationsQualified: 0,
    organizationsReviewRequired: 0,
    organizationsRejected: 0,
    duplicatesCounted: 0,
    requestsIssued: 0,
  };
}

const countReason = (counts, code) => {
  counts[code] = (counts[code] ?? 0) + 1;
};

/**
 * The run's identity, for idempotency.
 *
 * Derived from the approval, the workspace, the source and the exact candidate
 * set, so the same request repeated is recognizably the same request. A caller
 * that retries a run can compare this digest instead of guessing whether a
 * second pass is a new run or a replay of one.
 */
export function organizationRunDigest({
  workspaceId, ownerId, approvalId, registerCode, capabilityVersion, candidateKeys,
}) {
  return canonicalDigest(ORGANIZATION_RUN_DIGEST_DOMAIN, [
    ORGANIZATION_DISCOVERY_VERSION,
    workspaceId, ownerId, approvalId, registerCode, capabilityVersion,
    contentDigest([...candidateKeys].join("\u0000")),
  ]);
}

/**
 * Fetch and read the candidate index.
 *
 * Separate from the run so a caller may supply candidates instead — the seam a
 * provider-sourced candidate list would arrive through.
 */
export async function fetchSecEdgarCandidates(run, limit, options = {}) {
  const response = await fetchRegistryJson(run, {
    host: SEC_EDGAR_INDEX_HOST,
    path: SEC_EDGAR_INDEX_PATH,
    maxBytes: MAX_SEC_EDGAR_INDEX_BYTES,
    ...options,
  });
  return parseSecEdgarCandidateIndex(response.payload, limit);
}

/**
 * Run one bounded organization discovery pass.
 *
 * Authorization first, and in this order: the call context must carry a
 * workspace, an owner, an approval, a lease token and a canonical observation
 * time; the source's own documented terms must permit invocation; and the
 * source must expose no personal data, because this is an organization-only
 * run. None of those is a feature flag, and a flag could not substitute for
 * any of them.
 */
export async function discoverOrganizations({
  ctx,
  capability,
  maxOrganizations = MAX_PILOT_ORGANIZATIONS,
  candidates = null,
  transportOptions = {},
}) {
  validateCallContext(ctx);

  const refusal = sourceInvocationRefusal(capability);
  if (refusal !== null) {
    return frozenResult({
      ok: false,
      failure: "SOURCE_NOT_INVOCABLE",
      refusal,
      funnel: emptyFunnel(),
      organizations: [],
      reasonCounts: {},
    });
  }
  if (!organizationOnlyInvocationPermitted(capability)) {
    return frozenResult({
      ok: false,
      failure: "SOURCE_NOT_INVOCABLE",
      refusal: "PERSONAL_DATA_EXPOSED_BY_SOURCE",
      funnel: emptyFunnel(),
      organizations: [],
      reasonCounts: {},
    });
  }

  const ceiling = Number.isInteger(maxOrganizations) && maxOrganizations > 0
    ? Math.min(maxOrganizations, MAX_PILOT_ORGANIZATIONS)
    : MAX_PILOT_ORGANIZATIONS;

  const funnel = emptyFunnel();
  const reasonCounts = {};
  const organizations = [];
  let runState = emptyOrganizationRunState();

  // One request for the index plus one per candidate, and never more: the
  // transport enforces this independently as the run's request budget.
  const run = authorizeRegistryRun({
    capability,
    declaredHosts: [SEC_EDGAR_INDEX_HOST, SEC_EDGAR_SUBMISSIONS_HOST],
    maxRequests: ceiling + 1,
    organizationOnly: true,
  });

  try {
    let candidateList = candidates;
    if (candidateList === null) {
      try {
        const index = await fetchSecEdgarCandidates(run, ceiling, transportOptions);
        candidateList = index.candidates;
        funnel.candidatesSkippedByIndex = index.skipped;
      } catch (error) {
        return frozenResult({
          ok: false,
          failure: error instanceof RegistryTransportError &&
            error.failure === "REQUEST_BUDGET_EXHAUSTED"
            ? "REQUEST_BUDGET_EXHAUSTED"
            : "CANDIDATE_INDEX_UNREADABLE",
          refusal: error instanceof RegistryTransportError ? error.failure : null,
          retryClass: error instanceof RegistryTransportError ? error.retryClass : "TERMINAL",
          funnel,
          organizations: [],
          reasonCounts,
        });
      }
    }
    funnel.candidatesOffered = candidateList.length;
    if (candidateList.length === 0) {
      return frozenResult({
        ok: false, failure: "CANDIDATE_INDEX_EMPTY", refusal: null,
        funnel, organizations: [], reasonCounts,
      });
    }

    for (const candidate of candidateList.slice(0, ceiling)) {
      funnel.candidatesConsidered += 1;
      const path = secEdgarSubmissionsPath(candidate.cik);
      if (path === null) {
        countReason(reasonCounts, "CANDIDATE_PATH_UNUSABLE");
        continue;
      }

      funnel.recordsRequested += 1;
      let response;
      try {
        response = await fetchRegistryJson(run, {
          host: SEC_EDGAR_SUBMISSIONS_HOST,
          path,
          maxBytes: MAX_SEC_EDGAR_SUBMISSIONS_BYTES,
          ...transportOptions,
        });
      } catch (error) {
        const failure = error instanceof RegistryTransportError
          ? error.failure : "CONNECTION_FAILED";
        countReason(reasonCounts, failure);
        // A spent request budget ends the run rather than being retried per
        // candidate: the bound is the authorization, not a transient condition.
        if (failure === "REQUEST_BUDGET_EXHAUSTED") break;
        // An ambiguous outcome is not replayed here. The caller decides, with
        // the retry class in hand.
        if (retryClassOf(failure) === "AMBIGUOUS") break;
        continue;
      }
      funnel.recordsRetrieved += 1;
      funnel.requestsIssued = response.requestsIssued;

      const projected = parseSecEdgarOrganization({
        payload: response.payload,
        capability,
        sourceLocator: response.sourceLocator,
        observedAt: response.observedAt,
        responseContentDigest: response.responseContentDigest,
        requestedCik: candidate.cik,
        payloadBytes: response.payloadBytes,
      });
      if (!projected.ok) {
        countReason(reasonCounts, projected.reason);
        continue;
      }
      funnel.recordsProjected += 1;
      const organization = projected.organization;

      // The digest is re-verified here rather than trusted from the projector,
      // so a qualification can never rest on an organization object that was
      // assembled or edited outside it.
      const digestVerified = verifySecEdgarOrganization(organization);

      const { qualification, state } = qualifyOrganization({
        registerCode: organization.registerCode,
        jurisdiction: organization.jurisdiction,
        // EDGAR issues no identity. Passing null is what caps this run at
        // supplementary evidence, and it is the honest value.
        registryIdentifier: null,
        referenceDigest: organization.reference.referenceDigest,
        organizationName: organization.organizationName.current.value,
        nameVerified: organization.organizationName.current.status === "VERIFIED_VALUE",
        sourceLocator: organization.retrieval.sourceLocator,
        observedAt: organization.retrieval.observedAt,
        responseContentDigest: organization.retrieval.responseContentDigest,
        evidenceDigest: organization.organizationDigest,
        evidenceDigestVerified: digestVerified,
      }, runState);
      runState = state;

      for (const reason of qualification.reasons) countReason(reasonCounts, reason);
      if (qualification.outcome === "REJECTED") funnel.organizationsRejected += 1;
      else if (qualification.outcome === "REVIEW_REQUIRED") funnel.organizationsReviewRequired += 1;
      else if (!qualification.duplicate) funnel.organizationsQualified += 1;
      if (qualification.duplicate) funnel.duplicatesCounted += 1;

      if (mayPresentToReviewer(qualification.outcome) && !qualification.duplicate) {
        organizations.push(Object.freeze({ organization, qualification }));
      }
    }

    return frozenResult({
      ok: true,
      failure: null,
      refusal: null,
      funnel,
      organizations,
      reasonCounts,
      runState: {
        qualified: runState.qualified,
        duplicates: runState.duplicates,
        rejected: runState.rejected,
        reviewRequired: runState.reviewRequired,
      },
    });
  } finally {
    // Released on completion, failure and abort alike, as the lease contract
    // requires. A thrown error must not leave a register leased.
    closeRegistryRun(run);
  }
}

function frozenResult(result) {
  return Object.freeze({
    discoveryVersion: ORGANIZATION_DISCOVERY_VERSION,
    ...result,
    funnel: Object.freeze({ ...result.funnel }),
    organizations: Object.freeze([...result.organizations]),
    reasonCounts: Object.freeze({ ...result.reasonCounts }),
  });
}

/**
 * The reviewer-facing projection of one accepted organization: exactly the
 * pilot fields the directive names, with every value the source could not
 * establish stated as unavailable or unresolved rather than omitted or guessed.
 */
export function pilotOrganizationView({ organization, qualification }) {
  const field = envelope => (envelope.current.status === "VERIFIED_VALUE"
    ? envelope.current.value
    : { unavailable: envelope.current.status });
  return Object.freeze({
    organizationName: field(organization.organizationName),
    jurisdiction: organization.jurisdiction,
    // Never the CIK. A supplementary reference is not a registry identifier,
    // and this is the field a reviewer would otherwise read as one.
    registryIdentifier: { unresolved: organization.registryIdentifierStatus },
    supplementaryReference: Object.freeze({
      kind: organization.reference.kind,
      value: organization.reference.normalizedValue,
      mayEstablishRegistryIdentity: organization.reference.mayEstablishRegistryIdentity,
    }),
    organizationType: field(organization.legalForm),
    registrationStatus: field(organization.entityStatus),
    registeredAddress: field(organization.registeredAddress),
    verifiedOfficialWebsite: { unavailable: "NOT_SUPPORTED_BY_SOURCE" },
    sourceUrl: organization.retrieval.sourceLocator,
    retrievedAt: organization.retrieval.observedAt,
    responseContentDigest: organization.retrieval.responseContentDigest,
    evidenceDigest: organization.organizationDigest,
    qualificationOutcome: qualification.outcome,
    qualificationPolicyVersion: qualification.policyVersion,
    registryIdentified: qualification.registryIdentified,
    deduplicationKey: qualification.dedupKey,
    duplicate: qualification.duplicate,
    stateOfIncorporationHint: organization.attributes.stateOfIncorporationValue,
  });
}
