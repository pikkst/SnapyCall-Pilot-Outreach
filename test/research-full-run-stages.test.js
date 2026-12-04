import test from "node:test";
import { useReviewedResearchClock } from "./helpers/reviewed-research-clock.js";

useReviewedResearchClock();
import assert from "node:assert/strict";
import { tickFullRunStages, transitionFullRunStage,
  stopFullRunSourceAtGoal, stopFullRunSourceOnZeroYield, checkEnrolledSourceStopLocked,
  recoverDiscoveryQualityStop }
  from "../server/research-full-run-stages.js";
import { requireResearchPriceEnvelope }
  from "../server/research-price-policy.js";
import { personSourceFingerprint }
  from "../server/research-person-source-queue.js";
import { personSourceJobSnapshot }
  from "../server/research-person-source-approval.js";

const price = requireResearchPriceEnvelope({
  provider: "gemini", model: "gemini-3-flash-preview",
});
const scope = {
  campaignId: "cmabcdefghijklmnopqrstu",
  workspaceId: "cmabcdefghijklmnopqrstv",
  ownerId: "cmabcdefghijklmnopqrstw",
};
const now = new Date("2026-11-18T15:35:00Z");
function fixture({ stage = "DISCOVERY", status = "PARTIAL",
  triageStatus = "IDLE", observations = 2, qualified = 0,
  jobs = 2, sourceStatus = null, expires = false,
  discoveryPaused = false, uncertainSourceJobs = 0,
  model = "gemini-3-flash-preview" } = {}) {
  const actions = [];
  const full = { id: "cmabcdefghijklmnopqrsfull",
    ...scope, status: stage, provider: "gemini", model,
    priceVersion: price.priceVersion,
    targetQualifiedContacts: 100,
    maxSourceCalls: 1, maxSourceWorstCaseCents: price.worstCaseCents,
    maxEmailInspectionPages: 250, publicInspectionAuthorized: true,
    expiresAt: new Date(now.getTime() + (expires ? -1000 : 600000)),
  };
  const db = {
    researchFullRun: { findFirst: async () => full },
    researchCampaign: { findFirst: async () => ({
      id: scope.campaignId, status, emailTriageStatus: triageStatus,
    }) },
    researchCampaignObservation: { count: async () => observations },
    researchCampaignRun: { findUnique: async () => ({
      status: discoveryPaused ? "PAUSED" : "RUNNING",
      expiresAt: new Date(now.getTime() + 600000),
    }) },
    researchPersonSourceApproval: { findUnique: async () => sourceStatus
      ? { ...scope, status: sourceStatus, provider: full.provider,
        model: full.model, priceVersion: full.priceVersion,
        publicInspectionAuthorized: true } : null },
    researchPersonSourceJob: { count: async ({ where } = {}) =>
      where?.OR ? uncertainSourceJobs : jobs },
    aiSetting: { findUnique: async () => ({
      provider: "gemini", model: "gemini-3-flash-preview",
    }) },
  };
  const input = {
    now: () => now,
    progress: async () => ({
      reliable: true, qualifiedEvidence: qualified,
    }),
    createSourceCycle: async (_, owner) => {
      assert.equal(owner.campaignId, scope.campaignId);
      actions.push("cycle-exhausted");
      return { status: "EXHAUSTED", code: "NO_UNATTEMPTED_SOURCE_JOBS" };
    },
    stopZeroYield: async (_, owner) => {
      assert.equal(owner.campaignId, scope.campaignId);
      return { status: "WAITING", code: "ZERO_YIELD_NOT_REACHED" };
    },
    stopAtGoal: async (_, owner) => {
      assert.equal(owner.campaignId, scope.campaignId);
      actions.push("atomic-source-stop");
      return { status: "READY_FOR_REVIEW",
        code: "QUALIFIED_TARGET_REACHED" };
    },
    transition: async (_, owner, args) => {
      assert.equal(owner.campaignId, scope.campaignId);
      assert.equal(args.from, stage);
      actions.push("stage:" + args.to);
      return { status: args.to, code: args.code };
    },
    approveTriage: async (_, args, options) => {
      actions.push("triage");
      assert.equal(args.confirmPublicInspection, true);
      assert.equal(args.confirmSkipUninspectable, true);
      assert.equal(args.maxPages, 250);
      // The controller must require the charter to still be in DISCOVERY.
      assert.equal(options?.requireFullRunStage, "DISCOVERY");
      return { code: "EMAIL_TRIAGE_APPROVED" };
    },
    enqueue: async (_, args) => {
      actions.push("queue");
      assert.equal(args.confirmQueuePreparation, true);
      return { status: 200, jobsAdded: jobs, jobsTotal: jobs };
    },
    approveSource: async (_, args) => {
      actions.push("source-approval");
      assert.equal(args.input.maxCalls, 1);
      assert.equal(args.input.maxWorstCaseCents, price.worstCaseCents);
      assert.equal(args.input.confirmPublicInspection, true);
      assert.equal(args.input.confirmNoAutomaticRetry, true);
      return { code: "SOURCE_RUN_APPROVED" };
    },
  };
  return { db, full, input, actions };
}

test("discovery still running never starts a second stage or reports 100 emails", async () => {
  const f = fixture({ status: "RUNNING" });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.code, "DISCOVERY_RUNNING");
  assert.deepEqual(f.actions, []);
});

test("one up-front approval transitions to bounded public email inspection", async () => {
  const f = fixture();
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "EMAIL_TRIAGE");
  assert.deepEqual(f.actions, ["triage", "stage:EMAIL_TRIAGE"]);
});

// A competing worker moved the charter out of DISCOVERY after this tick read
// it. The approval refuses from the locked state; the tick must then neither
// move the stage nor treat the refusal as a reconciliation outcome.
test("a charter that left DISCOVERY mid-tick blocks inspection without a stage move", async () => {
  const f = fixture();
  f.input.approveTriage = async (_, args, options) => {
    assert.equal(options?.requireFullRunStage, "DISCOVERY");
    f.actions.push("triage");
    return { status: 409, code: "FULL_RUN_STAGE_CHANGED" };
  };
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "UNCHANGED");
  assert.equal(result.code, "FULL_RUN_STAGE_ALREADY_CHANGED");
  assert.deepEqual(f.actions, ["triage"],
    "the competing transition owns the stage");
});

test("all opaque citations go directly to distinct person-source queue", async () => {
  const f = fixture();
  f.input.approveTriage = async () => {
    f.actions.push("triage");
    return { code: "EMAIL_TRIAGE_DIRECT_SOURCE_REQUIRED" };
  };
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "SOURCE_PREPARE");
  assert.deepEqual(f.actions, ["triage", "stage:SOURCE_PREPARE"]);
});

test("running email-triage is not repeated on restart", async () => {
  const f = fixture({ triageStatus: "RUNNING" });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "EMAIL_TRIAGE");
  assert.deepEqual(f.actions, ["stage:EMAIL_TRIAGE"]);
});

test("terminal public inspection advances without duplicate web authorization", async () => {
  const f = fixture({ stage: "EMAIL_TRIAGE", triageStatus: "COMPLETED" });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "SOURCE_PREPARE");
  assert.deepEqual(f.actions, ["stage:SOURCE_PREPARE"]);
});

test("source stage preparation consumes only the originally approved tariff", async () => {
  const f = fixture({ stage: "SOURCE_PREPARE" });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "SOURCE_RUNNING");
  assert.deepEqual(f.actions,
    ["queue", "source-approval", "stage:SOURCE_RUNNING"]);
});

test("pre-existing persisted source approval resumes without extra authorization", async () => {
  const f = fixture({ stage: "SOURCE_PREPARE", sourceStatus: "RUNNING" });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "SOURCE_RUNNING");
  assert.deepEqual(f.actions, ["stage:SOURCE_RUNNING"]);
});

test("changed provider or vanished price blocks automatic paid stage", async () => {
  const f = fixture({ stage: "SOURCE_PREPARE", model: "other-model" });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "NEEDS_REVIEW");
  assert.deepEqual(f.actions, ["queue", "stage:NEEDS_REVIEW"]);
});

test("100 verified person emails are ready for review; never auto-sent", async () => {
  const f = fixture({ stage: "SOURCE_RUNNING", qualified: 100 });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "READY_FOR_REVIEW");
  assert.deepEqual(f.actions, ["atomic-source-stop"]);
});

test("completed source stage with 0 emails remains partial", async () => {
  const f = fixture({ stage: "SOURCE_RUNNING",
    sourceStatus: "COMPLETED", qualified: 0 });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.code, "NO_UNATTEMPTED_SOURCE_JOBS");
});

test("empty discovery is partial, not completed", async () => {
  const f = fixture({ observations: 0 });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "PARTIAL");
  assert.deepEqual(f.actions, ["stage:PARTIAL"]);
});

test("expired approval never starts public inspection or paid source call", async () => {
  const f = fixture({ expires: true });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "NEEDS_REVIEW");
  assert.deepEqual(f.actions, ["stage:NEEDS_REVIEW"]);
});

test("revoked membership cannot transition a saved full-run stage", async () => {
  let didWrite = false;
  const db = { $transaction: async fn => fn({
    $queryRaw: async chunks => {
      if (chunks.join("?").includes('FROM "PartnerMembership"')) return [];
      throw new Error("Unexpected SQL");
    },
    researchFullRun: { updateMany: async () => { didWrite = true; } },
  }) };
  const result = await transitionFullRunStage(db, scope, {
    from: "DISCOVERY", to: "SOURCE_PREPARE", code: "DONE", now,
  });
  assert.equal(result.code, "WORKSPACE_ACCESS_REVOKED");
  assert.equal(didWrite, false);
});

// A NEEDS_REVIEW reconciliation stop must also revoke a public-inspection
// approval a concurrent tick granted from a stale stage.
function transitionDb({ triageStatus = "RUNNING" } = {}) {
  const writes = [];
  const db = { $transaction: async fn => fn({
    $queryRaw: async chunks => {
      const sql = chunks.join("?");
      if (sql.includes('FROM "PartnerMembership"')) return [{ revokedAt: null }];
      if (sql.includes('FROM "ResearchCampaign"')) return [{ id: scope.campaignId }];
      throw new Error("Unexpected SQL: " + sql);
    },
    researchFullRun: {
      findUnique: async () => ({ id: "full-1", ...scope, status: "DISCOVERY",
        expiresAt: new Date(now.getTime() + 600000) }),
      updateMany: async ({ data }) => {
        writes.push("stage:" + data.status);
        return { count: 1 };
      },
    },
    // The fence must not consult an in-flight count: pausing is
    // unconditional, so reading this would be a gate that reopens the race.
    researchCampaignObservation: { count: async () => {
      throw new Error("INSPECTION_FENCE_MUST_NOT_GATE_ON_IN_FLIGHT_COUNT");
    } },
    researchCampaign: { updateMany: async ({ where, data }) => {
      assert.equal(where.emailTriageStatus, "RUNNING");
      writes.push("inspection:" + data.emailTriageStatus);
      return { count: triageStatus === "RUNNING" ? 1 : 0 };
    } },
    auditEvent: { create: async ({ data }) => {
      writes.push("audit:" + data.metadata.inspectionPaused);
    } },
  }) };
  return { db, writes };
}

test("a NEEDS_REVIEW stop revokes an inspection approval granted from stale state", async () => {
  const { db, writes } = transitionDb();
  const result = await transitionFullRunStage(db, scope, {
    from: "DISCOVERY", to: "NEEDS_REVIEW", code: "DISCOVERY_REQUIRES_REVIEW", now,
  });
  assert.equal(result.status, "NEEDS_REVIEW");
  assert.equal(result.inspectionPaused, 1);
  assert.deepEqual(writes,
    ["stage:NEEDS_REVIEW", "inspection:PAUSED", "audit:1"]);
});

// An in-flight lease must not hold the campaign open. The lease itself is
// untouched; only new claims are stopped.
test("a NEEDS_REVIEW stop pauses regardless of any in-flight inspection", async () => {
  const { db, writes } = transitionDb();
  const result = await transitionFullRunStage(db, scope, {
    from: "DISCOVERY", to: "NEEDS_REVIEW", code: "DISCOVERY_REQUIRES_REVIEW", now,
  });
  assert.equal(result.inspectionPaused, 1);
  assert.deepEqual(writes,
    ["stage:NEEDS_REVIEW", "inspection:PAUSED", "audit:1"]);
});

test("a NEEDS_REVIEW stop with no inspection approval pauses nothing", async () => {
  const { db, writes } = transitionDb({ triageStatus: "IDLE" });
  const result = await transitionFullRunStage(db, scope, {
    from: "DISCOVERY", to: "NEEDS_REVIEW", code: "DISCOVERY_REQUIRES_REVIEW", now,
  });
  assert.equal(result.inspectionPaused, 0);
  assert.deepEqual(writes,
    ["stage:NEEDS_REVIEW", "inspection:PAUSED", "audit:0"]);
});

// Only the reconciliation stop gains the fence. Every other transition keeps
// its existing return shape and audit metadata, byte for byte.
test("a forward stage transition never pauses public inspection", async () => {
  for (const to of ["EMAIL_TRIAGE", "SOURCE_PREPARE", "SOURCE_RUNNING",
    "READY_FOR_REVIEW", "PARTIAL"]) {
    const { db, writes } = transitionDb();
    const result = await transitionFullRunStage(db, scope, {
      from: "DISCOVERY", to, code: "ADVANCE", now,
    });
    assert.deepEqual(result, { status: to, code: "ADVANCE" }, to);
    assert.deepEqual(writes, ["stage:" + to, "audit:undefined"], to);
  }
});

test("goal commit blocks further paid source claims in same locked transaction", async () => {
  const updates = [];
  const full = { ...scope, id: "fullrun-id",
    status: "SOURCE_RUNNING", targetQualifiedContacts: 1,
    model: "gemini-3-flash-preview", provider: "gemini",
    priceVersion: price.priceVersion };
  const source = { ...scope, id: "approval-id", status: "RUNNING",
    model: full.model, provider: full.provider, priceVersion: full.priceVersion };
  const evidence = [{
    name: "Ada Lovelace", category: "AI_AUTOMATION",
    citationUrl: "https://example.org/ada", groundingStatus: "UNCHECKED",
    groundingResolvedUrl: null, groundingProvenance: null,
    emailTriageStatus: "REVIEW_REQUIRED",
    emailTriageCode: "NAMED_EMAIL_EVIDENCE_REVIEW_REQUIRED",
    emailTriageEmail: "ada@example.org",
    emailTriageDigest: "a".repeat(64),
    emailTriageAt: new Date("2026-11-18T15:30:00Z"),
  }];
  const db = { $transaction: async fn => fn({
    $queryRaw: async parts => {
      const sql = parts.join("?");
      if (sql.includes('FROM "PartnerMembership"'))
        return [{ revokedAt: null }];
      if (sql.includes('FROM "ResearchCampaign"'))
        return [{ id: scope.campaignId }];
      throw new Error("Unexpected SQL");
    },
    researchFullRun: {
      findUnique: async () => full,
      updateMany: async ({ data }) => {
        updates.push("full:" + data.status); return { count: 1 };
      },
    },
    researchPersonSourceApproval: {
      findUnique: async () => source,
      updateMany: async ({ data }) => {
        updates.push("source:" + data.status); return { count: 1 };
      },
    },
    researchCampaignObservation: {
      count: async () => 1,
      findMany: async () => evidence,
    },
    researchPersonSourceJob: { count: async () => 0 },
    researchPersonSourceCycle: {
      updateMany: async ({ data }) => {
        updates.push("cycles:" + data.status);
        return { count: 1 };
      },
    },
    auditEvent: { create: async ({ data }) => {
      updates.push("audit");
      assert.equal(data.metadata.sourceNewPaidClaimsStopped, true);
      assert.equal(data.metadata.sendingEnabled, false);
    } },
  }) };
  const result = await stopFullRunSourceAtGoal(db, scope);
  assert.equal(result.status, "READY_FOR_REVIEW");
  assert.deepEqual(updates,
    ["source:TARGET_REACHED", "cycles:TARGET_REACHED", "full:READY_FOR_REVIEW", "audit"]);
});

test("unproven source evidence never stops a paid stage early", async () => {
  const db = { $transaction: async fn => fn({
    $queryRaw: async parts => {
      if (parts.join("?").includes('FROM "PartnerMembership"'))
        return [{ revokedAt: null }];
      return [{ id: scope.campaignId }];
    },
    researchFullRun: { findUnique: async () => ({
      ...scope, id: "fullrun-id", status: "SOURCE_RUNNING",
      targetQualifiedContacts: 100,
      provider: "gemini", model: "gemini-3-flash-preview",
      priceVersion: price.priceVersion,
    }) },
    researchPersonSourceApproval: { findUnique: async () => ({
      ...scope, status: "RUNNING",
      provider: "gemini", model: "gemini-3-flash-preview",
      priceVersion: price.priceVersion,
    }) },
    researchCampaignObservation: { count: async () => 0,
      findMany: async () => [] },
    researchPersonSourceJob: { count: async () => 0 },
    auditEvent: { create: async () => { throw Error("Must not write"); } },
  }) };
  const result = await stopFullRunSourceAtGoal(db, scope);
  assert.equal(result.status, "WAITING");
  assert.equal(result.code, "QUALIFIED_TARGET_NOT_REACHED");
});

test("paused discovery is visible as review-required instead of a running spinner", async () => {
  const f = fixture({ status: "RUNNING", discoveryPaused: true });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "NEEDS_REVIEW");
  assert.equal(result.code, "DISCOVERY_APPROVAL_RECONCILIATION_REQUIRED");
  assert.deepEqual(f.actions, ["stage:NEEDS_REVIEW"]);
});

test("uncertain source bill blocks qualified-target success until reconciled", async () => {
  const f = fixture({ stage: "SOURCE_RUNNING", qualified: 100,
    uncertainSourceJobs: 1 });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "NEEDS_REVIEW");
  assert.equal(result.code, "SOURCE_JOB_BILLING_RECONCILIATION_REQUIRED");
  assert.deepEqual(f.actions, ["stage:NEEDS_REVIEW"]);
});

test("terminal first-stage approval creates a second source cycle without a new user click", async () => {
  const f = fixture({ stage: "SOURCE_RUNNING", sourceStatus: "PARTIAL_BUDGET" });
  f.input.createSourceCycle = async (_, owner) => {
    assert.equal(owner.campaignId, scope.campaignId);
    f.actions.push("new-cycle");
    return { status: "CREATED", code: "SOURCE_CYCLE_APPROVED" };
  };
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "WAITING");
  assert.equal(result.code, "SOURCE_CYCLE_APPROVED");
  assert.deepEqual(f.actions, ["new-cycle"]);
});

test("already-running continuation does not generate another approval", async () => {
  const f = fixture({ stage: "SOURCE_RUNNING", sourceStatus: "COMPLETED" });
  f.input.createSourceCycle = async () => ({ status: "WAITING",
    code: "SOURCE_CYCLE_IN_PROGRESS" });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "WAITING");
  assert.equal(result.code, "SOURCE_CYCLE_IN_PROGRESS");
});

test("zero-yield threshold transitions SOURCE_RUNNING to partial without another source cycle", async () => {
  const f = fixture({ stage: "SOURCE_RUNNING", sourceStatus: "PARTIAL_BUDGET" });
  f.input.stopZeroYield = async () => ({ status: "PARTIAL",
    code: "SOURCE_ZERO_YIELD_EARLY_STOP" });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.code, "SOURCE_ZERO_YIELD_EARLY_STOP");
  assert.deepEqual(f.actions, [], "no source cycle or extra paid approval");
});

function zeroYieldTransaction({ completed = 12, uncertain = false,
  qualified = false, member = true, pendingProof = false,
  noQueued = false, stale = false, noBudget = false,
  alreadyLinked = false } = {}) {
  const updates = [];
  const rows = Array.from({ length: completed }, (_, i) => ({
    observationId: "cmabcdefghijklmnopqrs" + String(i + 100),
    evidenceFingerprint: "a".repeat(64),
    reason: "PERSON_SOURCE_REQUIRED", cycleIndex: 0,
    spendReservationId: null, status: "COMPLETED", attempts: 1,
    proposedSourceUrl: null,
    lastErrorCode: "SOURCE_ALL_PAGES_UNAVAILABLE",
  }));
  const pendingObservation = {
    id: "cmabcdefghijklmnopqrsqueued",
    name: "Ada Lovelace", category: "AI_AUTOMATION",
    citationUrl: "https://example.org/ada",
    groundingStatus: "UNCHECKED", groundingResolvedUrl: null,
    groundingProvenance: null, emailTriageStatus: "BLOCKED",
    candidateId: alreadyLinked ? "cmabcdefghijklmnopqrscandidate" : null,
    personSourceUrl: null,
  };
  if (!noQueued) rows.push({
    observationId: pendingObservation.id,
    evidenceFingerprint: stale ? "f".repeat(64) :
      personSourceFingerprint(pendingObservation),
    cycleIndex: 0, spendReservationId: null,
    reason: "PERSON_SOURCE_REQUIRED",
    status: "QUEUED", attempts: 0, proposedSourceUrl: null,
  });
  if (uncertain) rows.push({ status: "PAUSED", attempts: 1 });
  if (pendingProof) rows[0].proposedSourceUrl = "https://example.org/ada";
  const db = { $transaction: async fn => fn({
    $queryRaw: async parts => {
      if (parts.join("?").includes('FROM "PartnerMembership"')) {
        return member ? [{ revokedAt: null }] : [];
      }
      return [{ id: scope.campaignId }];
    },
    researchFullRun: {
      findUnique: async () => ({ ...scope, id: "full-run",
        status: "SOURCE_RUNNING", provider: "gemini",
        model: "gemini-3-flash-preview", priceVersion: price.priceVersion,
        maxSourceCalls: 30, maxSourceWorstCaseCents: 30 * price.worstCaseCents,
        expiresAt: new Date(now.getTime() + 600000) }),
      updateMany: async ({ data }) => {
        updates.push("full:" + data.status + ":" + data.lastCode);
        return { count: 1 };
      },
    },
    researchPersonSourceApproval: {
      findUnique: async () => ({ ...scope, id: "source-id",
        status: "RUNNING", provider: "gemini",
        model: "gemini-3-flash-preview", priceVersion: price.priceVersion,
        expiresAt: new Date(now.getTime() + 600000),
        worstCasePerCallCents: price.worstCaseCents,
        startedCalls: noBudget ? 30 : 12,
        committedWorstCaseCents: (noBudget ? 30 : 12) * price.worstCaseCents,
        maxCalls: 30, maxWorstCaseCents: 30 * price.worstCaseCents,
        eligibleJobCount: rows.length,
        jobSnapshotHash: personSourceJobSnapshot(rows.map((job, i) => ({
          observationId: job.observationId ??
            "cmabcdefghijklmnopqrsextra" + i,
          evidenceFingerprint: job.evidenceFingerprint ?? "a".repeat(64),
          reason: job.reason ?? "PERSON_SOURCE_REQUIRED",
          status: "QUEUED",
        }))) }),
      updateMany: async ({ data }) => {
        updates.push("approval:" + data.status); return { count: 1 };
      },
    },
    researchPersonSourceCycle: {
      findMany: async () => [],
      updateMany: async ({ data }) => {
        updates.push("cycle:" + data.status); return { count: 1 };
      },
    },
    researchPersonSourceJob: { findMany: async () => rows },
    researchCampaignObservation: {
      count: async () => qualified ? 1 : 0,
      findMany: async ({ where }) => where?.id?.in
        ? (noQueued ? [] : [pendingObservation])
        : qualified ? [{
          name: "Ada Lovelace", category: "AI_AUTOMATION",
          citationUrl: "https://example.org/ada", groundingStatus: "UNCHECKED",
          groundingResolvedUrl: null, groundingProvenance: null,
          emailTriageStatus: "REVIEW_REQUIRED",
          emailTriageCode: "NAMED_EMAIL_EVIDENCE_REVIEW_REQUIRED",
          emailTriageEmail: "ada@example.org",
          emailTriageDigest: "a".repeat(64),
          emailTriageAt: new Date("2026-11-18T15:30:00Z"),
        }] : [],
    },

    auditEvent: { create: async ({ data }) => {
      assert.equal(data.metadata.futurePaidClaimsStopped, true);
      assert.equal(data.metadata.remainingQueuedJobs, 1);
      updates.push("audit");
    } },
  }) };
  return { db, updates };
}

test("bounded zero-yield stop is atomic and retains untouched queued work", async () => {
  const { db, updates } = zeroYieldTransaction();
  const result = await stopFullRunSourceOnZeroYield(db, scope, { now });
  assert.equal(result.code, "SOURCE_ZERO_YIELD_EARLY_STOP");
  assert.equal(result.settledZeroYieldJobs, 12);
  assert.deepEqual(updates, [
    "approval:QUALITY_STOP", "cycle:QUALITY_STOP",
    "full:PARTIAL:SOURCE_ZERO_YIELD_EARLY_STOP", "audit",
  ]);
});

test("zero-yield stop cannot mask incomplete billing, pending proof or revoked rights", async () => {
  for (const options of [
    { completed: 11 }, { uncertain: true }, { pendingProof: true },
    { member: false }, { qualified: true }, { noQueued: true },
    { stale: true }, { noBudget: true }, { alreadyLinked: true },
  ]) {
    const { db, updates } = zeroYieldTransaction(options);
    const result = await stopFullRunSourceOnZeroYield(db, scope, { now });
    assert.notEqual(result.status, "PARTIAL");
    assert.deepEqual(updates, [], JSON.stringify(options));
  }
});


test("enrolled locked stop gate distinguishes every existing quality WAITING outcome", async () => {
  // Exercise the real stop helpers with the existing transaction fixture.
  // This is a gate-classification test, not PostgreSQL or history evidence.
  const cases = [
    { options: { completed: 11 }, expected: null },
    { options: { qualified: true }, expected: null },
    { terminalReview: true, expected: null },
    { options: { noBudget: true }, expected: null },
    { options: { noQueued: true }, expected: null },
    { options: { stale: true }, expected: null },
    { options: { alreadyLinked: true }, expected: null },
    { options: { pendingProof: true }, expected: "SOURCE_JOB_SETTLEMENT_PENDING" },
    { options: { uncertain: true }, uncertainCount: 1,
      expected: "SOURCE_JOB_BILLING_RECONCILIATION_REQUIRED" },
    { approval: { status: "TARGET_REACHED" }, expected: "SOURCE_APPROVAL_NOT_READY" },
    { approval: { expiresAt: new Date(now.getTime() - 1) },
      expected: "SOURCE_AUTHORIZATION_EXPIRED" },
    { approval: { status: "COMPLETED" }, setting: null,
      expected: "APPROVED_PROVIDER_CHANGED" },
    { approval: { status: "COMPLETED", worstCasePerCallCents: price.worstCaseCents + 1 },
      setting: { provider: "gemini", model: "gemini-3-flash-preview" },
      expected: "SOURCE_PRICE_CHANGED" },
  ];
  for (const scenario of cases) {
    const { db, updates } = zeroYieldTransaction(scenario.options);
    await db.$transaction(async tx => {
      if (scenario.terminalReview) {
        const rows = await tx.researchPersonSourceJob.findMany();
        rows.push({ observationId: "cmabcdefghijklmnopqrsreview",
          evidenceFingerprint: "a".repeat(64), reason: "PERSON_SOURCE_REQUIRED",
          cycleIndex: 0, spendReservationId: null, status: "SOURCE_REVIEW_REQUIRED",
          attempts: 1, proposedSourceUrl: "https://example.org/review" });
      }
      const full = await tx.researchFullRun.findUnique();
      const approval = await tx.researchPersonSourceApproval.findUnique();
      tx.researchFullRun.findUnique = async () => ({ ...full, targetQualifiedContacts: 100 });
      tx.researchPersonSourceApproval.findUnique = async () => ({ ...approval, ...scenario.approval });
      tx.researchPersonSourceJob.count = async () => scenario.uncertainCount ?? 0;
      tx.aiSetting = { findUnique: async () => scenario.setting };
      assert.equal(await checkEnrolledSourceStopLocked(tx, scope, now), scenario.expected,
        JSON.stringify(scenario));
      assert.deepEqual(updates, []);
    });
  }
});

// --- P1-01 quality-stop recovery: full-run controller integration ---

test("QUALITY_STOP with observations recovers to PARTIAL and advances to EMAIL_TRIAGE", async () => {
  const f = fixture({ status: "QUALITY_STOP", observations: 8 });
  f.input.recoverQualityStop = async (_db, _scope) => ({
    status: "RECOVERED", code: "DISCOVERY_QUALITY_STOP_RECOVERED", observations: 8,
  });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "EMAIL_TRIAGE");
  assert.deepEqual(f.actions, ["triage", "stage:EMAIL_TRIAGE"]);
});

test("QUALITY_STOP with zero observations moves to PARTIAL with empty code", async () => {
  const f = fixture({ status: "QUALITY_STOP", observations: 0 });
  f.input.recoverQualityStop = async () => ({
    status: "EMPTY", code: "DISCOVERY_QUALITY_STOP_NO_EVIDENCE",
  });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.code, "DISCOVERY_QUALITY_STOP_NO_EVIDENCE");
});

test("QUALITY_STOP with unsettled tasks stays NEEDS_REVIEW", async () => {
  const f = fixture({ status: "QUALITY_STOP" });
  f.input.recoverQualityStop = async () => ({
    status: "BLOCKED", code: "DISCOVERY_BILLING_RECONCILIATION_REQUIRED",
  });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "NEEDS_REVIEW");
  assert.equal(result.code, "DISCOVERY_BILLING_RECONCILIATION_REQUIRED");
  assert.deepEqual(f.actions, ["stage:NEEDS_REVIEW"]);
});

test("QUALITY_STOP with expired full-run approval stops before recovery attempt", async () => {
  const f = fixture({ status: "QUALITY_STOP", expires: true });
  let recoveryCalled = false;
  f.input.recoverQualityStop = async () => { recoveryCalled = true; };
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "NEEDS_REVIEW");
  assert.equal(result.code, "FULL_RUN_APPROVAL_EXPIRED_OR_UNAUTHORIZED");
  assert.equal(recoveryCalled, false,
    "expired approval blocks before quality-stop recovery");
});

test("QUALITY_STOP outside DISCOVERY stage stays NEEDS_REVIEW without recovery attempt", async () => {
  const f = fixture({ stage: "EMAIL_TRIAGE", status: "QUALITY_STOP" });
  let recoveryCalled = false;
  f.input.recoverQualityStop = async () => { recoveryCalled = true; };
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "NEEDS_REVIEW");
  assert.equal(result.code, "DISCOVERY_REQUIRES_REVIEW");
  assert.equal(recoveryCalled, false, "recovery must not be attempted outside DISCOVERY");
});

test("QUALITY_STOP UNCHANGED with terminal currentStatus advances normally", async () => {
  const f = fixture({ status: "QUALITY_STOP", observations: 3 });
  f.input.recoverQualityStop = async () => ({
    status: "UNCHANGED", code: "CAMPAIGN_NOT_QUALITY_STOPPED",
    currentStatus: "PARTIAL",
  });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "EMAIL_TRIAGE");
  assert.deepEqual(f.actions, ["triage", "stage:EMAIL_TRIAGE"]);
});

test("QUALITY_STOP UNCHANGED with non-terminal currentStatus goes to NEEDS_REVIEW", async () => {
  const f = fixture({ status: "QUALITY_STOP" });
  f.input.recoverQualityStop = async () => ({
    status: "UNCHANGED", code: "CAMPAIGN_NOT_QUALITY_STOPPED",
    currentStatus: "RUNNING",
  });
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "NEEDS_REVIEW");
  assert.equal(result.code, "CAMPAIGN_NOT_QUALITY_STOPPED");
});

// --- P1-02 hard-stop preservation ---

test("PAUSED_REVIEW always blocks regardless of observations", async () => {
  const f = fixture({ status: "PAUSED_REVIEW", observations: 50 });
  let recoveryCalled = false;
  f.input.recoverQualityStop = async () => { recoveryCalled = true; };
  const result = await tickFullRunStages(f.db, f.input);
  assert.equal(result.status, "NEEDS_REVIEW");
  assert.equal(result.code, "DISCOVERY_REQUIRES_REVIEW");
  assert.equal(recoveryCalled, false, "recovery must never apply to PAUSED_REVIEW");
  assert.deepEqual(f.actions, ["stage:NEEDS_REVIEW"]);
});

// --- recoverDiscoveryQualityStop standalone tests ---

function recoveryDb({
  member = true, campaignStatus = "QUALITY_STOP",
  fullStatus = "DISCOVERY", fullExpired = false,
  unsettled = 0, observations = 5,
  transitionSuccess = true,
  runStatus = "PAUSED", runCode = "QUALITY_STOP", queuedTasks = 2,
  runFinalizeCount = 1, runFound = true,
} = {}) {
  const events = [];
  const writes = [];
  return {
    db: { $transaction: async fn => fn({
      $queryRaw: async parts => {
        const sql = parts.join("?");
        if (sql.includes('FROM "PartnerMembership"'))
          return member ? [{ revokedAt: null }] : [];
        // Must precede the ResearchCampaign branch: the campaign table name
        // is a prefix of the run table name.
        if (sql.includes('FROM "ResearchCampaignRun"')) {
          assert.match(sql, /FOR UPDATE/,
            "the discovery run row must be locked before finalization");
          return runFound
            ? [{ id: "run-1", status: runStatus, lastCode: runCode }]
            : [];
        }
        if (sql.includes('FROM "ResearchCampaign"'))
          return [{ id: scope.campaignId, status: campaignStatus }];
        throw new Error("Unexpected SQL: " + sql);
      },
      researchFullRun: { findUnique: async () => ({
        ...scope, status: fullStatus,
        expiresAt: new Date(now.getTime() + (fullExpired ? -1000 : 600000)),
      }) },
      researchCampaignTask: {
        count: async () => unsettled,
        updateMany: async () => {
          writes.push("fence-queued");
          return { count: queuedTasks };
        },
      },
      researchCampaignRun: {
        updateMany: async ({ where, data }) => {
          // The finalization CAS must re-prove the quality-stop code.
          assert.equal(where.status, "PAUSED");
          assert.equal(where.lastCode, "QUALITY_STOP");
          writes.push("run:" + data.status);
          return { count: runFinalizeCount };
        },
      },
      researchCampaignObservation: { count: async () => observations },
      researchCampaign: { updateMany: async () => ({
        count: transitionSuccess ? 1 : 0 }) },
      auditEvent: { create: async ({ data }) => {
        events.push(data.action);
        assert.equal(data.metadata.newDiscoveryAuthorized, false);
        assert.equal(data.metadata.automaticProviderRetry, false);
        assert.equal(data.metadata.contactCreated, false);
        assert.equal(data.metadata.sendingEnabled, false);
      } },
    }) },
    events,
    writes,
  };
}

test("recovery succeeds, fences queued tasks and finalizes discovery run", async () => {
  const { db, events, writes } = recoveryDb();
  const result = await recoverDiscoveryQualityStop(db, scope, { now });
  assert.equal(result.status, "RECOVERED");
  assert.equal(result.observations, 5);
  assert.equal(result.fencedQueuedTasks, 2);
  assert.deepEqual(events, ["research.campaign.quality-stop.recovered"]);
  // The campaign transition is the only fallible status return and runs
  // first; the run finalization and task fencing follow it.
  assert.deepEqual(writes, ["run:COMPLETED", "fence-queued"]);
});

test("recovery blocked when the discovery run row is absent", async () => {
  const { db, events, writes } = recoveryDb({ runFound: false });
  const result = await recoverDiscoveryQualityStop(db, scope, { now });
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.code, "DISCOVERY_RUN_NOT_FOUND");
  assert.deepEqual(events, []);
  assert.deepEqual(writes, []);
});

test("recovery blocked by revoked workspace membership", async () => {
  const { db, events } = recoveryDb({ member: false });
  const result = await recoverDiscoveryQualityStop(db, scope, { now });
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.code, "WORKSPACE_ACCESS_REVOKED");
  assert.deepEqual(events, []);
});

test("recovery blocked when campaign is not QUALITY_STOP", async () => {
  const { db, events } = recoveryDb({ campaignStatus: "RUNNING" });
  const result = await recoverDiscoveryQualityStop(db, scope, { now });
  assert.equal(result.status, "UNCHANGED");
  assert.equal(result.code, "CAMPAIGN_NOT_QUALITY_STOPPED");
  assert.equal(result.currentStatus, "RUNNING");
  assert.deepEqual(events, []);
});

test("recovery blocked when campaign is explicitly cancelled", async () => {
  const { db, events } = recoveryDb({ campaignStatus: "CANCELLED" });
  const result = await recoverDiscoveryQualityStop(db, scope, { now });
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.code, "CAMPAIGN_CANCELLED");
  assert.deepEqual(events, []);
});

test("recovery blocked when discovery run is not settled", async () => {
  const { db, events } = recoveryDb({ runStatus: "RUNNING" });
  const result = await recoverDiscoveryQualityStop(db, scope, { now });
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.code, "DISCOVERY_RUN_NOT_SETTLED");
  assert.deepEqual(events, []);
});

test("recovery skips run finalization when a prior recovery already finalized it", async () => {
  const { db, writes } = recoveryDb({ runStatus: "COMPLETED",
    runCode: "DISCOVERY_FINALIZED_FOR_DOWNSTREAM" });
  const result = await recoverDiscoveryQualityStop(db, scope, { now });
  assert.equal(result.status, "RECOVERED");
  assert.deepEqual(writes, ["fence-queued"],
    "no run update when already finalized");
});

// A settled run is not proof of a quality stop. Only the code the campaign
// quality gate persists, or a prior recovery's own finalization, qualifies.
for (const [runStatus, runCode] of [
  ["PAUSED", "RUN_EXECUTION_UNCERTAIN"],
  ["PAUSED", "RUN_APPROVAL_EXPIRED"],
  ["PAUSED", "USER_STOPPED"],
  ["PAUSED", "GOOGLE_SEARCH_DAILY_LIMIT"],
  ["PAUSED", "RUN_LIMIT_REACHED"],
  ["PAUSED", null],
  ["COMPLETED", "CAMPAIGN_FINISHED"],
  ["COMPLETED", "QUALITY_STOP"],
  ["COMPLETED", null],
]) {
  test(`recovery blocked when settled run reason is ${runStatus}/${runCode}`, async () => {
    const { db, events, writes } = recoveryDb({ runStatus, runCode });
    const result = await recoverDiscoveryQualityStop(db, scope, { now });
    assert.equal(result.status, "BLOCKED");
    assert.equal(result.code, "DISCOVERY_RUN_NOT_QUALITY_STOPPED");
    assert.deepEqual(events, []);
    assert.deepEqual(writes, [], "no task fencing or run write");
  });
}

// The run row is locked, so a missed finalization CAS means the settlement
// contract was violated. It must roll the whole recovery back, never commit
// a recovered campaign alongside an unfinalized discovery run.
test("recovery rolls back entirely when the run finalization CAS misses", async () => {
  const { db, events, writes } = recoveryDb({ runFinalizeCount: 0 });
  await assert.rejects(
    () => recoverDiscoveryQualityStop(db, scope, { now }),
    /DISCOVERY_RUN_FINALIZATION_CAS_CONFLICT/,
  );
  assert.deepEqual(events, [], "no audit event is written");
  assert.deepEqual(writes, ["run:COMPLETED"],
    "task fencing is never reached");
});

test("recovery blocked when full-run is not in DISCOVERY", async () => {
  const { db, events } = recoveryDb({ fullStatus: "EMAIL_TRIAGE" });
  const result = await recoverDiscoveryQualityStop(db, scope, { now });
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.code, "FULL_RUN_NOT_IN_DISCOVERY");
  assert.deepEqual(events, []);
});

test("recovery blocked by expired full-run approval", async () => {
  const { db, events } = recoveryDb({ fullExpired: true });
  const result = await recoverDiscoveryQualityStop(db, scope, { now });
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.code, "FULL_RUN_APPROVAL_EXPIRED");
  assert.deepEqual(events, []);
});

test("recovery blocked by unsettled tasks requiring billing reconciliation", async () => {
  const { db, events } = recoveryDb({ unsettled: 2 });
  const result = await recoverDiscoveryQualityStop(db, scope, { now });
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.code, "DISCOVERY_BILLING_RECONCILIATION_REQUIRED");
  assert.deepEqual(events, []);
});

test("recovery with zero observations returns EMPTY", async () => {
  const { db, events } = recoveryDb({ observations: 0 });
  const result = await recoverDiscoveryQualityStop(db, scope, { now });
  assert.equal(result.status, "EMPTY");
  assert.equal(result.code, "DISCOVERY_QUALITY_STOP_NO_EVIDENCE");
  assert.deepEqual(events, []);
});

test("recovery blocked by CAS race on campaign transition", async () => {
  const { db, events } = recoveryDb({ transitionSuccess: false });
  const result = await recoverDiscoveryQualityStop(db, scope, { now });
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.code, "CAMPAIGN_QUALITY_STOP_TRANSITION_RACE");
  assert.deepEqual(events, []);
});

test("recovery rejects invalid clock", async () => {
  const { db } = recoveryDb();
  await assert.rejects(
    () => recoverDiscoveryQualityStop(db, scope, { now: "not-a-date" }),
    { name: "TypeError" },
  );
});
