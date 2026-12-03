// Single-request Gemini 3 diagnostic accounting. Pricing is for an
// after-the-fact estimate, NOT a hard upstream bill limit. Never log raw
// prompts, model text, URLs, API keys, personal names or contact addresses.
export const GEMINI3_TEST_MODEL = "gemini-3-flash-preview";
export const GEMINI3_TEST_RESERVE_CENTS = 500;
export const GEMINI3_TEST_ACTION = "ai.gemini3-one-shot.dispatched";
export const GEMINI3_TEST_CONFIRMATION = "RUN_ONE_GEMINI3_PAID_TEST";

function units(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// Count reported searches, not candidate results or estimated charges.
// Missing or malformed metadata is unknown, never an assumed zero.
export function countReportedGoogleSearchQueries(response) {
  const candidates = response?.candidates;
  if (!Array.isArray(candidates) || candidates.length !== 1) return null;
  const queries = candidates[0]?.groundingMetadata?.webSearchQueries;
  return Array.isArray(queries) && queries.length <= 100 &&
    queries.every(query => typeof query === "string" && query.trim().length > 0)
    ? queries.length : null;
}

export function summarizeGemini3TestResponse(response) {
  const raw = response?.usageMetadata;
  const candidate = Array.isArray(response?.candidates) ? response.candidates[0] : null;
  const metadata = candidate?.groundingMetadata;
  const inputTokens = units(raw?.promptTokenCount);
  const outputTokens = units(raw?.candidatesTokenCount);
  const thinkingTokens = units(raw?.thoughtsTokenCount ?? 0);
  const searchQueries = countReportedGoogleSearchQueries(response);
  const groundingChunks = Array.isArray(metadata?.groundingChunks) &&
    metadata.groundingChunks.length <= 200
    ? metadata.groundingChunks.length : null;

  // Google Gemini 3 Flash Preview Standard (Nov 2026): $0.50 / 1M
  // input, $3.00 / 1M output including thinking, $14 / 1,000
  // billable Google Search queries. The user's free allowance is
  // unknown, as are final charges/discounts/taxes.
  const estimateUsd = inputTokens !== null && outputTokens !== null &&
    thinkingTokens !== null && searchQueries !== null
    ? Math.round((inputTokens * 0.50 / 1e6 +
        (outputTokens + thinkingTokens) * 3.00 / 1e6 +
        searchQueries * 14 / 1000) * 1e6) / 1e6
    : null;
  return Object.freeze({
    model: GEMINI3_TEST_MODEL,
    finished: candidate?.finishReason === "STOP",
    finishReason: typeof candidate?.finishReason === "string"
      ? candidate.finishReason.slice(0, 30) : null,
    inputTokens, outputTokens, thinkingTokens,
    searchQueries, groundingChunks, estimateUsd,
    currency: "USD", providerInvoiceConfirmed: false,
    estimateIncludesPotentialFreeSearchAllowance: false,
  });
}
