// Immutable source allocation contract. This module neither reserves money
// nor dispatches a provider. History reads require the caller's existing
// membership -> campaign transaction lock.
import { createHash } from "node:crypto";
import { personSourceJobSnapshot } from "./research-person-source-approval.js";
import { MAX_SOURCE_CYCLES, SOURCE_CYCLE_SIZE } from "./research-person-source-cycles.js";
import { isWorkspaceId } from "./workspace-access.js";

export const ALLOCATION_POLICY_VERSION = "ai98-source-allocation-v1";
const REASONS = Object.freeze(["ALTERNATE_EMAIL_SOURCE", "PERSON_SOURCE_REQUIRED", "SHARED_SOURCE"]);
const FLOOR = 4;
const TUPLE = Object.freeze([ALLOCATION_POLICY_VERSION,FLOOR,REASONS,
  "least-committed-first","observation-id-binary","continuation-created-at-id","legacy-adaptive-scope"]);
const HEX = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const ACTIVE = new Set(["APPROVED","RUNNING"]);
const TERMINAL = new Set(["COMPLETED","PARTIAL_BUDGET"]);
const JOB_STATES = new Set(["QUEUED","RUNNING","PAUSED","COMPLETED","VERIFIED",
  "SOURCE_UNAVAILABLE","SOURCE_NOT_ATTRIBUTABLE","SOURCE_REVIEW_REQUIRED"]);
const integer = (n,min,max) => Number.isSafeInteger(n) && n>=min && n<=max;
const date = d => d instanceof Date && Number.isFinite(d.getTime());
const text = s => typeof s==="string" && s.length>0;
const hash = tuple => createHash("sha256").update(JSON.stringify(tuple),"utf8").digest("hex");
const sameScope = (row,scope) => row && ["campaignId","workspaceId","ownerId"].every(k=>row[k]===scope[k]);
const samePrice = (a,b) => ["provider","model","priceVersion"].every(k=>a[k]===b[k]);
const bound = (row,kind,parents) => allocationState(row,kind,parents)==="ENROLLED";
const blocked = code => ({code, enrolled:false});
export function hasAllocationPolicy(row) {
  return row != null && (row.allocationPolicyVersion != null || row.allocationPolicyDigest != null);
}
// Server-only explicit admission option; no HTTP route or feature flag supplies
// it in this release. It binds a fresh approval to its exact authenticated scope.
// This is an internal trust boundary, NOT an additional user spending consent.
export function explicitAllocationEnrollment(enrollment,scope) {
  if (enrollment === undefined) return false;
  if (!enrollment || Object.keys(enrollment).sort().join(",")!=="campaignId,ownerId,workspaceId" ||
      !sameScope(enrollment,scope) || !Object.values(enrollment).every(isWorkspaceId)) {
    throw new TypeError("Explicit scoped server allocation enrollment required");
  }
  return true;
}
// The ordinary workers do not supply this trusted execution option. Until
// a separate operational activation decision, even an enrolled row must not
// become executable merely because it exists in the database.
export function allocationExecutionAuthorized(authorization,scope) {
  return explicitAllocationEnrollment(authorization,scope);
}
// Settings writers update/delete this same row. Hold a shared row lock until
// the claim or continuation commits, so a saved provider/model read before
// the campaign transaction cannot authorize a new reservation after drift.
export async function lockedAllocationProviderMatches(tx, ownerId, approval) {
  const rows = await tx.$queryRaw`
    SELECT "provider", "model" FROM "AiSetting"
    WHERE "ownerId" = ${ownerId} FOR SHARE`;
  return rows.length === 1 && rows[0].provider === approval.provider &&
    rows[0].model === approval.model;
}
export function allocationDigest(kind,row,{initial=null,charter=null}={}) {
  if (!row || !["campaignId","workspaceId","ownerId"].every(k=>isWorkspaceId(row[k])) ||
      !["provider","model","priceVersion"].every(k=>text(row[k])) || !date(row.expiresAt)) {
    throw new TypeError("Invalid allocation envelope");
  }
  const common=[TUPLE,row.campaignId,row.workspaceId,row.ownerId,row.provider,row.model,row.priceVersion];
  if(kind==="charter"){
    if(!integer(row.targetQualifiedContacts,20,200) ||
      !integer(row.maxDiscoveryCalls,1,250) || !integer(row.maxSourceCalls,1,250) ||
      !integer(row.maxEmailInspectionPages,1,250) ||
      !integer(row.maxDiscoveryWorstCaseCents,1,50000) ||
      !integer(row.maxSourceWorstCaseCents,1,50000) ||
      !integer(row.maxTotalWorstCaseCents,1,50000) ||
      row.maxTotalWorstCaseCents!==row.maxDiscoveryWorstCaseCents+row.maxSourceWorstCaseCents ||
      row.publicInspectionAuthorized!==true) throw new TypeError("Invalid allocation charter");
    return hash(["ai98-allocation-charter-binding-v1",...common,row.targetQualifiedContacts,
      row.maxDiscoveryCalls,row.maxSourceCalls,row.maxEmailInspectionPages,row.maxDiscoveryWorstCaseCents,
      row.maxSourceWorstCaseCents,row.maxTotalWorstCaseCents,row.publicInspectionAuthorized,row.expiresAt.toISOString()]);
  }
  if(!integer(row.worstCasePerCallCents,1,50000) || !integer(row.maxCalls,1,250) ||
    !integer(row.maxWorstCaseCents,row.worstCasePerCallCents,50000) ||
    row.maxWorstCaseCents>row.maxCalls*row.worstCasePerCallCents ||
    !integer(row.eligibleJobCount,row.maxCalls,250) || typeof row.jobSnapshotHash!=="string" ||
    !HEX.test(row.jobSnapshotHash)) throw new TypeError("Invalid allocation source envelope");
  const source=[...common,row.worstCasePerCallCents,row.maxCalls,row.maxWorstCaseCents,
    row.eligibleJobCount,row.jobSnapshotHash,row.expiresAt.toISOString()];
  if(kind==="initial"){
    if(row.publicInspectionAuthorized!==true || (charter!==null && (typeof charter!=="string" || !HEX.test(charter)))) throw new TypeError("Invalid initial binding");
    return hash(["ai98-allocation-approval-binding-v1",...source,row.publicInspectionAuthorized,charter]);
  }
  if(kind==="cycle" && integer(row.cycleIndex,1,MAX_SOURCE_CYCLES) &&
      row.eligibleJobCount<=SOURCE_CYCLE_SIZE && row.maxCalls===row.eligibleJobCount &&
      row.maxWorstCaseCents===row.maxCalls*row.worstCasePerCallCents &&
      typeof initial==="string" && HEX.test(initial) && typeof charter==="string" && HEX.test(charter)) {
    return hash(["ai98-allocation-cycle-binding-v1",...source,row.cycleIndex,initial,charter]);
  }
  throw new TypeError("Invalid continuation binding");
}
export function allocationFields(kind,row,parents) {
  return {allocationPolicyVersion:ALLOCATION_POLICY_VERSION,
    allocationPolicyDigest:allocationDigest(kind,row,parents)};
}
export function allocationState(row,kind,parents) {
  if(!hasAllocationPolicy(row)) return "LEGACY";
  if(row.allocationPolicyVersion!==ALLOCATION_POLICY_VERSION ||
    typeof row.allocationPolicyDigest!=="string" || !HEX.test(row.allocationPolicyDigest)) return "INVALID";
  try {return row.allocationPolicyDigest===allocationDigest(kind,row,parents)?"ENROLLED":"INVALID";}
  catch {return "INVALID";}
}
export function chooseExplorationJob(pool,counts) {
  return pool.filter(j=>counts[j.reason]<FLOOR).sort((a,b)=>
    counts[a.reason]-counts[b.reason] || REASONS.indexOf(a.reason)-REASONS.indexOf(b.reason) ||
    (a.observationId<b.observationId?-1:a.observationId>b.observationId?1:0))[0] ?? null;
}
export function allocationMembership(eligible,counts,capacity) {
  const local={...counts}, pool=[...eligible], selected=[];
  while(pool.length && selected.length<capacity){
    // Input retains existing createdAt/id database ordering for fallback.
    const job=chooseExplorationJob(pool,local) ?? pool[0];
    selected.push(job); local[job.reason]++;
    pool.splice(pool.indexOf(job),1);
  }
  return selected;
}
function snapshotMatches(rows,approval) {
  if(rows.length!==approval.eligibleJobCount)return false;
  try {return personSourceJobSnapshot(rows.map(j=>({...j,status:"QUEUED"})))===approval.jobSnapshotHash;}
  catch{return false;}
}

// The bounded reservation audit links are required because the existing spend
// ledger has owner/workspace but no campaign FK. They are integrity checks,
// not dispatch/outcome ranking inputs.
export async function readAllocationHistory(tx,scope,{initial,full,cycles,now,price,activeIndex=null}) {
  const invalid=()=>blocked("SOURCE_ALLOCATION_HISTORY_INVALID");
  if(cycles.length>MAX_SOURCE_CYCLES)return invalid();
  if(![initial,full,...cycles].some(hasAllocationPolicy)) return {code:null,enrolled:false};
  if(!sameScope(initial,scope) || !bound(initial,"initial",{charter:full?.allocationPolicyDigest??null}) ||
    !date(now) || initial.worstCasePerCallCents!==price.worstCaseCents ||
    initial.priceVersion!==price.priceVersion || cycles.length>MAX_SOURCE_CYCLES ||
    (full && (!sameScope(full,scope) || !bound(full,"charter") || !samePrice(full,initial) ||
      full.status!=="SOURCE_RUNNING" || full.expiresAt<=now ||
      initial.expiresAt.getTime()!==full.expiresAt.getTime() ||
      initial.maxCalls>full.maxSourceCalls || initial.maxWorstCaseCents>full.maxSourceWorstCaseCents ||
      full.maxSourceWorstCaseCents!==full.maxSourceCalls*price.worstCaseCents ||
      full.maxDiscoveryWorstCaseCents>full.maxDiscoveryCalls*price.worstCaseCents)) ||
    (!full && cycles.length)) return invalid();
  if(full){
    const discovery=await tx.researchCampaignRun.findUnique({where:{campaignId:scope.campaignId}});
    if(!sameScope(discovery,scope) || !samePrice(discovery,full) ||
      discovery.worstCasePerCallCents!==price.worstCaseCents ||
      discovery.maxTasks!==full.maxDiscoveryCalls ||
      discovery.maxWorstCaseCents!==full.maxDiscoveryWorstCaseCents ||
      !date(discovery.expiresAt) || discovery.expiresAt.getTime()!==full.expiresAt.getTime() ||
      !integer(discovery.startedTasks,0,discovery.maxTasks) ||
      !integer(discovery.committedWorstCaseCents,0,discovery.maxWorstCaseCents) ||
      discovery.committedWorstCaseCents!==discovery.startedTasks*price.worstCaseCents ||
      !["COMPLETED","PARTIAL_BUDGET"].includes(discovery.status)) return invalid();
  }
  if(cycles.some((c,i)=>!sameScope(c,scope) || c.cycleIndex!==i+1 ||
    !samePrice(c,initial) || c.worstCasePerCallCents!==price.worstCaseCents ||
    !bound(c,"cycle",{initial:initial.allocationPolicyDigest,charter:full?.allocationPolicyDigest}) ||
    c.expiresAt.getTime()!==full.expiresAt.getTime())) return invalid();
  const approvals=[initial,...cycles];
  const active=approvals.map((a,i)=>ACTIVE.has(a.status)?i:-1).filter(i=>i>=0);
  if(activeIndex===null ? active.length!==0 || approvals.some(a=>!TERMINAL.has(a.status)) :
    active.length!==1 || active[0]!==activeIndex || activeIndex!==approvals.length-1 ||
    approvals.slice(0,activeIndex).some(a=>!TERMINAL.has(a.status))) return invalid();
  const jobs=await tx.researchPersonSourceJob.findMany({where:{campaignId:scope.campaignId},
    orderBy:{observationId:"asc"},take:251});
  if(jobs.length>250 || !snapshotMatches(jobs,initial) ||
    new Set(jobs.map(j=>j.id)).size!==jobs.length ||
    jobs.some(j=>j.campaignId!==scope.campaignId || !REASONS.includes(j.reason) ||
      !integer(j.cycleIndex,0,cycles.length) || !JOB_STATES.has(j.status) ||
      !integer(j.attempts,0,1) ||
      (j.attempts===0 ? j.status!=="QUEUED" || j.spendReservationId!==null ||
        j.leaseToken!==null || j.leaseUntil!==null || j.researchLeaseId!==null ||
        j.proposedSourceUrl!==null :
        j.status==="QUEUED" || typeof j.spendReservationId!=="string" || !UUID.test(j.spendReservationId) ||
        typeof j.researchLeaseId!=="string" || !UUID.test(j.researchLeaseId) ||
        (j.status==="RUNNING" ? !text(j.leaseToken) || !date(j.leaseUntil) :
          j.leaseToken!==null || j.leaseUntil!==null)))) return invalid();
  if(cycles.some(c=>!snapshotMatches(jobs.filter(j=>j.cycleIndex===c.cycleIndex),c))) return invalid();
  const claimed=jobs.filter(j=>j.attempts===1);
  const ids=claimed.map(j=>j.spendReservationId);
  if(new Set(ids).size!==ids.length ||
    approvals.some((a,i)=>!integer(a.startedCalls,0,a.maxCalls) ||
      !integer(a.committedWorstCaseCents,0,a.maxWorstCaseCents) ||
      a.startedCalls!==claimed.filter(j=>j.cycleIndex===i && j.attempts===1).length ||
      a.committedWorstCaseCents!==a.startedCalls*price.worstCaseCents ||
      (a.status==="COMPLETED" && a.startedCalls!==a.eligibleJobCount) ||
      (a.status==="PARTIAL_BUDGET" && (a.startedCalls===a.eligibleJobCount ||
        (a.startedCalls<a.maxCalls && a.committedWorstCaseCents+price.worstCaseCents<=a.maxWorstCaseCents))))) return invalid();
  const committedCalls=claimed.length;
  const committedCents=committedCalls*price.worstCaseCents;
  if(full && (committedCalls>full.maxSourceCalls || committedCents>full.maxSourceWorstCaseCents))return invalid();
  const reservations=ids.length?await tx.researchSpendReservation.findMany({where:{id:{in:ids},
    ownerId:scope.ownerId,workspaceId:scope.workspaceId},take:251}):[];
  // Each ID already has one unique reference in the locked campaign.
  // Count globally to detect a duplicate without reading another tenant's
  // job or observation identifiers.
  const referenceCount=ids.length?await tx.researchPersonSourceJob.count({
    where:{spendReservationId:{in:ids}}}):0;
  const byId=new Map(reservations.map(x=>[x.id,x]));
  if(reservations.length!==ids.length || referenceCount!==ids.length)return invalid();
  const events=await tx.auditEvent.findMany({where:{action:{in:["research.person-source.spend.reserved","research.person-source.attempt.settled"]},
    metadata:{path:["campaignId"],equals:scope.campaignId}},
    select:{action:true,actorId:true,entityId:true,metadata:true},take:501});
  if(events.length>500 || events.some(e=>e.actorId!==scope.ownerId || e.metadata?.workspaceId!==scope.workspaceId ||
    !claimed.some(j=>j.id===e.entityId)))return invalid();
  // A second event with a corrupt campaign/scope must not disappear behind
  // the campaign JSON filter. Count only known job IDs, never return foreign
  // event identities. This detects persisted duplicates, not DB uniqueness.
  const eventReferenceCount=claimed.length?await tx.auditEvent.count({where:{
    entityId:{in:claimed.map(j=>j.id)},
    action:{in:["research.person-source.spend.reserved","research.person-source.attempt.settled"]},
  }}):0;
  if(eventReferenceCount!==events.length)return invalid();
  for(const j of claimed){
    const item=byId.get(j.spendReservationId);
    const reserve=events.filter(e=>e.entityId===j.id && e.action==="research.person-source.spend.reserved");
    const settle=events.filter(e=>e.entityId===j.id && e.action==="research.person-source.attempt.settled");
    if(!item || item.ownerId!==scope.ownerId || item.workspaceId!==scope.workspaceId ||
      item.reservedCents!==price.worstCaseCents || reserve.length!==1 ||
      reserve[0].metadata.reservationId!==j.spendReservationId || reserve[0].metadata.cycleIndex!==j.cycleIndex ||
      reserve[0].metadata.worstCaseCents!==item.reservedCents ||
      !samePrice(reserve[0].metadata,initial) ||
      (j.status==="RUNNING" ? item.status!=="RESERVED" || item.chargedCents!==null || settle.length!==0 :
        item.status!=="SETTLED" || settle.length!==1 ||
        settle[0].metadata.reservationId!==j.spendReservationId ||
        settle[0].metadata.cycleIndex!==j.cycleIndex ||
        settle[0].metadata.status!==(j.status==="PAUSED"?"PAUSED":"COMPLETED") ||
        typeof settle[0].metadata.providerInvoked!=="boolean" ||
        settle[0].metadata.conservativeCharge!==settle[0].metadata.providerInvoked ||
        item.chargedCents!==(settle[0].metadata.providerInvoked?item.reservedCents:0)))return invalid();
  }
  if(jobs.some(j=>j.status==="RUNNING" || j.status==="PAUSED"))return blocked("SOURCE_JOB_UNSETTLED");
  if(jobs.some(j=>j.status==="COMPLETED" && j.proposedSourceUrl!==null &&
      TERMINAL.has(approvals[j.cycleIndex].status)))return invalid();
  // Pending independent proof must precede further paid starts, even on a
  // standalone approval or a concurrent worker that bypasses tick's pre-read.
  if(jobs.some(j=>j.status==="COMPLETED" && j.proposedSourceUrl!==null))
    return blocked("SOURCE_JOB_SETTLEMENT_PENDING");
  const counts=Object.fromEntries(REASONS.map(reason=>[reason,0]));
  for(const j of claimed)counts[j.reason]++;
  return {code:null,enrolled:true,counts,jobs,committedCalls,committedCents,
    remainingCalls:full?full.maxSourceCalls-committedCalls:initial.maxCalls-committedCalls,
    remainingCents:full?full.maxSourceWorstCaseCents-committedCents:initial.maxWorstCaseCents-committedCents};
}
