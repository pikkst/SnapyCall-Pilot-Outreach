// Test-only, entirely synthetic feasibility demonstration. No network,
// database connection, environment credential, or executable production runner.
import test, { after, mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { validateCampaignRunApproval } from "../server/research-campaign-run-approval.js";
import { approvePersonSourceResearch, personSourceJobSnapshot }
  from "../server/research-person-source-approval.js";
import { personSourceFingerprint } from "../server/research-person-source-queue.js";
import { personSourceSearchQuery, inspectEvidenceBackedPersonSources }
  from "../server/research-person-source-executor.js";
import { runBoundedTavilyGemini3Stages } from "../server/research-provider-adapters.js";
import { inspectNamedPublicContactEvidence } from "../server/research-linked-contact-proof.js";
import { summarizeQualifiedEmailEvidence } from "../server/research-qualified-evidence.js";

const clock = new Date("2026-12-02T00:00:00.000Z");
mock.timers.enable({ apis: ["Date"], now: clock.getTime() });
after(() => mock.timers.reset());
const sha = value => createHash("sha256").update(value).digest("hex");
const ARMS = ["CONTROL", "DOMAIN_FIRST", "EMAIL_FIRST", "HYBRID"];
const STRATA = ["OFFICIAL_PROFILE", "OFFICIAL_TEAM", "AMBIGUOUS_NO_PROOF"];
const SEED = "ai98-rd05-synthetic-v1";
const names = ["Amber", "Birch", "Cedar", "Dahlia", "Elm", "Fern", "Garnet", "Hazel", "Iris", "Jade",
  "Kestrel", "Linden", "Maple", "Nettle", "Oak", "Pine", "Quartz", "Reed", "Sage", "Thyme",
  "Umber", "Violet", "Willow", "Yarrow", "Zinnia", "Aster", "Basil", "Clover", "Dune", "Elder"];
const cohort = Object.freeze(names.map((name, i) => Object.freeze({
  key: String(i).padStart(2, "0"), name: "Synthetic " + name,
  category: "AI_AUTOMATION", stratum: STRATA[Math.floor(i / 10)],
  reason: ["ALTERNATE_EMAIL_SOURCE", "SHARED_SOURCE", "PERSON_SOURCE_REQUIRED"][Math.floor(i / 10)],
  // Fixture-only evidence: this does not assert real domain ownership.
  domain: i < 20 || i % 2 === 0 ? "fixture" + i + ".example.org" : null,
  // Independent synthetic source label fixed before the arm executes.
  outcome: ["positive", "no-email", "unavailable"][i % 3],
  citationUrl: "https://profiles.example.org/fixture/" + i,
  pageUrl: "https://contact.example.org/fixture/" + i,
})));
const control = person => personSourceSearchQuery(person);
const domainQuery = person => person.domain
  ? 'site:' + person.domain + ' "' + person.name + '" official profile contact email AI automation consultant'
  : control(person);
const emailQuery = person =>
  '"' + person.name + '" explicitly published professional email contact AI automation consultant';
function queryFor(person, arm) {
  switch (arm) {
  case "CONTROL": return control(person);
  case "DOMAIN_FIRST": return domainQuery(person); // Missing association: preregistered control fallback.
  case "EMAIL_FIRST": return emailQuery(person);
  case "HYBRID": return person.domain ? domainQuery(person) : emailQuery(person);
  default: throw new Error("Unregistered synthetic arm");
  }
}
function plan() {
  const latin = [[0, 1, 3, 2], [1, 2, 0, 3], [2, 3, 1, 0], [3, 0, 2, 1]];
  return STRATA.flatMap((stratum, s) => cohort.filter(p => p.stratum === stratum)
    .sort((a, b) => sha(SEED + a.key).localeCompare(sha(SEED + b.key), "en-US"))
    .flatMap((person, i) => latin[(s * 10 + i) % 4].map(armIndex => ({
      person, arm: ARMS[armIndex], query: queryFor(person, ARMS[armIndex]),
    }))));
}
const fixtureScope = arm => ({
  campaignId: "csyntheticcampaign" + ARMS.indexOf(arm),
  workspaceId: "csyntheticworkspace", ownerId: "csyntheticowner",
});
const observations = arm => cohort.map(person => ({
  id: "csyntheticobs" + ARMS.indexOf(arm) + person.key,
  name: person.name, category: person.category, citationUrl: person.citationUrl,
  groundingStatus: "UNCHECKED", groundingResolvedUrl: null,
  groundingProvenance: null, emailTriageStatus: "BLOCKED",
}));
function jobsFor(arm) {
  return observations(arm).map((row, i) => ({
    observationId: row.id, evidenceFingerprint: personSourceFingerprint(row),
    reason: cohort[i].reason, status: "QUEUED",
  }));
}

test("RD-05A synthetic fixed cohort, paired balanced order, missing-domain fallback and immutable manifest gaps", () => {
  const units = plan();
  assert.equal(cohort.length, 30);
  assert.equal(units.length, 120);
  assert.equal(new Set(units.map(u => u.person.key + ":" + u.arm)).size, 120);
  assert.equal(units.length * 3, 360); // Proposed conservative cents only.
  assert.deepEqual(units, plan());
  assert.equal(sha(JSON.stringify(units)), sha(JSON.stringify(plan())));
  for (const stratum of STRATA) assert.equal(cohort.filter(p => p.stratum === stratum).length, 10);
  for (const arm of ARMS) {
    assert.equal(units.filter(u => u.arm === arm).length, 30);
    for (let position = 0; position < 4; position++) {
      const n = units.filter((u, i) => i % 4 === position && u.arm === arm).length;
      assert.ok(n === 7 || n === 8);
    }
  }
  for (const p of cohort.filter(p => !p.domain)) {
    assert.equal(queryFor(p, "DOMAIN_FIRST"), control(p));
    assert.equal(queryFor(p, "HYBRID"), emailQuery(p));
    assert.doesNotMatch(queryFor(p, "DOMAIN_FIRST"), /site:/);
  }
  const snapshots = ARMS.map(arm => personSourceJobSnapshot(jobsFor(arm)));
  assert.equal(new Set(snapshots).size, 4);
  assert.equal(new Set(ARMS.flatMap(arm => jobsFor(arm).map(j => j.observationId))).size, 120);
  const controlJobs = jobsFor("CONTROL");
  // Current approval digest ignores an added strategy/query. This is a
  // negative feasibility result: do not use this as a runtime arm binding.
  assert.equal(personSourceJobSnapshot(controlJobs),
    personSourceJobSnapshot(controlJobs.map(j => ({ ...j, strategy: "DOMAIN_FIRST", query: "changed" }))));
  assert.throws(() => personSourceJobSnapshot([...controlJobs, controlJobs[0]]), TypeError);
  assert.throws(() => personSourceJobSnapshot([{ ...controlJobs[0], status: "RUNNING" }]), TypeError);
  assert.throws(() => validateCampaignRunApproval({ maxTasks: 0, maxWorstCaseCents: 0,
    confirmConservativeBudget: true, confirmNoAutomaticRetry: true }), TypeError);
});

test("RD-05A existing approval refuses new nonterminal cohorts and can bind four synthetic terminal job sets, but not arm semantics", async () => {
  for (const arm of ARMS) {
    const scope = fixtureScope(arm);
    const rows = observations(arm), jobs = jobsFor(arm);
    let status = "QUEUED", revoked = false, approval = null, writes = 0;
    const tx = {
      $queryRaw: async strings => {
        const sql = strings.join(" ");
        if (sql.includes('FROM "PartnerMembership"')) return [{ revokedAt: revoked ? clock : null }];
        if (sql.includes('FROM "ResearchCampaign"')) return [{ id: scope.campaignId, status }];
        throw new Error("Unexpected synthetic query");
      },
      // Standalone synthetic source approval has no Full Run charter.
      researchFullRun: { findUnique: async ({ where }) => {
        assert.deepEqual(where, { campaignId: scope.campaignId });
        return null;
      } },
      researchPersonSourceApproval: {
        findUnique: async () => approval,
        create: async ({ data }) => {
          writes++;
          approval = { ...data, id: "synthetic-approval", status: "APPROVED" };
          return approval;
        },
      },
      researchPersonSourceJob: { findMany: async () => jobs },
      researchCampaignObservation: { findMany: async () => rows },
      auditEvent: { create: async ({ data }) => {
        writes++;
        assert.equal(data.metadata.sendingEnabled, false);
        assert.equal(data.metadata.automaticBillableReplay, false);
      } },
    };
    const db = { aiSetting: { findUnique: async () => ({ provider: "gemini", model: "gemini-3-flash-preview" }) },
      $transaction: async fn => fn(tx) };
    const input = { maxCalls: 30, maxWorstCaseCents: 90, confirmPaidSourceResearch: true,
      confirmNoAutomaticRetry: true, confirmPublicInspection: true };
    const approve = () => approvePersonSourceResearch(db, { ...scope, input }, { now: () => clock });
    assert.equal((await approve()).code, "DISCOVERY_NOT_TERMINAL");
    assert.equal(writes, 0);
    // Synthetic terminal-state fixture only; real zero-discovery ingress
    // remains unimplemented and must be approved before live execution.
    status = "PARTIAL"; revoked = true;
    assert.equal((await approve()).code, "WORKSPACE_ACCESS_REVOKED");
    assert.equal(writes, 0);
    revoked = false;
    assert.equal((await approve()).code, "SOURCE_RUN_APPROVED");
    assert.equal(approval.maxWorstCaseCents, 90);
    assert.equal(approval.allocationPolicyVersion, undefined);
    assert.equal(approval.allocationPolicyDigest, undefined);
    assert.equal(approval.jobSnapshotHash, personSourceJobSnapshot(jobs));
    assert.equal(approval.priceVersion, "tavily-basic-gemini3-flash-preview-2026-12-01");
    assert.equal(writes, 2);
    assert.equal((await approve()).code, "SOURCE_RUN_APPROVAL_IMMUTABLE");
    assert.equal(writes, 2);
  }
});

test("RD-05A 120 mocked adapter units use the same verifier with isolated per-arm qualification", async () => {
  const rowsByArm = new Map(ARMS.map(arm => [arm, []]));
  const calls = { tavily: 0, countTokens: 0, generate: 0, inspection: 0 };
  for (const { person, arm, query } of plan()) {
    const sourceId = sha(person.pageUrl);
    const preview = await runBoundedTavilyGemini3Stages({
      query, limit: 5, maxResults: 20, observedAt: clock.toISOString(),
      tavilyApiKey: "tvly-synthetic-test-only", geminiApiKey: "synthetic-test-only",
      model: "gemini-3-flash-preview", maxInputTokens: 16_384,
      sourceSubject: { name: person.name, category: person.category },
    }, {
      tavilyPost: async (_url, _headers, request) => {
        calls.tavily++;
        assert.equal(request.query, query);
        assert.equal(request.search_depth, "basic");
        return { results: [{ url: person.pageUrl, title: person.name + " professional profile",
          content: person.name + " offers synthetic AI automation consulting" }], usage: { credits: 1 } };
      },
      geminiPost: async (url, _headers, payload) => {
        if (url.endsWith(":countTokens")) {
          calls.countTokens++;
          assert.ok(payload.contents[0].parts[0].text.includes(sourceId));
          return { totalTokens: 900 };
        }
        calls.generate++;
        assert.equal(Object.hasOwn(payload, "tools"), false);
        return { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({
          candidates: [{ name: person.name, category: person.category,
            sourceId, rationale: "Synthetic cited professional profile" }],
        }) }] } }], usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 110, thoughtsTokenCount: 0 } };
      },
    });
    assert.equal(preview.sendingEnabled, false);
    assert.equal(preview.automaticRetryAllowed, false);
    assert.equal(preview.candidates[0].email, null);
    const retrieve = async url => {
      calls.inspection++;
      assert.equal(url, person.pageUrl);
      if (person.outcome === "unavailable") throw new Error("PUBLIC_PAGE_ROBOTS_REJECTED");
      return { url, text: person.outcome === "positive"
        ? "Name: " + person.name + " Email: fixture" + person.key + "@example.org"
        : "Name: " + person.name + " Biography without published email" };
    };
    const selected = await inspectEvidenceBackedPersonSources(preview, person, { retrieve });
    assert.equal(selected.diagnostics.attempted, 1);
    const row = { ...observations(arm).find(o => o.name === person.name) };
    if (person.outcome === "positive") {
      assert.equal(selected.proposedUrl, person.pageUrl);
      const { evidence } = await inspectNamedPublicContactEvidence({
        url: selected.proposedUrl, name: person.name, retrieve,
      });
      assert.ok(evidence, "The existing verifier must independently confirm the synthetic label");
      Object.assign(row, { emailTriageStatus: "REVIEW_REQUIRED",
        emailTriageCode: "NAMED_EMAIL_EVIDENCE_REVIEW_REQUIRED",
        emailTriageEmail: evidence.emailNormalized, emailTriageDigest: evidence.evidenceDigest,
        emailTriageAt: clock, personSourceUrl: selected.proposedUrl,
        personSourceProvenance: "AI98_EXPLICIT_NAMED_EMAIL_ON_PUBLIC_PROFILE",
        personSourceVerifiedAt: clock });
    } else {
      assert.equal(selected.proposedUrl, null);
      assert.equal(selected.diagnostics.verified, 0);
      assert.equal(selected.diagnostics.unavailable, Number(person.outcome === "unavailable"));
      assert.equal(selected.diagnostics.noNamedEmail, Number(person.outcome === "no-email"));
    }
    rowsByArm.get(arm).push(row);
  }
  assert.deepEqual(calls, { tavily: 120, countTokens: 120, generate: 120, inspection: 160 });
  for (const rows of rowsByArm.values()) {
    assert.equal(rows.length, 30);
    const qualified = summarizeQualifiedEmailEvidence(rows);
    assert.equal(qualified.qualifiedEvidence, 10);
    assert.equal(qualified.countReliable, true);
    assert.equal(qualified.sendEligible, 0);
    assert.equal(qualified.sendingEnabled, false);
  }
  // The same evidence across arms is intentionally not pooled/deduplicated
  // globally. Outcomes are paired by the fixed synthetic identity key.
  assert.equal(summarizeQualifiedEmailEvidence([...rowsByArm.values()].flat()).qualifiedEvidence, 0);
});
