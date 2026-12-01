// RD-01: deterministic, read-only evidence-funnel diagnostic.
// This module consumes an owner/workspace-scoped persisted snapshot supplied by
// the caller. It never fetches sources, writes audit events, or changes state.
import { summarizeQualifiedEmailEvidence } from "./research-qualified-evidence.js";

const TERMINAL_INSPECTION = new Set(["REVIEW_REQUIRED", "NO_EMAIL", "BLOCKED", "UNCERTAIN"]);
const ACCESS = new Set(["robots", "redirect", "dns", "http", "timeout", "content", "linked", "other"]);
const TELEMETRY_ACTIONS = new Set([
  "research.person-source.attempt.settled",
  "research.full-run.stage.changed",
  "research.full-run.zero-yield.stopped",
  "research.full-run.qualified-target.reached",
  "research.qualified-batch.item.processed",
]);

function metric(value, unit, denominator, source, reconstructable = value !== null) {
  return Object.freeze({ value, unit, denominator, source, reconstructable });
}

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function safeMoney(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function validAccessFailures(failures) {
  if (!failures || typeof failures !== "object") return true;
  for (const key of ACCESS) {
    const value = failures[key];
    if (typeof value === "number" && (!Number.isSafeInteger(value) || value < 0)) return false;
  }
  return true;
}

function countBy(rows, field, values = null) {
  const counts = {};
  for (const row of rows) {
    const value = row?.[field];
    if (values && !values.has(value)) continue;
    if (typeof value === "string") counts[value] = (counts[value] ?? 0) + 1;
  }
  return Object.freeze(counts);
}

function failureCounts(audits) {
  const result = Object.fromEntries([...ACCESS].map(key => [key, 0]));
  let available = false;
  for (const event of audits) {
    if (!TELEMETRY_ACTIONS.has(event?.action)) continue;
    const failures = event?.metadata?.sourceInspection?.accessFailures;
    if (!failures || typeof failures !== "object") continue;
    available = true;
    for (const key of ACCESS) {
      const value = failures[key];
      if (Number.isSafeInteger(value) && value >= 0) result[key] += value;
    }
  }
  return { counts: Object.freeze(result), available };
}

function inspectionAttempts(audits) {
  const rows = audits.map(event => event?.metadata?.sourceInspection)
    .filter((value, idx) => value && typeof value === "object" && TELEMETRY_ACTIONS.has(audits[idx]?.action));
  if (!rows.length || rows.some(row => !Number.isSafeInteger(row.attempted) || row.attempted < 0)) {
    return null;
  }
  return rows.reduce((sum, row) => sum + row.attempted, 0);
}

function validScope(scope) {
  return scope && typeof scope === "object" &&
    /^c[a-z0-9]{10,40}$/.test(scope.workspaceId ?? "") &&
    /^c[a-z0-9]{10,40}$/.test(scope.ownerId ?? "");
}

function completeSnapshot(snapshot, rowCount) {
  const proof = snapshot.completeness;
  return proof && proof.complete === true &&
    Number.isSafeInteger(proof.totalObservations) &&
    proof.totalObservations === rowCount &&
    Number.isSafeInteger(proof.returnedObservations) &&
    proof.returnedObservations === rowCount;
}

export function summarizeResearchFunnel(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || !validScope(snapshot.scope) ||
      !Array.isArray(snapshot.tasks) ||
      !Array.isArray(snapshot.observations) || !Array.isArray(snapshot.sourceJobs) ||
      !Array.isArray(snapshot.audits) || !Array.isArray(snapshot.acceptedContacts)) {
    throw new TypeError("Persisted RD-01 funnel snapshot required");
  }
  const tasks = snapshot.tasks;
  const observations = snapshot.observations;
  const jobs = snapshot.sourceJobs;
  const audits = snapshot.audits;
  const accepted = snapshot.acceptedContacts;
  const discoveryCalls = safeCount(snapshot.discoveryRun?.startedTasks);
  const observationsTotal = safeCount(snapshot.completeness?.totalObservations);
  const observationsComplete = completeSnapshot(snapshot, observations.length);
  const tasksComplete = snapshot.taskCompleteness?.complete === true;
  const sourceJobsComplete = snapshot.sourceJobCompleteness?.complete === true;
  const reservationsComplete = snapshot.reservationCompleteness?.complete === true;

  const people = new Set(observations.map(row => `${row?.name ?? ""}\u0000${row?.category ?? ""}`)).size;
  const inspected = observations.filter(row => TERMINAL_INSPECTION.has(row?.emailTriageStatus)).length;
  const readable = observations.filter(row => row?.emailTriageStatus === "REVIEW_REQUIRED" || row?.emailTriageStatus === "NO_EMAIL").length;
  const complete = completeSnapshot(snapshot, observations.length);
  const qualified = complete && observations.length <= 250
    ? summarizeQualifiedEmailEvidence(observations)
    : null;
  const namedEmailEvidence = observations.filter(row =>
    row?.emailTriageStatus === "REVIEW_REQUIRED" &&
    row?.emailTriageCode === "NAMED_EMAIL_EVIDENCE_REVIEW_REQUIRED").length;
  const reviewRequired = observations.filter(row =>
    row?.emailTriageStatus === "REVIEW_REQUIRED").length;
  const attemptedUrls = inspectionAttempts(audits);
  const failures = failureCounts(audits);
  const auditComplete = snapshot.auditCompleteness?.complete === true;
  const databaseComplete = snapshot.completeness?.complete === true;
  const reservationComplete = snapshot.reservationCompleteness?.complete === true;
  // Independent instrumentation completeness: distinguish complete audit-row
  // retrieval from actual source-inspection telemetry availability.
  const instrumentationAvailable = audits.some(event =>
    TELEMETRY_ACTIONS.has(event?.action) && event?.metadata?.sourceInspection?.attempted !== undefined);
  // Complete accessibility requires complete audit collection plus complete
  // and valid instrumentation from the telemetry producer contract only.
  const instrumentationComplete = auditComplete && audits.length > 0 && audits.every(event =>
    !TELEMETRY_ACTIONS.has(event?.action) || (
      event?.metadata?.sourceInspection?.attempted !== undefined &&
      Number.isSafeInteger(event.metadata.sourceInspection.attempted) &&
      event.metadata.sourceInspection.attempted >= 0 &&
      validAccessFailures(event?.metadata?.sourceInspection?.accessFailures)
    ));
  const sourceCompleted = jobs.filter(row => row?.status === "COMPLETED").length;
  const sourceAttempted = jobs.filter(row => Number.isSafeInteger(row?.attempts) && row.attempts > 0).length;
  const costs = Array.isArray(snapshot.spendReservations) ? snapshot.spendReservations : null;

  const stages = Object.freeze({
    discoveryCalls: metric(discoveryCalls, "provider calls started", discoveryCalls, "ResearchCampaignRun.startedTasks", discoveryCalls !== null),
    distinctProfessionals: metric(observationsComplete ? people : null, "distinct persisted observation name/category pairs", observationsTotal, "ResearchCampaignObservation.name + category", observationsComplete),
    observations: metric(observationsTotal, "persisted observations", null, "ResearchCampaignObservation.count", observationsTotal !== null),
    sourceJobsPlanned: metric(sourceJobsComplete ? jobs.length : null, "source jobs", observationsTotal, "ResearchPersonSourceJob rows", sourceJobsComplete),
    sourceJobsAttempted: metric(sourceJobsComplete ? sourceAttempted : null, "source jobs with attempts > 0", sourceJobsComplete ? snapshot.sourceJobCompleteness?.total ?? null : null, "ResearchPersonSourceJob.attempts", sourceJobsComplete && snapshot.sourceJobCompleteness?.total !== null),
    sourceJobsCompleted: metric(sourceJobsComplete ? sourceCompleted : null, "source jobs status COMPLETED", sourceJobsComplete ? snapshot.sourceJobCompleteness?.total ?? null : null, "ResearchPersonSourceJob.status", sourceJobsComplete),
    providerCitedUrls: metric(sourceJobsComplete ? new Set(jobs.map(row => row?.proposedSourceUrl).filter(url => typeof url === "string" && url.length > 0)).size : null, "distinct persisted proposed source URLs", sourceJobsComplete ? snapshot.sourceJobCompleteness?.total ?? null : null, "ResearchPersonSourceJob.proposedSourceUrl", sourceJobsComplete),
    urlInspectionAttempts: metric(auditComplete && instrumentationComplete ? attemptedUrls : null, "URL inspection attempts", null, "AuditEvent.metadata.sourceInspection.attempted", auditComplete && instrumentationComplete && attemptedUrls !== null),
    readablePages: metric(observationsComplete ? readable : null, "readable inspection outcomes", observationsComplete ? inspected : null, "ResearchCampaignObservation.emailTriageStatus", observationsComplete),
    reviewRequired: metric(complete ? reviewRequired : null, "review-required observation rows", observationsComplete ? inspected : null, "ResearchCampaignObservation.emailTriageStatus", complete),
    namedPersonEmailEvidence: metric(complete ? namedEmailEvidence : null, "named-email evidence rows requiring review", observationsComplete ? inspected : null, "ResearchCampaignObservation.emailTriageStatus + emailTriageCode", complete),
    qualifiedEvidence: metric(qualified?.qualifiedEvidence ?? null, "independently qualified person-email evidence", qualified?.reviewRequired ?? null, "summarizeQualifiedEmailEvidence; persisted observation fields", qualified?.countReliable === true),
    humanAcceptedContacts: metric(null, "CONTACT_ACCEPTED records", null, "No persisted CONTACT_ACCEPTED state exists in ResearchContactBatchItem; supplied items are review-pending or unresolved", false),
  });

  const reasonCodes = Object.freeze({
    sourceJobs: sourceJobsComplete ? countBy(jobs, "lastErrorCode") : null,
    inspection: observationsComplete ? countBy(observations, "emailTriageCode") : null,
    historicalAuditActions: auditComplete ? countBy(audits, "action") : null,
  });
  const accessibility = Object.freeze({
    counts: instrumentationComplete && failures.available ? failures.counts : null,
    source: "AuditEvent.metadata.sourceInspection.accessFailures",
    reconstructable: instrumentationComplete && failures.available,
    instrumentationComplete,
    instrumentationAvailable,
    databaseComplete,
    note: !auditComplete ? "Audit snapshot is truncated; access categories are unknown." : !instrumentationAvailable ? "No source-inspection instrumentation persisted; access categories are unknown." : !instrumentationComplete ? "Instrumentation is incomplete; some telemetry counters are missing or invalid." : instrumentationComplete && failures.available ? "Current allowlisted access-failure counters only; legacy events are unknown." : "Instrumentation is complete but no access-failure counters were persisted.",
  });
  const missingReservations = snapshot.reservationCompleteness?.missing ?? null;
  const unknownReservationCount = sourceJobsComplete && costs !== null
    ? (missingReservations ?? 0) + costs.filter(row => safeMoney(row?.chargedCents) === null).length
    : null;
  const reservedWorstCaseCents = costs !== null
    ? costs.reduce((sum, row) => sum + (safeMoney(row?.reservedCents) ?? 0), 0)
    : null;
  const knownChargedCents = costs !== null
    ? costs.reduce((sum, row) => sum + (safeMoney(row?.chargedCents) ?? 0), 0)
    : 0;
  const allChargedSafe = costs !== null && costs.every(row => safeMoney(row?.chargedCents) !== null);
  const allReservedSafe = costs !== null && costs.every(row => safeMoney(row?.reservedCents) !== null);
  const costReconstructable = reservationComplete && allChargedSafe && allReservedSafe;
  const reservedComplete = reservationComplete && allReservedSafe;
  const cost = costs === null ? Object.freeze({
    reservedWorstCaseCents: null,
    certifiedProviderCents: null,
    totalChargedCents: null,
    knownChargedCents: 0,
    unknownReservationCount: null,
    source: "ResearchSpendReservation rows not supplied",
    reconstructable: false,
    note: "Unknown or unreconciled cost is not zero.",
  }) : Object.freeze({
    reservedWorstCaseCents: reservedComplete ? reservedWorstCaseCents : null,
    certifiedProviderCents: null,
    totalChargedCents: costReconstructable ? costs.reduce((sum, row) => sum + row.chargedCents, 0) : null,
    knownChargedCents,
    unknownReservationCount,
    source: "ResearchSpendReservation.chargedCents",
    reconstructable: costReconstructable,
    note: !reservationComplete ? "Some source-job reservations were not returned; totalChargedCents is unknown." : !allReservedSafe ? "Some reserved cents are unavailable; reservedWorstCaseCents is unknown." : costs.some(row => row?.chargedCents == null) ? "Some reservations are unreconciled; totalChargedCents is unknown." : "All supplied reservations have charged cents.",
  });
  // Persisted terminal evidence only; never infer a cause from a campaign status.
  const terminalStates = new Set(["PARTIAL", "READY_FOR_REVIEW", "NEEDS_REVIEW"]);
  const partialCodes = new Set(["SOURCE_CONTINUATION_BUDGET_EXHAUSTED", "SOURCE_ZERO_YIELD_EARLY_STOP"]);
  const fullRunStatus = terminalStates.has(snapshot.fullRun?.status) ? snapshot.fullRun.status : null;
  const persistedCode = snapshot.fullRun?.lastCode;
  const stopReason = (fullRunStatus === "PARTIAL" && partialCodes.has(persistedCode)) ||
    (fullRunStatus === "READY_FOR_REVIEW" && persistedCode === "QUALIFIED_TARGET_REACHED") ? persistedCode : null;
  const termination = Object.freeze({
    fullRunStatus, stopReason, source: "ResearchFullRun.status + lastCode",
    reconstructable: stopReason !== null, classification: stopReason === null ? "UNKNOWN" : "SUPPORTED",
  });
  return Object.freeze({ stages, reasonCodes, accessibility, cost, termination,
    overlapWarning: "Stage counts intentionally use different persisted units and must not be added together.",
    workspaceScope: snapshot.scope ?? null,
    readOnly: true,
    collectionCompleteness: Object.freeze({
      observations: observationsComplete,
      tasks: tasksComplete,
      sourceJobs: sourceJobsComplete,
      reservations: reservationComplete,
      batchItems: snapshot.batchCompleteness?.complete === true,
      audits: snapshot.auditCompleteness?.complete === true,
    }),
  });
}
