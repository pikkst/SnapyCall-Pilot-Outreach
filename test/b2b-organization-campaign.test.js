// AI99 B2B workspace — the campaign contract, offline.
//
// No network, no database: the transaction is a fake whose calls are recorded,
// so every branch of the idempotency, lease, fencing and projection logic is
// driven deterministically. The real-PostgreSQL behaviour — the unique keys,
// the CHECK constraints, the cascade — is proved separately in
// b2b-organization-persistence.postgres.integration.test.js.
//
// The directive's required test list, and where each is covered here:
//   campaign idempotency ........... "an identical request is the same campaign"
//   ambiguous retries .............. "an ambiguous attempt is never replayed silently"
//   duplicate observations ......... "the same organization cannot be stored twice"
//   tenant isolation ............... "a campaign is claimed only under its own tenant"
//   revoked membership ............. covered at the run layer and in the route contract
//   workspace switching ............ "every projection names the workspace it answers for"
import test from "node:test";
import assert from "node:assert/strict";
import {
  B2B_CAMPAIGN_STATUSES,
  B2B_FUNNEL_KEYS,
  B2B_REASON_CODES,
  B2B_SLICE_VERSION,
  B2B_SOURCE,
  B2B_TERMINAL_STATUSES,
  B2bCampaignRequestError,
  MAX_B2B_RUN_ATTEMPTS,
  MAX_B2B_SLICE_ORGANIZATIONS,
  abandonB2bCampaignRun,
  b2bObservationRow,
  b2bRunStatus,
  b2bSourceCoverage,
  boundedFunnel,
  boundedReasonCounts,
  claimB2bCampaignRun,
  commitB2bCampaignRun,
  createOrFindB2bCampaign,
  matchesB2bCampaignRequest,
  normalizeB2bCampaignRequest,
  publicB2bCampaign,
  publicB2bOrganization,
} from "../server/b2b-organization-campaign.js";
import {
  ORGANIZATION_DISCOVERY_VERSION,
  discoverOrganizations,
} from "../server/b2b-organization-discovery.js";
import { heldLeaseCount } from "../server/b2b-registry-transport.js";
import { US_SEC_EDGAR_REST } from "../server/b2b/registry-capability-catalogue.ts";
import { organizationQueryPredicate, normalizeOrganizationQuery }
  from "../server/b2b/registry-organization-query.ts";
import {
  edgarIndexPayload,
  edgarSubmissionsPayload,
  leasedEdgarContext,
  stubTransport,
} from "./helpers/b2b-edgar-fixtures.js";

const WORKSPACE = "cb2bworkspace00001";
const OWNER = "cb2bowner00000001";
const CAMPAIGN = "cb2bcampaign00001";

const request = (overrides = {}) => normalizeB2bCampaignRequest({
  query: "Fixture Holdings", idempotencyKey: "b2b-idem-0001", ...overrides,
});

/** One real qualified organization, produced by the real pipeline over a stub. */
async function qualifiedEntries({ names = ["Fixture Holdings Incorporated"] } = {}) {
  const documents = { "/files/company_tickers.json": edgarIndexPayload(
    names.map((title, index) => ({
      cik_str: 9999000001 + index, ticker: "FIX" + index, title,
    })),
  ) };
  names.forEach((name, index) => {
    const cik = String(9999000001 + index).padStart(10, "0");
    documents[`/submissions/CIK${cik}.json`] =
      edgarSubmissionsPayload({ cik: String(9999000001 + index), name });
  });
  const stub = stubTransport({ documents });
  let clock = 1_000_000;
  const { ctx } = leasedEdgarContext(US_SEC_EDGAR_REST);
  const result = await discoverOrganizations({
    ctx,
    capability: US_SEC_EDGAR_REST,
    maxOrganizations: names.length,
    selectsCandidate: organizationQueryPredicate(
      normalizeOrganizationQuery("fixture").query,
    ),
    transportOptions: {
      resolve: stub.resolve, request: stub.request,
      now: () => clock, sleep: async ms => { clock += ms; },
    },
  });
  assert.equal(result.ok, true, result.failure ?? "");
  assert.equal(heldLeaseCount(), 0);
  return result;
}

test("AI99 b2b campaign: a request is bounded, clamped and coded on refusal", () => {
  const normalized = request();
  assert.equal(normalized.query.text, "Fixture Holdings");
  assert.equal(normalized.maxOrganizations, MAX_B2B_SLICE_ORGANIZATIONS);
  assert.equal(MAX_B2B_SLICE_ORGANIZATIONS, 3);

  // A client asking for more than the slice authorizes gets the slice ceiling,
  // not an error and certainly not what it asked for: the ceiling is a server
  // decision and the twenty-organization pilot is a separate one.
  assert.equal(request({ maxOrganizations: 20 }).maxOrganizations, 3);
  assert.equal(request({ maxOrganizations: 1 }).maxOrganizations, 1);

  // An unusable query is a coded refusal rather than a thrown ZodError, so the
  // route can tell the partner which rule they tripped.
  assert.throws(() => request({ query: "..." }), error => {
    assert.ok(error instanceof B2bCampaignRequestError);
    assert.equal(error.code, "QUERY_NO_USABLE_TOKEN");
    return true;
  });
  // Shape and bounds are still enforced strictly.
  for (const body of [
    {}, { query: "x" }, { query: "Fixture", idempotencyKey: "short" },
    { query: "Fixture", idempotencyKey: "b2b-idem-0001", unexpected: true },
    { query: "Fixture", idempotencyKey: "has spaces in it" },
    { query: "Fixture", idempotencyKey: "b2b-idem-0001", maxOrganizations: 0 },
    { query: "Fixture", idempotencyKey: "b2b-idem-0001", maxOrganizations: 1000 },
  ]) {
    assert.throws(() => normalizeB2bCampaignRequest(body), JSON.stringify(body));
  }
});

test("AI99 b2b campaign: an identical request is the same campaign", async () => {
  const calls = [];
  const existing = {
    id: CAMPAIGN, queryDigest: request().query.queryDigest,
    maxOrganizations: 3, registerCode: B2B_SOURCE.registerCode,
  };
  const tx = {
    $queryRaw: async () => { calls.push("workspace-locked"); return [{ id: WORKSPACE }]; },
    b2bDiscoveryCampaign: {
      findUnique: async () => { calls.push("lookup"); return existing; },
      create: async () => { calls.push("create"); throw new Error("must not create"); },
    },
    auditEvent: { create: async () => { calls.push("audit"); } },
  };
  const found = await createOrFindB2bCampaign(tx, {
    workspaceId: WORKSPACE, ownerId: OWNER, request: request(),
  });
  assert.equal(found.created, false);
  assert.equal(found.campaign.id, CAMPAIGN);
  // The workspace row is locked BEFORE the lookup, so two concurrent identical
  // POSTs serialize instead of both creating a campaign.
  assert.deepEqual(calls, ["workspace-locked", "lookup"]);

  // Spacing and case do not make a different request: the digest decides.
  assert.equal(matchesB2bCampaignRequest(existing,
    request({ query: "  fixture   HOLDINGS " })), true);
  // A different question under the same key is a conflict, never a replay of
  // the wrong run.
  assert.equal(matchesB2bCampaignRequest(existing, request({ query: "Other Company" })), false);
  assert.equal(matchesB2bCampaignRequest(existing,
    request({ maxOrganizations: 1 })), false);
  assert.equal(matchesB2bCampaignRequest(null, request()), false);

  const conflicted = await createOrFindB2bCampaign(tx, {
    workspaceId: WORKSPACE, ownerId: OWNER, request: request({ query: "Other Company" }),
  });
  assert.deepEqual(conflicted, { conflict: true });
});

test("AI99 b2b campaign: a created campaign is audited without its source data", async () => {
  let audited = null;
  let created = null;
  const tx = {
    $queryRaw: async () => [{ id: WORKSPACE }],
    b2bDiscoveryCampaign: {
      findUnique: async () => null,
      create: async ({ data }) => { created = data; return { id: CAMPAIGN, ...data }; },
    },
    auditEvent: { create: async ({ data }) => { audited = data; } },
  };
  const result = await createOrFindB2bCampaign(tx, {
    workspaceId: WORKSPACE, ownerId: OWNER, request: request(),
  });
  assert.equal(result.created, true);
  assert.equal(created.status, "QUEUED");
  assert.equal(created.registerCode, B2B_SOURCE.registerCode);
  assert.equal(created.capabilityVersion, B2B_SOURCE.capabilityVersion);
  assert.equal(created.discoveryVersion, ORGANIZATION_DISCOVERY_VERSION);
  assert.equal(created.maxOrganizations, 3);
  // The query is persisted in all three forms, so the stored result can never
  // disagree with the question that produced it.
  assert.equal(created.queryText, "Fixture Holdings");
  assert.equal(created.queryCanonical, "fixture holdings");
  assert.match(created.queryDigest, /^[0-9a-f]{64}$/);

  assert.equal(audited.action, "b2b.organization.campaign.created");
  assert.equal(audited.metadata.sliceVersion, B2B_SLICE_VERSION);
  assert.equal(audited.metadata.providerCallsAuthorized, false);
  assert.equal(audited.metadata.contactCollectionAuthorized, false);
  // The audit row carries the query DIGEST, never the query text: audit
  // metadata is codes, versions and counts (AGENTS.md §4.6).
  assert.equal(audited.metadata.queryDigest, created.queryDigest);
  assert.equal(JSON.stringify(audited).includes("Fixture"), false);
});

test("AI99 b2b campaign: a campaign is claimed only under its own tenant", async () => {
  const queries = [];
  const tx = {
    $queryRaw: async (strings, ...values) => {
      queries.push(values);
      // A row is returned only for the exact tenant triple.
      return values[1] === WORKSPACE && values[2] === OWNER
        ? [{ id: CAMPAIGN, status: "QUEUED", attempt: 0, runLeaseUntil: null,
          maxOrganizations: 3, startedAt: null }]
        : [];
    },
    b2bDiscoveryCampaign: {
      update: async ({ data }) => ({ id: CAMPAIGN, maxOrganizations: 3, ...data }),
    },
  };
  const foreign = await claimB2bCampaignRun(tx, {
    campaignId: CAMPAIGN, workspaceId: "cb2bworkspace00002", ownerId: OWNER,
    leaseToken: "tok",
  });
  assert.deepEqual(foreign, { found: false });
  const otherOwner = await claimB2bCampaignRun(tx, {
    campaignId: CAMPAIGN, workspaceId: WORKSPACE, ownerId: "cb2bowner00000002",
    leaseToken: "tok",
  });
  assert.deepEqual(otherOwner, { found: false });

  const claimed = await claimB2bCampaignRun(tx, {
    campaignId: CAMPAIGN, workspaceId: WORKSPACE, ownerId: OWNER, leaseToken: "tok",
  });
  assert.equal(claimed.claimed, true);
  assert.equal(claimed.campaign.status, "RUNNING");
  assert.equal(claimed.campaign.runLeaseToken, "tok");
  assert.ok(claimed.leaseUntil instanceof Date);
  // Every claim query carries the campaign id AND both tenant columns, so the
  // row lock itself is tenant-scoped rather than being filtered afterwards.
  for (const values of queries) {
    assert.deepEqual(values.slice(0, 1), [CAMPAIGN]);
    assert.equal(values.length, 3);
  }
});

test("AI99 b2b campaign: a settled campaign is read, not re-run", async () => {
  for (const status of B2B_TERMINAL_STATUSES) {
    const tx = {
      $queryRaw: async () => [{ id: CAMPAIGN, status, attempt: 1,
        runLeaseUntil: null, maxOrganizations: 3, startedAt: new Date() }],
      b2bDiscoveryCampaign: {
        update: async () => { throw new Error("a settled campaign must not be claimed"); },
      },
    };
    const claim = await claimB2bCampaignRun(tx, {
      campaignId: CAMPAIGN, workspaceId: WORKSPACE, ownerId: OWNER, leaseToken: "tok",
    });
    assert.deepEqual(claim, { found: true, terminal: true, status });
  }
});

test("AI99 b2b campaign: a live lease blocks a second attempt, a stale one does not",
  async () => {
    const now = new Date("2026-12-07T12:00:00.000Z");
    const row = until => ({
      $queryRaw: async () => [{ id: CAMPAIGN, status: "RUNNING", attempt: 1,
        runLeaseUntil: until, maxOrganizations: 3, startedAt: now }],
      b2bDiscoveryCampaign: {
        update: async ({ data }) => ({ id: CAMPAIGN, attempt: 2, ...data }),
      },
    });
    const live = await claimB2bCampaignRun(row(new Date(now.getTime() + 30_000)), {
      campaignId: CAMPAIGN, workspaceId: WORKSPACE, ownerId: OWNER,
      leaseToken: "tok", now,
    });
    assert.equal(live.inFlight, true);
    assert.equal(live.claimed, undefined);

    // A lease whose deadline has passed is a crashed executor, not an owner.
    const stale = await claimB2bCampaignRun(row(new Date(now.getTime() - 1)), {
      campaignId: CAMPAIGN, workspaceId: WORKSPACE, ownerId: OWNER,
      leaseToken: "tok2", now,
    });
    assert.equal(stale.claimed, true);
    assert.equal(stale.campaign.runLeaseToken, "tok2");
    // A new attempt clears the previous attempt's verdict rather than leaving a
    // stale failure code attached to a run in progress.
    assert.equal(stale.campaign.failureCode, null);
    assert.equal(stale.campaign.retryClass, null);
    assert.equal(stale.campaign.completedAt, null);
  });

test("AI99 b2b campaign: an ambiguous attempt is never replayed silently", async () => {
  // An AMBIGUOUS campaign is claimable — nothing was billed and nothing was
  // stored — but only up to the attempt bound, because each retry is another
  // unknown upstream effect.
  const tx = attempt => ({
    $queryRaw: async () => [{ id: CAMPAIGN, status: "AMBIGUOUS", attempt,
      runLeaseUntil: null, maxOrganizations: 3, startedAt: new Date() }],
    b2bDiscoveryCampaign: {
      update: async ({ data }) => ({ id: CAMPAIGN, attempt: attempt + 1, ...data }),
    },
  });
  const retried = await claimB2bCampaignRun(tx(1), {
    campaignId: CAMPAIGN, workspaceId: WORKSPACE, ownerId: OWNER, leaseToken: "tok",
  });
  assert.equal(retried.claimed, true);
  const exhausted = await claimB2bCampaignRun(tx(MAX_B2B_RUN_ATTEMPTS), {
    campaignId: CAMPAIGN, workspaceId: WORKSPACE, ownerId: OWNER, leaseToken: "tok",
  });
  assert.deepEqual(exhausted,
    { found: true, exhausted: true, attempt: MAX_B2B_RUN_ATTEMPTS });

  // An abandoned attempt records AMBIGUOUS and releases the lease, so the
  // campaign cannot stay RUNNING behind a lease nobody holds.
  let abandoned = null;
  const released = await abandonB2bCampaignRun({
    b2bDiscoveryCampaign: { updateMany: async ({ where, data }) => {
      abandoned = { where, data }; return { count: 1 };
    } },
  }, { campaignId: CAMPAIGN, workspaceId: WORKSPACE, ownerId: OWNER, leaseToken: "tok" });
  assert.deepEqual(released, { released: true });
  assert.equal(abandoned.data.status, "AMBIGUOUS");
  assert.equal(abandoned.data.retryClass, "AMBIGUOUS");
  assert.equal(abandoned.data.runLeaseToken, null);
  assert.equal(abandoned.data.runLeaseUntil, null);
  // Fenced on the token: a stale executor abandons nothing.
  assert.equal(abandoned.where.runLeaseToken, "tok");
});

test("AI99 b2b campaign: a stale executor commits nothing at all", async () => {
  const touched = [];
  const tx = {
    b2bDiscoveryCampaign: {
      updateMany: async () => { touched.push("fence"); return { count: 0 }; },
      update: async () => { touched.push("update"); return {}; },
    },
    b2bOrganizationObservation: {
      createMany: async () => { touched.push("insert"); return { count: 0 }; },
      count: async () => { touched.push("count"); return 0; },
    },
    auditEvent: { create: async () => { touched.push("audit"); } },
  };
  const result = await commitB2bCampaignRun(tx, {
    campaignId: CAMPAIGN, workspaceId: WORKSPACE, ownerId: OWNER,
    leaseToken: "stale", status: "COMPLETED",
    result: { ok: true, organizations: [], funnel: {}, reasonCounts: {} },
  });
  assert.deepEqual(result, { committed: false, reason: "LEASE_NOT_HELD" });
  // Not the organizations, not the counters, not the status, not an audit row.
  assert.deepEqual(touched, ["fence"]);
});

test("AI99 b2b campaign: a committed run stores organizations and bounded counts",
  async () => {
    const run = await qualifiedEntries({
      names: ["Fixture Holdings Incorporated", "Fixture Second Company"],
    });
    const inserted = [];
    let updated = null;
    let audited = null;
    const tx = {
      b2bDiscoveryCampaign: {
        updateMany: async () => ({ count: 1 }),
        update: async ({ data }) => { updated = data; return { id: CAMPAIGN, attempt: 1, ...data }; },
      },
      b2bOrganizationObservation: {
        createMany: async ({ data, skipDuplicates }) => {
          assert.equal(skipDuplicates, true);
          inserted.push(...data);
          return { count: data.length };
        },
        count: async () => inserted.length,
      },
      auditEvent: { create: async ({ data }) => { audited = data; } },
    };
    const committed = await commitB2bCampaignRun(tx, {
      campaignId: CAMPAIGN, workspaceId: WORKSPACE, ownerId: OWNER,
      leaseToken: "tok", status: "COMPLETED", result: run,
    });
    assert.equal(committed.committed, true);
    assert.equal(committed.organizationsStored, 2);
    assert.equal(updated.organizationsFound, 2);
    assert.equal(updated.status, "COMPLETED");
    // `organizationsFound` is the COUNT OF STORED ROWS, not the length of the
    // run's result list: after a retry that re-reached the source, the stored
    // count is the truth and the run's list may repeat rows already there.
    assert.equal(updated.httpRequestsIssued, run.funnel.httpRequestsIssued);
    // Only allowlisted funnel keys and reason codes are stored.
    for (const key of Object.keys(updated.funnel)) {
      assert.ok(B2B_FUNNEL_KEYS.includes(key), key);
    }
    for (const code of Object.keys(updated.reasonCounts)) {
      assert.ok(B2B_REASON_CODES.includes(code), code);
    }
    assert.equal(updated.reasonCounts.REGISTRY_IDENTITY_NOT_ESTABLISHED, 2);
    // The audit row is codes and counts; no organization name reaches it.
    assert.equal(audited.action, "b2b.organization.campaign.run");
    assert.equal(audited.metadata.monetaryCostCents, 0);
    assert.equal(audited.metadata.providerCallsAuthorized, false);
    assert.equal(JSON.stringify(audited).includes("Fixture"), false);
  });

test("AI99 b2b campaign: an organization row carries provenance and no identity",
  async () => {
    const run = await qualifiedEntries();
    const row = b2bObservationRow(run.organizations[0], {
      campaignId: CAMPAIGN, workspaceId: WORKSPACE, ownerId: OWNER,
    });
    assert.equal(row.organizationName, "Fixture Holdings Incorporated");
    assert.equal(row.organizationNameFieldStatus, "VERIFIED_VALUE");
    assert.equal(row.registerCode, "US_SEC_EDGAR");
    assert.equal(row.jurisdiction, "US");
    // THE CENTRAL REFUSAL: the CIK is a supplementary reference and is stored
    // as one. No identifier, no identity, and the reference says so itself.
    assert.equal(row.supplementaryReferenceKind, "SEC_CIK");
    assert.match(row.supplementaryReferenceValue, /^\d{10}$/);
    assert.equal(row.supplementaryMayEstablishIdentity, false);
    assert.equal(row.registryIdentifier, null);
    assert.equal(row.registryIdentified, false);
    assert.equal(row.registryIdentifierStatus, "UNRESOLVED_NO_IDENTITY_BEARING_SOURCE");
    // Provenance that can be re-derived and audited.
    assert.match(row.sourceUrl, /^https:\/\/data\.sec\.gov\/submissions\/CIK\d{10}\.json$/);
    assert.ok(row.observedAt instanceof Date);
    assert.match(row.responseContentDigest, /^[0-9a-f]{64}$/);
    assert.match(row.evidenceDigest, /^[0-9a-f]{64}$/);
    assert.match(row.deduplicationKey, /^[0-9a-f]{64}$/);
    assert.equal(row.qualificationOutcome, "QUALIFIED_SUPPLEMENTARY_EVIDENCE");
    // A field the source cannot establish is an explicit status, never an
    // omitted column or an empty string a reader would show as a value.
    assert.equal(row.verifiedOfficialWebsiteFieldStatus, "NOT_SUPPORTED_BY_SOURCE");
    assert.equal(row.registrationStatus, null);
    assert.notEqual(row.registrationStatusFieldStatus, "VERIFIED_VALUE");
    // The address the register actually published, as its own parts.
    assert.equal(row.registeredAddressFieldStatus, "VERIFIED_VALUE");
    assert.equal(row.registeredAddress.locality, "Fixture City");
    assert.equal(row.entityType, "operating");
    assert.equal(row.entityTypeFieldStatus, "VERIFIED_VALUE");
    // No person, no mailbox, no email and no send state exists on the row.
    for (const key of Object.keys(row)) {
      assert.doesNotMatch(key, /email|mailbox|person|contact|send/i, key);
    }
  });

test("AI99 b2b campaign: the same organization cannot be stored twice", async () => {
  const run = await qualifiedEntries();
  const first = b2bObservationRow(run.organizations[0], {
    campaignId: CAMPAIGN, workspaceId: WORKSPACE, ownerId: OWNER,
  });
  const second = b2bObservationRow(run.organizations[0], {
    campaignId: CAMPAIGN, workspaceId: WORKSPACE, ownerId: OWNER,
  });
  // Deterministic: the dedup key is derived from the evidence, so two
  // projections of the same observation collide on the campaign's unique key
  // rather than producing two results. (The constraint itself is proved
  // against PostgreSQL in the integration test.)
  assert.equal(first.deduplicationKey, second.deduplicationKey);
  assert.deepEqual(first, second);
});

test("AI99 b2b campaign: an unqualified organization is not a storable result",
  async () => {
    const run = await qualifiedEntries();
    const entry = run.organizations[0];
    // A caller that bypassed qualification gets an explicit refusal rather than
    // a database constraint violation with no explanation.
    assert.throws(() => b2bObservationRow({
      organization: entry.organization,
      qualification: { ...entry.qualification, registryIdentified: true },
    }, { campaignId: CAMPAIGN, workspaceId: WORKSPACE, ownerId: OWNER }), error => {
      assert.ok(error instanceof B2bCampaignRequestError);
      assert.equal(error.code, "SUPPLEMENTARY_REFERENCE_NOT_AN_IDENTITY");
      return true;
    });
    assert.throws(() => b2bObservationRow({
      organization: {
        ...entry.organization,
        organizationName: { current: { status: "UNAVAILABLE" } },
      },
      qualification: entry.qualification,
    }, { campaignId: CAMPAIGN, workspaceId: WORKSPACE, ownerId: OWNER }), error => {
      assert.ok(error instanceof B2bCampaignRequestError);
      assert.equal(error.code, "ORGANIZATION_NAME_NOT_VERIFIED");
      return true;
    });
  });

test("AI99 b2b campaign: telemetry is bounded integers under allowlisted keys", () => {
  assert.deepEqual(boundedFunnel({
    candidatesOffered: 3, httpRequestsIssued: 8,
    // Dropped: not an allowlisted key.
    organizationNames: ["Fixture Holdings"],
    sourceHost: "data.sec.gov",
    // Dropped: not a usable count.
    recordsRetrieved: "3", recordsProjected: 1.5, duplicatesCounted: -1,
    candidatesConsidered: 10_000_001,
  }), { candidatesOffered: 3, httpRequestsIssued: 8 });
  assert.deepEqual(boundedFunnel(null), {});
  assert.deepEqual(boundedFunnel("nope"), {});

  assert.deepEqual(boundedReasonCounts({
    REGISTRY_IDENTITY_NOT_ESTABLISHED: 3,
    CANDIDATE_PATH_UNUSABLE: 1,
    // Dropped: a source value can never become a telemetry key.
    "Fixture Holdings Incorporated": 1,
    "data.sec.gov": 2,
    // Dropped: zero is not an observation, and a float is not a count.
    NAME_NOT_VERIFIED: 0,
    PROVENANCE_INCOMPLETE: 2.5,
  }), { REGISTRY_IDENTITY_NOT_ESTABLISHED: 3, CANDIDATE_PATH_UNUSABLE: 1 });
  assert.deepEqual(boundedReasonCounts(undefined), {});
});

test("AI99 b2b campaign: a thin run is PARTIAL rather than rounded to success", () => {
  assert.equal(b2bRunStatus({ ok: true, organizations: [1, 2, 3] }, 3), "COMPLETED");
  assert.equal(b2bRunStatus({ ok: true, organizations: [1] }, 3), "PARTIAL");
  assert.equal(b2bRunStatus({ ok: true, organizations: [] }, 3), "PARTIAL");
  assert.equal(b2bRunStatus({ ok: false, retryClass: "TERMINAL" }, 3), "FAILED");
  assert.equal(b2bRunStatus({ ok: false, retryClass: "RETRYABLE" }, 3), "FAILED");
  // An unknown upstream effect is its own status and never a failure.
  assert.equal(b2bRunStatus({ ok: false, retryClass: "AMBIGUOUS" }, 3), "AMBIGUOUS");
  assert.equal(b2bRunStatus(null, 3), "FAILED");
  for (const status of ["COMPLETED", "PARTIAL", "FAILED", "AMBIGUOUS"]) {
    assert.ok(B2B_CAMPAIGN_STATUSES.includes(status));
  }
});

test("AI99 b2b campaign: the wire projections restate what is not authorized", () => {
  const campaign = publicB2bCampaign({
    id: CAMPAIGN, queryText: "Fixture Holdings", queryCanonical: "fixture holdings",
    queryDigest: "a".repeat(64), status: "AMBIGUOUS", attempt: 1, maxOrganizations: 3,
    organizationsFound: 0, httpRequestsIssued: 2, registerCode: "US_SEC_EDGAR",
    capabilityVersion: "v1", discoveryVersion: "d1", retryClass: "AMBIGUOUS",
    createdAt: new Date(), funnel: { httpRequestsIssued: 2 }, reasonCounts: {},
  });
  assert.equal(campaign.contactCollectionAuthorized, false);
  assert.equal(campaign.sendingEnabled, false);
  // An ambiguous campaign is retryable until its attempts are spent.
  assert.equal(campaign.retryable, true);
  assert.equal(publicB2bCampaign({ ...campaign, queryText: "x y",
    attempt: MAX_B2B_RUN_ATTEMPTS, status: "AMBIGUOUS" }).retryable, false);
  assert.equal(publicB2bCampaign({ ...campaign, queryText: "x y",
    status: "COMPLETED", retryClass: null }).retryable, false);
  assert.equal(publicB2bCampaign(null), null);

  const organization = publicB2bOrganization({
    id: "cb2bobs0000000001", organizationName: "Fixture Holdings Incorporated",
    organizationNameFieldStatus: "VERIFIED_VALUE", entityTypeFieldStatus: "VERIFIED_VALUE",
    entityType: "operating", registrationStatusFieldStatus: "UNAVAILABLE",
    registeredAddressFieldStatus: "NOT_SUPPORTED",
    verifiedOfficialWebsiteFieldStatus: "NOT_SUPPORTED_BY_SOURCE",
    jurisdiction: "US", registerCode: "US_SEC_EDGAR",
    supplementaryReferenceKind: "SEC_CIK", supplementaryReferenceValue: "9999000001",
    supplementaryMayEstablishIdentity: false,
    registryIdentifierStatus: "UNRESOLVED_NO_IDENTITY_BEARING_SOURCE",
    registryIdentified: false, sourceUrl: "https://data.sec.gov/submissions/CIK9999000001.json",
    observedAt: new Date(), responseContentDigest: "b".repeat(64),
    evidenceDigest: "c".repeat(64), deduplicationKey: "d".repeat(64),
    qualificationOutcome: "QUALIFIED_SUPPLEMENTARY_EVIDENCE",
    qualificationPolicyVersion: "q1", projectionPolicyVersion: "p1", capabilityVersion: "v1",
  });
  // The reference is labelled on the wire too, so a client cannot read it as an
  // identifier by accident.
  assert.deepEqual(organization.supplementaryReference,
    { kind: "SEC_CIK", value: "9999000001", mayEstablishRegistryIdentity: false });
  assert.equal(organization.registryIdentifier, null);
  assert.equal(organization.registryIdentified, false);
  // No wire field could hold a person or a mailbox.
  for (const key of Object.keys(organization)) {
    assert.doesNotMatch(key, /email|mailbox|person|contact|send/i, key);
  }
});

test("AI99 b2b campaign: coverage states the ceiling and why the registers are absent",
  () => {
    const coverage = b2bSourceCoverage();
    assert.equal(coverage.maxOrganizationsPerRun, 3);
    assert.equal(coverage.invokedSource.registerCode, "US_SEC_EDGAR");
    assert.equal(coverage.invokedSource.monetaryCostCentsPerCall, 0);
    // The honest ceiling, restated for the UI: this source issues no identity
    // and exposes no personal data.
    assert.equal(coverage.invokedSource.mayEstablishRegistryIdentity, false);
    assert.equal(coverage.invokedSource.exposesPersonalData, false);
    assert.ok(coverage.invokedSource.coverageLimitations.length > 0);
    // Fifty state registers, none invocable, with the refusal counted. A
    // workspace that showed only the reachable source would read as full US
    // coverage, which it is emphatically not.
    assert.equal(coverage.stateRegisters.total, 50);
    assert.equal(coverage.stateRegisters.invocable, 0);
    assert.equal(coverage.stateRegisters.refusalCounts.COVERAGE_BLOCKS_INVOCATION, 50);
    assert.equal(coverage.decisionMakerDiscovery.available, false);
    assert.equal(coverage.decisionMakerDiscovery.reason,
      "NO_PERMITTED_SOURCE_FOR_REGISTERED_PERSONS");
    assert.equal(coverage.sendingEnabled, false);
    assert.equal(coverage.contactCollectionAuthorized, false);
  });
