// US-first jurisdiction primitives.
//
// Accepted architecture §17.1-§17.2 (feasibility report), §13 (proposal) and §8
// (ADR): the primary market is the United States, the target is all 50 states
// delivered progressively, and company formation and qualification records are
// STATE-issued. There is no single national US business register.
//
// Three separations are load-bearing here:
//
//   1. A jurisdiction is a country, optionally qualified by a subdivision.
//      "US" alone is not a registry jurisdiction for formation records: a US
//      registry identity is always state-qualified ("US-CA").
//   2. The issuing register/agency is a SEPARATE axis from the jurisdiction.
//      One state could expose more than one register or channel, and the state
//      code never implies which agency answered.
//   3. The 50 states are a closed set. DC and the territories are modelled as
//      future jurisdictions and are deliberately NOT members of it, so a
//      completeness check over "the 50 states" cannot be satisfied by padding
//      the list with non-states.
//
// Nothing here names an agency, a URL, an access route or a fee. No official
// state source has been verified yet, so every such fact is UNKNOWN and lives
// in the capability catalogue as NOT_ASSESSED.
//
// This module performs no I/O and holds no state.

/** The 50 states, and only the 50 states. */
export const US_STATE_CODES = Object.freeze([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA",
  "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD",
  "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ",
  "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC",
  "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY",
] as const);

export type UsStateCode = (typeof US_STATE_CODES)[number];

export const US_STATE_NAMES: Readonly<Record<UsStateCode, string>> = Object.freeze({
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California",
  CO: "Colorado", CT: "Connecticut", DE: "Delaware", FL: "Florida", GA: "Georgia",
  HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri",
  MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio",
  OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina",
  SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont",
  VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
});

/**
 * Jurisdictions that exist and are explicitly OUT of the 50-state acceptance
 * count. They are listed so their exclusion is a recorded decision rather than
 * an oversight, and so a later extension has somewhere to start.
 */
export const FUTURE_US_JURISDICTIONS = Object.freeze([
  Object.freeze({ code: "DC", name: "District of Columbia", kind: "FEDERAL_DISTRICT" as const }),
  Object.freeze({ code: "PR", name: "Puerto Rico", kind: "TERRITORY" as const }),
  Object.freeze({ code: "VI", name: "U.S. Virgin Islands", kind: "TERRITORY" as const }),
  Object.freeze({ code: "GU", name: "Guam", kind: "TERRITORY" as const }),
  Object.freeze({ code: "AS", name: "American Samoa", kind: "TERRITORY" as const }),
  Object.freeze({ code: "MP", name: "Northern Mariana Islands", kind: "TERRITORY" as const }),
]);

export function isUsStateCode(value: unknown): value is UsStateCode {
  return typeof value === "string" && (US_STATE_CODES as readonly string[]).includes(value);
}

export function isFutureUsJurisdictionCode(value: unknown): boolean {
  return typeof value === "string" &&
    FUTURE_US_JURISDICTIONS.some(entry => entry.code === value);
}

/**
 * A jurisdiction: an ISO 3166-1 alpha-2 country, optionally qualified by a
 * subdivision code. `subdivision` is null for a national register.
 */
export interface Jurisdiction {
  readonly country: string;
  readonly subdivision: string | null;
}

const COUNTRY = /^[A-Z]{2}$/;
const SUBDIVISION = /^[A-Z0-9]{1,3}$/;

/**
 * The canonical wire form, ISO 3166-2 style: "EE", "GB", "US-CA".
 *
 * Country-only codes are unchanged from the earlier contract, so existing
 * Estonian and UK identity digests are byte-identical under this revision.
 */
export function jurisdictionCode(jurisdiction: Jurisdiction): string {
  if (!jurisdiction || !COUNTRY.test(jurisdiction.country ?? "")) {
    throw new TypeError("A jurisdiction requires an uppercase alpha-2 country code");
  }
  const subdivision = jurisdiction.subdivision;
  if (subdivision === null || subdivision === undefined) return jurisdiction.country;
  if (!SUBDIVISION.test(subdivision)) {
    throw new TypeError("A jurisdiction subdivision must be a short uppercase code");
  }
  return `${jurisdiction.country}-${subdivision}`;
}

export function parseJurisdictionCode(value: unknown): Jurisdiction | null {
  if (typeof value !== "string" || value.length > 6) return null;
  const [country, subdivision, ...rest] = value.split("-");
  if (rest.length > 0 || !country || !COUNTRY.test(country)) return null;
  if (subdivision === undefined) return Object.freeze({ country, subdivision: null });
  if (!SUBDIVISION.test(subdivision)) return null;
  return Object.freeze({ country, subdivision });
}

export function isJurisdictionCode(value: unknown): value is string {
  return parseJurisdictionCode(value) !== null;
}

/**
 * Countries for which a subdivision-qualified jurisdiction is meaningful, with
 * the closed set of subdivisions each one admits.
 *
 * This is the single place that answers "is US-CA a jurisdiction we support?".
 * `parseJurisdictionCode` answers only the shape question, and shape alone would
 * admit "US-ZZ", "US-999" and "EE-XX" — three different kinds of nonsense, each
 * of which would then flow into a field provenance, a capability row and an
 * identity digest as though it named a real register.
 *
 * A country absent from this map admits no subdivision at all, which is why
 * "EE", "GB", "US" and "EU" keep working unchanged while "EE-XX" is refused:
 * no Estonian subnational business register has been established, so a
 * subdivision there would be an invention.
 */
const SUBDIVIDED_COUNTRIES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  // The fifty states, and only the fifty states. DC and the territories are
  // deliberately absent for the reason given at US_STATE_CODES: a completeness
  // check over "the 50 states" must not be satisfiable by padding the list.
  US: US_STATE_CODES,
});

/**
 * A jurisdiction code we actually support, as opposed to one that merely has a
 * valid shape.
 *
 * Country-only codes are accepted exactly as before, so every pre-existing
 * Estonian, UK, US-national and EU capability row and identity digest is
 * unchanged. A subdivision is accepted only where it is a member of that
 * country's closed subdivision set.
 */
export function isSupportedJurisdictionCode(value: unknown): value is string {
  const jurisdiction = parseJurisdictionCode(value);
  if (jurisdiction === null) return false;
  if (jurisdiction.subdivision === null) return true;
  const admitted = SUBDIVIDED_COUNTRIES[jurisdiction.country];
  return admitted !== undefined && admitted.includes(jurisdiction.subdivision);
}

/** True only for one of the fifty state jurisdiction codes, for example "US-CA". */
export function isUsStateJurisdictionCode(value: unknown): value is string {
  const jurisdiction = parseJurisdictionCode(value);
  return jurisdiction !== null && jurisdiction.country === "US" &&
    isUsStateCode(jurisdiction.subdivision);
}

/** The US state a state jurisdiction code names, or null. */
export function usStateOfJurisdictionCode(value: unknown): UsStateCode | null {
  const jurisdiction = parseJurisdictionCode(value);
  if (jurisdiction === null || jurisdiction.country !== "US") return null;
  return isUsStateCode(jurisdiction.subdivision) ? jurisdiction.subdivision : null;
}

/** The jurisdiction code of one US state, for example "US-CA". */
export function usStateJurisdictionCode(state: UsStateCode): string {
  if (!isUsStateCode(state)) throw new TypeError("A US state code is required");
  return `US-${state}`;
}

/**
 * Our own placeholder register code for a state's business-entity register.
 *
 * It identifies the register SLOT, not an agency: the issuing agency's name,
 * its official search URL and every access fact are UNKNOWN until verified
 * against that state's official source, and the capability entry records them
 * as null under NOT_ASSESSED. Naming an agency here would be an invention, and
 * a state that turns out to expose more than one register gets additional
 * codes rather than a redefinition of this one.
 */
export function usStateRegisterCode(state: UsStateCode): string {
  if (!isUsStateCode(state)) throw new TypeError("A US state code is required");
  return `US_${state}_STATE_REGISTER`;
}

export const US_STATE_REGISTER_CODES: readonly string[] = Object.freeze(
  US_STATE_CODES.map(state => usStateRegisterCode(state)),
);

/** The state a placeholder state-register code belongs to, or null. */
export function usStateOfRegisterCode(registerCode: unknown): UsStateCode | null {
  if (typeof registerCode !== "string") return null;
  const match = /^US_([A-Z]{2})_STATE_REGISTER$/.exec(registerCode);
  const state = match?.[1];
  return isUsStateCode(state) ? state : null;
}

/**
 * The jurisdiction each NATIONAL register issues for.
 *
 * This map and `usStateOfRegisterCode` together are the single source of truth
 * for register-to-jurisdiction OWNERSHIP, which is a different question from
 * whether a jurisdiction code is well formed. It lives here, in the module that
 * has no dependencies, so field provenance, capability rows, identity digests
 * and cross-state relationships all answer it the same way instead of each
 * re-deciding it.
 *
 * Deliberately absent: US_SEC_EDGAR and EU_BRIS. EDGAR is a federal disclosure
 * system and BRIS a search layer over other registers; neither issues an
 * identity, so neither owns a jurisdiction here. Their capability rows still
 * carry the country-only codes "US" and "EU", and the consistency checks below
 * impose no constraint on a register they do not know, so those rows are
 * unaffected.
 */
const NATIONAL_REGISTER_JURISDICTIONS: Readonly<Record<string, string>> = Object.freeze({
  EE_ARIREGISTER: "EE",
  UK_COMPANIES_HOUSE: "GB",
});

/**
 * The jurisdiction a register code issues for, or null where the register is
 * unknown to us or issues no identity of its own.
 *
 * Null means "we have established no ownership", never "any jurisdiction is
 * fine": a caller that needs a fail-closed answer must treat null as a refusal
 * for its own purpose, which `organizationRegistryKey` does.
 */
export function jurisdictionOwningRegisterCode(registerCode: unknown): string | null {
  if (typeof registerCode !== "string") return null;
  const national = NATIONAL_REGISTER_JURISDICTIONS[registerCode];
  if (national !== undefined) return national;
  const state = usStateOfRegisterCode(registerCode);
  return state === null ? null : usStateJurisdictionCode(state);
}

/**
 * Whether a (jurisdiction, register) pair is self-consistent.
 *
 * A register whose ownership is established must be paired with exactly its own
 * jurisdiction: "US-CA" with the New York register is a contradiction, not a
 * near-miss. For a register with no established ownership the pair carries no
 * claim to contradict, so it is not refused here; the callers that require an
 * identity-bearing register refuse it on that stronger ground instead.
 */
export function registerMatchesJurisdiction(
  registerCode: unknown,
  jurisdiction: unknown,
): boolean {
  if (!isSupportedJurisdictionCode(jurisdiction)) return false;
  const owning = jurisdictionOwningRegisterCode(registerCode);
  return owning === null || owning === jurisdiction;
}

/**
 * Source families. EDGAR is kept in its own family so it can never be counted
 * as state registry coverage or substituted for a state-issued identity.
 */
export const REGISTRY_SOURCE_FAMILIES = Object.freeze([
  "STATE_BUSINESS_REGISTRY",     // a US state's formation/qualification register
  "NATIONAL_BUSINESS_REGISTRY",  // a national register, e.g. Estonia or the UK
  "SUPPLEMENTARY_DISCLOSURE",    // disclosure filings, e.g. SEC EDGAR
  "PORTAL_CATALOGUE",            // a search layer over other registers, e.g. BRIS
] as const);

export type RegistrySourceFamily = (typeof REGISTRY_SOURCE_FAMILIES)[number];

export function isRegistrySourceFamily(value: unknown): value is RegistrySourceFamily {
  return typeof value === "string" &&
    (REGISTRY_SOURCE_FAMILIES as readonly string[]).includes(value);
}

/** Only these families can supply an organization's registry identity. */
export const IDENTITY_BEARING_SOURCE_FAMILIES: readonly RegistrySourceFamily[] = Object.freeze([
  "STATE_BUSINESS_REGISTRY",
  "NATIONAL_BUSINESS_REGISTRY",
]);

export function familyMaySupplyRegistryIdentity(family: unknown): boolean {
  return isRegistrySourceFamily(family) &&
    IDENTITY_BEARING_SOURCE_FAMILIES.includes(family);
}
