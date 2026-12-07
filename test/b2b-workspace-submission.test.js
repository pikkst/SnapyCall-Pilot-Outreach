// AI99 B2B workspace — the search submission lifecycle, end to end.
//
// WHAT WENT WRONG, AND WHY THIS FILE EXISTS.
//
// First defect: the workspace kept its pending idempotency key after a failed
// submission and did not tie it to anything. A partner whose search failed, who
// then edited the search box and submitted again, sent the OLD key with the NEW
// query. The server binds a key to the query digest it first saw, so it answered
// `409 B2B_IDEMPOTENCY_CONFLICT` — for a search the partner had every right to
// run, and with no way to clear it short of reloading the page.
//
// Second defect, found in review of the first fix: binding the key to its query
// in ONE slot was still not enough. A partner who tried A, then B, then returned
// to A found A's key overwritten by B's, minted a third key for A and opened a
// DUPLICATE campaign for a search that already had one. The workspace now keeps
// a bounded set of (query, key) pairs.
//
// HOW THIS IS TESTED. Not by reading the component's source, and not by handing
// each step a snapshot of state the component would no longer be holding. Each
// test below opens a `workspaceSession` that owns ONE mutable pending value —
// the component's ref — and every submission reads and writes that same value in
// order. A test cannot accidentally revive state the real component has already
// replaced, which is exactly how the first version of this file came to assert a
// behaviour the component did not have.
//
// The backend is real: `normalizeB2bCampaignRequest` and
// `createOrFindB2bCampaign` over an in-memory transaction with the real unique
// key. So "a changed query no longer conflicts" is asserted against the code
// that produces the conflict, not against a mock of it.
import test from "node:test";
import assert from "node:assert/strict";
import {
  B2B_NO_PENDING_SUBMISSIONS,
  MAX_B2B_PENDING_SUBMISSIONS,
  b2bForgetSubmission,
  b2bQueryComparison,
  b2bRememberSubmission,
  b2bSubmissionKey,
} from "../src/b2b-workspace.js";
import {
  B2bCampaignRequestError,
  createOrFindB2bCampaign,
  normalizeB2bCampaignRequest,
} from "../server/b2b-organization-campaign.js";

const WORKSPACE = "cb2bworkspace00001";
const OTHER_WORKSPACE = "cb2bworkspace00002";
const OWNER = "cb2bowner00000001";

/**
 * The real campaign create path over an in-memory store.
 *
 * The store is keyed exactly as the database's unique key is —
 * (workspaceId, ownerId, idempotencyKey) — so `createOrFindB2bCampaign` takes
 * the same branches it takes against PostgreSQL, including the conflict branch
 * this regression is about. The PostgreSQL behaviour itself is proved in
 * b2b-organization-persistence.postgres.integration.test.js.
 */
function campaignBackend() {
  const rows = new Map();
  const audits = [];
  let nextId = 0;
  const unique = (workspaceId, ownerId, idempotencyKey) =>
    [workspaceId, ownerId, idempotencyKey].join("\u0000");
  const tx = {
    $queryRaw: async () => [{ id: WORKSPACE }],
    b2bDiscoveryCampaign: {
      findUnique: async ({ where }) => {
        const key = where.workspaceId_ownerId_idempotencyKey;
        return rows.get(unique(key.workspaceId, key.ownerId, key.idempotencyKey)) ?? null;
      },
      create: async ({ data }) => {
        const campaign = { id: "cb2bcampaign0000" + (++nextId), ...data };
        rows.set(unique(data.workspaceId, data.ownerId, data.idempotencyKey), campaign);
        return campaign;
      },
    },
    auditEvent: { create: async ({ data }) => { audits.push(data); } },
  };
  return { tx, audits, campaigns: () => [...rows.values()] };
}

/**
 * One workspace as the partner experiences it: a single pending value that every
 * submission in sequence reads and updates, exactly as the component's ref does.
 *
 * `switchWorkspace` performs what the component's `workspaceId` effect performs,
 * so a test can show that a switch really does strand the previous tenant's
 * keys rather than asserting it about a variable the component does not use.
 */
function workspaceSession(backend, workspaceId = WORKSPACE, prefix = "b2b-idem-key") {
  let pending = B2B_NO_PENDING_SUBMISSIONS;
  let issued = 0;
  // The prefix marks which session minted a key, so a key that crossed a
  // workspace boundary would be visible in the stored row rather than inferred.
  const mint = () => prefix + "-" + String(++issued).padStart(4, "0");

  async function submit(query, { fails = false } = {}) {
    const submission = b2bSubmissionKey(pending, query, mint);
    // Remembered BEFORE the request, so a failure that never returns a response
    // still leaves the key bound to the query it was sent with.
    pending = b2bRememberSubmission(pending, submission);
    const body = { query, idempotencyKey: submission.key };
    const outcome = { submission, body, result: null, error: null };
    try {
      const request = normalizeB2bCampaignRequest(body);
      const result = await createOrFindB2bCampaign(backend.tx, {
        workspaceId, ownerId: OWNER, request,
      });
      if (result.conflict) {
        // Faithful to the route: 409 with this code. The component treats it as
        // any other failed submission.
        const conflict = new Error(
          "That idempotency key was already used for a different search");
        conflict.code = "B2B_IDEMPOTENCY_CONFLICT";
        conflict.status = 409;
        throw conflict;
      }
      if (fails) {
        // Reached the server and created the campaign, then failed downstream:
        // the exact case the pending key exists for.
        const failure = new Error("Company discovery unavailable");
        failure.code = "B2B_RUN_FAILED";
        throw failure;
      }
      // Success forgets this query's key, and only this query's.
      pending = b2bForgetSubmission(pending, submission);
      outcome.result = result;
    } catch (error) {
      outcome.error = error;
    }
    return outcome;
  }

  return {
    submit,
    switchWorkspace: () => { pending = B2B_NO_PENDING_SUBMISSIONS; },
    pending: () => pending,
    minted: () => issued,
  };
}

// --------------------------------------------------------------------------
// Test A — the original regression.
test("AI99 b2b submission: a changed query gets a new key and no conflict", async () => {
  const backend = campaignBackend();
  const session = workspaceSession(backend);

  // 1. Query A, which fails after the campaign was created.
  const first = await session.submit("Fixture Holdings", { fails: true });
  assert.equal(first.body.query, "Fixture Holdings");
  assert.equal(first.body.idempotencyKey, "b2b-idem-key-0001");
  assert.equal(first.error.code, "B2B_RUN_FAILED");
  // The key survives the failure, bound to query A.
  assert.deepEqual([...session.pending()],
    [{ key: "b2b-idem-key-0001", comparison: "fixture holdings" }]);
  assert.equal(backend.campaigns().length, 1);

  // 2. The partner edits the search box and submits query B.
  const second = await session.submit("Other Industries");

  // A NEW key, and the request carries query B with it.
  assert.equal(second.submission.reused, false);
  assert.equal(second.body.idempotencyKey, "b2b-idem-key-0002");
  assert.equal(second.body.query, "Other Industries");
  assert.notEqual(second.body.idempotencyKey, first.body.idempotencyKey);

  // And the point of the whole fix: the server does not refuse it. Before the
  // correction this assertion failed with B2B_IDEMPOTENCY_CONFLICT.
  assert.equal(second.error, null, second.error && second.error.code);
  assert.equal(second.result.created, true);
  assert.equal(second.result.campaign.queryText, "Other Industries");

  // Two campaigns, one per logical query, and the first row was not rewritten.
  const campaigns = backend.campaigns();
  assert.equal(campaigns.length, 2);
  assert.deepEqual(campaigns.map(row => row.queryText).sort(),
    ["Fixture Holdings", "Other Industries"]);
  assert.equal(new Set(campaigns.map(row => row.queryDigest)).size, 2);

  // B succeeded, so B is forgotten. A is still unresolved, so A's key is kept:
  // forgetting one query must not forget another.
  assert.deepEqual([...session.pending()],
    [{ key: "b2b-idem-key-0001", comparison: "fixture holdings" }]);
});

// --------------------------------------------------------------------------
// Test B — the behaviour the pending key exists for, still intact.
test("AI99 b2b submission: retrying the same query reuses the original key", async () => {
  const backend = campaignBackend();
  const session = workspaceSession(backend);

  const first = await session.submit("Fixture Holdings", { fails: true });
  assert.equal(first.body.idempotencyKey, "b2b-idem-key-0001");
  assert.equal(backend.campaigns().length, 1);

  // Retried without changing the query's logical value.
  const retry = await session.submit("Fixture Holdings");
  assert.equal(retry.submission.reused, true);
  assert.equal(retry.body.idempotencyKey, "b2b-idem-key-0001");
  assert.equal(session.minted(), 1, "a reused submission must not consume a new key");

  // The same campaign, found rather than created: no second bounded run.
  assert.equal(retry.error, null);
  assert.equal(retry.result.created, false);
  assert.equal(retry.result.campaign.id, "cb2bcampaign00001");
  assert.equal(backend.campaigns().length, 1);
  // Resolved, so nothing is pending.
  assert.deepEqual([...session.pending()], []);
});

// --------------------------------------------------------------------------
// The second defect: the real sequence, with the state the component holds.
test("AI99 b2b submission: A then B then back to A reuses A's key", async () => {
  const backend = campaignBackend();
  const session = workspaceSession(backend);

  const a1 = await session.submit("Fixture Holdings", { fails: true });
  const b = await session.submit("Other Industries", { fails: true });
  assert.equal(a1.body.idempotencyKey, "b2b-idem-key-0001");
  assert.equal(b.body.idempotencyKey, "b2b-idem-key-0002");
  assert.equal(b.submission.reused, false);
  assert.equal(backend.campaigns().length, 2);

  // Back to the first search. The partner's state is whatever the two previous
  // submissions left: this reads it rather than being handed A's old snapshot.
  const a2 = await session.submit("Fixture Holdings");
  assert.equal(a2.submission.reused, true,
    "returning to an earlier query must reuse the key it already has");
  assert.equal(a2.body.idempotencyKey, "b2b-idem-key-0001");
  assert.equal(session.minted(), 2, "no third key may be minted");

  // The decisive assertion: A resolves to the campaign it already had, and no
  // duplicate exists for it.
  assert.equal(a2.error, null);
  assert.equal(a2.result.created, false);
  assert.equal(a2.result.campaign.id, "cb2bcampaign00001");
  assert.equal(backend.campaigns().length, 2);
  assert.equal(
    backend.campaigns().filter(row => row.queryText === "Fixture Holdings").length, 1);

  // A resolved and is forgotten; B is still unresolved and keeps its key.
  assert.deepEqual([...session.pending()],
    [{ key: "b2b-idem-key-0002", comparison: "other industries" }]);
});

test("AI99 b2b submission: a long alternating sequence opens no duplicate", async () => {
  // The same property under the sequence a partner actually produces: a few
  // searches tried in no particular order, each failing, then revisited.
  const backend = campaignBackend();
  const session = workspaceSession(backend);
  const queries = ["Fixture Holdings", "Other Industries", "Third Example Group"];
  for (const query of queries) await session.submit(query, { fails: true });
  for (const query of [...queries].reverse()) await session.submit(query, { fails: true });
  for (const query of queries) await session.submit(query, { fails: true });

  assert.equal(session.minted(), 3, "one key per logical query, however often retried");
  assert.equal(backend.campaigns().length, 3);
  assert.deepEqual(backend.campaigns().map(row => row.queryText).sort(),
    [...queries].sort());

  // Each then resolves to the campaign it already had.
  for (const query of queries) {
    const final = await session.submit(query);
    assert.equal(final.error, null, query);
    assert.equal(final.result.created, false, query);
  }
  assert.equal(backend.campaigns().length, 3);
  assert.deepEqual([...session.pending()], []);
});

test("AI99 b2b submission: the remembered set is bounded and forgets the oldest",
  async () => {
    // It is a correctness aid for a partner retrying a handful of searches, not
    // a ledger, so it is bounded. Past the bound the oldest unresolved search is
    // forgotten, which costs at most one extra campaign for a search nobody has
    // returned to — and never a conflict, which is the property that matters.
    const backend = campaignBackend();
    const session = workspaceSession(backend);
    const queries = Array.from({ length: MAX_B2B_PENDING_SUBMISSIONS + 2 },
      (_, index) => "Fixture Number " + index);
    for (const query of queries) await session.submit(query, { fails: true });
    assert.equal(session.pending().length, MAX_B2B_PENDING_SUBMISSIONS);
    // The most recent are kept, the oldest are gone.
    assert.equal(session.pending()[0].comparison,
      b2bQueryComparison(queries[queries.length - 1]));
    assert.equal(
      session.pending().some(entry => entry.comparison === b2bQueryComparison(queries[0])),
      false);

    // Returning to a forgotten search mints a new key. That creates a second
    // campaign for it — the bounded cost — but it is NOT a conflict, so the
    // partner is never blocked.
    const revisited = await session.submit(queries[0]);
    assert.equal(revisited.submission.reused, false);
    assert.equal(revisited.error, null, "a forgotten key must never cause a 409");
    assert.equal(revisited.result.created, true);
  });

// --------------------------------------------------------------------------
test("AI99 b2b submission: a workspace switch never carries a key across tenants",
  async () => {
    const backend = campaignBackend();
    const session = workspaceSession(backend);
    await session.submit("Fixture Holdings", { fails: true });
    assert.equal(session.pending().length, 1);

    // What the component's workspace effect does: the ref is reset, along with
    // everything else the previous tenant put on screen.
    session.switchWorkspace();
    assert.deepEqual([...session.pending()], []);

    const other = workspaceSession(backend, OTHER_WORKSPACE, "b2b-other-key");
    const inOther = await other.submit("Fixture Holdings");
    assert.equal(inOther.submission.reused, false);
    assert.equal(inOther.error, null);
    assert.equal(inOther.result.created, true);
    assert.equal(inOther.result.campaign.workspaceId, OTHER_WORKSPACE);

    // Each workspace holds its own campaign for the same typed name, under its
    // own idempotency key.
    const campaigns = backend.campaigns();
    assert.equal(campaigns.length, 2);
    assert.deepEqual(campaigns.map(row => row.workspaceId).sort(),
      [WORKSPACE, OTHER_WORKSPACE].sort());
    assert.equal(new Set(campaigns.map(row => row.id)).size, 2);
    // The decisive one: the second workspace sent a key IT minted. A key that
    // had survived the switch would carry the first workspace's prefix here.
    const inOtherRow = campaigns.find(row => row.workspaceId === OTHER_WORKSPACE);
    assert.match(inOtherRow.idempotencyKey, /^b2b-other-key-/);
    const inFirstRow = campaigns.find(row => row.workspaceId === WORKSPACE);
    assert.match(inFirstRow.idempotencyKey, /^b2b-idem-key-/);

    // And the reset is not an alias of live state: resetting one workspace's set
    // cannot empty another's.
    assert.equal(B2B_NO_PENDING_SUBMISSIONS.length, 0);
    assert.equal(Object.isFrozen(B2B_NO_PENDING_SUBMISSIONS), true);
  });

test("AI99 b2b submission: a query with no comparable identity is never reused",
  async () => {
    const backend = campaignBackend();
    const session = workspaceSession(backend);
    const mint = () => "b2b-idem-key-9999";
    // The server refuses these without creating a campaign, so there is nothing
    // for a key to be idempotent about, and reusing one across two queries we
    // cannot even compare would be guessing.
    const pending = [{ key: "b2b-idem-key-0001", comparison: "fixture holdings" }];
    for (const unusable of ["", "   ", "!!!", "...", null, undefined, 42]) {
      assert.equal(b2bQueryComparison(unusable), null, String(unusable));
      const submission = b2bSubmissionKey(pending, unusable, mint);
      assert.equal(submission.reused, false, String(unusable));
      // Not remembered either: the set is unchanged.
      assert.deepEqual([...b2bRememberSubmission(pending, submission)], pending,
        String(unusable));
    }

    // And such a submission really is refused by the request contract.
    assert.throws(() => normalizeB2bCampaignRequest(
      { query: "!!!", idempotencyKey: "b2b-idem-key-0009" }),
    error => error instanceof B2bCampaignRequestError);
    const refused = await session.submit("!!!");
    assert.ok(refused.error instanceof B2bCampaignRequestError);
    assert.equal(backend.campaigns().length, 0);
    assert.deepEqual([...session.pending()], []);
  });

test("AI99 b2b submission: a malformed remembered entry cannot force a key", () => {
  const mint = () => "b2b-idem-key-0002";
  // Anything that is not a well-formed (query, key) pair is ignored rather than
  // trusted, and never kept in the set.
  for (const pending of [
    null, undefined, "b2b-idem-key-0001", 7, {},
    [null], [{ key: "b2b-idem-key-0001" }], [{ comparison: "fixture holdings" }],
    [{ key: 7, comparison: "fixture holdings" }],
    [{ key: "", comparison: "fixture holdings" }],
    [{ key: "b2b-idem-key-0001", comparison: "" }],
    [{ key: "b2b-idem-key-0001", comparison: "something else" }],
  ]) {
    const submission = b2bSubmissionKey(pending, "Fixture Holdings", mint);
    assert.equal(submission.reused, false, JSON.stringify(pending));
    assert.equal(submission.key, "b2b-idem-key-0002");
    const remembered = b2bRememberSubmission(pending, submission);
    assert.equal(remembered.every(entry =>
      typeof entry.key === "string" && entry.key.length > 0 &&
      typeof entry.comparison === "string" && entry.comparison.length > 0), true,
    JSON.stringify(pending));
  }
  // Frozen throughout, so no caller can edit a key after the decision was made.
  const submission = b2bSubmissionKey(null, "Fixture Holdings", mint);
  assert.equal(Object.isFrozen(submission), true);
  assert.equal(Object.isFrozen(b2bRememberSubmission(null, submission)), true);
  assert.equal(Object.isFrozen(b2bForgetSubmission(null, submission)), true);
});

// --------------------------------------------------------------------------
test("AI99 b2b submission: both previous behaviours really did misbehave", async () => {
  // Regression anchors. Each reproduces a lifecycle this file exists to rule
  // out, so if either is restored the tests above fail and these keep explaining
  // why.

  // 1. One key, bound to nothing: the changed query is refused outright.
  const unbound = campaignBackend();
  let oneKeyBoundToNothing = null;
  const submitAsItWas = async query => {
    const idempotencyKey = oneKeyBoundToNothing ?? "b2b-idem-key-0001";
    oneKeyBoundToNothing = idempotencyKey;
    return createOrFindB2bCampaign(unbound.tx, {
      workspaceId: WORKSPACE, ownerId: OWNER,
      request: normalizeB2bCampaignRequest({ query, idempotencyKey }),
    });
  };
  assert.equal((await submitAsItWas("Fixture Holdings")).created, true);
  assert.deepEqual(await submitAsItWas("Other Industries"), { conflict: true });
  assert.equal(unbound.campaigns().length, 1);

  // 2. One slot, bound to its query: A then B then A mints a third key and
  // duplicates A's campaign. No conflict — which is why only a sequence test
  // with real running state could catch it.
  const oneSlot = campaignBackend();
  let slot = null;
  let minted = 0;
  const submitWithOneSlot = async query => {
    const comparison = b2bQueryComparison(query);
    const reuse = slot && slot.comparison === comparison ? slot.key : null;
    const idempotencyKey = reuse ?? "b2b-idem-key-" + String(++minted).padStart(4, "0");
    slot = { key: idempotencyKey, comparison };
    return createOrFindB2bCampaign(oneSlot.tx, {
      workspaceId: WORKSPACE, ownerId: OWNER,
      request: normalizeB2bCampaignRequest({ query, idempotencyKey }),
    });
  };
  await submitWithOneSlot("Fixture Holdings");
  await submitWithOneSlot("Other Industries");
  const backToA = await submitWithOneSlot("Fixture Holdings");
  assert.equal(backToA.created, true, "the old single slot created a second campaign");
  assert.equal(minted, 3);
  assert.equal(
    oneSlot.campaigns().filter(row => row.queryText === "Fixture Holdings").length, 2,
    "that is the duplicate the bounded set exists to prevent");
});
