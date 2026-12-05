// AI99 Phase 3a slice 4 — NormalizedRegistryRecord and RegistryPersonRecord.
// All data is synthetic; see test/helpers/b2b-registry-fixtures.js for provenance.
import test from "node:test";
import assert from "node:assert/strict";

import {
  REGISTRY_RECORD_VERSION,
  REGISTRY_PERSON_VERSION,
  buildRegistryPersonRecord,
  buildNormalizedRegistryRecord,
  refreshNormalizedRegistryRecord,
  registryRecordDigest,
  recordLimitations,
  isSameOrganization,
  isRecordChangeEvent,
  isWellFormedRecordDigest,
  boundedCodedValue,
  boundedPostalAddress,
  boundedActivityCode,
  boundedPartialDateOfBirth,
  serializeText,
  verifyRegistryPersonRecord,
} from "../server/b2b/registry-record.ts";
import {
  verifiedValue,
  absentField,
  hasValue,
  valueOr,
} from "../server/b2b/registry-field.ts";
import {
  currentItemsOr,
  lastAnsweredItemsOr,
  lastKnownValueOr,
  hasCurrentValue,
} from "../server/b2b/registry-observation.ts";
import { normalizeRegistryIdentity } from "../server/b2b/registry-identity.ts";
import { isSha256Hex } from "../server/b2b/registry-canonical.ts";
import { organizationRegistryKey } from "../server/b2b/registry-identity.ts";
import {
  EE_IDENTITY,
  EE_OTHER_IDENTITY,
  FIXTURE_OBSERVED_AT,
  FIXTURE_RESTRICTION,
  fixtureProvenance,
  fixtureRecord,
  fixtureRepresentative,
  fixtureStateIdentity,
  fixtureStateRepresentative,
} from "./helpers/b2b-registry-fixtures.js";

const LATER = "2026-07-01T12:00:00.000Z";

test("AI99 #3a slice4: a record derives its registry key from its own identity", () => {
  const record = fixtureRecord();
  assert.equal(record.recordVersion, REGISTRY_RECORD_VERSION);
  assert.equal(
    record.organizationRegistryKey,
    normalizeRegistryIdentity({
      registerCode: "EE_ARIREGISTER", entityType: "OÜ", sourceIdentifier: "11000001",
    }).registryKey,
  );
  assert.ok(isSha256Hex(record.recordDigest));
  assert.ok(isWellFormedRecordDigest(record));
  assert.ok(Object.isFrozen(record));
  // A caller cannot file a record under a key of its own choosing.
  assert.equal(
    buildNormalizedRegistryRecord({ ...record, organizationRegistryKey: "0".repeat(64) })
      .organizationRegistryKey,
    record.organizationRegistryKey,
  );
});

test("AI99 #3a slice4: every member is read through its status, never directly", () => {
  const record = fixtureRecord();
  assert.equal(hasCurrentValue(record.organizationName), true);
  assert.equal(lastKnownValueOr(record.organizationName, null), "Fixture Organization OÜ");
  // A field the channel does not carry yields nothing, not an empty string.
  assert.equal(record.vatIdentifier.current.status, "NOT_SUPPORTED");
  assert.equal(record.vatIdentifier.current.value, null);
  assert.equal(lastKnownValueOr(record.vatIdentifier, "FALLBACK"), "FALLBACK");
  // An explicitly empty collection is iterable; an unanswered one is not.
  assert.deepEqual(currentItemsOr(record.alternativeNames, "FALLBACK"), []);
  assert.equal(currentItemsOr(record.activityClassification, "FALLBACK"), "FALLBACK");
  assert.equal(record.activityClassification.current.status, "UNAVAILABLE");
});

test("AI99 #3a slice4: the record has no person-level email and no ownership field", () => {
  const record = fixtureRecord();
  const members = Object.keys(record);
  // An organization email is organization-level only; there is no field on this
  // record that could carry a director's mailbox.
  assert.ok(members.includes("organizationEmail"));
  assert.equal(members.some(key => /personEmail|directorEmail|contactEmail/i.test(key)), false);
  // Beneficial ownership is out of scope and therefore unrepresentable.
  assert.equal(members.some(key => /beneficial|owner|ubo/i.test(key)), false);
  // A register-declared website is named as a claim.
  assert.ok(members.includes("declaredWebsite"));
});

test("AI99 #3a slice4: a member observed elsewhere is rejected, not attached", () => {
  const record = fixtureRecord();
  const foreign = verifiedValue("organizationName", "Other Fixture", serializeText,
    fixtureProvenance("organizationName", { registerCode: "UK_COMPANIES_HOUSE", jurisdiction: "GB" }));
  assert.throws(
    () => buildNormalizedRegistryRecord({
      ...record,
      organizationName: { ...record.organizationName, current: foreign },
    }),
    /observed from a different register/,
  );
  const otherChannel = verifiedValue("organizationName", "Other Fixture", serializeText,
    fixtureProvenance("organizationName", { channel: "REGISTRY_REST" }));
  assert.throws(
    () => buildNormalizedRegistryRecord({
      ...record,
      organizationName: { ...record.organizationName, current: otherChannel },
    }),
    /observed through a different channel/,
  );
  const wrongKey = verifiedValue("vatIdentifier", "X", serializeText, fixtureProvenance("vatIdentifier"));
  assert.throws(
    () => buildNormalizedRegistryRecord({
      ...record,
      organizationName: { ...record.organizationName, fieldKey: "organizationName", current: wrongKey },
    }),
    /provenance for another field/,
  );
  assert.throws(
    () => buildNormalizedRegistryRecord({ ...record, organizationName: undefined }),
    /must be an observation envelope/,
  );
  assert.throws(
    () => buildNormalizedRegistryRecord({ ...record, registeredPersons: undefined }),
    /must be an observation envelope/,
  );
  assert.throws(() => buildNormalizedRegistryRecord({ ...record, identity: null }), /identity is required/);
});

test("AI99 #3a slice4: retrieval metadata is validated", () => {
  const record = fixtureRecord();
  const cases = [
    [{ channel: "SCRAPE" }, /known access channel/],
    [{ observedAt: "2026-06-01" }, /canonical observedAt/],
    [{ registerAsOf: "2026-06-01" }, /canonical instant when present/],
    [{ sourceLocator: "http://registry.example.invalid/x" }, /https URL or a urn/],
    [{ capabilityVersion: "" }, /capability and adapter policy versions/],
    [{ adapterPolicyVersion: "" }, /capability and adapter policy versions/],
  ];
  for (const [override, expected] of cases) {
    assert.throws(
      () => buildNormalizedRegistryRecord({ ...record, retrieval: { ...record.retrieval, ...override } }),
      expected,
      `retrieval override ${JSON.stringify(Object.keys(override))} must be rejected`,
    );
  }
});

test("AI99 #3a slice4: limitations are derived from the record, not asserted", () => {
  const record = fixtureRecord();
  const limitations = recordLimitations(record);
  const byField = new Map(limitations.map(entry => [entry.field, entry.status]));
  assert.equal(byField.get("vatIdentifier"), "NOT_SUPPORTED");
  assert.equal(byField.get("organizationEmail"), "NOT_SUPPORTED");
  assert.equal(byField.get("activityClassification"), "UNAVAILABLE");
  // Answers are not limitations, in either answered form.
  assert.equal(byField.has("organizationName"), false);
  assert.equal(byField.has("alternativeNames"), false);
  assert.equal(byField.has("registeredPersons"), false);

  const blind = fixtureRecord({ absent: { organizationName: "STALE", registeredPersons: "WITHHELD" } });
  const blindFields = new Map(recordLimitations(blind).map(entry => [entry.field, entry.status]));
  assert.equal(blindFields.get("organizationName"), "STALE");
  assert.equal(blindFields.get("registeredPersons"), "WITHHELD");
});

test("AI99 #3a slice4: a failed refresh keeps the organization's prior evidence", () => {
  const first = fixtureRecord();
  const failed = fixtureRecord({
    observedAt: LATER,
    absent: {
      organizationName: "UNAVAILABLE",
      registeredPersons: "UNAVAILABLE",
      registeredAddress: "STALE",
    },
  });
  const merged = refreshNormalizedRegistryRecord(first, failed);

  // Current state is honest about the failure...
  assert.equal(merged.organizationName.current.status, "UNAVAILABLE");
  assert.equal(hasCurrentValue(merged.organizationName), false);
  assert.equal(currentItemsOr(merged.registeredPersons, "FALLBACK"), "FALLBACK");
  // ...and nothing previously observed was destroyed.
  assert.equal(lastKnownValueOr(merged.organizationName, null), "Fixture Organization OÜ");
  assert.equal(lastAnsweredItemsOr(merged.registeredPersons, null).length, 1);
  assert.equal(lastKnownValueOr(merged.registeredAddress, null).locality, "Fixture City");
  assert.equal(merged.organizationName.history.length, 1);
  // The digest moved, so the change is visible rather than silent.
  assert.notEqual(merged.recordDigest, first.recordDigest);
  assert.ok(isWellFormedRecordDigest(merged));
});

test("AI99 #3a slice4: records with different registry keys are never merged", () => {
  const first = fixtureRecord();
  const other = fixtureRecord({
    identity: normalizeRegistryIdentity({
      registerCode: "EE_ARIREGISTER", entityType: "OÜ", sourceIdentifier: "11000002",
    }).identity,
    observedAt: LATER,
  });
  assert.equal(isSameOrganization(first, other), false);
  assert.throws(
    () => refreshNormalizedRegistryRecord(first, other),
    /different registry keys are never merged/,
  );
  assert.throws(() => refreshNormalizedRegistryRecord(first, null), /Two normalized registry records/);
});

test("AI99 #3a slice4: a changed digest for one key is a change event", () => {
  const first = fixtureRecord();
  const renamed = fixtureRecord({ observedAt: LATER, name: "Fixture Organization Two OÜ" });
  assert.ok(isSameOrganization(first, renamed));
  assert.ok(isRecordChangeEvent(first, renamed));
  // The same retrieval twice is not a change event.
  assert.equal(isRecordChangeEvent(first, fixtureRecord()), false);
  assert.equal(registryRecordDigest(fixtureRecord()), first.recordDigest);
});

// The two pinned vectors below MOVED in the P1/P2 evidence-integrity
// correction, and the move is deliberate rather than incidental. Three preimage
// changes contribute:
//
//   P2-01  a field's restriction SOURCE URL now enters its evidence digest, so
//          the WITHHELD personal-identifier field hashes differently.
//   P1-05  a collection's `completeAsserted` claim now enters its evidence
//          digest, so the registered-persons and empty-name collections do too.
//   P1-04  a person record's digest now covers the one register its fourteen
//          fields were observed from.
//
// Both moved again in revision 3, for two further preimage members on the
// person record:
//
//   P1-03  the one ACCESS CHANNEL the fourteen fields agree on.
//   P1-05  the ORGANIZATION the person was observed for, as the derived
//          registry key.
//
// Each vector is still a constant, recomputed once and pinned, so a later
// unintended change to the canonicalization still fails here.
test("AI99 #3a slice4: the record digest is pinned and covers every member", () => {
  assert.equal(
    fixtureRecord().recordDigest,
    "1e9c3ff1b02ddd1f9b824f65f7fa7dbc6f5a21f1c69511753bf1a4bcfd6d5a9e",
  );
  const base = fixtureRecord();
  for (const variant of [
    fixtureRecord({ name: "Other Fixture OÜ" }),
    fixtureRecord({ absent: { vatIdentifier: "UNAVAILABLE" } }),
    fixtureRecord({ absent: { alternativeNames: "UNAVAILABLE" } }),
    fixtureRecord({ representatives: [fixtureRepresentative({ roleCode: "N" })] }),
    fixtureRecord({ observedAt: LATER }),
  ]) {
    assert.notEqual(variant.recordDigest, base.recordDigest);
  }
  // A digest that does not match its own contents is detectable.
  assert.equal(isWellFormedRecordDigest({ ...base, recordDigest: "0".repeat(64) }), false);
  assert.equal(isWellFormedRecordDigest({ ...base, recordDigest: "nope" }), false);
});

test("AI99 #3a slice4: a representative states all fourteen fields explicitly", () => {
  const representative = fixtureRepresentative();
  assert.equal(representative.personVersion, REGISTRY_PERSON_VERSION);
  assert.equal(
    representative.evidenceDigest,
    "c17b16556988eeabbd796bff754846b42848ce76441ab7b2126ad0e9e6f8bd2a",
  );
  // The record names the one register, channel and organization all fourteen
  // fields came from.
  assert.equal(representative.sourceJurisdiction, "EE");
  assert.equal(representative.sourceRegisterCode, "EE_ARIREGISTER");
  assert.equal(representative.sourceChannel, "OPEN_DATA_BULK");
  assert.equal(representative.organizationRegistryKey, organizationRegistryKey(EE_IDENTITY));
  assert.ok(hasValue(representative.fullName));
  // The registered role is verbatim and is never rewritten.
  assert.equal(valueOr(representative.registeredRoleCode, null), "JUHL");
  assert.equal(valueOr(representative.registeredRoleText, null), "Board member");
  // A terminated date the register explicitly does not have is VERIFIED_EMPTY,
  // which is a different claim from not having asked.
  assert.equal(representative.terminatedOn.status, "VERIFIED_EMPTY");
  // The personal identifier is withheld, with the restriction that imposes it.
  assert.equal(representative.nationalIdentityCode.status, "WITHHELD");
  assert.equal(representative.nationalIdentityCode.value, null);
  assert.equal(
    representative.nationalIdentityCode.provenance.restriction.code,
    "OPEN_DATA_NO_PERSONAL_IDENTIFIER",
  );
  // No registry person email in this channel.
  assert.equal(representative.registryPersonEmail.status, "NOT_SUPPORTED");

  // Every field changes the digest.
  assert.notEqual(
    fixtureRepresentative({ fullName: "Other Esindaja" }).evidenceDigest,
    representative.evidenceDigest,
  );
  assert.notEqual(
    fixtureRepresentative({ terminated: "2024-01-01" }).evidenceDigest,
    representative.evidenceDigest,
  );
  assert.notEqual(
    fixtureRepresentative({ personEmail: "fixture.person@example.invalid" }).evidenceDigest,
    representative.evidenceDigest,
  );
});

test("AI99 #3a slice4: a representative with a missing or foreign field is rejected", () => {
  const complete = fixtureRepresentative();
  const fields = { ...complete };
  delete fields.personVersion;
  delete fields.evidenceDigest;

  assert.throws(
    () => buildPerson({ ...fields, nationality: undefined }),
    /field nationality must be an observed registry field/,
  );
  assert.throws(
    () => buildPerson({
      ...fields,
      nationality: absentField("countryOfResidence", "NOT_SUPPORTED",
        fixtureProvenance("countryOfResidence")),
    }),
    /field nationality carries provenance for another field/,
  );
  assert.throws(
    () => buildPerson({ ...fields, fullName: { status: "VERIFIED_VALUE" } }),
    /must be an observed registry field/,
  );
});

test("AI99 #3a slice4: value objects are bounded and reject malformed input", () => {
  assert.deepEqual(boundedCodedValue("  OU ", "Osaühing"), { code: "OU", text: "Osaühing" });
  assert.deepEqual(boundedCodedValue(null, undefined), { code: null, text: null });
  assert.deepEqual(boundedCodedValue("<b>OU</b>", "x".repeat(201)), { code: null, text: null });

  const address = boundedPostalAddress({ country: "ee", locality: "Fixture City", bogus: "x" });
  assert.equal(address.country, "EE");
  assert.equal(address.street, null);
  assert.equal("bogus" in address, false);

  assert.deepEqual(boundedActivityCode({ scheme: "EMTAK", code: "62011", isPrimary: true }), {
    scheme: "EMTAK", code: "62011", text: null, isPrimary: true,
  });
  assert.equal(boundedActivityCode({ scheme: "EMTAK", code: "" }), null);
  assert.equal(boundedActivityCode({ scheme: "", code: "62011" }), null);
  // An unknown primary flag stays null and never becomes false.
  assert.equal(boundedActivityCode({ scheme: "NACE", code: "6201" }).isPrimary, null);

  assert.deepEqual(boundedPartialDateOfBirth({ year: 1980, month: 3 }), {
    year: 1980, month: 3, day: null,
  });
  assert.deepEqual(boundedPartialDateOfBirth({ year: 1980, month: 3, day: 4 }), {
    year: 1980, month: 3, day: 4,
  });
  for (const input of [
    { year: 1980, month: 13 }, { year: 1980, month: 0 }, { year: 1700, month: 1 },
    { year: 1980, month: 2, day: 30 }, { year: 1980, month: 3, day: 0 },
    { year: "1980", month: 3 }, { year: 1980.5, month: 3 },
  ]) {
    assert.equal(boundedPartialDateOfBirth(input), null, `${JSON.stringify(input)} must be rejected`);
  }
});

test("AI99 #3a slice4: an incomplete or ambiguous registry record stays unusable", () => {
  // A record in which the register answered nothing at all is still a valid
  // record: it is a complete account of a retrieval that produced no values.
  const blind = fixtureRecord({
    absent: {
      organizationName: "UNAVAILABLE", legalForm: "UNAVAILABLE", entityStatus: "UNAVAILABLE",
      registeredAddress: "UNAVAILABLE", incorporationDate: "UNAVAILABLE",
      alternativeNames: "UNAVAILABLE", activityClassification: "UNAVAILABLE",
      registeredPersons: "UNAVAILABLE",
    },
  });
  assert.ok(isWellFormedRecordDigest(blind));
  assert.equal(hasCurrentValue(blind.organizationName), false);
  assert.equal(recordLimitations(blind).length >= 8, true);
  // Nothing in it can be read as a value, and nothing can be read as empty.
  assert.equal(lastKnownValueOr(blind.organizationName, "FALLBACK"), "FALLBACK");
  assert.equal(currentItemsOr(blind.registeredPersons, "FALLBACK"), "FALLBACK");
  assert.equal(lastAnsweredItemsOr(blind.registeredPersons, "FALLBACK"), "FALLBACK");
});

test("AI99 #3a slice4: a representative collection records namesakes as separate rows", () => {
  // Two different people with the same name on one registry card. Nothing in
  // the contract merges them, and both rows survive with their own digests.
  const first = fixtureRepresentative({ roleCode: "JUHL", roleText: "Board member" });
  const namesake = fixtureRepresentative({ roleCode: "N", roleText: "Council member" });
  const record = fixtureRecord({ representatives: [first, namesake] });
  const items = currentItemsOr(record.registeredPersons, null);
  assert.equal(items.length, 2);
  assert.notEqual(items[0].evidenceDigest, items[1].evidenceDigest);
  assert.equal(
    valueOr(items[0].fullName, null),
    valueOr(items[1].fullName, null),
    "the fixture deliberately gives both the same name",
  );
  assert.equal(record.registeredPersons.current.completeAsserted, true);
});

test("AI99 #3a slice4: the record observedAt and member observedAt stay consistent", () => {
  const record = fixtureRecord();
  assert.equal(record.retrieval.observedAt, FIXTURE_OBSERVED_AT);
  assert.equal(record.organizationName.current.provenance.observedAt, FIXTURE_OBSERVED_AT);
  assert.equal(record.retrieval.registerAsOf, "2026-06-01T00:00:00.000Z");
});

// ---------------------------------------------------------------------------
// P1-04 — person-record provenance consistency
// ---------------------------------------------------------------------------

/** The fourteen declared fields of a representative, without the derived members. */
function personFields(representative) {
  const fields = { ...representative };
  for (const derived of [
    "personVersion", "evidenceDigest", "organizationRegistryKey",
    "sourceJurisdiction", "sourceRegisterCode", "sourceChannel",
  ]) delete fields[derived];
  return fields;
}

/** The person builder, for the EE fixture organization unless told otherwise. */
const buildPerson = (fields, organization = EE_IDENTITY) =>
  buildRegistryPersonRecord({ organization, fields });

test("AI99 #3a P1-04: a person record requires one consistent source register", () => {
  const representative = fixtureRepresentative();
  assert.equal(representative.sourceJurisdiction, "EE");
  assert.equal(representative.sourceRegisterCode, "EE_ARIREGISTER");
  assert.ok(verifyRegistryPersonRecord(representative));

  // A state record derives its own register, and the fifty states all work.
  for (const state of ["CA", "DE", "NY"]) {
    const person = fixtureStateRepresentative(state);
    assert.equal(person.sourceJurisdiction, `US-${state}`);
    assert.equal(person.sourceRegisterCode, `US_${state}_STATE_REGISTER`);
    assert.ok(verifyRegistryPersonRecord(person));
  }

  const fields = personFields(representative);
  const otherRegister = key => fixtureProvenance(key, {
    jurisdiction: "GB", registerCode: "UK_COMPANIES_HOUSE", channel: "REGISTRY_REST",
  });
  const otherState = key => fixtureProvenance(key, {
    jurisdiction: "US-NY", registerCode: "US_NY_STATE_REGISTER",
  });

  // Cross-register field injection: one field from another register, for every
  // one of the fourteen slots in turn. Previously each field was checked only
  // against its own key, so a record could be assembled from several registers
  // and the role contracts would interpret the whole of it in one vocabulary.
  const names = Object.keys(fields);
  assert.equal(names.length, 14, "all fourteen person fields are covered");
  for (const name of names) {
    // An UNAVAILABLE observation needs no serializer, so one shape of injected
    // field covers all fourteen slots whatever their value type.
    assert.throws(
      () => buildPerson({
        ...fields,
        [name]: absentField(name, "UNAVAILABLE", otherRegister(name)),
      }),
      /observed from a different register, jurisdiction or channel/,
      `${name} from another register must be rejected`,
    );
  }
  // And with a real verified value on a string field, so the rejection is not
  // an artefact of the absent status.
  assert.throws(
    () => buildPerson({
      ...fields,
      fullName: verifiedValue("fullName", "Fixture Esindaja", serializeText,
        otherRegister("fullName")),
    }),
    /observed from a different register, jurisdiction or channel/,
  );
  // A WITHHELD field from another register, with its own restriction, is also
  // refused: a valid restriction does not make foreign provenance admissible.
  assert.throws(
    () => buildPerson({
      ...fields,
      nationalIdentityCode: absentField("nationalIdentityCode", "WITHHELD",
        fixtureProvenance("nationalIdentityCode", {
          jurisdiction: "GB", registerCode: "UK_COMPANIES_HOUSE",
          channel: "REGISTRY_REST", restriction: FIXTURE_RESTRICTION,
        })),
    }),
    /observed from a different register, jurisdiction or channel/,
  );

  // Cross-jurisdiction injection within the US: a California record with one
  // New York field. Both sides are individually valid, which is precisely why
  // the per-field check alone could not catch it.
  const caFields = personFields(fixtureStateRepresentative("CA"));
  const caIdentity = fixtureStateIdentity("CA");
  assert.throws(
    () => buildPerson({
      ...caFields,
      registeredRoleCode: verifiedValue(
        "registeredRoleCode", "MANAGER", serializeText, otherState("registeredRoleCode"),
      ),
    }, caIdentity),
    /observed from a different register, jurisdiction or channel/,
  );
  // The consistent California record is accepted.
  assert.ok(buildPerson(caFields, caIdentity));

  // Provenance is never inferred: a field whose provenance is missing or not a
  // field observation at all is refused rather than defaulted.
  for (const broken of [undefined, null, {}, "VERIFIED_VALUE", { status: "VERIFIED_VALUE" }]) {
    assert.throws(
      () => buildPerson({ ...fields, nationality: broken }),
      /must be an observed registry field/,
    );
  }
  assert.throws(
    () => buildPerson({
      ...fields,
      nationality: verifiedValue("countryOfResidence", "EE", serializeText,
        fixtureProvenance("countryOfResidence")),
    }),
    /carries provenance for another field/,
  );
});

// ---------------------------------------------------------------------------
// P1-05 — the builders validate field integrity, not digest shape
// ---------------------------------------------------------------------------

test("AI99 #3a P1-05: a person builder rejects every tampered field", () => {
  const fields = personFields(fixtureRepresentative());
  const tamperedValue = {
    ...fields.fullName,
    value: "Someone Else",
  };
  const tamperedStatus = {
    ...fields.fullName,
    status: "UNAVAILABLE",
    value: null,
  };
  const tamperedProvenance = {
    ...fields.fullName,
    provenance: { ...fields.fullName.provenance, observedAt: "2026-07-01T12:00:00.000Z" },
  };
  const tamperedRestriction = {
    ...fields.nationalIdentityCode,
    provenance: {
      ...fields.nationalIdentityCode.provenance,
      restriction: { code: "OTHER_RESTRICTION", sourceUrl: FIXTURE_RESTRICTION.sourceUrl },
    },
  };
  const tamperedDigest = {
    ...fields.fullName,
    provenance: { ...fields.fullName.provenance, evidenceDigest: "0".repeat(64) },
  };

  for (const [name, field] of [
    ["fullName", tamperedValue],
    ["fullName", tamperedStatus],
    ["fullName", tamperedProvenance],
    ["nationalIdentityCode", tamperedRestriction],
    ["fullName", tamperedDigest],
  ]) {
    assert.throws(
      () => buildPerson({ ...fields, [name]: field }),
      /does not cover its own value, status and provenance/,
      `a tampered ${name} must be rejected`,
    );
  }
  // A well-shaped digest string is no longer sufficient on its own.
  assert.ok(isSha256Hex(tamperedDigest.provenance.evidenceDigest));

  // A complex value object is covered the same way as a string.
  assert.throws(
    () => buildPerson({
      ...fields,
      representationRights: {
        ...fields.representationRights,
        value: { ...fields.representationRights.value, soleRepresentation: true },
      },
    }),
    /does not cover its own value, status and provenance/,
  );
});

test("AI99 #3a P1-05: verifyRegistryPersonRecord re-checks a record built elsewhere", () => {
  const person = fixtureRepresentative();
  assert.ok(verifyRegistryPersonRecord(person));
  // The record digest covers the derived source register.
  assert.equal(verifyRegistryPersonRecord({ ...person, sourceJurisdiction: "GB" }), false);
  assert.equal(
    verifyRegistryPersonRecord({ ...person, sourceRegisterCode: "UK_COMPANIES_HOUSE" }),
    false,
  );
  // And every field behind it.
  assert.equal(
    verifyRegistryPersonRecord({
      ...person,
      fullName: { ...person.fullName, value: "Someone Else" },
    }),
    false,
  );
  assert.equal(
    verifyRegistryPersonRecord({ ...person, evidenceDigest: "0".repeat(64) }),
    false,
  );
  for (const broken of [null, undefined, {}, { personVersion: "other" }]) {
    assert.equal(verifyRegistryPersonRecord(broken), false);
  }
});

test("AI99 #3a P1-05: the record builder validates every member's own digest", () => {
  const base = fixtureRecord();
  const tamper = (member, changes) => {
    const envelope = base[member];
    return {
      ...base[member],
      current: { ...envelope.current, ...changes },
    };
  };
  const rebuild = overrides => {
    const input = {
      identity: base.identity,
      retrieval: base.retrieval,
    };
    for (const name of [
      "organizationName", "alternativeNames", "legalForm", "entityStatus", "registeredAddress",
      "activityClassification", "incorporationDate", "vatIdentifier", "organizationEmail",
      "organizationPhone", "declaredWebsite", "registeredPersons",
    ]) {
      input[name] = base[name];
    }
    return buildNormalizedRegistryRecord({ ...input, ...overrides });
  };
  assert.ok(rebuild({}));

  // A field value replaced after construction.
  assert.throws(
    () => rebuild({ organizationName: tamper("organizationName", { value: "Invented OÜ" }) }),
    /does not cover its own value, status and provenance/,
  );
  // A status promoted from "not obtained" to a verified answer.
  assert.throws(
    () => rebuild({
      vatIdentifier: tamper("vatIdentifier", { status: "VERIFIED_VALUE", value: "EE100000000" }),
    }),
    /does not cover its own value, status and provenance/,
  );
  // A collection's completeness claim flipped.
  assert.throws(
    () => rebuild({
      registeredPersons: tamper("registeredPersons", { completeAsserted: false }),
    }),
    /does not cover its own value, status and provenance/,
  );
  // A person inside the collection whose own fields no longer verify. The
  // collection fold covers each person's digest CLAIM, so without the
  // per-person re-verification this passed.
  const [person] = base.registeredPersons.current.items;
  const forgedPerson = { ...person, fullName: { ...person.fullName, value: "Someone Else" } };
  assert.equal(verifyRegistryPersonRecord(forgedPerson), false);
  assert.throws(
    () => rebuild({
      registeredPersons: tamper("registeredPersons", { items: [forgedPerson] }),
    }),
    /does not cover its own value, status and provenance|failed its own evidence verification/,
  );
  // A person object that never went through the person builder at all.
  assert.throws(
    () => rebuild({
      registeredPersons: tamper("registeredPersons", {
        items: [{ personVersion: REGISTRY_PERSON_VERSION, evidenceDigest: "0".repeat(64) }],
      }),
    }),
    /does not cover its own value, status and provenance|failed its own evidence verification/,
  );
});

// ---------------------------------------------------------------------------
// Revision 3 P1-02 — one access channel across all fourteen person fields
// ---------------------------------------------------------------------------

test("AI99 #3a R3-P1-02: a mixed access-channel person record is rejected", () => {
  const fields = personFields(fixtureRepresentative());
  const names = Object.keys(fields);
  assert.equal(names.length, 14);

  // The SAME register and jurisdiction throughout, one field observed through a
  // different channel. Register and jurisdiction agreement was already checked;
  // the channel was not, so this record previously presented one provenance for
  // evidence collected under two different source-access conditions.
  const otherChannel = key => fixtureProvenance(key, { channel: "REGISTRY_REST" });
  for (const name of names) {
    assert.throws(
      () => buildPerson({
        ...fields,
        [name]: absentField(name, "UNAVAILABLE", otherChannel(name)),
      }),
      /observed from a different register, jurisdiction or channel/,
      `${name} from another channel must be rejected`,
    );
  }
  // With a real verified value too, so the rejection is not an artefact of the
  // absent status.
  assert.throws(
    () => buildPerson({
      ...fields,
      fullName: verifiedValue("fullName", "Fixture Esindaja", serializeText,
        otherChannel("fullName")),
    }),
    /observed from a different register, jurisdiction or channel/,
  );

  // Each channel on its own is a valid record, kept as its own observation.
  for (const channel of ["OPEN_DATA_BULK", "REGISTRY_REST", "REGISTRY_SOAP", "MANUAL_PORTAL_ONLY"]) {
    const person = fixtureRepresentative({ channel });
    assert.equal(person.sourceChannel, channel);
    assert.ok(verifyRegistryPersonRecord(person));
  }
  // Two channels are two different records, never one merged claim.
  assert.notEqual(
    fixtureRepresentative({ channel: "REGISTRY_REST" }).evidenceDigest,
    fixtureRepresentative({ channel: "OPEN_DATA_BULK" }).evidenceDigest,
  );
  // A record whose own summary disagrees with its fields does not verify.
  const bulk = fixtureRepresentative();
  assert.equal(verifyRegistryPersonRecord({ ...bulk, sourceChannel: "REGISTRY_REST" }), false);
  assert.equal(verifyRegistryPersonRecord({ ...bulk, sourceChannel: undefined }), false);
});

// ---------------------------------------------------------------------------
// Revision 3 P1-04 — a nested person belongs to its parent organization
// ---------------------------------------------------------------------------

test("AI99 #3a R3-P1-04: a valid person cannot be injected into another organization", () => {
  // Same register, different organization. Every field verifies, the person's
  // own digest verifies, and the record's register and channel match: the only
  // thing wrong is which organization the person was observed for, which is
  // exactly what a person record carried nothing about before.
  const sameRegisterOther = fixtureRepresentative({ organization: EE_OTHER_IDENTITY });
  assert.ok(verifyRegistryPersonRecord(sameRegisterOther));
  assert.notEqual(
    sameRegisterOther.organizationRegistryKey,
    organizationRegistryKey(EE_IDENTITY),
  );
  assert.equal(sameRegisterOther.sourceRegisterCode, "EE_ARIREGISTER");
  assert.throws(
    () => fixtureRecord({ representatives: [sameRegisterOther] }),
    /belongs to another organization/,
  );

  // Another register entirely. The organization key differs first, because a
  // builder-produced person always agrees with its own identity's register;
  // the register and jurisdiction checks behind it are defence in depth for a
  // person record that never went through the builder.
  const otherRegister = fixtureStateRepresentative("CA");
  assert.ok(verifyRegistryPersonRecord(otherRegister));
  assert.throws(
    () => fixtureRecord({ representatives: [otherRegister] }),
    /belongs to another organization/,
  );

  // A person observed through a different channel than the person list.
  const otherChannel = fixtureRepresentative({ channel: "REGISTRY_REST" });
  assert.equal(otherChannel.organizationRegistryKey, organizationRegistryKey(EE_IDENTITY));
  assert.throws(
    () => fixtureRecord({ representatives: [otherChannel], channel: "OPEN_DATA_BULK" }),
    /observed through a different channel/,
  );

  // Re-labelling another organization's person with THIS organization's key is
  // the obvious way around the check, and it does not work: the key is part of
  // the person's own digest preimage, so the record no longer verifies.
  const legitimate = fixtureRepresentative();
  assert.throws(
    () => fixtureRecord({
      representatives: [{
        ...sameRegisterOther,
        organizationRegistryKey: organizationRegistryKey(EE_IDENTITY),
      }],
    }),
    /failed its own evidence verification/,
  );
  // And recomputing nothing else, a person whose own fields were edited after
  // the builder ran is refused before the organization question is asked.
  assert.throws(
    () => fixtureRecord({
      representatives: [{ ...legitimate, sourceChannel: "REGISTRY_REST" }],
    }),
    /failed its own evidence verification/,
  );

  // The organization's own people are accepted, and a second organization's
  // record accepts its own.
  assert.ok(fixtureRecord({ representatives: [legitimate] }));
  assert.ok(fixtureRecord({ identity: EE_OTHER_IDENTITY }));
  assert.equal(
    currentItemsOr(fixtureRecord({ identity: EE_OTHER_IDENTITY }).registeredPersons, null).length,
    1,
  );
});

// ---------------------------------------------------------------------------
// Revision 3 P2-01 — retained observations are verified, not merely retained
// ---------------------------------------------------------------------------

/** A record's builder input: every member except the three derived ones. */
function recordInput(record) {
  const input = { ...record };
  for (const derived of ["recordVersion", "organizationRegistryKey", "recordDigest"]) {
    delete input[derived];
  }
  return input;
}

test("AI99 #3a R3-P2-01: a tampered historical observation fails integrity validation", () => {
  // A real refresh: today's retrieval failed, so last week's value is retained
  // in `lastKnownValue` and the superseded observation sits in `history`.
  const first = fixtureRecord();
  const failed = fixtureRecord({
    observedAt: LATER,
    absent: { organizationName: "UNAVAILABLE", registeredPersons: "UNAVAILABLE" },
  });
  const merged = refreshNormalizedRegistryRecord(first, failed);
  assert.equal(merged.organizationName.history.length, 1);
  assert.equal(lastKnownValueOr(merged.organizationName, null), "Fixture Organization OÜ");
  // The merged record is itself valid: append-only semantics are preserved and
  // nothing retained was dropped or rewritten.
  assert.ok(buildNormalizedRegistryRecord(recordInput(merged)));

  const input = recordInput(merged);
  const envelope = input.organizationName;

  // A superseded observation whose value was edited after the fact. Only
  // `current` was ever checked, so this verified exactly like a sound one — and
  // `history` is read as evidence.
  assert.throws(
    () => buildNormalizedRegistryRecord({
      ...input,
      organizationName: {
        ...envelope,
        history: [{ ...envelope.history[0], value: "Tampered Fixture OÜ" }],
      },
    }),
    /\(history\[0\]\) carries an evidence digest that does not cover/,
  );
  // The same for the retained last-known value, which `lastKnownValueOr` hands
  // straight to a caller.
  assert.throws(
    () => buildNormalizedRegistryRecord({
      ...input,
      organizationName: {
        ...envelope,
        lastKnownValue: { ...envelope.lastKnownValue, value: "Tampered Fixture OÜ" },
      },
    }),
    /\(lastKnownValue\) carries an evidence digest that does not cover/,
  );
  // A retained observation filed under another field's key is not this field's
  // evidence, whatever its own digest says.
  assert.throws
    (() => buildNormalizedRegistryRecord({
      ...input,
      organizationName: {
        ...envelope,
        history: [
          absentField("vatIdentifier", "UNAVAILABLE", fixtureProvenance("vatIdentifier")),
        ],
      },
    }),
    /\(history\[0\]\) is not a well-formed observed registry field/,
  );
  // A retained collection observation is covered the same way, including the
  // people inside it: a person from another organization cannot be hidden in
  // the history of a record that currently answers nothing.
  const persons = input.registeredPersons;
  assert.throws(
    () => buildNormalizedRegistryRecord({
      ...input,
      registeredPersons: {
        ...persons,
        lastAnswered: {
          ...persons.lastAnswered,
          items: [fixtureRepresentative({ organization: EE_OTHER_IDENTITY })],
        },
      },
    }),
    /carries an evidence digest that does not cover|belongs to another organization/,
  );

  // The refresh path validates the MERGED record too, so a tampered observation
  // cannot enter history by going around the builder.
  assert.throws(
    () => refreshNormalizedRegistryRecord(
      {
        ...first,
        organizationName: {
          ...first.organizationName,
          current: { ...first.organizationName.current, value: "Tampered Fixture OÜ" },
        },
      },
      failed,
    ),
    /carries an evidence digest that does not cover/,
  );
});
