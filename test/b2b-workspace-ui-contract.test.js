// AI99 B2B workspace — the UI and API surface contract, read from the source.
//
// WHY A SOURCE SCAN. Several of the directive's requirements are structural
// rather than behavioural: that there is exactly ONE new sidebar entry and not a
// second shell, that no B2C navigation changed, that every B2B route carries the
// tenant middleware, and that no decorative control exists. A unit test cannot
// see any of those, and a reviewer would have to take them on trust. This file
// is the same technique the repository already uses for its B2C UI contracts.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ui = readFileSync(new URL("../web/main.tsx", import.meta.url), "utf8");
const workspace = readFileSync(new URL("../web/b2b-workspace.tsx", import.meta.url), "utf8");
const server = readFileSync(new URL("../server/index.js", import.meta.url), "utf8");
const styles = readFileSync(new URL("../web/style.css", import.meta.url), "utf8");

test("AI99 b2b UI: exactly one new sidebar entry, inside the existing shell", () => {
  // One entry, in the one existing navigation array.
  const nav = /\{\(\[("[a-z0-9]+",\s*)+"settings"\] as const\)\.map\(item =>/.exec(ui);
  assert.ok(nav, "the existing sidebar array must still be the only one");
  assert.match(ui,
    /\["dashboard", "discovery", "candidates", "drafts", "b2b", "profile", "settings"\] as const/);
  assert.match(ui, /item === "b2b" \? "B2B" :/);
  // Both <aside> elements and both workspace navigations predate this slice —
  // the administrator shell and the partner shell each have one, and
  // `git show origin/main:web/main.tsx` counts the same two. This slice adds a
  // tab to the partner nav and contributes no shell of its own.
  assert.equal((ui.match(/<aside>/g) ?? []).length, 2);
  assert.equal((ui.match(/aria-label="Workspace sections"/g) ?? []).length, 2);
  assert.equal((workspace.match(/<aside/g) ?? []).length, 0);
  assert.equal((workspace.match(/className="layout"/g) ?? []).length, 0);
  assert.equal((workspace.match(/className="content"/g) ?? []).length, 0);
  assert.equal((workspace.match(/<header/g) ?? []).length, 0);
  // The B2B screen renders into the same content area as every other tab.
  assert.match(ui, /\{partnerTab === "b2b" && \(activeWorkspaceId/);
  assert.match(ui, /<B2bWorkspace key=\{activeWorkspaceId\} api=\{api\}/);
});

test("AI99 b2b UI: the existing B2C navigation and workflows are untouched", () => {
  // The B2C tabs, their labels and their order are exactly as before.
  for (const expected of [
    /item === "dashboard" \? "Dashboard"/,
    /item === "profile" \? "My profile"/,
    /item === "settings" \? "AI settings"/,
    /item === "drafts" \? "Outreach drafts"/,
    /item === "discovery" \? "Research" : "Candidates"/,
  ]) assert.match(ui, expected);
  // The B2C research surface is still reached the same way.
  assert.match(ui, /\{partnerTab === "discovery" && <>/);
  assert.match(ui, /aria-label="Campaign navigation"/);
  // The B2B tab is excluded from the B2C workspace panel rather than the panel
  // being restructured: one more exclusion on an existing condition.
  assert.match(ui,
    /partnerTab !== "settings" && partnerTab !== "profile" && partnerTab !== "b2b" &&/);
  // No B2C route, endpoint or contract is renamed or removed by this slice.
  for (const endpoint of [
    "/research-campaigns", "/candidates", "/drafts", "/partner/profile",
  ]) assert.ok(ui.includes(endpoint), endpoint);
});

test("AI99 b2b UI: the workspace has five sections and no decorative control", () => {
  // The sections come from the shared contract module, so the screen cannot
  // drift from the tested list.
  assert.match(workspace, /import \{\n[\s\S]*?B2B_SECTIONS,/);
  assert.match(workspace, /B2B_SECTIONS\.map\(entry =>/);
  // An unavailable section is rendered, disabled, and says why. It is never
  // merely hidden and never clickable.
  assert.match(workspace, /disabled=\{!entry\.available\}/);
  assert.match(workspace, /aria-disabled=\{!entry\.available\}/);
  assert.match(workspace, /title=\{entry\.available \? undefined : entry\.unavailableReason\}/);
  assert.match(workspace, /onClick=\{\(\) => \{ if \(entry\.available\) setSection\(entry\.id\); \}\}/);
  // The retry control exists only when the server says the campaign is
  // retryable: no button that cannot do what it advertises.
  assert.match(workspace, /\{b2bRetryAvailable\(detail\.campaign\) && <button/);
  // No inert button exists: every one either submits the search form or has a
  // handler. A control that renders but does nothing is the exact thing the
  // directive forbids, and it is checkable rather than reviewable.
  // The opening tag ends at the first `>` NOT preceded by `=`, because a JSX
  // handler's arrow is itself a `>`: a plain lazy scan would cut the tag off
  // mid-attribute and hide the very handler this test is here to find.
  const buttons = [...workspace.matchAll(/<button\b[\s\S]*?(?<!=)>/g)].map(match => match[0]);
  assert.ok(buttons.length >= 8, `expected the workspace's controls, found ${buttons.length}`);
  for (const button of buttons) {
    assert.ok(/type="submit"/.test(button) || /onClick=/.test(button), button);
  }
  // Controls that start or load something from the server are disabled while a
  // request is in flight, so a partner cannot launch two searches by
  // double-clicking. The plain "retry loading" controls are deliberately not in
  // this set: re-reading is always safe and always available.
  const guarded = buttons.filter(entry =>
    /type="submit"/.test(entry) || /loadCampaign\(/.test(entry) ||
    /retryCampaign\(/.test(entry));
  assert.ok(guarded.length >= 4,
    `expected the request-starting controls, found ${guarded.length}`);
  for (const button of guarded) {
    assert.ok(/disabled=\{busy/.test(button), button);
  }
});

test("AI99 b2b UI: every real state is rendered, and from the shared contract", () => {
  // The state is decided by the tested module, not by ad-hoc JSX conditions.
  assert.match(workspace, /const viewState = b2bViewState\(\{/);
  for (const state of ["IDLE", "LOADING", "ERROR", "EMPTY", "PARTIAL",
    "AMBIGUOUS", "FAILED"]) {
    assert.ok(workspace.includes(`viewState === "${state}"`), state);
  }
  // A failed load shows nothing rather than a partial list, and offers a retry.
  assert.match(workspace, /Retry loading results/);
  assert.match(workspace, /Retry loading overview/);
  assert.match(workspace, /Retry loading searches/);
  assert.match(workspace, /role="alert"/);
  assert.match(workspace, /role="status"/);
  // Loading is visible as loading, with reduced-motion handling in the stylesheet.
  assert.match(workspace, /className="b2b-spinner"/);
  assert.match(styles, /prefers-reduced-motion:reduce\)\{\.b2b-spinner/);
});

test("AI99 b2b UI: a supplementary reference is never shown as a registry identity",
  () => {
    // The ceiling is stated on the coverage panel and again on every result,
    // because the result row is where a reader would otherwise mistake a CIK
    // for an identifier.
    assert.match(workspace, /This source issues no state business registry identifier/);
    assert.match(workspace, /Supplementary evidence · no registry identity/);
    assert.match(workspace, /<span className="b2b-field-label">Registry identity<\/span>/);
    assert.match(workspace, /Not established \(\{organization\.registryIdentifierStatus\}\)/);
    assert.match(workspace,
      /Supplementary reference \(\{organization\.supplementaryReference\.kind\}\)/);
    // The CIK is never rendered under a label that reads as an identifier.
    assert.doesNotMatch(workspace, /Registry identifier<\/span>\s*\{?\s*<span className="b2b-field-value">\{organization\.supplementary/);
    assert.doesNotMatch(workspace, /registryIdentifier: *organization\.supplementaryReference/);
    // The state-of-incorporation value is labelled as a hint, never an identity.
    assert.match(workspace, /never an identity/);
  });

test("AI99 b2b UI: no field is blank and no person or mailbox is rendered", () => {
  // Every value a result shows goes through the shared field contract, which
  // substitutes the stated reason when there is no value.
  assert.match(workspace, /const field = b2bField\(value, status\);/);
  assert.match(workspace, /<span className="b2b-field-unavailable">\{field\.unavailableText\}<\/span>/);
  // Nothing in the B2B screen READS or RENDERS a person, a mailbox, an email
  // address or a phone number. The scan targets code positions — a property
  // access or a binding — rather than every occurrence of the words, because
  // the screen's own copy legitimately tells a partner that none of those is
  // collected, and forbidding the words would forbid saying so.
  for (const pattern of [
    /mailto:/i,
    // Nothing of the sort is ever read off a result.
    /organization\s*\.\s*(email|mailbox|phone|person|contact)/i,
    /organizations\s*\[[^\]]*\]\s*\.\s*(email|mailbox|phone)/i,
    // Nor bound to a variable or passed as a prop anywhere in the screen.
    /\b(email|mailbox|phone)[A-Za-z]*\s*[:=][^=]/i,
    /\bdecisionMaker(?!Discovery)[A-Za-z]*\s*[:=][^=]/i,
  ]) assert.doesNotMatch(workspace, pattern, String(pattern));
  // The one `decisionMaker` reference the screen makes is the server's own
  // statement that the stage is unavailable, which is the opposite of
  // collecting one.
  assert.match(workspace, /decisionMakerDiscovery\.explanation/);
  // And it says so to the partner, rather than leaving it implied.
  assert.match(workspace, /No company or personal\s*\n?\s*contact details were collected/);
  assert.match(workspace, /not permission to contact anyone at it/);
});

test("AI99 b2b UI: a workspace switch discards everything from the previous one",
  () => {
    // Keyed remount in the shell...
    assert.match(ui, /<B2bWorkspace key=\{activeWorkspaceId\}/);
    // ...plus the component's own generation fence: every async handler checks
    // the active workspace AND the workspace the server says it answered for,
    // so a late response is dropped rather than rendered under a new heading.
    assert.match(workspace, /const activeWorkspace = useRef\(workspaceId\);/);
    const guards = workspace.match(/activeWorkspace\.current !== workspaceId/g) ?? [];
    assert.ok(guards.length >= 5, `expected a guard in every handler, found ${guards.length}`);
    const echoed = workspace.match(/data\.workspaceId !== workspaceId/g) ?? [];
    assert.ok(echoed.length >= 4, `expected the echoed workspace checked, found ${echoed.length}`);
    // The reset clears every piece of previous-tenant state, not just the list.
    assert.match(workspace, /activeWorkspace\.current = workspaceId;/);
    for (const cleared of [
      "setOverview(null)", "setCampaigns([])", "setDetail(null)",
      "setError(null)", "setNotice(null)",
    ]) assert.ok(workspace.includes(cleared), cleared);
    // Every request names the workspace it is for.
    assert.match(workspace, /"workspaceId=" \+ encodeURIComponent\(workspaceId\)/);
  });

test("AI99 b2b UI: a repeated submission is one campaign, not two searches", () => {
  // One idempotency key per LOGICAL QUERY, reused by a resubmission of that same
  // query so a repeated POST resolves to the same campaign instead of starting a
  // second bounded run. The behaviour itself — including that a changed query
  // gets a new key and no longer collides — is asserted against the real
  // campaign backend in b2b-workspace-submission.test.js. These assertions only
  // pin that the component asks the shared contract rather than deciding again.
  assert.match(workspace,
    /const submission = b2bSubmissionKey\(pendingKeys\.current, query, newIdempotencyKey\);/);
  assert.match(workspace, /const idempotencyKey = submission\.key;/);
  assert.match(workspace,
    /pendingKeys\.current = b2bRememberSubmission\(pendingKeys\.current, submission\);/);
  assert.match(workspace, /if \(busy\) return;/);
  assert.match(workspace, /body: JSON\.stringify\(\{ query, idempotencyKey \}\)/);
  // A bounded SET of keys, not one slot: a partner who tries A, then B, then
  // returns to A must reuse A's key rather than open a duplicate campaign.
  assert.match(workspace,
    /const pendingKeys = useRef<readonly B2bPendingSubmission\[\]>\(B2B_NO_PENDING_SUBMISSIONS\);/);
  assert.doesNotMatch(workspace, /useRef<B2bPendingSubmission \| null>/);

  // The pending key is recorded BEFORE the request is sent. A failure that never
  // returns a response must still leave the key bound to the query it went out
  // with, so the order here is the contract, not a formatting detail.
  const search = workspace.slice(workspace.indexOf("const runSearch ="),
    workspace.indexOf("const retryCampaign ="));
  assert.ok(search.length > 200);
  assert.ok(search.indexOf(
    "pendingKeys.current = b2bRememberSubmission(pendingKeys.current, submission);") <
    search.indexOf("await api<CampaignDetail & { created: boolean }>"),
  "the pending key must be recorded before the request goes out");
  // Success forgets THIS query's key, and only this one: another unresolved
  // search still needs its own key to make its retry idempotent.
  assert.ok(search.indexOf(
    "pendingKeys.current = b2bForgetSubmission(pendingKeys.current, submission);") >
    search.indexOf("await api<CampaignDetail & { created: boolean }>"));
  assert.doesNotMatch(search, /pendingKeys\.current = B2B_NO_PENDING_SUBMISSIONS/);

  // A workspace change resets the whole set, which is the only thing that may.
  const reset = workspace.slice(workspace.indexOf("activeWorkspace.current = workspaceId;"),
    workspace.indexOf("const scoped ="));
  assert.match(reset, /pendingKeys\.current = B2B_NO_PENDING_SUBMISSIONS;/);

  // The component must not hand-roll the comparison: no second definition of
  // "the same query" may exist in the browser.
  assert.doesNotMatch(workspace, /pendingKeys?\.current = (idempotencyKey|submission\.key)/);
  assert.doesNotMatch(workspace, /\.normalize\(/);
  assert.doesNotMatch(workspace, /toLowerCase\(\)/);
  // And the key itself is still minted per submission, never derived from the
  // query, which would make two partners' identical searches collide.
  assert.match(workspace, /function newIdempotencyKey\(\)/);
  assert.doesNotMatch(workspace, /newIdempotencyKey\(query/);
});

test("AI99 b2b API: every route is tenant-scoped, and writes are origin-guarded", () => {
  const routes = [...server.matchAll(
    /app\.(get|post|put|patch|delete)\("(\/api\/b2b\/[^"]*)",([^;]*?)safe\(/g)];
  // The five B2B endpoints and no more: a surface a reviewer can enumerate.
  assert.deepEqual(routes.map(match => `${match[1].toUpperCase()} ${match[2]}`).sort(), [
    "GET /api/b2b/campaigns",
    "GET /api/b2b/campaigns/:id",
    "GET /api/b2b/campaigns/:id/organizations",
    "GET /api/b2b/overview",
    "POST /api/b2b/campaigns",
    "POST /api/b2b/campaigns/:id/retry",
  ].sort());
  for (const [, method, path, middleware] of routes) {
    // The same tenant resolution the B2C routes use. No B2B route is reachable
    // without a verified partner workspace.
    assert.match(middleware, /candidateReadScope/, path);
    if (method !== "get") {
      assert.match(middleware, /requireOrigin/, `${path} must be origin-guarded`);
      // A write reaches a third-party source, so it carries its own abuse
      // window rather than sharing the B2C research budget.
      assert.match(middleware, /b2bRunLimiter/, `${path} must be rate limited`);
    }
  }
  // Every handler resolves the scope before it touches the database, and the
  // scope re-asserts the named workspace rather than trusting the middleware.
  assert.equal((server.match(/await b2bWorkspaceScope\(req, res\)/g) ?? []).length,
    routes.length);
  assert.match(server, /if \(req\.query\.workspaceId !== req\.candidateScope\)/);
  assert.match(server, /code: "WORKSPACE_SCOPE_MISMATCH"/);
});

test("AI99 b2b API: execution is flag-gated and membership is locked for a write",
  () => {
    // Off by default, like every other execution path in this application.
    assert.match(server,
      /env\.B2B_ORGANIZATION_DISCOVERY_ENABLED === "true"/);
    assert.match(server, /code: "B2B_DISCOVERY_DISABLED"/);
    // The membership is locked inside the transaction that creates a campaign,
    // so revocation cannot commit between authorization and the write.
    assert.match(server,
      /await lockActiveWorkspaceMembership\(tx, \{\n\s*workspaceId: scope\.workspaceId, userId: scope\.ownerId,\n\s*\}\)/);
    assert.match(server, /code: "B2B_MEMBERSHIP_REVOKED"/);
    // An idempotency conflict is a conflict, never a silent replay.
    assert.match(server, /code: "B2B_IDEMPOTENCY_CONFLICT"/);
    // Every distinct refusal has its own status and code.
    for (const code of ["B2B_CAMPAIGN_NOT_FOUND", "B2B_RUN_IN_FLIGHT",
      "B2B_ATTEMPTS_EXHAUSTED", "B2B_SOURCE_BUSY", "B2B_QUERY_CONTRACT_CHANGED",
      "B2B_RUN_SUPERSEDED", "B2B_RUN_RATE_LIMIT"]) {
      assert.ok(server.includes(code), code);
    }
    // No B2B route can create a contact, a draft or a send.
    const b2bBlock = server.slice(server.indexOf("const b2bEnabled ="),
      server.indexOf('app.use("/api", (_req, res) => res.status(404)'));
    assert.ok(b2bBlock.length > 1000);
    for (const forbidden of ["candidate.create", "outreachDraft", "sendMail",
      "emailTriage", "personSource", "researchCampaign"]) {
      assert.equal(b2bBlock.includes(forbidden), false,
        `the B2B routes must not touch ${forbidden}`);
    }
  });
