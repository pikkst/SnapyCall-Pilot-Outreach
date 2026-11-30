# AI98 RD-02C — Restricted Audit Role Provisioning Procedure

**Status:** Engineering preparation only. READ-ONLY.  
**Applies to:** Isolated disposable PostgreSQL audit environment.  
**Prohibited:** Do not execute role creation or privilege changes against shared Neon `production` or `pilot-staging` branches without separate CTO approval.

## 1. Role name

`audit_reader`

This is the canonical role name for the RD-02C historical audit execution path. It is the existing convention used by the repository's integration test fixtures (`test/research-funnel-snapshot-loader.postgres.integration.test.js`, `test/research-funnel-snapshot-loader.test.js`, `test/research-funnel-audit-preflight.test.js`).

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
| Role memberships | `none` | Not a member of any role; prevents SET ROLE escalation |
| Direct table privileges | `SELECT` only on the 12 audit tables | No INSERT, UPDATE, DELETE, TRUNCATE |
| Column-level write privileges | none | No column-level INSERT or UPDATE on any table |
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
GRANT SELECT ON TABLE "public"."PartnerMembership" TO audit_reader;
GRANT SELECT ON TABLE "public"."PartnerUser" TO audit_reader;
GRANT SELECT ON TABLE "public"."ResearchCampaign" TO audit_reader;
GRANT SELECT ON TABLE "public"."ResearchCampaignObservation" TO audit_reader;
GRANT SELECT ON TABLE "public"."ResearchPersonSourceJob" TO audit_reader;
GRANT SELECT ON TABLE "public"."ResearchSpendReservation" TO audit_reader;
GRANT SELECT ON TABLE "public"."AuditEvent" TO audit_reader;
GRANT SELECT ON TABLE "public"."ResearchCampaignTask" TO audit_reader;
GRANT SELECT ON TABLE "public"."ResearchCampaignRun" TO audit_reader;
GRANT SELECT ON TABLE "public"."ResearchFullRun" TO audit_reader;
GRANT SELECT ON TABLE "public"."ResearchContactBatch" TO audit_reader;
GRANT SELECT ON TABLE "public"."ResearchContactBatchItem" TO audit_reader;

-- 4. Bounded session timeouts for the isolated audit execution path.
ALTER ROLE audit_reader SET statement_timeout = '30s';
ALTER ROLE audit_reader SET lock_timeout = '5s';
ALTER ROLE audit_reader SET idle_in_transaction_session_timeout = '60s';
```

No blanket access to all application tables is granted. Tables outside the 12-table audit set (e.g. `Candidate`, `CandidateEvidence`, `OutreachDraft`) receive no privileges.

## 3. Column-level grant assessment

**Assessment: table-level SELECT is the correct granularity; column-level grants are not used.**

Reasoning:
- The loader's `findMany`/`findUnique`/`count` queries reference explicit column lists, but `count(*)` and `has_table_privilege`/`information_schema` introspection do not map cleanly to column grants.
- Granting SELECT on a per-column basis for every loader-projected column is fragile: any Prisma schema or query change silently breaks the audit path with permission errors rather than a clear preflight failure.
- `PartnerUser` is only read through `requireWorkspaceMembership`, which projects `id` and `googleSub`. Table-level SELECT on `PartnerUser` is sufficient and simpler than column-level scoping.
- The preflight (`checkAuditDatabase`) already verifies the required columns exist (`REQUIRED_SCHEMA`) and that the role holds no table-level or column-level write privileges. Table-level SELECT on the 12 audit tables supports the current loader, but exposes additional columns and rows. This is a proposed operational trade-off only for an isolated, access-controlled snapshot, not proof of least possible column exposure or tenant isolation. Real-data approval remains separate.

If the CTO later requires column-level SELECT scoping, it must be paired with a preflight check that validates each column grant, and it is out of scope for RD-02C.

## 4. Effective privilege verification

Run these checks against the isolated audit database as a superuser/admin connection, never as the audit role itself:

```sql
-- Role attributes
SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolreplication,
       rolbypassrls, rolcanlogin, rolinherit
FROM pg_roles WHERE rolname = 'audit_reader';

-- Role memberships: must be empty (prevents SET ROLE escalation)
SELECT am.member::regrole AS member_role, am.roleid::regrole AS granted_role
FROM pg_auth_members am
JOIN pg_roles r ON am.member = r.oid
WHERE r.rolname = 'audit_reader';

-- No write privileges on audit tables (effective, including PUBLIC and memberships)
SELECT table_name,
       has_table_privilege('audit_reader', ('public.' || quote_ident(table_name))::regclass, 'INSERT') AS can_insert,
       has_table_privilege('audit_reader', ('public.' || quote_ident(table_name))::regclass, 'UPDATE') AS can_update,
       has_table_privilege('audit_reader', ('public.' || quote_ident(table_name))::regclass, 'DELETE') AS can_delete,
       has_table_privilege('audit_reader', ('public.' || quote_ident(table_name))::regclass, 'TRUNCATE') AS can_truncate
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('PartnerMembership','PartnerUser','ResearchCampaign','ResearchCampaignObservation',
                     'ResearchPersonSourceJob','ResearchSpendReservation','AuditEvent',
                     'ResearchCampaignTask','ResearchCampaignRun','ResearchFullRun',
                     'ResearchContactBatch','ResearchContactBatchItem')
ORDER BY table_name;

-- No write privileges outside the audit table set
SELECT table_name,
       has_table_privilege('audit_reader', ('public.' || quote_ident(table_name))::regclass, 'INSERT,UPDATE,DELETE,TRUNCATE') AS can_write
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name NOT IN ('PartnerMembership','PartnerUser','ResearchCampaign','ResearchCampaignObservation',
                         'ResearchPersonSourceJob','ResearchSpendReservation','AuditEvent',
                         'ResearchCampaignTask','ResearchCampaignRun','ResearchFullRun',
                         'ResearchContactBatch','ResearchContactBatchItem')
ORDER BY table_name;

-- No column-level write privileges anywhere in the application schema
SELECT table_name, column_name,
       has_column_privilege('audit_reader', ('public.' || quote_ident(table_name))::regclass, column_name, 'INSERT') AS can_insert,
       has_column_privilege('audit_reader', ('public.' || quote_ident(table_name))::regclass, column_name, 'UPDATE') AS can_update
FROM information_schema.columns
WHERE table_schema = 'public'
ORDER BY table_name, column_name;

-- SELECT present on exactly the audit tables (also inspect any outside-set column SELECT grants)
SELECT table_name,
       has_table_privilege('audit_reader', ('public.' || quote_ident(table_name))::regclass, 'SELECT') AS can_select
FROM information_schema.tables
WHERE table_schema = 'public'
ORDER BY table_name;

-- No schema/database CREATE
SELECT has_schema_privilege('audit_reader', 'public', 'CREATE') AS schema_create,
       has_database_privilege('audit_reader', current_database(), 'CREATE') AS database_create;

-- No table ownership
SELECT count(*) AS owned_tables
FROM pg_tables
WHERE schemaname = 'public' AND tableowner = 'audit_reader';

-- Timeouts applied at role level
SELECT rolname, rolconfig
FROM pg_roles WHERE rolname = 'audit_reader';
```

Expected results: `rolsuper=false`, `rolcreatedb=false`, `rolcreaterole=false`, `rolreplication=false`, `rolbypassrls=false`, `rolcanlogin=true`, `rolinherit=false`; no role membership rows; every `can_*` write column is `false`/`no`; `schema_create=false` and `database_create=false`; `can_select=true` only for the 12 audit tables; `owned_tables=0`; `rolconfig` contains the three timeouts.

## 5. Revocation procedure

To revoke the audit role entirely (isolated disposable environment only):

```sql
-- 1. Prevent new sessions before terminating existing ones.
ALTER ROLE audit_reader NOLOGIN;
REVOKE CONNECT ON DATABASE snapycall_pilot FROM audit_reader;

-- 2. Terminate any existing sessions using the role.
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE usename = 'audit_reader';

-- 3. Revoke remaining privileges and drop the role.
REVOKE ALL PRIVILEGES ON TABLE
  "public"."PartnerMembership","public"."PartnerUser","public"."ResearchCampaign","public"."ResearchCampaignObservation",
  "public"."ResearchPersonSourceJob","public"."ResearchSpendReservation","public"."AuditEvent",
  "public"."ResearchCampaignTask","public"."ResearchCampaignRun","public"."ResearchFullRun",
  "public"."ResearchContactBatch","public"."ResearchContactBatchItem"
FROM audit_reader;
REVOKE USAGE ON SCHEMA public FROM audit_reader;
DROP ROLE IF EXISTS audit_reader;
```

## 6. Tenant isolation boundary

Database SELECT privileges alone do **not** establish campaign-level tenant isolation. The existing application-level owner/workspace checks (`requireWorkspaceMembership`, campaign `workspaceId`/`ownerId` filters, audit `workspaceId`/`campaignId` metadata filtering) remain mandatory and are enforced inside the same repeatable-read transaction by the loader.

Assessment under the isolated audit environment model: exposing `audit_reader` SELECT on the 12 audit tables is acceptable because (a) the environment is isolated and disposable, (b) the role cannot write, (c) the role owns no tables and is a member of no roles, (d) the loader revalidates workspace membership and exact campaign ownership before returning any rows, and (e) the audit output is sanitized aggregates with no personal email addresses, names, raw page content, secrets, or provider payloads. The role is not a substitute for application authorization.

## 7. Connections and secrets

No connection string, password, or secret belongs in GitHub, PR descriptions, documentation, CI logs, or audit output. The audit role password and connection target are supplied through the approved execution manifest and operator-controlled environment at execution time only.
