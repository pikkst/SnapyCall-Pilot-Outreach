// AI99 Phase 3a — the contract layer has no side effects at all.
//
// Phase 3a authorizes no live registry access, no transport, no persistence,
// no provider execution and no sending. This test proves that structurally
// rather than by review: it reads every module of the layer and asserts that
// nothing in it can reach the network, the filesystem, a database, a provider
// adapter or a campaign.
//
// It is deliberately a source scan. A module that imported `node:https` only
// on a branch nobody takes would still be a module that can reach the network,
// and a reviewer would have to find that branch.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const B2B_DIR = fileURLToPath(new URL("../server/b2b/", import.meta.url));

function b2bModules() {
  return readdirSync(B2B_DIR)
    .filter(name => name.endsWith(".ts"))
    .sort()
    .map(name => ({ name, source: readFileSync(path.join(B2B_DIR, name), "utf8") }));
}

/** Code lines only: a prohibition named in a comment is documentation. */
function codeLines(source) {
  return source
    .split("\n")
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith("//") && !line.startsWith("*") &&
      !line.startsWith("/*") && !line.startsWith("*/"));
}

test("AI99 #3a offline: the layer is a known, closed set of modules", () => {
  const names = b2bModules().map(entry => entry.name);
  assert.deepEqual(names, [
    "b2b-mailbox-class.ts",
    "b2b-organization-jsonld.ts",
    "b2b-role-evidence.ts",
    "registry-adapter.ts",
    "registry-canonical.ts",
    "registry-capability-catalogue.ts",
    "registry-capability.ts",
    "registry-ct-dataset.ts",
    "registry-ct-discovery.ts",
    "registry-ct-fixture-capability.ts",
    "registry-ct-parse.ts",
    "registry-ct-query.ts",
    "registry-field.ts",
    "registry-identity-mapping.ts",
    "registry-identity.ts",
    "registry-jurisdiction.ts",
    "registry-observation.ts",
    "registry-organization-qualification.ts",
    // The query fold on its own, with no digest and so no node:crypto, which is
    // what lets the browser import the same definition of "the same query"
    // instead of growing a second one that could disagree with this layer.
    "registry-organization-query-text.ts",
    // AI99 B2B workspace. The company-name query contract: what a partner typed
    // decides which index rows a bounded run retrieves, so it is a contract,
    // and it is pure because it only ever reads a string it is handed.
    "registry-organization-query.ts",
    "registry-parse-ee-open-data.ts",
    "registry-person-role.ts",
    "registry-record.ts",
    // Phase 3b-B. In the PURE layer on purpose: it projects a payload a caller
    // already holds. The transport that fetches one lives outside this layer,
    // so the scans above keep their meaning.
    "registry-sec-edgar.ts",
    // The free-text fold alone, with no digest and so no node:crypto, which is
    // what lets the browser import the same definition of "comparable text".
    // registry-canonical.ts re-exports it, so every existing caller is unchanged.
    "registry-text.ts",
    "registry-us-state-catalogue.ts",
  ]);
  assert.ok(names.length > 0);
});

test("AI99 #3a offline: no module can reach the network or the filesystem", () => {
  // node:crypto is the one runtime import the layer needs, for SHA-256.
  const allowedNodeImports = new Set(["node:crypto"]);
  for (const { name, source } of b2bModules()) {
    for (const line of codeLines(source)) {
      const nodeImport = /from\s+"(node:[a-z/_]+)"/.exec(line);
      if (nodeImport) {
        assert.ok(
          allowedNodeImports.has(nodeImport[1]),
          `${name} must not import ${nodeImport[1]}`,
        );
      }
      // Every other import must be a sibling module of this same layer.
      const anyImport = /from\s+"([^"]+)"/.exec(line);
      if (anyImport && !anyImport[1].startsWith("node:")) {
        assert.match(
          anyImport[1], /^\.\/[a-z0-9-]+\.ts$/,
          `${name} must only import its own layer, not ${anyImport[1]}`,
        );
      }
      for (const forbidden of [
        "fetch(", "XMLHttpRequest", "require(", "import(",
        "readFile", "writeFile", "readdir", "createReadStream", "openSync",
        "execSync", "spawn", "process.env",
      ]) {
        assert.equal(
          line.includes(forbidden), false,
          `${name} must not use ${forbidden}: ${line}`,
        );
      }
    }
  }
});

test("AI99 #3a offline: no module touches a database, provider or campaign", () => {
  // The names of the things Phase 3a is explicitly held back from. A match on
  // any of them in code would mean this layer had grown a runtime edge.
  const forbidden = [
    "prisma", "@prisma/client", "postgres", "database_url", "migration",
    "research-provider", "provider-adapter", "openai", "gemini", "anthropic",
    "campaign", "sendgrid", "nodemailer", "outreach", "smtp",
    "express", "router", "req.", "res.", "axios", "undici", "puppeteer",
    "robots.txt", "http://", "https://api.",
  ];
  for (const { name, source } of b2bModules()) {
    for (const line of codeLines(source)) {
      const lowered = line.toLowerCase();
      for (const term of forbidden) {
        assert.equal(
          lowered.includes(term), false,
          `${name} must not reference ${term}: ${line}`,
        );
      }
    }
  }
});

test("AI99 #3a offline: importing every module performs no observable work", async () => {
  // Importing the whole layer, including the fifty-state catalogue, must not
  // throw and must not need any environment, credential or connection. The
  // catalogue's own completeness assertion runs at import time, so a broken
  // state list would fail here.
  const modules = [];
  for (const { name } of b2bModules()) {
    modules.push(await import(`../server/b2b/${name}`));
  }
  assert.equal(modules.length, 26);
  for (const module of modules) {
    assert.equal(typeof module, "object");
  }
});
