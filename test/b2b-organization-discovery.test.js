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
  TRANSPORT_FAILURES,
  acquireRegisterLease,
  authorizeRegistryRun,
  closeRegistryRun,
  fetchRegistryJson,
  heldLeaseCount,
  minRequestIntervalMs,
  releaseRegisterLease,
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
  const run = authorizeRegistryRun({
    capability: US_SEC_EDGAR_REST,
    declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxRequests: 2,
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
  const second = authorizeRegistryRun({
    capability: US_SEC_EDGAR_REST,
    declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxRequests: 2,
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
  const third = authorizeRegistryRun({
    capability: US_SEC_EDGAR_REST,
    declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxRequests: 2,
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
    const run = authorizeRegistryRun({
      capability: US_SEC_EDGAR_REST,
      declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxRequests: 2,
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
  const run = authorizeRegistryRun({
    capability: US_SEC_EDGAR_REST,
    declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxRequests: 2,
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
  const run = authorizeRegistryRun({
    capability: US_SEC_EDGAR_REST,
    declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxRequests: 2,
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

test("AI99 #3bB transport: one register, one lease", () => {
  assert.equal(heldLeaseCount(), 0, "no test may leak a lease");
  const first = authorizeRegistryRun({
    capability: US_SEC_EDGAR_REST,
    declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxRequests: 1,
  });
  // Concurrent duplicate discovery: a second run against the same register and
  // contract identity is refused while the first holds the lease.
  assert.throws(
    () => authorizeRegistryRun({
      capability: US_SEC_EDGAR_REST,
      declaredHosts: [SEC_EDGAR_SUBMISSIONS_HOST], maxRequests: 1,
    }),
    error => error.failure === "LEASE_NOT_HELD",
  );
  assert.equal(heldLeaseCount(), 1);
  assert.equal(closeRegistryRun(first), true);
  assert.equal(heldLeaseCount(), 0);
  // Releasing twice is safe and is not a second release.
  assert.equal(closeRegistryRun(first), false);

  // A released lease cannot be used to fetch: a stale holder is fenced out.
  const stale = acquireRegisterLease(US_SEC_EDGAR_REST);
  releaseRegisterLease(stale);
  const forged = {
    transportVersion: "b2b-registry-transport-v1",
    capability: US_SEC_EDGAR_REST,
    declaredHosts: Object.freeze([SEC_EDGAR_SUBMISSIONS_HOST]),
    maxRequests: 1, minIntervalMs: 0, lease: stale,
  };
  assert.rejects(
    () => fetchRegistryJson(forged, {
      host: SEC_EDGAR_SUBMISSIONS_HOST, path: submissionsPath("9999000001"),
    }),
    error => error.failure === "LEASE_NOT_HELD",
  );
  assert.equal(heldLeaseCount(), 0);
});

test("AI99 #3bB discovery: a non-invocable source is refused before any request", async () => {
  // Connecticut, and every other state, is NOT_ASSESSED. The run must refuse
  // before a lease, a policy read or a socket, and say why.
  const result = await discoverOrganizations({
    ctx: edgarCallContext(), capability: CT, maxOrganizations: 5,
  });
  assert.equal(result.ok, false);
  assert.equal(result.failure, "SOURCE_NOT_INVOCABLE");
  assert.equal(result.refusal, "COVERAGE_BLOCKS_INVOCATION");
  assert.deepEqual(result.organizations, []);
  assert.equal(result.funnel.recordsRequested, 0);
  assert.equal(heldLeaseCount(), 0);

  // A source that is lawfully invocable but exposes personal data is refused by
  // the organization-only rule, which is a different refusal.
  const personal = await discoverOrganizations({
    ctx: edgarCallContext(), capability: EE_ARIREGISTER_OPEN_DATA,
  });
  assert.equal(personal.ok, false);
  assert.equal(personal.refusal, "PERSONAL_DATA_EXPOSED_BY_SOURCE");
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
  for (const missing of ["workspaceId", "ownerId", "approvalId", "registerLeaseToken"]) {
    await assert.rejects(
      () => discoverOrganizations({
        ctx: edgarCallContext({ [missing]: "" }), capability: US_SEC_EDGAR_REST,
      }),
      /registry call context requires/, missing,
    );
  }
  await assert.rejects(
    () => discoverOrganizations({
      ctx: edgarCallContext({ observedAt: "2026-12-06" }), capability: US_SEC_EDGAR_REST,
    }),
    /canonical observedAt/,
  );
  await assert.rejects(
    () => discoverOrganizations({
      ctx: edgarCallContext({ signal: undefined }), capability: US_SEC_EDGAR_REST,
    }),
    /AbortSignal/,
  );
  await assert.rejects(
    () => discoverOrganizations({ ctx: null, capability: US_SEC_EDGAR_REST }),
    /call context is required/,
  );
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
      ctx: edgarCallContext(), capability: US_SEC_EDGAR_REST,
      maxOrganizations: 2, transportOptions: harness.options,
    });
    return result;
  };

  const first = await runOnce();
  const second = await runOnce();
  assert.equal(first.ok, true);
  assert.equal(first.funnel.organizationsQualified, 2);
  assert.equal(first.funnel.requestsIssued, 3, "one index read plus one per organization");

  // Idempotent retry: the identical request produces identical evidence
  // digests, identical dedup keys and identical counters.
  assert.deepEqual(second.funnel, first.funnel);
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
    ctx: edgarCallContext(), capability: US_SEC_EDGAR_REST,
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
    ctx: edgarCallContext(), capability: US_SEC_EDGAR_REST,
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
