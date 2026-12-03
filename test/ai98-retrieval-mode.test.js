import test from "node:test";
import assert from "node:assert/strict";
import { requireResearchPriceEnvelope, ResearchPricingUnavailable, researchPriceReadiness } from "../server/research-price-policy.js";
import { aiConfigSchema } from "../server/ai.js";

test("retrieval preferences preserve legacy policy and reject unsupported dispatch", () => {
  const originalNow = Date.now;
  Date.now = () => Date.parse("2026-12-03T12:00:00Z");
  try {
    const setting = { provider: "gemini", model: "gemini-3-flash-preview" };
    const legacy = requireResearchPriceEnvelope(setting);
    for (const retrievalMode of ["AUTO", "TAVILY"]) {
      assert.equal(requireResearchPriceEnvelope({ ...setting, retrievalMode }).priceVersion, legacy.priceVersion);
    }
    for (const retrievalMode of ["DISABLED", "INVALID"]) {
      assert.throws(() => requireResearchPriceEnvelope({ ...setting, retrievalMode }), ResearchPricingUnavailable);
      assert.equal(researchPriceReadiness({ setting: { ...setting, retrievalMode }, enabled: true, remainingCents: 10000 }).enforcedForPaidSearch, false);
    }
  } finally { Date.now = originalNow; }
});

test("settings input permits independent selection without requiring a replacement key", () => {
  const setting = { provider: "gemini", model: "gemini-3-flash-preview" };
  for (const retrievalMode of ["AUTO", "GOOGLE", "TAVILY", "DISABLED"]) {
    assert.equal(aiConfigSchema.parse({ ...setting, retrievalMode }).retrievalMode, retrievalMode);
  }
  assert.equal(aiConfigSchema.parse(setting).retrievalMode, undefined);
  assert.throws(() => aiConfigSchema.parse({ ...setting, retrievalMode: "INVALID" }));
});

test("explicit Google mode selects a distinct Founder-authorized quota experiment", async () => {
  const { gemini3NativeGooglePolicy } = await import("../server/research-price-policy.js");
  const originalNow = Date.now;
  Date.now = () => Date.parse("2026-12-03T12:00:00Z");
  try {
    const setting = { provider: "gemini", model: "gemini-3-flash-preview" };
    const google = requireResearchPriceEnvelope({ ...setting, retrievalMode: "GOOGLE" });
    assert.equal(google.retrievalProvider, "google");
    assert.equal(google.externalSpendHardCapped, false);
    assert.equal(google.worstCaseCents, 500);
    assert.equal(google.priceVersion, gemini3NativeGooglePolicy.priceVersion);
    assert.notEqual(google.priceVersion, requireResearchPriceEnvelope(setting).priceVersion);
    assert.equal(requireResearchPriceEnvelope({ ...setting, retrievalMode: "GOOGLE" }, {nativeSearchOnly:true}).priceVersion, google.priceVersion);
    assert.equal(researchPriceReadiness({setting:{...setting,retrievalMode:"GOOGLE"},enabled:true,remainingCents:499}).enforcedForPaidSearch,false);
    assert.equal(researchPriceReadiness({setting:{...setting,retrievalMode:"GOOGLE"},enabled:true,remainingCents:500}).enforcedForPaidSearch,true);
  } finally { Date.now = originalNow; }
});
