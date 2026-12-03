\set ON_ERROR_STOP on
-- Disposable CI candidate only. Not a canonical migration or live role script.
DO $guard$
BEGIN
  IF current_database() NOT IN ('pilot_test', 'snapycall_ci')
     OR current_user <> 'ai98_migration_owner'
     OR session_user <> 'ai98_migration_owner' THEN
    RAISE EXCEPTION 'Disposable migration-owner connection required';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_database WHERE datname=current_database()
    AND datdba=(SELECT oid FROM pg_roles WHERE rolname=current_user)
  ) THEN RAISE EXCEPTION 'Migration owner must own disposable database'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user
    AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'Migration owner must be non-superuser and non-privileged';
  END IF;
END $guard$;
BEGIN;
REVOKE ALL ON SCHEMA public FROM PUBLIC, ai98_runtime_login;
GRANT USAGE ON SCHEMA public TO ai98_runtime_login;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, ai98_runtime_login;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, ai98_runtime_login;
REVOKE ALL ON ALL ROUTINES IN SCHEMA public FROM PUBLIC, ai98_runtime_login;
ALTER DEFAULT PRIVILEGES REVOKE ALL ON TABLES FROM PUBLIC, ai98_runtime_login;
ALTER DEFAULT PRIVILEGES REVOKE ALL ON SEQUENCES FROM PUBLIC, ai98_runtime_login;
ALTER DEFAULT PRIVILEGES REVOKE ALL ON FUNCTIONS FROM PUBLIC, ai98_runtime_login;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, ai98_runtime_login;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, ai98_runtime_login;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, ai98_runtime_login;
-- This explicit allowlist follows issue #210's candidate inventory. No blanket
-- grants to future objects, no grant options. Missing paths must fail tests.
GRANT SELECT ON
  "AdminCredential", "ResearchSpendAdjustment",
  "AuditEvent", "CandidateEvidence", "OutreachDraft", "ResearchCampaignSource",
  "AiSetting", "PartnerGoogleConnection", "PartnerGmailConnection",
  "Candidate", "Partner", "PartnerUser", "PartnerMembership",
  "ResearchOwnerBudget", "ResearchUserLimits", "ResearchCampaign",
  "ResearchCampaignTask", "ResearchCampaignObservation",
  "CandidateEmailVerification", "CandidateMailboxVerification",
  "CandidateDirectEmailObservation", "ResearchContactBatch", "ResearchContactBatchItem",
  "ResearchCampaignRun", "ResearchFullRun", "ResearchPersonSourceApproval",
  "ResearchPersonSourceCycle", "ResearchPersonSourceJob", "ResearchSpendReservation",
  "ResearchSpendMonth", "ResearchDailyQuota", "ResearchRunLease"
TO ai98_runtime_login;
GRANT INSERT ON
  "AuditEvent", "CandidateEvidence", "OutreachDraft", "ResearchCampaignSource",
  "AiSetting", "PartnerGoogleConnection", "PartnerGmailConnection",
  "Candidate", "Partner", "PartnerUser", "PartnerMembership",
  "ResearchOwnerBudget", "ResearchUserLimits", "ResearchCampaign",
  "ResearchCampaignTask", "ResearchCampaignObservation",
  "CandidateEmailVerification", "CandidateMailboxVerification",
  "CandidateDirectEmailObservation", "ResearchContactBatch", "ResearchContactBatchItem",
  "ResearchCampaignRun", "ResearchFullRun", "ResearchPersonSourceApproval",
  "ResearchPersonSourceCycle", "ResearchPersonSourceJob", "ResearchSpendReservation",
  "ResearchSpendMonth", "ResearchDailyQuota", "ResearchRunLease"
TO ai98_runtime_login;
GRANT UPDATE ON
  "AiSetting", "PartnerGoogleConnection", "PartnerGmailConnection",
  "Candidate", "Partner", "PartnerUser", "PartnerMembership",
  "ResearchOwnerBudget", "ResearchUserLimits", "ResearchCampaign",
  "ResearchCampaignTask", "ResearchCampaignObservation",
  "CandidateEmailVerification", "CandidateMailboxVerification",
  "CandidateDirectEmailObservation", "ResearchContactBatch", "ResearchContactBatchItem"
TO ai98_runtime_login;
GRANT DELETE ON "AiSetting", "PartnerGoogleConnection", "PartnerGmailConnection" TO ai98_runtime_login;
GRANT UPDATE ("status","lastCode","startedTasks","committedWorstCaseCents","updatedAt")
  ON "ResearchCampaignRun" TO ai98_runtime_login;
GRANT UPDATE ("status","lastCode","updatedAt") ON "ResearchFullRun" TO ai98_runtime_login;
GRANT UPDATE ("status","startedCalls","committedWorstCaseCents","updatedAt")
  ON "ResearchPersonSourceApproval","ResearchPersonSourceCycle" TO ai98_runtime_login;
GRANT UPDATE ("status","attempts","leaseToken","leaseUntil","spendReservationId",
  "researchLeaseId","cycleIndex","proposedSourceUrl","lastErrorCode","updatedAt")
  ON "ResearchPersonSourceJob" TO ai98_runtime_login;
GRANT UPDATE ("status","chargedCents","settledAt") ON "ResearchSpendReservation" TO ai98_runtime_login;
GRANT UPDATE ("reservedCents","settledCents") ON "ResearchSpendMonth" TO ai98_runtime_login;
GRANT UPDATE ("attempts") ON "ResearchDailyQuota" TO ai98_runtime_login;
GRANT UPDATE ("releasedAt") ON "ResearchRunLease" TO ai98_runtime_login;
COMMIT;
