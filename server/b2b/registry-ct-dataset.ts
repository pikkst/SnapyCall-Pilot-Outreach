// AI99 Phase 3b-A — the Connecticut Business Master dataset contract.
//
// This module is the written-down shape of ONE dataset plus the source-side
// minimisation policy that governs how it may be queried. It holds no data, no
// credential, no host client and no transport, and it performs no I/O.
//
// Everything here traces to one of two places and nowhere else:
//
//   - the column names, descriptions and dataset identifiers recorded in
//     docs/AI99_US_STATE_REGISTRY_MATRIX.md §4.1 from the operator's own
//     metadata endpoints on 2026-12-05 (OFFICIAL SOURCE FACT there), and
//   - the organization-only minimisation policy in
//     docs/AI99_PHASE3R_US_REGISTRY_FEASIBILITY.md §12.10 (requirements
//     R-1 … R-9, mechanisms M-1 … M-5, gates PD-GATE-01 … PD-GATE-04).
//
// Two things this module is NOT:
//
//   1. It is not a claim that the dataset may lawfully be queried. Automated
//      access permission, commercial reuse and marketing reuse are all UNKNOWN
//      (matrix §4.1 E), and PD-GATE-01 … PD-GATE-04 are open. Nothing here is
//      dispatchable and no path in this layer can reach the source.
//   2. It is not a verified schema. No Connecticut dataset was queried in this
//      phase. The projection below is a POLICY stated against a schema we read
//      the documentation of, and `unexpectedColumns` exists precisely because
//      the real response may not match it.
//
// Correction recorded while implementing, and reconciled in revision 1:
// feasibility §12.10.4 summarises its own allowlist as "Thirteen of 63
// columns", but the table enumerates FIFTEEN column names. The enumeration is
// the policy and the count is a miscount, so fifteen columns are implemented
// here. The enumerated set is unchanged; only the arithmetic in the prose was
// wrong.
//
// The 48 columns outside the projection are NOT one category, and conflating
// them was the second half of the same confusion. `ctColumnDisposition` and
// `ctProjectionPolicyStatement` separate three states, which is the canonical
// form of this policy:
//
//   DOCUMENTED_AND_PROJECTED            15 — the source documents it and we ask
//                                            for it
//   DOCUMENTED_AND_EXCLUDED_BY_POLICY   25 — the source documents it, we read
//                                            the documentation, and our own
//                                            minimisation policy declines it,
//                                            with a named reason per column
//   NOT_ENUMERATED_AVAILABILITY_UNKNOWN 23 — inside the operator's own column
//                                            COUNT but never enumerated by the
//                                            matrix, so what it carries is
//                                            UNKNOWN to us
//
// The third group is excluded by the allowlist exactly as firmly as the second
// — an unnamed column is simply not projected — but it carries no reason,
// because we have no fact about it to reason from. Reporting it as though it
// were a minimisation decision would overstate what was assessed.
import { canonicalDigest, comparableText } from "./registry-canonical.ts";

export const CT_PROJECTION_POLICY_VERSION = "us-ct-organization-only-projection-v1";

/** The documented datasets of the Connecticut Business Registry. */
export const CT_BUSINESS_MASTER_DATASET_ID = "n7gp-d28j";
export const CT_PRINCIPALS_DATASET_ID = "ka36-64k6";
export const CT_AGENTS_DATASET_ID = "qh2m-n44y";

/** Documented column count of the Business Master, for the exclusion arithmetic. */
export const CT_BUSINESS_MASTER_COLUMN_COUNT = 63;

/** The one host the Business Master is published on. */
export const CT_OPEN_DATA_HOST = "data.ct.gov";

/**
 * The state-issued legal identifier, documented as
 * "Business ID number (Authoritative Legal Entity Identifier) Unique".
 */
export const CT_LEGAL_IDENTIFIER_COLUMN = "accountnumber";

/**
 * The INTERNAL join key, documented as "System generated unique identifier.
 * This is the unique key to associate the subsidiary data sets."
 *
 * It is deliberately a separate constant from the legal identifier: this value
 * is never an organization identity, and under R-4 it may be stored for later
 * authorized use but must not be FOLLOWED into the subsidiary datasets.
 */
export const CT_SUBSIDIARY_JOIN_KEY_COLUMN = "id";

/**
 * The projection allowlist — requirement R-2.
 *
 * Sorted, frozen and exhaustive. A query names exactly these columns; a
 * response carrying anything else is rejected, not sanitised (R-8).
 */
export const CT_PROJECTED_COLUMNS: readonly string[] = Object.freeze([
  "accountnumber",
  "billingcity",
  "billingpostalcode",
  "billingstate",
  "business_type",
  "country_formation",
  "date_registration",
  "dissolution_date",
  "id",
  "naics_code",
  "naics_sub_code",
  "name",
  "state_or_territory_formation",
  "status",
  "sub_status",
]);

export interface CtExcludedColumnGroup {
  /** Bounded allowlisted reason code. Safe to count and to log. */
  readonly reasonCode: string;
  /** The feasibility requirement or mechanism this exclusion implements. */
  readonly basis: string;
  readonly columns: readonly string[];
}

/**
 * Why each excluded column is excluded, by group.
 *
 * This is the part of the policy that has to be legible to a reviewer: a bare
 * allowlist proves that 48 columns are not requested but says nothing about
 * which of them were the reason the allowlist exists at all.
 */
export const CT_EXCLUDED_COLUMN_GROUPS: readonly CtExcludedColumnGroup[] = Object.freeze([
  Object.freeze({
    reasonCode: "PROTECTED_CHARACTERISTIC",
    basis: "R-7, M-4 — self-certifications that can reveal Art. 9(1) categories " +
      "about an identifiable owner of a single-owner entity",
    columns: Object.freeze([
      "minority_owned_organization",
      "org_owned_by_person_s_with",
      "organization_is_lgbtqi_owned",
      "veteran_owned_organization",
      "woman_owned_organization",
    ]),
  }),
  Object.freeze({
    reasonCode: "NATURAL_PERSON_ATTRIBUTE",
    basis: "R-7, M-5 — citizenship is an attribute of natural persons and its " +
      "meaning on an organization record is UNKNOWN",
    columns: Object.freeze(["citizenship", "formation_place"]),
  }),
  Object.freeze({
    reasonCode: "STREET_LEVEL_ADDRESS",
    basis: "R-6, M-2 — a registered or records address can be a residence for a " +
      "home-based or single-owner entity, so no street line is taken at all",
    columns: Object.freeze([
      "billingcountry",
      "billingstreet",
      "mailing_address_city",
      "mailing_address_postalcode",
      "mailing_address_state",
      "mailing_address_street",
      "records_address_city",
      "records_address_postalcode",
      "records_address_state",
      "records_address_street",
    ]),
  }),
  Object.freeze({
    reasonCode: "MAILBOX",
    basis: "R-5, M-3 — not established to be generic; for a one-person entity it " +
      "is a named individual's mailbox, and it is not ingested at all",
    columns: Object.freeze(["business_email_address"]),
  }),
  Object.freeze({
    reasonCode: "NOT_NECESSARY_FOR_PURPOSE",
    basis: "Art. 5(1)(c) — minimisation is against the purpose, not against risk " +
      "alone: these serve no part of bounded organization discovery",
    columns: Object.freeze([
      "annual_report_due_date",
      "began_transacting_in_ct",
      "business_name_in_state_country",
      "date_of_organization_meeting",
      "geo_location",
      "reason_for_administrative",
      "total_authorized_shares",
    ]),
  }),
]);

const EXCLUSION_INDEX: ReadonlyMap<string, CtExcludedColumnGroup> = new Map(
  CT_EXCLUDED_COLUMN_GROUPS.flatMap(group => group.columns.map(column => [column, group])),
);

export function isProjectedColumn(name: unknown): boolean {
  return typeof name === "string" && CT_PROJECTED_COLUMNS.includes(name);
}

/** The reason code for a column we deliberately exclude, or null if unnamed. */
export function excludedColumnReasonCode(name: unknown): string | null {
  if (typeof name !== "string") return null;
  return EXCLUSION_INDEX.get(name)?.reasonCode ?? null;
}

/**
 * Columns a response row carried that the projection did not name — R-8.
 *
 * Returned sorted and bounded. Every caller treats a non-empty result as a
 * fail-closed rejection of the WHOLE page rather than of the offending column:
 * a row that carried an unnamed column was produced by a query boundary we did
 * not get, and the next row is no more trustworthy than this one.
 *
 * Only column NAMES are returned, never values, so a rejection can be reported
 * without putting source data into a log (AGENTS.md §4.6).
 */
export function unexpectedColumns(row: unknown): readonly string[] {
  if (!row || typeof row !== "object" || Array.isArray(row)) return Object.freeze([]);
  const unexpected = Object.keys(row as Record<string, unknown>)
    .filter(key => !isProjectedColumn(key))
    .sort();
  return Object.freeze(unexpected);
}

/**
 * What this policy says about one Business Master column.
 *
 * Three states. The distinction between the second and the third is the one
 * §12.10.4's arithmetic blurred: a column we DECIDED not to collect is not the
 * same as a column nobody enumerated and we know nothing about.
 *
 * This vocabulary is Connecticut-local and describes COLUMNS of one dataset. It
 * is deliberately NOT a new `FieldStatus` value: the accepted field vocabulary
 * describes what a register can answer, and adding a minimisation state to it
 * in order to describe one dataset's projection would turn a local policy into
 * a global type.
 */
export const CT_COLUMN_DISPOSITIONS = Object.freeze([
  "DOCUMENTED_AND_PROJECTED",
  "DOCUMENTED_AND_EXCLUDED_BY_POLICY",
  "NOT_ENUMERATED_AVAILABILITY_UNKNOWN",
] as const);

export type CtColumnDisposition = (typeof CT_COLUMN_DISPOSITIONS)[number];

export function ctColumnDisposition(name: unknown): CtColumnDisposition {
  if (isProjectedColumn(name)) return "DOCUMENTED_AND_PROJECTED";
  if (excludedColumnReasonCode(name) !== null) return "DOCUMENTED_AND_EXCLUDED_BY_POLICY";
  return "NOT_ENUMERATED_AVAILABILITY_UNKNOWN";
}

/**
 * The accepted projection, as a canonical policy statement.
 *
 * Exported as DATA so the documentation and the tests read the same thing: the
 * exact projection, the exclusions with their reasons, the unenumerated
 * remainder, the arithmetic that ties them to the operator's own column count,
 * and — explicitly — what the statement is not about.
 */
export interface CtProjectionPolicyStatement {
  readonly policyVersion: string;
  readonly datasetId: string;
  /** One dataset, as projected. Never a claim about the source as a whole. */
  readonly scope: "ONE_DATASET_PROJECTED_VIEW";
  readonly documentedColumnCount: number;
  readonly projectedColumns: readonly string[];
  readonly excludedByPolicy: readonly CtExcludedColumnGroup[];
  readonly notProjectedCount: number;
  readonly namedExclusionCount: number;
  readonly notEnumeratedCount: number;
  readonly arithmetic: string;
  readonly notAStatementAbout: string;
}

export function ctProjectionPolicyStatement(): CtProjectionPolicyStatement {
  const coverage = ctProjectionCoverage();
  return Object.freeze({
    policyVersion: CT_PROJECTION_POLICY_VERSION,
    datasetId: CT_BUSINESS_MASTER_DATASET_ID,
    scope: "ONE_DATASET_PROJECTED_VIEW" as const,
    documentedColumnCount: coverage.documentedColumns,
    projectedColumns: CT_PROJECTED_COLUMNS,
    excludedByPolicy: CT_EXCLUDED_COLUMN_GROUPS,
    notProjectedCount: coverage.documentedColumns - coverage.projected,
    namedExclusionCount: coverage.namedExclusions,
    notEnumeratedCount: coverage.unnamedRemainder,
    arithmetic:
      `${coverage.documentedColumns} documented columns = ${coverage.projected} projected + ` +
      `${coverage.namedExclusions} excluded by a named policy reason + ` +
      `${coverage.unnamedRemainder} never enumerated. The prose in feasibility §12.10.4 said ` +
      "thirteen projected; its own table enumerates fifteen, and the enumeration is the policy.",
    notAStatementAbout:
      "What the Business Master as a whole can answer. These 15 columns are what THIS access " +
      "path requests; the dataset documents more, including an organization mailbox and " +
      "alternative names, which are excluded by policy and not by absence. A field this " +
      "projection does not carry is not a field the source lacks.",
  });
}

/**
 * Datasets this slice may plan a query against: the Business Master and nothing
 * else — requirement R-4.
 *
 * The Principals and Agents datasets are named above so this refusal can be
 * tested by identifier rather than by absence, which is the difference between
 * "we did not query people" and "we cannot".
 */
export function mayPlanQueryAgainstDataset(datasetId: unknown): boolean {
  return datasetId === CT_BUSINESS_MASTER_DATASET_ID;
}

/**
 * Dataset paths that are documented but must never be planned.
 *
 * A whole-dataset download is the opposite of bounded discovery (R-3), and the
 * portal's own access policy disallows the OData and browse paths. The
 * non-JSON response formats are refused for the same reason: the only format
 * this slice plans or parses is JSON, and a bulk-shaped tabular export is
 * exactly the retrieval the projection policy exists to prevent.
 */
export const CT_REFUSED_PATH_FRAGMENTS: readonly string[] = Object.freeze([
  "/export", "/api/odata", "/odata.svc", "/browse", "/catalog", "/facet",
  ".csv", ".tsv", ".xlsx", ".xml", ".geojson", ".rdf",
]);

export function isRefusedPath(path: unknown): boolean {
  if (typeof path !== "string") return true;
  const lowered = path.toLocaleLowerCase("en-US");
  return CT_REFUSED_PATH_FRAGMENTS.some(fragment => lowered.includes(fragment));
}

// ---------------------------------------------------------------------------
// Fixture-only vocabulary
// ---------------------------------------------------------------------------

/**
 * Connecticut's `status`, `sub_status`, `business_type` and `designation` value
 * vocabularies are UNKNOWN: no enumeration is published (matrix §4.1 A), and
 * enumerating them from records is not authorized.
 *
 * So a vocabulary carries its own provenance, and only FIXTURE_ONLY exists.
 * The query planner REQUIRES a vocabulary to validate an entity-type or
 * entity-status filter against, which means a plan can be built only against a
 * vocabulary that declares itself synthetic. There is no code path that
 * produces a plan backed by a verified Connecticut vocabulary, because no such
 * vocabulary exists to supply.
 */
export const CT_VOCABULARY_PROVENANCES = Object.freeze(["FIXTURE_ONLY"] as const);

export type CtVocabularyProvenance = (typeof CT_VOCABULARY_PROVENANCES)[number];

export interface CtValueVocabulary {
  readonly provenance: CtVocabularyProvenance;
  readonly vocabularyVersion: string;
  /**
   * Values a fixture may use in `business_type`. This is NOT requirement R-1:
   * R-1 needs an allowlist of types each CONFIRMED to denote an entity with
   * legal personality separate from any natural person, and PD-GATE-01 records
   * that it cannot be written. These are fixture tokens with no legal meaning.
   */
  readonly businessTypes: readonly string[];
  readonly statuses: readonly string[];
  readonly subStatuses: readonly string[];
  /**
   * Values of `state_or_territory_formation` that mean "formed in Connecticut".
   *
   * This is what makes the domestic-versus-foreign distinction decidable, and
   * for Connecticut it is UNKNOWN: the matrix documents the column but not its
   * value domain, so we do not know whether a domestic record carries "CT",
   * "Connecticut" or something else. A vocabulary that lists none leaves every
   * record's registration-date meaning UNRESOLVED, which is the fail-closed
   * answer rather than a guess.
   */
  readonly domesticFormationValues: readonly string[];
}

/**
 * The synthetic vocabulary the fixtures use.
 *
 * The values are deliberately prefixed so that one of them appearing anywhere
 * near a real query, log or record is self-evidently wrong rather than
 * plausible. A reviewer who sees "FIXTURE_ACTIVE" knows immediately that no
 * Connecticut status vocabulary was ever established.
 */
export const CT_FIXTURE_VOCABULARY: CtValueVocabulary = Object.freeze({
  provenance: "FIXTURE_ONLY",
  vocabularyVersion: "us-ct-fixture-vocabulary-v1",
  businessTypes: Object.freeze([
    "FIXTURE_LLC", "FIXTURE_STOCK_CORP", "FIXTURE_NONSTOCK_CORP", "FIXTURE_LP",
  ]),
  statuses: Object.freeze(["FIXTURE_ACTIVE", "FIXTURE_INACTIVE"]),
  subStatuses: Object.freeze(["FIXTURE_GOOD_STANDING", "FIXTURE_FORFEITED"]),
  domesticFormationValues: Object.freeze(["FIXTURE_CT"]),
});

/**
 * A vocabulary with the same synthetic provenance that establishes NOTHING.
 *
 * This is the shape the real Connecticut vocabulary has today: every value
 * domain UNKNOWN. It exists so the fail-closed behaviour is testable — an
 * entity-type or entity-status filter is refused against it, and every
 * record's registration-date meaning resolves to UNRESOLVED.
 */
export const CT_EMPTY_VOCABULARY: CtValueVocabulary = Object.freeze({
  provenance: "FIXTURE_ONLY",
  vocabularyVersion: "us-ct-unknown-vocabulary-v1",
  businessTypes: Object.freeze([]),
  statuses: Object.freeze([]),
  subStatuses: Object.freeze([]),
  domesticFormationValues: Object.freeze([]),
});

/**
 * The vocabularies this layer knows, by version.
 *
 * Both are synthetic, and that is the entire content of this map: there is no
 * real Connecticut vocabulary to name, so a plan naming a version this map does
 * not hold is naming a value domain nobody established.
 *
 * Resolving by version is what lets a CONSUMING boundary re-check an
 * entity-type or entity-status clause without being handed the vocabulary
 * again: a caller who hand-builds a plan carries its version string, not its
 * value lists, so without this the clause values could not be re-validated at
 * all and `business_type in ('LLC')` would pass a boundary that had already
 * recorded the domain as UNKNOWN.
 */
const VOCABULARY_INDEX: ReadonlyMap<string, CtValueVocabulary> = new Map([
  [CT_FIXTURE_VOCABULARY.vocabularyVersion, CT_FIXTURE_VOCABULARY],
  [CT_EMPTY_VOCABULARY.vocabularyVersion, CT_EMPTY_VOCABULARY],
]);

export const CT_KNOWN_VOCABULARY_VERSIONS: readonly string[] =
  Object.freeze([...VOCABULARY_INDEX.keys()]);

/** The known vocabulary a version names, or null. Never a constructed one. */
export function findCtVocabulary(version: unknown): CtValueVocabulary | null {
  if (typeof version !== "string") return null;
  return VOCABULARY_INDEX.get(version) ?? null;
}

export function isFixtureVocabulary(value: unknown): value is CtValueVocabulary {
  const vocabulary = value as CtValueVocabulary | null;
  return !!vocabulary && typeof vocabulary === "object" &&
    vocabulary.provenance === "FIXTURE_ONLY" &&
    comparableText(vocabulary.vocabularyVersion, 64) !== null &&
    Array.isArray(vocabulary.businessTypes) &&
    Array.isArray(vocabulary.statuses) &&
    Array.isArray(vocabulary.subStatuses) &&
    Array.isArray(vocabulary.domesticFormationValues);
}

// ---------------------------------------------------------------------------
// The personal-data gates, in code
// ---------------------------------------------------------------------------

export interface CtPersonalDataGate {
  readonly code: string;
  readonly blocks: string;
  readonly closedBy: string;
}

/**
 * PD-GATE-01 … PD-GATE-04 from feasibility §12.10.5, carried into runtime so
 * that no code path can assert what the documentation says is not established.
 */
export const CT_PERSONAL_DATA_GATES: readonly CtPersonalDataGate[] = Object.freeze([
  Object.freeze({
    code: "PD_GATE_01",
    blocks: "R-1: the business_type vocabulary is UNKNOWN, so it is not established " +
      "that any query returns only legal persons",
    closedBy: "operator clarification, or a separately authorized bounded metadata read",
  }),
  Object.freeze({
    code: "PD_GATE_02",
    blocks: "R-2, R-3, R-7: source-side projection is unverified on these datasets " +
      "and may require a credential this project may not create",
    closedBy: "operator clarification, or a separately authorized bounded verification read",
  }),
  Object.freeze({
    code: "PD_GATE_03",
    blocks: 'the "zero personal data" claim permanently: `name` may denote a natural ' +
      "person for any entity type whose legal character is misclassified",
    closedBy: "nothing available — residual risk to be disclosed, not engineered away",
  }),
  Object.freeze({
    code: "PD_GATE_04",
    blocks: "whether surfacing a discovered contact to a workspace user is a disclosure " +
      "to another recipient under Art. 14(3)(c)",
    closedBy: "qualified legal counsel",
  }),
]);

export interface OrganizationOnlyAssurance {
  /**
   * There is exactly one possible value, and that is the point. The accepted
   * position is that a restricted organization-only pilot is the right design
   * and is NOT currently constructible, so no code path may report otherwise.
   */
  readonly verdict: "NOT_ESTABLISHED";
  readonly openGateCodes: readonly string[];
  readonly reason: string;
}

/**
 * Whether this slice may describe its output as organization-only.
 *
 * It may not, and this function is how that refusal reaches a caller rather
 * than living only in a document. The projection, the dataset refusal and the
 * fail-closed column check together make the retrieval boundary as narrow as
 * it can be made offline — and R-1 and R-2 remain unsatisfiable, so the
 * narrowness is unverified, which is a different thing from being wrong.
 */
export function organizationOnlyAssurance(): OrganizationOnlyAssurance {
  return Object.freeze({
    verdict: "NOT_ESTABLISHED" as const,
    openGateCodes: Object.freeze(CT_PERSONAL_DATA_GATES.map(gate => gate.code)),
    reason:
      "R-1 is blocked by an UNKNOWN business_type vocabulary (PD_GATE_01) and R-2, R-3 " +
      "and R-7 by an unverified and possibly credentialed projection mechanism " +
      "(PD_GATE_02). The projection policy is implemented and tested offline; it is not " +
      "verified against the live schema, and no real query is authorized.",
  });
}

export const CT_PROJECTION_DIGEST_DOMAIN = "b2b.registry.ct-projection";

/**
 * The digest of the projection policy itself, so a query plan can bind to the
 * exact policy it was built under and a later policy change is visible rather
 * than silent.
 */
export function ctProjectionPolicyDigest(): string {
  return canonicalDigest(CT_PROJECTION_DIGEST_DOMAIN, [
    CT_PROJECTION_POLICY_VERSION,
    CT_BUSINESS_MASTER_DATASET_ID,
    String(CT_BUSINESS_MASTER_COLUMN_COUNT),
    CT_PROJECTED_COLUMNS.join("\u0000"),
    ...CT_EXCLUDED_COLUMN_GROUPS.map(
      group => `${group.reasonCode}\u0000${group.columns.join("\u0000")}`,
    ),
  ]);
}

/** Projected plus deliberately excluded, against the documented column count. */
export interface CtProjectionCoverage {
  readonly projected: number;
  readonly namedExclusions: number;
  readonly documentedColumns: number;
  /** Columns the documentation counts that this policy names in neither list. */
  readonly unnamedRemainder: number;
  /**
   * Every documented column the query does not name — the named exclusions AND
   * the unenumerated remainder together.
   *
   * Reported separately because this is the number the §12.10.4 prose was
   * reaching for: 48 columns are not requested, of which 25 carry a reason.
   */
  readonly notProjected: number;
}

export function ctProjectionCoverage(): CtProjectionCoverage {
  const namedExclusions = EXCLUSION_INDEX.size;
  const projected = CT_PROJECTED_COLUMNS.length;
  return Object.freeze({
    projected,
    namedExclusions,
    documentedColumns: CT_BUSINESS_MASTER_COLUMN_COUNT,
    notProjected: CT_BUSINESS_MASTER_COLUMN_COUNT - projected,
    // Not zero, and deliberately reported: the matrix recorded the column COUNT
    // from the operator metadata but enumerated only the columns it discussed,
    // so this policy cannot name all 63. The remainder is excluded by the
    // allowlist regardless — an unnamed column is simply not projected — and
    // this number is how a reviewer sees how much of the schema is unenumerated.
    unnamedRemainder: CT_BUSINESS_MASTER_COLUMN_COUNT - projected - namedExclusions,
  });
}
