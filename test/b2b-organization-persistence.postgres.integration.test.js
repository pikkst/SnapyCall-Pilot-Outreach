// AI99 B2B workspace — the persisted slice against a real PostgreSQL.
//
// WHAT NEEDS A REAL DATABASE, AND WHAT DOES NOT. The contract logic is proved
// offline in b2b-organization-campaign.test.js with a fake transaction. What a
// fake transaction cannot prove is the half of the design that IS the database:
// the idempotency key's unique index, the dedup key's unique index, the CHECK
// constraints that refuse a promoted identity, the FOR UPDATE row locks that
// serialize two attempts, and the cascade. Those are tested here against
// PostgreSQL 17 and nowhere else.
//
// NO NETWORK. The transport's DNS resolver and request function are injected,
// so the run is driven deterministically and reaches no third party. The source
// is contacted only by the explicitly enabled live smoke in
// b2b-edgar-live-smoke.test.js.
//
// SKIPPED UNLESS EXPLICITLY ENABLED, and then only against a loopback
// disposable database. The guard is not a convenience: this file writes
// fixtures, and it must be impossible to point it at the shared staging
// database by setting one environment variable.
import test from "node:test";
import assert from "node:assert/strict";
import { PrismaClient, Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import {
  MAX_B2B_RUN_ATTEMPTS,
  claimB2bCampaignRun,
  commitB2bCampaignRun,
  createOrFindB2bCampaign,
  normalizeB2bCampaignRequest,
} from "../server/b2b-organization-campaign.js";
import { executeB2bCampaignRun } from "../server/b2b-organization-run.js";
import { heldLeaseCount } from "../server/b2b-registry-transport.js";
import { RegistryTransportError } from "../server/b2b-registry-transport.js";
import {
  edgarIndexPayload,
  edgarSubmissionsPayload,
  stubTransport,
} from "./helpers/b2b-edgar-fixtures.js";

const integration = process.env.B2B_TEST_POSTGRES === "isolated-ci";

/**
 * Refuse any target that is not a loopback disposable database. Checked before
 * a client is constructed, so an accidentally exported production URL cannot
 * reach a fixture write even if the enabling variable is set.
 */
function assertDisposableTarget(env = process.env) {
  assert.equal(env.B2B_TEST_POSTGRES, "isolated-ci");
  for (const name of ["DATABASE_URL", "DIRECT_URL"]) {
    const url = new URL(env[name]);
    assert.equal(url.protocol, "postgresql:");
    assert.ok(["localhost", "127.0.0.1"].includes(url.hostname),
      `${name} must be a loopback disposable database`);
  }
}

if (integration) assertDisposableTarget();

const skip = integration
  ? false
  : "set B2B_TEST_POSTGRES=isolated-ci with a loopback disposable database";

/** Three synthetic organizations whose names all match the fixture query. */
function documents(count = 3) {
  const rows = Array.from({ length: count }, (_, index) => ({
    cik_str: 9999000001 + index,
    ticker: "FIX" + index,
    title: `Fixture Organization ${index} Incorporated`,
  }));
  const out = { "/files/company_tickers.json": edgarIndexPayload([
    // One row the query must NOT select, so the filter is exercised against a
    // real stored funnel rather than only in the unit tests.
    { cik_str: 9998000001, ticker: "NOPE", title: "Unrelated Industrials" },
    ...rows,
  ]) };
  for (const row of rows) {
    const cik = String(row.cik_str).padStart(10, "0");
    out[`/submissions/CIK${cik}.json`] = edgarSubmissionsPayload({
      cik: String(row.cik_str), name: row.title,
    });
  }
  return out;
}

/** A transport stub with pacing collapsed, so a test is fast and deterministic. */
function stubbedTransport(options = {}) {
  const stub = stubTransport({ documents: documents(), ...options });
  let clock = 1_700_000_000_000;
  return {
    resolve: stub.resolve, request: stub.request,
    now: () => clock, sleep: async ms => { clock += ms; },
  };
}

async function fixture(db, { nonce = randomUUID().slice(0, 8) } = {}) {
  const user = await db.partnerUser.create({ data: {
    emailNormalized: `b2b-${nonce}@example.org`, googleSub: `b2b-sub-${nonce}`,
  } });
  const workspace = await db.partner.create({ data: { name: "AI99 B2B CI " + nonce } });
  const membership = await db.partnerMembership.create({ data: {
    partnerId: workspace.id, userId: user.id, role: "PARTNER", inviteStatus: "ACCEPTED",
  } });
  return { nonce, user, workspace, membership };
}

async function createCampaign(db, { workspace, user }, overrides = {}) {
  const request = normalizeB2bCampaignRequest({
    query: "Fixture Organization",
    idempotencyKey: "b2b-" + randomUUID(),
    ...overrides,
  });
  const created = await db.$transaction(tx => createOrFindB2bCampaign(tx, {
    workspaceId: workspace.id, ownerId: user.id, request,
  }));
  assert.equal(created.created, true);
  return { campaign: created.campaign, request };
}

test("AI99 b2b persistence: a run stores organizations, provenance and a funnel",
  { skip }, async () => {
    const db = new PrismaClient();
    try {
      const scope = await fixture(db);
      const { campaign } = await createCampaign(db, scope);
      const run = await executeB2bCampaignRun({
        db, campaignId: campaign.id, workspaceId: scope.workspace.id,
        ownerId: scope.user.id, transportOptions: stubbedTransport(),
      });
      assert.equal(run.ran, true, JSON.stringify(run));
      assert.equal(run.status, "COMPLETED");
      assert.equal(heldLeaseCount(), 0, "the register lease must be released");

      const stored = await db.b2bDiscoveryCampaign.findUnique({ where: { id: campaign.id } });
      assert.equal(stored.status, "COMPLETED");
      assert.equal(stored.attempt, 1);
      assert.equal(stored.organizationsFound, 3);
      // Eight real HTTP GETs: four documents, each preceded by its own
      // access-policy read.
      assert.equal(stored.httpRequestsIssued, 8);
      assert.equal(stored.funnel.candidatesOffered, 3);
      // The unrelated row was filtered, not skipped: a narrow search is not a
      // degraded index.
      assert.equal(stored.funnel.candidatesFilteredByQuery, 1);
      assert.equal(stored.funnel.candidatesSkippedByIndex, 0);
      assert.equal(stored.funnel.organizationsQualified, 3);
      assert.equal(stored.reasonCounts.REGISTRY_IDENTITY_NOT_ESTABLISHED, 3);
      assert.match(stored.runDigest, /^[0-9a-f]{64}$/);
      // The lease is released on the committed row, not merely in memory.
      assert.equal(stored.runLeaseToken, null);
      assert.equal(stored.runLeaseUntil, null);
      assert.ok(stored.completedAt instanceof Date);

      const organizations = await db.b2bOrganizationObservation.findMany({
        where: { campaignId: campaign.id }, orderBy: { organizationName: "asc" },
      });
      assert.equal(organizations.length, 3);
      for (const row of organizations) {
        assert.equal(row.workspaceId, scope.workspace.id);
        assert.equal(row.ownerId, scope.user.id);
        assert.equal(row.registryIdentified, false);
        assert.equal(row.registryIdentifier, null);
        assert.equal(row.supplementaryMayEstablishIdentity, false);
        assert.equal(row.supplementaryReferenceKind, "SEC_CIK");
        assert.equal(row.qualificationOutcome, "QUALIFIED_SUPPLEMENTARY_EVIDENCE");
        assert.match(row.sourceUrl, /^https:\/\/data\.sec\.gov\//);
        assert.match(row.responseContentDigest, /^[0-9a-f]{64}$/);
        assert.match(row.deduplicationKey, /^[0-9a-f]{64}$/);
        // The address round-trips through JSONB as the register's own parts.
        assert.equal(row.registeredAddressFieldStatus, "VERIFIED_VALUE");
        assert.equal(row.registeredAddress.locality, "Fixture City");
      }
      // Distinct organizations, distinct dedup keys.
      assert.equal(new Set(organizations.map(row => row.deduplicationKey)).size, 3);

      const audits = await db.auditEvent.findMany({
        where: { entityId: campaign.id }, orderBy: { createdAt: "asc" },
      });
      assert.deepEqual(audits.map(entry => entry.action), [
        "b2b.organization.campaign.created", "b2b.organization.campaign.run",
      ]);
      // No organization name, locator or payload reaches the audit log.
      const serialized = JSON.stringify(audits.map(entry => entry.metadata));
      assert.equal(serialized.includes("Fixture"), false);
      assert.equal(serialized.includes("sec.gov"), false);
    } finally {
      await db.$disconnect();
    }
  });

test("AI99 b2b persistence: a repeated request is the same campaign and makes no run",
  { skip }, async () => {
    const db = new PrismaClient();
    try {
      const scope = await fixture(db);
      const { campaign, request } = await createCampaign(db, scope);
      await executeB2bCampaignRun({
        db, campaignId: campaign.id, workspaceId: scope.workspace.id,
        ownerId: scope.user.id, transportOptions: stubbedTransport(),
      });

      // The same idempotency key resolves to the same campaign row...
      const again = await db.$transaction(tx => createOrFindB2bCampaign(tx, {
        workspaceId: scope.workspace.id, ownerId: scope.user.id, request,
      }));
      assert.equal(again.created, false);
      assert.equal(again.campaign.id, campaign.id);

      // ...and a settled campaign is read rather than re-run: no request is
      // made and no second attempt is recorded.
      const replay = await executeB2bCampaignRun({
        db, campaignId: campaign.id, workspaceId: scope.workspace.id,
        ownerId: scope.user.id,
        transportOptions: {
          resolve: async () => { throw new Error("no request may be made"); },
          request: async () => { throw new Error("no request may be made"); },
        },
      });
      assert.deepEqual(replay, { terminal: true, status: "COMPLETED" });
      const stored = await db.b2bDiscoveryCampaign.findUnique({ where: { id: campaign.id } });
      assert.equal(stored.attempt, 1);
      assert.equal(await db.b2bOrganizationObservation.count({
        where: { campaignId: campaign.id },
      }), 3);

      // The same key with different criteria is a conflict, never a replay of
      // the wrong search.
      const conflict = await db.$transaction(tx => createOrFindB2bCampaign(tx, {
        workspaceId: scope.workspace.id, ownerId: scope.user.id,
        request: normalizeB2bCampaignRequest({
          query: "Completely Different", idempotencyKey: request.idempotencyKey,
        }),
      }));
      assert.deepEqual(conflict, { conflict: true });
      assert.equal(await db.b2bDiscoveryCampaign.count({
        where: { workspaceId: scope.workspace.id },
      }), 1);
    } finally {
      await db.$disconnect();
    }
  });

test("AI99 b2b persistence: a second attempt converges instead of doubling results",
  { skip }, async () => {
    const db = new PrismaClient();
    try {
      const scope = await fixture(db);
      const { campaign } = await createCampaign(db, scope);
      await executeB2bCampaignRun({
        db, campaignId: campaign.id, workspaceId: scope.workspace.id,
        ownerId: scope.user.id, transportOptions: stubbedTransport(),
      });
      // Simulate an executor that committed its organizations and then lost the
      // connection before settling the status: the campaign is retryable and
      // the retry re-reaches the source and re-projects the same organizations.
      await db.b2bDiscoveryCampaign.update({
        where: { id: campaign.id },
        data: { status: "AMBIGUOUS", retryClass: "AMBIGUOUS", completedAt: null },
      });
      const retry = await executeB2bCampaignRun({
        db, campaignId: campaign.id, workspaceId: scope.workspace.id,
        ownerId: scope.user.id, transportOptions: stubbedTransport(),
      });
      assert.equal(retry.ran, true);
      assert.equal(retry.status, "COMPLETED");
      // Conflict-safe dedup: three organizations, not six. The unique key on
      // (campaignId, deduplicationKey) plus `skipDuplicates` makes the retry
      // idempotent at the row.
      assert.equal(await db.b2bOrganizationObservation.count({
        where: { campaignId: campaign.id },
      }), 3);
      const stored = await db.b2bDiscoveryCampaign.findUnique({ where: { id: campaign.id } });
      assert.equal(stored.attempt, 2);
      assert.equal(stored.organizationsFound, 3);
    } finally {
      await db.$disconnect();
    }
  });

test("AI99 b2b persistence: an ambiguous run is recorded and bounded by attempts",
  { skip }, async () => {
    const db = new PrismaClient();
    try {
      const scope = await fixture(db);
      const { campaign } = await createCampaign(db, scope);
      const aborting = stubbedTransport({
        throwOn: {
          url: "https://www.sec.gov/files/company_tickers.json",
          error: new RegistryTransportError("ABORTED", "aborted for the test"),
        },
      });
      for (let attempt = 1; attempt <= MAX_B2B_RUN_ATTEMPTS; attempt += 1) {
        const run = await executeB2bCampaignRun({
          db, campaignId: campaign.id, workspaceId: scope.workspace.id,
          ownerId: scope.user.id, transportOptions: aborting,
        });
        assert.equal(run.status, "AMBIGUOUS", JSON.stringify(run));
        const stored = await db.b2bDiscoveryCampaign.findUnique({
          where: { id: campaign.id },
        });
        assert.equal(stored.status, "AMBIGUOUS");
        assert.equal(stored.attempt, attempt);
        assert.equal(stored.retryClass, "AMBIGUOUS");
        assert.equal(stored.failureCode, "RUN_ABORTED");
        // An aborted run stores nothing: a partial list must never be read as
        // a result.
        assert.equal(stored.organizationsFound, 0);
        assert.equal(stored.runLeaseToken, null);
      }
      // Each retry is another unknown upstream effect, so the attempts are
      // bounded rather than unlimited.
      const refused = await executeB2bCampaignRun({
        db, campaignId: campaign.id, workspaceId: scope.workspace.id,
        ownerId: scope.user.id, transportOptions: aborting,
      });
      assert.deepEqual(refused,
        { refusal: "ATTEMPTS_EXHAUSTED" });
      assert.equal(heldLeaseCount(), 0);
    } finally {
      await db.$disconnect();
    }
  });

test("AI99 b2b persistence: another tenant cannot read, claim or run a campaign",
  { skip }, async () => {
    const db = new PrismaClient();
    try {
      const mine = await fixture(db);
      const theirs = await fixture(db);
      const { campaign } = await createCampaign(db, mine);
      await executeB2bCampaignRun({
        db, campaignId: campaign.id, workspaceId: mine.workspace.id,
        ownerId: mine.user.id, transportOptions: stubbedTransport(),
      });

      // A read under the other tenant's filter finds nothing, which is what
      // makes a cross-tenant identifier a 404 rather than a disclosure.
      assert.equal(await db.b2bDiscoveryCampaign.findFirst({
        where: { id: campaign.id, workspaceId: theirs.workspace.id,
          ownerId: theirs.user.id },
      }), null);
      assert.equal(await db.b2bOrganizationObservation.count({
        where: { campaignId: campaign.id, workspaceId: theirs.workspace.id },
      }), 0);
      // The denormalized owner column is enforced too: the right workspace
      // with the wrong owner reads nothing.
      assert.equal(await db.b2bDiscoveryCampaign.findFirst({
        where: { id: campaign.id, workspaceId: mine.workspace.id,
          ownerId: theirs.user.id },
      }), null);

      // Running it under the other tenant is refused before any source access.
      for (const scope of [
        { workspaceId: theirs.workspace.id, ownerId: theirs.user.id },
        { workspaceId: theirs.workspace.id, ownerId: mine.user.id },
        { workspaceId: mine.workspace.id, ownerId: theirs.user.id },
      ]) {
        const run = await executeB2bCampaignRun({
          db, campaignId: campaign.id, ...scope,
          transportOptions: {
            resolve: async () => { throw new Error("no request may be made"); },
            request: async () => { throw new Error("no request may be made"); },
          },
        });
        assert.ok(run.refusal === "MEMBERSHIP_REVOKED" ||
          run.refusal === "CAMPAIGN_NOT_FOUND", JSON.stringify(run));
      }
      // The campaign is untouched by any of those attempts.
      const stored = await db.b2bDiscoveryCampaign.findUnique({ where: { id: campaign.id } });
      assert.equal(stored.attempt, 1);
      assert.equal(stored.status, "COMPLETED");
    } finally {
      await db.$disconnect();
    }
  });

test("AI99 b2b persistence: a revoked member cannot run a campaign they created",
  { skip }, async () => {
    const db = new PrismaClient();
    try {
      const scope = await fixture(db);
      const { campaign } = await createCampaign(db, scope);
      await db.partnerMembership.update({
        where: { id: scope.membership.id }, data: { revokedAt: new Date() },
      });
      const run = await executeB2bCampaignRun({
        db, campaignId: campaign.id, workspaceId: scope.workspace.id,
        ownerId: scope.user.id,
        transportOptions: {
          resolve: async () => { throw new Error("no request may be made"); },
          request: async () => { throw new Error("no request may be made"); },
        },
      });
      assert.deepEqual(run, { refusal: "MEMBERSHIP_REVOKED" });
      // Not claimed, not attempted, nothing stored: revocation is checked
      // inside the transaction that would otherwise take the claim.
      const stored = await db.b2bDiscoveryCampaign.findUnique({ where: { id: campaign.id } });
      assert.equal(stored.status, "QUEUED");
      assert.equal(stored.attempt, 0);
      assert.equal(stored.runLeaseToken, null);
      assert.equal(await db.b2bOrganizationObservation.count({
        where: { campaignId: campaign.id },
      }), 0);
    } finally {
      await db.$disconnect();
    }
  });

test("AI99 b2b persistence: a stale executor is fenced out of the committed row",
  { skip }, async () => {
    const db = new PrismaClient();
    try {
      const scope = await fixture(db);
      const { campaign } = await createCampaign(db, scope);
      const claim = await db.$transaction(tx => claimB2bCampaignRun(tx, {
        campaignId: campaign.id, workspaceId: scope.workspace.id,
        ownerId: scope.user.id, leaseToken: "b2b-run-first",
      }));
      assert.equal(claim.claimed, true);

      // A later attempt takes the campaign over.
      const second = await db.$transaction(tx => claimB2bCampaignRun(tx, {
        campaignId: campaign.id, workspaceId: scope.workspace.id,
        ownerId: scope.user.id, leaseToken: "b2b-run-second",
        now: new Date(Date.now() + 10 * 60_000),
      }));
      assert.equal(second.claimed, true);

      // The first executor now commits. It must write nothing.
      const stale = await db.$transaction(tx => commitB2bCampaignRun(tx, {
        campaignId: campaign.id, workspaceId: scope.workspace.id,
        ownerId: scope.user.id, leaseToken: "b2b-run-first", status: "COMPLETED",
        result: { ok: true, organizations: [], funnel: { httpRequestsIssued: 8 },
          reasonCounts: {} },
      }));
      assert.deepEqual(stale, { committed: false, reason: "LEASE_NOT_HELD" });
      const stored = await db.b2bDiscoveryCampaign.findUnique({ where: { id: campaign.id } });
      assert.equal(stored.status, "RUNNING");
      assert.equal(stored.runLeaseToken, "b2b-run-second");
      assert.equal(stored.completedAt, null);
      assert.equal(stored.httpRequestsIssued, 0);
    } finally {
      await db.$disconnect();
    }
  });

test("AI99 b2b persistence: the database refuses a promoted supplementary reference",
  { skip }, async () => {
    const db = new PrismaClient();
    try {
      const scope = await fixture(db);
      const { campaign } = await createCampaign(db, scope);
      const base = {
        campaignId: campaign.id, workspaceId: scope.workspace.id,
        ownerId: scope.user.id, registerCode: "US_SEC_EDGAR", jurisdiction: "US",
        organizationName: "Fixture Constraint Target",
        organizationNameFieldStatus: "VERIFIED_VALUE",
        entityTypeFieldStatus: "UNAVAILABLE",
        registrationStatusFieldStatus: "UNAVAILABLE",
        registeredAddress: Prisma.DbNull,
        registeredAddressFieldStatus: "UNAVAILABLE",
        verifiedOfficialWebsiteFieldStatus: "NOT_SUPPORTED_BY_SOURCE",
        supplementaryReferenceKind: "SEC_CIK",
        supplementaryReferenceValue: "9999000001",
        registryIdentifierStatus: "UNRESOLVED_NO_IDENTITY_BEARING_SOURCE",
        sourceUrl: "https://data.sec.gov/submissions/CIK9999000001.json",
        observedAt: new Date(),
        responseContentDigest: "b".repeat(64),
        evidenceDigest: "c".repeat(64),
        deduplicationKey: "d".repeat(64),
        qualificationOutcome: "QUALIFIED_SUPPLEMENTARY_EVIDENCE",
        qualificationPolicyVersion: "q1", projectionPolicyVersion: "p1",
        organizationVersion: "o1", capabilityVersion: "v1",
      };
      // The baseline row is storable.
      await db.b2bOrganizationObservation.create({ data: base });

      // Every way of representing a CIK as a verified registry identity is
      // refused by the database itself, not only by the application.
      for (const [label, patch] of [
        ["mayEstablishRegistryIdentity", { supplementaryMayEstablishIdentity: true }],
        ["registryIdentified", { registryIdentified: true,
          registryIdentifier: "9999000001" }],
        ["a resolved identifier status", {
          registryIdentifierStatus: "RESOLVED" }],
        ["an identifier without the flag", { registryIdentifier: "9999000001" }],
        ["a non-presentable outcome", { qualificationOutcome: "REVIEW_REQUIRED" }],
        ["an unverified name", { organizationNameFieldStatus: "UNAVAILABLE" }],
        ["a non-HTTPS locator", { sourceUrl: "http://data.sec.gov/x.json" }],
        ["a malformed digest", { evidenceDigest: "not-a-digest" }],
        ["a value on an unavailable field", { entityType: "operating" }],
      ]) {
        await assert.rejects(() => db.b2bOrganizationObservation.create({ data: {
          ...base, ...patch, id: undefined,
          deduplicationKey: randomUUID().replaceAll("-", "").padEnd(64, "0").slice(0, 64),
        } }), error => {
          // A CHECK or constraint violation, never a silently accepted row.
          assert.match(String(error.message), /violates check constraint|P2010|constraint/i);
          return true;
        }, label);
      }
      assert.equal(await db.b2bOrganizationObservation.count({
        where: { campaignId: campaign.id },
      }), 1);

      // A duplicate organization in the same campaign is refused outright.
      await assert.rejects(() => db.b2bOrganizationObservation.create({
        data: { ...base, id: undefined },
      }));

      // Deleting the campaign removes its organizations and nothing else.
      await db.b2bDiscoveryCampaign.delete({ where: { id: campaign.id } });
      assert.equal(await db.b2bOrganizationObservation.count({
        where: { campaignId: campaign.id },
      }), 0);
      assert.notEqual(await db.partner.findUnique({
        where: { id: scope.workspace.id },
      }), null);
    } finally {
      await db.$disconnect();
    }
  });

test("AI99 b2b persistence: the database refuses a run above the authorized ceiling",
  { skip }, async () => {
    const db = new PrismaClient();
    try {
      const scope = await fixture(db);
      // The twenty-organization pilot is a separate decision, so a writer that
      // bypassed the request contract is still refused by the table.
      await assert.rejects(() => db.b2bDiscoveryCampaign.create({ data: {
        workspaceId: scope.workspace.id, ownerId: scope.user.id,
        idempotencyKey: "b2b-" + randomUUID(), queryText: "Fixture Organization",
        queryCanonical: "fixture organization", queryDigest: "a".repeat(64),
        queryVersion: "q", registerCode: "US_SEC_EDGAR", capabilityVersion: "v1",
        discoveryVersion: "d1", maxOrganizations: 20,
      } }));
      assert.equal(await db.b2bDiscoveryCampaign.count({
        where: { workspaceId: scope.workspace.id },
      }), 0);
    } finally {
      await db.$disconnect();
    }
  });
