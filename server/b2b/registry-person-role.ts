// Source-specific person-role semantics.
//
// US state registers publish several person roles that mean different things,
// and the differences are legally material:
//
//   - A REGISTERED AGENT is an address for service of process. In many states
//     it is a commercial agent company that has never met the organization's
//     management and has no authority to bind it.
//   - An INCORPORATOR or ORGANIZER signed the formation document. That act may
//     be historical and confers no continuing authority at all.
//   - OFFICER, DIRECTOR, MANAGER and MEMBER are source-defined titles whose
//     meaning differs by state and by entity type. A "member" of an LLC is an
//     owner, not necessarily a manager; a "manager" may or may not be an
//     owner.
//   - LEGAL_REPRESENTATIVE is a conclusion, not a title. It holds only where
//     the source's own documentation characterizes the listed person as
//     representing the organization.
//
// Collapsing these into one "representative" notion would promote a commercial
// registered-agent company into a decision-maker. This module therefore keeps
// three things apart and never derives one from another:
//
//   1. The source's own role code and wording, verbatim. Never rewritten,
//      never translated, never normalized into our vocabulary in place.
//   2. Our role CATEGORY, which is a separate derived field and is
//      UNKNOWN_ROLE unless an explicit per-register mapping entry exists. There
//      is no heuristic, no substring matching and no English-word guessing: an
//      unmapped code from any register stays unknown.
//   3. The gate decisions, which are functions returning an explicit reason
//      code. Registered agents and incorporators/organizers are refused by a
//      named rule, and commercial decision-making is refused for every registry
//      role without exception, because that evidence comes from the
//      organization's own corroborated host (Rule R-1), never from a register.
//
// Effective dates (`appointedOn` / `terminatedOn`) and provenance stay on the
// person record where the source put them; the gate reads them rather than
// assuming a listing is current.
//
// This module performs no I/O and holds no state.
import { canonicalDigest, comparableText } from "./registry-canonical.ts";
import { type RegistryCapability } from "./registry-capability.ts";
import {
  type RegistryPersonRecord,
  verifyRegistryPersonRecord,
} from "./registry-record.ts";

export const PERSON_ROLE_VERSION = "b2b-person-role-v1";

/**
 * Role categories. Each is a distinct member, so no two can be conflated by a
 * type that happens to accept both.
 */
export const PERSON_ROLE_CATEGORIES = Object.freeze([
  "REGISTERED_AGENT",           // service of process only; no authority
  "INCORPORATOR_OR_ORGANIZER",  // signed the formation document; possibly historical
  "OFFICER",                    // source-defined officer title
  "DIRECTOR",                   // source-defined board role
  "MANAGER",                    // source-defined LLC manager
  "MEMBER",                     // source-defined LLC member (ownership, not authority)
  "LEGAL_REPRESENTATIVE",       // the source itself characterizes representation
  "UNKNOWN_ROLE",               // the source's role semantics are not established
] as const);

export type PersonRoleCategory = (typeof PERSON_ROLE_CATEGORIES)[number];

export function isPersonRoleCategory(value: unknown): value is PersonRoleCategory {
  return typeof value === "string" &&
    (PERSON_ROLE_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Categories that can never, on any evidence available from a register
 * listing, be read as legal representation, executive authority or commercial
 * decision-making. The refusal is a lookup against this list, not a judgement
 * call at each call site.
 */
export const NEVER_AUTHORITATIVE_CATEGORIES: readonly PersonRoleCategory[] = Object.freeze([
  "REGISTERED_AGENT",
  "INCORPORATOR_OR_ORGANIZER",
  "UNKNOWN_ROLE",
]);

export function isNeverAuthoritativeCategory(category: unknown): boolean {
  return isPersonRoleCategory(category) && NEVER_AUTHORITATIVE_CATEGORIES.includes(category);
}

/**
 * The explicit role-code mapping, keyed by `<registerCode>|<verbatim code>`.
 *
 * Only entries whose meaning was read from the register's own documentation
 * appear here. Estonia is a secondary reference jurisdiction, and "JUHL"
 * (juhatuse liige) is the one code whose representation semantics the register
 * publishes on the registry card alongside the representation-rights wording.
 *
 * No US state code appears, because no US state source has been verified: the
 * fifty catalogue rows are NOT_ASSESSED, so every US role code classifies as
 * UNKNOWN_ROLE until that state's official vocabulary is documented.
 */
export const SOURCE_ROLE_CATEGORY_MAP: Readonly<Record<string, PersonRoleCategory>> = Object.freeze({
  "EE_ARIREGISTER|JUHL": "LEGAL_REPRESENTATIVE",
});

/**
 * Classify one register's verbatim role code.
 *
 * Unmapped is UNKNOWN_ROLE, including for codes whose English reading looks
 * obvious: "AGENT", "ORGANIZER" and "PRESIDENT" from an unverified state
 * register mean whatever that state's statute says they mean, which we have
 * not read.
 */
export function classifySourceRole(
  registerCode: unknown,
  sourceRoleCode: unknown,
): PersonRoleCategory {
  if (typeof registerCode !== "string" || typeof sourceRoleCode !== "string") {
    return "UNKNOWN_ROLE";
  }
  const code = comparableText(sourceRoleCode, 64);
  if (code === null) return "UNKNOWN_ROLE";
  return SOURCE_ROLE_CATEGORY_MAP[`${registerCode}|${code}`] ?? "UNKNOWN_ROLE";
}

/**
 * One person's role at one register, as the source stated it plus our derived
 * category. The verbatim fields and the category are separate members, so a
 * reader can always see what the source actually said.
 */
export interface SourcePersonRole {
  readonly roleVersion: typeof PERSON_ROLE_VERSION;
  readonly registerCode: string;
  readonly jurisdiction: string;
  /** Verbatim, exactly as the source published it. */
  readonly sourceRoleCode: string;
  /** Verbatim wording, or null where the source published none. */
  readonly sourceRoleText: string | null;
  /** Derived, never the source's own word. */
  readonly category: PersonRoleCategory;
  readonly effectiveFrom: string | null;
  readonly effectiveTo: string | null;
  readonly roleDigest: string;
}

export const PERSON_ROLE_DIGEST_DOMAIN = "b2b.registry.person-role";

export type RoleReadRefusal =
  | "NO_SOURCE_ROLE_CODE"
  | "CAPABILITY_UNUSABLE"
  /** The record was observed from a register other than the capability's. */
  | "PERSON_FROM_ANOTHER_REGISTER"
  /** The record was observed through a different access channel. */
  | "PERSON_FROM_ANOTHER_ACCESS_CHANNEL"
  /** The record's own fields, provenance or digest do not verify. */
  | "PERSON_RECORD_UNVERIFIED";

export type RoleReadResult =
  | { readonly ok: true; readonly role: SourcePersonRole }
  | { readonly ok: false; readonly reason: RoleReadRefusal };

/**
 * Read the role a register published for one person.
 *
 * It reads the person record's own verbatim role fields and effective dates
 * and derives nothing else. A record without a verified role code yields no
 * role at all rather than an empty one, because "no role stated" and "a role
 * we could not classify" are different facts.
 *
 * The capability is the vocabulary the role is read IN, so the record must
 * actually have come from the register that capability describes. Previously
 * nothing tied the two together: a person observed from one state's register,
 * passed with another state's capability, was classified in the second state's
 * vocabulary and stamped with its jurisdiction, and the resulting role digest
 * named a register that had never published the role.
 *
 * The WHOLE record is verified first, with the record contract's own verifier.
 * This function is exported and is reachable without the record builder, and it
 * previously trusted three members of whatever object it was handed: a record
 * whose `registeredRoleCode` had been replaced after construction, or whose
 * digest covered different fields, produced a role — and from there legal
 * representation evidence — with the mutation invisible, because the role
 * digest folds in the record's own `evidenceDigest` string rather than checking
 * it. There is deliberately no second verifier here: an unverifiable record is
 * refused by the one contract that owns the question.
 */
export function readSourcePersonRole(input: {
  readonly capability: RegistryCapability;
  readonly person: RegistryPersonRecord;
}): RoleReadResult {
  const capability = input?.capability;
  const person = input?.person;
  if (!capability || typeof capability.registerCode !== "string" ||
      typeof capability.jurisdiction !== "string" || !person) {
    return Object.freeze({ ok: false as const, reason: "CAPABILITY_UNUSABLE" as const });
  }
  if (!verifyRegistryPersonRecord(person)) {
    // Covers a record that was never built by `buildRegistryPersonRecord` — and
    // so was never checked for agreeing on one source at all — as well as one
    // mutated after it was.
    return Object.freeze({ ok: false as const, reason: "PERSON_RECORD_UNVERIFIED" as const });
  }
  if (person.sourceRegisterCode !== capability.registerCode ||
      person.sourceJurisdiction !== capability.jurisdiction) {
    return Object.freeze({ ok: false as const, reason: "PERSON_FROM_ANOTHER_REGISTER" as const });
  }
  if (person.sourceChannel !== capability.channel) {
    // The capability describes one channel's vocabulary, completeness and
    // access terms. A record observed through another channel is a different
    // observation under different conditions, and combining the two would
    // attribute this channel's guarantees to evidence collected without them.
    return Object.freeze({
      ok: false as const,
      reason: "PERSON_FROM_ANOTHER_ACCESS_CHANNEL" as const,
    });
  }
  if (person.registeredRoleCode?.status !== "VERIFIED_VALUE") {
    return Object.freeze({ ok: false as const, reason: "NO_SOURCE_ROLE_CODE" as const });
  }
  const sourceRoleCode = person.registeredRoleCode.value;
  const sourceRoleText = person.registeredRoleText?.status === "VERIFIED_VALUE"
    ? person.registeredRoleText.value : null;
  const effectiveFrom = person.appointedOn?.status === "VERIFIED_VALUE"
    ? person.appointedOn.value : null;
  const effectiveTo = person.terminatedOn?.status === "VERIFIED_VALUE"
    ? person.terminatedOn.value : null;
  const category = classifySourceRole(capability.registerCode, sourceRoleCode);
  const roleDigest = canonicalDigest(PERSON_ROLE_DIGEST_DOMAIN, [
    PERSON_ROLE_VERSION,
    capability.jurisdiction,
    capability.registerCode,
    sourceRoleCode,
    sourceRoleText,
    category,
    effectiveFrom,
    effectiveTo,
    person.evidenceDigest,
  ]);
  return Object.freeze({
    ok: true as const,
    role: Object.freeze({
      roleVersion: PERSON_ROLE_VERSION,
      registerCode: capability.registerCode,
      jurisdiction: capability.jurisdiction,
      sourceRoleCode,
      sourceRoleText,
      category,
      effectiveFrom,
      effectiveTo,
      roleDigest,
    }),
  });
}

// ---------------------------------------------------------------------------
// Gates
// ---------------------------------------------------------------------------

export type LegalRepresentationRefusal =
  | "ROLE_NEVER_IMPLIES_AUTHORITY"
  | "ROLE_SEMANTICS_NOT_LEGAL_REPRESENTATION"
  | "SOURCE_DOES_NOT_CHARACTERIZE_LEGAL_REPRESENTATION"
  | "ROLE_FROM_ANOTHER_REGISTER"
  | "ROLE_TERMINATED";

export type LegalRepresentationDecision =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: LegalRepresentationRefusal };

/**
 * Whether a role's SEMANTICS are legal representation at all, ignoring whether
 * the appointment is still in force.
 *
 * Three independent conditions must hold, each with its own reason code: the
 * category is not one that can never carry authority; the category is
 * LEGAL_REPRESENTATIVE (an OFFICER or MANAGER title is not, on its own); and
 * the capability records that this source's documentation characterizes legal
 * representation, for the same register the role came from.
 *
 * This is the gate for recording evidence. A terminated appointment is a real,
 * recordable fact about a person — the evidence record carries its effective
 * dates and an explicit `representationCurrent` — so termination is judged by
 * `roleMayEstablishLegalRepresentation` below, not here.
 */
export function roleSemanticsAreLegalRepresentation(
  role: SourcePersonRole,
  capability: RegistryCapability,
): LegalRepresentationDecision {
  const refuse = (reason: LegalRepresentationRefusal): LegalRepresentationDecision =>
    Object.freeze({ ok: false as const, reason });
  if (!role || !capability) return refuse("ROLE_FROM_ANOTHER_REGISTER");
  if (isNeverAuthoritativeCategory(role.category)) return refuse("ROLE_NEVER_IMPLIES_AUTHORITY");
  if (role.category !== "LEGAL_REPRESENTATIVE") {
    return refuse("ROLE_SEMANTICS_NOT_LEGAL_REPRESENTATION");
  }
  if (role.registerCode !== capability.registerCode ||
      role.jurisdiction !== capability.jurisdiction) {
    return refuse("ROLE_FROM_ANOTHER_REGISTER");
  }
  if (capability.legalRepresentativeCharacterizationSupported !== true) {
    return refuse("SOURCE_DOES_NOT_CHARACTERIZE_LEGAL_REPRESENTATION");
  }
  return Object.freeze({ ok: true as const });
}

/**
 * Whether a role may be read as CURRENT legal representation: the semantics
 * above, plus an appointment the register has not recorded an end date for.
 */
export function roleMayEstablishLegalRepresentation(
  role: SourcePersonRole,
  capability: RegistryCapability,
): LegalRepresentationDecision {
  const semantics = roleSemanticsAreLegalRepresentation(role, capability);
  if (!semantics.ok) return semantics;
  if (role.effectiveTo !== null) {
    return Object.freeze({ ok: false as const, reason: "ROLE_TERMINATED" as const });
  }
  return Object.freeze({ ok: true as const });
}

/**
 * Whether a registry role may be read as executive authority. Never.
 *
 * A register publishes who is listed, not who runs the organization. The
 * parameter exists so the refusal is attributable to a role in logs and tests,
 * not so that some category could pass.
 */
export function roleMayEstablishExecutiveAuthority(role: SourcePersonRole): false {
  void role;
  return false;
}

/**
 * Whether a registry role may be read as commercial or operational
 * decision-making. Never: contract B in `b2b-role-evidence.ts` accepts only a
 * document served by the organization's own corroborated host, and there is no
 * path from a register listing into it.
 */
export function roleMayEstablishCommercialDecisionMaking(role: SourcePersonRole): false {
  void role;
  return false;
}

/** The constant refusal reason for the two gates above, for reason-code counts. */
export const REGISTRY_ROLE_NOT_COMMERCIAL_EVIDENCE = "REGISTRY_ROLE_IS_NOT_COMMERCIAL_EVIDENCE";
export const REGISTRY_ROLE_NOT_EXECUTIVE_EVIDENCE = "REGISTRY_ROLE_IS_NOT_EXECUTIVE_EVIDENCE";
