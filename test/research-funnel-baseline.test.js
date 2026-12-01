import test from "node:test";
import assert from "node:assert/strict";
import { summarizeResearchFunnel } from "../server/research-funnel-baseline.js";

const digest = "a".repeat(64);
const accessCounters = (overrides = {}) => ({ robots: 0, redirect: 0, dns: 0, http: 0, timeout: 0, content: 0, linked: 0, other: 0, ...overrides });
const base = () => ({ scope: { workspaceId: "cmabcdefghijklmnopqrstu", ownerId: "cmabcdefghijklmnopqrstv" },
  completeness: { complete: true, totalObservations: 1, returnedObservations: 1 },
  sourceJobCompleteness: { complete: true, total: 1, returned: 1 }, reservationCompleteness: { complete: true, missing: 0 },
  discoveryRun: { startedTasks: 2 }, tasks: [{ status: "COMPLETED" }],
  observations: [{ name: "Ada Lovelace", category: "COACHING", emailTriageStatus: "REVIEW_REQUIRED", emailTriageCode: "NAMED_EMAIL_EVIDENCE_REVIEW_REQUIRED", emailTriageEmail: "ada@example.org", emailTriageDigest: digest, emailTriageAt: new Date(), citationUrl: "https://example.org/ada" }],
  sourceJobs: [{ status: "COMPLETED", attempts: 1, proposedSourceUrl: "https://example.org/ada", lastErrorCode: null }], audits: [], acceptedContacts: [], spendReservations: [] });

test("reports distinct units, provenance, and qualified evidence without accepting contacts", () => {
  const result = summarizeResearchFunnel(base());
  assert.equal(result.stages.discoveryCalls.value, 2);
  assert.equal(result.stages.observations.value, 1);
  assert.equal(result.stages.qualifiedEvidence.value, 1);
  assert.equal(result.stages.humanAcceptedContacts.value, null);
  assert.equal(result.stages.qualifiedEvidence.source.includes("persisted"), true);
  assert.equal(result.readOnly, true);
});

test("keeps legacy access metadata and unreconciled cost unknown", () => {
  const snapshot = base();
  snapshot.audits = [{ action: "legacy", metadata: {} }];
  snapshot.spendReservations = [{ chargedCents: null }];
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.accessibility.reconstructable, false);
  assert.equal(result.accessibility.counts, null);
  assert.equal(result.cost.reconstructable, false);
  assert.equal(result.cost.totalChargedCents, null);
  assert.equal(result.cost.unknownReservationCount, 1);
});

test("counts historical and current reason codes separately and preserves scope", () => {
  const snapshot = base();
  snapshot.sourceJobs.push({ status: "COMPLETED", attempts: 1, lastErrorCode: "SOURCE_ALL_PAGES_UNAVAILABLE", proposedSourceUrl: null });
  snapshot.observations[0].emailTriageCode = "LEGACY_NO_EMAIL";
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.reasonCodes.sourceJobs.SOURCE_ALL_PAGES_UNAVAILABLE, 1);
  assert.equal(result.reasonCodes.inspection.LEGACY_NO_EMAIL, 1);
  assert.deepEqual(result.workspaceScope, { workspaceId: "cmabcdefghijklmnopqrstu", ownerId: "cmabcdefghijklmnopqrstv" });
});

test("empty and incomplete snapshots never invent access or qualified counts", () => {
  const result = summarizeResearchFunnel({ scope: { workspaceId: "cmabcdefghijklmnopqrstu", ownerId: "cmabcdefghijklmnopqrstv" }, tasks: [], observations: [], sourceJobs: [], audits: [], acceptedContacts: [] });
  assert.equal(result.stages.qualifiedEvidence.value, null);
  assert.equal(result.accessibility.counts, null);
  assert.equal(result.cost.totalChargedCents, null);
});

test("unknown qualification, URL attempts, and review-pending batch items stay unknown", () => {
  const snapshot = base();
  snapshot.observations = Array.from({ length: 251 }, () => snapshot.observations[0]);
  snapshot.completeness = { complete: true, totalObservations: 251, returnedObservations: 251 };
  snapshot.auditCompleteness = { complete: true, total: 1, returned: 1 };
  snapshot.audits = [{ action: "research.person-source.attempt.settled", metadata: { sourceInspection: { attempted: 3 } } }];
  snapshot.acceptedContacts = [{ status: "QUEUED" }, { status: "SAVED", resultCode: "CONTACT_SAVED_REVIEW_PENDING" }];
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.stages.qualifiedEvidence.value, null);
  assert.equal(result.stages.qualifiedEvidence.reconstructable, false);
  assert.equal(result.stages.urlInspectionAttempts.value, 3);
  assert.equal(result.stages.humanAcceptedContacts.value, null);
});

test("a partial snapshot at or below 250 rows cannot report qualification", () => {
  const snapshot = base();
  snapshot.completeness = { complete: false, totalObservations: 400, returnedObservations: 1 };
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.stages.qualifiedEvidence.value, null);
  assert.equal(result.stages.namedPersonEmailEvidence.value, null);
});

test("named-email evidence requires the exact persisted evidence code", () => {
  const snapshot = base();
  snapshot.observations.push({ ...snapshot.observations[0], emailTriageCode: "OTHER_REVIEW_REQUIRED" });
  snapshot.completeness = { complete: true, totalObservations: 2, returnedObservations: 2 };
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.stages.reviewRequired.value, 2);
  assert.equal(result.stages.namedPersonEmailEvidence.value, 1);
});

test("invalid or missing owner/workspace scope fails closed", () => {
  assert.throws(() => summarizeResearchFunnel({ tasks: [], observations: [], sourceJobs: [], audits: [], acceptedContacts: [] }), TypeError);
  assert.throws(() => summarizeResearchFunnel({ scope: { workspaceId: "other", ownerId: "cmabcdefghijklmnopqrstv" }, tasks: [], observations: [], sourceJobs: [], audits: [], acceptedContacts: [] }), TypeError);
});

test("truncated audits and missing reservations make dependent metrics unknown", () => {
  const snapshot = base();
  snapshot.auditCompleteness = { complete: false, total: 5001, returned: 5000 };
  snapshot.reservationCompleteness = { complete: false, requested: 2, returned: 1, missing: 1 };
  snapshot.spendReservations = [{ chargedCents: 100 }];
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.stages.urlInspectionAttempts.value, null);
  assert.equal(result.accessibility.counts, null);
  assert.equal(result.cost.totalChargedCents, null);
  assert.equal(result.cost.unknownReservationCount, 1);
});

test("truncated source jobs invalidate reconciled sampled costs and reason counts", () => {
  const snapshot = base();
  snapshot.sourceJobCompleteness = { complete: false, total: 150, returned: 1 };
  snapshot.spendReservations = [{ chargedCents: 12 }];
  snapshot.reservationCompleteness = { complete: false, requested: 1, returned: 1, missing: 0 };
  const report = summarizeResearchFunnel(snapshot);
  assert.equal(report.cost.totalChargedCents, null);
  assert.equal(report.cost.reconstructable, false);
  assert.equal(report.cost.unknownReservationCount, null);
  assert.equal(report.reasonCodes.sourceJobs, null);
  assert.equal(report.collectionCompleteness.reservations, false);
});

test("termination projection distinguishes supported persisted reasons from unknown", () => {
  const snapshot = base();
  for (const code of ["SOURCE_CONTINUATION_BUDGET_EXHAUSTED", "SOURCE_ZERO_YIELD_EARLY_STOP"]) {
    snapshot.fullRun = { status: "PARTIAL", lastCode: code };
    assert.equal(summarizeResearchFunnel(snapshot).termination.stopReason, code);
  }
  for (const fullRun of [null, { status: "SOURCE_RUNNING", lastCode: "SOURCE_CONTINUATION_BUDGET_EXHAUSTED" }, { status: "PARTIAL", lastCode: "UNSUPPORTED_RAW_VALUE" }, { status: "READY_FOR_REVIEW", lastCode: "SOURCE_CONTINUATION_BUDGET_EXHAUSTED" }]) {
    snapshot.fullRun = fullRun;
    assert.equal(summarizeResearchFunnel(snapshot).termination.classification, "UNKNOWN");
    assert.equal(summarizeResearchFunnel(snapshot).termination.stopReason, null);
  }
});

test("conservative settlement distinguishes reserved worst-case from settled charged amount", () => {
  const snapshot = base();
  snapshot.auditCompleteness = { complete: true, total: 1, returned: 1 };
  snapshot.reservationCompleteness = { complete: true, requested: 1, returned: 1, missing: 0 };
  snapshot.spendReservations = [
    { reservedCents: 500, chargedCents: 300, status: "SETTLED" },
    { reservedCents: 200, chargedCents: null, status: "RESERVED" },
  ];
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.cost.reservedWorstCaseCents, 700);
  assert.equal(result.cost.totalChargedCents, null);
  assert.equal(result.cost.knownChargedCents, 300);
  assert.equal(result.cost.certifiedProviderCents, null);
  assert.equal(result.cost.reconstructable, false);
  assert.equal(result.cost.unknownReservationCount, 1);
});

test("certified provider cost is never synthesized from internal ledger", () => {
  const snapshot = base();
  snapshot.auditCompleteness = { complete: true, total: 1, returned: 1 };
  snapshot.reservationCompleteness = { complete: true, requested: 1, returned: 1, missing: 0 };
  snapshot.spendReservations = [{ reservedCents: 500, chargedCents: 425, status: "SETTLED" }];
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.cost.certifiedProviderCents, null);
  assert.equal(result.cost.totalChargedCents, 425);
  assert.equal(result.cost.reservedWorstCaseCents, 500);
  assert.equal(result.cost.reconstructable, true);
});

test("incomplete reservations produce UNKNOWN cost", () => {
  const snapshot = base();
  snapshot.auditCompleteness = { complete: true, total: 1, returned: 1 };
  snapshot.reservationCompleteness = { complete: false, requested: 2, returned: 1, missing: 1 };
  snapshot.spendReservations = [{ reservedCents: 500, chargedCents: 300, status: "SETTLED" }];
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.cost.totalChargedCents, null);
  assert.equal(result.cost.reconstructable, false);
  assert.equal(result.cost.unknownReservationCount, 1);
  assert.equal(result.cost.note.includes("not returned"), true);
});

test("mixed legacy and current audit events do not produce falsely complete totals", () => {
  const snapshot = base();
  snapshot.auditCompleteness = { complete: true, total: 2, returned: 2 };
  snapshot.audits = [
    { action: "research.person-source.attempt.settled", metadata: { sourceInspection: { attempted: 5, accessFailures: accessCounters({ http: 2, timeout: 1 }) } } },
    { action: "research.full-run.zero-yield.stopped", metadata: { sourceInspection: { attempted: 3, accessFailures: { robots: 1 } } } },
  ];
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.accessibility.counts.http, 2);
  assert.equal(result.accessibility.counts.timeout, 1);
  assert.equal(result.accessibility.counts.robots, 0);
  assert.equal(result.accessibility.reconstructable, true);
  assert.equal(result.reasonCodes.historicalAuditActions["research.person-source.attempt.settled"], 1);
  assert.equal(result.reasonCodes.historicalAuditActions["research.full-run.zero-yield.stopped"], 1);
});

test("legacy audit events excluded from reducer do not inflate accessibility totals", () => {
  const snapshot = base();
  snapshot.auditCompleteness = { complete: true, total: 1, returned: 1 };
  snapshot.audits = [
    { action: "legacy.crawl.attempt", metadata: { sourceInspection: { attempted: 100, accessFailures: { http: 50 } } } },
    { action: "research.person-source.attempt.settled", metadata: { sourceInspection: { attempted: 5, accessFailures: accessCounters({ http: 2 }) } } },
  ];
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.accessibility.counts.http, 2);
  assert.equal(result.accessibility.reconstructable, true);
});

test("missing audit completeness metadata fails closed", () => {
  const snapshot = base();
  snapshot.audits = [{ action: "research.person-source.attempt.settled", metadata: { sourceInspection: { attempted: 3 } } }];
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.stages.urlInspectionAttempts.value, null);
  assert.equal(result.accessibility.counts, null);
  assert.equal(result.accessibility.reconstructable, false);
  assert.equal(result.accessibility.instrumentationComplete, false);
  assert.equal(result.accessibility.instrumentationAvailable, true);
  assert.equal(result.reasonCodes.historicalAuditActions, null);
});

test("database complete does not imply instrumentation complete", () => {
  const snapshot = base();
  snapshot.completeness = { complete: true, totalObservations: 1, returnedObservations: 1 };
  snapshot.audits = [{ action: "research.person-source.attempt.settled", metadata: { sourceInspection: { attempted: 3 } } }];
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.accessibility.databaseComplete, true);
  assert.equal(result.accessibility.instrumentationComplete, false);
  assert.equal(result.accessibility.instrumentationAvailable, true);
  assert.equal(result.stages.urlInspectionAttempts.value, null);
});

test("null reservation collection produces unknown cost without exception", () => {
  const snapshot = base();
  snapshot.sourceJobCompleteness = { complete: true, total: 1, returned: 1 };
  snapshot.reservationCompleteness = { complete: false, requested: 0, returned: 0, missing: 0 };
  snapshot.spendReservations = null;
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.cost.reservedWorstCaseCents, null);
  assert.equal(result.cost.totalChargedCents, null);
  assert.equal(result.cost.knownChargedCents, 0);
  assert.equal(result.cost.certifiedProviderCents, null);
  assert.equal(result.cost.reconstructable, false);
  assert.equal(result.cost.unknownReservationCount, null);
});

test("mixed instrumented and uninstrumented audit events produce partial instrumentation", () => {
  const snapshot = base();
  snapshot.auditCompleteness = { complete: true, total: 4, returned: 4 };
  snapshot.audits = [
    { action: "research.person-source.attempt.settled", metadata: { sourceInspection: { attempted: 5, accessFailures: accessCounters({ http: 2 }) } } },
    { action: "research.person-source.attempt.settled", metadata: {} },
    { action: "research.full-run.zero-yield.stopped", metadata: {} },
    { action: "legacy.crawl.attempt", metadata: { sourceInspection: { attempted: 100, accessFailures: { http: 50 } } } },
  ];
  const result = summarizeResearchFunnel(snapshot);
  // Audit rows are complete but instrumentation is not - only 1 of 2 relevant events has sourceInspection
  assert.equal(result.accessibility.instrumentationComplete, false);
  assert.equal(result.accessibility.instrumentationAvailable, true);
  assert.equal(result.accessibility.counts, null);
  assert.equal(result.accessibility.reconstructable, false);
  assert.equal(result.stages.urlInspectionAttempts.value, null);
  // historicalAuditActions only counts telemetry actions (not legacy)
  assert.equal(result.reasonCodes.historicalAuditActions["research.person-source.attempt.settled"], 2);
  assert.equal(result.reasonCodes.historicalAuditActions["research.full-run.zero-yield.stopped"], 1);
});

test("negative reserved cents make reserved worst case unknown", () => {
  const snapshot = base();
  snapshot.auditCompleteness = { complete: true, total: 1, returned: 1 };
  snapshot.reservationCompleteness = { complete: true, requested: 1, returned: 1, missing: 0 };
  snapshot.spendReservations = [
    { reservedCents: -500, chargedCents: 300, status: "SETTLED" },
  ];
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.cost.reservedWorstCaseCents, null);
  assert.equal(result.cost.reconstructable, false);
  assert.equal(result.cost.note.includes("reserved"), true);
});

test("negative charged cents make total charged unknown", () => {
  const snapshot = base();
  snapshot.auditCompleteness = { complete: true, total: 1, returned: 1 };
  snapshot.reservationCompleteness = { complete: true, requested: 1, returned: 1, missing: 0 };
  snapshot.spendReservations = [
    { reservedCents: 500, chargedCents: -300, status: "SETTLED" },
  ];
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.cost.totalChargedCents, null);
  assert.equal(result.cost.reconstructable, false);
  assert.equal(result.cost.knownChargedCents, 0);
});

test("invalid access failure counters do not silently become verified zeros", () => {
  const snapshot = base();
  snapshot.auditCompleteness = { complete: true, total: 1, returned: 1 };
  snapshot.audits = [
    { action: "research.person-source.attempt.settled", metadata: { sourceInspection: { attempted: 5, accessFailures: accessCounters({ http: -2, robots: 3 }) } } },
  ];
  const result = summarizeResearchFunnel(snapshot);
  // Negative access failure counters are invalid; counts must not include them.
  assert.equal(result.accessibility.counts, null);
  assert.equal(result.accessibility.reconstructable, false);
  assert.equal(result.accessibility.instrumentationComplete, false);
});

test("truncated audits make accessibility not reconstructable", () => {
  const snapshot = base();
  snapshot.auditCompleteness = { complete: false, total: 5001, returned: 5000 };
  snapshot.audits = [
    { action: "research.person-source.attempt.settled", metadata: { sourceInspection: { attempted: 5, accessFailures: accessCounters({ http: 2 }) } } },
  ];
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.accessibility.instrumentationComplete, false);
  assert.equal(result.accessibility.counts, null);
  assert.equal(result.accessibility.reconstructable, false);
  assert.equal(result.accessibility.note.includes("truncated"), true);
});
test("non-producer audit events cannot establish source inspection telemetry", () => {
  const snapshot = base();
  snapshot.auditCompleteness = { complete: true, total: 1, returned: 1 };
  snapshot.audits = [{ action: "research.full-run.stage.changed", metadata: { sourceInspection: { attempted: 5, accessFailures: accessCounters() } } }];
  const result = summarizeResearchFunnel(snapshot);
  assert.equal(result.accessibility.instrumentationAvailable, false);
  assert.equal(result.accessibility.instrumentationComplete, false);
  assert.equal(result.accessibility.counts, null);
  assert.equal(result.stages.urlInspectionAttempts.value, null);
});

test("missing and non-numeric access counters do not become verified zeros", () => {
  for (const accessFailures of [{ http: 2 }, accessCounters({ http: "2" }), null]) {
    const snapshot = base();
    snapshot.auditCompleteness = { complete: true, total: 1, returned: 1 };
    snapshot.audits = [{ action: "research.person-source.attempt.settled", metadata: { sourceInspection: { attempted: 5, accessFailures } } }];
    const result = summarizeResearchFunnel(snapshot);
    assert.equal(result.stages.urlInspectionAttempts.value, 5);
    assert.equal(result.accessibility.instrumentationComplete, false);
    assert.equal(result.accessibility.reconstructable, false);
    assert.equal(result.accessibility.counts, null);
  }
});
