// End-to-end smoke against a disposable CI PostgreSQL database.
// Never run this script with production DATABASE_URL.
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { requireResearchPriceEnvelope, ResearchPricingUnavailable } from "../server/research-price-policy.js";

// HTTP smoke uses the actual wall clock and live server-owned registry. The
// offline pricing unit tests independently verify tariff values and expiry.
// A disabled research feature must never become billable in either state.
function expectedDisabledGeminiPricing(model = "gemini-2.5-flash") {
  try {
    const policy = requireResearchPriceEnvelope({ provider: "gemini", model });
    return { pricingStatus: "RESEARCH_DISABLED", worstCaseCents: policy.worstCaseCents };
  } catch (error) {
    if (!(error instanceof ResearchPricingUnavailable)) throw error;
    return { pricingStatus: "MODEL_PRICING_UNAVAILABLE", worstCaseCents: null };
  }
}

// Require the exact disposable CI target before any database connection.
// Reject misleading substring matches and an alternate direct database URL.
function disposableSmokeDatabase(value) {
  try {
    const url = new URL(value);
    return ["postgresql:", "postgres:"].includes(url.protocol) &&
      url.hostname === "localhost" && url.port === "5432" &&
      url.pathname === "/pilot_test" && !url.search && !url.hash;
  } catch { return false; }
}
if (!disposableSmokeDatabase(process.env.DATABASE_URL) ||
    !disposableSmokeDatabase(process.env.DIRECT_URL ?? process.env.DATABASE_URL)) {
  throw new Error("Smoke test requires the disposable CI database");
}
const origin = "http://127.0.0.1:4357";
const env = {
  ...process.env,
  NODE_ENV: "production",
  PORT: "4357",
  ADMIN_EMAIL: "admin@example.test",
  ADMIN_PASSWORD: "integration-only-strong-password",
  ADMIN_PASSWORD_HASH: "",
  SESSION_SIGNING_KEY: randomBytes(32).toString("hex"),
  AI_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
  GOOGLE_CLIENT_ID: "ci-test-client.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "ci-only-oauth-client-secret",
  GOOGLE_REDIRECT_URI: "https://smoke.example.org/api/auth/google/callback",
  GOOGLE_DATA_REDIRECT_URI: "https://smoke.example.org/api/partner/google/connect/callback",
  GMAIL_OAUTH_ENABLED: "true",
  GOOGLE_GMAIL_REDIRECT_URI: "https://smoke.example.org/api/partner/google/gmail/callback",
  RESEND_API_KEY: "ci-only-resend-token",
  PARTNER_INVITE_FROM: "SnapyCall <invites@example.test>",
  PILOT_GOOGLE_MOCK: "integration-only",
  PILOT_PRICING_SMOKE: "",
  // Enable only inert planning. No execution/inspection worker or paid route
  // may start, even if a caller accidentally inherits enabled flags.
  AI_AGENT_RESEARCH_ENABLED: "true",
  AI_AGENT_EXECUTOR_ENABLED: "false",
  AI_AGENT_AUTORUN_ENABLED: "false",
  AI_WEB_RESEARCH_ENABLED: "false",
  AI_GEMINI3_SINGLE_TEST_ENABLED: "false",
  AI_FULL_RUN_ENABLED: "false",
  AI_PERSON_SOURCE_APPROVAL_ENABLED: "false",
  AI_PERSON_SOURCE_EXECUTOR_ENABLED: "false",
  AI_GROUNDING_RESOLUTION_ENABLED: "false",
  AI_EMAIL_TRIAGE_ENABLED: "false",
  AI_CONTACT_BATCH_ENABLED: "false",
  AI_PUBLIC_CONTACT_INSPECTION_ENABLED: "false",
  // Mirror Render's one-hop trusted reverse proxy for HTTP client identity.
  TRUST_PROXY: "1",
};
// Opt-in disposable privilege lane: retain every HTTP assertion and keep fixture
// writes in this parent process. The child receives only restricted DB URLs.
const restrictedSmoke = process.env.AI98_RESTRICTED_SMOKE === "isolated-ci";
if (process.env.AI98_RESTRICTED_SMOKE && !restrictedSmoke) {
  throw new Error("Unrecognized restricted smoke mode");
}
const serverEnv = { ...env };
if (restrictedSmoke) {
  const fixtureUrl = new URL(process.env.DATABASE_URL);
  const fixtureDirect = new URL(process.env.DIRECT_URL);
  const runtimeUrl = new URL(process.env.AI98_RUNTIME_DATABASE_URL);
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.ok(disposableSmokeDatabase(runtimeUrl.href));
  assert.equal(fixtureUrl.username, "ai98_migration_owner");
  assert.equal(fixtureDirect.href, fixtureUrl.href);
  assert.equal(runtimeUrl.username, "ai98_runtime_login");
  assert.equal(runtimeUrl.host, fixtureUrl.host);
  assert.equal(runtimeUrl.pathname, fixtureUrl.pathname);
  const { PrismaClient } = await import("@prisma/client");
  const owner = new PrismaClient({ datasourceUrl: fixtureUrl.href });
  const runtime = new PrismaClient({ datasourceUrl: runtimeUrl.href });
  const identity = client => client.$queryRaw`SELECT current_database() AS database,
    current_user AS role, session_user AS login, inet_server_addr()::text AS host,
    inet_server_port() AS port`;
  try {
    const [[o], [u]] = await Promise.all([identity(owner), identity(runtime)]);
    assert.equal(o.database, "pilot_test");
    assert.equal(o.role, "ai98_migration_owner");
    assert.equal(o.login, o.role);
    assert.equal(u.database, o.database);
    assert.equal(u.role, "ai98_runtime_login");
    assert.equal(u.login, u.role);
    assert.ok(o.host);
    assert.equal(u.host, o.host);
    assert.equal(u.port, o.port);
    const { bootstrapAdmin } = await import("../server/admin-auth.js");
    assert.deepEqual(await bootstrapAdmin(owner, env), { created: true });
    assert.equal(await runtime.adminCredential.count(), 1);
    console.log("Restricted HTTP smoke: separate owner and runtime LOGIN verified; one-time admin bootstrap completed by owner");
  } finally {
    await Promise.all([owner.$disconnect(), runtime.$disconnect()]);
  }
  serverEnv.DATABASE_URL = runtimeUrl.href;
  serverEnv.DIRECT_URL = runtimeUrl.href;
  // Do not leak the owner URL or the one-time bootstrap password into the child.
  delete serverEnv.ADMIN_PASSWORD;
  delete serverEnv.AI98_RUNTIME_DATABASE_URL;
}
const server = spawn(process.execPath,
  ["--import", "./scripts/google-data-smoke-mock.mjs", "server/index.js"],
  { env: serverEnv, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
for (const stream of [server.stdout, server.stderr]) {
  stream.on("data", chunk => { logs += chunk.toString(); });
}

// The smoke covers independent operator, partner and follow-up clients in
// a single fast process. Give each phase its own forwarded client IP; do not
// disable or increase the production API rate limiter to make tests pass.
let smokeClientIp = "198.51.100.10";
async function call(path, init = {}) {
  const headers = new Headers(init.headers ?? {});
  headers.set("x-forwarded-for", smokeClientIp);
  return fetch(origin + "/api" + path, { ...init, headers });
}
let cookie;
try {
  let ready = false;
  for (let attempt = 0; attempt < 70; attempt++) {
    if (server.exitCode !== null) break;
    try {
      const response = await call("/ready");
      if (response.status === 200) { ready = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.equal(ready, true, "API server must become ready; " + logs.slice(-1000));

  const home = await fetch(origin + "/");
  assert.equal(home.status, 200, "Authenticated app must serve the React entrypoint");
  const html = await home.text();
  assert.match(html, /SnapyCall Pilot Outreach/);
  assert.match(html, /\/assets\/index-[a-zA-Z0-9_-]+\.js/);
  // Google OAuth production branding requires publicly accessible product,
  // privacy and terms pages on the same application domain.
  for (const [path, required] of [
    ["/about.html", "SnapyCall Pilot Outreach"],
    ["/privacy.html", "Google data and permissions"],
    ["/terms.html", "Terms of Service"],
  ]) {
    const page = await fetch(origin + path);
    assert.equal(page.status, 200, path + " must be public");
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);
    assert.match(await page.text(), new RegExp(required));
  }
  assert.match(html, /\/privacy\.html/);
  assert.match(html, /\/terms\.html/);

  assert.equal((await call("/candidates")).status, 401);
  assert.equal((await call("/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
    email: env.ADMIN_EMAIL, password: "integration-only-strong-password",
  }) })).status, 403, "missing Origin must be rejected");

  const login = await call("/session", { method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ email: env.ADMIN_EMAIL, password: "integration-only-strong-password" }),
  });
  assert.equal(login.status, 200);
  const loginCookies = login.headers.getSetCookie();
  cookie = loginCookies.find(entry => entry.startsWith("pilot_session="))?.split(";")[0];
  assert.ok(cookie?.startsWith("pilot_session="));
  assert.ok(loginCookies.some(entry => /^pilot_partner_session=;/.test(entry)),
    "Admin login must clear any previous partner cookie, not depend on Set-Cookie ordering");

  // Bootstrap persists a hash and never exposes the plaintext password.
  const { PrismaClient } = await import("@prisma/client");
  const database = new PrismaClient();
  try {
    const admin = await database.adminCredential.findUnique({ where: { id: "admin" } });
    assert.equal(admin.email, env.ADMIN_EMAIL);
    assert.equal(/^\$2[aby]\$12\$/.test(admin.passwordHash), true);
    assert.equal(admin.passwordHash.includes(env.ADMIN_PASSWORD), false);
    const bootstrapAudits = await database.auditEvent.count({ where: { action: "admin.bootstrap.completed" } });
    assert.equal(bootstrapAudits, 1);
  } finally {
    await database.$disconnect();
  }

  // Without any explicitly approved source, free discovery must fail closed.
  assert.equal((await call("/discovery/sources")).status, 401);
  const sourcesResponse = await call("/discovery/sources", { headers: { cookie } });
  assert.equal(sourcesResponse.status, 200);
  const sources = await sourcesResponse.json();
  assert.deepEqual(sources.feeds, []);
  assert.equal(sources.providerCost, 0);
  const unauthorizedScan = await call("/discovery/scan", {
    method: "POST", headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ feedUrl: "https://unapproved.example/rss.xml" }),
  });
  assert.equal(unauthorizedScan.status, 403);
  const unauthorizedImport = await call("/discovery/import", {
    method: "POST", headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({
      feedUrl: "https://unapproved.example/rss.xml", name: "Test Author",
      sourceUrl: "https://unapproved.example/posts/1", category: "COACHING",
      discoveryKey: "a".repeat(64), proof: "forged",
    }),
  });
  assert.equal(unauthorizedImport.status, 403);

  assert.equal((await call("/admin/research-reconciliation")).status, 401,
    "Global financial diagnostics require administrator authentication");
  const emptyReconciliation = await call("/admin/research-reconciliation", {
    headers: { cookie },
  });
  assert.equal(emptyReconciliation.status, 200);
  assert.equal(emptyReconciliation.headers.get("cache-control"), "no-store");
  const emptyOverview = await emptyReconciliation.json();
  assert.equal(emptyOverview.pendingReservations, 0);
  assert.equal(emptyOverview.staleReservations, 0);
  assert.equal(emptyOverview.needsReview, false);
  assert.equal(emptyOverview.billingSource, "application-estimate");
  assert.equal(emptyOverview.action, "manual-review-only");
  assert.deepEqual(emptyOverview.alert, {
    requiresOperatorReview: false, severity: "none", staleCount: 0,
    estimatedHeldCents: 0, oldestStaleAt: null,
    currency: "USD", action: "none",
  });
  assert.equal(JSON.stringify(emptyOverview).includes("ownerId"), false);
  const protectedHeaders = { origin, cookie, "content-type": "application/json" };
  // A source article never qualifies a discovered byline as an expert.
  // Exercise real Prisma persistence, access controls, provenance and audit.
  const { PrismaClient: ReviewPrisma } = await import("@prisma/client");
  const reviewDb = new ReviewPrisma();
  try {
    const discovered = await reviewDb.candidate.create({
      data: {
        discoveryKey: "c".repeat(64),
        name: "['TimidRobot']",
        category: "AI_AUTOMATION",
        sourceUrl: "https://example.org/articles/automation",
        onlineEnglish: false,
        status: "REVIEW_PENDING",
      },
    });
    const reviewPath = "/candidates/" + discovered.id + "/expert-review";
    assert.equal((await call(reviewPath, {
      method: "PATCH", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ expertProfileUrl: "https://example.org/experts/robot",
        region: "US", onlineEnglish: true, profileReviewed: true }),
    })).status, 403, "Profile review must enforce CSRF origin");
    const blocked = await call("/candidates/" + discovered.id + "/draft", {
      method: "POST", headers: protectedHeaders,
    });
    assert.equal(blocked.status, 409, "RSS byline must not draft before profile review");
    const invalid = await call(reviewPath, {
      method: "PATCH", headers: protectedHeaders,
      body: JSON.stringify({ expertProfileUrl: discovered.sourceUrl,
        region: "US", onlineEnglish: true, profileReviewed: true }),
    });
    assert.equal(invalid.status, 400, "Article must not be accepted as independent profile");
    const payload = JSON.stringify({ expertProfileUrl: "https://example.org/experts/robot",
      region: "US", onlineEnglish: true, profileReviewed: true });
    const reviewed = await call(reviewPath, {
      method: "PATCH", headers: protectedHeaders, body: payload,
    });
    assert.equal(reviewed.status, 200, "Review API: " + await reviewed.text());
    const replay = await call(reviewPath, {
      method: "PATCH", headers: protectedHeaders, body: payload,
    });
    assert.equal(replay.status, 200);
    const persisted = await reviewDb.candidate.findUnique({ where: { id: discovered.id } });
    assert.equal(persisted.sourceUrl, discovered.sourceUrl);
    assert.equal(persisted.expertProfileUrl, "https://example.org/experts/robot");
    assert.equal(persisted.profileReviewed, true);
    assert.equal(persisted.name, "TimidRobot");
    assert.equal(persisted.onlineEnglish, true);
    assert.equal(await reviewDb.auditEvent.count({
      where: { action: "discovery.expert.reviewed", entityId: discovered.id },
    }), 1, "Duplicate review cannot write duplicate audits");
    const candidateList = await call("/candidates", { headers: { cookie } });
    const entries = await candidateList.json();
    const row = entries.find(item => item.id === discovered.id);
    assert.equal(row.name, "TimidRobot");
    assert.equal(row.qualification.stage, "QUALIFIED");
    assert.equal(row.qualification.score, null);
    assert.equal(row.outreach.canDraft, false);
    assert.ok(row.outreach.blockers.includes("email_missing"));
    assert.equal((await call("/candidates/" + discovered.id + "/draft", {
      method: "POST", headers: protectedHeaders,
    })).status, 409, "Reviewed profile alone must not unlock paid AI drafting");
  } finally {
    await reviewDb.$disconnect();
  }

  // An invited partner is an independent identity, never an admin alias.
  const partnerDb = new (await import("@prisma/client")).PrismaClient();
  try {
    const inviteUrl = "/admin/partners/invite";
    assert.equal((await call(inviteUrl, { method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ partnerName: "Test Partner", email: "partner@example.org" }) })).status, 401);
    assert.equal((await call(inviteUrl, { method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ partnerName: "Test Partner", email: "partner@example.org" }) })).status, 403);
    const invite = await call(inviteUrl, { method: "POST", headers: protectedHeaders,
      body: JSON.stringify({ partnerName: "Test Partner", email: "partner@example.org" }) });
    assert.equal(invite.status, 201);
    const inviteResult = await invite.json();
    assert.equal(inviteResult.emailStatus, "SENT");
    const firstWorkspace = inviteResult.partnerId;
    const invitationList = await call("/admin/partners/invitations", { headers: { cookie } });
    assert.equal(invitationList.status, 200);
    const invitationState = await invitationList.json();
    assert.equal(invitationState.emailConfigured, true);
    assert.equal(invitationState.invitations[0].status, "SENT");
    const firstMembership = await partnerDb.partnerMembership.findUnique({
      where: { id: inviteResult.membershipId },
    });
    assert.match(firstMembership.inviteProviderId, /^fixture-email-snapycall-invite-/);
    assert.equal(firstMembership.inviteAttempt, 0);
    assert.equal((await call("/admin/partners/invitations", { headers: { cookie: "pilot_partner_session=invalid" } })).status, 401);
    const noOriginResend = await call("/admin/partners/invitations/" + firstMembership.id + "/resend", {
      method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ newAttempt: true }),
    });
    assert.equal(noOriginResend.status, 403);
    const repeatSend = await call("/admin/partners/invitations/" + firstMembership.id + "/resend", {
      method: "POST", headers: protectedHeaders, body: "{}",
    });
    assert.equal(repeatSend.status, 409, "Sent invite requires explicit new attempt");
    // Exact PostgreSQL CAS regression: another request reclaims an expired
    // SENDING lease after this request has read it. A stale newAttempt must
    // not reset that active lease or allocate a different provider key.
    const staleLease = new Date(Date.now() - 20_000);
    const renewedLease = new Date(Date.now() + 120_000);
    await partnerDb.partnerMembership.update({
      where: { id: firstMembership.id },
      data: { inviteStatus: "SENDING", inviteLeaseUntil: staleLease,
        inviteAttemptAt: new Date(Date.now() - 40_000) },
    });
    const staleSnapshot = await partnerDb.partnerMembership.findUnique({
      where: { id: firstMembership.id },
    });
    await partnerDb.partnerMembership.update({
      where: { id: firstMembership.id },
      data: { inviteLeaseUntil: renewedLease },
    });
    const { resetInvitationAttempt } = await import("../server/partner-invitations.js");
    assert.equal(await resetInvitationAttempt(partnerDb, staleSnapshot), false,
      "Concurrent lease renewal must fence stale resend reset");
    const afterRace = await partnerDb.partnerMembership.findUnique({
      where: { id: firstMembership.id },
    });
    assert.equal(afterRace.inviteAttempt, staleSnapshot.inviteAttempt);
    assert.equal(afterRace.inviteLeaseUntil.getTime(), renewedLease.getTime());
    await partnerDb.partnerMembership.update({
      where: { id: firstMembership.id },
      data: { inviteStatus: "SENT", inviteLeaseUntil: null, inviteAttemptAt: null },
    });
    const newAttempt = await call("/admin/partners/invitations/" + firstMembership.id + "/resend", {
      method: "POST", headers: protectedHeaders, body: JSON.stringify({ newAttempt: true }),
    });
    assert.equal(newAttempt.status, 200);
    assert.equal((await newAttempt.json()).emailStatus, "SENT");
    const updatedMembership = await partnerDb.partnerMembership.findUnique({ where: { id: firstMembership.id } });
    assert.equal(updatedMembership.inviteAttempt, 1);
    assert.notEqual(updatedMembership.inviteProviderId, firstMembership.inviteProviderId);
    assert.equal((await call("/admin/partners")).status, 401, "Workspace listing is admin-only");
    const workspaceList = await call("/admin/partners", { headers: { cookie } });
    assert.equal(workspaceList.status, 200);
    assert.ok((await workspaceList.json()).partners.some(p => p.id === firstWorkspace));
    const secondInvite = await call(inviteUrl, { method: "POST", headers: protectedHeaders,
      body: JSON.stringify({ partnerName: "Second workspace", email: "second@example.org" }) });
    assert.equal(secondInvite.status, 201);
    const secondWorkspace = (await secondInvite.json()).partnerId;
    const addMembership = await call(inviteUrl, { method: "POST", headers: protectedHeaders,
      body: JSON.stringify({ partnerId: secondWorkspace, email: "partner@example.org" }) });
    assert.equal(addMembership.status, 201, "Existing Google identity can join another workspace");
    const repeatMembership = await call(inviteUrl, { method: "POST", headers: protectedHeaders,
      body: JSON.stringify({ partnerId: secondWorkspace, email: "partner@example.org" }) });
    assert.equal(repeatMembership.status, 200, "Membership retries must be idempotent");
    assert.equal((await call(inviteUrl, { method: "POST", headers: protectedHeaders,
      body: JSON.stringify({ partnerId: "cnonexistent123456789", email: "new@example.org" }) })).status, 404);
    assert.equal((await call(inviteUrl, { method: "POST", headers: protectedHeaders,
      body: JSON.stringify({ partnerName: "Other workspace", email: "partner@example.org" }) })).status, 409);
    const member = await partnerDb.partnerUser.findUnique({ where: { emailNormalized: "partner@example.org" } });
    assert.ok(member);
    assert.equal(member.googleSub, null, "Inviting alone cannot sign a Google account in");
    // Unit tests validate real Google signatures and OAuth flow; in the HTTP
    // test, simulate an already verified and bound identity in disposable DB.
    await partnerDb.partnerUser.update({ where: { id: member.id },
      data: { googleSub: "google-test-sub" } });
    const { createPartnerSession } = await import("../server/google-auth.js");
    const partnerCookie = "pilot_partner_session=" +
      createPartnerSession(member.id, env.SESSION_SIGNING_KEY);
    const partnerResponse = await call("/partner/session", { headers: { cookie: partnerCookie } });
    assert.equal(partnerResponse.status, 200);
    const partner = await partnerResponse.json();
    assert.equal(partner.authenticated, true);
    assert.equal(partner.userId, member.id, "Partner session must identify its own user for cross-tab isolation");
    assert.deepEqual(partner.partners.map(p => p.name).sort(), ["Second workspace", "Test Partner"]);
    assert.equal(await partnerDb.partnerUser.count({ where: { emailNormalized: "partner@example.org" } }), 1);
    assert.equal(await partnerDb.partnerMembership.count({ where: { userId: member.id } }), 2);
    const firstRetry = await call(inviteUrl, { method: "POST", headers: protectedHeaders,
      body: JSON.stringify({ partnerId: firstWorkspace, email: "partner@example.org" }) });
    assert.equal(firstRetry.status, 200);
    assert.equal((await call("/admin/research-reconciliation", {
      headers: { cookie: partnerCookie },
    })).status, 401, "Partner session cannot access global monetary diagnostics");
    assert.equal((await call("/candidates", { headers: { cookie: partnerCookie } })).status, 403,
      "Partner must select a workspace before reading candidate data");
    // Default-disabled research can never incur provider charges in staging.
    const researchPath = "/discovery/ai-research?workspaceId=" + firstWorkspace;
    const researchBody = JSON.stringify({
      query: "Find online AI automation consultants in English", limit: 10,
    });
    assert.equal((await call(researchPath, {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: researchBody,
    })).status, 401, "Research requires verified partner session");
    assert.equal((await call(researchPath, {
      method: "POST", headers: { cookie: partnerCookie, "content-type": "application/json" },
      body: researchBody,
    })).status, 403, "Research must honor CSRF origin");
    assert.equal((await call(researchPath, {
      method: "POST", headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: researchBody,
    })).status, 503, "Paid research is disabled until rollout explicitly enabled");
    // Real PostgreSQL concurrency/rollback proof for provider-independent
    // research quotas; no paid AI call or feature activation.
    const { reserveResearchAttempt, ResearchQuotaExceeded } =
      await import("../server/research-quota.js");
    const quotaClock = new Date("2026-11-14T12:00:00.000Z");
    const quotaDay = new Date("2026-11-14T00:00:00.000Z");
    const quotaCalls = await Promise.allSettled(Array.from({ length: 4 }, () =>
      partnerDb.$transaction(tx => reserveResearchAttempt(tx, {
        workspaceId: firstWorkspace, userId: member.id, now: quotaClock,
      }))));
    assert.equal(quotaCalls.filter(x => x.status === "fulfilled").length, 2,
      "Only two concurrent daily personal searches may reserve a charge");
    assert.equal(quotaCalls.filter(x => x.status === "rejected" &&
      x.reason instanceof ResearchQuotaExceeded).length, 2,
      "Additional concurrent requests must fail with a quota rejection");
    assert.equal((await partnerDb.researchDailyQuota.findUnique({
      where: { scopeKey_dayUtc: {
        scopeKey: "workspace:" + firstWorkspace, dayUtc: quotaDay,
      } },
    })).attempts, 2, "Rejected personal attempts must roll back workspace reservation");
    assert.equal((await partnerDb.researchDailyQuota.findUnique({
      where: { scopeKey_dayUtc: {
        scopeKey: "workspace-user:" + firstWorkspace + ":" + member.id,
        dayUtc: quotaDay,
      } },
    })).attempts, 2);
    const secondQuota = await partnerDb.$transaction(tx =>
      reserveResearchAttempt(tx, {
        workspaceId: secondWorkspace, userId: member.id, now: quotaClock,
      }));
    assert.equal(secondQuota.remaining.userWorkspace, 1,
      "A separate authorized workspace has its own daily budget");
    // Lease claims are serialized through a workspace row lock, even across
    // separate clients. Failed claims never consume a daily attempt.
    const { reserveResearchLease, releaseResearchLease,
      ResearchConcurrencyExceeded, ResearchPacingRequired,
      RESEARCH_MIN_DISPATCH_INTERVAL_MS } =
      await import("../server/research-quota.js");
    // Simulate DB clock advancement without slowing the smoke for 35 seconds.
    // The production rate gate remains active and is asserted before reuse.
    const elapsePacing = async workspaceId => partnerDb.researchRunLease.updateMany({
      where: { workspaceId },
      data: { createdAt: new Date(Date.now() -
        RESEARCH_MIN_DISPATCH_INTERVAL_MS - 1_000) },
    });
    const leaseCalls = await Promise.allSettled(Array.from({ length: 3 }, () =>
      partnerDb.$transaction(async tx => {
        const id = await reserveResearchLease(tx, {
          workspaceId: firstWorkspace, userId: member.id, maxConcurrent: 1,
        });
        await reserveResearchAttempt(tx, {
          workspaceId: firstWorkspace, userId: member.id, now: new Date("2026-11-15T12:00:00Z"),
        });
        return id;
      })));
    const successfulLeases = leaseCalls.filter(x => x.status === "fulfilled");
    assert.equal(successfulLeases.length, 1,
      "Only one in-flight request may enter when user's concurrency setting is one");
    assert.equal(leaseCalls.filter(x => x.status === "rejected" &&
      x.reason instanceof ResearchConcurrencyExceeded).length, 2);
    assert.equal((await partnerDb.researchDailyQuota.findUnique({
      where: { scopeKey_dayUtc: {
        scopeKey: "workspace-user:" + firstWorkspace + ":" + member.id,
        dayUtc: new Date("2026-11-15T00:00:00Z"),
      } },
    })).attempts, 1, "Rejected concurrency claims cannot charge daily quota");
    const leaseId = successfulLeases[0].value;
    assert.equal((await releaseResearchLease(partnerDb, leaseId, firstWorkspace, member.id)).count, 1);
    assert.equal((await releaseResearchLease(partnerDb, leaseId, firstWorkspace, member.id)).count, 0,
      "Release must be idempotent and owner-scoped");
    await assert.rejects(() => partnerDb.$transaction(tx => reserveResearchLease(tx, {
      workspaceId: firstWorkspace, userId: member.id, maxConcurrent: 1,
    })), ResearchPacingRequired,
    "A released lease still blocks immediate repeated provider dispatch");
    assert.equal((await partnerDb.researchRunLease.count({
      where: { workspaceId: firstWorkspace },
    })), 1, "Pacing rejection must not insert another lease");
    await elapsePacing(firstWorkspace);
    const reopenedLease = await partnerDb.$transaction(tx => reserveResearchLease(tx, {
      workspaceId: firstWorkspace, userId: member.id, maxConcurrent: 1,
    }));
    assert.equal((await releaseResearchLease(partnerDb, reopenedLease, firstWorkspace, member.id)).count, 1);
    // An expired provider lease must not allow another dispatch before pacing.
    await elapsePacing(firstWorkspace);
    const expiredLease = await partnerDb.$transaction(tx => reserveResearchLease(tx, {
      workspaceId: firstWorkspace, userId: member.id, maxConcurrent: 1,
    }));
    await partnerDb.researchRunLease.update({
      where: { id: expiredLease }, data: { expiresAt: new Date("2000-01-01T00:00:00Z") },
    });
    await assert.rejects(() => partnerDb.$transaction(tx => reserveResearchLease(tx, {
      workspaceId: firstWorkspace, userId: member.id, maxConcurrent: 1,
    })), ResearchPacingRequired, "Crash lease expiry must not reset provider pacing");
    await elapsePacing(firstWorkspace);
    const afterCrash = await partnerDb.$transaction(tx => reserveResearchLease(tx, {
      workspaceId: firstWorkspace, userId: member.id, maxConcurrent: 1,
    }));
    assert.equal((await releaseResearchLease(partnerDb, afterCrash, firstWorkspace, member.id)).count, 1);
    const otherUserIds = Array.from({ length: 5 }, (_, i) => "c" + String(i + 1).repeat(24));
    const workspaceClaims = [];
    for (const userId of otherUserIds) {
      await elapsePacing(secondWorkspace);
      workspaceClaims.push(await partnerDb.$transaction(tx => reserveResearchLease(tx, {
        workspaceId: secondWorkspace, userId, maxConcurrent: 3,
      })));
    }
    await assert.rejects(() => partnerDb.$transaction(tx => reserveResearchLease(tx, {
      workspaceId: secondWorkspace, userId: member.id, maxConcurrent: 3,
    })), ResearchConcurrencyExceeded, "Workspace aggregate active limit blocks a sixth claim");
    await Promise.all(workspaceClaims.map((id, i) =>
      releaseResearchLease(partnerDb, id, secondWorkspace, otherUserIds[i])));
    const privateLeadA = await partnerDb.candidate.create({ data: {
      workspaceId: firstWorkspace, name: "Private partner A", category: "COACHING",
      sourceUrl: "https://example.org/tenant-a",
    } });
    const privateLeadB = await partnerDb.candidate.create({ data: {
      workspaceId: secondWorkspace, name: "Private partner B", category: "COACHING",
      sourceUrl: "https://example.org/tenant-b",
    } });
    const ownListA = await call("/candidates?workspaceId=" + firstWorkspace,
      { headers: { cookie: partnerCookie } });
    assert.equal(ownListA.status, 200);
    const ownA = await ownListA.json();
    assert.deepEqual(ownA.map(row => row.id), [privateLeadA.id]);
    const ownListB = await call("/candidates?workspaceId=" + secondWorkspace,
      { headers: { cookie: partnerCookie } });
    assert.deepEqual((await ownListB.json()).map(row => row.id), [privateLeadB.id]);
    assert.equal((await call("/candidates?workspaceId=" + firstWorkspace, {
      headers: { cookie },
    })).status, 403, "Legacy admin may not impersonate workspace readers");
    assert.equal((await call("/candidates?workspaceId=not-a-cuid", {
      headers: { cookie: partnerCookie },
    })).status, 403);
    assert.equal((await call("/drafts?workspaceId=" + firstWorkspace, {
      headers: { cookie: partnerCookie },
    })).status, 200);
    assert.deepEqual(await (await call("/drafts?workspaceId=" + firstWorkspace, {
      headers: { cookie: partnerCookie },
    })).json(), []);
    // Candidate identifiers are tenant-scoped; legacy admin still has
    // unique identifiers within the NULL workspace segment.
    const identityFields = {
      name: "Shared professional", category: "COACHING",
      sourceUrl: "https://example.org/identity-check",
      emailNormalized: "tenancy-identity@example.org",
      discoveryKey: "e".repeat(64),
    };
    const scopedOne = await partnerDb.candidate.create({
      data: { ...identityFields, workspaceId: firstWorkspace },
    });
    const scopedTwo = await partnerDb.candidate.create({
      data: { ...identityFields, workspaceId: secondWorkspace },
    });
    assert.notEqual(scopedOne.id, scopedTwo.id,
      "Different workspaces may import the same public professional");
    const duplicateUrl = "/candidates/" + scopedOne.id + "/possible-duplicates";
    assert.equal((await call(duplicateUrl, {
      headers: { cookie: partnerCookie },
    })).status, 403, "Duplicate hints require explicit workspace selection");
    assert.equal((await call(duplicateUrl + "?workspaceId=" + secondWorkspace, {
      headers: { cookie: partnerCookie },
    })).status, 404, "A foreign candidate ID must not leak identity data");
    assert.equal((await call(duplicateUrl + "?workspaceId=" + firstWorkspace, {
      headers: { cookie },
    })).status, 403, "Legacy admin may not inspect partner identity hints");
    const isolatedHints = await call(duplicateUrl + "?workspaceId=" + firstWorkspace, {
      headers: { cookie: partnerCookie },
    });
    assert.equal(isolatedHints.status, 200);
    assert.deepEqual((await isolatedHints.json()).suggestions, [],
      "Matching email in another workspace is never a duplicate suggestion");
    const sameWorkspaceHint = await partnerDb.candidate.create({ data: {
      workspaceId: firstWorkspace, name: "Same profile, separate evidence",
      category: "COACHING", sourceUrl: "https://example.org/secondary",
      emailNormalized: "separate@example.org",
      expertProfileUrl: "https://example.org/shared-consultant",
    } });
    await partnerDb.candidate.update({ where: { id: scopedOne.id },
      data: { expertProfileUrl: "https://example.org/shared-consultant" },
    });
    const ownHints = await call(duplicateUrl + "?workspaceId=" + firstWorkspace, {
      headers: { cookie: partnerCookie },
    });
    assert.equal(ownHints.status, 200);
    const ownHintBody = await ownHints.json();
    assert.equal(ownHintBody.automaticallyMerged, false);
    assert.deepEqual(ownHintBody.suggestions.map(x => x.id), [sameWorkspaceHint.id],
      "Only verified same-workspace identities are eligible for duplicate hints");
    await partnerDb.candidate.delete({ where: { id: sameWorkspaceHint.id } });

    await assert.rejects(() => partnerDb.candidate.create({
      data: { ...identityFields, workspaceId: firstWorkspace },
    }), error => error?.code === "P2002",
    "Same-workspace duplicate must be rejected by PostgreSQL");
    const legacyFirst = await partnerDb.candidate.create({
      data: { ...identityFields, workspaceId: null },
    });
    assert.ok(legacyFirst.id);
    await assert.rejects(() => partnerDb.candidate.create({
      data: { ...identityFields, workspaceId: null },
    }), error => error?.code === "P2002",
    "Legacy admin NULL ownership retains identifier uniqueness");
    // Expert review stays on the existing endpoint, but must not cross
    // workspace/legacy admin boundaries even when candidate IDs are known.
    const scopedReviewUrl = "/candidates/" + scopedOne.id + "/expert-review";
    const scopedReviewBody = JSON.stringify({
      expertProfileUrl: "https://example.org/expert/verified",
      region: "US", onlineEnglish: true, profileReviewed: true,
    });
    assert.equal((await call(scopedReviewUrl + "?workspaceId=" + firstWorkspace, {
      method: "PATCH", headers: { cookie: partnerCookie, "content-type": "application/json" },
      body: scopedReviewBody,
    })).status, 403, "Expert review requires a valid Origin");
    assert.equal((await call(scopedReviewUrl, {
      method: "PATCH", headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: scopedReviewBody,
    })).status, 403, "Partner must select exact workspace");
    assert.equal((await call(scopedReviewUrl + "?workspaceId=" + secondWorkspace, {
      method: "PATCH", headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: scopedReviewBody,
    })).status, 404, "Foreign workspace candidate cannot be reviewed");
    assert.equal((await call(scopedReviewUrl + "?workspaceId=" + firstWorkspace, {
      method: "PATCH", headers: protectedHeaders, body: scopedReviewBody,
    })).status, 403, "Admin must not impersonate partner scope");
    assert.equal((await call(scopedReviewUrl, {
      method: "PATCH", headers: protectedHeaders, body: scopedReviewBody,
    })).status, 404, "Legacy admin cannot review partner-owned candidate");
    const scopedReview = await call(scopedReviewUrl + "?workspaceId=" + firstWorkspace, {
      method: "PATCH", headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: scopedReviewBody,
    });
    assert.equal(scopedReview.status, 200);
    assert.deepEqual(await scopedReview.json(), { status: 200, reviewed: true, changed: true });
    const reviewedScoped = await partnerDb.candidate.findUnique({ where: { id: scopedOne.id } });
    assert.equal(reviewedScoped.workspaceId, firstWorkspace);
    assert.equal(reviewedScoped.sourceUrl, identityFields.sourceUrl);
    assert.equal(reviewedScoped.profileReviewed, true);
    assert.equal((await call(scopedReviewUrl + "?workspaceId=" + firstWorkspace, {
      method: "PATCH", headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: scopedReviewBody,
    })).status, 200, "Expert review replay must be idempotent");
    assert.equal(await partnerDb.auditEvent.count({
      where: { action: "discovery.expert.reviewed", actorId: member.id, entityId: scopedOne.id },
    }), 1, "Idempotent review emits only one partner audit event");
    await partnerDb.candidate.deleteMany({
      where: { id: { in: [scopedOne.id, scopedTwo.id, legacyFirst.id] } },
    });
    // Start the independent partner-write test phase as a second client.
    smokeClientIp = "198.51.100.11";
    // Candidate create uses the exact same existing endpoint for admin and
    // Google users. Every partner write must select an active workspace.
    const manualCandidate = {
      name: "Independent coaching expert", category: "COACHING",
      email: "own-lead@example.org", sourceUrl: "https://example.org/expert-profile",
      onlineEnglish: false,
    };
    const submitCandidate = (headers, query = "", body = manualCandidate) =>
      call("/candidates" + query, { method: "POST",
        headers: { origin, "content-type": "application/json", ...headers },
        body: JSON.stringify(body) });
    assert.equal((await submitCandidate({ cookie: partnerCookie })).status, 403,
      "Google partner must explicitly select active workspace");
    assert.equal((await submitCandidate({ cookie: partnerCookie },
      "?workspaceId=cnonexistent123456789")).status, 403);
    assert.equal((await call("/candidates?workspaceId=" + firstWorkspace, {
      method: "POST", headers: { cookie: partnerCookie, "content-type": "application/json" },
      body: JSON.stringify(manualCandidate),
    })).status, 403, "CSRF protection applies to partner writes");
    assert.equal((await submitCandidate({ cookie: partnerCookie },
      "?workspaceId=" + firstWorkspace,
      { ...manualCandidate, workspaceId: secondWorkspace })).status, 400,
      "Untrusted ownership fields must be rejected");
    assert.equal((await submitCandidate({ cookie },
      "?workspaceId=" + firstWorkspace)).status, 403,
      "Legacy admin cannot write into partner workspace");
    const createFirst = await submitCandidate({ cookie: partnerCookie },
      "?workspaceId=" + firstWorkspace);
    assert.equal(createFirst.status, 201);
    const createdFirstId = (await createFirst.json()).id;
    const createdFirst = await partnerDb.candidate.findUnique({ where: { id: createdFirstId } });
    assert.equal(createdFirst.workspaceId, firstWorkspace);
    assert.equal(createdFirst.emailNormalized, "own-lead@example.org");
    assert.equal((await submitCandidate({ cookie: partnerCookie },
      "?workspaceId=" + firstWorkspace)).status, 409,
      "Duplicate email within one workspace is rejected");
    const createSecond = await submitCandidate({ cookie: partnerCookie },
      "?workspaceId=" + secondWorkspace);
    assert.equal(createSecond.status, 201,
      "Different workspaces can independently source the same professional");
    const createdSecondId = (await createSecond.json()).id;
    assert.equal((await partnerDb.candidate.findUnique({
      where: { id: createdSecondId },
    })).workspaceId, secondWorkspace);
    // Existing evidence endpoints must fence workspace identity as strictly as
    // candidate creation. No cross-tenant evidence or audit access is permitted.
    const evidencePath = "/candidates/" + createdFirstId + "/evidence";
    const evidenceBody = JSON.stringify({
      kind: "PROFILE", sourceUrl: "https://example.org/partner-evidence",
      note: "Public source to review",
    });
    assert.equal((await call(evidencePath, {
      headers: { cookie: partnerCookie },
    })).status, 403, "Workspace selection is mandatory for evidence reads");
    assert.equal((await call(evidencePath + "?workspaceId=" + secondWorkspace, {
      headers: { cookie: partnerCookie },
    })).status, 404, "Another workspace must not expose candidate evidence");
    assert.equal((await call(evidencePath + "?workspaceId=" + firstWorkspace, {
      headers: { cookie },
    })).status, 403, "Admin cannot impersonate workspace evidence reader");
    assert.equal((await call(evidencePath + "?workspaceId=" + firstWorkspace, {
      method: "POST", headers: { cookie: partnerCookie, "content-type": "application/json" },
      body: evidenceBody,
    })).status, 403, "Evidence writes require CSRF origin");
    assert.equal((await call(evidencePath + "?workspaceId=" + secondWorkspace, {
      method: "POST", headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: evidenceBody,
    })).status, 404, "Evidence cannot be written into a foreign candidate");
    const ownEvidence = await call(evidencePath + "?workspaceId=" + firstWorkspace, {
      method: "POST", headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: evidenceBody,
    });
    assert.equal(ownEvidence.status, 201);
    const ownEvidenceId = (await ownEvidence.json()).id;
    assert.equal((await call(evidencePath + "?workspaceId=" + firstWorkspace, {
      method: "POST", headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: evidenceBody,
    })).status, 200, "Idempotent evidence replay must not duplicate a source");
    const ownEvidenceList = await call(evidencePath + "?workspaceId=" + firstWorkspace, {
      headers: { cookie: partnerCookie },
    });
    assert.equal(ownEvidenceList.status, 200);
    assert.deepEqual((await ownEvidenceList.json()).map(item => item.id), [ownEvidenceId]);
    assert.equal((await partnerDb.candidateEvidence.findUnique({
      where: { id: ownEvidenceId },
    })).workspaceId, firstWorkspace);
    assert.equal(await partnerDb.auditEvent.count({
      where: { action: "candidate.evidence.added", entityId: createdFirstId, actorId: member.id },
    }), 1);
    await partnerDb.candidateEvidence.delete({ where: { id: ownEvidenceId } });
    const adminCreatedResponse = await submitCandidate({ cookie }, "");
    assert.equal(adminCreatedResponse.status, 201, "Legacy admin create remains working");
    const adminCreatedId = (await adminCreatedResponse.json()).id;
    assert.equal((await partnerDb.candidate.findUnique({
      where: { id: adminCreatedId },
    })).workspaceId, null);
    const isolationAudit = await partnerDb.auditEvent.findMany({
      where: { action: "candidate.created", entityId: { in: [createdFirstId, createdSecondId, adminCreatedId] } },
    });
    assert.equal(isolationAudit.length, 3);
    const partnerAudit = isolationAudit.find(a => a.entityId === createdFirstId);
    assert.equal(partnerAudit.actorId, member.id);
    assert.equal(partnerAudit.metadata.workspaceId, firstWorkspace);
    await partnerDb.candidate.deleteMany({
      where: { id: { in: [createdFirstId, createdSecondId, adminCreatedId] } },
    });
    // A partner can seed a human-reviewed profile without asking the server
    // to visit a directory or infer email/consent. Existing candidate API.
    const manualSeed = {
      manualSeed: true, name: " Ada Manual Expert ", category: "COACHING",
      sourceUrl: "https://professionalsus.com/profile/ada#public",
    };
    const seedPath = "?workspaceId=" + firstWorkspace;
    assert.equal((await submitCandidate({ cookie: partnerCookie }, "",
      manualSeed)).status, 403, "Manual leads require explicit workspace selection");
    assert.equal((await submitCandidate({ cookie }, "", manualSeed)).status, 403,
      "Legacy admin must not enter partner-only manual seeds");
    assert.equal((await submitCandidate({ cookie: partnerCookie }, seedPath,
      { ...manualSeed, email: "unverified@example.org" })).status, 400,
      "Manual lead cannot include unreviewed email or consent");
    assert.equal((await submitCandidate({ cookie: partnerCookie }, seedPath,
      { ...manualSeed, workspaceId: secondWorkspace })).status, 400,
      "Manual lead cannot override ownership");
    const seedCalls = await Promise.all(Array.from({ length: 3 }, () =>
      submitCandidate({ cookie: partnerCookie }, seedPath, manualSeed)));
    assert.deepEqual(seedCalls.map(x => x.status).sort(), [200, 200, 201],
      "Concurrent retries must create exactly one candidate");
    const receipts = await Promise.all(seedCalls.map(x => x.json()));
    assert.equal(new Set(receipts.map(x => x.id)).size, 1);
    assert.equal(receipts.filter(x => x.created).length, 1);
    const seededId = receipts[0].id;
    const seeded = await partnerDb.candidate.findUnique({ where: { id: seededId } });
    assert.equal(seeded.workspaceId, firstWorkspace);
    assert.equal(seeded.name, "Ada Manual Expert");
    assert.equal(seeded.sourceUrl, "https://professionalsus.com/profile/ada");
    assert.equal(seeded.status, "REVIEW_PENDING");
    assert.equal(seeded.email, null);
    assert.equal(seeded.contactReviewed, false);
    assert.equal(seeded.onlineEnglish, false);
    assert.equal(seeded.legalBasis, null);
    assert.equal(await partnerDb.auditEvent.count({ where: {
      action: "candidate.manual-seed.created", entityId: seededId,
    } }), 1, "Repeated submissions must not write duplicate audit events");
    const crossSeed = await submitCandidate({ cookie: partnerCookie },
      "?workspaceId=" + secondWorkspace, manualSeed);
    assert.equal(crossSeed.status, 201, "Different workspace remains isolated");
    const crossSeedId = (await crossSeed.json()).id;
    assert.notEqual(crossSeedId, seededId);
    await partnerDb.candidate.deleteMany({ where: {
      id: { in: [seededId, crossSeedId] },
    } });
    const legacyList = await call("/candidates", { headers: { cookie } });
    assert.equal(legacyList.status, 200);
    assert.equal((await legacyList.json()).some(row => row.id === privateLeadA.id), false,
      "Legacy admin must not see Google-workspace candidates");

    // Google users configure their own AI keys through the existing endpoint.
    // The admin key is never used as a fallback for a partner session.
    const ownSettings = await call("/ai-settings", { headers: { cookie: partnerCookie } });
    assert.equal(ownSettings.status, 200);
    assert.equal((await ownSettings.json()).keyConfigured, false);
    const keyPayload = JSON.stringify({
      provider: "gemini", model: "gemini-2.5-flash",
      apiKey: "partner-personal-api-key-for-ci",
    });
    assert.equal((await call("/ai-settings", { method: "PUT",
      headers: { cookie: partnerCookie, "content-type": "application/json" },
      body: keyPayload })).status, 403, "Partner key mutation requires CSRF origin");
    const savedOwn = await call("/ai-settings", { method: "PUT",
      headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: keyPayload });
    assert.equal(savedOwn.status, 200);
    // User-owned limits require the same verified partner BYOK identity;
    // mutation without Origin, an admin cookie, or valid bounds must fail.
    const defaultLimits = await call("/research-limits", { headers: { cookie: partnerCookie } });
    assert.equal(defaultLimits.status, 200);
    assert.deepEqual(await defaultLimits.json(), { dailyLimit: 2, maxCandidates: 10, maxConcurrent: 1 });
    const limitsBody = JSON.stringify({ dailyLimit: 4, maxCandidates: 5, maxConcurrent: 2 });
    assert.equal((await call("/research-limits", { method: "PUT",
      headers: { cookie: partnerCookie, "content-type": "application/json" },
      body: limitsBody })).status, 403, "Personal limit writes require Origin");
    assert.equal((await call("/research-limits", { method: "PUT",
      headers: protectedHeaders, body: limitsBody })).status, 403,
      "Legacy admin cannot set partner's research budget");
    assert.equal((await call("/research-limits", { method: "PUT",
      headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ dailyLimit: 1001, maxCandidates: 5, maxConcurrent: 2 }),
    })).status, 400, "A user cannot exceed the backend safety ceiling");
    const storedLimits = await call("/research-limits", { method: "PUT",
      headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: limitsBody });
    assert.equal(storedLimits.status, 200);
    assert.deepEqual(await storedLimits.json(), { dailyLimit: 4, maxCandidates: 5, maxConcurrent: 2 });
    assert.deepEqual(await (await call("/research-limits", {
      headers: { cookie: partnerCookie },
    })).json(), { dailyLimit: 4, maxCandidates: 5, maxConcurrent: 2 });
    assert.equal((await partnerDb.researchUserLimits.findUnique({
      where: { ownerId: member.id },
    })).dailyLimit, 4);
    // A preference update is serialized with the existing atomic quota tx.
    const { lockedResearchPreferences } = await import("../server/research-quota.js");
    for (let attempt = 0; attempt < 3; attempt++) {
      await partnerDb.$transaction(async tx => {
        const preferences = await lockedResearchPreferences(tx, member.id);
        assert.equal(preferences.dailyLimit, 4);
        assert.equal(preferences.maxCandidates, 5);
        assert.equal(preferences.maxConcurrent, 2);
        await reserveResearchAttempt(tx, { workspaceId: secondWorkspace,
          userId: member.id, now: quotaClock, dailyLimit: preferences.dailyLimit });
      });
    }
    await assert.rejects(() => partnerDb.$transaction(async tx => {
      const prefs = await lockedResearchPreferences(tx, member.id);
      await reserveResearchAttempt(tx, {
        workspaceId: secondWorkspace, userId: member.id,
        now: quotaClock, dailyLimit: prefs.dailyLimit,
      });
    }), ResearchQuotaExceeded);
    await partnerDb.researchUserLimits.update({ where: { ownerId: member.id },
      data: { dailyLimit: 1 } });
    await assert.rejects(() => partnerDb.$transaction(async tx => {
      const prefs = await lockedResearchPreferences(tx, member.id);
      await reserveResearchAttempt(tx, {
        workspaceId: secondWorkspace, userId: member.id,
        now: quotaClock, dailyLimit: prefs.dailyLimit,
      });
    }), ResearchQuotaExceeded, "Reducing a limit must not reset consumed quota");
    // Owner-wide monthly currency preference requires the partner BYOK session
    // and Origin. Its ledger scopes spending globally across all workspaces.
    assert.deepEqual(await (await call("/research-budget", {
      headers: { cookie: partnerCookie },
    })).json(), {
      monthlyLimitCents: null, currency: "USD", enforcedForPaidSearch: false,
      provider: "gemini", model: "gemini-2.5-flash",
      ...expectedDisabledGeminiPricing(),
      ledger: { monthUtc: new Date().toISOString().slice(0, 7) + "-01",
        reservedCents: 0, settledCents: 0, pendingReservations: 0,
        historicalTestExcludedCents: 0, effectiveSettledCents: 0,
        availableCents: null, billingSource: "application-estimate" },
      reconciliation: { staleAfterMinutes: 5, staleReservations: 0,
        oldestPendingAt: null, needsReview: false },
    });
    const budgetBody = JSON.stringify({ monthlyLimitCents: 500 });
    assert.equal((await call("/research-budget", { method: "PUT",
      headers: { cookie: partnerCookie, "content-type": "application/json" },
      body: budgetBody })).status, 403, "Monthly budget requires Origin");
    assert.equal((await call("/research-budget", { method: "PUT",
      headers: protectedHeaders, body: budgetBody })).status, 403,
      "Legacy admin cannot change partner budget");
    assert.equal((await call("/research-budget", { method: "PUT",
      headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ monthlyLimitCents: 101_000 }),
    })).status, 400, "Invalid monthly currency limit is rejected");
    const budgetSaved = await call("/research-budget", { method: "PUT",
      headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: budgetBody });
    assert.equal(budgetSaved.status, 200);
    assert.deepEqual(await budgetSaved.json(), {
      monthlyLimitCents: 500, currency: "USD", enforcedForPaidSearch: false,
      provider: "gemini", model: "gemini-2.5-flash",
      ...expectedDisabledGeminiPricing(),
      ledger: { monthUtc: new Date().toISOString().slice(0, 7) + "-01",
        reservedCents: 0, settledCents: 0, pendingReservations: 0,
        historicalTestExcludedCents: 0, effectiveSettledCents: 0,
        availableCents: 500, billingSource: "application-estimate" },
      reconciliation: { staleAfterMinutes: 5, staleReservations: 0,
        oldestPendingAt: null, needsReview: false },
    });
    // Check renewed Gemini's real-clock budget projection using a synthetic
    // key in the disposable DB. The research flag remains disabled.
    const renewedModel = "gemini-3-flash-preview";
    assert.equal((await call("/ai-settings", { method: "PUT",
      headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ provider: "gemini", model: renewedModel,
        apiKey: "partner-personal-api-key-for-ci" }) })).status, 200);
    const renewedReadiness = await call("/research-budget", { headers: { cookie: partnerCookie } });
    assert.equal(renewedReadiness.status, 200);
    const renewedBudget = await renewedReadiness.json();
    assert.equal(renewedBudget.model, renewedModel);
    assert.equal(renewedBudget.provider, "gemini");
    assert.equal(renewedBudget.enforcedForPaidSearch, false);
    const expectedRenewed = expectedDisabledGeminiPricing(renewedModel);
    assert.equal(renewedBudget.pricingStatus, expectedRenewed.pricingStatus);
    assert.equal(renewedBudget.worstCaseCents, expectedRenewed.worstCaseCents);
    // P2-01: an active dual-provider price must not authorize the legacy
    // native-search endpoint. Use a separate process so the existing disabled
    // route and real-clock readiness checks above retain their contracts.
    {
      const pricingOrigin = "http://127.0.0.1:4358";
      const pricingTime = Date.parse("2026-12-15T12:00:00Z");
      const pricingCookie = "pilot_partner_session=" +
        createPartnerSession(member.id, env.SESSION_SIGNING_KEY, pricingTime);
      const pricingChild = spawn(process.execPath,
        ["--import", "./scripts/google-data-smoke-mock.mjs", "server/index.js"], {
          env: { ...env, PORT: "4358", AI_AGENT_RESEARCH_ENABLED: "false",
            AI_WEB_RESEARCH_ENABLED: "true", PILOT_PRICING_SMOKE: "integration-only" },
          stdio: ["ignore", "pipe", "pipe"],
        });
      let pricingLogs = "";
      for (const stream of [pricingChild.stdout, pricingChild.stderr]) {
        stream.on("data", chunk => { pricingLogs += chunk.toString(); });
      }
      const pricingCall = (path, init = {}) => fetch(pricingOrigin + "/api" + path, {
        ...init, headers: { cookie: pricingCookie, origin: pricingOrigin,
          "content-type": "application/json", ...init.headers },
      });
      const snapshot = () => Promise.all([
        partnerDb.researchSpendReservation.findMany({ orderBy: { id: "asc" } }),
        partnerDb.researchSpendMonth.findMany({ orderBy: [{ ownerId: "asc" }, { monthUtc: "asc" }] }),
        partnerDb.researchDailyQuota.findMany({ orderBy: [{ scopeKey: "asc" }, { dayUtc: "asc" }] }),
        partnerDb.researchRunLease.findMany({ orderBy: { id: "asc" } }),
        partnerDb.auditEvent.findMany({ orderBy: { id: "asc" } }),
      ]);
      const setting = await partnerDb.aiSetting.findUniqueOrThrow({ where: { ownerId: member.id } });
      try {
        let ready = false;
        for (let attempt = 0; attempt < 70; attempt++) {
          if (pricingChild.exitCode !== null) break;
          try {
            if ((await pricingCall("/ready")).status === 200) { ready = true; break; }
          } catch {}
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        assert.equal(ready, true, "Enabled pricing smoke server must become ready");
        assert.ok(pricingLogs.includes("SMOKE_PRICING_CLOCK_ACTIVE"));
        // Positive control: the same runtime registry must expose an ACTIVE
        // dual tariff with sufficient owner budget, not an expired tariff.
        const readiness = await pricingCall("/research-budget");
        assert.equal(readiness.status, 200);
        const price = await readiness.json();
        assert.equal(price.provider, "gemini");
        assert.equal(price.model, renewedModel);
        assert.equal(price.pricingStatus, "READY");
        assert.equal(price.worstCaseCents, 3);
        assert.equal(price.enforcedForPaidSearch, true);
        assert.equal(price.ledger.monthUtc, "2026-12-01");
        assert.equal(price.ledger.availableCents, 500);
        const { decryptKey: decryptFixtureKey } = await import("../server/security.js");
        assert.equal(decryptFixtureKey(setting.encryptedApiKey, env.AI_ENCRYPTION_KEY),
          "partner-personal-api-key-for-ci");
        const before = await snapshot();
        const rejectNative = async () => {
          const response = await pricingCall("/discovery/ai-research?workspaceId=" + firstWorkspace, {
            method: "POST", body: JSON.stringify({
              query: "Find synthetic professional automation consultants", limit: 1,
            }),
          });
          assert.equal(response.status, 503);
          assert.deepEqual(await response.json(), {
            code: "RESEARCH_PRICING_UNAVAILABLE",
            error: "Paid research cannot run until pricing and monetary controls are approved",
          });
          assert.deepEqual(await snapshot(), before,
            "Rejected native route must not reserve money, quota, leases or write audit events");
          assert.equal(pricingLogs.includes("SMOKE_UNEXPECTED_AI_PROVIDER_DISPATCH"), false);
        };
        await rejectNative();
        // A corrupt ciphertext is a negative control for guard ordering:
        // reaching decryption first would instead return RESEARCH_KEY_UNAVAILABLE.
        await partnerDb.aiSetting.update({ where: { ownerId: member.id },
          data: { encryptedApiKey: "invalid-smoke-ciphertext" } });
        await rejectNative();
        console.log("P2-01 enabled HTTP native pricing regression passed: active dual tariff, valid/corrupt BYOK, pricing rejection before decryption, unchanged ledger/quota/lease/audit, zero dispatch");
      } finally {
        pricingChild.kill("SIGTERM");
        await new Promise(resolve => {
          if (pricingChild.exitCode !== null || pricingChild.signalCode !== null) return resolve();
          pricingChild.once("exit", resolve);
          setTimeout(() => { pricingChild.kill("SIGKILL"); resolve(); }, 3000).unref();
        });
        await partnerDb.aiSetting.update({ where: { ownerId: member.id },
          data: { encryptedApiKey: setting.encryptedApiKey } });
        assert.equal(pricingLogs.includes("SMOKE_UNEXPECTED_AI_PROVIDER_DISPATCH"), false,
          "Enabled pricing smoke must never attempt outbound AI transport");
      }
    }
    // Restore the existing smoke fixture's model for unrelated later checks.
    assert.equal((await call("/ai-settings", { method: "PUT",
      headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: keyPayload })).status, 200);
    const { reserveOwnerSpend, settleOwnerSpend, ResearchBudgetExceeded } =
      await import("../server/research-budget.js");
    const budgetClock = new Date("2026-11-14T10:00:00Z");
    const budgetMonth = new Date("2026-11-01T00:00:00Z");
    const r1 = "01dcc5e1-9e62-4f8a-83a7-3ea8363b9271";
    const r2 = "02dcc5e1-9e62-4f8a-83a7-3ea8363b9271";
    const r3 = "03dcc5e1-9e62-4f8a-83a7-3ea8363b9271";
    const concurrentSpend = await Promise.allSettled([
      partnerDb.$transaction(tx => reserveOwnerSpend(tx, {
        ownerId: member.id, workspaceId: firstWorkspace,
        reservationId: r1, worstCaseCents: 300, now: budgetClock,
      })),
      partnerDb.$transaction(tx => reserveOwnerSpend(tx, {
        ownerId: member.id, workspaceId: secondWorkspace,
        reservationId: r2, worstCaseCents: 300, now: budgetClock,
      })),
    ]);
    assert.equal(concurrentSpend.filter(x => x.status === "fulfilled").length, 1,
      "Global owner budget must cap parallel spending across workspaces");
    assert.equal(concurrentSpend.filter(x => x.status === "rejected" &&
      x.reason instanceof ResearchBudgetExceeded).length, 1);
    const winner = concurrentSpend[0].status === "fulfilled" ?
      { id: r1, workspaceId: firstWorkspace } :
      { id: r2, workspaceId: secondWorkspace };
    assert.equal((await partnerDb.researchSpendMonth.findUnique({ where: {
      ownerId_monthUtc: { ownerId: member.id, monthUtc: budgetMonth },
    } })).reservedCents, 300);
    assert.equal((await partnerDb.$transaction(tx => reserveOwnerSpend(tx, {
      ownerId: member.id, workspaceId: winner.workspaceId,
      reservationId: winner.id, worstCaseCents: 300, now: budgetClock,
    }))).id, winner.id, "Reservation replay is idempotent");
    const settlement = await partnerDb.$transaction(tx => settleOwnerSpend(tx, {
      ownerId: member.id, workspaceId: winner.workspaceId,
      reservationId: winner.id, actualCents: 250,
    }));
    assert.equal(settlement.chargedCents, 250);
    assert.equal((await partnerDb.$transaction(tx => settleOwnerSpend(tx, {
      ownerId: member.id, workspaceId: winner.workspaceId,
      reservationId: winner.id, actualCents: 250,
    }))).chargedCents, 250, "Settlement replay does not double-charge");
    await assert.rejects(() => partnerDb.$transaction(tx => settleOwnerSpend(tx, {
      ownerId: member.id, workspaceId: winner.workspaceId,
      reservationId: winner.id, actualCents: 200,
    })), TypeError, "Conflicting settlement must not change committed totals");
    const monthAfter = await partnerDb.researchSpendMonth.findUnique({ where: {
      ownerId_monthUtc: { ownerId: member.id, monthUtc: budgetMonth },
    } });
    assert.equal(monthAfter.reservedCents, 0);
    assert.equal(monthAfter.settledCents, 250);
    await partnerDb.$transaction(tx => reserveOwnerSpend(tx, {
      ownerId: member.id, workspaceId: secondWorkspace,
      reservationId: r3, worstCaseCents: 200, now: budgetClock,
    }));
    await partnerDb.$transaction(tx => settleOwnerSpend(tx, {
      ownerId: member.id, workspaceId: secondWorkspace,
      reservationId: r3, actualCents: null,
    }));
    const afterUnknown = await partnerDb.researchSpendMonth.findUnique({ where: {
      ownerId_monthUtc: { ownerId: member.id, monthUtc: budgetMonth },
    } });
    assert.equal(afterUnknown.settledCents, 450,
      "Unknown provider usage must settle conservatively at full reservation");
    assert.equal(afterUnknown.reservedCents, 0);
    // Snapshot must expose owner-scoped totals, not cross-user data or a
    // fabricated provider invoice. Historic fixture month differs from now.
    const { readOwnerBudgetSnapshot } = await import("../server/research-budget.js");
    const snapshot = await readOwnerBudgetSnapshot(partnerDb, member.id, budgetClock);
    assert.deepEqual(snapshot.ledger, {
      monthUtc: "2026-11-01", reservedCents: 0, settledCents: 450,
      historicalTestExcludedCents: 0, effectiveSettledCents: 450,
      pendingReservations: 0, availableCents: 50,
      billingSource: "application-estimate",
    });
    const otherOwner = await readOwnerBudgetSnapshot(partnerDb,
      "c" + "f".repeat(24), budgetClock);
    assert.equal(otherOwner.ledger.settledCents, 0);
    assert.equal(otherOwner.monthlyLimitCents, null);
    const staleId = "07dcc5e1-9e62-4f8a-83a7-3ea8363b9271";
    await partnerDb.$transaction(tx => reserveOwnerSpend(tx, {
      ownerId: member.id, workspaceId: firstWorkspace,
      reservationId: staleId, worstCaseCents: 25, now: budgetClock,
    }));
    const agedAt = new Date(Date.now() - 15 * 60_000);
    await partnerDb.researchSpendReservation.update({
      where: { id: staleId }, data: { createdAt: agedAt },
    });
    const aged = await readOwnerBudgetSnapshot(partnerDb, member.id);
    assert.equal(aged.reconciliation.staleReservations, 1);
    assert.equal(aged.reconciliation.needsReview, true);
    assert.equal(aged.reconciliation.oldestPendingAt, agedAt.toISOString());
    const adminOverview = await call("/admin/research-reconciliation", {
      headers: { cookie },
    });
    assert.equal(adminOverview.status, 200);
    const adminLedger = await adminOverview.json();
    assert.equal(adminLedger.staleReservations, 1);
    assert.equal(adminLedger.staleCents, 25);
    assert.deepEqual(adminLedger.alert, {
      requiresOperatorReview: true, severity: "warning", staleCount: 1,
      estimatedHeldCents: 25, oldestStaleAt: agedAt.toISOString(),
      currency: "USD", action: "investigate-with-provider-evidence",
    });
    assert.equal(adminLedger.needsReview, true);
    assert.equal(adminLedger.oldestStaleAt, agedAt.toISOString());
    assert.equal(JSON.stringify(adminLedger).includes(member.id), false,
      "Global diagnostics may not leak partner identity");
    assert.equal(JSON.stringify(adminLedger).includes(firstWorkspace), false,
      "Global diagnostics may not leak workspace identifiers");

    assert.equal((await readOwnerBudgetSnapshot(partnerDb,
      "c" + "f".repeat(24))).reconciliation.staleReservations, 0,
    "Stale reservation diagnostics must never cross owner scope");
    const previousMonth = await readOwnerBudgetSnapshot(partnerDb, member.id,
      new Date("2027-01-02T00:00:00Z"));
    assert.equal(previousMonth.ledger.pendingReservations, 0);
    assert.equal(previousMonth.reconciliation.staleReservations, 1,
      "Old unsettled reservations must remain visible across month rollover");
    // Concurrent operator checks must create exactly one durable alert.
    // A repeated check must never reset or duplicate an existing incident.
    const { enqueueResearchReconciliationAlert } =
      await import("../server/research-reconciliation-outbox.js");
    const concurrentAlerts = await Promise.all([
      enqueueResearchReconciliationAlert(partnerDb),
      enqueueResearchReconciliationAlert(partnerDb),
    ]);
    assert.equal(concurrentAlerts.filter(item => item.enqueued).length, 1,
      "Concurrent stale checks must enqueue exactly once");
    assert.equal(await partnerDb.researchReconciliationOutbox.count(), 1);
    const savedAlert = await partnerDb.researchReconciliationOutbox.findFirst();
    assert.equal(savedAlert.status, "PENDING");
    assert.equal(savedAlert.staleCount, 1);
    assert.equal(savedAlert.estimatedHeldCents, 25);
    assert.equal(savedAlert.dedupeKey.length, 64);
    assert.equal(savedAlert.dedupeKey.includes(staleId), false);
    assert.deepEqual(await enqueueResearchReconciliationAlert(partnerDb), {
      state: "requires_review", enqueued: false,
    });
    assert.equal(await partnerDb.researchReconciliationOutbox.count(), 1);
    // The delivery worker is a separate opt-in path. Mock Resend and verify
    // duplicate operator runs cannot send the same incident twice.
    const { dispatchResearchReconciliationAlert } =
      await import("../server/research-reconciliation-delivery.js");
    const deliveryConfig = {
      RESEARCH_ALERT_DELIVERY_ENABLED: "true",
      RESEND_API_KEY: "smoke-only",
      RESEARCH_ALERT_FROM: "SnapyCall Alerts <alerts@example.test>",
      RESEARCH_ALERT_TO: "operator@example.test",
    };
    const deliveries = [];
    const fakeResend = async (_url, options) => {
      deliveries.push({ key: options.headers["Idempotency-Key"],
        payload: JSON.parse(options.body) });
      return { ok: true, json: async () => ({ id: "test-mail-123" }) };
    };
    const dispatchResults = await Promise.all([
      dispatchResearchReconciliationAlert(partnerDb, deliveryConfig, fakeResend),
      dispatchResearchReconciliationAlert(partnerDb, deliveryConfig, fakeResend),
    ]);
    assert.equal(dispatchResults.filter(x => x.state === "sent").length, 1);
    assert.equal(deliveries.length, 1, "Concurrent alert dispatches must send once");
    assert.equal(deliveries[0].payload.to[0], "operator@example.test");
    assert.equal(deliveries[0].key,
      "snapycall-research-reconcile-" + savedAlert.dedupeKey);
    assert.equal((await partnerDb.researchReconciliationOutbox.findFirst()).status, "SENT");
    assert.deepEqual(await dispatchResearchReconciliationAlert(partnerDb,
      deliveryConfig, fakeResend), { state: "empty" });
    assert.equal(deliveries.length, 1, "Replayed dispatcher cannot resend");
    // Resolve the synthetic stale reservation; only explicit settlement changes money.
    await partnerDb.$transaction(tx => settleOwnerSpend(tx, {
      ownerId: member.id, workspaceId: firstWorkspace,
      reservationId: staleId, actualCents: null,
    }));
    assert.equal((await readOwnerBudgetSnapshot(partnerDb, member.id))
      .reconciliation.staleReservations, 0);
    assert.deepEqual(await enqueueResearchReconciliationAlert(partnerDb), {
      state: "clear", enqueued: false,
    });
    assert.equal(await partnerDb.researchReconciliationOutbox.count(), 1,
      "Cleared reservations must not generate another notification");
    await partnerDb.researchOwnerBudget.update({ where: { ownerId: member.id },
      data: { monthlyLimitCents: 100 } });
    await assert.rejects(() => partnerDb.$transaction(tx => reserveOwnerSpend(tx, {
      ownerId: member.id, workspaceId: firstWorkspace,
      reservationId: "04dcc5e1-9e62-4f8a-83a7-3ea8363b9271",
      worstCaseCents: 1, now: budgetClock,
    })), ResearchBudgetExceeded, "Lowering budget cannot erase spent amount");
    // Integration contract: the same transaction must claim an owner-wide
    // currency reservation and daily quota; a budget rejection must not leave
    // a lease, quota count or spend record behind. No provider call is made.
    const futureClock = new Date("2026-12-02T10:00:00Z");
    const futureDay = new Date("2026-12-02T00:00:00Z");
    const rejectedReservation = "05dcc5e1-9e62-4f8a-83a7-3ea8363b9271";
    // This independent budget-rollback smoke starts after the prior
    // workspace dispatch window. Keep its original assertion focused on
    // rollback rather than a deliberately enforced pacing rejection.
    await elapsePacing(firstWorkspace);
    const leasesBefore = await partnerDb.researchRunLease.count();
    await assert.rejects(() => partnerDb.$transaction(async tx => {
      const lease = await reserveResearchLease(tx, {
        workspaceId: firstWorkspace, userId: member.id, maxConcurrent: 1,
      });
      assert.ok(lease);
      await reserveOwnerSpend(tx, {
        ownerId: member.id, workspaceId: firstWorkspace,
        reservationId: rejectedReservation, worstCaseCents: 101,
        now: futureClock,
      });
      await reserveResearchAttempt(tx, {
        workspaceId: firstWorkspace, userId: member.id, now: futureClock,
      });
    }), ResearchBudgetExceeded, "No owner funds means zero research claims");
    assert.equal(await partnerDb.researchRunLease.count(), leasesBefore,
      "Currency denial rolls back the concurrency lease");
    assert.equal(await partnerDb.researchSpendReservation.count({
      where: { id: rejectedReservation },
    }), 0, "Rejected request must not persist a spend reservation");
    assert.equal(await partnerDb.researchDailyQuota.count({
      where: { dayUtc: futureDay, scopeKey: {
        in: ["workspace:" + firstWorkspace,
          "workspace-user:" + firstWorkspace + ":" + member.id],
      } },
    }), 0, "Currency denial must not consume either daily quota");

    // A bounded reservation is stored before the simulated chargeable call;
    // with unknown provider billing it settles conservatively at the maximum.
    const allowedReservation = "06dcc5e1-9e62-4f8a-83a7-3ea8363b9271";
    const allocated = await partnerDb.$transaction(async tx => {
      const leaseId = await reserveResearchLease(tx, {
        workspaceId: firstWorkspace, userId: member.id, maxConcurrent: 1,
      });
      await reserveOwnerSpend(tx, {
        ownerId: member.id, workspaceId: firstWorkspace,
        reservationId: allowedReservation, worstCaseCents: 80,
        now: futureClock,
      });
      const count = await reserveResearchAttempt(tx, {
        workspaceId: firstWorkspace, userId: member.id, now: futureClock,
      });
      return { leaseId, count };
    });
    assert.equal(allocated.count.remaining.userWorkspace, 1);
    assert.equal((await partnerDb.researchSpendReservation.findUnique({
      where: { id: allowedReservation },
    })).status, "RESERVED");
    await partnerDb.$transaction(tx => settleOwnerSpend(tx, {
      ownerId: member.id, workspaceId: firstWorkspace,
      reservationId: allowedReservation, actualCents: null,
    }));
    assert.equal((await partnerDb.researchSpendReservation.findUnique({
      where: { id: allowedReservation },
    })).chargedCents, 80);
    assert.equal((await releaseResearchLease(partnerDb, allocated.leaseId,
      firstWorkspace, member.id)).count, 1);
    const ownMetadata = await call("/ai-settings", { headers: { cookie: partnerCookie } });
    const metadataText = await ownMetadata.text();
    assert.equal(JSON.parse(metadataText).keyConfigured, true);
    assert.equal(metadataText.includes("partner-personal-api-key-for-ci"), false);
    const ownKeyRow = await partnerDb.aiSetting.findUnique({ where: { ownerId: member.id } });
    assert.ok(ownKeyRow);
    assert.notEqual(ownKeyRow.encryptedApiKey, "partner-personal-api-key-for-ci");
    const legacyAdminSettings = await call("/ai-settings", { headers: { cookie } });
    assert.equal((await legacyAdminSettings.json()).keyConfigured, false);
    const dualCookie = cookie + "; " + partnerCookie;
    const ambiguousCookies = await call("/ai-settings", {
      headers: { cookie: dualCookie },
    });
    assert.equal(ambiguousCookies.status, 409,
      "Concurrent admin and partner sessions must not fall back to admin AI key");
    assert.equal((await call("/admin/partners", { headers: { cookie: dualCookie } })).status, 409,
      "Dual cookies must not authorize any admin-only route");
    const adminStateResponse = await call("/session", { headers: { cookie: dualCookie } });
    const partnerStateResponse = await call("/partner/session", { headers: { cookie: dualCookie } });
    assert.equal(adminStateResponse.headers.get("cache-control"), "no-store");
    assert.equal(partnerStateResponse.headers.get("cache-control"), "no-store");
    const adminState = await adminStateResponse.json();
    const partnerState = await partnerStateResponse.json();
    assert.deepEqual(adminState, { authenticated: false, conflict: true });
    assert.deepEqual(partnerState, { authenticated: false, conflict: true });
    const adminSwitch = await call("/session", {
      method: "POST",
      headers: { cookie: partnerCookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD }),
    });
    assert.equal(adminSwitch.status, 200);
    const switchCookies = adminSwitch.headers.getSetCookie();
    assert.ok(switchCookies.some(entry => /^pilot_partner_session=;/.test(entry)),
      "Successful admin sign-in must revoke the partner browser cookie");
    assert.ok(switchCookies.some(entry => /^pilot_session=[^.]+\./.test(entry)),
      "Successful admin sign-in must issue a new admin session");
    // A failed Google identity check must not replace an existing admin
    // identity or set an unverified partner cookie.
    const rejectedStart = await call("/auth/google/start", {
      headers: { cookie }, redirect: "manual",
    });
    assert.equal(rejectedStart.status, 302);
    const rejectedOAuth = new URL(rejectedStart.headers.get("location"));
    const rejectedFlowCookie = rejectedStart.headers.getSetCookie()
      .find(entry => entry.startsWith("pilot_google_flow="))?.split(";")[0];
    assert.ok(rejectedFlowCookie);
    const rejectedCallback = await call("/auth/google/callback?state=" +
      encodeURIComponent(rejectedOAuth.searchParams.get("state")) + "&code=" +
      encodeURIComponent(rejectedOAuth.searchParams.get("nonce") + ":wrong-email"), {
      headers: { cookie: cookie + "; " + rejectedFlowCookie },
      redirect: "manual",
    });
    assert.equal(rejectedCallback.status, 403);
    assert.equal(rejectedCallback.headers.getSetCookie()
      .some(entry => entry.startsWith("pilot_session=") ||
        entry.startsWith("pilot_partner_session=")), false,
    "Failed invitation/OIDC verification must not mutate either session");

    // Exercise the real Google OIDC callback with the CI-only signed Google
    // mock, entering OAuth from a browser carrying a privileged admin cookie.
    // A valid invited Google account must replace, never inherit, admin access.
    const oauthStart = await call("/auth/google/start", {
      headers: { cookie }, redirect: "manual",
    });
    assert.equal(oauthStart.status, 302);
    const oauthUrl = new URL(oauthStart.headers.get("location"));
    const flowCookie = oauthStart.headers.getSetCookie()
      .find(entry => entry.startsWith("pilot_google_flow="))?.split(";")[0];
    assert.ok(flowCookie);
    assert.equal(oauthUrl.origin, "https://accounts.google.com");
    const callback = await call("/auth/google/callback?state=" +
      encodeURIComponent(oauthUrl.searchParams.get("state")) + "&code=" +
      encodeURIComponent(oauthUrl.searchParams.get("nonce") + ":good"), {
      headers: { cookie: cookie + "; " + flowCookie },
      redirect: "manual",
    });
    assert.equal(callback.status, 303, "Verified Google invitation should activate workspace");
    const callbackCookies = callback.headers.getSetCookie();
    assert.ok(callbackCookies.some(entry => /^pilot_session=;/.test(entry)),
      "Google callback must remove an existing admin cookie");
    const authenticatedPartner = callbackCookies.find(entry =>
      entry.startsWith("pilot_partner_session="))?.split(";")[0];
    assert.ok(authenticatedPartner);
    assert.equal((await call("/admin/partners", {
      headers: { cookie: authenticatedPartner },
    })).status, 401, "Google partner must never acquire legacy admin privileges");
    const identity = await (await call("/partner/session", {
      headers: { cookie: authenticatedPartner },
    })).json();
    assert.equal(identity.authenticated, true);
    assert.ok(identity.partners.some(workspace => workspace.id === firstWorkspace));




    assert.equal((await call("/partner/google/connections")).status, 401,
      "Unauthenticated callers cannot list Google connections");
    assert.equal((await call("/partner/google/connections", { headers: { cookie } })).status, 401,
      "Admin session cannot impersonate a partner");
    const googleList = await call("/partner/google/connections", { headers: { cookie: partnerCookie } });
    assert.equal(googleList.status, 200);
    assert.deepEqual(await googleList.json(), { connections: [], available: true });
    assert.equal((await call("/partner/google/connect/start?partnerId=" + firstWorkspace)).status, 401);

    // The mock is installed only in the disposable subprocess. The real
    // HTTP callback, RS256 verifier, PKCE flow and Prisma persistence run.
    async function beginGoogleConnection(workspaceId, partnerCookieValue) {
      const start = await call("/partner/google/connect/start?partnerId=" + workspaceId, {
        headers: { cookie: partnerCookieValue }, redirect: "manual",
      });
      assert.equal(start.status, 302);
      const location = new URL(start.headers.get("location"));
      assert.equal(location.origin, "https://accounts.google.com");
      const flowCookie = start.headers.get("set-cookie")?.split(";")[0];
      assert.ok(flowCookie?.startsWith("pilot_google_data_flow="));
      return { flowCookie, state: location.searchParams.get("state"),
        nonce: location.searchParams.get("nonce") };
    }

    async function completeGoogleConnection(flow, kind = "good") {
      return call("/partner/google/connect/callback?state=" + flow.state +
        "&code=" + flow.nonce + "%3A" + kind, {
        headers: { cookie: flow.flowCookie }, redirect: "manual",
      });
    }

    for (const kind of ["wrong-sub", "wrong-email"]) {
      const flow = await beginGoogleConnection(firstWorkspace, partnerCookie);
      const rejected = await completeGoogleConnection(flow, kind);
      assert.equal(rejected.status, 403, "Mismatched Google identity must not connect");
      assert.equal(await partnerDb.partnerGoogleConnection.count(), 0);
    }

    const grantedFlow = await beginGoogleConnection(firstWorkspace, partnerCookie);
    const granted = await completeGoogleConnection(grantedFlow);
    assert.equal(granted.status, 303, "Verified callback must persist connection");
    const stored = await partnerDb.partnerGoogleConnection.findUnique({
      where: { partnerId_userId: { partnerId: firstWorkspace, userId: member.id } },
    });
    assert.ok(stored);
    assert.equal(stored.googleSub, "google-test-sub");
    assert.notEqual(stored.encryptedRefreshToken, "fixture-refresh-token-secret-value");
    const { decryptKey } = await import("../server/security.js");
    assert.equal(decryptKey(stored.encryptedRefreshToken, env.AI_ENCRYPTION_KEY),
      "fixture-refresh-token-secret-value");
    const listed = await call("/partner/google/connections", { headers: { cookie: partnerCookie } });
    assert.equal(listed.status, 200);
    const listedBody = await listed.text();
    assert.equal(listedBody.includes("fixture-refresh-token-secret-value"), false);
    assert.equal(listedBody.includes(stored.encryptedRefreshToken), false);
    assert.deepEqual(JSON.parse(listedBody).connections.map(c => c.partnerId), [firstWorkspace]);
    // Gmail sending consent is separate from Forms/Sheets and never sends mail.
    assert.equal((await call("/partner/google/gmail")).status, 401);
    assert.equal((await call("/partner/google/gmail", { headers: { cookie } })).status,
      401, "Admin must not impersonate a Gmail account");
    assert.equal((await call("/partner/google/gmail/start?workspaceId=" + secondWorkspace,
      { headers: { cookie }, redirect: "manual" })).status, 401);
    assert.equal((await call("/partner/google/gmail/start?workspaceId=cnonexistent12345",
      { headers: { cookie: partnerCookie }, redirect: "manual" })).status, 403);
    const initialGmail = await call("/partner/google/gmail", { headers: { cookie: partnerCookie } });
    assert.deepEqual(await initialGmail.json(), {
      available: true, connected: false, email: "partner@example.org", sendingEnabled: false,
    });
    async function beginGmailConsent() {
      const start = await call("/partner/google/gmail/start?workspaceId=" + firstWorkspace,
        { headers: { cookie: partnerCookie }, redirect: "manual" });
      assert.equal(start.status, 302);
      const authUrl = new URL(start.headers.get("location"));
      const scopes = authUrl.searchParams.get("scope");
      assert.match(scopes, /https:\/\/www.googleapis.com\/auth\/gmail.send/);
      assert.equal(scopes.includes("forms.responses.readonly"), false);
      const flowCookie = start.headers.get("set-cookie")?.split(";")[0];
      assert.ok(flowCookie?.startsWith("pilot_google_gmail_flow="));
      return { flowCookie, state: authUrl.searchParams.get("state"),
        nonce: authUrl.searchParams.get("nonce") };
    }
    async function completeGmailConsent(flow, kind = "good") {
      return call("/partner/google/gmail/callback?state=" + flow.state +
        "&code=" + flow.nonce + "%3A" + kind,
        { headers: { cookie: flow.flowCookie }, redirect: "manual" });
    }
    const wrongGmail = await beginGmailConsent();
    assert.equal((await completeGmailConsent(wrongGmail, "wrong-sub")).status, 403);
    assert.equal(await partnerDb.partnerGmailConnection.count(), 0);
    const validGmail = await beginGmailConsent();
    assert.equal((await completeGmailConsent(validGmail)).status, 303);
    const gmailGrant = await partnerDb.partnerGmailConnection.findUnique({
      where: { userId: member.id },
    });
    assert.ok(gmailGrant);
    assert.equal(gmailGrant.googleSub, "google-test-sub");
    assert.equal(gmailGrant.scope.includes("gmail.send"), true);
    assert.equal(decryptKey(gmailGrant.encryptedRefreshToken, env.AI_ENCRYPTION_KEY),
      "fixture-refresh-token-secret-value");
    assert.equal(await partnerDb.partnerGoogleConnection.count(), 1,
      "Gmail grant must not mutate read-only Forms/Sheets connection");
    const gmailResponse = await call("/partner/google/gmail", { headers: { cookie: partnerCookie } });
    const gmailText = await gmailResponse.text();
    assert.equal(gmailText.includes("fixture-refresh-token-secret-value"), false);
    assert.equal(gmailText.includes(gmailGrant.encryptedRefreshToken), false);
    assert.equal(JSON.parse(gmailText).sendingEnabled, false);
    assert.equal(JSON.parse(gmailText).connected, true);


    // A separately invited user may access another workspace but not this
    // user's grant, including via guessed partner IDs.
    const outsiderInvite = await call(inviteUrl, { method: "POST", headers: protectedHeaders,
      body: JSON.stringify({ partnerId: secondWorkspace, email: "outsider@example.org" }) });
    assert.equal(outsiderInvite.status, 201);
    const outsider = await partnerDb.partnerUser.findUnique({
      where: { emailNormalized: "outsider@example.org" },
    });
    await partnerDb.partnerUser.update({ where: { id: outsider.id },
      data: { googleSub: "outsider-google-sub" } });
    const outsiderCookie = "pilot_partner_session=" +
      createPartnerSession(outsider.id, env.SESSION_SIGNING_KEY);
    {
      // Real enabled campaign creation with persisted v1 and v2 plans.
      // These are synthetic fixtures in the disposable CI database only.
      // Preserve all existing spend/quota/lease rows: earlier smoke phases
      // intentionally exercise their contracts, so compare exact snapshots.
      const previousSmokeIp = smokeClientIp;
      smokeClientIp = "198.51.100.40";
      const { planResearchCampaign, LEGACY_CAMPAIGN_PLAN_VERSION,
        CURRENT_CAMPAIGN_PLAN_VERSION } = await import("../server/research-campaign-planner.js");
      const { nextAdaptiveDiscoveryTask } = await import("../server/research-adaptive-discovery.js");
      const campaignRequest = { query: "Find synthetic AI automation consultants",
        targetCount: 100, idempotencyKey: randomUUID() };
      const ledgerSnapshot = () => Promise.all([
        partnerDb.researchSpendReservation.findMany({ orderBy: { id: "asc" } }),
        partnerDb.researchSpendMonth.findMany({ orderBy: [{ ownerId: "asc" }, { monthUtc: "asc" }] }),
        partnerDb.researchDailyQuota.findMany({ orderBy: [{ scopeKey: "asc" }, { dayUtc: "asc" }] }),
        partnerDb.researchRunLease.findMany({ orderBy: { id: "asc" } }),
      ]);
      const ledgerBefore = await ledgerSnapshot();
      const snapshotCampaign = id => partnerDb.researchCampaign.findUniqueOrThrow({
        where: { id }, include: { tasks: { orderBy: { taskIndex: "asc" } },
          approvedRun: true, fullRun: true },
      });
      const createPlan = (workspaceId, session, body) => call(
        "/research-campaigns?workspaceId=" + workspaceId, {
          method: "POST", headers: { cookie: session, origin, "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      const readCreation = async (response, status) => {
        assert.equal(response.status, status);
        const result = await response.json();
        assert.equal(result.providerCallsAuthorized, false);
        assert.equal(result.sendingEnabled, false);
        assert.equal(result.created, status === 201);
        return result;
      };
      const assertPersistedPlan = (snapshot, plan) => {
        assert.equal(snapshot.planVersion, plan.planVersion);
        assert.deepEqual(snapshot.tasks.map(t => ({
          index: t.taskIndex, key: t.taskKey, query: t.query,
          region: t.region, facet: t.facet, limit: t.resultLimit,
        })), plan.tasks);
      };

      const v2Created = await readCreation(await createPlan(firstWorkspace,
        partnerCookie, campaignRequest), 201);
      assert.equal(v2Created.plannedTasks, 24);
      const v2Before = await snapshotCampaign(v2Created.id);
      assert.equal(v2Before.planVersion, CURRENT_CAMPAIGN_PLAN_VERSION);
      assertPersistedPlan(v2Before, planResearchCampaign(campaignRequest));
      assert.equal(v2Before.approvedRun, null);
      assert.equal(v2Before.fullRun, null);
      const v2Replay = await readCreation(await createPlan(firstWorkspace,
        partnerCookie, campaignRequest), 200);
      assert.equal(v2Replay.id, v2Created.id);
      assert.equal(v2Replay.plannedTasks, 24);
      for (const changed of [{ query: campaignRequest.query + " changed" }, { targetCount: 20 }]) {
        assert.equal((await createPlan(firstWorkspace, partnerCookie,
          { ...campaignRequest, ...changed })).status, 409);
      }
      assert.equal((await createPlan(firstWorkspace, partnerCookie,
        { ...campaignRequest, planVersion: LEGACY_CAMPAIGN_PLAN_VERSION })).status, 400);

      const legacyRequest = { ...campaignRequest, idempotencyKey: randomUUID() };
      const legacyPlan = planResearchCampaign(legacyRequest, {
        planVersion: LEGACY_CAMPAIGN_PLAN_VERSION,
      });
      const legacyTasks = [...legacyPlan.tasks, nextAdaptiveDiscoveryTask({
        ...legacyRequest, planVersion: legacyPlan.planVersion,
      }, 24)];
      const approvalExpiry = new Date(Date.now() + 60_000);
      const legacyCampaign = await partnerDb.researchCampaign.create({ data: {
        workspaceId: secondWorkspace, ownerId: member.id,
        ...legacyRequest, planVersion: legacyPlan.planVersion, status: "PARTIAL",
        tasks: { create: legacyTasks.map(task => ({
          taskIndex: task.index, taskKey: task.key, query: task.query,
          region: task.region, facet: task.facet, resultLimit: task.limit,
          status: "CANCELLED",
        })) },
        approvedRun: { create: {
          workspaceId: secondWorkspace, ownerId: member.id,
          provider: "gemini", model: "gemini-3-flash-preview",
          priceVersion: "tavily-basic-gemini3-flash-preview-2026-12-01",
          worstCasePerCallCents: 3, maxTasks: 25, maxWorstCaseCents: 75,
          status: "COMPLETED", expiresAt: approvalExpiry,
        } },
        fullRun: { create: {
          workspaceId: secondWorkspace, ownerId: member.id,
          provider: "gemini", model: "gemini-3-flash-preview",
          priceVersion: "tavily-basic-gemini3-flash-preview-2026-12-01",
          targetQualifiedContacts: 100, maxDiscoveryCalls: 25, maxSourceCalls: 20,
          maxEmailInspectionPages: 250, maxDiscoveryWorstCaseCents: 75,
          maxSourceWorstCaseCents: 60, maxTotalWorstCaseCents: 135,
          publicInspectionAuthorized: true, status: "PARTIAL", expiresAt: approvalExpiry,
          lastCode: "SOURCE_ZERO_YIELD_EARLY_STOP",
        } },
      } });
      const legacyBefore = await snapshotCampaign(legacyCampaign.id);
      assertPersistedPlan(legacyBefore, { ...legacyPlan, tasks: legacyTasks });
      const legacyReplay = await readCreation(await createPlan(secondWorkspace,
        partnerCookie, legacyRequest), 200);
      assert.equal(legacyReplay.id, legacyCampaign.id);
      assert.equal(legacyReplay.plannedTasks, 25);
      for (const changed of [{ query: legacyRequest.query + " changed" }, { targetCount: 20 }]) {
        assert.equal((await createPlan(secondWorkspace, partnerCookie,
          { ...legacyRequest, ...changed })).status, 409);
      }
      const unknownRequest = { ...campaignRequest, idempotencyKey: randomUUID() };
      const unknown = await partnerDb.researchCampaign.create({ data: {
        workspaceId: secondWorkspace, ownerId: member.id, ...unknownRequest,
        planVersion: "unknown-fixture-version", status: "PARTIAL",
      } });
      const unknownBefore = await snapshotCampaign(unknown.id);
      assert.equal((await createPlan(secondWorkspace, partnerCookie, unknownRequest)).status, 409);

      // Same key is scoped to the owner AND workspace, not a global lookup.
      const otherWorkspace = await readCreation(await createPlan(secondWorkspace,
        partnerCookie, campaignRequest), 201);
      assert.notEqual(otherWorkspace.id, v2Created.id);
      const otherOwner = await readCreation(await createPlan(secondWorkspace,
        outsiderCookie, legacyRequest), 201);
      assert.notEqual(otherOwner.id, legacyCampaign.id);
      const otherOwnerSnapshot = await snapshotCampaign(otherOwner.id);
      assert.equal(otherOwnerSnapshot.ownerId, outsider.id);
      assert.equal(otherOwnerSnapshot.workspaceId, secondWorkspace);
      assertPersistedPlan(otherOwnerSnapshot, planResearchCampaign(legacyRequest));
      const otherWorkspaceSnapshot = await snapshotCampaign(otherWorkspace.id);
      assert.equal(otherWorkspaceSnapshot.ownerId, member.id);
      assert.equal(otherWorkspaceSnapshot.workspaceId, secondWorkspace);
      assert.equal((await createPlan(firstWorkspace, outsiderCookie, campaignRequest)).status, 403);
      assert.equal((await createPlan(firstWorkspace, cookie, campaignRequest)).status, 403);

      assert.deepEqual(await snapshotCampaign(v2Created.id), v2Before);
      assert.deepEqual(await snapshotCampaign(legacyCampaign.id), legacyBefore);
      assert.deepEqual(await snapshotCampaign(unknown.id), unknownBefore);
      assert.equal(await partnerDb.researchCampaign.count({ where: {
        workspaceId: firstWorkspace, ownerId: member.id, idempotencyKey: campaignRequest.idempotencyKey,
      } }), 1);
      assert.equal(await partnerDb.researchCampaign.count({ where: {
        workspaceId: secondWorkspace, ownerId: member.id, idempotencyKey: legacyRequest.idempotencyKey,
      } }), 1);

      // RD-05C: exercise the actual owner-scoped HTTP projection, not a
      // pricing reconstruction. All records below are synthetic CI fixtures.
      const costCampaign = await partnerDb.researchCampaign.create({ data: {
        workspaceId: firstWorkspace, ownerId: member.id,
        ...campaignRequest, idempotencyKey: randomUUID(), planVersion: CURRENT_CAMPAIGN_PLAN_VERSION,
        status: "PARTIAL",
      } });
      const costScope = { campaignId: costCampaign.id, workspaceId: firstWorkspace,
        ownerId: member.id, provider: "gemini", model: "gemini-3-flash-preview",
        priceVersion: "tavily-basic-gemini3-flash-preview-2026-12-01" };
      const costUrl = "/research-campaigns/" + costCampaign.id + "/approved-run?workspaceId=";
      const getCost = (workspaceId = firstWorkspace, session = partnerCookie) =>
        call(costUrl + workspaceId, { headers: { cookie: session } });
      const readCost = async () => {
        const response = await getCost();
        assert.equal(response.status, 200);
        return response.json();
      };
      await partnerDb.researchCampaignRun.create({ data: {
        ...costScope, worstCasePerCallCents: 3, maxTasks: 10, maxWorstCaseCents: 30,
        startedTasks: 10, committedWorstCaseCents: 30, status: "COMPLETED", expiresAt: approvalExpiry,
      } });
      const discoveryOnly = await readCost();
      assert.equal(discoveryOnly.run.committedWorstCaseCents, 30);
      assert.equal(discoveryOnly.fullRun, null);
      assert.equal(Object.hasOwn(discoveryOnly, "fullRunCost"), false);
      await partnerDb.researchFullRun.create({ data: {
        ...costScope, targetQualifiedContacts: 100, maxDiscoveryCalls: 10, maxSourceCalls: 20,
        maxEmailInspectionPages: 250, maxDiscoveryWorstCaseCents: 30,
        maxSourceWorstCaseCents: 60, maxTotalWorstCaseCents: 90,
        publicInspectionAuthorized: true, status: "SOURCE_PREPARE", expiresAt: approvalExpiry,
      } });
      const costExpected = sourceCommittedCents => ({
        discoveryCommittedCents: 30, sourceCommittedCents,
        totalCommittedCents: 30 + sourceCommittedCents, approvedMaximumCents: 90, complete: true,
      });
      assert.deepEqual((await readCost()).fullRunCost, costExpected(0));
      const firstSource = await partnerDb.researchPersonSourceApproval.create({ data: {
        ...costScope, worstCasePerCallCents: 3, maxCalls: 20, maxWorstCaseCents: 60,
        eligibleJobCount: 20, jobSnapshotHash: "a".repeat(64), publicInspectionAuthorized: true,
        startedCalls: 20, committedWorstCaseCents: 60, status: "COMPLETED", expiresAt: approvalExpiry,
      } });
      await partnerDb.researchFullRun.update({ where: { campaignId: costCampaign.id },
        data: { status: "PARTIAL", lastCode: "SOURCE_CONTINUATION_BUDGET_EXHAUSTED" } });
      assert.deepEqual((await readCost()).fullRunCost, costExpected(60));
      assert.equal((await getCost(secondWorkspace)).status, 404);
      assert.equal((await getCost(firstWorkspace, outsiderCookie)).status, 403);
      assert.equal((await getCost(firstWorkspace, cookie)).status, 403);
      assert.equal((await call(costUrl + firstWorkspace)).status, 401);
      // A single atomic writer changes both stage commitments. Concurrent
      // HTTP reads may see either committed version, never a mixed total.
      const changeCost = (discoveryCents, sourceCents) => partnerDb.$transaction([
        partnerDb.researchCampaignRun.update({ where: { campaignId: costCampaign.id },
          data: { committedWorstCaseCents: discoveryCents, startedTasks: discoveryCents / 3 } }),
        partnerDb.researchPersonSourceApproval.update({ where: { id: firstSource.id },
          data: { committedWorstCaseCents: sourceCents, startedCalls: sourceCents / 3 } }),
      ]);
      for (let i = 0; i < 3; i++) {
        const alternate = i % 2 === 0;
        const [read] = await Promise.all([readCost(), changeCost(alternate ? 27 : 30, alternate ? 57 : 60)]);
        assert.equal(read.fullRunCost.complete, true);
        assert.ok([84, 90].includes(read.fullRunCost.totalCommittedCents));
        assert.equal(read.fullRunCost.discoveryCommittedCents - read.fullRunCost.sourceCommittedCents, -30);
      }
      await changeCost(30, 60);
      await partnerDb.researchPersonSourceApproval.update({ where: { id: firstSource.id },
        data: { committedWorstCaseCents: 61 } });
      const invalid = (await readCost()).fullRunCost;
      assert.equal(invalid.complete, false);
      assert.equal(invalid.totalCommittedCents, null);

      await changeCost(30, 60);
      // Exercise the real endpoint at the complete supported cycle boundary.
      const { MAX_SOURCE_CYCLES } = await import("../server/research-person-source-cycles.js");
      await partnerDb.researchPersonSourceApproval.update({ where: { id: firstSource.id },
        data: { startedCalls: 1, committedWorstCaseCents: 3 } });
      await partnerDb.researchPersonSourceCycle.createMany({ data:
        Array.from({ length: MAX_SOURCE_CYCLES }, (_, i) => ({
          ...costScope, cycleIndex: i + 1, worstCasePerCallCents: 3,
          maxCalls: 1, maxWorstCaseCents: 3, eligibleJobCount: 1,
          jobSnapshotHash: "b".repeat(64), status: "COMPLETED",
          startedCalls: 1, committedWorstCaseCents: 3, expiresAt: approvalExpiry,
        })),
      });
      const maxCycles = await readCost();
      assert.deepEqual(maxCycles.fullRunCost, costExpected(33));
      assert.equal(maxCycles.stageProgress.SOURCE_RUNNING.cyclesCreated, MAX_SOURCE_CYCLES);
      assert.equal(maxCycles.stageProgress.SOURCE_RUNNING.completed, MAX_SOURCE_CYCLES + 1);
      console.log("RD-05C HTTP projection regression passed: legacy, pre-source, Run 3, all ten cycles, concurrent snapshots, invalid counters and auth boundaries");

      assert.deepEqual(await ledgerSnapshot(), ledgerBefore, "Planning and progress reads cannot reserve money, quota or leases");
      assert.equal(logs.includes("SMOKE_UNEXPECTED_AI_PROVIDER_DISPATCH"), false);
      console.log("RD-04 HTTP campaign idempotency regression passed: v2 create/replay, v1 replay, conflicts, tenant isolation, immutable tasks/approvals, zero provider dispatch and ledger changes");
      smokeClientIp = previousSmokeIp;
    }
    const outsiderGmail = await call("/partner/google/gmail", { headers: { cookie: outsiderCookie } });
    assert.equal((await outsiderGmail.json()).connected, false);
    assert.equal((await call("/partner/google/gmail", {
      method: "DELETE", headers: { cookie: outsiderCookie, origin },
    })).status, 200);
    assert.equal(await partnerDb.partnerGmailConnection.count(), 1,
      "Another Google account cannot delete the owner's Gmail grant");
    assert.equal((await call("/partner/google/gmail", {
      method: "DELETE", headers: { cookie: partnerCookie },
    })).status, 403, "Gmail disconnect requires a CSRF origin");
    assert.equal((await call("/partner/google/gmail", {
      method: "DELETE", headers: { cookie: partnerCookie, origin },
    })).status, 200);
    assert.equal(await partnerDb.partnerGmailConnection.count(), 0);
    assert.equal(await partnerDb.partnerGoogleConnection.count(), 1,
      "Disconnecting Gmail must not disconnect Forms/Sheets");

    const outsiderSettings = await call("/ai-settings", { headers: { cookie: outsiderCookie } });
    assert.equal((await outsiderSettings.json()).keyConfigured, false,
      "Distinct Google users never inherit another user's AI key");
    assert.equal((await call("/ai-settings", { method: "DELETE", headers: {
      cookie: outsiderCookie, origin,
    } })).status, 200);
    assert.equal((await (await call("/ai-settings", { headers: { cookie: partnerCookie } })).json()).keyConfigured,
      true, "Outsider deletion must not affect another user");
    assert.equal((await call("/ai-settings", { method: "DELETE", headers: {
      cookie: partnerCookie, origin,
    } })).status, 200);
    assert.equal(await partnerDb.aiSetting.count({ where: { ownerId: member.id } }), 0);


    assert.equal((await call("/candidates?workspaceId=" + firstWorkspace, {
      headers: { cookie: outsiderCookie },
    })).status, 403, "Outsider cannot read a different workspace");
    const outsiderOwn = await call("/candidates?workspaceId=" + secondWorkspace,
      { headers: { cookie: outsiderCookie } });
    assert.equal(outsiderOwn.status, 200);
    assert.deepEqual((await outsiderOwn.json()).map(row => row.id), [privateLeadB.id]);

    const outsiderList = await call("/partner/google/connections", {
      headers: { cookie: outsiderCookie },
    });
    assert.deepEqual((await outsiderList.json()).connections, []);
    assert.equal((await call("/partner/google/connect/start?partnerId=" + firstWorkspace,
      { headers: { cookie: outsiderCookie }, redirect: "manual" })).status, 403);
    assert.equal((await call("/partner/google/connections/" + firstWorkspace, {
      method: "DELETE", headers: { cookie: outsiderCookie, origin },
    })).status, 403);
    assert.equal(await partnerDb.partnerGoogleConnection.count(), 1);

    assert.equal((await call("/partner/google/connections/" + firstWorkspace, {
      method: "DELETE", headers: { cookie: partnerCookie },
    })).status, 403, "Disconnect requires CSRF origin");
    assert.equal((await call("/partner/google/connections/" + firstWorkspace, {
      method: "DELETE", headers: { cookie: partnerCookie, origin },
    })).status, 200);
    assert.equal((await call("/partner/google/connections/" + firstWorkspace, {
      method: "DELETE", headers: { cookie: partnerCookie, origin },
    })).status, 200, "Disconnect is idempotent");
    assert.equal(await partnerDb.partnerGoogleConnection.count(), 0);

    // Continue from a third simulated proxy client for revocation and review.
    smokeClientIp = "198.51.100.12";
    // Concurrent membership revocation cannot commit between authorization
    // and an authorized candidate write. The row lock must be held until the
    // candidate transaction commits, not just until the membership SELECT.
    const { lockActiveWorkspaceMembership } = await import("../server/workspace-access.js");
    let releaseMemberLock;
    let lockAcquired;
    const memberLockAcquired = new Promise(resolve => { lockAcquired = resolve; });
    const memberLockRelease = new Promise(resolve => { releaseMemberLock = resolve; });
    const lockedWrite = partnerDb.$transaction(async tx => {
      assert.equal(await lockActiveWorkspaceMembership(tx, {
        userId: member.id, workspaceId: secondWorkspace,
      }), true);
      lockAcquired();
      await memberLockRelease;
      await tx.candidate.create({ data: {
        workspaceId: secondWorkspace,
        name: "Authorized before revoke", category: "COACHING",
        sourceUrl: "https://example.org/pre-revoke",
      } });
    });
    await memberLockAcquired;
    let revokeCommitted = false;
    const revocation = partnerDb.partnerMembership.update({
      where: { partnerId_userId: { partnerId: secondWorkspace, userId: member.id } },
      data: { revokedAt: new Date() },
    }).then(result => { revokeCommitted = true; return result; });
    try {
      // A real concurrent UPDATE must block on the membership row lock.
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(revokeCommitted, false,
        "Revocation must wait for the in-flight authorized write transaction");
    } finally {
      releaseMemberLock();
    }
    await lockedWrite;
    await revocation;
    assert.equal(revokeCommitted, true);
    assert.equal((await submitCandidate({ cookie: partnerCookie },
      "?workspaceId=" + secondWorkspace, {
        ...manualCandidate, email: "post-revoke@example.org",
      })).status, 403,
      "New candidate writes are forbidden after revocation commits");

    // Membership may be revoked while consent is underway; a valid signed
    // Google response cannot recreate its authorization after revocation.
    const revokedFlow = await beginGoogleConnection(firstWorkspace, partnerCookie);
    // A prior Forms/Sheets refresh grant must be erased when workspace access
    // is revoked; the Google account's unrelated Gmail consent stays separate.
    const { encryptKey } = await import("../server/security.js");
    await partnerDb.partnerGoogleConnection.create({ data: {
      partnerId: firstWorkspace, userId: member.id, googleSub: "google-test-sub",
      encryptedRefreshToken: encryptKey("ci-only-refresh-token", env.AI_ENCRYPTION_KEY),
      scope: "https://www.googleapis.com/auth/spreadsheets.readonly",
    } });
    const revokeUrl = "/admin/partners/memberships/" + firstMembership.id;
    assert.equal((await call(revokeUrl, { method: "DELETE",
      headers: { origin, cookie: partnerCookie } })).status, 401,
      "Google partner may never revoke workspace membership");
    assert.equal((await call(revokeUrl, { method: "DELETE",
      headers: { cookie } })).status, 403, "Admin revoke requires same-origin CSRF");
    assert.equal((await call("/admin/partners/memberships/invalid", {
      method: "DELETE", headers: protectedHeaders })).status, 400);
    assert.equal((await call("/admin/partners/memberships/" + "c" + "x".repeat(24), {
      method: "DELETE", headers: protectedHeaders })).status, 404);
    const firstRevoke = await call(revokeUrl, {
      method: "DELETE", headers: protectedHeaders,
    });
    assert.equal(firstRevoke.status, 200);
    const revokedCostCampaign = await partnerDb.researchCampaign.findFirst({
      where: { workspaceId: firstWorkspace, ownerId: member.id, fullRun: { isNot: null } },
      select: { id: true },
    });
    assert.ok(revokedCostCampaign);
    assert.equal((await call("/research-campaigns/" + revokedCostCampaign.id +
      "/approved-run?workspaceId=" + firstWorkspace, { headers: { cookie: partnerCookie } })).status, 401,
      "The existing partner session contract rejects a user with no active memberships");
    assert.deepEqual(await firstRevoke.json(), {
      revoked: true, workspaceId: firstWorkspace, changed: true,
    });
    const secondRevoke = await call(revokeUrl, {
      method: "DELETE", headers: protectedHeaders,
    });
    assert.equal(secondRevoke.status, 200);
    assert.deepEqual(await secondRevoke.json(), {
      revoked: true, workspaceId: firstWorkspace, changed: false,
    });
    assert.equal(await partnerDb.partnerMembership.count({
      where: { id: firstMembership.id, revokedAt: { not: null } },
    }), 1, "Revocation preserves the membership row and audit history");
    assert.equal(await partnerDb.auditEvent.count({
      where: { action: "partner.membership.revoked", entityId: firstMembership.id },
    }), 1, "Idempotent revocation emits exactly one audit event");
    assert.equal(await partnerDb.partnerGoogleConnection.count({
      where: { partnerId: firstWorkspace, userId: member.id },
    }), 0, "Revocation must delete workspace-scoped Google refresh credentials");
    assert.equal((await completeGoogleConnection(revokedFlow)).status, 403);
    assert.equal(await partnerDb.partnerGoogleConnection.count(), 0);

    assert.equal((await call(inviteUrl, { method: "POST",
      headers: { origin, cookie: partnerCookie, "content-type": "application/json" },
      body: JSON.stringify({ partnerName: "Attack", email: "new@example.org" }) })).status, 401);
    await partnerDb.partnerMembership.updateMany({ where: { userId: member.id },
      data: { revokedAt: new Date() } });
    assert.equal((await call(inviteUrl, { method: "POST", headers: protectedHeaders,
      body: JSON.stringify({ partnerId: secondWorkspace, email: "partner@example.org" }) })).status, 409,
      "A revoked membership must not reactivate through retry");
    const revoked = await call("/partner/session", { headers: { cookie: partnerCookie } });
    assert.deepEqual(await revoked.json(), { authenticated: false },
      "Membership revocation must take effect immediately");
  } finally {
    await partnerDb.$disconnect();
  }

  // The evidence ledger appends only once and never upgrades qualification.
  const evidenceDb = new (await import("@prisma/client")).PrismaClient();
  try {
    const lead = await evidenceDb.candidate.findFirst({
      where: { discoveryKey: "c".repeat(64) },
    });
    assert.ok(lead);
    const url = "/candidates/" + lead.id + "/evidence";
    assert.equal((await call(url)).status, 401);
    assert.equal((await call(url, { method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ kind: "PROFILE", sourceUrl: "https://example.org/author" }) })).status, 403);
    const item = { kind: "ARTICLE", sourceUrl: "https://example.org/posts/1?utm_source=test",
      note: "Article source only; not proof of services" };
    const created = await call(url, { method: "POST", headers: protectedHeaders,
      body: JSON.stringify(item) });
    assert.equal(created.status, 201, "Evidence creation: " + await created.text());
    const replay = await call(url, { method: "POST", headers: protectedHeaders,
      body: JSON.stringify({ ...item, sourceUrl: "https://example.org/posts/1" }) });
    assert.equal(replay.status, 200);
    const saved = await call(url, { headers: { cookie } });
    assert.equal(saved.status, 200);
    const evidences = await saved.json();
    assert.equal(evidences.length, 1);
    assert.equal(evidences[0].kind, "ARTICLE");
    assert.equal(evidences[0].normalizedUrl, "https://example.org/posts/1");
    assert.equal(await evidenceDb.auditEvent.count({
      where: { entityId: lead.id, action: "candidate.evidence.added" },
    }), 1);
    const suggestions = await call("/candidates/" + lead.id + "/possible-duplicates", { headers: { cookie } });
    assert.equal(suggestions.status, 200);
    assert.deepEqual((await suggestions.json()).suggestions, []);
    // Historical candidate profiles may be HTTP under the existing contract.
    // Identity hints must not reject an otherwise readable legacy record.
    const legacyHttp = await evidenceDb.candidate.create({ data: {
      name: "Legacy HTTP Profile", category: "COACHING",
      sourceUrl: "https://example.org/articles/legacy",
      expertProfileUrl: "http://legacy.example.org/expert",
      onlineEnglish: false,
    } });
    const legacyHints = await call("/candidates/" + legacyHttp.id + "/possible-duplicates",
      { headers: { cookie } });
    assert.equal(legacyHints.status, 200, "Legacy HTTP profile must not yield 400");
    assert.deepEqual((await legacyHints.json()).suggestions, []);
    const untouched = await evidenceDb.candidate.findUnique({ where: { id: lead.id } });
    assert.equal(untouched.profileReviewed, true);
    assert.equal(untouched.sourceUrl, "https://example.org/articles/automation");
    assert.equal((await call("/candidates/" + lead.id + "/draft", {
      method: "POST", headers: protectedHeaders,
    })).status, 409);
  } finally {
    await evidenceDb.$disconnect();
  }

  const saving = await call("/ai-settings", { method: "PUT", headers: protectedHeaders,
    body: JSON.stringify({ provider: "gemini", model: "gemini-2.5-flash", apiKey: "test-only-provider-secret-value" }),
  });
  assert.equal(saving.status, 200);
  const config = await call("/ai-settings", { headers: { cookie } });
  assert.equal(config.status, 200);
  const configText = await config.text();
  assert.equal(configText.includes("test-only-provider-secret-value"), false);
  assert.equal(JSON.parse(configText).keyConfigured, true);

  const candidate = await call("/candidates", { method: "POST", headers: protectedHeaders,
    body: JSON.stringify({ name: "Sample Candidate", category: "COACHING",
      sourceUrl: "https://example.org/sample", onlineEnglish: true, region: "US" }),
  });
  assert.equal(candidate.status, 201, "Candidate write: " + await candidate.text());
  const list = await call("/candidates", { headers: { cookie } });
  assert.equal(list.status, 200);
  const listed = await list.json();
  const manual = listed.find(item => item.name === "Sample Candidate");
  assert.ok(manual);
  assert.equal(manual.qualification.score, null);
  assert.equal(manual.qualification.stage, "QUALIFIED");
  assert.equal(manual.outreach.canDraft, false);
  assert.equal((await call("/candidates/" + manual.id + "/draft", {
    method: "POST", headers: protectedHeaders,
  })).status, 409, "Legacy manual record must meet contact review gate");
  assert.equal((await call("/send", { method: "POST", headers: protectedHeaders })).status, 404);
  assert.equal(logs.includes("SMOKE_UNEXPECTED_AI_PROVIDER_DISPATCH"), false,
    "No AI provider transport may be attempted during HTTP smoke");
  console.log("HTTP integration smoke passed: auth, CSRF, encrypted key storage, candidates, no sending");
} finally {
  server.kill("SIGTERM");
  await new Promise(resolve => {
    if (server.exitCode !== null) return resolve();
    server.once("exit", resolve);
    setTimeout(() => { server.kill("SIGKILL"); resolve(); }, 3000).unref();
  });
}
