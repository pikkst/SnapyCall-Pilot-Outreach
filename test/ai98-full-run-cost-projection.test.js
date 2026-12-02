import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { projectFullRunCost } from "../server/research-run-progress.js";
import { MAX_SOURCE_CYCLES } from "../server/research-person-source-cycles.js";

const scope = { campaignId: "csyntheticcampaign1", workspaceId: "csyntheticworkspace1",
  ownerId: "csyntheticowner1", provider: "gemini", model: "gemini-3-flash-preview",
  priceVersion: "synthetic-frozen-tariff" };
const fullRun = { ...scope, maxDiscoveryCalls: 10, maxSourceCalls: 20,
  maxDiscoveryWorstCaseCents: 30, maxSourceWorstCaseCents: 60,
  maxTotalWorstCaseCents: 90 };
const discoveryRun = { ...scope, maxTasks: 10, startedTasks: 10,
  maxWorstCaseCents: 30, committedWorstCaseCents: 30 };
const source = (startedCalls, committedWorstCaseCents, maxCalls = 20, maxWorstCaseCents = 60) =>
  ({ ...scope, startedCalls, committedWorstCaseCents, maxCalls, maxWorstCaseCents });
const inputs = { fullRun, discoveryRun, sourceApproval: source(20, 60), sourceCycles: [] };
const expected = (sourceCommittedCents) => ({ discoveryCommittedCents: 30,
  sourceCommittedCents, totalCommittedCents: 30 + sourceCommittedCents,
  approvedMaximumCents: 90, complete: true });

test("full-run cost: legacy, pre-source, Run 3 and distinct persisted commitments", () => {
  assert.equal(projectFullRunCost({ ...inputs, fullRun: null }), null);
  assert.deepEqual(projectFullRunCost({ ...inputs, sourceApproval: null,
    sourceApprovalAbsentIsZero: true }), expected(0));
  assert.deepEqual(projectFullRunCost(inputs), expected(60));
  assert.deepEqual(projectFullRunCost({ ...inputs, sourceApproval: source(2, 5) }), expected(5),
    "Persisted cents, not a reconstruction from count or today's tariff");
  assert.deepEqual(projectFullRunCost({ ...inputs, sourceApproval: source(2, 6),
    sourceCycles: [{ ...source(2, 7), cycleIndex: 1 }, { ...source(3, 8), cycleIndex: 2 }] }), expected(21));
});

test("full-run cost: complete supported cycle range and truncation detection", () => {
  const sourceCycles = Array.from({ length: MAX_SOURCE_CYCLES }, (_, i) =>
    ({ ...source(1, 3, 1, 3), cycleIndex: i + 1 }));
  const base = { ...inputs, sourceApproval: source(1, 3, 1, 3), sourceCycles };
  assert.deepEqual(projectFullRunCost(base), expected(33));
  assert.equal(projectFullRunCost({ ...base,
    sourceCycles: [...sourceCycles, { ...source(1, 3, 1, 3), cycleIndex: MAX_SOURCE_CYCLES + 1 }] }).complete, false);
  assert.equal(projectFullRunCost({ ...base, sourceCycles: sourceCycles.slice(1) }).complete, false);
  assert.equal(projectFullRunCost({ ...base, sourceCycles: [sourceCycles[0], sourceCycles[0]] }).complete, false);
});

test("full-run cost: inconsistent, missing, foreign, malformed and overflowing counters fail closed", () => {
  for (const candidate of [
    { ...inputs, discoveryRun: null },
    { ...inputs, sourceApproval: null },
    { ...inputs, sourceApproval: undefined, sourceApprovalAbsentIsZero: true },
    { ...inputs, sourceApproval: false, sourceApprovalAbsentIsZero: true },
    { ...inputs, sourceApproval: [], sourceApprovalAbsentIsZero: true },
    { ...inputs, fullRun: { ...fullRun, ownerId: undefined } },
    { ...inputs, sourceApproval: null, sourceApprovalAbsentIsZero: true,
      sourceCycles: [{ ...source(1, 3), cycleIndex: 1 }] },
    { ...inputs, sourceCycles: undefined },
    { ...inputs, discoveryRun: { ...discoveryRun, committedWorstCaseCents: undefined } },
    { ...inputs, discoveryRun: { ...discoveryRun, committedWorstCaseCents: "30" } },
    { ...inputs, discoveryRun: { ...discoveryRun, committedWorstCaseCents: -1 } },
    { ...inputs, discoveryRun: { ...discoveryRun, committedWorstCaseCents: 31 } },
    { ...inputs, discoveryRun: { ...discoveryRun, maxWorstCaseCents: 31 } },
    { ...inputs, fullRun: { ...fullRun, maxTotalWorstCaseCents: 91 } },
    { ...inputs, fullRun: { ...fullRun, maxSourceWorstCaseCents: null } },
    { ...inputs, sourceApproval: source(0, 3) },
    { ...inputs, sourceApproval: source(1, 0) },
    { ...inputs, sourceApproval: source(21, 60) },
    { ...inputs, sourceApproval: source(20, 61) },
    { ...inputs, sourceCycles: [{ ...source(1, 3), cycleIndex: 1 }] },
    { ...inputs, sourceApproval: { ...inputs.sourceApproval, ownerId: "foreign" } },
    { ...inputs, sourceApproval: { ...inputs.sourceApproval, priceVersion: "other" } },
    { ...inputs, sourceApproval: source(1, Number.MAX_SAFE_INTEGER + 1) },
  ]) {
    const result = projectFullRunCost(candidate);
    assert.equal(result.complete, false);
    assert.equal(result.totalCommittedCents, null);
    assert.equal(result.discoveryCommittedCents, null);
    assert.equal(result.sourceCommittedCents, null);
  }
});

test("full-run UI does not relabel discovery-only commitment as a complete full-run cost", () => {
  const ui = readFileSync(new URL("../web/main.tsx", import.meta.url), "utf8");
  assert.match(ui, /fullRunCost\?: FullRunCostProjection/);
  assert.match(ui, /fullRunCost\.totalCommittedCents \/ 100/);
  assert.match(ui, /Committed ceiling unavailable/);
  assert.match(ui, /Conservative commitments, not provider charges/);
  assert.match(ui, /campaignRunApproval\.run\.committedWorstCaseCents \/ 100/);
});
