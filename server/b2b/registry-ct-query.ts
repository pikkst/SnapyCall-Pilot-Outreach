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
  MAX_SEARCH_RESULTS,
  normalizeSearchCriteria,
  searchCriteriaDigest,
} from "./registry-adapter.ts";
import {
  type CtValueVocabulary,
  type CtVocabularyProvenance,
  CT_BUSINESS_MASTER_DATASET_ID,
  CT_LEGAL_IDENTIFIER_COLUMN,
  CT_PROJECTED_COLUMNS,
  CT_PROJECTION_POLICY_VERSION,
  ctProjectionPolicyDigest,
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

export type CtPlanFailure =
  | "DATASET_NOT_PERMITTED"
  | "VOCABULARY_NOT_USABLE"
  | "ENTITY_TYPE_NOT_IN_VOCABULARY"
  | "ENTITY_STATUS_NOT_IN_VOCABULARY"
  | "REGION_NOT_THIS_REGISTER"
  | "CURSOR_BOUNDARY_UNUSABLE"
  | "PAGE_INDEX_UNUSABLE"
  | "PROJECTION_NOT_APPLIED"
  | "PATH_REFUSED";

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

function term(
  column: string,
  operator: CtWhereOperator,
  values: readonly string[],
  origin: string,
): CtWhereTerm {
  if (!isProjectedColumn(column)) {
    // A clause on a column we do not project would be a filter on data we
    // refused to retrieve: the source would read it to answer us even though
    // it never sends it. That is outside the stated boundary, so it cannot be
    // built at all.
    throw new CtPlanError(
      "PROJECTION_NOT_APPLIED",
      `A where term may only name a projected column, not ${column}`,
    );
  }
  return Object.freeze({ column, operator, values: Object.freeze([...values]), origin });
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
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex > 1_000) {
    throw new CtPlanError("PAGE_INDEX_UNUSABLE", "A page index must be a bounded non-negative integer");
  }
  const afterRaw = options.afterIdentifier ?? null;
  let afterIdentifier: string | null = null;
  if (afterRaw !== null) {
    const text = comparableText(afterRaw, 64);
    if (text === null || !/^[A-Z0-9][A-Z0-9 .\-/]{0,47}$/.test(text)) {
      throw new CtPlanError(
        "CURSOR_BOUNDARY_UNUSABLE",
        "A keyset boundary must be a normalized register identifier",
      );
    }
    afterIdentifier = text;
  }

  const where: CtWhereTerm[] = [];

  if (normalized.registryIdentifier !== undefined) {
    where.push(term(
      CT_LEGAL_IDENTIFIER_COLUMN, "EQUALS", [normalized.registryIdentifier], "registryIdentifier",
    ));
  }
  if (normalized.organizationName !== undefined) {
    where.push(term("name", "EQUALS", [normalized.organizationName], "organizationName"));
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
    where.push(term("business_type", "IN", normalized.entityTypes, "entityTypes"));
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
    where.push(term("status", "IN", normalized.entityStatuses, "entityStatuses"));
  }
  if (normalized.activityCodes !== undefined) {
    where.push(term("naics_code", "IN", normalized.activityCodes, "activityCodes"));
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
    if (region !== undefined) {
      where.push(term("billingstate", "EQUALS", [CT_REGION_CODE], "geography.region"));
    }
    if (locality !== undefined) {
      where.push(term("billingcity", "EQUALS", [locality], "geography.locality"));
    }
    if (postalCode !== undefined) {
      where.push(term("billingpostalcode", "EQUALS", [postalCode], "geography.postalCode"));
    }
  }
  let dateSemantics: CtDateSemantics = "NOT_FILTERED";
  if (normalized.incorporatedBetween !== undefined) {
    const { from, to } = normalized.incorporatedBetween;
    if (!isCanonicalDate(from) || !isCanonicalDate(to)) {
      throw new CtPlanError("CURSOR_BOUNDARY_UNUSABLE", "A formation range must carry canonical dates");
    }
    where.push(term("date_registration", "BETWEEN", [from, to], "incorporatedBetween"));
    dateSemantics = "MIXED_DOMESTIC_FORMATION_AND_FOREIGN_REGISTRATION";
  }
  if (afterIdentifier !== null) {
    where.push(term(
      CT_LEGAL_IDENTIFIER_COLUMN, "GREATER_THAN", [afterIdentifier], "keysetBoundary",
    ));
  }

  const datasetPath = `/resource/${CT_BUSINESS_MASTER_DATASET_ID}.json`;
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
  return Object.freeze({ ...draft, planDigest: ctQueryPlanDigest(draft) });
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

/**
 * Refuse a plan that is not projected or that names a column outside the
 * allowlist. Called before any plan is encoded or used to interpret a payload.
 */
export function assertProjectedPlan(plan: CtQueryPlan): void {
  if (!plan || plan.planVersion !== CT_QUERY_PLAN_VERSION) {
    throw new CtPlanError("PROJECTION_NOT_APPLIED", "A current Connecticut query plan is required");
  }
  if (plan.projection.length !== CT_PROJECTED_COLUMNS.length ||
      plan.projection.some(column => !isProjectedColumn(column))) {
    throw new CtPlanError(
      "PROJECTION_NOT_APPLIED",
      "A Connecticut plan must carry the exact projection allowlist",
    );
  }
  if (plan.where.some(entry => !isProjectedColumn(entry.column))) {
    throw new CtPlanError(
      "PROJECTION_NOT_APPLIED", "A Connecticut plan must only filter projected columns",
    );
  }
  if (plan.projectionPolicyDigest !== ctProjectionPolicyDigest()) {
    throw new CtPlanError(
      "PROJECTION_NOT_APPLIED",
      "A Connecticut plan was built under a different projection policy",
    );
  }
  if (ctQueryPlanDigest(plan) !== plan.planDigest) {
    throw new CtPlanError("PROJECTION_NOT_APPLIED", "A Connecticut plan digest does not cover it");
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
