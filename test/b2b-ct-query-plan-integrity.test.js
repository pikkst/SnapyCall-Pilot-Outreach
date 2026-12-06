// AI99 Phase 3b-A revision 1 — the query-plan trust boundary, adversarially.
//
// Every test in this file BYPASSES `planCtDiscoveryQuery` and submits a
// hand-built plan straight to the consuming boundary: `assertProjectedPlan`,
// `encodeCtDiscoveryQuery` and `parseCtDiscoveryPage`. That is the threat the
// revision-1 directive names: a caller can construct a malformed plan,
// recompute its UNKEYED digest and submit it directly, so a digest comparison
// cannot be the check.
//
// `forged()` therefore always recomputes the plan digest. Every refusal below
// is a refusal of a plan whose digest verifies perfectly.
//
// FIXTURE PROVENANCE: every value here was written by hand for these tests. No
// Connecticut dataset was queried and nothing is dispatched: the plans are
// values and the encoded query is a string a test inspects.
import test from "node:test";
import assert from "node:assert/strict";
import {
  CT_BUSINESS_MASTER_DATASET_ID,
  CT_EMPTY_VOCABULARY,
  CT_FIXTURE_VOCABULARY,
  CT_KNOWN_VOCABULARY_VERSIONS,
  CT_PRINCIPALS_DATASET_ID,
  CT_PROJECTED_COLUMNS,
  findCtVocabulary,
} from "../server/b2b/registry-ct-dataset.ts";
import {
  CT_BUSINESS_MASTER_PATH,
  CT_MAX_PAGE_INDEX,
  CT_PLAN_FAILURES,
  CT_WHERE_TERM_SPECS,
  CtPlanError,
  assertProjectedPlan,
  ctQueryPlanDigest,
  encodeCtDiscoveryQuery,
  isCanonicalKeysetBoundary,
  planCtDiscoveryQuery,
} from "../server/b2b/registry-ct-query.ts";
import { searchCriteriaDigest } from "../server/b2b/registry-adapter.ts";
import { parseCtDiscoveryPage } from "../server/b2b/registry-ct-parse.ts";
import { ctFixtureCapability } from "../server/b2b/registry-ct-fixture-capability.ts";
import {
  ctFixtureCriteria,
  ctFixturePage,
  ctFixtureRetrieval,
} from "./helpers/b2b-ct-fixtures.js";

const basePlan = (criteria = ctFixtureCriteria(), options = {}) =>
  planCtDiscoveryQuery(criteria, { vocabulary: CT_FIXTURE_VOCABULARY, ...options });

const continuedPlan = () =>
  basePlan(ctFixtureCriteria(), { pageIndex: 1, afterIdentifier: "C1000003" });

/**
 * A caller-built plan carrying a CORRECTLY RECOMPUTED plan digest.
 *
 * A plan whose shape is too broken to hash at all is still submittable, so the
 * digest falls back to a syntactically valid one rather than the helper
 * throwing: the point is to reach the semantic checks, not to hash.
 */
function forged(patch, base = basePlan()) {
  const draft = { ...base, ...patch };
  delete draft.planDigest;
  let planDigest = "0".repeat(64);
  try {
    planDigest = ctQueryPlanDigest(draft);
  } catch {
    // An unhashable plan is exactly as submittable as a hashable one.
  }
  return Object.freeze({ ...draft, planDigest });
}

/** The clause a given origin is allowed to produce, so a test can bend one. */
function clause(origin, values, overrides = {}) {
  const spec = CT_WHERE_TERM_SPECS.find(entry => entry.origin === origin);
  assert.ok(spec, `${origin} must be a canonical clause origin`);
  return {
    column: spec.column, operator: spec.operator, values, origin, ...overrides,
  };
}

/**
 * A plan for `criteria` with one clause's values replaced, carrying a correctly
 * recomputed plan digest AND the criteria digest the planner itself wrote.
 *
 * This is the shape the P1-04 finding describes: because the criteria digest is
 * taken over NORMALIZED criteria, a non-canonical spelling of the same value
 * reconstructs to the canonical one and the untouched digest still verifies. So
 * a refusal here cannot be a digest refusal — there is nothing wrong with
 * either digest.
 */
function bent(origin, values, criteria = ctFixtureCriteria()) {
  const planned = basePlan(criteria);
  const where = planned.where.map(
    entry => (entry.origin === origin ? { ...entry, values } : entry),
  );
  assert.ok(
    where.some(entry => entry.origin === origin),
    `${origin} must be a clause the planned criteria produce`,
  );
  const plan = forged({ where }, planned);
  // The two digests are consistent with the forged plan, by construction.
  assert.equal(plan.planDigest, ctQueryPlanDigest({ ...plan, planDigest: undefined }));
  assert.equal(plan.criteriaDigest, searchCriteriaDigest(criteria));
  return plan;
}

/** Refused by BOTH consuming entry points, with the same bounded code. */
function refuses(plan, code, label) {
  assert.ok(CT_PLAN_FAILURES.includes(code), `${code} must be an allowlisted failure code`);
  const matches = error => error instanceof CtPlanError && error.code === code;
  assert.throws(() => assertProjectedPlan(plan), matches, `${label}: assert must refuse ${code}`);
  assert.throws(
    () => encodeCtDiscoveryQuery(plan), matches, `${label}: encode must refuse ${code}`,
  );
}

test("AI99 #3bA-r1 plan integrity: the projection cannot be widened, narrowed or reordered", () => {
  // 1. A duplicated allowed column — same length, same membership, not the
  //    allowlist. Membership checking alone would have passed this.
  const duplicated = [...CT_PROJECTED_COLUMNS];
  duplicated[1] = duplicated[0];
  refuses(forged({ projection: duplicated }), "PROJECTION_NOT_APPLIED", "duplicated column");

  // 2. A missing required column.
  refuses(
    forged({ projection: CT_PROJECTED_COLUMNS.slice(0, 14) }),
    "PROJECTION_NOT_APPLIED", "missing column",
  );
  refuses(forged({ projection: [] }), "PROJECTION_NOT_APPLIED", "empty projection");

  // 3. A reordered, noncanonical projection: every member allowed, order not.
  refuses(
    forged({ projection: [...CT_PROJECTED_COLUMNS].reverse() }),
    "PROJECTION_NOT_APPLIED", "reordered projection",
  );

  // A widened projection and a wildcard selection.
  for (const projection of [
    [...CT_PROJECTED_COLUMNS, "business_email_address"],
    ["*"],
    [...CT_PROJECTED_COLUMNS.slice(0, 14), "*"],
    [...CT_PROJECTED_COLUMNS.slice(0, 14), "business_email_address"],
    "accountnumber,name",
    null,
  ]) {
    refuses(forged({ projection }), "PROJECTION_NOT_APPLIED", "non-allowlist projection");
  }

  // The policy the projection was built under is part of the projection.
  refuses(
    forged({ projectionPolicyDigest: "0".repeat(64) }),
    "PROJECTION_NOT_APPLIED", "foreign policy digest",
  );
  refuses(
    forged({ projectionPolicyVersion: "us-ct-organization-only-projection-v2" }),
    "PROJECTION_NOT_APPLIED", "foreign policy version",
  );

  // A clause on a column the projection never names: the source would read a
  // column for us that it is not allowed to send us.
  refuses(
    forged({ where: [clause("organizationName", ["Fixture Holdings LLC"], {
      column: "business_email_address",
    })] }),
    "PROJECTION_NOT_APPLIED", "clause on an excluded column",
  );
});

test("AI99 #3bA-r1 plan integrity: the dataset, the path and the dialect are exact", () => {
  // 4. A modified dataset identifier, including the sibling person datasets.
  for (const datasetId of [CT_PRINCIPALS_DATASET_ID, "ka36-64k6", "abcd-1234", "", null]) {
    refuses(forged({ datasetId }), "DATASET_NOT_PERMITTED", "foreign dataset id");
  }

  // 5. A modified dataset path: a sibling dataset, a bulk export, another
  //    response format, a portal browse path.
  for (const datasetPath of [
    `/resource/${CT_PRINCIPALS_DATASET_ID}.json`,
    `/resource/${CT_BUSINESS_MASTER_DATASET_ID}.csv`,
    `/resource/${CT_BUSINESS_MASTER_DATASET_ID}.json/export`,
    `/api/odata/v4/${CT_BUSINESS_MASTER_DATASET_ID}`,
    `/api/views/${CT_BUSINESS_MASTER_DATASET_ID}/rows.csv`,
    "/browse", "", null, 42,
  ]) {
    refuses(forged({ datasetPath }), "PATH_REFUSED", "foreign dataset path");
  }
  assert.equal(basePlan().datasetPath, CT_BUSINESS_MASTER_PATH);

  // 6. An unsupported query dialect. The one dialect we encode is itself
  //    unverified against the source (PD_GATE_02); naming another is not a way
  //    to get a query out of this boundary.
  for (const queryDialect of ["SODA3", "SODA_3", "SQL", "ODATA_V4", "", null, undefined]) {
    refuses(forged({ queryDialect }), "QUERY_DIALECT_NOT_SUPPORTED", "foreign dialect");
  }
});

test("AI99 #3bA-r1 plan integrity: ordering, limit and paging are bounded", () => {
  // 7. An unauthorized order-by column — including one that IS projected.
  for (const orderByColumn of ["name", "date_registration", "business_email_address", "", null]) {
    refuses(forged({ orderByColumn }), "ORDER_NOT_CANONICAL", "foreign order column");
  }

  // 8. An invalid order direction. Keyset paging ascends; DESC would walk the
  //    register from the other end with a boundary that means nothing there.
  for (const orderDirection of ["DESC", "desc", "asc", "", null]) {
    refuses(forged({ orderDirection }), "ORDER_NOT_CANONICAL", "foreign order direction");
  }

  // 9. An excessive or invalid limit.
  for (const limit of [51, 5000, 0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY, "50", null]) {
    refuses(forged({ limit }), "LIMIT_UNUSABLE", "unusable limit");
  }
  assert.doesNotThrow(() => assertProjectedPlan(forged({ limit: 1 })));
  assert.doesNotThrow(() => assertProjectedPlan(forged({ limit: 50 })));

  // 14a. An invalid page index.
  for (const pageIndex of [-1, 1.5, CT_MAX_PAGE_INDEX + 1, "1", null, Number.NaN]) {
    refuses(
      forged({ pageIndex }, continuedPlan()), "PAGE_INDEX_UNUSABLE", "unusable page index",
    );
  }

  // 14b. An invalid keyset boundary: unnormalized, wrong charset, overlong.
  for (const afterIdentifier of [
    "lower case", "bad*char", " C1000003", "C1000003 ", "a".repeat(80), "", 7,
  ]) {
    assert.equal(isCanonicalKeysetBoundary(afterIdentifier), false);
    refuses(
      forged({ afterIdentifier, where: [
        ...basePlan().where, clause("keysetBoundary", [afterIdentifier]),
      ] }, continuedPlan()),
      "CURSOR_BOUNDARY_UNUSABLE", "unusable keyset boundary",
    );
  }
  assert.equal(isCanonicalKeysetBoundary("C1000003"), true);
});

test("AI99 #3bA-r1 plan integrity: enumeration is refused at the consuming boundary", () => {
  // 10. An empty where clause. This is the Phase 3a refusal — "a criteria-free
  //     search would be an enumeration request" — reaching the boundary that
  //     turns a plan into a query, not merely the one that builds a plan.
  refuses(forged({ where: [] }), "ENUMERATION_REFUSED", "empty where clause");
  refuses(
    forged({ where: [], dateSemantics: "NOT_FILTERED" }),
    "ENUMERATION_REFUSED", "empty where clause",
  );

  // 11. A narrowing-only where clause: "every active fixture LLC in Connecticut
  //     formed since 2020" is the whole register with four filters on it.
  const narrowing = [
    [clause("entityTypes", ["FIXTURE_LLC"])],
    [clause("entityStatuses", ["FIXTURE_ACTIVE"])],
    [clause("geography.region", ["CT"])],
    [clause("incorporatedBetween", ["2020-01-01", "2024-12-31"])],
    [
      clause("entityTypes", ["FIXTURE_LLC"]),
      clause("entityStatuses", ["FIXTURE_ACTIVE"]),
      clause("geography.region", ["CT"]),
      clause("incorporatedBetween", ["2020-01-01", "2024-12-31"]),
    ],
  ];
  for (const where of narrowing) {
    const hasDate = where.some(entry => entry.origin === "incorporatedBetween");
    refuses(
      forged({
        where,
        dateSemantics: hasDate
          ? "MIXED_DOMESTIC_FORMATION_AND_FOREIGN_REGISTRATION"
          : "NOT_FILTERED",
      }),
      "ENUMERATION_REFUSED", "narrowing-only where clause",
    );
  }

  // And a narrowing-only plan has no honest criteria digest to carry either:
  // the criteria contract refuses to digest a set it would refuse to normalize.
  assert.throws(
    () => searchCriteriaDigest({ entityTypes: ["FIXTURE_LLC"], maxResults: 50 }),
    /at least one bounded selective criterion/,
  );

  // A keyset boundary is not a selective criterion: resuming is not selecting.
  refuses(
    forged({ where: [clause("keysetBoundary", ["C1000003"])] }, continuedPlan()),
    "ENUMERATION_REFUSED", "boundary-only where clause",
  );
});

test("AI99 #3bA-r1 plan integrity: the clause vocabulary is closed", () => {
  const base = basePlan();

  // 12. An unsupported operator, and a supported operator used on a column its
  //     origin does not filter with.
  for (const operator of ["LIKE", "NOT_IN", "CONTAINS", "=", "", null]) {
    refuses(
      forged({ where: [clause("organizationName", ["Fixture Holdings LLC"], { operator })] }),
      "WHERE_TERM_NOT_PERMITTED", "unsupported operator",
    );
  }
  refuses(
    forged({ where: [clause("organizationName", ["Fixture Holdings LLC"], { operator: "IN" })] }),
    "WHERE_TERM_NOT_PERMITTED", "operator not this origin's",
  );
  refuses(
    forged({ where: [clause("activityCodes", ["541511"], { operator: "EQUALS" })] }),
    "WHERE_TERM_NOT_PERMITTED", "operator not this origin's",
  );

  // An origin outside the table, and a clause that is not a structured term.
  for (const where of [
    [clause("activityCodes", ["541511"], { origin: "freeText" })],
    [clause("activityCodes", ["541511"], { origin: "" })],
    [{ column: "name", operator: "EQUALS", values: ["Fixture"] }],
    [null], ["name = 'Fixture'"], [{}],
  ]) {
    refuses(forged({ where }), "WHERE_TERM_NOT_PERMITTED", "clause outside the table");
  }
  refuses(forged({ where: "name = 'Fixture'" }), "WHERE_TERM_NOT_PERMITTED", "where is not a list");

  // A clause naming a column that belongs to another origin.
  refuses(
    forged({ where: [clause("geography.locality", ["Fixture City"], { column: "name" })] }),
    "WHERE_TERM_NOT_PERMITTED", "column not this origin's",
  );

  // Duplicated and reordered clauses. Order is load-bearing: two orderings
  // encode to two request lines and two digests, and determinism is what a
  // cursor and a page digest bind to.
  refuses(
    forged({ where: [...base.where, clause("activityCodes", ["541511"])] }),
    "WHERE_TERM_NOT_PERMITTED", "duplicated clause",
  );
  refuses(
    forged({ where: [...base.where].reverse() }),
    "WHERE_TERM_NOT_PERMITTED", "reordered clauses",
  );

  // 13. An operator-specific value count: BETWEEN takes two, EQUALS one, IN at
  //     least one and at most the contract's bound.
  for (const values of [[], ["2020-01-01"], ["2020-01-01", "2024-12-31", "2025-01-01"]]) {
    refuses(
      forged({
        where: [clause("incorporatedBetween", values)],
        dateSemantics: "MIXED_DOMESTIC_FORMATION_AND_FOREIGN_REGISTRATION",
      }),
      "WHERE_VALUE_CARDINALITY", "between value count",
    );
  }
  for (const values of [[], ["Fixture City", "Other City"]]) {
    refuses(
      forged({ where: [clause("geography.locality", values)] }),
      "WHERE_VALUE_CARDINALITY", "equals value count",
    );
  }
  refuses(
    forged({ where: [clause("activityCodes", [])] }),
    "WHERE_VALUE_CARDINALITY", "empty in-list",
  );
  // Thirteen activity codes: past the contract's bound, where a filter stops
  // being a filter.
  refuses(
    forged({ where: [clause("activityCodes",
      Array.from({ length: 13 }, (unused, index) => `5415${String(index).padStart(2, "0")}`))] }),
    "WHERE_VALUE_CARDINALITY", "in-list past the bound",
  );
  for (const values of ["541511", null, 541511]) {
    refuses(
      forged({ where: [clause("activityCodes", values)] }),
      "WHERE_VALUE_CARDINALITY", "values is not a list",
    );
  }
});

test("AI99 #3bA-r1 plan integrity: filter values must satisfy the criteria contract", () => {
  // Values that could only have come from someone probing the query language,
  // or that no normalized criteria set could have carried. The criteria
  // contract is REUSED here rather than restated, so this boundary cannot drift
  // away from the one the planner applies.
  for (const locality of [
    "Fixture'); DROP TABLE x; --",
    "Fixture City; SELECT",
    "Fixture*",
    "Fixture%City",
    "*",
    "<script>alert(1)</script>",
    "Fixture\u0000City",
    "  ",
    "a".repeat(300),
  ]) {
    refuses(
      forged({ where: [clause("geography.locality", [locality])] }),
      "FILTER_VALUE_NOT_SAFE", "unsafe filter value",
    );
  }
  for (const values of [[""], [" "]]) {
    refuses(
      forged({ where: [clause("geography.locality", values)] }),
      "FILTER_VALUE_NOT_SAFE", "empty filter value",
    );
  }
  // A repeated value in an IN list is refused by the criteria contract itself.
  refuses(
    forged({ where: [clause("activityCodes", ["541511", "541511"])] }),
    "FILTER_VALUE_NOT_SAFE", "repeated in-list value",
  );
  // A DIFFERENT value set than the criteria digest covers. Kept, but named for
  // what it actually proves: the digest-binding check, because `541512` is not
  // in the fixture criteria at all. Ordering with the value set HELD IDENTICAL
  // is the next test's subject, and that is the case this one never covered.
  refuses(
    forged({ where: [
      clause("activityCodes", ["541512", "541511"]),
      clause("geography.region", ["CT"]),
      clause("geography.locality", ["Fixture City"]),
    ] }),
    "CRITERIA_BINDING_MISMATCH", "in-list naming an uncovered value",
  );
});

test("AI99 #3bA-r2 plan integrity: a clause value must be canonical, not merely normalizable",
  () => {
  // P1-04. `searchCriteriaDigest` normalizes BEFORE it hashes — `comparableText`
  // applies NFKC, collapses whitespace runs and trims, and `boundedFilterList`
  // sorts — so the digest covers what a criteria set MEANS, not the bytes a
  // clause carries. Every plan below therefore has two perfectly consistent
  // digests and still asks a different question than they describe: the
  // encoder writes the request line from the clause's own bytes.
  //
  // `bent()` asserts that BOTH digests verify against the forged plan before it
  // is submitted, which is what made these plans acceptable to the previous
  // revision — four of them were reproduced as accepted against `5ec646f`
  // before the fix, with the emitted `$where` carrying the forged bytes.
  const normalizable = [
    ["repeated whitespace", "geography.locality", ["Fixture  City"]],
    ["leading and trailing whitespace", "geography.locality", ["  Fixture City  "]],
    ["an interior tab", "geography.locality", ["Fixture\tCity"]],
    ["a newline", "geography.locality", ["Fixture\nCity"]],
    // NFKC folds fullwidth and compatibility forms, so these are three more
    // spellings of the same normalized city.
    ["an NFKC fullwidth variant", "geography.locality", ["\uFF26ixture City"]],
    ["an NFKC non-breaking space", "geography.locality", ["Fixture\u00a0City"]],
  ];
  for (const [label, origin, values] of normalizable) {
    refuses(bent(origin, values), "FILTER_VALUE_NOT_CANONICAL", label);
  }

  // Not confined to one criterion: every origin that carries a criterion value.
  refuses(
    bent("registryIdentifier", ["  C1000001  "], { registryIdentifier: "C1000001", maxResults: 1 }),
    "FILTER_VALUE_NOT_CANONICAL", "identifier with padding",
  );
  refuses(
    bent("organizationName", ["Fixture  Holdings LLC"],
      { organizationName: "Fixture Holdings LLC", maxResults: 5 }),
    "FILTER_VALUE_NOT_CANONICAL", "name with a doubled space",
  );
  const byPostalCode = { geography: { postalCode: "06100" }, maxResults: 20 };
  refuses(
    bent("geography.postalCode", [" 06100"], byPostalCode),
    "FILTER_VALUE_NOT_CANONICAL", "postal code with padding",
  );
  refuses(
    // Fullwidth digits: NFKC folds them to `06100`, so the criteria digest is
    // unchanged and the clause's own bytes are the only difference.
    bent("geography.postalCode", ["\uFF10\uFF16\uFF11\uFF10\uFF10"], byPostalCode),
    "FILTER_VALUE_NOT_CANONICAL", "postal code in fullwidth digits",
  );
  const narrowed = {
    activityCodes: ["541511"],
    entityTypes: ["FIXTURE_LLC"],
    entityStatuses: ["FIXTURE_ACTIVE"],
    incorporatedBetween: { from: "2020-01-01", to: "2024-12-31" },
    geography: { locality: "Fixture City" },
    maxResults: 10,
  };
  // The two vocabulary-bound origins are refused EARLIER and on stronger
  // grounds: a padded value is not a member of the plan's named vocabulary at
  // all. Asserted as what it is rather than reshaped to the new code — the
  // closed-vocabulary rule is the tighter of the two checks here.
  refuses(
    bent("entityTypes", [" FIXTURE_LLC"], narrowed),
    "ENTITY_TYPE_NOT_IN_VOCABULARY", "entity type with padding",
  );
  refuses(
    bent("entityStatuses", ["FIXTURE_ACTIVE "], narrowed),
    "ENTITY_STATUS_NOT_IN_VOCABULARY", "entity status with padding",
  );
  // A formation bound has no normalization leniency to exploit in the first
  // place: `isCanonicalDate` is applied to the raw value, so a padded date is
  // not a date. Refused by the criteria contract, one step earlier.
  refuses(
    bent("incorporatedBetween", ["2020-01-01 ", "2024-12-31"], narrowed),
    "FILTER_VALUE_NOT_SAFE", "formation bound with padding",
  );

  // ORDERING, with the value SET held identical. This is the case the previous
  // revision did not actually cover: the earlier unsorted-list test also
  // changed which values were named, so it could pass on the digest check
  // alone. Here the forged list is a permutation of the planner's own, the
  // criteria digest is the planner's own, and the only difference is order.
  const twoCodes = { ...ctFixtureCriteria(), activityCodes: ["541511", "541512"] };
  const sorted = basePlan(twoCodes).where
    .find(entry => entry.origin === "activityCodes")?.values ?? [];
  const permuted = [...sorted].reverse();
  assert.deepEqual([...permuted].sort(), [...sorted].sort(), "the value set must be identical");
  assert.notDeepEqual(permuted, sorted, "the order must differ");
  const unsorted = bent("activityCodes", permuted, twoCodes);
  assert.equal(unsorted.criteriaDigest, searchCriteriaDigest(twoCodes));
  refuses(unsorted, "FILTER_VALUE_NOT_CANONICAL", "permuted in-list, identical value set");
  const twoStatuses = {
    ...ctFixtureCriteria(), entityStatuses: ["FIXTURE_ACTIVE", "FIXTURE_INACTIVE"],
  };
  refuses(
    bent("entityStatuses", ["FIXTURE_INACTIVE", "FIXTURE_ACTIVE"], twoStatuses),
    "FILTER_VALUE_NOT_CANONICAL", "permuted status list, identical value set",
  );

  // The refusal is FAIL-CLOSED: nothing is canonicalized on the way through, so
  // no non-canonical value reaches a request line by either entry point.
  const bypassed = bent("geography.locality", ["Fixture  City"]);
  assert.throws(() => encodeCtDiscoveryQuery(bypassed), CtPlanError);
  const rows = ctFixturePage(2);
  const parsed = parseCtDiscoveryPage(
    rows, bypassed, ctFixtureRetrieval(rows), ctFixtureCapability(), CT_FIXTURE_VOCABULARY,
  );
  assert.equal(parsed.ok, false);
  assert.equal(parsed.reason, "PLAN_NOT_PROJECTED");

  // And the canonical spellings still pass, by both entry points: the check
  // refuses non-canonical FORM, it does not narrow what the contract accepts.
  for (const criteria of [ctFixtureCriteria(), twoCodes, narrowed, twoStatuses,
    { registryIdentifier: "C1000001", maxResults: 1 },
    { organizationName: "Fixture Holdings LLC", maxResults: 5 },
    byPostalCode]) {
    const planned = basePlan(criteria);
    assert.doesNotThrow(() => assertProjectedPlan(planned));
    assert.doesNotThrow(() => encodeCtDiscoveryQuery(planned));
    // Every clause value a criterion produced is already its own canonical form.
    for (const entry of planned.where) {
      for (const value of entry.values) {
        assert.equal(value, value.normalize("NFKC").replace(/\s+/g, " ").trim(), entry.origin);
      }
    }
  }
});

test("AI99 #3bA-r1 plan integrity: criteria and continuation bindings must hold", () => {
  // 15a. Clauses edited to filter a different market while the criteria digest
  //      still binds the original one. Without this check the plan would page
  //      under a criteria identity that is not its own: a run opened for one
  //      market would accept organizations only another market ever selected.
  refuses(
    forged({ where: [
      clause("activityCodes", ["541511"]),
      clause("geography.region", ["CT"]),
      clause("geography.locality", ["Other City"]),
    ] }),
    "CRITERIA_BINDING_MISMATCH", "clauses edited under a foreign criteria digest",
  );
  refuses(
    forged({ criteriaDigest: "0".repeat(64) }),
    "CRITERIA_BINDING_MISMATCH", "foreign criteria digest",
  );
  refuses(
    forged({ criteriaDigest: null }), "CRITERIA_BINDING_MISMATCH", "absent criteria digest",
  );
  // A dropped clause is the same failure: narrower criteria, same digest.
  refuses(
    forged({ where: basePlan().where.slice(0, 2) }),
    "CRITERIA_BINDING_MISMATCH", "dropped clause",
  );

  // 15b. Page index and keyset boundary are one fact. A first page with a
  //      boundary would resume mid-register while claiming to have returned
  //      nothing yet; a continued page without one would re-request its own
  //      rows. Neither half is accepted without the other.
  refuses(
    forged({ afterIdentifier: "C1000003" }),
    "CONTINUATION_BINDING_INCONSISTENT", "first page with a boundary",
  );
  refuses(
    forged({ pageIndex: 1 }), "CONTINUATION_BINDING_INCONSISTENT", "continued page without one",
  );
  refuses(
    forged({ afterIdentifier: null, where: basePlan().where }, continuedPlan()),
    "CONTINUATION_BINDING_INCONSISTENT", "continued page without a boundary",
  );
  // A boundary clause that filters on something other than the boundary the
  // plan carries: the clause is what the source sees, so it is what must agree.
  refuses(
    forged({ where: [...basePlan().where, clause("keysetBoundary", ["C9999999"])] },
      continuedPlan()),
    "CONTINUATION_BINDING_INCONSISTENT", "boundary clause disagreeing with the plan",
  );
  refuses(
    forged({ where: basePlan().where }, continuedPlan()),
    "CONTINUATION_BINDING_INCONSISTENT", "continued page with no boundary clause",
  );
  // The planner cannot build either half-state in the first place.
  for (const options of [
    { pageIndex: 1 },
    { afterIdentifier: "C1000003" },
    { pageIndex: 0, afterIdentifier: "C1000003" },
  ]) {
    assert.throws(
      () => basePlan(ctFixtureCriteria(), options),
      error => error instanceof CtPlanError &&
        error.code === "CONTINUATION_BINDING_INCONSISTENT",
      `${JSON.stringify(options)} must not be plannable`,
    );
  }

  // 15c. What a date range in this register MEANS is part of the plan: for a
  //      foreign entity `date_registration` is the Connecticut registration
  //      date, not the formation date. A plan may not understate that.
  refuses(
    forged({ where: [
      clause("activityCodes", ["541511"]),
      clause("geography.region", ["CT"]),
      clause("geography.locality", ["Fixture City"]),
      clause("incorporatedBetween", ["2020-01-01", "2024-12-31"]),
    ], dateSemantics: "NOT_FILTERED" }),
    "DATE_SEMANTICS_INCONSISTENT", "date clause declared unfiltered",
  );
  refuses(
    forged({ dateSemantics: "MIXED_DOMESTIC_FORMATION_AND_FOREIGN_REGISTRATION" }),
    "DATE_SEMANTICS_INCONSISTENT", "no date clause declared mixed",
  );
  refuses(
    forged({ dateSemantics: "DOMESTIC_FORMATION" }),
    "DATE_SEMANTICS_INCONSISTENT", "invented date semantics",
  );
});

test("AI99 #3bA-r1 plan integrity: an unknown vocabulary cannot be filtered against", () => {
  // Only synthetic vocabularies exist to name, so a plan naming a version this
  // layer does not know is naming a value domain nobody established.
  for (const vocabularyVersion of [
    "us-ct-verified-vocabulary-v1", "us-ct-fixture-vocabulary-v2", "", null,
  ]) {
    refuses(forged({ vocabularyVersion }), "VOCABULARY_NOT_USABLE", "unknown vocabulary version");
  }
  for (const vocabularyProvenance of ["VERIFIED", "OFFICIAL", "", null]) {
    refuses(
      forged({ vocabularyProvenance }), "VOCABULARY_NOT_USABLE", "non-fixture provenance",
    );
  }
  assert.deepEqual([...CT_KNOWN_VOCABULARY_VERSIONS].sort(), [
    "us-ct-fixture-vocabulary-v1", "us-ct-unknown-vocabulary-v1",
  ]);
  assert.equal(findCtVocabulary(CT_FIXTURE_VOCABULARY.vocabularyVersion), CT_FIXTURE_VOCABULARY);
  assert.equal(findCtVocabulary(CT_EMPTY_VOCABULARY.vocabularyVersion), CT_EMPTY_VOCABULARY);
  assert.equal(findCtVocabulary("anything else"), null);

  // 16, the strongest form: an adversary who recomputes the criteria digest TOO
  // still cannot filter on a real-looking `business_type`, because the clause
  // values are re-checked against the vocabulary the plan itself names.
  const withEntityType = {
    activityCodes: ["541511"],
    geography: { region: "CT", locality: "Fixture City" },
    entityTypes: ["LLC"],
    maxResults: 50,
  };
  refuses(
    forged({
      where: [
        clause("entityTypes", ["LLC"]),
        clause("activityCodes", ["541511"]),
        clause("geography.region", ["CT"]),
        clause("geography.locality", ["Fixture City"]),
      ],
      criteriaDigest: searchCriteriaDigest(withEntityType),
    }),
    "ENTITY_TYPE_NOT_IN_VOCABULARY", "real-looking entity type with both digests recomputed",
  );
  refuses(
    forged({
      where: [
        clause("entityStatuses", ["ACTIVE"]),
        clause("activityCodes", ["541511"]),
        clause("geography.region", ["CT"]),
        clause("geography.locality", ["Fixture City"]),
      ],
      criteriaDigest: searchCriteriaDigest({
        activityCodes: ["541511"],
        geography: { region: "CT", locality: "Fixture City" },
        entityStatuses: ["ACTIVE"],
        maxResults: 50,
      }),
    }),
    "ENTITY_STATUS_NOT_IN_VOCABULARY", "real-looking status with both digests recomputed",
  );
  // A plan naming the vocabulary that establishes NOTHING — the real
  // Connecticut position today — cannot carry either filter at all.
  refuses(
    forged({
      where: [
        clause("entityTypes", ["FIXTURE_LLC"]),
        clause("activityCodes", ["541511"]),
        clause("geography.region", ["CT"]),
        clause("geography.locality", ["Fixture City"]),
      ],
      vocabularyVersion: CT_EMPTY_VOCABULARY.vocabularyVersion,
      criteriaDigest: searchCriteriaDigest({
        activityCodes: ["541511"],
        geography: { region: "CT", locality: "Fixture City" },
        entityTypes: ["FIXTURE_LLC"],
        maxResults: 50,
      }),
    }),
    "ENTITY_TYPE_NOT_IN_VOCABULARY", "fixture type against the empty vocabulary",
  );
});

test("AI99 #3bA-r1 plan integrity: the Connecticut register is not filtered elsewhere", () => {
  const foreignRegion = region => forged({
    where: [
      clause("activityCodes", ["541511"]),
      clause("geography.region", [region]),
      clause("geography.locality", ["Fixture City"]),
    ],
    criteriaDigest: searchCriteriaDigest({
      activityCodes: ["541511"],
      geography: { region, locality: "Fixture City" },
      maxResults: 50,
    }),
  });
  // A region other than Connecticut against the Connecticut register is a
  // contradiction, not an empty result — even with every digest recomputed.
  for (const region of ["NY", "MA", "CA"]) {
    refuses(foreignRegion(region), "REGION_NOT_THIS_REGISTER", "foreign region");
  }
  // And a region that MEANS Connecticut but is not the canonical token is
  // refused rather than silently rewritten, because a rewritten clause could
  // not be reconciled with the criteria digest taken over what was supplied.
  for (const region of ["ct", "Ct"]) {
    refuses(foreignRegion(region), "REGION_NOT_CANONICAL", "noncanonical CT token");
    assert.throws(
      () => basePlan(ctFixtureCriteria({ geography: { region, locality: "Fixture City" } })),
      error => error instanceof CtPlanError && error.code === "REGION_NOT_CANONICAL",
      `${region} must not be plannable`,
    );
  }
});

test("AI99 #3bA-r1 plan integrity: a recomputed digest never substitutes for semantics", () => {
  const base = basePlan();
  // Every plan refused above carried a digest that verifies. Spot-check that
  // claim directly rather than trusting the helper.
  const tampered = forged({ limit: 5000 });
  assert.equal(ctQueryPlanDigest(tampered), tampered.planDigest);
  refuses(tampered, "LIMIT_UNUSABLE", "digest-consistent tamper");

  // The digest is still checked — last, and only for what the semantic rules
  // cannot see: an otherwise canonical plan whose digest was not recomputed.
  refuses(
    Object.freeze({ ...base, planDigest: "0".repeat(64) }),
    "PLAN_DIGEST_MISMATCH", "stale digest",
  );
  refuses(
    Object.freeze({ ...base, planDigest: null }), "PLAN_DIGEST_MISMATCH", "absent digest",
  );

  // The parser boundary refuses the same plans, fail-closed, with no row read.
  const rows = ctFixturePage(2);
  const refused = parseCtDiscoveryPage(
    rows, forged({ limit: 5000 }), ctFixtureRetrieval(rows),
    ctFixtureCapability(), CT_FIXTURE_VOCABULARY,
  );
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "PLAN_NOT_PROJECTED");

  // What the boundary ADMITS is exactly a plan the planner could have built: a
  // hand-built plan with both digests recomputed is accepted only when it is
  // byte-identical to the planner's own output for those criteria.
  const otherCity = {
    activityCodes: ["541511"],
    geography: { region: "CT", locality: "Other City" },
    maxResults: 50,
  };
  const equivalent = forged({
    where: [
      clause("activityCodes", ["541511"]),
      clause("geography.region", ["CT"]),
      clause("geography.locality", ["Other City"]),
    ],
    criteriaDigest: searchCriteriaDigest(otherCity),
  });
  assert.doesNotThrow(() => assertProjectedPlan(equivalent));
  const planned = basePlan(otherCity);
  assert.equal(equivalent.planDigest, planned.planDigest);
  assert.equal(
    encodeCtDiscoveryQuery(equivalent).requestLine,
    encodeCtDiscoveryQuery(planned).requestLine,
  );
});

test("AI99 #3bA-r1 plan integrity: legitimate plans still encode deterministically", () => {
  // The correction must not have made a valid plan unencodable. Every criteria
  // shape the contract accepts still produces a plan, and the same criteria
  // still produce a byte-identical request line.
  const shapes = [
    ctFixtureCriteria(),
    { registryIdentifier: "C1000001", maxResults: 1 },
    { organizationName: "Mary's Diner LLC", maxResults: 5 },
    { activityCodes: ["541511", "541512"], maxResults: 50 },
    { geography: { postalCode: "06100" }, maxResults: 20 },
    {
      activityCodes: ["541511"],
      geography: { region: "CT", locality: "Fixture City", postalCode: "06100" },
      entityTypes: ["FIXTURE_LLC"],
      entityStatuses: ["FIXTURE_ACTIVE"],
      incorporatedBetween: { from: "2020-01-01", to: "2024-12-31" },
      maxResults: 10,
    },
  ];
  for (const criteria of shapes) {
    const first = encodeCtDiscoveryQuery(basePlan(criteria));
    const second = encodeCtDiscoveryQuery(basePlan(criteria));
    assert.equal(first.requestLine, second.requestLine);
    assert.equal(first.planDigest, second.planDigest);
    assert.deepEqual(first.parameters.map(([name]) => name),
      ["$select", "$where", "$order", "$limit"]);
    assert.equal(first.requestLine.includes("*"), false);
  }
  // Including a continued page, whose boundary clause is the last one.
  const continued = encodeCtDiscoveryQuery(continuedPlan());
  const where = continued.parameters.find(([name]) => name === "$where")?.[1] ?? "";
  assert.ok(where.endsWith("accountnumber > 'C1000003'"));
  // Clause order follows the canonical table, not the order criteria arrived in.
  assert.deepEqual(
    basePlan({
      geography: { locality: "Fixture City", region: "CT" },
      activityCodes: ["541511"],
      maxResults: 50,
    }).where.map(entry => entry.origin),
    ["activityCodes", "geography.region", "geography.locality"],
  );
  assert.deepEqual(
    CT_WHERE_TERM_SPECS.filter(spec => spec.selective).map(spec => spec.origin),
    ["registryIdentifier", "organizationName", "activityCodes",
      "geography.locality", "geography.postalCode"],
  );
});
