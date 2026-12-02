// DESIGN-ONLY synthetic reference; no DB client, provider, or production runner.
// The exact accepted source helpers and legacy entry points are imported only
// to prove parity and denial against a synthetic scoped transaction.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
const base = resolve(process.env.AI98_BASELINE_DIR ?? ".");
assert.equal(execFileSync("git",["-C",base,"rev-parse","HEAD"],{encoding:"utf8"}).trim(),
  "16394088fed0df8675613ac13a91fd9d0afefe3a");
const fromBase = path => import(pathToFileURL(resolve(base,path)).href);
const { personSourceSearchQuery,claimPersonSourceJob } = await fromBase("server/research-person-source-executor.js");
const { personSourceJobSnapshot,approvePersonSourceResearch } = await fromBase("server/research-person-source-approval.js");
const { enqueuePersonSourceJobs,personSourceFingerprint } = await fromBase("server/research-person-source-queue.js");
const { createNextSourceCycle } = await fromBase("server/research-person-source-cycles.js");
const { allocationDigest } = await fromBase("server/research-source-allocation-policy.js");
const H = tuple => createHash("sha256").update(JSON.stringify(tuple),"utf8").digest("hex");
const bytes = value => createHash("sha256").update(value,"utf8").digest("hex");
const hex = s => typeof s==="string" && /^[0-9a-f]{64}$/.test(s);
const opaque = s => typeof s==="string" && /^[A-Za-z0-9_-]{1,128}$/.test(s);
const date = s => typeof s==="string" && Number.isFinite(Date.parse(s)) && new Date(s).toISOString()===s;
const order = (a,b) => a<b?-1:a>b?1:0;
const arms = ["LEGACY_ADAPTIVE","ALLOCATION_V1"];
const reasons = ["ALTERNATE_EMAIL_SOURCE","PERSON_SOURCE_REQUIRED","SHARED_SOURCE"];
const categories = ["AI_AUTOMATION","COACHING","MARKETING_GROWTH","BUSINESS_STRATEGY"];
const scope = {workspaceId:"csyntheticworkspace01",ownerId:"csyntheticowner0001"};
const clock = "2026-12-02T12:00:00.000Z", expires = "2026-12-03T00:00:00.000Z";
const price = ["gemini","gemini-3-flash-preview","tavily-basic-gemini3-flash-preview-2026-12-01",3,20,60,40,120];
const itemFields=["identityKey","name","category","reason","sourceRecordRef","sourceUrl","observedContentSha256","observedAt","authorityRef","retentionUntil","queryDigest"];
const keysEqual = (obj,keys) => Object.keys(obj).sort().join(",") === [...keys].sort().join(",");
function validateItem(p) {
  assert.ok(p && keysEqual(p,itemFields),"strict cohort field set");
  assert.ok([p.identityKey,p.sourceRecordRef,p.authorityRef].every(opaque));
  assert.ok(typeof p.name==="string" && p.name.length>=5 && p.name.length<=160);
  assert.ok(categories.includes(p.category) && reasons.includes(p.reason));
  const u=new URL(p.sourceUrl);
  assert.ok(u.protocol==="https:" && !u.username && !u.password && !u.hash);
  assert.ok(hex(p.observedContentSha256)&&hex(p.queryDigest)&&date(p.observedAt)&&date(p.retentionUntil));
  assert.ok(p.observedAt<=clock && p.retentionUntil>expires);
  assert.equal(p.queryDigest,bytes(personSourceSearchQuery(p)));
  return H(["rd05-cohort-item-v1",...itemFields.map(k=>p[k])]);
}
function fixture() {
  return Array.from({length:30},(_,i)=>{
    const p={identityKey:"fixture-"+String(i).padStart(2,"0"),name:"Synthetic Professional "+String(i).padStart(2,"0"),
      category:categories[i%4],reason:reasons[i%3],sourceRecordRef:"synthetic-read-"+i,
      sourceUrl:"https://fixture.example.invalid/person/"+i,observedContentSha256:bytes("synthetic-content-"+i),
      observedAt:clock,authorityRef:"synthetic-authority",retentionUntil:"2027-01-02T00:00:00.000Z"};
    return {...p,queryDigest:bytes(personSourceSearchQuery(p))};
  });
}
function admission(items, idempotencyKey="request-one", experimentId="csyntheticexperiment01") {
  assert.ok(opaque(idempotencyKey)&&opaque(experimentId)&&items.length===30);
  const ordered=items.map(p=>[p.identityKey,validateItem(p),p]).sort((a,b)=>order(a[0],b[0]));
  assert.equal(new Set(ordered.map(p=>p[0])).size,30);
  const cohortDigest=H(["rd05-cohort-v1",scope.workspaceId,scope.ownerId,...ordered.map(([key,d])=>[key,d])]);
  const requestDigest=H(["rd05-admission-request-v1",scope.workspaceId,scope.ownerId,idempotencyKey,cohortDigest,...price]);
  const manifests=arms.map((arm,index)=>{
    const campaignId="csyntheticcampaign0"+index;
    const rows=ordered.map(([identityKey,itemDigest,p],i)=>{
      const observationId="csyntheticobservation"+index+String(i).padStart(2,"0");
      const jobId="csyntheticjob"+index+String(i).padStart(2,"0");
      const fingerprintV2=H(["rd05-source-job-v2",experimentId,arm,campaignId,observationId,itemDigest,p.reason,p.queryDigest,"UNCHECKED","UNCHECKED"]);
      return {identityKey,observationId,jobId,fingerprintV2,reason:p.reason,queryDigest:p.queryDigest,status:"QUEUED"};
    });
    const jobSnapshotHash=personSourceJobSnapshot(rows.map(x=>({observationId:x.observationId,evidenceFingerprint:x.fingerprintV2,reason:x.reason,status:x.status})));
    const policyTag=index===0?"LEGACY_ADAPTIVE":"ai98-source-allocation-v1";
    const armDigest=H(["rd05-arm-v1",experimentId,scope.workspaceId,scope.ownerId,arm,campaignId,cohortDigest,policyTag,20,60,jobSnapshotHash,
      ...rows.map(x=>[x.identityKey,x.observationId,x.jobId,x.fingerprintV2,x.reason,x.queryDigest])]);
    return {arm,campaignId,policyTag,rows,jobSnapshotHash,armDigest};
  });
  return {experimentId,idempotencyKey,cohortDigest,requestDigest,manifests,experimentDigest:H(["rd05-experiment-v1",experimentId,requestDigest,cohortDigest,...manifests.map(m=>m.armDigest)])};
}
function authorize(plan, consent) {
  assert.equal(consent,true,"separate aggregate consent");
  const approvals=plan.manifests.map((m,i)=>{
    const a={...scope,campaignId:m.campaignId,id:"csyntheticapproval0"+i,provider:price[0],model:price[1],priceVersion:price[2],
      worstCasePerCallCents:3,maxCalls:20,maxWorstCaseCents:60,eligibleJobCount:30,jobSnapshotHash:m.jobSnapshotHash,
      expiresAt:new Date(expires),publicInspectionAuthorized:true};
    return {...a,allocationPolicyVersion:i===0?null:"ai98-source-allocation-v1",
      allocationPolicyDigest:i===0?null:allocationDigest("initial",a,{charter:null})};
  });
  return {approvals,authorizationDigest:H(["rd05-authorization-v1",plan.experimentId,scope.workspaceId,scope.ownerId,plan.experimentDigest,
    approvals[0].id,approvals[1].id,...plan.manifests.map(m=>m.armDigest),approvals[1].allocationPolicyDigest,...price,
    scope.ownerId,clock,expires,true,true])};
}
// Test-local model of the existing canonical ledger relation, not another
// implementation or ledger to ship. Each claim is an atomic staged mutation.
function state(plan){return {plan,auth:null,stopped:false,records:[],audit:[],uncertain:false,active:true}}
function commit(s,arm,jobId,{fault=false}={}) {
  assert.ok(s.auth && !s.stopped && !s.uncertain && s.active,"admission is inert or fenced");
  assert.equal(s.auth.authorizationDigest,authorize(s.plan,true).authorizationDigest,"authorization drift");
  assert.ok(arms.includes(arm));
  const jobs=s.plan.manifests.find(m=>m.arm===arm).rows;
  assert.ok(jobs.some(j=>j.jobId===jobId),"foreign or unadmitted job");
  assert.equal(new Set(s.records.map(r=>r.id)).size,s.records.length,"duplicate reservation");
  assert.equal(new Set(s.records.map(r=>r.jobId)).size,s.records.length,"duplicate job");
  for(const record of s.records){
    assert.ok(arms.includes(record.arm)&&record.amount===3 &&
      s.plan.manifests.find(m=>m.arm===record.arm).rows.some(j=>j.jobId===record.jobId),"invalid canonical reservation");
    assert.equal(s.audit.filter(a=>a.id===record.id&&a.event==="reserve").length,1,"missing/duplicate reserve audit");
  }
  assert.ok(!s.records.some(r=>r.jobId===jobId),"no replay");
  const own=s.records.filter(r=>r.arm===arm);
  assert.ok(own.length<20 && own.reduce((a,r)=>a+r.amount,0)+3<=60,"arm cap");
  assert.ok(s.records.length<40 && s.records.reduce((a,r)=>a+r.amount,0)+3<=120,"aggregate cap");
  const id="synthetic-reservation-"+jobId;
  const rec={id,jobId,arm,amount:3,settled:null};
  // Model transaction staging: nothing commits on fault before the CAS/audit.
  if(fault)throw Error("synthetic CAS rollback");
  s.records.push(rec);s.audit.push({id,event:"reserve"});
  return id;
}
function settle(s,id,actual,{uncertain=false}={}) {
  const r=s.records.find(x=>x.id===id);
  assert.ok(r&&r.settled===null&&Number.isInteger(actual)&&actual>=0&&actual<=r.amount);
  r.settled=actual;s.audit.push({id,event:"settle"});
  if(uncertain)s.uncertain=true;
}
test("fixed cohort canonical encoding, exact query parity and separate arm mapping",()=>{
  const items=fixture(),p=admission(items);
  assert.deepEqual(admission([...items].reverse()),p);
  const [a,b]=p.manifests;
  assert.deepEqual(a.rows.map(x=>[x.identityKey,x.reason,x.queryDigest]),b.rows.map(x=>[x.identityKey,x.reason,x.queryDigest]));
  assert.equal(new Set([...a.rows,...b.rows].map(x=>x.observationId)).size,60);
  assert.equal(new Set([...a.rows,...b.rows].map(x=>x.jobId)).size,60);
  assert.notEqual(a.armDigest,b.armDigest);assert.notEqual(a.jobSnapshotHash,b.jobSnapshotHash);
  assert.throws(()=>admission(items.slice(1)));assert.throws(()=>admission([...items.slice(1),items[1]]));
  assert.throws(()=>admission(items.map((x,i)=>i?x:{...x,queryDigest:"a".repeat(64)})));
  assert.throws(()=>admission(items.map((x,i)=>i?x:{...x,unknown:"unsafe"})));
  assert.throws(()=>admission(items.map((x,i)=>i?x:{...x,retentionUntil:clock})));
});
test("atomic idempotency reference, immutable digest and separate authorization",()=>{
  const admitted=new Map(),items=fixture(),p=admission(items);
  function put(plan,fault=false) {
    const prior=admitted.get(plan.idempotencyKey);
    if(prior){assert.equal(prior.requestDigest,plan.requestDigest);return prior;}
    if(fault)throw Error("all-or-nothing");
    admitted.set(plan.idempotencyKey,plan);return plan;
  }
  assert.throws(()=>put(p,true));assert.equal(admitted.size,0);
  assert.equal(put(p),p);assert.equal(put(admission([...items].reverse())),p);
  const changed=items.map((x,i)=>i?x:{...x,observedContentSha256:bytes("different-readback")});
  assert.throws(()=>put(admission(changed)));
  assert.throws(()=>authorize(p,false));const auth=authorize(p,true);
  assert.equal(auth.approvals[0].allocationPolicyDigest,null);
  assert.ok(hex(auth.approvals[1].allocationPolicyDigest));
  assert.notEqual(admission(changed).experimentDigest,p.experimentDigest);
  assert.notEqual(authorize(admission(changed),true).authorizationDigest,auth.authorizationDigest);
});
test("inert admission, exact 20/60 and 40/120 commitments, zero charge is not a refund",()=>{
  const p=admission(fixture()),s=state(p);
  assert.throws(()=>commit(s,arms[0],p.manifests[0].rows[0].jobId));
  s.auth=authorize(p,true);
  for(const m of p.manifests){
    for(const row of m.rows.slice(0,20))settle(s,commit(s,m.arm,row.jobId),0);
    assert.throws(()=>commit(s,m.arm,m.rows[20].jobId),/arm cap/);
  }
  assert.equal(s.records.length,40);assert.equal(s.records.reduce((n,r)=>n+r.amount,0),120);
  assert.equal(s.records.reduce((n,r)=>n+r.settled,0),0);
  assert.equal(s.audit.length,80);
});
test("fault rollback, stop/revoke, uncertain settlement and cross-arm evidence isolation",()=>{
  const p=admission(fixture()),s=state(p);s.auth=authorize(p,true);
  const [a,b]=p.manifests;
  assert.throws(()=>commit(s,a.arm,a.rows[0].jobId,{fault:true}));
  assert.deepEqual(s.records,[]);assert.deepEqual(s.audit,[]);
  assert.throws(()=>commit(s,a.arm,b.rows[0].jobId));
  const id=commit(s,a.arm,a.rows[0].jobId);
  assert.throws(()=>commit(s,a.arm,a.rows[0].jobId));
  s.stopped=true;settle(s,id,3,{uncertain:true});assert.throws(()=>commit(s,b.arm,b.rows[0].jobId));
  assert.equal(s.records.length,1);assert.equal(s.records[0].settled,3);
  const revoked=state(p);revoked.auth=authorize(p,true);revoked.active=false;
  assert.throws(()=>commit(revoked,a.arm,a.rows[0].jobId));
});
test("missing and duplicate canonical history, changed authorization fail closed",()=>{
  const p=admission(fixture()),s=state(p);s.auth=authorize(p,true);const a=p.manifests[0];
  const id=commit(s,a.arm,a.rows[0].jobId);
  s.audit=[];assert.throws(()=>commit(s,a.arm,a.rows[1].jobId),/reserve audit/);
  s.audit=[{id,event:"reserve"}];s.records.push({...s.records[0]});
  assert.throws(()=>commit(s,a.arm,a.rows[1].jobId),/duplicate reservation/);
  s.records.pop();s.auth.authorizationDigest="f".repeat(64);
  assert.throws(()=>commit(s,a.arm,a.rows[1].jobId),/authorization drift/);
});
test("accepted legacy runtime denies SOURCE_ADMITTED without reading approval or touching ledger",async()=>{
  const p=admission(fixture()),m=p.manifests[0];let queries=0;
  const sc={...scope,campaignId:m.campaignId};
  const tx={$queryRaw:async strings=>{
    queries++;
    const sql=strings.join(" ");
    if(sql.includes('FROM "PartnerMembership"'))return [{revokedAt:null}];
    if(sql.includes('FROM "ResearchCampaign"'))return [{id:m.campaignId,status:"SOURCE_ADMITTED"}];
    throw Error("Unexpected legacy query after admission denial");
  },researchPersonSourceApproval:{findUnique:async()=>null}};
  const db={$transaction:async fn=>fn(tx),aiSetting:{findUnique:async()=>({provider:price[0],model:price[1]})}};
  assert.equal((await claimPersonSourceJob(db,{...sc,provider:price[0],model:price[1]},{now:new Date(clock)})).code,"DISCOVERY_NOT_TERMINAL");
  assert.equal((await enqueuePersonSourceJobs(db,{...sc,confirmQueuePreparation:true})).code,"DISCOVERY_NOT_TERMINAL");
  assert.equal((await approvePersonSourceResearch(db,{...sc,input:{maxCalls:20,maxWorstCaseCents:60,confirmPaidSourceResearch:true,confirmNoAutomaticRetry:true,confirmPublicInspection:true}},{now:()=>new Date(clock)})).code,"DISCOVERY_NOT_TERMINAL");
  assert.equal((await createNextSourceCycle(db,sc,{now:new Date(clock)})).code,"DISCOVERY_NOT_TERMINAL");
  assert.equal(queries,8);
});
test("legacy fingerprint bytes unchanged; proposed v2 cannot be mistaken for old verification",()=>{
  const p=admission(fixture()),j=p.manifests[0].rows[0],f=fixture()[0];
  const observation={id:j.observationId,name:f.name,category:f.category,citationUrl:null,groundingStatus:"UNCHECKED",
    groundingResolvedUrl:null,groundingProvenance:null,emailTriageStatus:"UNCHECKED"};
  const old=personSourceFingerprint(observation);
  assert.equal(old,H(["ai98-person-source-job-v1",observation.id,observation.name,observation.category,null,"UNCHECKED",null,null,"UNCHECKED"]));
  assert.notEqual(old,j.fingerprintV2);
});
test("metrics distinguish unattempted and unavailable vendor cost from negatives and zero",()=>{
  const rows=fixture().map((p,i)=>({identityKey:p.identityKey,attempted:i<20,adjudication:i<3?"QUALIFIED":i<10?"NEGATIVE":i<20?"UNAVAILABLE":"NOT_ATTEMPTED"}));
  assert.equal(rows.filter(x=>x.adjudication==="NOT_ATTEMPTED").length,10);
  assert.equal(rows.filter(x=>x.adjudication==="NEGATIVE").length,7);
  const Q=rows.filter(x=>x.adjudication==="QUALIFIED").length,A=null,actualCost=null;
  assert.equal(Q,3);assert.equal(A,null);assert.equal(actualCost===null?null:actualCost/Q,null);
});
