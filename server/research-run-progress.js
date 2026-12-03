// Read-only, owner-scoped run metrics from persisted worker counters.
// These are units of work, NOT wall-clock completion estimates.
// Never calculate from a fixed timer or authorize another provider call.

import { MAX_SOURCE_CYCLES } from "./research-person-source-cycles.js";

const STAGES = ["DISCOVERY", "EMAIL_TRIAGE", "SOURCE_PREPARE", "SOURCE_RUNNING"];
const terminalEmail = new Set(["REVIEW_REQUIRED", "NO_EMAIL", "BLOCKED", "UNCERTAIN"]);

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function bounded(done, total) {
  return { completed: Math.min(count(done), count(total)),
    total: count(total) };
}

export function projectFullRunStageProgress({
  fullRun, discoveryRun, emailCounts = [], sourceApproval = null,
  sourceCycles = [], timing = null,
}) {
  if (!fullRun || typeof fullRun !== "object" || !Array.isArray(emailCounts) ||
      !Array.isArray(sourceCycles)) {
    throw new TypeError("Persisted full-run counters required");
  }
  const counts = new Map(emailCounts.map(row => [
    row.emailTriageStatus, count(row._count?.id),
  ]));
  const observed = [...counts.values()].reduce((a, b) => a + b, 0);
  const inspected = [...terminalEmail].reduce((a, key) =>
    a + (counts.get(key) ?? 0), 0);
  const totalSourceCalls = count(sourceApproval?.startedCalls) +
    sourceCycles.reduce((a, cycle) => a + count(cycle.startedCalls), 0);
  const source = bounded(totalSourceCalls, fullRun.maxSourceCalls);
  const prepareStage = timing?.stages?.find(stage =>
    stage.key === "SOURCE_PREPARE");
  const preparationDone = prepareStage?.finishedAt != null;
  const progress = {
    DISCOVERY: { ...bounded(discoveryRun?.startedTasks, fullRun.maxDiscoveryCalls),
      unit: "searches started" },
    EMAIL_TRIAGE: { ...bounded(inspected, observed),
      unit: "profiles inspected" },
    SOURCE_PREPARE: { completed: preparationDone ? 1 : 0, total: 1,
      unit: "preparation steps" },
    SOURCE_RUNNING: { ...source, unit: "source searches started",
      currentCycle: sourceCycles.findLast(cycle =>
        ["APPROVED", "RUNNING"].includes(cycle.status))?.cycleIndex ??
        (sourceApproval ? 0 : null),
      cyclesCreated: sourceCycles.length },
  };
  return Object.fromEntries(STAGES.map(stage => [
    stage, Object.freeze(progress[stage]),
  ]));
}

/** Financial counters are authoritative persisted commitments, not receipts.
 * A missing or inconsistent snapshot never becomes an apparently valid total.
 * The caller must read all rows in one authorized repeatable-read snapshot.
 */
export function projectFullRunCost({
  fullRun, discoveryRun, sourceApproval, sourceCycles,
  sourceApprovalAbsentIsZero = false,
}) {
  if (!fullRun) return null;
  const cents = value => Number.isSafeInteger(value) && value >= 0;
  const positive = value => cents(value) && value > 0;
  const approvedMaximumCents = positive(fullRun.maxTotalWorstCaseCents)
    ? fullRun.maxTotalWorstCaseCents : null;
  const incomplete = () => Object.freeze({
    discoveryCommittedCents: null, sourceCommittedCents: null,
    totalCommittedCents: null, approvedMaximumCents, complete: false,
  });
  const consistent = (row, calls, maxCalls) =>
    row && cents(row.committedWorstCaseCents) &&
    positive(row.maxWorstCaseCents) &&
    row.committedWorstCaseCents <= row.maxWorstCaseCents &&
    cents(row[calls]) && positive(row[maxCalls]) &&
    row[calls] <= row[maxCalls] &&
    (row[calls] === 0) === (row.committedWorstCaseCents === 0);
  const scopeFields = ["campaignId", "workspaceId", "ownerId", "provider", "model", "priceVersion"];
  const scopeMatches = row => scopeFields.every(key =>
    typeof fullRun[key] === "string" && fullRun[key].length > 0) &&
    row.campaignId === fullRun.campaignId &&
    row.workspaceId === fullRun.workspaceId && row.ownerId === fullRun.ownerId &&
    row.provider === fullRun.provider && row.model === fullRun.model &&
    row.priceVersion === fullRun.priceVersion;
  if (approvedMaximumCents === null ||
      !positive(fullRun.maxDiscoveryWorstCaseCents) ||
      !positive(fullRun.maxSourceWorstCaseCents) ||
      fullRun.maxDiscoveryWorstCaseCents + fullRun.maxSourceWorstCaseCents !== approvedMaximumCents ||
      !positive(fullRun.maxDiscoveryCalls) || !positive(fullRun.maxSourceCalls) ||
      !consistent(discoveryRun, "startedTasks", "maxTasks") ||
      !scopeMatches(discoveryRun) ||
      discoveryRun.maxWorstCaseCents !== fullRun.maxDiscoveryWorstCaseCents ||
      discoveryRun.maxTasks !== fullRun.maxDiscoveryCalls ||
      !Array.isArray(sourceCycles) || sourceCycles.length > MAX_SOURCE_CYCLES ||
      (sourceApproval !== null && (!sourceApproval ||
        typeof sourceApproval !== "object" || Array.isArray(sourceApproval))) ||
      (sourceApproval === null && (sourceCycles.length || sourceApprovalAbsentIsZero !== true))) {
    return incomplete();
  }
  const sources = sourceApproval ? [sourceApproval, ...sourceCycles] : [];
  if (sources.some(row => !consistent(row, "startedCalls", "maxCalls") ||
      !scopeMatches(row) || row.maxWorstCaseCents > fullRun.maxSourceWorstCaseCents ||
      row.maxCalls > fullRun.maxSourceCalls) ||
      sourceCycles.some((row, i) => row.cycleIndex !== i + 1)) return incomplete();
  const sourceCommittedCents = sources.reduce((sum, row) =>
    sum + row.committedWorstCaseCents, 0);
  const sourceCalls = sources.reduce((sum, row) => sum + row.startedCalls, 0);
  const discoveryCommittedCents = discoveryRun.committedWorstCaseCents;
  const totalCommittedCents = discoveryCommittedCents + sourceCommittedCents;
  if (!cents(sourceCommittedCents) || !cents(totalCommittedCents) ||
      !cents(sourceCalls) || sourceCalls > fullRun.maxSourceCalls ||
      sourceCommittedCents > fullRun.maxSourceWorstCaseCents ||
      totalCommittedCents > approvedMaximumCents) return incomplete();
  return Object.freeze({ discoveryCommittedCents, sourceCommittedCents,
    totalCommittedCents, approvedMaximumCents, complete: true });
}
