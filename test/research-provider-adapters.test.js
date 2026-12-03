import test from "node:test";
import { useReviewedResearchClock } from "./helpers/reviewed-research-clock.js";

useReviewedResearchClock();
import assert from "node:assert/strict";
import { researchCandidates } from "../server/ai-research.js";
import { isGoogleGroundingRedirect, resolveRedirectGroundingCitations }
  from "../server/research-provider-adapters.js";

const source = "https://consultants.example.org/experts/verified";
const candidate = {
  name: "Verified Professional", category: "AI_AUTOMATION", sourceUrl: source,
  rationale: "Source-cited professional consulting profile for manual verification",
};
const query = "Find English speaking independent AI automation experts in Europe";
const raw = JSON.stringify({ candidates: [candidate, {
  ...candidate, name: "Unsupported Citation", sourceUrl: "https://invented.example.org",
}] });

test("OpenAI Responses search uses own BYOK, native search and trusted citation annotations", async () => {
  const result = await researchCandidates({ provider: "openai", model: "gpt-4.1-mini",
    apiKey: "openai-test-user-key", query }, { post: async (url, headers, payload) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(headers.authorization, "Bearer openai-test-user-key");
    assert.deepEqual(payload.tools, [{ type: "web_search", search_context_size: "low" }]);
    assert.equal(payload.max_output_tokens, 3200);
    assert.equal(payload.max_tool_calls, 3);
    assert.match(payload.input, /public internet broadly/);
    assert.match(payload.input, /manual review/);
    return { status: "completed", usage: { input_tokens: 120, output_tokens: 90 },
      output: [
        { type: "web_search_call", status: "completed" },
        { type: "message", role: "assistant", content: [{
          type: "output_text", text: raw,
          annotations: [{ type: "url_citation", url: source, title: "Verified expert" }],
        }] },
      ] };
  } });
  assert.equal(result.provider, "openai");
  assert.deepEqual(result.candidates.map(c => c.name), ["Verified Professional"]);
  assert.equal(result.candidates[0].email, null);
  assert.equal(result.imported, false);
  assert.equal(result.sendingEnabled, false);
  assert.equal(result.usage.searchRequests, 1);
  assert.equal(result.usage.billingEvidence, undefined,
    "Provider adapter cannot certify complete billable units yet");
});

test("Gemini Search Grounding only accepts provider grounding chunks", async () => {
  const result = await researchCandidates({ provider: "gemini", model: "gemini-2.5-flash",
    apiKey: "gemini-test-user-key", query }, { post: async (url, headers, payload) => {
    assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent");
    assert.equal(headers["x-goog-api-key"], "gemini-test-user-key");
    assert.deepEqual(payload.tools, [{ google_search: {} }]);
    assert.deepEqual(payload.generationConfig.thinkingConfig, { thinkingBudget: 0 });
    assert.equal(payload.generationConfig.maxOutputTokens, 3200);
    assert.match(payload.contents[0].parts[0].text, /public internet broadly/);
    return {
      candidates: [{
        finishReason: "STOP",
        content: { parts: [{ text: raw }] },
        groundingMetadata: {
          webSearchQueries: ["English-speaking AI automation consultants Europe"],
          groundingChunks: [{ web: { uri: source, title: "Verified expert" } }],
        },
      }],
      usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 155 },
    };
  } });
  assert.equal(result.provider, "gemini");
  assert.deepEqual(result.candidates.map(c => c.name), ["Verified Professional"]);
  assert.equal(result.candidates[0].contactReviewed, false);
  assert.equal(result.usage.searchRequests, 1);
  assert.equal(result.usage.billingEvidence, undefined,
    "Provider adapter cannot certify complete billable units yet");
  assert.equal(result.reviewRequired, true);
});

test("OpenAI fails closed on missing searches, unsafe citation and incomplete response", async () => {
  const base = {
    status: "completed", output: [
      { type: "web_search_call", status: "completed" },
      { type: "message", role: "assistant", content: [{
        type: "output_text", text: raw, annotations: [],
      }] },
    ],
  };
  const args = { provider: "openai", model: "gpt-4.1-mini",
    apiKey: "openai-test-user-key", query };
  const without = await researchCandidates(args, { post: async () => base });
  assert.deepEqual(without.candidates, []);
  for (const data of [
    { ...base, status: "incomplete" },
    { ...base, output: base.output.slice(1) },
    { ...base, output: Array(4).fill(base.output[0]).concat(base.output[1]) },
  ]) await assert.rejects(() => researchCandidates(args, { post: async () => data }));
});

test("Gemini fails closed when no grounded query ran or response did not finish", async () => {
  const args = { provider: "gemini", model: "gemini-2.5-flash",
    apiKey: "gemini-test-user-key", query };
  const candidateResult = {
    finishReason: "STOP", content: { parts: [{ text: raw }] },
    groundingMetadata: { webSearchQueries: ["Europe experts"], groundingChunks: [] },
  };
  for (const value of [
    { candidates: [{ ...candidateResult, finishReason: "MAX_TOKENS" }] },
    { candidates: [{ ...candidateResult, groundingMetadata: {
      webSearchQueries: [], groundingChunks: [] } }] },
    { candidates: [candidateResult, candidateResult] },
  ]) await assert.rejects(() => researchCandidates(args, { post: async () => value }));
});

test("unsupported models and providers are rejected before billable provider calls", async () => {
  let calls = 0;
  const post = async () => { calls++; throw new Error("Unexpected paid request"); };
  for (const [provider, model] of [
    ["openai", "claude-sonnet-4-6"], ["gemini", "gpt-4.1-mini"],
    ["unknown", "research-model"],
  ]) await assert.rejects(() => researchCandidates({
    provider, model, query, apiKey: "test-user-api-key",
  }, { post }));
  assert.equal(calls, 0);
});

test("Gemini 2.5 grounded prompt may contain more than three internal search queries", async () => {
  const queries = Array.from({ length: 8 }, (_, i) => "Consultant search " + i);
  const result = await researchCandidates({
    provider: "gemini", model: "gemini-2.5-flash",
    apiKey: "gemini-test-user-key", query,
  }, { post: async (_url, _headers, payload) => {
    assert.deepEqual(payload.generationConfig.thinkingConfig, { thinkingBudget: 0 });
    return {
      candidates: [{
        finishReason: "STOP",
        content: { parts: [{ text: raw }] },
        groundingMetadata: {
          webSearchQueries: queries,
          groundingChunks: [{ web: { uri: source, title: "Verified expert" } }],
        },
      }],
      usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 155 },
    };
  } });
  assert.deepEqual(result.candidates.map(c => c.name), ["Verified Professional"]);
  assert.equal(result.usage.searchRequests, 8,
    "Research telemetry may count search queries; Gemini 2.5 billing is per grounded prompt");
});

test("Gemini bounded metadata still rejects pathological query and citation arrays", async () => {
  const args = {
    provider: "gemini", model: "gemini-2.5-flash",
    apiKey: "gemini-test-user-key", query,
  };
  const makeResponse = (queries, chunks) => ({
    candidates: [{
      finishReason: "STOP", content: { parts: [{ text: raw }] },
      groundingMetadata: { webSearchQueries: queries, groundingChunks: chunks },
    }],
  });
  await assert.rejects(() => researchCandidates(args, {
    post: async () => makeResponse(Array(101).fill("query"), []),
  }));
  await assert.rejects(() => researchCandidates(args, {
    post: async () => makeResponse(["query"], Array(201).fill({ web: { uri: source } })),
  }));
});

test("third live Gemini shape with STOP and seven candidates but no groundingChunks fails closed", async () => {
  const names = ["Rashad DuPaty", "Allie K. Miller", "Naman Modi",
    "Tod Sacerdoti", "Robert Portillo", "Lilach Bullock", "Jay Mehta"];
  const redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/example";
  const text = "```json\\n" + JSON.stringify({
    candidates: names.map(name => ({
      name, category: "AI_AUTOMATION", sourceUrl: redirect,
      rationale: "A named professional potentially offering AI automation consulting.",
    })),
  }) + "\\n```";
  let calls = 0;
  await assert.rejects(() => researchCandidates({
    provider: "gemini", model: "gemini-2.5-flash",
    apiKey: "test-owner-key", query,
  }, { post: async () => {
    calls++;
    return { candidates: [{
      finishReason: "STOP", content: { parts: [{ text }] },
      groundingMetadata: {
        webSearchQueries: ["AI consulting US", "AI automation Canada",
          "North American AI expert"],
        searchEntryPoint: { renderedContent: "<div>Search links</div>" },
        // Critically: no provider-cited groundingChunks.
      },
    }], usageMetadata: { candidatesTokenCount: 1654 } };
  } }), error => error?.code === "NO_VERIFIABLE_GROUNDING" &&
    error?.phase === "EVIDENCE_VALIDATION");
  assert.equal(calls, 1, "Never retry an already potentially billable search");
});

test("Gemini certifies one priced grounded prompt only with complete provider token totals", async () => {
  const args = { provider: "gemini", model: "gemini-2.5-flash",
    apiKey: "gemini-test-user-key", query };
  const result = {
    candidates: [{
      finishReason: "STOP", content: { parts: [{ text: raw }] },
      groundingMetadata: {
        webSearchQueries: ["a", "b", "c", "d", "e"],
        groundingChunks: [{ web: { uri: source, title: "Expert" } }],
      },
    }],
    usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 155,
      totalTokenCount: 355, thoughtsTokenCount: 0 },
  };
  const verified = await researchCandidates(args, { post: async () => result });
  assert.equal(verified.usage.searchRequests, 5);
  assert.equal(verified.usage.groundedPrompts, 1);
  assert.deepEqual(verified.usage.billingEvidence, {
    source: "provider", complete: true, provider: "gemini",
    contractVersion: "gemini-2.5-google-search-grounded-prompt-v1",
    billingUnit: "grounded_prompts",
  });
  for (const usageMetadata of [
    { ...result.usageMetadata, totalTokenCount: 354 },
    { ...result.usageMetadata, totalTokenCount: undefined },
    { ...result.usageMetadata, thoughtsTokenCount: 2 },
    { ...result.usageMetadata, cachedContentTokenCount: 10 },
    { ...result.usageMetadata, promptTokenCount: -1 },
  ]) {
    const unverified = await researchCandidates(args, {
      post: async () => ({ ...result, usageMetadata }),
    });
    assert.equal(unverified.usage.billingEvidence, undefined);
    assert.equal(unverified.usage.groundedPrompts, undefined);
  }
});

test("STOP-terminal grounded Gemini output with malformed JSON is classified as no usable candidates", async () => {
  const { ResearchStructuredOutputUnavailableError } =
    await import("../server/research-provider-adapters.js");
  const args = { provider: "gemini", model: "gemini-2.5-flash",
    apiKey: "test-user-key", query };
  for (const text of [
    "Here are several people with profiles, but I cannot produce JSON.",
    JSON.stringify({ candidates: "not an array" }),
  ]) {
    let attempts = 0;
    await assert.rejects(() => researchCandidates(args, {
      post: async () => {
        attempts++;
        return { candidates: [{ finishReason: "STOP",
          content: { parts: [{ text }] },
          groundingMetadata: { webSearchQueries: ["public experts"],
            groundingChunks: [{ web: { uri: source, title: "Public profile" } }] },
        }] };
      },
    }), error => error instanceof ResearchStructuredOutputUnavailableError &&
      error.code === "NO_USABLE_STRUCTURED_OUTPUT" &&
      error.phase === "EVIDENCE_VALIDATION");
    assert.equal(attempts, 1);
  }
});

test("truncated Gemini output or invalid provider envelope never qualifies as safe terminal completion", async () => {
  const args = { provider: "gemini", model: "gemini-2.5-flash",
    apiKey: "test-user-key", query };
  const make = finishReason => ({ candidates: [{
    finishReason,
    content: { parts: [{ text: "not JSON" }] },
    groundingMetadata: { webSearchQueries: ["public expert"],
      groundingChunks: [{ web: { uri: source } }] },
  }] });
  await assert.rejects(() => researchCandidates(args, {
    post: async () => make("MAX_TOKENS"),
  }), error => error.code !== "NO_USABLE_STRUCTURED_OUTPUT");
  await assert.rejects(() => researchCandidates(args, {
    post: async () => ({ candidates: [{ ...make("STOP").candidates[0],
      groundingMetadata: null }] }),
  }), error => error.code === "NO_VERIFIABLE_GROUNDING");
});

test("Gemini 3 Flash preview uses supported minimal thinking and never certifies 2.5 tariffs", async () => {
  const result = await researchCandidates({
    provider: "gemini", model: "gemini-3-flash-preview",
    apiKey: "gemini-test-user-key", query,
  }, { post: async (url, headers, payload) => {
    assert.match(url, /models\/gemini-3-flash-preview:generateContent$/);
    assert.equal(headers["x-goog-api-key"], "gemini-test-user-key");
    assert.deepEqual(payload.tools, [{ google_search: {} }]);
    assert.deepEqual(payload.generationConfig.thinkingConfig, { thinkingLevel: "minimal" });
    assert.equal(payload.generationConfig.maxOutputTokens, 3200);
    return {
      candidates: [{
        finishReason: "STOP",
        content: { parts: [{ text: raw }] },
        groundingMetadata: {
          webSearchQueries: ["consultant US", "expert Canada"],
          groundingChunks: [{ web: { uri: source, title: "Provider-backed source" } }],
        },
      }],
      usageMetadata: {
        promptTokenCount: 200, candidatesTokenCount: 155,
        thoughtsTokenCount: 0, totalTokenCount: 355,
      },
    };
  } });
  assert.deepEqual(result.candidates.map(c => c.name), ["Verified Professional"]);
  assert.equal(result.usage.searchRequests, 2);
  assert.equal(result.usage.billingEvidence, undefined,
    "Never certify Gemini 3 query-based billing as the 2.5 grounded-prompt tariff");
  assert.equal(result.usage.groundedPrompts, undefined);
  assert.equal(result.sendingEnabled, false);
});

const textOnlyManifestFixture = async () => {
  const { buildBoundedRetrievalManifest } = await import("../server/research-evidence.js");
  return buildBoundedRetrievalManifest({
    provider: "contract_test",
    observedAt: "2026-11-18T00:00:00.000Z",
    records: [{
      sourceId: "profile-1",
      url: "https://consultants.example.org/experts/verified",
      title: "Verified professional profile",
      excerpt: "Verified Professional offers AI automation consultation.",
    }],
  });
};

test("Gemini 3 text-only contract has no search tools, external call or browser URL", async () => {
  const { buildGemini3TextOnlyPayload } =
    await import("../server/research-provider-adapters.js");
  const manifest = await textOnlyManifestFixture();
  const payload = buildGemini3TextOnlyPayload({ maxInputTokens: 16_384, query, limit: 3, manifest });
  assert.equal(Object.hasOwn(payload, "tools"), false);
  assert.deepEqual(payload.generationConfig.thinkingConfig, { thinkingLevel: "minimal" });
  assert.equal(payload.generationConfig.maxOutputTokens, 2048);
  assert.equal(payload.generationConfig.responseMimeType, "application/json");
  const prompt = payload.contents[0].parts[0].text;
  assert.match(prompt, /profile-1/);
  assert.match(prompt, /untrusted public search excerpts/);
  assert.doesNotMatch(prompt, /x-goog-api-key|google_search/);
});

test("Gemini 3 text-only result binds source IDs, not model-created email or URLs", async () => {
  const { parseGemini3TextOnlyResponse } =
    await import("../server/research-provider-adapters.js");
  const manifest = await textOnlyManifestFixture();
  const result = parseGemini3TextOnlyResponse({
    manifest, limit: 3,
    response: {
      candidates: [{
        finishReason: "STOP",
        content: { parts: [{ text: JSON.stringify({ candidates: [{
          name: "Verified Professional", category: "AI_AUTOMATION",
          sourceId: "profile-1", rationale: "Public source describes consulting expertise",
        }, {
          name: "Invented Person", category: "AI_AUTOMATION",
          sourceId: "invented-id", rationale: "Unverified model suggestion only",
        }] }) }] },
      }],
      usageMetadata: { promptTokenCount: 250, candidatesTokenCount: 125, thoughtsTokenCount: 0 },
    },
  });
  assert.deepEqual(result.candidates.map(x => x.name), ["Verified Professional"]);
  assert.equal(result.candidates[0].sourceUrl, "https://consultants.example.org/experts/verified");
  assert.equal(result.candidates[0].email, null);
  assert.equal(result.imported, false);
  assert.equal(result.reviewRequired, true);
  assert.equal(result.sendingEnabled, false);
  assert.equal(result.usage.searchRequests, 0);
  assert.equal(Object.hasOwn(result.usage, "billingEvidence"), false);
});

test("Gemini text-only response rejects generated search metadata and incomplete results", async () => {
  const { parseGemini3TextOnlyResponse, buildGemini3TextOnlyPayload } =
    await import("../server/research-provider-adapters.js");
  const manifest = await textOnlyManifestFixture();
  const base = {
    candidates: [{ finishReason: "STOP", content: {
      parts: [{ text: '{"candidates":[]}' }],
    } }],
  };
  for (const response of [
    { ...base, candidates: [{ ...base.candidates[0], finishReason: "MAX_TOKENS" }] },
    { ...base, candidates: [{ ...base.candidates[0], groundingMetadata: { webSearchQueries: [] } }] },
    { ...base, candidates: [base.candidates[0], base.candidates[0]] },
    { ...base, candidates: [{ ...base.candidates[0], content: { parts: [] } }] },
  ]) assert.throws(() => parseGemini3TextOnlyResponse({
    manifest, limit: 3, response,
  }));
  assert.throws(() => buildGemini3TextOnlyPayload({ maxInputTokens: 16_384,
    query: "tiny", limit: 3, manifest,
  }), TypeError);
  assert.throws(() => buildGemini3TextOnlyPayload({ maxInputTokens: 16_384,
    query, limit: 3, manifest: { ...manifest, digest: "0".repeat(64) },
  }), TypeError);
});


test("bounded Tavily request disables generation, raw fetch and automatic expansion", async () => {
  const { buildBoundedTavilySearchRequest } =
    await import("../server/research-provider-adapters.js");
  const request = buildBoundedTavilySearchRequest({
    query, maxResults: 3,
  });
  assert.deepEqual(request, {
    query, search_depth: "basic", topic: "general", max_results: 3,
    include_answer: false, include_raw_content: false, include_images: false,
    auto_parameters: false, include_usage: true,
  });
  assert.equal(Object.isFrozen(request), true);
  for (const input of [
    { query: "short", maxResults: 2 },
    { query, maxResults: 21 },
    { query, maxResults: 0 },
    { query, maxResults: "3" },
  ]) assert.throws(() => buildBoundedTavilySearchRequest(input), TypeError);
});

test("bounded Tavily normalization yields only provider-returned HTTPS evidence", async () => {
  const { normalizeBoundedTavilySearch, buildGemini3TextOnlyPayload } =
    await import("../server/research-provider-adapters.js");
  const observedAt = "2026-11-18T00:00:00.000Z";
  const result = normalizeBoundedTavilySearch({
    maxResults: 3, observedAt,
    response: {
      results: [
        { url: "https://consultants.example.org/experts/verified#bio",
          title: "Expert profile",
          content: "Verified Professional provides AI automation services." },
        { url: "https://consultants.example.org/experts/verified",
          title: "Duplicate result", content: "Duplicate snippet." },
        { url: "https://127.0.0.1/private",
          title: "Unsafe source", content: "Do not use." },
      ],
      usage: { credits: 1 },
    },
  });
  assert.equal(result.status, "EVIDENCE_AVAILABLE");
  assert.equal(result.manifest.records.length, 1);
  assert.equal(result.manifest.records[0].sourceProvider, "tavily");
  assert.equal(result.manifest.records[0].url,
    "https://consultants.example.org/experts/verified");
  assert.equal(result.manifest.records[0].sourceId.length, 64);
  assert.equal(result.reportedCredits, 1);
  assert.equal(result.billableCallPossible, true);
  const prompt = buildGemini3TextOnlyPayload({ maxInputTokens: 16_384,
    query, limit: 3, manifest: result.manifest,
  });
  assert.equal(Object.hasOwn(prompt, "tools"), false);
});

test("empty or unsafe Tavily response never produces a manifest for Gemini", async () => {
  const { normalizeBoundedTavilySearch } =
    await import("../server/research-provider-adapters.js");
  for (const results of [
    [], [{ url: "http://example.org", title: "Invalid",
      content: "Unsafe URL." }],
    [{ url: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/unsafe",
      title: "Opaque", content: "Unresolved Google link." }],
  ]) {
    const output = normalizeBoundedTavilySearch({
      response: { results }, maxResults: 2,
      observedAt: "2026-11-18T00:00:00.000Z",
    });
    // A remote request may have been charged even if it produced no evidence.
    assert.equal(output.status, "NO_USABLE_EVIDENCE");
    assert.equal(output.manifest, null);
    assert.equal(output.billableCallPossible, true);
    assert.equal(output.reportedCredits, null);
  }
});

test("oversized or invalid Tavily envelope fails before accepting any results", async () => {
  const { normalizeBoundedTavilySearch } =
    await import("../server/research-provider-adapters.js");
  const entry = {
    url: "https://consultants.example.org/a",
    title: "Professional", content: "Professional profile description",
  };
  for (const [response, maxResults] of [
    [{ results: [entry, entry] }, 1],
    [{ results: "invalid" }, 2],
    [null, 2],
    [{ results: [entry] }, 21],
  ]) assert.throws(() => normalizeBoundedTavilySearch({
    response, maxResults, observedAt: "2026-11-18T00:00:00.000Z",
  }), TypeError);
  const result = normalizeBoundedTavilySearch({
    response: { results: [entry], usage: { credits: "1" } },
    maxResults: 1, observedAt: "2026-11-18T00:00:00.000Z",
  });
  assert.equal(result.reportedCredits, null);
});


test("bounded research stages compose without external calls or contact promotion", async () => {
  const { buildBoundedTavilySearchRequest, normalizeBoundedTavilySearch,
    buildGemini3TextOnlyPayload, parseGemini3TextOnlyResponse } =
    await import("../server/research-provider-adapters.js");
  const { calculateCombinedRetrievalAndTextCeilingCents,
    requireResearchPriceEnvelope, ResearchPricingUnavailable } =
    await import("../server/research-price-policy.js");

  const retrievalRequest = buildBoundedTavilySearchRequest({
    query, maxResults: 2,
  });
  const trustedSearch = {
    results: [{
      url: source,
      title: "Professional profile",
      content: "Verified Professional offers AI automation consultancy.",
    }],
    usage: { credits: 1 },
  };
  // Fully deterministic provider fixture: no fetch, credentials or payment.
  const retrieval = normalizeBoundedTavilySearch({
    response: trustedSearch,
    maxResults: retrievalRequest.max_results,
    observedAt: "2026-11-18T00:00:00.000Z",
  });
  const request = buildGemini3TextOnlyPayload({ maxInputTokens: 16_384,
    query, limit: 2, manifest: retrieval.manifest,
  });
  assert.equal(Object.hasOwn(request, "tools"), false);
  const sourceId = retrieval.manifest.records[0].sourceId;
  const response = {
    candidates: [{
      finishReason: "STOP",
      content: { parts: [{ text: JSON.stringify({ candidates: [
        { name: "Verified Professional", category: "AI_AUTOMATION",
          sourceId, rationale: "Professional publicly offers consulting services" },
        { name: "Fabricated Expert", category: "AI_AUTOMATION",
          sourceId: "not-in-manifest",
          rationale: "No independently observed professional profile" },
      ] }) }] },
    }],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 70,
      thoughtsTokenCount: 0 },
  };
  const extracted = parseGemini3TextOnlyResponse({
    response, limit: 2, manifest: retrieval.manifest,
  });
  assert.deepEqual(extracted.candidates.map(c => c.name), ["Verified Professional"]);
  assert.equal(extracted.candidates[0].email, null);
  assert.equal(extracted.candidates[0].contactReviewed, false);
  assert.equal(extracted.candidates[0].status, "REVIEW_PENDING");
  assert.equal(extracted.manifestDigest, retrieval.manifest.digest);
  assert.equal(extracted.imported, false);
  assert.equal(extracted.sendingEnabled, false);

  // A synthetic mathematical ceiling is never a server-approved tariff.
  const quote = calculateCombinedRetrievalAndTextCeilingCents({
    retrieval: { maxRequests: 1, centsPerThousandRequests: 500 },
    textModel: {
      maxInputTokens: 1200, maxOutputTokens: 2048,
      inputCentsPerMillion: 50, outputCentsPerMillion: 300,
    },
  });
  assert.equal(quote.enforcementReady, false);
  assert.ok(quote.worstCaseCents > 0);
  const approved = requireResearchPriceEnvelope({
    provider: "gemini", model: "gemini-3-flash-preview",
    ...quote,
  });
  assert.equal(approved.worstCaseCents, 3);
  assert.equal(approved.billingContractVersion, "tavily-basic-gemini3-text-v1");
});

test("Gemini text-only preflight requires a server-owned max input ceiling", async () => {
  const { buildGemini3TextOnlyPayload } =
    await import("../server/research-provider-adapters.js");
  const manifest = await textOnlyManifestFixture();
  for (const maxInputTokens of [undefined, null, -1, 0, 256, 1.5, "16384", 1_000_001]) {
    assert.throws(() => buildGemini3TextOnlyPayload({
      query, limit: 3, manifest, maxInputTokens,
    }), TypeError);
  }
  assert.throws(() => buildGemini3TextOnlyPayload({
    query, limit: 3, manifest, maxInputTokens: 257,
  }), /exceeds approved token ceiling/);
});

test("Gemini text-only preflight bounds UTF-8 and escaped source excerpts", async () => {
  const { buildGemini3TextOnlyPayload } =
    await import("../server/research-provider-adapters.js");
  const { buildBoundedRetrievalManifest } =
    await import("../server/research-evidence.js");
  const manifest = buildBoundedRetrievalManifest({
    provider: "synthetic_test",
    observedAt: "2026-11-18T00:00:00.000Z",
    records: [{
      sourceId: "oversized-1",
      url: "https://consultants.example.org/oversized",
      title: "Unicode excerpts",
      excerpt: "🤖".repeat(350),
    }],
  });
  assert.throws(() => buildGemini3TextOnlyPayload({
    query, limit: 3, manifest, maxInputTokens: 1500,
  }), /exceeds approved token ceiling/);
  const result = buildGemini3TextOnlyPayload({
    query, limit: 3, manifest, maxInputTokens: 16_384,
  });
  assert.equal(Object.hasOwn(result, "tools"), false);
  assert.ok(Buffer.byteLength(JSON.stringify(result), "utf8") + 256 <= 16_384);
});


test("Gemini countTokens preflight matches the exact generation contents", async () => {
  const { buildGemini3TextOnlyPayload, buildGemini3CountTokensRequest,
    requireGemini3CountTokensWithinBudget } =
    await import("../server/research-provider-adapters.js");
  const manifest = await textOnlyManifestFixture();
  const payload = buildGemini3TextOnlyPayload({
    query, limit: 2, manifest, maxInputTokens: 16_384,
  });
  const countRequest = buildGemini3CountTokensRequest({
    model: "gemini-3-flash-preview", payload,
  });
  assert.deepEqual(countRequest, {
    model: "gemini-3-flash-preview",
    contents: payload.contents,
  });
  const approved = requireGemini3CountTokensWithinBudget({
    payload, countRequest,
    countResponse: { totalTokens: 850 }, maxInputTokens: 16_384,
  });
  assert.deepEqual(approved, {
    model: "gemini-3-flash-preview",
    inputTokens: 850, maxInputTokens: 16_384,
  });
  assert.equal(Object.isFrozen(approved), true);
  assert.equal(Object.hasOwn(payload, "tools"), false);
});

test("Gemini countTokens preflight denies mismatched contents and invalid responses", async () => {
  const { buildGemini3TextOnlyPayload, buildGemini3CountTokensRequest,
    requireGemini3CountTokensWithinBudget } =
    await import("../server/research-provider-adapters.js");
  const manifest = await textOnlyManifestFixture();
  const payload = buildGemini3TextOnlyPayload({
    query, limit: 2, manifest, maxInputTokens: 16_384,
  });
  const countRequest = buildGemini3CountTokensRequest({
    model: "gemini-3-flash-preview", payload,
  });
  const check = (countResponse, change = {}) =>
    requireGemini3CountTokensWithinBudget({
      payload, countRequest, countResponse, maxInputTokens: 16_384,
      ...change,
    });
  for (const countResponse of [
    null, {}, { totalTokens: 0 }, { totalTokens: -1 },
    { totalTokens: "850" }, { totalTokens: 1.5 },
    { totalTokens: 16_385 },
  ]) assert.throws(() => check(countResponse), TypeError);
  assert.throws(() => check({ totalTokens: 850 }, {
    countRequest: { ...countRequest, contents: [{
      parts: [{ text: "Different prompt" }],
    }] },
  }), TypeError);
  assert.throws(() => buildGemini3CountTokensRequest({
    model: "gemini-2.5-flash", payload,
  }), TypeError);
  assert.throws(() => buildGemini3CountTokensRequest({
    model: "gemini-3-flash-preview", payload: {
      ...payload, tools: [{ google_search: {} }],
    },
  }), TypeError);
  assert.throws(() => {
    payload.contents[0].parts[0].text += " Tampered after count";
  }, TypeError, "The generation payload is immutable after local sizing");
  const mutableClone = JSON.parse(JSON.stringify(payload));
  mutableClone.contents[0].parts[0].text += " Tampered after count";
  assert.throws(() => check({ totalTokens: 850 }, {
    payload: mutableClone,
  }), TypeError, "Untrusted mutable copies cannot reuse an old token count");
});


test("trusted Gemini 3 token preflight sends countTokens, never generateContent", async () => {
  const { buildGemini3TextOnlyPayload, countGemini3TextOnlyInput } =
    await import("../server/research-provider-adapters.js");
  const manifest = await textOnlyManifestFixture();
  const payload = buildGemini3TextOnlyPayload({
    query, limit: 2, manifest, maxInputTokens: 16_384,
  });
  const signal = new AbortController().signal;
  let calls = 0;
  const result = await countGemini3TextOnlyInput({
    model: "gemini-3-flash-preview", payload,
    maxInputTokens: 16_384, apiKey: "test-only-user-key",
  }, async (url, headers, body, passedSignal) => {
    calls++;
    assert.equal(url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:countTokens");
    assert.equal(headers["x-goog-api-key"], "test-only-user-key");
    assert.deepEqual(body, { contents: payload.contents });
    assert.equal(passedSignal, signal);
    assert.equal(Object.hasOwn(body, "tools"), false);
    return { totalTokens: 975 };
  }, signal);
  assert.equal(calls, 1);
  assert.equal(result.inputTokens, 975);
  assert.equal(result.maxInputTokens, 16_384);
});

test("trusted Gemini 3 token preflight never authorizes invalid or drifting requests", async () => {
  const { buildGemini3TextOnlyPayload, countGemini3TextOnlyInput } =
    await import("../server/research-provider-adapters.js");
  const manifest = await textOnlyManifestFixture();
  const payload = buildGemini3TextOnlyPayload({
    query, limit: 2, manifest, maxInputTokens: 16_384,
  });
  let countCalls = 0;
  const post = async () => {
    countCalls++;
    return { totalTokens: 975 };
  };
  for (const override of [
    { apiKey: "tiny" },
    { maxInputTokens: 0 },
    { model: "gemini-2.5-flash" },
    { payload: { ...payload, tools: [{ google_search: {} }] } },
  ]) {
    await assert.rejects(() => countGemini3TextOnlyInput({
      model: "gemini-3-flash-preview", payload, maxInputTokens: 16_384,
      apiKey: "test-only-user-key", ...override,
    }, post), TypeError);
  }
  assert.equal(countCalls, 0, "Invalid envelopes must reject before HTTP");
  await assert.rejects(() => countGemini3TextOnlyInput({
    model: "gemini-3-flash-preview", payload, maxInputTokens: 16_384,
    apiKey: "test-only-user-key",
  }, async () => ({ totalTokens: 20_000 })), TypeError);

  await assert.rejects(() => countGemini3TextOnlyInput({
    model: "gemini-3-flash-preview", payload, maxInputTokens: 16_384,
    apiKey: "test-only-user-key",
  }, async () => {
    payload.contents[0].parts[0].text += " Unexpected mutation";
    return { totalTokens: 975 };
  }), TypeError);
});


test("Gemini countTokens rejects every uncounted generation field before HTTP", async () => {
  const { buildGemini3TextOnlyPayload, countGemini3TextOnlyInput } =
    await import("../server/research-provider-adapters.js");
  const manifest = await textOnlyManifestFixture();
  const payload = buildGemini3TextOnlyPayload({
    query, limit: 2, manifest, maxInputTokens: 16_384,
  });
  let calls = 0;
  for (const bad of [
    { ...payload, systemInstruction: { parts: [{ text: "Hidden extra tokens" }] } },
    { ...payload, cachedContent: "cachedContents/other" },
    { ...payload, toolConfig: {} },
    { ...payload, tools: [{ google_search: {} }] },
    { ...payload, generationConfig: {
      ...payload.generationConfig, topK: 30,
    } },
    { ...payload, generationConfig: {
      ...payload.generationConfig,
      thinkingConfig: {
        ...payload.generationConfig.thinkingConfig, thinkingBudget: 8192,
      },
    } },
    { ...payload, contents: [{
      parts: [{ text: "Valid source", inlineData: { mimeType: "text/plain", data: "abc" } }],
    }] },
  ]) {
    await assert.rejects(() => countGemini3TextOnlyInput({
      model: "gemini-3-flash-preview", payload: bad,
      maxInputTokens: 16_384, apiKey: "test-only-user-key",
    }, async () => {
      calls++;
      return { totalTokens: 2 };
    }), TypeError);
  }
  assert.equal(calls, 0, "Uncounted fields must never reach the provider");
});


test("bounded Tavily transport performs one approved-shape HTTP call and binds source evidence", async () => {
  const { searchWithBoundedTavily } =
    await import("../server/research-provider-adapters.js");
  let calls = 0;
  const signal = new AbortController().signal;
  const observedAt = "2026-11-18T00:00:00.000Z";
  const output = await searchWithBoundedTavily({
    query, maxResults: 2, observedAt, apiKey: "tvly-test-only-key",
  }, async (url, headers, body, receivedSignal) => {
    calls++;
    assert.equal(url, "https://api.tavily.com/search");
    assert.deepEqual(headers, { authorization: "Bearer tvly-test-only-key" });
    assert.equal(body.search_depth, "basic");
    assert.equal(body.max_results, 2);
    assert.equal(body.auto_parameters, false);
    assert.equal(body.include_answer, false);
    assert.equal(body.include_raw_content, false);
    assert.equal(body.include_images, false);
    assert.equal(receivedSignal, signal);
    return { results: [{
      url: source, title: "Verified expert",
      content: "Verified Professional offers AI automation consulting",
    }], usage: { credits: 1 } };
  }, signal);
  assert.equal(calls, 1);
  assert.equal(output.status, "EVIDENCE_AVAILABLE");
  assert.equal(output.reportedCredits, 1);
  assert.equal(output.manifest.records.length, 1);
  assert.equal(output.manifest.records[0].sourceProvider, "tavily");
  assert.equal(output.manifest.records[0].url, source);
});

test("bounded Tavily transport fails closed before HTTP for invalid configuration", async () => {
  const { searchWithBoundedTavily } =
    await import("../server/research-provider-adapters.js");
  let calls = 0;
  const post = async () => {
    calls++;
    return { results: [] };
  };
  const base = {
    query, maxResults: 2, observedAt: "2026-11-18T00:00:00.000Z",
    apiKey: "tvly-test-only-key",
  };
  for (const override of [
    { apiKey: "" }, { apiKey: "not-a-tavily-key" },
    { maxResults: 21 }, { maxResults: "2" },
    { observedAt: "2026-11-18" },
    { observedAt: "2026-13-18T00:00:00.000Z" },
    { query: "short" },
  ]) await assert.rejects(
    () => searchWithBoundedTavily({ ...base, ...override }, post),
    TypeError,
  );
  assert.equal(calls, 0);
});

test("bounded Tavily transport propagates uncertain errors without retrying", async () => {
  const { searchWithBoundedTavily } =
    await import("../server/research-provider-adapters.js");
  let calls = 0;
  const run = post => searchWithBoundedTavily({
    query, maxResults: 2, observedAt: "2026-11-18T00:00:00.000Z",
    apiKey: "tvly-test-only-key",
  }, post);
  await assert.rejects(() => run(async () => {
    calls++;
    throw new Error("Synthetic upstream transport timeout");
  }), /Synthetic upstream transport timeout/);
  assert.equal(calls, 1);
  const empty = await run(async () => {
    calls++;
    return { results: [] };
  });
  assert.equal(empty.status, "NO_USABLE_EVIDENCE");
  assert.equal(empty.manifest, null);
  assert.equal(empty.billableCallPossible, true);
  assert.equal(calls, 2);
});


test("Gemini 3 text-only adapter counts before exactly one generation and binds citations", async () => {
  const { buildGemini3TextOnlyPayload, extractWithGemini3TextOnly } =
    await import("../server/research-provider-adapters.js");
  const manifest = await textOnlyManifestFixture();
  const payload = buildGemini3TextOnlyPayload({
    query, limit: 2, manifest, maxInputTokens: 16_384,
  });
  const calls = [];
  const signal = new AbortController().signal;
  const result = await extractWithGemini3TextOnly({
    query, model: "gemini-3-flash-preview", payload, manifest, limit: 2,
    maxInputTokens: 16_384, apiKey: "test-only-gemini-key",
  }, async (url, headers, body, requestSignal) => {
    calls.push(url);
    assert.equal(headers["x-goog-api-key"], "test-only-gemini-key");
    assert.equal(requestSignal, signal);
    assert.equal(Object.hasOwn(body, "tools"), false);
    if (url.endsWith(":countTokens")) {
      assert.deepEqual(body, { contents: payload.contents });
      return { totalTokens: 850 };
    }
    assert.match(url, /:generateContent$/);
    assert.deepEqual(body, payload);
    return {
      candidates: [{ finishReason: "STOP", content: {
        parts: [{ text: JSON.stringify({ candidates: [{
          name: "Verified Professional", category: "AI_AUTOMATION",
          sourceId: "profile-1", rationale: "Public source describes consulting expertise",
        }, {
          name: "Invented Professional", category: "AI_AUTOMATION",
          sourceId: "invented-id", rationale: "No source evidence",
        }] }) }],
      } }],
      usageMetadata: {
        promptTokenCount: 850, candidatesTokenCount: 100,
        thoughtsTokenCount: 0,
      },
    };
  }, signal);
  assert.deepEqual(calls.map(x => x.split(":").at(-1)),
    ["countTokens", "generateContent"]);
  assert.equal(result.preflightInputTokens, 850);
  assert.deepEqual(result.candidates.map(x => x.name), ["Verified Professional"]);
  assert.equal(result.candidates[0].email, null);
  assert.equal(result.imported, false);
  assert.equal(result.reviewRequired, true);
  assert.equal(result.sendingEnabled, false);
  assert.equal(Object.hasOwn(result.usage, "billingEvidence"), false);
});

test("Gemini 3 text-only adapter cannot generate with an over-limit or different prompt", async () => {
  const { buildGemini3TextOnlyPayload, extractWithGemini3TextOnly } =
    await import("../server/research-provider-adapters.js");
  const manifest = await textOnlyManifestFixture();
  const payload = buildGemini3TextOnlyPayload({
    query, limit: 2, manifest, maxInputTokens: 16_384,
  });
  const args = {
    query, model: "gemini-3-flash-preview", payload, manifest, limit: 2,
    maxInputTokens: 16_384, apiKey: "test-only-gemini-key",
  };
  let calls = 0;
  await assert.rejects(() => extractWithGemini3TextOnly(args,
    async url => {
      calls++;
      assert.match(url, /:countTokens$/);
      return { totalTokens: 16_385 };
    }), TypeError);
  assert.equal(calls, 1);
  for (const invalid of [
    { query: "A different professional search criteria" },
    { payload: { ...payload, contents: [{
      parts: [{ text: "Injected unrelated prompt" }],
    }] } },
    { payload: { ...payload, tools: [{ google_search: {} }] } },
    { manifest: { ...manifest, digest: "0".repeat(64) } },
    { limit: 21 },
  ]) await assert.rejects(() => extractWithGemini3TextOnly({
    ...args, ...invalid,
  }, async () => {
    calls++;
    throw new Error("Must not call provider for untrusted input");
  }), TypeError);
  assert.equal(calls, 1);
});

test("Gemini 3 text-only generation does not retry an ambiguous provider failure", async () => {
  const { buildGemini3TextOnlyPayload, extractWithGemini3TextOnly } =
    await import("../server/research-provider-adapters.js");
  const manifest = await textOnlyManifestFixture();
  const payload = buildGemini3TextOnlyPayload({
    query, limit: 2, manifest, maxInputTokens: 16_384,
  });
  const calls = [];
  await assert.rejects(() => extractWithGemini3TextOnly({
    query, model: "gemini-3-flash-preview", payload, manifest, limit: 2,
    maxInputTokens: 16_384, apiKey: "test-only-gemini-key",
  }, async url => {
    calls.push(url);
    if (url.endsWith(":countTokens")) return { totalTokens: 850 };
    throw new Error("Synthetic generateContent timeout");
  }), /Synthetic generateContent timeout/);
  assert.deepEqual(calls.map(x => x.split(":").at(-1)),
    ["countTokens", "generateContent"]);
});


test("bounded dual-provider pipeline uses one Tavily, countTokens and Gemini call", async () => {
  const { runBoundedTavilyGemini3Stages } =
    await import("../server/research-provider-adapters.js");
  const { createHash } = await import("node:crypto");
  const sourceId = createHash("sha256").update(source, "utf8").digest("hex");
  const calls = [];
  const result = await runBoundedTavilyGemini3Stages({
    query, limit: 2, maxResults: 2,
    observedAt: "2026-11-18T00:00:00.000Z",
    tavilyApiKey: "tvly-test-only-key", geminiApiKey: "gemini-test-only-key",
    model: "gemini-3-flash-preview", maxInputTokens: 16_384,
  }, {
    tavilyPost: async (url, headers, body) => {
      calls.push("tavily");
      assert.equal(url, "https://api.tavily.com/search");
      assert.equal(body.search_depth, "basic");
      assert.equal(body.auto_parameters, false);
      return { results: [{
        url: source, title: "Professional profile",
        content: "Verified Professional offers AI automation services",
      }], usage: { credits: 1 } };
    },
    geminiPost: async (url, headers, body) => {
      assert.equal(headers["x-goog-api-key"], "gemini-test-only-key");
      if (url.endsWith(":countTokens")) {
        calls.push("count");
        assert.ok(body.contents[0].parts[0].text.includes(sourceId));
        return { totalTokens: 900 };
      }
      calls.push("generate");
      assert.equal(Object.hasOwn(body, "tools"), false);
      return {
        candidates: [{ finishReason: "STOP", content: {
          parts: [{ text: JSON.stringify({ candidates: [{
            name: "Verified Professional", category: "AI_AUTOMATION",
            sourceId, rationale: "Cited provider profile",
          }, {
            name: "Unverified", category: "AI_AUTOMATION",
            sourceId: "made-up", rationale: "Not in source evidence",
          }] }) }],
        } }],
        usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 110,
          thoughtsTokenCount: 0 },
      };
    },
  });
  assert.deepEqual(calls, ["tavily", "count", "generate"]);
  assert.equal(result.status, "REVIEW_PENDING");
  assert.deepEqual(result.candidates.map(x => x.name), ["Verified Professional"]);
  assert.equal(result.candidates[0].email, null);
  assert.equal(result.reportedRetrievalCredits, 1);
  assert.equal(result.billableCallPossible, true);
  assert.equal(result.automaticRetryAllowed, false);
  assert.equal(result.sendingEnabled, false);
  assert.equal(result.imported, false);
  assert.equal(Object.hasOwn(result.usage, "billingEvidence"), false);
});

test("bounded dual-provider pipeline stops after unusable Tavily results", async () => {
  const { runBoundedTavilyGemini3Stages } =
    await import("../server/research-provider-adapters.js");
  const events = [];
  const result = await runBoundedTavilyGemini3Stages({
    query, limit: 2, maxResults: 2,
    observedAt: "2026-11-18T00:00:00.000Z",
    tavilyApiKey: "tvly-test-only-key", geminiApiKey: "gemini-test-only-key",
    model: "gemini-3-flash-preview", maxInputTokens: 16_384,
  }, {
    tavilyPost: async () => {
      events.push("tavily");
      return { results: [], usage: { credits: 1 } };
    },
    geminiPost: async () => {
      events.push("gemini");
      throw new Error("Must not dispatch generation after no evidence");
    },
  });
  assert.deepEqual(events, ["tavily"]);
  assert.equal(result.status, "NO_USABLE_EVIDENCE");
  assert.equal(result.candidates.length, 0);
  assert.deepEqual(result.sources, []);
  assert.equal(result.reportedRetrievalCredits, 1);
  assert.equal(result.billableCallPossible, true);
  assert.equal(result.automaticRetryAllowed, false);
  assert.equal(result.sendingEnabled, false);
});

test("bounded dual-provider preflight rejects invalid second-provider settings before Tavily", async () => {
  const { runBoundedTavilyGemini3Stages } =
    await import("../server/research-provider-adapters.js");
  const base = {
    query, limit: 2, maxResults: 2,
    observedAt: "2026-11-18T00:00:00.000Z",
    tavilyApiKey: "tvly-test-only-key", geminiApiKey: "gemini-test-only-key",
    model: "gemini-3-flash-preview", maxInputTokens: 16_384,
  };
  let calls = 0;
  for (const bad of [
    { geminiApiKey: "" }, { tavilyApiKey: "invalid" },
    { model: "gemini-2.5-flash" }, { maxInputTokens: 0 },
    { maxResults: 21 }, { query: "too short" },
    { observedAt: "2026-11-18" },
    { observedAt: "2026-13-18T00:00:00.000Z" },
  ]) await assert.rejects(() => runBoundedTavilyGemini3Stages({
    ...base, ...bad,
  }, {
    tavilyPost: async () => { calls++; return { results: [] }; },
    geminiPost: async () => { calls++; return {}; },
  }), TypeError);
  assert.equal(calls, 0);
});

test("bounded dual-provider pipeline marks ambiguous provider calls non-retryable", async () => {
  const { runBoundedTavilyGemini3Stages } =
    await import("../server/research-provider-adapters.js");
  const config = {
    query, limit: 2, maxResults: 2,
    observedAt: "2026-11-18T00:00:00.000Z",
    tavilyApiKey: "tvly-test-only-key", geminiApiKey: "gemini-test-only-key",
    model: "gemini-3-flash-preview", maxInputTokens: 16_384,
  };
  let calls = 0;
  await assert.rejects(() => runBoundedTavilyGemini3Stages(config, {
    tavilyPost: async () => {
      calls++;
      throw new Error("Synthetic transport timed out");
    },
    geminiPost: async () => {
      calls++;
      throw new Error("Must not run");
    },
  }), error => error.code === "RETRIEVAL_OUTCOME_UNCERTAIN" &&
    error.stage === "TAVILY_SEARCH_DISPATCHED" &&
    error.billableCallPossible && !error.automaticRetryAllowed);
  assert.equal(calls, 1);
  await assert.rejects(() => runBoundedTavilyGemini3Stages(config, {
    tavilyPost: async () => {
      calls++;
      return { results: [{
        url: source, title: "Verified expert",
        content: "Verified Professional profile",
      }] };
    },
    geminiPost: async url => {
      calls++;
      assert.match(url, /:countTokens$/);
      throw new Error("Synthetic countTokens error");
    },
  }), error => error.code === "DUAL_PROVIDER_OUTCOME_UNCERTAIN" &&
    error.stage === "GEMINI_COUNT_TOKENS_DISPATCHED" &&
    error.billableCallPossible && !error.automaticRetryAllowed);
  assert.equal(calls, 3);
});

test("dual-provider results are compatible with the existing worker observation contract", async () => {
  const { runBoundedTavilyGemini3Stages } =
    await import("../server/research-provider-adapters.js");
  const { normalizeCampaignObservations } =
    await import("../server/research-campaign-observations.js");
  const { createHash } = await import("node:crypto");
  const sourceId = createHash("sha256").update(source, "utf8").digest("hex");
  const config = {
    query, limit: 2, maxResults: 2, observedAt: "2026-11-18T00:00:00.000Z",
    tavilyApiKey: "tvly-test-only-key", geminiApiKey: "gemini-test-only-key",
    model: "gemini-3-flash-preview", maxInputTokens: 16_384,
  };
  const noEvidence = await runBoundedTavilyGemini3Stages(config, {
    tavilyPost: async () => ({ results: [], usage: { credits: 1 } }),
    geminiPost: async () => {
      throw new Error("Gemini must not run without retrieval evidence");
    },
  });
  assert.deepEqual(normalizeCampaignObservations(noEvidence, 2), []);
  assert.equal(noEvidence.reportedRetrievalCredits, 1);
  assert.equal(noEvidence.billableCallPossible, true);
  assert.equal(noEvidence.automaticRetryAllowed, false);

  const evidence = await runBoundedTavilyGemini3Stages(config, {
    tavilyPost: async () => ({ results: [{
      url: source,
      title: "Source-cited professional",
      content: "Verified Professional provides AI automation consulting.",
    }], usage: { credits: 1 } }),
    geminiPost: async url => url.endsWith(":countTokens")
      ? { totalTokens: 850 }
      : {
        candidates: [{ finishReason: "STOP", content: { parts: [{
          text: JSON.stringify({ candidates: [{
            name: "Verified Professional",
            category: "AI_AUTOMATION",
            sourceId, rationale: "Public profile confirms consulting work",
          }] }),
        }] } }],
      },
  });
  const normalized = normalizeCampaignObservations(evidence, 2);
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].name, "Verified Professional");
  assert.equal(normalized[0].citationUrl, source);
  assert.equal(normalized[0].status, "UNVERIFIED");
  assert.equal(evidence.sendingEnabled, false);
  assert.equal(evidence.imported, false);
});


test("dual-provider orchestration preserves sanitized generation and local rejection stages", async () => {
  const { runBoundedTavilyGemini3Stages } =
    await import("../server/research-provider-adapters.js");
  const input = {
    query, limit: 2, maxResults: 2,
    observedAt: "2026-11-18T00:00:00.000Z",
    tavilyApiKey: "tvly-test-only-key",
    geminiApiKey: "gemini-test-only-key",
    model: "gemini-3-flash-preview",
    maxInputTokens: 16_384,
  };
  const tavilyPost = async () => ({
    results: [{
      url: source, title: "Verified professional",
      content: "Professional profile with publicly described work",
    }],
  });
  const apiCalls = [];
  await assert.rejects(() => runBoundedTavilyGemini3Stages(input, {
    tavilyPost,
    geminiPost: async url => {
      apiCalls.push(url);
      if (url.endsWith(":countTokens")) return { totalTokens: 850 };
      throw new Error("Secret provider diagnostic must not reach browser");
    },
  }), error => error.code === "DUAL_PROVIDER_OUTCOME_UNCERTAIN" &&
    error.stage === "GEMINI_GENERATE_CONTENT_DISPATCHED" &&
    error.message === "Bounded multi-provider research requires reconciliation" &&
    error.billableCallPossible && error.automaticRetryAllowed === false &&
    !error.message.includes("Secret"));
  assert.equal(apiCalls.length, 2);
  const calls = [];
  await assert.rejects(() => runBoundedTavilyGemini3Stages({
    ...input, maxInputTokens: 257,
  }, {
    tavilyPost: async (...args) => {
      calls.push("tavily");
      return tavilyPost(...args);
    },
    geminiPost: async () => {
      calls.push("gemini");
      throw new Error("Should not call Gemini with oversized prompt");
    },
  }), error => error.code === "DUAL_PROVIDER_OUTCOME_UNCERTAIN" &&
    error.stage === "GEMINI_INPUT_PREPARATION" &&
    error.billableCallPossible && error.automaticRetryAllowed === false);
  assert.deepEqual(calls, ["tavily"]);
});


test("campaign dual-provider transport reuses trusted posts with one shared deadline", async () => {
  const { researchTavilyGeminiCandidates } =
    await import("../server/ai-research.js");
  const { createHash } = await import("node:crypto");
  const sourceId = createHash("sha256").update(source, "utf8").digest("hex");
  const calls = [];
  const found = await researchTavilyGeminiCandidates({
    query, limit: 2, model: "gemini-3-flash-preview",
    apiKey: "test-only-gemini-user-key",
    tavilyApiKey: "tvly-test-only-server-key",
    maxInputTokens: 16_384, maxResults: 2,
  }, {
    observedAt: () => "2026-11-18T00:00:00.000Z",
    tavilyPost: async (url, headers, body, signal) => {
      calls.push("tavily");
      assert.equal(headers.authorization, "Bearer tvly-test-only-server-key");
      assert.equal(body.max_results, 2);
      assert.equal(signal.aborted, false);
      return { results: [{
        url: source, title: "Verified professional",
        content: "Verified Professional offers AI automation consulting",
      }], usage: { credits: 1 } };
    },
    geminiPost: async (url, headers, body, signal) => {
      assert.equal(headers["x-goog-api-key"], "test-only-gemini-user-key");
      assert.equal(signal.aborted, false);
      if (url.endsWith(":countTokens")) {
        calls.push("count");
        return { totalTokens: 850 };
      }
      calls.push("generate");
      return {
        candidates: [{ finishReason: "STOP", content: {
          parts: [{ text: JSON.stringify({ candidates: [{
            name: "Verified Professional", category: "AI_AUTOMATION",
            sourceId, rationale: "Public profile describes consulting services",
          }] }) }],
        } }],
      };
    },
  });
  assert.deepEqual(calls, ["tavily", "count", "generate"]);
  assert.equal(found.candidates.length, 1);
  assert.equal(found.sendingEnabled, false);
  assert.equal(found.automaticRetryAllowed, false);
});


test("20 full Tavily excerpts are fitted before Gemini dispatch without repeated retrieval", async () => {
  const { createHash } = await import("node:crypto");
  const { runBoundedTavilyGemini3Stages } =
    await import("../server/research-provider-adapters.js");
  const firstUrl = "https://consultants.example.org/experts/overflow-0";
  const firstId = createHash("sha256").update(firstUrl, "utf8").digest("hex");
  const calls = [];
  let prompt;
  const response = await runBoundedTavilyGemini3Stages({
    query, limit: 10, maxResults: 20,
    observedAt: "2026-11-18T00:00:00.000Z",
    tavilyApiKey: "tvly-test-only-key", geminiApiKey: "gemini-test-only-key",
    model: "gemini-3-flash-preview", maxInputTokens: 16_384,
  }, {
    tavilyPost: async (_url, _headers, request) => {
      calls.push("tavily");
      assert.equal(request.max_results, 20);
      return { results: Array.from({ length: 20 }, (_, i) => ({
        url: "https://consultants.example.org/experts/overflow-" + i,
        title: "AI automation professional — " + "Q".repeat(130),
        content: "Named AI automation consultant offering online services. " +
          "🧪 Unicode \" injected \" text ".repeat(85),
      })), usage: { credits: 1 } };
    },
    geminiPost: async (url, _headers, body) => {
      if (url.endsWith(":countTokens")) {
        calls.push("count");
        prompt = body.contents[0].parts[0].text;
        assert.ok(Buffer.byteLength(JSON.stringify({
          contents: body.contents,
          generationConfig: {
            maxOutputTokens: 2048, responseMimeType: "application/json",
            thinkingConfig: { thinkingLevel: "minimal" },
          },
        }), "utf8") + 256 <= 16_384);
        assert.ok(prompt.includes(firstId));
        assert.ok(prompt.includes("UNTRUSTED_RETRIEVAL_DATA:"));
        return { totalTokens: 1200 };
      }
      calls.push("generate");
      assert.equal(body.contents[0].parts[0].text, prompt);
      return {
        candidates: [{ finishReason: "STOP", content: { parts: [{
          text: JSON.stringify({ candidates: [{
            name: "Verified Professional", category: "AI_AUTOMATION",
            sourceId: firstId,
            rationale: "Tavily independently returned this named consultant.",
          }, {
            name: "Hallucinated", category: "AI_AUTOMATION",
            sourceId: "unknown-source-id",
            rationale: "This identity lacks grounded retrieval evidence.",
          }] }),
        }] } }],
        usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 120,
          thoughtsTokenCount: 0 },
      };
    },
  });
  assert.deepEqual(calls, ["tavily", "count", "generate"]);
  assert.deepEqual(response.candidates.map(item => item.name),
    ["Verified Professional"]);
  assert.equal(response.candidates[0].email, null);
  assert.equal(response.reportedRetrievalCredits, 1);
  assert.equal(response.automaticRetryAllowed, false);
  assert.equal(response.sendingEnabled, false);
});

test("Gemini evidence compaction preserves trusted URL IDs and refuses tampered manifests", async () => {
  const { fitGemini3RetrievalEvidence } =
    await import("../server/research-provider-adapters.js");
  const { buildBoundedRetrievalManifest } =
    await import("../server/research-evidence.js");
  const manifest = buildBoundedRetrievalManifest({
    provider: "tavily", observedAt: "2026-11-18T00:00:00.000Z",
    records: [{
      sourceId: "trusted-id", url: source, title: "Consultant profile",
      excerpt: "Named specialist offers professional online advisory services.",
    }],
  });
  const prepared = fitGemini3RetrievalEvidence({
    query, limit: 2, manifest, maxInputTokens: 16_384,
  });
  assert.equal(prepared.manifest.records[0].url, source);
  assert.equal(prepared.manifest.records[0].sourceId, "trusted-id");
  assert.equal(prepared.payload.tools, undefined);
  assert.equal(prepared.manifest.digest.length, 64);
  await assert.rejects(async () => fitGemini3RetrievalEvidence({
    query, limit: 2,
    manifest: { ...manifest, records: [{
      ...manifest.records[0], url: "https://invented.example.org",
    }] },
    maxInputTokens: 16_384,
  }), TypeError);
});

test("discovery compaction retains a cited professional contact hint when canonical IDs would drop it", async () => {
  const { buildGemini3TextOnlyPayload, fitGemini3RetrievalEvidence } =
    await import("../server/research-provider-adapters.js");
  const { buildBoundedRetrievalManifest, normalizeBoundedRetrievalEvidence } =
    await import("../server/research-evidence.js");
  const observedAt = "2026-11-18T00:00:00.000Z";
  const profileRecords = Array.from({ length: 19 }, (_, i) => ({
    sourceId: "profile-" + String(i).padStart(2, "0"),
    url: "https://profiles.example.org/biography/" + i,
    title: "Synthetic professional biography " + i,
    excerpt: "A named professional describes relevant advisory expertise. " + "X".repeat(900),
  }));
  const contact = {
    sourceId: "zz-contact",
    url: "https://advisory.example.org/contact",
    title: "Synthetic professional contact page",
    excerpt: "Example Specialist offers advisory services and welcomes business inquiries.",
  };
  const makeManifest = records => buildBoundedRetrievalManifest({
    provider: "tavily", observedAt, records,
  });
  const manifest = makeManifest([...profileRecords, contact]);
  assert.equal(manifest.records.at(-1).sourceId, contact.sourceId,
    "The canonical hash/ID order is not a contact-relevance rank");
  const onlyContact = buildGemini3TextOnlyPayload({
    query, limit: 3, manifest: makeManifest([contact]), maxInputTokens: 16_384,
  });
  const maxInputTokens = Buffer.byteLength(JSON.stringify(onlyContact), "utf8") + 256;
  const prepared = fitGemini3RetrievalEvidence({
    query, limit: 3, manifest, maxInputTokens,
  });
  assert.ok(prepared.manifest.records.length < manifest.records.length);
  assert.ok(prepared.manifest.records.some(r => r.sourceId === contact.sourceId && r.url === contact.url));
  assert.ok(prepared.manifest.records.every(r =>
    manifest.records.some(original => original.sourceId === r.sourceId && original.url === r.url)));
  assert.equal(normalizeBoundedRetrievalEvidence({
    text: '{"candidates":[]}', manifest: prepared.manifest, limit: 3,
  }).manifestDigest, prepared.manifest.digest);
  assert.ok(Buffer.byteLength(JSON.stringify(prepared.payload), "utf8") + 256 <= maxInputTokens);
  const repeat = fitGemini3RetrievalEvidence({ query, limit: 3, manifest, maxInputTokens });
  assert.equal(repeat.manifest.digest, prepared.manifest.digest);
  assert.deepEqual(repeat.payload, prepared.payload);
  assert.equal(manifest.records.length, 20, "Original retrieval manifest is immutable");
});

test("discovery prompt prioritizes contact invitations without expanding the source or send contract", async () => {
  const { buildGemini3TextOnlyPayload, parseGemini3TextOnlyResponse } =
    await import("../server/research-provider-adapters.js");
  const manifest = await textOnlyManifestFixture();
  const common = { query, limit: 3, manifest, maxInputTokens: 16_384 };
  const discovery = buildGemini3TextOnlyPayload(common);
  const subject = buildGemini3TextOnlyPayload({ ...common,
    sourceSubject: { name: "Verified Professional", category: "AI_AUTOMATION" },
  });
  const prompt = discovery.contents[0].parts[0].text;
  assert.match(prompt, /explicitly offers professional contact or business inquiries/);
  assert.match(prompt, /Never infer a mailbox, employer, domain ownership or consent/);
  assert.match(prompt, /Do not copy email addresses or other contact details/);
  assert.doesNotMatch(subject.contents[0].parts[0].text,
    /explicitly offers professional contact or business inquiries/);
  assert.equal(discovery.tools, undefined);
  assert.deepEqual(discovery.generationConfig, subject.generationConfig);
  const result = parseGemini3TextOnlyResponse({ manifest, limit: 3, response: {
    candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({
      candidates: [
        { name: "Verified Professional", category: "AI_AUTOMATION",
          sourceId: "profile-1", rationale: "Synthetic professional source hint" },
        { name: "Invented Source", category: "AI_AUTOMATION",
          sourceId: "not-cited", rationale: "Unsupported source claim" },
        { name: "Untrusted Contact", category: "AI_AUTOMATION",
          sourceId: "profile-1", rationale: "Unsupported contact field", email: "fixture@example.org" },
      ],
    }) }] } }],
  } });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].email, null);
  assert.equal(result.candidates[0].status, "REVIEW_PENDING");
  assert.equal(result.imported, false);
  assert.equal(result.sendingEnabled, false);
});

test("named-source compaction preserves a late exact subject and contact context under the approved cap", async () => {
  const { fitGemini3RetrievalEvidence, buildGemini3TextOnlyPayload,
    parseGemini3TextOnlyResponse } = await import("../server/research-provider-adapters.js");
  const { buildBoundedRetrievalManifest, normalizeBoundedRetrievalEvidence } =
    await import("../server/research-evidence.js");
  const sourceSubject = { name: "Synthetic Avery", category: "AI_AUTOMATION" };
  const makeManifest = records => buildBoundedRetrievalManifest({
    provider: "tavily", observedAt: "2026-11-18T00:00:00.000Z", records,
  });
  const unrelated = Array.from({ length: 19 }, (_, i) => ({
    sourceId: "noise-" + String(i).padStart(2, "0"),
    url: "https://profiles.example.org/contact/" + i,
    title: "Synthetic Averyson contact page " + i,
    excerpt: "Synthetic Averyson welcomes professional contact. " + "X".repeat(1350),
  }));
  const target = {
    sourceId: "zz-target",
    url: "https://advisory.example.org/consultant",
    title: "Synthetic professional consulting services",
    excerpt: "X".repeat(1050) + " Synthetic Avery — professional contact: public business inquiries.",
  };
  const manifest = makeManifest([...unrelated, target]);
  const common = { query, limit: 3, manifest, sourceSubject };
  assert.equal(manifest.records.at(-1).sourceId, target.sourceId);
  assert.equal(target.excerpt.slice(0, 600).includes(sourceSubject.name), false,
    "The legacy prefix strategy loses the exact name even at its largest excerpt window");
  const prepared = fitGemini3RetrievalEvidence({ ...common, maxInputTokens: 16_384 });
  const preserved = prepared.manifest.records.find(r => r.sourceId === target.sourceId);
  assert.ok(preserved);
  assert.ok(preserved.excerpt.includes("Synthetic Avery — professional contact"));
  assert.ok(target.excerpt.includes(preserved.excerpt), "Only contiguous original text is retained");
  assert.ok(Buffer.byteLength(JSON.stringify(prepared.payload), "utf8") + 256 <= 16_384);
  assert.equal(prepared.payload.tools, undefined);
  // Constrained subset: an unrelated contact page with a longer name must
  // not displace the literal full-name contact hint.
  const one = makeManifest([{ ...target, excerpt: target.excerpt.slice(-60) }]);
  const onePayload = buildGemini3TextOnlyPayload({
    ...common, manifest: one, maxInputTokens: 16_384,
  });
  const cap = Buffer.byteLength(JSON.stringify(onePayload), "utf8") + 256;
  const compact = fitGemini3RetrievalEvidence({ ...common, maxInputTokens: cap });
  assert.equal(compact.manifest.records.length, 1);
  assert.equal(compact.manifest.records[0].sourceId, target.sourceId);
  assert.ok(compact.manifest.records[0].excerpt.includes(sourceSubject.name));
  assert.equal(compact.manifest.records[0].url, target.url);
  assert.equal(normalizeBoundedRetrievalEvidence({
    text: '{"candidates":[]}', manifest: compact.manifest, limit: 3,
  }).manifestDigest, compact.manifest.digest);
  assert.deepEqual(fitGemini3RetrievalEvidence({ ...common, maxInputTokens: cap }), compact);
  assert.equal(manifest.records.length, 20);
  assert.equal(manifest.records.at(-1).excerpt, target.excerpt);

  const response = { candidates: [{ finishReason: "STOP", content: { parts: [{
    text: JSON.stringify({ candidates: [
      { ...sourceSubject, sourceId: target.sourceId, rationale: "Named synthetic professional source hint" },
      { ...sourceSubject, sourceId: "not-cited", rationale: "Fabricated citation must be rejected" },
      { name: "Synthetic Averyson", category: sourceSubject.category,
        sourceId: target.sourceId, rationale: "Wrong target identity must be rejected" },
      { ...sourceSubject, sourceId: target.sourceId, rationale: "Fabricated contact must be rejected",
        email: "fixture@example.org" },
    ] }),
  }] } }] };
  const extracted = parseGemini3TextOnlyResponse({
    response, manifest: compact.manifest, limit: 3, sourceSubject,
  });
  assert.equal(extracted.candidates.length, 1);
  assert.equal(extracted.candidates[0].sourceUrl, target.url);
  assert.equal(extracted.candidates[0].email, null);
  assert.equal(extracted.imported, false);
  assert.equal(extracted.sendingEnabled, false);
});

test("named-source compaction preserves legacy prefixes when the target has no literal match", async () => {
  const { fitGemini3RetrievalEvidence } = await import("../server/research-provider-adapters.js");
  const { buildBoundedRetrievalManifest } = await import("../server/research-evidence.js");
  const manifest = buildBoundedRetrievalManifest({
    provider: "tavily", observedAt: "2026-11-18T00:00:00.000Z",
    records: [{ sourceId: "a", url: "https://example.org/biography",
      title: "A synthetic consultant", excerpt: "A".repeat(800) + " Synthetic Averyson contact" }],
  });
  const result = fitGemini3RetrievalEvidence({
    query, limit: 3, manifest, maxInputTokens: 16_384,
    sourceSubject: { name: "Synthetic Avery", category: "AI_AUTOMATION" },
  });
  assert.equal(result.manifest.records[0].excerpt, manifest.records[0].excerpt.slice(0, 600));
});

test("named-source compaction distinguishes exact name boundaries from joined names", async () => {
  const { fitGemini3RetrievalEvidence } = await import("../server/research-provider-adapters.js");
  const { buildBoundedRetrievalManifest } = await import("../server/research-evidence.js");
  const sourceSubject = { name: "Synthetic Avery", category: "AI_AUTOMATION" };
  const cases = [
    ["Synthetic Avery", true],
    ["Synthetic Averyson", false],
    ["Synthetic Avery-Smith", false],
    ["Synthetic Avery\u2010Smith", false],
    ["Synthetic Avery\u2011Smith", false],
    ["Other-Synthetic Avery", false],
    ["Synthetic Avery\u0301", false],
    ["\u0301Synthetic Avery", false],
    ["Synthetic Avery'Neill", false],
    ["Other\u2019Synthetic Avery", false],
    ["Synthetic Avery's contact", true],
    ["Synthetic Avery\u2019s contact", true],
    ["(Synthetic Avery), contact", true],
    ["Synthetic Avery — contact", true],
    ["Synthetic Avery—contact", true],
    ["Synthetic Avery - contact", true],
  ];
  for (const [phrase, expectedMatch] of cases) {
    const record = {
      sourceId: "boundary",
      url: "https://example.org/biography",
      title: "X".repeat(110) + " " + phrase,
      excerpt: "X".repeat(800) + " " + phrase,
    };
    const manifest = buildBoundedRetrievalManifest({
      provider: "tavily", observedAt: "2026-11-18T00:00:00.000Z",
      records: [record],
    });
    const result = fitGemini3RetrievalEvidence({
      query, limit: 3, manifest, sourceSubject, maxInputTokens: 16_384,
    });
    const compact = result.manifest.records[0];
    if (expectedMatch) {
      assert.ok(compact.title.includes(phrase), "Title: " + phrase);
      assert.ok(compact.excerpt.includes(phrase), "Excerpt: " + phrase);
    } else {
      assert.equal(compact.title, record.title.slice(0, 100), "Title: " + phrase);
      assert.equal(compact.excerpt, record.excerpt.slice(0, 600), "Excerpt: " + phrase);
    }
    assert.ok(record.title.includes(compact.title));
    assert.ok(record.excerpt.includes(compact.excerpt));
    assert.equal(compact.url, record.url);
    assert.equal(compact.sourceId, record.sourceId);
  }
});

test("named-source compaction skips earlier compound-name collisions and retains genuine sources under subset pressure", async () => {
  const { fitGemini3RetrievalEvidence, buildGemini3TextOnlyPayload } =
    await import("../server/research-provider-adapters.js");
  const { buildBoundedRetrievalManifest, normalizeBoundedRetrievalEvidence } =
    await import("../server/research-evidence.js");
  const sourceSubject = { name: "Synthetic Avery", category: "AI_AUTOMATION" };
  const target = {
    sourceId: "zz-target",
    url: "https://advisory.example.org/consultant",
    title: "Synthetic professional consulting services",
    excerpt: "Synthetic Avery-Smith " + "X".repeat(1050) +
      " Synthetic Avery — professional contact.",
  };
  const noise = [
    { sourceId: "aa-compound", url: "https://profiles.example.org/contact/compound",
      title: "Synthetic Avery-Smith professional contact",
      excerpt: "Synthetic Avery-Smith professional contact. " + "X".repeat(950) },
    { sourceId: "ab-combining", url: "https://profiles.example.org/contact/combining",
      title: "Synthetic Avery\u0301 professional contact",
      excerpt: "Synthetic Avery\u0301 professional contact. " + "X".repeat(950) },
  ];
  const makeManifest = records => buildBoundedRetrievalManifest({
    provider: "tavily", observedAt: "2026-11-18T00:00:00.000Z", records,
  });
  const manifest = makeManifest([...noise, target]);
  const original = JSON.stringify(manifest);
  const common = { query, limit: 3, manifest, sourceSubject };
  const wide = fitGemini3RetrievalEvidence({ ...common, maxInputTokens: 16_384 });
  const retained = wide.manifest.records.find(record => record.sourceId === target.sourceId);
  assert.ok(retained.excerpt.includes("Synthetic Avery — professional contact."));
  assert.ok(!retained.excerpt.includes("Synthetic Avery-Smith"));
  // Both caps force a subset. At 60 characters the established centered
  // window guarantees the complete name, not the entire trailing phrase.
  // At 120 characters the full fixture contact phrase also fits.
  for (const excerptChars of [60, 120]) {
    const one = makeManifest([{ ...target, excerpt: target.excerpt.slice(-excerptChars) }]);
    const onePayload = buildGemini3TextOnlyPayload({
      ...common, manifest: one, maxInputTokens: 16_384,
    });
    const cap = Buffer.byteLength(JSON.stringify(onePayload), "utf8") + 256;
    const compact = fitGemini3RetrievalEvidence({ ...common, maxInputTokens: cap });
    assert.equal(compact.manifest.records.length, 1);
    const selected = compact.manifest.records[0];
    assert.equal(selected.sourceId, target.sourceId);
    assert.equal(selected.url, target.url);
    assert.ok(selected.excerpt.includes("Synthetic Avery — professional"));
    if (excerptChars === 120) {
      assert.ok(selected.excerpt.includes("Synthetic Avery — professional contact."));
    }
    assert.ok(!selected.excerpt.includes("Synthetic Avery-Smith"));
    assert.ok(selected.excerpt.length <= excerptChars);
    assert.ok(target.excerpt.includes(selected.excerpt));
    assert.ok(Buffer.byteLength(JSON.stringify(compact.payload), "utf8") + 256 <= cap);
    assert.equal(normalizeBoundedRetrievalEvidence({
      text: '{"candidates":[]}', manifest: compact.manifest, limit: 3,
    }).manifestDigest, compact.manifest.digest);
    assert.deepEqual(fitGemini3RetrievalEvidence({ ...common, maxInputTokens: cap }), compact);
  }
  assert.equal(JSON.stringify(manifest), original, "Original manifest stays immutable");
});


test("named-source compaction retains adjacent contact labels crossing the prefix boundary", async () => {
  const { fitGemini3RetrievalEvidence } = await import("../server/research-provider-adapters.js");
  const { buildBoundedRetrievalManifest, normalizeBoundedRetrievalEvidence } =
    await import("../server/research-evidence.js");
  const sourceSubject = { name: "Synthetic Avery", category: "AI_AUTOMATION" };
  for (const [suffix, expected] of [
    [" — professional contact: public business inquiries.", true],
    [" met another person. Email:", false],
    [" — professional contactless services.", false],
  ]) {
    const record = {
      sourceId: "boundary-contact",
      url: "https://example.org/biography",
      title: "Synthetic consultant",
      excerpt: "X".repeat(575) + " " + sourceSubject.name + suffix + " " + "X".repeat(700),
    };
    const manifest = buildBoundedRetrievalManifest({
      provider: "tavily", observedAt: "2026-11-18T00:00:00.000Z", records: [record],
    });
    const common = { query, limit: 3, manifest, sourceSubject, maxInputTokens: 16_384 };
    const prepared = fitGemini3RetrievalEvidence(common);
    const selected = prepared.manifest.records[0];
    assert.ok(selected.excerpt.includes(sourceSubject.name));
    if (expected) {
      assert.ok(selected.excerpt.includes("Synthetic Avery — professional contact"));
      assert.ok(!record.excerpt.slice(0, 600).includes("professional contact"));
    } else {
      assert.equal(selected.excerpt, record.excerpt.slice(0, 600));
    }
    assert.ok(record.excerpt.includes(selected.excerpt));
    assert.ok(selected.excerpt.length <= 600);
    assert.equal(selected.sourceId, record.sourceId);
    assert.equal(selected.url, record.url);
    assert.equal(manifest.records[0].excerpt, record.excerpt);
    assert.equal(normalizeBoundedRetrievalEvidence({
      text: '{"candidates":[]}', manifest: prepared.manifest, limit: 3,
    }).manifestDigest, prepared.manifest.digest);
    assert.ok(Buffer.byteLength(JSON.stringify(prepared.payload), "utf8") + 256 <= 16_384);
    assert.deepEqual(fitGemini3RetrievalEvidence(common), prepared);
  }
});

// --- P1-04: Google grounding redirect URL resolution ---

test("isGoogleGroundingRedirect identifies redirect URLs", () => {
  assert.equal(isGoogleGroundingRedirect(
    "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc123"), true);
  assert.equal(isGoogleGroundingRedirect("https://example.org/profile"), false);
  assert.equal(isGoogleGroundingRedirect("not-a-url"), false);
  assert.equal(isGoogleGroundingRedirect(
    "https://vertexaisearch.cloud.google.com/other-path"), false);
});

test("resolveRedirectGroundingCitations passes through non-redirect citations unchanged", () => {
  const citations = [{ url: "https://example.org/a", title: "A" }];
  const result = resolveRedirectGroundingCitations(citations, {});
  assert.deepEqual(result, citations);
});

test("resolveRedirectGroundingCitations extracts publisher URLs from grounding supports", () => {
  const redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc";
  const publisher = "https://example.org/expert-profile";
  const citations = [{ url: redirect, title: "Redirect" }];
  const metadata = {
    groundingChunks: [{ web: { uri: redirect } }],
    groundingSupports: [{
      groundingChunkIndices: [0],
      segment: { text: "Expert found at " + publisher + " with AI experience" },
    }],
  };
  const result = resolveRedirectGroundingCitations(citations, metadata);
  assert.equal(result.length, 2);
  assert.equal(result[0].url, redirect);
  assert.equal(result[1].url, publisher);
});

test("resolveRedirectGroundingCitations does not duplicate existing citations", () => {
  const redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc";
  const publisher = "https://example.org/expert";
  const citations = [
    { url: redirect, title: "Redirect" },
    { url: publisher, title: "Already present" },
  ];
  const metadata = {
    groundingChunks: [{ web: { uri: redirect } }],
    groundingSupports: [{
      groundingChunkIndices: [0],
      segment: { text: "Found at " + publisher },
    }],
  };
  const result = resolveRedirectGroundingCitations(citations, metadata);
  assert.equal(result.length, 2, "no duplicates added");
});

test("resolveRedirectGroundingCitations rejects redirect URLs extracted from supports", () => {
  const redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc";
  const citations = [{ url: redirect, title: "" }];
  const metadata = {
    groundingChunks: [{ web: { uri: redirect } }],
    groundingSupports: [{
      groundingChunkIndices: [0],
      segment: { text: "See " + redirect + " for details" },
    }],
  };
  const result = resolveRedirectGroundingCitations(citations, metadata);
  assert.equal(result.length, 1, "redirect URLs from supports are not added");
});

test("resolveRedirectGroundingCitations handles empty/missing supports gracefully", () => {
  const redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc";
  const citations = [{ url: redirect, title: "" }];
  assert.deepEqual(resolveRedirectGroundingCitations(citations, {}), citations);
  assert.deepEqual(resolveRedirectGroundingCitations(citations, {
    groundingChunks: [{ web: { uri: redirect } }],
  }), citations);
  assert.deepEqual(resolveRedirectGroundingCitations(citations, {
    groundingChunks: [{ web: { uri: redirect } }],
    groundingSupports: [],
  }), citations);
});

test("resolveRedirectGroundingCitations bounds input sizes", () => {
  assert.deepEqual(resolveRedirectGroundingCitations([], {}), []);
  const oversized = Array(201).fill({ url: "https://example.org", title: "" });
  assert.deepEqual(resolveRedirectGroundingCitations(oversized, {}), oversized);
});

test("Gemini adapter includes grounding diagnostics in usage envelope", async () => {
  const result = await researchCandidates({
    provider: "gemini", model: "gemini-2.5-flash",
    apiKey: "gemini-test-user-key", query,
  }, { post: async () => ({
    candidates: [{
      finishReason: "STOP", content: { parts: [{ text: raw }] },
      groundingMetadata: {
        webSearchQueries: ["AI experts"],
        groundingChunks: [{ web: { uri: source, title: "Expert" } }],
        groundingSupports: [{ groundingChunkIndices: [0],
          segment: { text: "Found at " + source } }],
      },
    }],
    usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 155 },
  }) });
  assert.equal(result.usage.groundingDiagnostics.groundingChunks, 1);
  assert.equal(result.usage.groundingDiagnostics.groundingSupports, 1);
  assert.equal(result.usage.groundingDiagnostics.rawCitations, 1);
  assert.equal(result.usage.groundingDiagnostics.resolvedCitations, 1);
  assert.equal(result.usage.groundingDiagnostics.redirectsResolved, 0);
  assert.equal(result.usage.groundingDiagnostics.candidatesAccepted, 1);
});
