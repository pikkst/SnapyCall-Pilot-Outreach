// AI99 Phase 3b-A — the Connecticut slice added no live execution path.
//
// The layer-wide scan in b2b-offline-isolation.test.js already covers every
// module here for network, filesystem, database, provider and sending edges.
// This file asserts the Connecticut-specific boundaries that a source scan
// cannot see: that the fifty-state catalogue is untouched, that the fixture
// capability is unreachable from production lookups, and that every adapter
// operation refuses.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  US_STATE_CAPABILITIES,
  US_STATE_COUNT,
  findUsStateCapability,
  unassessedUsStates,
} from "../server/b2b/registry-us-state-catalogue.ts";
import {
  REGISTRY_CAPABILITY_CATALOGUE,
  findCapability,
} from "../server/b2b/registry-capability-catalogue.ts";
import {
  isAssessed,
  liveAccessDocumentedAsPermitted,
  mayInvokeSource,
} from "../server/b2b/registry-capability.ts";
import {
  CT_FIXTURE_CAPABILITY_DISPATCHABLE,
  US_CT_BUSINESS_MASTER_PROJECTED,
  ctFixtureCapability,
} from "../server/b2b/registry-ct-fixture-capability.ts";
import {
  CT_OFFLINE_REFUSAL_CODES,
  US_CT_OFFLINE_ADAPTER,
  ctAdapterImplementsRepresentativeSearch,
} from "../server/b2b/registry-ct-discovery.ts";
import {
  assertAdapterMatchesCapability,
  assertNoLiveTransport,
  declaresRepresentativeSearch,
  mayInvokeRepresentativeSearch,
} from "../server/b2b/registry-adapter.ts";
import { normalizeUsStateIdentity } from "../server/b2b/registry-identity.ts";
import { ctFixtureCriteria } from "./helpers/b2b-ct-fixtures.js";

const B2B_DIR = fileURLToPath(new URL("../server/b2b/", import.meta.url));

const ctModules = () => readdirSync(B2B_DIR)
  .filter(name => name.startsWith("registry-ct-"))
  .sort()
  .map(name => ({ name, source: readFileSync(path.join(B2B_DIR, name), "utf8") }));

const ctx = () => ({
  workspaceId: "ws-fixture",
  ownerId: "owner-fixture",
  approvalId: "approval-fixture",
  registerLeaseToken: "lease-fixture",
  observedAt: "2026-06-01T12:00:00.000Z",
  signal: new AbortController().signal,
});

test("AI99 #3bA isolation: the Connecticut slice is five modules and no more", () => {
  assert.deepEqual(ctModules().map(entry => entry.name), [
    "registry-ct-dataset.ts",
    "registry-ct-discovery.ts",
    "registry-ct-fixture-capability.ts",
    "registry-ct-parse.ts",
    "registry-ct-query.ts",
  ]);
});

test("AI99 #3bA isolation: no Connecticut module can issue a request", () => {
  // The layer-wide test forbids the import and call forms. This adds the names
  // a transport for THIS source would have to use, so adding one fails here
  // even if it were written without importing anything.
  const forbidden = [
    "data.ct.gov/api", "socrata", "app_token", "x-app-token", "$$app_token",
    "setheader", "getaddrinfo", "dns.", "net.", "tls.", "websocket",
    "crawl-delay", "useragent", "user-agent",
  ];
  for (const { name, source } of ctModules()) {
    const codeLines = source.split("\n")
      .map(line => line.trim())
      .filter(line => line.length > 0 && !line.startsWith("//") && !line.startsWith("*") &&
        !line.startsWith("/*") && !line.startsWith("*/"));
    for (const line of codeLines) {
      const lowered = line.toLowerCase();
      for (const term of forbidden) {
        assert.equal(lowered.includes(term), false, `${name} must not reference ${term}: ${line}`);
      }
    }
  }
});

test("AI99 #3bA isolation: the fifty-state catalogue is untouched", () => {
  // Connecticut is not promoted. A production lookup by state still returns the
  // NOT_ASSESSED row, which is the whole point of keeping the descriptor out of
  // the catalogue.
  assert.equal(US_STATE_CAPABILITIES.length, US_STATE_COUNT);
  assert.equal(unassessedUsStates().length, US_STATE_COUNT);
  const ct = findUsStateCapability("CT");
  assert.ok(ct);
  assert.equal(ct.coverage, "NOT_ASSESSED");
  assert.equal(isAssessed(ct), false);
  assert.notEqual(ct.capabilityVersion, US_CT_BUSINESS_MASTER_PROJECTED.capabilityVersion);
  assert.equal(ct.officialSourceUrl, null);
  assert.deepEqual(ct.fields, {});

  // And the fixture descriptor is absent from the shared capability catalogue.
  for (const entry of REGISTRY_CAPABILITY_CATALOGUE) {
    assert.notEqual(entry.capabilityVersion, US_CT_BUSINESS_MASTER_PROJECTED.capabilityVersion);
  }
  assert.equal(
    REGISTRY_CAPABILITY_CATALOGUE.some(entry => entry.coverage !== "NOT_ASSESSED" &&
      entry.jurisdiction === "US-CT"),
    false,
  );
  // The catalogue lookup a dispatcher would use returns the NOT_ASSESSED row,
  // even though the fixture descriptor shares its register code and channel.
  const looked = findCapability("US_CT_STATE_REGISTER", "UNKNOWN");
  assert.ok(looked);
  assert.equal(looked.coverage, "NOT_ASSESSED");
  assert.equal(looked.capabilityVersion, ct.capabilityVersion);
});

test("AI99 #3bA isolation: the fixture capability is non-dispatchable", () => {
  const capability = ctFixtureCapability();
  assert.equal(CT_FIXTURE_CAPABILITY_DISPATCHABLE, false);
  // The global gate: nothing in this layer may invoke a source, whatever a
  // capability says.
  assert.equal(mayInvokeSource(capability), false);
  // And this capability would fail the documented-permission test anyway.
  assert.equal(liveAccessDocumentedAsPermitted(capability), false);
  assert.equal(capability.access.automatedAccessPermitted, "UNKNOWN");
  assert.equal(capability.access.automatedAccessSourceUrl, null);
  assert.equal(capability.access.contractRequired, "UNKNOWN");
  assert.equal(capability.access.credentialKind, "UNKNOWN");
  // No price is recorded as zero: no official source states that access is free.
  assert.equal(capability.access.monetaryCostCentsPerCall, null);
  assert.equal(capability.licence.marketingReusePermitted, "UNKNOWN");
  assert.equal(capability.licence.bulkUseRestricted, "UNKNOWN");
  // Coverage never claims a built or live adapter.
  assert.equal(capability.coverage, "DOCUMENTATION_VERIFIED");
  // Gap G-8 is a CTO decision, so the channel stays UNKNOWN.
  assert.equal(capability.channel, "UNKNOWN");
  // Requirement R-1's unsatisfied state: no entity type is claimed.
  assert.deepEqual(capability.supportedEntityTypes, []);
  // The limitations say in the capability itself that it is non-dispatchable.
  assert.ok(capability.coverageLimitations.some(note => note.includes("NON-DISPATCHABLE")));
  assert.ok(capability.coverageLimitations.some(note => note.includes("PD_GATE_02")));
});

test("AI99 #3bA isolation: every adapter operation refuses", async () => {
  // The adapter satisfies the accepted Phase 3a contract and carries no
  // transport, in either direction the contract checks.
  assert.doesNotThrow(() => assertAdapterMatchesCapability(US_CT_OFFLINE_ADAPTER));
  assert.doesNotThrow(() => assertNoLiveTransport(US_CT_OFFLINE_ADAPTER));
  // Representative search is not declared, so it must not be implemented.
  assert.equal(declaresRepresentativeSearch(US_CT_OFFLINE_ADAPTER.capability), false);
  assert.equal(mayInvokeRepresentativeSearch(US_CT_OFFLINE_ADAPTER.capability), false);
  assert.equal(ctAdapterImplementsRepresentativeSearch(), false);

  const identity = normalizeUsStateIdentity({
    state: "CT", entityType: "FIXTURE_LLC", sourceIdentifier: "C1000001",
  });
  assert.equal(identity.ok, true);

  const search = await US_CT_OFFLINE_ADAPTER.searchOrganizations(ctFixtureCriteria(), ctx());
  assert.equal(search.kind, "SOURCE_UNAVAILABLE");
  assert.equal(search.code, CT_OFFLINE_REFUSAL_CODES.noTransport);

  const organization = await US_CT_OFFLINE_ADAPTER.getOrganization(identity.identity, ctx());
  assert.equal(organization.kind, "SOURCE_UNAVAILABLE");
  assert.equal(organization.code, CT_OFFLINE_REFUSAL_CODES.noTransport);

  // Requirement R-4 is a distinct refusal: the person path is excluded by
  // design, not pending a transport.
  const persons = await US_CT_OFFLINE_ADAPTER.getRegisteredPersons(identity.identity, ctx());
  assert.equal(persons.kind, "NOT_SUPPORTED");
  assert.equal(persons.code, CT_OFFLINE_REFUSAL_CODES.personPathExcluded);

  // An identifier from another register is refused before anything else.
  const other = normalizeUsStateIdentity({
    state: "NY", entityType: "LLC", sourceIdentifier: "N1000001",
  });
  const foreign = await US_CT_OFFLINE_ADAPTER.getOrganization(other.identity, ctx());
  assert.equal(foreign.code, "IDENTIFIER_NOT_FOR_THIS_REGISTER");

  // A malformed call context is a contract error, not masked by the refusal.
  for (const broken of [
    null, {}, { ...ctx(), observedAt: "2026-06-01" }, { ...ctx(), signal: null },
    { ...ctx(), approvalId: "" },
  ]) {
    await assert.rejects(
      () => US_CT_OFFLINE_ADAPTER.searchOrganizations(ctFixtureCriteria(), broken),
      /registry call context/,
    );
  }
});

test("AI99 #3bA isolation: supports() answers for the real register", () => {
  // Pure and I/O-free, and it answers about the REGISTER rather than about the
  // fixtures: the entity-type and status value domains are UNKNOWN, so a filter
  // cannot be written against them and the honest answer is no. That is not a
  // contradiction of the planner accepting them against a FIXTURE_ONLY
  // vocabulary — it is the difference between the two questions.
  assert.equal(US_CT_OFFLINE_ADAPTER.supports(ctFixtureCriteria()), true);
  assert.equal(
    US_CT_OFFLINE_ADAPTER.supports({ registryIdentifier: "C1000001", maxResults: 1 }), true,
  );
  assert.equal(
    US_CT_OFFLINE_ADAPTER.supports(ctFixtureCriteria({ entityTypes: ["FIXTURE_LLC"] })), false,
  );
  assert.equal(
    US_CT_OFFLINE_ADAPTER.supports(ctFixtureCriteria({ entityStatuses: ["FIXTURE_ACTIVE"] })), false,
  );
  assert.equal(
    US_CT_OFFLINE_ADAPTER.supports(ctFixtureCriteria({
      geography: { region: "NY", locality: "Fixture City" },
    })), false,
  );
  // An unusable criteria set is refused without a call and without throwing.
  for (const bad of [null, {}, { maxResults: 5 }, { organizationName: "*", maxResults: 5 }]) {
    assert.equal(US_CT_OFFLINE_ADAPTER.supports(bad), false);
  }
});
