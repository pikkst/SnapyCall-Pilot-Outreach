// Slice 4 — the read-only adapter contract.
//
// Two Phase 2R corrections are implemented here.
//
// §16.2 correction 3 — an advertised capability must be invocable. The proposal
// declared `search.byPersonName` with no corresponding request field. Rather
// than delete a capability one register genuinely documents, this contract adds
// a typed `RepresentativeSearchCriteria` and a `searchRepresentatives`
// operation, and `assertAdapterMatchesCapability` refuses an adapter that
// declares the capability without implementing it — or implements it while
// declaring NOT_SUPPORTED.
//
// §16.2 correction 6 — `registerLeaseToken` is a TYPE here and nothing more.
// Possessing a token is not authorization. The eventual transport must issue,
// validate, fence and release leases server-side, keyed by register plus
// contract identity, because one register documents a limit of exactly one
// simultaneous query per contract partner. Phase 3a implements no leasing, no
// transport and no live call: `assertNoLiveTransport` exists so a later attempt
// to smuggle a fetch implementation into this layer fails a test.
//
// There is no `enrich()`, no free-text method and no write operation, so an
// adapter cannot become a general scraper by extension.
//
// AI99 Phase 3b-A amends ONE thing here: the discovery criteria contract.
//
// `RegistrySearchCriteria` gains four optional narrowing criteria
// (activity codes, geography, formation range, entity statuses) and an opaque
// adapter-issued `continuation`, because Phase 3a's exact-lookup-only shape
// could not express the one query that makes a state register a DISCOVERY
// source rather than a verification source. No second search contract is
// introduced and no existing valid lookup changes behaviour.
//
// The refusal Phase 3a put here is kept, not relaxed. It threw
// "A search must name an identifier or an organization name" with the comment
// "A criteria-free search would be an enumeration request". That reasoning is
// now stated as `isSelectiveCriteriaSet`: at least one bounded SELECTIVE
// criterion is required, and a set carrying only narrowing criteria — "every
// active LLC in the state formed since 2020" — is the same enumeration request
// with filters attached, so it is still refused.
//
// This module performs no I/O and holds no state.
import {
  canonicalDigest,
  comparableText,
  isCanonicalDate,
  isCanonicalInstant,
} from "./registry-canonical.ts";
import {
  type CapabilitySupport,
  type RegistryCapability,
} from "./registry-capability.ts";
import type { NormalizedRegistryIdentifier } from "./registry-identity.ts";
import type { RegistryCollection } from "./registry-field.ts";
import type {
  RegistryPersonRecord,
  NormalizedRegistryRecord,
} from "./registry-record.ts";

export type RegistryOutcome<T> =
  | { readonly kind: "FOUND"; readonly record: T }
  | { readonly kind: "NOT_FOUND"; readonly code: string }
  | { readonly kind: "ACCESS_DENIED"; readonly code: string }
  | { readonly kind: "RATE_LIMITED"; readonly retryAfterSeconds: number | null }
  | { readonly kind: "NOT_SUPPORTED"; readonly code: string }
  | { readonly kind: "SOURCE_UNAVAILABLE"; readonly code: string };

export const REGISTRY_OUTCOME_KINDS = Object.freeze([
  "FOUND", "NOT_FOUND", "ACCESS_DENIED", "RATE_LIMITED", "NOT_SUPPORTED", "SOURCE_UNAVAILABLE",
] as const);

/** Hard ceiling on one search, independent of what a caller asks for. */
export const MAX_SEARCH_RESULTS = 50;

/**
 * Phase 3b-A bounds on the discovery criteria added below.
 *
 * Each bound exists for one reason: a "filter" that may carry an unbounded
 * number of alternatives is not a filter. Twelve NAICS codes is a market
 * definition; twelve hundred is the register.
 */
export const MAX_ENTITY_TYPE_FILTERS = 12;
export const MAX_ACTIVITY_CODE_FILTERS = 12;
export const MAX_ENTITY_STATUS_FILTERS = 8;
/** Ten years. A wider formation window is not a filter, it is the register. */
export const MAX_FORMATION_RANGE_DAYS = 3660;
export const MAX_CONTINUATION_CHARS = 1024;

/** Geographic narrowing, in the accepted `PostalAddress` member names. */
export interface RegistryGeographyCriterion {
  /** First-level subdivision in the register's own vocabulary. */
  readonly region?: string;
  /** City or town. */
  readonly locality?: string;
  readonly postalCode?: string;
}

export interface RegistryFormationRangeCriterion {
  /**
   * Inclusive ISO calendar dates. BOTH bounds are required and the span is
   * bounded: an open-ended range is an enumeration request with a date
   * attached to it.
   */
  readonly from: string;
  readonly to: string;
}

/**
 * The discovery criteria contract.
 *
 * Phase 3a supported exact lookup only — identifier or organization name — and
 * `normalizeSearchCriteria` enforced that by refusing anything else. Phase 3b-A
 * extends the SAME contract with four optional narrowing criteria and an
 * adapter-issued continuation, so that a bounded market definition
 * (activity codes plus a locality) is expressible. There is deliberately no
 * second search contract: an adapter either speaks this one or speaks none.
 *
 * What did NOT change: a criteria-free search is still refused. The
 * precondition is now "at least one bounded selective criterion"
 * (`isSelectiveCriteriaSet`) rather than "an identifier or a name", and an
 * empty or wildcard-only set still fails it.
 */
export interface RegistrySearchCriteria {
  readonly registryIdentifier?: string;
  readonly organizationName?: string;
  readonly entityTypes?: readonly string[];
  /** Register-native activity classification codes. */
  readonly activityCodes?: readonly string[];
  readonly geography?: RegistryGeographyCriterion;
  readonly incorporatedBetween?: RegistryFormationRangeCriterion;
  /**
   * The register's own entity-status vocabulary. An adapter whose register
   * vocabulary is not established must REFUSE this criterion rather than guess
   * at values; `supports()` is where that refusal belongs.
   */
  readonly entityStatuses?: readonly string[];
  /**
   * Opaque and adapter-issued. A caller echoes back what an adapter handed it
   * and never constructs one: the adapter is what binds a cursor to the
   * criteria it was issued for.
   */
  readonly continuation?: string;
  readonly maxResults: number;
}

/**
 * The criteria that can carry a search on their own.
 *
 * A SELECTIVE criterion names a bounded slice of the register. A NARROWING
 * criterion only reduces a slice something else selected: `entityTypes`,
 * `entityStatuses`, `incorporatedBetween` and `geography.region` are all
 * narrowing, because "every active LLC in Connecticut formed since 2020" is an
 * enumeration of the register with four filters on it, not a search.
 *
 * `geography.region` is deliberately NOT selective while `geography.locality`
 * and `geography.postalCode` are: a state-wide region filter against a
 * single-state register selects nothing at all.
 */
export const SELECTIVE_CRITERION_NAMES = Object.freeze([
  "registryIdentifier",
  "organizationName",
  "activityCodes",
  "geography.locality",
  "geography.postalCode",
] as const);

export type SelectiveCriterionName = (typeof SELECTIVE_CRITERION_NAMES)[number];

export const NARROWING_CRITERION_NAMES = Object.freeze([
  "entityTypes", "entityStatuses", "incorporatedBetween", "geography.region",
] as const);

/** Which selective criteria a criteria set actually carries. */
export function selectiveCriteriaPresent(
  criteria: RegistrySearchCriteria,
): readonly SelectiveCriterionName[] {
  if (!criteria || typeof criteria !== "object") return Object.freeze([]);
  const present: SelectiveCriterionName[] = [];
  if (criteria.registryIdentifier !== undefined) present.push("registryIdentifier");
  if (criteria.organizationName !== undefined) present.push("organizationName");
  if (criteria.activityCodes !== undefined && criteria.activityCodes.length > 0) {
    present.push("activityCodes");
  }
  if (criteria.geography?.locality !== undefined) present.push("geography.locality");
  if (criteria.geography?.postalCode !== undefined) present.push("geography.postalCode");
  return Object.freeze(present);
}

/** The Phase 3b-A precondition, replacing "an identifier or a name". */
export function isSelectiveCriteriaSet(criteria: RegistrySearchCriteria): boolean {
  return selectiveCriteriaPresent(criteria).length > 0;
}

/**
 * The request contract behind `search.byRepresentativeName`.
 *
 * `organizationScope` is mandatory and not nullable: a representative search is
 * always scoped to an organization we already identified, so this operation
 * cannot be used to enumerate people across a register. That is the structural
 * form of the directive's "no bulk extraction of directory members" boundary.
 */
export interface RepresentativeSearchCriteria {
  readonly representativeName: string;
  readonly organizationScope: NormalizedRegistryIdentifier;
  readonly maxResults: number;
}

/**
 * Per-call context. Every field exists so a call is attributable to a tenant
 * and to an immutable approval, before any transport exists to use it.
 */
export interface RegistryCallContext {
  readonly workspaceId: string;
  readonly ownerId: string;
  /** The immutable approval envelope this call is drawn against. */
  readonly approvalId: string;
  /**
   * Serialization token. A type, not a permission: it is meaningful only once a
   * server-side issuer exists to fence it.
   */
  readonly registerLeaseToken: string;
  readonly observedAt: string;
  readonly signal: AbortSignal;
}

export interface RegistryAdapter {
  readonly capability: RegistryCapability;
  /** Pure and I/O-free: an unsupported request is refused without a call. */
  supports(criteria: RegistrySearchCriteria): boolean;
  searchOrganizations(
    criteria: RegistrySearchCriteria,
    ctx: RegistryCallContext,
  ): Promise<RegistryOutcome<readonly NormalizedRegistryRecord[]>>;
  getOrganization(
    identifier: NormalizedRegistryIdentifier,
    ctx: RegistryCallContext,
  ): Promise<RegistryOutcome<NormalizedRegistryRecord>>;
  getRegisteredPersons(
    identifier: NormalizedRegistryIdentifier,
    ctx: RegistryCallContext,
  ): Promise<RegistryOutcome<RegistryCollection<RegistryPersonRecord>>>;
  /** Present only when the capability declares byRepresentativeName. */
  searchRepresentatives?(
    criteria: RepresentativeSearchCriteria,
    ctx: RegistryCallContext,
  ): Promise<RegistryOutcome<RegistryCollection<RegistryPersonRecord>>>;
}

/** A capability that obliges the adapter to expose searchRepresentatives. */
export function declaresRepresentativeSearch(capability: RegistryCapability): boolean {
  const support: CapabilitySupport = capability.search.byRepresentativeName;
  return support === "SUPPORTED" || support === "CONDITIONAL";
}

/**
 * Whether a representative search may be invoked at all. UNKNOWN support fails
 * closed: an undocumented operation is not attempted to find out.
 */
export function mayInvokeRepresentativeSearch(capability: RegistryCapability): boolean {
  return capability.search.byRepresentativeName === "SUPPORTED";
}

/**
 * The §16.2 correction-3 consistency gate. An adapter whose declaration and
 * implementation disagree is rejected at construction, in either direction.
 */
export function assertAdapterMatchesCapability(adapter: RegistryAdapter): void {
  if (!adapter?.capability) throw new TypeError("An adapter must publish its capability");
  for (const method of ["supports", "searchOrganizations", "getOrganization", "getRegisteredPersons"] as const) {
    if (typeof adapter[method] !== "function") {
      throw new TypeError(`An adapter must implement ${method}`);
    }
  }
  const declared = declaresRepresentativeSearch(adapter.capability);
  const implemented = typeof adapter.searchRepresentatives === "function";
  if (declared && !implemented) {
    throw new TypeError("A declared representative search must be implemented");
  }
  if (!declared && implemented) {
    throw new TypeError("An undeclared representative search must not be implemented");
  }
}

/**
 * Phase 3a has no transport. This refuses any adapter carrying a member that
 * looks like one, so a live client cannot be added to this layer without the
 * separate authorization Phase 3b requires.
 */
export function assertNoLiveTransport(adapter: RegistryAdapter): void {
  const forbidden = ["fetch", "request", "client", "http", "agent", "baseurl", "apikey", "credential", "token", "transport"];
  for (const key of Object.keys(adapter ?? {})) {
    if (forbidden.some(name => key.toLocaleLowerCase("en-US").includes(name))) {
      throw new TypeError(`Phase 3a adapters carry no transport: remove ${key}`);
    }
  }
}

/**
 * Filter-value hygiene, applied to every caller-supplied criterion.
 *
 * This is defence in depth and NOT the primary injection control: the primary
 * control is that no caller ever supplies a query fragment, and that an
 * adapter's encoder emits every value as an escaped literal in a clause it
 * built itself. These rules exist so that a value which could only have come
 * from someone probing the query language is refused before it reaches an
 * encoder at all.
 *
 * Apostrophes, ampersands and parentheses are deliberately NOT refused in a
 * name or a locality: "Mary's Diner LLC" and "Smith & Jones (Holdings)" are
 * real organization names, and refusing them would break legitimate discovery
 * to guard against something the encoder already guards against.
 */
const WILDCARD_ONLY = /^[*%?_.\s-]+$/;
const WILDCARD_CHARACTER = /[*%?]/;
/** Characters no register value needs and every query language reads specially. */
const QUERY_HOSTILE = /["`;\\]|--|\/\*/;
/**
 * Code-shaped criteria: identifiers, activity codes and postal codes.
 *
 * Deliberately NOT applied to an entity type or an entity status. Those are the
 * register's own vocabulary, and "OÜ", "MTÜ" and "A/S" are real legal forms:
 * `normalizeEntityType` in the identity module preserves non-ASCII letters for
 * exactly that reason, so forcing them through an ASCII charset here would
 * refuse entity types the accepted identity contract accepts.
 */
const CODE_VALUE = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,63}$/;

function filterText(value: unknown, maxLength: number, label: string): string {
  const text = comparableText(value, maxLength);
  if (text === null) throw new TypeError(`${label} must be usable text`);
  if (WILDCARD_ONLY.test(text)) {
    throw new TypeError(`${label} must not be a wildcard-only filter`);
  }
  if (WILDCARD_CHARACTER.test(text)) {
    throw new TypeError(`${label} must not carry a wildcard`);
  }
  if (QUERY_HOSTILE.test(text)) {
    throw new TypeError(`${label} must not carry query syntax`);
  }
  return text;
}

function codeFilter(value: unknown, label: string, maxLength = 64): string {
  const text = filterText(value, maxLength, label);
  if (!CODE_VALUE.test(text)) throw new TypeError(`${label} must be a plain register code`);
  return text;
}

/**
 * A bounded, de-duplicated, SORTED filter list.
 *
 * Sorting is load-bearing rather than tidy: two callers naming the same set in
 * a different order must normalize to the same criteria, because a pagination
 * cursor is bound to the normalized criteria and would otherwise be rejected
 * on resume for a set that is in fact identical.
 */
function boundedFilterList(
  values: unknown,
  max: number,
  label: string,
  each: (value: unknown) => string,
): readonly string[] {
  if (!Array.isArray(values)) throw new TypeError(`${label} must be a list`);
  if (values.length === 0) {
    // An empty list is not "no filter": it is a filter that matches nothing,
    // supplied where the caller meant to omit the criterion.
    throw new TypeError(`${label} must not be an empty list`);
  }
  if (values.length > max) {
    throw new TypeError(`${label} must not carry more than ${max} values`);
  }
  const mapped = values.map(each);
  const distinct = new Set(mapped);
  if (distinct.size !== mapped.length) {
    throw new TypeError(`${label} must not repeat a value`);
  }
  return Object.freeze([...distinct].sort());
}

function normalizeGeography(
  input: RegistryGeographyCriterion | undefined,
): RegistryGeographyCriterion | undefined {
  if (input === undefined) return undefined;
  if (!input || typeof input !== "object") {
    throw new TypeError("A geography criterion must be an object");
  }
  const region = input.region === undefined
    ? undefined : codeFilter(input.region, "A geography region", 120);
  const locality = input.locality === undefined
    ? undefined : filterText(input.locality, 120, "A geography locality");
  const postalCode = input.postalCode === undefined
    ? undefined : codeFilter(input.postalCode, "A geography postal code", 32);
  if (region === undefined && locality === undefined && postalCode === undefined) {
    throw new TypeError("A geography criterion must name a region, locality or postal code");
  }
  return Object.freeze({
    ...(region === undefined ? {} : { region }),
    ...(locality === undefined ? {} : { locality }),
    ...(postalCode === undefined ? {} : { postalCode }),
  });
}

function normalizeFormationRange(
  input: RegistryFormationRangeCriterion | undefined,
): RegistryFormationRangeCriterion | undefined {
  if (input === undefined) return undefined;
  if (!input || typeof input !== "object") {
    throw new TypeError("A formation range must be an object");
  }
  const { from, to } = input;
  if (!isCanonicalDate(from) || !isCanonicalDate(to)) {
    // Both bounds required, so an open-ended range cannot become enumeration.
    throw new TypeError("A formation range requires two canonical calendar dates");
  }
  if (from > to) {
    throw new TypeError("A formation range must not end before it begins");
  }
  const spanDays = Math.round(
    (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86_400_000,
  );
  if (spanDays > MAX_FORMATION_RANGE_DAYS) {
    throw new TypeError(
      `A formation range must not span more than ${MAX_FORMATION_RANGE_DAYS} days`,
    );
  }
  return Object.freeze({ from, to });
}

/**
 * Normalize and bound a discovery criteria set.
 *
 * The Phase 3a refusal survives in a generalized form. Phase 3a threw
 * "A search must name an identifier or an organization name" because those
 * were the only two criteria that existed. Phase 3b-A keeps the refusal and
 * restates it as "at least one bounded selective criterion", so that a
 * market definition qualifies and an empty, wildcard-only or purely narrowing
 * criteria set still does not.
 */
export function normalizeSearchCriteria(input: RegistrySearchCriteria): RegistrySearchCriteria {
  if (!input || typeof input !== "object") throw new TypeError("Search criteria are required");

  const identifier = input.registryIdentifier === undefined
    ? undefined : codeFilter(input.registryIdentifier, "A registry identifier", 64);
  const name = input.organizationName === undefined
    ? undefined : filterText(input.organizationName, 200, "An organization name");

  const entityTypes = input.entityTypes === undefined ? undefined : boundedFilterList(
    input.entityTypes, MAX_ENTITY_TYPE_FILTERS, "An entity type filter",
    type => filterText(type, 32, "An entity type filter"),
  );
  const activityCodes = input.activityCodes === undefined ? undefined : boundedFilterList(
    input.activityCodes, MAX_ACTIVITY_CODE_FILTERS, "An activity code filter",
    code => codeFilter(code, "An activity code filter", 32),
  );
  const entityStatuses = input.entityStatuses === undefined ? undefined : boundedFilterList(
    input.entityStatuses, MAX_ENTITY_STATUS_FILTERS, "An entity status filter",
    status => filterText(status, 32, "An entity status filter"),
  );

  const geography = normalizeGeography(input.geography);
  const incorporatedBetween = normalizeFormationRange(input.incorporatedBetween);

  let continuation: string | undefined;
  if (input.continuation !== undefined) {
    const text = comparableText(input.continuation, MAX_CONTINUATION_CHARS);
    if (text === null || !/^[A-Za-z0-9_-]{16,}$/.test(text)) {
      // Opaque and adapter-issued: the shape check refuses a hand-written one
      // early, and the adapter's own binding check refuses a forged one.
      throw new TypeError("A continuation must be an opaque adapter-issued token");
    }
    continuation = text;
  }

  if (!Number.isInteger(input.maxResults) || input.maxResults < 1) {
    throw new TypeError("maxResults must be a positive integer");
  }

  const normalized: RegistrySearchCriteria = Object.freeze({
    ...(identifier === undefined ? {} : { registryIdentifier: identifier }),
    ...(name === undefined ? {} : { organizationName: name }),
    ...(entityTypes === undefined ? {} : { entityTypes }),
    ...(activityCodes === undefined ? {} : { activityCodes }),
    ...(geography === undefined ? {} : { geography }),
    ...(incorporatedBetween === undefined ? {} : { incorporatedBetween }),
    ...(entityStatuses === undefined ? {} : { entityStatuses }),
    ...(continuation === undefined ? {} : { continuation }),
    maxResults: Math.min(input.maxResults, MAX_SEARCH_RESULTS),
  });

  if (!isSelectiveCriteriaSet(normalized)) {
    // Phase 3a's "a criteria-free search would be an enumeration request",
    // generalized: a set of narrowing criteria with nothing selective is the
    // same enumeration request with filters attached to it.
    throw new TypeError("A search must name at least one bounded selective criterion");
  }
  return normalized;
}

/**
 * The canonical criteria digest a pagination cursor is bound to.
 *
 * Taken over the NORMALIZED criteria and deliberately NOT over `continuation`
 * or `maxResults`: a cursor must stay valid across the pages of one search
 * while refusing to be replayed against a different one.
 */
export const SEARCH_CRITERIA_DIGEST_DOMAIN = "b2b.registry.search-criteria";

export function searchCriteriaDigest(criteria: RegistrySearchCriteria): string {
  const normalized = normalizeSearchCriteria(criteria);
  return canonicalDigest(SEARCH_CRITERIA_DIGEST_DOMAIN, [
    normalized.registryIdentifier ?? null,
    normalized.organizationName ?? null,
    normalized.entityTypes === undefined ? null : normalized.entityTypes.join("\u0000"),
    normalized.activityCodes === undefined ? null : normalized.activityCodes.join("\u0000"),
    normalized.geography?.region ?? null,
    normalized.geography?.locality ?? null,
    normalized.geography?.postalCode ?? null,
    normalized.incorporatedBetween?.from ?? null,
    normalized.incorporatedBetween?.to ?? null,
    normalized.entityStatuses === undefined ? null : normalized.entityStatuses.join("\u0000"),
  ]);
}

export function normalizeRepresentativeSearchCriteria(
  input: RepresentativeSearchCriteria,
): RepresentativeSearchCriteria {
  if (!input || typeof input !== "object") {
    throw new TypeError("Representative search criteria are required");
  }
  const representativeName = comparableText(input.representativeName, 200);
  if (representativeName === null) {
    throw new TypeError("A representative search requires a usable person name");
  }
  const scope = input.organizationScope;
  if (!scope || typeof scope !== "object" ||
      typeof scope.registerCode !== "string" || typeof scope.normalizedIdentifier !== "string" ||
      !scope.normalizedIdentifier) {
    // Without an organization scope this would be a people-enumeration request.
    throw new TypeError("A representative search must be scoped to one identified organization");
  }
  if (!Number.isInteger(input.maxResults) || input.maxResults < 1) {
    throw new TypeError("maxResults must be a positive integer");
  }
  return Object.freeze({
    representativeName,
    organizationScope: scope,
    maxResults: Math.min(input.maxResults, MAX_SEARCH_RESULTS),
  });
}

export function validateCallContext(ctx: RegistryCallContext): RegistryCallContext {
  if (!ctx || typeof ctx !== "object") throw new TypeError("A registry call context is required");
  for (const key of ["workspaceId", "ownerId", "approvalId", "registerLeaseToken"] as const) {
    const text = comparableText(ctx[key], 128);
    if (text === null) throw new TypeError(`A registry call context requires ${key}`);
  }
  if (!isCanonicalInstant(ctx.observedAt)) {
    throw new TypeError("A registry call context requires a canonical observedAt");
  }
  if (!ctx.signal || typeof ctx.signal.aborted !== "boolean") {
    throw new TypeError("A registry call context requires an AbortSignal");
  }
  return ctx;
}

/**
 * The lease trust boundary, written down where the type lives.
 *
 * A lease token in a call context proves only that a caller supplied a string.
 * Before any live call is made, the transport must: issue the lease
 * server-side; key it by register plus contract identity; enforce the
 * register's documented concurrency limit; fence it so a stale holder cannot
 * act; and release it on completion, failure and abort alike.
 */
export const REGISTER_LEASE_TRUST_BOUNDARY = Object.freeze({
  issuedBy: "SERVER_SIDE_ONLY",
  keyedBy: "REGISTER_PLUS_CONTRACT_IDENTITY",
  fencingRequired: true,
  implementedInPhase3a: false,
  note: "Phase 3a defines the type only. Live leasing, fencing and release require Phase 3b " +
    "authorization and a transport that does not exist yet.",
});
