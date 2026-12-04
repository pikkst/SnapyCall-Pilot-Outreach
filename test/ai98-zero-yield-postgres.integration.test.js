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
import { claimPersonSourceJob, finishPersonSourceJob, runOnePersonSourceJob } from "../server/research-person-source-executor.js";
import { approveCampaignRun, stopApprovedCampaignRun } from "../server/research-campaign-run-approval.js";
import { allocationDigest, allocationState, ALLOCATION_POLICY_VERSION } from "../server/research-source-allocation-policy.js";
import { reserveOwnerSpend, settleOwnerSpend, utcBudgetMonth } from "../server/research-budget.js";
import { reserveResearchAttempt } from "../server/research-quota.js";
import { createNextSourceCycle, finalizeSourceCycle } from "../server/research-person-source-cycles.js";
import { quarantineUnverifiablePersonSource } from "../server/research-person-source-runner.js";
import { personSourceFingerprint } from "../server/research-person-source-queue.js";
import { personSourceJobSnapshot, approvePersonSourceResearch } from "../server/research-person-source-approval.js";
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
  freshCount = null, callCap = freshCount, owner = null, fullCallCap = null,
  enrolled = false, standalone = false, reasonSequence = null, runtime = db } = {}) {
  const historical = freshCount === null;
  const count = historical ? 13 : freshCount;
  if(enrolled)assert.equal(historical,false);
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
    targetCount: 100, planVersion: "ai98-db-test", status: enrolled&&!standalone?"QUEUED":"PARTIAL",
  } });
  const scope = {campaignId:campaign.id,workspaceId:partner.id,ownerId:user.id};
  if(enrolled){
    await db.aiSetting.upsert({where:{ownerId:user.id},create:{ownerId:user.id,
      provider:"gemini",model:"gemini-3-flash-preview",encryptedApiKey:"ci-test-only-not-a-key",
      keyFingerprint:randomUUID().replaceAll("-","")},update:{}});
    await db.researchUserLimits.upsert({where:{ownerId:user.id},create:{ownerId:user.id,dailyLimit:100,
      maxCandidates:10,maxConcurrent:1},update:{}});
    if(!standalone){
      const fullCap=fullCallCap??callCap;
      const approved=await approveCampaignRun(runtime,{...scope,input:{
        maxTasks:1,maxWorstCaseCents:price.worstCaseCents,
        confirmConservativeBudget:true,confirmNoAutomaticRetry:true,
        fullRun:{maxSourceCalls:fullCap,maxEmailInspectionPages:100,
          maxTotalWorstCaseCents:(1+fullCap)*price.worstCaseCents,
          confirmPublicInspection:true,confirmNoAutomaticRetry:true,confirmNoAutomaticSending:true},
      }},{allocationEnrollment:scope});
      assert.equal(approved.code,"FULL_RUN_APPROVED");
      // Synthetic completed discovery fixture; no discovery or provider call.
      await db.researchCampaign.update({where:{id:campaign.id},data:{status:"PARTIAL"}});
      await db.researchCampaignRun.update({where:{campaignId:campaign.id},data:{status:"COMPLETED"}});
      await db.researchFullRun.update({where:{campaignId:campaign.id},data:{status:"SOURCE_PREPARE"}});
    }
  }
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
      (reasonSequence?.[i] ?? ["ALTERNATE_EMAIL_SOURCE", "PERSON_SOURCE_REQUIRED", "SHARED_SOURCE"][i % 3]),
    status: !historical || i === 12 ? "QUEUED" : "COMPLETED",
    attempts: !historical || i === 12 ? 0 : 1,
    lastErrorCode: !historical || i === 12 ? null : "SOURCE_ALL_PAGES_UNAVAILABLE",
    cycleIndex: futureCycle && i === 12 ? 1 : 0,
  }));
  await db.researchPersonSourceJob.createMany({ data: jobs });
  const snapshot = personSourceJobSnapshot(jobs.map(job => ({
    ...job, status: "QUEUED",
  })));
  if(enrolled){
    const approved=await approvePersonSourceResearch(runtime,{...scope,input:{
      maxCalls:callCap,maxWorstCaseCents:callCap*price.worstCaseCents,
      confirmPaidSourceResearch:true,confirmNoAutomaticRetry:true,confirmPublicInspection:true,
    }},standalone?{allocationEnrollment:scope}:{});
    assert.equal(approved.code,"SOURCE_RUN_APPROVED");
    const initial=await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}});
    const charter=await db.researchFullRun.findUnique({where:{campaignId:scope.campaignId}});
    assert.equal(initial.allocationPolicyVersion,ALLOCATION_POLICY_VERSION);
    assert.equal(initial.allocationPolicyDigest,policyDigest(initial,charter?.allocationPolicyDigest??null));
    if(charter){
      assert.equal(charter.allocationPolicyDigest,charterDigest(charter));
      await db.researchFullRun.update({where:{campaignId:scope.campaignId},data:{status:"SOURCE_RUNNING"}});
    }
    return scope;
  }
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

dualLegacyTest("real PostgreSQL: a quality stop is durable, one-use and fences initial paid claim", async (db,owner,freshClient) => {
  try {
    const scope = await fixture(owner,{runtime:db});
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
  } finally { /* clients are closed by the lane wrapper */ }
});

dualLegacyTest("real PostgreSQL: continuation claim and future cycle creation are fenced", async (db,owner,freshClient) => {
  try {
    const scope = await fixture(owner, { runtime:db, futureCycle: true });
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
  } finally { /* clients are closed by the lane wrapper */ }
});

dualLegacyTest("real PostgreSQL: no live eligible person source never triggers cost-saving stop", async (db,owner,freshClient) => {
  try {
    const scope = await fixture(owner, { runtime:db, invalidQueued: true });
    const result = await stopFullRunSourceOnZeroYield(db, scope);
    assert.equal(result.code, "NO_CURRENTLY_ELIGIBLE_SOURCE_JOBS");
    const full = await db.researchFullRun.findUnique({
      where: { campaignId: scope.campaignId },
    });
    assert.equal(full.status, "SOURCE_RUNNING");
  } finally { /* clients are closed by the lane wrapper */ }
});

dualLegacyTest("real PostgreSQL: concurrent claim waits for committed QUALITY_STOP", async (db,owner,freshClient) => {
  const claimant = freshClient();
  try {
    const scope = await fixture(owner,{runtime:db});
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
  }
});

dualLegacyTest("real PostgreSQL: concurrent stop wins membership lock before a paid source claim", async (db,owner,freshClient) => {
  try {
    const scope = await fixture(owner,{runtime:db});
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
  } finally { /* clients are closed by the lane wrapper */ }
});

dualLegacyTest("real PostgreSQL: stopped continuation requires unchanged provider, model and tariff", async (db,owner,freshClient) => {
  try {
    for (const drift of ["provider", "model", "priceVersion", "unitPrice", "valid"]) {
      const scope = await fixture(owner,{runtime:db});
      await owner.researchPersonSourceApproval.update({
        where: { campaignId: scope.campaignId },
        data: { status: "COMPLETED" },
      });
      await owner.aiSetting.create({ data: {
        ownerId: scope.ownerId, provider: drift === "provider" ? "openai" : "gemini",
        model: drift === "model" ? "gemini-2.5-flash" : "gemini-3-flash-preview",
        encryptedApiKey: "ci-test-only-not-a-key",
        keyFingerprint: randomUUID().replaceAll("-", ""),
      } });
      if (drift === "priceVersion") {
        await owner.researchPersonSourceApproval.update({
          where: { campaignId: scope.campaignId },
          data: { priceVersion: "test-stale-tariff" },
        });
        await owner.researchFullRun.update({
          where: { campaignId: scope.campaignId },
          data: { priceVersion: "test-stale-tariff" },
        });
      } else if (drift === "unitPrice") {
        await owner.researchPersonSourceApproval.update({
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
  } finally { /* clients are closed by the lane wrapper */ }
});

dualLegacyTest("real PostgreSQL: a paid claim committing first prevents premature QUALITY_STOP", async (db,owner,freshClient) => {
  const stopper = freshClient();
  let allowCommit;
  try {
    const scope = await fixture(owner,{runtime:db});
    await owner.researchOwnerBudget.create({ data: {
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
  }
});


// Revision 3: actual PostgreSQL evidence for existing canonical transaction
// mechanisms. These tests deliberately do NOT activate the proposed policy or
// dispatch any provider. New-policy integration remains a separate release gate.
const provider = { provider: "gemini", model: "gemini-3-flash-preview" };
const claim = (db, scope) => claimPersonSourceJob(db, { ...scope, ...provider }, {allocationExecution:scope});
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
const integrationTest = (name, fn) => test("AI98 PostgreSQL: "+name, {skip:!integration}, () => withDb(fn));
const policyTransactionTest=(name,fn)=>{
  for(const enrolled of [false,true])integrationTest(name+(enrolled?" [enrolled]":" [legacy]"),db=>fn(db,enrolled));
};
async function concurrentClaims(db, scope) {
  const other=new PrismaClient();
  try { return await Promise.all([claim(db,scope),claim(other,scope)]); }
  finally { await other.$disconnect(); }
}
policyTransactionTest("same eligible job and final approved slot are consumed exactly once", async (db,enrolled)=>{
  for (const freshCount of [1,3]) {
    const scope=await fixture(db,{enrolled,freshCount,callCap:1});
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
dualPolicyTransactionTest("fault after real reservation but before claim CAS rolls back every ledger write", async (db,enrolled,owner,freshClient)=>{
  const scope=await fixture(owner,{runtime:db,enrolled,freshCount:2});
  await ownerBudget(owner,scope);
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
dualPolicyTransactionTest("expired or interrupted claim is not replayed; stale-worker settlement is rejected", async (db,enrolled,owner,freshClient)=>{
  const scope=await fixture(owner,{runtime:db,enrolled,freshCount:3});
  await ownerBudget(owner,scope);
  const c=await claim(db,scope);
  assert.equal(c.status,"CLAIMED");
  const restarted=freshClient();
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
dualPolicyTransactionTest("revoked membership and stale evidence fingerprint fail before reservation", async (db,enrolled,owner,freshClient)=>{
  const revoked=await fixture(owner,{runtime:db,enrolled,freshCount:2});
  await ownerBudget(owner,revoked);
  await owner.partnerMembership.updateMany({where:{partnerId:revoked.workspaceId,userId:revoked.ownerId},
    data:{revokedAt:new Date()}});
  assert.equal((await claim(db,revoked)).code,"WORKSPACE_ACCESS_REVOKED");
  assert.deepEqual(await counts(db,revoked),empty);
  const stale=await fixture(owner,{runtime:db,enrolled,freshCount:1});
  await ownerBudget(owner,stale);
  await owner.researchCampaignObservation.updateMany({where:{campaignId:stale.campaignId},data:{name:"Changed Synthetic Person"}});
  assert.equal((await claim(db,stale)).code,"SOURCE_JOB_EVIDENCE_CHANGED");
  assert.deepEqual(await counts(db,stale),empty);
});
dualPolicyTransactionTest("owner-wide final budget slot is serialized across workspaces", async (db,enrolled,owner,freshClient)=>{
  const a=await fixture(owner,{runtime:db,enrolled,freshCount:1});
  const b=await fixture(owner,{runtime:db,enrolled,freshCount:1,owner:a.ownerId});
  await ownerBudget(owner,a,100);
  await db.$transaction(async tx=>{
    const id=randomUUID();
    await reserveOwnerSpend(tx,{ownerId:a.ownerId,workspaceId:a.workspaceId,reservationId:id,
      worstCaseCents:100-price.worstCaseCents});
    await settleOwnerSpend(tx,{ownerId:a.ownerId,workspaceId:a.workspaceId,reservationId:id});
  });
  const other=freshClient();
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
dualPolicyTransactionTest("real quota contention and claim rollback at exhausted daily quota", async (db,enrolled,owner,freshClient)=>{
  const scope=await fixture(owner,{runtime:db,enrolled,freshCount:2});
  await ownerBudget(owner,scope);
  await owner.researchUserLimits.upsert({where:{ownerId:scope.ownerId},create:{ownerId:scope.ownerId,dailyLimit:1,maxCandidates:10,maxConcurrent:1},update:{dailyLimit:1}});
  const other=freshClient();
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
dualIntegrationTest("incomplete frozen manifest and continuation membership tampering fail closed", async (db,owner,freshClient)=>{
  const incomplete=await fixture(owner,{runtime:db,freshCount:2});
  await ownerBudget(owner,incomplete);
  await owner.researchPersonSourceApproval.update({where:{campaignId:incomplete.campaignId},data:{eligibleJobCount:3}});
  assert.equal((await claim(db,incomplete)).code,"SOURCE_JOB_SNAPSHOT_CHANGED");
  assert.deepEqual(await counts(db,incomplete),empty);
  const scope=await fixture(owner,{runtime:db,freshCount:4,callCap:1,fullCallCap:3});
  await ownerBudget(owner,scope);
  await owner.aiSetting.create({data:{ownerId:scope.ownerId,...provider,
    encryptedApiKey:"ci-test-only-not-a-key",keyFingerprint:randomUUID().replaceAll("-","")}});
  const c=await claim(db,scope); assert.equal(c.status,"CLAIMED");
  await finishPersonSourceJob(db,c,{providerInvoked:true});
  await owner.researchPersonSourceApproval.update({where:{campaignId:scope.campaignId},data:{status:"PARTIAL_BUDGET"}});
  const initial=await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}});
  const result=await createNextSourceCycle(db,scope);
  assert.equal(result.status,"CREATED"); assert.equal(result.count,2);
  const cycle=await db.researchPersonSourceCycle.findFirst({where:{campaignId:scope.campaignId}});
  const jobs=await db.researchPersonSourceJob.findMany({where:{campaignId:scope.campaignId,cycleIndex:1}});
  assert.equal(cycle.jobSnapshotHash,personSourceJobSnapshot(jobs.map(j=>({...j,status:"QUEUED"}))));
  assert.equal((await createNextSourceCycle(db,scope)).code,"SOURCE_CYCLE_IN_PROGRESS");
  assert.equal((await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}})).jobSnapshotHash,initial.jobSnapshotHash);
  await owner.researchPersonSourceJob.update({where:{id:jobs[0].id},data:{reason:jobs[0].reason==="SHARED_SOURCE"?"PERSON_SOURCE_REQUIRED":"SHARED_SOURCE"}});
  assert.equal((await claim(db,scope)).code,"SOURCE_JOB_SNAPSHOT_CHANGED");
  assert.equal(await db.researchSpendReservation.count({where:{ownerId:scope.ownerId}}),1);
});

// Independent digest oracle retained from the accepted migration rehearsal.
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


dualPolicyTransactionTest("committed claim survives actual worker process exit and restart without replay", async (db,enrolled,owner,freshClient)=>{
  const scope=await fixture(owner,{runtime:db,enrolled,freshCount:2});
  await ownerBudget(owner,scope);
  const childSource = `
    import { PrismaClient } from "@prisma/client";
    import { writeSync } from "node:fs";
    import { mock } from "node:test";
    import { REVIEWED_RESEARCH_TIME } from "./test/helpers/reviewed-research-clock.js";
    import { assertAuditFixtureUrls, verifyAuditFixtureConnections } from "./test/helpers/audit-postgres-target.js";
    import { claimPersonSourceJob } from "./server/research-person-source-executor.js";
    const restricted = process.env.AI98_RESTRICTED_WORKER === "isolated-ci";
    if (!restricted) assertAuditFixtureUrls();
    mock.timers.enable({ apis:["Date"], now: REVIEWED_RESEARCH_TIME });
    const db = new PrismaClient();
    if (restricted) {
      const url = new URL(process.env.DATABASE_URL);
      if (process.env.GITHUB_ACTIONS !== "true" || url.username !== "ai98_runtime_login" ||
          url.hostname !== "localhost" || url.port !== "5432" || url.pathname !== "/snapycall_ci" ||
          url.search !== "?schema=public" || process.env.DIRECT_URL !== process.env.DATABASE_URL ||
          process.env.AUDIT_DATABASE_URL || process.env.AI98_RUNTIME_DATABASE_URL) throw Error("RESTRICTED_WORKER_ENV_INVALID");
      const [identity] = await db.$queryRawUnsafe("SELECT current_database() AS database, current_user AS role, session_user AS login");
      if (identity.database !== "snapycall_ci" || identity.role !== "ai98_runtime_login" ||
          identity.login !== identity.role) throw Error("RESTRICTED_WORKER_IDENTITY_INVALID");
    } else {
      const reader = new PrismaClient({ datasourceUrl: process.env.AUDIT_DATABASE_URL });
      try { await verifyAuditFixtureConnections(db, reader); }
      finally { await reader.$disconnect(); }
    }
    const scope = JSON.parse(process.argv[1]);
    const result = await claimPersonSourceJob(db, {
      ...scope, provider:"gemini", model:"gemini-3-flash-preview"
    },{allocationExecution:scope});
    writeSync(1, JSON.stringify({ status:result.status, code:result.code ?? null }));
    // Exit after the real transaction committed, before settlement or any
    // provider dispatch. Intentionally omit the graceful client disconnect.
    process.exit(0);
  `;
  const startWorker=async()=>{
    const childEnv = {...process.env};
    if (owner !== db) {
      childEnv.DATABASE_URL = process.env.AI98_RUNTIME_DATABASE_URL;
      childEnv.DIRECT_URL = childEnv.DATABASE_URL;
      childEnv.AI98_RESTRICTED_WORKER = "isolated-ci";
      delete childEnv.AUDIT_DATABASE_URL;
      delete childEnv.AI98_RUNTIME_DATABASE_URL;
    }
    const result=await promisify(execFile)(process.execPath,[
      "--input-type=module","-e",childSource,JSON.stringify(scope)
    ],{cwd:fileURLToPath(new URL("../",import.meta.url)),timeout:15000,env:childEnv});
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


// Synthetic settlement only. Model elapsed time by aging the already released
// lease in disposable CI; do not modify the runtime pacing or lease contract.
async function settleFixture(db,c,{verified=false,runtime=db}={}){
  assert.equal(c.status,"CLAIMED");
  const result=await finishPersonSourceJob(runtime,c,{providerInvoked:true});
  assert.equal(result.status,"COMPLETED");
  if(verified)await db.researchPersonSourceJob.update({where:{id:c.jobId},data:{status:"VERIFIED"}});
  const aged=await db.$executeRaw`UPDATE "ResearchRunLease" SET "createdAt"=NOW()-INTERVAL '36 seconds'
    WHERE "id"=${c.leaseId} AND "releasedAt" IS NOT NULL`;
  assert.equal(aged,1);
}
const allocationReasons=["ALTERNATE_EMAIL_SOURCE","PERSON_SOURCE_REQUIRED","SHARED_SOURCE"];
async function selectedReason(db,c){
  assert.equal(c.status,"CLAIMED");
  return (await db.researchPersonSourceJob.findUnique({where:{id:c.jobId}})).reason;
}
dualIntegrationTest("enrolled balanced deterministic exploration then existing adaptive fallback",async (db,owner,freshClient)=>{
  const scope=await fixture(owner,{runtime:db,enrolled:true,standalone:true,freshCount:15,callCap:15});
  await ownerBudget(owner,scope);
  for(let i=0;i<12;i++){
    const expected=allocationReasons[i%3];
    const expectedJob=await db.researchPersonSourceJob.findFirst({where:{campaignId:scope.campaignId,
      reason:expected,status:"QUEUED"},orderBy:{observationId:"asc"}});
    const c=await claim(db,scope);
    assert.equal(c.jobId,expectedJob.id);
    // Two positive statuses in the shared group are synthetic selector
    // feedback inputs, not evidence or actual successful provider calls.
    await settleFixture(owner,c,{runtime:db,verified:expected==="SHARED_SOURCE"&&i<6});
  }
  const c=await claim(db,scope);
  assert.equal(await selectedReason(db,c),"SHARED_SOURCE");
  await settleFixture(owner,c,{runtime:db});
  assert.equal((await counts(db,scope)).calls,13);
});
dualIntegrationTest("enrolled small budget, absent and undersized reason groups redistribute capacity",async (db,owner,freshClient)=>{
  for(const [reasons,cap,expected] of [
    [[...Array(5).fill(allocationReasons[0]),...Array(5).fill(allocationReasons[1]),...Array(5).fill(allocationReasons[2])],2,allocationReasons.slice(0,2)],
    [[...Array(4).fill(allocationReasons[0]),...Array(4).fill(allocationReasons[2])],3,[allocationReasons[0],allocationReasons[2],allocationReasons[0]]],
    [[allocationReasons[0],...Array(4).fill(allocationReasons[1]),...Array(4).fill(allocationReasons[2])],5,[allocationReasons[0],allocationReasons[1],allocationReasons[2],allocationReasons[1],allocationReasons[2]]],
  ]){
    const scope=await fixture(owner,{runtime:db,enrolled:true,standalone:true,freshCount:reasons.length,callCap:cap,reasonSequence:reasons});
    await ownerBudget(owner,scope);
    for(const reason of expected){
      const c=await claim(db,scope);
      assert.equal(await selectedReason(db,c),reason);
      await settleFixture(owner,c,{runtime:db});
    }
    assert.equal((await claim(db,scope)).code,"SOURCE_APPROVED_SPEND_EXHAUSTED");
    assert.equal((await counts(db,scope)).calls,cap);
  }
});
dualIntegrationTest("enrolled campaign-wide accounting and exploration-aware immutable continuation",async (db,owner,freshClient)=>{
  const scope=await fixture(owner,{runtime:db,enrolled:true,freshCount:12,callCap:1,fullCallCap:5,
    reasonSequence:[...Array(6).fill(allocationReasons[0]),...Array(3).fill(allocationReasons[1]),...Array(3).fill(allocationReasons[2])]});
  await ownerBudget(owner,scope);
  const c=await claim(db,scope); assert.equal(await selectedReason(db,c),allocationReasons[0]);
  await settleFixture(owner,c,{runtime:db});
  await owner.researchPersonSourceApproval.update({where:{campaignId:scope.campaignId},data:{status:"PARTIAL_BUDGET"}});
  const first=await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}});
  assert.equal((await createNextSourceCycle(db,scope)).code,"SOURCE_ALLOCATION_ACTIVATION_DISABLED");
  assert.equal((await createNextSourceCycle(db,scope,{allocationExecution:scope})).count,4);
  const cycle=await db.researchPersonSourceCycle.findFirst({where:{campaignId:scope.campaignId}});
  const full=await db.researchFullRun.findUnique({where:{campaignId:scope.campaignId}});
  assert.equal(cycle.allocationPolicyDigest,cycleDigest(cycle,first.allocationPolicyDigest,full.allocationPolicyDigest));
  const membership=await db.researchPersonSourceJob.findMany({where:{campaignId:scope.campaignId,cycleIndex:1}});
  assert.deepEqual(allocationReasons.map(reason=>membership.filter(j=>j.reason===reason).length),[1,2,1]);
  assert.equal(cycle.jobSnapshotHash,personSourceJobSnapshot(membership));
  assert.equal((await createNextSourceCycle(db,scope,{allocationExecution:scope})).code,"SOURCE_CYCLE_IN_PROGRESS");
  for(const reason of [allocationReasons[1],allocationReasons[2],allocationReasons[0],allocationReasons[1]]){
    const next=await claim(db,scope); assert.equal(await selectedReason(db,next),reason);
    await settleFixture(owner,next,{runtime:db});
  }
  assert.equal((await finalizeSourceCycle(db,scope)).status,"COMPLETED");
  assert.equal((await createNextSourceCycle(db,scope,{allocationExecution:scope})).code,"SOURCE_CONTINUATION_BUDGET_EXHAUSTED");
  const saved=await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}});
  assert.equal(saved.jobSnapshotHash,first.jobSnapshotHash);
  assert.equal(saved.allocationPolicyDigest,first.allocationPolicyDigest);
  assert.equal(saved.startedCalls,1);
  assert.equal((await db.researchPersonSourceCycle.findUnique({where:{id:cycle.id}})).startedCalls,4);
  assert.equal(await db.researchSpendReservation.count({where:{ownerId:scope.ownerId}}),5);
});
dualIntegrationTest("enrolled concurrent stop-before-claim and claim-before-stop preserve the ledger",async (db,owner,freshClient)=>{
  for(const claimFirst of [false,true]){
    const scope=await fixture(owner,{runtime:db,enrolled:true,freshCount:3});
    await ownerBudget(owner,scope);
    const competitor=freshClient();
    let release, signalFirst, signalSecond;
    const committedGate=new Promise(resolve=>{release=resolve;});
    const firstHasLocks=new Promise(resolve=>{signalFirst=resolve;});
    const secondEntered=new Promise(resolve=>{signalSecond=resolve;});
    const held={$transaction:fn=>db.$transaction(async tx=>{
      const result=await fn(tx);
      signalFirst(result);
      await committedGate;
      return result;
    },{timeout:15000})};
    const overlapping={$transaction:fn=>competitor.$transaction(async tx=>{
      signalSecond();
      return fn(tx);
    },{timeout:15000})};
    let first,second;
    try{
      first=claimFirst?claim(held,scope):stopApprovedCampaignRun(held,scope);
      const lockedResult=await Promise.race([firstHasLocks,first.then(()=>{throw Error("FIRST_LOCK_BARRIER_NOT_REACHED");})]);
      assert.equal(claimFirst?lockedResult.status:lockedResult.code,claimFirst?"CLAIMED":"RUN_STOPPED");
      second=claimFirst?stopApprovedCampaignRun(overlapping,scope):claim(overlapping,scope);
      await Promise.race([secondEntered,second.then(()=>{throw Error("SECOND_LOCK_BARRIER_NOT_REACHED");})]);
      release();
      const [a,b]=await Promise.all([first,second]);
      const c=claimFirst?a:b;
      const stopped=claimFirst?b:a;
      assert.equal(stopped.code,"RUN_STOPPED");
      assert.equal(claimFirst?c.status:c.code,claimFirst?"CLAIMED":"PERSON_SOURCE_APPROVAL_REQUIRED");
      assert.equal((await claim(db,scope)).code,"PERSON_SOURCE_APPROVAL_REQUIRED");
      assert.deepEqual(await counts(db,scope),claimFirst?one:empty);
      if(claimFirst){
        assert.equal((await finishPersonSourceJob(db,c,{providerInvoked:true})).status,"COMPLETED");
        assert.equal((await claim(db,scope)).code,"PERSON_SOURCE_APPROVAL_REQUIRED");
        assert.equal(await db.researchSpendReservation.count({where:{ownerId:scope.ownerId}}),1);
      }
    }finally{
      release();
      await Promise.allSettled([first,second]);
      await competitor.$disconnect();
    }
  }
});

dualIntegrationTest("enrolled quality stop is rechecked inside the claim transaction before any next reservation",async (db,owner,freshClient)=>{
  const scope=await fixture(owner,{runtime:db,enrolled:true,freshCount:15,callCap:15});
  await ownerBudget(owner,scope);
  for(let i=0;i<12;i++)await settleFixture(owner,await claim(db,scope),{runtime:db});
  const before=await counts(db,scope);
  assert.equal(before.calls,12);
  assert.equal((await claim(db,scope)).code,"SOURCE_ZERO_YIELD_EARLY_STOP");
  assert.deepEqual(await counts(db,scope),before);
  assert.equal((await db.researchFullRun.findUnique({where:{campaignId:scope.campaignId}})).status,"PARTIAL");
});
for(const corruption of ["missing-job","missing-reservation","missing-ledger-row","duplicate-reservation","cross-campaign-duplicate","wrong-amount","wrong-scope","missing-audit","missing-settlement","duplicate-reserve-event","duplicate-settlement-event",
    "foreign-scope-duplicate-event","wrong-settlement-reservation","wrong-settlement-cycle","counter-drift","cycle-membership"]){
  dualIntegrationTest("enrolled corrupted history: "+corruption,async (db,owner,freshClient)=>{
    const scope=await fixture(owner,{runtime:db,enrolled:true,freshCount:6,callCap:corruption==="cycle-membership"?1:6,fullCallCap:6});
    await ownerBudget(owner,scope);
    const first=await claim(db,scope); await settleFixture(owner,first,{runtime:db});
    if(corruption==="missing-job"){
      const queued=await db.researchPersonSourceJob.findFirst({where:{campaignId:scope.campaignId,status:"QUEUED"}});
      await owner.researchPersonSourceJob.delete({where:{id:queued.id}});
    }else if(corruption==="missing-reservation"){
      await owner.researchPersonSourceJob.update({where:{id:first.jobId},data:{spendReservationId:null}});
    }else if(corruption==="missing-ledger-row"){
      await owner.researchSpendReservation.delete({where:{id:first.reservationId}});
    }else if(corruption==="duplicate-reservation" || corruption==="cross-campaign-duplicate"){
      let target;
      if(corruption==="duplicate-reservation"){
        const second=await claim(db,scope); await settleFixture(owner,second,{runtime:db});
        target=await db.researchPersonSourceJob.findUnique({where:{id:second.jobId}});
      }else{
        const foreign=await fixture(owner,{runtime:db,freshCount:1});
        target=await db.researchPersonSourceJob.findFirst({where:{campaignId:foreign.campaignId}});
      }
      assert.ok(target);
      const before=await counts(db,scope);
      const duplicate=client=>client.researchPersonSourceJob.update({
        where:{id:target.id},data:{spendReservationId:first.reservationId},
      });
      const uniqueViolation=e=>e?.code==="P2002" &&
        Array.isArray(e.meta?.target) && e.meta.target.includes("spendReservationId");
      // The historical reservation migration already enforces global uniqueness.
      await assert.rejects(duplicate(db),uniqueViolation);
      assert.equal((await db.researchPersonSourceJob.findUnique({where:{id:target.id}})).spendReservationId,target.spendReservationId);
      assert.deepEqual(await counts(db,scope),before);
      // Exercise defence in depth only in a rollback-only disposable owner
      // transaction, modelling corruption if the historical index is absent.
      // Keep canonical locks, history reads and blocked worker transports real.
      // This schema-corruption scenario requires owner DDL and intentionally remains
      // a rollback-only baseline proof; the restricted lane proves uniqueness denial.
      if(owner===db)await assert.rejects(owner.$transaction(async tx=>{
        await tx.$executeRawUnsafe('DROP INDEX "ResearchPersonSourceJob_spendReservationId_key"');
        await duplicate(tx);
        const nested=new Proxy(tx,{get(object,key){
          if(key==="$transaction")return fn=>fn(tx);
          const value=object[key];return typeof value==="function"?value.bind(object):value;
        }});
        await assertBlockedWorker(nested,scope,"SOURCE_ALLOCATION_HISTORY_INVALID");
        throw Error("ROLLBACK_DUPLICATE_RESERVATION_FIXTURE");
      },{timeout:15000}),/ROLLBACK_DUPLICATE_RESERVATION_FIXTURE/);
      // The DDL and corrupt row must both have rolled back.
      await assert.rejects(duplicate(db),uniqueViolation);
      assert.equal((await db.researchPersonSourceJob.findUnique({where:{id:target.id}})).spendReservationId,target.spendReservationId);
      assert.deepEqual(await counts(db,scope),before);
      return;
    }else if(corruption==="wrong-amount"){
      await owner.researchSpendReservation.update({where:{id:first.reservationId},data:{reservedCents:price.worstCaseCents+1}});
    }else if(corruption==="wrong-scope"){
      await owner.researchSpendReservation.update({where:{id:first.reservationId},data:{workspaceId:"csyntheticwrongscope1"}});
    }else if(corruption==="missing-audit"){
      await owner.auditEvent.deleteMany({where:{entityId:first.jobId,action:"research.person-source.spend.reserved"}});
    }else if(corruption==="missing-settlement"){
      await owner.auditEvent.deleteMany({where:{entityId:first.jobId,action:"research.person-source.attempt.settled"}});
    }else if(["duplicate-reserve-event","duplicate-settlement-event","foreign-scope-duplicate-event",
      "wrong-settlement-reservation","wrong-settlement-cycle"].includes(corruption)){
      const action=corruption==="duplicate-reserve-event"?"research.person-source.spend.reserved":"research.person-source.attempt.settled";
      const event=await db.auditEvent.findFirst({where:{entityId:first.jobId,action}});
      assert.ok(event);
      if(corruption.startsWith("wrong-settlement")){
        const metadata={...event.metadata,...(corruption==="wrong-settlement-reservation"?
          {reservationId:randomUUID()}:{cycleIndex:1})};
        await owner.auditEvent.update({where:{id:event.id},data:{metadata}});
      }else{
        const metadata=corruption==="foreign-scope-duplicate-event"?
          {...event.metadata,campaignId:"csyntheticforeigncampaign1",workspaceId:"csyntheticforeignworkspace1"}:event.metadata;
        await owner.auditEvent.create({data:{actorId:event.actorId,entityId:event.entityId,action,metadata}});
      }
    }else if(corruption==="counter-drift"){
      await owner.researchPersonSourceApproval.update({where:{campaignId:scope.campaignId},data:{startedCalls:2}});
    }else{
      await owner.researchPersonSourceApproval.update({where:{campaignId:scope.campaignId},data:{status:"PARTIAL_BUDGET"}});
      assert.equal((await createNextSourceCycle(db,scope,{allocationExecution:scope})).status,"CREATED");
      const j=await db.researchPersonSourceJob.findFirst({where:{campaignId:scope.campaignId,cycleIndex:1}});
      await owner.researchPersonSourceJob.update({where:{id:j.id},data:{cycleIndex:0}});
    }
    await assertBlockedWorker(db,scope,"SOURCE_ALLOCATION_HISTORY_INVALID");
  });
}
integrationTest("enrolled parent digest, mixed enrollment, unknown version and tampering reject with zero dispatch",async db=>{
  const scope=await fixture(db,{enrolled:true,freshCount:3});
  await ownerBudget(db,scope);
  // Real persisted invalid data in a rollback-only disposable transaction
  // as the migration owner. Runtime cannot disable these guards.
  for(const mode of ["parent","mixed","unsupported","incomplete","digest"]){
    await assert.rejects(db.$transaction(async tx=>{
      await tx.$executeRawUnsafe('ALTER TABLE "ResearchPersonSourceApproval" DISABLE TRIGGER USER');
      await tx.$executeRawUnsafe('ALTER TABLE "ResearchFullRun" DISABLE TRIGGER USER');
      if(mode==="parent")await tx.$executeRaw`UPDATE "ResearchFullRun" SET "allocationPolicyDigest"=${"f".repeat(64)} WHERE "campaignId"=${scope.campaignId}`;
      else if(mode==="mixed")await tx.$executeRaw`UPDATE "ResearchPersonSourceApproval" SET "allocationPolicyVersion"=NULL,"allocationPolicyDigest"=NULL WHERE "campaignId"=${scope.campaignId}`;
      else if(mode==="digest")await tx.$executeRaw`UPDATE "ResearchPersonSourceApproval" SET "allocationPolicyDigest"=${"f".repeat(64)} WHERE "campaignId"=${scope.campaignId}`;
      else{
        await tx.$executeRawUnsafe('ALTER TABLE "ResearchPersonSourceApproval" DROP CONSTRAINT "ResearchPersonSourceApproval_allocation_policy_pair"');
        if(mode==="unsupported")await tx.$executeRaw`UPDATE "ResearchPersonSourceApproval" SET "allocationPolicyVersion"='unsupported' WHERE "campaignId"=${scope.campaignId}`;
        else await tx.$executeRaw`UPDATE "ResearchPersonSourceApproval" SET "allocationPolicyDigest"=NULL WHERE "campaignId"=${scope.campaignId}`;
      }
      let dispatch=0;
      // Canonical worker uses real transaction operations within this outer
      // rollback-only transaction; no mock of locks, ledger or selector.
      const nested=new Proxy(tx,{get(target,key){
        if(key==="$transaction")return fn=>fn(tx);
        const v=target[key];return typeof v==="function"?v.bind(target):v;
      }});
      const result=await runOnePersonSourceJob(nested,{...scope,encryptionKey:"synthetic-encryption-key-only"},{
        tavilyApiKey:"tvly-fixtureonly",tavilyEnabled:true,accountCapVerified:true,allocationExecution:scope,
        search:async()=>{dispatch++;throw Error("UNEXPECTED_PROVIDER");},
        decrypt:()=>{throw Error("UNEXPECTED_DECRYPT");},retrieve:async()=>{throw Error("UNEXPECTED_RETRIEVE");},
      });
      assert.equal(result.code,"SOURCE_ALLOCATION_HISTORY_INVALID");
      assert.equal(dispatch,0);
      assert.deepEqual(await counts(tx,scope),empty);
      throw new Error("ROLLBACK_CORRUPTION_FIXTURE");
    },{timeout:15000}),/ROLLBACK_CORRUPTION_FIXTURE/);
  }
  assert.deepEqual(await counts(db,scope),empty);
  assert.equal((await claim(db,scope)).status,"CLAIMED");
});
dualIntegrationTest("server-only enrollment remains absent from ordinary source and full-run HTTP input contracts",async (db,owner,freshClient)=>{
  const scope=await fixture(owner,{runtime:db,enrolled:true,standalone:true,freshCount:1});
  await ownerBudget(owner,scope);
  const before=await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}});
  assert.equal((await claimPersonSourceJob(db,{...scope,...provider})).code,"SOURCE_ALLOCATION_ACTIVATION_DISABLED");
  let calls=0;
  const disabled=await runOnePersonSourceJob(db,{...scope,encryptionKey:"synthetic-encryption-key-only"},{
    tavilyApiKey:"tvly-fixtureonly",tavilyEnabled:true,accountCapVerified:true,
    search:async()=>{calls++;throw Error("UNEXPECTED_PROVIDER");},
    decrypt:()=>{throw Error("UNEXPECTED_DECRYPT");},retrieve:async()=>{throw Error("UNEXPECTED_RETRIEVE");},
  });
  assert.equal(disabled.code,"SOURCE_ALLOCATION_ACTIVATION_DISABLED");
  assert.equal(calls,0);
  assert.deepEqual(await counts(db,scope),empty);
  await assert.rejects(approvePersonSourceResearch(db,{...scope,input:{
    maxCalls:1,maxWorstCaseCents:price.worstCaseCents,confirmPaidSourceResearch:true,
    confirmNoAutomaticRetry:true,confirmPublicInspection:true,allocationPolicyVersion:VERSION,
  }}),TypeError);
  const repeated=await approvePersonSourceResearch(db,{...scope,input:{
    maxCalls:1,maxWorstCaseCents:price.worstCaseCents,confirmPaidSourceResearch:true,
    confirmNoAutomaticRetry:true,confirmPublicInspection:true,
  }},{allocationEnrollment:scope});
  assert.equal(repeated.code,"SOURCE_RUN_APPROVAL_IMMUTABLE");
  assert.deepEqual(await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}}),before);
  assert.equal(allocationDigest("initial",before),policyDigest(before));
  assert.equal(allocationState(before,"initial"),"ENROLLED");
  const legacy=await fixture(owner,{runtime:db,freshCount:1});
  const legacyApproval=await db.researchPersonSourceApproval.findUnique({where:{campaignId:legacy.campaignId}});
  assert.equal(allocationState(legacyApproval,"initial"),"LEGACY");
});


// Exercise canonical worker preflight with transports that can never leave CI.
// A blocked decision must not decrypt, retrieve, dispatch or change counters.
async function assertBlockedWorker(db,scope,code){
  const before=await counts(db,scope);
  const ledger=await db.researchSpendMonth.findMany({where:{ownerId:scope.ownerId},orderBy:{monthUtc:"asc"}});
  const transportCalls=[];
  const fail=kind=>()=>{transportCalls.push(kind);throw Error("UNEXPECTED_"+kind);};
  const result=await runOnePersonSourceJob(db,{...scope,encryptionKey:"synthetic-encryption-key-only"},{
    tavilyApiKey:"tvly-fixtureonly",tavilyEnabled:true,accountCapVerified:true,allocationExecution:scope,
    search:fail("PROVIDER"),decrypt:fail("DECRYPT"),retrieve:fail("RETRIEVE"),
  });
  assert.deepEqual(result,{status:"BLOCKED",code});
  assert.deepEqual(transportCalls,[]);
  assert.deepEqual(await counts(db,scope),before);
  assert.deepEqual(await db.researchSpendMonth.findMany({where:{ownerId:scope.ownerId},orderBy:{monthUtc:"asc"}}),ledger);
}

dualIntegrationTest("enrolled pending independent proof blocks full-run and standalone claims before spend",async (db,owner,freshClient)=>{
  for(const standalone of [false,true]){
    const scope=await fixture(owner,{runtime:db,enrolled:true,standalone,freshCount:3});
    await ownerBudget(owner,scope);
    const c=await claim(db,scope); assert.equal(c.status,"CLAIMED");
    const result=await finishPersonSourceJob(db,c,{
      providerInvoked:true,proposedUrl:"https://example.org/experts/synthetic-person"});
    assert.equal(result.sourceProposed,true);
    await owner.$executeRaw`UPDATE "ResearchRunLease" SET "createdAt"=NOW()-INTERVAL '36 seconds'
      WHERE "id"=${c.leaseId} AND "releasedAt" IS NOT NULL`;
    await assertBlockedWorker(db,scope,"SOURCE_JOB_SETTLEMENT_PENDING");
    // The existing terminal quarantine path is not a pending proposal.
    // Synthetic conflict classification only; no external source fetch.
    const reviewed=await quarantineUnverifiablePersonSource(db,{...scope,jobId:c.jobId},"SOURCE_OBSERVATION_CHANGED");
    assert.equal(reviewed.status,"REVIEW_REQUIRED");
    assert.equal((await claim(db,scope)).status,"CLAIMED");
  }
});

dualIntegrationTest("enrolled changed or removed current provider and expired authorization cannot reserve",async (db,owner,freshClient)=>{
  for(const standalone of [false,true]){
    const scope=await fixture(owner,{runtime:db,enrolled:true,standalone,freshCount:2});
    await ownerBudget(owner,scope);
    // Simulate a worker holding the previously read, approved model.
    await owner.aiSetting.update({where:{ownerId:scope.ownerId},data:{model:"changed-synthetic-model"}});
    assert.equal((await claim(db,scope)).code,"APPROVED_PROVIDER_CHANGED");
    assert.deepEqual(await counts(db,scope),empty);
    await owner.aiSetting.delete({where:{ownerId:scope.ownerId}});
    assert.equal((await claim(db,scope)).code,"APPROVED_PROVIDER_CHANGED");
    assert.deepEqual(await counts(db,scope),empty);
  }
  const scope=await fixture(owner,{runtime:db,enrolled:true,freshCount:2});
  await ownerBudget(owner,scope);
  const approval=await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}});
  const expired=await claimPersonSourceJob(db,{...scope,...provider},{
    now:new Date(approval.expiresAt.getTime()+1),allocationExecution:scope});
  assert.equal(expired.code,"PERSON_SOURCE_APPROVAL_EXPIRED");
  assert.deepEqual(await counts(db,scope),empty);
});

async function assertCanonicalAuditRollback(db, runtime = db) {
  const scope=await fixture(db,{enrolled:true,freshCount:3,runtime});
  await ownerBudget(db,scope);
  const wrap=(action,verify)=>({$transaction:fn=>runtime.$transaction(async tx=>{
    const wrapped=new Proxy(tx,{get(target,key){
      if(key==="auditEvent")return new Proxy(target[key],{get(model,method){
        if(method==="create")return async args=>{
          const event=await model.create(args);
          if(args.data.action===action){await verify(tx,event);throw Error("SYNTHETIC_AUDIT_WRITE_INTERRUPTION");}
          return event;
        };
        return model[method];
      }});
      const v=target[key];return typeof v==="function"?v.bind(target):v;
    }});
    return fn(wrapped);
  })});
  const reserveAction="research.person-source.spend.reserved";
  const settleAction="research.person-source.attempt.settled";
  await assert.rejects(claim(wrap(reserveAction,async(tx,event)=>{
    assert.deepEqual(await counts(tx,scope),one);
    const job=await tx.researchPersonSourceJob.findUnique({where:{id:event.entityId}});
    const reservation=await tx.researchSpendReservation.findUnique({where:{id:event.metadata.reservationId}});
    assert.equal(job.spendReservationId,reservation.id);
    assert.equal(reservation.status,"RESERVED");
  }),scope),/SYNTHETIC_AUDIT_WRITE_INTERRUPTION/);
  assert.deepEqual(await counts(db,scope),empty);
  assert.equal(await db.researchSpendMonth.count({where:{ownerId:scope.ownerId}}),0);
  const c=await claim(runtime,scope); assert.equal(c.status,"CLAIMED");
  await assert.rejects(finishPersonSourceJob(wrap(settleAction,async(tx,event)=>{
    const job=await tx.researchPersonSourceJob.findUnique({where:{id:c.jobId}});
    const reservation=await tx.researchSpendReservation.findUnique({where:{id:c.reservationId}});
    assert.equal(job.status,"COMPLETED");
    assert.equal(reservation.status,"SETTLED");
    assert.equal(event.metadata.reservationId,reservation.id);
    assert.equal(event.metadata.cycleIndex,job.cycleIndex);
  }),c,{providerInvoked:true}),/SYNTHETIC_AUDIT_WRITE_INTERRUPTION/);
  assert.deepEqual(await counts(db,scope),one);
  assert.equal((await db.researchSpendReservation.findUnique({where:{id:c.reservationId}})).status,"RESERVED");
  assert.equal(await db.auditEvent.count({where:{entityId:c.jobId,action:settleAction}}),0);
  await settleFixture(db,c,{runtime});
  const events=await db.auditEvent.findMany({where:{entityId:c.jobId,action:{in:[reserveAction,settleAction]}}});
  assert.equal(events.length,2);
  assert.ok(events.every(e=>e.metadata.reservationId===c.reservationId && e.metadata.cycleIndex===0));
  assert.equal((await claim(runtime,scope)).status,"CLAIMED");
}

integrationTest("enrolled reserve-event and settlement-event writes rollback atomically with real claim and ledger",
  db => assertCanonicalAuditRollback(db));

// Independent LOGIN verification, not SET ROLE. This lane reuses the actual
// canonical fixture and transaction assertions; its owner client performs
// fixture setup/aging/corruption only. No external provider is called.
const restrictedTransaction = integration && process.env.AI98_RESTRICTED_TRANSACTION_TEST === "isolated-ci";
async function withRestrictedRuntime(fn) {
  assertAuditFixtureUrls();
  const writerUrl = new URL(process.env.DATABASE_URL);
  const url = new URL(process.env.AI98_RUNTIME_DATABASE_URL);
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(url.protocol, "postgresql:");
  assert.equal(url.username, "ai98_runtime_login");
  assert.equal(url.host, writerUrl.host);
  assert.equal(url.pathname, writerUrl.pathname);
  assert.equal(url.search, "?schema=public");
  assert.equal(url.hash, "");
  const owner = new PrismaClient();
  const runtime = new PrismaClient({ datasourceUrl: url.href });
  const competitor = new PrismaClient({ datasourceUrl: url.href });
  const identity = client => client.$queryRaw`SELECT current_database() AS database,
    current_user AS role, session_user AS login, inet_server_addr()::text AS host,
    inet_server_port() AS port`;
  try {
    const [[o], [u], [c]] = await Promise.all([identity(owner), identity(runtime), identity(competitor)]);
    assert.equal(o.database, "snapycall_ci");
    assert.equal(o.role, "ai98_migration_owner");
    assert.equal(o.login, o.role);
    for (const observed of [u,c]) {
      assert.equal(observed.database,o.database);
      assert.equal(observed.role,"ai98_runtime_login");
      assert.equal(observed.login,observed.role);
      assert.equal(observed.host,o.host);
      assert.equal(observed.port,o.port);
    }
    await fn(owner,runtime,competitor);
  } finally { await Promise.all([owner.$disconnect(), runtime.$disconnect(), competitor.$disconnect()]); }
}
const restrictedTest = (name,fn) => test("AI98 #210 restricted runtime: "+name,
  { skip: !restrictedTransaction }, () => withRestrictedRuntime(fn));

restrictedTest("canonical atomic reserve and settlement rollback", (owner,runtime) =>
  assertCanonicalAuditRollback(owner,runtime));

restrictedTest("same job and final call are committed exactly once; real ledger and audit linkage", async (owner,runtime,competitor) => {
  for (const enrolled of [false,true]) for (const freshCount of [1,3]) {
    const scope = await fixture(owner,{enrolled,freshCount,callCap:1,runtime});
    await ownerBudget(owner,scope);
    const results = await Promise.all([claim(runtime,scope),claim(competitor,scope)]);
    assert.deepEqual(results.map(x=>x.status).sort(),["BLOCKED","CLAIMED"]);
    assert.equal(results.find(x=>x.status==="BLOCKED").code,"SOURCE_JOB_UNSETTLED");
    assert.deepEqual(await counts(runtime,scope),one);
    const c=results.find(x=>x.status==="CLAIMED");
    assert.equal((await finishPersonSourceJob(runtime,c,{providerInvoked:true})).status,"COMPLETED");
    assert.equal((await claim(competitor,scope)).code,"SOURCE_APPROVED_SPEND_EXHAUSTED");
    const reservation=await runtime.researchSpendReservation.findUnique({where:{id:c.reservationId}});
    assert.equal(reservation.status,"SETTLED");
    assert.equal(reservation.chargedCents,price.worstCaseCents);
    const events=await runtime.auditEvent.findMany({where:{entityId:c.jobId,action:{in:[
      "research.person-source.spend.reserved","research.person-source.attempt.settled"]}}});
    assert.equal(events.length,2);
    assert.ok(events.every(e=>e.metadata.reservationId===reservation.id && e.metadata.cycleIndex===0));
  }
});

restrictedTest("revoked membership and corrupt audit history block before provider and spend", async (owner,runtime) => {
  const revoked=await fixture(owner,{enrolled:true,freshCount:3,runtime});
  await ownerBudget(owner,revoked);
  await owner.partnerMembership.updateMany({where:{partnerId:revoked.workspaceId,userId:revoked.ownerId},data:{revokedAt:new Date()}});
  assert.equal((await claim(runtime,revoked)).code,"WORKSPACE_ACCESS_REVOKED");
  assert.deepEqual(await counts(runtime,revoked),empty);
  for (const mode of ["missing-reserve","missing-settlement","duplicate-settlement","foreign-settlement","wrong-cycle"]) {
    const scope=await fixture(owner,{enrolled:true,freshCount:3,runtime});
    await ownerBudget(owner,scope);
    const c=await claim(runtime,scope);
    await settleFixture(owner,c,{runtime});
    const action=mode==="missing-reserve"?"research.person-source.spend.reserved":"research.person-source.attempt.settled";
    const event=await owner.auditEvent.findFirst({where:{entityId:c.jobId,action}});
    assert.ok(event);
    if(mode.startsWith("missing"))await owner.auditEvent.delete({where:{id:event.id}});
    else if(mode==="wrong-cycle")await owner.auditEvent.update({where:{id:event.id},data:{metadata:{...event.metadata,cycleIndex:1}}});
    else await owner.auditEvent.create({data:{actorId:event.actorId,entityId:event.entityId,action,metadata:mode==="foreign-settlement"?
      {...event.metadata,campaignId:"csyntheticforeigncampaign1",workspaceId:"csyntheticforeignworkspace1"}:event.metadata}});
    await assertBlockedWorker(runtime,scope,"SOURCE_ALLOCATION_HISTORY_INVALID");
  }
});

// Register original assertions in the owner lane and an independent LOGIN
// lane. Only explicit fixture mutations use owner.
function restrictedLaneEnabled() {
  return integration && process.env.AI98_RESTRICTED_TRANSACTION_TEST === "isolated-ci";
}
function independentRuntimeClient() {
  return new PrismaClient({datasourceUrl: process.env.AI98_RUNTIME_DATABASE_URL});
}
function dualLegacyTest(name,fn) {
  test(name,{skip:!integration},()=>withDb(db=>fn(db,db,()=>new PrismaClient())));
  if(restrictedLaneEnabled())test("AI98 #210 restricted runtime: "+name,
    ()=>withRestrictedRuntime((owner,runtime)=>fn(runtime,owner,independentRuntimeClient)));
}
function dualIntegrationTest(name,fn) {
  // Register directly: integrationTest is a const declared after early cases.
  test("AI98 PostgreSQL: "+name,{skip:!integration},()=>withDb(db=>fn(db,db,()=>new PrismaClient())));
  if(restrictedLaneEnabled())test("AI98 #210 restricted runtime: "+name,
    ()=>withRestrictedRuntime((owner,runtime)=>fn(runtime,owner,independentRuntimeClient)));
}
function dualPolicyTransactionTest(name,fn) {
  for(const enrolled of [false,true])dualIntegrationTest(name+(enrolled?" [enrolled]":" [legacy]"),
    (db,owner,freshClient)=>fn(db,enrolled,owner,freshClient));
}


// Run in the existing isolated owner and restricted-runtime lanes.
dualLegacyTest("Google Search quota serializes independent connections and fences source stage", async (db,owner,freshClient) => {
  const { reserveGoogleSearchQuota } = await import("../server/google-search-usage.js");
  const { stopSourceOnGoogleQuota } = await import("../server/research-person-source-runner.js");
  const scope = await fixture(owner,{runtime:db,freshCount:2,callCap:2});
  const other = freshClient();
  const ids = Array.from({length:16},()=>randomUUID());
  try {
    for (const reservationId of ids.slice(0,14)) {
      const result = await db.$transaction(tx=>reserveGoogleSearchQuota(tx,{ownerId:scope.ownerId,reservationId}));
      assert.equal(result.allowed,true);
    }
    const results = await Promise.all([db,other].map((client,i)=>client.$transaction(tx=>
      reserveGoogleSearchQuota(tx,{ownerId:scope.ownerId,reservationId:ids[14+i]}))));
    assert.equal(results.filter(x=>x.allowed).length,1);
    assert.equal(results.find(x=>!x.allowed).code,"GOOGLE_SEARCH_DAILY_LIMIT");
    assert.equal((await stopSourceOnGoogleQuota(db,scope,"GOOGLE_SEARCH_DAILY_LIMIT")).status,"PARTIAL");
    assert.equal((await db.researchFullRun.findUnique({where:{campaignId:scope.campaignId}})).lastCode,"GOOGLE_SEARCH_DAILY_LIMIT");
    assert.equal((await db.researchPersonSourceApproval.findUnique({where:{campaignId:scope.campaignId}})).status,"QUOTA_STOP");
    assert.equal((await db.researchPersonSourceJob.count({where:{campaignId:scope.campaignId,status:"QUEUED"}})),2);
  } finally {
    await other.$disconnect();
    await owner.auditEvent.deleteMany({where:{entityId:{in:ids},action:"research.google-search.reserved"}});
  }
});

// --- P1-04: quality-stop recovery concurrency ---

import { recoverDiscoveryQualityStop, transitionFullRunStage }
  from "../server/research-full-run-stages.js";
import { approveEmailTriage, claimEmailTriageObservation,
  finishEmailTriageObservation,
  tickEmailTriage } from "../server/research-email-triage-worker.js";

// The controller only polls these stages; mirrored here so the test asserts
// the contract rather than importing private controller state.
const POLLED_STAGES = ["DISCOVERY", "EMAIL_TRIAGE", "SOURCE_PREPARE",
  "SOURCE_RUNNING"];

// The approval API only authorizes a clean, executable campaign with no
// prior attempts or observations. Obtain the real immutable approval first,
// then transition into the controlled quality-stop state exactly as
// finishApprovedRunTask does. The approval envelope itself is never edited.
async function qualityStopFixture(db, {
  runtime = db, runStatus = "PAUSED", runCode = "QUALITY_STOP",
  observations = 1, queuedTasks = 0,
} = {}) {
  const nonce = randomUUID().slice(0, 8);
  const user = await db.partnerUser.create({ data: {
    emailNormalized: `test-qs-${nonce}@example.org`,
    googleSub: `test-qs-sub-${nonce}`,
  } });
  const partner = await db.partner.create({ data: { name: "AI98 QS " + nonce } });
  await db.partnerMembership.create({ data: {
    partnerId: partner.id, userId: user.id, role: "PARTNER",
    inviteStatus: "ACCEPTED",
  } });
  // RUNNING is an executable state for the existing approval API.
  const campaign = await db.researchCampaign.create({ data: {
    workspaceId: partner.id, ownerId: user.id,
    idempotencyKey: "qs-fixture-" + nonce, query: "AI quality stop test",
    targetCount: 100, planVersion: "ai98-qs-test", status: "RUNNING",
  } });
  const scope = { campaignId: campaign.id, workspaceId: partner.id,
    ownerId: user.id };
  await db.aiSetting.upsert({ where: { ownerId: user.id }, create: {
    ownerId: user.id, provider: "gemini", model: "gemini-3-flash-preview",
    encryptedApiKey: "ci-test-only-not-a-key",
    keyFingerprint: randomUUID().replaceAll("-", "") }, update: {} });
  await db.researchUserLimits.upsert({ where: { ownerId: user.id }, create: {
    ownerId: user.id, dailyLimit: 100, maxCandidates: 10,
    maxConcurrent: 1 }, update: {} });
  const approved = await approveCampaignRun(runtime, { ...scope, input: {
    maxTasks: 4, maxWorstCaseCents: 4 * price.worstCaseCents,
    confirmConservativeBudget: true, confirmNoAutomaticRetry: true,
    fullRun: { maxSourceCalls: 1, maxEmailInspectionPages: 100,
      maxTotalWorstCaseCents: 5 * price.worstCaseCents,
      confirmPublicInspection: true, confirmNoAutomaticRetry: true,
      confirmNoAutomaticSending: true },
  } }, { allocationEnrollment: scope });
  assert.equal(approved.code, "FULL_RUN_APPROVED",
    "the fixture must obtain a real full-run approval");
  const run = await db.researchCampaignRun.findUnique({
    where: { campaignId: campaign.id } });
  const full = await db.researchFullRun.findUnique({
    where: { campaignId: campaign.id } });
  assert.equal(run.status, "APPROVED");
  assert.equal(full.status, "DISCOVERY",
    "recovery only applies during the DISCOVERY stage");
  const approvalEnvelope = { maxTasks: run.maxTasks,
    maxWorstCaseCents: run.maxWorstCaseCents,
    startedTasks: run.startedTasks,
    committedWorstCaseCents: run.committedWorstCaseCents,
    expiresAt: run.expiresAt.toISOString() };
  // One settled discovery task, exactly as a completed paid call leaves it.
  const settledTask = await db.researchCampaignTask.create({ data: {
    campaignId: campaign.id, taskIndex: 0, taskKey: "qs-settled-0",
    query: "experts", region: "US", facet: "test", resultLimit: 20,
    status: "COMPLETED", attempts: 1, observedCount: observations,
  } });
  for (let i = 0; i < queuedTasks; i++) {
    await db.researchCampaignTask.create({ data: {
      campaignId: campaign.id, taskIndex: i + 1,
      taskKey: "qs-queued-" + i, query: "experts", region: "US",
      facet: "test", resultLimit: 20, status: "QUEUED",
    } });
  }
  for (let i = 0; i < observations; i++) {
    // Distinct direct citation per person: a repeated URL is a shared
    // source, which the readiness contract excludes from inspection.
    const citationUrl = "https://example.org/people/synthetic-" + i;
    await db.researchCampaignObservation.create({ data: {
      campaignId: campaign.id, taskId: settledTask.id,
      evidenceKey: createHash("sha256").update(JSON.stringify(
        ["synthetic person " + i, "AI_AUTOMATION",
          citationUrl])).digest("hex"),
      name: "Synthetic Person " + i, category: "AI_AUTOMATION",
      citationUrl,
      rationale: "Synthetic fixture for quality-stop recovery test",
      status: "UNVERIFIED",
    } });
  }
  // Transition into the quality-stop state the campaign quality gate and
  // finishApprovedRunTask actually persist. Limits stay immutable.
  await db.researchCampaign.update({
    where: { id: campaign.id }, data: { status: "QUALITY_STOP" } });
  await db.researchCampaignRun.update({
    where: { campaignId: campaign.id },
    data: { status: runStatus, lastCode: runCode } });
  return { ...scope, approvalEnvelope, runId: run.id, fullRunId: full.id };
}

// The immutable approval envelope must survive every recovery outcome.
async function assertApprovalEnvelopeUnchanged(db, scope) {
  const run = await db.researchCampaignRun.findUnique({
    where: { campaignId: scope.campaignId } });
  assert.deepEqual({ maxTasks: run.maxTasks,
    maxWorstCaseCents: run.maxWorstCaseCents,
    startedTasks: run.startedTasks,
    committedWorstCaseCents: run.committedWorstCaseCents,
    expiresAt: run.expiresAt.toISOString() }, scope.approvalEnvelope,
  "recovery never rewrites approved discovery limits or commitments");
}

const recoveryAudits = (db, scope) => db.auditEvent.count({
  where: { entityId: scope.campaignId,
    action: "research.campaign.quality-stop.recovered" } });

dualLegacyTest("real PostgreSQL: concurrent quality-stop recovery produces exactly one transition", async (db, owner, freshClient) => {
  const other = freshClient();
  try {
    const scope = await qualityStopFixture(owner, { runtime: db });
    const now = new Date();
    const results = await Promise.all([
      recoverDiscoveryQualityStop(db, scope, { now }),
      recoverDiscoveryQualityStop(other, scope, { now }),
    ]);
    const recovered = results.filter(r => r.status === "RECOVERED");
    const losers = results.filter(r =>
      r.status === "UNCHANGED" || r.status === "BLOCKED");
    assert.equal(recovered.length, 1,
      "exactly one recovery wins the campaign row lock");
    assert.equal(losers.length, 1);
    assert.equal(recovered[0].observations, 1);
    // The loser observes the committed PARTIAL status, never stale state.
    assert.equal(losers[0].status, "UNCHANGED");
    assert.equal(losers[0].code, "CAMPAIGN_NOT_QUALITY_STOPPED");
    assert.equal(losers[0].currentStatus, "PARTIAL");
    const [campaign, run, full] = await Promise.all([
      db.researchCampaign.findUnique({ where: { id: scope.campaignId } }),
      db.researchCampaignRun.findUnique({ where: { campaignId: scope.campaignId } }),
      db.researchFullRun.findUnique({ where: { campaignId: scope.campaignId } }),
    ]);
    assert.equal(campaign.status, "PARTIAL");
    assert.equal(run.status, "COMPLETED",
      "discovery run finalized exactly once");
    assert.equal(run.lastCode, "DISCOVERY_FINALIZED_FOR_DOWNSTREAM");
    assert.equal(full.status, "DISCOVERY",
      "recovery never advances the full-run stage itself");
    assert.equal(await recoveryAudits(db, scope), 1,
      "exactly one audit event from the winning recovery");
    await assertApprovalEnvelopeUnchanged(db, scope);
  } finally {
    await other.$disconnect();
  }
});

// A real competing full-run NEEDS_REVIEW transition on an independent
// connection, not a campaign cancellation. Both paths take the same campaign
// row lock, so hold the first operation's transaction open until the second
// has entered and is blocked on that lock. This makes each commit order
// deterministic instead of relying on scheduling luck.
dualLegacyTest("real PostgreSQL: recovery and a competing NEEDS_REVIEW transition cannot overwrite each other", async (db, owner, freshClient) => {
  for (const recoveryFirst of [true, false]) {
    const other = freshClient();
    let release;
    let first, second;
    try {
      const scope = await qualityStopFixture(owner, { runtime: db });
      const now = new Date();
      let signalLocked;
      const firstHasLocks = new Promise(resolve => { signalLocked = resolve; });
      const commitGate = new Promise(resolve => { release = resolve; });
      const held = { $transaction: (fn, options) => db.$transaction(async tx => {
        const result = await fn(tx);
        signalLocked(result);
        await commitGate;
        return result;
      }, { ...options, timeout: 15_000 }) };
      const recovery = client => recoverDiscoveryQualityStop(client, scope, { now });
      const review = client => transitionFullRunStage(client, scope, {
        from: "DISCOVERY", to: "NEEDS_REVIEW",
        code: "DISCOVERY_REQUIRES_REVIEW", now });
      first = recoveryFirst ? recovery(held) : review(held);
      // Fail loudly rather than deadlocking if the lock barrier is not hit.
      await Promise.race([firstHasLocks,
        first.then(() => { throw Error("FIRST_LOCK_BARRIER_NOT_REACHED"); })]);
      second = recoveryFirst ? review(other) : recovery(other);
      // The second operation is now contending for the same campaign lock.
      release();
      const [a, b] = await Promise.all([first, second]);
      const [campaign, run, full] = await Promise.all([
        db.researchCampaign.findUnique({ where: { id: scope.campaignId } }),
        db.researchCampaignRun.findUnique({ where: { campaignId: scope.campaignId } }),
        db.researchFullRun.findUnique({ where: { campaignId: scope.campaignId } }),
      ]);
      // The review transition owns the full-run stage in both orders. It is
      // not a polled stage, so downstream can never progress from it.
      assert.equal(full.status, "NEEDS_REVIEW");
      assert.ok(!POLLED_STAGES.includes(full.status),
        "a review stage can never be polled as an active stage");
      if (recoveryFirst) {
        // Recovery committed first. Its campaign transition and run
        // finalization are NOT reverted by the later NEEDS_REVIEW stage move.
        assert.equal(a.status, "RECOVERED");
        assert.equal(b.status, "NEEDS_REVIEW");
        assert.equal(campaign.status, "PARTIAL",
          "a committed recovery is not overwritten by NEEDS_REVIEW");
        assert.equal(run.status, "COMPLETED");
        assert.equal(run.lastCode, "DISCOVERY_FINALIZED_FOR_DOWNSTREAM");
        assert.equal(await recoveryAudits(db, scope), 1);
      } else {
        // The review transition committed first, so the full-run left
        // DISCOVERY and recovery must refuse to touch the campaign at all.
        assert.equal(a.status, "NEEDS_REVIEW");
        assert.equal(b.status, "BLOCKED");
        assert.equal(b.code, "FULL_RUN_NOT_IN_DISCOVERY");
        assert.equal(campaign.status, "QUALITY_STOP",
          "a blocked recovery leaves the quality stop intact");
        assert.equal(run.status, "PAUSED");
        assert.equal(run.lastCode, "QUALITY_STOP",
          "a blocked recovery never finalizes the discovery run");
        assert.equal(await recoveryAudits(db, scope), 0);
      }
      await assertApprovalEnvelopeUnchanged(db, scope);
      assert.equal(await db.researchSpendReservation.count({
        where: { ownerId: scope.ownerId } }), 0,
      "neither path reserves owner spend");
    } finally {
      release?.();
      await Promise.allSettled([first, second]);
      await other.$disconnect();
    }
  }
});

dualLegacyTest("real PostgreSQL: explicit cancellation is never overridden by recovery", async (db, owner, freshClient) => {
  const other = freshClient();
  try {
    const scope = await qualityStopFixture(owner, { runtime: db });
    await db.researchCampaign.update({
      where: { id: scope.campaignId },
      data: { status: "CANCELLED" } });
    const result = await recoverDiscoveryQualityStop(other, scope, {
      now: new Date() });
    assert.equal(result.status, "BLOCKED");
    assert.equal(result.code, "CAMPAIGN_CANCELLED");
    const campaign = await db.researchCampaign.findUnique({
      where: { id: scope.campaignId } });
    assert.equal(campaign.status, "CANCELLED",
      "cancellation is not overridden by recovery");
    assert.equal(await recoveryAudits(db, scope), 0);
    await assertApprovalEnvelopeUnchanged(db, scope);
  } finally {
    await other.$disconnect();
  }
});

dualLegacyTest("real PostgreSQL: recovery fences queued tasks and finalizes discovery run", async (db, owner, freshClient) => {
  const scope = await qualityStopFixture(owner, { runtime: db, queuedTasks: 2 });
  const result = await recoverDiscoveryQualityStop(db, scope, {
    now: new Date() });
  assert.equal(result.status, "RECOVERED");
  assert.equal(result.fencedQueuedTasks, 2);
  const tasks = await db.researchCampaignTask.groupBy({
    by: ["status"], where: { campaignId: scope.campaignId }, _count: true });
  assert.deepEqual(Object.fromEntries(tasks.map(t => [t.status, t._count])),
    { COMPLETED: 1, CANCELLED: 2 },
    "queued tasks are fenced; the settled task is untouched");
  const run = await db.researchCampaignRun.findUnique({
    where: { campaignId: scope.campaignId } });
  assert.equal(run.status, "COMPLETED");
  assert.equal(run.lastCode, "DISCOVERY_FINALIZED_FOR_DOWNSTREAM");
  await assertApprovalEnvelopeUnchanged(db, scope);
});

// A settled run alone is not proof of a quality stop. Each rejected pair is
// a real persisted status/reason combination the existing approval paths
// write: pauseApprovedRun, finishApprovedRunTask and stopApprovedCampaignRun.
dualLegacyTest("real PostgreSQL: only a proven quality-stop discovery run may advance downstream", async (db, owner, freshClient) => {
  for (const [runStatus, runCode, code] of [
    ["PAUSED", "RUN_EXECUTION_UNCERTAIN", "DISCOVERY_RUN_NOT_QUALITY_STOPPED"],
    ["PAUSED", "RUN_APPROVAL_EXPIRED", "DISCOVERY_RUN_NOT_QUALITY_STOPPED"],
    ["PAUSED", "USER_STOPPED", "DISCOVERY_RUN_NOT_QUALITY_STOPPED"],
    ["PAUSED", "GOOGLE_SEARCH_DAILY_LIMIT", "DISCOVERY_RUN_NOT_QUALITY_STOPPED"],
    ["PAUSED", null, "DISCOVERY_RUN_NOT_QUALITY_STOPPED"],
    ["COMPLETED", "CAMPAIGN_FINISHED", "DISCOVERY_RUN_NOT_QUALITY_STOPPED"],
    ["COMPLETED", "QUALITY_STOP", "DISCOVERY_RUN_NOT_QUALITY_STOPPED"],
    ["APPROVED", "QUALITY_STOP", "DISCOVERY_RUN_NOT_SETTLED"],
    ["RUNNING", "QUALITY_STOP", "DISCOVERY_RUN_NOT_SETTLED"],
  ]) {
    const scope = await qualityStopFixture(owner, { runtime: db,
      runStatus, runCode, queuedTasks: 2 });
    const result = await recoverDiscoveryQualityStop(db, scope, {
      now: new Date() });
    const label = runStatus + "/" + runCode;
    assert.equal(result.status, "BLOCKED", label);
    assert.equal(result.code, code, label);
    const [campaign, run, queued] = await Promise.all([
      db.researchCampaign.findUnique({ where: { id: scope.campaignId } }),
      db.researchCampaignRun.findUnique({ where: { campaignId: scope.campaignId } }),
      db.researchCampaignTask.count({
        where: { campaignId: scope.campaignId, status: "QUEUED" } }),
    ]);
    assert.equal(campaign.status, "QUALITY_STOP", label);
    assert.equal(run.status, runStatus, label);
    assert.equal(run.lastCode, runCode, label);
    // A blocked recovery commits nothing: the queued discovery plan is
    // still intact and visible for review.
    assert.equal(queued, 2, label);
    assert.equal(await recoveryAudits(db, scope), 0, label);
    await assertApprovalEnvelopeUnchanged(db, scope);
  }
  // Only the proven pair advances, and a prior recovery's own finalization
  // remains idempotently acceptable.
  for (const [runStatus, runCode] of [
    ["PAUSED", "QUALITY_STOP"],
    ["COMPLETED", "DISCOVERY_FINALIZED_FOR_DOWNSTREAM"],
  ]) {
    const scope = await qualityStopFixture(owner, { runtime: db,
      runStatus, runCode });
    const result = await recoverDiscoveryQualityStop(db, scope, {
      now: new Date() });
    assert.equal(result.status, "RECOVERED", runStatus + "/" + runCode);
    const run = await db.researchCampaignRun.findUnique({
      where: { campaignId: scope.campaignId } });
    assert.equal(run.status, "COMPLETED");
    assert.equal(run.lastCode, "DISCOVERY_FINALIZED_FOR_DOWNSTREAM");
    await assertApprovalEnvelopeUnchanged(db, scope);
  }
});

// A full-run tick reads the charter stage BEFORE it approves email triage, so
// a competing NEEDS_REVIEW transition can land in between. Force both commit
// orders of that interleaving and prove public-page inspection cannot start
// either way. claimEmailTriageObservation is the exact campaign-scoped gate
// tickEmailTriage uses, and it fetches nothing.
dualLegacyTest("real PostgreSQL: a NEEDS_REVIEW transition interleaved with recovery can never start email triage", async (db, owner, freshClient) => {
  const other = freshClient();
  try {
    for (const approvalFirst of [false, true]) {
      const scope = await qualityStopFixture(owner, { runtime: db });
      const now = new Date();
      const triage = client => approveEmailTriage(client, {
        campaignId: scope.campaignId, workspaceId: scope.workspaceId,
        ownerId: scope.ownerId, maxPages: 100,
        confirmPublicInspection: true, confirmSkipUninspectable: true,
      }, { now: () => now, requireFullRunStage: "DISCOVERY" });
      const review = client => transitionFullRunStage(client, scope, {
        from: "DISCOVERY", to: "NEEDS_REVIEW",
        code: "DISCOVERY_REQUIRES_REVIEW", now });

      // Step 1: recovery commits, leaving the charter still in DISCOVERY.
      const recovered = await recoverDiscoveryQualityStop(db, scope, { now });
      assert.equal(recovered.status, "RECOVERED");
      assert.equal((await db.researchFullRun.findUnique({
        where: { campaignId: scope.campaignId } })).status, "DISCOVERY");

      let approval;
      let reviewed;
      if (approvalFirst) {
        // Step 2: the stale tick wins and authorizes inspection.
        approval = await triage(db);
        assert.equal(approval.code, "EMAIL_TRIAGE_APPROVED");
        assert.equal((await db.researchCampaign.findUnique({
          where: { id: scope.campaignId } })).emailTriageStatus, "RUNNING");
        // Step 3: the competing reconciliation stop must revoke it. Without
        // the fence the campaign stays RUNNING and the worker starts
        // fetching public pages for a NEEDS_REVIEW pipeline.
        reviewed = await review(other);
        assert.equal(reviewed.status, "NEEDS_REVIEW");
        assert.equal((await db.researchCampaign.findUnique({
          where: { id: scope.campaignId } })).emailTriageStatus, "PAUSED",
        "the granted inspection approval is revoked");
        assert.equal(reviewed.inspectionPaused, 1);
      } else {
        // Step 2: the competing reconciliation stop commits first.
        reviewed = await review(other);
        assert.equal(reviewed.status, "NEEDS_REVIEW");
        // Step 3: the stale tick must be refused from the locked state.
        // Without the charter re-check this returns EMAIL_TRIAGE_APPROVED
        // and a NEEDS_REVIEW pipeline gains public-inspection authority.
        approval = await triage(db);
        assert.equal(approval.code, "FULL_RUN_STAGE_CHANGED");
        assert.equal(approval.status, 409);
      }

      // Whichever order committed, inspection cannot begin.
      const campaign = await db.researchCampaign.findUnique({
        where: { id: scope.campaignId } });
      assert.equal(campaign.status, "PARTIAL");
      assert.equal(campaign.emailTriageStatus,
        approvalFirst ? "PAUSED" : "IDLE");
      assert.equal((await db.researchFullRun.findUnique({
        where: { campaignId: scope.campaignId } })).status, "NEEDS_REVIEW");
      const claim = await claimEmailTriageObservation(db, {
        campaignId: scope.campaignId, workspaceId: scope.workspaceId,
        ownerId: scope.ownerId }, { now: () => now });
      assert.equal(claim.status, "NOT_RUNNING",
        "no public page can be claimed for inspection");
      assert.equal(await db.researchCampaignObservation.count({
        where: { campaignId: scope.campaignId,
          emailTriageStatus: { not: "UNCHECKED" } } }), 0,
      "no observation was inspected or pre-blocked");
      assert.equal(await db.auditEvent.count({
        where: { entityId: scope.campaignId,
          action: "research.campaign.email-triage.approved" } }),
      approvalFirst ? 1 : 0);
      await assertApprovalEnvelopeUnchanged(db, scope);
    }
  } finally {
    await other.$disconnect();
  }
});

// An inspection lease already in flight must not hold the campaign open. The
// reconciliation stop pauses regardless, which stops every NEW claim, while
// the leased row keeps its own expiry/reconciliation contract untouched --
// and once that lease expires the existing reconciliation path must still
// reach it, both directly and through the real worker loop.
dualLegacyTest("real PostgreSQL: a NEEDS_REVIEW stop fences an in-flight inspection lease and leaves it reconcilable", async (db, owner, freshClient) => {
  const reviewer = freshClient();
  const competitor = freshClient();
  let release;
  let reviewing;
  let competing;
  try {
    const scope = await qualityStopFixture(owner, { runtime: db,
      observations: 2 });
    const triageScope = { campaignId: scope.campaignId,
      workspaceId: scope.workspaceId, ownerId: scope.ownerId };
    const now = new Date();
    assert.equal((await recoverDiscoveryQualityStop(db, scope, { now })).status,
      "RECOVERED");
    const approval = await approveEmailTriage(db, { ...triageScope,
      maxPages: 100, confirmPublicInspection: true,
      confirmSkipUninspectable: true,
    }, { now: () => now, requireFullRunStage: "DISCOVERY" });
    assert.equal(approval.code, "EMAIL_TRIAGE_APPROVED");

    // (1) One existing CHECKING lease.
    const claim = await claimEmailTriageObservation(db, triageScope,
      { now: () => now });
    assert.equal(claim.status, "CLAIMED");
    const leased = await db.researchCampaignObservation.findUnique({
      where: { id: claim.observationId } });
    assert.equal(leased.emailTriageStatus, "CHECKING");
    assert.equal(leased.emailTriageLeaseToken, claim.token);

    // (2) Concurrent NEEDS_REVIEW transition. Its transaction is held open
    // after it has taken the campaign row lock and written the pause, so a
    // claim started now must contend for that same lock and observe the
    // committed state. The interleaving is forced, not scheduling luck.
    let signalLocked;
    const stopHasLocks = new Promise(resolve => { signalLocked = resolve; });
    const commitGate = new Promise(resolve => { release = resolve; });
    const held = { $transaction: (fn, options) => reviewer.$transaction(
      async tx => {
        const result = await fn(tx);
        signalLocked(result);
        await commitGate;
        return result;
      }, { ...options, timeout: 15_000 }) };
    reviewing = transitionFullRunStage(held, scope, {
      from: "DISCOVERY", to: "NEEDS_REVIEW",
      code: "DISCOVERY_REQUIRES_REVIEW", now });
    await Promise.race([stopHasLocks,
      reviewing.then(() => { throw Error("STOP_LOCK_BARRIER_NOT_REACHED"); })]);
    competing = claimEmailTriageObservation(competitor, triageScope,
      { now: () => now });
    release();
    const reviewed = await reviewing;
    assert.equal(reviewed.status, "NEEDS_REVIEW");

    // (3) Campaign persisted as PAUSED. Gated on the CHECKING count this
    // stays RUNNING, which is the authorization hole: the pipeline is in
    // NEEDS_REVIEW yet still holds live public-inspection authority.
    const campaign = await db.researchCampaign.findUnique({
      where: { id: scope.campaignId } });
    assert.equal(campaign.emailTriageStatus, "PAUSED",
      "a NEEDS_REVIEW pipeline may not keep inspection authority");
    assert.equal((await db.researchFullRun.findUnique({
      where: { campaignId: scope.campaignId } })).status, "NEEDS_REVIEW");
    assert.equal(reviewed.inspectionPaused, 1);

    // (4) No new inspection claim can succeed, including the one that was
    // already contending for the lock when the pause committed.
    assert.equal((await competing).status, "NOT_RUNNING");
    assert.equal((await claimEmailTriageObservation(db, triageScope,
      { now: () => now })).status, "NOT_RUNNING");
    assert.equal(await db.researchCampaignObservation.count({
      where: { campaignId: scope.campaignId,
        emailTriageStatus: "UNCHECKED" } }), 1,
    "the uninspected page is left untouched, not claimed or blocked");

    // (5) The existing inspection cannot be completed after the pause.
    const finished = await finishEmailTriageObservation(db, claim,
      { code: "ADDRESS_AMBIGUOUS_OR_NOT_PUBLISHED" }, { now: () => now });
    assert.equal(finished.status, "STOPPED_OR_REVOKED");

    // (6) The lease is retained verbatim for reconciliation: no automatic
    // replay, no silent reset, no result recorded.
    const after = await db.researchCampaignObservation.findUnique({
      where: { id: claim.observationId } });
    assert.equal(after.emailTriageStatus, "CHECKING");
    assert.equal(after.emailTriageLeaseToken, claim.token);
    assert.deepEqual(after.emailTriageLeaseUntil, leased.emailTriageLeaseUntil);
    assert.ok(after.emailTriageLeaseUntil > now,
      "the fence neither expires nor resets the lease: only its own expiry "
      + "and the existing LEASE_REVIEW_REQUIRED path resolve it");
    assert.equal(after.emailTriageCode, null);
    assert.equal(after.emailTriageEmail, null);
    assert.equal(after.emailTriageDigest, null);
    assert.equal(after.emailTriageAt, null);
    assert.equal(await db.auditEvent.count({
      where: { entityId: claim.observationId,
        action: "research.campaign.email-triage.inspected" } }), 0,
    "no inspection outcome is recorded for a fenced lease");

    // (7) Post-expiry. Advance the clock past the preserved lease. The lease
    // must now become reviewable through the existing reconciliation path,
    // which is otherwise unreachable while the campaign is PAUSED.
    const later = new Date(leased.emailTriageLeaseUntil.getTime() + 1_000);
    assert.equal((await claimEmailTriageObservation(db, triageScope,
      { now: () => later })).status, "LEASE_REVIEW_REQUIRED",
    "an expired lease on a paused campaign is surfaced for review");

    // The real worker loop must reach it, not just a directly scoped call.
    // The authorized lane has strict priority, so it has to be empty here.
    assert.equal(await db.researchCampaign.count({
      where: { emailTriageStatus: "RUNNING" } }), 0,
    "no authorized campaign may be pending for the paused lane to be reached");
    assert.ok((await db.researchCampaign.findMany({
      where: { emailTriageStatus: "PAUSED", observations: { some: {
        emailTriageStatus: "CHECKING",
        emailTriageLeaseUntil: { lte: later } } } },
      select: { id: true } })).some(c => c.id === scope.campaignId),
    "this campaign is among the worker's reconciliation candidates");
    const reconciled = await tickEmailTriage(db, { now: () => later,
      inspect: () => { throw Error("NO_INSPECTION_FOR_A_PAUSED_CAMPAIGN"); } });
    assert.equal(reconciled.status, "LEASE_REVIEW_REQUIRED");

    // (8) Reconciliation reports; it never replays or invents a result. The
    // campaign stays paused, the charter stays in review, the lease is still
    // held verbatim and completing it is still refused after expiry.
    assert.equal((await finishEmailTriageObservation(db, claim,
      { code: "ADDRESS_AMBIGUOUS_OR_NOT_PUBLISHED" },
      { now: () => later })).status, "STOPPED_OR_REVOKED");
    const reviewedCampaign = await db.researchCampaign.findUnique({
      where: { id: scope.campaignId } });
    assert.equal(reviewedCampaign.emailTriageStatus, "PAUSED");
    assert.equal((await db.researchFullRun.findUnique({
      where: { campaignId: scope.campaignId } })).status, "NEEDS_REVIEW");
    const reconciledRow = await db.researchCampaignObservation.findUnique({
      where: { id: claim.observationId } });
    assert.equal(reconciledRow.emailTriageStatus, "CHECKING");
    assert.equal(reconciledRow.emailTriageLeaseToken, claim.token);
    assert.deepEqual(reconciledRow.emailTriageLeaseUntil,
      leased.emailTriageLeaseUntil);
    assert.equal(reconciledRow.emailTriageCode, null);
    assert.equal(reconciledRow.emailTriageEmail, null);
    assert.equal(reconciledRow.emailTriageDigest, null);
    assert.equal(reconciledRow.emailTriageAt, null);
    assert.equal(await db.researchCampaignObservation.count({
      where: { campaignId: scope.campaignId,
        emailTriageStatus: "UNCHECKED" } }), 1,
    "the uninspected page is still never fetched after expiry");
    assert.equal(await db.auditEvent.count({
      where: { entityId: claim.observationId,
        action: "research.campaign.email-triage.inspected" } }), 0,
    "reconciliation records no inspection outcome");
    await assertApprovalEnvelopeUnchanged(db, scope);
  } finally {
    release?.();
    await Promise.allSettled([reviewing, competing]);
    await Promise.all([reviewer.$disconnect(), competitor.$disconnect()]);
  }
});

// Downstream progression may never begin while a discovery call could still
// be billed. Use the canonical task states the discovery executor persists.
dualLegacyTest("real PostgreSQL: unresolved discovery spend blocks recovery and downstream progression", async (db, owner, freshClient) => {
  for (const status of ["RUNNING", "PAUSED", "FAILED"]) {
    const scope = await qualityStopFixture(owner, { runtime: db,
      queuedTasks: 2 });
    await db.researchCampaignTask.create({ data: {
      campaignId: scope.campaignId, taskIndex: 9,
      taskKey: "qs-unsettled-" + status, query: "experts", region: "US",
      facet: "test", resultLimit: 20, status, attempts: 1,
    } });
    const result = await recoverDiscoveryQualityStop(db, scope, {
      now: new Date() });
    assert.equal(result.status, "BLOCKED", status);
    assert.equal(result.code, "DISCOVERY_BILLING_RECONCILIATION_REQUIRED", status);
    const [campaign, run, uncertain, queued] = await Promise.all([
      db.researchCampaign.findUnique({ where: { id: scope.campaignId } }),
      db.researchCampaignRun.findUnique({ where: { campaignId: scope.campaignId } }),
      db.researchCampaignTask.count({
        where: { campaignId: scope.campaignId, status } }),
      db.researchCampaignTask.count({
        where: { campaignId: scope.campaignId, status: "QUEUED" } }),
    ]);
    assert.equal(campaign.status, "QUALITY_STOP", status);
    assert.equal(run.status, "PAUSED",
      "an unreconciled run is never finalized");
    assert.equal(run.lastCode, "QUALITY_STOP");
    assert.equal(uncertain, 1, "the uncertain task is left for reconciliation");
    assert.equal(queued, 2, "no queued task is fenced by a blocked recovery");
    assert.equal(await recoveryAudits(db, scope), 0, status);
    await assertApprovalEnvelopeUnchanged(db, scope);
    // No settlement, reservation or ledger row may be created or replayed.
    assert.equal(await db.researchSpendReservation.count({
      where: { ownerId: scope.ownerId } }), 0, status);
    assert.equal(await db.researchSpendMonth.count({
      where: { ownerId: scope.ownerId } }), 0, status);
  }
});
