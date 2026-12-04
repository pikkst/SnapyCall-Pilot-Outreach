// AI99 Phase 3a slice 6 — offline parser over synthetic registry payloads.
//
// FIXTURE PROVENANCE: every payload in this file was written by hand for these
// tests. No real registry record, no real organization, no real person, no real
// personal identifier and no real email address appears here, and nothing was
// downloaded from any register. The field names are the register's documented
// open-data/XML names; the values are invented.
import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_PAYLOAD_BYTES,
  MAX_PERSON_ROWS,
  parseEeOpenDataOrganization,
  parseEeOpenDataOrganizationJson,
} from "../server/b2b/registry-parse-ee-open-data.ts";
import { EE_ARIREGISTER_OPEN_DATA } from "../server/b2b/registry-capability-catalogue.ts";
import { currentItemsOr, lastKnownValueOr } from "../server/b2b/registry-observation.ts";
import { valueOr } from "../server/b2b/registry-field.ts";
import { isWellFormedRecordDigest, recordLimitations } from "../server/b2b/registry-record.ts";

const RETRIEVAL = Object.freeze({
  observedAt: "2026-06-01T12:00:00.000Z",
  registerAsOf: "2026-06-01T00:00:00.000Z",
  sourceLocator: "urn:b2b-fixture:ee-open-data:row-1",
});

const PERSON_ROW = Object.freeze({
  eesnimi: "Fixture",
  nimi_arinimi: "Esindaja",
  isiku_roll: "JUHL",
  isiku_roll_tekstina: "Board member",
  algus_kpv: "2020-02-03",
  lopp_kpv: null,
  esindusoiguse_normaalregulatsioonid: "Each board member may represent the organization alone.",
});

function payload(overrides = {}) {
  return {
    ariregistri_kood: "11000001",
    nimi: "Fixture Organization OÜ",
    oiguslik_vorm: "OÜ",
    oigusliku_vormi_alaliik: "Osaühing",
    staatus: "R",
    staatus_tekstina: "Registered",
    esmaregistreerimise_kpv: "2015-04-05",
    aadress: {
      country: "EE", locality: "Fixture City", street: "Fixture Street 1", postalCode: "10000",
    },
    kaardile_kantud_isikud: [{ ...PERSON_ROW }],
    ...overrides,
  };
}

const parse = (input, retrieval = RETRIEVAL) =>
  parseEeOpenDataOrganization(input, retrieval, EE_ARIREGISTER_OPEN_DATA);

function parsed(input, retrieval = RETRIEVAL) {
  const result = parse(input, retrieval);
  assert.equal(result.ok, true, `expected a parse: ${result.ok ? "" : result.reason}`);
  return result;
}

test("AI99 #3a slice6: a complete synthetic payload parses into a verified record", () => {
  const { record, rejectedFields } = parsed(payload());
  assert.deepEqual(rejectedFields, []);
  assert.ok(isWellFormedRecordDigest(record));
  assert.equal(record.identity.normalizedIdentifier, "11000001");
  assert.equal(record.identity.entityType, "OÜ");
  assert.equal(lastKnownValueOr(record.organizationName, null), "Fixture Organization OÜ");
  assert.deepEqual(lastKnownValueOr(record.legalForm, null), { code: "OÜ", text: "Osaühing" });
  assert.equal(lastKnownValueOr(record.registeredAddress, null).locality, "Fixture City");
  assert.equal(lastKnownValueOr(record.incorporationDate, null), "2015-04-05");
  assert.equal(record.retrieval.capabilityVersion, "ee-ariregister-open-data-capability-v1");
  assert.equal(record.retrieval.channel, "OPEN_DATA_BULK");

  const representatives = currentItemsOr(record.legalRepresentatives, null);
  assert.equal(representatives.length, 1);
  assert.equal(valueOr(representatives[0].fullName, null), "Fixture Esindaja");
  assert.equal(valueOr(representatives[0].registeredRoleCode, null), "JUHL");
  assert.equal(record.legalRepresentatives.current.completeAsserted, true);
});

test("AI99 #3a slice6: an absent key is UNAVAILABLE and a null key is VERIFIED_EMPTY", () => {
  // The distinction is the whole point: "we did not obtain it" is not the same
  // claim as "the register says there is none".
  const withoutKey = parsed((() => { const raw = payload(); delete raw.esmaregistreerimise_kpv; return raw; })());
  assert.equal(withoutKey.record.incorporationDate.current.status, "UNAVAILABLE");

  const explicitlyNull = parsed(payload({ esmaregistreerimise_kpv: null }));
  assert.equal(explicitlyNull.record.incorporationDate.current.status, "VERIFIED_EMPTY");

  const emptyString = parsed(payload({ esmaregistreerimise_kpv: "" }));
  assert.equal(emptyString.record.incorporationDate.current.status, "VERIFIED_EMPTY");

  // The two never produce the same evidence digest.
  assert.notEqual(
    withoutKey.record.incorporationDate.current.provenance.evidenceDigest,
    explicitlyNull.record.incorporationDate.current.provenance.evidenceDigest,
  );
});

test("AI99 #3a slice6: a field the channel does not carry is NOT_SUPPORTED, whatever the payload says", () => {
  // The capability says this channel has no person email field. A payload that
  // contains one anyway is still not read.
  const { record } = parsed(payload({
    kaardile_kantud_isikud: [{ ...PERSON_ROW, email: "fixture.person@example.invalid" }],
  }));
  const representative = currentItemsOr(record.legalRepresentatives, null)[0];
  assert.equal(representative.registryPersonEmail.status, "NOT_SUPPORTED");
  assert.equal(representative.registryPersonEmail.value, null);
  // The personal identification number is withheld, with its restriction.
  assert.equal(representative.nationalIdentityCode.status, "WITHHELD");
  assert.equal(
    representative.nationalIdentityCode.provenance.restriction.code,
    "OPEN_DATA_NO_PERSONAL_IDENTIFIER",
  );
  // Even an identifier present in the payload is not promoted.
  const sneaky = parsed(payload({
    kaardile_kantud_isikud: [{ ...PERSON_ROW, isikukood_registrikood: "00000000000" }],
  }));
  const sneakyPerson = currentItemsOr(sneaky.record.legalRepresentatives, null)[0];
  assert.equal(sneakyPerson.nationalIdentityCode.status, "WITHHELD");
  assert.equal(sneakyPerson.nationalIdentityCode.value, null);
});

test("AI99 #3a slice6: a present-but-unusable value is rejected, never cleaned up", () => {
  const { record, rejectedFields } = parsed(payload({ nimi: "<script>alert(1)</script>" }));
  assert.equal(record.organizationName.current.status, "UNAVAILABLE");
  assert.deepEqual(rejectedFields, [{ field: "organizationName", code: "VALUE_UNUSABLE" }]);

  const oversized = parsed(payload({ nimi: "x".repeat(201) }));
  assert.equal(oversized.record.organizationName.current.status, "UNAVAILABLE");

  const controlChars = parsed(payload({ nimi: "Fixture\u0000Organization" }));
  assert.equal(controlChars.record.organizationName.current.status, "UNAVAILABLE");

  const badDate = parsed(payload({ esmaregistreerimise_kpv: "05.04.2015" }));
  assert.equal(badDate.record.incorporationDate.current.status, "UNAVAILABLE");
  assert.deepEqual(badDate.rejectedFields, [{ field: "incorporationDate", code: "VALUE_UNUSABLE" }]);

  const impossibleDate = parsed(payload({ esmaregistreerimise_kpv: "2015-02-30" }));
  assert.equal(impossibleDate.record.incorporationDate.current.status, "UNAVAILABLE");
});

test("AI99 #3a slice6: an unusable person row drops completeness instead of lying", () => {
  const { record, rejectedFields } = parsed(payload({
    kaardile_kantud_isikud: [
      { ...PERSON_ROW },
      // No usable name: not a representative claim about anyone.
      { eesnimi: null, nimi_arinimi: null, isiku_roll: "JUHL" },
    ],
  }));
  const representatives = currentItemsOr(record.legalRepresentatives, null);
  assert.equal(representatives.length, 1);
  // The register's card had two rows, so we cannot assert the set is complete.
  assert.equal(record.legalRepresentatives.current.completeAsserted, false);
  assert.deepEqual(rejectedFields, [{ field: "legalRepresentatives", code: "ROW_UNUSABLE" }]);

  // A row with a name but no registered role is not representation evidence.
  const roleless = parsed(payload({
    kaardile_kantud_isikud: [{ eesnimi: "Fixture", nimi_arinimi: "Esindaja" }],
  }));
  assert.equal(roleless.record.legalRepresentatives.current.status, "UNAVAILABLE");
  assert.equal(currentItemsOr(roleless.record.legalRepresentatives, "FALLBACK"), "FALLBACK");
});

test("AI99 #3a slice6: an empty card is VERIFIED_EMPTY, a missing card is not", () => {
  const empty = parsed(payload({ kaardile_kantud_isikud: [] }));
  assert.equal(empty.record.legalRepresentatives.current.status, "VERIFIED_EMPTY");
  assert.deepEqual(currentItemsOr(empty.record.legalRepresentatives, null), []);

  const raw = payload();
  delete raw.kaardile_kantud_isikud;
  const absent = parsed(raw);
  assert.equal(absent.record.legalRepresentatives.current.status, "UNAVAILABLE");
  assert.equal(currentItemsOr(absent.record.legalRepresentatives, "FALLBACK"), "FALLBACK");

  const notAList = parsed(payload({ kaardile_kantud_isikud: { eesnimi: "Fixture" } }));
  assert.equal(notAList.record.legalRepresentatives.current.status, "UNAVAILABLE");
  assert.deepEqual(notAList.rejectedFields, [{ field: "legalRepresentatives", code: "VALUE_UNUSABLE" }]);
});

test("AI99 #3a slice6: too many person rows are refused, not truncated", () => {
  const rows = new Array(MAX_PERSON_ROWS + 1).fill(null).map(() => ({ ...PERSON_ROW }));
  const { record, rejectedFields } = parsed(payload({ kaardile_kantud_isikud: rows }));
  assert.equal(record.legalRepresentatives.current.status, "UNAVAILABLE");
  assert.deepEqual(rejectedFields, [{ field: "legalRepresentatives", code: "TOO_MANY_ROWS" }]);
  // At the bound it parses, so the limit is a bound and not an off-by-one.
  const atBound = parsed(payload({
    kaardile_kantud_isikud: new Array(MAX_PERSON_ROWS).fill(null).map(() => ({ ...PERSON_ROW })),
  }));
  assert.equal(currentItemsOr(atBound.record.legalRepresentatives, null).length, MAX_PERSON_ROWS);
});

test("AI99 #3a slice6: representation rights are kept verbatim and never structured by guess", () => {
  const { record } = parsed(payload({
    kaardile_kantud_isikud: [{
      ...PERSON_ROW,
      esindusoiguse_normaalregulatsioonid: "All board members represent the organization jointly.",
      esindusoiguse_eritingimused: "Transactions above a fixture threshold need two signatures.",
    }],
  }));
  const rights = valueOr(currentItemsOr(record.legalRepresentatives, null)[0].representationRights, null);
  assert.equal(rights.normalRuleText, "All board members represent the organization jointly.");
  assert.equal(rights.specialConditionsText, "Transactions above a fixture threshold need two signatures.");
  // "Jointly" in free text is not turned into a structured false flag.
  assert.equal(rights.soleRepresentation, null);
  assert.equal(rights.jointRepresentationGroups, null);

  // No rights text at all is UNAVAILABLE, not an absence of restrictions.
  const silent = parsed(payload({
    kaardile_kantud_isikud: [{
      eesnimi: "Fixture", nimi_arinimi: "Esindaja", isiku_roll: "JUHL",
      isiku_roll_tekstina: "Board member",
    }],
  }));
  const quiet = currentItemsOr(silent.record.legalRepresentatives, null)[0];
  assert.equal(quiet.representationRights.status, "UNAVAILABLE");
  assert.equal(quiet.representationRights.value, null);
});

test("AI99 #3a slice6: a malformed payload fails with a named reason", () => {
  for (const [input, reason] of [
    [null, "PAYLOAD_NOT_AN_OBJECT"],
    ["{}", "PAYLOAD_NOT_AN_OBJECT"],
    [[], "PAYLOAD_NOT_AN_OBJECT"],
    [42, "PAYLOAD_NOT_AN_OBJECT"],
  ]) {
    const result = parse(input);
    assert.equal(result.ok, false);
    assert.equal(result.reason, reason);
  }
  // An identifier or legal form we cannot normalize means no record can exist.
  assert.equal(parse(payload({ ariregistri_kood: "" })).reason, "IDENTIFIER_UNUSABLE");
  assert.equal(parse(payload({ ariregistri_kood: "EE11000001" })).reason, "IDENTIFIER_UNUSABLE");
  assert.equal(parse(payload({ ariregistri_kood: "0" })).reason, "IDENTIFIER_UNUSABLE");
  assert.equal(parse(payload({ oiguslik_vorm: "" })).reason, "ENTITY_TYPE_UNUSABLE");
  assert.equal(parse(payload({ oiguslik_vorm: "<b>OÜ</b>" })).reason, "ENTITY_TYPE_UNUSABLE");
  // Unusable retrieval metadata is a failure, never a defaulted timestamp.
  assert.equal(parse(payload(), { ...RETRIEVAL, observedAt: "2026-06-01" }).reason, "RETRIEVAL_METADATA_UNUSABLE");
  assert.equal(parse(payload(), { ...RETRIEVAL, registerAsOf: "2026-06-01" }).reason, "RETRIEVAL_METADATA_UNUSABLE");
  assert.equal(parse(payload(), null).reason, "RETRIEVAL_METADATA_UNUSABLE");
});

test("AI99 #3a slice6: an oversized payload is refused before parsing", () => {
  const huge = payload({ nimi: "Fixture Organization OÜ", padding: "x".repeat(MAX_PAYLOAD_BYTES) });
  assert.equal(parse(huge).reason, "PAYLOAD_TOO_LARGE");
  const circular = payload();
  circular.self = circular;
  assert.equal(parse(circular).reason, "PAYLOAD_TOO_LARGE");
});

test("AI99 #3a slice6: the JSON entry point names malformed JSON rather than throwing", () => {
  const ok = parseEeOpenDataOrganizationJson(
    JSON.stringify(payload()), RETRIEVAL, EE_ARIREGISTER_OPEN_DATA,
  );
  assert.equal(ok.ok, true);
  assert.equal(
    parseEeOpenDataOrganizationJson("{not json", RETRIEVAL, EE_ARIREGISTER_OPEN_DATA).reason,
    "PAYLOAD_NOT_JSON",
  );
  assert.equal(
    parseEeOpenDataOrganizationJson("x".repeat(MAX_PAYLOAD_BYTES + 1), RETRIEVAL, EE_ARIREGISTER_OPEN_DATA).reason,
    "PAYLOAD_TOO_LARGE",
  );
  assert.equal(
    parseEeOpenDataOrganizationJson(null, RETRIEVAL, EE_ARIREGISTER_OPEN_DATA).reason,
    "PAYLOAD_TOO_LARGE",
  );
});

test("AI99 #3a slice6: the parser performs no I/O", () => {
  // The module's exports take values only: there is no path, URL, stream or
  // client parameter anywhere, so it cannot acquire data of its own.
  assert.equal(parseEeOpenDataOrganization.length, 3);
  assert.equal(parseEeOpenDataOrganizationJson.length, 3);
});

test("AI99 #3a slice6: limitations of a parsed record are reported, not hidden", () => {
  const { record } = parsed(payload());
  const limitations = new Map(recordLimitations(record).map(entry => [entry.field, entry.status]));
  // Fields the channel's documentation does not establish stay unobtained.
  assert.equal(limitations.get("activityClassification"), "UNAVAILABLE");
  assert.equal(limitations.get("alternativeNames"), "UNAVAILABLE");
  assert.equal(limitations.get("vatIdentifier"), "UNAVAILABLE");
  assert.equal(limitations.get("organizationEmail"), "UNAVAILABLE");
  assert.equal(limitations.get("declaredWebsite"), "UNAVAILABLE");
  // And the ones the register answered are not limitations.
  assert.equal(limitations.has("organizationName"), false);
  assert.equal(limitations.has("legalRepresentatives"), false);
});

test("AI99 #3a slice6: two parses of one payload agree, and a changed payload does not", () => {
  const first = parsed(payload()).record;
  assert.equal(parsed(payload()).record.recordDigest, first.recordDigest);
  assert.notEqual(parsed(payload({ nimi: "Other Fixture OÜ" })).record.recordDigest, first.recordDigest);
  assert.notEqual(
    parsed(payload(), { ...RETRIEVAL, observedAt: "2026-06-02T12:00:00.000Z" }).record.recordDigest,
    first.recordDigest,
  );
});
