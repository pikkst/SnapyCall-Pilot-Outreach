// AI99 Phase 3b-A — bounded continuation, deduplication and the offline adapter.
//
// This module holds the part of discovery that spans more than one response:
// which page comes next, when to stop, and which organizations have already
// been seen. It performs no I/O. A page arrives as a value a caller already
// holds, parsed by `registry-ct-parse.ts`, and the state transition is pure.
//
// PAGING IS KEYSET, NOT OFFSET. The platform's own guidance is that deep paging
// degrades badly and that filters are preferable, so the plan orders by the
// state-issued legal identifier and the next page asks for identifiers strictly
// greater than the last one returned. An offset would also silently skip or
// repeat rows when the daily refresh lands between two pages.
//
// SNAPSHOT CONSISTENCY IS NOT CLAIMED. The dataset is documented as refreshed
// daily and carries no per-record change timestamp — `create_dt` is a
// dataset-level refresh stamp — so nothing in the source contract establishes
// that two pages come from one snapshot. Keyset paging BOUNDS the resulting
// skew: a record inserted behind the boundary is missed and one inserted ahead
// of it is included, and neither is duplicated. `snapshotConsistency` says
// NOT_ESTABLISHED, and `duplicatesDropped` is reported rather than hidden.
//
// NO DURABLE STATE. The run state below is a value a caller threads through
// calls. There is no persistence, no schema and no table in this slice.
//
// The adapter object at the end exists to satisfy the accepted Phase 3a adapter
// contract and to prove, by returning a refusal from every operation, that no
// live execution path was added. Its discovery work is done by the pure
// pipeline, which tests drive with synthetic payloads directly.
import { canonicalDigest, comparableText } from "./registry-canonical.ts";
import {
  type RegistryAdapter,
  type RegistryCallContext,
  type RegistryOutcome,
  type RegistrySearchCriteria,
  type RepresentativeSearchCriteria,
  MAX_SEARCH_RESULTS,
  normalizeSearchCriteria,
  searchCriteriaDigest,
  validateCallContext,
} from "./registry-adapter.ts";
import type { NormalizedRegistryIdentifier } from "./registry-identity.ts";
import type { RegistryCollection } from "./registry-field.ts";
import type {
  NormalizedRegistryRecord,
  RegistryPersonRecord,
} from "./registry-record.ts";
import {
  type CtValueVocabulary,
  ctProjectionPolicyDigest,
} from "./registry-ct-dataset.ts";
import {
  type CtQueryPlan,
  CtPlanError,
  planCtDiscoveryQuery,
} from "./registry-ct-query.ts";
import type { CtDiscoveryPage } from "./registry-ct-parse.ts";
import { ctFixtureCapability } from "./registry-ct-fixture-capability.ts";

export const CT_CURSOR_VERSION = "us-ct-discovery-cursor-v1" as const;
export const CT_RUN_STATE_VERSION = "us-ct-discovery-run-v1" as const;

/**
 * The proposed first-pilot ceiling on distinct organizations in one run.
 *
 * Twenty, as proposed and accepted as a PROPOSAL in the Phase 3R delivery. It
 * is a ceiling in this slice and not an authorization to run anything: live
 * access, real records and spending all remain on hold.
 */
export const CT_PROPOSED_PILOT_MAX_ORGANIZATIONS = 20;

/**
 * Hard ceiling on pages in one run, independent of what a caller asks for.
 *
 * With a 50-row response maximum and a 20-organization run ceiling a single
 * page suffices, so this bound only ever binds when a caller asks for small
 * pages. It exists so that a source answering with empty pages forever cannot
 * produce an unbounded number of requests.
 */
export const CT_MAX_DISCOVERY_PAGES = 32;

export const CT_SNAPSHOT_CONSISTENCY = "NOT_ESTABLISHED" as const;

export interface CtDiscoveryCursor {
  readonly cursorVersion: typeof CT_CURSOR_VERSION;
  /** Binds the cursor to the normalized criteria it was issued for. */
  readonly criteriaDigest: string;
  /** Binds it to the projection policy in force when it was issued. */
  readonly projectionPolicyDigest: string;
  readonly afterIdentifier: string;
  readonly pageIndex: number;
  readonly organizationsReturned: number;
  readonly cursorDigest: string;
}

export const CT_CURSOR_DIGEST_DOMAIN = "b2b.registry.ct-discovery-cursor";

function cursorDigest(cursor: Omit<CtDiscoveryCursor, "cursorDigest">): string {
  return canonicalDigest(CT_CURSOR_DIGEST_DOMAIN, [
    cursor.cursorVersion,
    cursor.criteriaDigest,
    cursor.projectionPolicyDigest,
    cursor.afterIdentifier,
    String(cursor.pageIndex),
    String(cursor.organizationsReturned),
  ]);
}

const base64url = (value: string): string =>
  Buffer.from(value, "utf8").toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const fromBase64url = (value: string): string | null => {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    return Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  } catch {
    return null;
  }
};

/** The opaque token a caller echoes back. Adapter-issued, never hand-written. */
export function encodeCtContinuation(cursor: CtDiscoveryCursor): string {
  if (cursor.cursorDigest !== cursorDigest(cursor)) {
    throw new TypeError("A continuation cursor digest does not cover it");
  }
  return base64url(JSON.stringify([
    cursor.cursorVersion,
    cursor.criteriaDigest,
    cursor.projectionPolicyDigest,
    cursor.afterIdentifier,
    cursor.pageIndex,
    cursor.organizationsReturned,
    cursor.cursorDigest,
  ]));
}

export const CT_CURSOR_FAILURES = Object.freeze([
  "CURSOR_MALFORMED",
  "CURSOR_VERSION_UNKNOWN",
  "CURSOR_DIGEST_MISMATCH",
  "CURSOR_CRITERIA_MISMATCH",
  "CURSOR_POLICY_MISMATCH",
] as const);

export type CtCursorFailure = (typeof CT_CURSOR_FAILURES)[number];

export type CtCursorResult =
  | { readonly ok: true; readonly cursor: CtDiscoveryCursor }
  | { readonly ok: false; readonly reason: CtCursorFailure };

/**
 * Decode a continuation and bind it to the criteria it is being replayed
 * against.
 *
 * The criteria check is the one that matters: a cursor is a position in one
 * search, and replaying it against a different search would resume at an
 * identifier that means nothing there — returning rows the new criteria never
 * selected, while silently skipping everything before the boundary.
 */
export function decodeCtContinuation(
  token: unknown,
  criteria: RegistrySearchCriteria,
): CtCursorResult {
  const fail = (reason: CtCursorFailure): CtCursorResult =>
    Object.freeze({ ok: false as const, reason });
  const text = comparableText(token, 1024);
  if (text === null) return fail("CURSOR_MALFORMED");
  const decoded = fromBase64url(text);
  if (decoded === null) return fail("CURSOR_MALFORMED");
  let parts: unknown;
  try {
    parts = JSON.parse(decoded);
  } catch {
    return fail("CURSOR_MALFORMED");
  }
  if (!Array.isArray(parts) || parts.length !== 7) return fail("CURSOR_MALFORMED");
  const [version, criteriaBinding, policyBinding, after, pageIndex, returned, digest] = parts;
  if (version !== CT_CURSOR_VERSION) return fail("CURSOR_VERSION_UNKNOWN");
  if (typeof criteriaBinding !== "string" || typeof policyBinding !== "string" ||
      typeof after !== "string" || typeof digest !== "string" ||
      !Number.isInteger(pageIndex) || !Number.isInteger(returned) ||
      (pageIndex as number) < 1 || (returned as number) < 0) {
    return fail("CURSOR_MALFORMED");
  }
  const cursor: CtDiscoveryCursor = Object.freeze({
    cursorVersion: CT_CURSOR_VERSION,
    criteriaDigest: criteriaBinding,
    projectionPolicyDigest: policyBinding,
    afterIdentifier: after,
    pageIndex: pageIndex as number,
    organizationsReturned: returned as number,
    cursorDigest: digest,
  });
  if (cursorDigest(cursor) !== digest) return fail("CURSOR_DIGEST_MISMATCH");
  if (policyBinding !== ctProjectionPolicyDigest()) return fail("CURSOR_POLICY_MISMATCH");

  let expected: string;
  try {
    // Deliberately recomputed from the criteria the caller is resuming with,
    // not read from the cursor: that is what makes the binding a check.
    expected = searchCriteriaDigest({ ...criteria, continuation: undefined });
  } catch {
    return fail("CURSOR_CRITERIA_MISMATCH");
  }
  if (expected !== criteriaBinding) return fail("CURSOR_CRITERIA_MISMATCH");
  return Object.freeze({ ok: true as const, cursor });
}

export const CT_TERMINAL_REASONS = Object.freeze([
  /** A page returned fewer rows than it was allowed: nothing is left. */
  "SOURCE_EXHAUSTED",
  "RESULT_CEILING_REACHED",
  "PAGE_CEILING_REACHED",
  /** A fail-closed page refusal stopped the run. Not resumable. */
  "STOPPED_FAIL_CLOSED",
] as const);

export type CtTerminalReason = (typeof CT_TERMINAL_REASONS)[number];

export interface CtDiscoveryRunState {
  readonly stateVersion: typeof CT_RUN_STATE_VERSION;
  readonly criteriaDigest: string;
  readonly pageIndex: number;
  /** Distinct organization registry keys, in the order first seen. */
  readonly organizationKeys: readonly string[];
  readonly rowsSeen: number;
  readonly duplicatesDropped: number;
  readonly maxOrganizations: number;
  readonly snapshotConsistency: typeof CT_SNAPSHOT_CONSISTENCY;
  readonly continuation: string | null;
  readonly terminal: CtTerminalReason | null;
}

export interface CtRunOptions {
  readonly vocabulary: CtValueVocabulary;
  /** Distinct organizations this run may return. Bounded by the pilot ceiling. */
  readonly maxOrganizations?: number;
}

function runCeiling(requested: number | undefined): number {
  const value = requested ?? CT_PROPOSED_PILOT_MAX_ORGANIZATIONS;
  if (!Number.isInteger(value) || value < 1) {
    throw new TypeError("A discovery run ceiling must be a positive integer");
  }
  // Clamped, not rejected: a caller asking for more than the proposed pilot
  // ceiling gets the ceiling, because raising it is a separate decision.
  return Math.min(value, CT_PROPOSED_PILOT_MAX_ORGANIZATIONS);
}

/** Open a run and build its first page plan. */
export function beginCtDiscovery(
  criteria: RegistrySearchCriteria,
  options: CtRunOptions,
): { readonly plan: CtQueryPlan; readonly state: CtDiscoveryRunState } {
  const normalized = normalizeSearchCriteria({ ...criteria, continuation: undefined });
  const maxOrganizations = runCeiling(options?.maxOrganizations);
  const plan = planCtDiscoveryQuery(
    { ...normalized, maxResults: Math.min(normalized.maxResults, MAX_SEARCH_RESULTS) },
    { vocabulary: options.vocabulary, pageIndex: 0, afterIdentifier: null },
  );
  return Object.freeze({
    plan,
    state: Object.freeze({
      stateVersion: CT_RUN_STATE_VERSION,
      criteriaDigest: searchCriteriaDigest(normalized),
      pageIndex: 0,
      organizationKeys: Object.freeze([]) as readonly string[],
      rowsSeen: 0,
      duplicatesDropped: 0,
      maxOrganizations,
      snapshotConsistency: CT_SNAPSHOT_CONSISTENCY,
      continuation: null,
      terminal: null,
    }),
  });
}

/**
 * Fold one parsed page into the run state.
 *
 * Deduplication is by `organizationRegistryKey` and nothing else: no name,
 * address, agent or identifier-shaped heuristic may merge two organizations.
 * A duplicate across pages is dropped and counted — it is expected under a
 * daily-refreshed dataset with no snapshot guarantee, and counting it is how
 * that skew stays visible instead of looking like clean results.
 */
export function applyCtDiscoveryPage(
  state: CtDiscoveryRunState,
  page: CtDiscoveryPage,
  plan: CtQueryPlan,
): { readonly state: CtDiscoveryRunState; readonly accepted: readonly NormalizedRegistryRecord[] } {
  if (!state || state.stateVersion !== CT_RUN_STATE_VERSION) {
    throw new TypeError("A current discovery run state is required");
  }
  if (state.terminal !== null) {
    throw new TypeError("A terminated discovery run cannot accept another page");
  }
  if (!page || page.planDigest !== plan.planDigest) {
    // The page must be the answer to THIS plan, not to a plan built elsewhere.
    throw new TypeError("A discovery page must answer the plan it is applied with");
  }
  if (plan.criteriaDigest !== state.criteriaDigest) {
    throw new TypeError("A discovery plan must answer the criteria the run was opened for");
  }

  const seen = new Set(state.organizationKeys);
  const keys: string[] = [...state.organizationKeys];
  const accepted: NormalizedRegistryRecord[] = [];
  let duplicatesDropped = state.duplicatesDropped;
  let ceilingReached = false;

  for (const record of page.records) {
    if (keys.length >= state.maxOrganizations) {
      ceilingReached = true;
      break;
    }
    if (seen.has(record.organizationRegistryKey)) {
      duplicatesDropped += 1;
      continue;
    }
    seen.add(record.organizationRegistryKey);
    keys.push(record.organizationRegistryKey);
    accepted.push(record);
  }

  const pageIndex = state.pageIndex + 1;
  const exhausted = page.rowsReceived < plan.limit;
  let terminal: CtTerminalReason | null = null;
  if (ceilingReached || keys.length >= state.maxOrganizations) {
    terminal = "RESULT_CEILING_REACHED";
  } else if (exhausted) {
    terminal = "SOURCE_EXHAUSTED";
  } else if (pageIndex >= CT_MAX_DISCOVERY_PAGES) {
    terminal = "PAGE_CEILING_REACHED";
  }

  let continuation: string | null = null;
  if (terminal === null && page.lastIdentifier !== null) {
    const draft = {
      cursorVersion: CT_CURSOR_VERSION,
      criteriaDigest: state.criteriaDigest,
      projectionPolicyDigest: ctProjectionPolicyDigest(),
      afterIdentifier: page.lastIdentifier,
      pageIndex,
      organizationsReturned: keys.length,
    };
    continuation = encodeCtContinuation(
      Object.freeze({ ...draft, cursorDigest: cursorDigest(draft) }),
    );
  } else if (terminal === null) {
    // Nothing usable came back and the source is not exhausted: without a
    // boundary there is no sound next page, so the run ends rather than
    // re-requesting the same one.
    terminal = "SOURCE_EXHAUSTED";
  }

  return Object.freeze({
    state: Object.freeze({
      stateVersion: CT_RUN_STATE_VERSION,
      criteriaDigest: state.criteriaDigest,
      pageIndex,
      organizationKeys: Object.freeze(keys),
      rowsSeen: state.rowsSeen + page.rowsReceived,
      duplicatesDropped,
      maxOrganizations: state.maxOrganizations,
      snapshotConsistency: CT_SNAPSHOT_CONSISTENCY,
      continuation,
      terminal,
    }),
    accepted: Object.freeze(accepted),
  });
}

/** Mark a run stopped because a page was refused fail-closed. */
export function stopCtDiscoveryFailClosed(state: CtDiscoveryRunState): CtDiscoveryRunState {
  if (!state || state.stateVersion !== CT_RUN_STATE_VERSION) {
    throw new TypeError("A current discovery run state is required");
  }
  return Object.freeze({
    ...state,
    continuation: null,
    terminal: "STOPPED_FAIL_CLOSED" as const,
  });
}

export type CtContinueResult =
  | { readonly ok: true; readonly plan: CtQueryPlan }
  | { readonly ok: false; readonly reason: CtCursorFailure | "RUN_ALREADY_TERMINAL" };

/**
 * Build the plan for the next page from a run state's continuation.
 *
 * The cursor is decoded against the criteria being resumed with, so a cursor
 * from another search is refused here rather than silently honoured.
 */
export function continueCtDiscovery(
  state: CtDiscoveryRunState,
  criteria: RegistrySearchCriteria,
  options: CtRunOptions,
): CtContinueResult {
  if (!state || state.stateVersion !== CT_RUN_STATE_VERSION) {
    throw new TypeError("A current discovery run state is required");
  }
  if (state.terminal !== null || state.continuation === null) {
    return Object.freeze({ ok: false as const, reason: "RUN_ALREADY_TERMINAL" as const });
  }
  const decoded = decodeCtContinuation(state.continuation, criteria);
  if (!decoded.ok) return Object.freeze({ ok: false as const, reason: decoded.reason });
  const normalized = normalizeSearchCriteria({ ...criteria, continuation: undefined });
  const plan = planCtDiscoveryQuery(normalized, {
    vocabulary: options.vocabulary,
    pageIndex: decoded.cursor.pageIndex,
    afterIdentifier: decoded.cursor.afterIdentifier,
  });
  return Object.freeze({ ok: true as const, plan });
}

// ---------------------------------------------------------------------------
// The adapter object
// ---------------------------------------------------------------------------

export const CT_OFFLINE_REFUSAL_CODES = Object.freeze({
  noTransport: "OFFLINE_NO_TRANSPORT_AUTHORIZED",
  personPathExcluded: "PERSON_PATH_EXCLUDED_ORGANIZATION_ONLY",
} as const);

const refuseNoTransport = <T>(): RegistryOutcome<T> =>
  Object.freeze({
    kind: "SOURCE_UNAVAILABLE" as const,
    code: CT_OFFLINE_REFUSAL_CODES.noTransport,
  });

/**
 * Whether this register, on established documentation, can answer a criteria
 * set — pure and I/O-free, as the contract requires.
 *
 * Entity-type and entity-status filters are refused unconditionally here, and
 * that is not a contradiction of the query planner accepting them: the planner
 * takes a vocabulary and only a FIXTURE_ONLY one exists, whereas `supports`
 * answers for the real register, whose `business_type` and `status` value
 * domains are UNKNOWN. A filter cannot be written against values nobody
 * established, so the honest answer to "can you do this" is no.
 */
function supportsCtCriteria(criteria: RegistrySearchCriteria): boolean {
  let normalized: RegistrySearchCriteria;
  try {
    normalized = normalizeSearchCriteria(criteria);
  } catch {
    return false;
  }
  if (normalized.entityTypes !== undefined || normalized.entityStatuses !== undefined) {
    return false;
  }
  if (normalized.geography?.region !== undefined &&
      normalized.geography.region.toLocaleUpperCase("en-US") !== "CT") {
    return false;
  }
  return true;
}

/**
 * The offline Connecticut adapter.
 *
 * Every operation refuses. That is the deliverable, not a stub: the slice is
 * authorized to build the contract, the query, the parser and the continuation
 * and explicitly NOT to reach the source, so an adapter that returned records
 * would mean a transport had been added. The refusals are distinct on purpose —
 * `SOURCE_UNAVAILABLE` for the organization operations records that the
 * operation exists and has no authorized transport, while `NOT_SUPPORTED` for
 * the person operation records requirement R-4: the Principals and Agents
 * datasets are excluded from this pilot by design, not pending a transport.
 *
 * It carries no member whose name or value could become a client, which is
 * what `assertNoLiveTransport` verifies, and `mayInvokeSource` returns false
 * for every capability in the layer regardless.
 */
export const US_CT_OFFLINE_ADAPTER: RegistryAdapter = Object.freeze({
  capability: ctFixtureCapability(),

  supports(criteria: RegistrySearchCriteria): boolean {
    return supportsCtCriteria(criteria);
  },

  async searchOrganizations(
    criteria: RegistrySearchCriteria,
    ctx: RegistryCallContext,
  ): Promise<RegistryOutcome<readonly NormalizedRegistryRecord[]>> {
    // Validated before refusing, so a malformed call is a contract error and
    // not masked by the refusal that follows it.
    validateCallContext(ctx);
    normalizeSearchCriteria(criteria);
    return refuseNoTransport<readonly NormalizedRegistryRecord[]>();
  },

  async getOrganization(
    identifier: NormalizedRegistryIdentifier,
    ctx: RegistryCallContext,
  ): Promise<RegistryOutcome<NormalizedRegistryRecord>> {
    validateCallContext(ctx);
    if (!identifier || identifier.registerCode !== "US_CT_STATE_REGISTER") {
      return Object.freeze({
        kind: "NOT_SUPPORTED" as const,
        code: "IDENTIFIER_NOT_FOR_THIS_REGISTER",
      });
    }
    return refuseNoTransport<NormalizedRegistryRecord>();
  },

  async getRegisteredPersons(
    identifier: NormalizedRegistryIdentifier,
    ctx: RegistryCallContext,
  ): Promise<RegistryOutcome<RegistryCollection<RegistryPersonRecord>>> {
    validateCallContext(ctx);
    void identifier;
    // Requirement R-4, enforced rather than documented: the Principals and
    // Agents datasets are not queried at all in an organization-only pilot.
    return Object.freeze({
      kind: "NOT_SUPPORTED" as const,
      code: CT_OFFLINE_REFUSAL_CODES.personPathExcluded,
    });
  },
});

/**
 * Representative search is not declared by the fixture capability, so the
 * adapter must not implement it. Exported as an explicit `false` so a test can
 * assert the absence rather than infer it.
 */
export function ctAdapterImplementsRepresentativeSearch(): boolean {
  return typeof (US_CT_OFFLINE_ADAPTER as {
    searchRepresentatives?: (
      criteria: RepresentativeSearchCriteria, ctx: RegistryCallContext,
    ) => unknown;
  }).searchRepresentatives === "function";
}

/** Re-exported so a caller handling plan refusals need not import two modules. */
export { CtPlanError };
