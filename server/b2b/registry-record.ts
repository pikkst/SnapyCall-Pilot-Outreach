// Slice 4 — NormalizedRegistryRecord and RegistryPersonRecord.
//
// Three properties are load-bearing:
//
//   1. Every organization field is an append-only observation envelope
//      (§16.2 correction 4), so a failed refresh cannot erase what the register
//      previously told us, and a historical value can never be read as the
//      current one by accident.
//   2. `organizationEmail` is an organization-level observation and has no path
//      to a person. There is deliberately no field on this record that could
//      carry "the director's email": the only person-attributed registry email
//      lives on the representative record, and it is not evidence (§16.1 item 2).
//   3. `declaredWebsite` is a register-declared CLAIM. It is named so that
//      nobody mistakes it for a corroborated host, and host corroboration is a
//      separate contract.
//
// There is no beneficial-ownership field anywhere in this module: it is out of
// scope by directive, so it is unrepresentable rather than merely unused.
//
// This module performs no I/O and holds no state.
import {
  canonicalDigest,
  comparableText,
  isCanonicalDate,
  isCanonicalInstant,
  isSha256Hex,
} from "./registry-canonical.ts";
import {
  type FieldIntegrityFailure,
  type FieldStatus,
  type RegistryAccessChannel,
  type RegistryField,
  type ValueSerializer,
  fieldIntegrityFailure,
  isRegistryAccessChannel,
} from "./registry-field.ts";
import {
  type ObservationIntegrityFailure,
  type ObservedCollection,
  type ObservedField,
  observedCollectionDigest,
  observedCollectionIntegrityFailure,
  observedFieldDigest,
  observedFieldIntegrityFailure,
  refreshObservedCollection,
  refreshObservedField,
  retainedCollectionObservations,
} from "./registry-observation.ts";
import type { NormalizedRegistryIdentifier } from "./registry-identity.ts";
import { organizationRegistryKey } from "./registry-identity.ts";
import { registerMatchesJurisdiction } from "./registry-jurisdiction.ts";
import type { RegistryFieldKey } from "./registry-capability.ts";

export const REGISTRY_RECORD_VERSION = "b2b-registry-record-v1";
export const REGISTRY_PERSON_VERSION = "b2b-registry-person-v1";

/** A register's own code plus the text it publishes for it. Never rewritten. */
export interface CodedValue {
  readonly code: string | null;
  readonly text: string | null;
}

export interface PostalAddress {
  readonly country: string | null;
  readonly region: string | null;
  readonly locality: string | null;
  readonly street: string | null;
  readonly postalCode: string | null;
  /** The register's own one-line rendering, where it supplies one. */
  readonly formatted: string | null;
}

export interface ActivityCode {
  readonly scheme: string;
  readonly code: string;
  readonly text: string | null;
  readonly isPrimary: boolean | null;
}

export interface RepresentationRights {
  /** Register's own wording. Free text in every source examined. */
  readonly normalRuleText: string | null;
  readonly specialConditionsText: string | null;
  /** Structured only where the register supplies it. null is not "false". */
  readonly soleRepresentation: boolean | null;
  readonly jointRepresentationGroups: readonly string[] | null;
}

/** Partial by law in several registers; the status carries the restriction. */
export interface PartialDateOfBirth {
  readonly year: number;
  readonly month: number;
  readonly day: number | null;
}

export interface PersonNameElements {
  readonly given: string | null;
  readonly family: string | null;
}

// ---------------------------------------------------------------------------
// Value-object serializers. Each is explicit, so a digest is never taken over
// an implicit String(x) and two different objects cannot serialize alike.
// ---------------------------------------------------------------------------

const part = (value: string | null): string =>
  value === null ? "~" : `${Buffer.byteLength(value, "utf8")}:${value}`;

export const serializeText = (value: string): string => part(value);
export const serializeCodedValue = (value: CodedValue): string =>
  `coded${part(value.code)}${part(value.text)}`;
export const serializePostalAddress = (value: PostalAddress): string =>
  `addr${part(value.country)}${part(value.region)}${part(value.locality)}` +
  `${part(value.street)}${part(value.postalCode)}${part(value.formatted)}`;
export const serializeActivityCode = (value: ActivityCode): string =>
  `act${part(value.scheme)}${part(value.code)}${part(value.text)}` +
  `${part(value.isPrimary === null ? null : String(value.isPrimary))}`;
export const serializeRepresentationRights = (value: RepresentationRights): string =>
  `rights${part(value.normalRuleText)}${part(value.specialConditionsText)}` +
  `${part(value.soleRepresentation === null ? null : String(value.soleRepresentation))}` +
  `${part(value.jointRepresentationGroups === null ? null : value.jointRepresentationGroups.join("\u0000"))}`;
export const serializePartialDateOfBirth = (value: PartialDateOfBirth): string =>
  `dob${part(String(value.year))}${part(String(value.month))}` +
  `${part(value.day === null ? null : String(value.day))}`;
export const serializeNameElements = (value: PersonNameElements): string =>
  `name${part(value.given)}${part(value.family)}`;

// ---------------------------------------------------------------------------
// Registered person
// ---------------------------------------------------------------------------

/**
 * A person a register lists in connection with the organization, exactly as
 * that register reported them. Every member is a status-carrying observation,
 * so a register that does not publish representation rights yields
 * NOT_SUPPORTED rather than an empty-looking value.
 *
 * It is NOT a legal representative. US state registers list registered agents,
 * incorporators, organizers, officers, directors, managers and members, and
 * those roles mean different things; a container called "legal representatives"
 * would promote a commercial registered-agent company into a decision-maker by
 * naming alone. The verbatim `registeredRoleCode` / `registeredRoleText` are
 * what the source said; the classification and the authority gates live in
 * `registry-person-role.ts` and refuse agents, organizers and unclassifiable
 * titles by category.
 *
 * `registryPersonEmail` exists because one register documents such a field. It
 * is present-but-uninterpretable by CTO disposition and never satisfies
 * named-person email evidence; the evidence contracts in slice 7 refuse it.
 */
export interface RegistryPersonRecord {
  readonly personVersion: typeof REGISTRY_PERSON_VERSION;
  /**
   * The organization this person was observed IN CONNECTION WITH, derived from
   * the identity the record was built for and never accepted as a bare key.
   *
   * A person record carried no organization at all before, so nothing in it
   * said which organization's register entry it came from: a structurally valid
   * person from one organization could be filed on another organization's
   * record and would verify, because its own digest covered only its own
   * fields. The parent-record builder now refuses a person whose key is not its
   * own, which is what makes cross-organization injection detectable rather
   * than merely unlikely.
   */
  readonly organizationRegistryKey: string;
  /**
   * The one register and access channel every field on this record was observed
   * from, derived from the fields themselves and never accepted from a caller.
   *
   * It exists because a person record is the unit that the role contracts
   * interpret, and interpreting it requires knowing whose vocabulary applies.
   * Without these members a consumer had to pick one field's provenance and
   * hope the rest agreed, and nothing checked that they did.
   *
   * The channel is part of that agreement: an open-data bulk extract and a REST
   * reply are different source-access conditions, published under different
   * terms and completeness, and a record assembled from both would present one
   * provenance for evidence that has two. Observations from separate channels
   * stay separate records.
   */
  readonly sourceJurisdiction: string;
  readonly sourceRegisterCode: string;
  readonly sourceChannel: RegistryAccessChannel;
  readonly fullName: RegistryField<string>;
  readonly nameElements: RegistryField<PersonNameElements>;
  /** Verbatim registered role. Never rewritten, never mapped away. */
  readonly registeredRoleCode: RegistryField<string>;
  readonly registeredRoleText: RegistryField<string>;
  readonly representationRights: RegistryField<RepresentationRights>;
  readonly appointedOn: RegistryField<string>;
  readonly terminatedOn: RegistryField<string>;
  readonly dateOfBirth: RegistryField<PartialDateOfBirth>;
  readonly nationality: RegistryField<string>;
  readonly countryOfResidence: RegistryField<string>;
  readonly serviceAddress: RegistryField<PostalAddress>;
  readonly nationalIdentityCode: RegistryField<string>;
  readonly crossCompanyPersonIdentifier: RegistryField<string>;
  readonly registryPersonEmail: RegistryField<string>;
  readonly evidenceDigest: string;
}

export const REGISTRY_PERSON_DIGEST_DOMAIN = "b2b.registry.person";

const PERSON_FIELD_ORDER = Object.freeze([
  "fullName", "nameElements", "registeredRoleCode", "registeredRoleText",
  "representationRights", "appointedOn", "terminatedOn", "dateOfBirth",
  "nationality", "countryOfResidence", "serviceAddress", "nationalIdentityCode",
  "crossCompanyPersonIdentifier", "registryPersonEmail",
] as const);

export type RegistryPersonFieldName = (typeof PERSON_FIELD_ORDER)[number];

export type RegistryPersonFields = {
  readonly [K in RegistryPersonFieldName]: K extends "nameElements"
    ? RegistryField<PersonNameElements>
    : K extends "representationRights"
      ? RegistryField<RepresentationRights>
      : K extends "dateOfBirth"
        ? RegistryField<PartialDateOfBirth>
        : K extends "serviceAddress"
          ? RegistryField<PostalAddress>
          : RegistryField<string>;
};

/**
 * A serializer for an arbitrary field value.
 *
 * The cast is the deliberate narrow point where a value-object serializer is
 * used through a type-erased map. Every entry in the two maps below is paired
 * with the field whose declared type it serializes, and `RegistryPersonFields`
 * / `NormalizedRegistryRecord` fix those types, so the erasure cannot be wrong
 * for a field the builders accept.
 */
const erased = <T>(serialize: ValueSerializer<T>): ValueSerializer<unknown> =>
  serialize as unknown as ValueSerializer<unknown>;

/**
 * The serializer each person field's value was canonicalized with.
 *
 * Verifying a stored evidence digest means recomputing it over the value, and
 * that needs the exact serializer the value was built with. Holding the map
 * here — beside the field order the digest already depends on — is what lets
 * `buildRegistryPersonRecord` check integrity rather than merely check that a
 * digest-shaped string is present.
 */
const PERSON_FIELD_SERIALIZERS: Readonly<Record<RegistryPersonFieldName, ValueSerializer<unknown>>> =
  Object.freeze({
    fullName: erased(serializeText),
    nameElements: erased(serializeNameElements),
    registeredRoleCode: erased(serializeText),
    registeredRoleText: erased(serializeText),
    representationRights: erased(serializeRepresentationRights),
    appointedOn: erased(serializeText),
    terminatedOn: erased(serializeText),
    dateOfBirth: erased(serializePartialDateOfBirth),
    nationality: erased(serializeText),
    countryOfResidence: erased(serializeText),
    serviceAddress: erased(serializePostalAddress),
    nationalIdentityCode: erased(serializeText),
    crossCompanyPersonIdentifier: erased(serializeText),
    registryPersonEmail: erased(serializeText),
  });

/** Human-readable cause for an integrity failure, for a thrown TypeError. */
const integrityReason = (failure: FieldIntegrityFailure): string =>
  failure === "EVIDENCE_DIGEST_MISMATCH"
    ? "carries an evidence digest that does not cover its own value, status and provenance"
    : failure === "VALUE_NOT_SERIALIZABLE"
      ? "carries a value that cannot be canonicalized"
      : "is not a well-formed observed registry field";

/** The one register, jurisdiction and channel a person record's fields agree on. */
interface PersonRecordSource {
  readonly jurisdiction: string;
  readonly registerCode: string;
  readonly channel: RegistryAccessChannel;
}

/**
 * The single source every one of the fourteen fields was observed from, or a
 * named disagreement.
 *
 * Jurisdiction, register and channel are all part of one answer because they
 * describe one retrieval: a record whose fields disagree on any of the three
 * was assembled from more than one observation of more than one source, and no
 * single provenance describes it.
 */
type PersonSourceResult =
  | { readonly ok: true; readonly source: PersonRecordSource }
  | {
      readonly ok: false;
      /** The field the disagreement was found at, or null for the record-wide rule. */
      readonly field: RegistryPersonFieldName | null;
      readonly reason:
        | "FIELD_NOT_OBSERVED"
        | "FIELD_KEY_MISMATCH"
        | "SOURCE_DISAGREEMENT"
        /** The agreed register does not issue identities for the agreed jurisdiction. */
        | "SOURCE_NOT_ISSUABLE";
    };

/**
 * Derive the one source the fourteen fields agree on, without computing a
 * digest. Shared by the builder and the verifier so the invariant has exactly
 * one implementation.
 */
function personRecordSource(
  fields: Record<string, RegistryField<unknown>>,
): PersonSourceResult {
  let source: PersonRecordSource | null = null;
  for (const name of PERSON_FIELD_ORDER) {
    const field = fields[name];
    if (!field || typeof field.status !== "string" || !field.provenance) {
      return Object.freeze({ ok: false as const, field: name, reason: "FIELD_NOT_OBSERVED" as const });
    }
    if (field.provenance.fieldKey !== name) {
      return Object.freeze({ ok: false as const, field: name, reason: "FIELD_KEY_MISMATCH" as const });
    }
    const { jurisdiction, registerCode, channel } = field.provenance;
    if (source === null) {
      source = Object.freeze({ jurisdiction, registerCode, channel });
    } else if (jurisdiction !== source.jurisdiction || registerCode !== source.registerCode ||
               channel !== source.channel) {
      return Object.freeze({ ok: false as const, field: name, reason: "SOURCE_DISAGREEMENT" as const });
    }
  }
  if (source === null || !isRegistryAccessChannel(source.channel) ||
      !registerMatchesJurisdiction(source.registerCode, source.jurisdiction)) {
    return Object.freeze({
      ok: false as const,
      field: null,
      reason: "SOURCE_NOT_ISSUABLE" as const,
    });
  }
  return Object.freeze({ ok: true as const, source });
}

function personEvidenceDigest(
  organizationRegistryKey: string,
  source: PersonRecordSource,
  parts: readonly (string | null)[],
): string {
  return canonicalDigest(REGISTRY_PERSON_DIGEST_DOMAIN, [
    REGISTRY_PERSON_VERSION,
    organizationRegistryKey,
    source.jurisdiction,
    source.registerCode,
    source.channel,
    ...parts,
  ]);
}

export interface RegistryPersonRecordInput {
  /**
   * The organization the register listed this person for. The record is keyed
   * by the DERIVED key, so a caller cannot file a person under a key that does
   * not belong to the identity it names.
   */
  readonly organization: NormalizedRegistryIdentifier;
  readonly fields: RegistryPersonFields;
}

/**
 * Build a representative record. Every field must be supplied explicitly, in a
 * declared status: there is no default, because a defaulted field would be an
 * unobserved claim. The digest covers all fourteen, in a fixed order, together
 * with the organization they were observed for and the single register,
 * jurisdiction and channel they were all observed from.
 *
 * Four checks run, and each closes a distinct way an unsound record could
 * previously be assembled:
 *
 *   1. The field key must match the slot. (Unchanged.)
 *   2. The stored evidence digest must actually cover the field's value, status
 *      and provenance. Previously any 64-hex string was accepted, so a field
 *      whose value had been replaced after construction, or whose status or
 *      restriction had been edited, was indistinguishable from a sound one.
 *   3. Every field must come from ONE register, jurisdiction AND access
 *      channel. Register and jurisdiction were already checked; the channel was
 *      not, so a record could carry an open-data name beside a REST role and
 *      present a single provenance for evidence collected under two different
 *      source-access conditions.
 *   4. The organization identity must own the register the fields came from,
 *      and the record is keyed by the DERIVED organization key. A person record
 *      carried no organization before, so nothing in it distinguished one
 *      organization's officer from another's.
 */
export function buildRegistryPersonRecord(
  input: RegistryPersonRecordInput,
): RegistryPersonRecord {
  const organization = input?.organization;
  const fields = input?.fields;
  if (!organization || typeof organization !== "object" || !fields || typeof fields !== "object") {
    throw new TypeError("A representative record requires an organization identity and its fields");
  }
  // Throws for an identity that is incomplete, for a register that issues no
  // identities, and for a register paired with a jurisdiction it does not issue
  // for. The key is derived here and never accepted as a string.
  const key = organizationRegistryKey(organization);

  const typed = fields as unknown as Record<string, RegistryField<unknown>>;
  const derived = personRecordSource(typed);
  if (!derived.ok) {
    if (derived.reason === "FIELD_NOT_OBSERVED") {
      throw new TypeError(
        `Representative field ${derived.field} must be an observed registry field`,
      );
    }
    if (derived.reason === "FIELD_KEY_MISMATCH") {
      throw new TypeError(
        `Representative field ${derived.field} carries provenance for another field`,
      );
    }
    if (derived.reason === "SOURCE_NOT_ISSUABLE") {
      throw new TypeError(
        "A representative record requires one register that issues identities for its jurisdiction",
      );
    }
    throw new TypeError(
      `Representative field ${derived.field} was observed from a different register, ` +
      "jurisdiction or channel than the record",
    );
  }
  const source = derived.source;
  if (source.jurisdiction !== organization.jurisdiction ||
      source.registerCode !== organization.registerCode) {
    // The fields were observed from a register other than the one the
    // organization is identified in, so this person is not this organization's
    // register entry however well each field verifies on its own.
    throw new TypeError(
      "A representative record was observed from a different register than its organization",
    );
  }

  const parts: (string | null)[] = [];
  for (const name of PERSON_FIELD_ORDER) {
    const field = typed[name]!;
    const failure = fieldIntegrityFailure(field, PERSON_FIELD_SERIALIZERS[name]);
    if (failure !== null) {
      throw new TypeError(`Representative field ${name} ${integrityReason(failure)}`);
    }
    parts.push(field.status, field.provenance.evidenceDigest);
  }

  return Object.freeze({
    personVersion: REGISTRY_PERSON_VERSION,
    organizationRegistryKey: key,
    sourceJurisdiction: source.jurisdiction,
    sourceRegisterCode: source.registerCode,
    sourceChannel: source.channel,
    ...fields,
    evidenceDigest: personEvidenceDigest(key, source, parts),
  }) as RegistryPersonRecord;
}

/**
 * Re-verify a person record that was built elsewhere: every field's digest, the
 * one-source rule, the organization key it is filed under, and the record
 * digest over all of it.
 *
 * `buildRegistryPersonRecord` enforces this at construction, but a record that
 * arrives as data — from a collection item, a test, or any caller that
 * assembled the object literally — has never been through it. It is also the
 * check that catches a record mutated AFTER construction, which is why the role
 * contracts run it before interpreting anything a record claims.
 */
export function verifyRegistryPersonRecord(person: RegistryPersonRecord): boolean {
  if (!person || person.personVersion !== REGISTRY_PERSON_VERSION) return false;
  if (!isSha256Hex(person.evidenceDigest) || !isSha256Hex(person.organizationRegistryKey)) {
    return false;
  }
  const derived = personRecordSource(person as unknown as Record<string, RegistryField<unknown>>);
  if (!derived.ok) return false;
  const source = derived.source;
  if (source.jurisdiction !== person.sourceJurisdiction ||
      source.registerCode !== person.sourceRegisterCode ||
      source.channel !== person.sourceChannel) {
    // The record's own summary of its provenance disagrees with its fields.
    return false;
  }
  const parts: (string | null)[] = [];
  for (const name of PERSON_FIELD_ORDER) {
    const field = (person as unknown as Record<string, RegistryField<unknown>>)[name]!;
    if (fieldIntegrityFailure(field, PERSON_FIELD_SERIALIZERS[name]) !== null) return false;
    parts.push(field.status, field.provenance.evidenceDigest);
  }
  return personEvidenceDigest(person.organizationRegistryKey, source, parts) ===
    person.evidenceDigest;
}

export const serializeRegistryPerson = (value: RegistryPersonRecord): string =>
  part(value.evidenceDigest);

// ---------------------------------------------------------------------------
// Normalized registry record
// ---------------------------------------------------------------------------

export interface RecordRetrievalMeta {
  readonly channel: RegistryAccessChannel;
  readonly sourceLocator: string | null;
  readonly observedAt: string;
  readonly registerAsOf: string | null;
  readonly capabilityVersion: string;
  readonly adapterPolicyVersion: string;
}

export interface NormalizedRegistryRecord {
  readonly recordVersion: typeof REGISTRY_RECORD_VERSION;
  readonly identity: NormalizedRegistryIdentifier;
  readonly organizationRegistryKey: string;

  readonly organizationName: ObservedField<string>;
  readonly alternativeNames: ObservedCollection<string>;
  readonly legalForm: ObservedField<CodedValue>;
  readonly entityStatus: ObservedField<CodedValue>;
  readonly registeredAddress: ObservedField<PostalAddress>;
  readonly activityClassification: ObservedCollection<ActivityCode>;
  readonly incorporationDate: ObservedField<string>;
  readonly vatIdentifier: ObservedField<string>;

  /** Organization-level only. There is no person-level counterpart here. */
  readonly organizationEmail: ObservedField<string>;
  readonly organizationPhone: ObservedField<string>;
  /** A register-declared claim, not a corroborated host. */
  readonly declaredWebsite: ObservedField<string>;

  /** Every person the register listed, in any role. Not a representative list. */
  readonly registeredPersons: ObservedCollection<RegistryPersonRecord>;

  readonly retrieval: RecordRetrievalMeta;
  readonly recordDigest: string;
}

const RECORD_FIELD_NAMES = Object.freeze([
  "organizationName", "legalForm", "entityStatus", "registeredAddress",
  "incorporationDate", "vatIdentifier", "organizationEmail", "organizationPhone",
  "declaredWebsite",
] as const);

const RECORD_COLLECTION_NAMES = Object.freeze([
  "alternativeNames", "activityClassification", "registeredPersons",
] as const);

export type RecordFieldName = (typeof RECORD_FIELD_NAMES)[number];
export type RecordCollectionName = (typeof RECORD_COLLECTION_NAMES)[number];

/** The serializer each organization-level member's value was canonicalized with. */
const RECORD_FIELD_SERIALIZERS: Readonly<Record<RecordFieldName, ValueSerializer<unknown>>> =
  Object.freeze({
    organizationName: erased(serializeText),
    legalForm: erased(serializeCodedValue),
    entityStatus: erased(serializeCodedValue),
    registeredAddress: erased(serializePostalAddress),
    incorporationDate: erased(serializeText),
    vatIdentifier: erased(serializeText),
    organizationEmail: erased(serializeText),
    organizationPhone: erased(serializeText),
    declaredWebsite: erased(serializeText),
  });

const RECORD_COLLECTION_SERIALIZERS: Readonly<Record<RecordCollectionName, ValueSerializer<unknown>>> =
  Object.freeze({
    alternativeNames: erased(serializeText),
    activityClassification: erased(serializeActivityCode),
    registeredPersons: erased(serializeRegistryPerson),
  });

/** `history[2]`, or just `current`, for an integrity failure message. */
const slotLabel = (failure: ObservationIntegrityFailure): string =>
  failure.index === null ? failure.slot : `${failure.slot}[${failure.index}]`;

/** The members every record evidence check runs over, build or refresh. */
type RecordEvidence = {
  readonly [K in RecordFieldName]: ObservedField<unknown>;
} & {
  readonly [K in RecordCollectionName]: ObservedCollection<unknown>;
} & {
  readonly identity: NormalizedRegistryIdentifier;
  readonly organizationRegistryKey: string;
};

/**
 * Every retained observation on the record must verify, and every registered
 * person must belong to THIS organization.
 *
 * Two gaps are closed here.
 *
 * R3-P2-01, history: only `current` was ever checked. `lastKnownValue`,
 * `lastAnswered` and `history` are read as evidence through
 * `lastKnownValueOr` / `lastAnsweredItemsOr`, and a retained observation whose
 * value had been edited after the fact verified exactly like a sound one. The
 * append-only semantics are untouched: nothing is dropped or rewritten, and a
 * failed refresh still retains everything it held. An invalid retained
 * observation now makes the record refuse to build instead of being trusted.
 *
 * R3-P1-04, nested people: a registered person is itself an evidence record, and
 * the collection fold covers only each person's own digest claim. Verifying
 * that claim says the person is internally sound; it does not say the person is
 * this organization's. A structurally valid officer of another organization —
 * or of another register entirely — was admissible merely because its own
 * digest verified. Four facts are now required of every person, in every
 * retained observation: the organization key, the jurisdiction, the register,
 * and the access channel of the observation that carries them.
 */
function assertRecordEvidence(record: RecordEvidence): void {
  const identity = record.identity;
  for (const name of RECORD_FIELD_NAMES) {
    const failure = observedFieldIntegrityFailure(
      record[name] as ObservedField<unknown>, RECORD_FIELD_SERIALIZERS[name],
    );
    if (failure !== null) {
      throw new TypeError(
        `Record field ${name} (${slotLabel(failure)}) ${integrityReason(failure.failure)}`,
      );
    }
  }
  for (const name of RECORD_COLLECTION_NAMES) {
    const failure = observedCollectionIntegrityFailure(
      record[name] as ObservedCollection<unknown>, RECORD_COLLECTION_SERIALIZERS[name],
    );
    if (failure !== null) {
      throw new TypeError(
        `Record collection ${name} (${slotLabel(failure)}) ${integrityReason(failure.failure)}`,
      );
    }
  }

  const persons = record.registeredPersons as ObservedCollection<RegistryPersonRecord>;
  for (const [slot, index, observation] of retainedCollectionObservations(persons)) {
    if (observation.status !== "VERIFIED_VALUE") continue;
    const where = slotLabel({ slot, index, failure: "FIELD_MALFORMED" });
    for (const person of observation.items) {
      if (!verifyRegistryPersonRecord(person)) {
        throw new TypeError(
          `A registered person record (${where}) failed its own evidence verification`,
        );
      }
      if (person.organizationRegistryKey !== record.organizationRegistryKey) {
        // Same register or another one: either way this person was observed for
        // a different organization, and its own digest cannot say otherwise.
        throw new TypeError(
          `A registered person record (${where}) belongs to another organization`,
        );
      }
      if (person.sourceJurisdiction !== identity.jurisdiction ||
          person.sourceRegisterCode !== identity.registerCode) {
        throw new TypeError(
          `A registered person record (${where}) was observed from a different register`,
        );
      }
      if (person.sourceChannel !== observation.provenance.channel) {
        // The person list was read through one channel; this person was not.
        throw new TypeError(
          `A registered person record (${where}) was observed through a different channel`,
        );
      }
    }
  }
}

export const REGISTRY_RECORD_DIGEST_DOMAIN = "b2b.registry.record";

export function registryRecordDigest(
  record: Omit<NormalizedRegistryRecord, "recordDigest">,
): string {
  const parts: (string | null)[] = [
    REGISTRY_RECORD_VERSION,
    record.organizationRegistryKey,
    record.identity.normalizationPolicyVersion,
    record.retrieval.channel,
    record.retrieval.sourceLocator,
    record.retrieval.observedAt,
    record.retrieval.registerAsOf,
    record.retrieval.capabilityVersion,
    record.retrieval.adapterPolicyVersion,
  ];
  for (const name of RECORD_FIELD_NAMES) {
    parts.push(observedFieldDigest(record[name] as ObservedField<unknown>));
  }
  for (const name of RECORD_COLLECTION_NAMES) {
    parts.push(observedCollectionDigest(record[name] as ObservedCollection<unknown>));
  }
  return canonicalDigest(REGISTRY_RECORD_DIGEST_DOMAIN, parts);
}

function validateRetrieval(retrieval: RecordRetrievalMeta): RecordRetrievalMeta {
  if (!retrieval || !isRegistryAccessChannel(retrieval.channel)) {
    throw new TypeError("A record retrieval requires a known access channel");
  }
  if (!isCanonicalInstant(retrieval.observedAt)) {
    throw new TypeError("A record retrieval requires a canonical observedAt");
  }
  if (retrieval.registerAsOf !== null && !isCanonicalInstant(retrieval.registerAsOf)) {
    throw new TypeError("registerAsOf must be a canonical instant when present");
  }
  const locator = retrieval.sourceLocator;
  if (locator !== null &&
      (typeof locator !== "string" || locator.length > 2048 ||
        !(locator.startsWith("https://") || locator.startsWith("urn:")))) {
    throw new TypeError("A record source locator must be an https URL or a urn");
  }
  if (comparableText(retrieval.capabilityVersion, 64) === null ||
      comparableText(retrieval.adapterPolicyVersion, 64) === null) {
    throw new TypeError("A record retrieval must name its capability and adapter policy versions");
  }
  return Object.freeze({
    channel: retrieval.channel,
    sourceLocator: locator,
    observedAt: retrieval.observedAt,
    registerAsOf: retrieval.registerAsOf,
    capabilityVersion: retrieval.capabilityVersion,
    adapterPolicyVersion: retrieval.adapterPolicyVersion,
  });
}

export type NormalizedRegistryRecordInput =
  Omit<NormalizedRegistryRecord, "recordVersion" | "organizationRegistryKey" | "recordDigest">;

/**
 * Build a normalized record. The registry key is DERIVED from the identity, not
 * accepted from the caller: a record cannot be filed under a key that does not
 * belong to the identity it carries.
 *
 * Every observation's provenance must agree with the record's identity and
 * retrieval channel. A field observed from a different register, channel or
 * field key is rejected rather than quietly attached.
 */
export function buildNormalizedRegistryRecord(
  input: NormalizedRegistryRecordInput,
): NormalizedRegistryRecord {
  const identity = input?.identity;
  if (!identity || typeof identity !== "object") {
    throw new TypeError("A normalized registry identity is required");
  }
  const key = organizationRegistryKey(identity);
  const retrieval = validateRetrieval(input.retrieval);

  const envelopes: { readonly name: string; readonly provenanceOf: () => {
    readonly fieldKey: string; readonly jurisdiction: string;
    readonly registerCode: string; readonly channel: string;
  } }[] = [];
  for (const name of RECORD_FIELD_NAMES) {
    const envelope = input[name] as ObservedField<unknown> | undefined;
    if (!envelope?.current?.provenance) {
      throw new TypeError(`Record field ${name} must be an observation envelope`);
    }
    envelopes.push({ name, provenanceOf: () => envelope.current.provenance });
  }
  for (const name of RECORD_COLLECTION_NAMES) {
    const envelope = input[name] as ObservedCollection<unknown> | undefined;
    if (!envelope?.current?.provenance) {
      throw new TypeError(`Record collection ${name} must be an observation envelope`);
    }
    envelopes.push({ name, provenanceOf: () => envelope.current.provenance });
  }
  for (const { name, provenanceOf } of envelopes) {
    const provenance = provenanceOf();
    if (provenance.fieldKey !== name) {
      throw new TypeError(`Record member ${name} carries provenance for another field`);
    }
    if (provenance.registerCode !== identity.registerCode ||
        provenance.jurisdiction !== identity.jurisdiction) {
      throw new TypeError(`Record member ${name} was observed from a different register`);
    }
    if (provenance.channel !== retrieval.channel) {
      throw new TypeError(`Record member ${name} was observed through a different channel`);
    }
  }

  // Every retained observation's stored evidence digest must actually cover the
  // observation. Without this the record digest is a digest OF digests that
  // nothing had checked: tampering with a member's value left the member's
  // digest, and so the whole record digest, still self-consistent. Every
  // registered person must also belong to this organization, in every retained
  // observation — see `assertRecordEvidence`.
  assertRecordEvidence({
    ...Object.fromEntries(RECORD_FIELD_NAMES.map(name => [name, input[name]])),
    ...Object.fromEntries(RECORD_COLLECTION_NAMES.map(name => [name, input[name]])),
    identity,
    organizationRegistryKey: key,
  } as RecordEvidence);

  const draft = {
    recordVersion: REGISTRY_RECORD_VERSION,
    identity,
    organizationRegistryKey: key,
    ...Object.fromEntries(RECORD_FIELD_NAMES.map(name => [name, input[name]])),
    ...Object.fromEntries(RECORD_COLLECTION_NAMES.map(name => [name, input[name]])),
    retrieval,
  } as Omit<NormalizedRegistryRecord, "recordDigest">;

  return Object.freeze({ ...draft, recordDigest: registryRecordDigest(draft) });
}

/**
 * Refresh a record from a newer retrieval of the SAME organization.
 *
 * The registry keys must match exactly. Two different keys are never merged
 * here: that is a cross-register mapping question, and its answer is evidence,
 * not identity.
 *
 * Each member is refreshed through its append-only envelope, so a retrieval in
 * which the register answered nothing leaves every previously observed value
 * retained as history while `current` honestly reports the failure.
 */
export function refreshNormalizedRegistryRecord(
  previous: NormalizedRegistryRecord,
  next: NormalizedRegistryRecord,
): NormalizedRegistryRecord {
  if (!previous || !next || previous.recordVersion !== REGISTRY_RECORD_VERSION ||
      next.recordVersion !== REGISTRY_RECORD_VERSION) {
    throw new TypeError("Two normalized registry records are required");
  }
  if (previous.organizationRegistryKey !== next.organizationRegistryKey) {
    throw new TypeError("Records with different registry keys are never merged");
  }
  const merged = {
    recordVersion: REGISTRY_RECORD_VERSION,
    identity: next.identity,
    organizationRegistryKey: next.organizationRegistryKey,
    ...Object.fromEntries(RECORD_FIELD_NAMES.map(name => [
      name,
      refreshObservedField(
        previous[name] as ObservedField<unknown>,
        (next[name] as ObservedField<unknown>).current,
      ),
    ])),
    ...Object.fromEntries(RECORD_COLLECTION_NAMES.map(name => [
      name,
      refreshObservedCollection(
        previous[name] as ObservedCollection<unknown>,
        (next[name] as ObservedCollection<unknown>).current,
      ),
    ])),
    retrieval: next.retrieval,
  } as Omit<NormalizedRegistryRecord, "recordDigest">;
  // The merge is where history grows, so it is where a retained observation
  // first becomes something a later reader may trust. Validate the MERGED
  // record: the refresh path reaches `registryRecordDigest` without going
  // through the builder, so without this an unverified observation — or a
  // person belonging to another organization — could enter history untouched.
  assertRecordEvidence(merged as unknown as RecordEvidence);
  return Object.freeze({ ...merged, recordDigest: registryRecordDigest(merged) });
}

/** Field keys the register did not supply in the current observation, with why. */
export interface RecordLimitation {
  readonly field: RegistryFieldKey;
  readonly status: FieldStatus;
}

/**
 * Derived, never hand-written: a stored limitation list could disagree with the
 * record it describes. VERIFIED_VALUE and VERIFIED_EMPTY are both answers and
 * are not limitations; every other status is.
 */
export function recordLimitations(record: NormalizedRegistryRecord): readonly RecordLimitation[] {
  const limitations: RecordLimitation[] = [];
  for (const name of RECORD_FIELD_NAMES) {
    const status = (record[name] as ObservedField<unknown>).current.status;
    if (status !== "VERIFIED_VALUE" && status !== "VERIFIED_EMPTY") {
      limitations.push(Object.freeze({ field: name as RegistryFieldKey, status }));
    }
  }
  for (const name of RECORD_COLLECTION_NAMES) {
    const status = (record[name] as ObservedCollection<unknown>).current.status;
    if (status !== "VERIFIED_VALUE" && status !== "VERIFIED_EMPTY") {
      limitations.push(Object.freeze({ field: name as RegistryFieldKey, status }));
    }
  }
  return Object.freeze(limitations);
}

/**
 * A changed record digest for the same registry key is a CHANGE EVENT, not a
 * new organization (deliverable 9 rule 8).
 */
export function isSameOrganization(
  left: NormalizedRegistryRecord,
  right: NormalizedRegistryRecord,
): boolean {
  return left.organizationRegistryKey === right.organizationRegistryKey;
}

export function isRecordChangeEvent(
  left: NormalizedRegistryRecord,
  right: NormalizedRegistryRecord,
): boolean {
  return isSameOrganization(left, right) && left.recordDigest !== right.recordDigest;
}

/** Bounded validators for the value objects, used by the offline parsers. */
export function boundedCodedValue(code: unknown, text: unknown): CodedValue {
  return Object.freeze({
    code: comparableText(code, 64),
    text: comparableText(text, 200),
  });
}

export function boundedPostalAddress(input: Partial<Record<keyof PostalAddress, unknown>>): PostalAddress {
  return Object.freeze({
    country: comparableText(input.country, 2)?.toLocaleUpperCase("en-US") ?? null,
    region: comparableText(input.region, 120),
    locality: comparableText(input.locality, 120),
    street: comparableText(input.street, 200),
    postalCode: comparableText(input.postalCode, 32),
    formatted: comparableText(input.formatted, 400),
  });
}

export function boundedActivityCode(input: {
  readonly scheme: unknown; readonly code: unknown;
  readonly text?: unknown; readonly isPrimary?: unknown;
}): ActivityCode | null {
  const scheme = comparableText(input.scheme, 32);
  const code = comparableText(input.code, 32);
  if (scheme === null || code === null) return null;
  return Object.freeze({
    scheme,
    code,
    text: comparableText(input.text, 200),
    isPrimary: typeof input.isPrimary === "boolean" ? input.isPrimary : null,
  });
}

export function boundedPartialDateOfBirth(input: {
  readonly year: unknown; readonly month: unknown; readonly day?: unknown;
}): PartialDateOfBirth | null {
  const { year, month, day } = input;
  if (!Number.isInteger(year) || (year as number) < 1800 || (year as number) > 2200) return null;
  if (!Number.isInteger(month) || (month as number) < 1 || (month as number) > 12) return null;
  if (day === null || day === undefined) {
    return Object.freeze({ year: year as number, month: month as number, day: null });
  }
  if (!Number.isInteger(day) || (day as number) < 1 || (day as number) > 31) return null;
  // A full date must be a real calendar date, not merely in range.
  const iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-` +
    `${String(day).padStart(2, "0")}`;
  if (!isCanonicalDate(iso)) return null;
  return Object.freeze({ year: year as number, month: month as number, day: day as number });
}

export function isWellFormedRecordDigest(record: NormalizedRegistryRecord): boolean {
  if (!isSha256Hex(record?.recordDigest)) return false;
  const { recordDigest, ...rest } = record;
  return registryRecordDigest(rest as Omit<NormalizedRegistryRecord, "recordDigest">) === recordDigest;
}
