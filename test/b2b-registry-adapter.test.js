// AI99 Phase 3a — adapter contract: §16.2 correction 3 (an advertised capability
// must be invocable) and correction 6 (the lease is a type, not authorization).
import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_SEARCH_RESULTS,
  REGISTRY_OUTCOME_KINDS,
  REGISTER_LEASE_TRUST_BOUNDARY,
  assertAdapterMatchesCapability,
  assertNoLiveTransport,
  declaresRepresentativeSearch,
  mayInvokeRepresentativeSearch,
  normalizeRepresentativeSearchCriteria,
  normalizeSearchCriteria,
  validateCallContext,
} from "../server/b2b/registry-adapter.ts";
import {
  EE_ARIREGISTER_OPEN_DATA,
  EE_ARIREGISTER_REST,
  UK_COMPANIES_HOUSE_REST,
} from "../server/b2b/registry-capability-catalogue.ts";
import { EE_IDENTITY } from "./helpers/b2b-registry-fixtures.js";

/** A contract-only adapter: no transport, every operation refuses by default. */
function stubAdapter(capability, { withRepresentativeSearch = false, extra = {} } = {}) {
  const refuse = async () => ({ kind: "NOT_SUPPORTED", code: "PHASE_3A_NO_TRANSPORT" });
  return {
    capability,
    supports: () => false,
    searchOrganizations: refuse,
    getOrganization: refuse,
    getRegisteredPersons: refuse,
    ...(withRepresentativeSearch ? { searchRepresentatives: refuse } : {}),
    ...extra,
  };
}

test("AI99 #3a adapter: the outcome union has no success-by-default member", () => {
  assert.deepEqual([...REGISTRY_OUTCOME_KINDS], [
    "FOUND", "NOT_FOUND", "ACCESS_DENIED", "RATE_LIMITED", "NOT_SUPPORTED", "SOURCE_UNAVAILABLE",
  ]);
});

test("AI99 #3a correction3: a declared representative search must be implemented", () => {
  // Estonia documents a person-level representation-rights query.
  assert.equal(declaresRepresentativeSearch(EE_ARIREGISTER_REST), true);
  assert.equal(mayInvokeRepresentativeSearch(EE_ARIREGISTER_REST), true);
  assertAdapterMatchesCapability(stubAdapter(EE_ARIREGISTER_REST, { withRepresentativeSearch: true }));
  assert.throws(
    () => assertAdapterMatchesCapability(stubAdapter(EE_ARIREGISTER_REST)),
    /declared representative search must be implemented/,
  );
});

test("AI99 #3a correction3: an undeclared representative search must not exist", () => {
  // The open-data channel exposes no person-search interface.
  assert.equal(declaresRepresentativeSearch(EE_ARIREGISTER_OPEN_DATA), false);
  assert.equal(mayInvokeRepresentativeSearch(EE_ARIREGISTER_OPEN_DATA), false);
  assertAdapterMatchesCapability(stubAdapter(EE_ARIREGISTER_OPEN_DATA));
  assert.throws(
    () => assertAdapterMatchesCapability(
      stubAdapter(EE_ARIREGISTER_OPEN_DATA, { withRepresentativeSearch: true }),
    ),
    /undeclared representative search must not be implemented/,
  );
});

test("AI99 #3a correction3: UNKNOWN support is neither invocable nor implementable", () => {
  // The UK register's person-search support was not established.
  assert.equal(UK_COMPANIES_HOUSE_REST.search.byRepresentativeName, "UNKNOWN");
  assert.equal(declaresRepresentativeSearch(UK_COMPANIES_HOUSE_REST), false);
  assert.equal(mayInvokeRepresentativeSearch(UK_COMPANIES_HOUSE_REST), false);
  assert.throws(
    () => assertAdapterMatchesCapability(
      stubAdapter(UK_COMPANIES_HOUSE_REST, { withRepresentativeSearch: true }),
    ),
    /undeclared representative search/,
  );
});

test("AI99 #3a adapter: every required operation must be present", () => {
  for (const method of ["supports", "searchOrganizations", "getOrganization", "getRegisteredPersons"]) {
    const adapter = stubAdapter(EE_ARIREGISTER_OPEN_DATA);
    delete adapter[method];
    assert.throws(() => assertAdapterMatchesCapability(adapter), new RegExp(`implement ${method}`));
  }
  assert.throws(() => assertAdapterMatchesCapability({}), /must publish its capability/);
});

test("AI99 #3a adapter: there is no enrich, no free-text and no write operation", () => {
  const adapter = stubAdapter(EE_ARIREGISTER_OPEN_DATA);
  for (const forbidden of ["enrich", "query", "scrape", "save", "write", "accept"]) {
    assert.equal(forbidden in adapter, false, `${forbidden} must not exist on an adapter`);
  }
});

test("AI99 #3a adapter: a transport-looking member is refused in this phase", () => {
  assertNoLiveTransport(stubAdapter(EE_ARIREGISTER_OPEN_DATA));
  for (const key of ["fetch", "httpClient", "baseUrl", "apiKey", "credentials", "requestAgent"]) {
    assert.throws(
      () => assertNoLiveTransport(stubAdapter(EE_ARIREGISTER_OPEN_DATA, { extra: { [key]: () => {} } })),
      /carry no transport/,
      `${key} must be refused`,
    );
  }
});

test("AI99 #3a adapter: a search must name something and is clamped", () => {
  assert.deepEqual(normalizeSearchCriteria({ registryIdentifier: " 11000001 ", maxResults: 5 }), {
    registryIdentifier: "11000001", maxResults: 5,
  });
  assert.equal(
    normalizeSearchCriteria({ organizationName: "Fixture", maxResults: 10_000 }).maxResults,
    MAX_SEARCH_RESULTS,
  );
  assert.deepEqual(
    normalizeSearchCriteria({ organizationName: "Fixture", entityTypes: [" OÜ "], maxResults: 1 }).entityTypes,
    ["OÜ"],
  );
  // A criteria-free search would be an enumeration request. Phase 3b-A keeps
  // that refusal and restates it as "at least one bounded selective
  // criterion" (directive §4, gap G-6), so the message changed and the
  // behaviour did not: both of these are still refused, and an entity-type
  // filter is still not a search on its own.
  assert.throws(() => normalizeSearchCriteria({ maxResults: 5 }), /bounded selective criterion/);
  assert.throws(() => normalizeSearchCriteria({ entityTypes: ["OÜ"], maxResults: 5 }), /bounded selective criterion/);
  assert.throws(() => normalizeSearchCriteria({ organizationName: "<b>x</b>", maxResults: 5 }), /usable text/);
  assert.throws(() => normalizeSearchCriteria({ organizationName: "Fixture", maxResults: 0 }), /positive integer/);
  assert.throws(() => normalizeSearchCriteria({ organizationName: "Fixture", maxResults: 1.5 }), /positive integer/);
  assert.throws(() => normalizeSearchCriteria(null), /Search criteria are required/);
});

test("AI99 #3a correction3: a representative search is always scoped to one organization", () => {
  const criteria = normalizeRepresentativeSearchCriteria({
    representativeName: "  Fixture Esindaja ",
    organizationScope: EE_IDENTITY,
    maxResults: 5,
  });
  assert.equal(criteria.representativeName, "Fixture Esindaja");
  assert.equal(criteria.organizationScope, EE_IDENTITY);

  // Without an organization scope this would enumerate people across a
  // register, which the directive forbids structurally, not by restraint.
  assert.throws(
    () => normalizeRepresentativeSearchCriteria({ representativeName: "Fixture Esindaja", maxResults: 5 }),
    /scoped to one identified organization/,
  );
  assert.throws(
    () => normalizeRepresentativeSearchCriteria({
      representativeName: "Fixture Esindaja",
      organizationScope: { registerCode: "EE_ARIREGISTER", normalizedIdentifier: "" },
      maxResults: 5,
    }),
    /scoped to one identified organization/,
  );
  assert.throws(
    () => normalizeRepresentativeSearchCriteria({
      representativeName: "", organizationScope: EE_IDENTITY, maxResults: 5,
    }),
    /usable person name/,
  );
  assert.equal(
    normalizeRepresentativeSearchCriteria({
      representativeName: "Fixture Esindaja", organizationScope: EE_IDENTITY, maxResults: 999,
    }).maxResults,
    MAX_SEARCH_RESULTS,
  );
});

test("AI99 #3a adapter: a call context is tenant-scoped and approval-bound", () => {
  const ctx = {
    workspaceId: "ws_fixture", ownerId: "owner_fixture", approvalId: "approval_fixture",
    registerLeaseToken: "lease_fixture", observedAt: "2026-06-01T12:00:00.000Z",
    signal: new AbortController().signal,
  };
  assert.equal(validateCallContext(ctx), ctx);
  for (const key of ["workspaceId", "ownerId", "approvalId", "registerLeaseToken"]) {
    assert.throws(
      () => validateCallContext({ ...ctx, [key]: "" }),
      new RegExp(`requires ${key}`),
    );
  }
  assert.throws(() => validateCallContext({ ...ctx, observedAt: "2026-06-01" }), /canonical observedAt/);
  assert.throws(() => validateCallContext({ ...ctx, signal: null }), /AbortSignal/);
  assert.throws(() => validateCallContext(null), /call context is required/);
});

test("AI99 #3a correction6: the lease is a type and states its trust boundary", () => {
  assert.equal(REGISTER_LEASE_TRUST_BOUNDARY.issuedBy, "SERVER_SIDE_ONLY");
  assert.equal(REGISTER_LEASE_TRUST_BOUNDARY.keyedBy, "REGISTER_PLUS_CONTRACT_IDENTITY");
  assert.equal(REGISTER_LEASE_TRUST_BOUNDARY.fencingRequired, true);
  // Nothing in this phase implements leasing, and the record says so.
  assert.equal(REGISTER_LEASE_TRUST_BOUNDARY.implementedInPhase3a, false);
  assert.ok(Object.isFrozen(REGISTER_LEASE_TRUST_BOUNDARY));
  // A token in a context is not permission: validation checks shape only, and
  // the register's own concurrency limit lives in the capability.
  assert.equal(EE_ARIREGISTER_REST.access.maxConcurrentRequests, 1);
});
