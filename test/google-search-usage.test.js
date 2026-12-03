import test from "node:test";
import assert from "node:assert/strict";
import { observeGoogleSearch, summarizeGoogleSearchUsage, readGoogleSearchUsage } from "../server/google-search-usage.js";
test("counts raw responses even when evidence validation fails", async () => {
  const events = [];
  const db = { $transaction: fn => fn({ auditEvent: { create: async ({data}) => events.push(data) } }) };
  await assert.rejects(observeGoogleSearch(db, {ownerId:"owner", reservationId:"reservation"}, async receive => {
    receive({candidates:[{groundingMetadata:{webSearchQueries:["one","two"]}}]});
    throw Error("no evidence");
  }));
  assert.deepEqual(events[0].metadata, {searchQueries:2});
  await assert.rejects(observeGoogleSearch(db, {ownerId:"owner", reservationId:"second"}, async () => {throw Error("timeout")}));
  assert.deepEqual(events[1].metadata, {searchQueries:null});
});
test("UTC counters distinguish known zero and unknown", () => {
  const row = (createdAt,searchQueries) => ({createdAt,metadata:{searchQueries}});
  const result = summarizeGoogleSearchUsage([row("2026-12-03T01:00:00Z",2),row("2026-12-03T02:00:00Z",null),row("2026-12-02T01:00:00Z",4),row("2026-12-03T03:00:00Z",0),row("2026-11-30T01:00:00Z",9)],new Date("2026-12-03T12:00:00Z"));
  assert.deepEqual([result.dailyQueries,result.monthlyQueries,result.dailyUnknown,result.monthlyUnknown],[2,6,1,1]);
  assert.equal(result.completeProjectUsage,false);
});
test("read is owner scoped and bounded", async () => {
  const db={auditEvent:{findMany:async args=>{assert.equal(args.where.actorId,"owner");assert.equal(args.take,10001);return [];}}};
  assert.equal((await readGoogleSearchUsage(db,"owner")).dailyQueries,0);
});

test("usage audit failure preserves successful result and original error without replay", async () => {
  const db = { $transaction: async () => { throw Error("audit unavailable"); } };
  let calls = 0;
  const scope = { ownerId: "owner", reservationId: "reservation" };
  const expected = { candidates: [] };
  assert.equal(await observeGoogleSearch(db, scope, async () => { calls++; return expected; }), expected);
  const original = Object.assign(Error("no evidence"), { code: "NO_VERIFIABLE_GROUNDING" });
  await assert.rejects(observeGoogleSearch(db, scope, async () => { calls++; throw original; }),
    error => error === original);
  assert.equal(calls, 2);
});
