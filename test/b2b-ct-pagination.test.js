// AI99 Phase 3b-A — bounded continuation, ordering and deduplication.
//
// The run state is a value threaded through pure calls. Nothing here persists,
// and the pages are synthetic values the test already holds.
import test from "node:test";
import assert from "node:assert/strict";
import {
  CT_MAX_DISCOVERY_PAGES,
  CT_PROPOSED_PILOT_MAX_ORGANIZATIONS,
  CT_SNAPSHOT_CONSISTENCY,
  applyCtDiscoveryPage,
  beginCtDiscovery,
  continueCtDiscovery,
  decodeCtContinuation,
  stopCtDiscoveryFailClosed,
} from "../server/b2b/registry-ct-discovery.ts";
import { CT_FIXTURE_VOCABULARY } from "../server/b2b/registry-ct-dataset.ts";
import { parseCtDiscoveryPage } from "../server/b2b/registry-ct-parse.ts";
import { ctFixtureCapability } from "../server/b2b/registry-ct-fixture-capability.ts";
import { MAX_SEARCH_RESULTS } from "../server/b2b/registry-adapter.ts";
import {
  ctFixtureCriteria,
  ctFixtureRetrieval,
  ctFixtureRow,
} from "./helpers/b2b-ct-fixtures.js";

const CAPABILITY = ctFixtureCapability();
const OPTIONS = { vocabulary: CT_FIXTURE_VOCABULARY };

/** Rows whose identifiers start at `from`, ascending, as the plan requires. */
function rowsFrom(from, count) {
  return Array.from({ length: count }, (unused, index) => ctFixtureRow({
    accountnumber: `C${String(1_000_000 + from + index)}`,
    id: `S${String(1_000_000 + from + index)}`,
    name: `Fixture Holdings ${from + index} LLC`,
  }));
}

function pageOf(rows, plan) {
  const result = parseCtDiscoveryPage(
    rows, plan, ctFixtureRetrieval(rows), CAPABILITY, CT_FIXTURE_VOCABULARY,
  );
  assert.equal(result.ok, true, `page must parse: ${result.reason ?? ""}`);
  return result.page;
}

test("AI99 #3bA paging: a run opens bounded and ordered", () => {
  const { plan, state } = beginCtDiscovery(ctFixtureCriteria({ maxResults: 3 }), OPTIONS);
  assert.equal(plan.pageIndex, 0);
  assert.equal(plan.afterIdentifier, null);
  assert.equal(plan.limit, 3);
  assert.equal(plan.orderByColumn, "accountnumber");
  assert.equal(state.organizationKeys.length, 0);
  assert.equal(state.terminal, null);
  assert.equal(state.continuation, null);
  assert.equal(state.maxOrganizations, CT_PROPOSED_PILOT_MAX_ORGANIZATIONS);
  // Snapshot consistency is not claimed: the dataset is refreshed daily and
  // carries no per-record change timestamp.
  assert.equal(state.snapshotConsistency, "NOT_ESTABLISHED");
  assert.equal(CT_SNAPSHOT_CONSISTENCY, "NOT_ESTABLISHED");

  // A caller asking for more than the per-response ceiling gets the ceiling,
  // and more than the pilot ceiling of organizations gets that ceiling.
  assert.equal(
    beginCtDiscovery(ctFixtureCriteria({ maxResults: 5_000 }), OPTIONS).plan.limit,
    MAX_SEARCH_RESULTS,
  );
  assert.equal(
    beginCtDiscovery(ctFixtureCriteria(), { ...OPTIONS, maxOrganizations: 10_000 })
      .state.maxOrganizations,
    CT_PROPOSED_PILOT_MAX_ORGANIZATIONS,
  );
  for (const bad of [0, -1, 1.5, "20"]) {
    assert.throws(
      () => beginCtDiscovery(ctFixtureCriteria(), { ...OPTIONS, maxOrganizations: bad }),
      /positive integer/,
    );
  }
});

test("AI99 #3bA paging: a full page issues a continuation and a partial one ends the run", () => {
  const criteria = ctFixtureCriteria({ maxResults: 3 });
  const opened = beginCtDiscovery(criteria, OPTIONS);
  const first = applyCtDiscoveryPage(opened.state, pageOf(rowsFrom(1, 3), opened.plan), opened.plan);
  assert.equal(first.accepted.length, 3);
  assert.equal(first.state.pageIndex, 1);
  assert.equal(first.state.terminal, null);
  assert.ok(first.state.continuation);

  const next = continueCtDiscovery(first.state, criteria, OPTIONS);
  assert.equal(next.ok, true);
  // Keyset, not offset: the next page asks for identifiers strictly after the
  // last one returned.
  assert.equal(next.plan.afterIdentifier, "C1000003");
  assert.equal(next.plan.pageIndex, 1);
  assert.ok(next.plan.where.some(entry =>
    entry.origin === "keysetBoundary" && entry.operator === "GREATER_THAN"));

  // A page shorter than the limit means nothing is left.
  const second = applyCtDiscoveryPage(first.state, pageOf(rowsFrom(4, 2), next.plan), next.plan);
  assert.equal(second.state.terminal, "SOURCE_EXHAUSTED");
  assert.equal(second.state.continuation, null);
  assert.equal(second.state.organizationKeys.length, 5);
  assert.equal(second.state.rowsSeen, 5);
  // A terminated run does not hand out another cursor.
  const resumed = continueCtDiscovery(second.state, criteria, OPTIONS);
  assert.equal(resumed.ok, false);
  assert.equal(resumed.reason, "RUN_ALREADY_TERMINAL");
  // And a terminated run refuses another page outright.
  assert.throws(
    () => applyCtDiscoveryPage(second.state, pageOf(rowsFrom(6, 1), next.plan), next.plan),
    /terminated discovery run/,
  );
});

test("AI99 #3bA paging: a duplicate organization across pages is dropped and counted", () => {
  const criteria = ctFixtureCriteria({ maxResults: 2 });
  const opened = beginCtDiscovery(criteria, OPTIONS);
  const first = applyCtDiscoveryPage(opened.state, pageOf(rowsFrom(1, 2), opened.plan), opened.plan);
  const next = continueCtDiscovery(first.state, criteria, OPTIONS);
  assert.equal(next.ok, true);

  // A daily-refreshed dataset with no snapshot guarantee can re-serve a row.
  // Deduplication is by `organizationRegistryKey` and nothing else.
  const repeated = [
    ctFixtureRow({ accountnumber: "C1000002", id: "S1000002" }),
    ctFixtureRow({ accountnumber: "C1000003", id: "S1000003" }),
  ];
  // The boundary is C1000002, so a page starting at it is refused by the parser
  // before deduplication is ever reached — the first defence.
  assert.equal(
    parseCtDiscoveryPage(repeated, next.plan, ctFixtureRetrieval(repeated), CAPABILITY,
      CT_FIXTURE_VOCABULARY).reason,
    "KEYSET_BOUNDARY_NOT_HONOURED",
  );

  // The second defence: a page that honours the boundary but re-serves an
  // organization already accepted under a different identifier ordering.
  const laterPlan = next.plan;
  const page = pageOf(rowsFrom(3, 2), laterPlan);
  const forged = { ...page, records: [...page.records, first.accepted[0]] };
  const second = applyCtDiscoveryPage(first.state, forged, laterPlan);
  assert.equal(second.state.duplicatesDropped, 1);
  assert.equal(second.accepted.length, 2);
  assert.equal(second.state.organizationKeys.length, 4);
  assert.equal(new Set(second.state.organizationKeys).size, 4);
});

test("AI99 #3bA paging: the organization ceiling ends the run", () => {
  const criteria = ctFixtureCriteria({ maxResults: 3 });
  const opened = beginCtDiscovery(criteria, { ...OPTIONS, maxOrganizations: 4 });
  const first = applyCtDiscoveryPage(opened.state, pageOf(rowsFrom(1, 3), opened.plan), opened.plan);
  const next = continueCtDiscovery(first.state, criteria, OPTIONS);
  const second = applyCtDiscoveryPage(first.state, pageOf(rowsFrom(4, 3), next.plan), next.plan);
  // Four accepted, the rest of the page discarded, run terminal.
  assert.equal(second.state.organizationKeys.length, 4);
  assert.equal(second.accepted.length, 1);
  assert.equal(second.state.terminal, "RESULT_CEILING_REACHED");
  assert.equal(second.state.continuation, null);
});

test("AI99 #3bA paging: enumeration is bounded even against an endless source", () => {
  // A source that answers full pages forever must still stop. This is the
  // structural answer to "no unbounded enumeration": the page ceiling binds
  // independently of the organization ceiling.
  const criteria = ctFixtureCriteria({ maxResults: 1 });
  let { plan, state } = beginCtDiscovery(criteria, { ...OPTIONS, maxOrganizations: 20 });
  let pages = 0;
  while (state.terminal === null) {
    const page = pageOf(rowsFrom(pages + 1, 1), plan);
    const applied = applyCtDiscoveryPage(state, page, plan);
    state = applied.state;
    pages += 1;
    assert.ok(pages <= CT_MAX_DISCOVERY_PAGES, "the page ceiling must bind");
    if (state.terminal !== null) break;
    const next = continueCtDiscovery(state, criteria, OPTIONS);
    assert.equal(next.ok, true);
    plan = next.plan;
  }
  // Twenty organizations at one per page: the organization ceiling binds first,
  // which is the intended ordering of the two bounds.
  assert.equal(state.terminal, "RESULT_CEILING_REACHED");
  assert.equal(state.organizationKeys.length, 20);
  assert.equal(pages, 20);
  assert.ok(pages <= CT_MAX_DISCOVERY_PAGES);
});

test("AI99 #3bA paging: a cursor is bound to the search it was issued for", () => {
  const criteria = ctFixtureCriteria({ maxResults: 2 });
  const opened = beginCtDiscovery(criteria, OPTIONS);
  const first = applyCtDiscoveryPage(opened.state, pageOf(rowsFrom(1, 2), opened.plan), opened.plan);
  const token = first.state.continuation;
  assert.ok(token);
  assert.equal(decodeCtContinuation(token, criteria).ok, true);

  // Replaying it against a different search would resume at an identifier that
  // means nothing there: rows the new criteria never selected, and everything
  // before the boundary silently skipped.
  for (const other of [
    ctFixtureCriteria({ activityCodes: ["541512"], maxResults: 2 }),
    ctFixtureCriteria({ geography: { region: "CT", locality: "Other City" }, maxResults: 2 }),
    ctFixtureCriteria({
      activityCodes: ["541511"],
      geography: { region: "CT", locality: "Fixture City" },
      incorporatedBetween: { from: "2020-01-01", to: "2024-12-31" },
      maxResults: 2,
    }),
  ]) {
    assert.equal(decodeCtContinuation(token, other).reason, "CURSOR_CRITERIA_MISMATCH");
    assert.equal(
      continueCtDiscovery(first.state, other, OPTIONS).reason, "CURSOR_CRITERIA_MISMATCH",
    );
  }
  // The same criteria supplied in another order is the SAME search, and the
  // cursor stays valid: that is why the criteria digest is taken over the
  // normalized, sorted form.
  assert.equal(decodeCtContinuation(token, {
    geography: { locality: "Fixture City", region: "CT" },
    activityCodes: ["541511"],
    maxResults: 2,
  }).ok, true);
  // A different page size is still the same search.
  assert.equal(decodeCtContinuation(token, ctFixtureCriteria({ maxResults: 7 })).ok, true);
});

test("AI99 #3bA paging: a malformed or forged cursor is refused", () => {
  const criteria = ctFixtureCriteria({ maxResults: 2 });
  const opened = beginCtDiscovery(criteria, OPTIONS);
  const first = applyCtDiscoveryPage(opened.state, pageOf(rowsFrom(1, 2), opened.plan), opened.plan);
  const token = first.state.continuation;

  for (const [bad, reason] of [
    ["", "CURSOR_MALFORMED"],
    ["not base64url!!", "CURSOR_MALFORMED"],
    [Buffer.from("[]", "utf8").toString("base64url"), "CURSOR_MALFORMED"],
    [Buffer.from("{}", "utf8").toString("base64url"), "CURSOR_MALFORMED"],
    [Buffer.from(JSON.stringify(["v9", "a", "b", "C1", 1, 0, "d"]), "utf8").toString("base64url"),
      "CURSOR_VERSION_UNKNOWN"],
    [null, "CURSOR_MALFORMED"],
    [42, "CURSOR_MALFORMED"],
  ]) {
    assert.equal(decodeCtContinuation(bad, criteria).reason, reason, JSON.stringify(String(bad)));
  }

  // A hand-edited boundary inside an otherwise valid token does not verify:
  // the cursor carries a digest over its own parts.
  const parts = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  parts[3] = "C9999999";
  const forged = Buffer.from(JSON.stringify(parts), "utf8").toString("base64url");
  assert.equal(decodeCtContinuation(forged, criteria).reason, "CURSOR_DIGEST_MISMATCH");
});

test("AI99 #3bA paging: a page must answer the plan it is applied with", () => {
  const criteria = ctFixtureCriteria({ maxResults: 2 });
  const opened = beginCtDiscovery(criteria, OPTIONS);
  const page = pageOf(rowsFrom(1, 2), opened.plan);
  const otherOpened = beginCtDiscovery(ctFixtureCriteria({
    activityCodes: ["541512"], maxResults: 2,
  }), OPTIONS);

  assert.throws(
    () => applyCtDiscoveryPage(opened.state, page, otherOpened.plan),
    /must answer the plan it is applied with/,
  );
  assert.throws(
    () => applyCtDiscoveryPage(otherOpened.state, page, opened.plan),
    /must answer the criteria the run was opened for/,
  );
  assert.throws(() => applyCtDiscoveryPage(null, page, opened.plan), /current discovery run state/);
  assert.throws(
    () => applyCtDiscoveryPage({ stateVersion: "v9" }, page, opened.plan),
    /current discovery run state/,
  );
});

test("AI99 #3bA paging: a fail-closed refusal stops the run and is not resumable", () => {
  const criteria = ctFixtureCriteria({ maxResults: 2 });
  const opened = beginCtDiscovery(criteria, OPTIONS);
  const first = applyCtDiscoveryPage(opened.state, pageOf(rowsFrom(1, 2), opened.plan), opened.plan);
  assert.ok(first.state.continuation);

  // Requirement R-8: an unexpected column refuses the page, and the run stops
  // rather than skipping ahead and carrying on.
  const stopped = stopCtDiscoveryFailClosed(first.state);
  assert.equal(stopped.terminal, "STOPPED_FAIL_CLOSED");
  assert.equal(stopped.continuation, null);
  assert.equal(continueCtDiscovery(stopped, criteria, OPTIONS).reason, "RUN_ALREADY_TERMINAL");
  // What was already accepted is not retroactively discarded: the stop is about
  // not going further, not about rewriting what the source already answered.
  assert.equal(stopped.organizationKeys.length, 2);
  assert.throws(() => stopCtDiscoveryFailClosed(null), /current discovery run state/);
});
