// AI99 Phase 3b-B — the Level 2 public-source technical smoke, reproducible.
//
// SKIPPED BY DEFAULT, AND THAT IS THE POINT. CI must not make outbound requests
// to a third party on every push: a test suite that quietly contacts a public
// source on every run is a rate-limit incident waiting to happen and is not
// something a reviewer has approved. So this file runs only when it is asked
// to, explicitly:
//
//     B2B_LIVE_SMOKE=1 node --test test/b2b-edgar-live-smoke.test.js
//
// WHAT IT DOES WHEN ENABLED. Exactly what the directive's Level 2 authorizes:
// bounded requests to one explicitly permitted public organization source,
// reading organization data only. It collects no personal data, calls no paid
// provider, writes nothing, and spends nothing — the capability gate requires a
// documented zero price, so a source that might charge cannot be reached at
// all. The ceiling is three organizations, not the pilot's twenty: this is a
// technical smoke, and the twenty-organization run is a separate Founder
// decision.
//
// WHAT IT ASSERTS. That the pipeline the offline tests exercise behaves the
// same way against the real source: real projection, real provenance, a real
// response digest, no identity claimed from a CIK, and deterministic
// deduplication. If the source changes shape, this fails here rather than in a
// pilot.
import test from "node:test";
import assert from "node:assert/strict";
import {
  discoverOrganizations,
  pilotOrganizationView,
} from "../server/b2b-organization-discovery.js";
import {
  heldLeaseCount,
  issueRegisterLease,
  resolveRegisterLease,
} from "../server/b2b-registry-transport.js";
import { US_SEC_EDGAR_REST } from "../server/b2b/registry-capability-catalogue.ts";
import {
  isOfficialSecEdgarLocator,
  verifySecEdgarOrganization,
} from "../server/b2b/registry-sec-edgar.ts";

const enabled = process.env.B2B_LIVE_SMOKE === "1";

test("AI99 #3bB live smoke: the permitted source yields qualified organizations",
  { skip: enabled ? false : "set B2B_LIVE_SMOKE=1 to run the live Level 2 smoke" },
  async () => {
    // The lease is issued server-side, HERE, and the call context carries that
    // exact token. The earlier revision passed the invented string
    // "lease-live-smoke", which the run accepted without comparing it to
    // anything — so the smoke proved less than it appeared to. A made-up token
    // now ends the run before a socket is opened.
    const lease = issueRegisterLease(US_SEC_EDGAR_REST);
    assert.notEqual(lease, null, "the register lease must be available");

    const result = await discoverOrganizations({
      ctx: {
        workspaceId: "ws-live-smoke",
        ownerId: "owner-live-smoke",
        approvalId: "approval-live-smoke",
        registerLeaseToken: lease.token,
        observedAt: new Date().toISOString(),
        signal: new AbortController().signal,
      },
      capability: US_SEC_EDGAR_REST,
      maxOrganizations: 3,
    });

    assert.equal(result.ok, true, `the run must succeed: ${result.failure ?? ""}`);
    // Every stage's own denominator, so a thin run is visible as a thin run.
    assert.equal(result.funnel.candidatesOffered, 3);
    assert.equal(result.funnel.recordsRetrieved, 3);
    assert.equal(result.funnel.recordsProjected, 3);
    assert.equal(result.funnel.organizationsQualified, 3);
    assert.equal(result.funnel.duplicatesCounted, 0);
    // THE REAL TRAFFIC. Four documents — the index plus three organizations —
    // and eight HTTP GETs, because each document is preceded by its own
    // access-policy read. The earlier revision reported four requests, which
    // was the document count and understated what sec.gov actually served.
    assert.equal(result.funnel.dataRequestsIssued, 4);
    assert.equal(result.funnel.policyRequestsIssued, 4);
    assert.equal(result.funnel.httpRequestsIssued, 8);
    // Inside the documented 10 requests/second: the transport paces every GET,
    // policy reads included, at the source's own stated rate.
    assert.ok(result.funnel.httpRequestsIssued <= (3 + 1) * 2);

    const keys = new Set();
    for (const entry of result.organizations) {
      const view = pilotOrganizationView(entry);
      // A verified organization name from the issuer, not a model's guess.
      assert.equal(typeof view.organizationName, "string");
      assert.ok(view.organizationName.length > 0);
      // Provenance that can be re-derived and audited.
      assert.equal(isOfficialSecEdgarLocator(view.sourceUrl), true);
      assert.match(view.retrievedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      assert.match(view.responseContentDigest, /^[0-9a-f]{64}$/);
      assert.match(view.evidenceDigest, /^[0-9a-f]{64}$/);
      assert.equal(verifySecEdgarOrganization(entry.organization), true);
      // The identity ceiling holds against real data: no CIK becomes an
      // identifier, and the outcome says so.
      assert.deepEqual(view.registryIdentifier,
        { unresolved: "UNRESOLVED_NO_IDENTITY_BEARING_SOURCE" });
      assert.equal(view.registryIdentified, false);
      assert.equal(view.qualificationOutcome, "QUALIFIED_SUPPLEMENTARY_EVIDENCE");
      assert.equal(view.supplementaryReference.mayEstablishRegistryIdentity, false);
      assert.match(view.supplementaryReference.value, /^\d{10}$/);
      // Fields the source cannot establish stay explicitly unavailable.
      assert.deepEqual(view.verifiedOfficialWebsite, { unavailable: "NOT_SUPPORTED_BY_SOURCE" });
      // Deduplication is deterministic and distinct per organization.
      assert.match(view.deduplicationKey, /^[0-9a-f]{64}$/);
      assert.equal(keys.has(view.deduplicationKey), false, "dedup keys must be distinct");
      keys.add(view.deduplicationKey);
    }
    assert.equal(keys.size, 3);
    // The only reason a qualified organization carries is the honest one.
    assert.equal(result.reasonCounts.REGISTRY_IDENTITY_NOT_ESTABLISHED, 3);
    // Exactly the lease that was issued, released exactly once.
    assert.equal(resolveRegisterLease(US_SEC_EDGAR_REST, lease.token), null);
    assert.equal(heldLeaseCount(), 0, "the run must release its register lease");
  });
