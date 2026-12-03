\set ON_ERROR_STOP on
-- Actual PostgreSQL DDL feasibility, synthetic fixtures only. No provider.
-- This script MUST run against the disposable accepted Slice A schema.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $guard$
BEGIN
 IF current_database()<>'rd05_disposable' OR current_user<>'rd05_migration_owner' OR session_user<>current_user OR
  EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls))
 THEN RAISE EXCEPTION 'Disposable non-superuser owner required'; END IF;
END $guard$;
INSERT INTO "Partner"(id,name) VALUES ('csyntheticworkspace01','Synthetic workspace'),('csyntheticworkspace02','Other synthetic workspace');
INSERT INTO "PartnerUser"(id,"emailNormalized","googleSub") VALUES
 ('csyntheticowner0001','fixture1@example.invalid','synthetic-google1'),('csyntheticowner0002','fixture2@example.invalid','synthetic-google2');
INSERT INTO "PartnerMembership"(id,"partnerId","userId") VALUES
 ('csyntheticmember0001','csyntheticworkspace01','csyntheticowner0001'),('csyntheticmember0002','csyntheticworkspace02','csyntheticowner0002');
INSERT INTO "ResearchCampaign"(id,"workspaceId","ownerId","idempotencyKey",query,"targetCount","planVersion",status,"updatedAt")
 VALUES ('csyntheticlegacy0001','csyntheticworkspace01','csyntheticowner0001','legacy1','synthetic query',30,'legacy','PARTIAL',CURRENT_TIMESTAMP),
 ('csyntheticlegacy0002','csyntheticworkspace02','csyntheticowner0002','legacy2','synthetic query',30,'legacy','PARTIAL',CURRENT_TIMESTAMP);
INSERT INTO "ResearchCampaignTask"(id,"campaignId","taskIndex","taskKey",query,region,facet,"resultLimit",status,"updatedAt")
 VALUES ('csynthetictask000001','csyntheticlegacy0001',0,'legacy-task1','synthetic','test','test',5,'COMPLETED',CURRENT_TIMESTAMP),
 ('csynthetictask000002','csyntheticlegacy0002',0,'legacy-task2','synthetic','test','test',5,'COMPLETED',CURRENT_TIMESTAMP);
INSERT INTO "ResearchCampaignObservation"(id,"campaignId","taskId","evidenceKey",name,category,"citationUrl",rationale)
 VALUES ('csyntheticlegacyobs1','csyntheticlegacy0001','csynthetictask000001','legacy-evidence','Synthetic Legacy Person','AI_AUTOMATION','https://fixture.example.invalid/legacy','Synthetic legacy fixture');

\ir AI98_RD05_SOURCE_ONLY_ADMISSION.sql
DO $test$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM "ResearchCampaignObservation" WHERE id='csyntheticlegacyobs1' AND "taskId"='csynthetictask000001'
    AND "citationUrl"='https://fixture.example.invalid/legacy' AND "admissionKind"='DISCOVERY_V1' AND "sourceExperimentId" IS NULL)
 THEN RAISE EXCEPTION 'Legacy observation changed'; END IF;
 BEGIN
  UPDATE "ResearchCampaignObservation" SET "taskId"=NULL WHERE id='csyntheticlegacyobs1';
  RAISE EXCEPTION 'Legacy conditional nullability accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE "ResearchCampaignObservation" SET "taskId"='csynthetictask000002' WHERE id='csyntheticlegacyobs1';
  RAISE EXCEPTION 'Cross-campaign task accepted';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;
 RAISE NOTICE 'PASS legacy parity, conditional NOT NULL, scoped discovery FK';
END $test$;
INSERT INTO "ResearchSourceExperiment"(id,"workspaceId","ownerId","idempotencyKey","contractVersion","cohortDigest","requestDigest","experimentDigest",provider,model,"priceVersion","worstCasePerCallCents","perArmCallCap","perArmCents","aggregateCallCap","aggregateCents")
 VALUES ('csyntheticexperiment01','csyntheticworkspace01','csyntheticowner0001','rd05-request1','FIXED_COHORT_SOURCE_ONLY_V1',repeat('a',64),repeat('b',64),repeat('c',64),'gemini','gemini-3-flash-preview','synthetic-price',3,20,60,40,120);
INSERT INTO "ResearchSourceExperimentCohortItem"("experimentId","identityKey","workspaceId","ownerId",name,category,reason,"sourceRecordRef","sourceUrl","observedContentSha256","observedAt","authorityRef","retentionUntil","queryDigest","itemDigest")
 SELECT 'csyntheticexperiment01','person-'||i,'csyntheticworkspace01','csyntheticowner0001','Synthetic Person '||i,'AI_AUTOMATION',
 (ARRAY['ALTERNATE_EMAIL_SOURCE','PERSON_SOURCE_REQUIRED','SHARED_SOURCE'])[1+(i%3)],'synthetic-record-'||i,'https://fixture.example.invalid/person/'||i,
 repeat('d',64),TIMESTAMP '2026-12-02 12:00:00','synthetic-authority',TIMESTAMP '2027-01-02 00:00:00',repeat('e',64),lpad(to_hex(i),64,'0')
 FROM generate_series(1,30) i;
INSERT INTO "ResearchCampaign"(id,"workspaceId","ownerId","idempotencyKey",query,"targetCount","planVersion",status,"updatedAt","admissionKind","sourceExperimentId")
 SELECT 'csyntheticarm00000'||i,'csyntheticworkspace01','csyntheticowner0001','arm-'||i,'FIXED_COHORT_SOURCE_ONLY_V1',30,'FIXED_COHORT_SOURCE_ONLY_V1','SOURCE_ADMITTED',CURRENT_TIMESTAMP,'FIXED_COHORT_SOURCE_ONLY_V1','csyntheticexperiment01'
 FROM generate_series(1,2) i;
INSERT INTO "ResearchSourceExperimentArm"("campaignId","experimentId","workspaceId","ownerId",arm,"armDigest","jobSnapshotHash")
 VALUES ('csyntheticarm000001','csyntheticexperiment01','csyntheticworkspace01','csyntheticowner0001','LEGACY_ADAPTIVE',repeat('1',64),repeat('3',64)),
 ('csyntheticarm000002','csyntheticexperiment01','csyntheticworkspace01','csyntheticowner0001','ALLOCATION_V1',repeat('2',64),repeat('4',64));
INSERT INTO "ResearchCampaignObservation"(id,"campaignId","evidenceKey",name,category,"observedAt","admissionKind","sourceExperimentId","sourceIdentityKey","sourceWorkspaceId","sourceOwnerId")
 SELECT 'csyntheticobservation'||right(a."campaignId",1)||lpad(substr(i."identityKey",8),2,'0'),a."campaignId",i."itemDigest",i.name,i.category,i."observedAt",
 'FIXED_COHORT_SOURCE_ONLY_V1',i."experimentId",i."identityKey",i."workspaceId",i."ownerId"
 FROM "ResearchSourceExperimentArm" a JOIN "ResearchSourceExperimentCohortItem" i USING ("experimentId","workspaceId","ownerId");
INSERT INTO "ResearchPersonSourceJob"(id,"campaignId","observationId","evidenceFingerprint",reason,"updatedAt")
 SELECT 'csyntheticjob'||right(o.id,3),o."campaignId",o.id,repeat('f',64),i.reason,CURRENT_TIMESTAMP
 FROM "ResearchCampaignObservation" o JOIN "ResearchSourceExperimentCohortItem" i
 ON i."experimentId"=o."sourceExperimentId" AND i."identityKey"=o."sourceIdentityKey";
SET CONSTRAINTS ALL IMMEDIATE;
DO $test$
BEGIN
 IF (SELECT count(*) FROM "ResearchCampaignObservation" WHERE "sourceExperimentId"='csyntheticexperiment01')<>60
 OR (SELECT count(*) FROM "ResearchPersonSourceJob" WHERE "campaignId" LIKE 'csyntheticarm%')<>60
 OR EXISTS(SELECT 1 FROM "ResearchPersonSourceApproval" WHERE "campaignId" LIKE 'csyntheticarm%')
 OR EXISTS(SELECT 1 FROM "ResearchCampaignTask" WHERE "campaignId" LIKE 'csyntheticarm%')
 OR EXISTS(SELECT 1 FROM "ResearchSpendReservation")
 THEN RAISE EXCEPTION 'Inert two-arm admission mismatch'; END IF;
 BEGIN
  UPDATE "ResearchCampaign" SET status='PARTIAL' WHERE id='csyntheticarm000001';
  RAISE EXCEPTION 'Legacy campaign status accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  INSERT INTO "ResearchCampaignTask"(id,"campaignId","taskIndex","taskKey",query,region,facet,"resultLimit","updatedAt")
  VALUES ('csyntheticforbiddentask','csyntheticarm000001',0,'forbidden','synthetic','test','test',5,CURRENT_TIMESTAMP);
  RAISE EXCEPTION 'Synthetic discovery task accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE "ResearchCampaignObservation" SET "citationUrl"='https://fixture.example.invalid/fake' WHERE id='csyntheticobservation101';
  RAISE EXCEPTION 'Fabricated citation accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE "ResearchCampaignObservation" SET "groundingStatus"='RESOLVED' WHERE id='csyntheticobservation101';
  RAISE EXCEPTION 'Fabricated grounding accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE "ResearchSourceExperimentCohortItem" SET reason='SHARED_SOURCE' WHERE "identityKey"='person-1';
  RAISE EXCEPTION 'Mutable cohort accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  DELETE FROM "ResearchPersonSourceJob" WHERE id='csyntheticjob101';
  RAISE EXCEPTION 'Job deletion accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE "ResearchPersonSourceJob" SET attempts=1,status='RUNNING' WHERE id='csyntheticjob101';
  RAISE EXCEPTION 'Inert job dispatch accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE "ResearchCampaignObservation" SET "personSourceProvenance"='SYNTHETIC_PROOF' WHERE id='csyntheticobservation101';
  RAISE EXCEPTION 'Inert evidence promotion accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 RAISE NOTICE 'PASS 30 shared identities, 60 separate observation/jobs, no discovery or spend, immutable provenance and inert-state protections';
END $test$;
-- Deferred completeness must reject a whole partial experiment, not only
-- validate individual rows. Each expected failure is isolated by PL/pgSQL.
SET CONSTRAINTS ALL DEFERRED;
DO $test$
BEGIN
 BEGIN
  INSERT INTO "ResearchSourceExperiment"(id,"workspaceId","ownerId","idempotencyKey","contractVersion","cohortDigest","requestDigest","experimentDigest",provider,model,"priceVersion","worstCasePerCallCents","perArmCallCap","perArmCents","aggregateCallCap","aggregateCents")
  VALUES ('csyntheticincomplete1','csyntheticworkspace01','csyntheticowner0001','incomplete','FIXED_COHORT_SOURCE_ONLY_V1',repeat('a',64),repeat('b',64),repeat('c',64),'gemini','gemini-3-flash-preview','synthetic-price',3,20,60,40,120);
  SET CONSTRAINTS ALL IMMEDIATE;
  RAISE EXCEPTION 'Incomplete experiment committed';
 EXCEPTION WHEN check_violation THEN NULL; END;
 IF EXISTS(SELECT 1 FROM "ResearchSourceExperiment" WHERE id='csyntheticincomplete1') THEN RAISE EXCEPTION 'Partial admission leaked'; END IF;
 RAISE NOTICE 'PASS deferred manifest completeness and atomic rollback';
END $test$;
SET CONSTRAINTS ALL IMMEDIATE;
DO $test$
BEGIN
 BEGIN
  INSERT INTO "ResearchPersonSourceApproval"(id,"campaignId","workspaceId","ownerId",provider,model,"priceVersion","worstCasePerCallCents","maxCalls","maxWorstCaseCents","eligibleJobCount","jobSnapshotHash","publicInspectionAuthorized","approvedAt","expiresAt","updatedAt")
  VALUES ('csyntheticapproval001','csyntheticarm000001','csyntheticworkspace01','csyntheticowner0001','gemini','gemini-3-flash-preview','synthetic-price',3,20,60,30,repeat('3',64),true,TIMESTAMP '2026-12-02 12:00:00',TIMESTAMP '2026-12-03 00:00:00',CURRENT_TIMESTAMP);
  RAISE EXCEPTION 'Approval without aggregate consent accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 RAISE NOTICE 'PASS standalone partial approval denied';
END $test$;
-- Reuse the exact paired fixture authorization in positive and negative cases.
CREATE FUNCTION pg_temp.rd05_fixture_authorize() RETURNS void LANGUAGE plpgsql AS $fixture$
BEGIN
INSERT INTO "ResearchPersonSourceApproval"(id,"campaignId","workspaceId","ownerId",provider,model,"priceVersion","worstCasePerCallCents","maxCalls","maxWorstCaseCents","eligibleJobCount","jobSnapshotHash","publicInspectionAuthorized","approvedAt","expiresAt","updatedAt","allocationPolicyVersion","allocationPolicyDigest")
 VALUES
 ('csyntheticapproval001','csyntheticarm000001','csyntheticworkspace01','csyntheticowner0001','gemini','gemini-3-flash-preview','synthetic-price',3,20,60,30,repeat('3',64),true,TIMESTAMP '2026-12-02 12:00:00',TIMESTAMP '2026-12-03 00:00:00',CURRENT_TIMESTAMP,NULL,NULL),
 ('csyntheticapproval002','csyntheticarm000002','csyntheticworkspace01','csyntheticowner0001','gemini','gemini-3-flash-preview','synthetic-price',3,20,60,30,repeat('4',64),true,TIMESTAMP '2026-12-02 12:00:00',TIMESTAMP '2026-12-03 00:00:00',CURRENT_TIMESTAMP,'ai98-source-allocation-v1',repeat('5',64));
INSERT INTO "ResearchSourceExperimentAuthorization"("experimentId","workspaceId","ownerId","controlCampaignId","treatmentCampaignId","controlApprovalId","treatmentApprovalId","approvedBy","approvedAt","expiresAt","publicInspectionAuthorized","aggregateConsent","authorizationDigest")
 VALUES ('csyntheticexperiment01','csyntheticworkspace01','csyntheticowner0001','csyntheticarm000001','csyntheticarm000002','csyntheticapproval001','csyntheticapproval002','csyntheticowner0001',TIMESTAMP '2026-12-02 12:00:00',TIMESTAMP '2026-12-03 00:00:00',true,true,repeat('6',64));

END $fixture$;
-- Check each omitted fresh field at both the inert commit boundary and the
-- same-transaction authorization boundary. Require the exact guard diagnostic.
DO $test$
DECLARE stmt text; msg text;
BEGIN
  FOREACH stmt IN ARRAY ARRAY[
    'UPDATE "ResearchPersonSourceJob" SET "proposedSourceUrl"=''https://fixture.example.invalid/proposal'' WHERE id=''csyntheticjob101''',
    'UPDATE "ResearchPersonSourceJob" SET "researchLeaseId"=''00000000-0000-4000-8000-000000000001'' WHERE id=''csyntheticjob101''',
    'UPDATE "ResearchPersonSourceJob" SET "leaseToken"=''fixture-lease'' WHERE id=''csyntheticjob101''',
    'UPDATE "ResearchPersonSourceJob" SET "leaseUntil"=CURRENT_TIMESTAMP WHERE id=''csyntheticjob101''',
    'UPDATE "ResearchPersonSourceJob" SET "lastErrorCode"=''SYNTHETIC_ERROR'' WHERE id=''csyntheticjob101''',
    'UPDATE "ResearchCampaignObservation" SET "personSourceUrl"=''https://fixture.example.invalid/proof'' WHERE id=''csyntheticobservation101''',
    'UPDATE "ResearchCampaignObservation" SET "emailTriageStatus"=''REVIEW_REQUIRED'', "emailTriageEmail"=''fixture@example.invalid'', "emailTriageDigest"=repeat(''a'',64) WHERE id=''csyntheticobservation101''',
    'UPDATE "ResearchCampaignObservation" SET "emailTriageCode"=''SYNTHETIC_ERROR'' WHERE id=''csyntheticobservation101'''
  ] LOOP
    BEGIN
      SET CONSTRAINTS ALL DEFERRED;
      EXECUTE stmt;
      SET CONSTRAINTS ALL IMMEDIATE;
      RAISE EXCEPTION 'Inert fresh-state mutation accepted';
    EXCEPTION WHEN check_violation THEN
      GET STACKED DIAGNOSTICS msg=MESSAGE_TEXT;
      IF msg<>'RD05 unauthorized job or observation progress' THEN RAISE; END IF;
    END;
    BEGIN
      SET CONSTRAINTS ALL DEFERRED;
      EXECUTE stmt;
      PERFORM pg_temp.rd05_fixture_authorize();
      RAISE EXCEPTION 'Nonfresh same-transaction authorization accepted';
    EXCEPTION WHEN check_violation THEN
      GET STACKED DIAGNOSTICS msg=MESSAGE_TEXT;
      IF msg<>'RD05 authorization must be fresh and not stopped' THEN RAISE; END IF;
    END;
    IF EXISTS(SELECT 1 FROM "ResearchSourceExperimentAuthorization")
       OR EXISTS(SELECT 1 FROM "ResearchPersonSourceApproval" WHERE "campaignId" LIKE 'csyntheticarm%')
       OR public.rd05_experiment_fresh('csyntheticexperiment01') IS NOT TRUE
    THEN RAISE EXCEPTION 'Failed authorization or mutation leaked'; END IF;
  END LOOP;
  -- Tampering after the authorization INSERT, before deferred validation.
  BEGIN
    SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.rd05_fixture_authorize();
    UPDATE "ResearchPersonSourceJob" SET "proposedSourceUrl"='https://fixture.example.invalid/late' WHERE id='csyntheticjob101';
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'Authorization transaction lost freshness';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS msg=MESSAGE_TEXT;
    IF msg<>'RD05 authorization transaction must remain fresh' THEN RAISE; END IF;
  END;
  IF EXISTS(SELECT 1 FROM "ResearchSourceExperimentAuthorization")
     OR public.rd05_experiment_fresh('csyntheticexperiment01') IS NOT TRUE
  THEN RAISE EXCEPTION 'Late mutation leaked'; END IF;
  RAISE NOTICE 'PASS shared fresh predicates at inert, authorization and deferred authorization boundaries';
END $test$;
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.rd05_fixture_authorize();
SET CONSTRAINTS ALL IMMEDIATE;
DO $test$
BEGIN
 BEGIN
  UPDATE "ResearchPersonSourceApproval" SET "maxCalls"=21 WHERE id='csyntheticapproval001';
  RAISE EXCEPTION 'Control envelope mutable';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE "ResearchPersonSourceApproval" SET "startedCalls"=21,"committedWorstCaseCents"=63 WHERE id='csyntheticapproval001';
  RAISE EXCEPTION 'Approval cap bypass';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE "ResearchPersonSourceApproval" SET "committedWorstCaseCents"=3 WHERE id='csyntheticapproval001';
  RAISE EXCEPTION 'Counter inconsistency accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  UPDATE "ResearchSourceExperimentAuthorization" SET "aggregateConsent"=false;
  RAISE EXCEPTION 'Mutable authorization accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 RAISE NOTICE 'PASS atomic paired authorization structure, immutable control approval and counter cap';
END $test$;
-- A partial stop must roll back both latch and approval changes. The accepted
-- runtime's active statuses are APPROVED/RUNNING; STOPPED is canonical.
DO $test$
DECLARE msg text;
BEGIN
  BEGIN
    SET CONSTRAINTS ALL DEFERRED;
 INSERT INTO "ResearchSourceExperimentStop"("experimentId","workspaceId","ownerId","stoppedBy","stoppedAt",reason)
 VALUES ('csyntheticexperiment01','csyntheticworkspace01','csyntheticowner0001','csyntheticowner0001',CURRENT_TIMESTAMP,'USER_STOPPED');

    UPDATE "ResearchPersonSourceApproval" SET status='STOPPED' WHERE id='csyntheticapproval001';
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'Partial paired stop accepted';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS msg=MESSAGE_TEXT;
    IF msg<>'RD05 stop requires both approvals terminal' THEN RAISE; END IF;
  END;
  IF EXISTS(SELECT 1 FROM "ResearchSourceExperimentStop")
     OR (SELECT count(*) FROM "ResearchPersonSourceApproval" WHERE "campaignId" LIKE 'csyntheticarm%' AND status='APPROVED')<>2
  THEN RAISE EXCEPTION 'Partial stop leaked'; END IF;
END $test$;
-- Synthetic already-claimed row to test the DDL settlement shape, not a
-- canonical reservation or actual ledger settlement. No provider/ledger work.
UPDATE "ResearchPersonSourceJob" SET status='RUNNING',attempts=1,
  "leaseToken"='fixture-in-flight',"leaseUntil"=CURRENT_TIMESTAMP+INTERVAL '1 hour',
  "spendReservationId"='00000000-0000-4000-8000-000000000011',
  "researchLeaseId"='00000000-0000-4000-8000-000000000012'
  WHERE id='csyntheticjob101';
UPDATE "ResearchPersonSourceApproval" SET status='RUNNING',"startedCalls"=1,"committedWorstCaseCents"=3
  WHERE id='csyntheticapproval001';
SET CONSTRAINTS ALL DEFERRED;
 INSERT INTO "ResearchSourceExperimentStop"("experimentId","workspaceId","ownerId","stoppedBy","stoppedAt",reason)
 VALUES ('csyntheticexperiment01','csyntheticworkspace01','csyntheticowner0001','csyntheticowner0001',CURRENT_TIMESTAMP,'USER_STOPPED');

UPDATE "ResearchPersonSourceApproval" SET status='STOPPED'
  WHERE "campaignId" LIKE 'csyntheticarm%' AND status IN ('APPROVED','RUNNING');
SET CONSTRAINTS ALL IMMEDIATE;
DO $test$
DECLARE msg text;
BEGIN
  IF (SELECT count(*) FROM "ResearchPersonSourceApproval" WHERE "campaignId" LIKE 'csyntheticarm%' AND status='STOPPED')<>2
  THEN RAISE EXCEPTION 'Paired stop missing'; END IF;
  BEGIN
    UPDATE "ResearchPersonSourceApproval" SET status='RUNNING' WHERE id='csyntheticapproval002';
    RAISE EXCEPTION 'Stopped approval reactivated';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS msg=MESSAGE_TEXT;
    IF msg<>'RD05 stopped experiment cannot renew approval or commitment' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE "ResearchPersonSourceApproval" SET "startedCalls"=1,"committedWorstCaseCents"=3 WHERE id='csyntheticapproval002';
    RAISE EXCEPTION 'Post-stop commitment accepted';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS msg=MESSAGE_TEXT;
    IF msg<>'RD05 stopped experiment cannot renew approval or commitment' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE "ResearchPersonSourceJob" SET status='RUNNING',attempts=1 WHERE id='csyntheticjob201';
    RAISE EXCEPTION 'Post-stop new attempt accepted';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS msg=MESSAGE_TEXT;
    IF msg<>'RD05 stopped experiment cannot start new job work' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE "ResearchPersonSourceJob" SET "leaseToken"='replacement' WHERE id='csyntheticjob101';
    RAISE EXCEPTION 'Post-stop replacement lease accepted';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS msg=MESSAGE_TEXT;
    IF msg<>'RD05 stopped experiment cannot start new job work' THEN RAISE; END IF;
  END;
  -- Existing in-flight job may finish and clear its original lease, retaining
  -- reservation and research lease identity. This is row-shape proof only.
  UPDATE "ResearchPersonSourceJob" SET status='COMPLETED',"leaseToken"=NULL,"leaseUntil"=NULL
    WHERE id='csyntheticjob101';
  IF NOT EXISTS(SELECT 1 FROM "ResearchPersonSourceJob" WHERE id='csyntheticjob101'
    AND status='COMPLETED' AND attempts=1 AND "leaseToken" IS NULL
    AND "spendReservationId"='00000000-0000-4000-8000-000000000011'
    AND "researchLeaseId"='00000000-0000-4000-8000-000000000012')
    OR (SELECT sum("committedWorstCaseCents") FROM "ResearchPersonSourceApproval" WHERE "campaignId" LIKE 'csyntheticarm%')<>3
    OR EXISTS(SELECT 1 FROM "ResearchSpendReservation")
  THEN RAISE EXCEPTION 'Stopped settlement shape or commitment changed'; END IF;
  BEGIN
    DELETE FROM "ResearchSourceExperimentStop";
    RAISE EXCEPTION 'Stop latch reset accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  RAISE NOTICE 'PASS paired stop rollback, terminalization, post-stop claim denial and existing settlement row shape';
END $test$;
-- These fixtures use dummy SHA-256-shaped strings to exercise DDL shape only.
-- Cryptographic encoding is tested separately; synthetic in-flight UUIDs
-- are not ledger reservations. No actual claim or settlement is executed.
ROLLBACK;
DO $test$
BEGIN
 IF to_regclass('public."ResearchSourceExperiment"') IS NOT NULL OR
 EXISTS(SELECT 1 FROM "ResearchCampaign" WHERE id LIKE 'csynthetic%')
 THEN RAISE EXCEPTION 'Candidate DDL or fixture escaped rollback'; END IF;
END $test$;
\echo 'RD05 actual disposable PostgreSQL candidate DDL rollback proof: PASS'
