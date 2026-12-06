// AI99 Phase 3b-A — deterministic offline query construction for Connecticut.
//
// This module turns a normalized `RegistrySearchCriteria` into a frozen query
// PLAN, and a plan into a canonically encoded request line. It sends nothing:
// there is no client, no host lookup, no transport and no I/O here, and the
// encoded string is an artefact a test inspects, not a request anything issues.
//
// Three properties are the whole point of the module.
//
// 1. NO RAW CALLER SoQL. A caller supplies typed criteria. Every clause is
//    built here from a structured term list whose column names come from the
//    projection allowlist and whose values are escaped literals. There is no
//    parameter through which a caller can contribute query syntax, which is
//    why the filter-value hygiene in `registry-adapter.ts` is defence in depth
//    rather than the control.
//
// 2. SOURCE-SIDE PROJECTION, NEVER A FULL ROW. The plan always carries the
//    allowlist, and `assertProjectedPlan` refuses a plan that does not. There
//    is no code path that produces a wildcard or an unprojected query, so the
//    §12.10.2 distinction is structural: the excluded columns are not dropped
//    after arrival, they are never named.
//
// 2b. THE BOUNDARY DOES NOT TRUST A PLAN'S PROVENANCE. Revision 1 completes
//    `assertProjectedPlan` into the full canonical-plan validator: dataset,
//    path, dialect, projection and its policy, ordering, limit, page index,
//    keyset boundary, the whole clause vocabulary with per-origin column,
//    operator and value cardinality, filter-value safety through the accepted
//    criteria contract, the selective-criterion requirement, the criteria and
//    continuation bindings, the fixture-only vocabulary provenance, and the
//    plan digest LAST. The digest is an integrity check, never an
//    authenticator: a caller who hand-builds a malformed plan and recomputes
//    its unkeyed digest is refused on semantics, so submitting a plan straight
//    to `encodeCtDiscoveryQuery` is no weaker a path than the planner.
//
// 3. DETERMINISM. The same criteria produce a byte-identical encoding and the
//    same plan digest, so a cursor can bind to a plan and a reviewer can
//    diff two plans.
//
// What the module deliberately does NOT establish, and must not be read as:
//
//   - that the dialect it encodes is the one the source accepts. PD-GATE-02
//     records that `dev.socrata.com` now documents only SODA3 and that the
//     SODA 2.1 `$select` query-string form no longer appears on the pages
//     read. `queryDialect` names the assumption so it is falsifiable, and
//     `CT_QUERY_LIMITATIONS` carries it to every caller.
//   - that a formation-date filter is a formation-date filter. For a foreign
//     entity `date_registration` is the Connecticut registration date, not the
//     formation date, and the column that would distinguish them has an UNKNOWN
//     value domain. The filter is therefore recorded as having MIXED semantics
//     and the per-record resolution is left to the parser, which fails closed.
import { canonicalDigest, comparableText, isCanonicalDate } from "./registry-canonical.ts";
import {
  type RegistrySearchCriteria,
  MAX_ACTIVITY_CODE_FILTERS,
  MAX_ENTITY_STATUS_FILTERS,
  MAX_ENTITY_TYPE_FILTERS,
  MAX_SEARCH_RESULTS,
  SELECTIVE_CRITERION_NAMES,
  normalizeSearchCriteria,
  searchCriteriaDigest,
  selectiveCriteriaPresent,
} from "./registry-adapter.ts";
import {
  type CtValueVocabulary,
  type CtVocabularyProvenance,
  CT_BUSINESS_MASTER_DATASET_ID,
  CT_LEGAL_IDENTIFIER_COLUMN,
  CT_PROJECTED_COLUMNS,
  CT_PROJECTION_POLICY_VERSION,
  CT_VOCABULARY_PROVENANCES,
  ctProjectionPolicyDigest,
  findCtVocabulary,
  isFixtureVocabulary,
  isProjectedColumn,
  isRefusedPath,
  mayPlanQueryAgainstDataset,
} from "./registry-ct-dataset.ts";

export const CT_QUERY_PLAN_VERSION = "us-ct-query-plan-v1" as const;

/** The only dialect this slice encodes, named so the assumption is falsifiable. */
export const CT_QUERY_DIALECTS = Object.freeze(["SODA_2_1_QUERY_STRING"] as const);

export type CtQueryDialect = (typeof CT_QUERY_DIALECTS)[number];

export const CT_WHERE_OPERATORS = Object.freeze([
  "EQUALS", "IN", "BETWEEN", "GREATER_THAN",
] as const);

export type CtWhereOperator = (typeof CT_WHERE_OPERATORS)[number];

export interface CtWhereTerm {
  readonly column: string;
  readonly operator: CtWhereOperator;
  readonly values: readonly string[];
  /** Which criterion produced the term, or why the planner derived it. */
  readonly origin: string;
}

/**
 * One permitted clause shape.
 *
 * `selective` is READ from the accepted criteria contract rather than restated
 * here, so "which criteria can carry a search on their own" keeps exactly one
 * definition and an enumeration refusal at this boundary cannot drift away from
 * the refusal in `normalizeSearchCriteria`.
 */
export interface CtWhereTermSpec {
  /** The criterion name, or the planner's own reason for deriving the term. */
  readonly origin: string;
  readonly column: string;
  readonly operator: CtWhereOperator;
  readonly minValues: number;
  readonly maxValues: number;
  /** Whether the term reconstructs a criterion, as opposed to paging state. */
  readonly criterion: boolean;
  readonly selective: boolean;
}

const whereSpec = (
  origin: string,
  column: string,
  operator: CtWhereOperator,
  minValues: number,
  maxValues: number,
  criterion: boolean,
): CtWhereTermSpec => Object.freeze({
  origin,
  column,
  operator,
  minValues,
  maxValues,
  criterion,
  selective: (SELECTIVE_CRITERION_NAMES as readonly string[]).includes(origin),
});

/**
 * THE permitted clause vocabulary of a Connecticut plan, in the order the
 * planner emits it.
 *
 * One table, two readers: `term()` builds every clause from it and
 * `assertProjectedPlan` validates every clause against it. A clause shape the
 * planner cannot emit is therefore one the consuming boundary refuses, which is
 * what makes the boundary complete rather than merely digest-checked — a caller
 * who hand-builds a plan and recomputes its unkeyed digest still has to produce
 * a plan this table permits.
 *
 * The column/operator pairing is part of the shape: `status in (...)` is
 * permitted and `name in (...)` is not, because the latter is not a clause any
 * criterion can produce.
 */
export const CT_WHERE_TERM_SPECS: readonly CtWhereTermSpec[] = Object.freeze([
  whereSpec("registryIdentifier", CT_LEGAL_IDENTIFIER_COLUMN, "EQUALS", 1, 1, true),
  whereSpec("organizationName", "name", "EQUALS", 1, 1, true),
  whereSpec("entityTypes", "business_type", "IN", 1, MAX_ENTITY_TYPE_FILTERS, true),
  whereSpec("entityStatuses", "status", "IN", 1, MAX_ENTITY_STATUS_FILTERS, true),
  whereSpec("activityCodes", "naics_code", "IN", 1, MAX_ACTIVITY_CODE_FILTERS, true),
  whereSpec("geography.region", "billingstate", "EQUALS", 1, 1, true),
  whereSpec("geography.locality", "billingcity", "EQUALS", 1, 1, true),
  whereSpec("geography.postalCode", "billingpostalcode", "EQUALS", 1, 1, true),
  whereSpec("incorporatedBetween", "date_registration", "BETWEEN", 2, 2, true),
  whereSpec("keysetBoundary", CT_LEGAL_IDENTIFIER_COLUMN, "GREATER_THAN", 1, 1, false),
]);

interface CtWhereTermLookup {
  readonly spec: CtWhereTermSpec;
  /** Position in the canonical order, which is also the clause emission order. */
  readonly position: number;
}

const SPEC_BY_ORIGIN: ReadonlyMap<string, CtWhereTermLookup> = new Map(
  CT_WHERE_TERM_SPECS.map((spec, position) => [spec.origin, Object.freeze({ spec, position })]),
);

/**
 * How a plan's `date_registration` range should be read.
 *
 * MIXED is the only value a Connecticut plan can carry today, and it is a
 * statement about the SOURCE, not about our implementation: the column means
 * formation date for a domestic entity and Connecticut registration date for a
 * foreign one, and the plan cannot separate them.
 */
export const CT_DATE_SEMANTICS = Object.freeze([
  "NOT_FILTERED",
  "MIXED_DOMESTIC_FORMATION_AND_FOREIGN_REGISTRATION",
] as const);

export type CtDateSemantics = (typeof CT_DATE_SEMANTICS)[number];

export interface CtQueryPlan {
  readonly planVersion: typeof CT_QUERY_PLAN_VERSION;
  readonly datasetId: string;
  readonly datasetPath: string;
  readonly queryDialect: CtQueryDialect;
  /** The projection allowlist, always, in its frozen order. */
  readonly projection: readonly string[];
  readonly where: readonly CtWhereTerm[];
  readonly orderByColumn: string;
  readonly orderDirection: "ASC";
  readonly limit: number;
  readonly pageIndex: number;
  /** Keyset boundary: the last identifier the previous page returned. */
  readonly afterIdentifier: string | null;
  readonly dateSemantics: CtDateSemantics;
  readonly projectionPolicyVersion: string;
  readonly projectionPolicyDigest: string;
  readonly vocabularyProvenance: CtVocabularyProvenance;
  readonly vocabularyVersion: string;
  readonly criteriaDigest: string;
  readonly planDigest: string;
}

/**
 * Limitations every caller inherits from a plan. Stated as data rather than
 * prose so a test can assert they are still being carried.
 */
export const CT_QUERY_LIMITATIONS: readonly string[] = Object.freeze([
  "The encoded dialect is unverified against the source: PD_GATE_02 records that only " +
    "SODA3 is currently documented and that the query-string projection form is not.",
  "Source-side projection may require a credential this project is not authorized to create.",
  "A date_registration range mixes domestic formation dates with foreign Connecticut " +
    "registration dates; the column that would separate them has an UNKNOWN value domain.",
  "Snapshot consistency across pages is NOT_ESTABLISHED: the dataset is documented as " +
    "refreshed daily and carries no per-record change timestamp, so keyset paging bounds " +
    "skew without eliminating it.",
  "naics_sub_code is projected but not filtered in this slice; an activity filter " +
    "constrains naics_code only.",
]);

/** Ordering is by the state-issued legal identifier, never by offset. */
export const CT_ORDER_BY_COLUMN = CT_LEGAL_IDENTIFIER_COLUMN;

/** The only order direction a plan may carry: keyset paging ascends. */
export const CT_ORDER_DIRECTIONS = Object.freeze(["ASC"] as const);

export type CtOrderDirection = (typeof CT_ORDER_DIRECTIONS)[number];

/** Hard bound on a page index, so a plan cannot claim an unbounded position. */
export const CT_MAX_PAGE_INDEX = 1_000;

/**
 * The one dataset path a plan may name.
 *
 * A constant rather than a string built twice: the planner names it and
 * `assertProjectedPlan` requires it, so a plan carrying any other path — a
 * sibling dataset, a bulk export, a different response format — is refused at
 * the consuming boundary even when every other field is canonical.
 */
export const CT_BUSINESS_MASTER_PATH =
  `/resource/${CT_BUSINESS_MASTER_DATASET_ID}.json` as const;

/** The canonical shape of a keyset boundary: a normalized register identifier. */
const KEYSET_BOUNDARY_SHAPE = /^[A-Z0-9][A-Z0-9 .\-/]{0,47}$/;

/**
 * Whether a value is ALREADY a canonical keyset boundary.
 *
 * The planner normalizes a caller's boundary and then checks this shape; the
 * validator requires the stored value to be normalized already, so a plan
 * cannot carry a boundary that would normalize to something else than the
 * clause it was encoded into.
 */
export function isCanonicalKeysetBoundary(value: unknown): boolean {
  const text = comparableText(value, 64);
  return text !== null && text === value && KEYSET_BOUNDARY_SHAPE.test(text);
}

/**
 * The bounded, allowlisted refusal vocabulary of this boundary.
 *
 * A frozen list rather than a bare union so that a caller can count refusals by
 * code without putting a filter value or a plan fragment into a log
 * (AGENTS.md §4.6). Every message in this module is a constant for the same
 * reason: no caller-supplied text is interpolated into a refusal.
 */
export const CT_PLAN_FAILURES = Object.freeze([
  "PLAN_VERSION_UNKNOWN",
  "DATASET_NOT_PERMITTED",
  "PATH_REFUSED",
  "QUERY_DIALECT_NOT_SUPPORTED",
  "PROJECTION_NOT_APPLIED",
  "ORDER_NOT_CANONICAL",
  "LIMIT_UNUSABLE",
  "PAGE_INDEX_UNUSABLE",
  "CURSOR_BOUNDARY_UNUSABLE",
  "CONTINUATION_BINDING_INCONSISTENT",
  "WHERE_TERM_NOT_PERMITTED",
  "WHERE_VALUE_CARDINALITY",
  "FILTER_VALUE_NOT_SAFE",
  "FILTER_VALUE_NOT_CANONICAL",
  "ENUMERATION_REFUSED",
  "DATE_SEMANTICS_INCONSISTENT",
  "CRITERIA_BINDING_MISMATCH",
  "PLAN_DIGEST_MISMATCH",
  "VOCABULARY_NOT_USABLE",
  "ENTITY_TYPE_NOT_IN_VOCABULARY",
  "ENTITY_STATUS_NOT_IN_VOCABULARY",
  "REGION_NOT_THIS_REGISTER",
  "REGION_NOT_CANONICAL",
] as const);

export type CtPlanFailure = (typeof CT_PLAN_FAILURES)[number];

export class CtPlanError extends Error {
  readonly code: CtPlanFailure;
  constructor(code: CtPlanFailure, message: string) {
    super(message);
    this.name = "CtPlanError";
    this.code = code;
  }
}

/** Connecticut's own region token in the register's billing columns. */
export const CT_REGION_CODE = "CT";

export interface CtPlanOptions {
  /**
   * Required. Only a vocabulary that declares itself FIXTURE_ONLY exists, so
   * requiring one here is what prevents a plan being built as though a
   * Connecticut vocabulary had been established.
   */
  readonly vocabulary: CtValueVocabulary;
  readonly pageIndex?: number;
  readonly afterIdentifier?: string | null;
}

function literal(value: string): string {
  // SoQL text literal: single quotes are doubled. Nothing else is rewritten,
  // because nothing else changes how the literal terminates.
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Build one clause from the canonical table.
 *
 * A caller of the planner names an ORIGIN, never a column, an operator or a
 * fragment: the column/operator pairing and the value cardinality come from
 * `CT_WHERE_TERM_SPECS`, which is the same table the consuming boundary
 * validates against.
 */
function term(origin: string, values: readonly string[]): CtWhereTerm {
  const found = SPEC_BY_ORIGIN.get(origin);
  if (!found) {
    throw new CtPlanError(
      "WHERE_TERM_NOT_PERMITTED",
      "A where term must name a clause the canonical table defines",
    );
  }
  const { spec } = found;
  if (!isProjectedColumn(spec.column)) {
    // A clause on a column we do not project would be a filter on data we
    // refused to retrieve: the source would read it to answer us even though
    // it never sends it. That is outside the stated boundary, so it cannot be
    // built at all.
    throw new CtPlanError(
      "PROJECTION_NOT_APPLIED",
      "A where term may only name a projected column",
    );
  }
  if (values.length < spec.minValues || values.length > spec.maxValues) {
    throw new CtPlanError(
      "WHERE_VALUE_CARDINALITY",
      "A where term must carry the value count its operator takes",
    );
  }
  return Object.freeze({
    column: spec.column,
    operator: spec.operator,
    values: Object.freeze([...values]),
    origin,
  });
}

/**
 * Build the frozen query plan for one page of a Connecticut discovery search.
 *
 * Criteria are normalized through the shared contract first, so every bound,
 * every selectivity rule and every refusal in `normalizeSearchCriteria`
 * applies before anything Connecticut-specific happens.
 */
export function planCtDiscoveryQuery(
  criteria: RegistrySearchCriteria,
  options: CtPlanOptions,
): CtQueryPlan {
  const normalized = normalizeSearchCriteria(criteria);
  const vocabulary = options?.vocabulary;
  if (!isFixtureVocabulary(vocabulary)) {
    throw new CtPlanError(
      "VOCABULARY_NOT_USABLE",
      "A Connecticut plan requires a value vocabulary, and only a FIXTURE_ONLY one exists",
    );
  }
  if (!mayPlanQueryAgainstDataset(CT_BUSINESS_MASTER_DATASET_ID)) {
    throw new CtPlanError("DATASET_NOT_PERMITTED", "Only the Business Master may be planned");
  }

  const pageIndex = options.pageIndex ?? 0;
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex > CT_MAX_PAGE_INDEX) {
    throw new CtPlanError("PAGE_INDEX_UNUSABLE", "A page index must be a bounded non-negative integer");
  }
  const afterRaw = options.afterIdentifier ?? null;
  let afterIdentifier: string | null = null;
  if (afterRaw !== null) {
    const text = comparableText(afterRaw, 64);
    if (text === null || !KEYSET_BOUNDARY_SHAPE.test(text)) {
      throw new CtPlanError(
        "CURSOR_BOUNDARY_UNUSABLE",
        "A keyset boundary must be a normalized register identifier",
      );
    }
    afterIdentifier = text;
  }
  // Page index and keyset boundary are one fact, not two. A first page has no
  // predecessor to resume after, and a continued page without a boundary would
  // re-request the rows it already has while claiming to have moved on — so
  // neither half can be supplied without the other.
  if ((pageIndex === 0) !== (afterIdentifier === null)) {
    throw new CtPlanError(
      "CONTINUATION_BINDING_INCONSISTENT",
      "A page index and a keyset boundary must be supplied together or not at all",
    );
  }

  const where: CtWhereTerm[] = [];

  if (normalized.registryIdentifier !== undefined) {
    where.push(term("registryIdentifier", [normalized.registryIdentifier]));
  }
  if (normalized.organizationName !== undefined) {
    where.push(term("organizationName", [normalized.organizationName]));
  }
  if (normalized.entityTypes !== undefined) {
    for (const type of normalized.entityTypes) {
      if (!vocabulary.businessTypes.includes(type)) {
        // The vocabulary is UNKNOWN for the real register, so this refusal is
        // what the directive's "unknown vocabularies must remain unknown"
        // looks like in code: a filter cannot be written against values
        // nobody established.
        throw new CtPlanError(
          "ENTITY_TYPE_NOT_IN_VOCABULARY",
          "An entity type filter must name values the supplied vocabulary establishes",
        );
      }
    }
    where.push(term("entityTypes", normalized.entityTypes));
  }
  if (normalized.entityStatuses !== undefined) {
    for (const status of normalized.entityStatuses) {
      if (!vocabulary.statuses.includes(status)) {
        throw new CtPlanError(
          "ENTITY_STATUS_NOT_IN_VOCABULARY",
          "An entity status filter must name values the supplied vocabulary establishes",
        );
      }
    }
    where.push(term("entityStatuses", normalized.entityStatuses));
  }
  if (normalized.activityCodes !== undefined) {
    where.push(term("activityCodes", normalized.activityCodes));
  }
  if (normalized.geography !== undefined) {
    const { region, locality, postalCode } = normalized.geography;
    if (region !== undefined && region.toLocaleUpperCase("en-US") !== CT_REGION_CODE) {
      // A region other than Connecticut against the Connecticut register is a
      // contradiction, not an empty result: answering it with zero rows would
      // report "no such organizations" for a question this register cannot be
      // asked.
      throw new CtPlanError(
        "REGION_NOT_THIS_REGISTER",
        "The Connecticut register cannot be filtered to another region",
      );
    }
    if (region !== undefined && region !== CT_REGION_CODE) {
      // Uppercases to CT but is not the canonical token. Previously this was
      // silently rewritten to "CT", which left the plan's clause saying
      // something its criteria digest did not: the digest is taken over the
      // criteria AS NORMALIZED, so a rewritten clause could not be reconciled
      // with it at the consuming boundary. Refusing is the honest form, and it
      // tells the caller the token to send.
      throw new CtPlanError(
        "REGION_NOT_CANONICAL",
        "A Connecticut region filter must be the canonical token CT",
      );
    }
    if (region !== undefined) {
      where.push(term("geography.region", [region]));
    }
    if (locality !== undefined) {
      where.push(term("geography.locality", [locality]));
    }
    if (postalCode !== undefined) {
      where.push(term("geography.postalCode", [postalCode]));
    }
  }
  let dateSemantics: CtDateSemantics = "NOT_FILTERED";
  if (normalized.incorporatedBetween !== undefined) {
    const { from, to } = normalized.incorporatedBetween;
    if (!isCanonicalDate(from) || !isCanonicalDate(to)) {
      throw new CtPlanError("CURSOR_BOUNDARY_UNUSABLE", "A formation range must carry canonical dates");
    }
    where.push(term("incorporatedBetween", [from, to]));
    dateSemantics = "MIXED_DOMESTIC_FORMATION_AND_FOREIGN_REGISTRATION";
  }
  if (afterIdentifier !== null) {
    where.push(term("keysetBoundary", [afterIdentifier]));
  }

  const datasetPath = CT_BUSINESS_MASTER_PATH;
  if (isRefusedPath(datasetPath)) {
    throw new CtPlanError("PATH_REFUSED", "The planned dataset path is a refused path");
  }

  const draft = {
    planVersion: CT_QUERY_PLAN_VERSION,
    datasetId: CT_BUSINESS_MASTER_DATASET_ID,
    datasetPath,
    queryDialect: "SODA_2_1_QUERY_STRING" as const,
    projection: CT_PROJECTED_COLUMNS,
    where: Object.freeze([...where]),
    orderByColumn: CT_ORDER_BY_COLUMN,
    orderDirection: "ASC" as const,
    limit: Math.min(normalized.maxResults, MAX_SEARCH_RESULTS),
    pageIndex,
    afterIdentifier,
    dateSemantics,
    projectionPolicyVersion: CT_PROJECTION_POLICY_VERSION,
    projectionPolicyDigest: ctProjectionPolicyDigest(),
    vocabularyProvenance: vocabulary.provenance,
    vocabularyVersion: vocabulary.vocabularyVersion,
    criteriaDigest: searchCriteriaDigest(normalized),
  };
  const plan: CtQueryPlan = Object.freeze({ ...draft, planDigest: ctQueryPlanDigest(draft) });
  // The planner's own output goes through the consuming boundary before it is
  // handed back. Not belt-and-braces: it is what keeps the two halves of the
  // table honest, so a planner change that the validator would refuse fails
  // here rather than one layer later, at a page parse or an encode.
  assertProjectedPlan(plan);
  return plan;
}

export const CT_QUERY_PLAN_DIGEST_DOMAIN = "b2b.registry.ct-query-plan";

export function ctQueryPlanDigest(plan: Omit<CtQueryPlan, "planDigest">): string {
  return canonicalDigest(CT_QUERY_PLAN_DIGEST_DOMAIN, [
    plan.planVersion,
    plan.datasetId,
    plan.datasetPath,
    plan.queryDialect,
    plan.projection.join("\u0000"),
    ...plan.where.map(entry =>
      `${entry.column}\u0000${entry.operator}\u0000${entry.origin}\u0000${entry.values.join("\u0001")}`),
    plan.orderByColumn,
    plan.orderDirection,
    String(plan.limit),
    String(plan.pageIndex),
    plan.afterIdentifier,
    plan.dateSemantics,
    plan.projectionPolicyVersion,
    plan.projectionPolicyDigest,
    plan.vocabularyProvenance,
    plan.vocabularyVersion,
    plan.criteriaDigest,
  ]);
}

function fail(code: CtPlanFailure, message: string): never {
  throw new CtPlanError(code, message);
}

/**
 * The projection allowlist, exactly: same length, same members, same order.
 *
 * Index-wise equality against a frozen de-duplicated list establishes order AND
 * uniqueness in one pass, so a reordered projection, a projection with a
 * duplicated allowed column and a projection missing a required column are all
 * refused here without a separate check for each.
 */
function assertCanonicalProjection(plan: CtQueryPlan): void {
  const projection = plan.projection;
  if (!Array.isArray(projection) || projection.length !== CT_PROJECTED_COLUMNS.length) {
    fail("PROJECTION_NOT_APPLIED", "A Connecticut plan must carry the exact projection allowlist");
  }
  for (let index = 0; index < CT_PROJECTED_COLUMNS.length; index += 1) {
    const column = projection[index];
    if (typeof column !== "string" || column !== CT_PROJECTED_COLUMNS[index] ||
        !isProjectedColumn(column)) {
      fail(
        "PROJECTION_NOT_APPLIED",
        "A Connecticut plan must carry the exact projection allowlist, in its canonical order",
      );
    }
  }
  if (plan.projectionPolicyVersion !== CT_PROJECTION_POLICY_VERSION ||
      plan.projectionPolicyDigest !== ctProjectionPolicyDigest()) {
    fail(
      "PROJECTION_NOT_APPLIED",
      "A Connecticut plan was built under a different projection policy",
    );
  }
}

/**
 * Every clause against the canonical table: known origin, once each, in
 * canonical order, with its own column, its own operator, its operator's value
 * count and plain string values.
 *
 * Canonical ORDER is validated and not merely tolerated because the encoding is
 * order-sensitive: `AND` commutes semantically, but two orderings produce two
 * request lines and two plan digests, and determinism is the property a cursor
 * and a page digest are bound to.
 *
 * What this function deliberately does NOT decide is whether a value is the
 * CANONICAL form of itself. That is `assertCanonicalClauseValues`, and it has
 * to run later: the only non-restating way to know a value's canonical form is
 * to put the clauses back through the accepted `normalizeSearchCriteria`, and
 * that cannot be done until the clause STRUCTURE is known to be sound. So the
 * two halves are ordered structure-then-value, and both run before the digest.
 */
function assertCanonicalWhere(plan: CtQueryPlan, vocabulary: CtValueVocabulary): void {
  if (!Array.isArray(plan.where)) {
    fail("WHERE_TERM_NOT_PERMITTED", "A Connecticut plan must carry a clause list");
  }
  let previousPosition = -1;
  for (const entry of plan.where) {
    if (!entry || typeof entry !== "object" || typeof entry.origin !== "string") {
      fail("WHERE_TERM_NOT_PERMITTED", "A clause must be a structured where term");
    }
    const found = SPEC_BY_ORIGIN.get(entry.origin);
    if (!found) {
      fail("WHERE_TERM_NOT_PERMITTED", "A clause must name an origin the canonical table defines");
    }
    const { spec, position } = found;
    if (position <= previousPosition) {
      fail(
        "WHERE_TERM_NOT_PERMITTED",
        "Clauses must appear at most once each, in canonical order",
      );
    }
    previousPosition = position;
    if (!isProjectedColumn(entry.column)) {
      fail("PROJECTION_NOT_APPLIED", "A Connecticut plan must only filter projected columns");
    }
    if (entry.column !== spec.column) {
      fail("WHERE_TERM_NOT_PERMITTED", "A clause must name the column its origin filters");
    }
    if (!(CT_WHERE_OPERATORS as readonly string[]).includes(entry.operator)) {
      fail("WHERE_TERM_NOT_PERMITTED", "A clause must use a supported operator");
    }
    if (entry.operator !== spec.operator) {
      fail("WHERE_TERM_NOT_PERMITTED", "A clause must use the operator its origin filters with");
    }
    if (!Array.isArray(entry.values) ||
        entry.values.length < spec.minValues || entry.values.length > spec.maxValues) {
      fail("WHERE_VALUE_CARDINALITY", "A clause must carry the value count its operator takes");
    }
    for (const value of entry.values) {
      if (typeof value !== "string" || value.length === 0) {
        fail("FILTER_VALUE_NOT_SAFE", "A clause value must be usable text");
      }
    }
    if (entry.origin === "entityTypes" &&
        entry.values.some((value: string) => !vocabulary.businessTypes.includes(value))) {
      // The register's own `business_type` domain is UNKNOWN, so this is the
      // consuming-boundary half of the planner's refusal: a clause may only
      // name values the vocabulary the plan itself names establishes.
      fail(
        "ENTITY_TYPE_NOT_IN_VOCABULARY",
        "An entity type filter must name values the plan's vocabulary establishes",
      );
    }
    if (entry.origin === "entityStatuses" &&
        entry.values.some((value: string) => !vocabulary.statuses.includes(value))) {
      fail(
        "ENTITY_STATUS_NOT_IN_VOCABULARY",
        "An entity status filter must name values the plan's vocabulary establishes",
      );
    }
    if (entry.origin === "geography.region") {
      const region = entry.values[0];
      if (region.toLocaleUpperCase("en-US") !== CT_REGION_CODE) {
        fail(
          "REGION_NOT_THIS_REGISTER",
          "The Connecticut register cannot be filtered to another region",
        );
      }
      if (region !== CT_REGION_CODE) {
        fail("REGION_NOT_CANONICAL", "A Connecticut region filter must be the canonical token CT");
      }
    }
  }
}

/**
 * Rebuild the criteria set a plan's clauses describe.
 *
 * The clause list is the only place a plan records WHAT it asks for, so this is
 * what makes `criteriaDigest` a check rather than a decoration: the digest is
 * recomputed from the clauses the plan actually carries and compared with the
 * one it claims. A plan whose clauses were edited to filter one market while
 * its digest still binds another would otherwise page under a criteria identity
 * that is not its own — accepting, into a run opened for A, organizations only
 * B ever selected.
 */
interface CtCriteriaDraft {
  registryIdentifier?: string;
  organizationName?: string;
  entityTypes?: string[];
  entityStatuses?: string[];
  activityCodes?: string[];
  geography?: { region?: string; locality?: string; postalCode?: string };
  incorporatedBetween?: { from: string; to: string };
  // The plan's own bounded limit. It is deliberately outside the criteria
  // digest — a cursor stays valid across the pages of one search — so it
  // affects nothing here beyond satisfying the contract's own bound.
  maxResults: number;
}

/**
 * The canonical values a normalized criteria set holds for one clause origin.
 *
 * `null` means "this origin carries no criterion": the keyset boundary is
 * adapter-issued paging state, deliberately outside the criteria digest, and it
 * is checked instead against `afterIdentifier` and `isCanonicalKeysetBoundary`.
 */
function canonicalCriterionValues(
  origin: string,
  criteria: RegistrySearchCriteria,
): readonly string[] | null {
  switch (origin) {
    case "registryIdentifier":
      return criteria.registryIdentifier === undefined ? [] : [criteria.registryIdentifier];
    case "organizationName":
      return criteria.organizationName === undefined ? [] : [criteria.organizationName];
    case "entityTypes": return criteria.entityTypes ?? [];
    case "entityStatuses": return criteria.entityStatuses ?? [];
    case "activityCodes": return criteria.activityCodes ?? [];
    case "geography.region":
      return criteria.geography?.region === undefined ? [] : [criteria.geography.region];
    case "geography.locality":
      return criteria.geography?.locality === undefined ? [] : [criteria.geography.locality];
    case "geography.postalCode":
      return criteria.geography?.postalCode === undefined ? [] : [criteria.geography.postalCode];
    case "incorporatedBetween":
      return criteria.incorporatedBetween === undefined
        ? []
        : [criteria.incorporatedBetween.from, criteria.incorporatedBetween.to];
    default: return null;
  }
}

/**
 * Every clause value, against the exact value the accepted criteria contract
 * emits for it.
 *
 * Why the criteria digest alone was not enough. `searchCriteriaDigest`
 * normalizes before it hashes, so it is taken over the values a criteria set
 * MEANS, not over the bytes a plan carries: `comparableText` applies NFKC,
 * collapses runs of whitespace and trims, and `boundedFilterList` sorts. A
 * clause reading `'Fixture  City'`, `'  Fixture City  '` or a fullwidth variant
 * therefore reconstructed to `'Fixture City'` and matched the untouched digest,
 * and an IN list in a different order matched the digest of the sorted one —
 * while `encodeCtDiscoveryQuery` emitted the clause's own raw bytes. The digest
 * described one query and the request line asked another.
 *
 * That matters beyond tidiness: the criteria digest is the identity a
 * pagination cursor is bound to, so two materially different request lines
 * could page as though they were one search, and the plan's own record of what
 * it asked would not be a record of what it sent.
 *
 * FAIL-CLOSED, not canonicalizing: the encoder's contract is that it receives
 * a plan that is already canonical. Rewriting a value here would make the
 * boundary a second normalizer — a place where a plan's meaning can change
 * after its digest was taken — which is the shape of the bug, not its fix.
 */
function assertCanonicalClauseValues(
  plan: CtQueryPlan,
  normalized: RegistrySearchCriteria,
): void {
  for (const entry of plan.where) {
    const expected = canonicalCriterionValues(entry.origin, normalized);
    if (expected === null) continue;
    if (expected.length !== entry.values.length ||
        expected.some((value, index) => value !== entry.values[index])) {
      fail(
        "FILTER_VALUE_NOT_CANONICAL",
        "A clause must carry the exact canonical values its criterion normalizes to",
      );
    }
  }
}

function reconstructCriteria(plan: CtQueryPlan): RegistrySearchCriteria {
  const draft: CtCriteriaDraft = { maxResults: plan.limit };
  const geography: { region?: string; locality?: string; postalCode?: string } = {};
  for (const entry of plan.where) {
    const spec = SPEC_BY_ORIGIN.get(entry.origin)?.spec;
    if (!spec?.criterion) continue;
    switch (entry.origin) {
      case "registryIdentifier": draft.registryIdentifier = entry.values[0]; break;
      case "organizationName": draft.organizationName = entry.values[0]; break;
      case "entityTypes": draft.entityTypes = [...entry.values]; break;
      case "entityStatuses": draft.entityStatuses = [...entry.values]; break;
      case "activityCodes": draft.activityCodes = [...entry.values]; break;
      case "geography.region": geography.region = entry.values[0]; break;
      case "geography.locality": geography.locality = entry.values[0]; break;
      case "geography.postalCode": geography.postalCode = entry.values[0]; break;
      case "incorporatedBetween": {
        const [from, to] = entry.values;
        // Both bounds are guaranteed present by the cardinality rule above;
        // leaving the criterion off rather than inventing a bound means a plan
        // that somehow lost one fails the digest comparison instead of being
        // reconstructed into a different search.
        if (from !== undefined && to !== undefined) draft.incorporatedBetween = { from, to };
        break;
      }
      default: break;
    }
  }
  if (Object.keys(geography).length > 0) draft.geography = geography;
  return draft;
}

/**
 * THE Connecticut query-plan trust boundary.
 *
 * Called before a plan is encoded (`encodeCtDiscoveryQuery`), before a page is
 * interpreted against it (`parseCtDiscoveryPage`) and by the planner on its own
 * output. Its job is to make a plan's PROVENANCE irrelevant: a plan built by
 * `planCtDiscoveryQuery` and a plan a caller hand-built and submitted directly
 * must satisfy exactly the same semantic rules, because only the second kind is
 * a trust problem and the digest cannot tell them apart.
 *
 * So the digest is checked LAST, and on purpose. The unkeyed plan digest is an
 * integrity check against accidental mutation, not an authenticator: anyone who
 * can build a plan can recompute it. Every semantic rule below therefore holds
 * independently of it, and a plan with a perfectly recomputed digest is refused
 * for the same reasons as one with no digest at all.
 */
export function assertProjectedPlan(plan: CtQueryPlan): void {
  if (!plan || typeof plan !== "object" || plan.planVersion !== CT_QUERY_PLAN_VERSION) {
    fail("PLAN_VERSION_UNKNOWN", "A current Connecticut query plan is required");
  }

  // --- the dataset, the path and the dialect --------------------------------
  if (!mayPlanQueryAgainstDataset(plan.datasetId)) {
    fail("DATASET_NOT_PERMITTED", "Only the Business Master dataset may be planned");
  }
  if (plan.datasetPath !== CT_BUSINESS_MASTER_PATH || isRefusedPath(plan.datasetPath)) {
    fail("PATH_REFUSED", "A Connecticut plan must name the permitted Business Master path");
  }
  if (!(CT_QUERY_DIALECTS as readonly string[]).includes(plan.queryDialect)) {
    fail("QUERY_DIALECT_NOT_SUPPORTED", "A Connecticut plan must name a supported query dialect");
  }

  // --- the projection and the policy it was built under ---------------------
  assertCanonicalProjection(plan);

  // --- ordering and bounds -------------------------------------------------
  if (plan.orderByColumn !== CT_ORDER_BY_COLUMN) {
    fail("ORDER_NOT_CANONICAL", "A Connecticut plan must order by the legal identifier");
  }
  if (!(CT_ORDER_DIRECTIONS as readonly string[]).includes(plan.orderDirection)) {
    fail("ORDER_NOT_CANONICAL", "A Connecticut plan must order in a permitted direction");
  }
  if (!Number.isInteger(plan.limit) || plan.limit < 1 || plan.limit > MAX_SEARCH_RESULTS) {
    fail("LIMIT_UNUSABLE", "A Connecticut plan must carry a positive bounded result limit");
  }
  if (!Number.isInteger(plan.pageIndex) || plan.pageIndex < 0 ||
      plan.pageIndex > CT_MAX_PAGE_INDEX) {
    fail("PAGE_INDEX_UNUSABLE", "A page index must be a bounded non-negative integer");
  }
  if (plan.afterIdentifier !== null && !isCanonicalKeysetBoundary(plan.afterIdentifier)) {
    fail("CURSOR_BOUNDARY_UNUSABLE", "A keyset boundary must be a normalized register identifier");
  }

  // --- the vocabulary a filterable value domain could only come from -------
  if (!(CT_VOCABULARY_PROVENANCES as readonly string[]).includes(plan.vocabularyProvenance)) {
    fail("VOCABULARY_NOT_USABLE", "A Connecticut plan must record a fixture-only vocabulary");
  }
  const vocabulary = findCtVocabulary(plan.vocabularyVersion);
  if (!vocabulary || vocabulary.provenance !== plan.vocabularyProvenance) {
    // Only synthetic vocabularies exist to name, so an unrecognized version is
    // a claim about a value domain nobody established.
    fail("VOCABULARY_NOT_USABLE", "A Connecticut plan must name a known fixture-only vocabulary");
  }

  // --- the clauses ---------------------------------------------------------
  assertCanonicalWhere(plan, vocabulary);

  // --- paging state and the clause that implements it ----------------------
  const keysetTerms = plan.where.filter(entry => entry.origin === "keysetBoundary");
  if (plan.pageIndex === 0) {
    if (plan.afterIdentifier !== null || keysetTerms.length !== 0) {
      fail(
        "CONTINUATION_BINDING_INCONSISTENT",
        "A first page carries no keyset boundary and no boundary clause",
      );
    }
  } else if (plan.afterIdentifier === null || keysetTerms.length !== 1 ||
      keysetTerms[0]?.values[0] !== plan.afterIdentifier) {
    fail(
      "CONTINUATION_BINDING_INCONSISTENT",
      "A continued page must filter on exactly the keyset boundary it carries",
    );
  }

  // --- what a date range in this register actually means -------------------
  const expectedDateSemantics: CtDateSemantics =
    plan.where.some(entry => entry.origin === "incorporatedBetween")
      ? "MIXED_DOMESTIC_FORMATION_AND_FOREIGN_REGISTRATION"
      : "NOT_FILTERED";
  if (plan.dateSemantics !== expectedDateSemantics) {
    fail(
      "DATE_SEMANTICS_INCONSISTENT",
      "A plan's date semantics must match whether it filters on a date at all",
    );
  }

  // --- enumeration refusal, and the criteria the clauses describe ----------
  const rebuilt = reconstructCriteria(plan);
  if (selectiveCriteriaPresent(rebuilt).length === 0) {
    // The Phase 3a refusal, preserved at the CONSUMING boundary: an empty
    // clause list, or one carrying only narrowing criteria, is an enumeration
    // request. A correctly recomputed digest does not change that.
    fail(
      "ENUMERATION_REFUSED",
      "A plan must carry at least one bounded selective criterion",
    );
  }
  let normalized: RegistrySearchCriteria | null = null;
  try {
    // Reuses the accepted criteria contract rather than restating it: every
    // bound, every wildcard refusal, every value-shape rule and every
    // dedup/sort rule in `normalizeSearchCriteria` is applied to the values the
    // plan carries, and a value that could not have come from a normalized
    // criteria set is refused here.
    normalized = normalizeSearchCriteria(rebuilt);
  } catch {
    normalized = null;
  }
  if (normalized === null) {
    fail("FILTER_VALUE_NOT_SAFE", "A plan's filter values must satisfy the criteria contract");
  }

  if (searchCriteriaDigest(normalized) !== plan.criteriaDigest) {
    fail("CRITERIA_BINDING_MISMATCH", "A plan's criteria digest must cover the clauses it carries");
  }

  // Both checks are mandatory and they answer different questions, so the
  // digest comparison goes first only to keep the reason codes specific: a
  // clause naming values the digest does not cover is reported as a binding
  // mismatch (a different search), and a clause naming the right values in a
  // form the digest cannot distinguish is reported here (the same search, not
  // the query that was described). Neither refusal depends on the other.
  assertCanonicalClauseValues(plan, normalized);

  // --- and only then the digest -------------------------------------------
  if (ctQueryPlanDigest(plan) !== plan.planDigest) {
    fail("PLAN_DIGEST_MISMATCH", "A Connecticut plan digest does not cover it");
  }
}

/** One clause of the SoQL `$where`, built here and never supplied by a caller. */
function clause(entry: CtWhereTerm): string {
  if (entry.operator === "EQUALS") {
    return `${entry.column} = ${literal(entry.values[0] ?? "")}`;
  }
  if (entry.operator === "GREATER_THAN") {
    return `${entry.column} > ${literal(entry.values[0] ?? "")}`;
  }
  if (entry.operator === "BETWEEN") {
    return `${entry.column} between ${literal(entry.values[0] ?? "")} ` +
      `and ${literal(entry.values[1] ?? "")}`;
  }
  return `${entry.column} in (${entry.values.map(literal).join(", ")})`;
}

export interface CtEncodedQuery {
  readonly path: string;
  /** Ordered name/value pairs, before percent-encoding. */
  readonly parameters: readonly (readonly [string, string])[];
  /** The canonical request line a transport WOULD issue. Nothing issues it. */
  readonly requestLine: string;
  readonly planDigest: string;
}

/**
 * Encode a plan canonically.
 *
 * Parameter order is fixed rather than insertion-ordered, so two plans that
 * differ only in how their criteria were supplied encode identically. The
 * result is a string: this function reaches nothing and returns an artefact.
 */
export function encodeCtDiscoveryQuery(plan: CtQueryPlan): CtEncodedQuery {
  assertProjectedPlan(plan);
  const parameters: (readonly [string, string])[] = [
    ["$select", plan.projection.join(",")],
  ];
  if (plan.where.length > 0) {
    parameters.push(["$where", plan.where.map(clause).join(" AND ")]);
  }
  parameters.push(["$order", `${plan.orderByColumn} ${plan.orderDirection}`]);
  parameters.push(["$limit", String(plan.limit)]);
  const query = parameters
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join("&");
  return Object.freeze({
    path: plan.datasetPath,
    parameters: Object.freeze(parameters.map(pair => Object.freeze(pair))),
    requestLine: `${plan.datasetPath}?${query}`,
    planDigest: plan.planDigest,
  });
}
