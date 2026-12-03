import test from "node:test";
import assert from "node:assert/strict";
import { googleSearchQuotaDecision } from "../server/google-search-usage.js";
test("shared Google Search quota leaves conservative headroom", () => {
  assert.equal(googleSearchQuotaDecision({dailyUsed:1400,monthlyUsed:4900}).allowed,true);
  assert.equal(googleSearchQuotaDecision({dailyUsed:1401,monthlyUsed:4900}).code,"GOOGLE_SEARCH_DAILY_LIMIT");
  assert.equal(googleSearchQuotaDecision({dailyUsed:0,monthlyUsed:4901}).code,"GOOGLE_SEARCH_MONTHLY_LIMIT");
  for (const n of [null,NaN,-1,1.5,undefined]) assert.equal(googleSearchQuotaDecision({dailyUsed:n,monthlyUsed:0}).allowed,false);
});

test("quota reservation uses shared ledger, not owner-local usage", async () => {
  const { reserveGoogleSearchQuota, requireGoogleSearchQuota } = await import("../server/google-search-usage.js");
  const now = new Date("2026-12-03T12:00:00Z");
  const rows = Array.from({length: 15}, (_, i) => ({
    action: "research.google-search.reserved", entityId: "other-" + i,
    createdAt: now, metadata: {searchQueries: 100},
  }));
  let locks = 0, writes = 0;
  const tx = {
    $queryRaw: async (sql) => { if (sql[0].includes("clock_timestamp")) return [{now}]; locks++; },
    auditEvent: {
      findMany: async ({where}) => { assert.equal(where.actorId, undefined); return rows; },
      create: async () => { writes++; },
    },
  };
  const scope = {ownerId: "owner", reservationId: "new", now};
  assert.equal((await reserveGoogleSearchQuota(tx, scope)).code, "GOOGLE_SEARCH_DAILY_LIMIT");
  await assert.rejects(requireGoogleSearchQuota(tx, scope), error => error.code === "GOOGLE_SEARCH_DAILY_LIMIT");
  assert.equal(writes, 0);
  rows.pop();
  assert.equal((await reserveGoogleSearchQuota(tx, scope)).allowed, true);
  assert.equal(writes, 1);
  assert.equal(locks, 3);
});

test("completed receipt replaces pending reservation regardless of row ordering", async () => {
  const { reserveGoogleSearchQuota } = await import("../server/google-search-usage.js");
  const now = new Date("2026-12-03T12:00:00Z");
  const pending = Array.from({length: 14}, (_, i) => ({
    action: "research.google-search.reserved", entityId: "pending-" + i,
    createdAt: now, metadata: {searchQueries: 100},
  }));
  const reserved = { action: "research.google-search.reserved", entityId: "done", createdAt: now, metadata: {searchQueries:100} };
  const receipt = { action: "research.google-search.usage", entityId: "done", createdAt: now, metadata: {searchQueries:0} };
  for (const pair of [[reserved, receipt], [receipt, reserved]]) {
    let writes = 0;
    const tx = { $queryRaw: async (sql) => sql[0].includes("clock_timestamp") ? [{now}] : [], auditEvent: {
      findMany: async () => [...pending, ...pair], create: async () => { writes++; },
    }};
    assert.equal((await reserveGoogleSearchQuota(tx, {ownerId:"owner", reservationId:"new", now})).allowed,true);
    assert.equal(writes,1);
  }
});
