import test from "node:test";
import assert from "node:assert/strict";
import { googleSearchQuotaDecision } from "../server/google-search-usage.js";
test("shared Google Search quota leaves conservative headroom", () => {
  assert.equal(googleSearchQuotaDecision({dailyUsed:1400,monthlyUsed:4900}).allowed,true);
  assert.equal(googleSearchQuotaDecision({dailyUsed:1401,monthlyUsed:4900}).code,"GOOGLE_SEARCH_DAILY_LIMIT");
  assert.equal(googleSearchQuotaDecision({dailyUsed:0,monthlyUsed:4901}).code,"GOOGLE_SEARCH_MONTHLY_LIMIT");
  for (const n of [null,NaN,-1,1.5,undefined]) assert.equal(googleSearchQuotaDecision({dailyUsed:n,monthlyUsed:0}).allowed,false);
});
