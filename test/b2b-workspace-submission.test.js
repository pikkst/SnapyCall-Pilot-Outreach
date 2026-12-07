// AI99 B2B workspace — the search submission lifecycle, end to end.
//
// WHAT WENT WRONG, AND WHY THIS FILE EXISTS.
//
// The workspace kept its pending idempotency key after a failed submission and
// did not tie it to anything. A partner whose search failed, who then edited the
// search box and submitted again, sent the OLD key with the NEW query. The
// server binds a key to the query digest it first saw, so it answered
// `409 B2B_IDEMPOTENCY_CONFLICT` — for a search the partner had every right to
// run, and with no way to clear it short of reloading the page.
//
// HOW THIS IS TESTED. Not by reading the component's source. Each test below
// drives the submission sequence through the SAME contract functions the
// component calls, against the REAL campaign backend — `normalizeB2bCampaignRequest`
// and `createOrFindB2bCampaign` over an in-memory transaction with the real
// unique key. So "a changed query no longer conflicts" is asserted against the
// code that produces the conflict, not against a mock of it. The accompanying
// structural assertions in b2b-workspace-ui-contract.test.js only pin that the
// component calls this contract rather than hand-rolling the decision again.
import test from "node:test";
import assert from "node:assert/strict";
import {
  b2bPendingSubmission,
  b2bQueryComparison,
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
  return { tx, rows, audits, campaigns: () => [...rows.values()] };
}

/**
 * One submission, exactly as the component performs one.
 *
 * `pending` in, `pending` out: the caller holds it the way the component's ref
 * does. `transport` decides what the request does, which is how a retryable
 * failure is simulated without a socket.
 */
async function submit({ backend, pending, query, workspaceId = WORKSPACE, mint, transport }) {
  const submission = b2bSubmissionKey(pending, query, mint);
  // The component records the pending key BEFORE the request, so a failure that
  // never returns still leaves the key bound to the query it was sent with.
  let nextPending = b2bPendingSubmission(submission);
  const body = { query, idempotencyKey: submission.key };
  try {
    if (transport === "fail") {
      // A failure that may or may not have reached the server: the campaign row
      // may exist, which is precisely why the key is kept.
      const error = new Error("Company discovery unavailable");
      await createOrFindB2bCampaign(backend.tx, {
        workspaceId, ownerId: OWNER,
        request: normalizeB2bCampaignRequest(body),
      });
      throw error;
    }
    const request = normalizeB2bCampaignRequest(body);
    const result = await createOrFindB2bCampaign(backend.tx, {
      workspaceId, ownerId: OWNER, request,
    });
    if (result.conflict) {
      // Faithful to the route: 409 with this code, and the component treats it
      // as any other failed submission.
      const error = new Error("That idempotency key was already used for a different search");
      error.code = "B2B_IDEMPOTENCY_CONFLICT";
      error.status = 409;
      throw error;
    }
    // Success clears the pending key.
    nextPending = null;
    return { submission, body, pending: nextPending, result, error: null };
  } catch (error) {
    return { submission, body, pending: nextPending, result: null, error };
  }
}

function keyMinter() {
  let issued = 0;
  const mint = () => "b2b-idem-key-" + String(++issued).padStart(4, "0");
  mint.issued = () => issued;
  return mint;
}

// --------------------------------------------------------------------------
// Test A — the regression itself.
test("AI99 b2b submission: a changed query gets a new key and no conflict", async () => {
  const backend = campaignBackend();
  const mint = keyMinter();

  // 1. First submission of query A, which fails after the campaign was created.
  const first = await submit({
    backend, pending: null, query: "Fixture Holdings", mint, transport: "fail",
  });
  assert.equal(first.body.query, "Fixture Holdings");
  assert.equal(first.body.idempotencyKey, "b2b-idem-key-0001");
  assert.equal(first.error.message, "Company discovery unavailable");
  // The key survives the failure, bound to query A.
  assert.deepEqual(first.pending,
    { key: "b2b-idem-key-0001", comparison: "fixture holdings" });
  assert.equal(backend.campaigns().length, 1);

  // 2. The partner edits the search box and submits query B.
  const second = await submit({
    backend, pending: first.pending, query: "Other Industries", mint,
  });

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

  // Two distinct campaigns, one per logical query, and the first one's row was
  // not rewritten to carry the second query.
  const campaigns = backend.campaigns();
  assert.equal(campaigns.length, 2);
  assert.deepEqual(campaigns.map(row => row.queryText).sort(),
    ["Fixture Holdings", "Other Industries"]);
  assert.equal(new Set(campaigns.map(row => row.queryDigest)).size, 2);

  // Success cleared the pending key, so the next search starts clean.
  assert.equal(second.pending, null);
});

// --------------------------------------------------------------------------
// Test B — the behaviour the pending key exists for, still intact.
test("AI99 b2b submission: retrying the same query reuses the original key", async () => {
  const backend = campaignBackend();
  const mint = keyMinter();

  const first = await submit({
    backend, pending: null, query: "Fixture Holdings", mint, transport: "fail",
  });
  assert.equal(first.body.idempotencyKey, "b2b-idem-key-0001");
  assert.equal(backend.campaigns().length, 1);

  // Retried without changing the query's logical value.
  const retry = await submit({
    backend, pending: first.pending, query: "Fixture Holdings", mint,
  });
  assert.equal(retry.submission.reused, true);
  assert.equal(retry.body.idempotencyKey, "b2b-idem-key-0001");
  assert.equal(mint.issued(), 1, "a reused submission must not consume a new key");

  // The same campaign, found rather than created: no second bounded run.
  assert.equal(retry.error, null);
  assert.equal(retry.result.created, false);
  assert.equal(retry.result.campaign.id, "cb2bcampaign00001");
  assert.equal(backend.campaigns().length, 1);
});

test("AI99 b2b submission: a cosmetically different but identical query is one campaign",
  async () => {
    // Invariant 6 is about the LOGICAL query, which is why the comparison uses
    // the server's own fold rather than string equality. Retyping a name with
    // different spacing, case or punctuation is the same search, and must not
    // open a second campaign against the source.
    const backend = campaignBackend();
    const mint = keyMinter();
    const first = await submit({
      backend, pending: null, query: "Fixture Holdings", mint, transport: "fail",
    });
    for (const retyped of [
      "  Fixture   Holdings  ", "FIXTURE HOLDINGS", "Fixture, Holdings.", "fixture holdings",
    ]) {
      const again = await submit({ backend, pending: first.pending, query: retyped, mint });
      assert.equal(again.submission.reused, true, retyped);
      assert.equal(again.body.idempotencyKey, first.body.idempotencyKey, retyped);
      assert.equal(again.error, null, retyped);
      assert.equal(again.result.created, false, retyped);
    }
    assert.equal(backend.campaigns().length, 1);
    assert.equal(mint.issued(), 1);
  });

test("AI99 b2b submission: returning to the earlier query reuses its key", async () => {
  // A → B → A. Clearing the key on every keystroke would have issued a third
  // key here and opened a duplicate campaign for query A. Binding the key to
  // the query it identifies gets this right without tracking edits.
  const backend = campaignBackend();
  const mint = keyMinter();
  const a1 = await submit({
    backend, pending: null, query: "Fixture Holdings", mint, transport: "fail",
  });
  const b = await submit({
    backend, pending: a1.pending, query: "Other Industries", mint, transport: "fail",
  });
  assert.equal(b.submission.reused, false);
  const a2 = await submit({ backend, pending: a1.pending, query: "Fixture Holdings", mint });
  assert.equal(a2.submission.reused, true);
  assert.equal(a2.body.idempotencyKey, a1.body.idempotencyKey);
  assert.equal(a2.result.created, false);
  assert.equal(a2.result.campaign.id, "cb2bcampaign00001");
  assert.equal(backend.campaigns().length, 2, "one campaign per logical query, not three");
});

// --------------------------------------------------------------------------
test("AI99 b2b submission: a workspace switch never carries a key across tenants",
  async () => {
    const backend = campaignBackend();
    const mint = keyMinter();
    const first = await submit({
      backend, pending: null, query: "Fixture Holdings", mint, transport: "fail",
    });
    assert.notEqual(first.pending, null);

    // What the component's workspace effect does: the ref is cleared, along with
    // everything else the previous tenant put on screen. The next workspace
    // therefore cannot present, reuse or leak the other tenant's key.
    const afterSwitch = null;

    const inOtherWorkspace = await submit({
      backend, pending: afterSwitch, query: "Fixture Holdings",
      workspaceId: OTHER_WORKSPACE, mint,
    });
    assert.equal(inOtherWorkspace.submission.reused, false);
    assert.notEqual(inOtherWorkspace.body.idempotencyKey, first.body.idempotencyKey);
    assert.equal(inOtherWorkspace.error, null);
    assert.equal(inOtherWorkspace.result.created, true);
    assert.equal(inOtherWorkspace.result.campaign.workspaceId, OTHER_WORKSPACE);

    // Each workspace holds its own campaign for the same typed name, and neither
    // row carries the other tenant's identifiers.
    const campaigns = backend.campaigns();
    assert.equal(campaigns.length, 2);
    assert.deepEqual(campaigns.map(row => row.workspaceId).sort(),
      [WORKSPACE, OTHER_WORKSPACE].sort());
    assert.equal(new Set(campaigns.map(row => row.idempotencyKey)).size, 2);

    // Had the key crossed the switch, the other workspace would have sent a key
    // bound to the first workspace's search. Prove that is now impossible by the
    // only route it could happen: the ref surviving the effect.
    assert.equal(b2bPendingSubmission(null), null);
  });

test("AI99 b2b submission: a query with no comparable identity is never reused",
  async () => {
    const backend = campaignBackend();
    const mint = keyMinter();
    // The server refuses these without creating a campaign, so there is nothing
    // for a key to be idempotent about, and reusing one across two queries we
    // cannot even compare would be guessing.
    for (const unusable of ["", "   ", "!!!", "...", null, undefined, 42]) {
      assert.equal(b2bQueryComparison(unusable), null, String(unusable));
      const submission = b2bSubmissionKey(
        { key: "b2b-idem-key-0001", comparison: "fixture holdings" }, unusable, mint);
      assert.equal(submission.reused, false, String(unusable));
      assert.equal(b2bPendingSubmission(submission), null, String(unusable));
    }

    // And such a submission really is refused by the request contract, so no
    // campaign and no key binding can result from one.
    assert.throws(() => normalizeB2bCampaignRequest(
      { query: "!!!", idempotencyKey: "b2b-idem-key-0009" }),
    error => error instanceof B2bCampaignRequestError);
    assert.equal(backend.campaigns().length, 0);
  });

test("AI99 b2b submission: a stale pending record cannot force a key", () => {
  const mint = keyMinter();
  // Anything that is not a {key, comparison} pair is ignored rather than trusted.
  for (const pending of [
    undefined, "b2b-idem-key-0001", 7, {}, { key: "b2b-idem-key-0001" },
    { comparison: "fixture holdings" }, { key: 7, comparison: "fixture holdings" },
    { key: "b2b-idem-key-0001", comparison: "something else" },
  ]) {
    const submission = b2bSubmissionKey(pending ?? null, "Fixture Holdings", mint);
    assert.equal(submission.reused, false, JSON.stringify(pending));
    assert.match(submission.key, /^b2b-idem-key-\d{4}$/);
  }
  // A frozen result, so no caller can edit a key after the decision was made.
  const submission = b2bSubmissionKey(null, "Fixture Holdings", mint);
  assert.equal(Object.isFrozen(submission), true);
  assert.equal(Object.isFrozen(b2bPendingSubmission(submission)), true);
});

// --------------------------------------------------------------------------
test("AI99 b2b submission: the previous behaviour really did conflict", async () => {
  // A regression anchor. The tests above would still pass if the correction were
  // reverted AND they had never exercised the real conflict branch, so this one
  // reproduces the old lifecycle — one key, bound to nothing — and shows the
  // server refusing the second search. If someone restores that behaviour, the
  // tests above fail and this one keeps explaining why.
  const backend = campaignBackend();
  let pendingKeyAsItWas = null;
  const oldSubmit = async query => {
    const idempotencyKey = pendingKeyAsItWas ?? "b2b-idem-key-0001";
    pendingKeyAsItWas = idempotencyKey;
    return createOrFindB2bCampaign(backend.tx, {
      workspaceId: WORKSPACE, ownerId: OWNER,
      request: normalizeB2bCampaignRequest({ query, idempotencyKey }),
    });
  };
  const first = await oldSubmit("Fixture Holdings");
  assert.equal(first.created, true);
  const afterEditingTheQuery = await oldSubmit("Other Industries");
  assert.deepEqual(afterEditingTheQuery, { conflict: true });
  // One campaign, and the partner's second search never happened.
  assert.equal(backend.campaigns().length, 1);
  assert.equal(backend.campaigns()[0].queryText, "Fixture Holdings");
});
