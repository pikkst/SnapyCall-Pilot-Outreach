\set ON_ERROR_STOP on
-- Run as separately authenticated runtime LOGIN, never through SET ROLE.
SELECT current_database(), current_user, session_user;
DO $assert$
DECLARE
  tbl record;
  col record;
  command text;
  reads text[] := ARRAY['AdminCredential','ResearchSpendAdjustment','AuditEvent','CandidateEvidence','OutreachDraft','ResearchCampaignSource','AiSetting','PartnerGoogleConnection','PartnerGmailConnection','Candidate','Partner','PartnerUser','PartnerMembership','ResearchOwnerBudget','ResearchUserLimits','ResearchCampaign','ResearchCampaignTask','ResearchCampaignObservation','CandidateEmailVerification','CandidateMailboxVerification','CandidateDirectEmailObservation','ResearchContactBatch','ResearchContactBatchItem','ResearchCampaignRun','ResearchFullRun','ResearchPersonSourceApproval','ResearchPersonSourceCycle','ResearchPersonSourceJob','ResearchSpendReservation','ResearchSpendMonth','ResearchDailyQuota','ResearchRunLease'];
  full_updates text[] := ARRAY['AiSetting','PartnerGoogleConnection','PartnerGmailConnection','Candidate','Partner','PartnerUser','PartnerMembership','ResearchOwnerBudget','ResearchUserLimits','ResearchCampaign','ResearchCampaignTask','ResearchCampaignObservation','CandidateEmailVerification','CandidateMailboxVerification','CandidateDirectEmailObservation','ResearchContactBatch','ResearchContactBatchItem'];
  deletes text[] := ARRAY['AiSetting','PartnerGoogleConnection','PartnerGmailConnection'];
  columns_allowed text[];
  expected boolean;
BEGIN
  IF current_database() NOT IN ('pilot_test','snapycall_ci') OR current_user <> 'ai98_runtime_login'
     OR session_user <> current_user THEN RAISE EXCEPTION 'Independent disposable runtime login required'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user
    AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit OR NOT rolcanlogin))
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=current_user))
    OR pg_has_role(current_user,'ai98_migration_owner','MEMBER')
    OR pg_has_role(current_user,'pg_database_owner','MEMBER') THEN
    RAISE EXCEPTION 'Runtime role has forbidden authority or membership';
  END IF;
  IF has_database_privilege(current_user,current_database(),'CREATE')
    OR has_database_privilege(current_user,current_database(),'TEMP')
    OR has_schema_privilege(current_user,'public','CREATE')
    OR has_parameter_privilege(current_user,'session_replication_role','SET')
    OR NOT has_schema_privilege(current_user,'public','USAGE') THEN
    RAISE EXCEPTION 'Unexpected database, schema or parameter privileges';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner=(SELECT oid FROM pg_roles WHERE rolname=current_user))
    OR EXISTS (SELECT 1 FROM pg_class WHERE relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user))
    OR EXISTS (SELECT 1 FROM pg_proc WHERE proowner=(SELECT oid FROM pg_roles WHERE rolname=current_user))
    OR EXISTS (SELECT 1 FROM pg_database WHERE datdba=(SELECT oid FROM pg_roles WHERE rolname=current_user)) THEN
    RAISE EXCEPTION 'Runtime owns database objects';
  END IF;
  -- 34 AI98 relations + the 2 AI99 B2B relations. Reviewed on 2026-12-07 as
  -- this tripwire requires: "B2bDiscoveryCampaign" and
  -- "B2bOrganizationObservation" are deliberately absent from `reads`,
  -- `full_updates` and `deletes`, so the loop below now asserts that the AI98
  -- research runtime login has NO privilege of any kind on either of them. It
  -- has no reason to read B2B organization data, the grants script issues no
  -- wildcard future grant, and its ALTER DEFAULT PRIVILEGES already revokes
  -- all from this login, so the correct ACL for a new table is none.
  IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p')) <> 36 THEN
    RAISE EXCEPTION 'Unexpected relation inventory; review before changing ACL';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND has_function_privilege(current_user,p.oid,'EXECUTE')) THEN
    RAISE EXCEPTION 'Unexpected application-schema function execution grant';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='S') THEN
    RAISE EXCEPTION 'Sequence inventory changed; review explicit privileges';
  END IF;
  FOR tbl IN SELECT c.oid,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p')
  LOOP
    IF has_table_privilege(current_user,tbl.oid,'SELECT') <> (tbl.relname=ANY(reads))
       OR has_table_privilege(current_user,tbl.oid,'INSERT') <> (tbl.relname=ANY(reads) AND tbl.relname NOT IN ('AdminCredential','ResearchSpendAdjustment'))
       OR has_table_privilege(current_user,tbl.oid,'UPDATE') <> (tbl.relname=ANY(full_updates))
       OR has_table_privilege(current_user,tbl.oid,'DELETE') <> (tbl.relname=ANY(deletes))
       OR has_table_privilege(current_user,tbl.oid,'TRUNCATE')
       OR has_table_privilege(current_user,tbl.oid,'TRIGGER')
       OR has_table_privilege(current_user,tbl.oid,'REFERENCES')
       OR has_table_privilege(current_user,tbl.oid,'SELECT WITH GRANT OPTION')
       OR has_table_privilege(current_user,tbl.oid,'INSERT WITH GRANT OPTION')
       OR has_table_privilege(current_user,tbl.oid,'UPDATE WITH GRANT OPTION')
       OR has_table_privilege(current_user,tbl.oid,'DELETE WITH GRANT OPTION') THEN
      RAISE EXCEPTION 'Unexpected table ACL: %',tbl.relname;
    END IF;
    columns_allowed := CASE tbl.relname
      WHEN 'ResearchCampaignRun' THEN ARRAY['status','lastCode','startedTasks','committedWorstCaseCents','updatedAt']
      WHEN 'ResearchFullRun' THEN ARRAY['status','lastCode','updatedAt']
      WHEN 'ResearchPersonSourceApproval' THEN ARRAY['status','startedCalls','committedWorstCaseCents','updatedAt']
      WHEN 'ResearchPersonSourceCycle' THEN ARRAY['status','startedCalls','committedWorstCaseCents','updatedAt']
      WHEN 'ResearchPersonSourceJob' THEN ARRAY['status','attempts','leaseToken','leaseUntil','spendReservationId','researchLeaseId','cycleIndex','proposedSourceUrl','lastErrorCode','updatedAt']
      WHEN 'ResearchSpendReservation' THEN ARRAY['status','chargedCents','settledAt']
      WHEN 'ResearchSpendMonth' THEN ARRAY['reservedCents','settledCents']
      WHEN 'ResearchDailyQuota' THEN ARRAY['attempts']
      WHEN 'ResearchRunLease' THEN ARRAY['releasedAt']
      ELSE ARRAY[]::text[] END;
    FOR col IN SELECT attnum,attname FROM pg_attribute WHERE attrelid=tbl.oid AND attnum>0 AND NOT attisdropped
    LOOP
      expected := tbl.relname=ANY(full_updates) OR col.attname=ANY(columns_allowed);
      IF has_column_privilege(current_user,tbl.oid,col.attnum,'UPDATE') <> expected
        OR has_column_privilege(current_user,tbl.oid,col.attnum,'SELECT') <> (tbl.relname=ANY(reads))
        OR has_column_privilege(current_user,tbl.oid,col.attnum,'INSERT') <> (tbl.relname=ANY(reads) AND tbl.relname NOT IN ('AdminCredential','ResearchSpendAdjustment'))
        OR has_column_privilege(current_user,tbl.oid,col.attnum,'REFERENCES')
        OR has_column_privilege(current_user,tbl.oid,col.attnum,'UPDATE WITH GRANT OPTION')
        OR has_column_privilege(current_user,tbl.oid,col.attnum,'SELECT WITH GRANT OPTION')
        OR has_column_privilege(current_user,tbl.oid,col.attnum,'INSERT WITH GRANT OPTION') THEN
        RAISE EXCEPTION 'Unexpected column ACL: %.%',tbl.relname,col.attname;
      END IF;
    END LOOP;
  END LOOP;
  FOREACH command IN ARRAY ARRAY[
    'UPDATE public."AuditEvent" SET "action"=''forbidden'' WHERE false',
    'DELETE FROM public."AuditEvent" WHERE false',
    'TRUNCATE public."AuditEvent"',
    'ALTER TABLE public."AuditEvent" ADD COLUMN forbidden integer',
    'ALTER TABLE public."AuditEvent" OWNER TO ai98_runtime_login',
    'CREATE TABLE public.ai98_forbidden (id integer)',
    'CREATE TEMP TABLE ai98_forbidden (id integer)',
    'CREATE FUNCTION public.ai98_forbidden() RETURNS int LANGUAGE sql AS ''SELECT 1''',
    'SELECT * FROM public."_prisma_migrations"',
    'SELECT * FROM public."ResearchReconciliationOutbox"',
    'SET ROLE ai98_migration_owner',
    'SET session_replication_role=replica',
    'UPDATE public."ResearchPersonSourceApproval" SET "maxCalls"=1 WHERE false',
    'UPDATE public."ResearchPersonSourceCycle" SET "allocationPolicyDigest"=NULL WHERE false'
  ] LOOP
    BEGIN
      EXECUTE command;
      RAISE EXCEPTION 'Forbidden statement succeeded: %',command;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'SQLSTATE 42501 verified: %',command;
    END;
  END LOOP;
END $assert$;
BEGIN;
INSERT INTO public."AuditEvent" ("id","actorId","action") VALUES ('ai98-210-acl-probe','fixture','fixture.acl.append');
DO $positive$
BEGIN
  IF (SELECT count(*) FROM public."AuditEvent" WHERE id='ai98-210-acl-probe') <> 1 THEN
    RAISE EXCEPTION 'Runtime audit append/read failed';
  END IF;
END $positive$;
ROLLBACK;
-- Sanitized effective privileges, not credential values.
SELECT c.relname AS relation,
  has_table_privilege(current_user,c.oid,'SELECT') AS sel,
  has_table_privilege(current_user,c.oid,'INSERT') AS ins,
  has_table_privilege(current_user,c.oid,'UPDATE') AS upd_all,
  has_table_privilege(current_user,c.oid,'DELETE') AS del,
  (SELECT string_agg(a.attname,',' ORDER BY a.attname)
    FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
      AND has_column_privilege(current_user,c.oid,a.attnum,'UPDATE')) AS update_columns
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relkind IN ('r','p') ORDER BY c.relname;
SELECT defaclrole::regrole,defaclnamespace,defaclobjtype,defaclacl FROM pg_default_acl
ORDER BY defaclrole,defaclnamespace,defaclobjtype;
