// AI99 Phase 3b-A — the amended discovery criteria contract.
//
// The amendment's whole risk is that widening the criteria set also widens what
// counts as a search. These tests pin the boundary from both sides: a bounded
// market definition is accepted, and everything that is an enumeration request
// wearing a filter is refused.
import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_ACTIVITY_CODE_FILTERS,
  MAX_ENTITY_STATUS_FILTERS,
  MAX_ENTITY_TYPE_FILTERS,
  MAX_FORMATION_RANGE_DAYS,
  MAX_SEARCH_RESULTS,
  NARROWING_CRITERION_NAMES,
  SELECTIVE_CRITERION_NAMES,
  isSelectiveCriteriaSet,
  normalizeSearchCriteria,
  searchCriteriaDigest,
  selectiveCriteriaPresent,
} from "../server/b2b/registry-adapter.ts";

test("AI99 #3bA criteria: the Phase 3a exact lookups are unchanged", () => {
  // Identifier and name searches are what Phase 3a supported, and the
  // amendment must not have altered either of them.
  assert.deepEqual(
    normalizeSearchCriteria({ registryIdentifier: " C1000001 ", maxResults: 5 }),
    { registryIdentifier: "C1000001", maxResults: 5 },
  );
  assert.deepEqual(
    normalizeSearchCriteria({ organizationName: "  Fixture Holdings LLC ", maxResults: 5 }),
    { organizationName: "Fixture Holdings LLC", maxResults: 5 },
  );
  // Still clamped to the per-response ceiling, whatever a caller asks for.
  assert.equal(
    normalizeSearchCriteria({ organizationName: "Fixture", maxResults: 10_000 }).maxResults,
    MAX_SEARCH_RESULTS,
  );
  // A register's own non-ASCII legal form survives: "OÜ" is a real entity type
  // and the identity contract preserves it, so the filter must too.
  assert.deepEqual(
    normalizeSearchCriteria({
      organizationName: "Fixture", entityTypes: [" OÜ ", "A/S"], maxResults: 1,
    }).entityTypes,
    ["A/S", "OÜ"],
  );
});

test("AI99 #3bA criteria: a bounded market definition is a search", () => {
  const criteria = normalizeSearchCriteria({
    activityCodes: ["541511", " 541512 "],
    geography: { region: "CT", locality: "Fixture City" },
    entityStatuses: ["FIXTURE_ACTIVE"],
    incorporatedBetween: { from: "2019-01-01", to: "2024-12-31" },
    maxResults: 50,
  });
  // Lists are de-duplicated and SORTED, so the same set supplied in a
  // different order normalizes identically and a cursor bound to one is valid
  // for the other.
  assert.deepEqual(criteria.activityCodes, ["541511", "541512"]);
  assert.deepEqual(
    searchCriteriaDigest(criteria),
    searchCriteriaDigest({ ...criteria, activityCodes: ["541512", "541511"] }),
  );
  assert.deepEqual(selectiveCriteriaPresent(criteria), ["activityCodes", "geography.locality"]);
  assert.equal(isSelectiveCriteriaSet(criteria), true);
});

test("AI99 #3bA criteria: an empty or criteria-free set is refused", () => {
  assert.throws(() => normalizeSearchCriteria({ maxResults: 5 }), /bounded selective criterion/);
  assert.throws(() => normalizeSearchCriteria(null), /Search criteria are required/);
  assert.throws(() => normalizeSearchCriteria({}), /positive integer/);
  // An empty list is not "no filter": it is a filter matching nothing, passed
  // where the caller meant to omit the criterion.
  assert.throws(
    () => normalizeSearchCriteria({ activityCodes: [], maxResults: 5 }),
    /must not be an empty list/,
  );
});

test("AI99 #3bA criteria: narrowing criteria alone are not a search", () => {
  // This is gap G-6's boundary. Each of these is "the whole register, filtered",
  // which is the enumeration request Phase 3a refused.
  for (const criteria of [
    { entityTypes: ["FIXTURE_LLC"] },
    { entityStatuses: ["FIXTURE_ACTIVE"] },
    { incorporatedBetween: { from: "2024-01-01", to: "2024-12-31" } },
    // A state-wide region filter against a single-state register selects
    // nothing at all, so region is deliberately NOT selective.
    { geography: { region: "CT" } },
    { entityTypes: ["FIXTURE_LLC"], entityStatuses: ["FIXTURE_ACTIVE"],
      incorporatedBetween: { from: "2020-01-01", to: "2024-12-31" },
      geography: { region: "CT" } },
  ]) {
    assert.throws(
      () => normalizeSearchCriteria({ ...criteria, maxResults: 5 }),
      /bounded selective criterion/,
      `${JSON.stringify(criteria)} must not be a search on its own`,
    );
  }
  // The two lists are disjoint and complete: nothing is both, nothing neither.
  assert.equal(
    SELECTIVE_CRITERION_NAMES.some(name => NARROWING_CRITERION_NAMES.includes(name)),
    false,
  );
});

test("AI99 #3bA criteria: a wildcard-only filter is refused", () => {
  for (const value of ["*", "%", "%%", "***", "_", "?", " * ", ".", "-"]) {
    assert.throws(
      () => normalizeSearchCriteria({ organizationName: value, maxResults: 5 }),
      /wildcard-only filter/,
      `${JSON.stringify(value)} must be refused`,
    );
  }
  // A wildcard anywhere in a value is refused too: this slice does exact
  // matching only, so a wildcard can only be an attempt to widen the search.
  for (const value of ["Fixture*", "Fix%ture", "Fixture?"]) {
    assert.throws(
      () => normalizeSearchCriteria({ organizationName: value, maxResults: 5 }),
      /must not carry a wildcard/,
    );
  }
  assert.throws(
    () => normalizeSearchCriteria({ activityCodes: ["*"], maxResults: 5 }),
    /wildcard-only filter/,
  );
});

test("AI99 #3bA criteria: query syntax in a value is refused", () => {
  // Defence in depth, not the control: the encoder emits escaped literals in a
  // clause it built itself, so no value can contribute syntax. These are the
  // shapes that could only come from someone probing the query language.
  for (const value of [
    "Fixture'; DROP TABLE x--",
    'Fixture" OR 1=1',
    "Fixture`",
    "Fixture\\",
    "Fixture -- comment",
    "Fixture /* comment */",
  ]) {
    assert.throws(
      () => normalizeSearchCriteria({ organizationName: value, maxResults: 5 }),
      /query syntax|wildcard/,
      `${JSON.stringify(value)} must be refused`,
    );
  }
  // Markup and control characters never become plain text.
  assert.throws(
    () => normalizeSearchCriteria({ organizationName: "<b>Fixture</b>", maxResults: 5 }),
    /usable text/,
  );
  assert.throws(
    () => normalizeSearchCriteria({ organizationName: "Fixture\u0000LLC", maxResults: 5 }),
    /usable text/,
  );
  // A legitimate name keeps its punctuation: refusing these would break real
  // discovery to guard against something the encoder already guards against.
  for (const value of ["Mary's Diner LLC", "Smith & Jones (Holdings) LLC", "A+B Design LLC"]) {
    assert.equal(
      normalizeSearchCriteria({ organizationName: value, maxResults: 5 }).organizationName,
      value,
    );
  }
  // A code-shaped criterion is held to a stricter charset, where no such
  // punctuation is legitimate.
  assert.throws(
    () => normalizeSearchCriteria({ activityCodes: ["541511'"], maxResults: 5 }),
    /query syntax|plain register code/,
  );
});

test("AI99 #3bA criteria: excessive filter cardinality is refused", () => {
  const codes = count => Array.from({ length: count }, (unused, index) =>
    String(500000 + index));
  assert.equal(
    normalizeSearchCriteria({
      activityCodes: codes(MAX_ACTIVITY_CODE_FILTERS), maxResults: 5,
    }).activityCodes.length,
    MAX_ACTIVITY_CODE_FILTERS,
  );
  assert.throws(
    () => normalizeSearchCriteria({
      activityCodes: codes(MAX_ACTIVITY_CODE_FILTERS + 1), maxResults: 5,
    }),
    new RegExp(`more than ${MAX_ACTIVITY_CODE_FILTERS} values`),
  );
  assert.throws(
    () => normalizeSearchCriteria({
      organizationName: "Fixture",
      entityTypes: codes(MAX_ENTITY_TYPE_FILTERS + 1),
      maxResults: 5,
    }),
    new RegExp(`more than ${MAX_ENTITY_TYPE_FILTERS} values`),
  );
  assert.throws(
    () => normalizeSearchCriteria({
      organizationName: "Fixture",
      entityStatuses: codes(MAX_ENTITY_STATUS_FILTERS + 1),
      maxResults: 5,
    }),
    new RegExp(`more than ${MAX_ENTITY_STATUS_FILTERS} values`),
  );
  // A repeated value is a caller bug, not something to silently fold away.
  assert.throws(
    () => normalizeSearchCriteria({ activityCodes: ["541511", "541511"], maxResults: 5 }),
    /must not repeat a value/,
  );
});

test("AI99 #3bA criteria: a formation range must be bounded at both ends", () => {
  const ok = normalizeSearchCriteria({
    activityCodes: ["541511"],
    incorporatedBetween: { from: "2020-01-01", to: "2024-12-31" },
    maxResults: 5,
  });
  assert.deepEqual(ok.incorporatedBetween, { from: "2020-01-01", to: "2024-12-31" });

  for (const range of [
    { from: "2020-01-01" },
    { to: "2024-12-31" },
    { from: "2020-01-01", to: null },
    { from: "2020-1-1", to: "2024-12-31" },
    // Round-trip verified: an impossible calendar date is not a date.
    { from: "2024-02-30", to: "2024-12-31" },
    { from: "2020-01-01T00:00:00.000Z", to: "2024-12-31" },
  ]) {
    assert.throws(
      () => normalizeSearchCriteria({
        activityCodes: ["541511"], incorporatedBetween: range, maxResults: 5,
      }),
      /two canonical calendar dates/,
      `${JSON.stringify(range)} must be refused`,
    );
  }
  assert.throws(
    () => normalizeSearchCriteria({
      activityCodes: ["541511"],
      incorporatedBetween: { from: "2024-12-31", to: "2020-01-01" },
      maxResults: 5,
    }),
    /must not end before it begins/,
  );
  // An unbounded-in-practice span is an enumeration with a date on it.
  assert.throws(
    () => normalizeSearchCriteria({
      activityCodes: ["541511"],
      incorporatedBetween: { from: "1900-01-01", to: "2026-01-01" },
      maxResults: 5,
    }),
    new RegExp(`more than ${MAX_FORMATION_RANGE_DAYS} days`),
  );
});

test("AI99 #3bA criteria: a geography criterion must name something", () => {
  assert.throws(
    () => normalizeSearchCriteria({ geography: {}, maxResults: 5 }),
    /must name a region, locality or postal code/,
  );
  assert.throws(
    () => normalizeSearchCriteria({ geography: "CT", maxResults: 5 }),
    /must be an object/,
  );
  assert.deepEqual(
    normalizeSearchCriteria({ geography: { postalCode: " 06100 " }, maxResults: 5 }).geography,
    { postalCode: "06100" },
  );
});

test("AI99 #3bA criteria: a continuation must look adapter-issued", () => {
  for (const token of ["", "short", "not a token!", "a".repeat(15)]) {
    assert.throws(
      () => normalizeSearchCriteria({
        organizationName: "Fixture", continuation: token, maxResults: 5,
      }),
      /opaque adapter-issued token|usable text/,
      `${JSON.stringify(token)} must be refused`,
    );
  }
  // The criteria digest a cursor binds to deliberately excludes the
  // continuation itself, so one cursor stays valid across the pages of one
  // search instead of invalidating itself on first use.
  const base = { organizationName: "Fixture", maxResults: 5 };
  assert.equal(
    searchCriteriaDigest(base),
    searchCriteriaDigest({ ...base, continuation: "a".repeat(32) }),
  );
  // And it does distinguish two different searches.
  assert.notEqual(
    searchCriteriaDigest(base),
    searchCriteriaDigest({ ...base, organizationName: "Fixture Two" }),
  );
});
