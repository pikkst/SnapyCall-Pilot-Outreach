import test from "node:test";
import assert from "node:assert/strict";
import { nextAdaptiveDiscoveryTask, maybeAppendAdaptiveDiscoveryTask }
  from "../server/research-adaptive-discovery.js";
import { createHash } from "node:crypto";
import { planResearchCampaign, LEGACY_CAMPAIGN_PLAN_VERSION }
  from "../server/research-campaign-planner.js";

const input = {
  query: "Find experienced independent AI automation consultants",
  targetCount: 100,
  idempotencyKey: "6c8d3e48-14fc-4f67-b0c1-e70cf9c48fad",
};
const scope = {
  campaignId: "cmabcdefghijklmnopqrstu",
  workspaceId: "cmabcdefghijklmnopqrstv",
  ownerId: "cmabcdefghijklmnopqrstw",
};
const now = new Date("2026-11-18T16:20:00Z");
const plan = planResearchCampaign(input);
const campaign = { ...input, planVersion: plan.planVersion };

function fixture({ budgetCalls = 100, startedTasks = 24,
  committedCents = 240, maxCents = 1000,
  observations = 80, existingTasks = 24, status = "DISCOVERY",
  access = true, price = 10, expiresAt = new Date(now.getTime() + 100000),
  previousIndex = existingTasks - 1,
} = {}) {
  const records = [];
  const tx = {
    researchFullRun: { findUnique: async () => status ? {
      status, ownerId: access ? scope.ownerId : "another-owner",
      workspaceId: scope.workspaceId,
      maxDiscoveryCalls: budgetCalls, expiresAt,
    } : null },
    researchCampaignRun: { findUnique: async () => ({
      ownerId: scope.ownerId, workspaceId: scope.workspaceId,
      status: "RUNNING", maxTasks: budgetCalls,
      startedTasks, maxWorstCaseCents: maxCents,
      committedWorstCaseCents: committedCents,
      worstCasePerCallCents: price,
      expiresAt,
    }) },
    researchCampaignTask: {
      count: async () => existingTasks,
      findFirst: async () => ({ taskIndex: previousIndex }),
      create: async ({ data }) => {
        records.push(data);
        return data;
      },
    },
  };
  const params = { ...scope, campaign, observedCount: observations, now };
  return { tx, params, records };
}

test("replenishment indexes are deterministic and differ from original tasks", () => {
  const a = nextAdaptiveDiscoveryTask(campaign, 24);
  const b = nextAdaptiveDiscoveryTask(campaign, 24);
  const other = nextAdaptiveDiscoveryTask(campaign, 25);
  const later = nextAdaptiveDiscoveryTask(campaign, 48);
  assert.deepEqual(a, b);
  assert.equal(a.index, 24);
  assert.equal(a.limit, 10);
  assert.notEqual(a.key, plan.tasks[0].key);
  assert.notEqual(a.key, other.key);
  assert.notEqual(a.query, later.query);
  assert.equal(new Set(Array.from({ length: 226 }, (_, i) =>
    nextAdaptiveDiscoveryTask(campaign, 24 + i).key)).size, 226);
  for (const bad of [-1, 0, 23, 250, 1000]) {
    assert.throws(() => nextAdaptiveDiscoveryTask(campaign, bad), TypeError);
  }
  assert.throws(() => nextAdaptiveDiscoveryTask({
    ...campaign, planVersion: "unknown",
  }, 24), TypeError);
});

test("one new queued task is created only within frozen approval and campaign lock", async () => {
  const f = fixture();
  const result = await maybeAppendAdaptiveDiscoveryTask(f.tx, f.params);
  assert.equal(result.appended, true);
  assert.equal(result.taskIndex, 24);
  assert.equal(f.records.length, 1);
  assert.equal(f.records[0].status, "QUEUED");
  assert.equal(f.records[0].taskKey, nextAdaptiveDiscoveryTask(campaign, 24).key);
});

test("source or discovery spend cannot expand beyond original approval", async () => {
  for (const [opts, expected] of [
    [{ status: null }, false],
    [{ status: "SOURCE_RUNNING" }, false],
    [{ access: false }, false],
    [{ observations: 250 }, false],
    [{ budgetCalls: 24 }, false],
    [{ startedTasks: 100 }, false],
    [{ committedCents: 995 }, false],
    [{ expiresAt: new Date(now.getTime() - 1) }, false],
    [{ previousIndex: 30 }, false],
    [{ existingTasks: 250 }, false],
  ]) {
    const f = fixture(opts);
    const result = await maybeAppendAdaptiveDiscoveryTask(f.tx, f.params);
    assert.equal(result.appended, expected);
    assert.deepEqual(f.records, []);
  }
});

test("first 24 tasks are not recreated and do not gain new paid entitlement", async () => {
  const f = fixture({ existingTasks: 23 });
  const result = await maybeAppendAdaptiveDiscoveryTask(f.tx, f.params);
  assert.equal(result.appended, false);
  assert.deepEqual(f.records, []);
});

test("v2 adaptive tasks preserve contact intent, user criteria and provider bound for all indexes", () => {
  const suffix = Math.max(...plan.tasks.map(t => t.query.length - input.query.length));
  const longest = "A".repeat(350 - suffix);
  for (const query of [input.query, longest]) {
    const selected = { ...campaign, query };
    const generated = Array.from({ length: 226 }, (_, i) =>
      nextAdaptiveDiscoveryTask(selected, 24 + i));
    assert.equal(new Set(generated.map(t => t.query)).size, 226);
    for (const task of generated) {
      assert.ok(task.query.startsWith(query + "; "));
      assert.ok(task.query.length <= 350);
      assert.ok(task.query.includes(task.region));
      assert.ok(task.query.includes(task.facet));
      assert.match(task.query, /public named business email/);
      assert.doesNotMatch(task.query, /More original profiles|Additional direct professional profiles/);
    }
  }
});

test("v1 adaptive history uses the exact historical seed, query and key after planner upgrade", async () => {
  const old = { ...input, planVersion: LEGACY_CAMPAIGN_PLAN_VERSION };
  const expected = [input.query, "Additional direct professional profiles in",
    "United States and Canada;", "independent consultants and freelance practitioners;",
    "consultants with independent professional biography pages; round", "1"].join(" ");
  const task = nextAdaptiveDiscoveryTask(old, 24);
  assert.equal(task.query, expected);
  assert.equal(task.key, createHash("sha256").update(JSON.stringify([
    "ai98-adaptive-discovery-v1", LEGACY_CAMPAIGN_PLAN_VERSION, 24, expected,
  ])).digest("hex"));
  const f = fixture();
  f.params.campaign = old;
  const result = await maybeAppendAdaptiveDiscoveryTask(f.tx, f.params);
  assert.equal(result.appended, true);
  assert.equal(f.records[0].query, expected);
  assert.equal(f.records[0].taskKey, task.key);
});
