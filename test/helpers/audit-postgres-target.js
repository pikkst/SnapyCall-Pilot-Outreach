import assert from "node:assert/strict";

// The canonical workflow supplies both connections to its own loopback service.
// Reject arbitrary hosts, database names and users before any fixture write.
export function assertAuditFixtureUrls(env = process.env) {
  assert.equal(env.AI98_TEST_POSTGRES, "isolated-ci");
  const writer = new URL(env.DATABASE_URL);
  const direct = new URL(env.DIRECT_URL);
  const reader = new URL(env.AUDIT_DATABASE_URL);
  for (const url of [writer, direct, reader]) {
    assert.equal(url.protocol, "postgresql:");
    assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
    assert.equal(url.pathname, "/snapycall_ci");
    assert.equal(url.search, "?schema=public");
    assert.equal(url.port, writer.port);
    assert.equal(url.hostname, writer.hostname);
  }
  const restricted = env.AI98_RESTRICTED_TRANSACTION_TEST === "isolated-ci";
  if (env.AI98_RESTRICTED_TRANSACTION_TEST) {
    assert.equal(env.AI98_RESTRICTED_TRANSACTION_TEST, "isolated-ci");
    assert.equal(env.GITHUB_ACTIONS, "true");
  }
  assert.equal(writer.username, restricted ? "ai98_migration_owner" : "test");
  assert.equal(direct.username, writer.username);
  assert.equal(reader.username, "audit_reader");
}

export async function verifyAuditFixtureConnections(writer, reader) {
  assertAuditFixtureUrls();
  const identity = client => client.$queryRaw`SELECT current_database() AS database, current_user AS role, inet_server_addr()::text AS host, inet_server_port() AS port`;
  const [[w], [r]] = await Promise.all([identity(writer), identity(reader)]);
  assert.equal(w.database, "snapycall_ci");
  assert.equal(r.database, w.database);
  assert.equal(w.role, process.env.AI98_RESTRICTED_TRANSACTION_TEST === "isolated-ci"
    ? "ai98_migration_owner" : "test");
  assert.equal(r.role, "audit_reader");
  assert.ok(w.host);
  assert.equal(r.host, w.host);
  assert.equal(r.port, w.port);
}
