// Stage handoff for a single upfront, bounded and explicitly authorized
// discovery -> email-triage -> person-source research workflow.
// All paid calls remain delegated to existing ledger/lease-fenced workers.
// This controller never creates Candidates or enables email sending.
import { lockActiveWorkspaceMembership } from "./workspace-access.js";
import { approveEmailTriage } from "./research-email-triage-worker.js";
import { enqueuePersonSourceJobs } from "./research-person-source-queue.js";
import { approvePersonSourceResearch } from "./research-person-source-approval.js";
import { summarizeQualifiedEmailEvidence } from "./research-qualified-evidence.js";
import { requireResearchPriceEnvelope } from "./research-price-policy.js";
import { createNextSourceCycle, eligibleUnattemptedContinuationSource,
  validateContinuationProviderPrice, MAX_SOURCE_CYCLES }
  from "./research-person-source-cycles.js";
import { personSourceFingerprint } from "./research-person-source-queue.js";
import { personSourceJobSnapshot } from "./research-person-source-approval.js";

const ACTIVE_STAGES = new Set([
  "DISCOVERY", "EMAIL_TRIAGE", "SOURCE_PREPARE", "SOURCE_RUNNING",
]);
const TERMINAL_CAMPAIGN = new Set(["COMPLETED", "PARTIAL"]);
const MAX_OBSERVATIONS = 250;

export async function transitionFullRunStage(db, scope, {
  from, to, code, now = new Date(),
}) {
  if (!ACTIVE_STAGES.has(from) || typeof to !== "string" ||
      !Number.isFinite(now.getTime())) {
    throw new TypeError("A valid source-stage transition is required");
  }
  return db.$transaction(async tx => {
    if (!await lockActiveWorkspaceMembership(tx, {
      workspaceId: scope.workspaceId, userId: scope.ownerId,
    })) return { status: "BLOCKED", code: "WORKSPACE_ACCESS_REVOKED" };
    const campaign = await tx.$queryRaw`
      SELECT "id" FROM "ResearchCampaign"
      WHERE "id" = ${scope.campaignId}
        AND "workspaceId" = ${scope.workspaceId}
        AND "ownerId" = ${scope.ownerId} FOR UPDATE`;
    if (campaign.length !== 1) {
      return { status: "BLOCKED", code: "CAMPAIGN_NOT_FOUND" };
    }
    const current = await tx.researchFullRun.findUnique({
      where: { campaignId: scope.campaignId },
    });
    if (!current || current.workspaceId !== scope.workspaceId ||
        current.ownerId !== scope.ownerId) {
      return { status: "BLOCKED", code: "FULL_RUN_NOT_FOUND" };
    }
    if (current.status !== from) {
      return { status: "UNCHANGED", code: "FULL_RUN_STAGE_ALREADY_CHANGED" };
    }
    if (current.expiresAt <= now && !["PARTIAL", "NEEDS_REVIEW"].includes(to)) {
      to = "NEEDS_REVIEW";
      code = "FULL_RUN_APPROVAL_EXPIRED";
    }
    const updated = await tx.researchFullRun.updateMany({
      where: { id: current.id, campaignId: scope.campaignId,
        workspaceId: scope.workspaceId, ownerId: scope.ownerId,
        status: from },
      data: { status: to, lastCode: code },
    });
    if (updated.count !== 1) {
      return { status: "UNCHANGED", code: "FULL_RUN_STAGE_RACE" };
    }
    // A reconciliation stop must also revoke a public-inspection approval
    // that a concurrent tick granted from a stale stage. tickEmailTriage and
    // claimEmailTriageObservation only act on a RUNNING campaign, so pausing
    // here stops every further page fetch. Reuses the fencing
    // stopApprovedCampaignRun performs, under the same campaign row lock.
    //
    // Pause unconditionally, whatever is in flight: gating this on a CHECKING
    // count would leave the campaign RUNNING and let the next claim start a
    // new fetch as soon as that lease settled. An inspection already leased
    // is NOT cancelled: its CHECKING row, lease token and leaseUntil are
    // untouched, so finishEmailTriageObservation still refuses the commit
    // (STOPPED_OR_REVOKED) and the existing expiry/reconciliation path
    // (LEASE_REVIEW_REQUIRED) remains the only way it resolves. No replay.
    //
    // Scoped to the reconciliation stop: every other transition keeps its
    // existing return shape and audit metadata unchanged.
    const reviewStop = to === "NEEDS_REVIEW";
    let inspectionPaused = 0;
    if (reviewStop) {
      const fenced = await tx.researchCampaign.updateMany({
        where: { id: scope.campaignId, workspaceId: scope.workspaceId,
          ownerId: scope.ownerId, emailTriageStatus: "RUNNING" },
        data: { emailTriageStatus: "PAUSED" },
      });
      inspectionPaused = fenced.count;
    }
    await tx.auditEvent.create({ data: {
      actorId: scope.ownerId, entityId: scope.campaignId,
      action: "research.full-run.stage.changed",
      metadata: { workspaceId: scope.workspaceId,
        priorStage: from, stage: to, code,
        ...(reviewStop ? { inspectionPaused } : {}),
        paidReplay: false, contactCreated: false, sendingEnabled: false },
    } });
    return { status: to, code,
      ...(reviewStop ? { inspectionPaused } : {}) };
  });
}

// Count verified, non-colliding, named public email EVIDENCE, not observations.
// These are still not approved contacts or eligible outreach recipients.
export async function qualifiedFullRunProgress(db, scope) {
  const count = await db.researchCampaignObservation.count({
    where: { campaignId: scope.campaignId },
  });
  if (count > MAX_OBSERVATIONS) {
    return { reliable: false, qualifiedEvidence: 0,
      code: "QUALIFIED_EVIDENCE_SNAPSHOT_LIMIT" };
  }
  const rows = await db.researchCampaignObservation.findMany({
    where: { campaignId: scope.campaignId }, take: MAX_OBSERVATIONS + 1,
    select: { name: true, category: true, citationUrl: true,
      groundingStatus: true, groundingResolvedUrl: true,
      groundingProvenance: true, personSourceUrl: true,
      personSourceProvenance: true, personSourceVerifiedAt: true,
      emailTriageStatus: true, emailTriageCode: true,
      emailTriageEmail: true, emailTriageDigest: true, emailTriageAt: true },
  });
  if (rows.length !== count) return { reliable: false,
    qualifiedEvidence: 0, code: "QUALIFIED_EVIDENCE_SNAPSHOT_CHANGED" };
  const result = summarizeQualifiedEmailEvidence(rows);
  return { reliable: result.countReliable,
    qualifiedEvidence: result.qualifiedEvidence,
    code: result.countReliable ? "QUALIFIED_EVIDENCE_COUNTED" :
      "QUALIFIED_EVIDENCE_SNAPSHOT_UNRELIABLE" };
}

// A target reached while source searches are still authorized must STOP
// future paid claims in the SAME campaign-locked transaction as the full-run
// completion. An already leased call may settle but can never be replayed.
export async function stopFullRunSourceAtGoal(db, scope) {
  return db.$transaction(async tx => {
    if (!await lockActiveWorkspaceMembership(tx, {
      workspaceId: scope.workspaceId, userId: scope.ownerId,
    })) return { status: "BLOCKED", code: "WORKSPACE_ACCESS_REVOKED" };
    const campaigns = await tx.$queryRaw`
      SELECT "id" FROM "ResearchCampaign" WHERE "id" = ${scope.campaignId}
        AND "workspaceId" = ${scope.workspaceId}
        AND "ownerId" = ${scope.ownerId} FOR UPDATE`;
    if (campaigns.length !== 1) {
      return { status: "BLOCKED", code: "CAMPAIGN_NOT_FOUND" };
    }
    return stopFullRunSourceAtGoalLocked(tx, scope);
  });
}

// Internal transaction helper: membership and campaign row are already locked.
async function stopFullRunSourceAtGoalLocked(tx, scope) {
  const full = await tx.researchFullRun.findUnique({
    where: { campaignId: scope.campaignId },
  });
  if (!full || full.status !== "SOURCE_RUNNING" ||
      full.workspaceId !== scope.workspaceId ||
      full.ownerId !== scope.ownerId) {
    return { status: "UNCHANGED", code: "FULL_RUN_STAGE_ALREADY_CHANGED" };
  }
  const source = await tx.researchPersonSourceApproval.findUnique({
    where: { campaignId: scope.campaignId },
  });
  if (!source || source.workspaceId !== scope.workspaceId ||
      source.ownerId !== scope.ownerId ||
      source.model !== full.model || source.provider !== full.provider ||
      source.priceVersion !== full.priceVersion ||
      !["APPROVED", "RUNNING", "COMPLETED", "PARTIAL_BUDGET",
        "TARGET_REACHED"].includes(source.status)) {
    return { status: "BLOCKED", code: "SOURCE_APPROVAL_NEEDS_REVIEW" };
  }
  const uncertain = await tx.researchPersonSourceJob.count({
    where: { campaignId: scope.campaignId, OR: [
      { status: "PAUSED" },
      { status: "RUNNING", leaseUntil: { lte: new Date() } },
    ] },
  });
  if (uncertain) {
    return { status: "BLOCKED",
      code: "SOURCE_JOB_BILLING_RECONCILIATION_REQUIRED" };
  }
  const progress = await qualifiedFullRunProgress(tx, scope);
  if (!progress.reliable) return { status: "BLOCKED", code: progress.code };
  if (progress.qualifiedEvidence < full.targetQualifiedContacts) {
    return { status: "WAITING", code: "QUALIFIED_TARGET_NOT_REACHED" };
  }
  if (["APPROVED", "RUNNING"].includes(source.status)) {
    const stopped = await tx.researchPersonSourceApproval.updateMany({
      where: { id: source.id, campaignId: scope.campaignId,
        workspaceId: scope.workspaceId, ownerId: scope.ownerId,
        status: { in: ["APPROVED", "RUNNING"] } },
      data: { status: "TARGET_REACHED" },
    });
    if (stopped.count !== 1) throw new Error("SOURCE_STOP_CAS_CONFLICT");
  }
  // Stop active continuation-cycle dispatch in the same campaign lock.
  await tx.researchPersonSourceCycle.updateMany({
    where: { campaignId: scope.campaignId,
      workspaceId: scope.workspaceId, ownerId: scope.ownerId,
      status: { in: ["APPROVED", "RUNNING"] } },
    data: { status: "TARGET_REACHED" },
  });
  const finished = await tx.researchFullRun.updateMany({
    where: { id: full.id, campaignId: scope.campaignId,
      workspaceId: scope.workspaceId, ownerId: scope.ownerId,
      status: "SOURCE_RUNNING" },
    data: { status: "READY_FOR_REVIEW",
      lastCode: "QUALIFIED_TARGET_REACHED" },
  });
  if (finished.count !== 1) throw new Error("FULL_RUN_STOP_CAS_CONFLICT");
  await tx.auditEvent.create({ data: {
    actorId: scope.ownerId, entityId: scope.campaignId,
    action: "research.full-run.qualified-target.reached",
    metadata: { workspaceId: scope.workspaceId,
      qualifiedEvidence: progress.qualifiedEvidence,
      sourceNewPaidClaimsStopped: true,
      contactAccepted: false, sendingEnabled: false },
  } });
  return { status: "READY_FOR_REVIEW", code: "QUALIFIED_TARGET_REACHED",
    qualifiedEvidence: progress.qualifiedEvidence };
}

// Conservative zero-yield stop: end only future paid claims, never a
// previously leased or uncertain call. The campaign row lock serializes
// this decision with the owner-budget-fenced source claim transaction.
const ZERO_YIELD_MIN_SETTLED = 12;
const ZERO_YIELD_FINAL_CODES = new Set([
  "SOURCE_ALL_PAGES_UNAVAILABLE",
  "SOURCE_NO_NAMED_EMAIL_EVIDENCE",
  "SOURCE_NO_MATCHING_CITED_PROFILE",
  "SOURCE_MIXED_UNQUALIFIED",
  "NO_UNIQUE_DIRECT_SOURCE",
  "SOURCE_SELECTED_COLLISION",
]);
export async function stopFullRunSourceOnZeroYield(db, scope, {
  now = new Date(),
} = {}) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError("Valid source quality-stop clock required");
  }
  return db.$transaction(async tx => {
    if (!await lockActiveWorkspaceMembership(tx, {
      workspaceId: scope.workspaceId, userId: scope.ownerId,
    })) return { status: "BLOCKED", code: "WORKSPACE_ACCESS_REVOKED" };
    const campaigns = await tx.$queryRaw`
      SELECT "id" FROM "ResearchCampaign" WHERE "id" = ${scope.campaignId}
        AND "workspaceId" = ${scope.workspaceId}
        AND "ownerId" = ${scope.ownerId} FOR UPDATE`;
    if (campaigns.length !== 1) {
      return { status: "BLOCKED", code: "CAMPAIGN_NOT_FOUND" };
    }
    return stopFullRunSourceOnZeroYieldLocked(tx, scope, { now });
  });
}

// Internal transaction helper: membership and campaign row are already locked.
async function stopFullRunSourceOnZeroYieldLocked(tx, scope, { now }) {
  const full = await tx.researchFullRun.findUnique({
    where: { campaignId: scope.campaignId },
  });
  if (!full || full.status !== "SOURCE_RUNNING" ||
      full.workspaceId !== scope.workspaceId ||
      full.ownerId !== scope.ownerId) {
    return { status: "UNCHANGED", code: "FULL_RUN_STAGE_ALREADY_CHANGED" };
  }
  const source = await tx.researchPersonSourceApproval.findUnique({
    where: { campaignId: scope.campaignId },
  });
  if (!source || source.workspaceId !== scope.workspaceId ||
      source.ownerId !== scope.ownerId ||
      source.model !== full.model || source.provider !== full.provider ||
      source.priceVersion !== full.priceVersion ||
      !["APPROVED", "RUNNING", "COMPLETED", "PARTIAL_BUDGET"].includes(source.status)) {
    return { status: "WAITING", code: "SOURCE_APPROVAL_NOT_READY" };
  }
  if (!(full.expiresAt instanceof Date) || full.expiresAt <= now ||
      !(source.expiresAt instanceof Date) || source.expiresAt <= now) {
    return { status: "WAITING", code: "SOURCE_AUTHORIZATION_EXPIRED" };
  }
  const jobs = await tx.researchPersonSourceJob.findMany({
    where: { campaignId: scope.campaignId },
    select: { observationId: true, evidenceFingerprint: true, reason: true,
      cycleIndex: true, spendReservationId: true,
      status: true, attempts: true, proposedSourceUrl: true,
      lastErrorCode: true },
    take: MAX_OBSERVATIONS + 1,
  });
  if (jobs.length > MAX_OBSERVATIONS) {
    return { status: "BLOCKED", code: "SOURCE_JOB_SNAPSHOT_LIMIT" };
  }
  if (jobs.some(job => ["RUNNING", "PAUSED"].includes(job.status) ||
      (job.status === "COMPLETED" && job.proposedSourceUrl))) {
    return { status: "WAITING", code: "SOURCE_JOB_SETTLEMENT_PENDING" };
  }
  const settled = jobs.filter(job =>
    job.status === "COMPLETED" && job.attempts === 1 &&
    job.proposedSourceUrl == null &&
    ZERO_YIELD_FINAL_CODES.has(job.lastErrorCode)).length;
  if (settled < ZERO_YIELD_MIN_SETTLED) {
    return { status: "WAITING", code: "SOURCE_ZERO_YIELD_SAMPLE_INSUFFICIENT" };
  }
  const progress = await qualifiedFullRunProgress(tx, scope);
  if (!progress.reliable) return { status: "BLOCKED", code: progress.code };
  if (progress.qualifiedEvidence !== 0) {
    return { status: "WAITING", code: "SOURCE_HAS_QUALIFIED_EVIDENCE" };
  }
  // Existing pending/manual-review proof must not be silently discarded.
  if (jobs.some(job => !["QUEUED", "COMPLETED"].includes(job.status))) {
    return { status: "WAITING", code: "SOURCE_REVIEW_OR_RECONCILIATION_PENDING" };
  }
  // Evaluate the actual continuation contract, not merely QUEUED state.
  // Snapshot drift, stale identity and already-linked contacts cannot
  // justify claiming this stopped a future paid search.
  const queued = jobs.filter(job => job.status === "QUEUED" &&
    job.attempts === 0 && job.spendReservationId == null);
  const cycles = await tx.researchPersonSourceCycle.findMany({
    where: { campaignId: scope.campaignId },
    orderBy: { cycleIndex: "asc" },
    take: MAX_SOURCE_CYCLES + 1,
  });
  if (cycles.length > MAX_SOURCE_CYCLES ||
      cycles.some((cycle, index) => cycle.cycleIndex !== index + 1 ||
        cycle.workspaceId !== scope.workspaceId ||
        cycle.ownerId !== scope.ownerId)) {
    return { status: "BLOCKED", code: "SOURCE_CYCLE_HISTORY_INVALID" };
  }
  const activeCycles = cycles.filter(cycle =>
    ["APPROVED", "RUNNING"].includes(cycle.status));
  if (activeCycles.length > 1) {
    return { status: "BLOCKED", code: "SOURCE_CYCLE_CONCURRENCY_INVALID" };
  }
  const activeCycle = activeCycles[0] ?? null;
  // New continuation cycles must pass the very same saved model and tariff
  // validation as createNextSourceCycle before an early stop is justified.
  if (!activeCycle && ["COMPLETED", "PARTIAL_BUDGET"].includes(source.status)) {
    const setting = await tx.aiSetting.findUnique({
      where: { ownerId: scope.ownerId },
      select: { provider: true, model: true, retrievalMode: true },
    });
    const validated = validateContinuationProviderPrice(setting, full, source);
    if (validated.code) {
      return { status: "WAITING", code: validated.code };
    }
    if (cycles.some(cycle =>
      cycle.provider !== full.provider || cycle.model !== full.model ||
      cycle.priceVersion !== full.priceVersion ||
      cycle.worstCasePerCallCents !== validated.price.worstCaseCents)) {
      return { status: "BLOCKED", code: "SOURCE_CYCLE_HISTORY_INVALID" };
    }
  }
  // A malformed or drifted approved manifest is not executable work.
  // Use the same immutable hash checked by the paid source claim.
  const snapshotMatches = (rows, approved) => {
    if (rows.length !== approved.eligibleJobCount) return false;
    try {
      return personSourceJobSnapshot(rows.map(job => ({
        ...job, status: "QUEUED",
      }))) === approved.jobSnapshotHash;
    } catch { return false; }
  };
  if (["APPROVED", "RUNNING"].includes(source.status) &&
      !snapshotMatches(jobs, source)) {
    return { status: "BLOCKED", code: "SOURCE_JOB_SNAPSHOT_CHANGED" };
  }
  if (activeCycle && !snapshotMatches(
    jobs.filter(job => job.cycleIndex === activeCycle.cycleIndex),
    activeCycle)) {
    return { status: "BLOCKED", code: "SOURCE_CYCLE_MANIFEST_CHANGED" };
  }
  const remainingCalls = full.maxSourceCalls -
    source.startedCalls -
    cycles.reduce((total, cycle) => total + cycle.startedCalls, 0);
  const remainingCents = full.maxSourceWorstCaseCents -
    source.committedWorstCaseCents -
    cycles.reduce((total, cycle) =>
      total + cycle.committedWorstCaseCents, 0);
  if (remainingCalls < 1 ||
      remainingCents < source.worstCasePerCallCents) {
    return { status: "WAITING", code: "SOURCE_APPROVED_BUDGET_EXHAUSTED" };
  }
  const live = queued.length ? await tx.researchCampaignObservation.findMany({
    where: { campaignId: scope.campaignId,
      id: { in: queued.map(job => job.observationId) } },
    select: { id: true, name: true, category: true, citationUrl: true,
      groundingStatus: true, groundingResolvedUrl: true,
      groundingProvenance: true, emailTriageStatus: true,
      candidateId: true, personSourceUrl: true },
    take: MAX_OBSERVATIONS + 1,
  }) : [];
  const byId = new Map(live.map(row => [row.id, row]));
  const canClaim = queued.some(job => {
    const row = byId.get(job.observationId);
    if (!row) return false;
    if (activeCycle && job.cycleIndex === activeCycle.cycleIndex) {
      return activeCycle.startedCalls < activeCycle.maxCalls &&
        activeCycle.committedWorstCaseCents +
          activeCycle.worstCasePerCallCents <= activeCycle.maxWorstCaseCents &&
        activeCycle.expiresAt > now &&
        personSourceFingerprint(row) === job.evidenceFingerprint &&
        row.candidateId == null && row.personSourceUrl == null &&
        ["UNCHECKED", "BLOCKED", "NO_EMAIL"].includes(row.emailTriageStatus);
    }
    if (["APPROVED", "RUNNING"].includes(source.status) &&
        job.cycleIndex === 0) {
      return source.startedCalls < source.maxCalls &&
        source.committedWorstCaseCents +
          source.worstCasePerCallCents <= source.maxWorstCaseCents &&
        eligibleUnattemptedContinuationSource(job, row);
    }
    return !activeCycle && ["COMPLETED", "PARTIAL_BUDGET"].includes(
      source.status) && cycles.length < MAX_SOURCE_CYCLES &&
      cycles.every(cycle => ["COMPLETED", "PARTIAL_BUDGET"].includes(
        cycle.status)) && eligibleUnattemptedContinuationSource(job, row);
  });
  if (!canClaim) {
    return { status: "WAITING", code: "NO_CURRENTLY_ELIGIBLE_SOURCE_JOBS" };
  }
  await tx.researchPersonSourceApproval.updateMany({
    where: { id: source.id, campaignId: scope.campaignId,
      workspaceId: scope.workspaceId, ownerId: scope.ownerId,
      status: { in: ["APPROVED", "RUNNING"] } },
    data: { status: "QUALITY_STOP" },
  });
  await tx.researchPersonSourceCycle.updateMany({
    where: { campaignId: scope.campaignId,
      workspaceId: scope.workspaceId, ownerId: scope.ownerId,
      status: { in: ["APPROVED", "RUNNING"] } },
    data: { status: "QUALITY_STOP" },
  });
  const updated = await tx.researchFullRun.updateMany({
    where: { id: full.id, campaignId: scope.campaignId,
      workspaceId: scope.workspaceId, ownerId: scope.ownerId,
      status: "SOURCE_RUNNING" },
    data: { status: "PARTIAL", lastCode: "SOURCE_ZERO_YIELD_EARLY_STOP" },
  });
  if (updated.count !== 1) throw new Error("SOURCE_ZERO_YIELD_STOP_CAS_CONFLICT");
  await tx.auditEvent.create({ data: {
    actorId: scope.ownerId, entityId: scope.campaignId,
    action: "research.full-run.zero-yield.stopped",
    metadata: { workspaceId: scope.workspaceId, settledZeroYieldJobs: settled,
      remainingQueuedJobs: jobs.filter(job => job.status === "QUEUED").length,
      futurePaidClaimsStopped: true, automaticBillableReplay: false,
      contactCreated: false, sendingEnabled: false },
  } });
  return { status: "PARTIAL", code: "SOURCE_ZERO_YIELD_EARLY_STOP",
    settledZeroYieldJobs: settled };
}


// Reuse existing stop decisions under the same lock as the enrolled claim or
// continuation; do not allow an exploration target to override a stop.
export async function checkEnrolledSourceStopLocked(tx,scope,now) {
  const goal=await stopFullRunSourceAtGoalLocked(tx,scope);
  if(goal.status!=="WAITING" || goal.code!=="QUALIFIED_TARGET_NOT_REACHED")return goal.code;
  const quality=await stopFullRunSourceOnZeroYieldLocked(tx,scope,{now});
  // WAITING describes the quality-stop decision, not dispatch authority.
  // Only these known non-stops may proceed to the remaining enrolled gates.
  // Budget and eligibility are checked by the active claim/continuation;
  // the history gate already rejects unsettled and pending-proof states.
  // VERIFIED/UNAVAILABLE/NOT_ATTRIBUTABLE/REVIEW_REQUIRED are legitimate
  // terminal inspection outcomes, not permission to erase pending proof.
  const nonStops = new Set([
    "SOURCE_ZERO_YIELD_SAMPLE_INSUFFICIENT",
    "SOURCE_HAS_QUALIFIED_EVIDENCE",
    "SOURCE_REVIEW_OR_RECONCILIATION_PENDING",
    "SOURCE_APPROVED_BUDGET_EXHAUSTED",
    "NO_CURRENTLY_ELIGIBLE_SOURCE_JOBS",
  ]);
  if (quality.status === "WAITING" && nonStops.has(quality.code)) return null;
  return quality.code ?? "SOURCE_STOP_RECONCILIATION_REQUIRED";
}

// Finalize a full-run QUALITY_STOP discovery into PARTIAL when usable
// observations exist and all discovery tasks are financially settled.
// Reuses the same invariants as commitCampaignResearchResult: campaign
// row lock, unsettled-task check, observation count, queued-task fencing
// and discovery run finalization. No new discovery calls are authorized.
// Standalone quality-stop behavior is preserved — this only applies when
// a full-run controller invokes it during the DISCOVERY stage.

// The only persisted run code finishApprovedRunTask writes when the
// campaign quality gate fires, and the only code a prior recovery writes.
// Every other settled code is a reconciliation stop, not a quality stop.
const DISCOVERY_QUALITY_STOP_CODE = "QUALITY_STOP";
const DISCOVERY_FINALIZED_CODE = "DISCOVERY_FINALIZED_FOR_DOWNSTREAM";

export async function recoverDiscoveryQualityStop(db, scope, {
  now = new Date(),
} = {}) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError("Valid quality-stop recovery clock required");
  }
  return db.$transaction(async tx => {
    if (!await lockActiveWorkspaceMembership(tx, {
      workspaceId: scope.workspaceId, userId: scope.ownerId,
    })) return { status: "BLOCKED", code: "WORKSPACE_ACCESS_REVOKED" };
    const campaigns = await tx.$queryRaw`
      SELECT "id","status" FROM "ResearchCampaign"
      WHERE "id" = ${scope.campaignId}
        AND "workspaceId" = ${scope.workspaceId}
        AND "ownerId" = ${scope.ownerId} FOR UPDATE`;
    if (campaigns.length !== 1) {
      return { status: "BLOCKED", code: "CAMPAIGN_NOT_FOUND" };
    }
    const campaignStatus = campaigns[0].status;
    if (campaignStatus === "CANCELLED") {
      return { status: "BLOCKED", code: "CAMPAIGN_CANCELLED" };
    }
    if (campaignStatus !== "QUALITY_STOP") {
      return { status: "UNCHANGED", code: "CAMPAIGN_NOT_QUALITY_STOPPED",
        currentStatus: campaignStatus };
    }
    const full = await tx.researchFullRun.findUnique({
      where: { campaignId: scope.campaignId },
    });
    if (!full || full.status !== "DISCOVERY" ||
        full.workspaceId !== scope.workspaceId ||
        full.ownerId !== scope.ownerId) {
      return { status: "BLOCKED", code: "FULL_RUN_NOT_IN_DISCOVERY" };
    }
    if (!(full.expiresAt instanceof Date) || full.expiresAt <= now) {
      return { status: "BLOCKED", code: "FULL_RUN_APPROVAL_EXPIRED" };
    }
    // Financial settlement: no task may be in-flight, paused or failed.
    // This is the same invariant commitCampaignResearchResult checks
    // before allowing campaign finalization.
    const unsettled = await tx.researchCampaignTask.count({
      where: { campaignId: scope.campaignId,
        status: { in: ["RUNNING", "PAUSED", "FAILED"] } },
    });
    if (unsettled > 0) {
      return { status: "BLOCKED",
        code: "DISCOVERY_BILLING_RECONCILIATION_REQUIRED" };
    }
    // Verify the discovery run approval is in the expected settled state.
    // finishApprovedRunTask sets the run to PAUSED with QUALITY_STOP code
    // when the campaign quality gate fires. Lock the run row as well:
    // pauseApprovedRun settles the run WITHOUT the campaign lock, so without
    // this the validated run state could change before finalization.
    // Lock order stays membership -> campaign -> run, as on the claim path.
    const runs = await tx.$queryRaw`
      SELECT "id","status","lastCode" FROM "ResearchCampaignRun"
      WHERE "campaignId" = ${scope.campaignId}
        AND "workspaceId" = ${scope.workspaceId}
        AND "ownerId" = ${scope.ownerId} FOR UPDATE`;
    if (runs.length !== 1) {
      return { status: "BLOCKED", code: "DISCOVERY_RUN_NOT_FOUND" };
    }
    const run = runs[0];
    if (!["PAUSED", "COMPLETED"].includes(run.status)) {
      return { status: "BLOCKED",
        code: "DISCOVERY_RUN_NOT_SETTLED" };
    }
    // A merely settled run is not proof of a quality stop. A generic pause
    // (RUN_EXECUTION_UNCERTAIN, RUN_APPROVAL_EXPIRED, USER_STOPPED) may hide
    // uncertain provider billing, and an unrelated COMPLETED run
    // (CAMPAIGN_FINISHED) was never quality-stopped. Only the code the
    // quality gate persists, or a prior recovery's own finalization, may
    // advance downstream.
    if (run.status === "PAUSED"
      ? run.lastCode !== DISCOVERY_QUALITY_STOP_CODE
      : run.lastCode !== DISCOVERY_FINALIZED_CODE) {
      return { status: "BLOCKED",
        code: "DISCOVERY_RUN_NOT_QUALITY_STOPPED" };
    }
    const observations = await tx.researchCampaignObservation.count({
      where: { campaignId: scope.campaignId },
    });
    if (observations === 0) {
      return { status: "EMPTY",
        code: "DISCOVERY_QUALITY_STOP_NO_EVIDENCE" };
    }
    if (observations > MAX_OBSERVATIONS) {
      return { status: "BLOCKED", code: "OBSERVATION_SNAPSHOT_LIMIT" };
    }
    // Writes begin here. Returning from a $transaction callback COMMITS, so
    // the only fallible status return must precede every write; anything
    // that can still fail afterwards throws and rolls the whole recovery
    // back. A half-applied recovery — tasks fenced or a run finalized
    // without the campaign transition — must never be observable.
    const transition = await tx.researchCampaign.updateMany({
      where: { id: scope.campaignId, workspaceId: scope.workspaceId,
        ownerId: scope.ownerId, status: "QUALITY_STOP" },
      data: { status: "PARTIAL" },
    });
    if (transition.count !== 1) {
      return { status: "BLOCKED",
        code: "CAMPAIGN_QUALITY_STOP_TRANSITION_RACE" };
    }
    // Finalize the discovery run approval so it cannot be resumed. The CAS
    // repeats the proven quality-stop code; the run row is locked, so a miss
    // means the settlement contract was violated and nothing may commit.
    if (run.status === "PAUSED") {
      const finalized = await tx.researchCampaignRun.updateMany({
        where: { id: run.id, campaignId: scope.campaignId,
          workspaceId: scope.workspaceId, ownerId: scope.ownerId,
          status: "PAUSED", lastCode: DISCOVERY_QUALITY_STOP_CODE },
        data: { status: "COMPLETED",
          lastCode: DISCOVERY_FINALIZED_CODE },
      });
      if (finalized.count !== 1) {
        throw new Error("DISCOVERY_RUN_FINALIZATION_CAS_CONFLICT");
      }
    }
    // Fence remaining queued discovery tasks. The quality gate in
    // commitCampaignResearchResult deliberately preserves queued tasks
    // so the original plan is visible for review. Recovery cancels them
    // because the full-run is advancing to downstream verification.
    const fenced = await tx.researchCampaignTask.updateMany({
      where: { campaignId: scope.campaignId, status: "QUEUED" },
      data: { status: "CANCELLED" },
    });
    await tx.auditEvent.create({ data: {
      actorId: scope.ownerId, entityId: scope.campaignId,
      action: "research.campaign.quality-stop.recovered",
      metadata: {
        workspaceId: scope.workspaceId,
        priorStatus: "QUALITY_STOP", newStatus: "PARTIAL",
        observations, fencedQueuedTasks: fenced.count,
        discoveryRunFinalized: run.status === "PAUSED",
        discoveryRunPriorStatus: run.status,
        discoveryRunPriorCode: run.lastCode,
        fullRunStage: "DISCOVERY",
        fullRunExpiresAt: full.expiresAt.toISOString(),
        reason: "FULL_RUN_DISCOVERY_QUALITY_STOP_WITH_EVIDENCE",
        newDiscoveryAuthorized: false,
        automaticProviderRetry: false,
        contactCreated: false, sendingEnabled: false,
      },
    } });
    return { status: "RECOVERED",
      code: "DISCOVERY_QUALITY_STOP_RECOVERED", observations,
      fencedQueuedTasks: fenced.count };
  });
}

export async function tickFullRunStages(db, {
  approveTriage = approveEmailTriage,
  enqueue = enqueuePersonSourceJobs,
  approveSource = approvePersonSourceResearch,
  transition = transitionFullRunStage,
  progress = qualifiedFullRunProgress,
  stopAtGoal = stopFullRunSourceAtGoal,
  stopZeroYield = stopFullRunSourceOnZeroYield,
  createSourceCycle = createNextSourceCycle,
  recoverQualityStop = recoverDiscoveryQualityStop,
  now = () => new Date(),
} = {}) {
  const clock = now();
  if (!(clock instanceof Date) || !Number.isFinite(clock.getTime()) ||
      [approveTriage, enqueue, approveSource, transition,
        progress, stopAtGoal, stopZeroYield, createSourceCycle,
        recoverQualityStop].some(fn => typeof fn !== "function")) {
    throw new TypeError("Trusted full-run stage controller required");
  }
  const full = await db.researchFullRun.findFirst({
    where: { status: { in: [...ACTIVE_STAGES] } },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
  });
  if (!full) return { status: "IDLE" };
  const scope = { campaignId: full.campaignId,
    workspaceId: full.workspaceId, ownerId: full.ownerId };
  const move = (to, code) => transition(db, scope,
    { from: full.status, to, code, now: clock });
  if (!full.publicInspectionAuthorized ||
      !(full.expiresAt instanceof Date) || full.expiresAt <= clock) {
    return move("NEEDS_REVIEW", "FULL_RUN_APPROVAL_EXPIRED_OR_UNAUTHORIZED");
  }
  const campaign = await db.researchCampaign.findFirst({
    where: { id: scope.campaignId, workspaceId: scope.workspaceId,
      ownerId: scope.ownerId },
    select: { id: true, status: true, emailTriageStatus: true },
  });
  if (!campaign) return move("NEEDS_REVIEW", "CAMPAIGN_NOT_FOUND");
  if (campaign.status === "PAUSED_REVIEW") {
    return move("NEEDS_REVIEW", "DISCOVERY_REQUIRES_REVIEW");
  }
  let qualityStopRecovered = false;
  if (campaign.status === "QUALITY_STOP") {
    if (full.status !== "DISCOVERY") {
      return move("NEEDS_REVIEW", "DISCOVERY_REQUIRES_REVIEW");
    }
    const recovery = await recoverQualityStop(db, scope, { now: clock });
    if (recovery.status === "EMPTY") {
      return move("PARTIAL", recovery.code);
    }
    if (recovery.status === "UNCHANGED") {
      // Another worker already transitioned the campaign. Use the actual
      // current status to avoid acting on stale local state.
      if (TERMINAL_CAMPAIGN.has(recovery.currentStatus)) {
        qualityStopRecovered = true;
      } else {
        return move("NEEDS_REVIEW",
          recovery.code ?? "DISCOVERY_REQUIRES_REVIEW");
      }
    } else if (recovery.status !== "RECOVERED") {
      return move("NEEDS_REVIEW",
        recovery.code ?? "DISCOVERY_REQUIRES_REVIEW");
    } else {
      qualityStopRecovered = true;
    }
  }
  if (!qualityStopRecovered && !TERMINAL_CAMPAIGN.has(campaign.status)) {
    // A paused/expired discovery run is a reconciliation stop, not a healthy
    // in-progress stage. Never mask uncertain provider billing as activity.
    if (full.status === "DISCOVERY") {
      const run = await db.researchCampaignRun.findUnique({
        where: { campaignId: scope.campaignId },
        select: { status: true, expiresAt: true },
      });
      if (!run || !["APPROVED", "RUNNING"].includes(run.status) ||
          !(run.expiresAt instanceof Date) || run.expiresAt <= clock) {
        return move("NEEDS_REVIEW", "DISCOVERY_APPROVAL_RECONCILIATION_REQUIRED");
      }
    }
    return { status: "WAITING", code: "DISCOVERY_RUNNING" };
  }
  if (full.status === "SOURCE_RUNNING") {
    const uncertain = await db.researchPersonSourceJob.count({
      where: { campaignId: scope.campaignId, OR: [
        { status: "PAUSED" },
        { status: "RUNNING", leaseUntil: { lte: clock } },
      ] },
    });
    if (uncertain) {
      return move("NEEDS_REVIEW", "SOURCE_JOB_BILLING_RECONCILIATION_REQUIRED");
    }
  }
  const evidence = await progress(db, scope);
  if (!evidence.reliable) return move("NEEDS_REVIEW", evidence.code);
  if (evidence.qualifiedEvidence >= full.targetQualifiedContacts) {
    return full.status === "SOURCE_RUNNING"
      ? stopAtGoal(db, scope)
      : move("READY_FOR_REVIEW", "QUALIFIED_TARGET_REACHED");
  }
  if (full.status === "DISCOVERY") {
    if (campaign.emailTriageStatus === "RUNNING") {
      return move("EMAIL_TRIAGE", "PREEXISTING_INSPECTION_RUNNING");
    }
    if (campaign.emailTriageStatus === "COMPLETED") {
      return move("SOURCE_PREPARE", "PREEXISTING_INSPECTION_COMPLETED");
    }
    if (campaign.emailTriageStatus !== "IDLE") {
      return move("NEEDS_REVIEW", "EMAIL_TRIAGE_NOT_RESTARTABLE");
    }
    const observations = await db.researchCampaignObservation.count({
      where: { campaignId: scope.campaignId },
    });
    if (observations === 0) return move("PARTIAL", "NO_DISCOVERY_EVIDENCE");
    if (observations > full.maxEmailInspectionPages) {
      return move("NEEDS_REVIEW", "PUBLIC_INSPECTION_PAGE_CAP");
    }
    // The original approval authorized bounded independent public profile
    // reads. Reuse the existing strict source-readiness contract. full.status
    // was read before this tick's other transactions, so the approval must
    // re-prove the stage under the campaign lock rather than trust it.
    const result = await approveTriage(db, {
      ...scope, maxPages: full.maxEmailInspectionPages,
      confirmPublicInspection: true, confirmSkipUninspectable: true,
    }, { requireFullRunStage: "DISCOVERY" });
    if (result.code === "EMAIL_TRIAGE_APPROVED") {
      return move("EMAIL_TRIAGE", result.code);
    }
    // The charter already left DISCOVERY under a competing transition. That
    // transition owns the stage; this tick must not move it or re-approve.
    if (result.code === "FULL_RUN_STAGE_CHANGED") {
      return { status: "UNCHANGED", code: "FULL_RUN_STAGE_ALREADY_CHANGED" };
    }
    // An all-opaque campaign must go through source resolution, not have
    // individual sources falsely classified as verified or email-free.
    if (["EMAIL_TRIAGE_DIRECT_SOURCE_REQUIRED",
      "EMAIL_TRIAGE_SHARED_SOURCE_REVIEW_REQUIRED"].includes(result.code)) {
      return move("SOURCE_PREPARE", "DISCOVERY_SOURCES_NEED_RESOLUTION");
    }
    return move("NEEDS_REVIEW", result.code ?? "EMAIL_TRIAGE_NOT_AUTHORIZED");
  }
  if (full.status === "EMAIL_TRIAGE") {
    if (campaign.emailTriageStatus === "COMPLETED") {
      return move("SOURCE_PREPARE", "PUBLIC_INSPECTION_COMPLETE");
    }
    if (campaign.emailTriageStatus === "RUNNING") {
      return { status: "WAITING", code: "PUBLIC_INSPECTION_RUNNING" };
    }
    if (campaign.emailTriageStatus === "IDLE") {
      return move("SOURCE_PREPARE", "NO_DIRECT_SOURCES_FOR_INSPECTION");
    }
    return move("NEEDS_REVIEW", "PUBLIC_INSPECTION_NEEDS_RECONCILIATION");
  }
  if (full.status === "SOURCE_PREPARE") {
    const existing = await db.researchPersonSourceApproval.findUnique({
      where: { campaignId: scope.campaignId },
    });
    if (existing) {
      if (existing.workspaceId !== scope.workspaceId ||
          existing.ownerId !== scope.ownerId ||
          existing.provider !== full.provider ||
          existing.model !== full.model ||
          existing.priceVersion !== full.priceVersion ||
          existing.publicInspectionAuthorized !== true) {
        return move("NEEDS_REVIEW", "SOURCE_APPROVAL_MISMATCH");
      }
      return move("SOURCE_RUNNING", "SOURCE_STAGE_ALREADY_APPROVED");
    }
    const queued = await enqueue(db, {
      ...scope, confirmQueuePreparation: true,
    });
    if (queued.status !== 200) {
      return move("NEEDS_REVIEW", queued.code ?? "SOURCE_QUEUE_UNAVAILABLE");
    }
    const jobs = await db.researchPersonSourceJob.count({
      where: { campaignId: scope.campaignId },
    });
    if (!jobs) return move("PARTIAL", "NO_FURTHER_PERSON_SOURCES");
    const setting = await db.aiSetting.findUnique({
      where: { ownerId: scope.ownerId },
      select: { provider: true, model: true, retrievalMode: true },
    });
    if (!setting || setting.provider !== full.provider ||
        setting.model !== full.model) {
      return move("NEEDS_REVIEW", "APPROVED_PROVIDER_CHANGED");
    }
    let price;
    try { price = requireResearchPriceEnvelope(setting); }
    catch { return move("NEEDS_REVIEW", "APPROVED_PRICE_UNAVAILABLE"); }
    if (price.priceVersion !== full.priceVersion ||
        full.maxSourceWorstCaseCents < price.worstCaseCents) {
      return move("NEEDS_REVIEW", "APPROVED_PRICE_CHANGED");
    }
    // One small immutable batch at a time. Unattempted jobs are eligible
    // for a distinct continuation cycle, not an implicit paid replay.
    const maxCalls = Math.min(jobs, 25, full.maxSourceCalls,
      Math.floor(full.maxSourceWorstCaseCents / price.worstCaseCents));
    if (maxCalls < 1) return move("PARTIAL", "SOURCE_BUDGET_EXHAUSTED");
    const approval = await approveSource(db, {
      ...scope,
      input: { maxCalls,
        maxWorstCaseCents: maxCalls * price.worstCaseCents,
        confirmPaidSourceResearch: true,
        confirmNoAutomaticRetry: true,
        confirmPublicInspection: true },
    });
    if (approval.code !== "SOURCE_RUN_APPROVED") {
      return move("NEEDS_REVIEW", approval.code ?? "SOURCE_APPROVAL_FAILED");
    }
    return move("SOURCE_RUNNING", "SOURCE_STAGE_APPROVED_FROM_FULL_RUN");
  }
  if (full.status === "SOURCE_RUNNING") {
    const qualityStop = await stopZeroYield(db, scope, { now: clock });
    if (qualityStop.status === "PARTIAL") return qualityStop;
    if (qualityStop.status === "BLOCKED" ||
        (qualityStop.status === "UNCHANGED" &&
          qualityStop.code === "FULL_RUN_STAGE_ALREADY_CHANGED")) return qualityStop;
    const approval = await db.researchPersonSourceApproval.findUnique({
      where: { campaignId: scope.campaignId },
      select: { status: true, ownerId: true, workspaceId: true },
    });
    if (!approval || approval.ownerId !== scope.ownerId ||
        approval.workspaceId !== scope.workspaceId) {
      return move("NEEDS_REVIEW", "SOURCE_APPROVAL_LOST");
    }
    if (["APPROVED", "RUNNING"].includes(approval.status)) {
      return { status: "WAITING", code: "SOURCE_RESEARCH_RUNNING" };
    }
    if (["COMPLETED", "PARTIAL_BUDGET"].includes(approval.status)) {
      // The original approval is immutable. Continuation receives only
      // previously unattempted jobs and whatever source budget remains.
      const next = await createSourceCycle(db, scope, { now: clock });
      if (next.status === "CREATED" || next.status === "WAITING") {
        return { status: "WAITING", code: next.code };
      }
      if (next.status === "EXHAUSTED") {
        return move("PARTIAL", next.code);
      }
      return move("NEEDS_REVIEW",
        next.code ?? "SOURCE_CONTINUATION_RECONCILIATION_REQUIRED");
    }
    return move("NEEDS_REVIEW", "SOURCE_RESEARCH_NEEDS_RECONCILIATION");
  }
  return { status: "BLOCKED", code: "UNKNOWN_FULL_RUN_STAGE" };
}

// The timer only transitions already approved stages. Paid work remains in
// the separate provider executors and their original per-call cost guards.
export function startFullRunStageWorker(db, {
  intervalMs = 8000,
} = {}) {
  if (!Number.isInteger(intervalMs) || intervalMs < 5000 ||
      intervalMs > 60000) throw new TypeError("Invalid full-run poll interval");
  let stopped = false;
  let busy = false;
  const tick = async () => {
    if (stopped || busy) return;
    busy = true;
    try { await tickFullRunStages(db); }
    catch {
      console.warn("[full-run] Stage reconciliation required; no automatic retry");
    } finally { busy = false; }
  };
  const handle = setInterval(() => { void tick(); }, intervalMs);
  return () => { stopped = true; clearInterval(handle); };
}
