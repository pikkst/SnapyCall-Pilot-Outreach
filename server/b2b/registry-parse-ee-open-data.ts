// Slice 6 — offline parser for the Estonian open-data organization shape.
//
// Offline by construction: the only input is a value a caller already holds.
// There is no fetch, no file read and no path argument anywhere in this module,
// so it cannot acquire data of its own.
//
// Estonia is a SECONDARY REFERENCE jurisdiction, not the model for the generic
// contract. Under the accepted USA-first architecture the fifty state registers
// are the primary market; this parser exists because the Estonian open-data
// channel is the one path Phase 2R established as permitted for automated use
// without a contract, which makes it the only shape we can exercise the
// generic contracts against offline.
//
// Two consequences follow, and both are deliberate:
//
//   - Nothing in this file defines the generic contract. The record, field,
//     person-role and identity contracts are jurisdiction-neutral and live in
//     their own modules; this parser maps one register's field names onto them
//     and adds no field of its own.
//   - Its role vocabulary is Estonian. "JUHL" is classified through the
//     explicit per-register table in `registry-person-role.ts`, keyed by
//     register code, so an identically spelled code from some other register
//     would classify as UNKNOWN_ROLE rather than inheriting Estonian meaning.
//
// No parser is implemented for the UK register: its API data-reuse rights,
// including officer personal data, are unresolved (§16.1 item 1), and a parser
// would be the first step of blocked work. No parser is implemented for any US
// state: all fifty catalogue rows are NOT_ASSESSED, and writing a parser for an
// unverified source would be inventing its shape.
//
// Three parsing rules carry the "never invent an answer" requirement, and the
// distinction between them is the whole point:
//
//   key absent from the payload      -> UNAVAILABLE   (we did not obtain it)
//   key present and explicitly null  -> VERIFIED_EMPTY (the register says none)
//   capability says NOT_SUPPORTED    -> NOT_SUPPORTED  (the channel has no such field)
//
// A value that is present but unusable — oversized, control characters, markup —
// becomes UNAVAILABLE and is reported in `rejectedFields`. It is never cleaned
// up into a plausible value.
//
// Field names below are the register's documented open-data/XML names. Every
// value in the fixtures is synthetic.
import { comparableText, isCanonicalDate, isCanonicalInstant } from "./registry-canonical.ts";
import {
  type ProvenanceInput,
  type RegistryField,
  absentField,
  emptyCollection,
  verifiedCollection,
  verifiedValue,
  absentCollection,
} from "./registry-field.ts";
import { observeCollection, observeField } from "./registry-observation.ts";
import {
  type RegistryCapability,
  type RegistryFieldKey,
  fieldSupport,
} from "./registry-capability.ts";
import {
  type NormalizedRegistryIdentifier,
  normalizeRegistryIdentity,
} from "./registry-identity.ts";
import {
  type RegistryPersonRecord,
  type NormalizedRegistryRecord,
  boundedCodedValue,
  boundedPostalAddress,
  buildRegistryPersonRecord,
  buildNormalizedRegistryRecord,
  serializeCodedValue,
  serializeRegistryPerson,
  serializeNameElements,
  serializePostalAddress,
  serializeRepresentationRights,
  serializeText,
} from "./registry-record.ts";

/** Hard bounds, so an untrusted payload cannot be unbounded. */
export const MAX_PAYLOAD_BYTES = 262_144;
export const MAX_PERSON_ROWS = 200;

export const EE_OPEN_DATA_PARSER_VERSION = "ee-open-data-parser-v1";

export type ParseFailureReason =
  | "PAYLOAD_NOT_AN_OBJECT"
  | "PAYLOAD_TOO_LARGE"
  | "PAYLOAD_NOT_JSON"
  | "IDENTIFIER_UNUSABLE"
  | "ENTITY_TYPE_UNUSABLE"
  | "RETRIEVAL_METADATA_UNUSABLE";

export interface ParseRejection {
  readonly field: string;
  readonly code: "VALUE_UNUSABLE" | "ROW_UNUSABLE" | "TOO_MANY_ROWS";
}

export type RegistryParseResult =
  | {
      readonly ok: true;
      readonly record: NormalizedRegistryRecord;
      readonly rejectedFields: readonly ParseRejection[];
    }
  | { readonly ok: false; readonly reason: ParseFailureReason };

export interface RegistryRetrievalInput {
  readonly observedAt: string;
  readonly registerAsOf: string | null;
  readonly sourceLocator: string | null;
}

/** The provider-neutral parser shape, so a second register can be added later. */
export type RegistryRecordParser = (
  payload: unknown,
  retrieval: RegistryRetrievalInput,
  capability: RegistryCapability,
) => RegistryParseResult;

type RawRecord = Record<string, unknown>;

const hasKey = (payload: RawRecord, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(payload, key);

function payloadSizeOk(payload: unknown): boolean {
  try {
    return Buffer.byteLength(JSON.stringify(payload) ?? "", "utf8") <= MAX_PAYLOAD_BYTES;
  } catch {
    return false;
  }
}

interface FieldContext {
  readonly payload: RawRecord;
  readonly capability: RegistryCapability;
  readonly provenanceFor: (fieldKey: string, restricted: boolean) => ProvenanceInput;
  readonly rejections: ParseRejection[];
}

/**
 * Observe one scalar field from the payload, applying the three rules above.
 * `parse` returns null for a present-but-unusable value.
 */
function observeScalar<T>(
  ctx: FieldContext,
  fieldKey: string,
  capabilityKey: RegistryFieldKey,
  rawKey: string,
  parse: (raw: unknown) => T | null,
  serialize: (value: T) => string,
): RegistryField<T> {
  const support = fieldSupport(ctx.capability, capabilityKey);
  if (support === "NOT_SUPPORTED") {
    // The channel does not carry the field at all. Where the absence is a
    // documented restriction rather than a plain gap, the restriction is
    // attached by the caller through provenanceFor.
    return absentField<T>(fieldKey, "NOT_SUPPORTED", ctx.provenanceFor(fieldKey, false));
  }
  if (!hasKey(ctx.payload, rawKey)) {
    return absentField<T>(fieldKey, "UNAVAILABLE", ctx.provenanceFor(fieldKey, false));
  }
  const raw = ctx.payload[rawKey];
  if (raw === null || raw === "") {
    // The key is present and the register states there is no value.
    return absentField<T>(fieldKey, "VERIFIED_EMPTY", ctx.provenanceFor(fieldKey, false));
  }
  const value = parse(raw);
  if (value === null) {
    ctx.rejections.push(Object.freeze({ field: fieldKey, code: "VALUE_UNUSABLE" as const }));
    return absentField<T>(fieldKey, "UNAVAILABLE", ctx.provenanceFor(fieldKey, false));
  }
  return verifiedValue(fieldKey, value, serialize, ctx.provenanceFor(fieldKey, false));
}

const parseText = (max: number) => (raw: unknown): string | null => comparableText(raw, max);
const parseDate = (raw: unknown): string | null => {
  const text = comparableText(raw, 32);
  return text !== null && isCanonicalDate(text) ? text : null;
};

/**
 * One registry-card person row, in the register's documented field names.
 *
 * The organization identity is required, not optional: a person record is
 * observed FOR an organization, and the record contract derives the key it is
 * filed under from this identity rather than accepting one.
 */
function parsePersonRow(
  row: unknown,
  organization: NormalizedRegistryIdentifier,
  capability: RegistryCapability,
  provenanceFor: (fieldKey: string, restricted: boolean) => ProvenanceInput,
): RegistryPersonRecord | null {
  if (!row || typeof row !== "object") return null;
  const raw = row as RawRecord;
  const given = comparableText(raw.eesnimi, 120);
  const family = comparableText(raw.nimi_arinimi, 200);
  // A row with no usable name cannot be a representative claim about anyone.
  if (family === null && given === null) return null;
  const fullName = [given, family].filter(part => part !== null).join(" ").trim();
  if (!fullName) return null;
  const roleCode = comparableText(raw.isiku_roll, 32);
  // A person with no registered role is not evidence of representation.
  if (roleCode === null) return null;

  const supports = (key: RegistryFieldKey): boolean =>
    fieldSupport(capability, key) !== "NOT_SUPPORTED";

  const absentOrEmpty = <T>(fieldKey: string, rawKey: string, supported: boolean): RegistryField<T> => {
    if (!supported) return absentField<T>(fieldKey, "NOT_SUPPORTED", provenanceFor(fieldKey, false));
    if (!hasKey(raw, rawKey)) return absentField<T>(fieldKey, "UNAVAILABLE", provenanceFor(fieldKey, false));
    return absentField<T>(fieldKey, "VERIFIED_EMPTY", provenanceFor(fieldKey, false));
  };

  const dateField = (fieldKey: string, rawKey: string): RegistryField<string> => {
    if (!hasKey(raw, rawKey) || raw[rawKey] === null || raw[rawKey] === "") {
      return absentOrEmpty<string>(fieldKey, rawKey, true);
    }
    const date = parseDate(raw[rawKey]);
    return date === null
      ? absentField<string>(fieldKey, "UNAVAILABLE", provenanceFor(fieldKey, false))
      : verifiedValue(fieldKey, date, serializeText, provenanceFor(fieldKey, false));
  };

  const normalRule = comparableText(raw.esindusoiguse_normaalregulatsioonid, 400);
  const specialConditions = comparableText(raw.esindusoiguse_eritingimused, 400);
  const rightsObserved = normalRule !== null || specialConditions !== null;

  return buildRegistryPersonRecord({
    organization,
    fields: {
      fullName: verifiedValue("fullName", fullName, serializeText, provenanceFor("fullName", false)),
      nameElements: verifiedValue("nameElements", { given, family },
        serializeNameElements, provenanceFor("nameElements", false)),
      registeredRoleCode: verifiedValue("registeredRoleCode", roleCode,
        serializeText, provenanceFor("registeredRoleCode", false)),
      registeredRoleText: ((): RegistryField<string> => {
        const text = comparableText(raw.isiku_roll_tekstina, 200);
        if (!hasKey(raw, "isiku_roll_tekstina")) {
          return absentField<string>("registeredRoleText", "UNAVAILABLE",
            provenanceFor("registeredRoleText", false));
        }
        return text === null
          ? absentField<string>("registeredRoleText", "VERIFIED_EMPTY",
            provenanceFor("registeredRoleText", false))
          : verifiedValue("registeredRoleText", text, serializeText,
            provenanceFor("registeredRoleText", false));
      })(),
      representationRights: rightsObserved
        ? verifiedValue("representationRights", {
            // Verbatim register wording. Never rewritten or summarized.
            normalRuleText: normalRule,
            specialConditionsText: specialConditions,
            // Not structured in this channel: null, which is not "false".
            soleRepresentation: null,
            jointRepresentationGroups: null,
          }, serializeRepresentationRights, provenanceFor("representationRights", false))
        : absentField("representationRights", "UNAVAILABLE", provenanceFor("representationRights", false)),
      appointedOn: dateField("appointedOn", "algus_kpv"),
      terminatedOn: dateField("terminatedOn", "lopp_kpv"),
      dateOfBirth: absentOrEmpty("dateOfBirth", "synniaeg", supports("representativeDateOfBirth")),
      nationality: absentOrEmpty("nationality", "kodakondsus", false),
      countryOfResidence: absentOrEmpty("countryOfResidence", "aadress_riik", false),
      serviceAddress: absentOrEmpty("serviceAddress", "aadress", false),
      // Personal identification numbers were removed from the open-data files:
      // the restriction that imposes it is attached to the observation.
      nationalIdentityCode: fieldSupport(capability, "representativeNationalIdentityCode") === "NOT_SUPPORTED"
        ? absentField("nationalIdentityCode", "WITHHELD", provenanceFor("nationalIdentityCode", true))
        : absentOrEmpty("nationalIdentityCode", "isikukood_registrikood", true),
      crossCompanyPersonIdentifier: absentOrEmpty(
        "crossCompanyPersonIdentifier", "isiku_id", supports("crossCompanyPersonIdentifier"),
      ),
      // Never read from this channel, whatever a payload might contain: the
      // capability says the channel has no such field.
      registryPersonEmail: absentField("registryPersonEmail",
        fieldSupport(capability, "representativePersonEmail") === "NOT_SUPPORTED"
          ? "NOT_SUPPORTED" : "UNAVAILABLE",
        provenanceFor("registryPersonEmail", false)),
    },
  });
}

/**
 * Parse one synthetic Estonian open-data organization payload.
 *
 * Returns a failure only where no record can honestly exist: an unusable
 * identifier, an oversized payload, or unusable retrieval metadata. Everything
 * else becomes a status-carrying observation, because "we could not read this
 * field" is a fact about the field, not a reason to discard the organization.
 */
export const parseEeOpenDataOrganization: RegistryRecordParser = (
  payload,
  retrieval,
  capability,
) => {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return Object.freeze({ ok: false as const, reason: "PAYLOAD_NOT_AN_OBJECT" as const });
  }
  if (!payloadSizeOk(payload)) {
    return Object.freeze({ ok: false as const, reason: "PAYLOAD_TOO_LARGE" as const });
  }
  if (!retrieval || !isCanonicalInstant(retrieval.observedAt) ||
      (retrieval.registerAsOf !== null && !isCanonicalInstant(retrieval.registerAsOf))) {
    return Object.freeze({ ok: false as const, reason: "RETRIEVAL_METADATA_UNUSABLE" as const });
  }
  const raw = payload as RawRecord;

  const identity = normalizeRegistryIdentity({
    registerCode: capability.registerCode,
    jurisdiction: capability.jurisdiction,
    entityType: comparableText(raw.oiguslik_vorm, 32) ?? "",
    sourceIdentifier: String(raw.ariregistri_kood ?? ""),
  });
  if (!identity.ok) {
    return Object.freeze({
      ok: false as const,
      reason: identity.reason === "ENTITY_TYPE_UNUSABLE"
        ? ("ENTITY_TYPE_UNUSABLE" as const)
        : ("IDENTIFIER_UNUSABLE" as const),
    });
  }

  const rejections: ParseRejection[] = [];
  const provenanceFor = (fieldKey: string, restricted: boolean): ProvenanceInput => ({
    fieldKey,
    jurisdiction: capability.jurisdiction,
    registerCode: capability.registerCode,
    channel: capability.channel,
    sourceLocator: retrieval.sourceLocator,
    observedAt: retrieval.observedAt,
    registerAsOf: retrieval.registerAsOf,
    restriction: restricted
      ? {
          code: "OPEN_DATA_NO_PERSONAL_IDENTIFIER",
          sourceUrl: capability.access.automatedAccessSourceUrl ??
            "https://avaandmed.ariregister.rik.ee/en/downloading-open-data",
        }
      : null,
  });
  const ctx: FieldContext = { payload: raw, capability, provenanceFor, rejections };

  // Representatives
  const personRows = raw.kaardile_kantud_isikud;
  let representatives;
  if (!hasKey(raw, "kaardile_kantud_isikud")) {
    representatives = absentCollection<RegistryPersonRecord>(
      "registeredPersons", "UNAVAILABLE", provenanceFor("registeredPersons", false),
    );
  } else if (!Array.isArray(personRows)) {
    rejections.push(Object.freeze({ field: "registeredPersons", code: "VALUE_UNUSABLE" as const }));
    representatives = absentCollection<RegistryPersonRecord>(
      "registeredPersons", "UNAVAILABLE", provenanceFor("registeredPersons", false),
    );
  } else if (personRows.length > MAX_PERSON_ROWS) {
    // Truncating would silently misreport the registry card, so the collection
    // is unanswered instead.
    rejections.push(Object.freeze({ field: "registeredPersons", code: "TOO_MANY_ROWS" as const }));
    representatives = absentCollection<RegistryPersonRecord>(
      "registeredPersons", "UNAVAILABLE", provenanceFor("registeredPersons", false),
    );
  } else {
    const parsed: RegistryPersonRecord[] = [];
    let dropped = 0;
    for (const row of personRows) {
      const person = parsePersonRow(row, identity.identity, capability, provenanceFor);
      if (person === null) dropped += 1;
      else parsed.push(person);
    }
    if (dropped > 0) {
      rejections.push(Object.freeze({ field: "registeredPersons", code: "ROW_UNUSABLE" as const }));
    }
    representatives = parsed.length === 0
      ? (dropped > 0
          // Rows existed but none was usable: that is not an empty registry card.
          ? absentCollection<RegistryPersonRecord>(
              "registeredPersons", "UNAVAILABLE", provenanceFor("registeredPersons", false))
          : emptyCollection<RegistryPersonRecord>(
              "registeredPersons", provenanceFor("registeredPersons", false),
              { completeAsserted: true }))
      : verifiedCollection("registeredPersons", parsed, serializeRegistryPerson,
          provenanceFor("registeredPersons", false),
          // Completeness is asserted only when every row was usable.
          { completeAsserted: dropped === 0 });
  }

  const alternativeNamesRaw = raw.arinimed;
  let alternativeNames;
  if (!hasKey(raw, "arinimed")) {
    alternativeNames = absentCollection<string>(
      "alternativeNames", "UNAVAILABLE", provenanceFor("alternativeNames", false),
    );
  } else if (!Array.isArray(alternativeNamesRaw)) {
    rejections.push(Object.freeze({ field: "alternativeNames", code: "VALUE_UNUSABLE" as const }));
    alternativeNames = absentCollection<string>(
      "alternativeNames", "UNAVAILABLE", provenanceFor("alternativeNames", false),
    );
  } else {
    const names = alternativeNamesRaw
      .map(name => comparableText(name, 200))
      .filter((name): name is string => name !== null);
    if (names.length !== alternativeNamesRaw.length) {
      rejections.push(Object.freeze({ field: "alternativeNames", code: "VALUE_UNUSABLE" as const }));
    }
    alternativeNames = names.length === 0
      ? emptyCollection<string>("alternativeNames", provenanceFor("alternativeNames", false),
        { completeAsserted: names.length === alternativeNamesRaw.length })
      : verifiedCollection("alternativeNames", names, serializeText,
        provenanceFor("alternativeNames", false),
        { completeAsserted: names.length === alternativeNamesRaw.length });
  }

  const record = buildNormalizedRegistryRecord({
    identity: identity.identity,
    organizationName: observeField("organizationName", observeScalar(
      ctx, "organizationName", "organizationName", "nimi", parseText(200), serializeText,
    )),
    alternativeNames: observeCollection("alternativeNames", alternativeNames),
    legalForm: observeField("legalForm", observeScalar(
      ctx, "legalForm", "legalForm", "oiguslik_vorm",
      raw2 => {
        const code = comparableText(raw2, 32);
        return code === null ? null : boundedCodedValue(code, raw.oigusliku_vormi_alaliik);
      },
      serializeCodedValue,
    )),
    entityStatus: observeField("entityStatus", observeScalar(
      ctx, "entityStatus", "entityStatus", "staatus",
      raw2 => {
        const code = comparableText(raw2, 32);
        return code === null ? null : boundedCodedValue(code, raw.staatus_tekstina);
      },
      serializeCodedValue,
    )),
    registeredAddress: observeField("registeredAddress", observeScalar(
      ctx, "registeredAddress", "registeredAddress", "aadress",
      raw2 => {
        if (!raw2 || typeof raw2 !== "object") return null;
        const address = boundedPostalAddress(raw2 as RawRecord);
        return Object.values(address).some(value => value !== null) ? address : null;
      },
      serializePostalAddress,
    )),
    activityClassification: observeCollection("activityClassification", absentCollection(
      "activityClassification",
      fieldSupport(capability, "activityClassification") === "NOT_SUPPORTED" ? "NOT_SUPPORTED" : "UNAVAILABLE",
      provenanceFor("activityClassification", false),
    )),
    incorporationDate: observeField("incorporationDate", observeScalar(
      ctx, "incorporationDate", "incorporationDate", "esmaregistreerimise_kpv", parseDate, serializeText,
    )),
    vatIdentifier: observeField("vatIdentifier", observeScalar(
      ctx, "vatIdentifier", "vatIdentifier", "kmkr_number", parseText(64), serializeText,
    )),
    // Organization-level contact observations only. Nothing here can become a
    // person's mailbox, in this module or any later one.
    organizationEmail: observeField("organizationEmail", observeScalar(
      ctx, "organizationEmail", "organizationEmail", "sidevahend_email", parseText(254), serializeText,
    )),
    organizationPhone: observeField("organizationPhone", observeScalar(
      ctx, "organizationPhone", "organizationPhone", "sidevahend_tel", parseText(64), serializeText,
    )),
    declaredWebsite: observeField("declaredWebsite", observeScalar(
      ctx, "declaredWebsite", "declaredWebsite", "sidevahend_www", parseText(2048), serializeText,
    )),
    registeredPersons: observeCollection("registeredPersons", representatives),
    retrieval: {
      channel: capability.channel,
      sourceLocator: retrieval.sourceLocator,
      observedAt: retrieval.observedAt,
      registerAsOf: retrieval.registerAsOf,
      capabilityVersion: capability.capabilityVersion,
      adapterPolicyVersion: capability.adapterPolicyVersion,
    },
  });

  return Object.freeze({
    ok: true as const,
    record,
    rejectedFields: Object.freeze([...rejections]),
  });
};

/**
 * Parse a JSON text payload. Separate from the object parser so that malformed
 * JSON is a named failure rather than an exception escaping into a caller.
 */
export function parseEeOpenDataOrganizationJson(
  text: string,
  retrieval: RegistryRetrievalInput,
  capability: RegistryCapability,
): RegistryParseResult {
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > MAX_PAYLOAD_BYTES) {
    return Object.freeze({ ok: false as const, reason: "PAYLOAD_TOO_LARGE" as const });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return Object.freeze({ ok: false as const, reason: "PAYLOAD_NOT_JSON" as const });
  }
  return parseEeOpenDataOrganization(payload, retrieval, capability);
}
