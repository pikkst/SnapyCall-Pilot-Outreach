-- PROPOSAL ONLY: outside prisma/migrations. Do not execute against shared DB.
-- The feasibility test applies these statements inside a rolled-back CI transaction.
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
