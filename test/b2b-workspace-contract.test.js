// AI99 B2B workspace — the browser-side view contract.
//
// These are the UI's rules, asserted without a browser: which of the eight
// states a results panel is in, what a partner is told about a field the
// register did not answer, and whether a retry control may exist at all. The
// React component renders what these functions decide, so a rule that holds
// here holds on screen.
import test from "node:test";
import assert from "node:assert/strict";
import {
  B2B_FUNNEL_ROWS,
  B2B_NO_PENDING_SUBMISSIONS,
  MAX_B2B_PENDING_SUBMISSIONS,
  B2B_SECTIONS,
  B2B_SECTION_IDS,
  B2B_VIEW_STATES,
  b2bAddressLine,
  b2bCampaignSummary,
  b2bFailureText,
  b2bField,
  b2bFieldStatusText,
  b2bForgetSubmission,
  b2bFunnelRows,
  b2bQueryComparison,
  b2bRememberSubmission,
  b2bRetryAvailable,
  b2bSubmissionKey,
  b2bSection,
  b2bSelectableSection,
  b2bViewState,
} from "../src/b2b-workspace.js";
import { B2B_FUNNEL_KEYS } from "../server/b2b-organization-campaign.js";
import { DISCOVERY_STAGE_FAILURES } from "../server/b2b-organization-discovery.js";
import { FIELD_STATUSES } from "../server/b2b/registry-field.ts";

const campaign = (overrides = {}) => ({
  id: "cb2bcampaign00001", query: "Fixture Holdings", status: "COMPLETED",
  attempt: 1, maxOrganizations: 3, organizationsFound: 3, httpRequestsIssued: 8,
  registerCode: "US_SEC_EDGAR", capabilityVersion: "v1", discoveryVersion: "d1",
  failureCode: null, refusalCode: null, retryClass: null, runDigest: null,
  funnel: null, reasonCounts: null, startedAt: null, completedAt: null,
  createdAt: "2026-12-07T12:00:00.000Z", retryable: false,
  contactCollectionAuthorized: false, sendingEnabled: false, ...overrides,
});

test("AI99 b2b view: the workspace has exactly the five directed sections", () => {
  assert.deepEqual([...B2B_SECTION_IDS],
    ["overview", "discovery", "campaigns", "results", "decision-makers"]);
  assert.deepEqual(B2B_SECTIONS.map(section => section.label), [
    "Overview", "Company Discovery", "Campaigns", "Results", "Decision Makers",
  ]);
  // Decision makers is present and explicitly unavailable, with a stated
  // reason: a future stage a partner can see is honest, one that looks
  // clickable is not.
  const future = b2bSection("decision-makers");
  assert.equal(future.available, false);
  assert.match(future.unavailableReason, /Not available yet/);
  for (const id of ["overview", "discovery", "campaigns", "results"]) {
    assert.equal(b2bSection(id).available, true, id);
    assert.equal(b2bSection(id).unavailableReason, undefined, id);
  }
  // An unavailable or unknown section can never become the open one.
  assert.equal(b2bSelectableSection("decision-makers"), "overview");
  assert.equal(b2bSelectableSection("nonsense"), "overview");
  assert.equal(b2bSelectableSection("results"), "results");
  assert.equal(b2bSection("nonsense"), null);
});

test("AI99 b2b view: every result state is distinct and reachable", () => {
  // A request in flight wins over a stored verdict: a reload must not keep
  // showing a stale result as though it were current.
  assert.equal(b2bViewState({ requestState: "loading", campaign: campaign() }), "LOADING");
  assert.equal(b2bViewState({ requestState: "error", campaign: campaign() }), "ERROR");
  assert.equal(b2bViewState({ requestState: "idle", campaign: null }), "IDLE");
  assert.equal(b2bViewState({}), "IDLE");

  // A campaign that has not settled is still loading, even on a fresh read.
  for (const status of ["QUEUED", "RUNNING"]) {
    assert.equal(b2bViewState({ requestState: "ready",
      campaign: campaign({ status }), organizations: [] }), "LOADING", status);
  }
  // An interrupted run and a refused run are NOT the same thing as an empty
  // one: a partner told "no companies found" when the source actually refused
  // the request has been misinformed.
  assert.equal(b2bViewState({ requestState: "ready",
    campaign: campaign({ status: "AMBIGUOUS" }), organizations: [] }), "AMBIGUOUS");
  assert.equal(b2bViewState({ requestState: "ready",
    campaign: campaign({ status: "FAILED" }), organizations: [] }), "FAILED");
  assert.equal(b2bViewState({ requestState: "ready",
    campaign: campaign({ status: "COMPLETED", organizationsFound: 0 }),
    organizations: [] }), "EMPTY");
  // Fewer results than the ceiling is PARTIAL whether the server said so or the
  // count says so.
  assert.equal(b2bViewState({ requestState: "ready",
    campaign: campaign({ status: "PARTIAL" }), organizations: [{}] }), "PARTIAL");
  assert.equal(b2bViewState({ requestState: "ready",
    campaign: campaign({ status: "COMPLETED" }), organizations: [{}, {}] }), "PARTIAL");
  assert.equal(b2bViewState({ requestState: "ready",
    campaign: campaign(), organizations: [{}, {}, {}] }), "RESULTS");
  // Every documented state is produced by some input.
  assert.equal(B2B_VIEW_STATES.length, 8);
});

test("AI99 b2b view: a retry control exists only when the server allows one", () => {
  // Not derived from the status in the browser: the server decides, because it
  // is the only place that knows the attempt bound.
  assert.equal(b2bRetryAvailable(campaign({ retryable: true })), true);
  assert.equal(b2bRetryAvailable(campaign({ status: "AMBIGUOUS", retryable: false })), false);
  assert.equal(b2bRetryAvailable(campaign({ retryable: "yes" })), false);
  assert.equal(b2bRetryAvailable(null), false);
  assert.equal(b2bRetryAvailable(undefined), false);
});

test("AI99 b2b view: an unanswered field is named, never blank", () => {
  // Every field status the registry layer can produce has its own words. A
  // register asserting there is no value and a value we could not obtain are
  // different claims and must read differently.
  const texts = new Set();
  for (const status of FIELD_STATUSES) {
    if (status === "VERIFIED_VALUE") continue;
    const text = b2bFieldStatusText(status);
    assert.equal(typeof text, "string");
    assert.ok(text.length > 0, status);
    texts.add(text);
  }
  assert.notEqual(b2bFieldStatusText("VERIFIED_EMPTY"), b2bFieldStatusText("UNAVAILABLE"));
  assert.notEqual(b2bFieldStatusText("WITHHELD"), b2bFieldStatusText("NOT_SUPPORTED"));
  // The projection's own extra status is covered too.
  assert.equal(b2bFieldStatusText("NOT_SUPPORTED_BY_SOURCE"),
    b2bFieldStatusText("NOT_SUPPORTED"));
  // An unmapped or absent status still produces words rather than "undefined".
  assert.ok(b2bFieldStatusText("SOMETHING_NEW").length > 0);
  assert.ok(b2bFieldStatusText(null).length > 0);

  // A field is a value OR a reason, never both and never neither.
  assert.deepEqual(b2bField("operating", "VERIFIED_VALUE"),
    { value: "operating", unavailableText: null });
  assert.deepEqual(b2bField("  padded  ", "VERIFIED_VALUE"),
    { value: "padded", unavailableText: null });
  for (const [value, status] of [
    [null, "UNAVAILABLE"], ["", "VERIFIED_VALUE"], ["   ", "VERIFIED_VALUE"],
    ["ignored", "NOT_SUPPORTED"], [undefined, "VERIFIED_EMPTY"],
  ]) {
    const field = b2bField(value, status);
    assert.equal(field.value, null, `${value} / ${status}`);
    assert.ok(field.unavailableText.length > 0, `${value} / ${status}`);
  }
});

test("AI99 b2b view: an address uses the register's own rendering where it has one",
  () => {
    // Joining parts ourselves would invent a convention the register may not
    // use, so its own one-line form wins when it supplies one.
    assert.equal(b2bAddressLine({ formatted: "1 Fixture Way, Fixture City, DE 19901" }),
      "1 Fixture Way, Fixture City, DE 19901");
    assert.equal(b2bAddressLine({
      street: "1 Fixture Way", locality: "Fixture City", region: "DE",
      postalCode: "19901", country: "US", formatted: null,
    }), "1 Fixture Way, Fixture City, DE, 19901, US");
    // Missing parts are skipped rather than leaving stray separators.
    assert.equal(b2bAddressLine({ locality: "Fixture City", country: "US" }),
      "Fixture City, US");
    assert.equal(b2bAddressLine({ formatted: "   " , street: "1 Fixture Way" }),
      "1 Fixture Way");
    // Nothing usable is null, so the caller renders the field's status instead
    // of an empty line.
    assert.equal(b2bAddressLine({}), null);
    assert.equal(b2bAddressLine({ street: null, locality: "   " }), null);
    assert.equal(b2bAddressLine(null), null);
    assert.equal(b2bAddressLine("1 Fixture Way"), null);
  });

test("AI99 b2b view: a campaign summary says what happened in plain words", () => {
  assert.match(b2bCampaignSummary(campaign()), /Finished\. 3 of up to 3/);
  assert.match(b2bCampaignSummary(campaign({ status: "QUEUED" })), /Not started/);
  assert.match(b2bCampaignSummary(campaign({ status: "RUNNING" })), /Searching/);
  // An empty completed run says the source matched nothing, not that it failed.
  assert.match(b2bCampaignSummary(campaign({ status: "PARTIAL", organizationsFound: 0 })),
    /matched no organizations/);
  assert.match(b2bCampaignSummary(campaign({ status: "PARTIAL", organizationsFound: 1 })),
    /fewer results than the limit/);
  // An interrupted run says it does not know, rather than picking the
  // comfortable answer.
  const ambiguous = b2bCampaignSummary(campaign({ status: "AMBIGUOUS" }));
  assert.match(ambiguous, /not known whether the source was reached/);
  assert.match(ambiguous, /nothing was saved/i);
  assert.match(b2bCampaignSummary(campaign({ status: "FAILED" })), /could not be used/);
  assert.equal(b2bCampaignSummary(null), "No search selected.");
  assert.equal(b2bCampaignSummary(campaign({ status: "SOMETHING_ELSE" })),
    "Status unavailable.");
});

test("AI99 b2b view: every run failure code has partner-readable words", () => {
  // The vocabulary is closed, so the mapping can be complete rather than a
  // formatted identifier a partner is left to interpret.
  for (const code of DISCOVERY_STAGE_FAILURES) {
    const text = b2bFailureText(code);
    assert.equal(typeof text, "string", code);
    assert.ok(text.length > 0, code);
    assert.doesNotMatch(text, /_/, `${code} must not leak the raw code`);
  }
  assert.equal(b2bFailureText(null), null);
  assert.equal(b2bFailureText(""), null);
  assert.match(b2bFailureText("SOMETHING_NEW"), /unexpected/);
});

test("AI99 b2b view: an unmeasured funnel stage is unknown and never zero", () => {
  const rows = b2bFunnelRows({ candidatesOffered: 3, httpRequestsIssued: 8 });
  const byKey = Object.fromEntries(rows.map(row => [row.key, row]));
  assert.deepEqual(byKey.candidatesOffered, {
    key: "candidatesOffered", label: "Candidates from the source index",
    count: 3, measured: true,
  });
  // The rule from the funnel-baseline work, applied to a number on a screen:
  // an uninstrumented stage is `unknown`, not "nothing happened".
  assert.equal(byKey.recordsRetrieved.measured, false);
  assert.equal(byKey.recordsRetrieved.count, null);
  // A real zero is still a measurement and is reported as one.
  assert.deepEqual(b2bFunnelRows({ duplicatesCounted: 0 })
    .find(row => row.key === "duplicatesCounted"),
  { key: "duplicatesCounted", label: "Duplicates counted", count: 0, measured: true });
  for (const row of b2bFunnelRows(null)) {
    assert.equal(row.measured, false);
    assert.equal(row.count, null);
  }
  // Every displayed row names a counter the server actually stores, so the
  // screen cannot show a stage the pipeline does not measure.
  for (const row of B2B_FUNNEL_ROWS) {
    assert.ok(B2B_FUNNEL_KEYS.includes(row.key), row.key);
  }
});

test("AI99 b2b view: a pending key belongs to one query and only that query", () => {
  // The eight invariants the correction has to hold, as plain propositions,
  // threaded through ONE pending value the way the component's ref is. The same
  // lifecycle is driven against the real campaign backend in
  // b2b-workspace-submission.test.js; these are the rules it relies on.
  let issued = 0;
  const mint = () => "key-" + ++issued;
  let pending = B2B_NO_PENDING_SUBMISSIONS;
  const submit = query => {
    const submission = b2bSubmissionKey(pending, query, mint);
    pending = b2bRememberSubmission(pending, submission);
    return submission;
  };

  // 1. A first submission mints a key.
  const first = submit("Fixture Holdings");
  assert.deepEqual(first, { key: "key-1", comparison: "fixture holdings", reused: false });

  // 2. The same logical query reuses it, and mints nothing.
  assert.deepEqual(submit("Fixture Holdings"),
    { key: "key-1", comparison: "fixture holdings", reused: true });
  assert.equal(issued, 1);

  // 3, 4 and 5. A different query gets its own, different key.
  const second = submit("Other Industries");
  assert.equal(second.reused, false);
  assert.equal(second.key, "key-2");
  assert.notEqual(second.key, first.key);

  // The one a single slot got wrong: returning to the earlier query must reuse
  // the key it already has, not mint a third and duplicate its campaign.
  assert.deepEqual(submit("Fixture Holdings"),
    { key: "key-1", comparison: "fixture holdings", reused: true });
  assert.equal(issued, 2);

  // 6. Logical equality, not string equality, decides: a retyped name is the
  // same search and must not open a second campaign.
  for (const retyped of [
    "  Fixture   Holdings  ", "FIXTURE HOLDINGS", "Fixture, Holdings.", "fixture-holdings",
  ]) {
    assert.equal(b2bSubmissionKey(pending, retyped, mint).reused, true, retyped);
  }
  // But a genuinely different query never reuses, including the separator case.
  for (const different of ["Fixture", "Fixture Holding", "FixtureHoldings"]) {
    assert.equal(b2bSubmissionKey(pending, different, mint).reused, false, different);
  }

  // 7. Success forgets that query's key, and ONLY that query's: another
  // unresolved search still needs its own key to make its retry idempotent.
  pending = b2bForgetSubmission(pending, first);
  assert.deepEqual([...pending], [{ key: "key-2", comparison: "other industries" }]);
  assert.equal(b2bSubmissionKey(pending, "Fixture Holdings", mint).reused, false);
  assert.equal(b2bSubmissionKey(pending, "Other Industries", mint).reused, true);

  // 8. The set is bounded, newest first, and forgets the oldest rather than
  // growing without limit.
  let bounded = B2B_NO_PENDING_SUBMISSIONS;
  for (let index = 0; index <= MAX_B2B_PENDING_SUBMISSIONS; index += 1) {
    bounded = b2bRememberSubmission(bounded,
      b2bSubmissionKey(bounded, "Fixture Number " + index, mint));
  }
  assert.equal(bounded.length, MAX_B2B_PENDING_SUBMISSIONS);
  assert.equal(bounded[0].comparison,
    "fixture number " + MAX_B2B_PENDING_SUBMISSIONS);
  assert.equal(bounded.some(entry => entry.comparison === "fixture number 0"), false);

  // Nothing is remembered for a query with no comparison identity, so a refused
  // submission cannot leave a key bound to something uncomparable.
  const unusable = b2bSubmissionKey(null, "!!!", mint);
  assert.equal(unusable.comparison, null);
  assert.deepEqual([...b2bRememberSubmission(null, unusable)], []);

  // The comparison is the server's own normalization, not a second one. "a-"
  // is accepted by the server with canonical "a", so it must compare, which an
  // earlier version of this contract got wrong.
  assert.equal(b2bQueryComparison("  ACME,  Inc. "), "acme inc");
  assert.equal(b2bQueryComparison("a-"), "a");
  assert.equal(b2bQueryComparison("a"), null);
  assert.equal(b2bQueryComparison(""), null);
  assert.equal(b2bQueryComparison(null), null);
  assert.equal(b2bQueryComparison(42), null);
});
