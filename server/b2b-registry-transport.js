// AI99 Phase 3b-B — the bounded registry transport.
//
// THE ONE I/O EDGE OF THE B2B LAYER, AND WHY IT IS HERE AND NOT IN server/b2b/.
//
// `server/b2b/` is proven pure by a source scan: no module there may import
// `node:https`, touch the filesystem, or name a provider. That proof is worth
// keeping, because it is what lets a reviewer read the evidence layer without
// hunting for a branch that reaches the network. So the transport lives
// alongside the other I/O modules instead, and the pure layer stays pure: this
// file fetches bytes, and `server/b2b/registry-sec-edgar.ts` projects a value a
// caller already holds.
//
// WHAT IT REUSES RATHER THAN REIMPLEMENTS. The SSRF defences are the existing
// ones from `research-public-pages.js`: `isPublicIpv4` for the address
// classification, `resolvePublicAddress` for the validated-and-pinned lookup
// (re-resolved before each request, so a rebind between the policy read and the
// data read does not land on a private address), and `robotsAllows` for the
// access policy. There is no second SSRF implementation and no second robots
// parser.
//
// WHAT IT ADDS, because the existing reader cannot serve a registry API:
// `retrieveCitedPublicPage` accepts only `text/html` and `text/plain`, and a
// registry speaks JSON. So this file has its own media-type allowlist, its own
// byte and time bounds, its own structured failure classification, and the
// lease and pacing a register's documented limits require.
//
// WHAT IT REFUSES TO DO. It dispatches nothing until the capability itself
// permits it: `sourceInvocationRefusal` must return null, the request's host
// must be one the caller declared for that capability, the access policy must
// allow the path, and the caller must pass an explicit authorization token for
// the run. Feature flags are not spending authorization and a flag is not
// present here at all — the gate is the capability plus the caller's explicit
// authorization object. All fifty state rows, Connecticut included, are
// NOT_ASSESSED and therefore refused before a socket is opened.
//
// NO PERSISTENCE, NO PROVIDER, NO SPEND. Nothing here writes to a database,
// calls a provider adapter, or consumes a budget: every source it can reach
// documents a zero price, which the gate requires.
import { request as httpsRequest } from "node:https";
import { lookup as dnsLookup } from "node:dns/promises";
import { contentDigest } from "./b2b/registry-canonical.ts";
import {
  mayInvokeSource,
  organizationOnlyInvocationPermitted,
  sourceInvocationRefusal,
} from "./b2b/registry-capability.ts";
import { resolvePublicAddress, robotsAllows } from "./research-public-pages.js";

export const REGISTRY_TRANSPORT_VERSION = "b2b-registry-transport-v1";

/** The client identity sent upstream. Never a person, never a user's address. */
const USER_AGENT = "SnapyCallResearchPreview/1.0 (+https://pilot.eventnexus.eu)";

/** Hard ceilings, independent of whatever a caller asks for. */
export const TRANSPORT_MAX_BYTES = 8 * 1024 * 1024;
export const TRANSPORT_MAX_TIMEOUT_MS = 20_000;
export const TRANSPORT_DEFAULT_TIMEOUT_MS = 10_000;
export const TRANSPORT_MAX_REQUESTS_PER_RUN = 64;
/** Applied when a source documents no crawl delay of its own. */
export const TRANSPORT_DEFAULT_MIN_INTERVAL_MS = 1_000;

/** The only response media type a registry transport will read. */
export const TRANSPORT_MEDIA_TYPE = "application/json";

/**
 * The bounded failure vocabulary. A failure is reported as one of these codes
 * and never with a host, a path, a header or a response body, so a refusal can
 * be counted and logged without putting source data into a log.
 */
export const TRANSPORT_FAILURES = Object.freeze([
  "SOURCE_NOT_INVOCABLE",
  "RUN_NOT_AUTHORIZED",
  "HOST_NOT_DECLARED",
  "SCHEME_NOT_HTTPS",
  "PATH_NOT_ALLOWED",
  "ACCESS_POLICY_REFUSED",
  "ACCESS_POLICY_UNREADABLE",
  "DNS_REFUSED",
  "REDIRECT_REFUSED",
  "STATUS_NOT_OK",
  "RATE_LIMITED",
  "MEDIA_TYPE_REFUSED",
  "CONTENT_ENCODING_REFUSED",
  "RESPONSE_TOO_LARGE",
  "RESPONSE_NOT_JSON",
  "TIMEOUT",
  "CONNECTION_FAILED",
  "ABORTED",
  "REQUEST_BUDGET_EXHAUSTED",
  "LEASE_NOT_HELD",
]);

/**
 * How a caller should treat a failure. Separated from the code because the
 * retry decision is a different question from what went wrong: a 429 and a
 * timeout are both worth retrying, a refused access policy never is, and an
 * ambiguous outcome must not be replayed blindly.
 */
export const RETRY_CLASSES = Object.freeze(["RETRYABLE", "TERMINAL", "AMBIGUOUS"]);

const RETRY_CLASS_BY_FAILURE = Object.freeze({
  SOURCE_NOT_INVOCABLE: "TERMINAL",
  RUN_NOT_AUTHORIZED: "TERMINAL",
  HOST_NOT_DECLARED: "TERMINAL",
  SCHEME_NOT_HTTPS: "TERMINAL",
  PATH_NOT_ALLOWED: "TERMINAL",
  ACCESS_POLICY_REFUSED: "TERMINAL",
  ACCESS_POLICY_UNREADABLE: "RETRYABLE",
  DNS_REFUSED: "TERMINAL",
  REDIRECT_REFUSED: "TERMINAL",
  STATUS_NOT_OK: "TERMINAL",
  RATE_LIMITED: "RETRYABLE",
  MEDIA_TYPE_REFUSED: "TERMINAL",
  CONTENT_ENCODING_REFUSED: "TERMINAL",
  RESPONSE_TOO_LARGE: "TERMINAL",
  RESPONSE_NOT_JSON: "TERMINAL",
  TIMEOUT: "RETRYABLE",
  CONNECTION_FAILED: "RETRYABLE",
  // A request that was aborted may or may not have reached the source. Nothing
  // is billed here, but the same rule applies: do not replay an outcome whose
  // upstream effect is unknown without a caller deciding to.
  ABORTED: "AMBIGUOUS",
  REQUEST_BUDGET_EXHAUSTED: "TERMINAL",
  LEASE_NOT_HELD: "TERMINAL",
});

export function retryClassOf(failure) {
  return RETRY_CLASS_BY_FAILURE[failure] ?? "TERMINAL";
}

export class RegistryTransportError extends Error {
  constructor(failure, message, { status = null } = {}) {
    super(message);
    this.name = "RegistryTransportError";
    this.failure = failure;
    this.retryClass = retryClassOf(failure);
    // The upstream status is kept because it is a bounded integer, not content.
    this.status = status;
  }
}

const fail = (failure, message, options) => {
  throw new RegistryTransportError(failure, message, options);
};

/**
 * Parse a response media type. Stricter than the HTML reader's: exactly
 * `application/json`, optionally with a UTF-8 charset and nothing else.
 */
export function supportedRegistryMediaType(value) {
  if (typeof value !== "string" || value.length > 256) return null;
  const parts = value.split(";");
  const type = parts.shift().trim().toLowerCase();
  if (type !== TRANSPORT_MEDIA_TYPE) return null;
  let charsetSeen = false;
  for (const param of parts) {
    const trimmed = param.trim();
    if (trimmed === "") continue;
    const found = /^charset\s*=\s*(?:"([^"]+)"|([a-z0-9._-]+))$/i.exec(trimmed);
    if (!found || charsetSeen || (found[1] ?? found[2]).toLowerCase() !== "utf-8") return null;
    charsetSeen = true;
  }
  return type;
}

/**
 * The register lease, implementing the contract `REGISTER_LEASE_TRUST_BOUNDARY`
 * writes down: issued server-side, keyed by register plus contract identity,
 * fenced so a stale holder cannot act, and released on completion, failure and
 * abort alike.
 *
 * A lease token in a call context proves only that a caller supplied a string,
 * so the token a caller holds is checked against the lease this process issued
 * and against its fencing counter. In-process by design: this phase runs one
 * bounded run at a time and a cross-process lease needs shared state that is
 * out of scope here. That limit is stated rather than papered over.
 */
const activeLeases = new Map();
let leaseCounter = 0;

export function acquireRegisterLease(capability, { maxConcurrent = null } = {}) {
  const key = `${capability.registerCode}\u0000${capability.capabilityVersion}`;
  const limit = Number.isInteger(maxConcurrent) && maxConcurrent > 0
    ? maxConcurrent
    : Number.isInteger(capability.access?.maxConcurrentRequests) &&
        capability.access.maxConcurrentRequests > 0
      ? capability.access.maxConcurrentRequests
      : 1;
  const held = activeLeases.get(key) ?? [];
  if (held.length >= limit) return null;
  leaseCounter += 1;
  const lease = {
    key,
    token: `lease-${capability.registerCode}-${leaseCounter}`,
    fence: leaseCounter,
    released: false,
    lastRequestAt: 0,
    requestsIssued: 0,
  };
  activeLeases.set(key, [...held, lease]);
  return lease;
}

export function releaseRegisterLease(lease) {
  if (!lease || lease.released) return false;
  lease.released = true;
  const held = activeLeases.get(lease.key) ?? [];
  const remaining = held.filter(entry => entry.fence !== lease.fence);
  if (remaining.length === 0) activeLeases.delete(lease.key);
  else activeLeases.set(lease.key, remaining);
  return true;
}

/** Visible for tests: no lease may survive a run. */
export function heldLeaseCount() {
  let total = 0;
  for (const held of activeLeases.values()) total += held.length;
  return total;
}

/**
 * The minimum interval between two requests to one source: the source's own
 * documented rate, or a conservative default where it documents none. The
 * register's stated limit is never exceeded, and never inferred as faster than
 * documented.
 */
export function minRequestIntervalMs(capability) {
  const perWindow = capability.access?.maxRequestsPerWindow;
  const windowSeconds = capability.access?.windowSeconds;
  if (Number.isInteger(perWindow) && perWindow > 0 &&
      Number.isFinite(windowSeconds) && windowSeconds > 0) {
    return Math.max(1, Math.ceil((windowSeconds * 1000) / perWindow));
  }
  return TRANSPORT_DEFAULT_MIN_INTERVAL_MS;
}

function pinnedJsonRequest(url, address, { maxBytes, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    const req = httpsRequest(url, {
      method: "GET",
      timeout: timeoutMs,
      signal: signal ?? AbortSignal.timeout(timeoutMs),
      agent: false,
      maxRedirects: 0,
      headers: {
        "user-agent": USER_AGENT,
        accept: TRANSPORT_MEDIA_TYPE,
        // Identity encoding, so the byte cap bounds the real transfer rather
        // than a compressed stream that expands past it.
        "accept-encoding": "identity",
        connection: "close",
      },
      lookup: (hostname, options, cb) => {
        // Both of Node's lookup callback contracts, so DNS pinning survives
        // the autoSelectFamily path.
        if (options?.all) cb(null, [{ address, family: 4 }]);
        else cb(null, address, 4);
      },
    }, response => {
      const status = response.statusCode;
      if (status >= 300 && status < 400) {
        // The transport never follows a Location header. A redirect is a source
        // hint whose target needs its own policy read and its own pinned DNS.
        response.resume();
        resolve({ status, redirected: true, headers: response.headers, body: "" });
        return;
      }
      const declared = Number(response.headers["content-length"]);
      if (Number.isFinite(declared) && declared > maxBytes) {
        response.destroy();
        reject(new RegistryTransportError(
          "RESPONSE_TOO_LARGE", "A registry response declared more bytes than permitted",
        ));
        return;
      }
      response.on("data", chunk => {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          response.destroy();
          reject(new RegistryTransportError(
            "RESPONSE_TOO_LARGE", "A registry response exceeded the byte bound",
          ));
          return;
        }
        chunks.push(chunk);
      });
      response.on("aborted", () => reject(new RegistryTransportError(
        "ABORTED", "A registry response was aborted mid-body",
      )));
      response.on("end", () => resolve({
        status, redirected: false, headers: response.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    req.on("timeout", () => {
      req.destroy();
      reject(new RegistryTransportError("TIMEOUT", "A registry request timed out"));
    });
    req.on("error", error => {
      if (error instanceof RegistryTransportError) { reject(error); return; }
      const aborted = error?.name === "AbortError" || error?.code === "ABORT_ERR";
      reject(new RegistryTransportError(
        aborted ? "ABORTED" : "CONNECTION_FAILED",
        aborted ? "A registry request was aborted" : "A registry request could not be completed",
      ));
    });
    req.end();
  });
}

/**
 * An authorization for one bounded run against one source.
 *
 * Deliberately an explicit object a caller must construct and pass, not a
 * feature flag and not an environment variable: a flag is ambient, and ambient
 * state is how an unauthorized run happens. It names the hosts the run may
 * reach and the number of requests it may make, and both are enforced.
 */
export function authorizeRegistryRun({
  capability,
  declaredHosts,
  maxRequests,
  organizationOnly = true,
}) {
  const refusal = sourceInvocationRefusal(capability);
  if (refusal !== null) {
    fail("SOURCE_NOT_INVOCABLE", "The source's documented terms do not permit invocation");
  }
  if (organizationOnly && !organizationOnlyInvocationPermitted(capability)) {
    fail("SOURCE_NOT_INVOCABLE",
      "The source exposes personal data an organization-only run may not process");
  }
  if (!Array.isArray(declaredHosts) || declaredHosts.length === 0 ||
      declaredHosts.length > 4 ||
      declaredHosts.some(host => typeof host !== "string" || host.length < 3 ||
        host.length > 253 || !/^[a-z0-9.-]+$/.test(host))) {
    fail("RUN_NOT_AUTHORIZED", "A run must declare the hosts it may reach");
  }
  if (!Number.isInteger(maxRequests) || maxRequests < 1 ||
      maxRequests > TRANSPORT_MAX_REQUESTS_PER_RUN) {
    fail("RUN_NOT_AUTHORIZED", "A run must declare a bounded request count");
  }
  const lease = acquireRegisterLease(capability);
  if (lease === null) {
    fail("LEASE_NOT_HELD", "The source's documented concurrency limit is already in use");
  }
  return {
    transportVersion: REGISTRY_TRANSPORT_VERSION,
    capability,
    declaredHosts: Object.freeze([...declaredHosts]),
    maxRequests,
    organizationOnly,
    minIntervalMs: minRequestIntervalMs(capability),
    lease,
  };
}

/** Release the run's lease. Safe to call twice; always call it in a finally. */
export function closeRegistryRun(run) {
  return releaseRegisterLease(run?.lease);
}

/**
 * Fetch one bounded JSON document from an authorized source.
 *
 * The order of the checks is the point: authorization, then host, then scheme,
 * then the access policy, then DNS, then the request. Nothing about the
 * response can retroactively authorize it, and no check is skipped because a
 * previous request to the same host succeeded — the policy and the address are
 * re-established per request, because a run may span minutes.
 */
export async function fetchRegistryJson(run, {
  host,
  path,
  maxBytes = TRANSPORT_MAX_BYTES,
  timeoutMs = TRANSPORT_DEFAULT_TIMEOUT_MS,
  signal = undefined,
  now = () => Date.now(),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  resolve = dnsLookup,
  request = pinnedJsonRequest,
} = {}) {
  if (!run || run.transportVersion !== REGISTRY_TRANSPORT_VERSION || !run.lease) {
    fail("RUN_NOT_AUTHORIZED", "A registry fetch requires an authorized run");
  }
  if (run.lease.released) fail("LEASE_NOT_HELD", "The run's register lease was already released");
  if (!mayInvokeSource(run.capability)) {
    // Re-checked per request rather than trusted from authorization time.
    fail("SOURCE_NOT_INVOCABLE", "The source's documented terms do not permit invocation");
  }
  if (run.lease.requestsIssued >= run.maxRequests) {
    fail("REQUEST_BUDGET_EXHAUSTED", "The run's declared request count is spent");
  }
  if (typeof host !== "string" || !run.declaredHosts.includes(host)) {
    fail("HOST_NOT_DECLARED", "A fetch may only reach a host the run declared");
  }
  if (typeof path !== "string" || !path.startsWith("/") || path.length > 2048 ||
      path.includes("..") || /[\s<>"'`\\]/.test(path)) {
    fail("PATH_NOT_ALLOWED", "A fetch path must be a simple absolute path");
  }
  const bytes = Number.isInteger(maxBytes) && maxBytes > 0
    ? Math.min(maxBytes, TRANSPORT_MAX_BYTES) : TRANSPORT_MAX_BYTES;
  const timeout = Number.isInteger(timeoutMs) && timeoutMs > 0
    ? Math.min(timeoutMs, TRANSPORT_MAX_TIMEOUT_MS) : TRANSPORT_DEFAULT_TIMEOUT_MS;

  let target;
  try {
    target = new URL(`https://${host}${path}`);
  } catch {
    fail("PATH_NOT_ALLOWED", "A fetch target could not be formed");
  }
  if (target.protocol !== "https:") fail("SCHEME_NOT_HTTPS", "Only HTTPS is permitted");
  if (target.hostname !== host) fail("HOST_NOT_DECLARED", "A fetch host must be exact");

  // Per-host pacing, from the source's documented rate. Applied before the
  // policy read as well as the data read, because both are requests.
  const since = now() - run.lease.lastRequestAt;
  if (run.lease.lastRequestAt > 0 && since < run.minIntervalMs) {
    await sleep(run.minIntervalMs - since);
  }

  // --- the access policy, read fresh ---------------------------------------
  let policyAddress;
  try {
    policyAddress = await resolvePublicAddress(host, resolve);
  } catch {
    fail("DNS_REFUSED", "A source host did not resolve to a permitted public address");
  }
  let policy;
  try {
    policy = await request(new URL("/robots.txt", target), policyAddress, {
      maxBytes: 128 * 1024, timeoutMs: timeout, signal,
    });
  } catch (error) {
    if (error instanceof RegistryTransportError &&
        (error.failure === "TIMEOUT" || error.failure === "CONNECTION_FAILED")) {
      fail("ACCESS_POLICY_UNREADABLE", "A source's access policy could not be read");
    }
    throw error;
  }
  run.lease.lastRequestAt = now();
  if (policy.redirected) fail("ACCESS_POLICY_UNREADABLE", "A source's access policy redirected");
  if (policy.status !== 404) {
    // 404 means the source publishes no policy, which the existing reader
    // already treats as permission. Anything else must be a readable policy
    // that affirmatively allows the path.
    if (policy.status !== 200) {
      fail("ACCESS_POLICY_UNREADABLE", "A source's access policy was not served");
    }
    if (!robotsAllows(policy.body, target.pathname + target.search)) {
      fail("ACCESS_POLICY_REFUSED", "A source's access policy refuses this path");
    }
  }

  // --- the document, with DNS re-established -------------------------------
  const elapsed = now() - run.lease.lastRequestAt;
  if (elapsed < run.minIntervalMs) await sleep(run.minIntervalMs - elapsed);

  let address;
  try {
    address = await resolvePublicAddress(host, resolve);
  } catch {
    fail("DNS_REFUSED", "A source host did not resolve to a permitted public address");
  }
  run.lease.requestsIssued += 1;
  let response;
  try {
    response = await request(target, address, { maxBytes: bytes, timeoutMs: timeout, signal });
  } finally {
    run.lease.lastRequestAt = now();
  }

  if (response.redirected) {
    fail("REDIRECT_REFUSED", "A registry response redirected and redirects are not followed",
      { status: response.status });
  }
  if (response.status === 429 || response.status === 503) {
    fail("RATE_LIMITED", "A source asked us to slow down", { status: response.status });
  }
  if (response.status !== 200) {
    fail("STATUS_NOT_OK", "A source did not serve the requested document",
      { status: response.status });
  }
  const encoding = response.headers["content-encoding"];
  if (typeof encoding === "string" && encoding.trim() !== "" &&
      encoding.trim().toLowerCase() !== "identity") {
    fail("CONTENT_ENCODING_REFUSED", "A registry response was content-encoded");
  }
  if (supportedRegistryMediaType(response.headers["content-type"]) === null) {
    fail("MEDIA_TYPE_REFUSED", "A registry response was not JSON");
  }
  const body = response.body;
  if (typeof body !== "string" || Buffer.byteLength(body, "utf8") > bytes) {
    fail("RESPONSE_TOO_LARGE", "A registry response exceeded the byte bound");
  }
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    fail("RESPONSE_NOT_JSON", "A registry response did not parse as JSON");
  }

  return {
    payload,
    // The provenance a record must carry: where it came from, when, and a digest
    // over the exact bytes read, so the projection can be re-derived and checked.
    sourceLocator: target.href,
    observedAt: new Date(now()).toISOString(),
    responseContentDigest: contentDigest(body),
    payloadBytes: Buffer.byteLength(body, "utf8"),
    requestsIssued: run.lease.requestsIssued,
  };
}
