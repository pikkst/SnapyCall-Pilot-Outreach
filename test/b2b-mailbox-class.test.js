// AI99 Phase 3a slice 8 — deterministic mailbox classification.
// Every address below is synthetic and uses the reserved `.invalid` TLD.
import test from "node:test";
import assert from "node:assert/strict";

import {
  MAILBOX_CLASSES,
  MAILBOX_CLASS_POLICY_VERSION,
  classifyOrganizationMailbox,
  classifyMailboxAddress,
  comparableLocalPart,
  mayProceedToAttribution,
  mailboxDomainMatchesOrganizationHost,
  localPartShapeIsEvidenceOfOwnership,
} from "../server/b2b/b2b-mailbox-class.ts";

const HOST = "fixture-organization.example.invalid";

test("AI99 #3a slice8: the four classes are fixed and only one may proceed", () => {
  assert.deepEqual([...MAILBOX_CLASSES], [
    "GENERIC_ORGANIZATION", "DEPARTMENT", "ROLE_ALIAS", "CANDIDATE_NAMED",
  ]);
  assert.equal(MAILBOX_CLASS_POLICY_VERSION, "b2b-mailbox-class-v1");
  assert.equal(mayProceedToAttribution("CANDIDATE_NAMED"), true);
  for (const blocked of ["GENERIC_ORGANIZATION", "DEPARTMENT", "ROLE_ALIAS", null]) {
    assert.equal(mayProceedToAttribution(blocked), false, `${blocked} must not proceed`);
  }
});

test("AI99 #3a slice8: category A generic organization mailboxes are rejected", () => {
  for (const local of [
    "info", "contact", "hello", "office", "team", "support", "enquiries", "inquiries",
    "business", "booking", "bookings", "partners", "partnerships", "noreply", "no-reply",
    "admin", "webmaster", "postmaster", "general", "mail",
  ]) {
    assert.equal(
      classifyOrganizationMailbox(local), "GENERIC_ORGANIZATION",
      `${local}@ must be a generic organization mailbox`,
    );
  }
});

test("AI99 #3a slice8: category B department mailboxes are rejected", () => {
  // These are precisely the ones the existing B2C pattern lets through, and the
  // ones a B2B prospect actually publishes.
  for (const local of [
    "sales", "marketing", "procurement", "purchasing", "orders", "accounts", "billing",
    "invoices", "finance", "hr", "jobs", "careers", "recruitment", "press", "media",
    "legal", "compliance", "privacy", "membership", "members", "secretariat", "registrar",
    "admissions", "events", "training", "courses", "donations", "volunteers", "reception",
  ]) {
    assert.equal(
      classifyOrganizationMailbox(local), "DEPARTMENT",
      `${local}@ must be a department mailbox`,
    );
  }
});

test("AI99 #3a slice8: a role alias is a role, never a named person", () => {
  for (const local of [
    "ceo", "cfo", "cto", "coo", "director", "managingdirector", "md", "manager",
    "owner", "founder", "president", "vp", "chair", "chairman", "board", "executive",
    "leadership", "principal", "dean", "rector", "treasurer", "secretary", "trustee",
  ]) {
    assert.equal(
      classifyOrganizationMailbox(local), "ROLE_ALIAS",
      `${local}@ must be a role alias`,
    );
    assert.equal(mayProceedToAttribution(classifyOrganizationMailbox(local)), false);
  }
});

test("AI99 #3a slice8: decoration does not turn a blocked mailbox into a named one", () => {
  for (const [local, expected] of [
    ["Sales", "DEPARTMENT"],
    ["sales2", "DEPARTMENT"],
    ["sales-eu", "DEPARTMENT"],
    ["sales.ee", "DEPARTMENT"],
    ["sales_team", "DEPARTMENT"],
    ["sales+lead", "DEPARTMENT"],
    ["INFO", "GENERIC_ORGANIZATION"],
    ["info.ee", "GENERIC_ORGANIZATION"],
    ["ceo-office", "ROLE_ALIAS"],
    ["office.ceo", "ROLE_ALIAS"],
    ["human.resources", "DEPARTMENT"],
    ["press-office", "DEPARTMENT"],
    ["sales.team", "DEPARTMENT"],
  ]) {
    assert.equal(classifyOrganizationMailbox(local), expected, `${local}@ must be ${expected}`);
  }
  assert.equal(comparableLocalPart("Sales-EU2"), "saleseu");
  assert.equal(comparableLocalPart("sales+lead"), "sales");
});

test("AI99 #3a slice8: a candidate named mailbox is only a candidate", () => {
  for (const local of [
    "fixture.ostujuht", "f.ostujuht", "fostujuht", "fixture-ostujuht", "fixture.kask2",
  ]) {
    assert.equal(classifyOrganizationMailbox(local), "CANDIDATE_NAMED");
  }
  // And the shape of a local part is never evidence of who owns it.
  assert.equal(localPartShapeIsEvidenceOfOwnership(), false);
  assert.equal(classifyOrganizationMailbox("firstname.lastname"), "CANDIDATE_NAMED");
});

test("AI99 #3a slice8: an unusable local part is classified as nothing", () => {
  for (const local of [
    "", " ", ".leading", "-leading", "a".repeat(65), "with space", "quoted\"part",
    "semi;colon", "angle<bracket", null, 42, undefined,
  ]) {
    assert.equal(
      classifyOrganizationMailbox(local), null,
      `${String(local)} must not be classified`,
    );
  }
});

test("AI99 #3a slice8: a whole address is parsed strictly", () => {
  const named = classifyMailboxAddress(`fixture.ostujuht@${HOST}`);
  assert.equal(named.mailboxClass, "CANDIDATE_NAMED");
  assert.equal(named.localPart, "fixture.ostujuht");
  assert.equal(named.domain, HOST);
  assert.equal(named.policyVersion, MAILBOX_CLASS_POLICY_VERSION);
  assert.ok(Object.isFrozen(named));
  // The domain is lowercased; the local part is kept verbatim.
  assert.equal(classifyMailboxAddress(`Fixture.Ostujuht@FIXTURE-ORGANIZATION.example.INVALID`).domain, HOST);
  assert.equal(classifyMailboxAddress(`Fixture.Ostujuht@${HOST}`).localPart, "Fixture.Ostujuht");

  for (const address of [
    "no-at-sign.example.invalid", "@example.invalid", "name@", "name@@example.invalid",
    "name@example", "name@-example.invalid", "name@exa mple.invalid",
    " name@example.invalid", "name@example.invalid ", "name@exam ple.invalid",
    `sales@${HOST} and more`, "a@b.c".repeat(60), null, 42,
  ]) {
    assert.equal(
      classifyMailboxAddress(address), null,
      `${String(address)} must not parse`,
    );
  }
  // A department address parses, and is classified as a department.
  assert.equal(classifyMailboxAddress(`procurement@${HOST}`).mailboxClass, "DEPARTMENT");
});

test("AI99 #3a slice8: the domain relationship distinguishes no from unknown", () => {
  assert.equal(mailboxDomainMatchesOrganizationHost(HOST, HOST), true);
  assert.equal(mailboxDomainMatchesOrganizationHost(`www.${HOST}`, HOST), true);
  assert.equal(mailboxDomainMatchesOrganizationHost(HOST, `www.${HOST}`), true);
  assert.equal(mailboxDomainMatchesOrganizationHost("mail-provider.example.invalid", HOST), false);
  // A subdomain is not the same host, and is not silently treated as one.
  assert.equal(mailboxDomainMatchesOrganizationHost(`mail.${HOST}`, HOST), false);
  // Unknown is its own answer, never a match and never a rejection.
  for (const pair of [[null, HOST], [HOST, null], ["not a host", HOST], [HOST, "nope"], [42, HOST]]) {
    assert.equal(
      mailboxDomainMatchesOrganizationHost(pair[0], pair[1]), null,
      `${String(pair[0])} / ${String(pair[1])} must be unknown`,
    );
  }
});

test("AI99 #3a slice8: classification never consults DNS, MX or deliverability", () => {
  // The module's surface takes strings only: there is no resolver, no socket
  // and no async function anywhere in it.
  for (const fn of [
    classifyOrganizationMailbox, classifyMailboxAddress, comparableLocalPart,
    mailboxDomainMatchesOrganizationHost,
  ]) {
    assert.equal(fn.constructor.name, "Function", `${fn.name} must be synchronous`);
  }
  // A domain that cannot exist is classified exactly like one that could: the
  // classifier makes no claim about deliverability.
  assert.equal(
    classifyMailboxAddress("fixture.kask@does-not-exist.invalid").mailboxClass,
    "CANDIDATE_NAMED",
  );
});
