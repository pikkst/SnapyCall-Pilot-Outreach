// Synthetic contract model only; never imported by server runtime.
import test from "node:test";
import assert from "node:assert/strict";
import { selectNextPersonSourceJob } from "../server/research-person-source-executor.js";
import { eligibleUnattemptedContinuationSource, SOURCE_CYCLE_SIZE,
  MAX_SOURCE_CYCLES } from "../server/research-person-source-cycles.js";
import { personSourceFingerprint } from "../server/research-person-source-queue.js";
import { personSourceJobSnapshot } from "../server/research-person-source-approval.js";

const reasons = ["ALTERNATE_EMAIL_SOURCE", "PERSON_SOURCE_REQUIRED", "SHARED_SOURCE"];
const scope = "csyntheticcampaign1";
const F = 4;
const zero = () => Object.fromEntries(reasons.map(r => [r, 0]));
const cmp = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const fixture = counts => counts.flatMap((n, i) => Array.from({length:n}, (_, j) => {
  const observationId = "csyntheticobs" + i + String(j).padStart(3,"0");
  const row = { id: observationId, name: "Synthetic Fixture " + i + " " + j,
    category: "AI_AUTOMATION", citationUrl: "https://example.org/" + observationId,
    groundingStatus: "UNCHECKED", groundingResolvedUrl: null, groundingProvenance: null,
    emailTriageStatus: "BLOCKED", candidateId: null, personSourceUrl: null };
  return { id:"csyntheticjob"+i+String(j).padStart(3,"0"), campaignId:scope,
    observationId, row, evidenceFingerprint:personSourceFingerprint(row),
    reason:reasons[i], status:"QUEUED", attempts:0, cycleIndex:0,
    spendReservationId:null, leaseToken:null, createdAt:j*3+i };
}));
const claimed = (job, status="COMPLETED", code="SOURCE_NO_NAMED_EMAIL_EVIDENCE") => ({
  ...job, attempts:1, spendReservationId:"synthetic-reservation-"+job.id,
  status, lastErrorCode:code, leaseToken:status==="RUNNING"?"synthetic-lease":null,
});
const tally = jobs => {
  const out=zero(); for(const job of jobs) if(job.attempts===1) out[job.reason]++;
  return out;
};
const snapshot = jobs => personSourceJobSnapshot(jobs.map(j=>({...j,status:"QUEUED"})));
const natural = (a,b) => a.createdAt-b.createdAt || cmp(a.id,b.id);
const fresh = j => j.status==="QUEUED" && j.attempts===0 &&
  j.spendReservationId===null && j.leaseToken===null;
const valid = n => Number.isSafeInteger(n) && n>=0;
const sum = xs => xs.reduce((a,b)=>a+b,0);
const exploration = (pool, counts) => pool.filter(j=>counts[j.reason]<F)
  .sort((a,b)=>counts[a.reason]-counts[b.reason] ||
    reasons.indexOf(a.reason)-reasons.indexOf(b.reason) ||
    cmp(a.observationId,b.observationId))[0] ?? null;

// Test-local contract model. Gates are synthetic decisions already made by
// the canonical transaction, not a replacement implementation of them.
function decide({jobs, approvals, maxCalls, maxCents, price=3, mode="claim",
  cycleIndex=0, gate="ALLOW", historyComplete=true}) {
  if(gate!=="ALLOW") return {code:gate,selected:[]};
  const block = code=>({code,selected:[]});
  if(!historyComplete || jobs.length>250 || approvals.length<1 ||
      approvals.length>MAX_SOURCE_CYCLES+1 || new Set(jobs.map(j=>j.observationId)).size!==jobs.length ||
      jobs.some(j=>j.campaignId!==scope || !reasons.includes(j.reason) ||
        ![0,1].includes(j.attempts) || !valid(j.cycleIndex) ||
        j.cycleIndex>=approvals.length ||
        (j.attempts===0 && !fresh(j)) ||
        (j.attempts===1 && (!j.spendReservationId || j.status==="QUEUED")))) return block("INVALID_HISTORY");
  const reservations=jobs.filter(j=>j.attempts===1).map(j=>j.spendReservationId);
  if(new Set(reservations).size!==reservations.length ||
      ![maxCalls,maxCents,price].every(valid) || price===0 ||
      approvals.some((a,i)=>a.cycleIndex!==i ||
        ![a.maxCalls,a.maxCents,a.startedCalls,a.committedCents].every(valid) ||
        a.startedCalls>a.maxCalls || a.committedCents>a.maxCents ||
        a.startedCalls!==jobs.filter(j=>j.cycleIndex===i && j.attempts===1).length ||
        a.committedCents!==a.startedCalls*price)) return block("INVALID_COUNTERS");
  const totalCalls=sum(approvals.map(a=>a.startedCalls));
  const totalCents=sum(approvals.map(a=>a.committedCents));
  if(totalCalls>maxCalls || totalCents>maxCents) return block("INVALID_COUNTERS");
  if(jobs.some(j=>["RUNNING","PAUSED"].includes(j.status))) return block("UNSETTLED");
  const remaining=Math.min(maxCalls-totalCalls,Math.floor((maxCents-totalCents)/price));
  if(remaining===0) return block("EXHAUSTED");
  const counts=tally(jobs);
  if(mode==="membership"){
    if(approvals.length>MAX_SOURCE_CYCLES) return block("CYCLE_LIMIT");
    if(approvals.some(a=>a.active)) return block("ACTIVE_CYCLE");
    if(jobs.some(j=>j.status==="COMPLETED" && j.proposedSourceUrl)) return block("PENDING_PROOF");
    const pool=jobs.filter(j=>eligibleUnattemptedContinuationSource(j,j.row));
    const cap=Math.min(remaining,SOURCE_CYCLE_SIZE,pool.length);
    const selected=[];
    while(selected.length<cap){
      const choice=exploration(pool,counts) ?? [...pool].sort(natural)[0];
      selected.push(choice); counts[choice.reason]++;
      pool.splice(pool.indexOf(choice),1);
    }
    return {code:selected.length?"MEMBERSHIP":"NO_ELIGIBLE",selected};
  }
  const active=approvals[cycleIndex];
  if(!active?.active || approvals.filter(a=>a.active).length!==1) return block("ACTIVE_CYCLE");
  const activeRows=cycleIndex===0?jobs:jobs.filter(j=>j.cycleIndex===cycleIndex);
  if(activeRows.length!==active.eligibleJobCount ||
      snapshot(activeRows)!==active.jobSnapshotHash) return block("MANIFEST_CHANGED");
  if(Math.min(remaining,active.maxCalls-active.startedCalls,
      Math.floor((active.maxCents-active.committedCents)/price))<=0) return block("EXHAUSTED");
  const pool=activeRows.filter(fresh);
  if(pool.some(j=>personSourceFingerprint(j.row)!==j.evidenceFingerprint ||
      j.row.candidateId!==null || j.row.personSourceUrl!==null ||
      !["UNCHECKED","BLOCKED","NO_EMAIL"].includes(j.row.emailTriageStatus))) return block("EVIDENCE_DRIFT");
  const choice=exploration(pool,counts) ??
    selectNextPersonSourceJob([...activeRows.filter(j=>!fresh(j)),...pool]);
  return {code:choice?"SELECTED":"NO_ELIGIBLE",selected:choice?[choice]:[]};
}
function approval(jobs, maxCalls, cycleIndex=0, active=true, maxCents=maxCalls*3){
  const rows=jobs.filter(j=>j.cycleIndex===cycleIndex);
  const startedCalls=rows.filter(j=>j.attempts===1).length;
  return {cycleIndex,active,maxCalls,maxCents,startedCalls,committedCents:startedCalls*3,
    eligibleJobCount:rows.length,jobSnapshotHash:snapshot(rows)};
}
function initial(jobs,maxCalls=20,maxCents=maxCalls*3){
  return {jobs,approvals:[approval(jobs,maxCalls,0,true,maxCents)],maxCalls,maxCents};
}
function commit(state,choice,status="COMPLETED",code){
  // Synthetic atomic commit; caller must use current state, not cached ID.
  const jobs=state.jobs.map(j=>j.id===choice.id?claimed(j,status,code):j);
  const approvals=state.approvals.map(a=>a.cycleIndex===choice.cycleIndex?
    {...a,startedCalls:a.startedCalls+1,committedCents:a.committedCents+3}:a);
  return {...state,jobs,approvals};
}
function run(state,n,outcome=()=>["COMPLETED","SOURCE_NO_NAMED_EMAIL_EVIDENCE"]){
  const ids=[];
  for(let i=0;i<n;i++){
    const d=decide(state); if(d.code!=="SELECTED")break;
    const j=d.selected[0]; ids.push(j.id);
    state=commit(state,j,...outcome(j,i));
  }
  return {state,ids,counts:tally(state.jobs)};
}

test("Slice A: balanced exploration, insufficient capacity, absent/undersized groups and redistribution",()=>{
  const rich=fixture([15,8,32]);
  const first=run(initial(rich,20),12);
  assert.deepEqual(first.counts,{ALTERNATE_EMAIL_SOURCE:4,PERSON_SOURCE_REQUIRED:4,SHARED_SOURCE:4});
  const all=run(first.state,20);
  assert.equal(sum(Object.values(all.counts)),20);
  assert.equal(decide(all.state).code,"EXHAUSTED");
  assert.deepEqual(run(initial(rich,2),20).counts,
    {ALTERNATE_EMAIL_SOURCE:1,PERSON_SOURCE_REQUIRED:1,SHARED_SOURCE:0});
  assert.deepEqual(run(initial(fixture([1,0,9]),6),20).counts,
    {ALTERNATE_EMAIL_SOURCE:1,PERSON_SOURCE_REQUIRED:0,SHARED_SOURCE:5});
  const short=run(initial(fixture([2,2,2]),6),20);
  assert.equal(sum(Object.values(short.counts)),6);
  assert.equal(decide(short.state).code,"EXHAUSTED");
  const money=initial(rich,20,7);
  assert.equal(run(money,20).ids.length,2);
  assert.deepEqual(run(initial([...rich].reverse(),12),12).ids,run(initial(rich,12),12).ids);
});

test("Slice A: after floor reuse existing adaptive rank and completed outcomes, not claim count",()=>{
  const start=run(initial(fixture([15,8,32]),20),12,(j,i)=>
    j.reason==="SHARED_SOURCE" && i<6 ? ["VERIFIED",null] :
      ["COMPLETED","SOURCE_NO_NAMED_EMAIL_EVIDENCE"]);
  const expected=selectNextPersonSourceJob(start.state.jobs);
  assert.equal(decide(start.state).selected[0].id,expected.id);
  assert.equal(expected.reason,"SHARED_SOURCE");
  assert.deepEqual(start.counts,{ALTERNATE_EMAIL_SOURCE:4,PERSON_SOURCE_REQUIRED:4,SHARED_SOURCE:4});
});

test("Slice A: continuation admission respects live eligibility and frozen membership across cycles",()=>{
  // Chronological admission alone would pick only the oldest reason.
  const jobs=fixture([30,30,30]).map(j=>({...j,
    createdAt:j.createdAt+1000*reasons.indexOf(j.reason)}));
  let s=run(initial(jobs,6),6).state;
  const first={...s.approvals[0],active:false};
  s={...s,approvals:[first],maxCalls:40,maxCents:120};
  const stale=s.jobs.find(j=>fresh(j)&&j.reason==="SHARED_SOURCE");
  const staleRows=s.jobs.map(j=>j.id===stale.id?{...j,row:{...j.row,emailTriageStatus:"REVIEW_REQUIRED"}}:j);
  s={...s,jobs:staleRows};
  const d=decide({...s,mode:"membership"});
  assert.equal(d.code,"MEMBERSHIP"); assert.equal(d.selected.length,25);
  assert.ok(d.selected.every(j=>j.id!==stale.id && j.cycleIndex===0 && fresh(j)));
  const naive=s.jobs.filter(j=>eligibleUnattemptedContinuationSource(j,j.row))
    .sort(natural).slice(0,25);
  assert.ok(naive.every(j=>j.reason==="ALTERNATE_EMAIL_SOURCE"));
  assert.ok(reasons.every(r=>d.selected.filter(j=>j.reason===r).length>=2));
  const two=decide({...s,maxCalls:8,maxCents:24,mode:"membership"});
  assert.deepEqual(two.selected.map(j=>j.reason),reasons.slice(0,2));
  assert.deepEqual(decide({...s,jobs:[...s.jobs].reverse(),mode:"membership"}).selected.map(j=>j.id),d.selected.map(j=>j.id));
  const ids=new Set(d.selected.map(j=>j.id));
  const assigned=s.jobs.map(j=>ids.has(j.id)?{...j,cycleIndex:1}:j);
  const cycle=approval(assigned,25,1);
  const active={...s,jobs:assigned,approvals:[first,cycle],cycleIndex:1};
  const six=run(active,6);
  assert.deepEqual(six.counts,{ALTERNATE_EMAIL_SOURCE:4,PERSON_SOURCE_REQUIRED:4,SHARED_SOURCE:4});
  assert.equal(snapshot(six.state.jobs.filter(j=>j.cycleIndex===1)),cycle.jobSnapshotHash);
  assert.ok(six.ids.every(id=>ids.has(id)));
  const end=run(six.state,25).state;
  const next=decide({...end,approvals:end.approvals.map(a=>({...a,active:false})),mode:"membership"});
  assert.equal(next.selected.length,9);
  assert.ok(next.selected.every(j=>j.cycleIndex===0 && !ids.has(j.id)));
  assert.equal(first.jobSnapshotHash,s.approvals[0].jobSnapshotHash);
});

test("Slice A: precedence, malformed state, expiry/restart, synthetic serialized claim and rollback",()=>{
  const base=initial(fixture([6,6,6]),12);
  const choice=decide(base).selected[0];
  for(const gate of ["REVOKED","WRONG_OWNER","APPROVAL_EXPIRED","PRICE_CHANGED",
    "TARGET_REACHED","QUALITY_STOP","QUOTA_EXHAUSTED","OWNER_BUDGET_EXHAUSTED","LEASE_EXPIRED","BILLING_UNCERTAIN"]){
    assert.deepEqual(decide({...base,gate}),{code:gate,selected:[]});
  }
  assert.equal(decide({...base,historyComplete:false}).code,"INVALID_HISTORY");
  assert.equal(decide({...base,jobs:[...base.jobs,base.jobs[0]]}).code,"INVALID_HISTORY");
  assert.equal(decide({...base,approvals:[{...base.approvals[0],startedCalls:1}]}).code,"INVALID_COUNTERS");
  const drift={...base,jobs:base.jobs.map(j=>j.id===choice.id?{...j,row:{...j.row,name:"Different Fixture"}}:j)};
  assert.equal(decide(drift).code,"EVIDENCE_DRIFT");
  const changed={...base,jobs:base.jobs.map(j=>j.id===choice.id?{...j,reason:"SHARED_SOURCE"}:j)};
  assert.equal(decide(changed).code,"MANIFEST_CHANGED");
  // Failed transaction leaves authoritative base unchanged.
  assert.equal(decide(structuredClone(base)).selected[0].id,choice.id);
  const running=commit(base,choice,"RUNNING");
  assert.equal(decide(running).code,"UNSETTLED");
  const paused={...running,jobs:running.jobs.map(j=>j.id===choice.id?{...j,status:"PAUSED",leaseToken:null}:j)};
  assert.equal(decide(paused).code,"UNSETTLED");
  // Known settled claim consumes one slot; another serialized caller must
  // reload and cannot use its stale selection. This models, not tests, PG locks.
  const settled=commit(base,choice,"COMPLETED");
  assert.equal(decide(settled).selected[0].id!==choice.id,true);
  assert.deepEqual(decide(structuredClone(settled)),decide(settled));
  const predispatch=commit(base,choice,"PAUSED","PROVIDER_NOT_DISPATCHED");
  assert.equal(tally(predispatch.jobs)[choice.reason],1);
  assert.equal(decide(predispatch).code,"UNSETTLED");
});
