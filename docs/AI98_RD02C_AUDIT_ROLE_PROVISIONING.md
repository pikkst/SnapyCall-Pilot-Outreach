# AI98 RD-02C — Restricted Audit Role Provisioning Procedure

**Status:** Engineering preparation only. READ-ONLY.  
**Applies to:** Isolated disposable PostgreSQL audit environment.  
**Prohibited:** Do not execute role creation or privilege changes against shared Neon `production` or `pilot-staging` branches without separate CTO approval.

## 1. Role name

`audit_reader`

This is the canonical role name for the RD-02C historical audit execution path. It is the existing convention used by the repository's integration test fixtures (`test/research-funnel-snapshot-loader.postgres.integration.test.js`, `test/research-funnel-snapshot-loader.test.js`, `test/research-funnel-audit-preflight.test.js`). The directive's provisional suggestion `pilot_research_audit` is superseded by this existing convention.

## 2. Role attributes (fail-closed least privilege)

The role must be provisioned with exactly these attributes and nothing more:

| Attribute | Required value | Rationale |
|---|---|---|
| `rolsuper` | `false` | No superuser |
| `rolcreatedb` | `false` | No database creation |
| `rolcreaterole` | `false` | No role creation |
| `rolreplication` | `false` | No replication |
| `rolbypassrls` | `false` | No RLS bypass |
| `rolcanlogin` | `true` (isolated env only) | Audit path connects as this role; password set out-of-band, never committed |
| `rolinherit` | `false` | No inherited elevated role privileges |
| Owns tables/schemas | `none` | No ownership of application tables or schemas |
| Direct table privileges | `SELECT` only on the 12 audit tables | No INSERT, UPDATE, DELETE, TRUNCATE |
| Schema/database CREATE | none | No schema or database CREATE privileges |

Provisioning SQL (run against the isolated disposable audit database only):

```sql
-- 1. Create the restricted audit role. Password is set out-of-band by the
--    authorized operator and is never stored in the repository, PR, or logs.
CREATE ROLE audit_reader
  LOGIN
  NOSUPERUSER
  NOCREATEDB
  NOCREATEROLE
  NOREPLICATION
  NOBYPASSRLS
  NOINHERIT;

-- 2. Connect + schema usage only.
GRANT CONNECT ON DATABASE snapycall_pilot TO audit_reader;
GRANT USAGE ON SCHEMA public TO audit_reader;

-- 3. Exact SELECT grants derived from the real RD-01 loader/preflight queries
--    (server/research-funnel-snapshot-loader.js, server/research-funnel-audit-preflight.js).
GRANT SELECT ON TABLE "PartnerMembership" TO audit_reader;
GRANT SELECT ON TABLE "PartnerUser" TO audit_reader;
GRANT SELECT ON TABLE "ResearchCampaign" TO audit_reader;
GRANT SELECT ON TABLE "ResearchCampaignObservation" TO audit_reader;
GRANT SELECT ON TABLE "ResearchPersonSourceJob" TO audit_reader;
GRANT SELECT ON TABLE "ResearchSpendReservation" TO audit_reader;
GRANT SELECT ON TABLE "ResearchCampaignTask" TO audit_reader;
GRANT SELECT ON TABLE "ResearchCampaignRun" TO audit_reader;
GRANT SELECT ON TABLE "ResearchFullRun" TO audit_reader;
GRANT SELECT ON TABLE "ResearchContactBatch" TO audit_reader;
GRANT SELECT ON TABLE "ResearchContactBatchItem" TO audit_reader;
GRANT SELECT ON TABLE "AuditEvent" TO audit_reader;

-- 4. Bounded session timeouts for the isolated audit execution path.
ALTER ROLE audit_reader SET statement_timeout = '30s';
ALTER ROLE audit_reader SET lock_timeout = '5s';
ALTER ROLE audit_reader SET idle_in_transaction_session_timeout = '60s';
```

No blanket access to all application tables is granted. Tables outside the 12-table audit set (e.g. `Candidate`, `PartnerUser`, `CandidateEvidence`, `OutreachDraft`) receive no privileges.

## 3. Column-level grant assessment

**Assessment: table-level SELECT is the correct granularity; column-level grants are not used.**

Reasoning:
- The loader's `findMany`/`findUnique`/`count` queries reference explicit column lists, but `count(*)` and `has_table_privilege`/`information_schema` introspection do not map cleanly to column grants.
- Granting SELECT on a per-column basis for every loader-projected column is fragile: any Prisma schema or query change silently breaks the audit path with permission errors rather than a clear preflight failure.
- The preflight (`checkAuditDatabase`) already verifies the required columns exist (`REQUIRED_SCHEMA`) and that the role holds no write privileges. Table-level SELECT on the 11 audit tables satisfies all legitimate loader queries without over-granting.

If the CTO later requires column-level scoping, it must be paired with a preflight check that validates each column grant, and it is out of scope for RD-02C.

## 4. Effective privilege verification

Run these checks against the isolated audit database as a superuser/admin connection, never as the audit role itself:

```sql
-- Role attributes
SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolreplication,
       rolbypassrls, rolcanlogin, rolinherit
FROM pg_roles WHERE rolname = 'audit_reader';

-- No write privileges on audit tables (effective, including PUBLIC and memberships)
SELECT table_name,
       has_table_privilege('audit_reader', 'public.' || table_name, 'INSERT') AS can_insert,
       has_table_privilege('audit_reader', 'public.' || table_name, 'UPDATE') AS can_update,
       has_table_privilege('audit_reader', 'public.' || table_name, 'DELETE') AS can_delete,
       has_table_privilege('audit_reader', 'public.' || table_name, 'TRUNCATE') AS can_truncate
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('PartnerMembership','ResearchCampaign','ResearchCampaignObservation',
                     'ResearchPersonSourceJob','ResearchSpendReservation','AuditEvent',
                     'ResearchCampaignTask','ResearchCampaignRun','ResearchFullRun',
                     'ResearchContactBatch','ResearchContactBatchItem')
ORDER BY table_name;

-- SELECT present on exactly the audit tables
SELECT table_name,
       has_table_privilege('audit_reader', 'public.' || table_name, 'SELECT') AS can_select
FROM information_schema.tables
WHERE table_schema = 'public'
ORDER BY table_name;

-- No schema/database CREATE
SELECT has_schema_privilege('audit_reader', 'public', 'CREATE') AS schema_create,
       has_database_privilege('audit_reader', current_database(), 'CREATE') AS database_create;

-- Grants visible through information_schema (includes PUBLIC and membership inheritance)
SELECT grantee, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN (...audit tables...)
ORDER BY grantee, table_name, privilege_type;

-- Timeouts applied at role level
SELECT rolname, rolconfig
FROM pg_roles WHERE rolname = 'audit_reader';
```

Expected results: `rolsuper=false`, `rolcreatedb=false`, `rolcreaterole=false`, `rolreplication=false`, `rolbypassrls=false`, `rolcanlogin=true`, `rolinherit=false`; every `can_*` write column is `false`/`no`; `schema_create=false` and `database_create=false`; `can_select=true` only for the 11 audit tables; `rolconfig` contains the three timeouts.

## 5. Revocation procedure

To revoke the audit role entirely (isolated disposable environment only):

```sql
REVOKE ALL PRIVILEGES ON TABLE
  "PartnerMembership","PartnerUser","ResearchCampaign","ResearchCampaignObservation",
  "ResearchPersonSourceJob","ResearchSpendReservation","AuditEvent",
  "ResearchCampaignTask","ResearchCampaignRun","ResearchFullRun",
  "ResearchContactBatch","ResearchContactBatchItem"
FROM audit_reader;
REVOKE USAGE ON SCHEMA public FROM audit_reader;
REVOKE CONNECT ON DATABASE snapycall_pilot FROM audit_reader;
DROP ROLE IF EXISTS audit_reader;
```

Terminate any existing sessions using the role before dropping:
```sql
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE usename = 'audit_reader';
```

## 6. Tenant isolation boundary

Database SELECT privileges alone do **not** establish campaign-level tenant isolation. The existing application-level owner/workspace checks (`requireWorkspaceMembership`, campaign `workspaceId`/`ownerId` filters, audit `workspaceId`/`campaignId` metadata filtering) remain mandatory and are enforced inside the same repeatable-read transaction by the loader.

Assessment under the isolated audit environment model: exposing `audit_reader` SELECT on the 11 audit tables is acceptable because (a) the environment is isolated and disposable, (b) the role cannot write, (c) the loader revalidates workspace membership and exact campaign ownership before returning any rows, and (d) the audit output is sanitized aggregates with no personal email addresses, names, raw page content, secrets, or provider payloads. The role is not a substitute for application authorization.

## 7. Connections and secrets

No connection string, password, or secret belongs in GitHub, PR descriptions, documentation, CI logs, or audit output. The audit role password and connection target are supplied through the approved execution manifest and operator-controlled environment at execution time only.
