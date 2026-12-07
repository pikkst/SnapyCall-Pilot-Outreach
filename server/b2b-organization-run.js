// AI99 B2B workspace — executing one campaign's bounded discovery run.
//
// THE SEAM BETWEEN A REQUEST AND A SOURCE. `b2b-organization-discovery.js` is a
// function over a call context: it fetches, projects, qualifies and returns, and
// persists nothing. `b2b-organization-campaign.js` is the database contract: it
// claims, fences and commits, and reaches no network. This module is the only
// place the two meet, and it is small on purpose — if a reviewer wants to know
// what an HTTP request to the B2B API can actually cause, it is this file.
//
// WHAT IT DOES, IN ORDER, AND WHY THE ORDER IS THE DESIGN.
//
//   1. Claim the campaign inside a transaction that has already locked the
//      membership. Nothing reaches a source before the database agrees this
//      attempt owns the campaign — so a revoked member, a settled campaign and
//      a run already in flight all stop here, before a socket exists.
//   2. Issue the REGISTER lease server-side, and only then build the call
//      context that carries its token. The discovery run resolves that token
//      against the lease this process issued; a made-up string gets no run.
//   3. Run the bounded discovery, with a deadline-bound AbortSignal so a
//      wedged source cannot hold an HTTP handler open indefinitely.
//   4. Commit the outcome in a second transaction, fenced on the campaign lease
//      token, so a stale attempt writes nothing.
//
// TWO LEASES, AND THEY ARE NOT THE SAME THING. The CAMPAIGN lease fences one
// attempt against the campaign row, in the database, across processes. The
// REGISTER lease serializes access to one source's documented rate limit, in
// this process. A run needs both, and conflating them would mean either two
// attempts hitting the source at once or one campaign blocking a register for
// the life of the process.
//
// NO SPEND, EVER. The only source this slice may invoke documents a price of
// zero, and the capability gate refuses any source whose price is not a
// documented zero. There is no budget reservation here because there is nothing
// to reserve — and if that ever changes, the gate refuses the source rather
// than letting this module discover a cost it never accounted for.
import { randomUUID } from "node:crypto";
import {
  discoverOrganizations,
  organizationRunDigest,
} from "./b2b-organization-discovery.js";
import { issueRegisterLease, releaseRegisterLease } from "./b2b-registry-transport.js";
import {
  normalizeOrganizationQuery,
  organizationQueryPredicate,
} from "./b2b/registry-organization-query.ts";
import {
  B2B_SOURCE,
  abandonB2bCampaignRun,
  b2bRunStatus,
  claimB2bCampaignRun,
  commitB2bCampaignRun,
} from "./b2b-organization-campaign.js";
import { lockActiveWorkspaceMembership } from "./workspace-access.js";

/**
 * Wall-clock ceiling for one attempt, comfortably inside the campaign lease so
 * an attempt cannot outlive its own claim. Eight bounded HTTP requests paced at
 * the source's documented rate need a fraction of this; the bound exists for
 * the case where the source stops answering.
 */
export const B2B_RUN_DEADLINE_MS = 60_000;

/** Why an attempt did not run. Bounded codes a route maps to a status. */
export const B2B_RUN_REFUSALS = Object.freeze([
  "MEMBERSHIP_REVOKED",
  "CAMPAIGN_NOT_FOUND",
  "RUN_IN_FLIGHT",
  "ATTEMPTS_EXHAUSTED",
  "REGISTER_BUSY",
  "LEASE_NOT_HELD",
  // The stored query no longer normalizes to the digest it was stored with,
  // which means the query contract changed under a saved campaign. Refuse
  // rather than run a different search than the one the partner approved.
  "QUERY_CONTRACT_CHANGED",
]);

/**
 * Execute one attempt of one campaign.
 *
 * `db` is the Prisma client, not a transaction: this function opens two short
 * transactions around a network run that must not be inside either. Holding a
 * database transaction open across bounded HTTP requests to a third party would
 * pin a connection and a row lock for the length of someone else's latency.
 *
 * `transportOptions` is a TEST DEPENDENCY seam — a DNS resolver, a request
 * function, a clock — and is threaded to the discovery run, which drops any
 * `signal` passed through it. It is not a way to supply authorization.
 */
export async function executeB2bCampaignRun({
  db,
  campaignId,
  workspaceId,
  ownerId,
  capability = B2B_SOURCE,
  transportOptions = {},
  deadlineMs = B2B_RUN_DEADLINE_MS,
  now = () => new Date(),
}) {
  const leaseToken = `b2b-run-${randomUUID()}`;
  const claim = await db.$transaction(async tx => {
    // The membership is re-locked here and not merely checked by the route:
    // revocation can commit between an authorization read and this write, and
    // a row lock held to commit is the only thing that serializes the two.
    if (!await lockActiveWorkspaceMembership(tx, { workspaceId, userId: ownerId })) {
      return { refusal: "MEMBERSHIP_REVOKED" };
    }
    const claimed = await claimB2bCampaignRun(tx, {
      campaignId, workspaceId, ownerId, leaseToken, now: now(),
    });
    if (!claimed.found) return { refusal: "CAMPAIGN_NOT_FOUND" };
    if (claimed.terminal) return { terminal: true, status: claimed.status };
    if (claimed.inFlight) return { refusal: "RUN_IN_FLIGHT" };
    if (claimed.exhausted) return { refusal: "ATTEMPTS_EXHAUSTED" };
    return { claimed };
  });
  if (claim.refusal || claim.terminal) return claim;

  const campaign = claim.claimed.campaign;
  // The stored query is re-normalized through the live contract and checked
  // against the digest it was stored with. A campaign is replayed as the search
  // it was created as, or not at all: if a later contract revision folded text
  // differently, running it anyway would quietly answer a different question
  // and attach the result to the partner's original request.
  const normalized = normalizeOrganizationQuery(campaign.queryText);
  if (!normalized.ok || normalized.query.queryDigest !== campaign.queryDigest) {
    await db.$transaction(tx => abandonB2bCampaignRun(tx, {
      campaignId, workspaceId, ownerId, leaseToken, now: now(),
    }));
    return { refusal: "QUERY_CONTRACT_CHANGED" };
  }

  // Issued AFTER the claim, so a campaign that was never going to run does not
  // occupy the register even briefly.
  const registerLease = issueRegisterLease(capability);
  if (registerLease === null) {
    // The register is already held by another run in this process. Hand the
    // campaign back rather than queueing behind it: the caller is an HTTP
    // request and the partner is waiting.
    await db.$transaction(tx => abandonB2bCampaignRun(tx, {
      campaignId, workspaceId, ownerId, leaseToken, now: now(),
    }));
    return { refusal: "REGISTER_BUSY" };
  }

  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), Math.max(1_000, deadlineMs));
  let result = null;
  let threw = null;
  try {
    result = await discoverOrganizations({
      ctx: {
        workspaceId,
        ownerId,
        // The campaign row IS the approval envelope for this run: it is
        // immutable in its criteria, it carries the authorized ceiling, and it
        // is what the attempt was claimed against.
        approvalId: campaign.id,
        registerLeaseToken: registerLease.token,
        observedAt: new Date(now().getTime()).toISOString(),
        signal: controller.signal,
      },
      capability,
      maxOrganizations: campaign.maxOrganizations,
      // What the partner typed decides which of the issuer's index rows are
      // retrieved. It narrows and cannot do anything else.
      selectsCandidate: organizationQueryPredicate(normalized.query),
      transportOptions,
    });
  } catch (error) {
    threw = error;
  } finally {
    clearTimeout(deadline);
    // The discovery run releases the lease on every one of its own exit paths;
    // this is the belt-and-braces release for the case where it never started.
    releaseRegisterLease(registerLease);
  }

  if (threw !== null) {
    // An attempt that threw has an unknown upstream effect. It is recorded as
    // ambiguous with no organizations rather than as a failure, and it is never
    // replayed automatically.
    await db.$transaction(tx => abandonB2bCampaignRun(tx, {
      campaignId, workspaceId, ownerId, leaseToken, now: now(),
    }));
    throw threw;
  }

  const status = b2bRunStatus(result, campaign.maxOrganizations);
  const runDigest = organizationRunDigest({
    workspaceId,
    ownerId,
    approvalId: campaign.id,
    registerCode: capability.registerCode,
    capabilityVersion: capability.capabilityVersion,
    queryDigest: campaign.queryDigest,
    candidateKeys: (result.organizations ?? [])
      .map(entry => entry.qualification.dedupKey),
  });
  const committed = await db.$transaction(tx => commitB2bCampaignRun(tx, {
    campaignId, workspaceId, ownerId, leaseToken, status,
    result: { ...result, runDigest }, now: now(),
  }));
  if (!committed.committed) return { refusal: "LEASE_NOT_HELD" };
  return { ran: true, status, campaign: committed.campaign, result };
}
