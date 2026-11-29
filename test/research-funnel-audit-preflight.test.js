import test from "node:test";
import assert from "node:assert/strict";
import { preflightHistoricalFunnelAudit, validateAuditSelection } from "../server/research-funnel-audit-preflight.js";

const scope = { environment: "local-read-only", expectedDatabase: "audit", expectedRole: "audit_reader", campaignId: "cmabcdefghijklmnopqrstu", workspaceId: "cmabcdefghijklmnopqrstv", ownerId: "cmabcdefghijklmnopqrstw" };
function db({ readOnly = "on", member = true, campaign = true } = {}) {
  const tx = {
    $executeRaw: async () => 0,
    $queryRawUnsafe: async (sql, params) => tx.$queryRaw(sql),
    $queryRaw: async query => {
      const q = String(query);
      if (q.includes("pg_auth_members")) return [{ no_role_membership: true }];
      if (q.includes("has_column_privilege")) return [];
      if (q.includes("pg_tables")) return [{ owned_tables: "0" }];
      if (q.includes("information_schema")) return [
        ...[["PartnerMembership", ["partnerId", "userId", "revokedAt"]], ["PartnerUser", ["id", "googleSub"]], ["ResearchCampaign", ["id", "workspaceId", "ownerId", "status"]], ["ResearchCampaignObservation", ["campaignId"]], ["ResearchPersonSourceJob", ["campaignId"]], ["ResearchSpendReservation", ["id", "workspaceId", "ownerId"]], ["AuditEvent", ["action", "metadata"]], ["ResearchCampaignTask", ["campaignId", "status"]], ["ResearchCampaignRun", ["campaignId", "startedTasks"]], ["ResearchFullRun", ["campaignId", "status"]], ["ResearchContactBatch", ["campaignId", "status"]], ["ResearchContactBatchItem", ["batchId", "status"]]].flatMap(([table, columns]) => columns.map(column_name => ({ table_name: table, column_name }))),
      ];
      if (q.includes("quote_ident")) return [];
      return [{ database: "audit", role: "audit_reader", transaction_read_only: readOnly, rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolreplication: false, rolbypassrls: false, rolinherit: false, schema_create: false, database_create: false }];
    },
    partnerMembership: { findUnique: async () => member ? { id: "m", revokedAt: null, role: "PARTNER", user: { id: scope.ownerId, googleSub: "synthetic" } } : null },
    researchCampaign: { findFirst: async () => campaign ? { id: scope.campaignId, status: "COMPLETED" } : null },
  };
  return { $transaction: async fn => fn(tx) };
}
test("requires explicit environment and complete scope", () => {
  assert.throws(() => validateAuditSelection({ ...scope, environment: "production" }));
  assert.throws(() => validateAuditSelection({ ...scope, ownerId: "bad" }));
});
test("fails closed for unsafe read-only, revoked membership, and wrong campaign", async () => {
  assert.equal((await preflightHistoricalFunnelAudit(db({ readOnly: "off" }), scope)).code, "AUDIT_ROLE_NOT_RESTRICTED");
  assert.equal((await preflightHistoricalFunnelAudit(db({ member: false }), scope)).code, "WORKSPACE_ACCESS_REVOKED");
  assert.equal((await preflightHistoricalFunnelAudit(db({ campaign: false }), scope)).code, "CAMPAIGN_NOT_FOUND");
});
test("returns sanitized database identity for an authorized audit", async () => {
  const result = await preflightHistoricalFunnelAudit(db(), scope);
  assert.deepEqual({ ok: result.ok, role: result.role, database: result.database, readOnly: result.readOnly }, { ok: true, role: "audit_reader", database: "audit", readOnly: true });
});
