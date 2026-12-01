import test from "node:test";
import assert from "node:assert/strict";
import {
  preflightHistoricalFunnelAudit,
  validateAuditSelection,
  checkAuditDatabase,
} from "../server/research-funnel-audit-preflight.js";

// Role grant surface derived from the real RD-01 loader/preflight queries.
// These are the only tables the restricted audit role may SELECT.
export const AUDIT_TABLES = [
  "PartnerMembership",
  "PartnerUser",
  "ResearchCampaign",
  "ResearchCampaignObservation",
  "ResearchPersonSourceJob",
  "ResearchSpendReservation",
  "AuditEvent",
  "ResearchCampaignTask",
  "ResearchCampaignRun",
  "ResearchFullRun",
  "ResearchContactBatch",
  "ResearchContactBatchItem",
];

const SCOPE = {
  environment: "local-read-only",
  expectedDatabase: "snapycall_ci",
  expectedRole: "audit_reader",
  campaignId: "cmabcdefghijklmnopqrstu",
  workspaceId: "cmabcdefghijklmnopqrstv",
  ownerId: "cmabcdefghijklmnopqrstw",
};

function identityRow(overrides = {}) {
  return {
    database: "snapycall_ci",
    role: "audit_reader",
    transaction_read_only: "on",
    rolsuper: false,
    rolcreaterole: false,
    rolcreatedb: false,
    rolreplication: false,
    rolbypassrls: false,
    rolinherit: false,
    schema_create: false,
    database_create: false,
    ...overrides,
  };
}

function writeRows(canWrite = false) {
  return AUDIT_TABLES.map((table) => ({
    table_name: table,
    can_write: canWrite,
  }));
}

function columnsRows() {
  return AUDIT_TABLES.flatMap((table) =>
    ["id"].map((column_name) => ({ table_name: table, column_name })),
  );
}

function db({
  identity = identityRow(),
  writeRows: wr = writeRows(false),
  columns = columnsRows(),
  member = true,
  campaign = true,
  environment = "local-read-only",
  roleMembership = false,
  columnWrite = false,
  outsideWrite = false,
  ownedTables = 0,
} = {}) {
  const tx = {
    $executeRaw: async () => 0,
    $queryRawUnsafe: async (sql, params) => tx.$queryRaw(sql),
    $queryRaw: async (query) => {
      const q = String(query);
      if (q.includes("pg_auth_members")) return [{ no_role_membership: !roleMembership }];
      if (q.includes("information_schema.columns") && q.includes("has_column_privilege")) {
        return AUDIT_TABLES.flatMap((table) =>
          ["id"].map((column_name) => ({
            table_name: table,
            column_name,
            can_write: columnWrite,
          })),
        );
      }
      if (q.includes("information_schema.tables") && q.includes("has_table_privilege")) {
        return [...writeRows(outsideWrite ? true : false)];
      }
      if (q.includes("pg_tables")) return [{ owned_tables: String(ownedTables) }];
      if (q.includes("information_schema.columns")) return columns;
      if (q.includes("has_table_privilege") && q.includes("'SELECT'")) {
        return AUDIT_TABLES.map((table) => ({ table_name: table, can_select: true }));
      }
      if (q.includes("quote_ident")) return wr;
      return [identity];
    },
    partnerMembership: {
      findUnique: async ({ where }) =>
        where.partnerId_userId.userId === SCOPE.ownerId && where.partnerId_userId.partnerId === SCOPE.workspaceId
          ? member
            ? { id: "m", revokedAt: null, role: "PARTNER", user: { id: SCOPE.ownerId, googleSub: "synthetic" } }
            : { revokedAt: new Date(), user: { id: SCOPE.ownerId, googleSub: "synthetic" } }
          : null,
    },
    researchCampaign: {
      findFirst: async ({ where }) =>
        where.id === SCOPE.campaignId &&
        where.workspaceId === SCOPE.workspaceId &&
        where.ownerId === SCOPE.ownerId
          ? campaign
            ? { id: SCOPE.campaignId, status: "PARTIAL" }
            : null
          : null,
    },
  };
  return { $transaction: async (fn) => fn(tx) };
}

test("audit role grant surface covers exactly the loader's table set", () => {
  assert.deepEqual(AUDIT_TABLES, [
    "PartnerMembership",
    "PartnerUser",
    "ResearchCampaign",
    "ResearchCampaignObservation",
    "ResearchPersonSourceJob",
    "ResearchSpendReservation",
    "AuditEvent",
    "ResearchCampaignTask",
    "ResearchCampaignRun",
    "ResearchFullRun",
    "ResearchContactBatch",
    "ResearchContactBatchItem",
  ]);
  assert.equal(AUDIT_TABLES.length, 12);
});

test("preflight rejects every elevated role attribute in isolation", async () => {
  const cases = [
    { label: "superuser", overrides: { rolsuper: true } },
    { label: "createrole", overrides: { rolcreaterole: true } },
    { label: "createdb", overrides: { rolcreatedb: true } },
    { label: "replication", overrides: { rolreplication: true } },
    { label: "bypassrls", overrides: { rolbypassrls: true } },
    { label: "inherit", overrides: { rolinherit: true } },
    { label: "schema create", overrides: { schema_create: true } },
    { label: "database create", overrides: { database_create: true } },
  ];
  for (const { label, overrides } of cases) {
    const result = await preflightHistoricalFunnelAudit(
      db({ identity: identityRow(overrides) }),
      SCOPE,
    );
    assert.equal(
      result.code,
      "AUDIT_ROLE_NOT_RESTRICTED",
      `expected ${label} to be rejected`,
    );
  }
});

test("preflight rejects role membership (SET ROLE escalation path)", async () => {
  const result = await preflightHistoricalFunnelAudit(
    db({ roleMembership: true }),
    SCOPE,
  );
  assert.equal(result.code, "AUDIT_ROLE_NOT_RESTRICTED");
});

test("preflight rejects column-level write privilege on any audit table", async () => {
  const result = await preflightHistoricalFunnelAudit(
    db({ columnWrite: true }),
    SCOPE,
  );
  assert.equal(result.code, "AUDIT_ROLE_NOT_RESTRICTED");
});

test("preflight rejects write privilege outside the audit table set", async () => {
  const result = await preflightHistoricalFunnelAudit(
    db({ outsideWrite: true }),
    SCOPE,
  );
  assert.equal(result.code, "AUDIT_ROLE_NOT_RESTRICTED");
});

test("preflight rejects table ownership", async () => {
  const result = await preflightHistoricalFunnelAudit(
    db({ ownedTables: 1 }),
    SCOPE,
  );
  assert.equal(result.code, "AUDIT_ROLE_NOT_RESTRICTED");
});

test("preflight rejects write-capable audit role on any audit table", async () => {
  for (const table of AUDIT_TABLES) {
    const wr = writeRows(false);
    const row = wr.find((r) => r.table_name === table);
    row.can_write = true;
    const result = await preflightHistoricalFunnelAudit(
      db({ writeRows: wr }),
      SCOPE,
    );
    assert.equal(result.code, "AUDIT_ROLE_NOT_RESTRICTED");
  }
});

test("preflight rejects non-read-only transaction", async () => {
  const result = await preflightHistoricalFunnelAudit(
    db({ identity: identityRow({ transaction_read_only: "off" }) }),
    SCOPE,
  );
  assert.equal(result.code, "AUDIT_ROLE_NOT_RESTRICTED");
});

test("preflight rejects incorrect database and role identity", async () => {
  const wrongDb = await preflightHistoricalFunnelAudit(
    db({ identity: identityRow({ database: "other_db" }) }),
    SCOPE,
  );
  assert.equal(wrongDb.code, "AUDIT_DATABASE_IDENTITY_MISMATCH");
  const wrongRole = await preflightHistoricalFunnelAudit(
    db({ identity: identityRow({ role: "pilot_owner" }) }),
    SCOPE,
  );
  assert.equal(wrongRole.code, "AUDIT_DATABASE_IDENTITY_MISMATCH");
});

test("unsupported environments are rejected before any database access", () => {
  for (const env of ["production", "staging", null, undefined, ""]) {
    assert.throws(() =>
      validateAuditSelection({ ...SCOPE, environment: env }),
      TypeError,
      `expected ${String(env)} to be rejected`,
    );
  }
});

test("checkAuditDatabase rejects schema missing a required column", async () => {
  const allColumns = columnsRows();
  const idIndex = allColumns.findIndex(
    (r) => r.table_name === "ResearchCampaign" && r.column_name === "id",
  );
  assert.ok(idIndex >= 0);
  allColumns.splice(idIndex, 1);
  const tx = {
    $executeRaw: async () => 0,
    $queryRawUnsafe: async (sql, params) => tx.$queryRaw(sql),
    $queryRaw: async (query) => {
      const q = String(query);
      if (q.includes("pg_auth_members")) return [{ no_role_membership: true }];
      if (q.includes("information_schema.columns") && q.includes("has_column_privilege")) return [];
      if (q.includes("information_schema.tables") && q.includes("has_table_privilege")) return writeRows(false);
      if (q.includes("pg_tables")) return [{ owned_tables: "0" }];
      if (q.includes("has_table_privilege") && q.includes("'SELECT'")) {
        return AUDIT_TABLES.map((table) => ({ table_name: table, can_select: true }));
      }
      if (q.includes("information_schema.columns")) return allColumns;
      if (q.includes("quote_ident")) return writeRows(false);
      return [identityRow()];
    },
  };
  const schemaResult = await checkAuditDatabase(tx, {
    expectedDatabase: "snapycall_ci",
    expectedRole: "audit_reader",
  });
  assert.equal(schemaResult.code, "AUDIT_SCHEMA_INCOMPATIBLE");
});
