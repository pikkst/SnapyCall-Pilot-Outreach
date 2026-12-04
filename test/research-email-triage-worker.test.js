import test from "node:test";
import assert from "node:assert/strict";
import { approveEmailTriage, claimEmailTriageObservation,
  finishEmailTriageObservation, stopEmailTriage, emailTriageSummary,
  tickEmailTriage } from "../server/research-email-triage-worker.js";

const campaignId = "cmabcdefghijklmnopqrstu";
const workspaceId = "cmabcdefghijklmnopqrstv";
const ownerId = "cmabcdefghijklmnopqrstw";
const observationId = "cmabcdefghijklmnopqrstx";
const scope = { campaignId, workspaceId, ownerId };
const now = new Date("2026-11-17T12:00:00.000Z");
const expires = new Date("2026-11-18T12:00:00.000Z");
const digest = "a".repeat(64);

function fixture({ status = "RUNNING", discovery = "COMPLETED",
  observed = 5, checking = 0, inspected = 0, expired = false,
  revoked = false, stale = false, prior = false,
  sourceUrl = "https://experts.example.org/ada", sourceUrls = null,
  sourceEntries = null, fullStatus = "DISCOVERY", fullRun = true } = {}) {
  const events = [];
  const tx = {
    $queryRaw: async (parts) => {
      const query = parts.join(" ");
      if (query.includes('FROM "PartnerMembership"')) return revoked ?
        [{ revokedAt: now }] : [{ revokedAt: null }];
      if (query.includes('FROM "ResearchCampaign"')) return [{
        id: campaignId, status: discovery,
        emailTriageStatus: prior ? "RUNNING" : status,
        emailTriageMaxPages: 5,
        emailTriageExpiresAt: expired ? new Date(0) : expires,
      }];
      if (query.includes('FROM "ResearchCampaignObservation"')) {
        events.push("observation-locked");
        return [{ id: observationId }];
      }
      throw new Error("Unexpected query: " + query);
    },
    researchCampaign: {
      update: async ({ data }) => { events.push("campaign-" + data.emailTriageStatus);
        return data; },
    },
    researchFullRun: {
      findUnique: async () => {
        events.push("full-run-read");
        return fullRun
          ? { status: fullStatus, workspaceId, ownerId }
          : null;
      },
    },
    researchCampaignObservation: {
      findMany: async () => sourceEntries ?? (sourceUrls ??
        Array.from({ length: observed }, (_, i) => sourceUrl + "/" + i))
        .map(citationUrl => ({ citationUrl })),
      count: async ({ where }) => {
        if (where.emailTriageStatus === "CHECKING" &&
            where.emailTriageLeaseUntil) return stale ? 1 : 0;
        if (where.emailTriageStatus === "CHECKING") return checking;
        if (where.emailTriageStatus?.not === "UNCHECKED") return inspected;
        return observed;
      },
      updateMany: async ({ data }) => {
        events.push("observation-" + data.emailTriageStatus);
        if (data.emailTriageStatus === "REVIEW_REQUIRED") {
          assert.equal(data.emailTriageEmail, "ada@example.org");
          assert.equal(data.emailTriageDigest, digest);
        } else if (data.emailTriageStatus !== "CHECKING") {
          assert.equal(data.emailTriageEmail, null);
          assert.equal(data.emailTriageDigest, null);
        }
        return { count: 1 };
      },
    },
    auditEvent: { create: async ({ data }) => {
      events.push(data.action);
      assert.equal(JSON.stringify(data.metadata).includes("ada@"), false);
      assert.equal(data.metadata.sendingEnabled, false);
    } },
  };
  return { db: { $transaction: async fn => fn(tx) }, events };
}

test("approval is explicit, bounded and uses no provider", async () => {
  const { db, events } = fixture({ status: "IDLE" });
  const result = await approveEmailTriage(db, {
    ...scope, maxPages: 5, confirmPublicInspection: true,
  }, { now: () => now });
  assert.equal(result.status, 201);
  assert.equal(result.providerCallsAuthorized, false);
  assert.ok(events.includes("campaign-RUNNING"));
  assert.ok(events.includes("research.campaign.email-triage.approved"));
});

// A full-run controller reads the charter stage before this transaction, so
// the approval must re-prove it under the campaign row lock.
test("full-run initiated approval re-proves the charter stage under the lock", async () => {
  const { db, events } = fixture({ status: "IDLE", fullStatus: "DISCOVERY" });
  const result = await approveEmailTriage(db, {
    ...scope, maxPages: 5, confirmPublicInspection: true,
  }, { now: () => now, requireFullRunStage: "DISCOVERY" });
  assert.equal(result.code, "EMAIL_TRIAGE_APPROVED");
  assert.ok(events.includes("full-run-read"));
  assert.ok(events.includes("campaign-RUNNING"));
});

for (const fullStatus of ["NEEDS_REVIEW", "STOPPED", "PARTIAL",
  "EMAIL_TRIAGE", "SOURCE_RUNNING", "READY_FOR_REVIEW"]) {
  test(`full-run initiated approval refuses a ${fullStatus} charter`, async () => {
    const { db, events } = fixture({ status: "IDLE", fullStatus });
    const result = await approveEmailTriage(db, {
      ...scope, maxPages: 5, confirmPublicInspection: true,
    }, { now: () => now, requireFullRunStage: "DISCOVERY" });
    assert.equal(result.status, 409);
    assert.equal(result.code, "FULL_RUN_STAGE_CHANGED");
    assert.equal(events.includes("campaign-RUNNING"), false,
      "no public inspection is authorized");
    assert.equal(events.some(e => e.startsWith("research.")), false,
      "no approval audit event");
  });
}

test("full-run initiated approval refuses a missing charter", async () => {
  const { db, events } = fixture({ status: "IDLE", fullRun: false });
  const result = await approveEmailTriage(db, {
    ...scope, maxPages: 5, confirmPublicInspection: true,
  }, { now: () => now, requireFullRunStage: "DISCOVERY" });
  assert.equal(result.code, "FULL_RUN_NOT_FOUND");
  assert.equal(events.includes("campaign-RUNNING"), false);
});

test("owner initiated approval keeps its existing contract and reads no charter", async () => {
  const { db, events } = fixture({ status: "IDLE", fullStatus: "NEEDS_REVIEW" });
  const result = await approveEmailTriage(db, {
    ...scope, maxPages: 5, confirmPublicInspection: true,
  }, { now: () => now });
  assert.equal(result.code, "EMAIL_TRIAGE_APPROVED");
  assert.equal(events.includes("full-run-read"), false);
});

test("a non-string full-run stage requirement is rejected", async () => {
  const { db } = fixture({ status: "IDLE" });
  await assert.rejects(() => approveEmailTriage(db, {
    ...scope, maxPages: 5, confirmPublicInspection: true,
  }, { now: () => now, requireFullRunStage: true }), { name: "TypeError" });
});

test("no auth, nonterminal campaign and repeated approval are rejected", async () => {
  for (const [options, code] of [
    [{ revoked: true, status: "IDLE" }, "WORKSPACE_ACCESS_REVOKED"],
    [{ discovery: "RUNNING", status: "IDLE" }, "DISCOVERY_NOT_TERMINAL"],
    [{ prior: true, status: "IDLE" }, "EMAIL_TRIAGE_APPROVAL_IMMUTABLE"],
    [{ observed: 6, status: "IDLE" }, "EMAIL_TRIAGE_PAGE_CAP_EXCEEDED"],
  ]) {
    const { db, events } = fixture(options);
    const outcome = await approveEmailTriage(db, {
      ...scope, maxPages: 5, confirmPublicInspection: true,
    }, { now: () => now });
    assert.equal(outcome.code, code);
    assert.equal(events.some(e => e === "campaign-RUNNING"), false);
  }
  const { db } = fixture();
  await assert.rejects(() => approveEmailTriage(db, {
    ...scope, maxPages: 251, confirmPublicInspection: true,
  }), TypeError);
});

test("all-opaque Gemini citations cannot authorize a misleading email triage batch", async () => {
  const { db, events } = fixture({
    status: "IDLE", observed: 233,
    sourceUrl: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/opaque",
  });
  const result = await approveEmailTriage(db, {
    ...scope, maxPages: 233, confirmPublicInspection: true,
  }, { now: () => now });
  assert.equal(result.status, 409);
  assert.equal(result.code, "EMAIL_TRIAGE_DIRECT_SOURCE_REQUIRED");
  assert.equal(result.inspectableObservations, 0);
  assert.equal(result.availableObservations, 233);
  assert.equal(events.includes("campaign-RUNNING"), false);
  assert.equal(events.includes("research.campaign.email-triage.approved"), false);
});

test("mixed direct and opaque citations cannot consume one-shot triage approval", async () => {
  const direct = "https://experts.example.org/ada";
  const opaque = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/opaque";
  const { db, events } = fixture({
    status: "IDLE", observed: 3, sourceUrls: [direct, opaque, direct],
  });
  const result = await approveEmailTriage(db, {
    ...scope, maxPages: 3, confirmPublicInspection: true,
  }, { now: () => now });
  assert.equal(result.status, 409);
  assert.equal(result.code, "EMAIL_TRIAGE_DIRECT_SOURCE_REQUIRED");
  assert.equal(result.availableObservations, 3);
  assert.equal(result.inspectableObservations, 2);
  assert.equal(events.includes("campaign-RUNNING"), false);
  assert.equal(events.includes("research.campaign.email-triage.approved"), false);
});

test("all provenance-bound resolved profiles may authorize separate triage", async () => {
  const { db, events } = fixture({ status: "IDLE", observed: 2,
    sourceEntries: [0, 1].map(i => ({
      citationUrl: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/ABCDEFGH" + i,
      groundingStatus: "SOURCE_HINT",
      groundingProvenance: "GOOGLE_GROUNDING_LOCATION_HEADER",
      groundingResolvedUrl: "https://experts.example.org/" + i,
    })),
  });
  const result = await approveEmailTriage(db, {
    ...scope, maxPages: 2, confirmPublicInspection: true,
  }, { now: () => now });
  assert.equal(result.code, "EMAIL_TRIAGE_APPROVED");
  assert.ok(events.includes("research.campaign.email-triage.approved"));
});

test("one unresolved or untrusted source never consumes triage approval", async () => {
  const valid = {
    citationUrl: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/ABCDEFGH1",
    groundingStatus: "SOURCE_HINT",
    groundingProvenance: "GOOGLE_GROUNDING_LOCATION_HEADER",
    groundingResolvedUrl: "https://experts.example.org/ada",
  };
  for (const invalid of [{ ...valid, groundingStatus: "UNRESOLVED" },
    { ...valid, groundingProvenance: "MODEL_GENERATED_URL" }]) {
    const { db, events } = fixture({
      status: "IDLE", observed: 2, sourceEntries: [valid, invalid],
    });
    const res = await approveEmailTriage(db, {
      ...scope, maxPages: 2, confirmPublicInspection: true,
    }, { now: () => now });
    assert.equal(res.code, "EMAIL_TRIAGE_DIRECT_SOURCE_REQUIRED");
    assert.equal(res.inspectableObservations, 1);
    assert.equal(events.includes("campaign-RUNNING"), false);
  }
});

test("shared resolved destination blocks one-shot public-email approval", async () => {
  const common = "https://experts.example.org/team";
  const entries = [0, 1].map(i => ({
    citationUrl: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/ABCDEFGH" + i,
    groundingStatus: "SOURCE_HINT",
    groundingProvenance: "GOOGLE_GROUNDING_LOCATION_HEADER",
    groundingResolvedUrl: common,
  }));
  const { db, events } = fixture({ status: "IDLE", observed: 2,
    sourceEntries: entries });
  const result = await approveEmailTriage(db, {
    ...scope, maxPages: 2, confirmPublicInspection: true,
  }, { now: () => now });
  assert.equal(result.code, "EMAIL_TRIAGE_SHARED_SOURCE_REVIEW_REQUIRED");
  assert.equal(result.uniqueSources, 1);
  assert.equal(events.includes("campaign-RUNNING"), false);
});

test("claim persists a lease and never makes a billable call", async () => {
  const { db, events } = fixture();
  const claim = await claimEmailTriageObservation(db, scope, { now: () => now });
  assert.equal(claim.status, "CLAIMED");
  assert.equal(claim.observationId, observationId);
  assert.equal(claim.leaseUntil.getTime(), now.getTime() + 60_000);
  assert.deepEqual(events, ["observation-locked", "observation-CHECKING"]);
});

test("active or expired lease cannot be automatically replayed", async () => {
  const active = await claimEmailTriageObservation(fixture({ checking: 1 }).db,
    scope, { now: () => now });
  assert.equal(active.status, "IN_FLIGHT");
  const { db, events } = fixture({ checking: 1, stale: true });
  const blocked = await claimEmailTriageObservation(db, scope, { now: () => now });
  assert.equal(blocked.status, "LEASE_REVIEW_REQUIRED");
  assert.ok(events.includes("campaign-PAUSED"));
  assert.equal(events.includes("observation-CHECKING"), false);
});

// A lease kept by a pause must still become reviewable once it expires.
// Reporting it is the only thing this path may do while paused.
test("an expired lease on a paused campaign surfaces review without any write", async () => {
  const { db, events } = fixture({ status: "PAUSED", checking: 1, stale: true });
  const result = await claimEmailTriageObservation(db, scope, { now: () => now });
  assert.equal(result.status, "LEASE_REVIEW_REQUIRED");
  assert.deepEqual(events, [],
    "no campaign write, no new claim, no inspection result");
});

test("a paused campaign never authorizes a new inspection", async () => {
  for (const [name, options] of [
    ["a live lease", { checking: 1, stale: false }],
    ["no lease at all", { checking: 0, stale: false }],
  ]) {
    const { db, events } = fixture({ status: "PAUSED", ...options });
    const result = await claimEmailTriageObservation(db, scope, { now: () => now });
    assert.equal(result.status, "NOT_RUNNING", name);
    assert.deepEqual(events, [], name);
  }
});

// Reconciliation is scoped to PAUSED. An idle or finished campaign is not
// awaiting review, so it keeps its existing refusal.
for (const status of ["IDLE", "COMPLETED"]) {
  test(`a ${status} campaign with a stale lease still reports NOT_RUNNING`, async () => {
    const { db, events } = fixture({ status, checking: 1, stale: true });
    const result = await claimEmailTriageObservation(db, scope, { now: () => now });
    assert.equal(result.status, "NOT_RUNNING");
    assert.deepEqual(events, []);
  });
}

function tickSelectionDb({ running = null, paused = null } = {}) {
  const selected = [];
  const db = {
    researchCampaign: { findFirst: async ({ where }) => {
      selected.push(where.emailTriageStatus);
      if (where.emailTriageStatus === "RUNNING") return running;
      assert.deepEqual(where.observations.some.emailTriageStatus, "CHECKING");
      assert.ok(where.observations.some.emailTriageLeaseUntil.lte instanceof Date);
      return paused;
    } },
    $transaction: async fn => fn({
      $queryRaw: async parts => {
        const sql = parts.join(" ");
        if (sql.includes("PartnerMembership")) return [{ revokedAt: null }];
        if (sql.includes('FROM "ResearchCampaign"')) return [{
          id: campaignId, emailTriageStatus: "PAUSED",
          emailTriageExpiresAt: expires, emailTriageMaxPages: 5,
        }];
        throw new Error("Unexpected SQL: " + sql);
      },
      researchCampaignObservation: { count: async () => 1 },
    }),
  };
  return { db, selected };
}

// Without this the lease R5 preserves is unreachable: the claim path is only
// ever pointed at a RUNNING campaign.
test("the worker reaches an expired lease on a paused campaign", async () => {
  const { db, selected } = tickSelectionDb({
    paused: { id: campaignId, workspaceId, ownerId } });
  const result = await tickEmailTriage(db, { now: () => now,
    inspect: () => { throw new Error("NO_INSPECTION_WHILE_PAUSED"); } });
  assert.equal(result.status, "LEASE_REVIEW_REQUIRED");
  assert.deepEqual(selected, ["RUNNING", "PAUSED"]);
});

test("an unresolved paused lease never starves an authorized campaign", async () => {
  const { db, selected } = tickSelectionDb({
    running: { id: campaignId, workspaceId, ownerId },
    paused: { id: campaignId, workspaceId, ownerId } });
  await tickEmailTriage(db, { now: () => now, inspect: async () => ({}) });
  assert.deepEqual(selected, ["RUNNING"],
    "authorized selection is unchanged and keeps strict priority");
});

test("no running campaign and no stale paused lease stays idle", async () => {
  const { db, selected } = tickSelectionDb();
  const result = await tickEmailTriage(db, { now: () => now,
    inspect: () => { throw new Error("NO_INSPECTION_WHEN_IDLE"); } });
  assert.equal(result.status, "IDLE");
  assert.deepEqual(selected, ["RUNNING", "PAUSED"]);
});

test("expired authorization pauses before inspecting any new source", async () => {
  const { db, events } = fixture({ expired: true });
  const result = await claimEmailTriageObservation(db, scope, { now: () => now });
  assert.equal(result.status, "EXPIRED");
  assert.deepEqual(events, ["campaign-PAUSED"]);
});

test("named email is persisted only as REVIEW_REQUIRED evidence", async () => {
  const { db, events } = fixture();
  const result = await finishEmailTriageObservation(db, {
    ...scope, observationId, token: "lease-token-for-test",
    status: "CLAIMED", leaseUntil: expires,
  }, { code: "NAMED_EMAIL_EVIDENCE_REVIEW_REQUIRED",
    observedEmail: "ada@example.org", evidenceDigest: digest },
  { now: () => now });
  assert.equal(result.status, "REVIEW_REQUIRED");
  assert.ok(events.includes("observation-REVIEW_REQUIRED"));
  assert.equal(events.includes("candidate-create"), false);
});

test("no email, shared source and lookup failure never create email contacts", async () => {
  for (const [code, expected] of [
    ["ADDRESS_AMBIGUOUS_OR_NOT_PUBLISHED", "NO_EMAIL"],
    ["SHARED_SOURCE_REQUIRES_REVIEW", "BLOCKED"],
    ["PROFILE_INSPECTION_UNAVAILABLE", "BLOCKED"],
  ]) {
    const { db, events } = fixture();
    const result = await finishEmailTriageObservation(db, {
      ...scope, observationId, token: "lease-token-for-test",
      status: "CLAIMED",
    }, { code }, { now: () => now });
    assert.equal(result.status, expected);
    assert.equal(events.includes("candidate-create"), false);
  }
});

test("owner stop is idempotent and prevents future claims", async () => {
  const { db, events } = fixture();
  const result = await stopEmailTriage(db, scope);
  assert.equal(result.code, "EMAIL_TRIAGE_STOPPED");
  assert.ok(events.includes("campaign-PAUSED"));
  const second = await stopEmailTriage(fixture({ status: "PAUSED" }).db, scope);
  assert.equal(second.code, "EMAIL_TRIAGE_NOT_RUNNING");
});

test("worker tick invokes only the preexisting bounded profile inspector", async () => {
  const events = [];
  const db = {
    researchCampaign: { findFirst: async () => ({
      id: campaignId, workspaceId, ownerId,
    }) },
    $transaction: async fn => fn({
      $queryRaw: async parts => {
        const sql = parts.join(" ");
        if (sql.includes("PartnerMembership")) return [{ revokedAt: null }];
        if (sql.includes('FROM "ResearchCampaign"')) return [{
          id: campaignId, emailTriageStatus: "RUNNING",
          emailTriageExpiresAt: expires, emailTriageMaxPages: 5,
        }];
        if (sql.includes('FROM "ResearchCampaignObservation"')) return [{ id: observationId }];
        throw new Error("Unexpected SQL");
      },
      researchCampaignObservation: {
        count: async () => 0,
        updateMany: async ({ data }) => {
          events.push("write-" + data.emailTriageStatus);
          return { count: 1 };
        },
      },
      auditEvent: { create: async () => events.push("audit") },
    }),
  };
  const result = await tickEmailTriage(db, {
    now: () => now,
    inspect: async (_db, args) => {
      events.push("inspected");
      assert.equal(args.observationId, observationId);
      return { code: "ADDRESS_AMBIGUOUS_OR_NOT_PUBLISHED" };
    },
  });
  assert.equal(result.status, "NO_EMAIL");
  assert.deepEqual(events, ["write-CHECKING", "inspected", "write-NO_EMAIL", "audit"]);
});

test("summary reports independently verified observations, not email contacts", () => {
  const result = emailTriageSummary({
    emailTriageStatus: "COMPLETED", emailTriageMaxPages: 10,
    emailTriageExpiresAt: expires,
  }, [
    { emailTriageStatus: "REVIEW_REQUIRED", _count: { id: 4 } },
    { emailTriageStatus: "NO_EMAIL", _count: { id: 5 } },
    { emailTriageStatus: "BLOCKED", _count: { id: 1 } },
  ]);
  assert.equal(result.reviewRequired, 4);
  assert.equal(result.contactsCreated, 0);
  assert.equal(result.providerCalls, 0);
  assert.equal(result.sendingEnabled, false);
});

test("explicit partial approval processes only uniquely inspectable sources", async () => {
  const sources = [
    { id: "cmabcdefghijklmnopqrs11", citationUrl: "https://experts.example.org/team" },
    { id: "cmabcdefghijklmnopqrs12", citationUrl: "https://experts.example.org/team" },
    { id: "cmabcdefghijklmnopqrs13", citationUrl: "https://experts.example.org/ada" },
    { id: "cmabcdefghijklmnopqrs14", citationUrl:
      "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abcdefgh" },
  ];
  const strict = fixture({ status: "IDLE", observed: 4, sourceEntries: sources });
  const rejected = await approveEmailTriage(strict.db, {
    ...scope, maxPages: 4, confirmPublicInspection: true,
  }, { now: () => now });
  assert.equal(rejected.status, 409);
  assert.equal(rejected.eligibleSubsetObservations, 1);
  assert.equal(strict.events.includes("observation-BLOCKED"), false);
  const partial = fixture({ status: "IDLE", observed: 4, sourceEntries: sources });
  const approved = await approveEmailTriage(partial.db, {
    ...scope, maxPages: 4, confirmPublicInspection: true,
    confirmSkipUninspectable: true,
  }, { now: () => now });
  assert.equal(approved.status, 201);
  assert.equal(approved.eligibleSources, 1);
  assert.equal(approved.excludedSources, 3);
  assert.equal(partial.events.filter(e => e === "observation-BLOCKED").length, 3);
  assert.equal(partial.events.includes("campaign-RUNNING"), true);
});

test("partial approval rejects zero safe sources even with explicit skip consent", async () => {
  const shared = [
    { id: "cmabcdefghijklmnopqrs11", citationUrl: "https://experts.example.org/team" },
    { id: "cmabcdefghijklmnopqrs12", citationUrl: "https://experts.example.org/team" },
  ];
  const { db, events } = fixture({ status: "IDLE", observed: 2, sourceEntries: shared });
  const result = await approveEmailTriage(db, {
    ...scope, maxPages: 2, confirmPublicInspection: true,
    confirmSkipUninspectable: true,
  }, { now: () => now });
  assert.equal(result.code, "EMAIL_TRIAGE_SHARED_SOURCE_REVIEW_REQUIRED");
  assert.equal(events.includes("campaign-RUNNING"), false);
  assert.equal(events.includes("observation-BLOCKED"), false);
});
