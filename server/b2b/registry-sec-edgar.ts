// AI99 Phase 3b-B — the SEC EDGAR organization projection.
//
// WHY THIS SOURCE, AND WHAT IT CAN AND CANNOT ESTABLISH.
//
// Phase 3b-B needs a real, permitted public organization source. Evaluated
// against the accepted capability catalogue, SEC EDGAR is the only entry an
// organization-only run may invoke: automated access is documented as
// permitted, no contract and no credential are required, the documented price
// is zero, and the capability declares no personal-data field exposure at all.
// Every one of the fifty state rows, Connecticut included, is NOT_ASSESSED and
// therefore refused by `sourceInvocationRefusal`.
//
// THE CENTRAL REFUSAL: a CIK IS NOT AN ORGANIZATION IDENTITY.
//
// `NON_IDENTITY_REGISTER_CODES` already records why — EDGAR is a disclosure and
// filing system, and a CIK is not a state-issued business registry identifier.
// So this module never produces a `NormalizedRegistryRecord`: that type derives
// its key from an identity, and no identity exists here. It produces a distinct
// organization projection carrying a `SupplementaryOrganizationReference`
// (SEC_CIK), whose own contract says `mayEstablishRegistryIdentity: false` and
// which yields no `organizationRegistryKey`. An EDGAR projection therefore
// cannot be merged with a state registry record, and a pilot run built from
// this source must report its registry identifier as UNRESOLVED rather than
// substituting the CIK for one.
//
// WHAT THE CAPABILITY ROW LETS US PUBLISH, WHICH IS LESS THAN THE API RETURNS.
//
// `fieldSupport` defaults to NOT_SUPPORTED for a key the capability does not
// declare, and EDGAR's row declares only four organization fields. So the
// response's SIC code, former names and state of incorporation are NOT
// published as registry fields: they are recorded as source ATTRIBUTES, outside
// the field contract, the way the Connecticut slice records its own
// register-specific columns. The capability row is the authority on what a
// source supports, and a field nobody declared is not promoted merely because
// a response happened to carry it.
//
// DATA MINIMISATION. A submissions payload is dominated by the filing index,
// which is bulk disclosure data this phase has no purpose for. The projection
// is an explicit key allowlist; `filings` is named in the exclusions with its
// reason, and nothing outside the allowlist is read, digested or returned.
//
// This module performs no I/O. A payload arrives as a value a caller already
// holds, and every bound below is enforced on that value.
import {
  type RegistryCapability,
  type RegistryFieldKey,
  fieldSupport,
} from "./registry-capability.ts";
import {
  canonicalDigest,
  comparableText,
  contentDigest,
  isCanonicalInstant,
  isSha256Hex,
} from "./registry-canonical.ts";
import {
  type ProvenanceInput,
  type RegistryCollection,
  type RegistryField,
  absentCollection,
  absentField,
  verifiedCollection,
  verifiedValue,
} from "./registry-field.ts";
import {
  type ObservedCollection,
  type ObservedField,
  observeCollection,
  observeField,
  observedCollectionDigest,
  observedFieldDigest,
} from "./registry-observation.ts";
import {
  type CodedValue,
  type PostalAddress,
  boundedCodedValue,
  boundedPostalAddress,
  serializeCodedValue,
  serializePostalAddress,
  serializeText,
} from "./registry-record.ts";
import {
  type SupplementaryOrganizationReference,
  supplementaryOrganizationReference,
} from "./registry-identity.ts";

export const SEC_EDGAR_PROJECTION_POLICY_VERSION =
  "us-sec-edgar-submissions-projection-v1" as const;
export const SEC_EDGAR_ORGANIZATION_VERSION = "us-sec-edgar-organization-v1" as const;

/**
 * The two official hosts, as bare host names. The scheme is the transport's to
 * add — and it only ever adds HTTPS — so no module of this layer carries a
 * fetchable URL.
 */
export const SEC_EDGAR_SUBMISSIONS_HOST = "data.sec.gov";
export const SEC_EDGAR_INDEX_HOST = "www.sec.gov";

/** The company index: the candidate source, and the only one this phase uses. */
export const SEC_EDGAR_INDEX_PATH = "/files/company_tickers.json";

/** Response bounds. The index is the larger of the two by an order of magnitude. */
export const MAX_SEC_EDGAR_INDEX_BYTES = 4_194_304;
export const MAX_SEC_EDGAR_SUBMISSIONS_BYTES = 2_097_152;

/** The pilot's own ceiling on candidates drawn from one index read. */
export const MAX_SEC_EDGAR_CANDIDATES = 20;

/**
 * The ONLY keys read from a submissions payload. Order is canonical and is the
 * order the response digest folds them in.
 */
export const SEC_EDGAR_PROJECTED_KEYS: readonly string[] = Object.freeze([
  "cik",
  "name",
  "entityType",
  "sic",
  "sicDescription",
  "stateOfIncorporation",
  "formerNames",
  "addresses",
]);

/**
 * Keys the response carries that the projection deliberately does not read,
 * each with the reason, so an exclusion is a decision rather than an omission.
 */
export const SEC_EDGAR_EXCLUDED_KEYS: readonly {
  readonly key: string;
  readonly reason: string;
}[] = Object.freeze([
  Object.freeze({
    key: "filings",
    reason: "BULK_DISCLOSURE_INDEX_NOT_NEEDED_FOR_PURPOSE",
  }),
  Object.freeze({ key: "ein", reason: "FEDERAL_TAX_IDENTIFIER_NOT_AN_IDENTITY" }),
  Object.freeze({ key: "phones", reason: "CONTACT_DATA_OUT_OF_SCOPE_THIS_PHASE" }),
  Object.freeze({ key: "tickers", reason: "MARKET_LISTING_NOT_A_REGISTRY_FACT" }),
  Object.freeze({ key: "exchanges", reason: "MARKET_LISTING_NOT_A_REGISTRY_FACT" }),
  Object.freeze({ key: "category", reason: "FILER_CLASSIFICATION_NOT_A_REGISTRY_FACT" }),
  Object.freeze({ key: "fiscalYearEnd", reason: "NOT_NECESSARY_FOR_PURPOSE" }),
  Object.freeze({ key: "insiderTransactionForOwnerExists", reason: "RELATES_TO_NATURAL_PERSONS" }),
  Object.freeze({
    key: "insiderTransactionForIssuerExists",
    reason: "RELATES_TO_NATURAL_PERSONS",
  }),
  Object.freeze({ key: "ownerOrg", reason: "RELATES_TO_NATURAL_PERSONS" }),
  Object.freeze({ key: "flags", reason: "NOT_NECESSARY_FOR_PURPOSE" }),
  Object.freeze({ key: "description", reason: "FREE_TEXT_NOT_A_REGISTRY_FACT" }),
  Object.freeze({ key: "website", reason: "DECLARED_WEBSITE_NOT_SUPPORTED_BY_CAPABILITY" }),
  Object.freeze({ key: "investorWebsite", reason: "DECLARED_WEBSITE_NOT_SUPPORTED_BY_CAPABILITY" }),
]);

/** The four organization fields EDGAR's capability row actually declares. */
export const SEC_EDGAR_DECLARED_FIELD_KEYS: readonly RegistryFieldKey[] = Object.freeze([
  "organizationName",
  "legalForm",
  "entityStatus",
  "registeredAddress",
]);

export const SEC_EDGAR_REJECTIONS = Object.freeze([
  "PAYLOAD_NOT_OBJECT",
  "PAYLOAD_TOO_LARGE",
  "LOCATOR_NOT_OFFICIAL",
  "OBSERVED_AT_NOT_CANONICAL",
  "RESPONSE_DIGEST_UNUSABLE",
  "CAPABILITY_NOT_SEC_EDGAR",
  "CIK_UNUSABLE",
  "CIK_MISMATCH",
  "ORGANIZATION_NAME_UNUSABLE",
  "UNEXPECTED_PAYLOAD_SHAPE",
] as const);

export type SecEdgarRejection = (typeof SEC_EDGAR_REJECTIONS)[number];

/**
 * Source facts the capability row does not declare as registry fields. They are
 * recorded for review and for the qualification rules, and they are explicitly
 * NOT field evidence: nothing downstream may read an attribute as a verified
 * registry field.
 */
export interface SecEdgarOrganizationAttributes {
  readonly entityTypeValue: string | null;
  readonly sicCode: string | null;
  readonly sicDescription: string | null;
  /**
   * The state EDGAR records as the state of incorporation. A STRONG HINT about
   * which state register would hold the real identity, and never an identity
   * itself: EDGAR issues no state identifier and we have not read that state's
   * register.
   */
  readonly stateOfIncorporationValue: string | null;
  /** Count only. The names themselves are not published as alternativeNames. */
  readonly formerNameCount: number;
  readonly isForeignBusinessAddress: boolean | null;
}

export interface SecEdgarOrganization {
  readonly organizationVersion: typeof SEC_EDGAR_ORGANIZATION_VERSION;
  readonly projectionPolicyVersion: typeof SEC_EDGAR_PROJECTION_POLICY_VERSION;
  /** The whole point of the type: a reference, never an identity. */
  readonly reference: SupplementaryOrganizationReference;
  readonly registryIdentityEstablished: false;
  readonly registryIdentifierStatus: "UNRESOLVED_NO_IDENTITY_BEARING_SOURCE";
  readonly jurisdiction: string;
  readonly registerCode: string;
  readonly organizationName: ObservedField<string>;
  readonly legalForm: ObservedField<CodedValue>;
  readonly entityStatus: ObservedField<CodedValue>;
  readonly registeredAddress: ObservedField<PostalAddress>;
  readonly alternativeNames: ObservedCollection<string>;
  readonly attributes: SecEdgarOrganizationAttributes;
  readonly retrieval: {
    readonly channel: string;
    readonly sourceLocator: string;
    readonly observedAt: string;
    readonly responseContentDigest: string;
    readonly capabilityVersion: string;
    readonly adapterPolicyVersion: string;
  };
  readonly organizationDigest: string;
}

export type SecEdgarOrganizationResult =
  | { readonly ok: true; readonly organization: SecEdgarOrganization }
  | { readonly ok: false; readonly reason: SecEdgarRejection };

export interface SecEdgarCandidate {
  readonly cik: string;
  readonly sourceName: string;
  readonly indexPosition: number;
}

export const SEC_EDGAR_ORGANIZATION_DIGEST_DOMAIN = "b2b.registry.sec-edgar-organization";

/** The documented ten-digit zero-padded CIK path, built from a normalized CIK. */
export function secEdgarSubmissionsPath(normalizedCik: unknown): string | null {
  const text = comparableText(normalizedCik, 16);
  if (text === null || !/^\d{10}$/.test(text)) return null;
  return `/submissions/CIK${text}.json`;
}

/** Whether a locator is one of the two official hosts, over HTTPS, on an allowed path. */
export function isOfficialSecEdgarLocator(locator: unknown): boolean {
  const text = comparableText(locator, 512);
  if (text === null) return false;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.search !== "" || parsed.hash !== "") return false;
  if (parsed.hostname === SEC_EDGAR_INDEX_HOST) return parsed.pathname === SEC_EDGAR_INDEX_PATH;
  if (parsed.hostname !== SEC_EDGAR_SUBMISSIONS_HOST) return false;
  return /^\/submissions\/CIK\d{10}\.json$/.test(parsed.pathname);
}

/**
 * Read the company index into bounded candidates.
 *
 * The index is the authoritative issuer's own list, so a candidate name here is
 * a source-cited fact rather than a model assertion or a search snippet. A
 * candidate is still only a candidate: it carries no evidence and no identity
 * until the per-organization request is independently retrieved and projected.
 *
 * `selects` NARROWS the index and nothing else. It is an optional predicate over
 * the row's own published name, applied after that name has been normalized and
 * after the per-organization deduplication, and it can only remove rows. Three
 * properties make it safe to pass a partner's search query in through it:
 *
 *   - It cannot add, rename, reorder or rewrite a candidate. A selected row is
 *     byte-for-byte the row an unfiltered read would have produced.
 *   - A predicate that throws is treated as "does not select", so a caller
 *     cannot turn a bad predicate into a broken index read.
 *   - Rows it removes are counted in `filtered`, SEPARATELY from `skipped`.
 *     That separation is the point: `skipped` means the index row was unusable
 *     and is a data-quality signal, while `filtered` means the row was fine and
 *     simply not asked for. Folding a search's misses into `skipped` would make
 *     every narrow search look like a corrupt index.
 *
 * Without a predicate the scan still stops at the ceiling, exactly as before.
 * With one it must read on past non-matching rows to find the ceiling's worth of
 * matches, which is bounded by the response byte cap the transport enforces.
 */
export function parseSecEdgarCandidateIndex(
  payload: unknown,
  limit: number = MAX_SEC_EDGAR_CANDIDATES,
  { selects = null }: {
    readonly selects?: ((candidateName: string) => boolean) | null;
  } = {},
): {
  readonly candidates: readonly SecEdgarCandidate[];
  readonly skipped: number;
  readonly filtered: number;
} {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { candidates: Object.freeze([]), skipped: 0, filtered: 0 };
  }
  const ceiling = Number.isInteger(limit) && limit > 0
    ? Math.min(limit, MAX_SEC_EDGAR_CANDIDATES)
    : MAX_SEC_EDGAR_CANDIDATES;
  const select = typeof selects === "function" ? selects : null;
  const candidates: SecEdgarCandidate[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  let filtered = 0;
  let position = 0;
  for (const entry of Object.values(payload as Record<string, unknown>)) {
    if (candidates.length >= ceiling) break;
    position += 1;
    if (!entry || typeof entry !== "object") {
      skipped += 1;
      continue;
    }
    const row = entry as Record<string, unknown>;
    const reference = supplementaryOrganizationReference({
      kind: "SEC_CIK",
      value: typeof row.cik_str === "number" ? String(row.cik_str) : String(row.cik_str ?? ""),
    });
    const sourceName = comparableText(row.title, 200);
    if (reference === null || sourceName === null) {
      skipped += 1;
      continue;
    }
    // One candidate per organization. The index lists one row per ticker, so a
    // multi-class issuer appears more than once under the same CIK, and
    // counting it twice would overstate a bounded run's organization count.
    if (seen.has(reference.normalizedValue)) {
      skipped += 1;
      continue;
    }
    seen.add(reference.normalizedValue);
    if (select !== null) {
      let selected = false;
      try {
        selected = select(sourceName) === true;
      } catch {
        selected = false;
      }
      if (!selected) {
        filtered += 1;
        continue;
      }
    }
    candidates.push(Object.freeze({
      cik: reference.normalizedValue,
      sourceName,
      indexPosition: position,
    }));
  }
  return { candidates: Object.freeze(candidates), skipped, filtered };
}

export interface SecEdgarProjectionInput {
  readonly payload: unknown;
  readonly capability: RegistryCapability;
  readonly sourceLocator: string;
  readonly observedAt: string;
  readonly responseContentDigest: string;
  /** The CIK the request was made for. The response must agree with it. */
  readonly requestedCik: string;
  readonly payloadBytes: number;
}

/**
 * Project one submissions payload into an organization.
 *
 * Fail-closed on every axis: an unofficial locator, a non-canonical instant, a
 * digest that is not a digest, the wrong capability, an unusable or disagreeing
 * CIK, or an unusable name all refuse the whole payload rather than producing a
 * partial organization. A field the capability does not declare is recorded as
 * NOT_SUPPORTED even when the response carries a value for it.
 */
export function parseSecEdgarOrganization(
  input: SecEdgarProjectionInput,
): SecEdgarOrganizationResult {
  const reject = (reason: SecEdgarRejection): SecEdgarOrganizationResult =>
    ({ ok: false, reason });

  if (!input || typeof input !== "object") return reject("PAYLOAD_NOT_OBJECT");
  const { capability } = input;
  if (!capability || typeof capability !== "object" ||
      capability.registerCode !== "US_SEC_EDGAR") {
    return reject("CAPABILITY_NOT_SEC_EDGAR");
  }
  if (!Number.isInteger(input.payloadBytes) || input.payloadBytes < 1 ||
      input.payloadBytes > MAX_SEC_EDGAR_SUBMISSIONS_BYTES) {
    return reject("PAYLOAD_TOO_LARGE");
  }
  if (!isOfficialSecEdgarLocator(input.sourceLocator)) return reject("LOCATOR_NOT_OFFICIAL");
  if (!isCanonicalInstant(input.observedAt)) return reject("OBSERVED_AT_NOT_CANONICAL");
  if (!isSha256Hex(input.responseContentDigest)) return reject("RESPONSE_DIGEST_UNUSABLE");

  const payload = input.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return reject("PAYLOAD_NOT_OBJECT");
  }
  const row = payload as Record<string, unknown>;

  const reference = supplementaryOrganizationReference({
    kind: "SEC_CIK",
    value: typeof row.cik === "number" ? String(row.cik) : String(row.cik ?? ""),
  });
  if (reference === null) return reject("CIK_UNUSABLE");
  const requested = supplementaryOrganizationReference({
    kind: "SEC_CIK", value: input.requestedCik,
  });
  if (requested === null) return reject("CIK_UNUSABLE");
  // A response for another organization than the one requested is a mismatch,
  // not data: accepting it would file one organization's facts under another's
  // reference.
  if (requested.normalizedValue !== reference.normalizedValue) return reject("CIK_MISMATCH");

  const organizationName = comparableText(row.name, 200);
  if (organizationName === null) return reject("ORGANIZATION_NAME_UNUSABLE");

  const addresses = row.addresses;
  if (addresses !== undefined && (addresses === null || typeof addresses !== "object")) {
    return reject("UNEXPECTED_PAYLOAD_SHAPE");
  }
  const business = (addresses as Record<string, unknown> | undefined)?.business;
  if (business !== undefined && business !== null && typeof business !== "object") {
    return reject("UNEXPECTED_PAYLOAD_SHAPE");
  }
  const businessAddress = (business ?? {}) as Record<string, unknown>;

  const formerNames = row.formerNames;
  if (formerNames !== undefined && formerNames !== null && !Array.isArray(formerNames)) {
    return reject("UNEXPECTED_PAYLOAD_SHAPE");
  }

  const provenanceFor = (fieldKey: string): ProvenanceInput => ({
    fieldKey,
    jurisdiction: capability.jurisdiction,
    registerCode: capability.registerCode,
    channel: capability.channel,
    sourceLocator: input.sourceLocator,
    observedAt: input.observedAt,
    registerAsOf: null,
    restriction: null,
  });

  /** A field the capability does not declare is NOT_SUPPORTED, value or no value. */
  const declared = (fieldKey: RegistryFieldKey): boolean =>
    fieldSupport(capability, fieldKey) !== "NOT_SUPPORTED";

  const nameField: RegistryField<string> = declared("organizationName")
    ? verifiedValue("organizationName", organizationName, serializeText,
        provenanceFor("organizationName"))
    : absentField<string>("organizationName", "NOT_SUPPORTED",
        provenanceFor("organizationName"));

  const entityTypeValue = comparableText(row.entityType, 64);
  const legalFormField: RegistryField<CodedValue> = !declared("legalForm")
    ? absentField<CodedValue>("legalForm", "NOT_SUPPORTED", provenanceFor("legalForm"))
    : entityTypeValue === null
      ? absentField<CodedValue>("legalForm", "UNAVAILABLE", provenanceFor("legalForm"))
      : verifiedValue("legalForm", boundedCodedValue(entityTypeValue, null),
          serializeCodedValue, provenanceFor("legalForm"));

  // EDGAR publishes no entity-status field. There is nothing to read, so the
  // answer is UNAVAILABLE — not VERIFIED_EMPTY, which would assert that the
  // source answered "no status".
  const entityStatusField: RegistryField<CodedValue> = declared("entityStatus")
    ? absentField<CodedValue>("entityStatus", "UNAVAILABLE", provenanceFor("entityStatus"))
    : absentField<CodedValue>("entityStatus", "NOT_SUPPORTED", provenanceFor("entityStatus"));

  const address: PostalAddress = boundedPostalAddress({
    country: businessAddress.countryCode ?? businessAddress.country ?? null,
    region: businessAddress.stateOrCountry ?? null,
    locality: businessAddress.city ?? null,
    street: null,
    postalCode: businessAddress.zipCode ?? null,
    formatted: null,
  });
  const addressHasValue = address.country !== null || address.region !== null ||
    address.locality !== null || address.postalCode !== null;
  const addressField: RegistryField<PostalAddress> = !declared("registeredAddress")
    ? absentField<PostalAddress>("registeredAddress", "NOT_SUPPORTED",
        provenanceFor("registeredAddress"))
    : business === undefined || business === null
      ? absentField<PostalAddress>("registeredAddress", "UNAVAILABLE",
          provenanceFor("registeredAddress"))
      : !addressHasValue
        ? absentField<PostalAddress>("registeredAddress", "VERIFIED_EMPTY",
            provenanceFor("registeredAddress"))
        : verifiedValue("registeredAddress", address, serializePostalAddress,
            provenanceFor("registeredAddress"));

  // `alternativeNames` is undeclared in EDGAR's row, so the former names the
  // response carries are counted as an attribute and never published as a
  // collection of verified alternative names.
  const alternativeNamesCollection: RegistryCollection<string> =
    absentCollection<string>("alternativeNames", "NOT_SUPPORTED",
      provenanceFor("alternativeNames"));

  const attributes: SecEdgarOrganizationAttributes = Object.freeze({
    entityTypeValue,
    sicCode: comparableText(row.sic, 16),
    sicDescription: comparableText(row.sicDescription, 200),
    stateOfIncorporationValue: comparableText(row.stateOfIncorporation, 120),
    formerNameCount: Array.isArray(formerNames) ? formerNames.length : 0,
    isForeignBusinessAddress: typeof businessAddress.isForeignLocation === "boolean"
      ? businessAddress.isForeignLocation
      : businessAddress.isForeignLocation === "1"
        ? true
        : businessAddress.isForeignLocation === "0"
          ? false
          : null,
  });

  const retrieval = Object.freeze({
    channel: capability.channel,
    sourceLocator: input.sourceLocator,
    observedAt: input.observedAt,
    responseContentDigest: input.responseContentDigest,
    capabilityVersion: capability.capabilityVersion,
    adapterPolicyVersion: capability.adapterPolicyVersion,
  });

  const draft = {
    organizationVersion: SEC_EDGAR_ORGANIZATION_VERSION as typeof SEC_EDGAR_ORGANIZATION_VERSION,
    projectionPolicyVersion:
      SEC_EDGAR_PROJECTION_POLICY_VERSION as typeof SEC_EDGAR_PROJECTION_POLICY_VERSION,
    reference,
    registryIdentityEstablished: false as const,
    registryIdentifierStatus: "UNRESOLVED_NO_IDENTITY_BEARING_SOURCE" as const,
    jurisdiction: capability.jurisdiction,
    registerCode: capability.registerCode,
    organizationName: observeField("organizationName", nameField),
    legalForm: observeField("legalForm", legalFormField),
    entityStatus: observeField("entityStatus", entityStatusField),
    registeredAddress: observeField("registeredAddress", addressField),
    alternativeNames: observeCollection("alternativeNames", alternativeNamesCollection),
    attributes,
    retrieval,
  };

  return {
    ok: true,
    organization: Object.freeze({
      ...draft,
      organizationDigest: secEdgarOrganizationDigest(draft),
    }),
  };
}

/**
 * The organization's evidence digest.
 *
 * Over the reference, the projection policy, the retrieval provenance and each
 * field's own evidence digest — so a change to any published value, to the
 * locator, to the observation time or to the response bytes changes it. The
 * attributes are folded in too: they are not field evidence, but they are part
 * of what was recorded and must not be silently editable.
 */
export function secEdgarOrganizationDigest(
  organization: Omit<SecEdgarOrganization, "organizationDigest">,
): string {
  return canonicalDigest(SEC_EDGAR_ORGANIZATION_DIGEST_DOMAIN, [
    organization.organizationVersion,
    organization.projectionPolicyVersion,
    organization.reference.referenceDigest,
    organization.jurisdiction,
    organization.registerCode,
    organization.retrieval.sourceLocator,
    organization.retrieval.observedAt,
    organization.retrieval.responseContentDigest,
    organization.retrieval.capabilityVersion,
    organization.retrieval.adapterPolicyVersion,
    observedFieldDigest(organization.organizationName),
    observedFieldDigest(organization.legalForm),
    observedFieldDigest(organization.entityStatus),
    observedFieldDigest(organization.registeredAddress),
    observedCollectionDigest(organization.alternativeNames),
    organization.attributes.entityTypeValue,
    organization.attributes.sicCode,
    organization.attributes.sicDescription,
    organization.attributes.stateOfIncorporationValue,
    String(organization.attributes.formerNameCount),
    organization.attributes.isForeignBusinessAddress === null
      ? null
      : String(organization.attributes.isForeignBusinessAddress),
  ]);
}

/** Recompute and compare. An organization whose digest does not cover it is not evidence. */
export function verifySecEdgarOrganization(organization: unknown): boolean {
  if (!organization || typeof organization !== "object") return false;
  const candidate = organization as SecEdgarOrganization;
  if (candidate.organizationVersion !== SEC_EDGAR_ORGANIZATION_VERSION) return false;
  if (candidate.registryIdentityEstablished !== false) return false;
  if (!isSha256Hex(candidate.organizationDigest)) return false;
  const { organizationDigest, ...rest } = candidate;
  try {
    return secEdgarOrganizationDigest(rest) === organizationDigest;
  } catch {
    return false;
  }
}

/** The response digest a transport must record, over the exact bytes it read. */
export function secEdgarResponseDigest(body: string): string {
  return contentDigest(body);
}
