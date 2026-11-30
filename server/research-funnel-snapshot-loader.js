// Trusted, read-only RD-01 snapshot loader. Authorization and snapshot
// consistency are established here before the pure funnel reducer runs.
import { requireWorkspaceMembership } from "./workspace-access.js";
import { checkAuditDatabase, validateAuditSelection } from "./research-funnel-audit-preflight.js";

const ID = /^c[a-z0-9]{10,40}$/;
const MAX_OBSERVATIONS = 250;
const MAX_AUDITS = 5000;
const MAX_TASKS = 100;
const MAX_SOURCE_JOBS = 100;
const MAX_RESERVATIONS = 100;
const MAX_BATCH_ITEMS = 1000;
const AUDIT_ACTIONS = [
  "research.person-source.attempt.settled",
  "research.full-run.stage.changed",
  "research.full-run.zero-yield.stopped",
  "research.full-run.qualified-target.reached",
  "research.qualified-batch.item.processed",
];

function requireId(value, label) {
  if (!ID.test(value ?? "")) throw new TypeError(`Valid ${label} required`);
}

function auditKey(event) {
  if (typeof event.id === "string") return `id:${event.id}`;
  return `fallback:${event.action}:${event.entityId ?? ""}:${JSON.stringify(event.metadata ?? null)}`;
}

function relevantAudits(rows, scope) {
  const seen = new Set();
  return rows.filter(event => {
    const metadata = event?.metadata;
    if (metadata?.workspaceId !== scope.workspaceId ||
        metadata?.campaignId !== scope.campaignId) return false;
    const key = auditKey(event);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function complete(total, returned) {
  return Number.isSafeInteger(total) &&
    Number.isSafeInteger(returned) &&
    total <= returned && returned === total;
}

export async function loadResearchFunnelSnapshot(db, {
  campaignId, workspaceId, ownerId, environment, expectedDatabase, expectedRole,
} = {}) {
  validateAuditSelection({ environment, campaignId, workspaceId, ownerId });
  requireId(campaignId, "campaignId");
  requireId(workspaceId, "workspaceId");
  requireId(ownerId, "ownerId");
  if (!db || typeof db.$transaction !== "function") {
    throw new TypeError("Database client required");
  }

  return db.$transaction(async tx => {
    // Repeatable-read + read-only gives counts and rows one PostgreSQL
    // snapshot. No database write is permitted in this transaction.
    await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const database = await checkAuditDatabase(tx, { environment, expectedDatabase, expectedRole });
    if (!database.ok) return Object.freeze({ complete: false, code: database.code, readOnly: false });
    // The read-only path deliberately uses the existing non-locking
    // membership contract. Write workflows retain FOR UPDATE fencing; a
    // repeatable-read diagnostic observes one consistent point-in-time view.
    if (!await requireWorkspaceMembership(tx, { workspaceId, userId: ownerId })) {
      return Object.freeze({ complete: false, code: "WORKSPACE_ACCESS_REVOKED", readOnly: false });
    }

    const campaign = await tx.researchCampaign.findFirst({
      where: { id: campaignId, workspaceId, ownerId },
      select: { id: true, workspaceId: true, ownerId: true, status: true,
        targetCount: true, createdAt: true, updatedAt: true },
    });
    if (!campaign) return Object.freeze({ complete: false, code: "CAMPAIGN_NOT_FOUND", readOnly: false });
    if (!["COMPLETED", "PARTIAL"].includes(campaign.status)) return Object.freeze({ complete: false, code: "CAMPAIGN_NOT_TERMINAL", readOnly: false });

    const observationsTotal = await tx.researchCampaignObservation.count({
      where: { campaignId, campaign: { workspaceId, ownerId } },
    });
    const observations = await tx.researchCampaignObservation.findMany({
      where: { campaignId, campaign: { workspaceId, ownerId } },
      orderBy: [{ observedAt: "asc" }, { id: "asc" }],
      take: MAX_OBSERVATIONS + 1,
      select: { id: true, campaignId: true, taskId: true, name: true,
        category: true, citationUrl: true, status: true,
        groundingStatus: true, groundingResolvedUrl: true,
        groundingProvenance: true, emailTriageStatus: true,
        emailTriageCode: true, emailTriageEmail: true,
        emailTriageDigest: true, emailTriageAt: true,
        personSourceUrl: true, personSourceProvenance: true,
        personSourceVerifiedAt: true, candidateId: true },
    });
    const completenessComplete = observationsTotal <= MAX_OBSERVATIONS &&
      observations.length === observationsTotal;

    const tasksTotal = await tx.researchCampaignTask.count({
      where: { campaignId, campaign: { workspaceId, ownerId } },
    });
    const tasks = await tx.researchCampaignTask.findMany({
      where: { campaignId, campaign: { workspaceId, ownerId } },
      orderBy: [{ taskIndex: "asc" }, { id: "asc" }],
      take: MAX_TASKS + 1,
      select: { id: true, taskIndex: true, status: true, attempts: true,
        resultLimit: true, observedCount: true, lastErrorCode: true },
    });
    const tasksComplete = tasksTotal <= MAX_TASKS && tasks.length === tasksTotal;

    const sourceJobsTotal = await tx.researchPersonSourceJob.count({
      where: { campaignId, campaign: { workspaceId, ownerId } },
    });
    const sourceJobs = await tx.researchPersonSourceJob.findMany({
      where: { campaignId, campaign: { workspaceId, ownerId } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: MAX_SOURCE_JOBS + 1,
      select: { id: true, observationId: true, status: true, attempts: true,
        proposedSourceUrl: true, lastErrorCode: true, spendReservationId: true },
    });
    const sourceJobsComplete = sourceJobsTotal <= MAX_SOURCE_JOBS && sourceJobs.length === sourceJobsTotal;

    const reservationIds = [...new Set(sourceJobs.map(row => row.spendReservationId).filter(Boolean))];
    const reservationsTotal = reservationIds.length;
    const spendReservations = reservationsTotal ? await tx.researchSpendReservation.findMany({
      where: { id: { in: reservationIds }, ownerId, workspaceId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: MAX_RESERVATIONS + 1,
      select: { id: true, chargedCents: true, status: true, reservedCents: true },
    }) : [];
    // Source-job truncation hides reservation references; incomplete source
    // jobs invalidate source-reservation cost completeness.
    const reservationsComplete = sourceJobsComplete && reservationsTotal <= MAX_RESERVATIONS &&
      spendReservations.length === reservationsTotal;
    const reservationIdSet = new Set(spendReservations.map(row => row.id));
    const missingReservationCount = reservationIds.filter(id => !reservationIdSet.has(id)).length;

    const batch = await tx.researchContactBatch.findUnique({ where: { campaignId }, select: {
      id: true, status: true, itemCount: true,
      items: { orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: MAX_BATCH_ITEMS + 1,
        select: { id: true, status: true, resultCode: true, candidateId: true } },
    } });
    const batchTotal = await tx.researchContactBatch.count({ where: { campaignId } });
    const itemsTotal = batch?.items?.length ?? 0;
    const itemsTotalAuthoritative = batch ? await tx.researchContactBatchItem.count({ where: { batchId: batch.id } }) : 0;
    // Authoritative item total is the actual persisted count; returned count
    // may be truncated. Completeness requires both bounds and full return.
    const itemsComplete = batchTotal <= 1 && itemsTotalAuthoritative <= MAX_BATCH_ITEMS && itemsTotal === itemsTotalAuthoritative;

    const auditWhere = { action: { in: AUDIT_ACTIONS }, AND: [
      { metadata: { path: ["campaignId"], equals: campaignId } },
      { metadata: { path: ["workspaceId"], equals: workspaceId } },
    ] };
    const auditTotal = await tx.auditEvent.count({ where: auditWhere });
    const [discoveryRun, fullRun, auditRows] = await Promise.all([
      tx.researchCampaignRun.findUnique({ where: { campaignId }, select: {
        startedTasks: true, status: true, maxTasks: true,
      } }),
      tx.researchFullRun.findUnique({ where: { campaignId }, select: {
        status: true, targetQualifiedContacts: true, maxDiscoveryCalls: true,
        maxSourceCalls: true, lastCode: true,
      } }),
      tx.auditEvent.findMany({ where: auditWhere,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: MAX_AUDITS,
        select: { id: true, action: true, entityId: true, metadata: true, createdAt: true } }),
    ]);
    const audits = relevantAudits(auditRows, { campaignId, workspaceId });
    return Object.freeze({
      scope: { campaignId, workspaceId, ownerId },
      campaign, discoveryRun, fullRun,
      tasks, observations, sourceJobs, audits,
      acceptedContacts: batch?.items ?? [],
      spendReservations,
      reservationCompleteness: { complete: sourceJobsComplete && reservationsComplete && missingReservationCount === 0,
        requested: reservationsTotal, returned: spendReservations.length,
        missing: sourceJobsComplete ? missingReservationCount : null },
      taskCompleteness: { complete: tasksComplete, total: tasksTotal, returned: tasks.length },
      sourceJobCompleteness: { complete: sourceJobsComplete, total: sourceJobsTotal, returned: sourceJobs.length },
      batchCompleteness: { complete: itemsComplete, total: itemsTotalAuthoritative,
        returned: itemsTotal },
      auditCompleteness: { complete: auditTotal <= MAX_AUDITS &&
        auditRows.length === auditTotal, total: auditTotal,
        returned: auditRows.length },
      completeness: { complete: completenessComplete, totalObservations: observationsTotal,
        returnedObservations: observations.length },
      readOnly: true,
    });
  }, { isolationLevel: "RepeatableRead" });
}
