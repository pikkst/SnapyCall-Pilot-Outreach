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
    for (const retrievalMode of ["GOOGLE", "DISABLED", "INVALID"]) {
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

// Candidate registration must not change the existing approved Tavily tariff.
test("native Gemini 3 policy remains distinct and cannot authorize dispatch", async () => {
  const { gemini3NativeGooglePolicy } = await import("../server/research-price-policy.js");
  assert.equal(gemini3NativeGooglePolicy.retrievalProvider, "google");
  assert.equal(gemini3NativeGooglePolicy.enforcementReady, false);
  assert.equal(gemini3NativeGooglePolicy.worstCaseCents, null);
  assert.throws(() => requireResearchPriceEnvelope({ provider: "gemini", model: "gemini-3-flash-preview", retrievalMode: "GOOGLE" }), ResearchPricingUnavailable);
});
