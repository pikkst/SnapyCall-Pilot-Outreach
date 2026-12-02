import test from "node:test";
import { useReviewedResearchClock } from "./helpers/reviewed-research-clock.js";

useReviewedResearchClock();
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { randomUUID, createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { assertAuditFixtureUrls, verifyAuditFixtureConnections } from "./helpers/audit-postgres-target.js";
import { stopFullRunSourceOnZeroYield } from "../server/research-full-run-stages.js";
import { claimPersonSourceJob, finishPersonSourceJob } from "../server/research-person-source-executor.js";
import { reserveOwnerSpend, settleOwnerSpend, utcBudgetMonth } from "../server/research-budget.js";
import { reserveResearchAttempt } from "../server/research-quota.js";
import { createNextSourceCycle } from "../server/research-person-source-cycles.js";
import { personSourceFingerprint } from "../server/research-person-source-queue.js";
import { personSourceJobSnapshot } from "../server/research-person-source-approval.js";
import { requireResearchPriceEnvelope } from "../server/research-price-policy.js";

// CI supplies an isolated, migrated PostgreSQL instance. Never point this
// fixture-writing test at production or a manually supplied DATABASE_URL.
const integration = process.env.AI98_TEST_POSTGRES === "isolated-ci";
if (integration) assertAuditFixtureUrls();
const price = requireResearchPriceEnvelope({
  provider: "gemini", model: "gemini-3-flash-preview",
});
const future = () => new Date(Date.now() + 60 * 60_000);
async function fixture(db, { futureCycle = false, invalidQueued = false,
  freshCount = null, callCap = freshCount, owner = null, fullCallCap = null } = {}) {
  const historical = freshCount === null;
  const count = historical ? 13 : freshCount;
  const auditDb = new PrismaClient({ datasourceUrl: process.env.AUDIT_DATABASE_URL });
  try { await verifyAuditFixtureConnections(db, auditDb); }
  finally { await auditDb.$disconnect(); }
  const nonce = randomUUID().slice(0, 8);
  const user = owner ? { id: owner } : await db.partnerUser.create({ data: {
    emailNormalized: `test-${nonce}@example.org`,
    googleSub: `test-sub-${nonce}`,
  } });
  const partner = await db.partner.create({ data: { name: "AI98 DB CI " + nonce } });
  await db.partnerMembership.create({ data: {
    partnerId: partner.id, userId: user.id, role: "PARTNER",
    inviteStatus: "ACCEPTED",
  } });
  const campaign = await db.researchCampaign.create({ data: {
    workspaceId: partner.id, ownerId: user.id,
    idempotencyKey: "db-fixture-" + nonce, query: "verified AI professional",
    targetCount: 100, planVersion: "ai98-db-test", status: "PARTIAL",
  } });
  const task = await db.researchCampaignTask.create({ data: {
    campaignId: campaign.id, taskIndex: 0, taskKey: "test",
    query: "experts", region: "US", facet: "test", resultLimit: 20,
    status: "COMPLETED",
  } });
  const observations = [];
  for (let i = 0; i < count; i++) {
    const row = await db.researchCampaignObservation.create({ data: {
      campaignId: campaign.id, taskId: task.id,
      evidenceKey: "test-evidence-" + i, name: "Expert Person " + i,
      category: "AI_AUTOMATION", citationUrl: "https://example.org/team",
      rationale: "Explicit test citation", emailTriageStatus: "BLOCKED",
    } });
    observations.push(row);
  }
  const jobs = observations.map((row, i) => ({
    campaignId: campaign.id, observationId: row.id,
    evidenceFingerprint: invalidQueued && i === 12
      ? "f".repeat(64) : personSourceFingerprint(row),
    reason: historical ? "PERSON_SOURCE_REQUIRED" :
      ["ALTERNATE_EMAIL_SOURCE", "PERSON_SOURCE_REQUIRED", "SHARED_SOURCE"][i % 3],
    status: !historical || i === 12 ? "QUEUED" : "COMPLETED",
    attempts: !historical || i === 12 ? 0 : 1,
    lastErrorCode: !historical || i === 12 ? null : "SOURCE_ALL_PAGES_UNAVAILABLE",
    cycleIndex: futureCycle && i === 12 ? 1 : 0,
  }));
  await db.researchPersonSourceJob.createMany({ data: jobs });
  const snapshot = personSourceJobSnapshot(jobs.map(job => ({
    ...job, status: "QUEUED",
  })));
  const scope = { campaignId: campaign.id, workspaceId: partner.id,
    ownerId: user.id };
  await db.researchPersonSourceApproval.create({ data: {
    ...scope, provider: "gemini", model: "gemini-3-flash-preview",
    priceVersion: price.priceVersion,
    worstCasePerCallCents: price.worstCaseCents, maxCalls: historical ? 13 : callCap,
    maxWorstCaseCents: (historical ? 13 : callCap) * price.worstCaseCents,
    eligibleJobCount: count, jobSnapshotHash: snapshot,
    publicInspectionAuthorized: true,
    status: historical ? (futureCycle ? "COMPLETED" : "RUNNING") : "APPROVED",
    startedCalls: historical ? 12 : 0, committedWorstCaseCents: historical ? 12 * price.worstCaseCents : 0,
    expiresAt: future(),
  } });
  if (futureCycle) {
    await db.researchPersonSourceCycle.create({ data: {
      ...scope, cycleIndex: 1, provider: "gemini",
      model: "gemini-3-flash-preview",
      priceVersion: price.priceVersion,
      worstCasePerCallCents: price.worstCaseCents, maxCalls: 1,
      maxWorstCaseCents: price.worstCaseCents, eligibleJobCount: 1,
      jobSnapshotHash: personSourceJobSnapshot([{
        ...jobs[12], status: "QUEUED",
      }]), status: "RUNNING", expiresAt: future(),
    } });
  }
  await db.researchFullRun.create({ data: {
    ...scope, provider: "gemini", model: "gemini-3-flash-preview",
    priceVersion: price.priceVersion, targetQualifiedContacts: 100,
    maxDiscoveryCalls: 10, maxSourceCalls: fullCallCap ?? (historical ? 15 : callCap),
    maxEmailInspectionPages: 100, maxDiscoveryWorstCaseCents: 500,
    maxSourceWorstCaseCents: (fullCallCap ?? (historical ? 15 : callCap)) * price.worstCaseCents,
    maxTotalWorstCaseCents: 500 + (fullCallCap ?? (historical ? 15 : callCap)) * price.worstCaseCents,
    publicInspectionAuthorized: true, status: "SOURCE_RUNNING",
    expiresAt: future(),
  } });
  return scope;
}

test("real PostgreSQL: a quality stop is durable, one-use and fences initial paid claim", {
  skip: !integration,
}, async () => {
  const db = new PrismaClient();
  try {
    const scope = await fixture(db);
    const [a, b] = await Promise.all([
      stopFullRunSourceOnZeroYield(db, scope),
      stopFullRunSourceOnZeroYield(db, scope),
    ]);
    assert.deepEqual([a.status, b.status].sort(), ["PARTIAL", "UNCHANGED"]);
    const [full, approval, events, jobs] = await Promise.all([
      db.researchFullRun.findUnique({ where: { campaignId: scope.campaignId } }),
      db.researchPersonSourceApproval.findUnique({ where: { campaignId: scope.campaignId } }),
      db.auditEvent.count({ where: {
        entityId: scope.campaignId, action: "research.full-run.zero-yield.stopped",
      } }),
      db.researchPersonSourceJob.findMany({ where: { campaignId: scope.campaignId } }),
    ]);
    assert.equal(full.status, "PARTIAL");
    assert.equal(full.lastCode, "SOURCE_ZERO_YIELD_EARLY_STOP");
    assert.equal(approval.status, "QUALITY_STOP");
    assert.equal(events, 1);
    assert.equal(jobs.filter(job => job.status === "QUEUED").length, 1);
    const blocked = await claimPersonSourceJob(db, {
      ...scope, provider: "gemini", model: "gemini-3-flash-preview",
    });
    assert.equal(blocked.code, "PERSON_SOURCE_APPROVAL_REQUIRED");
    assert.equal(await db.auditEvent.count({ where: {
      entityId: scope.campaignId,
      action: "research.person-source.spend.reserved",
    } }), 0);
  } finally { await db.$disconnect(); }
});

test("real PostgreSQL: continuation claim and future cycle creation are fenced", {
  skip: !integration,
}, async () => {
  const db = new PrismaClient();
  try {
    const scope = await fixture(db, { futureCycle: true });
    const result = await stopFullRunSourceOnZeroYield(db, scope);
    assert.equal(result.status, "PARTIAL");
    const cycle = await db.researchPersonSourceCycle.findFirst({
      where: { campaignId: scope.campaignId },
    });
    assert.equal(cycle.status, "QUALITY_STOP");
    const claim = await claimPersonSourceJob(db, {
      ...scope, provider: "gemini", model: "gemini-3-flash-preview",
    });
    assert.equal(claim.code, "PERSON_SOURCE_APPROVAL_REQUIRED");
    const continuation = await createNextSourceCycle(db, scope);
    assert.equal(continuation.code, "SOURCE_CONTINUATION_NOT_AUTHORIZED");
  } finally { await db.$disconnect(); }
});

test("real PostgreSQL: no live eligible person source never triggers cost-saving stop", {
  skip: !integration,
}, async () => {
  const db = new PrismaClient();
  try {
    const scope = await fixture(db, { invalidQueued: true });
    const result = await stopFullRunSourceOnZeroYield(db, scope);
    assert.equal(result.code, "NO_CURRENTLY_ELIGIBLE_SOURCE_JOBS");
    const full = await db.researchFullRun.findUnique({
      where: { campaignId: scope.campaignId },
    });
    assert.equal(full.status, "SOURCE_RUNNING");
  } finally { await db.$disconnect(); }
});

test("real PostgreSQL: concurrent claim waits for committed QUALITY_STOP", {
  skip: !integration,
}, async () => {
  const db = new PrismaClient();
  const claimant = new PrismaClient();
  try {
    const scope = await fixture(db);
    let markStopped;
    let permitCommit;
    const stoppedInTransaction = new Promise(resolve => { markStopped = resolve; });
    const commitGate = new Promise(resolve => { permitCommit = resolve; });
    // Use an actual PostgreSQL transaction, holding its campaign lock and
    // QUALITY_STOP writes before commit. The claimant uses a distinct pool.
    const stop = db.$transaction(async tx => {
      const result = await stopFullRunSourceOnZeroYield({
        $transaction: async callback => callback(tx),
      }, scope);
      assert.equal(result.status, "PARTIAL");
      markStopped();
      await commitGate;
      return result;
    }, { timeout: 15_000 });
    await stoppedInTransaction;
    const claim = claimPersonSourceJob(claimant, {
      ...scope, provider: "gemini", model: "gemini-3-flash-preview",
    });
    // Both operations now overlap while the stop's lock is still held.
    permitCommit();
    assert.equal((await stop).code, "SOURCE_ZERO_YIELD_EARLY_STOP");
    assert.equal((await claim).code, "PERSON_SOURCE_APPROVAL_REQUIRED");
    assert.equal(await db.researchSpendReservation.count({
      where: { ownerId: scope.ownerId },
    }), 0);
    assert.equal(await db.researchPersonSourceJob.count({
      where: { campaignId: scope.campaignId, status: "RUNNING" },
    }), 0);
  } finally {
    await claimant.$disconnect();
    await db.$disconnect();
  }
});

test("real PostgreSQL: concurrent stop wins membership lock before a paid source claim", {
  skip: !integration,
}, async () => {
  const db = new PrismaClient();
  try {
    const scope = await fixture(db);
    let releaseStart;
    const locked = new Promise(resolve => { releaseStart = resolve; });
    // Hold the same membership row lock used by the real claim. Launch
    // the competing claim after the stop transaction acquired that lock,
    // but before its commit. This is a deterministic stop-wins race.
    const stopDb = {
      $transaction: fn => db.$transaction(async tx => {
        await tx.$queryRaw`
          SELECT "id" FROM "PartnerMembership"
          WHERE "partnerId" = ${scope.workspaceId}
            AND "userId" = ${scope.ownerId} FOR UPDATE`;
        releaseStart();
        return fn(tx);
      }),
    };
    const stopping = stopFullRunSourceOnZeroYield(stopDb, scope);
    await locked;
    const claiming = claimPersonSourceJob(db, {
      ...scope, provider: "gemini", model: "gemini-3-flash-preview",
    });
    const [stop, claim] = await Promise.all([stopping, claiming]);
    assert.equal(stop.status, "PARTIAL");
    assert.equal(claim.code, "PERSON_SOURCE_APPROVAL_REQUIRED");
    assert.equal(await db.auditEvent.count({ where: {
      entityId: scope.campaignId,
      action: "research.person-source.spend.reserved",
    } }), 0, "no second paid claim may pass a committed quality stop");
    assert.equal(await db.researchPersonSourceJob.count({ where: {
      campaignId: scope.campaignId, status: "RUNNING",
    } }), 0);
  } finally { await db.$disconnect(); }
});

test("real PostgreSQL: stopped continuation requires unchanged provider, model and tariff", {
  skip: !integration,
}, async () => {
  const db = new PrismaClient();
  try {
    for (const drift of ["provider", "model", "priceVersion", "unitPrice", "valid"]) {
      const scope = await fixture(db);
      await db.researchPersonSourceApproval.update({
        where: { campaignId: scope.campaignId },
        data: { status: "COMPLETED" },
      });
      await db.aiSetting.create({ data: {
        ownerId: scope.ownerId, provider: drift === "provider" ? "openai" : "gemini",
        model: drift === "model" ? "gemini-2.5-flash" : "gemini-3-flash-preview",
        encryptedApiKey: "ci-test-only-not-a-key",
        keyFingerprint: randomUUID().replaceAll("-", ""),
      } });
      if (drift === "priceVersion") {
        await db.researchPersonSourceApproval.update({
          where: { campaignId: scope.campaignId },
          data: { priceVersion: "test-stale-tariff" },
        });
        await db.researchFullRun.update({
          where: { campaignId: scope.campaignId },
          data: { priceVersion: "test-stale-tariff" },
        });
      } else if (drift === "unitPrice") {
        await db.researchPersonSourceApproval.update({
          where: { campaignId: scope.campaignId },
          data: { worstCasePerCallCents: price.worstCaseCents + 1 },
        });
      }
      const stopped = await stopFullRunSourceOnZeroYield(db, scope);
      const expected = drift === "valid" ? "SOURCE_ZERO_YIELD_EARLY_STOP" :
        ["provider", "model"].includes(drift) ?
          "APPROVED_PROVIDER_CHANGED" : "SOURCE_PRICE_CHANGED";
      assert.equal(stopped.code, expected, drift);
      const full = await db.researchFullRun.findUnique({
        where: { campaignId: scope.campaignId },
      });
      assert.equal(full.status, drift === "valid" ? "PARTIAL" : "SOURCE_RUNNING");
      assert.equal(await db.auditEvent.count({ where: {
        action: "research.full-run.zero-yield.stopped",
        entityId: scope.campaignId,
      } }), drift === "valid" ? 1 : 0);
    }
  } finally { await db.$disconnect(); }
});

test("real PostgreSQL: a paid claim committing first prevents premature QUALITY_STOP", {
  skip: !integration,
}, async () => {
  const db = new PrismaClient();
  const stopper = new PrismaClient();
  let allowCommit;
  try {
    const scope = await fixture(db);
    await db.researchOwnerBudget.create({ data: {
      ownerId: scope.ownerId, monthlyLimitCents: 1000,
    } });
    let signalClaim;
    const claimHasLockedRows = new Promise(resolve => { signalClaim = resolve; });
    const commitGate = new Promise(resolve => { allowCommit = resolve; });
    const claimDb = {
      $transaction: callback => db.$transaction(async tx => {
        const result = await callback(tx);
        assert.equal(result.status, "CLAIMED");
        signalClaim();
        await commitGate;
        return result;
      }, { timeout: 15_000 }),
    };
    const claiming = claimPersonSourceJob(claimDb, {
      ...scope, provider: "gemini", model: "gemini-3-flash-preview",
    });
    await claimHasLockedRows;
    const stopping = stopFullRunSourceOnZeroYield(stopper, scope);
    allowCommit();
    const claim = await claiming;
    assert.equal(claim.status, "CLAIMED");
    const stop = await stopping;
    assert.equal(stop.code, "SOURCE_JOB_SETTLEMENT_PENDING");
    assert.notEqual(stop.status, "PARTIAL");
    const [full, job, reservations] = await Promise.all([
      db.researchFullRun.findUnique({ where: { campaignId: scope.campaignId } }),
      db.researchPersonSourceJob.findUnique({ where: { id: claim.jobId } }),
      db.researchSpendReservation.count({ where: { ownerId: scope.ownerId } }),
    ]);
    assert.equal(full.status, "SOURCE_RUNNING");
    assert.equal(job.status, "RUNNING");
    assert.equal(job.attempts, 1);
    assert.equal(reservations, 1, "the initial paid claim is reserved exactly once");
    assert.equal(await db.auditEvent.count({ where: {
      entityId: scope.campaignId, action: "research.full-run.zero-yield.stopped",
    } }), 0);
  } finally {
    allowCommit?.();
    await stopper.$disconnect();
    await db.$disconnect();
  }
});


// Revision 3: actual PostgreSQL evidence for existing canonical transaction
// mechanisms. These tests deliberately do NOT activate the proposed policy or
// dispatch any provider. New-policy integration remains a separate release gate.
const provider = { provider: "gemini", model: "gemini-3-flash-preview" };
const claim = (db, scope) => claimPersonSourceJob(db, { ...scope, ...provider });
const ownerBudget = (db, scope, cents = 1000) => db.researchOwnerBudget.create({
  data: { ownerId: scope.ownerId, monthlyLimitCents: cents },
});
async function counts(db, scope) {
  const [approval, reservations, leases, quotas, jobs, events] = await Promise.all([
    db.researchPersonSourceApproval.findUnique({ where: { campaignId: scope.campaignId } }),
    db.researchSpendReservation.count({ where: { ownerId: scope.ownerId } }),
    db.researchRunLease.count({ where: { workspaceId: scope.workspaceId, userId: scope.ownerId } }),
    db.researchDailyQuota.findMany({ where: { scopeKey: { in: [
      "workspace:" + scope.workspaceId, "workspace-user:" + scope.workspaceId + ":" + scope.ownerId,
    ] } } }),
    db.researchPersonSourceJob.findMany({ where: { campaignId: scope.campaignId } }),
    db.auditEvent.count({ where: { action: "research.person-source.spend.reserved",
      metadata: { path: ["campaignId"], equals: scope.campaignId } } }),
  ]);
  return { calls: approval.startedCalls, cents: approval.committedWorstCaseCents,
    reservations, leases, quota: quotas.reduce((s,q)=>s+q.attempts,0),
    attempted: jobs.filter(j=>j.attempts===1).length,
    running: jobs.filter(j=>j.status==="RUNNING").length, events };
}
const empty = { calls:0,cents:0,reservations:0,leases:0,quota:0,attempted:0,running:0,events:0 };
const one = { calls:1,cents:price.worstCaseCents,reservations:1,leases:1,quota:2,attempted:1,running:1,events:1 };
async function withDb(fn) {
  const db=new PrismaClient();
  try { await fn(db); } finally { await db.$disconnect(); }
}
const integrationTest = (name, fn) => test("Revision 3 PostgreSQL: "+name, {skip:!integration}, () => withDb(fn));
async function concurrentClaims(db, scope) {
  const other=new PrismaClient();
  try { return await Promise.all([claim(db,scope),claim(other,scope)]); }
  finally { await other.$disconnect(); }
}
integrationTest("same eligible job and final approved slot are consumed exactly once", async db=>{
  for (const freshCount of [1,3]) {
    const scope=await fixture(db,{freshCount,callCap:1});
    await ownerBudget(db,scope);
    const results=await concurrentClaims(db,scope);
    assert.deepEqual(results.map(x=>x.status).sort(),["BLOCKED","CLAIMED"]);
    assert.equal(results.find(x=>x.status==="BLOCKED").code,"SOURCE_JOB_UNSETTLED");
    assert.deepEqual(await counts(db,scope),one);
    const accepted=results.find(x=>x.status==="CLAIMED");
    // Fixture-only synthetic settlement, no provider transport was invoked.
    const settled=await finishPersonSourceJob(db,accepted,{providerInvoked:true});
    assert.equal(settled.status,"COMPLETED");
    assert.equal((await claim(db,scope)).code,"SOURCE_APPROVED_SPEND_EXHAUSTED");
    assert.equal(await db.researchSpendReservation.count({where:{ownerId:scope.ownerId}}),1);
  }
});
integrationTest("fault after real reservation but before claim CAS rolls back every ledger write", async db=>{
  const scope=await fixture(db,{freshCount:2});
  await ownerBudget(db,scope);
  const wrapped={ $transaction: fn=>db.$transaction(async tx=>{
    const delegated=new Proxy(tx,{get(target,key){
      if(key==="researchPersonSourceJob") return new Proxy(target[key],{get(model,method){
        if(method==="updateMany") return async ()=>{
          assert.equal(await tx.researchSpendReservation.count({where:{ownerId:scope.ownerId}}),1);
          assert.equal((await tx.researchPersonSourceApproval.findUnique({
            where:{campaignId:scope.campaignId}})).startedCalls,1);
          throw new Error("SYNTHETIC_CAS_INTERRUPTION");
        };
        return model[method];
      }});
      const v=target[key]; return typeof v==="function"?v.bind(target):v;
    }});
    return fn(delegated);
  })};
  await assert.rejects(claim(wrapped,scope),/SYNTHETIC_CAS_INTERRUPTION/);
  assert.deepEqual(await counts(db,scope),empty);
  assert.equal(await db.researchSpendMonth.count({where:{ownerId:scope.ownerId}}),0);
  assert.equal((await claim(db,scope)).status,"CLAIMED");
  assert.deepEqual(await counts(db,scope),one);
});
integrationTest("expired or interrupted claim is not replayed; stale-worker settlement is rejected", async db=>{
  const scope=await fixture(db,{freshCount:3});
  await ownerBudget(db,scope);
  const c=await claim(db,scope);
  assert.equal(c.status,"CLAIMED");
  const restarted=new PrismaClient();
  try {
    assert.equal((await claim(restarted,scope)).code,"SOURCE_JOB_UNSETTLED");
    const wrong=await finishPersonSourceJob(restarted,{...c,leaseToken:randomUUID()},{providerInvoked:false});
    assert.equal(wrong.code,"SOURCE_JOB_LEASE_EXPIRED");
    const expired=await finishPersonSourceJob(restarted,c,{providerInvoked:false},{now:new Date(c.leaseUntil.getTime()+1)});
    assert.equal(expired.code,"SOURCE_JOB_LEASE_EXPIRED");
    assert.equal((await claim(restarted,scope)).code,"SOURCE_JOB_UNSETTLED");
    assert.deepEqual(await counts(db,scope),one);
    assert.equal((await db.researchSpendReservation.findUnique({where:{id:c.reservationId}})).status,"RESERVED");
  } finally { await restarted.$disconnect(); }
});
integrationTest("revoked membership and stale evidence fingerprint fail before reservation", async db=>{
  const revoked=await fixture(db,{freshCount:2});
  await ownerBudget(db,revoked);
  await db.partnerMembership.updateMany({where:{partnerId:revoked.workspaceId,userId:revoked.ownerId},
    data:{revokedAt:new Date()}});
  assert.equal((await claim(db,revoked)).code,"WORKSPACE_ACCESS_REVOKED");
  assert.deepEqual(await counts(db,revoked),empty);
  const stale=await fixture(db,{freshCount:1});
  await ownerBudget(db,stale);
  await db.researchCampaignObservation.updateMany({where:{campaignId:stale.campaignId},data:{name:"Changed Synthetic Person"}});
  assert.equal((await claim(db,stale)).code,"SOURCE_JOB_EVIDENCE_CHANGED");
  assert.deepEqual(await counts(db,stale),empty);
});
integrationTest("owner-wide final budget slot is serialized across workspaces", async db=>{
  const a=await fixture(db,{freshCount:1});
  const b=await fixture(db,{freshCount:1,owner:a.ownerId});
  await ownerBudget(db,a,100);
  await db.$transaction(async tx=>{
    const id=randomUUID();
    await reserveOwnerSpend(tx,{ownerId:a.ownerId,workspaceId:a.workspaceId,reservationId:id,
      worstCaseCents:100-price.worstCaseCents});
    await settleOwnerSpend(tx,{ownerId:a.ownerId,workspaceId:a.workspaceId,reservationId:id});
  });
  const other=new PrismaClient();
  try {
    const results=await Promise.allSettled([claim(db,a),claim(other,b)]);
    assert.equal(results.filter(x=>x.status==="fulfilled"&&x.value.status==="CLAIMED").length,1);
    assert.equal(results.find(x=>x.status==="rejected").reason.name,"ResearchBudgetExceeded");
    assert.equal(await db.researchPersonSourceJob.count({where:{campaignId:{in:[a.campaignId,b.campaignId]},attempts:1}}),1);
    assert.equal(await db.researchSpendReservation.count({where:{ownerId:a.ownerId}}),2);
    const month=await db.researchSpendMonth.findUnique({where:{ownerId_monthUtc:{ownerId:a.ownerId,monthUtc:utcBudgetMonth()}}});
    assert.equal(month.reservedCents+month.settledCents,100);
  } finally { await other.$disconnect(); }
});
integrationTest("real quota contention and claim rollback at exhausted daily quota", async db=>{
  const scope=await fixture(db,{freshCount:2});
  await ownerBudget(db,scope);
  await db.researchUserLimits.create({data:{ownerId:scope.ownerId,dailyLimit:1,maxCandidates:10,maxConcurrent:1}});
  const other=new PrismaClient();
  try {
    const take=client=>client.$transaction(tx=>reserveResearchAttempt(tx,{
      workspaceId:scope.workspaceId,userId:scope.ownerId,dailyLimit:1}));
    const results=await Promise.allSettled([take(db),take(other)]);
    assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
    assert.equal(results.find(x=>x.status==="rejected").reason.name,"ResearchQuotaExceeded");
    await assert.rejects(claim(db,scope),{name:"ResearchQuotaExceeded"});
    assert.deepEqual(await counts(db,scope),{...empty,quota:2});
  } finally { await other.$disconnect(); }
});
integrationTest("incomplete frozen manifest and continuation membership tampering fail closed", async db=>{
  const incomplete=await fixture(db,{freshCount:2});
  await ownerBudget(db,incomplete);
  await db.researchPersonSourceApproval.update({where:{campaignId:incomplete.campaignId},data:{eligibleJobCount:3}});
  assert.equal((await claim(db,incomplete)).code,"SOURCE_JOB_SNAPSHOT_CHANGED");
  assert.deepEqual(await counts(db,incomplete),empty);
  const scope=await fixture(db,{freshCount:4,callCap:1,fullCallCap:3});
  await ownerBudget(db,scope);
  await db.aiSetting.create({data:{ownerId:scope.ownerId,...provider,
    encryptedApiKey:"ci-test-only-not-a-key",keyFingerprint:randomUUID().replaceAll("-","")}});
  const c=await claim(db,scope); assert.equal(c.status,"CLAIMED");
  await finishPersonSourceJob(db,c,{providerInvoked:true});
  await db.researchPersonSourceApproval.update({where:{campaignId:scope.campaignId},data:{status:"PARTIAL_BUDGET"}});
  const initial=await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}});
  const result=await createNextSourceCycle(db,scope);
  assert.equal(result.status,"CREATED"); assert.equal(result.count,2);
  const cycle=await db.researchPersonSourceCycle.findFirst({where:{campaignId:scope.campaignId}});
  const jobs=await db.researchPersonSourceJob.findMany({where:{campaignId:scope.campaignId,cycleIndex:1}});
  assert.equal(cycle.jobSnapshotHash,personSourceJobSnapshot(jobs.map(j=>({...j,status:"QUEUED"}))));
  assert.equal((await createNextSourceCycle(db,scope)).code,"SOURCE_CYCLE_IN_PROGRESS");
  assert.equal((await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}})).jobSnapshotHash,initial.jobSnapshotHash);
  await db.researchPersonSourceJob.update({where:{id:jobs[0].id},data:{reason:jobs[0].reason==="SHARED_SOURCE"?"PERSON_SOURCE_REQUIRED":"SHARED_SOURCE"}});
  assert.equal((await claim(db,scope)).code,"SOURCE_JOB_SNAPSHOT_CHANGED");
  assert.equal(await db.researchSpendReservation.count({where:{ownerId:scope.ownerId}}),1);
});

// Test-only encoding: canonical schema is installed, policy validation and
// selection are not wired into the production runtime.
const VERSION="ai98-source-allocation-v1";
const policyTuple=[VERSION,4,["ALTERNATE_EMAIL_SOURCE","PERSON_SOURCE_REQUIRED","SHARED_SOURCE"],
  "least-committed-first","observation-id-binary","continuation-created-at-id","legacy-adaptive-scope"];
const hash = value => createHash("sha256").update(JSON.stringify(value),"utf8").digest("hex");
function policyDigest(row, parent = null) {
  return hash(["ai98-allocation-approval-binding-v1",policyTuple,
    row.campaignId,row.workspaceId,row.ownerId,row.provider,row.model,row.priceVersion,
    row.worstCasePerCallCents,row.maxCalls,row.maxWorstCaseCents,row.eligibleJobCount,
    row.jobSnapshotHash,row.expiresAt.toISOString(),row.publicInspectionAuthorized,parent]);
}
function readProposedPolicy(row) {
  if(row.allocationPolicyVersion===null&&row.allocationPolicyDigest===null)return "LEGACY";
  if(row.allocationPolicyVersion!==VERSION||row.allocationPolicyDigest!==policyDigest(row))return "BLOCK";
  return "ENROLLED";
}
integrationTest("canonical nullable policy persistence and legacy digest parity", async db=>{
  const scope=await fixture(db,{freshCount:3});
  await ownerBudget(db,scope);
  const initial=await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}});
  const jobs=await db.researchPersonSourceJob.findMany({where:{campaignId:scope.campaignId}});
  const sorted=[...jobs].sort((a,b)=>a.observationId.localeCompare(b.observationId));
  const historicalBytes=JSON.stringify(["ai98-person-source-approval-v1",...sorted.map(j=>[j.observationId,j.evidenceFingerprint,j.reason])]);
  assert.equal(initial.jobSnapshotHash,createHash("sha256").update(historicalBytes).digest("hex"));
  assert.equal(readProposedPolicy(initial),"LEGACY");
  assert.equal(readProposedPolicy({...initial,allocationPolicyVersion:VERSION,
    allocationPolicyDigest:"a".repeat(64)}),"BLOCK");
  await assert.rejects(db.$executeRaw`UPDATE "ResearchPersonSourceApproval"
    SET "allocationPolicyVersion"=${VERSION}, "allocationPolicyDigest"=${policyDigest(initial)}
    WHERE "campaignId"=${scope.campaignId}`,e=>e?.meta?.code==="23514");
  assert.equal(await db.researchSpendReservation.count({where:{ownerId:scope.ownerId}}),0);
  assert.equal((await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}})).jobSnapshotHash,initial.jobSnapshotHash);
  // Real canonical legacy selection and claim remains unchanged.
  const c=await claim(db,scope);
  assert.equal(c.status,"CLAIMED");
  assert.equal(c.observationId,jobs.find(j=>j.reason==="ALTERNATE_EMAIL_SOURCE").observationId);
});


function charterDigest(row) {
  return hash(["ai98-allocation-charter-binding-v1",policyTuple,
    row.campaignId,row.workspaceId,row.ownerId,row.provider,row.model,row.priceVersion,
    row.targetQualifiedContacts,row.maxDiscoveryCalls,row.maxSourceCalls,row.maxEmailInspectionPages,
    row.maxDiscoveryWorstCaseCents,row.maxSourceWorstCaseCents,row.maxTotalWorstCaseCents,
    row.publicInspectionAuthorized,row.expiresAt.toISOString()]);
}
function cycleDigest(row, initial, charter) {
  return hash(["ai98-allocation-cycle-binding-v1",policyTuple,
    row.campaignId,row.workspaceId,row.ownerId,row.provider,row.model,row.priceVersion,
    row.worstCasePerCallCents,row.maxCalls,row.maxWorstCaseCents,row.eligibleJobCount,
    row.jobSnapshotHash,row.expiresAt.toISOString(),row.cycleIndex,initial,charter]);
}
function bound(row,digest) {
  return row.allocationPolicyVersion===VERSION && row.allocationPolicyDigest===digest;
}
function chainValid(full,first,cycle) {
  const keys=["campaignId","workspaceId","ownerId","provider","model","priceVersion"];
  return keys.every(k=>full[k]===first[k]&&first[k]===cycle[k]) &&
    bound(full,charterDigest(full)) &&
    bound(first,policyDigest(first,full.allocationPolicyDigest)) &&
    bound(cycle,cycleDigest(cycle,first.allocationPolicyDigest,full.allocationPolicyDigest));
}
integrationTest("canonical three-table policy guards and restricted-role lifecycle (fixture rollback only)", async db=>{
  const scope=await fixture(db,{freshCount:4,callCap:1,fullCallCap:3});
  const legacy=await fixture(db,{freshCount:1});
  await ownerBudget(db,scope);
  await db.aiSetting.create({data:{ownerId:scope.ownerId,...provider,
    encryptedApiKey:"ci-test-only-not-a-key",keyFingerprint:randomUUID().replaceAll("-","")}});
  const c=await claim(db,scope); assert.equal(c.status,"CLAIMED");
  await finishPersonSourceJob(db,c,{providerInvoked:true});
  await db.researchPersonSourceApproval.update({where:{campaignId:scope.campaignId},data:{status:"PARTIAL_BUDGET"}});
  assert.equal((await createNextSourceCycle(db,scope)).status,"CREATED");
  const existingFull=await db.researchFullRun.findUnique({where:{campaignId:scope.campaignId}});
  const existingFirst=await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}});
  const existingCycle=await db.researchPersonSourceCycle.findFirst({where:{campaignId:scope.campaignId}});
  const baselineReservations=await db.researchSpendReservation.count({where:{ownerId:scope.ownerId}});
  await assert.rejects(db.$transaction(async tx=>{
    // Canonical migrations were already applied by Prisma. Only fixture writes
    // and representative role/grant changes are rolled back here.
    const tables=["ResearchFullRun","ResearchPersonSourceApproval","ResearchPersonSourceCycle"];
    const row=async(table,id)=>{
      assert.ok(tables.includes(table));
      return (await tx.$queryRawUnsafe('SELECT * FROM "'+table+'" WHERE "campaignId"=$1',id))[0];
    };
    for(const table of tables){
      const saved=await row(table,scope.campaignId);
      assert.equal(saved.allocationPolicyVersion,null);
      assert.equal(saved.allocationPolicyDigest,null);
    }
    const invalid=async(fn)=>{
      await tx.$executeRawUnsafe("SAVEPOINT policy_rejection");
      try { await assert.rejects(fn); }
      finally { await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT policy_rejection");
        await tx.$executeRawUnsafe("RELEASE SAVEPOINT policy_rejection"); }
    };
    await invalid(()=>tx.$executeRaw`UPDATE "ResearchPersonSourceApproval" SET "allocationPolicyVersion"=${VERSION}, "allocationPolicyDigest"=${"a".repeat(64)} WHERE "campaignId"=${legacy.campaignId}`);
    const freshCampaign=await tx.researchCampaign.create({data:{
      workspaceId:scope.workspaceId,ownerId:scope.ownerId,idempotencyKey:"fresh-policy-"+randomUUID(),
      query:"synthetic fresh policy rehearsal",targetCount:100,planVersion:"ai98-db-test",status:"QUEUED",
    }});
    const fresh=base=>({...base,id:randomUUID(),campaignId:freshCampaign.id,status:"APPROVED",
      ...(Object.hasOwn(base,"startedCalls")?{startedCalls:0,committedWorstCaseCents:0}:{})});
    const newFull=fresh(existingFull),newFirst=fresh(existingFirst),newCycle=fresh(existingCycle);
    const insert=async(table,value)=>{
      assert.ok(tables.includes(table));
      await tx.$executeRawUnsafe('INSERT INTO "'+table+'" SELECT * FROM jsonb_populate_record(NULL::"'+table+'", $1::jsonb)',JSON.stringify(value));
    };
    const full={...newFull,allocationPolicyVersion:VERSION,allocationPolicyDigest:charterDigest(newFull)};
    const first={...newFirst,allocationPolicyVersion:VERSION,
      allocationPolicyDigest:policyDigest(newFirst,full.allocationPolicyDigest)};
    const cycle={...newCycle,allocationPolicyVersion:VERSION,
      allocationPolicyDigest:cycleDigest(newCycle,first.allocationPolicyDigest,full.allocationPolicyDigest)};
    await invalid(()=>insert("ResearchFullRun",{...full,allocationPolicyVersion:"unsupported"}));
    await invalid(()=>insert("ResearchFullRun",{...full,allocationPolicyDigest:null}));
    await invalid(()=>insert("ResearchPersonSourceCycle",cycle));
    await insert("ResearchFullRun",full);
    await invalid(()=>insert("ResearchPersonSourceApproval",{...first,allocationPolicyVersion:null,allocationPolicyDigest:null}));
    await invalid(()=>insert("ResearchPersonSourceApproval",{...first,ownerId:legacy.ownerId}));
    await insert("ResearchPersonSourceApproval",first);
    await invalid(()=>insert("ResearchPersonSourceCycle",{...cycle,allocationPolicyVersion:null,allocationPolicyDigest:null}));
    await invalid(()=>insert("ResearchPersonSourceCycle",{...cycle,provider:"openai"}));
    await insert("ResearchPersonSourceCycle",cycle);
    const persistedFull=await row("ResearchFullRun",freshCampaign.id);
    const persistedFirst=await row("ResearchPersonSourceApproval",freshCampaign.id);
    const persistedCycle=await row("ResearchPersonSourceCycle",freshCampaign.id);
    assert.equal(chainValid(persistedFull,persistedFirst,persistedCycle),true);
    assert.equal(chainValid(persistedFull,{...persistedFirst,allocationPolicyDigest:"a".repeat(64)},persistedCycle),false);
    assert.equal(chainValid(persistedFull,persistedFirst,{...persistedCycle,allocationPolicyVersion:"unsupported"}),false);
    assert.equal(chainValid(persistedFull,persistedFirst,{...persistedCycle,jobSnapshotHash:"b".repeat(64)}),false);
    await invalid(()=>tx.$executeRaw`UPDATE "ResearchPersonSourceCycle" SET "maxCalls"="maxCalls"+1 WHERE "campaignId"=${freshCampaign.id}`);
    await invalid(()=>tx.$executeRaw`UPDATE "ResearchFullRun" SET "allocationPolicyVersion"=NULL, "allocationPolicyDigest"=NULL WHERE "campaignId"=${freshCampaign.id}`);
    // Existing mutable progress updates remain permissible.
    await tx.researchPersonSourceCycle.update({where:{id:cycle.id},data:{status:"RUNNING"}});
    assert.equal(chainValid(persistedFull,persistedFirst,await row("ResearchPersonSourceCycle",freshCampaign.id)),true);
    // Restricted runtime simulation. The actual CI session is the migration
    // owner; SET LOCAL ROLE exercises PostgreSQL effective privileges but is
    // not proof of the identity or role membership of the production login.
    await tx.$executeRawUnsafe('CREATE ROLE ai98_runtime_fixture NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS');
    await tx.$executeRawUnsafe('GRANT USAGE ON SCHEMA public TO ai98_runtime_fixture');
    await tx.$executeRawUnsafe('GRANT SELECT, INSERT, UPDATE ON "ResearchFullRun","ResearchPersonSourceApproval","ResearchPersonSourceCycle" TO ai98_runtime_fixture');
    await tx.$executeRawUnsafe('GRANT SELECT, UPDATE ON "ResearchCampaign" TO ai98_runtime_fixture');
    const [priv]=await tx.$queryRaw`SELECT
      has_schema_privilege('ai98_runtime_fixture','public','CREATE') AS "schemaCreate",
      pg_has_role('ai98_runtime_fixture',current_user,'MEMBER') AS "ownerMember",
      (SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls FROM pg_roles WHERE rolname='ai98_runtime_fixture') AS elevated`;
    assert.deepEqual(priv,{schemaCreate:false,ownerMember:false,elevated:false});
    const asRuntime=async(fn)=>{
      await tx.$executeRawUnsafe('SET LOCAL ROLE ai98_runtime_fixture');
      try { await fn(); } finally { await tx.$executeRawUnsafe('RESET ROLE'); }
    };
    // Assert the PostgreSQL SQLSTATE, not merely "some error".
    const denied=async(fn,code)=>{
      await tx.$executeRawUnsafe("SAVEPOINT lifecycle_rejection");
      try { await assert.rejects(fn,e=>e?.meta?.code===code); }
      finally { await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT lifecycle_rejection");
        await tx.$executeRawUnsafe("RELEASE SAVEPOINT lifecycle_rejection"); }
    };
    const runtimeFresh=await tx.researchCampaign.create({data:{
      workspaceId:scope.workspaceId,ownerId:scope.ownerId,idempotencyKey:"runtime-fresh-"+randomUUID(),
      query:"synthetic runtime fresh",targetCount:100,planVersion:"ai98-db-test",status:"QUEUED",
    }});
    const standaloneCampaign=await tx.researchCampaign.create({data:{
      workspaceId:scope.workspaceId,ownerId:scope.ownerId,idempotencyKey:"standalone-policy-"+randomUUID(),
      query:"synthetic standalone policy",targetCount:100,planVersion:"ai98-db-test",status:"PARTIAL",
    }});
    const standalone={...newFirst,id:randomUUID(),campaignId:standaloneCampaign.id,allocationPolicyVersion:VERSION};
    standalone.allocationPolicyDigest=policyDigest(standalone,null);
    await asRuntime(async()=>{
      const [identity]=await tx.$queryRaw`SELECT current_user::text AS role`;
      assert.equal(identity.role,"ai98_runtime_fixture");
      for(const table of tables){
        const [acl]=await tx.$queryRawUnsafe(
          "SELECT has_table_privilege(current_user,$1,'DELETE') AS d, has_table_privilege(current_user,$1,'TRUNCATE') AS t, has_table_privilege(current_user,$1,'TRIGGER') AS g",
          '"'+table+'"');
        assert.deepEqual(acl,{d:false,t:false,g:false});
        await denied(()=>tx.$executeRawUnsafe('DELETE FROM "'+table+'" WHERE "campaignId"=$1',freshCampaign.id),"42501");
        await denied(()=>tx.$executeRawUnsafe('TRUNCATE TABLE "'+table+'"'),"42501");
        await denied(()=>tx.$executeRawUnsafe('ALTER TABLE "'+table+'" DISABLE TRIGGER USER'),"42501");
        await denied(()=>tx.$executeRawUnsafe('ALTER TABLE "'+table+'" OWNER TO ai98_runtime_fixture'),"42501");
        await denied(()=>tx.$executeRawUnsafe('UPDATE "'+table+'" SET "campaignId"=$1 WHERE "campaignId"=$2',legacy.campaignId,scope.campaignId),"23514");
        await denied(()=>tx.$executeRawUnsafe('UPDATE "'+table+'" SET "id"=$1 WHERE "campaignId"=$2',randomUUID(),scope.campaignId),"23514");
      }
      await denied(()=>tx.$executeRawUnsafe('CREATE TRIGGER "runtime_bypass" BEFORE UPDATE ON "ResearchFullRun" FOR EACH ROW EXECUTE FUNCTION "ai98_guard_allocation_policy_v1"()'),"42501");
      await denied(()=>tx.$executeRawUnsafe('ALTER FUNCTION "ai98_guard_allocation_history_removal_v1"() OWNER TO ai98_runtime_fixture'),"42501");
      await denied(()=>tx.$executeRawUnsafe('DROP FUNCTION "ai98_guard_allocation_history_removal_v1"() CASCADE'),"42501");
      await denied(()=>tx.$executeRawUnsafe("SET session_replication_role = replica"),"42501");
      // Fresh legacy inserts and legitimate progress remain permitted.
      await insert("ResearchFullRun",{...newFull,id:randomUUID(),campaignId:runtimeFresh.id,allocationPolicyVersion:null,allocationPolicyDigest:null});
      await insert("ResearchPersonSourceApproval",{...newFirst,id:randomUUID(),campaignId:runtimeFresh.id,allocationPolicyVersion:null,allocationPolicyDigest:null});
      await insert("ResearchPersonSourceCycle",{...newCycle,id:randomUUID(),campaignId:runtimeFresh.id,allocationPolicyVersion:null,allocationPolicyDigest:null});
      assert.equal((await row("ResearchPersonSourceApproval",runtimeFresh.id)).allocationPolicyVersion,null);
      await insert("ResearchPersonSourceApproval",standalone);
      assert.equal(readProposedPolicy(await row("ResearchPersonSourceApproval",standaloneCampaign.id)),"ENROLLED");
      const lateCharter={...newFull,id:randomUUID(),campaignId:standaloneCampaign.id,allocationPolicyVersion:VERSION};
      lateCharter.allocationPolicyDigest=charterDigest(lateCharter);
      await denied(()=>insert("ResearchFullRun",lateCharter),"23514");
      await denied(()=>insert("ResearchFullRun",{...lateCharter,allocationPolicyVersion:null,allocationPolicyDigest:null}),"23514");
      const orphanCycle={...newCycle,id:randomUUID(),campaignId:standaloneCampaign.id,allocationPolicyVersion:VERSION};
      orphanCycle.allocationPolicyDigest=cycleDigest(orphanCycle,standalone.allocationPolicyDigest,null);
      await denied(()=>insert("ResearchPersonSourceCycle",orphanCycle),"23514");
      const legacyCampaign=await tx.researchCampaign.findUnique({where:{id:legacy.campaignId}});
      assert.ok(legacyCampaign);
      await tx.$executeRaw`UPDATE "ResearchFullRun" SET "status"='SOURCE_RUNNING' WHERE "campaignId"=${freshCampaign.id}`;
      assert.equal(chainValid(await row("ResearchFullRun",freshCampaign.id),persistedFirst,await row("ResearchPersonSourceCycle",freshCampaign.id)),true);
    });
    await tx.$executeRaw`UPDATE "ResearchFullRun" SET "status"='PARTIAL' WHERE "campaignId"=${scope.campaignId}`;
    // Defence in depth: an accidental DML grant does not permit replacement
    // or truncate, even for terminal or legacy rows; no application bypass.
    await tx.$executeRawUnsafe('GRANT DELETE, TRUNCATE ON "ResearchFullRun","ResearchPersonSourceApproval","ResearchPersonSourceCycle" TO ai98_runtime_fixture');
    await asRuntime(async()=>{
      for(const table of tables){
        for(const campaignId of [scope.campaignId,freshCampaign.id]){
          await denied(()=>tx.$executeRawUnsafe('DELETE FROM "'+table+'" WHERE "campaignId"=$1',campaignId),"23514");
        }
        await denied(()=>tx.$executeRawUnsafe('TRUNCATE TABLE "'+table+'"'),"23514");
      }
      await denied(()=>tx.$executeRawUnsafe('UPDATE "ResearchPersonSourceCycle" SET "cycleIndex"=2 WHERE "campaignId"=$1',scope.campaignId),"23514");
      // A repeated initial is rejected by lineage once a child exists;
      // repeating an otherwise valid continuation reaches its unique key.
      await denied(()=>insert("ResearchPersonSourceApproval",{...first,id:randomUUID()}),"23514");
      await denied(()=>insert("ResearchPersonSourceCycle",{...cycle,id:randomUUID()}),"23505");
      // Foreign scope cannot be used to bind a new policy to legacy history.
      await denied(()=>insert("ResearchFullRun",{...full,id:randomUUID(),campaignId:legacy.campaignId}),"23514");
      await denied(()=>tx.$executeRawUnsafe('DELETE FROM "ResearchPersonSourceApproval" WHERE "campaignId"=$1',standaloneCampaign.id),"23514");
      assert.equal(chainValid(await row("ResearchFullRun",freshCampaign.id),
        await row("ResearchPersonSourceApproval",freshCampaign.id),
        await row("ResearchPersonSourceCycle",freshCampaign.id)),true);
    });
    assert.equal(await tx.researchSpendReservation.count({where:{ownerId:scope.ownerId}}),baselineReservations);
    throw new Error("ROLLBACK_FULL_POLICY_FIXTURE");
  },{timeout:20000}),/ROLLBACK_FULL_POLICY_FIXTURE/);
  assert.equal((await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}})).jobSnapshotHash,existingFirst.jobSnapshotHash);
  assert.equal(await db.researchSpendReservation.count({where:{ownerId:scope.ownerId}}),baselineReservations);
});


integrationTest("committed claim survives actual worker process exit and restart without replay", async db=>{
  const scope=await fixture(db,{freshCount:2});
  await ownerBudget(db,scope);
  const childSource = `
    import { PrismaClient } from "@prisma/client";
    import { writeSync } from "node:fs";
    import { mock } from "node:test";
    import { REVIEWED_RESEARCH_TIME } from "./test/helpers/reviewed-research-clock.js";
    import { assertAuditFixtureUrls, verifyAuditFixtureConnections } from "./test/helpers/audit-postgres-target.js";
    import { claimPersonSourceJob } from "./server/research-person-source-executor.js";
    assertAuditFixtureUrls();
    mock.timers.enable({ apis:["Date"], now: REVIEWED_RESEARCH_TIME });
    const db = new PrismaClient();
    const reader = new PrismaClient({ datasourceUrl: process.env.AUDIT_DATABASE_URL });
    try { await verifyAuditFixtureConnections(db, reader); }
    finally { await reader.$disconnect(); }
    const scope = JSON.parse(process.argv[1]);
    const result = await claimPersonSourceJob(db, {
      ...scope, provider:"gemini", model:"gemini-3-flash-preview"
    });
    writeSync(1, JSON.stringify({ status:result.status, code:result.code ?? null }));
    // Exit after the real transaction committed, before settlement or any
    // provider dispatch. Intentionally omit the graceful client disconnect.
    process.exit(0);
  `;
  const startWorker=async()=>{
    const result=await promisify(execFile)(process.execPath,[
      "--input-type=module","-e",childSource,JSON.stringify(scope)
    ],{cwd:fileURLToPath(new URL("../",import.meta.url)),timeout:15000});
    return JSON.parse(result.stdout);
  };
  assert.deepEqual(await startWorker(),{status:"CLAIMED",code:null});
  assert.deepEqual(await counts(db,scope),one);
  assert.deepEqual(await startWorker(),{status:"BLOCKED",code:"SOURCE_JOB_UNSETTLED"});
  assert.deepEqual(await counts(db,scope),one);
  const reservation=await db.researchSpendReservation.findFirst({where:{ownerId:scope.ownerId}});
  assert.equal(reservation.status,"RESERVED");
});


// Separate connection, not SET ROLE. All targets must pass the existing
// disposable fixture boundary before any fixture or grant mutation.
integrationTest("canonical policy lifecycle with independent restricted runtime LOGIN", async db=>{
  assertAuditFixtureUrls();
  const url=new URL(process.env.AI98_RUNTIME_DATABASE_URL);
  const writer=new URL(process.env.DATABASE_URL);
  assert.equal(url.username,"ai98_runtime_login");
  assert.equal(url.protocol,writer.protocol);
  assert.equal(url.hostname,writer.hostname);
  assert.equal(url.port,writer.port);
  assert.equal(url.pathname,writer.pathname);
  assert.equal(url.search,writer.search);
  const runtime=new PrismaClient({datasourceUrl:url.toString()});
  try {
    const [identity]=await runtime.$queryRaw`SELECT current_user::text AS role,
      session_user::text AS session, current_database() AS database,
      has_schema_privilege(current_user,'public','CREATE') AS "schemaCreate",
      pg_has_role(current_user,'test','MEMBER') AS "ownerMember",
      has_parameter_privilege(current_user,'session_replication_role','SET') AS "replicationSet",
      (SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls FROM pg_roles WHERE rolname=current_user) AS elevated`;
    assert.deepEqual(identity,{role:"ai98_runtime_login",session:"ai98_runtime_login",
      database:"snapycall_ci",schemaCreate:false,ownerMember:false,replicationSet:false,elevated:false});
    const [owner]=await db.$queryRaw`SELECT current_user::text AS role,session_user::text AS session`;
    assert.deepEqual(owner,{role:"test",session:"test"});
    const scope=await fixture(db,{freshCount:4,callCap:1,fullCallCap:3});
    await ownerBudget(db,scope);
    await db.aiSetting.create({data:{ownerId:scope.ownerId,...provider,
      encryptedApiKey:"ci-test-only-not-a-key",keyFingerprint:randomUUID().replaceAll("-","")}});
    const c=await claim(db,scope); assert.equal(c.status,"CLAIMED");
    await finishPersonSourceJob(db,c,{providerInvoked:true});
    await db.researchPersonSourceApproval.update({where:{campaignId:scope.campaignId},data:{status:"PARTIAL_BUDGET"}});
    assert.equal((await createNextSourceCycle(db,scope)).status,"CREATED");
    const freshCampaign=await db.researchCampaign.create({data:{
      workspaceId:scope.workspaceId,ownerId:scope.ownerId,idempotencyKey:"separate-login-"+randomUUID(),
      query:"synthetic separate login",targetCount:100,planVersion:"ai98-db-test",status:"QUEUED",
    }});
    const fresh=row=>({...row,id:randomUUID(),campaignId:freshCampaign.id,status:"APPROVED",
      ...(Object.hasOwn(row,"startedCalls")?{startedCalls:0,committedWorstCaseCents:0}:{})});
    const full=fresh(await db.researchFullRun.findUnique({where:{campaignId:scope.campaignId}}));
    const first=fresh(await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}}));
    const cycle=fresh(await db.researchPersonSourceCycle.findFirst({where:{campaignId:scope.campaignId}}));
    Object.assign(full,{allocationPolicyVersion:VERSION,allocationPolicyDigest:charterDigest(full)});
    Object.assign(first,{allocationPolicyVersion:VERSION,allocationPolicyDigest:policyDigest(first,full.allocationPolicyDigest)});
    Object.assign(cycle,{allocationPolicyVersion:VERSION,allocationPolicyDigest:cycleDigest(cycle,first.allocationPolicyDigest,full.allocationPolicyDigest)});
    const denied=(fn,code)=>assert.rejects(fn,e=>e?.meta?.code===code);
    const tables=["ResearchFullRun","ResearchPersonSourceApproval","ResearchPersonSourceCycle"];
    const insert=(table,value)=>{
      assert.ok(tables.includes(table));
      return runtime.$executeRawUnsafe('INSERT INTO "'+table+'" SELECT * FROM jsonb_populate_record(NULL::"'+table+'", $1::jsonb)',JSON.stringify(value));
    };
    await denied(()=>insert("ResearchFullRun",{...full,allocationPolicyVersion:"unsupported"}),"23514");
    await denied(()=>insert("ResearchFullRun",{...full,allocationPolicyDigest:null}),"23514");
    await denied(()=>insert("ResearchPersonSourceCycle",cycle),"23514");
    await insert("ResearchFullRun",full);
    await denied(()=>insert("ResearchPersonSourceApproval",{...first,allocationPolicyVersion:null,allocationPolicyDigest:null}),"23514");
    await insert("ResearchPersonSourceApproval",first);
    await insert("ResearchPersonSourceCycle",cycle);
    for(const table of tables){
      const [acl]=await runtime.$queryRawUnsafe(
        "SELECT has_table_privilege(current_user,$1,'DELETE') AS d,has_table_privilege(current_user,$1,'TRUNCATE') AS t,has_table_privilege(current_user,$1,'TRIGGER') AS g",
        '"'+table+'"');
      assert.deepEqual(acl,{d:false,t:false,g:false});
      await denied(()=>runtime.$executeRawUnsafe('DELETE FROM "'+table+'" WHERE "campaignId"=$1',freshCampaign.id),"42501");
      await denied(()=>runtime.$executeRawUnsafe('TRUNCATE TABLE "'+table+'"'),"42501");
      await denied(()=>runtime.$executeRawUnsafe('ALTER TABLE "'+table+'" DISABLE TRIGGER USER'),"42501");
      await denied(()=>runtime.$executeRawUnsafe('UPDATE "'+table+'" SET "id"=$1 WHERE "campaignId"=$2',randomUUID(),scope.campaignId),"23514");
    }
    await denied(()=>runtime.$executeRawUnsafe("SET ROLE test"),"42501");
    await denied(()=>runtime.$executeRawUnsafe("SET session_replication_role = replica"),"42501");
    await denied(()=>runtime.$executeRawUnsafe('DROP FUNCTION "ai98_guard_allocation_history_removal_v1"() CASCADE'),"42501");
    await denied(()=>runtime.$executeRaw`UPDATE "ResearchPersonSourceCycle" SET "maxCalls"="maxCalls"+1 WHERE "campaignId"=${freshCampaign.id}`,"23514");
    await runtime.researchPersonSourceCycle.update({where:{id:cycle.id},data:{status:"RUNNING"}});
    assert.equal(chainValid(await runtime.researchFullRun.findUnique({where:{campaignId:freshCampaign.id}}),
      await runtime.researchPersonSourceApproval.findUnique({where:{campaignId:freshCampaign.id}}),
      await runtime.researchPersonSourceCycle.findUnique({where:{id:cycle.id}})),true);
    // Defence in depth, restricted login with deliberately excessive temporary
    // grants. Restore the fixture ACL even on failure. No runtime owner rights.
    await db.$executeRawUnsafe('GRANT DELETE, TRUNCATE ON "ResearchFullRun","ResearchPersonSourceApproval","ResearchPersonSourceCycle" TO ai98_runtime_login');
    try {
      for(const table of tables){
        for(const campaignId of [scope.campaignId,freshCampaign.id]){
          await denied(()=>runtime.$executeRawUnsafe('DELETE FROM "'+table+'" WHERE "campaignId"=$1',campaignId),"23514");
        }
        await denied(()=>runtime.$executeRawUnsafe('TRUNCATE TABLE "'+table+'"'),"23514");
      }
    } finally {
      await db.$executeRawUnsafe('REVOKE DELETE, TRUNCATE ON "ResearchFullRun","ResearchPersonSourceApproval","ResearchPersonSourceCycle" FROM ai98_runtime_login');
    }
    assert.equal(await db.researchSpendReservation.count({where:{ownerId:scope.ownerId}}),1);
  } finally { await runtime.$disconnect(); }
});

async function legacySnapshot(db,scope) {
  const values=await Promise.all([
    db.researchFullRun.findUnique({where:{campaignId:scope.campaignId}}),
    db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}}),
    db.researchPersonSourceCycle.findMany({where:{campaignId:scope.campaignId},orderBy:{cycleIndex:"asc"}}),
    db.researchPersonSourceJob.findMany({where:{campaignId:scope.campaignId},orderBy:{observationId:"asc"}}),
  ]);
  const strip=row=>{
    assert.ok(row);
    if(Object.hasOwn(row,"allocationPolicyVersion")){
      assert.equal(row.allocationPolicyVersion,null);
      assert.equal(row.allocationPolicyDigest,null);
    }
    const {allocationPolicyVersion,allocationPolicyDigest,...legacy}=row;
    return legacy;
  };
  return JSON.parse(JSON.stringify(values.map(v=>Array.isArray(v)?v.map(strip):strip(v))));
}
const upgradePhase=process.env.AI98_UPGRADE_PHASE;
if(integration && upgradePhase==="seed"){
  integrationTest("seed exact baseline active and terminal legacy fixtures",async db=>{
    const active=await fixture(db,{freshCount:3});
    await ownerBudget(db,active);
    const cycleActive=await fixture(db,{futureCycle:true});
    const terminal=await fixture(db,{futureCycle:true});
    assert.equal((await stopFullRunSourceOnZeroYield(db,terminal)).status,"PARTIAL");
    const control=await fixture(db,{freshCount:3});
    await ownerBudget(db,control);
    const before=await claim(db,control);
    assert.equal(before.status,"CLAIMED");
    const reason=(await db.researchPersonSourceJob.findUnique({where:{observationId:before.observationId}})).reason;
    const scopes=[active,cycleActive,terminal,control];
    const snapshots=await Promise.all(scopes.map(s=>legacySnapshot(db,s)));
    writeFileSync(join(process.env.RUNNER_TEMP,"ai98-upgrade-fixtures.json"),JSON.stringify({scopes,snapshots,reason}),{mode:0o600});
  });
}
if(integration && upgradePhase==="verify"){
  integrationTest("upgrade preserves exact legacy rows, fingerprints, snapshots and claim/stop behavior",async db=>{
    const saved=JSON.parse(readFileSync(join(process.env.RUNNER_TEMP,"ai98-upgrade-fixtures.json"),"utf8"));
    for(let i=0;i<saved.scopes.length;i++){
      const scope=saved.scopes[i];
      assert.deepEqual(await legacySnapshot(db,scope),saved.snapshots[i]);
      const rows=await db.researchPersonSourceJob.findMany({where:{campaignId:scope.campaignId}});
      const observations=await db.researchCampaignObservation.findMany({where:{campaignId:scope.campaignId}});
      const lookup=new Map(observations.map(o=>[o.id,o]));
      for(const job of rows)assert.equal(job.evidenceFingerprint,personSourceFingerprint(lookup.get(job.observationId)));
      assert.equal((await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}})).jobSnapshotHash,
        personSourceJobSnapshot(rows.map(j=>({...j,status:"QUEUED"}))));
    }
    const [active,cycleActive,terminal]=saved.scopes;
    const c=await claim(db,active); assert.equal(c.status,"CLAIMED");
    assert.equal((await db.researchPersonSourceJob.findUnique({where:{observationId:c.observationId}})).reason,saved.reason);
    assert.equal((await stopFullRunSourceOnZeroYield(db,cycleActive)).status,"PARTIAL");
    assert.equal((await claim(db,terminal)).code,"PERSON_SOURCE_APPROVAL_REQUIRED");
  });
}
