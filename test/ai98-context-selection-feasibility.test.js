// Offline, synthetic-only characterization. No network, DB or runtime integration.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { personSourceSearchQuery, selectNextPersonSourceJob,
  inspectEvidenceBackedPersonSources } from "../server/research-person-source-executor.js";
import { personSourceFingerprint } from "../server/research-person-source-queue.js";
import { personSourceJobSnapshot } from "../server/research-person-source-approval.js";
import { runBoundedTavilyGemini3Stages } from "../server/research-provider-adapters.js";

const reasons = ["ALTERNATE_EMAIL_SOURCE", "PERSON_SOURCE_REQUIRED", "SHARED_SOURCE"];
const name = "Synthetic Avery";
const category = "AI_AUTOMATION";
const subject = { name, category, reason: "SHARED_SOURCE" };
const observation = { id: "csyntheticidentity01", name, category,
  citationUrl: "https://directory.example.org/synthetic",
  groundingStatus: "UNCHECKED", groundingResolvedUrl: null,
  groundingProvenance: null, emailTriageStatus: "BLOCKED",
  rationale: "Synthetic Avery advises Fixture North in the United Kingdom.",
};

test("AI98 context gap: current query and immutable fingerprint ignore persisted rationale", () => {
  const unrelated = { ...observation, rationale: "Synthetic Avery advises Fixture South in Canada." };
  assert.notEqual(observation.rationale, unrelated.rationale);
  assert.equal(personSourceSearchQuery({ ...observation, reason: subject.reason }),
    personSourceSearchQuery({ ...unrelated, reason: subject.reason }));
  assert.equal(personSourceFingerprint(observation), personSourceFingerprint(unrelated));
  const jobs = row => [{ observationId: row.id, evidenceFingerprint: personSourceFingerprint(row),
    reason: subject.reason, status: "QUEUED" }];
  assert.equal(personSourceJobSnapshot(jobs(observation)), personSourceJobSnapshot(jobs(unrelated)));
  assert.equal(personSourceSearchQuery(subject),
    personSourceSearchQuery({ ...subject, organization: "Fixture North", country: "United Kingdom" }));
});

test("AI98 synthetic allocation: fixed 20-call budget can leave shared-source work almost untouched", () => {
  const fixture = () => reasons.flatMap((reason, i) =>
    Array.from({ length: [15, 8, 32][i] }, (_, n) => ({
      observationId: "csynthetic" + i + String(n).padStart(3, "0"),
      reason, status: "QUEUED", attempts: 0,
    })));
  const run = (withExploration) => {
    const jobs = fixture(), counts = Object.fromEntries(reasons.map(r => [r, 0]));
    for (let i = 0; i < 20; i++) {
      // Counterfactual test-only exploration policy; not the production selector.
      // No new call is added. Every selected job remains a fresh eligible unit.
      const underSampled = reasons.filter(r => counts[r] < 4 &&
        jobs.some(j => j.reason === r && j.status === "QUEUED"));
      const eligible = withExploration && underSampled.length
        ? jobs.filter(j => underSampled.includes(j.reason))
        : jobs;
      const selected = selectNextPersonSourceJob(eligible);
      assert.ok(selected);
      assert.equal(selected.attempts, 0);
      selected.status = "COMPLETED"; selected.attempts = 1;
      selected.lastErrorCode = "SOURCE_NO_NAMED_EMAIL_EVIDENCE";
      counts[selected.reason]++;
    }
    assert.equal(jobs.filter(j => j.attempts === 1).length, 20);
    assert.equal(jobs.filter(j => j.attempts === 0).length, 35);
    return counts;
  };
  assert.deepEqual(run(false), { ALTERNATE_EMAIL_SOURCE: 15,
    PERSON_SOURCE_REQUIRED: 4, SHARED_SOURCE: 1 });
  const explored = run(true);
  for (const reason of reasons) assert.ok(explored[reason] >= 4);
  assert.equal(Object.values(explored).reduce((a, b) => a + b, 0), 20);
});

const north = "https://north.example.org/synthetic-avery";
const south = "https://south.example.org/synthetic-avery";
const record = url => ({ url, title: name + " professional profile",
  content: name + " AI automation consultant at " + (url === north ? "Fixture North, United Kingdom" : "Fixture South, Canada") });
const hash = url => createHash("sha256").update(url, "utf8").digest("hex");
const evidencePage = async url => ({ url, text: "Name: " + name +
  " Email: synthetic.avery@" + (url === north ? "north.example.org" : "south.example.org") });
const control = personSourceSearchQuery(subject);
// Deliberately only a test hypothesis: no production query builder change.
const contextual = control + ' "Fixture North" "United Kingdom"';
async function mockedPreview(query, records, candidates) {
  const calls = [];
  const preview = await runBoundedTavilyGemini3Stages({
    query, limit: 5, maxResults: 20, observedAt: "2026-12-02T00:00:00.000Z",
    tavilyApiKey: "tvly-synthetic-test-only", geminiApiKey: "synthetic-test-only",
    model: "gemini-3-flash-preview", maxInputTokens: 16_384, sourceSubject: { name, category },
  }, {
    tavilyPost: async (_url, _headers, request) => {
      calls.push("tavily"); assert.equal(request.query, query);
      assert.equal(request.search_depth, "basic");
      return { results: records, usage: { credits: 1 } };
    },
    geminiPost: async (url, _headers, payload) => {
      if (url.endsWith(":countTokens")) {
        calls.push("count"); return { totalTokens: 900 };
      }
      calls.push("generate"); assert.equal(Object.hasOwn(payload, "tools"), false);
      return { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ candidates }) }] } }],
        usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 110, thoughtsTokenCount: 0 } };
    },
  });
  assert.deepEqual(calls, ["tavily", "count", "generate"]);
  assert.equal(preview.sendingEnabled, false);
  assert.equal(preview.automaticRetryAllowed, false);
  return preview;
}
const item = (url, overrides = {}) => ({ name, category, sourceId: hash(url),
  rationale: "Synthetic cited professional profile", ...overrides });

test("AI98 same-name fixture: contextual retrieval may disambiguate, but name-only verification cannot prove affiliation", async () => {
  // Mock outcomes are intentionally supplied: this is not measured vendor quality.
  const baseline = await mockedPreview(control, [record(north), record(south)],
    [item(north), item(south)]);
  const ambiguous = await inspectEvidenceBackedPersonSources(baseline, subject, { retrieve: evidencePage });
  assert.equal(ambiguous.proposedUrl, null);
  assert.equal(ambiguous.diagnostics.reason, "SOURCE_CONFLICTING_PERSON_EMAILS");
  const contextualResult = await mockedPreview(contextual, [record(north)], [item(north)]);
  const relevant = await inspectEvidenceBackedPersonSources(contextualResult, subject, { retrieve: evidencePage });
  assert.equal(relevant.proposedUrl, north);
  // A single different organization's namesake with same name/category is
  // a valid current source proposal. It is not proof of the intended person.
  const wrong = await mockedPreview(control, [record(south)], [item(south)]);
  const wrongProposal = await inspectEvidenceBackedPersonSources(wrong, subject, { retrieve: evidencePage });
  assert.equal(wrongProposal.proposedUrl, south);
  assert.equal(wrongProposal.diagnostics.verified, 1);
  // Existing category, citation and strict shape rejection remain intact.
  const invalid = await mockedPreview(contextual, [record(north)], [
    item(north, { category: "COACHING" }),
    item(north, { sourceId: "not-in-manifest" }),
    item(north, { email: "guessed@example.org" }),
  ]);
  assert.equal(invalid.candidates.length, 0);
  assert.equal((await inspectEvidenceBackedPersonSources(invalid, subject, {
    retrieve: async () => { throw new Error("Uncited evidence must never be fetched"); },
  })).proposedUrl, null);
});
