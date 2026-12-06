// AI99 Phase 3b-A — offline parser for one projected Connecticut response page.
//
// Offline by construction, exactly as the Estonian parser is: the only input is
// a value a caller already holds. There is no fetch, no file read and no path
// argument, so this module cannot acquire data of its own. Every fixture value
// the tests feed it is synthetic and contains no real person's information.
//
// It defines no field and no contract. The record, field, identity and
// observation contracts are jurisdiction-neutral and live in their own
// modules; this parser maps fifteen projected Connecticut columns onto them.
//
// The three parsing rules of the accepted layer are unchanged:
//
//   column absent from the row          -> UNAVAILABLE   (we did not obtain it)
//   column present and explicitly null  -> VERIFIED_EMPTY (the register says none)
//   capability says NOT_SUPPORTED       -> NOT_SUPPORTED  (this path has no such field)
//
// Two things are stricter here than in the Estonian parser, and both are
// requirements of this slice rather than improvements of taste.
//
// FAIL-CLOSED ON THE PAGE, NOT THE FIELD (requirement R-8). A row carrying a
// column the projection did not name means the retrieval boundary we believe we
// have is not the boundary we got. Sanitising that row and continuing would be
// precisely the parser-side removal that §12.10.2 establishes cannot support a
// no-personal-data claim, so the WHOLE page is refused and the run stops. The
// failure carries column NAMES only — never values — so it can be reported
// without putting source data anywhere (AGENTS.md §4.6).
//
// REGISTRATION-DATE MEANING IS RESOLVED PER RECORD, OR NOT AT ALL. Connecticut
// documents on the field itself that `date_registration` is the formation date
// for a domestic business and the Connecticut registration date for a foreign
// one. Writing it into `incorporationDate` unconditionally would assert a
// formation date for every foreign-qualified entity in the register. Deciding
// which it is needs the `state_or_territory_formation` value domain, which is
// UNKNOWN — so with no established vocabulary every record resolves to
// UNRESOLVED and `incorporationDate` is UNAVAILABLE. That is the fail-closed
// answer, and it is why the capability declares the field CONDITIONAL.
import {
  canonicalDigest,
  comparableText,
  isCanonicalDate,
  isCanonicalInstant,
  isSha256Hex,
} from "./registry-canonical.ts";
import {
  type ProvenanceInput,
  type RegistryField,
  absentCollection,
  absentField,
  verifiedCollection,
  verifiedValue,
} from "./registry-field.ts";
import { observeCollection, observeField } from "./registry-observation.ts";
import {
  type RegistryCapability,
  type RegistryFieldKey,
  fieldSupport,
} from "./registry-capability.ts";
import { normalizeUsStateIdentity } from "./registry-identity.ts";
import {
  type ActivityCode,
  type CodedValue,
  type NormalizedRegistryRecord,
  type PostalAddress,
  type RegistryPersonRecord,
  boundedActivityCode,
  boundedCodedValue,
  boundedPostalAddress,
  buildNormalizedRegistryRecord,
  serializeActivityCode,
  serializeCodedValue,
  serializePostalAddress,
  serializeText,
} from "./registry-record.ts";
import {
  type CtValueVocabulary,
  CT_LEGAL_IDENTIFIER_COLUMN,
  CT_OPEN_DATA_HOST,
  CT_SUBSIDIARY_JOIN_KEY_COLUMN,
  isFixtureVocabulary,
  isRefusedPath,
  unexpectedColumns,
} from "./registry-ct-dataset.ts";
import {
  type CtQueryPlan,
  assertProjectedPlan,
} from "./registry-ct-query.ts";

/** Hard bound on one page payload, so an untrusted response cannot be unbounded. */
export const MAX_CT_PAGE_BYTES = 262_144;

export const CT_DISCOVERY_PAGE_VERSION = "us-ct-discovery-page-v1" as const;

/** What `date_registration` means for one record. */
export const CT_REGISTRATION_DATE_MEANINGS = Object.freeze([
  "DOMESTIC_FORMATION_DATE",
  "FOREIGN_CT_REGISTRATION_DATE",
  /** The formation-jurisdiction value domain is UNKNOWN, so neither applies. */
  "UNRESOLVED",
] as const);

export type CtRegistrationDateMeaning = (typeof CT_REGISTRATION_DATE_MEANINGS)[number];

/**
 * Connecticut facts that have no member on the accepted record contract.
 *
 * They are reported alongside the record rather than squeezed into it: adding
 * members to `NormalizedRegistryRecord` would change the shared digest preimage
 * for every register, including the Estonian records already covered by pinned
 * test vectors. That is a reviewed amendment, not a side effect of this slice.
 */
export interface CtOrganizationAttributes {
  readonly organizationRegistryKey: string;
  /** `accountnumber`, exactly as the register issued it. Never reformatted. */
  readonly legalIdentifier: string;
  /**
   * `id` — the subsidiary-table join key, which is NOT an organization identity.
   * Retained so a later authorized slice need not re-query for it, and never
   * followed here: requirement R-4 forbids reaching the Principals and Agents
   * datasets at all.
   */
  readonly subsidiaryJoinKey: string | null;
  readonly registrationDate: string | null;
  readonly registrationDateMeaning: CtRegistrationDateMeaning;
  readonly formationJurisdictionValue: string | null;
  readonly formationCountryValue: string | null;
  readonly dissolutionDate: string | null;
}

export const CT_ROW_REJECTION_CODES = Object.freeze([
  "ROW_NOT_AN_OBJECT",
  "MISSING_LEGAL_IDENTIFIER",
  "LEGAL_IDENTIFIER_UNUSABLE",
  "ENTITY_TYPE_UNUSABLE",
] as const);

export type CtRowRejectionCode = (typeof CT_ROW_REJECTION_CODES)[number];

export interface CtRowRejection {
  readonly rowIndex: number;
  readonly code: CtRowRejectionCode;
}

export const CT_PAGE_FAILURE_REASONS = Object.freeze([
  "PAYLOAD_NOT_AN_ARRAY",
  "PAYLOAD_TOO_LARGE",
  "PAYLOAD_NOT_JSON",
  "RETRIEVAL_METADATA_UNUSABLE",
  "SOURCE_LOCATOR_NOT_OFFICIAL",
  "RESPONSE_DIGEST_UNUSABLE",
  "PLAN_NOT_PROJECTED",
  "CAPABILITY_NOT_FOR_THIS_REGISTER",
  "VOCABULARY_NOT_USABLE",
  "UNEXPECTED_COLUMN_PRESENT",
  "ROW_COUNT_EXCEEDS_LIMIT",
  "ORDERING_NOT_HONOURED",
  "DUPLICATE_WITHIN_PAGE",
  "KEYSET_BOUNDARY_NOT_HONOURED",
] as const);

export type CtPageFailureReason = (typeof CT_PAGE_FAILURE_REASONS)[number];

export interface CtDiscoveryPage {
  readonly pageVersion: typeof CT_DISCOVERY_PAGE_VERSION;
  readonly planDigest: string;
  readonly pageIndex: number;
  readonly sourceLocator: string;
  /** SHA-256 over the response bytes the records were built from (gap G-10). */
  readonly responseContentDigest: string;
  readonly observedAt: string;
  readonly rowsReceived: number;
  readonly records: readonly NormalizedRegistryRecord[];
  readonly attributes: readonly CtOrganizationAttributes[];
  readonly rejections: readonly CtRowRejection[];
  /** The last identifier on the page, for the next keyset boundary. */
  readonly lastIdentifier: string | null;
  readonly pageEvidenceDigest: string;
}

export type CtPageParseResult =
  | { readonly ok: true; readonly page: CtDiscoveryPage }
  | {
      readonly ok: false;
      readonly reason: CtPageFailureReason;
      /** Column NAMES only, for UNEXPECTED_COLUMN_PRESENT. Never values. */
      readonly unexpectedColumns: readonly string[];
    };

/**
 * Retrieval metadata, stricter than the shared contract on purpose.
 *
 * Gap G-10 recorded three weaknesses in `RecordRetrievalMeta`: a nullable
 * `sourceLocator`, no digest of what actually came back, and no validation of
 * where it came from. All three are closed HERE, at the Connecticut layer,
 * because closing them in the shared contract would change the record digest
 * preimage for every register and break the existing pinned vectors. The
 * shared-contract half of G-10 is therefore deferred to a reviewed amendment,
 * and in the meantime no Connecticut record can be built without a non-null,
 * host-validated locator and a response digest bound into the page evidence.
 */
export interface CtRetrievalInput {
  readonly observedAt: string;
  readonly registerAsOf: string | null;
  /** Required and host-validated. */
  readonly sourceLocator: string;
  readonly responseContentDigest: string;
}

type RawRow = Record<string, unknown>;

const hasColumn = (row: RawRow, column: string): boolean =>
  Object.prototype.hasOwnProperty.call(row, column);

function payloadSizeOk(payload: unknown): boolean {
  try {
    return Buffer.byteLength(JSON.stringify(payload) ?? "", "utf8") <= MAX_CT_PAGE_BYTES;
  } catch {
    return false;
  }
}

/**
 * The locator must be an https URL on the one host the dataset is published
 * on, must not be a refused path, and must name the dataset the plan planned.
 */
function locatorIsOfficial(locator: string, plan: CtQueryPlan): boolean {
  let parsed: URL;
  try {
    parsed = new URL(locator);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.hostname.toLocaleLowerCase("en-US") !== CT_OPEN_DATA_HOST) return false;
  if (isRefusedPath(parsed.pathname)) return false;
  return parsed.pathname.includes(plan.datasetId);
}

const failure = (
  reason: CtPageFailureReason,
  columns: readonly string[] = [],
): CtPageParseResult =>
  Object.freeze({ ok: false as const, reason, unexpectedColumns: Object.freeze([...columns]) });

const text = (value: unknown, max: number): string | null => comparableText(value, max);

const dateOrNull = (value: unknown): string | null => {
  const candidate = text(value, 32);
  return candidate !== null && isCanonicalDate(candidate) ? candidate : null;
};

/** Resolve what `date_registration` means for this row, or refuse to decide. */
export function resolveRegistrationDateMeaning(
  formationJurisdictionValue: string | null,
  vocabulary: CtValueVocabulary,
): CtRegistrationDateMeaning {
  if (vocabulary.domesticFormationValues.length === 0) {
    // Nothing establishes which values mean "formed in Connecticut", so the
    // domestic/foreign distinction is undecidable and we do not guess it.
    return "UNRESOLVED";
  }
  if (formationJurisdictionValue === null) return "UNRESOLVED";
  return vocabulary.domesticFormationValues.includes(formationJurisdictionValue)
    ? "DOMESTIC_FORMATION_DATE"
    : "FOREIGN_CT_REGISTRATION_DATE";
}

interface RowOutcome {
  readonly record: NormalizedRegistryRecord;
  readonly attributes: CtOrganizationAttributes;
  readonly normalizedIdentifier: string;
}

function parseRow(
  row: RawRow,
  plan: CtQueryPlan,
  retrieval: CtRetrievalInput,
  capability: RegistryCapability,
  vocabulary: CtValueVocabulary,
): RowOutcome | CtRowRejectionCode {
  if (!hasColumn(row, CT_LEGAL_IDENTIFIER_COLUMN)) return "MISSING_LEGAL_IDENTIFIER";
  const legalIdentifier = text(row[CT_LEGAL_IDENTIFIER_COLUMN], 64);
  if (legalIdentifier === null) return "LEGAL_IDENTIFIER_UNUSABLE";

  const businessType = text(row.business_type, 32);
  if (businessType === null) {
    // `entityType` is part of the registry key, so a record with no usable
    // entity type cannot be filed under a stable identity at all.
    return "ENTITY_TYPE_UNUSABLE";
  }

  const identity = normalizeUsStateIdentity({
    state: "CT",
    entityType: businessType,
    sourceIdentifier: legalIdentifier,
  });
  if (!identity.ok) {
    return identity.reason === "ENTITY_TYPE_UNUSABLE"
      ? "ENTITY_TYPE_UNUSABLE"
      : "LEGAL_IDENTIFIER_UNUSABLE";
  }

  const provenanceFor = (fieldKey: string): ProvenanceInput => ({
    fieldKey,
    jurisdiction: capability.jurisdiction,
    registerCode: capability.registerCode,
    channel: capability.channel,
    sourceLocator: retrieval.sourceLocator,
    observedAt: retrieval.observedAt,
    registerAsOf: retrieval.registerAsOf,
    restriction: null,
  });

  /** The three accepted rules, for a scalar column of this projected view. */
  function scalar<T>(
    fieldKey: string,
    capabilityKey: RegistryFieldKey,
    column: string | null,
    parse: (raw: unknown) => T | null,
    serialize: (value: T) => string,
  ): RegistryField<T> {
    if (fieldSupport(capability, capabilityKey) === "NOT_SUPPORTED" || column === null) {
      return absentField<T>(fieldKey, "NOT_SUPPORTED", provenanceFor(fieldKey));
    }
    if (!hasColumn(row, column)) {
      return absentField<T>(fieldKey, "UNAVAILABLE", provenanceFor(fieldKey));
    }
    const raw = row[column];
    if (raw === null || raw === "") {
      return absentField<T>(fieldKey, "VERIFIED_EMPTY", provenanceFor(fieldKey));
    }
    const value = parse(raw);
    return value === null
      ? absentField<T>(fieldKey, "UNAVAILABLE", provenanceFor(fieldKey))
      : verifiedValue(fieldKey, value, serialize, provenanceFor(fieldKey));
  }

  // Activity classification: the primary NAICS code plus the subcode, both from
  // the projection. Never invented and never widened to a parent code.
  const activityCodes: ActivityCode[] = [];
  for (const [column, isPrimary] of [
    ["naics_code", true], ["naics_sub_code", false],
  ] as const) {
    if (!hasColumn(row, column)) continue;
    const code = boundedActivityCode({
      scheme: "NAICS", code: row[column], text: null, isPrimary,
    });
    if (code !== null) activityCodes.push(code);
  }
  const activityObserved = hasColumn(row, "naics_code") || hasColumn(row, "naics_sub_code");

  // Address: locality, region and postal code only. No street line is
  // projected, so none can be observed (R-6).
  const addressParts = {
    country: null,
    region: text(row.billingstate, 120),
    locality: text(row.billingcity, 120),
    street: null,
    postalCode: text(row.billingpostalcode, 32),
    formatted: null,
  };
  const addressObserved = hasColumn(row, "billingstate") ||
    hasColumn(row, "billingcity") || hasColumn(row, "billingpostalcode");
  const address: PostalAddress = boundedPostalAddress(addressParts);
  const addressHasValue = address.region !== null || address.locality !== null ||
    address.postalCode !== null;

  const formationJurisdictionValue = text(row.state_or_territory_formation, 120);
  const registrationDate = dateOrNull(row.date_registration);
  const registrationDateMeaning = resolveRegistrationDateMeaning(
    formationJurisdictionValue, vocabulary,
  );

  const record = buildNormalizedRegistryRecord({
    identity: identity.identity,
    organizationName: observeField("organizationName", scalar<string>(
      "organizationName", "organizationName", "name", raw => text(raw, 200), serializeText,
    )),
    alternativeNames: observeCollection("alternativeNames", absentCollection<string>(
      "alternativeNames", "NOT_SUPPORTED", provenanceFor("alternativeNames"),
    )),
    legalForm: observeField("legalForm", verifiedValue<CodedValue>(
      "legalForm", boundedCodedValue(businessType, null),
      serializeCodedValue, provenanceFor("legalForm"),
    )),
    entityStatus: observeField("entityStatus", scalar<CodedValue>(
      "entityStatus", "entityStatus", "status",
      raw => {
        const code = text(raw, 64);
        // The register's own code and its own sub-status text, never rewritten
        // and never mapped onto a vocabulary of ours: both domains are UNKNOWN.
        return code === null ? null : boundedCodedValue(code, row.sub_status);
      },
      serializeCodedValue,
    )),
    registeredAddress: observeField("registeredAddress", (() => {
      if (!addressObserved) {
        return absentField<PostalAddress>(
          "registeredAddress", "UNAVAILABLE", provenanceFor("registeredAddress"),
        );
      }
      if (!addressHasValue) {
        return absentField<PostalAddress>(
          "registeredAddress", "VERIFIED_EMPTY", provenanceFor("registeredAddress"),
        );
      }
      return verifiedValue<PostalAddress>(
        "registeredAddress", address, serializePostalAddress,
        provenanceFor("registeredAddress"),
      );
    })()),
    activityClassification: observeCollection("activityClassification", (() => {
      if (!activityObserved) {
        return absentCollection<ActivityCode>(
          "activityClassification", "UNAVAILABLE", provenanceFor("activityClassification"),
        );
      }
      if (activityCodes.length === 0) {
        return absentCollection<ActivityCode>(
          "activityClassification", "UNAVAILABLE", provenanceFor("activityClassification"),
        );
      }
      return verifiedCollection<ActivityCode>(
        "activityClassification", activityCodes, serializeActivityCode,
        provenanceFor("activityClassification"),
        // Complete for the two projected columns, which is all this access path
        // carries. It is not a claim about the register's full classification.
        { completeAsserted: true },
      );
    })()),
    incorporationDate: observeField("incorporationDate", (() => {
      if (registrationDateMeaning !== "DOMESTIC_FORMATION_DATE" || registrationDate === null) {
        // Either the entity is foreign-qualified — in which case this column is
        // its Connecticut registration date and NOT its formation date — or the
        // distinction is undecidable. Both are "we do not have the formation
        // date", which is UNAVAILABLE, not an empty value.
        return absentField<string>(
          "incorporationDate", "UNAVAILABLE", provenanceFor("incorporationDate"),
        );
      }
      return verifiedValue<string>(
        "incorporationDate", registrationDate, serializeText,
        provenanceFor("incorporationDate"),
      );
    })()),
    // The United States has no VAT.
    vatIdentifier: observeField("vatIdentifier", absentField<string>(
      "vatIdentifier", "NOT_SUPPORTED", provenanceFor("vatIdentifier"),
    )),
    // Off the projection allowlist entirely (R-5): never requested, so never
    // observed, in this or any later page of this slice.
    organizationEmail: observeField("organizationEmail", absentField<string>(
      "organizationEmail", "NOT_SUPPORTED", provenanceFor("organizationEmail"),
    )),
    organizationPhone: observeField("organizationPhone", absentField<string>(
      "organizationPhone", "NOT_SUPPORTED", provenanceFor("organizationPhone"),
    )),
    declaredWebsite: observeField("declaredWebsite", absentField<string>(
      "declaredWebsite", "NOT_SUPPORTED", provenanceFor("declaredWebsite"),
    )),
    // Requirement R-4: the Principals and Agents datasets are not queried, so
    // this collection is empty of evidence by construction, not by accident.
    registeredPersons: observeCollection("registeredPersons", absentCollection<RegistryPersonRecord>(
      "registeredPersons", "NOT_SUPPORTED", provenanceFor("registeredPersons"),
    )),
    retrieval: {
      channel: capability.channel,
      sourceLocator: retrieval.sourceLocator,
      observedAt: retrieval.observedAt,
      registerAsOf: retrieval.registerAsOf,
      capabilityVersion: capability.capabilityVersion,
      adapterPolicyVersion: capability.adapterPolicyVersion,
    },
  });

  return {
    record,
    attributes: Object.freeze({
      organizationRegistryKey: record.organizationRegistryKey,
      legalIdentifier,
      subsidiaryJoinKey: text(row[CT_SUBSIDIARY_JOIN_KEY_COLUMN], 64),
      registrationDate,
      registrationDateMeaning,
      formationJurisdictionValue,
      formationCountryValue: text(row.country_formation, 120),
      dissolutionDate: dateOrNull(row.dissolution_date),
    }),
    normalizedIdentifier: identity.identity.normalizedIdentifier,
  };
}

export const CT_PAGE_EVIDENCE_DOMAIN = "b2b.registry.ct-discovery-page";

export function ctPageEvidenceDigest(page: Omit<CtDiscoveryPage, "pageEvidenceDigest">): string {
  return canonicalDigest(CT_PAGE_EVIDENCE_DOMAIN, [
    page.pageVersion,
    page.planDigest,
    String(page.pageIndex),
    page.sourceLocator,
    page.responseContentDigest,
    page.observedAt,
    String(page.rowsReceived),
    page.lastIdentifier,
    ...page.records.map(record => record.recordDigest),
    // The Connecticut attributes are claims this page makes, so they are part
    // of its evidence, and two of them have nothing else covering them.
    // `registrationDateMeaning` is a derived statement about what the
    // register's date column means for this record. `legalIdentifier` is NOT
    // in the shared record digest preimage at all: `registryRecordDigest`
    // binds the DERIVED `organizationRegistryKey` and the normalization
    // policy version, but not `identity.sourceIdentifier`, so a record's
    // as-issued identifier could be edited after the fact while the record's
    // own digest still verified. That is a pre-existing property of the
    // accepted Phase 3a contract and changing the shared preimage would
    // invalidate every record digest already issued, so it is reported
    // rather than altered here — and this slice's own evidence covers it.
    ...page.attributes.map(attributes => [
      attributes.legalIdentifier,
      attributes.subsidiaryJoinKey ?? "~",
      attributes.registrationDate ?? "~",
      attributes.registrationDateMeaning,
      attributes.formationJurisdictionValue ?? "~",
      attributes.formationCountryValue ?? "~",
      attributes.dissolutionDate ?? "~",
    ].join("\u0001")),
    ...page.rejections.map(rejection => `${rejection.rowIndex}\u0000${rejection.code}`),
  ]);
}

/**
 * Parse one projected Connecticut response page.
 *
 * A page-level failure is returned where the response contradicts the plan:
 * a column we did not ask for, more rows than we asked for, rows out of the
 * order we required, a duplicate, or a row behind the keyset boundary. Each of
 * those says the query boundary we believe we have is not the one we got, and
 * the honest response is to stop rather than to use the part that looks fine.
 *
 * A row-level rejection is returned where one row cannot become a record —
 * no identifier, an unusable identifier, no usable entity type — because that
 * is a fact about the row and not about the boundary.
 */
export function parseCtDiscoveryPage(
  payload: unknown,
  plan: CtQueryPlan,
  retrieval: CtRetrievalInput,
  capability: RegistryCapability,
  vocabulary: CtValueVocabulary,
): CtPageParseResult {
  try {
    assertProjectedPlan(plan);
  } catch {
    return failure("PLAN_NOT_PROJECTED");
  }
  if (!capability || capability.registerCode !== "US_CT_STATE_REGISTER" ||
      capability.jurisdiction !== "US-CT") {
    return failure("CAPABILITY_NOT_FOR_THIS_REGISTER");
  }
  if (!isFixtureVocabulary(vocabulary)) return failure("VOCABULARY_NOT_USABLE");
  if (!retrieval || !isCanonicalInstant(retrieval.observedAt) ||
      (retrieval.registerAsOf !== null && !isCanonicalInstant(retrieval.registerAsOf))) {
    return failure("RETRIEVAL_METADATA_UNUSABLE");
  }
  if (typeof retrieval.sourceLocator !== "string" ||
      !locatorIsOfficial(retrieval.sourceLocator, plan)) {
    return failure("SOURCE_LOCATOR_NOT_OFFICIAL");
  }
  if (!isSha256Hex(retrieval.responseContentDigest)) {
    return failure("RESPONSE_DIGEST_UNUSABLE");
  }
  if (!Array.isArray(payload)) return failure("PAYLOAD_NOT_AN_ARRAY");
  if (!payloadSizeOk(payload)) return failure("PAYLOAD_TOO_LARGE");
  if (payload.length > plan.limit) return failure("ROW_COUNT_EXCEEDS_LIMIT");

  // Fail-closed column check across the whole page BEFORE any record is built,
  // so an unnamed column cannot be partially ingested and then refused.
  const unnamed = new Set<string>();
  for (const row of payload) {
    for (const column of unexpectedColumns(row)) unnamed.add(column);
  }
  if (unnamed.size > 0) {
    return failure("UNEXPECTED_COLUMN_PRESENT", [...unnamed].sort());
  }

  const records: NormalizedRegistryRecord[] = [];
  const attributes: CtOrganizationAttributes[] = [];
  const rejections: CtRowRejection[] = [];
  const seenKeys = new Set<string>();
  let previousIdentifier: string | null = null;

  for (let index = 0; index < payload.length; index += 1) {
    const raw = payload[index];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      rejections.push(Object.freeze({ rowIndex: index, code: "ROW_NOT_AN_OBJECT" as const }));
      continue;
    }
    const outcome = parseRow(raw as RawRow, plan, retrieval, capability, vocabulary);
    if (typeof outcome === "string") {
      rejections.push(Object.freeze({ rowIndex: index, code: outcome }));
      continue;
    }
    if (plan.afterIdentifier !== null && outcome.normalizedIdentifier <= plan.afterIdentifier) {
      // A row at or before the boundary we asked the source to start after.
      return failure("KEYSET_BOUNDARY_NOT_HONOURED");
    }
    if (previousIdentifier !== null && outcome.normalizedIdentifier <= previousIdentifier) {
      // Strictly ascending is what makes keyset paging sound. Equal is a
      // duplicate; lesser is an ordering the source did not apply.
      return failure(
        outcome.normalizedIdentifier === previousIdentifier
          ? "DUPLICATE_WITHIN_PAGE" : "ORDERING_NOT_HONOURED",
      );
    }
    if (seenKeys.has(outcome.record.organizationRegistryKey)) {
      return failure("DUPLICATE_WITHIN_PAGE");
    }
    seenKeys.add(outcome.record.organizationRegistryKey);
    previousIdentifier = outcome.normalizedIdentifier;
    records.push(outcome.record);
    attributes.push(outcome.attributes);
  }

  const draft = {
    pageVersion: CT_DISCOVERY_PAGE_VERSION,
    planDigest: plan.planDigest,
    pageIndex: plan.pageIndex,
    sourceLocator: retrieval.sourceLocator,
    responseContentDigest: retrieval.responseContentDigest,
    observedAt: retrieval.observedAt,
    rowsReceived: payload.length,
    records: Object.freeze([...records]),
    attributes: Object.freeze([...attributes]),
    rejections: Object.freeze([...rejections]),
    lastIdentifier: previousIdentifier,
  };
  return Object.freeze({
    ok: true as const,
    page: Object.freeze({ ...draft, pageEvidenceDigest: ctPageEvidenceDigest(draft) }),
  });
}

/**
 * Parse a JSON text page. Separate from the value parser so malformed JSON is a
 * named failure rather than an exception escaping into a caller.
 */
export function parseCtDiscoveryPageJson(
  body: string,
  plan: CtQueryPlan,
  retrieval: CtRetrievalInput,
  capability: RegistryCapability,
  vocabulary: CtValueVocabulary,
): CtPageParseResult {
  if (typeof body !== "string" || Buffer.byteLength(body, "utf8") > MAX_CT_PAGE_BYTES) {
    return failure("PAYLOAD_TOO_LARGE");
  }
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return failure("PAYLOAD_NOT_JSON");
  }
  return parseCtDiscoveryPage(payload, plan, retrieval, capability, vocabulary);
}
