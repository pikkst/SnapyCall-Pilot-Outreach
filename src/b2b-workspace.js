// AI99 B2B workspace — the browser-side view contract.
//
// WHY THIS IS A MODULE AND NOT JSX. Which of the six states a results panel is
// in, what an unavailable field is called in front of a partner, and whether a
// retry button may exist at all are decisions with rules, and rules belong
// somewhere they can be asserted in a plain Node test. The React component
// renders what this module decides; it does not decide anything itself.
//
// THE RULE THESE FUNCTIONS EXIST TO ENFORCE: the interface may never present
// something the server did not establish. A field the register could not answer
// is named as unanswered rather than shown blank, a supplementary reference is
// labelled as supplementary, and a control appears only when the action behind
// it is actually available. "No decorative controls that do not perform their
// advertised actions" is a testable property, and these are the tests' seam.

/**
 * The workspace's sections, in the order the sidebar's single B2B entry opens
 * them. Decision makers is present and explicitly unavailable: a future stage a
 * partner can see is honest, a future stage that looks clickable is not.
 */
export const B2B_SECTIONS = Object.freeze([
  Object.freeze({ id: "overview", label: "Overview", available: true }),
  Object.freeze({ id: "discovery", label: "Company Discovery", available: true }),
  Object.freeze({ id: "campaigns", label: "Campaigns", available: true }),
  Object.freeze({ id: "results", label: "Results", available: true }),
  Object.freeze({
    id: "decision-makers",
    label: "Decision Makers",
    available: false,
    unavailableReason: "Not available yet. No source this workspace may use " +
      "publishes decision makers, and no personal contact data is collected.",
  }),
]);

export const B2B_SECTION_IDS = Object.freeze(B2B_SECTIONS.map(section => section.id));

export function b2bSection(id) {
  return B2B_SECTIONS.find(section => section.id === id) ?? null;
}

/** A section a partner may actually open. An unavailable one is never selected. */
export function b2bSelectableSection(id) {
  const section = b2bSection(id);
  return section !== null && section.available ? section.id : "overview";
}

/**
 * The six states a results panel can be in, plus the two a run's own outcome
 * adds. Every one is reachable and every one is rendered differently: a failed
 * run and an empty result are not the same thing, and a partner who is told
 * "no companies found" when the source actually refused the request has been
 * misinformed.
 */
export const B2B_VIEW_STATES = Object.freeze([
  "IDLE",       // nothing has been asked for yet
  "LOADING",    // a request is in flight
  "ERROR",      // the request itself failed; no result is known
  "EMPTY",      // the run completed and the source matched nothing
  "PARTIAL",    // the run completed with fewer organizations than allowed
  "RESULTS",    // the run completed and filled its ceiling
  "AMBIGUOUS",  // the run's upstream effect is unknown; not replayed silently
  "FAILED",     // the run was refused for a stated reason
]);

/**
 * Decide which state to render.
 *
 * The request's own state wins over the campaign's, because a reload in flight
 * must not keep showing a stale verdict as though it were current. Otherwise
 * the campaign's stored status decides, and the count of organizations
 * distinguishes an empty completed run from a full one.
 */
export function b2bViewState({ requestState, campaign, organizations } = {}) {
  if (requestState === "loading") return "LOADING";
  if (requestState === "error") return "ERROR";
  if (!campaign) return "IDLE";
  const found = Array.isArray(organizations) ? organizations.length : 0;
  if (campaign.status === "AMBIGUOUS") return "AMBIGUOUS";
  if (campaign.status === "FAILED") return "FAILED";
  if (campaign.status === "QUEUED" || campaign.status === "RUNNING") return "LOADING";
  if (found === 0) return "EMPTY";
  const ceiling = Number.isInteger(campaign.maxOrganizations)
    ? campaign.maxOrganizations : 0;
  return campaign.status === "PARTIAL" || found < ceiling ? "PARTIAL" : "RESULTS";
}

/** Whether a retry control may exist at all. The server's word, not a guess. */
export function b2bRetryAvailable(campaign) {
  return Boolean(campaign) && campaign.retryable === true;
}

/**
 * What a partner is told about a field the register did not answer.
 *
 * Each status is a different claim and gets different words. "The register
 * states there is none" and "we could not obtain it" must never collapse into
 * one phrase, because a reader would draw a different conclusion from each.
 */
const FIELD_STATUS_TEXT = Object.freeze({
  VERIFIED_VALUE: null,
  VERIFIED_EMPTY: "The register states there is none",
  WITHHELD: "Withheld by the register",
  UNAVAILABLE: "Not obtained from this source",
  STALE: "Older than this register's freshness contract",
  NOT_SUPPORTED: "This source does not carry this field",
  NOT_SUPPORTED_BY_SOURCE: "This source does not carry this field",
});

export function b2bFieldStatusText(status) {
  if (typeof status !== "string") return "Not obtained from this source";
  return FIELD_STATUS_TEXT[status] ?? "Not established by this source";
}

/**
 * One displayable field: either a value, or the reason there is none. Never
 * both, and never neither — a blank cell would read as "no value" when the
 * truthful answer is "we did not obtain one".
 */
export function b2bField(value, status) {
  if (status === "VERIFIED_VALUE" && typeof value === "string" && value.trim() !== "") {
    return { value: value.trim(), unavailableText: null };
  }
  return { value: null, unavailableText: b2bFieldStatusText(status) };
}

/**
 * The register's address parts as one line, in the register's own order.
 *
 * The register's own `formatted` rendering is preferred where it supplies one,
 * because joining parts ourselves invents a convention the register may not use.
 */
export function b2bAddressLine(address) {
  if (!address || typeof address !== "object") return null;
  if (typeof address.formatted === "string" && address.formatted.trim() !== "") {
    return address.formatted.trim();
  }
  const parts = [address.street, address.locality, address.region,
    address.postalCode, address.country]
    .filter(part => typeof part === "string" && part.trim() !== "")
    .map(part => part.trim());
  return parts.length === 0 ? null : parts.join(", ");
}

/**
 * The one-line summary of a campaign, in plain words.
 *
 * A status vocabulary is for machines. A partner reading their own campaign
 * list needs to know whether it finished, whether anything was found, and
 * whether it is worth trying again — and an AMBIGUOUS run has to say that it
 * does not know, rather than picking the comfortable answer.
 */
export function b2bCampaignSummary(campaign) {
  if (!campaign) return "No search selected.";
  const found = Number.isInteger(campaign.organizationsFound)
    ? campaign.organizationsFound : 0;
  const ceiling = Number.isInteger(campaign.maxOrganizations)
    ? campaign.maxOrganizations : 0;
  switch (campaign.status) {
    case "QUEUED":
      return "Not started yet.";
    case "RUNNING":
      return "Searching the source now.";
    case "COMPLETED":
      return `Finished. ${found} of up to ${ceiling} organizations found.`;
    case "PARTIAL":
      return found === 0
        ? "Finished. The source matched no organizations for this search."
        : `Finished with fewer results than the limit allows. ${found} of up to ` +
          `${ceiling} organizations found.`;
    case "AMBIGUOUS":
      return "Interrupted. It is not known whether the source was reached, so " +
        "nothing was saved from this attempt. You can try again.";
    case "FAILED":
      return "The source could not be used for this search. Nothing was saved.";
    default:
      return "Status unavailable.";
  }
}

/**
 * Plain-language text for a run refusal code.
 *
 * Mapped explicitly rather than by formatting the code, so an unmapped code
 * reads as an honest "unexpected" rather than as a mangled identifier a partner
 * is left to interpret.
 */
const FAILURE_TEXT = Object.freeze({
  SOURCE_NOT_INVOCABLE: "This source may not be used for an automated search.",
  CANDIDATE_INDEX_UNREADABLE: "The source's company index could not be read.",
  CANDIDATE_INDEX_EMPTY: "The source's company index returned nothing.",
  CANDIDATE_PATH_UNUSABLE: "A company in the index could not be requested.",
  RECORD_NOT_RETRIEVED: "A company record could not be retrieved.",
  RECORD_NOT_PROJECTED: "A company record could not be read under our field rules.",
  RECORD_DIGEST_UNVERIFIED: "A company record's evidence digest did not verify.",
  REQUEST_BUDGET_EXHAUSTED: "The search used its request allowance before finishing.",
  LEASE_NOT_HELD: "Another search held the source. Nothing was sent.",
  RUN_NOT_AUTHORIZED: "This search was not authorized against the source.",
  RUN_ABORTED: "The search was interrupted before it finished.",
});

export function b2bFailureText(failureCode) {
  if (typeof failureCode !== "string" || failureCode === "") return null;
  return FAILURE_TEXT[failureCode] ?? "The search stopped for an unexpected reason.";
}

/**
 * The funnel rows a partner is shown, in pipeline order, with the counters that
 * were actually measured.
 *
 * An absent counter is reported as unknown rather than as zero: an
 * uninstrumented stage is `unknown` and never nothing happened. That rule comes
 * from the research funnel work and it applies just as much to a number on a
 * screen as to one in an audit.
 */
export const B2B_FUNNEL_ROWS = Object.freeze([
  Object.freeze({ key: "candidatesOffered", label: "Candidates from the source index" }),
  Object.freeze({ key: "candidatesFilteredByQuery", label: "Index rows not matching the search" }),
  Object.freeze({ key: "candidatesSkippedByIndex", label: "Index rows unreadable" }),
  Object.freeze({ key: "recordsRequested", label: "Company records requested" }),
  Object.freeze({ key: "recordsRetrieved", label: "Company records retrieved" }),
  Object.freeze({ key: "recordsProjected", label: "Records readable under our field rules" }),
  Object.freeze({ key: "organizationsQualified", label: "Organizations qualified" }),
  Object.freeze({ key: "organizationsReviewRequired", label: "Organizations needing review" }),
  Object.freeze({ key: "organizationsRejected", label: "Organizations rejected" }),
  Object.freeze({ key: "duplicatesCounted", label: "Duplicates counted" }),
  Object.freeze({ key: "httpRequestsIssued", label: "HTTP requests made to the source" }),
]);

export function b2bFunnelRows(funnel) {
  return B2B_FUNNEL_ROWS.map(row => ({
    key: row.key,
    label: row.label,
    count: funnel && Number.isInteger(funnel[row.key]) ? funnel[row.key] : null,
    measured: Boolean(funnel) && Number.isInteger(funnel[row.key]),
  }));
}
