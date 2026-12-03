import test from "node:test";
import assert from "node:assert/strict";
import { countReportedGoogleSearchQueries, summarizeGemini3TestResponse } from "../server/gemini3-one-shot.js";

const response = queries => ({ candidates: [{ finishReason: "MAX_TOKENS",
  groundingMetadata: { webSearchQueries: queries } }] });

test("reported Google queries count even without usable candidate output", () => {
  assert.equal(countReportedGoogleSearchQueries(response(["a", "a", "b"])), 3);
  assert.equal(summarizeGemini3TestResponse(response(["a", "b"])).searchQueries, 2);
  assert.equal(countReportedGoogleSearchQueries(response([])), 0);
});

test("unknown or malformed usage never becomes zero", () => {
  for (const raw of [null, {}, { candidates: [] }, { candidates: [{}, {}] },
    response(undefined), response(null), response("a"), response([""]),
    response([" "]), response([42]), response(Array(101).fill("a"))]) {
    assert.equal(countReportedGoogleSearchQueries(raw), null);
  }
});
