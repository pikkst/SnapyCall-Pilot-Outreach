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
import {
  EE_IDENTITY,
  FIXTURE_OBSERVED_AT,
  FIXTURE_RESTRICTION,
  fixtureProvenance,
  fixtureRecord,
  fixtureRepresentative,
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
// Each vector is still a constant, recomputed once and pinned, so a later
// unintended change to the canonicalization still fails here.
test("AI99 #3a slice4: the record digest is pinned and covers every member", () => {
  assert.equal(
    fixtureRecord().recordDigest,
    "349ae03b837c9bbfc2885868018dc86fa7ead40b8d6362fe908d74d493a99289",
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
    "31706cc8bfb576b47c58b3b3891ae6fc134dbe7168175d37f8b35b1637ed8950",
  );
  // The record names the one register all fourteen fields came from.
  assert.equal(representative.sourceJurisdiction, "EE");
  assert.equal(representative.sourceRegisterCode, "EE_ARIREGISTER");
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
    () => buildRegistryPersonRecord({ ...fields, nationality: undefined }),
    /field nationality must be an observed registry field/,
  );
  assert.throws(
    () => buildRegistryPersonRecord({
      ...fields,
      nationality: absentField("countryOfResidence", "NOT_SUPPORTED",
        fixtureProvenance("countryOfResidence")),
    }),
    /field nationality carries provenance for another field/,
  );
  assert.throws(
    () => buildRegistryPersonRecord({ ...fields, fullName: { status: "VERIFIED_VALUE" } }),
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
  delete fields.personVersion;
  delete fields.evidenceDigest;
  delete fields.sourceJurisdiction;
  delete fields.sourceRegisterCode;
  return fields;
}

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
      () => buildRegistryPersonRecord({
        ...fields,
        [name]: absentField(name, "UNAVAILABLE", otherRegister(name)),
      }),
      /observed from a different register than the record/,
      `${name} from another register must be rejected`,
    );
  }
  // And with a real verified value on a string field, so the rejection is not
  // an artefact of the absent status.
  assert.throws(
    () => buildRegistryPersonRecord({
      ...fields,
      fullName: verifiedValue("fullName", "Fixture Esindaja", serializeText,
        otherRegister("fullName")),
    }),
    /observed from a different register than the record/,
  );
  // A WITHHELD field from another register, with its own restriction, is also
  // refused: a valid restriction does not make foreign provenance admissible.
  assert.throws(
    () => buildRegistryPersonRecord({
      ...fields,
      nationalIdentityCode: absentField("nationalIdentityCode", "WITHHELD",
        fixtureProvenance("nationalIdentityCode", {
          jurisdiction: "GB", registerCode: "UK_COMPANIES_HOUSE",
          channel: "REGISTRY_REST", restriction: FIXTURE_RESTRICTION,
        })),
    }),
    /observed from a different register than the record/,
  );

  // Cross-jurisdiction injection within the US: a California record with one
  // New York field. Both sides are individually valid, which is precisely why
  // the per-field check alone could not catch it.
  const caFields = personFields(fixtureStateRepresentative("CA"));
  assert.throws(
    () => buildRegistryPersonRecord({
      ...caFields,
      registeredRoleCode: verifiedValue(
        "registeredRoleCode", "MANAGER", serializeText, otherState("registeredRoleCode"),
      ),
    }),
    /observed from a different register than the record/,
  );
  // The consistent California record is accepted.
  assert.ok(buildRegistryPersonRecord(caFields));

  // Provenance is never inferred: a field whose provenance is missing or not a
  // field observation at all is refused rather than defaulted.
  for (const broken of [undefined, null, {}, "VERIFIED_VALUE", { status: "VERIFIED_VALUE" }]) {
    assert.throws(
      () => buildRegistryPersonRecord({ ...fields, nationality: broken }),
      /must be an observed registry field/,
    );
  }
  assert.throws(
    () => buildRegistryPersonRecord({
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
      () => buildRegistryPersonRecord({ ...fields, [name]: field }),
      /does not cover its own value, status and provenance/,
      `a tampered ${name} must be rejected`,
    );
  }
  // A well-shaped digest string is no longer sufficient on its own.
  assert.ok(isSha256Hex(tamperedDigest.provenance.evidenceDigest));

  // A complex value object is covered the same way as a string.
  assert.throws(
    () => buildRegistryPersonRecord({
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
