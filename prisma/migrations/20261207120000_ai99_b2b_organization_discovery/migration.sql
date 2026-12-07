-- AI99 B2B workspace — the first persisted organization discovery slice.
--
-- Additive only. Two new tables, no change to any existing table, column,
-- index, constraint or row, so a clean start and an upgrade from the prior
-- migration chain produce the same schema and no B2C history is rewritten.
--
-- The table and index DDL below is exactly what `prisma migrate diff`
-- generates from the schema; the CHECK constraints are added on top, because
-- the contracts they enforce must hold against ANY writer of these tables and
-- not only against the application path that exists today.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- statement
CREATE TABLE "B2bDiscoveryCampaign" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "queryText" TEXT NOT NULL,
    "queryCanonical" TEXT NOT NULL,
    "queryDigest" CHAR(64) NOT NULL,
    "queryVersion" TEXT NOT NULL,
    "registerCode" TEXT NOT NULL,
    "capabilityVersion" TEXT NOT NULL,
    "discoveryVersion" TEXT NOT NULL,
    "maxOrganizations" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "runLeaseToken" TEXT,
    "runLeaseUntil" TIMESTAMP(3),
    "failureCode" TEXT,
    "refusalCode" TEXT,
    "retryClass" TEXT,
    "runDigest" CHAR(64),
    "funnel" JSONB,
    "reasonCounts" JSONB,
    "organizationsFound" INTEGER NOT NULL DEFAULT 0,
    "httpRequestsIssued" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "B2bDiscoveryCampaign_pkey" PRIMARY KEY ("id")
);

-- statement
CREATE TABLE "B2bOrganizationObservation" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "registerCode" TEXT NOT NULL,
    "jurisdiction" TEXT NOT NULL,
    "organizationName" TEXT NOT NULL,
    "organizationNameFieldStatus" TEXT NOT NULL,
    "entityType" TEXT,
    "entityTypeFieldStatus" TEXT NOT NULL,
    "registrationStatus" TEXT,
    "registrationStatusFieldStatus" TEXT NOT NULL,
    "registeredAddress" JSONB,
    "registeredAddressFieldStatus" TEXT NOT NULL,
    "verifiedOfficialWebsiteFieldStatus" TEXT NOT NULL,
    "supplementaryReferenceKind" TEXT NOT NULL,
    "supplementaryReferenceValue" TEXT NOT NULL,
    "supplementaryMayEstablishIdentity" BOOLEAN NOT NULL DEFAULT false,
    "registryIdentifier" TEXT,
    "registryIdentifierStatus" TEXT NOT NULL,
    "registryIdentified" BOOLEAN NOT NULL DEFAULT false,
    "sourceUrl" VARCHAR(2048) NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "responseContentDigest" CHAR(64) NOT NULL,
    "evidenceDigest" CHAR(64) NOT NULL,
    "deduplicationKey" CHAR(64) NOT NULL,
    "qualificationOutcome" TEXT NOT NULL,
    "qualificationPolicyVersion" TEXT NOT NULL,
    "projectionPolicyVersion" TEXT NOT NULL,
    "organizationVersion" TEXT NOT NULL,
    "capabilityVersion" TEXT NOT NULL,
    "stateOfIncorporationHint" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "B2bOrganizationObservation_pkey" PRIMARY KEY ("id")
);

-- statement
CREATE UNIQUE INDEX "B2bDiscoveryCampaign_workspaceId_ownerId_idempotencyKey_key"
  ON "B2bDiscoveryCampaign"("workspaceId", "ownerId", "idempotencyKey");
-- statement
CREATE INDEX "B2bDiscoveryCampaign_workspaceId_ownerId_createdAt_idx"
  ON "B2bDiscoveryCampaign"("workspaceId", "ownerId", "createdAt");
-- statement
CREATE INDEX "B2bDiscoveryCampaign_status_runLeaseUntil_idx"
  ON "B2bDiscoveryCampaign"("status", "runLeaseUntil");
-- statement
CREATE UNIQUE INDEX "B2bOrganizationObservation_campaignId_deduplicationKey_key"
  ON "B2bOrganizationObservation"("campaignId", "deduplicationKey");
-- statement
CREATE INDEX "B2bOrganizationObservation_workspaceId_ownerId_campaignId_idx"
  ON "B2bOrganizationObservation"("workspaceId", "ownerId", "campaignId");
-- statement
CREATE INDEX "B2bOrganizationObservation_campaignId_organizationName_idx"
  ON "B2bOrganizationObservation"("campaignId", "organizationName");

-- statement
ALTER TABLE "B2bDiscoveryCampaign" ADD CONSTRAINT "B2bDiscoveryCampaign_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- statement
ALTER TABLE "B2bOrganizationObservation" ADD CONSTRAINT "B2bOrganizationObservation_campaignId_fkey"
  FOREIGN KEY ("campaignId") REFERENCES "B2bDiscoveryCampaign"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- The campaign's own invariants. A run is bounded, its outcome vocabulary is
-- closed, and its lease is a pair: a token without a deadline is a lease that
-- can never go stale, which is how a crashed executor blocks a campaign for
-- good.
-- statement
ALTER TABLE "B2bDiscoveryCampaign"
  ADD CONSTRAINT "B2bDiscoveryCampaign_status_check"
  CHECK ("status" IN ('QUEUED', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED', 'AMBIGUOUS')),
  ADD CONSTRAINT "B2bDiscoveryCampaign_retry_class_check"
  CHECK ("retryClass" IS NULL OR "retryClass" IN ('RETRYABLE', 'TERMINAL', 'AMBIGUOUS')),
  -- Three organizations is the authorized ceiling for this slice. The twenty
  -- organization pilot is a separate decision, so the database refuses a
  -- larger run rather than relying on the route to remember.
  ADD CONSTRAINT "B2bDiscoveryCampaign_bounds_check"
  CHECK ("maxOrganizations" BETWEEN 1 AND 3 AND "attempt" >= 0
    AND "organizationsFound" >= 0 AND "httpRequestsIssued" >= 0
    AND "organizationsFound" <= "maxOrganizations"
    AND char_length("queryText") BETWEEN 2 AND 120
    AND char_length("queryCanonical") BETWEEN 1 AND 120
    AND char_length("idempotencyKey") BETWEEN 8 AND 200),
  ADD CONSTRAINT "B2bDiscoveryCampaign_digest_check"
  CHECK ("queryDigest" ~ '^[0-9a-f]{64}$'
    AND ("runDigest" IS NULL OR "runDigest" ~ '^[0-9a-f]{64}$')),
  ADD CONSTRAINT "B2bDiscoveryCampaign_lease_pair_check"
  CHECK (("runLeaseToken" IS NULL AND "runLeaseUntil" IS NULL)
    OR ("runLeaseToken" IS NOT NULL AND "runLeaseUntil" IS NOT NULL));

-- THE CENTRAL REFUSAL, ENFORCED IN THE DATABASE: a supplementary disclosure
-- reference is never a verified state registry identity. A CIK may not be
-- promoted to an identifier by any writer, including a future one, and an
-- identifier column may not be populated while the row says no identity was
-- established. The constraint is written per reference kind rather than as a
-- blanket false, so an identity-bearing state register can store a real
-- identifier later without this migration having to be rewritten.
-- statement
ALTER TABLE "B2bOrganizationObservation"
  ADD CONSTRAINT "B2bOrganizationObservation_supplementary_identity_check"
  CHECK ("supplementaryReferenceKind" <> 'SEC_CIK'
    OR ("supplementaryMayEstablishIdentity" = false
      AND "registryIdentified" = false
      AND "registryIdentifier" IS NULL
      AND "registryIdentifierStatus" = 'UNRESOLVED_NO_IDENTITY_BEARING_SOURCE')),
  ADD CONSTRAINT "B2bOrganizationObservation_identity_pair_check"
  CHECK (("registryIdentified" = false AND "registryIdentifier" IS NULL)
    OR ("registryIdentified" = true AND "registryIdentifier" IS NOT NULL)),
  -- Only an outcome a reviewer may be shown is storable. REVIEW_REQUIRED and
  -- REJECTED are run counters, not results, and must never become rows a
  -- partner reads as discovered organizations.
  ADD CONSTRAINT "B2bOrganizationObservation_outcome_check"
  CHECK ("qualificationOutcome" IN
    ('QUALIFIED_ORGANIZATION_EVIDENCE', 'QUALIFIED_SUPPLEMENTARY_EVIDENCE')),
  -- Provenance that can actually be re-derived: an HTTPS locator and three
  -- well-formed digests. A row without them is not evidence.
  ADD CONSTRAINT "B2bOrganizationObservation_provenance_check"
  CHECK ("sourceUrl" LIKE 'https://%'
    AND "responseContentDigest" ~ '^[0-9a-f]{64}$'
    AND "evidenceDigest" ~ '^[0-9a-f]{64}$'
    AND "deduplicationKey" ~ '^[0-9a-f]{64}$'),
  -- The qualifier refuses an unverified name outright, so a stored row always
  -- carries one. Asserted here so the guarantee survives a different writer.
  ADD CONSTRAINT "B2bOrganizationObservation_name_check"
  CHECK ("organizationNameFieldStatus" = 'VERIFIED_VALUE'
    AND char_length(btrim("organizationName")) BETWEEN 1 AND 200),
  -- A value may be present only on VERIFIED_VALUE. On every other status the
  -- column must be NULL, so "the register asserts there is no value" can never
  -- be stored as an empty string a reader would show as a value.
  ADD CONSTRAINT "B2bOrganizationObservation_field_status_check"
  CHECK ("entityTypeFieldStatus" IN ('VERIFIED_VALUE', 'VERIFIED_EMPTY', 'WITHHELD',
      'UNAVAILABLE', 'STALE', 'NOT_SUPPORTED')
    AND "registrationStatusFieldStatus" IN ('VERIFIED_VALUE', 'VERIFIED_EMPTY', 'WITHHELD',
      'UNAVAILABLE', 'STALE', 'NOT_SUPPORTED')
    AND "registeredAddressFieldStatus" IN ('VERIFIED_VALUE', 'VERIFIED_EMPTY', 'WITHHELD',
      'UNAVAILABLE', 'STALE', 'NOT_SUPPORTED')
    AND ("entityType" IS NULL) = ("entityTypeFieldStatus" <> 'VERIFIED_VALUE')
    AND ("registrationStatus" IS NULL) = ("registrationStatusFieldStatus" <> 'VERIFIED_VALUE')
    AND ("registeredAddress" IS NULL) = ("registeredAddressFieldStatus" <> 'VERIFIED_VALUE'));

-- No ambient privilege on the new tables beyond what the application role is
-- granted explicitly, consistent with the prior migration's posture.
-- statement
REVOKE TRUNCATE ON TABLE "B2bDiscoveryCampaign", "B2bOrganizationObservation" FROM PUBLIC;

COMMIT;
