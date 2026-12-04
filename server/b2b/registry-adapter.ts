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
// This module performs no I/O and holds no state.
import { comparableText, isCanonicalInstant } from "./registry-canonical.ts";
import {
  type CapabilitySupport,
  type RegistryCapability,
} from "./registry-capability.ts";
import type { NormalizedRegistryIdentifier } from "./registry-identity.ts";
import type { RegistryCollection } from "./registry-field.ts";
import type {
  LegalRepresentativeRecord,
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

export interface RegistrySearchCriteria {
  readonly registryIdentifier?: string;
  readonly organizationName?: string;
  readonly entityTypes?: readonly string[];
  readonly maxResults: number;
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
  getLegalRepresentatives(
    identifier: NormalizedRegistryIdentifier,
    ctx: RegistryCallContext,
  ): Promise<RegistryOutcome<RegistryCollection<LegalRepresentativeRecord>>>;
  /** Present only when the capability declares byRepresentativeName. */
  searchRepresentatives?(
    criteria: RepresentativeSearchCriteria,
    ctx: RegistryCallContext,
  ): Promise<RegistryOutcome<RegistryCollection<LegalRepresentativeRecord>>>;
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
  for (const method of ["supports", "searchOrganizations", "getOrganization", "getLegalRepresentatives"] as const) {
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

export function normalizeSearchCriteria(input: RegistrySearchCriteria): RegistrySearchCriteria {
  if (!input || typeof input !== "object") throw new TypeError("Search criteria are required");
  const identifier = input.registryIdentifier === undefined
    ? undefined : comparableText(input.registryIdentifier, 64);
  const name = input.organizationName === undefined
    ? undefined : comparableText(input.organizationName, 200);
  if (identifier === null || name === null) {
    throw new TypeError("A supplied search criterion must be usable text");
  }
  if (identifier === undefined && name === undefined) {
    // A criteria-free search would be an enumeration request.
    throw new TypeError("A search must name an identifier or an organization name");
  }
  const entityTypes = input.entityTypes === undefined ? undefined : Object.freeze(
    [...input.entityTypes].map(type => {
      const text = comparableText(type, 32);
      if (text === null) throw new TypeError("An entity type filter must be usable text");
      return text;
    }),
  );
  if (!Number.isInteger(input.maxResults) || input.maxResults < 1) {
    throw new TypeError("maxResults must be a positive integer");
  }
  return Object.freeze({
    ...(identifier === undefined ? {} : { registryIdentifier: identifier }),
    ...(name === undefined ? {} : { organizationName: name }),
    ...(entityTypes === undefined ? {} : { entityTypes }),
    maxResults: Math.min(input.maxResults, MAX_SEARCH_RESULTS),
  });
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
