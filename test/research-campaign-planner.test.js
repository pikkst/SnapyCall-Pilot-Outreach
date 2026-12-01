import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { campaignInput, planResearchCampaign, matchesResearchCampaignRequest,
  LEGACY_CAMPAIGN_PLAN_VERSION, CURRENT_CAMPAIGN_PLAN_VERSION }
  from "../server/research-campaign-planner.js";

const input = {
  query: "Find experienced AI automation consultants working internationally",
  targetCount: 120,
  idempotencyKey: "6c8d3e48-14fc-4f67-b0c1-e70cf9c48fad",
};

test("planner partitions worldwide research into reproducible bounded tasks", () => {
  const plan = planResearchCampaign(input);
  assert.equal(plan.planVersion, "ai98-contact-evidence-planner-v2");
  assert.equal(plan.maxTasks, 24);
  assert.equal(plan.maxCandidateObservations, 240);
  assert.equal(plan.targetCount, 120);
  assert.equal(plan.providerCallsAuthorized, false);
  assert.equal(plan.sendEnabled, false);
  assert.deepEqual(plan, planResearchCampaign(input));
  assert.equal(new Set(plan.tasks.map(task => task.key)).size, 24);
  assert.equal(new Set(plan.tasks.map(task => task.query)).size, 24);
  for (const [index, task] of plan.tasks.entries()) {
    assert.equal(task.index, index);
    assert.equal(task.limit, 10);
    assert.ok(task.query.length <= 350);
    assert.equal(task.key.length, 64);
    assert.match(task.query, /AI automation consultants/);
  }
});

test("planner has a fixed finite task budget regardless of desired count", () => {
  for (const targetCount of [20, 100, 200]) {
    const plan = planResearchCampaign({ ...input, targetCount });
    assert.equal(plan.tasks.length, 24);
    assert.equal(plan.tasks.reduce((sum, task) => sum + task.limit, 0), 240);
  }
});

test("planner rejects malformed, overlong and uncontrolled inputs before any execution", () => {
  const invalid = [
    { ...input, targetCount: 201 },
    { ...input, targetCount: 0 },
    { ...input, query: "short" },
    { ...input, query: "A".repeat(240) },
    { ...input, idempotencyKey: "not-a-uuid" },
    { ...input, provider: "unknown" },
    { ...input, workspaceId: "another-workspace" },
  ];
  for (const value of invalid) assert.throws(() => planResearchCampaign(value));
  assert.equal(campaignInput.safeParse(input).success, true);
});

test("planner does not mutate caller inputs or rely on non-deterministic state", () => {
  const before = structuredClone(input);
  planResearchCampaign(input);
  assert.deepEqual(input, before);
  const a = planResearchCampaign(input);
  const b = planResearchCampaign({ ...input, idempotencyKey:
    "9dbb60b2-20a9-4c9a-8b7a-8b4ccf299912" });
  assert.deepEqual(a.tasks, b.tasks);
});

test("v2 retrieval criteria preserve relevance, cover all regions in six calls, and prioritize official contact sources", () => {
  const plan = planResearchCampaign(input);
  const firstSix = plan.tasks.slice(0, 6);
  assert.equal(new Set(firstSix.map(t => t.region)).size, 6);
  assert.ok(firstSix.every(t => t.facet === "independent consultants and freelance practitioners"));
  assert.ok(plan.tasks.slice(6, 12).every(t => t.facet === "agency founders and professional service experts"));
  for (const task of plan.tasks) {
    assert.ok(task.query.startsWith(input.query + "; "));
    assert.ok(task.query.includes(task.region));
    assert.ok(task.query.includes(task.facet));
    assert.match(task.query, /official contact\/team pages; public named business email$/);
    assert.doesNotMatch(task.query, /Find verified public professional profiles/);
    assert.equal(task.key, createHash("sha256")
      .update(JSON.stringify([CURRENT_CAMPAIGN_PLAN_VERSION, task.index, task.query])).digest("hex"));
  }
  assert.equal(new Set(plan.tasks.map(t => JSON.stringify([t.region, t.facet]))).size, 24);
  // Longest valid generated query is accepted without dropping user criteria.
  const longestSuffix = Math.max(...plan.tasks.map(t => t.query.length - input.query.length));
  const exact = "A".repeat(350 - longestSuffix);
  const boundary = planResearchCampaign({ ...input, query: exact });
  assert.equal(Math.max(...boundary.tasks.map(t => t.query.length)), 350);
  assert.ok(boundary.tasks.every(t => t.query.startsWith(exact + "; ")));
  assert.throws(() => planResearchCampaign({ ...input, query: exact + "A" }), TypeError);
});

test("v1 persisted plan generation remains byte-compatible and client cannot select a version", () => {
  const v1 = planResearchCampaign(input, { planVersion: LEGACY_CAMPAIGN_PLAN_VERSION });
  const v2 = planResearchCampaign(input);
  const regions = ["United States and Canada", "United Kingdom and Ireland",
    "Northern and Western Europe", "Southern and Eastern Europe",
    "Australia and New Zealand", "Asia and international remote professionals"];
  const facets = ["independent consultants and freelance practitioners",
    "specialist advisors and professional educators",
    "agency founders and professional service experts",
    "speakers, authors and community experts"];
  const expected = regions.flatMap(region => facets.map(facet => ({ region, facet })))
    .map(({ region, facet }, index) => {
      const query = [input.query, "Find verified public professional profiles in",
        region + "; focus on", facet, "and exclude unsupported claims."].join(" ");
      return { index, limit: 10, query, region, facet, key: createHash("sha256")
        .update(JSON.stringify([index, query])).digest("hex") };
    });
  assert.deepEqual(v1.tasks, expected);
  assert.notDeepEqual(v1.tasks, v2.tasks);
  assert.throws(() => planResearchCampaign({ ...input, planVersion: LEGACY_CAMPAIGN_PLAN_VERSION }));
  assert.throws(() => planResearchCampaign(input, { planVersion: "unapproved" }), TypeError);
});

test("idempotent replay recognizes historical versions without accepting changed criteria", () => {
  for (const version of [LEGACY_CAMPAIGN_PLAN_VERSION, CURRENT_CAMPAIGN_PLAN_VERSION]) {
    const persisted = Object.freeze({ ...input, planVersion: version });
    assert.equal(matchesResearchCampaignRequest(persisted, input), true);
    for (const change of [{ query: input.query + " changed" }, { targetCount: 20 },
      { idempotencyKey: "9dbb60b2-20a9-4c9a-8b7a-8b4ccf299912" }]) {
      assert.equal(matchesResearchCampaignRequest(persisted, { ...input, ...change }), false);
    }
    assert.equal(persisted.planVersion, version);
  }
  assert.equal(matchesResearchCampaignRequest({ ...input, planVersion: "unknown" }, input), false);
});
