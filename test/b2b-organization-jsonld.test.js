// AI99 Phase 3a slice 8 — Organization JSON-LD extraction and the named-mailbox
// gate, against labeled synthetic fixtures.
//
// FIXTURE PROVENANCE: see test/fixtures/b2b/README.md. Every fixture was written
// by hand; nothing was downloaded, scraped or derived from a real site.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  MAX_HTML_BYTES,
  MAX_JSONLD_BLOCKS,
  ORGANIZATION_TYPES,
  extractOrganizationJsonLd,
  gateNamedMailbox,
  jsonLdBlocks,
  organizationLevelMailboxes,
} from "../server/b2b/b2b-organization-jsonld.ts";

const fixture = name =>
  readFileSync(fileURLToPath(new URL(`./fixtures/b2b/${name}`, import.meta.url)), "utf8");

const reasons = result => result.rejections.map(entry => entry.code);
const person = (organization, name) =>
  organization.people.find(entry => entry.name === name) ?? null;

test("AI99 #3a slice8: a positive fixture yields the organization and its named people", () => {
  const result = extractOrganizationJsonLd(fixture("organization-positive.html"));
  assert.equal(result.organizations.length, 1);
  const organization = result.organizations[0];
  assert.equal(organization.name, "Fixture Organization OÜ");
  assert.equal(organization.declaredUrl, "https://fixture-organization.example.invalid");
  assert.deepEqual([...organization.types], ["Organization"]);

  // Organization-level mailboxes are kept, classified, and separate.
  assert.deepEqual(
    organization.mailboxes.map(mailbox => [mailbox.localPart, mailbox.mailboxClass]),
    [["info", "GENERIC_ORGANIZATION"], ["sales", "DEPARTMENT"]],
  );
  assert.equal(organizationLevelMailboxes(organization).length, 2);

  // People with explicit name, verbatim title and mailbox.
  const procurement = person(organization, "Fixture Ostujuht");
  assert.equal(procurement.jobTitle, "Head of Procurement");
  assert.equal(procurement.mailbox.address, "fixture.ostujuht@fixture-organization.example.invalid");
  assert.equal(procurement.mailbox.mailboxClass, "CANDIDATE_NAMED");
  assert.equal(procurement.affiliationProperty, "employee");
  // A `mailto:` prefix is stripped, and a bare address is accepted.
  assert.equal(
    person(organization, "Fixture Turundusjuht").mailbox.address,
    "f.turundusjuht@fixture-organization.example.invalid",
  );
  // A founder named without a mailbox is still extracted, with none.
  assert.equal(person(organization, "Fixture Asutaja").mailbox, null);
  assert.equal(person(organization, "Fixture Asutaja").affiliationProperty, "founder");
});

test("AI99 #3a slice8: a declared url or sameAs never corroborates a host", () => {
  const result = extractOrganizationJsonLd(fixture("organization-cross-host.html"));
  const organization = result.organizations[0];
  // The document declares a different host and a directory profile. Both are
  // recorded as claims; neither is treated as the organization's host.
  assert.equal(organization.declaredUrl, "https://other-fixture-host.example.invalid");
  assert.deepEqual([...organization.declaredSameAs], [
    "https://directory.example.invalid/fixture-group",
  ]);
  // The caller's corroborated host is the only one that decides the gate.
  const verdict = gateNamedMailbox({
    person: person(organization, "Fixture Osakonnajuht"),
    organizationHost: "fixture-group.example.invalid",
    documentHost: "fixture-group.example.invalid",
  });
  assert.equal(verdict.outcome, "REVIEW_REQUIRED");
  assert.equal(verdict.reasonCode, "MAILBOX_DOMAIN_DIFFERS_FROM_ORGANIZATION_HOST");
  assert.equal(verdict.mailboxDomainMatchesOrganizationHost, false);
  // An unusable address is reported and the person carries no mailbox.
  assert.equal(person(organization, "Fixture Katkine").mailbox, null);
  assert.ok(reasons(result).includes("PERSON_MAILBOX_UNUSABLE"));
});

test("AI99 #3a slice8: department and role-alias mailboxes are rejected by the gate", () => {
  const result = extractOrganizationJsonLd(fixture("organization-department-mailboxes.html"));
  const organization = result.organizations[0];
  assert.deepEqual([...organization.types], ["Organization", "NGO"]);
  const host = "fixture-association.example.invalid";

  const cases = [
    ["Fixture Juhataja", "ROLE_ALIAS", "ROLE_ALIAS_MAILBOX"],
    ["Fixture Mueguijuht", "DEPARTMENT", "DEPARTMENT_MAILBOX"],
    ["Fixture Sekretar", "DEPARTMENT", "DEPARTMENT_MAILBOX"],
  ];
  for (const [name, mailboxClass, reasonCode] of cases) {
    const verdict = gateNamedMailbox({
      person: person(organization, name), organizationHost: host, documentHost: host,
    });
    assert.equal(verdict.outcome, "REJECTED", `${name} must be rejected`);
    assert.equal(verdict.mailboxClass, mailboxClass);
    assert.equal(verdict.reasonCode, reasonCode);
  }
  // `ceo@` is the tempting case and is still not a named person.
  assert.equal(person(organization, "Fixture Juhataja").mailbox.localPart, "ceo");
  // The organization's own mailboxes are retained separately, never as people.
  assert.deepEqual(
    organizationLevelMailboxes(organization).map(mailbox => mailbox.mailboxClass),
    ["DEPARTMENT", "GENERIC_ORGANIZATION"],
  );
});

test("AI99 #3a slice8: a shared mailbox and a namesake are both refused", () => {
  const result = extractOrganizationJsonLd(fixture("organization-ambiguous.html"));
  const organization = result.organizations[0];
  const codes = reasons(result);

  // Two people on one mailbox: the association is ambiguous, so neither is kept.
  assert.ok(codes.includes("PERSON_MAILBOX_SHARED"));
  assert.equal(person(organization, "Fixture Esimene"), null);
  assert.equal(person(organization, "Fixture Teine"), null);
  assert.equal(
    organization.people.some(entry => entry.mailbox?.localPart === "shared.inbox"),
    false,
  );

  // One name, two different mailboxes and titles: namesake or conflict.
  assert.ok(codes.includes("PERSON_NAME_CONFLICT"));
  assert.equal(person(organization, "Fixture Kolmas"), null);

  // A Person node with no name is reported and dropped.
  assert.ok(codes.includes("PERSON_WITHOUT_NAME"));
  assert.equal(organization.people.length, 0);
});

test("AI99 #3a slice8: hidden, mistyped and malformed blocks are not read", () => {
  const result = extractOrganizationJsonLd(fixture("organization-hidden-and-malformed.html"));
  // Exactly one organization: the @graph one. The commented-out block, the
  // application/json block and the plain script are all ignored.
  assert.equal(result.organizations.length, 1);
  const organization = result.organizations[0];
  assert.equal(organization.name, "Fixture Network OÜ");
  assert.ok(reasons(result).includes("BLOCK_NOT_JSON"));

  const everyName = result.organizations.flatMap(entry => entry.people.map(p => p.name));
  for (const smuggled of ["Fixture Peidetud", "Fixture Vale", "Fixture Skript"]) {
    assert.equal(everyName.includes(smuggled), false, `${smuggled} must not be extracted`);
  }
  for (const name of ["Commented Out OÜ", "Wrong Media Type OÜ"]) {
    assert.equal(
      result.organizations.some(entry => entry.name === name), false,
      `${name} must not be extracted`,
    );
  }
  // The real block's person is extracted and qualifies on its own host.
  const verdict = gateNamedMailbox({
    person: person(organization, "Fixture Juht"),
    organizationHost: "fixture-network.example.invalid",
    documentHost: "fixture-network.example.invalid",
  });
  assert.equal(verdict.outcome, "QUALIFIED");
});

test("AI99 #3a slice8: only ld+json script bodies are collected", () => {
  const html = fixture("organization-hidden-and-malformed.html");
  const { blocks } = jsonLdBlocks(html);
  // The malformed block and the @graph block; nothing else.
  assert.equal(blocks.length, 2);
  for (const block of blocks) {
    assert.equal(block.includes("Fixture Skript"), false);
    assert.equal(block.includes("Wrong Media Type"), false);
    assert.equal(block.includes("Commented Out"), false);
  }
});

test("AI99 #3a slice8: a page with no Organization node yields nothing, not an error", () => {
  // A directory member profile is a Person page. Extracting the individual as
  // an organizational prospect is explicitly out of scope, and there is no
  // Organization node here to attach anyone to.
  const result = extractOrganizationJsonLd(fixture("no-organization.html"));
  assert.deepEqual(result.organizations, []);
  assert.deepEqual(result.rejections, []);
});

test("AI99 #3a slice8: the gate requires the organization's own host", () => {
  const organization = extractOrganizationJsonLd(fixture("organization-positive.html")).organizations[0];
  const target = person(organization, "Fixture Ostujuht");
  const host = "fixture-organization.example.invalid";

  assert.equal(
    gateNamedMailbox({ person: target, organizationHost: host, documentHost: host }).outcome,
    "QUALIFIED",
  );
  // The www/apex pair of one site is the same site.
  assert.equal(
    gateNamedMailbox({ person: target, organizationHost: host, documentHost: `www.${host}` }).outcome,
    "QUALIFIED",
  );
  // A directory, aggregator or look-alike host is rejected outright.
  for (const documentHost of [
    "directory.example.invalid",
    "fixture-organization.example.invalid.evil.invalid",
    "mail.fixture-organization.example.invalid",
    "not a host",
    null,
  ]) {
    const verdict = gateNamedMailbox({ person: target, organizationHost: host, documentHost });
    assert.equal(verdict.outcome, "REJECTED", `${String(documentHost)} must be rejected`);
    assert.equal(verdict.reasonCode, "SOURCE_NOT_ORGANIZATION_HOST");
  }
  // A person with no mailbox and a missing person are both rejected, by reason.
  assert.equal(
    gateNamedMailbox({
      person: person(organization, "Fixture Asutaja"), organizationHost: host, documentHost: host,
    }).reasonCode,
    "NO_MAILBOX_ON_PAGE",
  );
  assert.equal(
    gateNamedMailbox({ person: null, organizationHost: host, documentHost: host }).reasonCode,
    "NO_PERSON_NAME",
  );
});

test("AI99 #3a slice8: the organization type vocabulary covers non-company forms", () => {
  // The approved scope includes associations, portals, training organizations
  // and networks as organizational prospects.
  for (const type of ["Organization", "NGO", "EducationalOrganization", "ResearchOrganization"]) {
    assert.ok(ORGANIZATION_TYPES.includes(type), `${type} must be in scope`);
  }
  // A Person is never an organization.
  assert.equal(ORGANIZATION_TYPES.includes("Person"), false);
});

test("AI99 #3a slice8: oversized and malformed documents fail closed", () => {
  const oversized = "x".repeat(MAX_HTML_BYTES + 1);
  assert.deepEqual(extractOrganizationJsonLd(oversized).organizations, []);
  assert.deepEqual(reasons(extractOrganizationJsonLd(oversized)), ["BLOCK_TOO_LARGE"]);
  for (const input of [null, undefined, 42, {}]) {
    assert.deepEqual(extractOrganizationJsonLd(input).organizations, []);
  }
  // No JSON-LD at all is simply nothing.
  assert.deepEqual(extractOrganizationJsonLd("<html><body>No data</body></html>").organizations, []);

  // Too many blocks are bounded rather than followed.
  const manyBlocks = new Array(MAX_JSONLD_BLOCKS + 5).fill(
    '<script type="application/ld+json">{"@type":"Organization","name":"Fixture OÜ"}</script>',
  ).join("\n");
  const result = extractOrganizationJsonLd(manyBlocks);
  assert.equal(result.organizations.length, MAX_JSONLD_BLOCKS);
  assert.ok(reasons(result).includes("TOO_MANY_BLOCKS"));
});

test("AI99 #3a slice8: extraction is deterministic and performs no I/O", () => {
  const html = fixture("organization-positive.html");
  assert.deepEqual(extractOrganizationJsonLd(html), extractOrganizationJsonLd(html));
  // The only parameter is the document text: there is no URL, path or client.
  assert.equal(extractOrganizationJsonLd.length, 1);
  assert.equal(jsonLdBlocks.length, 1);
});
