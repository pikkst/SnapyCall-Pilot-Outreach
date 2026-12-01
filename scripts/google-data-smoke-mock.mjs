// This fixture runs only in the disposable PostgreSQL HTTP smoke subprocess.
// It replaces Google's HTTP responses, not production OAuth verification.
import { generateKeyPairSync, sign } from "node:crypto";

if (!process.env.DATABASE_URL?.includes("localhost:5432/pilot_test") ||
    process.env.PILOT_GOOGLE_MOCK !== "integration-only") {
  throw new Error("Google mock must never run outside the disposable CI smoke");
}

// Only the isolated enabled-negative HTTP subprocess receives a fixed clock.
// Keep the original smoke's real-time and disabled-feature behavior intact.
const pricingSmoke = process.env.PILOT_PRICING_SMOKE === "integration-only";
if (pricingSmoke) {
  const disposable = value => {
    try {
      const url = new URL(value);
      return ["postgresql:", "postgres:"].includes(url.protocol) &&
        url.hostname === "localhost" && url.port === "5432" &&
        url.pathname === "/pilot_test" && !url.search && !url.hash;
    } catch { return false; }
  };
  if (!disposable(process.env.DATABASE_URL) ||
      !disposable(process.env.DIRECT_URL ?? process.env.DATABASE_URL) ||
      process.env.PORT !== "4358" ||
      process.env.AI_WEB_RESEARCH_ENABLED !== "true" ||
      ["AI_AGENT_RESEARCH_ENABLED", "AI_AGENT_EXECUTOR_ENABLED",
        "AI_AGENT_AUTORUN_ENABLED", "AI_GEMINI3_SINGLE_TEST_ENABLED",
        "AI_FULL_RUN_ENABLED", "AI_PERSON_SOURCE_APPROVAL_ENABLED",
        "AI_PERSON_SOURCE_EXECUTOR_ENABLED", "AI_GROUNDING_RESOLUTION_ENABLED",
        "AI_EMAIL_TRIAGE_ENABLED", "AI_CONTACT_BATCH_ENABLED",
        "AI_PUBLIC_CONTACT_INSPECTION_ENABLED"].some(flag => process.env[flag] !== "false")) {
    throw new Error("Enabled pricing mock requires isolated negative-only CI configuration");
  }
  const { mock } = await import("node:test");
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-15T12:00:00Z") });
  console.log("SMOKE_PRICING_CLOCK_ACTIVE");
}

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "smoke-google-jwks",
  use: "sig", alg: "RS256" };
const realFetch = globalThis.fetch;

function issueIdToken(nonce, kind) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: "https://accounts.google.com",
    aud: process.env.GOOGLE_CLIENT_ID,
    sub: kind === "wrong-sub" ? "different-google-identity" : "google-test-sub",
    email: kind === "wrong-email" ? "intruder@example.org" : "partner@example.org",
    email_verified: true,
    nonce, iat: now, exp: now + 3600,
  };
  const head = Buffer.from(JSON.stringify({ alg: "RS256", kid: jwk.kid })).toString("base64url");
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const unsigned = head + "." + body;
  return unsigned + "." + sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url");
}

globalThis.fetch = async (url, options) => {
  const target = String(url);
  // All current AI research transports use fetch. Fail closed, even if
  // application code catches the exception; the parent asserts the marker.
  const host = new URL(target).hostname;
  if (pricingSmoke || ["api.tavily.com", "generativelanguage.googleapis.com",
    "api.openai.com", "api.anthropic.com"].includes(host)) {
    console.error("SMOKE_UNEXPECTED_AI_PROVIDER_DISPATCH");
    throw new Error("AI provider dispatch forbidden in disposable HTTP smoke");
  }
  if (target === "https://api.resend.com/emails") {
    const key = options?.headers?.["Idempotency-Key"];
    const payload = JSON.parse(options.body);
    if (!/^snapycall-invite-c[a-z0-9]+-\d+$/.test(key ?? "") ||
        !payload.subject.includes("Invitation") ||
        !Array.isArray(payload.to) || !payload.to.length ||
        options.headers.authorization !== "Bearer " + process.env.RESEND_API_KEY) {
      return Response.json({ error: "invalid_email_request" }, { status: 400 });
    }
    return Response.json({ id: "fixture-email-" + key });
  }
  if (target === "https://www.googleapis.com/oauth2/v3/certs") {
    return Response.json({ keys: [jwk] });
  }
  if (target === "https://oauth2.googleapis.com/token") {
    const params = new URLSearchParams(options?.body);
    if (params.get("grant_type") !== "authorization_code" ||
        params.get("code_verifier")?.length !== 43 ||
        params.get("client_id") !== process.env.GOOGLE_CLIENT_ID ||
        params.get("client_secret") !== process.env.GOOGLE_CLIENT_SECRET) {
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    const [nonce, kind] = (params.get("code") ?? "").split(":");
    if (!/^[a-zA-Z0-9_-]{43}$/.test(nonce ?? "")) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    const isGmail = params.get("redirect_uri") === process.env.GOOGLE_GMAIL_REDIRECT_URI;
    return Response.json({
      id_token: issueIdToken(nonce, kind),
      refresh_token: "fixture-refresh-token-secret-value",
      scope: [
        "openid",
        "https://www.googleapis.com/auth/userinfo.email",
        ...(isGmail
          ? ["https://www.googleapis.com/auth/gmail.send"]
          : ["https://www.googleapis.com/auth/forms.responses.readonly",
            "https://www.googleapis.com/auth/spreadsheets.readonly"]),
      ].join(" "),
      token_type: "Bearer", expires_in: 3600,
    });
  }
  return realFetch(url, options);
};
