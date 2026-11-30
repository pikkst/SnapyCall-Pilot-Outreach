import test from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { loadResearchFunnelSnapshot } from "../server/research-funnel-snapshot-loader.js";
import { preflightHistoricalFunnelAudit } from "../server/research-funnel-audit-preflight.js";
import { summarizeResearchFunnel } from "../server/research-funnel-baseline.js";
import { transitionFullRunStage } from "../server/research-full-run-stages.js";
import { assertAuditFixtureUrls, verifyAuditFixtureConnections } from "./helpers/audit-postgres-target.js";
import { execFileSync } from "node:child_process";

const integration = process.env.AI98_TEST_POSTGRES === "isolated-ci";
const DIGEST = "a".repeat(64);

function id(suffix) {
  return `cm${suffix.padEnd(20, "x")}`.slice(0, 24);
}

const SCOPE = {
  environment: "local-read-only",
  expectedDatabase: "snapycall_ci",
  expectedRole: "audit_reader",
};

async function createSyntheticCampaign(writer, nonce, observationCount = 17) {
  const user = await writer.partnerUser.create({
    data: {
      emailNormalized: `rd02c-${nonce}@example.org`,
      googleSub: `rd02c-${nonce}`,
    },
  });
  const workspace = await writer.partner.create({
    data: { name: `RD02C ${nonce}` },
  });
  await writer.partnerMembership.create({
    data: {
      partnerId: workspace.id,
      userId: user.id,
      inviteStatus: "ACCEPTED",
    },
  });

  const campaign = await writer.researchCampaign.create({
    data: {
      workspaceId: workspace.id,
      ownerId: user.id,
      idempotencyKey: `rd02c-${nonce}`,
      query: "synthetic zero-yield rehearsal",
      targetCount: observationCount,
      planVersion: "rd02c-rehearsal",
      status: "PARTIAL",
    },
  });

  const task = await writer.researchCampaignTask.create({
    data: {
      campaignId: campaign.id,
      taskIndex: 0,
      taskKey: `rd02c-${nonce}`,
      query: "synthetic",
      region: "global",
      facet: "synthetic",
      resultLimit: 1,
      status: "COMPLETED",
      attempts: 1,
      observedCount: observationCount,
    },
  });

  const observedAt = new Date("2026-11-20T00:00:00Z");
  const observations = [];
  for (let i = 0; i < observationCount; i++) {
    observations.push(
      await writer.researchCampaignObservation.create({
        data: {
          campaignId: campaign.id,
          taskId: task.id,
          evidenceKey: `rd02c-obs-${nonce}-${i}`,
          name: `Synthetic Person ${i}`,
          category: "COACHING",
          citationUrl: `https://example.invalid/person/${i}`,
          status: "UNVERIFIED",
          groundingStatus: "UNCHECKED",
          emailTriageStatus: "NO_EMAIL",
          emailTriageCode: null,
          emailTriageEmail: null,
          emailTriageDigest: null,
          emailTriageAt: null,
          personSourceUrl: null,
          personSourceProvenance: null,
          personSourceVerifiedAt: null,
          candidateId: null,
          rationale: "synthetic fixture",
          observedAt,
        },
      }),
    );
  }

  const res1Id = randomUUID();
  const res2Id = randomUUID();
  await writer.researchSpendReservation.create({
    data: {
      id: res1Id,
      ownerId: user.id,
      workspaceId: workspace.id,
      monthUtc: new Date("2026-11-20T00:00:00.000Z"),
      reservedCents: 500,
      chargedCents: 300,
      status: "SETTLED",
    },
  });
  await writer.researchSpendReservation.create({
    data: {
      id: res2Id,
      ownerId: user.id,
      workspaceId: workspace.id,
      monthUtc: new Date("2026-11-20T00:00:00.000Z"),
      reservedCents: 200,
      chargedCents: null,
      status: "RESERVED",
    },
  });

  for (let i = 0; i < 10; i++) {
    await writer.researchPersonSourceJob.create({
      data: {
        campaignId: campaign.id,
        observationId: observations[i]?.id,
        spendReservationId: i === 0 ? res1Id : i === 1 ? res2Id : undefined,
        evidenceFingerprint: DIGEST,
        reason: "PERSON_SOURCE",
        status: "COMPLETED",
        attempts: 1,
        proposedSourceUrl: `https://example.invalid/source/${i}`,
        lastErrorCode: "SOURCE_ALL_PAGES_UNAVAILABLE",
      },
    });
  }

  await writer.auditEvent.create({
    data: {
      actorId: user.id,
      action: "research.person-source.attempt.settled",
      entityId: campaign.id,
      metadata: {
        campaignId: campaign.id,
        workspaceId: workspace.id,
        sourceInspection: {
          attempted: 10,
          accessFailures: { robots: 4, redirect: 0, dns: 0, http: 3, timeout: 0, content: 0, linked: 0, other: 0 },
        },
      },
    },
  });

  await writer.researchCampaignRun.create({
    data: {
      campaignId: campaign.id,
      workspaceId: workspace.id,
      ownerId: user.id,
      provider: "tavily",
      model: "gemini-3",
      priceVersion: "rd02c-test",
      worstCasePerCallCents: 100,
      maxTasks: 24,
      maxWorstCaseCents: 500,
      startedTasks: 1,
      committedWorstCaseCents: 300,
      status: "COMPLETED",
      expiresAt: new Date("2026-12-20T00:00:00.000Z"),
    },
  });

  // Persist the actual runtime stage transition; do not fabricate a zero-yield
  // early-stop audit event for continuation-budget exhaustion.
  await writer.researchFullRun.create({
    data: {
      campaignId: campaign.id,
      workspaceId: workspace.id,
      ownerId: user.id,
      provider: "tavily",
      model: "gemini-3",
      priceVersion: "rd02c-test",
      targetQualifiedContacts: 100,
      maxDiscoveryCalls: 10,
      maxSourceCalls: 10,
      maxEmailInspectionPages: 17,
      maxDiscoveryWorstCaseCents: 10000,
      maxSourceWorstCaseCents: 25000,
      maxTotalWorstCaseCents: 50000,
      publicInspectionAuthorized: true,
      status: "SOURCE_RUNNING",
      lastCode: "SOURCE_STAGE_APPROVED_FROM_FULL_RUN",
      expiresAt: new Date("2026-12-20T00:00:00.000Z"),
    },
  });

  const stopped = await transitionFullRunStage(writer,
    { campaignId: campaign.id, workspaceId: workspace.id, ownerId: user.id },
    { from: "SOURCE_RUNNING", to: "PARTIAL", code: "SOURCE_CONTINUATION_BUDGET_EXHAUSTED", now: observedAt });
  assert.deepEqual(stopped, { status: "PARTIAL", code: "SOURCE_CONTINUATION_BUDGET_EXHAUSTED" });
  return { user, workspace, campaign, task, observations };
}

test(
  "synthetic zero-yield campaign: loader + reducer reproduce the known failure pattern",
  { skip: !integration },
  async () => {
    assertAuditFixtureUrls();
    const writer = new PrismaClient();
    const db = new PrismaClient({ datasourceUrl: process.env.AUDIT_DATABASE_URL });
    const nonce = randomUUID().slice(0, 8);
    try {
      await verifyAuditFixtureConnections(writer, db);
      await verifyAuditFixtureConnections(writer, db);
      const { campaign, workspace, user } = await createSyntheticCampaign(writer, nonce, 17);

      const scope = {
        ...SCOPE,
        campaignId: campaign.id,
        workspaceId: workspace.id,
        ownerId: user.id,
      };

      // --- Preflight through the restricted role ---
      const preflight = await preflightHistoricalFunnelAudit(db, scope);
      assert.equal(preflight.ok, true);
      assert.equal(preflight.readOnly, true);
      assert.equal(preflight.database, "snapycall_ci");
      assert.equal(preflight.role, "audit_reader");

      // --- Snapshot + reduction through the restricted role ---
      const snapshot = await loadResearchFunnelSnapshot(db, scope);
      assert.equal(snapshot.readOnly, true);
      assert.equal(snapshot.code, undefined);
      assert.equal(snapshot.completeness.complete, true);
      assert.equal(snapshot.completeness.totalObservations, 17);
      assert.equal(snapshot.completeness.returnedObservations, 17);
      assert.equal(snapshot.campaign.status, "PARTIAL");
      assert.equal(snapshot.taskCompleteness.complete, true);
      assert.equal(snapshot.sourceJobCompleteness.complete, true);
      assert.equal(snapshot.reservationCompleteness.complete, true);
      assert.equal(snapshot.batchCompleteness.complete, true);
      assert.equal(snapshot.auditCompleteness.complete, true);

      const report = summarizeResearchFunnel(snapshot);
      assert.equal(report.stages.observations.value, 17);
      assert.equal(report.stages.observations.denominator, null);
      assert.equal(report.stages.distinctProfessionals.value, 17);
      assert.equal(report.stages.distinctProfessionals.denominator, 17);
      assert.equal(report.stages.readablePages.value, 17);
      assert.equal(report.stages.sourceJobsPlanned.value, 10);
      assert.equal(report.stages.sourceJobsAttempted.value, 10);
      assert.equal(report.stages.sourceJobsCompleted.value, 10);
      assert.equal(report.stages.namedPersonEmailEvidence.value, 0);
      assert.equal(report.stages.qualifiedEvidence.value, 0);
      assert.equal(report.stages.qualifiedEvidence.reconstructable, true);
      assert.equal(report.stages.humanAcceptedContacts.value, null);
      assert.equal(report.readOnly, true);

      // Cost: reconciled 300, one unreconciled reservation -> unknown.
      assert.equal(report.cost.reservedWorstCaseCents, 700);
      assert.equal(report.cost.certifiedProviderCents, null);
      assert.equal(report.cost.knownChargedCents, 300);
      assert.equal(report.cost.unknownReservationCount, 1);
      assert.equal(report.cost.totalChargedCents, null);
      assert.equal(report.cost.reconstructable, false);

      // Reason codes: partial counts are not complete campaign totals.
      assert.equal(report.reasonCodes.sourceJobs.counts.SOURCE_ALL_PAGES_UNAVAILABLE, 10);
      assert.equal(report.reasonCodes.sourceJobs.reconstructable, true);

      // Access metadata available.
      assert.ok(report.accessibility.counts);
      assert.equal(report.accessibility.counts.robots, 4);
      assert.equal(report.accessibility.counts.http, 3);

      // Termination evidence: terminal campaign state, full-run stop code
      // persisted and reproducible through the audit path.
      assert.equal(snapshot.campaign.status, "PARTIAL");
      assert.equal(snapshot.fullRun.status, "PARTIAL");
      assert.equal(snapshot.fullRun.lastCode, "SOURCE_CONTINUATION_BUDGET_EXHAUSTED");
      const cli = JSON.parse(execFileSync(process.execPath, ["scripts/research-funnel-baseline.mjs", campaign.id], {
        encoding: "utf8", env: { ...process.env, DATABASE_URL: process.env.AUDIT_DATABASE_URL,
          APP_ENVIRONMENT: SCOPE.environment, RD01_AUDIT_DATABASE: SCOPE.expectedDatabase,
          RD01_AUDIT_ROLE: SCOPE.expectedRole, RESEARCH_WORKSPACE_ID: workspace.id, RESEARCH_OWNER_ID: user.id },
      }));
      assert.equal(cli.status, "ok");
      assert.equal(cli.termination.fullRunStatus, "PARTIAL");
      assert.equal(cli.termination.stopReason, "SOURCE_CONTINUATION_BUDGET_EXHAUSTED");
      assert.equal(cli.reasonCodes.historicalAuditActions["research.full-run.zero-yield.stopped"], undefined);
      assert.equal(cli.termination.reconstructable, true);
      assert.equal(cli.collectionCompleteness.sourceJobs, true);

      // Sanitization: no personal emails or names in output.
      const output = JSON.stringify(report);
      assert.equal(output.includes("@example.org"), false);
      assert.equal(output.includes("Synthetic Person"), false);

      // --- Revoked membership fails closed ---
      await writer.partnerMembership.update({
        where: { partnerId_userId: { partnerId: workspace.id, userId: user.id } },
        data: { revokedAt: new Date() },
      });
      const revoked = await loadResearchFunnelSnapshot(db, scope);
      assert.equal(revoked.code, "WORKSPACE_ACCESS_REVOKED");
    } finally {
      await db.$disconnect();
      await writer.$disconnect();
    }
  },
);

test(
  "synthetic positive control: named-email evidence qualifies without acceptance",
  { skip: !integration },
  async () => {
    assertAuditFixtureUrls();
    const writer = new PrismaClient();
    const db = new PrismaClient({ datasourceUrl: process.env.AUDIT_DATABASE_URL });
    const nonce = randomUUID().slice(0, 8);
    try {
      await verifyAuditFixtureConnections(writer, db);


      const user = await writer.partnerUser.create({
        data: { emailNormalized: `rd02c-pos-${nonce}@example.org`, googleSub: `rd02c-pos-${nonce}` },
      });
      const workspace = await writer.partner.create({ data: { name: `RD02C-Pos ${nonce}` } });
      await writer.partnerMembership.create({
        data: { partnerId: workspace.id, userId: user.id, inviteStatus: "ACCEPTED" },
      });
      const campaign = await writer.researchCampaign.create({
        data: {
          workspaceId: workspace.id,
          ownerId: user.id,
          idempotencyKey: `rd02c-pos-${nonce}`,
          query: "synthetic",
          targetCount: 1,
          planVersion: "rd02c-rehearsal",
          status: "PARTIAL",
        },
      });
      const task = await writer.researchCampaignTask.create({
        data: {
          campaignId: campaign.id, taskIndex: 0, taskKey: `rd02c-pos-${nonce}`,
          query: "synthetic", region: "global", facet: "synthetic", resultLimit: 1,
          status: "COMPLETED", attempts: 1, observedCount: 1,
        },
      });
      const observedAt = new Date();
      await writer.researchCampaignObservation.create({
        data: {
          campaignId: campaign.id, taskId: task.id,
          evidenceKey: `rd02c-pos-${nonce}`,
          name: "Synthetic Qualified Person", category: "COACHING",
          citationUrl: "https://example.org/person",
          rationale: "synthetic fixture",
          emailTriageStatus: "REVIEW_REQUIRED",
          emailTriageCode: "NAMED_EMAIL_EVIDENCE_REVIEW_REQUIRED",
          emailTriageEmail: "qualified.synthetic@example.org",
          emailTriageDigest: DIGEST,
          emailTriageAt: observedAt,
          personSourceUrl: "https://example.org/person",
          personSourceProvenance: "AI98_EXPLICIT_SCOPED_PERSON_EMAIL_ON_SHARED_SOURCE",
          personSourceVerifiedAt: observedAt,
        },
      });
      await writer.researchFullRun.create({
        data: {
          campaignId: campaign.id,
          workspaceId: workspace.id,
          ownerId: user.id,
          provider: "tavily",
          model: "gemini-3",
          priceVersion: "rd02c-test",
          targetQualifiedContacts: 1,
          maxDiscoveryCalls: 10,
          maxSourceCalls: 10,
          maxEmailInspectionPages: 1,
          maxDiscoveryWorstCaseCents: 10000,
          maxSourceWorstCaseCents: 25000,
          maxTotalWorstCaseCents: 50000,
          publicInspectionAuthorized: true,
          status: "READY_FOR_REVIEW",
          lastCode: "QUALIFIED_TARGET_REACHED",
          expiresAt: new Date("2026-12-20T00:00:00.000Z"),
        },
      });
      const scope = { ...SCOPE, campaignId: campaign.id, workspaceId: workspace.id, ownerId: user.id };
      const snapshot = await loadResearchFunnelSnapshot(db, scope);
      const report = summarizeResearchFunnel(snapshot);
      assert.equal(report.stages.qualifiedEvidence.value, 1);
      assert.equal(report.stages.qualifiedEvidence.reconstructable, true);
      assert.equal(report.stages.humanAcceptedContacts.value, null);
      assert.equal(snapshot.fullRun.status, "READY_FOR_REVIEW");
      assert.equal(report.termination.stopReason, "QUALIFIED_TARGET_REACHED");
    } finally {
      await db.$disconnect();
      await writer.$disconnect();
    }
  },
);

test(
  "synthetic incomplete-data scenario leaves dependent metrics unknown",
  { skip: !integration },
  async () => {
    assertAuditFixtureUrls();
    const writer = new PrismaClient();
    const db = new PrismaClient({ datasourceUrl: process.env.AUDIT_DATABASE_URL });
    const nonce = randomUUID().slice(0, 8);
    try {
      await verifyAuditFixtureConnections(writer, db);


      const user = await writer.partnerUser.create({
        data: { emailNormalized: `rd02c-inc-${nonce}@example.org`, googleSub: `rd02c-inc-${nonce}` },
      });
      const workspace = await writer.partner.create({ data: { name: `RD02C-Inc ${nonce}` } });
      await writer.partnerMembership.create({
        data: { partnerId: workspace.id, userId: user.id, inviteStatus: "ACCEPTED" },
      });
      const campaign = await writer.researchCampaign.create({
        data: {
          workspaceId: workspace.id,
          ownerId: user.id,
          idempotencyKey: `rd02c-inc-${nonce}`,
          query: "synthetic",
          targetCount: 400,
          planVersion: "rd02c-rehearsal",
          status: "PARTIAL",
        },
      });
      const task = await writer.researchCampaignTask.create({
        data: {
          campaignId: campaign.id, taskIndex: 0, taskKey: `rd02c-inc-${nonce}`,
          query: "synthetic", region: "global", facet: "synthetic", resultLimit: 1,
          status: "COMPLETED", attempts: 1, observedCount: 1,
        },
      });
      await writer.researchCampaignObservation.create({
        data: {
          campaignId: campaign.id, taskId: task.id,
          evidenceKey: `rd02c-inc-${nonce}`,
          name: "Synthetic Person", category: "COACHING",
          citationUrl: "https://example.invalid/person",
          rationale: "synthetic fixture",
          emailTriageStatus: "UNCHECKED",
        },
      });
      // More than 251 persisted observations -> truncated, completeness false.
      for (let i = 1; i < 260; i++) {
        await writer.researchCampaignObservation.create({
          data: {
            campaignId: campaign.id, taskId: task.id,
            evidenceKey: `rd02c-inc-${nonce}-${i}`,
            name: `Synthetic Person ${i}`, category: "COACHING",
            citationUrl: `https://example.invalid/person/${i}`,
            rationale: "synthetic fixture",
            emailTriageStatus: "UNCHECKED",
          },
        });
      }
      const scope = { ...SCOPE, campaignId: campaign.id, workspaceId: workspace.id, ownerId: user.id };
      const snapshot = await loadResearchFunnelSnapshot(db, scope);
      assert.equal(snapshot.completeness.complete, false);
      assert.equal(snapshot.completeness.totalObservations, 260);
      assert.equal(snapshot.completeness.returnedObservations, 251);
      const report = summarizeResearchFunnel(snapshot);
      // Dependent metrics are unknown when the observation collection is
      // truncated; unknown is not zero.
      assert.equal(report.stages.qualifiedEvidence.value, null);
      assert.equal(report.stages.qualifiedEvidence.reconstructable, false);
      assert.equal(report.stages.namedPersonEmailEvidence.value, null);
      assert.equal(report.stages.distinctProfessionals.value, null);
      assert.equal(report.stages.distinctProfessionals.reconstructable, false);
      assert.equal(report.stages.observations.value, 260);
      assert.equal(report.stages.observations.denominator, null);
      assert.equal(report.stages.observations.reconstructable, true);
    } finally {
      await db.$disconnect();
      await writer.$disconnect();
    }
  },
);

test(
  "truncated source jobs invalidate reservation completeness and cost",
  { skip: !integration },
  async () => {
    assertAuditFixtureUrls();
    const writer = new PrismaClient();
    const db = new PrismaClient({ datasourceUrl: process.env.AUDIT_DATABASE_URL });
    const nonce = randomUUID().slice(0, 8);
    try {
      await verifyAuditFixtureConnections(writer, db);

      const user = await writer.partnerUser.create({
        data: { emailNormalized: `rd02c-trunc-${nonce}@example.org`, googleSub: `rd02c-trunc-${nonce}` },
      });
      const workspace = await writer.partner.create({ data: { name: `RD02C-Trunc ${nonce}` } });
      await writer.partnerMembership.create({
        data: { partnerId: workspace.id, userId: user.id, inviteStatus: "ACCEPTED" },
      });
      const campaign = await writer.researchCampaign.create({
        data: {
          workspaceId: workspace.id, ownerId: user.id,
          idempotencyKey: `rd02c-trunc-${nonce}`, query: "synthetic",
          targetCount: 1, planVersion: "rd02c-rehearsal", status: "PARTIAL",
        },
      });

      const task = await writer.researchCampaignTask.create({
        data: {
          campaignId: campaign.id, taskIndex: 0, taskKey: `rd02c-trunc-${nonce}`,
          query: "synthetic", region: "global", facet: "synthetic", resultLimit: 1,
          status: "COMPLETED", attempts: 1, observedCount: 105,
        },
      });

      // Persist more source jobs than MAX_SOURCE_JOBS (100) -> truncation.
      const observations = [];
      for (let i = 0; i < 105; i++) {
        const obs = await writer.researchCampaignObservation.create({
          data: {
            campaignId: campaign.id,
            taskId: task.id,
            evidenceKey: `rd02c-trunc-obs-${nonce}-${i}`,
            name: `Synthetic Person ${i}`, category: "COACHING",
            citationUrl: `https://example.invalid/person/${i}`,
            rationale: "synthetic fixture",
            emailTriageStatus: "UNCHECKED",
          },
        });
        observations.push(obs);
      }
      for (let i = 0; i < 105; i++) {
        await writer.researchPersonSourceJob.create({
          data: {
            campaignId: campaign.id,
            observationId: observations[i].id,
            evidenceFingerprint: DIGEST,
            reason: "PERSON_SOURCE",
            status: "COMPLETED",
            attempts: 1,
            proposedSourceUrl: `https://example.invalid/source/${i}`,
            lastErrorCode: i % 2 === 0 ? "SOURCE_ALL_PAGES_UNAVAILABLE" : "SOURCE_PAGE_NOT_FOUND",
          },
        });
      }
      const scope = { ...SCOPE, campaignId: campaign.id, workspaceId: workspace.id, ownerId: user.id };
      const snapshot = await loadResearchFunnelSnapshot(db, scope);
      const report = summarizeResearchFunnel(snapshot);

      // Source-job truncation must be visible.
      assert.equal(snapshot.sourceJobCompleteness.complete, false);
      assert.equal(snapshot.sourceJobCompleteness.total, 105);
      assert.equal(snapshot.sourceJobCompleteness.returned, 101);

      // Source-job truncation hides reservation references; cost is unknown.
      assert.equal(snapshot.reservationCompleteness.complete, false);
      assert.equal(report.cost.reservedWorstCaseCents, 0);
      assert.equal(report.cost.certifiedProviderCents, null);
      assert.equal(report.cost.reconstructable, false);
      assert.equal(report.cost.totalChargedCents, null);

      // Partial reason-code counts are not complete campaign totals.
      // Source jobs are truncated (>MAX_SOURCE_JOBS), so reason codes are null.
      assert.equal(report.reasonCodes.sourceJobs, null);
    } finally {
      await db.$disconnect();
      await writer.$disconnect();
    }
  },
);

test(
  "fully reconciled sampled reservations produce complete cost",
  { skip: !integration },
  async () => {
    assertAuditFixtureUrls();
    const writer = new PrismaClient();
    const db = new PrismaClient({ datasourceUrl: process.env.AUDIT_DATABASE_URL });
    const nonce = randomUUID().slice(0, 8);
    try {
      await verifyAuditFixtureConnections(writer, db);

      const user = await writer.partnerUser.create({
        data: { emailNormalized: `rd02c-recon-${nonce}@example.org`, googleSub: `rd02c-recon-${nonce}` },
      });
      const workspace = await writer.partner.create({ data: { name: `RD02C-Recon ${nonce}` } });
      await writer.partnerMembership.create({
        data: { partnerId: workspace.id, userId: user.id, inviteStatus: "ACCEPTED" },
      });
      const campaign = await writer.researchCampaign.create({
        data: {
          workspaceId: workspace.id, ownerId: user.id,
          idempotencyKey: `rd02c-recon-${nonce}`, query: "synthetic",
          targetCount: 1, planVersion: "rd02c-rehearsal", status: "PARTIAL",
        },
      });

      const task = await writer.researchCampaignTask.create({
        data: {
          campaignId: campaign.id, taskIndex: 0, taskKey: `rd02c-recon-${nonce}`,
          query: "synthetic", region: "global", facet: "synthetic", resultLimit: 1,
          status: "COMPLETED", attempts: 1, observedCount: 1,
        },
      });

      const resId = randomUUID();
      await writer.researchSpendReservation.create({
        data: {
          id: resId, ownerId: user.id, workspaceId: workspace.id,
          monthUtc: new Date("2026-11-20T00:00:00.000Z"),
          reservedCents: 500, chargedCents: 425, status: "SETTLED",
        },
      });
      const obs = await writer.researchCampaignObservation.create({
        data: {
          campaignId: campaign.id,
          taskId: task.id,
          evidenceKey: `rd02c-recon-obs-${nonce}`,
          name: "Synthetic Person", category: "COACHING",
          citationUrl: "https://example.invalid/person",
          rationale: "synthetic fixture",
          emailTriageStatus: "UNCHECKED",
        },
      });
      await writer.researchPersonSourceJob.create({
        data: {
          campaignId: campaign.id,
          observationId: obs.id,
          spendReservationId: resId,
          evidenceFingerprint: DIGEST,
          reason: "PERSON_SOURCE",
          status: "COMPLETED",
          attempts: 1,
          proposedSourceUrl: "https://example.invalid/source/1",
          lastErrorCode: null,
        },
      });
      const scope = { ...SCOPE, campaignId: campaign.id, workspaceId: workspace.id, ownerId: user.id };
      const snapshot = await loadResearchFunnelSnapshot(db, scope);
      const report = summarizeResearchFunnel(snapshot);

      assert.equal(snapshot.reservationCompleteness.complete, true);
      assert.equal(snapshot.reservationCompleteness.missing, 0);
      assert.equal(report.cost.reservedWorstCaseCents, 500);
      assert.equal(report.cost.certifiedProviderCents, null);
      assert.equal(report.cost.reconstructable, true);
      assert.equal(report.cost.totalChargedCents, 425);
      assert.equal(report.cost.knownChargedCents, 425);
      assert.equal(report.cost.unknownReservationCount, 0);
    } finally {
      await db.$disconnect();
      await writer.$disconnect();
    }
  },
);

test(
  "missing spend reservation referenced by source job is unknown",
  { skip: !integration },
  async () => {
    assertAuditFixtureUrls();
    const writer = new PrismaClient();
    const db = new PrismaClient({ datasourceUrl: process.env.AUDIT_DATABASE_URL });
    const nonce = randomUUID().slice(0, 8);
    try {
      await verifyAuditFixtureConnections(writer, db);

      const user = await writer.partnerUser.create({
        data: { emailNormalized: `rd02c-miss-${nonce}@example.org`, googleSub: `rd02c-miss-${nonce}` },
      });
      const workspace = await writer.partner.create({ data: { name: `RD02C-Miss ${nonce}` } });
      await writer.partnerMembership.create({
        data: { partnerId: workspace.id, userId: user.id, inviteStatus: "ACCEPTED" },
      });
      const campaign = await writer.researchCampaign.create({
        data: {
          workspaceId: workspace.id, ownerId: user.id,
          idempotencyKey: `rd02c-miss-${nonce}`, query: "synthetic",
          targetCount: 1, planVersion: "rd02c-rehearsal", status: "PARTIAL",
        },
      });

      const task = await writer.researchCampaignTask.create({
        data: {
          campaignId: campaign.id, taskIndex: 0, taskKey: `rd02c-miss-${nonce}`,
          query: "synthetic", region: "global", facet: "synthetic", resultLimit: 1,
          status: "COMPLETED", attempts: 1, observedCount: 1,
        },
      });

      const missingResId = randomUUID(); // no corresponding reservation row
      const obs = await writer.researchCampaignObservation.create({
        data: {
          campaignId: campaign.id,
          taskId: task.id,
          evidenceKey: `rd02c-miss-obs-${nonce}`,
          name: "Synthetic Person", category: "COACHING",
          citationUrl: "https://example.invalid/person",
          rationale: "synthetic fixture",
          emailTriageStatus: "UNCHECKED",
        },
      });
      await writer.researchPersonSourceJob.create({
        data: {
          campaignId: campaign.id,
          observationId: obs.id,
          spendReservationId: missingResId,
          evidenceFingerprint: DIGEST,
          reason: "PERSON_SOURCE",
          status: "COMPLETED",
          attempts: 1,
          proposedSourceUrl: "https://example.invalid/source/1",
          lastErrorCode: null,
        },
      });
      const scope = { ...SCOPE, campaignId: campaign.id, workspaceId: workspace.id, ownerId: user.id };
      const snapshot = await loadResearchFunnelSnapshot(db, scope);
      const report = summarizeResearchFunnel(snapshot);

      assert.equal(snapshot.reservationCompleteness.complete, false);
      assert.equal(snapshot.reservationCompleteness.missing, 1);
      assert.equal(report.cost.reservedWorstCaseCents, 0);
      assert.equal(report.cost.certifiedProviderCents, null);
      assert.equal(report.cost.reconstructable, false);
      assert.equal(report.cost.totalChargedCents, null);
      assert.equal(report.cost.unknownReservationCount, 1);
    } finally {
      await db.$disconnect();
      await writer.$disconnect();
    }
  },
);

test(
  "contact batch completeness uses authoritative item count",
  { skip: !integration },
  async () => {
    assertAuditFixtureUrls();
    const writer = new PrismaClient();
    const db = new PrismaClient({ datasourceUrl: process.env.AUDIT_DATABASE_URL });
    const nonce = randomUUID().slice(0, 8);
    try {
      await verifyAuditFixtureConnections(writer, db);
      const user = await writer.partnerUser.create({
        data: { emailNormalized: `rd02c-batch-${nonce}@example.org`, googleSub: `rd02c-batch-${nonce}` },
      });
      const workspace = await writer.partner.create({ data: { name: `RD02C-Batch ${nonce}` } });
      await writer.partnerMembership.create({
        data: { partnerId: workspace.id, userId: user.id, inviteStatus: "ACCEPTED" },
      });
      const campaign = await writer.researchCampaign.create({
        data: {
          workspaceId: workspace.id, ownerId: user.id,
          idempotencyKey: `rd02c-batch-${nonce}`, query: "synthetic",
          targetCount: 1, planVersion: "rd02c-rehearsal", status: "PARTIAL",
        },
      });

      const task = await writer.researchCampaignTask.create({
        data: {
          campaignId: campaign.id, taskIndex: 0, taskKey: `rd02c-batch-${nonce}`,
          query: "synthetic", region: "global", facet: "synthetic", resultLimit: 1,
          status: "COMPLETED", attempts: 1, observedCount: 1,
        },
      });
      const obs = await writer.researchCampaignObservation.create({
        data: {
          campaignId: campaign.id, taskId: task.id,
          evidenceKey: `rd02c-batch-obs-${nonce}`,
          name: "Synthetic Person", category: "COACHING",
          citationUrl: "https://example.invalid/person",
          rationale: "synthetic fixture",
          emailTriageStatus: "UNCHECKED",
        },
      });
      const batch = await writer.researchContactBatch.create({
        data: {
          campaignId: campaign.id,
          workspaceId: workspace.id,
          ownerId: user.id,
          manifestHash: DIGEST,
          status: "PROCESSED",
          itemCount: 1050,
        },
      });
      await writer.researchContactBatchItem.create({
        data: {
          batchId: batch.id,
          observationId: obs.id,
          expectedDigest: DIGEST,
          status: "PENDING",
          resultCode: "ACCEPTED",
          candidateId: null,
        },
      });
      const scope = { ...SCOPE, campaignId: campaign.id, workspaceId: workspace.id, ownerId: user.id };
      const snapshot = await loadResearchFunnelSnapshot(db, scope);
      const report = summarizeResearchFunnel(snapshot);

      // Authoritative total is actual persisted item count (1), not itemCount (1050).
      assert.equal(snapshot.batchCompleteness.complete, true);
      assert.equal(snapshot.batchCompleteness.total, 1);
      assert.equal(snapshot.batchCompleteness.returned, 1);
      assert.equal(report.stages.humanAcceptedContacts.value, null);
    } finally {
      await db.$disconnect();
      await writer.$disconnect();
    }
  },
);
