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
  fetchRegistryJson,
  releaseRegisterLease,
  resolveRegisterLease,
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
  "LEASE_NOT_HELD",
  "RUN_NOT_AUTHORIZED",
  "RUN_ABORTED",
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
    // Index rows that were perfectly usable and simply did not match the
    // caller's query. Kept apart from `candidatesSkippedByIndex`, which means
    // the row itself was unreadable: a narrow search must not be reportable as
    // a degraded index.
    candidatesFilteredByQuery: 0,
    candidatesConsidered: 0,
    recordsRequested: 0,
    recordsRetrieved: 0,
    recordsProjected: 0,
    organizationsQualified: 0,
    organizationsReviewRequired: 0,
    organizationsRejected: 0,
    duplicatesCounted: 0,
    // THREE counters, because one was misleading. A single document costs two
    // HTTP GETs: the access-policy read and the document itself. Reporting only
    // the documents understated what the source actually saw by half, which is
    // the number that matters for a rate limit, an audit and any later cost
    // accounting. `httpRequestsIssued` is the real traffic and is the one the
    // run's request budget is measured in.
    policyRequestsIssued: 0,
    dataRequestsIssued: 0,
    httpRequestsIssued: 0,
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
  // The narrowing that chose those candidates, where there was one. Part of the
  // run's identity because two runs over the same index that asked different
  // questions are not the same run, even when the index was identical.
  queryDigest = null,
}) {
  return canonicalDigest(ORGANIZATION_RUN_DIGEST_DOMAIN, [
    ORGANIZATION_DISCOVERY_VERSION,
    workspaceId, ownerId, approvalId, registerCode, capabilityVersion,
    typeof queryDigest === "string" ? queryDigest : null,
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
  const { selects = null, ...transport } = options;
  const response = await fetchRegistryJson(run, {
    host: SEC_EDGAR_INDEX_HOST,
    path: SEC_EDGAR_INDEX_PATH,
    maxBytes: MAX_SEC_EDGAR_INDEX_BYTES,
    ...transport,
  });
  return parseSecEdgarCandidateIndex(response.payload, limit, { selects });
}

/**
 * Read the lease token a context presents, WITHOUT validating the context.
 *
 * Deliberately the narrowest possible read. Full validation has to happen
 * inside the run's ownership-protected block — a context that fails validation
 * must not be able to throw past the release of a lease the caller already
 * holds — so something has to get at the token before validation, and that
 * something must be incapable of throwing or of accepting anything. Hence:
 * one optional property, a string or nothing, and a property getter that
 * misbehaves is treated as presenting no token at all.
 *
 * This is an inspection, not a trust decision. The token it returns still has
 * to resolve to a live lease this process issued for this exact capability
 * before anything is accepted.
 */
function presentedLeaseToken(ctx) {
  if (typeof ctx !== "object" || ctx === null) return null;
  try {
    const token = ctx.registerLeaseToken;
    return typeof token === "string" ? token : null;
  } catch {
    return null;
  }
}

/**
 * Run one bounded organization discovery pass.
 *
 * Authorization first, and in this order: the call context must carry a
 * workspace, an owner, an approval, a lease token and a canonical observation
 * time; the source's own documented terms must permit invocation; the source
 * must expose no personal data, because this is an organization-only run; and
 * the context's lease token must name a LIVE lease that `issueRegisterLease`
 * minted in this process for this register and contract version. None of those
 * is a feature flag, and a flag could not substitute for any of them.
 *
 * ON THE LEASE, AND WHY IT IS NOT MINTED HERE. A run that issued its own lease
 * and then ignored the token the call context carried would make that token
 * prove nothing: any string of the right shape would pass. So the caller issues
 * the lease server-side, puts that exact token in its call context, and this
 * function resolves it; an unknown, released, or foreign-register token ends
 * the run before a socket exists. Resolving the token also transfers the
 * lease's release to this run, which releases it exactly once on every exit
 * path — completion, failure, a rejected context and abort alike.
 *
 * ORDER OF EVENTS, since it is load-bearing. The context is inspected for a
 * token; the token must resolve to a live lease for this exact capability, or
 * the run refuses and releases NOTHING, because it owns nothing — a foreign or
 * unknown lease is never touched. Only then is ownership accepted, and only
 * then does anything that can fail begin. A context that presents no resolvable
 * token is therefore refused with `LEASE_NOT_HELD` rather than a thrown
 * validation error; with a lease in hand, a malformed context throws exactly as
 * it always did.
 */
export async function discoverOrganizations({
  ctx,
  capability,
  maxOrganizations = MAX_PILOT_ORGANIZATIONS,
  candidates = null,
  // An optional narrowing predicate over the index row's own published name.
  // It selects which of the issuer's candidates a run retrieves and can do
  // nothing else: it cannot add a candidate, cannot alter one, and is applied
  // only to the index read. A caller-supplied `candidates` list is NOT filtered
  // by it, because that list did not come from the index and the caller has
  // already decided what it contains.
  selectsCandidate = null,
  transportOptions = {},
}) {
  // THE LEASE IS RESOLVED FIRST — before the context is validated, before the
  // source refusals, before everything — and the reason is ownership rather
  // than security. Resolving the token transfers the lease's release to this
  // run, and every path below it is inside the one try/finally that performs
  // that release. Anything that returns or throws BEFORE the transfer leaves
  // the issuer holding a lease with no signal that it may let go, and because
  // the lease is keyed by register plus contract identity, the register then
  // stays occupied for the life of the process.
  //
  // That is why `validateCallContext()` is no longer the first statement: a
  // caller holding a perfectly good lease but passing a malformed context —
  // no workspace, no approval, a non-canonical `observedAt`, no AbortSignal —
  // would have thrown straight past the release and blocked the register.
  // Validation is still mandatory and still precedes every source access; it
  // simply happens one step later, inside the protected block.
  //
  // Resolving opens nothing: it is a map lookup against leases this process
  // issued. The context is only INSPECTED here, never trusted.
  const lease = resolveRegisterLease(capability, presentedLeaseToken(ctx));
  if (lease === null) {
    // No transfer happened, so nothing is released here. A token that names
    // another register's live lease, or a lease this run has no claim to, is
    // left strictly alone: this function never releases a foreign lease.
    return frozenResult({
      ok: false,
      failure: "LEASE_NOT_HELD",
      refusal: "REGISTER_LEASE_NOT_LIVE",
      retryClass: "TERMINAL",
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

  // Stamped onto every result, so what the run reports is what the lease
  // actually counted rather than what the last response happened to carry.
  const finish = result => frozenResult({
    ...result,
    funnel: {
      ...result.funnel,
      policyRequestsIssued: lease.policyRequestsIssued,
      dataRequestsIssued: lease.dataRequestsIssued,
      httpRequestsIssued: lease.httpRequestsIssued,
    },
  });

  try {
    // Full validation, inside the ownership-protected block: a workspace, an
    // owner, an approval, a well-formed lease token, a canonical observation
    // time and an AbortSignal. It still throws — a malformed context is a
    // caller error, not a run outcome — but the lease is released on the way
    // out now, so one bad call no longer costs the register.
    validateCallContext(ctx);

    const refusal = sourceInvocationRefusal(capability);
    if (refusal !== null) {
      return finish({
        ok: false, failure: "SOURCE_NOT_INVOCABLE", refusal, retryClass: "TERMINAL",
        funnel, organizations: [], reasonCounts,
      });
    }
    if (!organizationOnlyInvocationPermitted(capability)) {
      return finish({
        ok: false, failure: "SOURCE_NOT_INVOCABLE",
        refusal: "PERSONAL_DATA_EXPOSED_BY_SOURCE", retryClass: "TERMINAL",
        funnel, organizations: [], reasonCounts,
      });
    }

    // A run cancelled before it began makes no request at all.
    if (ctx.signal.aborted) {
      return finish({
        ok: false, failure: "RUN_ABORTED", refusal: null, retryClass: "TERMINAL",
        funnel, organizations: [], reasonCounts,
      });
    }

    // The budget is in HTTP requests, not documents: two GETs per document —
    // the access-policy read and the document — for the index plus one per
    // candidate. The transport enforces it independently and counts both.
    let run;
    try {
      run = authorizeRegistryRun({
        capability,
        declaredHosts: [SEC_EDGAR_INDEX_HOST, SEC_EDGAR_SUBMISSIONS_HOST],
        maxHttpRequests: (ceiling + 1) * 2,
        leaseToken: ctx.registerLeaseToken,
        organizationOnly: true,
      });
    } catch (error) {
      if (!(error instanceof RegistryTransportError)) throw error;
      return finish({
        ok: false,
        failure: DISCOVERY_STAGE_FAILURES.includes(error.failure)
          ? error.failure : "RUN_NOT_AUTHORIZED",
        refusal: error.failure,
        retryClass: error.retryClass,
        funnel, organizations: [], reasonCounts,
      });
    }

    // Every transport call carries the call context's signal, so a
    // cancellation reaches the socket instead of being noticed only after the
    // response.
    //
    // `transportOptions` is a TEST DEPENDENCY seam — the DNS resolver, the
    // request function, the clock — and it is deliberately not a way to supply
    // authorization. A `signal` passed there is dropped rather than merged:
    // spreading it last would have let a caller substitute a signal that never
    // aborts for the one the run is cancelled through, which would silently
    // undo the cancellation path. `ctx.signal` is applied last and is the only
    // signal the transport ever sees.
    const transportDependencies = { ...transportOptions };
    delete transportDependencies.signal;
    const transport = { ...transportDependencies, signal: ctx.signal };
    // The predicate is deliberately NOT spread from `transportOptions`: the
    // dependency seam injects a clock and a socket, and a caller must not be
    // able to smuggle candidate selection in through it.
    const selects = typeof selectsCandidate === "function" ? selectsCandidate : null;
    let candidateList = candidates;
    if (candidateList === null) {
      try {
        const index = await fetchSecEdgarCandidates(run, ceiling, { ...transport, selects });
        candidateList = index.candidates;
        funnel.candidatesSkippedByIndex = index.skipped;
        funnel.candidatesFilteredByQuery = index.filtered;
      } catch (error) {
        const failure = error instanceof RegistryTransportError
          ? error.failure : null;
        return finish({
          ok: false,
          failure: failure === "REQUEST_BUDGET_EXHAUSTED" ? "REQUEST_BUDGET_EXHAUSTED"
            : failure === "ABORTED" ? "RUN_ABORTED"
              : "CANDIDATE_INDEX_UNREADABLE",
          refusal: failure,
          retryClass: error instanceof RegistryTransportError ? error.retryClass : "TERMINAL",
          funnel,
          organizations: [],
          reasonCounts,
        });
      }
    }
    funnel.candidatesOffered = candidateList.length;
    if (candidateList.length === 0) {
      return finish({
        ok: false, failure: "CANDIDATE_INDEX_EMPTY", refusal: null,
        funnel, organizations: [], reasonCounts,
      });
    }

    // Set when the run was cancelled rather than finished, by the loop's own
    // check or by the transport refusing a request mid-flight.
    let abortRefusal = null;

    for (const candidate of candidateList.slice(0, ceiling)) {
      // Checked per candidate, not only per request: a cancellation during
      // projection, qualification or pacing must stop the next retrieval
      // instead of letting the run walk the whole list.
      if (ctx.signal.aborted) {
        abortRefusal = "ABORTED_BETWEEN_CANDIDATES";
        break;
      }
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
          ...transport,
        });
      } catch (error) {
        const failure = error instanceof RegistryTransportError
          ? error.failure : "CONNECTION_FAILED";
        countReason(reasonCounts, failure);
        // A spent request budget ends the run rather than being retried per
        // candidate: the bound is the authorization, not a transient condition.
        if (failure === "REQUEST_BUDGET_EXHAUSTED") break;
        // A cancelled request ends the run as cancelled, and is never replayed:
        // an aborted request may or may not have reached the source.
        if (failure === "ABORTED") { abortRefusal = "ABORTED_DURING_REQUEST"; break; }
        // Any other ambiguous outcome is not replayed here either. The caller
        // decides, with the retry class in hand.
        if (retryClassOf(failure) === "AMBIGUOUS") break;
        continue;
      }
      funnel.recordsRetrieved += 1;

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

    if (abortRefusal !== null) {
      // A cancelled run is not a completed run. The stage counts stay, so the
      // cancellation is auditable, but no organization is handed back: nothing
      // persisted these and a partial list must not be read as a result.
      return finish({
        ok: false, failure: "RUN_ABORTED", refusal: abortRefusal,
        retryClass: "AMBIGUOUS",
        funnel, organizations: [], reasonCounts,
      });
    }

    return finish({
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
    // The ONLY release on any path past the transfer: completion, a refused
    // source, an organization-only refusal, a refused authorization, an
    // unreadable index, a cancellation and a thrown error all arrive here, and
    // `releaseRegisterLease` is a no-op on a lease already released, so it is
    // exactly once. The lease released is the one this run accepted and never
    // another.
    releaseRegisterLease(lease);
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
