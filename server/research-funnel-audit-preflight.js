// Fail-closed preflight for the RD-01 historical audit. Labels are never
// treated as authorization; database identity and effective read-only state
// are checked in the same transaction used by the snapshot loader.
import { requireWorkspaceMembership } from "./workspace-access.js";

const ID = /^c[a-z0-9]{10,40}$/;
const ALLOWED_ENVIRONMENTS = new Set(["local-read-only", "staging-read-only"]);
const TERMINAL_CAMPAIGN_STATUSES = new Set(["COMPLETED", "PARTIAL"]);
const AUDIT_TABLES = ["PartnerMembership", "PartnerUser", "ResearchCampaign", "ResearchCampaignObservation", "ResearchPersonSourceJob", "ResearchSpendReservation", "AuditEvent", "ResearchCampaignTask", "ResearchCampaignRun", "ResearchFullRun", "ResearchContactBatch", "ResearchContactBatchItem"];
const REQUIRED_SCHEMA = new Map([
  ["PartnerMembership", ["partnerId", "userId", "revokedAt"]],
  ["PartnerUser", ["id", "googleSub"]],
  ["ResearchCampaign", ["id", "workspaceId", "ownerId", "status"]],
  ["ResearchCampaignObservation", ["campaignId"]],
  ["ResearchPersonSourceJob", ["campaignId"]],
  ["ResearchSpendReservation", ["id", "workspaceId", "ownerId"]],
  ["AuditEvent", ["action", "metadata"]],
  ["ResearchCampaignTask", ["campaignId", "status"]],
  ["ResearchCampaignRun", ["campaignId", "startedTasks"]],
  ["ResearchFullRun", ["campaignId", "status"]],
  ["ResearchContactBatch", ["campaignId", "status"]],
  ["ResearchContactBatchItem", ["batchId", "status"]],
]);

function valuesList() {
  return AUDIT_TABLES.map((t) => `('${t}')`).join(", ");
}

export function validateAuditSelection({ environment, campaignId, workspaceId, ownerId } = {}) {
  if (!ALLOWED_ENVIRONMENTS.has(environment)) throw new TypeError("Explicit read-only audit environment required");
  for (const [value, label] of [[campaignId, "campaignId"], [workspaceId, "workspaceId"], [ownerId, "ownerId"]]) {
    if (!ID.test(value ?? "")) throw new TypeError(`Valid ${label} required`);
  }
  return Object.freeze({ environment, campaignId, workspaceId, ownerId });
}

export async function checkAuditDatabase(tx, selection) {
  const expectedDatabase = selection.expectedDatabase;
  const expectedRole = selection.expectedRole;
  if (!expectedDatabase || !expectedRole) return Object.freeze({ ok: false, code: "AUDIT_DATABASE_IDENTITY_UNCONFIGURED" });
  const [identity] = await tx.$queryRaw`SELECT current_database() AS database, current_user AS role, current_setting('transaction_read_only') AS transaction_read_only, r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolbypassrls, r.rolinherit, has_schema_privilege(current_user, 'public', 'CREATE') AS schema_create, has_database_privilege(current_user, current_database(), 'CREATE') AS database_create FROM pg_roles r WHERE r.rolname = current_user`;
  if (!identity || identity.database !== expectedDatabase || identity.role !== expectedRole) return Object.freeze({ ok: false, code: "AUDIT_DATABASE_IDENTITY_MISMATCH" });
  // Effective role-attribute restrictions: no superuser, no role creation, no
  // database creation, no replication, no RLS bypass, no inherited privileges,
  // no schema/database CREATE. Role membership is checked separately (SET ROLE
  // escalation path).
  if (identity.transaction_read_only !== "on" || identity.rolsuper || identity.rolcreaterole || identity.rolcreatedb || identity.rolreplication || identity.rolbypassrls || identity.rolinherit || identity.schema_create || identity.database_create) {
    return Object.freeze({ ok: false, code: "AUDIT_ROLE_NOT_RESTRICTED" });
  }
  // Role membership check: the audit role must not be a member of any role,
  // otherwise SET ROLE can escalate to inherited privileges.
  const [membership] = await tx.$queryRaw`SELECT NOT EXISTS (
    SELECT 1 FROM pg_auth_members am
    WHERE am.member = (SELECT oid FROM pg_roles WHERE rolname = current_user)
  ) AS no_role_membership`;
  if (!membership || membership.no_role_membership !== true) {
    return Object.freeze({ ok: false, code: "AUDIT_ROLE_NOT_RESTRICTED" });
  }
  // Write privileges on the audit table set (table-level).
  const writePrivilegesSql = `SELECT table_name, has_table_privilege(current_user, 'public.' || quote_ident(table_name), 'INSERT,UPDATE,DELETE,TRUNCATE') AS can_write FROM (VALUES ${valuesList()}) AS tables(table_name)`;
  const writePrivileges = await tx.$queryRawUnsafe(writePrivilegesSql);
  if (writePrivileges.some(row => row.can_write)) return Object.freeze({ ok: false, code: "AUDIT_ROLE_NOT_RESTRICTED" });
  // Write privileges outside the audit table set must not exist (table-level).
  // Reject both writes anywhere and SELECT on non-audit tables (fail-closed).
  const outsideWritePrivilegesSql = `SELECT table_name, has_table_privilege(current_user, ('public.' || quote_ident(table_name))::regclass, 'INSERT,UPDATE,DELETE,TRUNCATE') AS can_write, has_table_privilege(current_user, ('public.' || quote_ident(table_name))::regclass, 'SELECT') AS can_select FROM information_schema.tables WHERE table_schema = 'public'`;
  const outsideWritePrivileges = await tx.$queryRawUnsafe(outsideWritePrivilegesSql);
  if (outsideWritePrivileges.some(row => row.can_write || (row.can_select === true && !AUDIT_TABLES.includes(row.table_name)))) return Object.freeze({ ok: false, code: "AUDIT_ROLE_NOT_RESTRICTED" });
  // Column-level privileges must be checked across the application schema.
  // Reject both writes anywhere and SELECT on non-audit tables (fail-closed).
  const auditTables = new Set(AUDIT_TABLES);
  const auditTablesLower = new Set(AUDIT_TABLES.map((t) => t.toLowerCase()));
  const columnWriteSql = `SELECT table_name, column_name, has_column_privilege(current_user, ('public.' || quote_ident(table_name))::regclass, column_name, 'INSERT,UPDATE') AS can_write, has_column_privilege(current_user, ('public.' || quote_ident(table_name))::regclass, column_name, 'SELECT') AS can_select FROM information_schema.columns WHERE table_schema = 'public'`;
  const columnWriteRows = await tx.$queryRawUnsafe(columnWriteSql);
  if (columnWriteRows.some(row => row.can_write || (row.can_select === true && !auditTables.has(row.table_name)))) return Object.freeze({ ok: false, code: "AUDIT_ROLE_NOT_RESTRICTED" });
  // Table ownership must not exist (no ownership of application tables).
  const [ownership] = await tx.$queryRaw`SELECT count(*) AS owned_tables FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user`;
  if (!ownership || Number(ownership.owned_tables) > 0) return Object.freeze({ ok: false, code: "AUDIT_ROLE_NOT_RESTRICTED" });
  // Approved SELECT privilege surface: audit_reader must have SELECT on every
  // audit table. Check SELECT authorization BEFORE schema compatibility because
  // information_schema column visibility depends on table-level SELECT privilege.
  const selectPrivilegesSql = `SELECT table_name, has_table_privilege(current_user, 'public.' || quote_ident(table_name), 'SELECT') AS can_select FROM (VALUES ${valuesList()}) AS tables(table_name)`;
  const selectPrivileges = await tx.$queryRawUnsafe(selectPrivilegesSql);
  if (selectPrivileges.some(row => row.can_select !== true)) return Object.freeze({ ok: false, code: "AUDIT_SELECT_SURFACE_INCOMPLETE" });
  // Schema compatibility: required columns must exist on each audit table.
  // Only checked after SELECT is verified so information_schema.columns
  // is guaranteed visible for all audit tables.
  const columnsSql = `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`;
  const columns = await tx.$queryRawUnsafe(columnsSql);
  const found = new Map();
  for (const row of columns) {
    const key = String(row.table_name).toLowerCase();
    if (!auditTablesLower.has(key)) continue;
    found.set(key, [...(found.get(key) ?? []), row.column_name]);
  }
  const schemaCompatible = [...REQUIRED_SCHEMA].every(([table, required]) =>
    required.every(column => found.get(table.toLowerCase())?.includes(column)));
  if (!schemaCompatible) return Object.freeze({ ok: false, code: "AUDIT_SCHEMA_INCOMPATIBLE" });
  return Object.freeze({ ok: true, database: identity.database, role: identity.role, schemaCompatible });
}

export async function preflightHistoricalFunnelAudit(db, selection) {
  const scope = validateAuditSelection(selection);
  if (!db || typeof db.$transaction !== "function") throw new TypeError("Database client required");
  return db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const database = await checkAuditDatabase(tx, selection);
    if (!database.ok) return database;
    const membership = await requireWorkspaceMembership(tx, { workspaceId: scope.workspaceId, userId: scope.ownerId });
    if (!membership) return Object.freeze({ ok: false, code: "WORKSPACE_ACCESS_REVOKED" });
    const campaign = await tx.researchCampaign.findFirst({ where: { id: scope.campaignId, workspaceId: scope.workspaceId, ownerId: scope.ownerId }, select: { id: true, status: true } });
    if (!campaign) return Object.freeze({ ok: false, code: "CAMPAIGN_NOT_FOUND" });
    if (!TERMINAL_CAMPAIGN_STATUSES.has(campaign.status)) return Object.freeze({ ok: false, code: "CAMPAIGN_NOT_TERMINAL" });
    return Object.freeze({ ok: true, scope, database: database.database, role: database.role, schemaCompatible: database.schemaCompatible, campaignStatus: campaign.status, readOnly: true });
  }, { isolationLevel: "RepeatableRead" });
}
