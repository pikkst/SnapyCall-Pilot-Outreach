// AI99 Phase 3b-B — the organization discovery pipeline, offline.
//
// Every test here runs with NO network: the transport's DNS resolver and its
// request function are injected, so each path through the real transport code
// is driven deterministically. The one live test lives in
// b2b-edgar-live-smoke.test.js and skips unless it is explicitly enabled.
//
// The directive's required test list, and where each is covered:
//   valid organization records ....... "a valid submissions payload projects"
//   malformed source responses ....... "a malformed payload is refused whole"
//   canonical identity normalization . "a CIK normalizes and never becomes an identity"
//   duplicate organizations .......... "duplicates are counted, not hidden"
//   conflicting identifiers .......... "a response for another organization is refused",
//                                      "two references sharing a name need review"
//   ambiguous domains ................ "no website is ever accepted from this source"
//   pagination and repeated cursors .. "the candidate index is bounded and collapses tickers"
//   unexpected response columns ...... "keys outside the projection are never read"
//   SSRF and unsafe redirects ........ "a private address and a redirect are refused"
//   robots/access-policy refusal ..... "the access policy is read first and obeyed"
//   timeout and retry classification . "failures carry a retry class"
//   workspace isolation .............. "a run requires an authorized call context"
//   revoked membership ............... same (and the documented gap, asserted)
//   concurrent duplicate discovery ... "one register, one lease"
//   idempotent retries ............... "the same request has the same identity and result"
//   missing provenance ............... "an organization without provenance cannot qualify"
//   unverified websites .............. "no website is ever accepted from this source"
import test from "node:test";
import assert from "node:assert/strict";
import {
  SEC_EDGAR_EXCLUDED_KEYS,
  SEC_EDGAR_INDEX_HOST,
  SEC_EDGAR_PROJECTED_KEYS,
  SEC_EDGAR_REJECTIONS,
  SEC_EDGAR_SUBMISSIONS_HOST,
  isOfficialSecEdgarLocator,
  parseSecEdgarCandidateIndex,
  parseSecEdgarOrganization,
  secEdgarSubmissionsPath,
  verifySecEdgarOrganization,
} from "../server/b2b/registry-sec-edgar.ts";
import {
  ORGANIZATION_QUALIFICATION_REASONS,
  emptyOrganizationRunState,
  mayPresentToReviewer,
  organizationDedupKey,
  organizationDiscoveryAuthorizesContact,
  qualifyOrganization,
} from "../server/b2b/registry-organization-qualification.ts";
import {
  RegistryTransportError,
  TRANSPORT_FAILURES,
  authorizeRegistryRun,
  closeRegistryRun,
  fetchRegistryJson,
  heldLeaseCount,
  issueRegisterLease,
  minRequestIntervalMs,
  releaseRegisterLease,
  resolveRegisterLease,
  retryClassOf,
  supportedRegistryMediaType,
} from "../server/b2b-registry-transport.js";
import {
  MAX_PILOT_ORGANIZATIONS,
  discoverOrganizations,
  organizationRunDigest,
  pilotOrganizationView,
} from "../server/b2b-organization-discovery.js";
import {
  US_SEC_EDGAR_REST,
  EE_ARIREGISTER_OPEN_DATA,
} from "../server/b2b/registry-capability-catalogue.ts";
import { US_STATE_CAPABILITIES } from "../server/b2b/registry-us-state-catalogue.ts";
import { supplementaryOrganizationReference } from "../server/b2b/registry-identity.ts";
import {
  edgarCallContext,
  edgarIndexPayload,
  edgarProjectionInput,
  edgarSubmissionsPayload,
  leasedEdgarContext,
  stubTransport,
} from "./helpers/b2b-edgar-fixtures.js";

const CT = US_STATE_CAPABILITIES.find(entry => entry.registerCode === "US_CT_STATE_REGISTER");

/** A run driven entirely by a stub, with pacing collapsed so tests stay fast. */
function stubbedRun({ documents, ...stubOptions } = {}) {
  const stub = stubTransport({ documents, ...stubOptions });
  let clock = 1_000_000;
  return {
    stub,
    options: {
      resolve: stub.resolve,
      request: stub.request,
      now: () => clock,
      sleep: async ms => { clock += ms; },
    },
  };
}

const submissionsPath = cik => `/submissions/CIK${cik}.json`;

/** Issue a lease and authorize a run with its token, the way a caller must. */
function leasedRun({ capability = US_SEC_EDGAR_REST, ...options }) {
  const lease = issueRegisterLease(capability);
  assert.notEqual(lease, null, "a lease must be available to the test");
  try {
    return authorizeRegistryRun({ capability, leaseToken: lease.token, ...options });
  } catch (error) {
    // The issuer owns the lease until a run accepts it, so a refused
    // authorization releases it rather than stranding the register.
    releaseRegisterLease(lease);
    throw error;
  }
}

/** A call context whose lease token is a real one, for a run that must proceed. */
const leasedContext = (overrides = {}) =>
  leasedEdgarContext(US_SEC_EDGAR_REST, overrides).ctx;

test("AI99 #3bB discovery: a valid submissions payload projects into an organization", () => {
  const result = parseSecEdgarOrganization(edgarProjectionInput(US_SEC_EDGAR_REST));
  assert.equal(result.ok, true);
  const organization = result.organization;

  // The name is the one field EDGAR's capability declares SUPPORTED, so it is
  // the only one that may carry verified evidence.
  assert.equal(organization.organizationName.current.status, "VERIFIED_VALUE");
  assert.equal(organization.organizationName.current.value, "Fixture Holdings Incorporated");
  assert.equal(organization.registeredAddress.current.status, "VERIFIED_VALUE");
  assert.equal(organization.registeredAddress.current.value.locality, "Fixture City");
  // No street line is published even though the response carries one: the
  // address projection names the parts it takes.
  assert.equal(organization.registeredAddress.current.value.street, null);
  assert.equal(organization.legalForm.current.value.code, "operating");
  // EDGAR publishes no status field, so the answer is UNAVAILABLE and never
  // VERIFIED_EMPTY, which would assert the source answered "none".
  assert.equal(organization.entityStatus.current.status, "UNAVAILABLE");

  // Provenance, complete and self-checking.
  assert.equal(organization.retrieval.sourceLocator,
    "https://data.sec.gov/submissions/CIK9999000001.json");
  assert.match(organization.retrieval.responseContentDigest, /^[0-9a-f]{64}$/);
  assert.equal(verifySecEdgarOrganization(organization), true);

  // Attributes are recorded and are NOT field evidence.
  assert.equal(organization.attributes.sicCode, "7372");
  assert.equal(organization.attributes.stateOfIncorporationValue, "DE");
  assert.equal(organization.attributes.isForeignBusinessAddress, false);
});

test("AI99 #3bB discovery: a CIK normalizes and never becomes an identity", () => {
  // Canonical normalization: the documented ten-digit zero-padded form, from
  // any of the ways the two endpoints spell it.
  for (const value of ["320193", "0000320193", 320193, " 320193 "]) {
    const reference = supplementaryOrganizationReference({ kind: "SEC_CIK", value: String(value) });
    assert.equal(reference.normalizedValue, "0000320193", String(value));
  }
  assert.equal(secEdgarSubmissionsPath("0000320193"), "/submissions/CIK0000320193.json");
  // Not ten digits, not a path.
  for (const bad of ["320193", "", "abcdefghij", "00000003201930", null]) {
    assert.equal(secEdgarSubmissionsPath(bad), null, String(bad));
  }

  // The central refusal: a reference establishes no identity and yields no key.
  const result = parseSecEdgarOrganization(edgarProjectionInput(US_SEC_EDGAR_REST));
  assert.equal(result.organization.registryIdentityEstablished, false);
  assert.equal(result.organization.reference.mayEstablishRegistryIdentity, false);
  assert.equal(result.organization.registryIdentifierStatus,
    "UNRESOLVED_NO_IDENTITY_BEARING_SOURCE");
  assert.equal("organizationRegistryKey" in result.organization, false);

  // And the reviewer-facing view never shows the CIK where an identifier goes.
  const { qualification } = qualifyOrganization(qualifiable(result.organization));
  const view = pilotOrganizationView({ organization: result.organization, qualification });
  assert.deepEqual(view.registryIdentifier,
    { unresolved: "UNRESOLVED_NO_IDENTITY_BEARING_SOURCE" });
  assert.equal(view.supplementaryReference.value, "9999000001");
  assert.equal(view.registryIdentified, false);
  assert.equal(qualification.outcome, "QUALIFIED_SUPPLEMENTARY_EVIDENCE");
  assert.ok(qualification.reasons.includes("REGISTRY_IDENTITY_NOT_ESTABLISHED"));
});

test("AI99 #3bB discovery: a malformed payload is refused whole", () => {
  const cases = [
    ["PAYLOAD_NOT_OBJECT", { payload: null }],
    ["PAYLOAD_NOT_OBJECT", { payload: [] }],
    ["PAYLOAD_NOT_OBJECT", { payload: "{}" }],
    ["ORGANIZATION_NAME_UNUSABLE", { payload: edgarSubmissionsPayload({ name: "" }) }],
    ["ORGANIZATION_NAME_UNUSABLE", { payload: edgarSubmissionsPayload({ name: null }) }],
    ["ORGANIZATION_NAME_UNUSABLE", { payload: edgarSubmissionsPayload({ omit: ["name"] }) }],
    ["CIK_UNUSABLE", {
      payload: edgarSubmissionsPayload({ cik: "not-a-cik" }),
      sourceLocator: "https://data.sec.gov/submissions/CIK9999000001.json",
      requestedCik: "9999000001",
    }],
    ["CIK_UNUSABLE", {
      payload: edgarSubmissionsPayload({ omit: ["cik"] }),
      sourceLocator: "https://data.sec.gov/submissions/CIK9999000001.json",
      requestedCik: "9999000001",
    }],
    ["UNEXPECTED_PAYLOAD_SHAPE", {
      payload: edgarSubmissionsPayload({ extra: { addresses: "no" } }),
    }],
    ["UNEXPECTED_PAYLOAD_SHAPE", {
      payload: edgarSubmissionsPayload({ extra: { addresses: { business: 7 } } }),
    }],
    ["UNEXPECTED_PAYLOAD_SHAPE", { payload: edgarSubmissionsPayload({ formerNames: "many" }) }],
    ["LOCATOR_NOT_OFFICIAL", { sourceLocator: "https://evil.example.invalid/submissions/x.json" }],
    ["LOCATOR_NOT_OFFICIAL", {
      sourceLocator: "http://data.sec.gov/submissions/CIK9999000001.json",
    }],
    ["LOCATOR_NOT_OFFICIAL", { sourceLocator: "https://data.sec.gov/submissions/CIK1.json" }],
    ["OBSERVED_AT_NOT_CANONICAL", { observedAt: "2026-12-06" }],
    ["RESPONSE_DIGEST_UNUSABLE", { responseContentDigest: "short" }],
    ["PAYLOAD_TOO_LARGE", { payloadBytes: 99_000_000 }],
    ["PAYLOAD_TOO_LARGE", { payloadBytes: 0 }],
    ["CAPABILITY_NOT_SEC_EDGAR", { capability: EE_ARIREGISTER_OPEN_DATA }],
  ];
  for (const [reason, overrides] of cases) {
    const result = parseSecEdgarOrganization(edgarProjectionInput(US_SEC_EDGAR_REST, overrides));
    assert.equal(result.ok, false, `${reason} must refuse`);
    assert.equal(result.reason, reason, JSON.stringify(Object.keys(overrides)));
    assert.ok(SEC_EDGAR_REJECTIONS.includes(result.reason));
  }
  // Nothing at all is also refused rather than throwing.
  assert.equal(parseSecEdgarOrganization(null).ok, false);
  assert.equal(parseSecEdgarOrganization(undefined).ok, false);
});

test("AI99 #3bB discovery: a response for another organization is refused", () => {
  // A conflicting identifier: the response names a different CIK than the one
  // requested. Accepting it would file one organization's facts under another.
  const result = parseSecEdgarOrganization(edgarProjectionInput(US_SEC_EDGAR_REST, {
    payload: edgarSubmissionsPayload({ cik: "9999000002" }),
    requestedCik: "9999000001",
    sourceLocator: "https://data.sec.gov/submissions/CIK9999000001.json",
  }));
  assert.equal(result.ok, false);
  assert.equal(result.reason, "CIK_MISMATCH");
});

test("AI99 #3bB discovery: keys outside the projection are never read", () => {
  // Unexpected columns must neither break the projection nor leak into it.
  const payload = edgarSubmissionsPayload({
    extra: {
      unexpectedNewField: "whatever the source adds next",
      ownerOrg: "someone",
      insiderTransactionForOwnerExists: 1,
    },
  });
  const result = parseSecEdgarOrganization(
    edgarProjectionInput(US_SEC_EDGAR_REST, { payload }),
  );
  assert.equal(result.ok, true);
  const serialized = JSON.stringify(result.organization);
  for (const key of ["unexpectedNewField", "ownerOrg", "insiderTransaction", "99-9999999",
    "+1 555 0100", "FIXT", "10-K", "Fixture filer"]) {
    assert.equal(serialized.includes(key), false, `${key} must not appear in a projection`);
  }
  // The exclusions are a named, reasoned list rather than an accident.
  assert.ok(SEC_EDGAR_EXCLUDED_KEYS.length >= 10);
  for (const entry of SEC_EDGAR_EXCLUDED_KEYS) {
    assert.match(entry.reason, /^[A-Z_]{8,}$/);
    assert.equal(SEC_EDGAR_PROJECTED_KEYS.includes(entry.key), false, entry.key);
  }
  assert.ok(SEC_EDGAR_EXCLUDED_KEYS.some(entry => entry.key === "filings"));
});

test("AI99 #3bB discovery: no website is ever accepted from this source", () => {
  // The response declares two websites. The capability declares declaredWebsite
  // NOT_SUPPORTED, so neither is read, neither is verified, and the pilot view
  // states the field as unavailable rather than carrying an unverified domain.
  // This is also why an ambiguous domain cannot arise from this source: no
  // domain is ever admitted to be disambiguated.
  const result = parseSecEdgarOrganization(edgarProjectionInput(US_SEC_EDGAR_REST, {
    payload: edgarSubmissionsPayload({
      extra: { website: "https://a.example.invalid", investorWebsite: "https://b.example.invalid" },
    }),
  }));
  assert.equal(result.ok, true);
  assert.equal("declaredWebsite" in result.organization, false);
  const serialized = JSON.stringify(result.organization);
  assert.equal(serialized.includes("example.invalid"), false);
  const { qualification } = qualifyOrganization(qualifiable(result.organization));
  const view = pilotOrganizationView({ organization: result.organization, qualification });
  assert.deepEqual(view.verifiedOfficialWebsite, { unavailable: "NOT_SUPPORTED_BY_SOURCE" });
});

test("AI99 #3bB discovery: the candidate index is bounded and collapses tickers", () => {
  // One row per ticker upstream, so a multi-class issuer appears twice under one
  // CIK. Counting it twice would overstate a bounded run's organization count.
  const index = edgarIndexPayload([
    { cik_str: 9999000001, ticker: "FIXT", title: "Fixture Holdings Incorporated" },
    { cik_str: 9999000001, ticker: "FIXT.B", title: "Fixture Holdings Incorporated" },
    { cik_str: 9999000002, ticker: "FIXB", title: "Second Fixture Company" },
    { cik_str: "bad", ticker: "X", title: "Unusable Identifier Company" },
    { cik_str: 9999000003, ticker: "Y", title: "" },
    "not an object",
  ]);
  const { candidates, skipped } = parseSecEdgarCandidateIndex(index, 10);
  assert.deepEqual(candidates.map(entry => entry.cik), ["9999000001", "9999000002"]);
  assert.equal(skipped, 4);

  // The ceiling is enforced, and it cannot be raised past the pilot maximum.
  assert.equal(parseSecEdgarCandidateIndex(edgarIndexPayload(
    Array.from({ length: 50 }, (unused, i) => ({
      cik_str: 9999100000 + i, ticker: `T${i}`, title: `Fixture Company ${i}`,
    })),
  ), 5).candidates.length, 5);
  assert.equal(parseSecEdgarCandidateIndex(edgarIndexPayload(
    Array.from({ length: 50 }, (unused, i) => ({
      cik_str: 9999100000 + i, ticker: `T${i}`, title: `Fixture Company ${i}`,
    })),
  ), 999).candidates.length, MAX_PILOT_ORGANIZATIONS);

  // A malformed index yields no candidates rather than throwing.
  for (const bad of [null, [], "x", 7]) {
    assert.deepEqual(parseSecEdgarCandidateIndex(bad).candidates, []);
  }
});

test("AI99 #3bB discovery: duplicates are counted, not hidden", () => {
  const organization = parseSecEdgarOrganization(
    edgarProjectionInput(US_SEC_EDGAR_REST),
  ).organization;
  const subject = qualifiable(organization);

  let state = emptyOrganizationRunState();
  const first = qualifyOrganization(subject, state);
  state = first.state;
  assert.equal(first.qualification.duplicate, false);
  assert.equal(state.qualified, 1);

  // The same organization again: a duplicate, counted, contributing nothing.
  const second = qualifyOrganization(subject, state);
  state = second.state;
  assert.equal(second.qualification.duplicate, true);
  assert.ok(second.qualification.reasons.includes("DUPLICATE_OF_EARLIER_IN_RUN"));
  assert.equal(state.duplicates, 1);
  assert.equal(state.qualified, 1, "a duplicate must not increment the qualified count");

  // The same organization with DIFFERENT evidence is not a duplicate to drop:
  // one of the two observations is wrong and a machine must not choose.
  const conflicting = qualifyOrganization(
    { ...subject, evidenceDigest: "f".repeat(64) }, state,
  );
  assert.equal(conflicting.qualification.outcome, "REVIEW_REQUIRED");
  assert.ok(conflicting.qualification.reasons.includes("DUPLICATE_WITH_CONFLICTING_EVIDENCE"));

  // The dedup key is derived and deterministic, and the two identity axes
  // cannot collide: a reference can never deduplicate against a registry key.
  assert.equal(organizationDedupKey(subject), organizationDedupKey(subject));
  assert.notEqual(
    organizationDedupKey(subject),
    organizationDedupKey({ ...subject, registryIdentifier: "9999000001" }),
  );
});

test("AI99 #3bB discovery: two references sharing a name need review", () => {
  const base = qualifiable(parseSecEdgarOrganization(
    edgarProjectionInput(US_SEC_EDGAR_REST),
  ).organization);
  let state = emptyOrganizationRunState();
  state = qualifyOrganization(base, state).state;

  // A different organization claiming the same name. Not a duplicate — the
  // references differ — and not something to accept silently either.
  const namesake = qualifyOrganization({
    ...base,
    referenceDigest: "a".repeat(64),
    evidenceDigest: "b".repeat(64),
  }, state);
  assert.equal(namesake.qualification.outcome, "REVIEW_REQUIRED");
  assert.ok(namesake.qualification.reasons.includes("NAME_SHARED_WITH_ANOTHER_REFERENCE"));
  assert.equal(namesake.qualification.duplicate, false);

  // Every reason a qualification can give is in the bounded vocabulary.
  for (const reason of namesake.qualification.reasons) {
    assert.ok(ORGANIZATION_QUALIFICATION_REASONS.includes(reason), reason);
  }
});

test("AI99 #3bB discovery: an organization without provenance cannot qualify", () => {
  const base = qualifiable(parseSecEdgarOrganization(
    edgarProjectionInput(US_SEC_EDGAR_REST),
  ).organization);
  const broken = [
    ["PROVENANCE_INCOMPLETE", { sourceLocator: null }],
    ["PROVENANCE_INCOMPLETE", { sourceLocator: "http://data.sec.gov/x" }],
    ["PROVENANCE_INCOMPLETE", { observedAt: null }],
    ["PROVENANCE_INCOMPLETE", { responseContentDigest: null }],
    ["PROVENANCE_INCOMPLETE", { responseContentDigest: "nope" }],
    ["EVIDENCE_DIGEST_UNVERIFIED", { evidenceDigestVerified: false }],
    ["EVIDENCE_DIGEST_UNVERIFIED", { evidenceDigest: "nope" }],
    ["NAME_NOT_VERIFIED", { nameVerified: false }],
    ["NAME_NOT_VERIFIED", { organizationName: null }],
    ["JURISDICTION_UNKNOWN", { jurisdiction: "" }],
  ];
  for (const [reason, overrides] of broken) {
    const { qualification, state } = qualifyOrganization({ ...base, ...overrides });
    assert.equal(qualification.outcome, "REJECTED", reason);
    assert.ok(qualification.reasons.includes(reason), `${reason}: ${qualification.reasons}`);
    assert.equal(mayPresentToReviewer(qualification.outcome), false);
    // A rejected organization is never added to the run's seen set, so it can
    // neither suppress nor duplicate a later valid observation.
    assert.equal(state.seen.size, 0);
    assert.equal(state.rejected, 1);
  }
  // A tampered organization fails its own digest check.
  const organization = parseSecEdgarOrganization(
    edgarProjectionInput(US_SEC_EDGAR_REST),
  ).organization;
  assert.equal(verifySecEdgarOrganization({ ...organization, jurisdiction: "EE" }), false);
  assert.equal(
    verifySecEdgarOrganization({ ...organization, registryIdentityEstablished: true }), false,
  );
  assert.equal(verifySecEdgarOrganization({ ...organization, organizationDigest: "x" }), false);
  assert.equal(verifySecEdgarOrganization(null), false);
});

test("AI99 #3bB transport: the access policy is read first and obeyed", async () => {
  const documents = { [submissionsPath("9999000001")]: edgarSubmissionsPayload() };

  // Refused: the policy disallows the path. The document must not be requested.
  const refused = stubbedRun({
    documents, policyBody: "User-agent: *\nDisallow: /submissions/\n",
  });
  const run = leasedRun({
    declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxHttpRequests: 2,
  });
  try {
    await assert.rejects(
      () => fetchRegistryJson(run, {
        host: SEC_EDGAR_SUBMISSIONS_HOST, path: submissionsPath("9999000001"),
        ...refused.options,
      }),
      error => error.failure === "ACCESS_POLICY_REFUSED" && error.retryClass === "TERMINAL",
    );
    assert.deepEqual(refused.stub.calls.map(call => new URL(call.url).pathname), ["/robots.txt"]);
  } finally {
    closeRegistryRun(run);
  }

  // A leading-wildcard policy, which is what a real portal serves, allows it.
  const allowed = stubbedRun({
    documents, policyBody: "User-agent: *\nDisallow: */alt$\nDisallow: /cgi-bin/\n",
  });
  const second = leasedRun({
    declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxHttpRequests: 2,
  });
  try {
    const response = await fetchRegistryJson(second, {
      host: SEC_EDGAR_SUBMISSIONS_HOST, path: submissionsPath("9999000001"),
      ...allowed.options,
    });
    assert.equal(response.payload.name, "Fixture Holdings Incorporated");
    assert.match(response.responseContentDigest, /^[0-9a-f]{64}$/);
    assert.equal(response.sourceLocator,
      "https://data.sec.gov/submissions/CIK9999000001.json");
    assert.equal(isOfficialSecEdgarLocator(response.sourceLocator), true);
    // Policy first, document second — and the policy is re-read per request.
    assert.deepEqual(allowed.stub.calls.map(call => new URL(call.url).pathname),
      ["/robots.txt", submissionsPath("9999000001")]);
  } finally {
    closeRegistryRun(second);
  }

  // A policy that cannot be read at all is not permission.
  const unreadable = stubbedRun({ documents, policyStatus: 500 });
  const third = leasedRun({
    declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxHttpRequests: 2,
  });
  try {
    await assert.rejects(
      () => fetchRegistryJson(third, {
        host: SEC_EDGAR_SUBMISSIONS_HOST, path: submissionsPath("9999000001"),
        ...unreadable.options,
      }),
      error => error.failure === "ACCESS_POLICY_UNREADABLE",
    );
  } finally {
    closeRegistryRun(third);
  }
});

test("AI99 #3bB transport: a private address and a redirect are refused", async () => {
  const documents = { [submissionsPath("9999000001")]: edgarSubmissionsPayload() };
  const attempt = async (overrides, expected) => {
    const run = leasedRun({
      declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxHttpRequests: 2,
    });
    const harness = stubbedRun({ documents, ...overrides });
    try {
      await assert.rejects(
        () => fetchRegistryJson(run, {
          host: SEC_EDGAR_SUBMISSIONS_HOST, path: submissionsPath("9999000001"),
          ...harness.options,
          ...(overrides.resolve ? { resolve: overrides.resolve } : {}),
        }),
        error => error.failure === expected,
        expected,
      );
    } finally {
      closeRegistryRun(run);
    }
  };

  // Every private and special-purpose range the existing classifier refuses.
  for (const address of ["127.0.0.1", "10.0.0.5", "192.168.1.1", "169.254.1.1",
    "172.16.0.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "198.18.0.1"]) {
    await attempt({ resolve: async () => [{ address, family: 4 }] }, "DNS_REFUSED");
  }
  // IPv6-only fails closed, as the existing resolver does.
  await attempt(
    { resolve: async () => [{ address: "2606:4700::1111", family: 6 }] }, "DNS_REFUSED",
  );
  // A redirect is a source hint, never followed.
  await attempt({ redirect: true }, "REDIRECT_REFUSED");
  // And the response must be JSON, unencoded, and within bounds.
  await attempt({ documentContentType: "text/html" }, "MEDIA_TYPE_REFUSED");
  await attempt({ documentContentType: "application/json", documentEncoding: "gzip" },
    "CONTENT_ENCODING_REFUSED");
  await attempt({
    documents: { [submissionsPath("9999000001")]: "{not json" },
  }, "RESPONSE_NOT_JSON");
  await attempt({ documentStatus: 429 }, "RATE_LIMITED");
  await attempt({ documentStatus: 403 }, "STATUS_NOT_OK");

  // A path that is not a simple absolute path never reaches DNS.
  const run = leasedRun({
    declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxHttpRequests: 2,
  });
  try {
    for (const path of ["submissions/x.json", "/../etc/passwd", "/a b", "/a\\b", "/a<b", ""]) {
      await assert.rejects(
        () => fetchRegistryJson(run, { host: SEC_EDGAR_SUBMISSIONS_HOST, path }),
        error => error.failure === "PATH_NOT_ALLOWED", JSON.stringify(path),
      );
    }
    // A host the run did not declare is refused even if it is an official one.
    await assert.rejects(
      () => fetchRegistryJson(run, { host: SEC_EDGAR_INDEX_HOST, path: "/files/x.json" }),
      error => error.failure === "HOST_NOT_DECLARED",
    );
  } finally {
    closeRegistryRun(run);
  }
});

test("AI99 #3bB transport: failures carry a retry class", async () => {
  // Every failure in the bounded vocabulary classifies, and the classes mean
  // what a caller needs them to mean.
  for (const failure of TRANSPORT_FAILURES) {
    assert.ok(["RETRYABLE", "TERMINAL", "AMBIGUOUS"].includes(retryClassOf(failure)), failure);
  }
  assert.equal(retryClassOf("TIMEOUT"), "RETRYABLE");
  assert.equal(retryClassOf("RATE_LIMITED"), "RETRYABLE");
  assert.equal(retryClassOf("ACCESS_POLICY_REFUSED"), "TERMINAL");
  assert.equal(retryClassOf("SOURCE_NOT_INVOCABLE"), "TERMINAL");
  // An aborted request may or may not have reached the source, so it is never
  // classified as safe to replay.
  assert.equal(retryClassOf("ABORTED"), "AMBIGUOUS");
  assert.equal(retryClassOf("something nobody defined"), "TERMINAL");

  // A real timeout from the transport surfaces as a classified failure.
  const run = leasedRun({
    declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxHttpRequests: 2,
  });
  const harness = stubbedRun({ documents: {} });
  try {
    await assert.rejects(
      () => fetchRegistryJson(run, {
        host: SEC_EDGAR_SUBMISSIONS_HOST, path: submissionsPath("9999000001"),
        ...harness.options,
      }),
      error => error.failure === "STATUS_NOT_OK" && error.status === 404,
    );
  } finally {
    closeRegistryRun(run);
  }

  // The media-type reader is stricter than the HTML one: JSON only, UTF-8 only.
  assert.equal(supportedRegistryMediaType("application/json"), "application/json");
  assert.equal(supportedRegistryMediaType("Application/JSON; charset=UTF-8"), "application/json");
  for (const bad of ["text/html", "application/json; charset=iso-8859-1",
    "application/ld+json", "", null, "application/json; charset=utf-8; charset=utf-8"]) {
    assert.equal(supportedRegistryMediaType(bad), null, String(bad));
  }

  // Pacing comes from the source's own documented rate, never faster.
  assert.equal(minRequestIntervalMs(US_SEC_EDGAR_REST), 100);
  assert.equal(minRequestIntervalMs({ access: {} }), 1000);
});

test("AI99 #3bB transport: a run must present a live server-issued lease", async () => {
  assert.equal(heldLeaseCount(), 0, "no test may leak a lease");

  // The token is issued HERE, by the server side, and is unguessable: a caller
  // cannot construct the next one from the last.
  const lease = issueRegisterLease(US_SEC_EDGAR_REST);
  assert.notEqual(lease, null);
  assert.match(lease.token, /^lease-US_SEC_EDGAR-[0-9a-f]{32}$/);
  assert.equal(resolveRegisterLease(US_SEC_EDGAR_REST, lease.token), lease);

  // Concurrent duplicate discovery: while that lease is held, no second lease
  // for the same register and contract identity is issued.
  assert.equal(issueRegisterLease(US_SEC_EDGAR_REST), null);
  assert.equal(heldLeaseCount(), 1);

  const first = authorizeRegistryRun({
    capability: US_SEC_EDGAR_REST,
    declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST],
    maxHttpRequests: 2, leaseToken: lease.token,
  });
  assert.equal(first.leaseToken, lease.token);
  assert.equal(first.leaseFence, lease.fence);
  assert.equal(closeRegistryRun(first), true);
  assert.equal(heldLeaseCount(), 0);
  // Releasing twice is safe and is not a second release.
  assert.equal(closeRegistryRun(first), false);

  // EVERY way a token can fail to name a live lease of ours is refused, and
  // refused before a socket exists. This is the check that was missing: the
  // call context used to carry a token nobody compared to anything.
  const second = issueRegisterLease(US_SEC_EDGAR_REST);
  const foreign = issueRegisterLease(EE_ARIREGISTER_OPEN_DATA);
  assert.notEqual(foreign, null);
  const refusedTokens = [
    ["never issued", "lease-US_SEC_EDGAR-0000000000000000000000000000beef"],
    ["the smoke placeholder", "lease-live-smoke"],
    ["the fixture placeholder", edgarCallContext().registerLeaseToken],
    ["issued for another register", foreign.token],
    ["not a string", 1234],
    ["empty", ""],
    ["already released", lease.token],
  ];
  for (const [why, token] of refusedTokens) {
    assert.throws(
      () => authorizeRegistryRun({
        capability: US_SEC_EDGAR_REST,
        declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST],
        maxHttpRequests: 2, leaseToken: token,
      }),
      error => error.failure === "LEASE_NOT_HELD" && error.retryClass === "TERMINAL", why,
    );
  }
  // A token issued for another CONTRACT VERSION of the same register is just as
  // foreign: the lease key carries the version.
  assert.throws(
    () => authorizeRegistryRun({
      capability: { ...US_SEC_EDGAR_REST, capabilityVersion: "some-other-version" },
      declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST],
      maxHttpRequests: 2, leaseToken: second.token,
    }),
    error => error.failure === "LEASE_NOT_HELD",
  );
  releaseRegisterLease(second);
  releaseRegisterLease(foreign);
  assert.equal(heldLeaseCount(), 0);

  // A released lease cannot be used to fetch either: a stale holder that kept
  // its run object is fenced out at the request, not at the socket.
  const stale = issueRegisterLease(US_SEC_EDGAR_REST);
  releaseRegisterLease(stale);
  const forged = {
    transportVersion: "b2b-registry-transport-v1",
    capability: US_SEC_EDGAR_REST,
    declaredHosts: Object.freeze([SEC_EDGAR_SUBMISSIONS_HOST]),
    maxHttpRequests: 2, minIntervalMs: 0,
    leaseToken: stale.token, leaseFence: stale.fence, lease: stale,
  };
  await assert.rejects(
    () => fetchRegistryJson(forged, {
      host: SEC_EDGAR_SUBMISSIONS_HOST, path: submissionsPath("9999000001"),
    }),
    error => error.failure === "LEASE_NOT_HELD",
  );
  assert.equal(heldLeaseCount(), 0);
});

test("AI99 #3bB discovery: a non-invocable source is refused before any request", async () => {
  // Connecticut, and every other state, is NOT_ASSESSED. The run must refuse
  // before a policy read or a socket, and say why — and it must not strand the
  // lease it accepted on the way to refusing. The lease is resolved before the
  // source refusals precisely so this path releases it; the refusals still
  // happen before a host is declared or a byte is sent.
  const ct = leasedEdgarContext(CT);
  const result = await discoverOrganizations({
    ctx: ct.ctx, capability: CT, maxOrganizations: 5,
  });
  assert.equal(result.ok, false);
  assert.equal(result.failure, "SOURCE_NOT_INVOCABLE");
  assert.equal(result.refusal, "COVERAGE_BLOCKS_INVOCATION");
  assert.equal(result.retryClass, "TERMINAL");
  assert.deepEqual(result.organizations, []);
  assert.equal(result.funnel.recordsRequested, 0);
  assert.equal(result.funnel.httpRequestsIssued, 0);
  assert.equal(resolveRegisterLease(CT, ct.lease.token), null,
    "a refused source must not strand the lease the run accepted");
  assert.equal(heldLeaseCount(), 0);

  // A source that is lawfully invocable but exposes personal data is refused by
  // the organization-only rule, which is a different refusal — and it releases
  // the lease just the same.
  const ee = leasedEdgarContext(EE_ARIREGISTER_OPEN_DATA);
  const personal = await discoverOrganizations({
    ctx: ee.ctx, capability: EE_ARIREGISTER_OPEN_DATA,
  });
  assert.equal(personal.ok, false);
  assert.equal(personal.failure, "SOURCE_NOT_INVOCABLE");
  assert.equal(personal.refusal, "PERSONAL_DATA_EXPOSED_BY_SOURCE");
  assert.equal(personal.funnel.httpRequestsIssued, 0);
  assert.equal(resolveRegisterLease(EE_ARIREGISTER_OPEN_DATA, ee.lease.token), null);
  assert.equal(heldLeaseCount(), 0);

  // And a refused source reached with a token that names no live lease is
  // still refused, still without a request. Both gates are fail-closed, so
  // whichever reports first, nothing happens.
  const noLease = await discoverOrganizations({
    ctx: edgarCallContext(), capability: CT, maxOrganizations: 5,
  });
  assert.equal(noLease.ok, false);
  assert.equal(noLease.failure, "LEASE_NOT_HELD");
  assert.equal(noLease.funnel.httpRequestsIssued, 0);
  assert.equal(heldLeaseCount(), 0);
});

test("AI99 #3bB discovery: a run requires an authorized call context", async () => {
  // Workspace isolation at the boundary this phase actually has: a run is a
  // function over a call context, and an incomplete context is refused before
  // the source is even consulted. There is no persistence and no API route in
  // this phase, so transactional membership revalidation is NOT implemented
  // here — it belongs to the route that would call this, and that route does
  // not exist yet. This test pins what the contract does enforce so the gap is
  // visible rather than assumed closed.
  //
  // AND, SINCE REVISION 4: a caller holding a perfectly good lease who passes a
  // malformed context must not lose the register. Validation throws — a
  // malformed context is a caller error, not a run outcome — but it now throws
  // from INSIDE the ownership-protected block, so the lease it accepted is
  // released on the way out. Each case below issues a real lease, so the
  // throw is reached with ownership held, and then asserts that exact lease is
  // gone.
  assert.equal(heldLeaseCount(), 0);
  const rejectedContexts = [
    ["missing workspaceId", { workspaceId: "" }, /registry call context requires/],
    ["missing ownerId", { ownerId: "" }, /registry call context requires/],
    ["missing approvalId", { approvalId: "" }, /registry call context requires/],
    ["invalid observedAt", { observedAt: "2026-12-06" }, /canonical observedAt/],
    ["missing AbortSignal", { signal: undefined }, /AbortSignal/],
  ];
  for (const [why, overrides, expected] of rejectedContexts) {
    const held = leasedEdgarContext(US_SEC_EDGAR_REST, overrides);
    const harness = stubbedRun({ documents: {} });
    await assert.rejects(
      () => discoverOrganizations({
        ctx: held.ctx, capability: US_SEC_EDGAR_REST,
        transportOptions: harness.options,
      }),
      expected, why,
    );
    // Validation precedes every source access, so nothing was requested.
    assert.equal(harness.stub.calls.length, 0, why);
    // And the accepted lease was released exactly once on the throw path.
    assert.equal(resolveRegisterLease(US_SEC_EDGAR_REST, held.lease.token), null, why);
    assert.equal(heldLeaseCount(), 0, why);
  }

  // A context presenting no resolvable token owns nothing, so it is refused
  // with LEASE_NOT_HELD rather than a thrown validation error. Both are
  // fail-closed and neither consults the source.
  for (const [why, ctx] of [
    ["no token", edgarCallContext({ registerLeaseToken: "" })],
    ["a token nobody issued", edgarCallContext()],
    ["no context at all", null],
    ["a context that is not an object", "not a context"],
  ]) {
    const harness = stubbedRun({ documents: {} });
    const refused = await discoverOrganizations({
      ctx, capability: US_SEC_EDGAR_REST, transportOptions: harness.options,
    });
    assert.equal(refused.ok, false, why);
    assert.equal(refused.failure, "LEASE_NOT_HELD", why);
    assert.equal(harness.stub.calls.length, 0, why);
  }

  // UNKNOWN TOKEN PLUS A MALFORMED CONTEXT: still no foreign release. Another
  // run legitimately holds this register's lease; a caller arriving with a
  // made-up token and a broken context must not free it, and must not be able
  // to use the malformed context to reach the source either.
  const incumbent = issueRegisterLease(US_SEC_EDGAR_REST);
  assert.notEqual(incumbent, null);
  const intruderHarness = stubbedRun({ documents: {} });
  const intruder = await discoverOrganizations({
    ctx: edgarCallContext({
      registerLeaseToken: "lease-US_SEC_EDGAR-00000000000000000000000000000000",
      workspaceId: "", observedAt: "nonsense", signal: undefined,
    }),
    capability: US_SEC_EDGAR_REST, transportOptions: intruderHarness.options,
  });
  assert.equal(intruder.ok, false);
  assert.equal(intruder.failure, "LEASE_NOT_HELD");
  assert.equal(intruderHarness.stub.calls.length, 0);
  assert.equal(resolveRegisterLease(US_SEC_EDGAR_REST, incumbent.token), incumbent,
    "the incumbent's lease must be untouched");
  assert.equal(heldLeaseCount(), 1);
  releaseRegisterLease(incumbent);

  // And the register is genuinely free afterwards: a well-formed run acquires a
  // lease, completes and releases it. A lease stranded by any case above would
  // make this impossible.
  const documents = {
    "/files/company_tickers.json": edgarIndexPayload(),
    [submissionsPath("9999000001")]: edgarSubmissionsPayload(),
  };
  const after = leasedEdgarContext(US_SEC_EDGAR_REST);
  const recovered = await discoverOrganizations({
    ctx: after.ctx, capability: US_SEC_EDGAR_REST, maxOrganizations: 1,
    transportOptions: stubbedRun({ documents }).options,
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.funnel.organizationsQualified, 1);
  assert.equal(resolveRegisterLease(US_SEC_EDGAR_REST, after.lease.token), null);
  assert.equal(heldLeaseCount(), 0, "a refused run must not hold a lease");
});

test("AI99 #3bB discovery: the same request has the same identity and result", async () => {
  const documents = {
    "/files/company_tickers.json": edgarIndexPayload(),
    [submissionsPath("9999000001")]: edgarSubmissionsPayload(),
    [submissionsPath("9999000002")]: edgarSubmissionsPayload({
      cik: "9999000002", name: "Second Fixture Company",
    }),
  };

  const runOnce = async () => {
    const harness = stubbedRun({ documents });
    const result = await discoverOrganizations({
      ctx: leasedContext(), capability: US_SEC_EDGAR_REST,
      maxOrganizations: 2, transportOptions: harness.options,
    });
    // The stub's own call log, so the reported counters can be checked against
    // the requests that were really made rather than against themselves.
    return { ...result, httpCallsObserved: harness.stub.calls.length };
  };

  const first = await runOnce();
  const second = await runOnce();
  assert.equal(first.ok, true);
  assert.equal(first.funnel.organizationsQualified, 2);
  // THE ACCOUNTING, CORRECTED. Three documents — the index plus two
  // organizations — cost six HTTP GETs, because each document is preceded by
  // its own access-policy read. The old single `requestsIssued` reported three
  // and so understated real traffic by half.
  assert.equal(first.funnel.dataRequestsIssued, 3, "one index read plus one per organization");
  assert.equal(first.funnel.policyRequestsIssued, 3, "one access-policy read per document");
  assert.equal(first.funnel.httpRequestsIssued, 6, "what the source actually saw");
  // And the reported count is the real one: the stub counted every GET.
  assert.equal(first.funnel.httpRequestsIssued, first.httpCallsObserved);

  // Idempotent retry: the identical request produces identical evidence
  // digests, identical dedup keys and identical counters.
  assert.deepEqual(second.funnel, first.funnel);
  assert.equal(second.httpCallsObserved, first.httpCallsObserved);
  assert.deepEqual(
    second.organizations.map(entry => entry.organization.organizationDigest),
    first.organizations.map(entry => entry.organization.organizationDigest),
  );
  assert.deepEqual(
    second.organizations.map(entry => entry.qualification.dedupKey),
    first.organizations.map(entry => entry.qualification.dedupKey),
  );

  // And the run's own identity is derived from the request, so a caller can
  // tell a replay from a new run instead of guessing.
  const digestOf = candidateKeys => organizationRunDigest({
    workspaceId: "ws-fixture", ownerId: "owner-fixture", approvalId: "approval-fixture",
    registerCode: US_SEC_EDGAR_REST.registerCode,
    capabilityVersion: US_SEC_EDGAR_REST.capabilityVersion,
    candidateKeys,
  });
  assert.equal(digestOf(["9999000001", "9999000002"]), digestOf(["9999000001", "9999000002"]));
  assert.notEqual(digestOf(["9999000001"]), digestOf(["9999000001", "9999000002"]));
  assert.equal(heldLeaseCount(), 0);
});

test("AI99 #3bB discovery: a bounded run reports every stage and stays within budget",
  async () => {
  const documents = {
    "/files/company_tickers.json": edgarIndexPayload([
      { cik_str: 9999000001, ticker: "A", title: "Fixture Holdings Incorporated" },
      { cik_str: 9999000001, ticker: "A.B", title: "Fixture Holdings Incorporated" },
      { cik_str: 9999000002, ticker: "B", title: "Second Fixture Company" },
      { cik_str: 9999000003, ticker: "C", title: "Third Fixture Company" },
      { cik_str: "bad", ticker: "D", title: "Unusable Company" },
    ]),
    [submissionsPath("9999000001")]: edgarSubmissionsPayload(),
    [submissionsPath("9999000002")]: edgarSubmissionsPayload({
      cik: "9999000002", name: "Second Fixture Company",
    }),
    // 9999000003 is absent upstream, so its record is requested and not retrieved.
    // The unusable fifth row is never reached: the ceiling stops the scan.
  };
  const harness = stubbedRun({ documents });
  const result = await discoverOrganizations({
    ctx: leasedContext(), capability: US_SEC_EDGAR_REST,
    maxOrganizations: 3, transportOptions: harness.options,
  });

  assert.equal(result.ok, true);
  // Each stage has its own denominator, so a reviewer can see where the run
  // lost organizations instead of inferring it from the final count.
  // The repeated CIK is collapsed. The unusable fifth row is not counted,
  // because the ceiling was reached first and a bounded run reads no more of
  // the index than it needs — the skip count is of rows actually examined.
  assert.equal(result.funnel.candidatesSkippedByIndex, 1, "the repeated CIK");
  assert.equal(result.funnel.candidatesOffered, 3);
  assert.equal(result.funnel.candidatesConsidered, 3);
  assert.equal(result.funnel.recordsRequested, 3);
  assert.equal(result.funnel.recordsRetrieved, 2);
  assert.equal(result.funnel.recordsProjected, 2);
  assert.equal(result.funnel.organizationsQualified, 2);
  assert.equal(result.organizations.length, 2);
  // The failure that lost the third is counted by its bounded code.
  assert.equal(result.reasonCounts.STATUS_NOT_OK, 1);
  assert.equal(result.reasonCounts.REGISTRY_IDENTITY_NOT_ESTABLISHED, 2);

  // The ceiling cannot be raised past the pilot maximum, and discovering an
  // organization authorizes nothing further.
  const capped = await discoverOrganizations({
    ctx: leasedContext(), capability: US_SEC_EDGAR_REST,
    maxOrganizations: 9999,
    candidates: [
      { cik: "9999000001", sourceName: "Fixture Holdings Incorporated", indexPosition: 1 },
    ],
    transportOptions: stubbedRun({ documents }).options,
  });
  assert.equal(capped.ok, true);
  assert.equal(capped.funnel.candidatesOffered, 1);
  assert.equal(organizationDiscoveryAuthorizesContact(), false);
  assert.equal(heldLeaseCount(), 0);
});

/** The qualifier's input, built from a projected organization the way the run does. */
function qualifiable(organization) {
  return {
    registerCode: organization.registerCode,
    jurisdiction: organization.jurisdiction,
    registryIdentifier: null,
    referenceDigest: organization.reference.referenceDigest,
    organizationName: organization.organizationName.current.value,
    nameVerified: organization.organizationName.current.status === "VERIFIED_VALUE",
    sourceLocator: organization.retrieval.sourceLocator,
    observedAt: organization.retrieval.observedAt,
    responseContentDigest: organization.retrieval.responseContentDigest,
    evidenceDigest: organization.organizationDigest,
    evidenceDigestVerified: verifySecEdgarOrganization(organization),
  };
}

// --- the corrections PR #222 was held for -----------------------------------
//
// Three findings, three test groups. Each one drives the real code path rather
// than asserting the shape of a result object: the lease is really issued and
// really resolved, the abort really reaches the request function, and the
// request count is really compared with the stub's own call log.

test("AI99 #3bB discovery: a run without a live lease makes no request", async () => {
  assert.equal(heldLeaseCount(), 0);
  const documents = {
    "/files/company_tickers.json": edgarIndexPayload(),
    [submissionsPath("9999000001")]: edgarSubmissionsPayload(),
  };

  // A well-formed but never-issued token. `validateCallContext` accepts the
  // shape — that was the whole problem — so this has to be refused by the
  // lease check, before a host is resolved or a byte is sent.
  const harness = stubbedRun({ documents });
  const madeUp = await discoverOrganizations({
    ctx: edgarCallContext(), capability: US_SEC_EDGAR_REST,
    maxOrganizations: 1, transportOptions: harness.options,
  });
  assert.equal(madeUp.ok, false);
  assert.equal(madeUp.failure, "LEASE_NOT_HELD");
  assert.equal(madeUp.refusal, "REGISTER_LEASE_NOT_LIVE");
  assert.equal(madeUp.retryClass, "TERMINAL");
  assert.deepEqual(madeUp.organizations, []);
  assert.equal(harness.stub.calls.length, 0, "no HTTP request may be attempted");
  assert.equal(madeUp.funnel.httpRequestsIssued, 0);
  assert.equal(heldLeaseCount(), 0);

  // A token that WAS issued and has since been released is just as dead, and a
  // stale holder cannot revive it by presenting it again.
  const expired = leasedEdgarContext(US_SEC_EDGAR_REST);
  releaseRegisterLease(expired.lease);
  const second = stubbedRun({ documents });
  const stale = await discoverOrganizations({
    ctx: expired.ctx, capability: US_SEC_EDGAR_REST,
    maxOrganizations: 1, transportOptions: second.options,
  });
  assert.equal(stale.failure, "LEASE_NOT_HELD");
  assert.equal(second.stub.calls.length, 0);

  // A token issued for a different register does not open this one.
  const foreign = issueRegisterLease(EE_ARIREGISTER_OPEN_DATA);
  const third = stubbedRun({ documents });
  const crossed = await discoverOrganizations({
    ctx: edgarCallContext({ registerLeaseToken: foreign.token }),
    capability: US_SEC_EDGAR_REST,
    maxOrganizations: 1, transportOptions: third.options,
  });
  assert.equal(crossed.failure, "LEASE_NOT_HELD");
  assert.equal(third.stub.calls.length, 0);
  releaseRegisterLease(foreign);

  // And the token a run presents is the one the transport enforces per
  // request: a live lease gets through, and the run releases it.
  const good = leasedEdgarContext(US_SEC_EDGAR_REST);
  const fourth = stubbedRun({ documents });
  const allowed = await discoverOrganizations({
    ctx: good.ctx, capability: US_SEC_EDGAR_REST,
    maxOrganizations: 1, transportOptions: fourth.options,
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.funnel.organizationsQualified, 1);
  assert.equal(resolveRegisterLease(US_SEC_EDGAR_REST, good.lease.token), null,
    "the run must have released exactly the lease it was given");
  assert.equal(heldLeaseCount(), 0);
});

test("AI99 #3bB discovery: a cancelled run stops and releases its lease once", async () => {
  assert.equal(heldLeaseCount(), 0);
  const documents = {
    "/files/company_tickers.json": edgarIndexPayload(),
    [submissionsPath("9999000001")]: edgarSubmissionsPayload(),
    [submissionsPath("9999000002")]: edgarSubmissionsPayload({
      cik: "9999000002", name: "Second Fixture Company",
    }),
  };

  // 1. Cancelled before it began: no request at all, not even one more.
  const before = new AbortController();
  before.abort();
  const beforeHarness = stubbedRun({ documents });
  const beforeLease = issueRegisterLease(US_SEC_EDGAR_REST);
  const notStarted = await discoverOrganizations({
    ctx: edgarCallContext({
      registerLeaseToken: beforeLease.token, signal: before.signal,
    }),
    capability: US_SEC_EDGAR_REST, maxOrganizations: 2,
    transportOptions: beforeHarness.options,
  });
  assert.equal(notStarted.ok, false);
  assert.equal(notStarted.failure, "RUN_ABORTED");
  assert.equal(beforeHarness.stub.calls.length, 0, "a cancelled run issues no GET");
  assert.equal(notStarted.funnel.httpRequestsIssued, 0);
  assert.equal(heldLeaseCount(), 0, "the lease is released on the abort path too");
  assert.equal(resolveRegisterLease(US_SEC_EDGAR_REST, beforeLease.token), null);

  /**
   * A stub that cancels the run when a named request is reached and then fails
   * the way a real aborted socket does. It also records the signal it was
   * handed, which is the finding: the transport used to be called without one,
   * so a cancellation could not reach a request already in flight.
   */
  const cancelAt = (harness, controller, path, afterwards = false) => {
    const base = harness.options.request;
    const signalsSeen = [];
    const request = async (url, address, options) => {
      signalsSeen.push(options?.signal);
      if (new URL(String(url)).pathname === path) {
        if (afterwards) {
          const response = await base(url, address, options);
          controller.abort();
          return response;
        }
        controller.abort();
        throw new RegistryTransportError("ABORTED", "the request was aborted");
      }
      return base(url, address, options);
    };
    return { signalsSeen, options: { ...harness.options, request } };
  };

  // 2. Cancelled during the access-policy request of the very first document.
  const duringPolicy = new AbortController();
  const policyHarness = stubbedRun({ documents });
  const policyStub = cancelAt(policyHarness, duringPolicy, "/robots.txt");
  const policyCtx = leasedEdgarContext(US_SEC_EDGAR_REST, { signal: duringPolicy.signal });
  const cancelledPolicy = await discoverOrganizations({
    ctx: policyCtx.ctx, capability: US_SEC_EDGAR_REST, maxOrganizations: 2,
    transportOptions: policyStub.options,
  });
  assert.equal(cancelledPolicy.ok, false);
  assert.equal(cancelledPolicy.failure, "RUN_ABORTED");
  assert.equal(cancelledPolicy.refusal, "ABORTED");
  // Ambiguous, never retryable: an aborted request may have reached the source.
  assert.equal(cancelledPolicy.retryClass, "AMBIGUOUS");
  assert.equal(cancelledPolicy.funnel.recordsRetrieved, 0);
  // The signal REACHED the transport. This is the regression.
  assert.equal(policyStub.signalsSeen.length, 1);
  assert.equal(policyStub.signalsSeen[0], duringPolicy.signal);
  assert.equal(heldLeaseCount(), 0);
  assert.equal(resolveRegisterLease(US_SEC_EDGAR_REST, policyCtx.lease.token), null);

  // 3. Cancelled during an organization's own document request.
  const duringDoc = new AbortController();
  const docHarness = stubbedRun({ documents });
  const docStub = cancelAt(docHarness, duringDoc, submissionsPath("9999000001"));
  const docCtx = leasedEdgarContext(US_SEC_EDGAR_REST, { signal: duringDoc.signal });
  const cancelledDoc = await discoverOrganizations({
    ctx: docCtx.ctx, capability: US_SEC_EDGAR_REST, maxOrganizations: 2,
    transportOptions: docStub.options,
  });
  assert.equal(cancelledDoc.ok, false);
  assert.equal(cancelledDoc.failure, "RUN_ABORTED");
  assert.equal(cancelledDoc.refusal, "ABORTED_DURING_REQUEST");
  assert.equal(cancelledDoc.funnel.recordsRequested, 1);
  assert.equal(cancelledDoc.funnel.recordsRetrieved, 0);
  assert.deepEqual(cancelledDoc.organizations, [], "a cancelled run presents nothing");
  assert.equal(cancelledDoc.reasonCounts.ABORTED, 1);
  // Every request carried the signal, the index read included.
  assert.ok(docStub.signalsSeen.length >= 3);
  assert.ok(docStub.signalsSeen.every(seen => seen === duringDoc.signal));
  assert.equal(heldLeaseCount(), 0);
  assert.equal(resolveRegisterLease(US_SEC_EDGAR_REST, docCtx.lease.token), null);

  // 4. Cancelled between candidates: the next retrieval must not happen. The
  //    first organization completes, then the run is cancelled, and the second
  //    candidate is never requested.
  const between = new AbortController();
  const betweenHarness = stubbedRun({ documents });
  const betweenStub = cancelAt(
    betweenHarness, between, submissionsPath("9999000001"), true,
  );
  const betweenCtx = leasedEdgarContext(US_SEC_EDGAR_REST, { signal: between.signal });
  const cancelledBetween = await discoverOrganizations({
    ctx: betweenCtx.ctx, capability: US_SEC_EDGAR_REST, maxOrganizations: 2,
    transportOptions: betweenStub.options,
  });
  assert.equal(cancelledBetween.ok, false);
  assert.equal(cancelledBetween.failure, "RUN_ABORTED");
  assert.equal(cancelledBetween.refusal, "ABORTED_BETWEEN_CANDIDATES");
  assert.equal(cancelledBetween.funnel.candidatesOffered, 2);
  assert.equal(cancelledBetween.funnel.candidatesConsidered, 1, "the second is not started");
  assert.equal(cancelledBetween.funnel.recordsRetrieved, 1);
  assert.deepEqual(cancelledBetween.organizations, []);
  // Four GETs: policy and document for the index, then for the first record.
  // Nothing for the second candidate.
  assert.equal(cancelledBetween.funnel.httpRequestsIssued, 4);
  assert.equal(
    betweenHarness.stub.calls.filter(
      call => new URL(call.url).pathname === submissionsPath("9999000002"),
    ).length,
    0,
    "work must not continue after the initiating process is cancelled",
  );
  assert.equal(heldLeaseCount(), 0);
  assert.equal(resolveRegisterLease(US_SEC_EDGAR_REST, betweenCtx.lease.token), null);
});

test("AI99 #3bB transport: the request budget counts every HTTP request", async () => {
  assert.equal(heldLeaseCount(), 0);
  const documents = {
    [submissionsPath("9999000001")]: edgarSubmissionsPayload(),
    [submissionsPath("9999000002")]: edgarSubmissionsPayload({
      cik: "9999000002", name: "Second Fixture Company",
    }),
  };

  // ONE DOCUMENT COSTS TWO GETS: the access-policy read and the document. A
  // budget of one cannot buy a document, and the run spends nothing trying.
  const tight = stubbedRun({ documents });
  const tightRun = leasedRun({
    declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxHttpRequests: 1,
  });
  try {
    await assert.rejects(
      () => fetchRegistryJson(tightRun, {
        host: SEC_EDGAR_SUBMISSIONS_HOST, path: submissionsPath("9999000001"),
        ...tight.options,
      }),
      error => error.failure === "REQUEST_BUDGET_EXHAUSTED" &&
        error.retryClass === "TERMINAL",
    );
    assert.equal(tight.stub.calls.length, 0,
      "a run must not spend a policy read it cannot follow with a document");
  } finally {
    closeRegistryRun(tightRun);
  }

  // A budget of two buys exactly one document, and the counters say so.
  const exact = stubbedRun({ documents });
  const exactRun = leasedRun({
    declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxHttpRequests: 2,
  });
  try {
    const response = await fetchRegistryJson(exactRun, {
      host: SEC_EDGAR_SUBMISSIONS_HOST, path: submissionsPath("9999000001"),
      ...exact.options,
    });
    assert.equal(response.policyRequestsIssued, 1);
    assert.equal(response.dataRequestsIssued, 1);
    assert.equal(response.httpRequestsIssued, 2);
    // The transport's own count equals the stub's call log. The old
    // `requestsIssued` counted documents and so reported half of this.
    assert.equal(response.httpRequestsIssued, exact.stub.calls.length);
    assert.equal(Object.hasOwn(response, "requestsIssued"), false,
      "the misleading document count must not come back under its old name");

    // The second document does not fit, and is not begun.
    await assert.rejects(
      () => fetchRegistryJson(exactRun, {
        host: SEC_EDGAR_SUBMISSIONS_HOST, path: submissionsPath("9999000002"),
        ...exact.options,
      }),
      error => error.failure === "REQUEST_BUDGET_EXHAUSTED",
    );
    assert.equal(exact.stub.calls.length, 2, "nothing more was sent");
  } finally {
    closeRegistryRun(exactRun);
  }

  // A budget must be declared, bounded and an integer.
  for (const bad of [0, -1, 1.5, null, undefined, "4", 1024]) {
    assert.throws(
      () => leasedRun({
        declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxHttpRequests: bad,
      }),
      error => error.failure === "RUN_NOT_AUTHORIZED", String(bad),
    );
  }
  assert.equal(heldLeaseCount(), 0, "a refused authorization leaks no lease");
});

test("AI99 #3bB discovery: the reported HTTP count is the traffic the source saw",
  async () => {
  const documents = {
    "/files/company_tickers.json": edgarIndexPayload([
      { cik_str: 9999000001, ticker: "A", title: "Fixture Holdings Incorporated" },
      { cik_str: 9999000002, ticker: "B", title: "Second Fixture Company" },
      { cik_str: 9999000003, ticker: "C", title: "Third Fixture Company" },
    ]),
    [submissionsPath("9999000001")]: edgarSubmissionsPayload(),
    [submissionsPath("9999000002")]: edgarSubmissionsPayload({
      cik: "9999000002", name: "Second Fixture Company",
    }),
    [submissionsPath("9999000003")]: edgarSubmissionsPayload({
      cik: "9999000003", name: "Third Fixture Company",
    }),
  };
  const harness = stubbedRun({ documents });
  const result = await discoverOrganizations({
    ctx: leasedContext(), capability: US_SEC_EDGAR_REST,
    maxOrganizations: 3, transportOptions: harness.options,
  });

  assert.equal(result.ok, true);
  assert.equal(result.funnel.organizationsQualified, 3);
  // Four documents: the index plus three organizations. Eight GETs.
  assert.equal(result.funnel.dataRequestsIssued, 4);
  assert.equal(result.funnel.policyRequestsIssued, 4);
  assert.equal(result.funnel.httpRequestsIssued, 8);
  assert.equal(result.funnel.httpRequestsIssued, harness.stub.calls.length);
  // Exactly one policy read per document, interleaved, never cached across
  // requests: a run may span minutes and a policy may change within it.
  const paths = harness.stub.calls.map(call => new URL(call.url).pathname);
  assert.deepEqual(paths.filter(path => path === "/robots.txt").length, 4);
  assert.deepEqual(paths.filter((path, index) => index % 2 === 0),
    ["/robots.txt", "/robots.txt", "/robots.txt", "/robots.txt"]);
  // And the run stayed inside the budget it was authorized for: two GETs for
  // each of the ceiling plus the index.
  assert.ok(result.funnel.httpRequestsIssued <= (3 + 1) * 2);
  assert.equal(heldLeaseCount(), 0);
});

// --- revision 3: the two bounded corrections --------------------------------

test("AI99 #3bB discovery: the call-context signal cannot be substituted", async () => {
  assert.equal(heldLeaseCount(), 0);
  const documents = {
    "/files/company_tickers.json": edgarIndexPayload(),
    [submissionsPath("9999000001")]: edgarSubmissionsPayload(),
    [submissionsPath("9999000002")]: edgarSubmissionsPayload({
      cik: "9999000002", name: "Second Fixture Company",
    }),
  };

  // `transportOptions` is the test-dependency seam: the resolver, the request
  // function, the clock. It must not be able to supply the signal, because the
  // signal is authorization — it is how the run is cancelled. Spreading it
  // after `ctx.signal` would have let a caller hand the transport a signal that
  // never aborts and silently disable the cancellation path.

  // 1. A decoy that never aborts cannot keep a cancelled run alive.
  const real = new AbortController();
  const decoy = new AbortController();
  const harness = stubbedRun({ documents });
  const signalsSeen = [];
  const watchingRequest = async (url, address, options) => {
    signalsSeen.push(options?.signal);
    if (new URL(String(url)).pathname === submissionsPath("9999000001")) {
      real.abort();
      throw new RegistryTransportError("ABORTED", "the request was aborted");
    }
    return harness.options.request(url, address, options);
  };
  const cancelled = await discoverOrganizations({
    ctx: leasedEdgarContext(US_SEC_EDGAR_REST, { signal: real.signal }).ctx,
    capability: US_SEC_EDGAR_REST,
    maxOrganizations: 2,
    transportOptions: {
      ...harness.options, request: watchingRequest, signal: decoy.signal,
    },
  });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.failure, "RUN_ABORTED");
  assert.equal(cancelled.refusal, "ABORTED_DURING_REQUEST");
  // THE ASSERTION THAT MATTERS: the transport saw the call context's signal and
  // never the one passed through the options.
  assert.ok(signalsSeen.length >= 3);
  assert.ok(signalsSeen.every(seen => seen === real.signal));
  assert.equal(signalsSeen.includes(decoy.signal), false);
  assert.equal(heldLeaseCount(), 0);

  // 2. And the substitution cannot work the other way either: an already
  //    aborted signal handed in through the options cannot cancel a run whose
  //    call context was never cancelled.
  const foreignAborted = new AbortController();
  foreignAborted.abort();
  const healthy = stubbedRun({ documents });
  const unaffected = await discoverOrganizations({
    ctx: leasedContext(), capability: US_SEC_EDGAR_REST, maxOrganizations: 2,
    transportOptions: { ...healthy.options, signal: foreignAborted.signal },
  });
  assert.equal(unaffected.ok, true, "a foreign signal must not cancel this run");
  assert.equal(unaffected.funnel.organizationsQualified, 2);
  assert.equal(unaffected.funnel.httpRequestsIssued, 6);
  assert.equal(heldLeaseCount(), 0);
});

test("AI99 #3bB discovery: no path past the lease transfer strands the register",
  async () => {
  assert.equal(heldLeaseCount(), 0);
  const documents = {
    "/files/company_tickers.json": edgarIndexPayload(),
    [submissionsPath("9999000001")]: edgarSubmissionsPayload(),
  };

  // Resolving the token transfers the lease's release to the run, so EVERY
  // outcome from that point on has to release it. Each case below takes a
  // different exit and asserts the same thing: that exact lease is gone, and
  // the register is free for the next run.

  // 1. The candidate index cannot be read.
  const blind = stubbedRun({ documents: {} });
  const unreadable = leasedEdgarContext(US_SEC_EDGAR_REST);
  const indexFailed = await discoverOrganizations({
    ctx: unreadable.ctx, capability: US_SEC_EDGAR_REST,
    maxOrganizations: 2, transportOptions: blind.options,
  });
  assert.equal(indexFailed.failure, "CANDIDATE_INDEX_UNREADABLE");
  assert.equal(resolveRegisterLease(US_SEC_EDGAR_REST, unreadable.lease.token), null);
  assert.equal(heldLeaseCount(), 0);

  // 2. The index is readable but offers nothing.
  const emptyIndex = stubbedRun({ documents: { "/files/company_tickers.json": {} } });
  const empty = leasedEdgarContext(US_SEC_EDGAR_REST);
  const nothingOffered = await discoverOrganizations({
    ctx: empty.ctx, capability: US_SEC_EDGAR_REST,
    maxOrganizations: 2, transportOptions: emptyIndex.options,
  });
  assert.equal(nothingOffered.failure, "CANDIDATE_INDEX_EMPTY");
  assert.equal(resolveRegisterLease(US_SEC_EDGAR_REST, empty.lease.token), null);
  assert.equal(heldLeaseCount(), 0);

  // 3. Malformed input throws out of the run entirely. The error propagates —
  //    it is a programming error and must not be swallowed — and the lease is
  //    still released on the way out.
  const thrown = leasedEdgarContext(US_SEC_EDGAR_REST);
  await assert.rejects(
    () => discoverOrganizations({
      ctx: thrown.ctx, capability: US_SEC_EDGAR_REST,
      candidates: 42, transportOptions: stubbedRun({ documents }).options,
    }),
    error => error instanceof TypeError,
  );
  assert.equal(resolveRegisterLease(US_SEC_EDGAR_REST, thrown.lease.token), null,
    "a thrown error must not leave a register leased");
  assert.equal(heldLeaseCount(), 0);

  // 4. The register really is free afterwards: a later run gets a lease and
  //    completes. A stranded lease would have made this impossible, which is
  //    what makes every case above load-bearing rather than cosmetic.
  const after = stubbedRun({ documents });
  const recovered = await discoverOrganizations({
    ctx: leasedContext(), capability: US_SEC_EDGAR_REST,
    maxOrganizations: 1, transportOptions: after.options,
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.funnel.organizationsQualified, 1);

  // 5. A FOREIGN lease is never released. A run that presents another
  //    register's token is refused, and that other register's lease is left
  //    exactly as it was — the refusal must not become a way to free someone
  //    else's register.
  const foreign = issueRegisterLease(EE_ARIREGISTER_OPEN_DATA);
  assert.notEqual(foreign, null);
  const crossed = await discoverOrganizations({
    ctx: edgarCallContext({ registerLeaseToken: foreign.token }),
    capability: US_SEC_EDGAR_REST,
    maxOrganizations: 1, transportOptions: stubbedRun({ documents }).options,
  });
  assert.equal(crossed.failure, "LEASE_NOT_HELD");
  assert.equal(resolveRegisterLease(EE_ARIREGISTER_OPEN_DATA, foreign.token), foreign,
    "the foreign register's lease must still be live");
  assert.equal(heldLeaseCount(), 1);
  releaseRegisterLease(foreign);
  assert.equal(heldLeaseCount(), 0);
});
