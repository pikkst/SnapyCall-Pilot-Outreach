-- AI98 / PR #209: accepted candidate at 6db4f0bcf8ff74db9931bd9a1236fcdadc8be126
-- Original Git blob: 8934d40bf7b4612269d71295b0a957ea24f74e54
-- Transaction wrapper only; accepted SQL statements below are unchanged.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
-- statement
ALTER TABLE "ResearchFullRun"
  ADD COLUMN "allocationPolicyVersion" TEXT,
  ADD COLUMN "allocationPolicyDigest" CHAR(64),
  ADD CONSTRAINT "ResearchFullRun_allocation_policy_pair"
  CHECK (("allocationPolicyVersion" IS NULL AND "allocationPolicyDigest" IS NULL) OR
    ("allocationPolicyVersion" IS NOT NULL AND "allocationPolicyDigest" IS NOT NULL
      AND "allocationPolicyVersion" = 'ai98-source-allocation-v1'
      AND "allocationPolicyDigest" ~ '^[0-9a-f]{64}$'));
-- statement
ALTER TABLE "ResearchPersonSourceApproval"
  ADD COLUMN "allocationPolicyVersion" TEXT,
  ADD COLUMN "allocationPolicyDigest" CHAR(64),
  ADD CONSTRAINT "ResearchPersonSourceApproval_allocation_policy_pair"
  CHECK (("allocationPolicyVersion" IS NULL AND "allocationPolicyDigest" IS NULL) OR
    ("allocationPolicyVersion" IS NOT NULL AND "allocationPolicyDigest" IS NOT NULL
      AND "allocationPolicyVersion" = 'ai98-source-allocation-v1'
      AND "allocationPolicyDigest" ~ '^[0-9a-f]{64}$'));
-- statement
ALTER TABLE "ResearchPersonSourceCycle"
  ADD COLUMN "allocationPolicyVersion" TEXT,
  ADD COLUMN "allocationPolicyDigest" CHAR(64),
  ADD CONSTRAINT "ResearchPersonSourceCycle_allocation_policy_pair"
  CHECK (("allocationPolicyVersion" IS NULL AND "allocationPolicyDigest" IS NULL) OR
    ("allocationPolicyVersion" IS NOT NULL AND "allocationPolicyDigest" IS NOT NULL
      AND "allocationPolicyVersion" = 'ai98-source-allocation-v1'
      AND "allocationPolicyDigest" ~ '^[0-9a-f]{64}$'));
-- statement
CREATE FUNCTION "ai98_guard_allocation_policy_v1"() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE mutable_keys text[];
BEGIN
  -- Freeze the logical identity even for legacy rows: moving a legacy row
  -- out of its unique key would otherwise permit a replacement enrollment.
  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."campaignId" IS DISTINCT FROM OLD."campaignId"
    OR NEW."workspaceId" IS DISTINCT FROM OLD."workspaceId"
    OR NEW."ownerId" IS DISTINCT FROM OLD."ownerId"
    OR (to_jsonb(NEW)->'cycleIndex') IS DISTINCT FROM (to_jsonb(OLD)->'cycleIndex') THEN
    RAISE EXCEPTION 'ALLOCATION_APPROVAL_IDENTITY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF NEW."allocationPolicyVersion" IS DISTINCT FROM OLD."allocationPolicyVersion"
    OR NEW."allocationPolicyDigest" IS DISTINCT FROM OLD."allocationPolicyDigest" THEN
    RAISE EXCEPTION 'ALLOCATION_POLICY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF OLD."allocationPolicyVersion" IS NOT NULL THEN
    IF TG_TABLE_NAME = 'ResearchFullRun' THEN
      mutable_keys := ARRAY['status','lastCode','updatedAt'];
    ELSE
      mutable_keys := ARRAY['status','startedCalls','committedWorstCaseCents','updatedAt'];
    END IF;
    IF (to_jsonb(NEW) - mutable_keys) IS DISTINCT FROM (to_jsonb(OLD) - mutable_keys) THEN
      RAISE EXCEPTION 'ALLOCATION_ENVELOPE_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
-- statement
CREATE TRIGGER "ai98_full_allocation_policy_immutable"
BEFORE UPDATE ON "ResearchFullRun" FOR EACH ROW EXECUTE FUNCTION "ai98_guard_allocation_policy_v1"();
-- statement
CREATE TRIGGER "ai98_initial_allocation_policy_immutable"
BEFORE UPDATE ON "ResearchPersonSourceApproval" FOR EACH ROW EXECUTE FUNCTION "ai98_guard_allocation_policy_v1"();
-- statement
CREATE TRIGGER "ai98_cycle_allocation_policy_immutable"
BEFORE UPDATE ON "ResearchPersonSourceCycle" FOR EACH ROW EXECUTE FUNCTION "ai98_guard_allocation_policy_v1"();
-- statement
CREATE FUNCTION "ai98_guard_allocation_history_removal_v1"() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  -- Applies to legacy too: deleting a legacy row would allow a new insert
  -- to silently enroll a previously approved campaign. No status bypass.
  RAISE EXCEPTION 'ALLOCATION_APPROVAL_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
END;
$$;
-- statement
CREATE FUNCTION "ai98_guard_allocation_lineage_insert_v1"() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  charter public."ResearchFullRun"%ROWTYPE;
  initial public."ResearchPersonSourceApproval"%ROWTYPE;
  has_enrolled_cycle boolean;
  has_cycle boolean;
  enrolled boolean;
  campaign_scope boolean;
BEGIN
  -- Use the existing campaign lock, also used by canonical approval paths.
  -- Serialize cross-table fresh inserts, even when both were initially legacy.
  SELECT ("workspaceId" = NEW."workspaceId" AND "ownerId" = NEW."ownerId")
    INTO campaign_scope FROM public."ResearchCampaign"
    WHERE "id" = NEW."campaignId" FOR UPDATE;
  SELECT * INTO charter FROM public."ResearchFullRun" WHERE "campaignId" = NEW."campaignId";
  SELECT * INTO initial FROM public."ResearchPersonSourceApproval" WHERE "campaignId" = NEW."campaignId";
  SELECT EXISTS (SELECT 1 FROM public."ResearchPersonSourceCycle"
    WHERE "campaignId" = NEW."campaignId"),
    EXISTS (SELECT 1 FROM public."ResearchPersonSourceCycle"
    WHERE "campaignId" = NEW."campaignId" AND "allocationPolicyVersion" IS NOT NULL)
    INTO has_cycle, has_enrolled_cycle;
  enrolled := NEW."allocationPolicyVersion" IS NOT NULL
    OR charter."allocationPolicyVersion" IS NOT NULL
    OR initial."allocationPolicyVersion" IS NOT NULL OR has_enrolled_cycle;
  IF NOT enrolled THEN RETURN NEW; END IF;
  IF campaign_scope IS DISTINCT FROM true OR NEW."allocationPolicyVersion" IS NULL THEN
    RAISE EXCEPTION 'ALLOCATION_LINEAGE_MISMATCH' USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'ResearchFullRun' THEN
    IF initial."id" IS NOT NULL OR has_cycle THEN
      RAISE EXCEPTION 'ALLOCATION_LINEAGE_NOT_FRESH' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF charter."id" IS NOT NULL AND (
      charter."allocationPolicyVersion" IS DISTINCT FROM NEW."allocationPolicyVersion"
      OR ROW(charter."workspaceId",charter."ownerId",charter."provider",charter."model",charter."priceVersion")
      IS DISTINCT FROM ROW(NEW."workspaceId",NEW."ownerId",NEW."provider",NEW."model",NEW."priceVersion")) THEN
      RAISE EXCEPTION 'ALLOCATION_LINEAGE_MISMATCH' USING ERRCODE = '23514';
    END IF;
    IF TG_TABLE_NAME = 'ResearchPersonSourceApproval' THEN
      IF has_cycle THEN
        RAISE EXCEPTION 'ALLOCATION_LINEAGE_NOT_FRESH' USING ERRCODE = '23514';
      END IF;
    ELSE
      IF charter."id" IS NULL OR initial."id" IS NULL
        OR initial."allocationPolicyVersion" IS DISTINCT FROM NEW."allocationPolicyVersion"
        OR ROW(initial."workspaceId",initial."ownerId",initial."provider",initial."model",initial."priceVersion")
        IS DISTINCT FROM ROW(NEW."workspaceId",NEW."ownerId",NEW."provider",NEW."model",NEW."priceVersion") THEN
        RAISE EXCEPTION 'ALLOCATION_LINEAGE_MISMATCH' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  -- Digest recomputation, full cycle history, eligibility, and authorizing
  -- fresh enrollment remain the canonical application's locked responsibility.
  RETURN NEW;
END;
$$;
-- statement
CREATE TRIGGER "ai98_full_allocation_no_delete"
BEFORE DELETE ON "ResearchFullRun" FOR EACH ROW EXECUTE FUNCTION "ai98_guard_allocation_history_removal_v1"();
-- statement
CREATE TRIGGER "ai98_full_allocation_no_truncate"
BEFORE TRUNCATE ON "ResearchFullRun" FOR EACH STATEMENT EXECUTE FUNCTION "ai98_guard_allocation_history_removal_v1"();
-- statement
CREATE TRIGGER "ai98_full_allocation_lineage"
BEFORE INSERT ON "ResearchFullRun" FOR EACH ROW EXECUTE FUNCTION "ai98_guard_allocation_lineage_insert_v1"();
-- statement
CREATE TRIGGER "ai98_initial_allocation_no_delete"
BEFORE DELETE ON "ResearchPersonSourceApproval" FOR EACH ROW EXECUTE FUNCTION "ai98_guard_allocation_history_removal_v1"();
-- statement
CREATE TRIGGER "ai98_initial_allocation_no_truncate"
BEFORE TRUNCATE ON "ResearchPersonSourceApproval" FOR EACH STATEMENT EXECUTE FUNCTION "ai98_guard_allocation_history_removal_v1"();
-- statement
CREATE TRIGGER "ai98_initial_allocation_lineage"
BEFORE INSERT ON "ResearchPersonSourceApproval" FOR EACH ROW EXECUTE FUNCTION "ai98_guard_allocation_lineage_insert_v1"();
-- statement
CREATE TRIGGER "ai98_cycle_allocation_no_delete"
BEFORE DELETE ON "ResearchPersonSourceCycle" FOR EACH ROW EXECUTE FUNCTION "ai98_guard_allocation_history_removal_v1"();
-- statement
CREATE TRIGGER "ai98_cycle_allocation_no_truncate"
BEFORE TRUNCATE ON "ResearchPersonSourceCycle" FOR EACH STATEMENT EXECUTE FUNCTION "ai98_guard_allocation_history_removal_v1"();
-- statement
CREATE TRIGGER "ai98_cycle_allocation_lineage"
BEFORE INSERT ON "ResearchPersonSourceCycle" FOR EACH ROW EXECUTE FUNCTION "ai98_guard_allocation_lineage_insert_v1"();
-- statement
REVOKE DELETE, TRUNCATE, TRIGGER ON TABLE "ResearchFullRun", "ResearchPersonSourceApproval", "ResearchPersonSourceCycle" FROM PUBLIC;
-- statement
REVOKE ALL ON FUNCTION "ai98_guard_allocation_policy_v1"(), "ai98_guard_allocation_history_removal_v1"(), "ai98_guard_allocation_lineage_insert_v1"() FROM PUBLIC;
COMMIT;
