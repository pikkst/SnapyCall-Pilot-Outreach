import test from "node:test";
import assert from "node:assert/strict";
import { assertAuditFixtureUrls } from "./helpers/audit-postgres-target.js";

const env = { AI98_TEST_POSTGRES: "isolated-ci", DATABASE_URL: "postgresql://test:test@localhost:5432/snapycall_ci?schema=public", DIRECT_URL: "postgresql://test:test@localhost:5432/snapycall_ci?schema=public", AUDIT_DATABASE_URL: "postgresql://audit_reader:test@localhost:5432/snapycall_ci?schema=public" };
test("audit fixture target rejects remote, mismatched, and unapproved database URLs", () => {
  assert.doesNotThrow(() => assertAuditFixtureUrls(env));
  for (const [key, value] of [["AI98_TEST_POSTGRES", "production"], ["DATABASE_URL", env.DATABASE_URL.replace("localhost", "example.invalid")], ["DIRECT_URL", env.DIRECT_URL.replace("5432", "5433")], ["AUDIT_DATABASE_URL", env.AUDIT_DATABASE_URL.replace("snapycall_ci", "production")], ["AUDIT_DATABASE_URL", env.DATABASE_URL]]) {
    assert.throws(() => assertAuditFixtureUrls({ ...env, [key]: value }));
  }
});
