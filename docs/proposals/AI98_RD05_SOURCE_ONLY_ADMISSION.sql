-- RD-05 candidate DDL, NOT a canonical migration. Disposable review only.
-- Caller must supply a transaction and roll it back during rehearsal.
-- Baseline: accepted Slice A 16394088fed0df8675613ac13a91fd9d0afefe3a.
CREATE TABLE "ResearchSourceExperiment" (
  "id" TEXT PRIMARY KEY, "workspaceId" TEXT NOT NULL, "ownerId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "contractVersion" TEXT NOT NULL CHECK ("contractVersion"='FIXED_COHORT_SOURCE_ONLY_V1'),
  "cohortDigest" CHAR(64) NOT NULL CHECK ("cohortDigest" ~ '^[0-9a-f]{64}$'),
  "requestDigest" CHAR(64) NOT NULL CHECK ("requestDigest" ~ '^[0-9a-f]{64}$'),
  "experimentDigest" CHAR(64) NOT NULL CHECK ("experimentDigest" ~ '^[0-9a-f]{64}$'),
  "provider" TEXT NOT NULL, "model" TEXT NOT NULL, "priceVersion" TEXT NOT NULL,
  "worstCasePerCallCents" INTEGER NOT NULL CHECK ("worstCasePerCallCents"=3),
  "perArmCallCap" INTEGER NOT NULL CHECK ("perArmCallCap"=20),
  "perArmCents" INTEGER NOT NULL CHECK ("perArmCents"=60),
  "aggregateCallCap" INTEGER NOT NULL CHECK ("aggregateCallCap"=40),
  "aggregateCents" INTEGER NOT NULL CHECK ("aggregateCents"=120),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("workspaceId","ownerId","idempotencyKey"),
  UNIQUE ("id","workspaceId","ownerId"),
  FOREIGN KEY ("workspaceId","ownerId") REFERENCES "PartnerMembership"("partnerId","userId") ON DELETE RESTRICT
);
CREATE TABLE "ResearchSourceExperimentCohortItem" (
  "experimentId" TEXT NOT NULL, "identityKey" TEXT NOT NULL CHECK ("identityKey" ~ '^[a-zA-Z0-9_-]{1,128}$'),
  "workspaceId" TEXT NOT NULL, "ownerId" TEXT NOT NULL,
  "name" TEXT NOT NULL CHECK (char_length("name") BETWEEN 5 AND 160),
  "category" TEXT NOT NULL CHECK ("category" IN ('AI_AUTOMATION','COACHING','MARKETING_GROWTH','BUSINESS_STRATEGY')),
  "reason" TEXT NOT NULL CHECK ("reason" IN ('ALTERNATE_EMAIL_SOURCE','PERSON_SOURCE_REQUIRED','SHARED_SOURCE')),
  "sourceRecordRef" TEXT NOT NULL, "sourceUrl" VARCHAR(2048) NOT NULL CHECK ("sourceUrl" LIKE 'https://%'),
  "observedContentSha256" CHAR(64) NOT NULL CHECK ("observedContentSha256" ~ '^[0-9a-f]{64}$'),
  "observedAt" TIMESTAMP(3) NOT NULL, "authorityRef" TEXT NOT NULL,
  "retentionUntil" TIMESTAMP(3) NOT NULL CHECK ("retentionUntil">"observedAt"),
  "queryDigest" CHAR(64) NOT NULL CHECK ("queryDigest" ~ '^[0-9a-f]{64}$'),
  "itemDigest" CHAR(64) NOT NULL CHECK ("itemDigest" ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY ("experimentId","identityKey"),
  UNIQUE ("experimentId","identityKey","workspaceId","ownerId"),
  FOREIGN KEY ("experimentId","workspaceId","ownerId") REFERENCES "ResearchSourceExperiment"("id","workspaceId","ownerId") ON DELETE RESTRICT
);
ALTER TABLE "ResearchCampaign"
  ADD COLUMN "admissionKind" TEXT NOT NULL DEFAULT 'DISCOVERY_V1',
  ADD COLUMN "sourceExperimentId" TEXT,
  ADD CONSTRAINT rd05_campaign_origin CHECK (
    ("admissionKind"='DISCOVERY_V1' AND "sourceExperimentId" IS NULL AND "status"<>'SOURCE_ADMITTED')
    OR ("admissionKind"='FIXED_COHORT_SOURCE_ONLY_V1' AND "sourceExperimentId" IS NOT NULL AND "status"='SOURCE_ADMITTED'
      AND "query"='FIXED_COHORT_SOURCE_ONLY_V1' AND "planVersion"='FIXED_COHORT_SOURCE_ONLY_V1' AND "targetCount"=30
      AND "emailTriageStatus"='IDLE' AND "emailTriageMaxPages"=0 AND "emailTriageAuthorizedAt" IS NULL AND "emailTriageExpiresAt" IS NULL
      AND "groundingRunStatus"='IDLE' AND "groundingRunMaxSources"=0 AND "groundingRunApprovedAt" IS NULL AND "groundingRunExpiresAt" IS NULL)
  ),
  ADD CONSTRAINT rd05_campaign_scope UNIQUE ("id","sourceExperimentId","workspaceId","ownerId"),
  ADD CONSTRAINT rd05_campaign_experiment_fk FOREIGN KEY ("sourceExperimentId","workspaceId","ownerId") REFERENCES "ResearchSourceExperiment"("id","workspaceId","ownerId") ON DELETE RESTRICT;
CREATE TABLE "ResearchSourceExperimentArm" (
  "campaignId" TEXT PRIMARY KEY, "experimentId" TEXT NOT NULL, "workspaceId" TEXT NOT NULL, "ownerId" TEXT NOT NULL,
  "arm" TEXT NOT NULL CHECK ("arm" IN ('LEGACY_ADAPTIVE','ALLOCATION_V1')),
  "armDigest" CHAR(64) NOT NULL CHECK ("armDigest" ~ '^[0-9a-f]{64}$'),
  "jobSnapshotHash" CHAR(64) NOT NULL CHECK ("jobSnapshotHash" ~ '^[0-9a-f]{64}$'),
  UNIQUE ("experimentId","arm"),
  UNIQUE ("campaignId","experimentId","workspaceId","ownerId"),
  UNIQUE ("campaignId","experimentId","workspaceId","ownerId","arm"),
  FOREIGN KEY ("experimentId","workspaceId","ownerId") REFERENCES "ResearchSourceExperiment"("id","workspaceId","ownerId") ON DELETE RESTRICT,
  FOREIGN KEY ("campaignId","experimentId","workspaceId","ownerId") REFERENCES "ResearchCampaign"("id","sourceExperimentId","workspaceId","ownerId") ON DELETE RESTRICT
);
-- Existing single-column task FK is retained, and historical scope is checked
-- by the new composite FK. Do not repair mismatched history silently.
ALTER TABLE "ResearchCampaignTask" ADD CONSTRAINT rd05_task_scope UNIQUE ("id","campaignId");
ALTER TABLE "ResearchCampaignObservation"
  ALTER COLUMN "taskId" DROP NOT NULL, ALTER COLUMN "citationUrl" DROP NOT NULL, ALTER COLUMN "rationale" DROP NOT NULL,
  ADD COLUMN "admissionKind" TEXT NOT NULL DEFAULT 'DISCOVERY_V1',
  ADD COLUMN "sourceExperimentId" TEXT, ADD COLUMN "sourceIdentityKey" TEXT,
  ADD COLUMN "sourceWorkspaceId" TEXT, ADD COLUMN "sourceOwnerId" TEXT,
  ADD CONSTRAINT rd05_observation_origin CHECK (
    ("admissionKind"='DISCOVERY_V1' AND "taskId" IS NOT NULL AND "citationUrl" IS NOT NULL AND "rationale" IS NOT NULL
      AND "sourceExperimentId" IS NULL AND "sourceIdentityKey" IS NULL AND "sourceWorkspaceId" IS NULL AND "sourceOwnerId" IS NULL)
    OR ("admissionKind"='FIXED_COHORT_SOURCE_ONLY_V1' AND "taskId" IS NULL AND "citationUrl" IS NULL AND "rationale" IS NULL
      AND "sourceExperimentId" IS NOT NULL AND "sourceIdentityKey" IS NOT NULL AND "sourceWorkspaceId" IS NOT NULL AND "sourceOwnerId" IS NOT NULL)
  ),
  ADD CONSTRAINT rd05_discovery_task_scope FOREIGN KEY ("taskId","campaignId") REFERENCES "ResearchCampaignTask"("id","campaignId") ON DELETE CASCADE,
  ADD CONSTRAINT rd05_observation_arm_fk FOREIGN KEY ("campaignId","sourceExperimentId","sourceWorkspaceId","sourceOwnerId") REFERENCES "ResearchSourceExperimentArm"("campaignId","experimentId","workspaceId","ownerId") ON DELETE RESTRICT,
  ADD CONSTRAINT rd05_observation_item_fk FOREIGN KEY ("sourceExperimentId","sourceIdentityKey","sourceWorkspaceId","sourceOwnerId") REFERENCES "ResearchSourceExperimentCohortItem"("experimentId","identityKey","workspaceId","ownerId") ON DELETE RESTRICT,
  ADD CONSTRAINT rd05_observation_arm_identity UNIQUE ("campaignId","sourceIdentityKey"),
  ADD CONSTRAINT rd05_observation_job_scope UNIQUE ("id","campaignId");
ALTER TABLE "ResearchPersonSourceJob"
  ADD CONSTRAINT rd05_job_observation_scope FOREIGN KEY ("observationId","campaignId") REFERENCES "ResearchCampaignObservation"("id","campaignId") ON DELETE CASCADE;
ALTER TABLE "ResearchPersonSourceApproval" ADD CONSTRAINT rd05_approval_scope UNIQUE ("id","campaignId","workspaceId","ownerId");
CREATE TABLE "ResearchSourceExperimentAuthorization" (
  "experimentId" TEXT PRIMARY KEY, "workspaceId" TEXT NOT NULL, "ownerId" TEXT NOT NULL,
  "controlCampaignId" TEXT NOT NULL, "treatmentCampaignId" TEXT NOT NULL CHECK ("treatmentCampaignId"<>"controlCampaignId"),
  "controlArm" TEXT NOT NULL DEFAULT 'LEGACY_ADAPTIVE' CHECK ("controlArm"='LEGACY_ADAPTIVE'),
  "treatmentArm" TEXT NOT NULL DEFAULT 'ALLOCATION_V1' CHECK ("treatmentArm"='ALLOCATION_V1'),
  "controlApprovalId" TEXT NOT NULL UNIQUE, "treatmentApprovalId" TEXT NOT NULL UNIQUE CHECK ("treatmentApprovalId"<>"controlApprovalId"),
  "approvedBy" TEXT NOT NULL CHECK ("approvedBy"="ownerId"), "approvedAt" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL CHECK ("expiresAt">"approvedAt" AND "expiresAt"<="approvedAt"+INTERVAL '24 hours'),
  "publicInspectionAuthorized" BOOLEAN NOT NULL CHECK ("publicInspectionAuthorized"),
  "aggregateConsent" BOOLEAN NOT NULL CHECK ("aggregateConsent"),
  "authorizationDigest" CHAR(64) NOT NULL CHECK ("authorizationDigest" ~ '^[0-9a-f]{64}$'),
  FOREIGN KEY ("experimentId","workspaceId","ownerId") REFERENCES "ResearchSourceExperiment"("id","workspaceId","ownerId") ON DELETE RESTRICT,
  FOREIGN KEY ("controlCampaignId","experimentId","workspaceId","ownerId","controlArm") REFERENCES "ResearchSourceExperimentArm"("campaignId","experimentId","workspaceId","ownerId","arm") ON DELETE RESTRICT,
  FOREIGN KEY ("treatmentCampaignId","experimentId","workspaceId","ownerId","treatmentArm") REFERENCES "ResearchSourceExperimentArm"("campaignId","experimentId","workspaceId","ownerId","arm") ON DELETE RESTRICT,
  FOREIGN KEY ("controlApprovalId","controlCampaignId","workspaceId","ownerId") REFERENCES "ResearchPersonSourceApproval"("id","campaignId","workspaceId","ownerId") ON DELETE RESTRICT,
  FOREIGN KEY ("treatmentApprovalId","treatmentCampaignId","workspaceId","ownerId") REFERENCES "ResearchPersonSourceApproval"("id","campaignId","workspaceId","ownerId") ON DELETE RESTRICT
);
CREATE TABLE "ResearchSourceExperimentStop" (
  "experimentId" TEXT PRIMARY KEY, "workspaceId" TEXT NOT NULL, "ownerId" TEXT NOT NULL,
  "stoppedBy" TEXT NOT NULL, "stoppedAt" TIMESTAMP(3) NOT NULL,
  "reason" TEXT NOT NULL CHECK ("reason" IN ('USER_STOPPED','ACCESS_REVOKED','BILLING_UNCERTAIN','PRICE_CHANGED','AUTHORIZATION_EXPIRED','MANIFEST_INVALID','SAFETY_VIOLATION','FINANCIAL_LIMIT')),
  FOREIGN KEY ("experimentId","workspaceId","ownerId") REFERENCES "ResearchSourceExperiment"("id","workspaceId","ownerId") ON DELETE RESTRICT
);

CREATE FUNCTION rd05_immutable_binding() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN RAISE EXCEPTION 'RD05 immutable binding' USING ERRCODE='23514'; END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ResearchSourceExperiment','ResearchSourceExperimentCohortItem','ResearchSourceExperimentArm','ResearchSourceExperimentAuthorization','ResearchSourceExperimentStop'] LOOP
    EXECUTE format('CREATE TRIGGER rd05_immutable_row BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.rd05_immutable_binding()',t);
    EXECUTE format('CREATE TRIGGER rd05_immutable_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.rd05_immutable_binding()',t);
  END LOOP;
END $$;

CREATE FUNCTION rd05_campaign_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD."admissionKind"='FIXED_COHORT_SOURCE_ONLY_V1' THEN RAISE EXCEPTION 'RD05 campaign immutable' USING ERRCODE='23514'; END IF;
    RETURN OLD;
  END IF;
  IF OLD."admissionKind" IS DISTINCT FROM NEW."admissionKind" OR OLD."sourceExperimentId" IS DISTINCT FROM NEW."sourceExperimentId"
    OR (OLD."admissionKind"='FIXED_COHORT_SOURCE_ONLY_V1' AND (to_jsonb(OLD)-'updatedAt') IS DISTINCT FROM (to_jsonb(NEW)-'updatedAt'))
  THEN RAISE EXCEPTION 'RD05 campaign immutable' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rd05_campaign_guard BEFORE UPDATE OR DELETE ON "ResearchCampaign" FOR EACH ROW EXECUTE FUNCTION rd05_campaign_guard();

CREATE FUNCTION rd05_no_discovery_child() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public."ResearchCampaign" c WHERE c.id=NEW."campaignId" AND c."admissionKind"='FIXED_COHORT_SOURCE_ONLY_V1')
  THEN RAISE EXCEPTION 'RD05 ordinary discovery child forbidden' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ResearchCampaignTask','ResearchCampaignRun','ResearchFullRun','ResearchPersonSourceCycle','ResearchCampaignSource'] LOOP
    EXECUTE format('CREATE TRIGGER rd05_no_discovery_child BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.rd05_no_discovery_child()',t);
  END LOOP;
END $$;

-- One complete fresh-state predicate per row type, shared by admission and authorization.
CREATE FUNCTION rd05_observation_fresh(o public."ResearchCampaignObservation") RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $$
  SELECT ($1).status='UNVERIFIED' AND ($1)."candidateId" IS NULL
    AND ($1)."personSourceUrl" IS NULL AND ($1)."personSourceProvenance" IS NULL
    AND ($1)."personSourceVerifiedAt" IS NULL
    AND ($1)."groundingStatus"='UNCHECKED' AND ($1)."groundingResolvedUrl" IS NULL
    AND ($1)."groundingProvenance" IS NULL AND ($1)."groundingCode" IS NULL
    AND ($1)."groundingResolvedAt" IS NULL AND ($1)."groundingLeaseToken" IS NULL
    AND ($1)."groundingLeaseUntil" IS NULL
    AND ($1)."emailTriageStatus"='UNCHECKED' AND ($1)."emailTriageCode" IS NULL
    AND ($1)."emailTriageLeaseToken" IS NULL AND ($1)."emailTriageLeaseUntil" IS NULL
    AND ($1)."emailTriageEmail" IS NULL AND ($1)."emailTriageDigest" IS NULL
    AND ($1)."emailTriageAt" IS NULL
$$;
CREATE FUNCTION rd05_job_fresh(j public."ResearchPersonSourceJob") RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $$
  SELECT ($1).status='QUEUED' AND ($1).attempts=0 AND ($1)."cycleIndex"=0
    AND ($1)."spendReservationId" IS NULL AND ($1)."researchLeaseId" IS NULL
    AND ($1)."leaseToken" IS NULL AND ($1)."leaseUntil" IS NULL
    AND ($1)."proposedSourceUrl" IS NULL AND ($1)."lastErrorCode" IS NULL
$$;
CREATE FUNCTION rd05_experiment_fresh(eid text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public."ResearchPersonSourceJob" j
    JOIN public."ResearchSourceExperimentArm" a ON a."campaignId"=j."campaignId"
    WHERE a."experimentId"=$1 AND public.rd05_job_fresh(j) IS NOT TRUE
  ) AND NOT EXISTS (
    SELECT 1 FROM public."ResearchCampaignObservation" o
    WHERE o."sourceExperimentId"=$1 AND public.rd05_observation_fresh(o) IS NOT TRUE
  )
$$;

CREATE FUNCTION rd05_observation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE kind text; item public."ResearchSourceExperimentCohortItem"%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD."admissionKind"='FIXED_COHORT_SOURCE_ONLY_V1' THEN RAISE EXCEPTION 'RD05 observation immutable' USING ERRCODE='23514'; END IF;
    RETURN OLD;
  END IF;
  SELECT c."admissionKind" INTO kind FROM public."ResearchCampaign" c WHERE c.id=NEW."campaignId";
  IF kind IS DISTINCT FROM NEW."admissionKind" THEN RAISE EXCEPTION 'RD05 observation origin mismatch' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD."admissionKind" IS DISTINCT FROM NEW."admissionKind" OR
      (OLD."admissionKind"='FIXED_COHORT_SOURCE_ONLY_V1' AND ROW(OLD.id,OLD."campaignId",OLD."sourceExperimentId",OLD."sourceIdentityKey",OLD."sourceWorkspaceId",OLD."sourceOwnerId",OLD.name,OLD.category,OLD."evidenceKey",OLD."observedAt")
       IS DISTINCT FROM ROW(NEW.id,NEW."campaignId",NEW."sourceExperimentId",NEW."sourceIdentityKey",NEW."sourceWorkspaceId",NEW."sourceOwnerId",NEW.name,NEW.category,NEW."evidenceKey",NEW."observedAt"))
    THEN RAISE EXCEPTION 'RD05 observation immutable' USING ERRCODE='23514'; END IF;
  END IF;
  IF kind='FIXED_COHORT_SOURCE_ONLY_V1' THEN
    -- Discovery/grounding is never part of source-only admission. A later
    -- independently verified person source remains a distinct output field.
    IF NEW."groundingStatus"<>'UNCHECKED' OR NEW."groundingResolvedUrl" IS NOT NULL
       OR NEW."groundingProvenance" IS NOT NULL OR NEW."groundingCode" IS NOT NULL
       OR NEW."groundingResolvedAt" IS NOT NULL OR NEW."groundingLeaseToken" IS NOT NULL
       OR NEW."groundingLeaseUntil" IS NOT NULL OR NEW."emailTriageLeaseToken" IS NOT NULL
       OR NEW."emailTriageLeaseUntil" IS NOT NULL
    THEN RAISE EXCEPTION 'RD05 discovery/grounding fields forbidden' USING ERRCODE='23514'; END IF;
    SELECT * INTO item FROM public."ResearchSourceExperimentCohortItem" i WHERE i."experimentId"=NEW."sourceExperimentId" AND i."identityKey"=NEW."sourceIdentityKey";
    IF NOT FOUND OR ROW(NEW.name,NEW.category,NEW."observedAt") IS DISTINCT FROM ROW(item.name,item.category,item."observedAt")
       OR NEW."evidenceKey" IS DISTINCT FROM item."itemDigest"::text
    THEN RAISE EXCEPTION 'RD05 observation item mismatch' USING ERRCODE='23514'; END IF;
    IF TG_OP='INSERT' AND public.rd05_observation_fresh(NEW) IS NOT TRUE
    THEN RAISE EXCEPTION 'RD05 observation must be fresh' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rd05_observation_guard BEFORE INSERT OR UPDATE OR DELETE ON "ResearchCampaignObservation" FOR EACH ROW EXECUTE FUNCTION rd05_observation_guard();

CREATE FUNCTION rd05_job_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE kind text; old_kind text; admitted_reason text;
BEGIN
  IF TG_OP='DELETE' THEN
    IF EXISTS (SELECT 1 FROM public."ResearchCampaign" c WHERE c.id=OLD."campaignId" AND c."admissionKind"='FIXED_COHORT_SOURCE_ONLY_V1')
    THEN RAISE EXCEPTION 'RD05 job immutable' USING ERRCODE='23514'; END IF; RETURN OLD;
  END IF;
  SELECT c."admissionKind" INTO kind FROM public."ResearchCampaign" c WHERE c.id=NEW."campaignId";
  IF TG_OP='UPDATE' THEN
    SELECT c."admissionKind" INTO old_kind FROM public."ResearchCampaign" c WHERE c.id=OLD."campaignId";
    IF kind IS DISTINCT FROM old_kind THEN RAISE EXCEPTION 'RD05 job origin immutable' USING ERRCODE='23514'; END IF;
  END IF;
  IF TG_OP='UPDATE' AND old_kind='FIXED_COHORT_SOURCE_ONLY_V1'
     AND ROW(OLD.id,OLD."campaignId",OLD."observationId",OLD."evidenceFingerprint",OLD.reason,OLD."cycleIndex")
         IS DISTINCT FROM ROW(NEW.id,NEW."campaignId",NEW."observationId",NEW."evidenceFingerprint",NEW.reason,NEW."cycleIndex")
  THEN RAISE EXCEPTION 'RD05 job binding immutable' USING ERRCODE='23514'; END IF;
  IF kind='FIXED_COHORT_SOURCE_ONLY_V1' THEN
    SELECT i.reason INTO admitted_reason FROM public."ResearchCampaignObservation" o JOIN public."ResearchSourceExperimentCohortItem" i
      ON i."experimentId"=o."sourceExperimentId" AND i."identityKey"=o."sourceIdentityKey" WHERE o.id=NEW."observationId" AND o."campaignId"=NEW."campaignId";
    IF NOT FOUND OR NEW.reason IS DISTINCT FROM admitted_reason OR NEW."cycleIndex"<>0
      OR NEW."evidenceFingerprint" !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'RD05 job admission mismatch' USING ERRCODE='23514'; END IF;
    IF TG_OP='INSERT' AND public.rd05_job_fresh(NEW) IS NOT TRUE
    THEN RAISE EXCEPTION 'RD05 job must be fresh' USING ERRCODE='23514'; END IF;
    IF TG_OP='UPDATE' AND (NEW.attempts<OLD.attempts OR NEW.attempts>1 OR (OLD.attempts>0 AND NEW.status='QUEUED') OR
        (OLD."spendReservationId" IS NOT NULL AND NEW."spendReservationId" IS DISTINCT FROM OLD."spendReservationId"))
    THEN RAISE EXCEPTION 'RD05 job replay forbidden' USING ERRCODE='23514'; END IF;
    -- The canonical application must acquire the experiment lock before any
    -- claim/stop/settlement. This row guard is additional serial-state defense,
    -- not a replacement for the canonical ledger or lock ordering.
    IF TG_OP='UPDATE' AND EXISTS (
      SELECT 1 FROM public."ResearchSourceExperimentArm" a
      JOIN public."ResearchSourceExperimentStop" s ON s."experimentId"=a."experimentId"
      WHERE a."campaignId"=NEW."campaignId"
    ) AND (NEW.attempts IS DISTINCT FROM OLD.attempts
      OR NEW."spendReservationId" IS DISTINCT FROM OLD."spendReservationId"
      OR NEW."researchLeaseId" IS DISTINCT FROM OLD."researchLeaseId"
      OR (NEW."leaseToken" IS NOT NULL AND NEW."leaseToken" IS DISTINCT FROM OLD."leaseToken")
      OR (NEW."leaseUntil" IS NOT NULL AND NEW."leaseUntil" IS DISTINCT FROM OLD."leaseUntil")
      OR (NEW.status='RUNNING' AND OLD.status<>'RUNNING')
      OR (OLD.attempts=0 AND public.rd05_job_fresh(NEW) IS NOT TRUE))
    THEN RAISE EXCEPTION 'RD05 stopped experiment cannot start new job work' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rd05_job_guard BEFORE INSERT OR UPDATE OR DELETE ON "ResearchPersonSourceJob" FOR EACH ROW EXECUTE FUNCTION rd05_job_guard();

-- Control is deliberately legacy-null for allocation. The experiment binding
-- nevertheless freezes its whole approval envelope, just as for treatment.
CREATE FUNCTION rd05_source_approval_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public."ResearchCampaign" c WHERE c.id=NEW."campaignId" AND c."admissionKind"='FIXED_COHORT_SOURCE_ONLY_V1') THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'APPROVED' OR NEW."startedCalls"<>0 OR NEW."committedWorstCaseCents"<>0 THEN
      RAISE EXCEPTION 'RD05 approval must be fresh' USING ERRCODE='23514';
    END IF;
  ELSIF (to_jsonb(NEW)-ARRAY['status','startedCalls','committedWorstCaseCents','updatedAt']) IS DISTINCT FROM
        (to_jsonb(OLD)-ARRAY['status','startedCalls','committedWorstCaseCents','updatedAt'])
    OR NEW."startedCalls"<OLD."startedCalls" OR NEW."committedWorstCaseCents"<OLD."committedWorstCaseCents" THEN
    RAISE EXCEPTION 'RD05 approval envelope/counters immutable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' AND EXISTS (
    SELECT 1 FROM public."ResearchSourceExperimentArm" a
    JOIN public."ResearchSourceExperimentStop" s ON s."experimentId"=a."experimentId"
    WHERE a."campaignId"=NEW."campaignId"
  ) AND (NEW."startedCalls" IS DISTINCT FROM OLD."startedCalls"
    OR NEW."committedWorstCaseCents" IS DISTINCT FROM OLD."committedWorstCaseCents"
    OR NEW.status IN ('APPROVED','RUNNING')
    OR (NEW.status IS DISTINCT FROM OLD.status
      AND NOT (OLD.status IN ('APPROVED','RUNNING') AND NEW.status='STOPPED')))
  THEN RAISE EXCEPTION 'RD05 stopped experiment cannot renew approval or commitment' USING ERRCODE='23514'; END IF;
  IF NEW."startedCalls" NOT BETWEEN 0 AND 20 OR NEW."committedWorstCaseCents"<>3*NEW."startedCalls" THEN
    RAISE EXCEPTION 'RD05 approval cap/counter invalid' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rd05_source_approval_guard BEFORE INSERT OR UPDATE ON "ResearchPersonSourceApproval" FOR EACH ROW EXECUTE FUNCTION rd05_source_approval_guard();

CREATE FUNCTION rd05_authorization_fresh() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public."ResearchSourceExperimentStop" s WHERE s."experimentId"=NEW."experimentId")
    OR public.rd05_experiment_fresh(NEW."experimentId") IS NOT TRUE
    OR EXISTS (
      SELECT 1 FROM public."ResearchPersonSourceApproval" p
      JOIN public."ResearchSourceExperimentArm" a ON a."campaignId"=p."campaignId"
      WHERE a."experimentId"=NEW."experimentId"
        AND (p.status<>'APPROVED' OR p."startedCalls"<>0 OR p."committedWorstCaseCents"<>0)
    )
  THEN RAISE EXCEPTION 'RD05 authorization must be fresh and not stopped' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rd05_authorization_fresh BEFORE INSERT ON "ResearchSourceExperimentAuthorization" FOR EACH ROW EXECUTE FUNCTION rd05_authorization_fresh();

CREATE FUNCTION rd05_assert_complete(eid text) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE arm_row record; e record; auth record; n int;
BEGIN
  IF eid IS NULL THEN RETURN; END IF;
  SELECT * INTO e FROM public."ResearchSourceExperiment" WHERE id=eid;
  IF NOT FOUND THEN RAISE EXCEPTION 'RD05 experiment missing' USING ERRCODE='23514'; END IF;
  IF (SELECT count(*) FROM public."ResearchSourceExperimentCohortItem" WHERE "experimentId"=eid)<>30
    OR (SELECT count(*) FROM public."ResearchSourceExperimentArm" WHERE "experimentId"=eid)<>2
    OR (SELECT count(*) FROM public."ResearchCampaign" WHERE "sourceExperimentId"=eid)<>2
  THEN RAISE EXCEPTION 'RD05 incomplete cohort/arm manifest' USING ERRCODE='23514'; END IF;
  FOR arm_row IN SELECT * FROM public."ResearchSourceExperimentArm" WHERE "experimentId"=eid LOOP
    IF (SELECT count(*) FROM public."ResearchCampaignObservation" WHERE "campaignId"=arm_row."campaignId" AND "sourceExperimentId"=eid)<>30
       OR (SELECT count(*) FROM public."ResearchPersonSourceJob" WHERE "campaignId"=arm_row."campaignId")<>30
       OR EXISTS (SELECT 1 FROM public."ResearchCampaignTask" WHERE "campaignId"=arm_row."campaignId")
       OR EXISTS (SELECT 1 FROM public."ResearchCampaignRun" WHERE "campaignId"=arm_row."campaignId")
       OR EXISTS (SELECT 1 FROM public."ResearchFullRun" WHERE "campaignId"=arm_row."campaignId")
       OR EXISTS (SELECT 1 FROM public."ResearchPersonSourceCycle" WHERE "campaignId"=arm_row."campaignId")
    THEN RAISE EXCEPTION 'RD05 incomplete arm or forbidden discovery history' USING ERRCODE='23514'; END IF;
  END LOOP;
  SELECT count(*) INTO n FROM public."ResearchPersonSourceApproval" p JOIN public."ResearchSourceExperimentArm" a ON a."campaignId"=p."campaignId" WHERE a."experimentId"=eid;
  SELECT * INTO auth FROM public."ResearchSourceExperimentAuthorization" WHERE "experimentId"=eid;
  IF NOT FOUND THEN
    IF n<>0 THEN RAISE EXCEPTION 'RD05 approval without aggregate authorization' USING ERRCODE='23514'; END IF;
    IF public.rd05_experiment_fresh(eid) IS NOT TRUE
    THEN RAISE EXCEPTION 'RD05 unauthorized job or observation progress' USING ERRCODE='23514'; END IF;
    RETURN;
  END IF;
  IF n<>2 OR EXISTS (
    SELECT 1 FROM public."ResearchPersonSourceApproval" p JOIN public."ResearchSourceExperimentArm" a ON a."campaignId"=p."campaignId"
    WHERE a."experimentId"=eid AND (
      p."workspaceId"<>e."workspaceId" OR p."ownerId"<>e."ownerId" OR p.provider<>e.provider OR p.model<>e.model OR p."priceVersion"<>e."priceVersion"
      OR p."maxCalls"<>20 OR p."maxWorstCaseCents"<>60 OR p."worstCasePerCallCents"<>3 OR p."eligibleJobCount"<>30
      OR p."jobSnapshotHash"<>a."jobSnapshotHash" OR NOT p."publicInspectionAuthorized" OR p."expiresAt"<>auth."expiresAt" OR p."approvedAt"<>auth."approvedAt"
      OR (a.arm='LEGACY_ADAPTIVE' AND (p.id<>auth."controlApprovalId" OR p."allocationPolicyVersion" IS NOT NULL OR p."allocationPolicyDigest" IS NOT NULL))
      OR (a.arm='ALLOCATION_V1' AND (p.id<>auth."treatmentApprovalId" OR p."allocationPolicyVersion" IS DISTINCT FROM 'ai98-source-allocation-v1' OR p."allocationPolicyDigest" IS NULL))
    )
  ) THEN RAISE EXCEPTION 'RD05 authorization/arm approval mismatch' USING ERRCODE='23514'; END IF;
  -- A stop row alone is insufficient: both approvals must be non-active
  -- at the deferred boundary. Already-terminal arms keep their status.
  IF EXISTS (SELECT 1 FROM public."ResearchSourceExperimentStop" s WHERE s."experimentId"=eid)
    AND EXISTS (
      SELECT 1 FROM public."ResearchPersonSourceApproval" p
      JOIN public."ResearchSourceExperimentArm" a ON a."campaignId"=p."campaignId"
      WHERE a."experimentId"=eid AND p.status IN ('APPROVED','RUNNING')
    )
  THEN RAISE EXCEPTION 'RD05 stop requires both approvals terminal' USING ERRCODE='23514'; END IF;
END $$;
CREATE FUNCTION rd05_deferred_manifest() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE eid text;
BEGIN
  IF TG_TABLE_NAME='ResearchSourceExperiment' THEN eid:=NEW.id;
  ELSIF TG_TABLE_NAME='ResearchCampaign' THEN eid:=NEW."sourceExperimentId";
  ELSIF TG_TABLE_NAME='ResearchCampaignObservation' THEN eid:=NEW."sourceExperimentId";
  ELSIF TG_TABLE_NAME IN ('ResearchPersonSourceJob','ResearchPersonSourceApproval') THEN
    SELECT "sourceExperimentId" INTO eid FROM public."ResearchCampaign" WHERE id=NEW."campaignId";
  ELSE eid:=NEW."experimentId";
  END IF;
  PERFORM public.rd05_assert_complete(eid);
  IF TG_TABLE_NAME='ResearchSourceExperimentAuthorization' AND (
    public.rd05_experiment_fresh(eid) IS NOT TRUE OR EXISTS (
      SELECT 1 FROM public."ResearchPersonSourceApproval" p
      JOIN public."ResearchSourceExperimentArm" a ON a."campaignId"=p."campaignId"
      WHERE a."experimentId"=eid AND
        (p.status<>'APPROVED' OR p."startedCalls"<>0 OR p."committedWorstCaseCents"<>0)
    )
  ) THEN RAISE EXCEPTION 'RD05 authorization transaction must remain fresh' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ResearchSourceExperiment','ResearchSourceExperimentCohortItem','ResearchSourceExperimentArm','ResearchSourceExperimentAuthorization','ResearchSourceExperimentStop','ResearchCampaign','ResearchCampaignObservation','ResearchPersonSourceJob','ResearchPersonSourceApproval'] LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER rd05_manifest_complete AFTER INSERT OR UPDATE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.rd05_deferred_manifest()',t);
  END LOOP;
END $$;

-- Existing owner-only DDL and trigger protections from Slice A remain.
-- Candidate is not the final runtime ACL: no app privileges are granted.
REVOKE ALL ON "ResearchSourceExperiment","ResearchSourceExperimentCohortItem","ResearchSourceExperimentArm","ResearchSourceExperimentAuthorization","ResearchSourceExperimentStop" FROM PUBLIC;
REVOKE ALL ON FUNCTION rd05_observation_fresh(public."ResearchCampaignObservation"),rd05_job_fresh(public."ResearchPersonSourceJob"),rd05_experiment_fresh(text),rd05_immutable_binding(),rd05_campaign_guard(),rd05_no_discovery_child(),rd05_observation_guard(),rd05_job_guard(),rd05_source_approval_guard(),rd05_authorization_fresh(),rd05_assert_complete(text),rd05_deferred_manifest() FROM PUBLIC;
