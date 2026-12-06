// AI99 Phase 3b-A — synthetic response parsing into canonical records.
//
// Every fixture value here is synthetic and contains no real person's
// information. The parser is offline by construction: its only input is a value
// the test already holds.
import test from "node:test";
import assert from "node:assert/strict";
import {
  CT_EMPTY_VOCABULARY,
  CT_FIXTURE_VOCABULARY,
  CT_PROJECTED_COLUMNS,
} from "../server/b2b/registry-ct-dataset.ts";
import { planCtDiscoveryQuery } from "../server/b2b/registry-ct-query.ts";
import {
  ctPageEvidenceDigest,
  parseCtDiscoveryPage,
  parseCtDiscoveryPageJson,
  resolveRegistrationDateMeaning,
} from "../server/b2b/registry-ct-parse.ts";
import { ctFixtureCapability } from "../server/b2b/registry-ct-fixture-capability.ts";
import {
  hasValue,
  valueOr,
} from "../server/b2b/registry-field.ts";
import {
  isWellFormedRecordDigest,
  isSameOrganization,
  serializeText,
} from "../server/b2b/registry-record.ts";
import { observedFieldIntegrityFailure } from "../server/b2b/registry-observation.ts";
import { organizationRegistryKey } from "../server/b2b/registry-identity.ts";
import {
  CT_FIXTURE_LOCATOR,
  CT_FIXTURE_OBSERVED_AT,
  ctFixtureCriteria,
  ctFixturePage,
  ctFixtureRetrieval,
  ctFixtureRow,
} from "./helpers/b2b-ct-fixtures.js";

const CAPABILITY = ctFixtureCapability();

const planFor = (options = {}) => planCtDiscoveryQuery(
  ctFixtureCriteria({ maxResults: 50 }),
  { vocabulary: CT_FIXTURE_VOCABULARY, ...options },
);

const ABSENT = Symbol("absent");

function parse(rows, {
  plan = planFor(), retrieval = ABSENT, vocabulary = CT_FIXTURE_VOCABULARY,
} = {}) {
  return parseCtDiscoveryPage(
    rows, plan,
    retrieval === ABSENT ? ctFixtureRetrieval(rows) : retrieval,
    CAPABILITY, vocabulary,
  );
}

test("AI99 #3bA parse: a valid synthetic organization becomes a canonical record", () => {
  const rows = [ctFixtureRow()];
  const result = parse(rows);
  assert.equal(result.ok, true);
  const [record] = result.page.records;
  const [attributes] = result.page.attributes;

  // Identity is derived, never accepted: the key must be what the identity says.
  assert.equal(record.identity.jurisdiction, "US-CT");
  assert.equal(record.identity.registerCode, "US_CT_STATE_REGISTER");
  assert.equal(record.identity.entityType, "FIXTURE_LLC");
  assert.equal(record.identity.sourceIdentifier, "C1000001");
  assert.equal(record.organizationRegistryKey, organizationRegistryKey(record.identity));
  assert.equal(isWellFormedRecordDigest(record), true);

  assert.equal(valueOr(record.organizationName.current, null), "Fixture Connecticut Holdings LLC");
  assert.deepEqual(valueOr(record.legalForm.current, null), { code: "FIXTURE_LLC", text: null });
  // The register's own code and its own sub-status text, neither rewritten nor
  // mapped onto a vocabulary of ours.
  assert.deepEqual(valueOr(record.entityStatus.current, null),
    { code: "FIXTURE_ACTIVE", text: "FIXTURE_GOOD_STANDING" });
  // City, region and postal code only: no street line is projected (R-6).
  assert.deepEqual(valueOr(record.registeredAddress.current, null), {
    country: null, region: "CT", locality: "Fixture City",
    street: null, postalCode: "06100", formatted: null,
  });
  assert.deepEqual(valueOr(record.activityClassification.current, null) ?? null, null);
  assert.deepEqual(record.activityClassification.current.items, [
    { scheme: "NAICS", code: "541511", text: null, isPrimary: true },
    { scheme: "NAICS", code: "541511001", text: null, isPrimary: false },
  ]);

  // The Connecticut-specific facts travel alongside the record rather than
  // being squeezed into the shared contract.
  assert.equal(attributes.legalIdentifier, "C1000001");
  assert.equal(attributes.subsidiaryJoinKey, "S1000001");
  assert.equal(attributes.registrationDate, "2019-03-04");
  assert.equal(attributes.dissolutionDate, null);
  assert.equal(result.page.responseContentDigest, ctFixtureRetrieval(rows).responseContentDigest);
  assert.equal(result.page.pageEvidenceDigest,
    ctPageEvidenceDigest({ ...result.page, pageEvidenceDigest: undefined }));
});

test("AI99 #3bA parse: no mailbox and no person can enter a record", () => {
  const result = parse([ctFixtureRow()]);
  const [record] = result.page.records;
  // R-5: `business_email_address` is off the allowlist, so this access path does
  // not carry the field at all and never observes one.
  assert.equal(record.organizationEmail.current.status, "NOT_SUPPORTED");
  assert.equal(record.organizationEmail.current.value, null);
  // R-4: the Principals and Agents datasets are not queried.
  assert.equal(record.registeredPersons.current.status, "NOT_SUPPORTED");
  assert.equal(record.registeredPersons.current.items, null);
  // No phone or website column exists in the schema; the US has no VAT.
  for (const member of ["organizationPhone", "declaredWebsite", "vatIdentifier", "alternativeNames"]) {
    assert.equal(record[member].current.status, "NOT_SUPPORTED", member);
  }
});

test("AI99 #3bA parse: the domestic and foreign date meanings are separated", () => {
  // Connecticut documents on the field itself that `date_registration` is the
  // formation date for a domestic business and the Connecticut registration
  // date for a foreign one. Writing it into `incorporationDate` regardless
  // would assert a formation date for every foreign-qualified entity.
  const domestic = parse([ctFixtureRow({ state_or_territory_formation: "FIXTURE_CT" })]);
  assert.equal(domestic.page.attributes[0].registrationDateMeaning, "DOMESTIC_FORMATION_DATE");
  assert.equal(hasValue(domestic.page.records[0].incorporationDate.current), true);
  assert.equal(valueOr(domestic.page.records[0].incorporationDate.current, null), "2019-03-04");

  const foreign = parse([ctFixtureRow({ state_or_territory_formation: "FIXTURE_DE" })]);
  assert.equal(foreign.page.attributes[0].registrationDateMeaning, "FOREIGN_CT_REGISTRATION_DATE");
  // Not VERIFIED_EMPTY: we do not have the formation date, which is different
  // from the register saying there is none.
  assert.equal(foreign.page.records[0].incorporationDate.current.status, "UNAVAILABLE");
  // The date itself is not lost — it is reported as what it actually is.
  assert.equal(foreign.page.attributes[0].registrationDate, "2019-03-04");

  // With no established formation-jurisdiction vocabulary the distinction is
  // undecidable, so every record resolves UNRESOLVED and no formation date is
  // asserted for any of them. That is the real Connecticut position today.
  const unknown = parse([ctFixtureRow()], { vocabulary: CT_EMPTY_VOCABULARY });
  assert.equal(unknown.page.attributes[0].registrationDateMeaning, "UNRESOLVED");
  assert.equal(unknown.page.records[0].incorporationDate.current.status, "UNAVAILABLE");

  assert.equal(resolveRegistrationDateMeaning(null, CT_FIXTURE_VOCABULARY), "UNRESOLVED");
  assert.equal(resolveRegistrationDateMeaning("FIXTURE_CT", CT_EMPTY_VOCABULARY), "UNRESOLVED");
});

test("AI99 #3bA parse: missing versus empty is never conflated", () => {
  // Column absent from the row: we did not obtain it.
  const absent = parse([ctFixtureRow({ omit: ["name", "status", "naics_code", "naics_sub_code"] })]);
  assert.equal(absent.page.records[0].organizationName.current.status, "UNAVAILABLE");
  assert.equal(absent.page.records[0].entityStatus.current.status, "UNAVAILABLE");
  assert.equal(absent.page.records[0].activityClassification.current.status, "UNAVAILABLE");

  // Column present and explicitly null: the register says there is no value.
  const empty = parse([ctFixtureRow({ name: null, status: null })]);
  assert.equal(empty.page.records[0].organizationName.current.status, "VERIFIED_EMPTY");
  assert.equal(empty.page.records[0].entityStatus.current.status, "VERIFIED_EMPTY");

  // An empty string is the same statement as null for this source.
  const blank = parse([ctFixtureRow({ name: "" })]);
  assert.equal(blank.page.records[0].organizationName.current.status, "VERIFIED_EMPTY");

  // Present but unusable: never cleaned up into a plausible value.
  const unusable = parse([ctFixtureRow({ name: "Fixture <b>LLC</b>", date_registration: "not-a-date" })]);
  assert.equal(unusable.page.records[0].organizationName.current.status, "UNAVAILABLE");
  assert.equal(unusable.page.attributes[0].registrationDate, null);
  assert.equal(unusable.page.records[0].incorporationDate.current.status, "UNAVAILABLE");

  // No address columns at all is "not obtained"; present-but-blank is "none".
  const noAddress = parse([ctFixtureRow({ omit: ["billingcity", "billingstate", "billingpostalcode"] })]);
  assert.equal(noAddress.page.records[0].registeredAddress.current.status, "UNAVAILABLE");
  const blankAddress = parse([ctFixtureRow({
    billingcity: null, billingstate: null, billingpostalcode: null,
  })]);
  assert.equal(blankAddress.page.records[0].registeredAddress.current.status, "VERIFIED_EMPTY");
});

test("AI99 #3bA parse: a row that cannot be a record is rejected, not invented", () => {
  for (const [row, code] of [
    [ctFixtureRow({ omit: ["accountnumber"] }), "MISSING_LEGAL_IDENTIFIER"],
    [ctFixtureRow({ accountnumber: null }), "LEGAL_IDENTIFIER_UNUSABLE"],
    [ctFixtureRow({ accountnumber: "" }), "LEGAL_IDENTIFIER_UNUSABLE"],
    [ctFixtureRow({ accountnumber: "bad<>chars" }), "LEGAL_IDENTIFIER_UNUSABLE"],
    // An EIN is never a state entity identifier, in whichever field it arrives.
    [ctFixtureRow({ accountnumber: "12-3456789" }), "LEGAL_IDENTIFIER_UNUSABLE"],
    [ctFixtureRow({ accountnumber: "A".repeat(80) }), "LEGAL_IDENTIFIER_UNUSABLE"],
    // `entityType` is part of the registry key, so a row with no usable one
    // cannot be filed under a stable identity at all.
    [ctFixtureRow({ omit: ["business_type"] }), "ENTITY_TYPE_UNUSABLE"],
    [ctFixtureRow({ business_type: null }), "ENTITY_TYPE_UNUSABLE"],
    [ctFixtureRow({ business_type: "has spaces and <markup>" }), "ENTITY_TYPE_UNUSABLE"],
  ]) {
    const result = parse([row]);
    assert.equal(result.ok, true, code);
    assert.equal(result.page.records.length, 0, code);
    assert.deepEqual(result.page.rejections, [{ rowIndex: 0, code }]);
  }
  // A non-object row is a rejection, not a crash.
  const mixed = parse([ctFixtureRow(), "not a row", 42, null]);
  assert.equal(mixed.page.records.length, 1);
  assert.deepEqual(mixed.page.rejections.map(entry => entry.code),
    ["ROW_NOT_AN_OBJECT", "ROW_NOT_AN_OBJECT", "ROW_NOT_AN_OBJECT"]);
});

test("AI99 #3bA parse: an unknown status or entity type is carried, not refused", () => {
  // The value domains are UNKNOWN, so an unrecognised value is a fact about the
  // register and not a reason to discard the organization. The parser records
  // the register's own code verbatim; the QUERY is where an unestablished
  // vocabulary is refused.
  const result = parse([ctFixtureRow({
    status: "SOME_STATUS_NOBODY_DOCUMENTED",
    sub_status: "SOME_SUB_STATUS",
    business_type: "SOME_TYPE",
  })]);
  assert.equal(result.ok, true);
  assert.deepEqual(valueOr(result.page.records[0].entityStatus.current, null),
    { code: "SOME_STATUS_NOBODY_DOCUMENTED", text: "SOME_SUB_STATUS" });
  assert.equal(result.page.records[0].identity.entityType, "SOME_TYPE");
});

test("AI99 #3bA parse: an unexpected column fails the whole page closed", () => {
  // Requirement R-8. A row carrying a column the projection did not name means
  // the retrieval boundary we believe we have is not the one we got, so the
  // page is refused rather than sanitised and continued — which is exactly the
  // parser-side removal §12.10.2 establishes cannot support a no-personal-data
  // claim.
  const result = parse([
    ctFixtureRow(),
    ctFixtureRow({
      accountnumber: "C1000002",
      extra: { woman_owned_organization: true, business_email_address: "x@y.invalid" },
    }),
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "UNEXPECTED_COLUMN_PRESENT");
  // Column NAMES only, sorted. No value from the response appears anywhere in
  // the failure, so it can be reported without putting source data in a log.
  assert.deepEqual(result.unexpectedColumns,
    ["business_email_address", "woman_owned_organization"]);
  assert.equal(JSON.stringify(result).includes("x@y.invalid"), false);
  // And no record was built from the page at all, including the clean first row.
  assert.equal("page" in result, false);
});

test("AI99 #3bA parse: a response contradicting the plan is refused", () => {
  const rows = ctFixturePage(3);
  // More rows than the plan allowed: the limit was not honoured.
  const smallPlan = planCtDiscoveryQuery(
    ctFixtureCriteria({ maxResults: 2 }), { vocabulary: CT_FIXTURE_VOCABULARY },
  );
  assert.equal(
    parse(rows, { plan: smallPlan }).reason,
    "ROW_COUNT_EXCEEDS_LIMIT",
  );
  // Out of the order the plan required: keyset paging is only sound in order.
  const reversed = [...rows].reverse();
  assert.equal(parse(reversed).reason, "ORDERING_NOT_HONOURED");
  // The same organization twice in one page.
  assert.equal(parse([ctFixtureRow(), ctFixtureRow()]).reason, "DUPLICATE_WITHIN_PAGE");
  // A row at or before the boundary we asked the source to start after.
  const continued = planFor({ pageIndex: 1, afterIdentifier: "C1000002" });
  assert.equal(parse(rows, { plan: continued }).reason, "KEYSET_BOUNDARY_NOT_HONOURED");
  // Not an array at all.
  assert.equal(parse({ rows }).reason, "PAYLOAD_NOT_AN_ARRAY");
  // Oversized.
  const huge = ctFixturePage(2, () => ({ name: `Fixture ${"x".repeat(200_000)}` }));
  assert.equal(parse(huge).reason, "PAYLOAD_TOO_LARGE");
});

test("AI99 #3bA parse: retrieval provenance is required and validated", () => {
  const rows = [ctFixtureRow()];
  // Gap G-10, closed at this layer: a non-null, host-validated locator and a
  // digest of what actually came back.
  for (const [locator, reason] of [
    [null, "SOURCE_LOCATOR_NOT_OFFICIAL"],
    ["urn:b2b-fixture:ct:row-1", "SOURCE_LOCATOR_NOT_OFFICIAL"],
    ["https://data.ct.gov.example.invalid/resource/n7gp-d28j.json", "SOURCE_LOCATOR_NOT_OFFICIAL"],
    ["https://other.example.invalid/resource/n7gp-d28j.json", "SOURCE_LOCATOR_NOT_OFFICIAL"],
    // Right host, wrong dataset: the locator must name what the plan planned.
    ["https://data.ct.gov/resource/ka36-64k6.json", "SOURCE_LOCATOR_NOT_OFFICIAL"],
    // Right host, refused path.
    ["https://data.ct.gov/resource/n7gp-d28j.csv", "SOURCE_LOCATOR_NOT_OFFICIAL"],
    ["not a url", "SOURCE_LOCATOR_NOT_OFFICIAL"],
  ]) {
    assert.equal(
      parse(rows, { retrieval: ctFixtureRetrieval(rows, { sourceLocator: locator }) }).reason,
      reason,
      `${String(locator)} must be refused`,
    );
  }
  assert.equal(
    parse(rows, { retrieval: ctFixtureRetrieval(rows, { responseContentDigest: "nope" }) }).reason,
    "RESPONSE_DIGEST_UNUSABLE",
  );
  for (const overrides of [
    { observedAt: "2026-06-01" },
    { observedAt: null },
    { registerAsOf: "2026-06-01" },
  ]) {
    assert.equal(
      parse(rows, { retrieval: ctFixtureRetrieval(rows, overrides) }).reason,
      "RETRIEVAL_METADATA_UNUSABLE",
      JSON.stringify(overrides),
    );
  }
  assert.equal(parse(rows, { retrieval: null }).reason, "RETRIEVAL_METADATA_UNUSABLE");
  // The locator and observedAt reach every field's provenance, not just the
  // record's retrieval block.
  const ok = parse(rows);
  assert.equal(ok.page.records[0].organizationName.current.provenance.sourceLocator,
    CT_FIXTURE_LOCATOR);
  assert.equal(ok.page.records[0].organizationName.current.provenance.observedAt,
    CT_FIXTURE_OBSERVED_AT);
});

test("AI99 #3bA parse: a wrong plan, capability or vocabulary is refused", () => {
  const rows = [ctFixtureRow()];
  assert.equal(parse(rows, { plan: { planVersion: "v2" } }).reason, "PLAN_NOT_PROJECTED");
  assert.equal(
    parse(rows, { plan: { ...planFor(), projection: ["accountnumber"] } }).reason,
    "PLAN_NOT_PROJECTED",
  );
  assert.equal(parse(rows, { vocabulary: null }).reason, "VOCABULARY_NOT_USABLE");
  for (const capability of [
    null,
    { ...CAPABILITY, registerCode: "US_NY_STATE_REGISTER" },
    { ...CAPABILITY, jurisdiction: "US-NY" },
  ]) {
    assert.equal(
      parseCtDiscoveryPage(rows, planFor(), ctFixtureRetrieval(rows), capability,
        CT_FIXTURE_VOCABULARY).reason,
      "CAPABILITY_NOT_FOR_THIS_REGISTER",
    );
  }
});

test("AI99 #3bA parse: tampered evidence does not verify", () => {
  const rows = [ctFixtureRow()];
  const { page } = parse(rows);
  const [record] = page.records;
  assert.equal(isWellFormedRecordDigest(record), true);

  // Editing a value after the fact is caught by the observation's own evidence
  // digest, which is the layer where a VALUE is covered. The record digest is a
  // digest of digests, so it is the next check up and not this one: a reviewer
  // reading only `isWellFormedRecordDigest` would miss an edited value, which
  // is exactly why the record builder runs the evidence check as well.
  const edited = structuredClone(record);
  edited.organizationName.current.value = "Fixture Someone Else LLC";
  assert.notEqual(observedFieldIntegrityFailure(edited.organizationName, serializeText), null);
  assert.equal(observedFieldIntegrityFailure(record.organizationName, serializeText), null);
  const rekeyed = structuredClone(record);
  rekeyed.organizationRegistryKey = "0".repeat(64);
  assert.equal(isWellFormedRecordDigest(rekeyed), false);

  // A pre-existing property of the accepted Phase 3a contract, pinned here
  // because this slice relies on knowing it: `registryRecordDigest` binds the
  // DERIVED registry key and the normalization policy version, but NOT
  // `identity.sourceIdentifier`. So editing the as-issued identifier alone
  // leaves the record's own digest verifying.
  const relabelled = structuredClone(record);
  relabelled.identity.sourceIdentifier = "C9999999";
  assert.equal(isWellFormedRecordDigest(relabelled), true);
  // Which is why this slice's page evidence covers it. Changing the Connecticut
  // legal identifier, or any derived attribute, changes the page digest.
  for (const attributeTamper of [
    { legalIdentifier: "C9999999" },
    { subsidiaryJoinKey: "S9999999" },
    { registrationDate: "2001-01-01" },
    { registrationDateMeaning: "FOREIGN_CT_REGISTRATION_DATE" },
    { formationJurisdictionValue: "FIXTURE_DE" },
    { dissolutionDate: "2025-01-01" },
  ]) {
    assert.notEqual(
      ctPageEvidenceDigest({
        ...page,
        attributes: [{ ...page.attributes[0], ...attributeTamper }],
        pageEvidenceDigest: undefined,
      }),
      page.pageEvidenceDigest,
      JSON.stringify(Object.keys(attributeTamper)),
    );
  }

  // The page evidence digest covers the response digest and every record
  // digest, so swapping either is visible.
  for (const tamper of [
    { responseContentDigest: "a".repeat(64) },
    { sourceLocator: "https://data.ct.gov/resource/n7gp-d28j.json?x=1" },
    { rowsReceived: 99 },
    { lastIdentifier: "C9999999" },
    { records: [] },
  ]) {
    assert.notEqual(
      ctPageEvidenceDigest({ ...page, ...tamper, pageEvidenceDigest: undefined }),
      page.pageEvidenceDigest,
      JSON.stringify(Object.keys(tamper)),
    );
  }
  // Two distinct organizations are never the same organization.
  const two = parse(ctFixturePage(2));
  assert.equal(isSameOrganization(two.page.records[0], two.page.records[1]), false);
  assert.equal(isSameOrganization(two.page.records[0], two.page.records[0]), true);
});

test("AI99 #3bA parse: a JSON body is parsed without an exception escaping", () => {
  const rows = ctFixturePage(2);
  const body = JSON.stringify(rows);
  const result = parseCtDiscoveryPageJson(
    body, planFor(),
    { ...ctFixtureRetrieval(rows) },
    CAPABILITY, CT_FIXTURE_VOCABULARY,
  );
  assert.equal(result.ok, true);
  assert.equal(result.page.records.length, 2);
  for (const [bad, reason] of [
    ["{not json", "PAYLOAD_NOT_JSON"],
    ["", "PAYLOAD_NOT_JSON"],
    [`[${"x".repeat(300_000)}]`, "PAYLOAD_TOO_LARGE"],
    [42, "PAYLOAD_TOO_LARGE"],
  ]) {
    assert.equal(
      parseCtDiscoveryPageJson(bad, planFor(), ctFixtureRetrieval(rows), CAPABILITY,
        CT_FIXTURE_VOCABULARY).reason,
      reason,
      JSON.stringify(String(bad).slice(0, 12)),
    );
  }
});

test("AI99 #3bA parse: the projected columns are the only ones read", () => {
  // A row carrying ONLY the allowlist parses; the allowlist is therefore
  // sufficient for the record this slice builds.
  const row = ctFixtureRow();
  assert.deepEqual(Object.keys(row).sort(), [...CT_PROJECTED_COLUMNS]);
  assert.equal(parse([row]).ok, true);
});
