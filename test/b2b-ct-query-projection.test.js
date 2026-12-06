// AI99 Phase 3b-A — query construction and the source-side projection policy.
//
// The §12.10.2 distinction is the point of this file. Source-side exclusion
// means the query names the columns to return and the excluded ones are never
// collected; parser-side removal means they arrive and are then dropped, which
// cannot support a no-personal-data claim because Art. 4(2) collection has
// already happened. These tests assert the exclusion is structural: there is no
// code path that produces a query naming an excluded column.
import test from "node:test";
import assert from "node:assert/strict";
import {
  CT_BUSINESS_MASTER_COLUMN_COUNT,
  CT_BUSINESS_MASTER_DATASET_ID,
  CT_COLUMN_DISPOSITIONS,
  CT_EXCLUDED_COLUMN_GROUPS,
  CT_FIXTURE_VOCABULARY,
  CT_EMPTY_VOCABULARY,
  CT_PROJECTED_COLUMNS,
  CT_PROJECTION_POLICY_VERSION,
  ctColumnDisposition,
  ctProjectionCoverage,
  ctProjectionPolicyDigest,
  ctProjectionPolicyStatement,
  excludedColumnReasonCode,
  isProjectedColumn,
  isRefusedPath,
  mayPlanQueryAgainstDataset,
  organizationOnlyAssurance,
  CT_PRINCIPALS_DATASET_ID,
  CT_AGENTS_DATASET_ID,
} from "../server/b2b/registry-ct-dataset.ts";
import {
  CT_ORDER_BY_COLUMN,
  CT_PLAN_FAILURES,
  CT_QUERY_LIMITATIONS,
  CtPlanError,
  assertProjectedPlan,
  ctQueryPlanDigest,
  encodeCtDiscoveryQuery,
  planCtDiscoveryQuery,
} from "../server/b2b/registry-ct-query.ts";
import {
  CT_CAPABILITY_SCOPE,
  ctFieldsWithheldByProjectionPolicy,
  ctFixtureCapability,
} from "../server/b2b/registry-ct-fixture-capability.ts";
import { ctFixtureCriteria } from "./helpers/b2b-ct-fixtures.js";

const plan = (criteria = ctFixtureCriteria(), options = {}) =>
  planCtDiscoveryQuery(criteria, { vocabulary: CT_FIXTURE_VOCABULARY, ...options });

test("AI99 #3bA projection: a plan carries the exact approved allowlist", () => {
  const built = plan();
  assert.deepEqual(built.projection, CT_PROJECTED_COLUMNS);
  assert.equal(built.projection.length, 15);
  // Sorted and frozen, so two plans cannot differ in projection order.
  assert.deepEqual([...built.projection].sort(), [...built.projection]);
  assert.throws(() => built.projection.push("business_email_address"), TypeError);
  assert.equal(built.projectionPolicyVersion, CT_PROJECTION_POLICY_VERSION);
  assert.equal(built.projectionPolicyDigest, ctProjectionPolicyDigest());
  assert.equal(built.datasetId, CT_BUSINESS_MASTER_DATASET_ID);
});

test("AI99 #3bA projection: no excluded column can reach a query", () => {
  const encoded = encodeCtDiscoveryQuery(plan());
  const select = encoded.parameters.find(([name]) => name === "$select")?.[1] ?? "";
  for (const group of CT_EXCLUDED_COLUMN_GROUPS) {
    for (const column of group.columns) {
      assert.equal(isProjectedColumn(column), false, `${column} must not be projected`);
      assert.equal(select.includes(column), false, `${column} must not be selected`);
      assert.equal(
        encoded.requestLine.includes(column), false,
        `${column} must not appear anywhere in the request line`,
      );
      assert.equal(excludedColumnReasonCode(column), group.reasonCode);
    }
  }
  // The five protected-characteristic columns and the mailbox are the ones the
  // revision-2 correction turned on, so they are named explicitly here rather
  // than only covered by the loop above.
  for (const column of [
    "woman_owned_organization", "veteran_owned_organization",
    "minority_owned_organization", "organization_is_lgbtqi_owned",
    "org_owned_by_person_s_with", "citizenship", "business_email_address",
    "billingstreet", "records_address_street",
  ]) {
    assert.equal(isProjectedColumn(column), false);
    assert.notEqual(excludedColumnReasonCode(column), null);
  }
});

test("AI99 #3bA projection: no unrestricted record query is constructible", () => {
  const encoded = encodeCtDiscoveryQuery(plan());
  // No wildcard, in any form the dialect would accept.
  assert.equal(encoded.requestLine.includes("*"), false);
  // "$" percent-encodes to %24 in the emitted line.
  assert.match(encoded.requestLine, /%24select=/);
  assert.match(encoded.requestLine, /%24limit=50$/);
  // A clause may only name a column the projection returns: filtering on a
  // column we refused to retrieve would have the source read it to answer us.
  assert.ok(plan().where.every(entry => isProjectedColumn(entry.column)));
  // And the only dataset a plan can be built against is the Business Master.
  assert.equal(mayPlanQueryAgainstDataset(CT_BUSINESS_MASTER_DATASET_ID), true);
  assert.equal(mayPlanQueryAgainstDataset(CT_PRINCIPALS_DATASET_ID), false);
  assert.equal(mayPlanQueryAgainstDataset(CT_AGENTS_DATASET_ID), false);
  // Whole-dataset and disallowed portal paths are refused by shape.
  for (const path of [
    "/resource/n7gp-d28j.csv?$select=*", "/api/views/n7gp-d28j/rows.csv",
    "/resource/n7gp-d28j/export", "/api/odata/v4/n7gp-d28j", "/browse", "/catalog", null, 42,
  ]) {
    assert.equal(isRefusedPath(path), true, `${String(path)} must be refused`);
  }
  assert.equal(isRefusedPath(`/resource/${CT_BUSINESS_MASTER_DATASET_ID}.json`), false);
});

test("AI99 #3bA query: generation is deterministic", () => {
  const first = encodeCtDiscoveryQuery(plan());
  const second = encodeCtDiscoveryQuery(plan());
  assert.equal(first.requestLine, second.requestLine);
  assert.equal(first.planDigest, second.planDigest);
  // Parameter order is fixed rather than insertion-ordered, so two plans that
  // differ only in how their criteria were supplied encode identically.
  const reordered = encodeCtDiscoveryQuery(plan({
    geography: { locality: "Fixture City", region: "CT" },
    activityCodes: ["541511"],
    maxResults: 50,
  }));
  assert.equal(first.requestLine, reordered.requestLine);
  assert.deepEqual(first.parameters.map(([name]) => name), ["$select", "$where", "$order", "$limit"]);
  // Ordering is by the state-issued legal identifier, never by offset.
  assert.equal(CT_ORDER_BY_COLUMN, "accountnumber");
  assert.match(first.requestLine, /%24order=accountnumber%20ASC/);
  assert.equal(first.requestLine.includes("offset"), false);
});

test("AI99 #3bA query: parameter encoding is safe for any value", () => {
  const encoded = encodeCtDiscoveryQuery(plan({
    organizationName: "Mary's Diner LLC",
    maxResults: 5,
  }));
  const where = encoded.parameters.find(([name]) => name === "$where")?.[1] ?? "";
  // A SoQL text literal doubles its single quotes. The clause structure is
  // unchanged: one quoted literal, not two.
  assert.equal(where, "name = 'Mary''s Diner LLC'");
  // The doubled form is what reaches the emitted line. A single quote is legal
  // in a query string and needs no percent-encoding; doubling it is the
  // SoQL-level escape, and it is the one that matters, because it is what stops
  // the literal terminating early.
  assert.ok(encoded.requestLine.includes("'Mary''s%20Diner%20LLC'"));
  // An odd number of quotes would mean an unterminated literal somewhere.
  assert.equal(where.split("'").length % 2, 1);

  // Every operator form is built here, from structured terms only.
  const full = encodeCtDiscoveryQuery(plan({
    activityCodes: ["541511", "541512"],
    geography: { region: "CT", locality: "Fixture City", postalCode: "06100" },
    entityTypes: ["FIXTURE_LLC"],
    entityStatuses: ["FIXTURE_ACTIVE"],
    incorporatedBetween: { from: "2020-01-01", to: "2024-12-31" },
    maxResults: 10,
  }, { pageIndex: 1, afterIdentifier: "C1000003" }));
  const fullWhere = full.parameters.find(([name]) => name === "$where")?.[1] ?? "";
  assert.equal(
    fullWhere,
    "business_type in ('FIXTURE_LLC') AND status in ('FIXTURE_ACTIVE') AND " +
    "naics_code in ('541511', '541512') AND billingstate = 'CT' AND " +
    "billingcity = 'Fixture City' AND billingpostalcode = '06100' AND " +
    "date_registration between '2020-01-01' and '2024-12-31' AND " +
    "accountnumber > 'C1000003'",
  );
});

test("AI99 #3bA query: an unknown vocabulary cannot be filtered against", () => {
  // The directive requires that unknown Connecticut vocabularies stay unknown.
  // A plan needs a vocabulary, only a FIXTURE_ONLY one exists, and a vocabulary
  // that establishes nothing refuses the filters that depend on it.
  assert.equal(CT_FIXTURE_VOCABULARY.provenance, "FIXTURE_ONLY");
  assert.equal(CT_EMPTY_VOCABULARY.provenance, "FIXTURE_ONLY");
  assert.throws(
    () => planCtDiscoveryQuery(ctFixtureCriteria(), { vocabulary: undefined }),
    /only a FIXTURE_ONLY one exists/,
  );
  assert.throws(
    () => planCtDiscoveryQuery(ctFixtureCriteria(), {
      vocabulary: { ...CT_FIXTURE_VOCABULARY, provenance: "VERIFIED" },
    }),
    /only a FIXTURE_ONLY one exists/,
  );
  for (const [criteria, pattern] of [
    [{ entityTypes: ["LLC"] }, /entity type filter must name values/],
    [{ entityStatuses: ["ACTIVE"] }, /entity status filter must name values/],
  ]) {
    assert.throws(
      () => plan(ctFixtureCriteria(criteria)),
      pattern,
    );
    assert.throws(
      () => planCtDiscoveryQuery(ctFixtureCriteria(criteria), {
        vocabulary: CT_EMPTY_VOCABULARY,
      }),
      pattern,
    );
  }
  // A value the fixture vocabulary does establish is accepted, and is plainly
  // synthetic on sight.
  assert.ok(plan(ctFixtureCriteria({ entityTypes: ["FIXTURE_LLC"] })));
});

test("AI99 #3bA query: unsupported filter combinations are refused", () => {
  // A region other than Connecticut against the Connecticut register is a
  // contradiction, not an empty result.
  for (const region of ["NY", "MA", "CA"]) {
    assert.throws(
      () => plan(ctFixtureCriteria({ geography: { region, locality: "Fixture City" } })),
      /cannot be filtered to another region/,
    );
  }
  for (const pageIndex of [-1, 1.5, 1_001, "2", true]) {
    assert.throws(
      () => plan(ctFixtureCriteria(), { pageIndex }),
      /bounded non-negative integer/,
      `page index ${String(pageIndex)} must be refused`,
    );
  }
  // null and undefined both mean "not supplied", which is page zero.
  assert.equal(plan(ctFixtureCriteria(), { pageIndex: null }).pageIndex, 0);
  assert.equal(plan(ctFixtureCriteria(), { afterIdentifier: null }).afterIdentifier, null);
  for (const after of ["", "lower case", "bad*char", "a".repeat(80)]) {
    assert.throws(
      () => plan(ctFixtureCriteria(), { afterIdentifier: after }),
      /normalized register identifier/,
      `boundary ${JSON.stringify(after)} must be refused`,
    );
  }
});

test("AI99 #3bA query: a plan digest covers the plan", () => {
  const built = plan();
  assert.equal(ctQueryPlanDigest(built), built.planDigest);
  assert.doesNotThrow(() => assertProjectedPlan(built));

  // Every tamper a reviewer would worry about is caught, including swapping the
  // projection for a wider one. Each is asserted by REFUSAL CODE rather than by
  // message: revision 1 gives the boundary a bounded allowlisted failure
  // vocabulary, and the code is what a caller may count and log.
  for (const [tamper, code] of [
    [{ projection: [...CT_PROJECTED_COLUMNS, "business_email_address"] }, "PROJECTION_NOT_APPLIED"],
    [{ projection: CT_PROJECTED_COLUMNS.slice(0, 3) }, "PROJECTION_NOT_APPLIED"],
    [{ limit: 5000 }, "LIMIT_UNUSABLE"],
    [{ orderByColumn: "name" }, "ORDER_NOT_CANONICAL"],
    [{ afterIdentifier: "C9999999" }, "CONTINUATION_BINDING_INCONSISTENT"],
    [{ datasetId: CT_PRINCIPALS_DATASET_ID }, "DATASET_NOT_PERMITTED"],
    [{ projectionPolicyDigest: "0".repeat(64) }, "PROJECTION_NOT_APPLIED"],
    [{ planDigest: "0".repeat(64) }, "PLAN_DIGEST_MISMATCH"],
  ]) {
    assert.throws(
      () => assertProjectedPlan({ ...built, ...tamper }),
      error => error instanceof CtPlanError && error.code === code,
      `${JSON.stringify(Object.keys(tamper))} must be refused as ${code}`,
    );
  }
  assert.throws(() => assertProjectedPlan(null), /current Connecticut query plan/);
  assert.throws(() => assertProjectedPlan({ ...built, planVersion: "v2" }), /current Connecticut query plan/);
  // Every code this boundary can refuse with is in the allowlisted vocabulary.
  assert.ok(CT_PLAN_FAILURES.includes("PLAN_DIGEST_MISMATCH"));
  assert.equal(new Set(CT_PLAN_FAILURES).size, CT_PLAN_FAILURES.length);
});

test("AI99 #3bA projection: the policy records what it does not establish", () => {
  const assurance = organizationOnlyAssurance();
  // No code path may describe this slice's output as organization-only: R-1 and
  // R-2 are unsatisfiable, so the boundary is as narrow as it can be made
  // offline and its narrowness is unverified.
  assert.equal(assurance.verdict, "NOT_ESTABLISHED");
  assert.deepEqual(assurance.openGateCodes,
    ["PD_GATE_01", "PD_GATE_02", "PD_GATE_03", "PD_GATE_04"]);
  assert.match(assurance.reason, /PD_GATE_01/);
  assert.match(assurance.reason, /PD_GATE_02/);

  // The limitations ride along with every plan rather than living only in a
  // document, and the unverified dialect is one of them.
  assert.ok(CT_QUERY_LIMITATIONS.length >= 5);
  assert.ok(CT_QUERY_LIMITATIONS.some(note => note.includes("PD_GATE_02")));
  assert.ok(CT_QUERY_LIMITATIONS.some(note => note.includes("NOT_ESTABLISHED")));
  assert.equal(plan().queryDialect, "SODA_2_1_QUERY_STRING");

  // The §12.10.4 arithmetic, corrected: the table enumerates FIFTEEN columns
  // while its prose says thirteen, so 48 of the 63 documented columns are
  // excluded rather than 50. The remainder is the part of the schema the matrix
  // recorded by count without enumerating; the allowlist excludes it anyway.
  const coverage = ctProjectionCoverage();
  assert.equal(coverage.projected, 15);
  assert.equal(coverage.notProjected, CT_BUSINESS_MASTER_COLUMN_COUNT - 15);
  assert.equal(coverage.notProjected, coverage.namedExclusions + coverage.unnamedRemainder);
  assert.equal(coverage.documentedColumns, CT_BUSINESS_MASTER_COLUMN_COUNT);
  assert.equal(coverage.projected + coverage.namedExclusions + coverage.unnamedRemainder,
    CT_BUSINESS_MASTER_COLUMN_COUNT);
  assert.ok(coverage.namedExclusions >= 25);
  assert.ok(coverage.unnamedRemainder >= 0);
});

test("AI99 #3bA-r1 projection: the accepted projection is a documented canonical policy", () => {
  const statement = ctProjectionPolicyStatement();

  // THE exact accepted projection: fifteen columns, in canonical order, bound
  // to the policy version and digest a plan carries.
  assert.deepEqual(statement.projectedColumns, CT_PROJECTED_COLUMNS);
  assert.equal(statement.projectedColumns.length, 15);
  assert.equal(statement.policyVersion, CT_PROJECTION_POLICY_VERSION);
  assert.equal(statement.datasetId, CT_BUSINESS_MASTER_DATASET_ID);

  // The three categories the revision-1 directive requires be distinguished.
  assert.deepEqual([...CT_COLUMN_DISPOSITIONS], [
    "DOCUMENTED_AND_PROJECTED",
    "DOCUMENTED_AND_EXCLUDED_BY_POLICY",
    "NOT_ENUMERATED_AVAILABILITY_UNKNOWN",
  ]);
  for (const column of CT_PROJECTED_COLUMNS) {
    assert.equal(ctColumnDisposition(column), "DOCUMENTED_AND_PROJECTED");
  }
  for (const group of CT_EXCLUDED_COLUMN_GROUPS) {
    for (const column of group.columns) {
      // Deliberately excluded by OUR policy, with a reason — not absent, and
      // not unknown.
      assert.equal(ctColumnDisposition(column), "DOCUMENTED_AND_EXCLUDED_BY_POLICY");
      assert.equal(excludedColumnReasonCode(column), group.reasonCode);
      assert.equal(isProjectedColumn(column), false);
    }
  }
  // A column the matrix recorded only by count: availability UNKNOWN to us, and
  // excluded by the allowlist regardless. It carries no reason because we have
  // no fact about it to reason from.
  for (const column of ["some_unenumerated_column", "", null, 42]) {
    assert.equal(ctColumnDisposition(column), "NOT_ENUMERATED_AVAILABILITY_UNKNOWN");
    assert.equal(excludedColumnReasonCode(column), null);
    assert.equal(isProjectedColumn(column), false);
  }

  // The §12.10.4 arithmetic, reconciled and checkable rather than asserted.
  const coverage = ctProjectionCoverage();
  assert.equal(statement.documentedColumnCount, CT_BUSINESS_MASTER_COLUMN_COUNT);
  assert.equal(statement.notProjectedCount, CT_BUSINESS_MASTER_COLUMN_COUNT - 15);
  assert.equal(statement.namedExclusionCount, coverage.namedExclusions);
  assert.equal(statement.notEnumeratedCount, coverage.unnamedRemainder);
  assert.equal(
    statement.namedExclusionCount + statement.notEnumeratedCount, statement.notProjectedCount,
  );
  assert.match(statement.arithmetic, /the enumeration is the policy/);

  // And the statement says what it is NOT about: the projected view cannot be
  // read as a statement about the whole source's capabilities.
  assert.equal(statement.scope, "ONE_DATASET_PROJECTED_VIEW");
  assert.match(statement.notAStatementAbout, /not a field the source lacks/);
});

test("AI99 #3bA-r1 capability: a withheld field is distinguishable from an absent one", () => {
  const capability = ctFixtureCapability();
  assert.equal(CT_CAPABILITY_SCOPE, "ONE_DATASET_PROJECTED_VIEW");
  assert.match(capability.registerDisplayName, /projected view/);

  const withheld = ctFieldsWithheldByProjectionPolicy();
  assert.deepEqual(withheld.map(entry => entry.field),
    ["organizationEmail", "alternativeNames"]);
  for (const entry of withheld) {
    // The capability declares it NOT_SUPPORTED, and the reason is OUR policy:
    // the column exists, is documented, and is excluded with a named reason.
    assert.equal(capability.fields[entry.field], "NOT_SUPPORTED");
    assert.equal(ctColumnDisposition(entry.column), "DOCUMENTED_AND_EXCLUDED_BY_POLICY");
    assert.equal(entry.reasonCode, excludedColumnReasonCode(entry.column));
    assert.notEqual(entry.reasonCode, "UNKNOWN");
  }
  assert.deepEqual(withheld.map(entry => entry.reasonCode),
    ["MAILBOX", "NOT_NECESSARY_FOR_PURPOSE"]);

  // A NOT_SUPPORTED that is NOT ours: the United States has no VAT, so no
  // projection decision could have produced this one.
  assert.equal(capability.fields.vatIdentifier, "NOT_SUPPORTED");
  assert.equal(withheld.some(entry => entry.field === "vatIdentifier"), false);

  // The limitation that carries the same distinction to a reader of the
  // capability alone is still present and still names the projection policy.
  assert.ok(capability.coverageLimitations.some(note =>
    note.includes(CT_PROJECTION_POLICY_VERSION) && note.includes("not the raw dataset")));
});
