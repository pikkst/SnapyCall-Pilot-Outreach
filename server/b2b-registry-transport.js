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
import { randomBytes } from "node:crypto";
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

/** The register plus the exact contract identity. Two versions are two leases. */
const leaseKeyOf = capability =>
  `${capability.registerCode}\u0000${capability.capabilityVersion}`;

/**
 * Issue a lease SERVER-SIDE and return the token a caller must then carry in
 * its call context.
 *
 * This is the half that was missing. `validateCallContext` checks that a
 * `registerLeaseToken` is present and well formed, which proves only that a
 * caller supplied a string — exactly what the trust-boundary note warns about.
 * The token is now issued here, is unguessable, and is bound to this process's
 * own lease record: a run must present the token of a LIVE lease that this code
 * issued for THIS register and contract version, or it does not run.
 *
 * Random rather than a counter, so a caller cannot construct the next one, and
 * carrying no register data beyond the register code.
 */
export function issueRegisterLease(capability, { maxConcurrent = null } = {}) {
  if (!capability || typeof capability !== "object" ||
      typeof capability.registerCode !== "string" ||
      typeof capability.capabilityVersion !== "string") {
    return null;
  }
  const key = leaseKeyOf(capability);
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
    token: `lease-${capability.registerCode}-${randomBytes(16).toString("hex")}`,
    fence: leaseCounter,
    released: false,
    lastRequestAt: 0,
    // Counted separately AND together: an access-policy read is a real HTTP
    // request to the source, so it cannot be invisible in the accounting.
    policyRequestsIssued: 0,
    dataRequestsIssued: 0,
    httpRequestsIssued: 0,
  };
  activeLeases.set(key, [...held, lease]);
  return lease;
}

/**
 * Resolve a caller-supplied token to the live lease it names.
 *
 * Fail-closed on every axis a stale or foreign token can differ on: it must be
 * a string of plausible length, it must name a lease this process issued, that
 * lease must be for this register and contract version, it must not have been
 * released, and it must still be the record the map holds. A released lease is
 * removed from the map, so a stale holder resolves to nothing — which is the
 * fencing the trust boundary asks for.
 */
export function resolveRegisterLease(capability, token) {
  if (typeof token !== "string" || token.length < 8 || token.length > 128) return null;
  if (!capability || typeof capability !== "object" ||
      typeof capability.registerCode !== "string" ||
      typeof capability.capabilityVersion !== "string") {
    return null;
  }
  const held = activeLeases.get(leaseKeyOf(capability)) ?? [];
  const lease = held.find(entry => entry.token === token);
  if (!lease || lease.released) return null;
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
      // BOTH, never one or the other: a caller's cancellation must reach the
      // socket, and it must not displace the request's own deadline. Passing
      // only the caller's signal would leave a hung request bounded solely by
      // the socket timeout, and passing only the deadline would make an
      // upstream cancellation unable to stop work already in flight.
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs),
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
 * reach, the number of HTTP requests it may make, and the lease token it holds,
 * and all three are enforced.
 *
 * `leaseToken` is REQUIRED and is checked against the lease this process issued
 * via `issueRegisterLease`. Previously this function minted a fresh lease and
 * ignored the token the call context carried, which meant the context's token
 * proved nothing at all — the trust boundary described a check that was not
 * being made. A caller now issues the lease first, puts that token in its call
 * context, and passes it here; an unknown, stale or foreign token is refused
 * before a socket is opened.
 *
 * `maxHttpRequests` counts EVERY HTTP GET the run may make, access-policy reads
 * included. A policy read is a real request to the source, so it is not
 * invisible in the budget.
 */
export function authorizeRegistryRun({
  capability,
  declaredHosts,
  maxHttpRequests,
  leaseToken,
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
  if (!Number.isInteger(maxHttpRequests) || maxHttpRequests < 1 ||
      maxHttpRequests > TRANSPORT_MAX_REQUESTS_PER_RUN) {
    fail("RUN_NOT_AUTHORIZED", "A run must declare a bounded HTTP request count");
  }
  const lease = resolveRegisterLease(capability, leaseToken);
  if (lease === null) {
    // One code for every way a token can fail to name a live lease of ours:
    // never issued, already released, issued for another register or another
    // contract version, or simply made up.
    fail("LEASE_NOT_HELD", "A run must present the token of a live server-issued register lease");
  }
  return {
    transportVersion: REGISTRY_TRANSPORT_VERSION,
    capability,
    declaredHosts: Object.freeze([...declaredHosts]),
    maxHttpRequests,
    leaseToken: lease.token,
    leaseFence: lease.fence,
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
  // The lease is re-resolved from the token per request, not read off the run
  // object. A run that kept a reference to a released lease, or whose record was
  // replaced by a later holder, is fenced out here rather than at the socket.
  const live = resolveRegisterLease(run.capability, run.leaseToken);
  if (live === null || live.fence !== run.leaseFence || live !== run.lease) {
    fail("LEASE_NOT_HELD", "The run's register lease is no longer the live one");
  }
  if (!mayInvokeSource(run.capability)) {
    // Re-checked per request rather than trusted from authorization time.
    fail("SOURCE_NOT_INVOCABLE", "The source's documented terms do not permit invocation");
  }
  // A single request costs TWO HTTP GETs — the access policy and the document —
  // so both must fit in what is left of the budget. Checking for one would let
  // a run end mid-request with the policy read spent and nothing to show.
  if (run.lease.httpRequestsIssued + 2 > run.maxHttpRequests) {
    fail("REQUEST_BUDGET_EXHAUSTED", "The run's declared HTTP request count is spent");
  }
  // Abort is checked before anything is spent, so a cancelled run makes no
  // request at all rather than one more.
  if (signal?.aborted) fail("ABORTED", "The run was aborted before the request");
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
  // Counted BEFORE the await, so a request that fails or is aborted still shows
  // in the accounting: the source saw it either way.
  run.lease.policyRequestsIssued += 1;
  run.lease.httpRequestsIssued += 1;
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
  } finally {
    run.lease.lastRequestAt = now();
  }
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

  // Re-checked after the policy read and its pacing wait, both of which take
  // time a caller may cancel during.
  if (signal?.aborted) fail("ABORTED", "The run was aborted before the document request");

  let address;
  try {
    address = await resolvePublicAddress(host, resolve);
  } catch {
    fail("DNS_REFUSED", "A source host did not resolve to a permitted public address");
  }
  run.lease.dataRequestsIssued += 1;
  run.lease.httpRequestsIssued += 1;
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
    // All three, so a caller cannot report a document count as a request count.
    // `httpRequestsIssued` is the one that matches what the source saw, and it
    // is the one the budget is measured in.
    policyRequestsIssued: run.lease.policyRequestsIssued,
    dataRequestsIssued: run.lease.dataRequestsIssued,
    httpRequestsIssued: run.lease.httpRequestsIssued,
  };
}
