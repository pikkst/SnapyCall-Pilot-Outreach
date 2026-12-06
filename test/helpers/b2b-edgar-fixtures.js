// Synthetic fixtures for the AI99 Phase 3b-B organization discovery pipeline.
//
// FIXTURE PROVENANCE: every value here was written by hand for these tests. No
// real response body is stored in this repository. The SHAPE mirrors what one
// bounded authorized request to the SEC submissions API returned on
// 2026-12-06 — the key names, their types and the nesting — but the
// organization names, identifiers and addresses are placeholders: CIKs are in
// the 9999xxxxxx range, which no real filer occupies, and every name carries a
// FIXTURE marker. There are no real organizations, no real people and no
// contact data of any kind here.
import { contentDigest } from "../../server/b2b/registry-canonical.ts";
import { issueRegisterLease } from "../../server/b2b-registry-transport.js";

export const EDGAR_FIXTURE_OBSERVED_AT = "2026-12-06T12:00:00.000Z";

/** One synthetic submissions payload, carrying the projected keys and some excluded ones. */
export function edgarSubmissionsPayload({
  cik = "9999000001",
  name = "Fixture Holdings Incorporated",
  entityType = "operating",
  sic = "7372",
  sicDescription = "Fixture Prepackaged Software",
  stateOfIncorporation = "DE",
  formerNames = [],
  business = {
    street1: "1 Fixture Way",
    city: "Fixture City",
    stateOrCountry: "DE",
    zipCode: "19901",
    countryCode: "US",
    isForeignLocation: false,
  },
  extra = {},
  omit = [],
} = {}) {
  const payload = {
    cik,
    entityType,
    sic,
    sicDescription,
    name,
    stateOfIncorporation,
    formerNames,
    addresses: business === null ? null : { business, mailing: business },
    // Excluded by the projection policy, present so the tests prove exclusion.
    ein: "99-9999999",
    phones: ["+1 555 0100"],
    tickers: ["FIXT"],
    exchanges: ["Fixture Exchange"],
    category: "Fixture filer",
    website: "https://fixture.example.invalid",
    investorWebsite: "https://investors.fixture.example.invalid",
    description: "A fixture, not an organization.",
    filings: { recent: { form: ["10-K"], accessionNumber: ["9999-99-999999"] }, files: [] },
    ...extra,
  };
  for (const key of omit) delete payload[key];
  return payload;
}

/** The company index shape: an object keyed by position, one row per ticker. */
export function edgarIndexPayload(rows = [
  { cik_str: 9999000001, ticker: "FIXT", title: "Fixture Holdings Incorporated" },
  { cik_str: 9999000002, ticker: "FIXB", title: "Second Fixture Company" },
]) {
  return Object.fromEntries(rows.map((row, index) => [String(index), row]));
}

/** The retrieval metadata a transport would hand the projector. */
export function edgarProjectionInput(capability, overrides = {}) {
  const payload = overrides.payload ?? edgarSubmissionsPayload();
  const body = JSON.stringify(payload);
  const cik = typeof payload?.cik === "string"
    ? payload.cik.padStart(10, "0")
    : String(payload?.cik ?? "9999000001").padStart(10, "0");
  return {
    payload,
    capability,
    sourceLocator: `https://data.sec.gov/submissions/CIK${cik}.json`,
    observedAt: EDGAR_FIXTURE_OBSERVED_AT,
    responseContentDigest: contentDigest(body),
    requestedCik: cik,
    payloadBytes: Buffer.byteLength(body, "utf8"),
    ...overrides,
  };
}

/**
 * A transport stub: answers the access-policy read and the document read from a
 * routing table, so every transport path can be driven without a socket.
 */
export function stubTransport({
  policyBody = "User-agent: *\nAllow: /\n",
  policyStatus = 200,
  policyContentType = "text/plain; charset=utf-8",
  documents = {},
  documentStatus = 200,
  documentContentType = "application/json",
  documentEncoding = "",
  redirect = false,
  throwOn = null,
} = {}) {
  const calls = [];
  const request = async (url, address, options) => {
    const target = new URL(String(url));
    calls.push({ url: target.href, address, maxBytes: options?.maxBytes });
    if (throwOn && throwOn.url === target.href) throw throwOn.error;
    if (target.pathname === "/robots.txt") {
      return {
        status: policyStatus, redirected: false, body: policyBody,
        headers: { "content-type": policyContentType },
      };
    }
    if (redirect) {
      return { status: 301, redirected: true, body: "", headers: { location: "/elsewhere" } };
    }
    const body = documents[target.pathname];
    if (body === undefined) {
      return {
        status: 404, redirected: false, body: "",
        headers: { "content-type": documentContentType },
      };
    }
    return {
      status: documentStatus, redirected: false,
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: {
        "content-type": documentContentType,
        ...(documentEncoding ? { "content-encoding": documentEncoding } : {}),
      },
    };
  };
  return { request, calls, resolve: async () => [{ address: "93.184.216.34", family: 4 }] };
}

/**
 * A call context whose shape is valid and whose lease token is DELIBERATELY
 * fictitious. `signal` is required by the accepted adapter contract.
 *
 * Use this to test what happens before the lease is resolved — a refused
 * capability, a malformed context — and to prove that a made-up token does not
 * get a run. A run that must actually reach the transport needs
 * `leasedEdgarContext`.
 */
export function edgarCallContext(overrides = {}) {
  return {
    workspaceId: "ws-fixture",
    ownerId: "owner-fixture",
    approvalId: "approval-fixture",
    registerLeaseToken: "lease-fixture-not-issued-by-the-server",
    observedAt: EDGAR_FIXTURE_OBSERVED_AT,
    signal: new AbortController().signal,
    ...overrides,
  };
}

/**
 * A call context carrying a REAL server-issued lease token, which is what a
 * caller has to do: issue the lease, then present its token.
 *
 * Returns the lease too, so a test can assert the run released exactly that
 * lease rather than merely that no lease is held.
 */
export function leasedEdgarContext(capability, overrides = {}) {
  const lease = issueRegisterLease(capability);
  if (lease === null) throw new Error("no register lease is available for this fixture");
  return {
    lease,
    ctx: edgarCallContext({ registerLeaseToken: lease.token, ...overrides }),
  };
}
