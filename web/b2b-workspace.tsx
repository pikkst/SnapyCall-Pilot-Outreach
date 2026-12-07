// AI99 B2B workspace — the one screen behind the sidebar's single B2B entry.
//
// ONE MENU ITEM, ONE WORKSPACE, INSIDE THE EXISTING SHELL. This component
// renders into the existing main content area of the partner application. There
// is no second sidebar, no second application shell and no change to any B2C
// navigation or workflow: `main.tsx` adds one tab and mounts this.
//
// WHAT IT PROMISES AND WHAT IT REFUSES TO IMPLY.
//
//   - Every state is real: loading, empty, partial, results, error, and the two
//     a run adds — an interrupted run whose upstream effect is unknown, and a
//     refused run. `src/b2b-workspace.js` decides which one, so the decision is
//     asserted in a Node test rather than inferred from JSX.
//   - A field the register did not answer says so in words. There are no blank
//     cells, because a blank cell reads as "no value" when the honest answer is
//     "we did not obtain one".
//   - The SEC reference is labelled as a supplementary reference everywhere it
//     appears, and the registry identity line states explicitly that none was
//     established. A partner must never be able to read a CIK as a verified
//     state registry identity.
//   - A control exists only when its action does. Retry renders only when the
//     server says the campaign is retryable; Decision Makers is visible,
//     disabled, and says why.
//   - A response that arrives after the partner switched workspaces is
//     discarded rather than rendered under the new workspace's heading.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  B2B_NO_PENDING_SUBMISSIONS,
  B2B_SECTIONS,
  b2bAddressLine,
  b2bCampaignSummary,
  b2bFailureText,
  b2bField,
  b2bForgetSubmission,
  b2bFunnelRows,
  b2bRememberSubmission,
  b2bRetryAvailable,
  b2bSubmissionKey,
  b2bViewState,
  type B2bCampaignView,
  type B2bOrganizationView,
  type B2bPendingSubmission,
  type B2bSectionId,
} from "../src/b2b-workspace.js";

type RequestState = "idle" | "loading" | "ready" | "error";

type SourceCoverage = {
  sliceVersion: string;
  discoveryVersion: string;
  maxOrganizationsPerRun: number;
  invokedSource: {
    registerCode: string; registerDisplayName: string | null;
    issuingAgencyName: string | null; officialSourceUrl: string | null;
    jurisdiction: string; coverage: string; coverageReason: string;
    capabilityVersion: string; monetaryCostCentsPerCall: number | null;
    mayEstablishRegistryIdentity: boolean; exposesPersonalData: boolean;
    coverageLimitations: string[];
  };
  stateRegisters: { total: number; invocable: number;
    refusalCounts: Record<string, number> };
  decisionMakerDiscovery: { available: boolean; reason: string; explanation: string };
  sendingEnabled: boolean;
  contactCollectionAuthorized: boolean;
};

type Overview = {
  workspaceId: string;
  campaigns: { total: number; byStatus: Record<string, number> };
  organizationsDiscovered: number;
  sourceCoverage: SourceCoverage;
  recentActivity: B2bCampaignView[];
};

type CampaignDetail = {
  workspaceId: string;
  campaign: B2bCampaignView;
  organizations: B2bOrganizationView[];
  sourceCoverage: SourceCoverage;
};

export type B2bApi = <T>(path: string, init?: RequestInit) => Promise<T>;

/**
 * A new idempotency key per submitted search, generated once and reused by a
 * retry of the SAME submission. That is what makes a double-clicked button one
 * campaign rather than two: the key identifies the request, not the click.
 */
function newIdempotencyKey() {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : String(Date.now()) + "-" + Math.random().toString(36).slice(2);
  return ("b2b-" + random).replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 200);
}

function FieldLine({ label, value, status }: {
  label: string; value: string | null; status: string;
}) {
  const field = b2bField(value, status);
  return <p className="b2b-field">
    <span className="b2b-field-label">{label}</span>
    {field.value !== null
      ? <span className="b2b-field-value">{field.value}</span>
      : <span className="b2b-field-unavailable">{field.unavailableText}</span>}
  </p>;
}

function SourceCoveragePanel({ coverage }: { coverage: SourceCoverage }) {
  const source = coverage.invokedSource;
  return <section className="b2b-coverage" aria-label="Source coverage">
    <h4>Source coverage</h4>
    <p className="muted">{source.registerDisplayName ?? source.registerCode}
      {source.issuingAgencyName ? " · " + source.issuingAgencyName : ""}</p>
    <ul className="b2b-coverage-facts">
      <li><strong>Jurisdiction</strong> {source.jurisdiction}</li>
      <li><strong>Assessment</strong> {source.coverage}</li>
      <li><strong>Cost per request</strong> {source.monetaryCostCentsPerCall === 0
        ? "Free (documented)" : "Not documented as free"}</li>
      <li><strong>Personal data</strong> {source.exposesPersonalData
        ? "This source exposes registry personal data"
        : "None exposed by this source"}</li>
      <li><strong>Organizations per search</strong> {coverage.maxOrganizationsPerRun}</li>
    </ul>
    {/* The honest ceiling, stated where a partner reads their coverage and not
        buried in a result row: this source issues no state entity identifier. */}
    <p className="b2b-warning" role="note">
      This source issues no state business registry identifier. Results carry a
      supplementary reference only, and are never verified state registry
      identity.
    </p>
    <p className="muted">{source.coverageReason}</p>
    <details className="b2b-details">
      <summary>What this source does not cover</summary>
      <ul>
        {source.coverageLimitations.map(limitation =>
          <li key={limitation}>{limitation}</li>)}
        {/* A workspace that showed only the reachable source would read as full
            US coverage, which it is not. */}
        <li>State business registers reachable: {coverage.stateRegisters.invocable}
          {" of "}{coverage.stateRegisters.total}. The rest have not been
          assessed for automated access, so they are not used.</li>
      </ul>
    </details>
    {source.officialSourceUrl && <p className="b2b-field">
      <span className="b2b-field-label">Official documentation</span>
      <a href={source.officialSourceUrl} target="_blank" rel="noreferrer noopener">
        {source.officialSourceUrl}
      </a>
    </p>}
  </section>;
}

function OrganizationCard({ organization }: { organization: B2bOrganizationView }) {
  const address = b2bAddressLine(organization.registeredAddress);
  return <li className="b2b-organization">
    <div className="b2b-organization-title">
      <strong>{organization.organizationName}</strong>
      {/* Repeated per result, because this is the row a reader would otherwise
          mistake for a registry-identified organization. */}
      <span className="b2b-unverified">Supplementary evidence · no registry identity</span>
    </div>
    <FieldLine label="Entity type" value={organization.entityType}
      status={organization.entityTypeFieldStatus}/>
    <FieldLine label="Registration status" value={organization.registrationStatus}
      status={organization.registrationStatusFieldStatus}/>
    <FieldLine label="Registered address" value={address}
      status={organization.registeredAddressFieldStatus}/>
    <FieldLine label="Official website" value={null}
      status={organization.verifiedOfficialWebsiteFieldStatus}/>
    <p className="b2b-field">
      <span className="b2b-field-label">Registry identity</span>
      <span className="b2b-field-unavailable">
        Not established ({organization.registryIdentifierStatus})
      </span>
    </p>
    <p className="b2b-field">
      <span className="b2b-field-label">
        Supplementary reference ({organization.supplementaryReference.kind})
      </span>
      <span className="b2b-field-value">{organization.supplementaryReference.value}</span>
    </p>
    <p className="b2b-field">
      <span className="b2b-field-label">Source</span>
      <a href={organization.sourceUrl} target="_blank" rel="noreferrer noopener">
        {organization.sourceUrl}
      </a>
    </p>
    <p className="b2b-field">
      <span className="b2b-field-label">Observed</span>
      <span className="b2b-field-value">{organization.observedAt}</span>
    </p>
    <details className="b2b-details">
      <summary>Provenance and evidence digests</summary>
      <ul>
        <li>Qualification: {organization.qualificationOutcome}
          {" ("}{organization.qualificationPolicyVersion}{")"}</li>
        <li>Response digest: <code>{organization.responseContentDigest}</code></li>
        <li>Evidence digest: <code>{organization.evidenceDigest}</code></li>
        <li>Deduplication key: <code>{organization.deduplicationKey}</code></li>
        <li>Projection policy: {organization.projectionPolicyVersion}</li>
        <li>Capability: {organization.capabilityVersion}</li>
        {organization.stateOfIncorporationHint && <li>
          State of incorporation recorded by the source:{" "}
          {organization.stateOfIncorporationHint}. A hint about which state
          register would hold the real identity, never an identity.
        </li>}
      </ul>
    </details>
  </li>;
}

function FunnelTable({ funnel }: { funnel: Record<string, number> | null }) {
  const rows = b2bFunnelRows(funnel);
  return <table className="b2b-funnel">
    <caption>What each stage of the search counted</caption>
    <thead><tr><th scope="col">Stage</th><th scope="col">Count</th></tr></thead>
    <tbody>
      {rows.map(row => <tr key={row.key}>
        <th scope="row">{row.label}</th>
        {/* An absent counter is unknown, never zero: an uninstrumented stage
            did not measure nothing, it measured nothing at all. */}
        <td>{row.measured ? row.count : "unknown"}</td>
      </tr>)}
    </tbody>
  </table>;
}

export function B2bWorkspace({ api, workspaceId }: {
  api: B2bApi; workspaceId: string;
}) {
  const [section, setSection] = useState<B2bSectionId>("overview");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [overviewState, setOverviewState] = useState<RequestState>("idle");
  const [campaigns, setCampaigns] = useState<B2bCampaignView[]>([]);
  const [campaignsState, setCampaignsState] = useState<RequestState>("idle");
  const [detail, setDetail] = useState<CampaignDetail | null>(null);
  const [detailState, setDetailState] = useState<RequestState>("idle");
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The workspace this component is currently answering for. Every async
  // handler compares against it before it writes state, so a response that
  // arrives after the partner switched workspaces is discarded instead of being
  // rendered under the new workspace's heading.
  const activeWorkspace = useRef(workspaceId);
  // Keys kept across failed submissions, each bound to the logical query it was
  // issued for. The server binds a key to the query it first saw, so reusing one
  // for a different query is a 409 the partner can neither understand nor clear.
  // A bounded set rather than one slot, so a partner who tries A, then B, then
  // returns to A reuses A's key instead of opening a duplicate campaign for it.
  // `src/b2b-workspace.js` decides what may be reused and what is forgotten.
  const pendingKeys = useRef<readonly B2bPendingSubmission[]>(B2B_NO_PENDING_SUBMISSIONS);

  useEffect(() => {
    activeWorkspace.current = workspaceId;
    // A workspace change resets everything a previous workspace put on screen.
    // Nothing from the old tenant may survive the switch, not even a count.
    setOverview(null);
    setOverviewState("idle");
    setCampaigns([]);
    setCampaignsState("idle");
    setDetail(null);
    setDetailState("idle");
    setError(null);
    setNotice(null);
    pendingKeys.current = B2B_NO_PENDING_SUBMISSIONS;
  }, [workspaceId]);

  const scoped = useCallback((path: string) =>
    path + (path.includes("?") ? "&" : "?") +
    "workspaceId=" + encodeURIComponent(workspaceId), [workspaceId]);

  const loadOverview = useCallback(async () => {
    setOverviewState("loading");
    try {
      const data = await api<Overview>(scoped("/b2b/overview"));
      if (activeWorkspace.current !== workspaceId) return;
      // The server names the workspace it answered for. A mismatch is a stale
      // response and is dropped rather than trusted.
      if (data.workspaceId !== workspaceId) return;
      setOverview(data);
      setOverviewState("ready");
    } catch (failure) {
      if (activeWorkspace.current !== workspaceId) return;
      setOverviewState("error");
      setError(failure instanceof Error ? failure.message : "B2B overview unavailable");
    }
  }, [api, scoped, workspaceId]);

  const loadCampaigns = useCallback(async () => {
    setCampaignsState("loading");
    try {
      const data = await api<{ workspaceId: string; campaigns: B2bCampaignView[] }>(
        scoped("/b2b/campaigns"));
      if (activeWorkspace.current !== workspaceId || data.workspaceId !== workspaceId) return;
      setCampaigns(data.campaigns);
      setCampaignsState("ready");
    } catch (failure) {
      if (activeWorkspace.current !== workspaceId) return;
      setCampaignsState("error");
      setError(failure instanceof Error ? failure.message : "B2B campaigns unavailable");
    }
  }, [api, scoped, workspaceId]);

  const loadCampaign = useCallback(async (campaignId: string) => {
    setDetailState("loading");
    try {
      const data = await api<CampaignDetail>(
        scoped("/b2b/campaigns/" + encodeURIComponent(campaignId)));
      if (activeWorkspace.current !== workspaceId || data.workspaceId !== workspaceId) return;
      setDetail(data);
      setDetailState("ready");
    } catch (failure) {
      if (activeWorkspace.current !== workspaceId) return;
      setDetailState("error");
      setError(failure instanceof Error ? failure.message : "This search could not be loaded");
    }
  }, [api, scoped, workspaceId]);

  useEffect(() => {
    if (section === "overview" && overviewState === "idle") void loadOverview();
    if ((section === "campaigns" || section === "discovery") &&
      campaignsState === "idle") void loadCampaigns();
  }, [section, overviewState, campaignsState, loadOverview, loadCampaigns]);

  const runSearch = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setDetailState("loading");
    // One key per logical query. Resubmitting the same query reuses it, so a
    // repeated POST resolves to the same campaign instead of starting a second
    // search against the source; editing the search box to something else gets
    // a new one, because the old key belongs to the old query.
    const submission = b2bSubmissionKey(pendingKeys.current, query, newIdempotencyKey);
    const idempotencyKey = submission.key;
    // Remembered BEFORE the request, so a failure that never returns a response
    // still leaves the key bound to the query it was actually sent with.
    pendingKeys.current = b2bRememberSubmission(pendingKeys.current, submission);
    try {
      const data = await api<CampaignDetail & { created: boolean }>(
        scoped("/b2b/campaigns"), {
          method: "POST",
          body: JSON.stringify({ query, idempotencyKey }),
        });
      if (activeWorkspace.current !== workspaceId || data.workspaceId !== workspaceId) return;
      setDetail(data);
      setDetailState("ready");
      setSection("results");
      setNotice(data.created ? "Search finished." : "This search had already been run.");
      pendingKeys.current = b2bForgetSubmission(pendingKeys.current, submission);
      setCampaignsState("idle");
      setOverviewState("idle");
    } catch (failure) {
      if (activeWorkspace.current !== workspaceId) return;
      setDetailState("error");
      setError(failure instanceof Error ? failure.message : "Company discovery unavailable");
    } finally {
      setBusy(false);
    }
  };

  const retryCampaign = async (campaignId: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setDetailState("loading");
    try {
      const data = await api<CampaignDetail>(
        scoped("/b2b/campaigns/" + encodeURIComponent(campaignId) + "/retry"),
        { method: "POST", body: JSON.stringify({}) });
      if (activeWorkspace.current !== workspaceId || data.workspaceId !== workspaceId) return;
      setDetail(data);
      setDetailState("ready");
      setNotice("The search was attempted again.");
      setCampaignsState("idle");
      setOverviewState("idle");
    } catch (failure) {
      if (activeWorkspace.current !== workspaceId) return;
      setDetailState("error");
      setError(failure instanceof Error ? failure.message : "The retry could not be started");
    } finally {
      setBusy(false);
    }
  };

  const viewState = b2bViewState({
    requestState: detailState,
    campaign: detail?.campaign ?? null,
    organizations: detail?.organizations ?? null,
  });

  return <section className="b2b-workspace" aria-label="B2B organization workspace">
    <nav className="b2b-sections" aria-label="B2B workspace sections">
      {B2B_SECTIONS.map(entry => <button type="button" key={entry.id}
        className={section === entry.id ? "active" : ""}
        aria-current={section === entry.id ? "page" : undefined}
        disabled={!entry.available}
        aria-disabled={!entry.available}
        title={entry.available ? undefined : entry.unavailableReason}
        onClick={() => { if (entry.available) setSection(entry.id); }}>
        {entry.label}{entry.available ? "" : " (soon)"}
      </button>)}
    </nav>

    {error && <div className="error" role="alert">{error}</div>}
    {notice && <div className="success" role="status">{notice}</div>}

    {section === "overview" && <div className="b2b-panel" aria-label="B2B overview">
      <h3>Organization discovery</h3>
      <p className="muted">Search one permitted public organization source and
        keep what it returned, with the exact record, time and digest it came
        from. No company contact details, decision makers or email addresses are
        collected here, and nothing is ever sent.</p>
      {overviewState === "loading" && <p role="status" className="b2b-loading">
        Loading your B2B workspace…</p>}
      {overviewState === "error" && <div role="alert">
        <p>The B2B overview could not be loaded. No totals are shown.</p>
        <button type="button" className="secondary" onClick={() => void loadOverview()}>
          Retry loading overview
        </button>
      </div>}
      {overviewState === "ready" && overview && <>
        <div className="metrics b2b-metrics" aria-label="B2B workspace totals">
          <div className="metric"><strong>{overview.campaigns.total}</strong>
            <span>Searches run</span></div>
          <div className="metric"><strong>{overview.organizationsDiscovered}</strong>
            <span>Organizations discovered</span></div>
          <div className="metric"><strong>0</strong>
            <span>Decision makers (not available)</span></div>
        </div>
        <h4>Recent activity</h4>
        {overview.recentActivity.length === 0
          ? <p className="empty">No searches yet. Open Company Discovery to run
            your first one.</p>
          : <ul className="b2b-activity">
            {overview.recentActivity.map(campaign => <li key={campaign.id}>
              <div className="b2b-activity-top">
                <strong>{campaign.query}</strong>
                <span className={"b2b-status b2b-status-" + campaign.status}>
                  {campaign.status}</span>
              </div>
              <p className="muted">{b2bCampaignSummary(campaign)}</p>
              <button type="button" className="secondary" disabled={busy}
                onClick={() => { setSection("results"); void loadCampaign(campaign.id); }}>
                Open results
              </button>
            </li>)}
          </ul>}
        <SourceCoveragePanel coverage={overview.sourceCoverage}/>
      </>}
    </div>}

    {section === "discovery" && <div className="b2b-panel" aria-label="Company discovery">
      <h3>Company Discovery</h3>
      <p className="muted">Enter part of a company name. Every word you type must
        appear in the organization's published name, so adding a word narrows the
        search and never widens it. Each search retrieves each organization's
        record directly from the source.</p>
      <form className="b2b-search" onSubmit={event => void runSearch(event)}>
        <label>Company name
          <input value={query} maxLength={120} minLength={2} required
            placeholder="e.g. Fixture Holdings"
            onChange={event => setQuery(event.target.value)}/>
        </label>
        <button type="submit" disabled={busy || query.trim().length < 2}>
          {busy ? "Searching the source…" : "Search companies"}
        </button>
      </form>
      <p className="hint">Up to{" "}
        {overview?.sourceCoverage.maxOrganizationsPerRun ?? 3}{" "}
        organizations per search. The search is free, read-only, and makes a
        small, paced number of requests to the source.</p>
      {busy && <p role="status" className="b2b-loading">
        <span className="b2b-spinner" aria-hidden="true"/>
        Requesting records from the source. This takes a few seconds.
      </p>}
      <h4>Your previous searches</h4>
      {campaignsState === "loading" && <p role="status">Loading your searches…</p>}
      {campaignsState === "error" && <div role="alert">
        <p>Your previous searches could not be loaded.</p>
        <button type="button" className="secondary" onClick={() => void loadCampaigns()}>
          Retry loading searches
        </button>
      </div>}
      {campaignsState === "ready" && (campaigns.length === 0
        ? <p className="empty">No searches yet.</p>
        : <ul className="b2b-activity">
          {campaigns.slice(0, 5).map(campaign => <li key={campaign.id}>
            <div className="b2b-activity-top">
              <strong>{campaign.query}</strong>
              <span className={"b2b-status b2b-status-" + campaign.status}>
                {campaign.status}</span>
            </div>
            <button type="button" className="secondary" disabled={busy}
              onClick={() => { setSection("results"); void loadCampaign(campaign.id); }}>
              Open results
            </button>
          </li>)}
        </ul>)}
    </div>}

    {section === "campaigns" && <div className="b2b-panel" aria-label="B2B campaigns">
      <h3>Campaigns</h3>
      <p className="muted">Every search you have run, with what each one actually
        did. A saved search keeps its results: reloading this page does not lose
        them.</p>
      {campaignsState === "loading" && <p role="status" className="b2b-loading">
        Loading your searches…</p>}
      {campaignsState === "error" && <div role="alert">
        <p>Your searches could not be loaded. No list is shown.</p>
        <button type="button" className="secondary" onClick={() => void loadCampaigns()}>
          Retry loading searches
        </button>
      </div>}
      {campaignsState === "ready" && (campaigns.length === 0
        ? <p className="empty">No searches yet. Open Company Discovery to run your
          first one.</p>
        : <div className="table-scroll">
          <table className="b2b-campaign-table">
            <thead><tr>
              <th scope="col">Search</th><th scope="col">Status</th>
              <th scope="col">Found</th><th scope="col">Requests</th>
              <th scope="col">Created</th><th scope="col">Results</th>
            </tr></thead>
            <tbody>
              {campaigns.map(campaign => <tr key={campaign.id}>
                <td data-label="Search">{campaign.query}</td>
                <td data-label="Status">
                  <span className={"b2b-status b2b-status-" + campaign.status}>
                    {campaign.status}</span>
                  <small>{b2bCampaignSummary(campaign)}</small>
                </td>
                <td data-label="Found">{campaign.organizationsFound}
                  {" / "}{campaign.maxOrganizations}</td>
                <td data-label="Requests">{campaign.httpRequestsIssued}</td>
                <td data-label="Created">{campaign.createdAt}</td>
                <td data-label="Results">
                  <button type="button" className="secondary" disabled={busy}
                    onClick={() => { setSection("results"); void loadCampaign(campaign.id); }}>
                    Open
                  </button>
                </td>
              </tr>)}
            </tbody>
          </table>
        </div>)}
    </div>}

    {section === "results" && <div className="b2b-panel" aria-label="B2B results">
      <h3>Results</h3>
      {viewState === "IDLE" && <p className="empty">No search selected. Open one
        from Campaigns, or run a new search in Company Discovery.</p>}
      {viewState === "LOADING" && <p role="status" className="b2b-loading">
        <span className="b2b-spinner" aria-hidden="true"/>
        Loading results…
      </p>}
      {viewState === "ERROR" && <div role="alert">
        <p>These results could not be loaded. Nothing is shown rather than a
          partial list.</p>
        {detail && <button type="button" className="secondary" disabled={busy}
          onClick={() => void loadCampaign(detail.campaign.id)}>
          Retry loading results
        </button>}
      </div>}
      {detail && viewState !== "LOADING" && viewState !== "ERROR" && <>
        <div className="b2b-result-header">
          <div>
            <strong>{detail.campaign.query}</strong>
            <p className="muted">{b2bCampaignSummary(detail.campaign)}</p>
          </div>
          <span className={"b2b-status b2b-status-" + detail.campaign.status}>
            {detail.campaign.status}</span>
        </div>
        {viewState === "EMPTY" && <p className="empty">The source matched no
          organizations for this search. Nothing was saved. Try a shorter or
          different company name.</p>}
        {viewState === "PARTIAL" && detail.organizations.length > 0 &&
          <p className="b2b-warning" role="note">
            Fewer organizations were found than this search allows. That is what
            the source returned; it is not a truncated list.
          </p>}
        {viewState === "AMBIGUOUS" && <p className="b2b-warning" role="alert">
          This attempt was interrupted and it is not known whether the source was
          reached, so nothing from it was saved. Nothing was charged. You can try
          again.
        </p>}
        {viewState === "FAILED" && <p className="b2b-warning" role="alert">
          {b2bFailureText(detail.campaign.failureCode) ??
            "The source could not be used for this search."}
          {" Nothing was saved."}
        </p>}
        {b2bRetryAvailable(detail.campaign) && <button type="button" disabled={busy}
          onClick={() => void retryCampaign(detail.campaign.id)}>
          {busy ? "Trying again…" : "Try this search again"}
        </button>}
        {detail.organizations.length > 0 && <ul className="b2b-organizations">
          {detail.organizations.map(organization =>
            <OrganizationCard key={organization.id} organization={organization}/>)}
        </ul>}
        <details className="b2b-details">
          <summary>How this search reached its result</summary>
          <FunnelTable funnel={detail.campaign.funnel}/>
          <p className="muted">Attempt {detail.campaign.attempt} ·
            {" "}discovery {detail.campaign.discoveryVersion} ·
            {" "}capability {detail.campaign.capabilityVersion}
            {detail.campaign.runDigest
              ? <> · run digest <code>{detail.campaign.runDigest}</code></>
              : null}</p>
          {detail.campaign.reasonCounts &&
            Object.keys(detail.campaign.reasonCounts).length > 0 && <ul>
            {Object.entries(detail.campaign.reasonCounts).map(([code, count]) =>
              <li key={code}>{code}: {count}</li>)}
          </ul>}
        </details>
        <p className="b2b-warning" role="note">
          These are organization records for review. No company or personal
          contact details were collected, no contact was created, and no message
          can be sent from this workspace.
        </p>
      </>}
    </div>}

    {section === "decision-makers" && <div className="b2b-panel"
      aria-label="Decision makers">
      <h3>Decision Makers</h3>
      <p className="empty">Not available yet.</p>
      <p className="muted">{overview?.sourceCoverage.decisionMakerDiscovery.explanation ??
        "No source this workspace may use publishes a structured " +
        "registered-persons dataset, and personal contact collection is outside " +
        "this release."}</p>
    </div>}

    <p className="muted b2b-footnote">
      Organization discovery is read-only and free. Finding an organization is
      not permission to contact anyone at it.
    </p>
  </section>;
}

export default B2bWorkspace;
