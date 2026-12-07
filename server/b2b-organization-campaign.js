// AI99 B2B workspace — the campaign contract and its persistence.
//
// WHAT THIS MODULE IS. Everything between an HTTP route and the database for a
// B2B organization discovery campaign: the request contract, the idempotency
// rules, the run lease, the bounded telemetry projection, the mapping from a
// qualified organization to a stored row, and the wire shapes a partner reads
// back. It opens no socket, issues no register lease and runs no discovery —
// `b2b-organization-run.js` does that and calls in here to persist.
//
// WHY IT IS SEPARATE FROM THE B2C RESEARCH CAMPAIGN. A B2C campaign plans
// provider tasks against a spend envelope and ends in person-email evidence. A
// B2B campaign makes bounded free requests to one public organization register
// and ends in organization evidence with no person in it at all. They share no
// table, no status vocabulary and no evidence contract, and giving them one
// would make both unreadable. The reuse is downwards instead: the same tenant
// authorization helpers, the same membership lock, the same audit table.
//
// WHAT IT REFUSES TO DO.
//   - It never writes a person, a mailbox, an email address or a send state.
//     Discovering an organization authorizes no contact (AGENTS.md §4.5), and
//     there is no column here that could hold one.
//   - It never puts a source value in an audit row or a log. Telemetry is
//     integer counts keyed by codes from closed allowlists, so a campaign's
//     funnel can be audited without an organization name leaving the result
//     tables (AGENTS.md §4.6).
//   - It never promotes a supplementary reference to a registry identity. The
//     row builder asserts it, and the migration's CHECK constraint enforces it
//     against any other writer.
import { z } from "zod";
import { Prisma } from "@prisma/client";
import {
  DISCOVERY_STAGE_FAILURES,
  MAX_PILOT_ORGANIZATIONS,
  ORGANIZATION_DISCOVERY_VERSION,
  pilotOrganizationView,
} from "./b2b-organization-discovery.js";
import { TRANSPORT_FAILURES } from "./b2b-registry-transport.js";
import { SEC_EDGAR_REJECTIONS } from "./b2b/registry-sec-edgar.ts";
import { ORGANIZATION_QUALIFICATION_REASONS } from "./b2b/registry-organization-qualification.ts";
import {
  MAX_ORGANIZATION_QUERY_LENGTH,
  normalizeOrganizationQuery,
} from "./b2b/registry-organization-query.ts";
import { US_SEC_EDGAR_REST } from "./b2b/registry-capability-catalogue.ts";
import { US_STATE_CAPABILITIES } from "./b2b/registry-us-state-catalogue.ts";
import { sourceInvocationRefusal } from "./b2b/registry-capability.ts";

export const B2B_SLICE_VERSION = "ai99-b2b-organization-slice-v1";

/**
 * The authorized ceiling for THIS slice, which is three and not the pipeline's
 * twenty. The twenty-organization pilot is a separate decision that has not
 * been made, so the ceiling lives here as a constant, is clamped on input, and
 * is independently enforced by a CHECK constraint on the table.
 */
export const MAX_B2B_SLICE_ORGANIZATIONS = 3;

/** How long one executor may hold a campaign before it is considered stale. */
export const B2B_RUN_LEASE_MS = 120_000;

/** Bound on how many attempts a single campaign may ever make. */
export const MAX_B2B_RUN_ATTEMPTS = 3;

export const B2B_CAMPAIGN_STATUSES = Object.freeze([
  "QUEUED",
  "RUNNING",
  "COMPLETED",
  "PARTIAL",
  // A terminal refusal that will not change on a retry.
  "FAILED",
  // The run's upstream effect is unknown: it may or may not have reached the
  // source. Never replayed automatically (AGENTS.md §4.2).
  "AMBIGUOUS",
]);

/** Statuses that will not change without a new explicit attempt. */
export const B2B_TERMINAL_STATUSES = Object.freeze(["COMPLETED", "PARTIAL", "FAILED"]);

/**
 * The funnel keys a campaign may store, and the only ones a reader may trust.
 *
 * An allowlist rather than "whatever the run returned", because the stored
 * telemetry is what a later audit reads: a key the run invents must not land in
 * a database column silently, and a key the run stops reporting must go absent
 * rather than being written as a zero it never measured.
 */
export const B2B_FUNNEL_KEYS = Object.freeze([
  "candidatesOffered",
  "candidatesSkippedByIndex",
  "candidatesFilteredByQuery",
  "candidatesConsidered",
  "recordsRequested",
  "recordsRetrieved",
  "recordsProjected",
  "organizationsQualified",
  "organizationsReviewRequired",
  "organizationsRejected",
  "duplicatesCounted",
  "policyRequestsIssued",
  "dataRequestsIssued",
  "httpRequestsIssued",
]);

/**
 * Every code that may appear as a stored reason, from the four vocabularies a
 * run can produce one from. A code outside this set is dropped rather than
 * stored, which is what keeps a source string out of the telemetry even if some
 * future failure path tried to use one as a key.
 */
export const B2B_REASON_CODES = Object.freeze([
  ...DISCOVERY_STAGE_FAILURES,
  ...ORGANIZATION_QUALIFICATION_REASONS,
  ...TRANSPORT_FAILURES,
  ...SEC_EDGAR_REJECTIONS,
]);

const REASON_CODE_SET = new Set(B2B_REASON_CODES);

/**
 * The request a partner's browser may send.
 *
 * `maxOrganizations` is accepted but clamped, never trusted: a client asking
 * for more than the slice authorizes gets the slice's ceiling rather than an
 * error, because the ceiling is a server decision and a browser has no standing
 * to raise it.
 */
export const b2bCampaignInput = z.object({
  query: z.string().min(1).max(MAX_ORGANIZATION_QUERY_LENGTH * 4),
  idempotencyKey: z.string().min(8).max(200).regex(/^[A-Za-z0-9._:-]+$/),
  maxOrganizations: z.number().int().min(1).max(MAX_PILOT_ORGANIZATIONS).optional(),
}).strict();

export class B2bCampaignRequestError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "B2bCampaignRequestError";
    this.code = code;
  }
}

/**
 * Validate and normalize a campaign request, or refuse it with a bounded code.
 *
 * The normalized query travels with the request from here on, so the text the
 * partner sees stored, the comparison form the run selects with, and the digest
 * the campaign is identified by can never disagree with one another.
 */
export function normalizeB2bCampaignRequest(body) {
  const input = b2bCampaignInput.parse(body);
  const normalized = normalizeOrganizationQuery(input.query);
  if (!normalized.ok) {
    throw new B2bCampaignRequestError(normalized.refusal,
      "The company search query could not be used");
  }
  return Object.freeze({
    query: normalized.query,
    idempotencyKey: input.idempotencyKey,
    maxOrganizations: Math.min(
      input.maxOrganizations ?? MAX_B2B_SLICE_ORGANIZATIONS,
      MAX_B2B_SLICE_ORGANIZATIONS,
    ),
  });
}

/**
 * Does a stored campaign represent the same request as this one?
 *
 * Compared on the query's DIGEST rather than its text, so two requests that
 * differ only in spacing or case are the same request, and two that differ in a
 * word are not. An idempotency key reused for different criteria is a client
 * bug and must be a conflict rather than a silent replay of the wrong run.
 */
export function matchesB2bCampaignRequest(existing, request) {
  return Boolean(existing) &&
    existing.queryDigest === request.query.queryDigest &&
    existing.maxOrganizations === request.maxOrganizations &&
    existing.registerCode === B2B_SOURCE.registerCode;
}

/** The one source this slice may invoke. Named once, read everywhere. */
export const B2B_SOURCE = US_SEC_EDGAR_REST;

/**
 * Keep only allowlisted integer counters. Anything else — a float, a negative,
 * a string, an unknown key — is dropped rather than coerced, because a coerced
 * counter is a measurement nobody made.
 */
export function boundedFunnel(funnel) {
  const out = {};
  if (!funnel || typeof funnel !== "object") return out;
  for (const key of B2B_FUNNEL_KEYS) {
    const value = funnel[key];
    if (Number.isInteger(value) && value >= 0 && value <= 1_000_000) out[key] = value;
  }
  return out;
}

/** The same discipline for reason counts, keyed by the closed code vocabulary. */
export function boundedReasonCounts(counts) {
  const out = {};
  if (!counts || typeof counts !== "object") return out;
  for (const [code, value] of Object.entries(counts)) {
    if (!REASON_CODE_SET.has(code)) continue;
    if (Number.isInteger(value) && value > 0 && value <= 1_000_000) out[code] = value;
  }
  return out;
}

/**
 * What a run's outcome means for the campaign's stored status.
 *
 * PARTIAL is a real outcome and not a rounding of success: a run that completed
 * but found fewer organizations than it was allowed to has told the partner
 * something true about the source, and reporting it as COMPLETED would hide it.
 */
export function b2bRunStatus(result, requested) {
  if (!result || typeof result !== "object") return "FAILED";
  if (result.ok === true) {
    const found = Array.isArray(result.organizations) ? result.organizations.length : 0;
    return found >= requested && requested > 0 ? "COMPLETED" : "PARTIAL";
  }
  return result.retryClass === "AMBIGUOUS" ? "AMBIGUOUS" : "FAILED";
}

const fieldValue = entry => (entry !== null && typeof entry === "object" &&
  typeof entry.unavailable === "string"
  ? { value: null, status: entry.unavailable }
  : { value: entry, status: "VERIFIED_VALUE" });

/**
 * A coded registry value as a stored column pair.
 *
 * The register answers with a code, a text, or both, and a reader needs one
 * string: the text where there is one, else the code. A VERIFIED_VALUE that
 * renders to neither is downgraded to UNAVAILABLE rather than stored as a
 * verified empty string — "the register answered" and "we could not read the
 * answer" are different claims, and the column must not blur them.
 */
const codedColumn = entry => {
  const { value, status } = fieldValue(entry);
  if (value === null || typeof value !== "object") return { value: null, status };
  const text = typeof value.text === "string" && value.text.trim() !== ""
    ? value.text.trim() : null;
  const code = typeof value.code === "string" && value.code.trim() !== ""
    ? value.code.trim() : null;
  const rendered = text ?? code;
  return rendered === null
    ? { value: null, status: "UNAVAILABLE" }
    : { value: rendered, status };
};

/**
 * Map one qualified organization to its stored row.
 *
 * Deliberately total and explicit: every column is derived from the projection,
 * nothing is defaulted into existence, and the two refusals this slice rests on
 * are asserted here as well as in the database — an organization without a
 * verified name is not a result, and a supplementary reference is not an
 * identity.
 */
export function b2bObservationRow(entry, { campaignId, workspaceId, ownerId }) {
  const view = pilotOrganizationView(entry);
  const organization = entry.organization;
  const name = fieldValue(view.organizationName);
  if (typeof name.value !== "string" || name.value.trim() === "") {
    // Unreachable through the qualifier, which rejects an unverified name. An
    // explicit refusal rather than a NOT NULL violation, so a future caller
    // that bypassed qualification fails with a readable reason.
    throw new B2bCampaignRequestError("ORGANIZATION_NAME_NOT_VERIFIED",
      "An organization without a verified name is not a storable result");
  }
  if (view.supplementaryReference.mayEstablishRegistryIdentity !== false ||
      view.registryIdentified !== false) {
    throw new B2bCampaignRequestError("SUPPLEMENTARY_REFERENCE_NOT_AN_IDENTITY",
      "A supplementary disclosure reference may not be stored as a registry identity");
  }
  const entityType = codedColumn(view.organizationType);
  const registrationStatus = codedColumn(view.registrationStatus);
  const address = fieldValue(view.registeredAddress);
  const website = fieldValue(view.verifiedOfficialWebsite);
  return {
    campaignId,
    workspaceId,
    ownerId,
    registerCode: organization.registerCode,
    jurisdiction: view.jurisdiction,
    organizationName: name.value,
    organizationNameFieldStatus: name.status,
    entityType: entityType.value,
    entityTypeFieldStatus: entityType.status,
    registrationStatus: registrationStatus.value,
    registrationStatusFieldStatus: registrationStatus.status,
    registeredAddress: address.value,
    registeredAddressFieldStatus: address.status,
    verifiedOfficialWebsiteFieldStatus: website.status,
    supplementaryReferenceKind: view.supplementaryReference.kind,
    supplementaryReferenceValue: view.supplementaryReference.value,
    supplementaryMayEstablishIdentity: false,
    registryIdentifier: null,
    registryIdentifierStatus: organization.registryIdentifierStatus,
    registryIdentified: false,
    sourceUrl: view.sourceUrl,
    observedAt: new Date(view.retrievedAt),
    responseContentDigest: view.responseContentDigest,
    evidenceDigest: view.evidenceDigest,
    deduplicationKey: view.deduplicationKey,
    qualificationOutcome: view.qualificationOutcome,
    qualificationPolicyVersion: view.qualificationPolicyVersion,
    projectionPolicyVersion: organization.projectionPolicyVersion,
    organizationVersion: organization.organizationVersion,
    capabilityVersion: organization.retrieval.capabilityVersion,
    stateOfIncorporationHint: view.stateOfIncorporationHint ?? null,
  };
}

/**
 * The source coverage a partner is shown, derived from the capability catalogue
 * rather than written out by hand.
 *
 * It states what the one reachable source can and cannot establish, and it
 * states why the state registers — the sources that could establish an identity
 * — are not reachable. Both halves matter: a workspace that showed only the
 * reachable source would read as full US coverage, which it is emphatically not.
 */
export function b2bSourceCoverage() {
  const stateRefusals = {};
  for (const state of US_STATE_CAPABILITIES) {
    const refusal = sourceInvocationRefusal(state) ?? "NONE";
    stateRefusals[refusal] = (stateRefusals[refusal] ?? 0) + 1;
  }
  return Object.freeze({
    sliceVersion: B2B_SLICE_VERSION,
    discoveryVersion: ORGANIZATION_DISCOVERY_VERSION,
    maxOrganizationsPerRun: MAX_B2B_SLICE_ORGANIZATIONS,
    invokedSource: Object.freeze({
      registerCode: B2B_SOURCE.registerCode,
      registerDisplayName: B2B_SOURCE.registerDisplayName,
      issuingAgencyName: B2B_SOURCE.issuingAgencyName,
      officialSourceUrl: B2B_SOURCE.officialSourceUrl,
      jurisdiction: B2B_SOURCE.jurisdiction,
      sourceFamily: B2B_SOURCE.sourceFamily,
      coverage: B2B_SOURCE.coverage,
      coverageReason: B2B_SOURCE.coverageReason,
      capabilityVersion: B2B_SOURCE.capabilityVersion,
      monetaryCostCentsPerCall: B2B_SOURCE.access.monetaryCostCentsPerCall,
      // The honest ceiling: this source issues no state entity identifier, so
      // nothing it yields is registry-identified evidence.
      mayEstablishRegistryIdentity: false,
      exposesPersonalData: B2B_SOURCE.personalData.exposedFields.length > 0,
      coverageLimitations: Object.freeze([...B2B_SOURCE.coverageLimitations]),
    }),
    // Why the identity-bearing sources are absent, as counts of refusal codes.
    stateRegisters: Object.freeze({
      total: US_STATE_CAPABILITIES.length,
      invocable: US_STATE_CAPABILITIES
        .filter(state => sourceInvocationRefusal(state) === null).length,
      refusalCounts: Object.freeze(stateRefusals),
    }),
    decisionMakerDiscovery: Object.freeze({
      available: false,
      reason: "NO_PERMITTED_SOURCE_FOR_REGISTERED_PERSONS",
      // Stated so the UI never has to guess why the stage is dark.
      explanation: "No source this workspace may invoke publishes a structured " +
        "registered-persons dataset, and personal contact collection is outside " +
        "this slice's authorization.",
    }),
    sendingEnabled: false,
    contactCollectionAuthorized: false,
  });
}

/** The campaign shape a partner's browser reads. */
export function publicB2bCampaign(row) {
  if (!row) return null;
  return {
    id: row.id,
    query: row.queryText,
    queryCanonical: row.queryCanonical,
    queryDigest: row.queryDigest,
    status: row.status,
    attempt: row.attempt,
    maxOrganizations: row.maxOrganizations,
    organizationsFound: row.organizationsFound,
    httpRequestsIssued: row.httpRequestsIssued,
    registerCode: row.registerCode,
    capabilityVersion: row.capabilityVersion,
    discoveryVersion: row.discoveryVersion,
    failureCode: row.failureCode ?? null,
    refusalCode: row.refusalCode ?? null,
    retryClass: row.retryClass ?? null,
    runDigest: row.runDigest ?? null,
    funnel: row.funnel ?? null,
    reasonCounts: row.reasonCounts ?? null,
    startedAt: row.startedAt ?? null,
    completedAt: row.completedAt ?? null,
    createdAt: row.createdAt,
    retryable: row.retryClass === "RETRYABLE" || row.status === "AMBIGUOUS"
      ? row.attempt < MAX_B2B_RUN_ATTEMPTS : false,
    // Restated on every campaign read. A discovered organization is not a
    // contact and never a send permission.
    contactCollectionAuthorized: false,
    sendingEnabled: false,
  };
}

/** The organization shape a partner's browser reads. */
export function publicB2bOrganization(row) {
  return {
    id: row.id,
    organizationName: row.organizationName,
    organizationNameFieldStatus: row.organizationNameFieldStatus,
    entityType: row.entityType ?? null,
    entityTypeFieldStatus: row.entityTypeFieldStatus,
    registrationStatus: row.registrationStatus ?? null,
    registrationStatusFieldStatus: row.registrationStatusFieldStatus,
    registeredAddress: row.registeredAddress ?? null,
    registeredAddressFieldStatus: row.registeredAddressFieldStatus,
    verifiedOfficialWebsiteFieldStatus: row.verifiedOfficialWebsiteFieldStatus,
    jurisdiction: row.jurisdiction,
    registerCode: row.registerCode,
    // A supplementary reference, labelled as one on the wire as well as in the
    // database, so a client cannot read it as an identifier by accident.
    supplementaryReference: {
      kind: row.supplementaryReferenceKind,
      value: row.supplementaryReferenceValue,
      mayEstablishRegistryIdentity: row.supplementaryMayEstablishIdentity,
    },
    registryIdentifier: row.registryIdentifier ?? null,
    registryIdentifierStatus: row.registryIdentifierStatus,
    registryIdentified: row.registryIdentified,
    sourceUrl: row.sourceUrl,
    observedAt: row.observedAt,
    responseContentDigest: row.responseContentDigest,
    evidenceDigest: row.evidenceDigest,
    deduplicationKey: row.deduplicationKey,
    qualificationOutcome: row.qualificationOutcome,
    qualificationPolicyVersion: row.qualificationPolicyVersion,
    projectionPolicyVersion: row.projectionPolicyVersion,
    capabilityVersion: row.capabilityVersion,
    stateOfIncorporationHint: row.stateOfIncorporationHint ?? null,
  };
}

/**
 * Create the campaign, or return the one this idempotency key already names.
 *
 * MUST run inside a transaction in which the caller has already locked the
 * membership. The workspace row is locked as well, so two concurrent identical
 * POSTs serialize and exactly one of them creates a campaign — the same
 * discipline the B2C planner uses, for the same reason.
 */
export async function createOrFindB2bCampaign(tx, {
  workspaceId, ownerId, request,
}) {
  await tx.$queryRaw`SELECT "id" FROM "Partner" WHERE "id" = ${workspaceId} FOR UPDATE`;
  const existing = await tx.b2bDiscoveryCampaign.findUnique({
    where: { workspaceId_ownerId_idempotencyKey: {
      workspaceId, ownerId, idempotencyKey: request.idempotencyKey,
    } },
  });
  if (existing) {
    if (!matchesB2bCampaignRequest(existing, request)) return { conflict: true };
    return { campaign: existing, created: false };
  }
  const campaign = await tx.b2bDiscoveryCampaign.create({ data: {
    workspaceId,
    ownerId,
    idempotencyKey: request.idempotencyKey,
    queryText: request.query.text,
    queryCanonical: request.query.canonical,
    queryDigest: request.query.queryDigest,
    queryVersion: request.query.queryVersion,
    registerCode: B2B_SOURCE.registerCode,
    capabilityVersion: B2B_SOURCE.capabilityVersion,
    discoveryVersion: ORGANIZATION_DISCOVERY_VERSION,
    maxOrganizations: request.maxOrganizations,
    status: "QUEUED",
  } });
  await tx.auditEvent.create({ data: {
    actorId: ownerId,
    action: "b2b.organization.campaign.created",
    entityId: campaign.id,
    // Codes, versions and counts only. The query text is a partner's own input
    // and stays in the campaign row rather than being copied into the audit log.
    metadata: {
      workspaceId,
      sliceVersion: B2B_SLICE_VERSION,
      registerCode: B2B_SOURCE.registerCode,
      capabilityVersion: B2B_SOURCE.capabilityVersion,
      maxOrganizations: request.maxOrganizations,
      queryDigest: request.query.queryDigest,
      providerCallsAuthorized: false,
      contactCollectionAuthorized: false,
    },
  } });
  return { campaign, created: true };
}

/**
 * Take the campaign's run lease, or explain why this attempt may not run.
 *
 * A compare-and-set inside the caller's transaction, against the campaign row
 * it locks first. The outcomes are deliberately distinct, because they mean
 * different things to a partner:
 *
 *   - `terminal`: the campaign already has a settled result. A retried POST
 *     reads that result and makes no request. This is the idempotency path.
 *   - `inFlight`: another executor holds an unexpired lease. Not an error and
 *     not a reason to start a second run against the same source.
 *   - `exhausted`: the attempt bound is spent. An AMBIGUOUS run is retryable
 *     but not infinitely, because each retry is another unknown upstream effect.
 *   - `claimed`: this attempt owns the campaign until `leaseUntil`.
 */
export async function claimB2bCampaignRun(tx, {
  campaignId, workspaceId, ownerId, leaseToken, now = new Date(),
}) {
  const rows = await tx.$queryRaw`
    SELECT "id", "status", "attempt", "runLeaseUntil", "maxOrganizations", "startedAt"
    FROM "B2bDiscoveryCampaign"
    WHERE "id" = ${campaignId} AND "workspaceId" = ${workspaceId}
      AND "ownerId" = ${ownerId}
    FOR UPDATE`;
  if (rows.length !== 1) return { found: false };
  const row = rows[0];
  if (B2B_TERMINAL_STATUSES.includes(row.status)) {
    return { found: true, terminal: true, status: row.status };
  }
  if (row.status === "RUNNING" && row.runLeaseUntil instanceof Date &&
      row.runLeaseUntil.getTime() > now.getTime()) {
    return { found: true, inFlight: true, leaseUntil: row.runLeaseUntil };
  }
  if (row.attempt >= MAX_B2B_RUN_ATTEMPTS) {
    return { found: true, exhausted: true, attempt: row.attempt };
  }
  const leaseUntil = new Date(now.getTime() + B2B_RUN_LEASE_MS);
  const claimed = await tx.b2bDiscoveryCampaign.update({
    where: { id: campaignId },
    data: {
      status: "RUNNING",
      attempt: { increment: 1 },
      runLeaseToken: leaseToken,
      runLeaseUntil: leaseUntil,
      startedAt: row.startedAt ?? now,
      // A new attempt clears the previous attempt's verdict rather than
      // leaving a stale failure code attached to a run in progress.
      failureCode: null,
      refusalCode: null,
      retryClass: null,
      completedAt: null,
    },
  });
  return {
    found: true, claimed: true, campaign: claimed,
    leaseToken, leaseUntil, maxOrganizations: row.maxOrganizations,
  };
}

/**
 * Commit one attempt's outcome: the organizations, the funnel, the verdict.
 *
 * FENCED on the lease token. A stale executor whose lease expired and was taken
 * by a later attempt writes nothing at all — not the organizations, not the
 * counters, not the status — because its UPDATE matches no row. That is the
 * whole purpose of the token, and it is checked here rather than trusted from
 * whoever called in.
 *
 * Organizations are inserted with `skipDuplicates`, so an attempt that
 * re-reaches the source after an ambiguous first attempt converges on the same
 * rows instead of failing on the dedup key or doubling the results.
 */
export async function commitB2bCampaignRun(tx, {
  campaignId, workspaceId, ownerId, leaseToken, status, result, now = new Date(),
}) {
  const fenced = await tx.b2bDiscoveryCampaign.updateMany({
    where: { id: campaignId, workspaceId, ownerId, runLeaseToken: leaseToken },
    data: { runLeaseToken: null, runLeaseUntil: null },
  });
  if (fenced.count !== 1) return { committed: false, reason: "LEASE_NOT_HELD" };

  const entries = Array.isArray(result?.organizations) ? result.organizations : [];
  // `b2bObservationRow` stays plain JavaScript so it can be asserted without a
  // database. The one translation Prisma needs is here: a nullable Json column
  // must be given `Prisma.DbNull` rather than JavaScript `null`, because `null`
  // in a Json column means the JSON value null, which is not the same as "the
  // register established no address".
  const rows = entries.map(entry => {
    const row = b2bObservationRow(entry, { campaignId, workspaceId, ownerId });
    return { ...row, registeredAddress: row.registeredAddress ?? Prisma.DbNull };
  });
  if (rows.length > 0) {
    await tx.b2bOrganizationObservation.createMany({ data: rows, skipDuplicates: true });
  }
  const stored = await tx.b2bOrganizationObservation.count({ where: { campaignId } });
  const funnel = boundedFunnel(result?.funnel);
  const campaign = await tx.b2bDiscoveryCampaign.update({
    where: { id: campaignId },
    data: {
      status,
      failureCode: typeof result?.failure === "string" ? result.failure : null,
      refusalCode: typeof result?.refusal === "string" ? result.refusal : null,
      retryClass: typeof result?.retryClass === "string" ? result.retryClass : null,
      runDigest: typeof result?.runDigest === "string" ? result.runDigest : null,
      funnel,
      reasonCounts: boundedReasonCounts(result?.reasonCounts),
      organizationsFound: stored,
      httpRequestsIssued: Number.isInteger(funnel.httpRequestsIssued)
        ? funnel.httpRequestsIssued : 0,
      completedAt: now,
    },
  });
  await tx.auditEvent.create({ data: {
    actorId: ownerId,
    action: "b2b.organization.campaign.run",
    entityId: campaignId,
    metadata: {
      workspaceId,
      sliceVersion: B2B_SLICE_VERSION,
      status,
      attempt: campaign.attempt,
      failureCode: campaign.failureCode,
      refusalCode: campaign.refusalCode,
      retryClass: campaign.retryClass,
      organizationsFound: stored,
      httpRequestsIssued: campaign.httpRequestsIssued,
      // Bounded counts, no source values.
      funnel,
      reasonCounts: campaign.reasonCounts,
      providerCallsAuthorized: false,
      monetaryCostCents: 0,
      contactCollectionAuthorized: false,
    },
  } });
  return { committed: true, campaign, organizationsStored: stored };
}

/**
 * Release the lease without committing a result.
 *
 * For the path where the attempt itself threw: the campaign must not stay
 * RUNNING behind an unexpired lease, and the outcome of a throw is unknown
 * rather than failed, so it is recorded as AMBIGUOUS with no organizations.
 */
export async function abandonB2bCampaignRun(tx, {
  campaignId, workspaceId, ownerId, leaseToken, failureCode = null, now = new Date(),
}) {
  const released = await tx.b2bDiscoveryCampaign.updateMany({
    where: { id: campaignId, workspaceId, ownerId, runLeaseToken: leaseToken },
    data: {
      status: "AMBIGUOUS",
      retryClass: "AMBIGUOUS",
      failureCode: typeof failureCode === "string" &&
        DISCOVERY_STAGE_FAILURES.includes(failureCode) ? failureCode : null,
      runLeaseToken: null,
      runLeaseUntil: null,
      completedAt: now,
    },
  });
  return { released: released.count === 1 };
}
