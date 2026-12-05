// Slice 7 — independent legal and commercial decision-maker evidence.
//
// Deliverable 10: these are two contracts over two different kinds of source,
// and neither implies the other. A registered board member is not the buyer,
// and a commercial title is not proof of legal authority.
//
// The separation is structural, not procedural:
//
//   - Contract A accepts a register observation and nothing else. There is no
//     parameter on it that could carry a web page, a provider citation or a
//     model assertion.
//   - Contract B accepts a document served by the organization's own
//     corroborated host and nothing else. There is no parameter on it that
//     could carry a registry role.
//   - A person carries both evidence columns independently. There is no single
//     `role` field anywhere, because one field is exactly the conflation the
//     directive forbids.
//   - A MANUAL_PORTAL_ONLY channel can never satisfy contract A: it cannot be
//     lawfully automated, so evidence drawn from it is inadmissible by
//     construction rather than by policy.
//
// This module performs no I/O and holds no state.
import {
  canonicalDigest,
  comparableText,
  comparisonKey,
  isCanonicalInstant,
  isSha256Hex,
} from "./registry-canonical.ts";
import { type RegistryAccessChannel } from "./registry-field.ts";
import {
  type ExtractedOrganizationDocument,
  type NamedMailboxEvidence,
  findDocumentPerson,
  isGateProducedMailboxEvidence,
  isParserProducedDocument,
  verifyNamedMailboxEvidence,
  verifyOrganizationDocument,
} from "./b2b-organization-jsonld.ts";
import { type RegistryCapability } from "./registry-capability.ts";
import {
  type RegistryPersonRecord,
  verifyRegistryPersonRecord,
} from "./registry-record.ts";
import {
  type LegalRepresentationRefusal,
  type RoleReadRefusal,
  type SourcePersonRole,
  readSourcePersonRole,
  roleSemanticsAreLegalRepresentation,
} from "./registry-person-role.ts";

export const LEGAL_REPRESENTATIVE_EVIDENCE_VERSION = "b2b-legal-representative-evidence-v1";
export const COMMERCIAL_ROLE_EVIDENCE_VERSION = "b2b-commercial-role-evidence-v1";

/** Channels that can lawfully be automated, and so can carry registry evidence. */
export const AUTOMATABLE_REGISTRY_CHANNELS: readonly RegistryAccessChannel[] = Object.freeze([
  "OPEN_DATA_BULK", "REGISTRY_REST", "REGISTRY_SOAP",
]);

// ---------------------------------------------------------------------------
// Contract A — LEGAL_REPRESENTATIVE
// ---------------------------------------------------------------------------

export type LegalEvidenceRejection =
  | "CHANNEL_NOT_AUTOMATABLE"
  | "NO_IDENTIFIED_PERSON"
  | "NO_REGISTERED_ROLE"
  | "SOURCE_LOCATOR_UNUSABLE"
  | "OBSERVATION_TIME_UNUSABLE"
  | "ORGANIZATION_KEY_UNUSABLE"
  /** The record's own fields, provenance or digest do not verify. */
  | "PERSON_RECORD_UNVERIFIED"
  | "PERSON_FROM_ANOTHER_REGISTER"
  /** The record was observed through a channel the capability does not describe. */
  | "PERSON_FROM_ANOTHER_ACCESS_CHANNEL"
  /** The record was observed for a different organization. */
  | "PERSON_FROM_ANOTHER_ORGANIZATION"
  // The role gate's own refusals, kept as distinct codes so a registered agent
  // and an unclassifiable title are not counted as the same rejection.
  | LegalRepresentationRefusal;

export interface LegalRepresentativeEvidence {
  readonly evidenceVersion: typeof LEGAL_REPRESENTATIVE_EVIDENCE_VERSION;
  readonly roleDimension: "LEGAL_REPRESENTATIVE";
  readonly organizationRegistryKey: string;
  readonly jurisdiction: string;
  readonly registerCode: string;
  readonly channel: RegistryAccessChannel;
  /** The person's name as the register published it. */
  readonly personName: string;
  /** A comparison key, for review only. Never an identity. */
  readonly personComparisonKey: string;
  /** Verbatim registered role. Never rewritten. */
  readonly registeredRoleCode: string;
  readonly registeredRoleText: string | null;
  /** Our derived category, carried alongside the verbatim code, never instead of it. */
  readonly roleCategory: SourcePersonRole["category"];
  readonly roleDigest: string;
  /** The register's own rights wording, or null where it publishes none. */
  readonly representationRightsText: string | null;
  readonly representationRightsStatus: string;
  readonly appointedOn: string | null;
  readonly terminatedOn: string | null;
  /** False once the register publishes a termination date. */
  readonly representationCurrent: boolean;
  readonly sourceLocator: string;
  readonly observedAt: string;
  readonly representativeEvidenceDigest: string;
  readonly evidenceDigest: string;
}

export type LegalEvidenceResult =
  | { readonly ok: true; readonly evidence: LegalRepresentativeEvidence }
  | { readonly ok: false; readonly reason: LegalEvidenceRejection };

export const LEGAL_EVIDENCE_DIGEST_DOMAIN = "b2b.evidence.legal-representative";

/**
 * The canonical preimage of legal-representative evidence, computed from the
 * evidence's own members.
 *
 * It is a separate function so the digest can be RECOMPUTED from a stored
 * evidence object, not merely checked for being 64 hex characters. Every part
 * is a member of the evidence, so an object whose role, person, source or
 * representative digest was edited after construction no longer matches the
 * digest it carries.
 */
export function legalRepresentativeEvidenceDigest(evidence: {
  readonly organizationRegistryKey: string;
  readonly jurisdiction: string;
  readonly registerCode: string;
  readonly channel: RegistryAccessChannel;
  readonly personComparisonKey: string;
  readonly registeredRoleCode: string;
  readonly registeredRoleText: string | null;
  readonly roleCategory: SourcePersonRole["category"];
  readonly roleDigest: string;
  readonly representationRightsText: string | null;
  readonly representationRightsStatus: string;
  readonly appointedOn: string | null;
  readonly terminatedOn: string | null;
  readonly sourceLocator: string;
  readonly observedAt: string;
  readonly representativeEvidenceDigest: string;
}): string {
  return canonicalDigest(LEGAL_EVIDENCE_DIGEST_DOMAIN, [
    LEGAL_REPRESENTATIVE_EVIDENCE_VERSION,
    evidence.organizationRegistryKey,
    evidence.jurisdiction,
    evidence.registerCode,
    evidence.channel,
    evidence.personComparisonKey,
    evidence.registeredRoleCode,
    evidence.registeredRoleText,
    evidence.roleCategory,
    evidence.roleDigest,
    evidence.representationRightsText,
    evidence.representationRightsStatus,
    evidence.appointedOn,
    evidence.terminatedOn,
    evidence.sourceLocator,
    evidence.observedAt,
    evidence.representativeEvidenceDigest,
  ]);
}

/**
 * Derive legal-representative evidence from one register observation.
 *
 * The only inputs are a registry key, the capability of the channel it came
 * from, and the representative record itself. A web page cannot be passed here.
 */
export function buildLegalRepresentativeEvidence(input: {
  readonly organizationRegistryKey: string;
  readonly capability: RegistryCapability;
  readonly representative: RegistryPersonRecord;
  readonly sourceLocator: string;
  readonly observedAt: string;
}): LegalEvidenceResult {
  const fail = (reason: LegalEvidenceRejection): LegalEvidenceResult =>
    Object.freeze({ ok: false as const, reason });

  if (!isSha256Hex(input?.organizationRegistryKey)) return fail("ORGANIZATION_KEY_UNUSABLE");
  const capability = input.capability;
  if (!capability || !AUTOMATABLE_REGISTRY_CHANNELS.includes(capability.channel)) {
    // A manual portal cannot be lawfully automated, so it cannot be evidence.
    return fail("CHANNEL_NOT_AUTOMATABLE");
  }
  const representative = input.representative;
  if (!representative || representative.fullName?.status !== "VERIFIED_VALUE") {
    return fail("NO_IDENTIFIED_PERSON");
  }
  // The record is the evidence. Re-verify it here rather than trusting the
  // `evidenceDigest` string it presents: this function copies that digest into
  // the evidence it returns, so an unverified record would have its claim
  // carried forward under a digest nothing had checked.
  if (!verifyRegistryPersonRecord(representative)) {
    return fail("PERSON_RECORD_UNVERIFIED");
  }
  if (representative.sourceRegisterCode !== capability.registerCode ||
      representative.sourceJurisdiction !== capability.jurisdiction) {
    // The evidence records the CAPABILITY's jurisdiction and register, so a
    // record from elsewhere would be attributed to a register that never
    // published it.
    return fail("PERSON_FROM_ANOTHER_REGISTER");
  }
  if (representative.sourceChannel !== capability.channel) {
    // The evidence records the capability's channel too, and the channel is
    // what the access terms, completeness and vocabulary belong to. A record
    // observed through another channel must stay its own observation.
    return fail("PERSON_FROM_ANOTHER_ACCESS_CHANNEL");
  }
  if (representative.organizationRegistryKey !== input.organizationRegistryKey) {
    // The key is the organization this evidence is filed under. A person
    // observed for another organization is not this organization's
    // representative, however well the person's own record verifies: both
    // arrive as separate parameters, so nothing but this check connects them.
    return fail("PERSON_FROM_ANOTHER_ORGANIZATION");
  }
  const personName = comparableText(representative.fullName.value, 200);
  if (personName === null) return fail("NO_IDENTIFIED_PERSON");
  if (representative.registeredRoleCode?.status !== "VERIFIED_VALUE") {
    // Without an exact registered role there is no representation claim.
    return fail("NO_REGISTERED_ROLE");
  }
  // The role gate decides whether this listing is legal representation at all.
  // A registered agent or an incorporator is refused here by category, and a
  // source whose documentation does not characterize representation is refused
  // whatever the title says. Termination is not judged here: a terminated
  // appointment is recorded with its dates and `representationCurrent: false`.
  const roleRead = readSourcePersonRole({ capability, person: representative });
  if (!roleRead.ok) {
    // Each of the reader's refusals keeps its own code: a record that does not
    // verify, one from another register, one from another channel and one with
    // no stated role are four different facts, and collapsing them into
    // NO_REGISTERED_ROLE would report an integrity failure as missing data.
    const mapped: Readonly<Record<RoleReadRefusal, LegalEvidenceRejection>> = {
      PERSON_RECORD_UNVERIFIED: "PERSON_RECORD_UNVERIFIED",
      PERSON_FROM_ANOTHER_REGISTER: "PERSON_FROM_ANOTHER_REGISTER",
      PERSON_FROM_ANOTHER_ACCESS_CHANNEL: "PERSON_FROM_ANOTHER_ACCESS_CHANNEL",
      NO_SOURCE_ROLE_CODE: "NO_REGISTERED_ROLE",
      CAPABILITY_UNUSABLE: "NO_REGISTERED_ROLE",
    };
    return fail(mapped[roleRead.reason]);
  }
  const roleDecision = roleSemanticsAreLegalRepresentation(roleRead.role, capability);
  if (!roleDecision.ok) return fail(roleDecision.reason);
  const sourceLocator = comparableText(input.sourceLocator, 2048);
  if (sourceLocator === null ||
      !(sourceLocator.startsWith("https://") || sourceLocator.startsWith("urn:"))) {
    return fail("SOURCE_LOCATOR_UNUSABLE");
  }
  if (!isCanonicalInstant(input.observedAt)) return fail("OBSERVATION_TIME_UNUSABLE");

  const roleCode = representative.registeredRoleCode.value;
  const roleText = representative.registeredRoleText.status === "VERIFIED_VALUE"
    ? representative.registeredRoleText.value : null;
  const rights = representative.representationRights;
  const rightsText = rights.status === "VERIFIED_VALUE"
    ? [rights.value.normalRuleText, rights.value.specialConditionsText]
        .filter(text => text !== null).join("\n") || null
    : null;
  const appointedOn = representative.appointedOn.status === "VERIFIED_VALUE"
    ? representative.appointedOn.value : null;
  const terminatedOn = representative.terminatedOn.status === "VERIFIED_VALUE"
    ? representative.terminatedOn.value : null;

  const claim = {
    organizationRegistryKey: input.organizationRegistryKey,
    jurisdiction: capability.jurisdiction,
    registerCode: capability.registerCode,
    channel: capability.channel,
    personComparisonKey: comparisonKey(personName),
    registeredRoleCode: roleCode,
    registeredRoleText: roleText,
    roleCategory: roleRead.role.category,
    roleDigest: roleRead.role.roleDigest,
    representationRightsText: rightsText,
    representationRightsStatus: rights.status,
    appointedOn,
    terminatedOn,
    sourceLocator,
    observedAt: input.observedAt,
    representativeEvidenceDigest: representative.evidenceDigest,
  };

  return Object.freeze({
    ok: true as const,
    evidence: Object.freeze({
      evidenceVersion: LEGAL_REPRESENTATIVE_EVIDENCE_VERSION,
      roleDimension: "LEGAL_REPRESENTATIVE" as const,
      ...claim,
      personName,
      representationCurrent: terminatedOn === null,
      evidenceDigest: legalRepresentativeEvidenceDigest(claim),
    }),
  });
}

// ---------------------------------------------------------------------------
// Contract B — COMMERCIAL_DECISION_MAKER / OPERATIONAL_DECISION_MAKER
// ---------------------------------------------------------------------------

export const COMMERCIAL_ROLE_DIMENSIONS = Object.freeze([
  "COMMERCIAL_DECISION_MAKER",
  "OPERATIONAL_DECISION_MAKER",
] as const);

export type CommercialRoleDimension = (typeof COMMERCIAL_ROLE_DIMENSIONS)[number];

/** How the person and title were matched in the organization's own document. */
export const AFFILIATION_MATCHED_FORMS = Object.freeze([
  "LABELED_NAME_AND_TITLE",
  "JSONLD_PERSON",
  "ATTRIBUTABLE_MULTI_PERSON_BLOCK",
] as const);

export type AffiliationMatchedForm = (typeof AFFILIATION_MATCHED_FORMS)[number];

export type CommercialEvidenceRejection =
  | "SOURCE_NOT_ORGANIZATION_HOST"
  | "SOURCE_URL_UNUSABLE"
  | "NO_IDENTIFIED_PERSON"
  | "NO_VERBATIM_TITLE"
  | "MATCHED_FORM_UNUSABLE"
  | "OBSERVATION_TIME_UNUSABLE"
  /** The document was not produced by the offline parser, or does not verify. */
  | "DOCUMENT_NOT_PARSER_PRODUCED"
  /** The document does not name this person, or names them ambiguously. */
  | "PERSON_NOT_IN_DOCUMENT"
  | "PERSON_AMBIGUOUS_IN_DOCUMENT";

export interface CommercialRoleEvidence {
  readonly evidenceVersion: typeof COMMERCIAL_ROLE_EVIDENCE_VERSION;
  readonly roleDimension: CommercialRoleDimension;
  /** The organization's own independently corroborated host. */
  readonly organizationHost: string;
  readonly personName: string;
  readonly personComparisonKey: string;
  /** Verbatim job title from that document. Never normalized into a taxonomy. */
  readonly jobTitle: string;
  readonly affiliationSourceUrl: string;
  readonly matchedForm: AffiliationMatchedForm;
  /** The exact document this evidence was read out of. */
  readonly documentDigest: string;
  readonly documentContentDigest: string;
  readonly observedAt: string;
  readonly evidenceDigest: string;
}

export type CommercialEvidenceResult =
  | { readonly ok: true; readonly evidence: CommercialRoleEvidence }
  | { readonly ok: false; readonly reason: CommercialEvidenceRejection };

export const COMMERCIAL_EVIDENCE_DIGEST_DOMAIN = "b2b.evidence.commercial-role";

/**
 * The canonical preimage of commercial-role evidence, from the evidence's own
 * members, for the same reason as `legalRepresentativeEvidenceDigest`.
 */
export function commercialRoleEvidenceDigest(evidence: {
  readonly roleDimension: CommercialRoleDimension;
  readonly organizationHost: string;
  readonly personComparisonKey: string;
  readonly jobTitle: string;
  readonly affiliationSourceUrl: string;
  readonly matchedForm: AffiliationMatchedForm;
  readonly documentDigest: string;
  readonly documentContentDigest: string;
  readonly observedAt: string;
}): string {
  return canonicalDigest(COMMERCIAL_EVIDENCE_DIGEST_DOMAIN, [
    COMMERCIAL_ROLE_EVIDENCE_VERSION,
    evidence.roleDimension,
    evidence.organizationHost,
    evidence.personComparisonKey,
    evidence.jobTitle,
    evidence.affiliationSourceUrl,
    evidence.matchedForm,
    evidence.documentDigest,
    evidence.documentContentDigest,
    evidence.observedAt,
  ]);
}

function hostOfHttpsUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    return url.hostname.toLocaleLowerCase("en-US");
  } catch {
    return null;
  }
}

/** A host equals the organization host, or is the same site's www/apex pair. */
function isSameOrganizationHost(host: string, organizationHost: string): boolean {
  if (host === organizationHost) return true;
  const bare = (value: string) => (value.startsWith("www.") ? value.slice(4) : value);
  return bare(host) === bare(organizationHost);
}

/**
 * Derive commercial-role evidence from a document on the organization's own
 * corroborated host (rule R-1).
 *
 * The person's name and job title are READ OUT of a parser-produced document,
 * never supplied. Previously they were caller-supplied strings: this function
 * validated their shape and the host of a caller-supplied URL, and then
 * canonicalized whatever it was handed. Nothing connected the name to the
 * document, so "Jane Example, VP Procurement, https://acme.example/team" was
 * accepted as evidence whether or not that page had ever named her — and the
 * resulting digest looked exactly like evidence that had been extracted.
 *
 * Now the only person-bearing parameter is a comparison key used to LOOK UP a
 * person the document actually names, and the evidence is bound to that
 * document's digest. A caller holding no such document cannot produce evidence
 * at all, and one holding the document cannot assert a title it does not carry.
 *
 * `organizationHost` remains the host already corroborated for the
 * organization, and the document's own host must match it: a third-party
 * directory, aggregator or marketplace page fails that check, so bulk
 * extraction of directory members still has no path through here. A registry
 * role still cannot be supplied: there is no parameter for one.
 */
export function buildCommercialRoleEvidence(input: {
  readonly roleDimension: CommercialRoleDimension;
  readonly organizationHost: string;
  /** A document produced by the offline Organization JSON-LD parser. */
  readonly document: ExtractedOrganizationDocument;
  /** Which person in that document, by the parser's own comparison key. */
  readonly personComparisonKey: string;
  readonly observedAt: string;
}): CommercialEvidenceResult {
  const fail = (reason: CommercialEvidenceRejection): CommercialEvidenceResult =>
    Object.freeze({ ok: false as const, reason });

  if (!(COMMERCIAL_ROLE_DIMENSIONS as readonly string[]).includes(input?.roleDimension)) {
    return fail("MATCHED_FORM_UNUSABLE");
  }
  const document = input.document;
  if (!isParserProducedDocument(document) || !verifyOrganizationDocument(document)) {
    return fail("DOCUMENT_NOT_PARSER_PRODUCED");
  }
  const matchedForm: AffiliationMatchedForm = document.extractorForm;
  if (!(AFFILIATION_MATCHED_FORMS as readonly string[]).includes(matchedForm)) {
    return fail("MATCHED_FORM_UNUSABLE");
  }
  const organizationHost = comparableText(input.organizationHost, 253)?.toLocaleLowerCase("en-US") ?? null;
  const sourceUrl = comparableText(document.documentUrl, 2048);
  if (organizationHost === null || sourceUrl === null) return fail("SOURCE_URL_UNUSABLE");
  const host = hostOfHttpsUrl(sourceUrl);
  if (host === null || host !== document.documentHost) return fail("SOURCE_URL_UNUSABLE");
  if (!isSameOrganizationHost(host, organizationHost)) {
    return fail("SOURCE_NOT_ORGANIZATION_HOST");
  }
  const lookup = findDocumentPerson(document, input.personComparisonKey);
  if (!lookup.ok) return fail(lookup.reason);
  const personName = comparableText(lookup.person.name, 200);
  if (personName === null) return fail("NO_IDENTIFIED_PERSON");
  // The parser's key is authoritative; a key that does not re-derive from the
  // name it is attached to would mean the two were assembled separately.
  if (comparisonKey(personName) !== lookup.person.comparisonKey) {
    return fail("NO_IDENTIFIED_PERSON");
  }
  const jobTitle = comparableText(lookup.person.jobTitle, 200);
  if (jobTitle === null) return fail("NO_VERBATIM_TITLE");
  if (!isCanonicalInstant(input.observedAt)) return fail("OBSERVATION_TIME_UNUSABLE");

  const claim = {
    roleDimension: input.roleDimension,
    organizationHost,
    personComparisonKey: lookup.person.comparisonKey,
    jobTitle,
    affiliationSourceUrl: sourceUrl,
    matchedForm,
    documentDigest: document.documentDigest,
    documentContentDigest: document.contentDigest,
    observedAt: input.observedAt,
  };

  return Object.freeze({
    ok: true as const,
    evidence: Object.freeze({
      evidenceVersion: COMMERCIAL_ROLE_EVIDENCE_VERSION,
      ...claim,
      personName,
      evidenceDigest: commercialRoleEvidenceDigest(claim),
    }),
  });
}

// ---------------------------------------------------------------------------
// The two dimensions, kept independent
// ---------------------------------------------------------------------------

/**
 * A person's role evidence: two nullable columns, never one enum.
 *
 * Both may be present, either may be absent, and neither is derivable from the
 * other. There is deliberately no `role`, `seniority` or `isDecisionMaker`
 * member: a single collapsed field is what makes conflation possible.
 */
export interface PersonRoleEvidence {
  readonly legalRepresentativeEvidence: LegalRepresentativeEvidence | null;
  readonly commercialRoleEvidence: CommercialRoleEvidence | null;
}

export function personRoleEvidence(input: PersonRoleEvidence): PersonRoleEvidence {
  const legal = input?.legalRepresentativeEvidence ?? null;
  const commercial = input?.commercialRoleEvidence ?? null;
  // Structural, not just the dimension tag: a partial object carrying the right
  // `roleDimension` string previously passed into the pair and from there into
  // the classifier, which is the input the classifier must now refuse. Refusing
  // it at construction too means a well-formed pair is well-formed throughout.
  if (legal !== null && !isLegalRepresentativeEvidence(legal)) {
    throw new TypeError("The legal column accepts only legal-representative evidence");
  }
  if (commercial !== null && !isCommercialRoleEvidence(commercial)) {
    throw new TypeError("The commercial column accepts only commercial-role evidence");
  }
  if (legal !== null && commercial !== null &&
      legal.evidenceDigest === commercial.evidenceDigest) {
    // Two dimensions over two sources cannot share one digest; equal digests
    // would mean one piece of evidence was filed as both.
    throw new TypeError("The two role dimensions must carry independent evidence");
  }
  return Object.freeze({
    legalRepresentativeEvidence: legal,
    commercialRoleEvidence: commercial,
  });
}

/**
 * A registry role is never a commercial title, and a commercial title is never
 * legal authority. Both answers are constant false: there is no input that
 * could make either promotion admissible, and the functions exist so the rule
 * is testable rather than merely documented.
 */
export function canPromoteLegalRoleToCommercialRole(): false {
  return false;
}

export function canPromoteCommercialTitleToLegalAuthority(): false {
  return false;
}

// ---------------------------------------------------------------------------
// Stage separation
// ---------------------------------------------------------------------------

/**
 * The four stages are distinct and ordered. The strongest machine outcome is
 * QUALIFIED_EVIDENCE; everything past it is a human decision under separate
 * controls, so no function here can return CONTACT_ACCEPTED or SEND_ELIGIBLE.
 */
export const EVIDENCE_STAGES = Object.freeze([
  "SOURCE_HINT",
  "QUALIFIED_EVIDENCE",
  "CONTACT_ACCEPTED",
  "SEND_ELIGIBLE",
] as const);

export type EvidenceStage = (typeof EVIDENCE_STAGES)[number];

export const STRONGEST_MACHINE_STAGE: EvidenceStage = "QUALIFIED_EVIDENCE";

export function requiresSeparateHumanApproval(stage: EvidenceStage): boolean {
  return stage === "CONTACT_ACCEPTED" || stage === "SEND_ELIGIBLE";
}

export type DecisionMakerOutcome = "QUALIFIED_EVIDENCE" | "REVIEW_REQUIRED" | "REJECTED";

/**
 * Whether a value is legal-representative evidence, structurally.
 *
 * `=== null` is not this question. The two columns are declared as
 * `Evidence | null`, so the only two admissible values are a complete evidence
 * object and an explicit null; anything else — undefined, a string, a partial
 * object, an object with the wrong dimension — is malformed input, and the
 * classifier must not read it as either present or absent.
 */
export function isLegalRepresentativeEvidence(value: unknown): value is LegalRepresentativeEvidence {
  if (typeof value !== "object" || value === null) return false;
  const evidence = value as Partial<LegalRepresentativeEvidence>;
  const wellFormed = evidence.evidenceVersion === LEGAL_REPRESENTATIVE_EVIDENCE_VERSION &&
    evidence.roleDimension === "LEGAL_REPRESENTATIVE" &&
    isSha256Hex(evidence.evidenceDigest) &&
    isSha256Hex(evidence.organizationRegistryKey) &&
    isSha256Hex(evidence.roleDigest) &&
    isSha256Hex(evidence.representativeEvidenceDigest) &&
    typeof evidence.personName === "string" && evidence.personName.length > 0 &&
    typeof evidence.personComparisonKey === "string" && evidence.personComparisonKey.length > 0 &&
    typeof evidence.registeredRoleCode === "string" && evidence.registeredRoleCode.length > 0 &&
    typeof evidence.jurisdiction === "string" && evidence.jurisdiction.length > 0 &&
    typeof evidence.registerCode === "string" && evidence.registerCode.length > 0 &&
    typeof evidence.channel === "string" && evidence.channel.length > 0 &&
    typeof evidence.representationRightsStatus === "string" &&
    typeof evidence.sourceLocator === "string" && evidence.sourceLocator.length > 0 &&
    isCanonicalInstant(evidence.observedAt);
  if (!wellFormed) return false;
  // Recomputed, not merely shaped: a stored evidence object whose role, person
  // or source was edited after construction presents a digest that no longer
  // covers it, and an object assembled by a caller has to produce the digest
  // over the whole claim rather than a plausible 64-hex string.
  try {
    return legalRepresentativeEvidenceDigest(evidence as LegalRepresentativeEvidence) ===
      evidence.evidenceDigest;
  } catch {
    return false;
  }
}

export function isCommercialRoleEvidence(value: unknown): value is CommercialRoleEvidence {
  if (typeof value !== "object" || value === null) return false;
  const evidence = value as Partial<CommercialRoleEvidence>;
  const wellFormed = evidence.evidenceVersion === COMMERCIAL_ROLE_EVIDENCE_VERSION &&
    (COMMERCIAL_ROLE_DIMENSIONS as readonly string[]).includes(evidence.roleDimension ?? "") &&
    isSha256Hex(evidence.evidenceDigest) &&
    isSha256Hex(evidence.documentDigest) &&
    isSha256Hex(evidence.documentContentDigest) &&
    typeof evidence.organizationHost === "string" && evidence.organizationHost.length > 0 &&
    typeof evidence.personName === "string" && evidence.personName.length > 0 &&
    typeof evidence.personComparisonKey === "string" && evidence.personComparisonKey.length > 0 &&
    typeof evidence.jobTitle === "string" && evidence.jobTitle.length > 0 &&
    typeof evidence.affiliationSourceUrl === "string" &&
    evidence.affiliationSourceUrl.startsWith("https://") &&
    (AFFILIATION_MATCHED_FORMS as readonly string[]).includes(evidence.matchedForm ?? "") &&
    isCanonicalInstant(evidence.observedAt);
  if (!wellFormed) return false;
  try {
    return commercialRoleEvidenceDigest(evidence as CommercialRoleEvidence) ===
      evidence.evidenceDigest;
  } catch {
    return false;
  }
}

/** One column's state: complete evidence, an explicit absence, or malformed. */
type ColumnState = "PRESENT" | "ABSENT" | "MISSING" | "MALFORMED";

function columnState(
  container: object,
  key: keyof PersonRoleEvidence | "mailboxEvidence",
  isEvidence: (value: unknown) => boolean,
): ColumnState {
  if (!(key in container)) return "MISSING";
  const value = (container as Record<string, unknown>)[key];
  if (value === null) return "ABSENT";
  if (value === undefined) return "MISSING";
  return isEvidence(value) ? "PRESENT" : "MALFORMED";
}

/**
 * The machine verdict for a person, from the two independent role columns and
 * the mailbox gate's own evidence. Discovering a lawful public email never
 * advances past QUALIFIED_EVIDENCE, and nothing here can accept a contact or
 * enable sending.
 *
 * Fail-closed on every malformed input, in two distinct ways.
 *
 * The role columns. The implementation before HEAD derived presence with
 * `roles?.commercialRoleEvidence !== null`, which is true for `undefined`:
 * `roles` missing entirely, `roles` null, or `roles` as `{}` all reported BOTH
 * columns present. Absent and malformed are kept distinct in the reason codes —
 * an explicitly null column is a real, ordinary state that the legal-only path
 * depends on, while a missing or malformed one is a defect in the caller.
 *
 * The mailbox boundary. It was `namedMailboxQualified: boolean` plus a domain
 * relationship, which is a verdict with no subject: it did not say whose
 * mailbox had qualified, at which organization, or out of which document. A
 * `true` reached here from one person's mailbox and combined freely with
 * another person's commercial-role evidence, from another organization, or with
 * no mailbox at all — the caller could simply pass `true`. The parameter is now
 * the gate's own `NamedMailboxEvidence`, and three facts must agree with the
 * commercial-role evidence before anything qualifies: the person, the
 * organization host, and the document the pairing came from.
 *
 * The legal-only path is deliberately NOT cross-checked against the mailbox
 * person. A register publishes a name in its own form and an organization's own
 * page publishes another ("SMITH, JANE" against "Jane Smith"), so comparing
 * those two keys for equality would reject correct pairs, and matching them
 * loosely would be exactly the name-shaped inference the evidence contract
 * forbids. That path therefore stays REVIEW_REQUIRED, where a human settles the
 * identity: it cannot qualify either way.
 */
export function classifyDecisionMakerEvidence(input: {
  readonly roles: PersonRoleEvidence;
  /**
   * The slice-8 mailbox gate's evidence for this person, or an explicit null
   * where the gate produced none. There is no boolean parameter: a verdict
   * without a subject cannot be checked against a role.
   */
  readonly mailboxEvidence: NamedMailboxEvidence | null;
}): { readonly outcome: DecisionMakerOutcome; readonly reasonCode: string } {
  const reject = (reasonCode: string) =>
    Object.freeze({ outcome: "REJECTED" as const, reasonCode });
  const review = (reasonCode: string) =>
    Object.freeze({ outcome: "REVIEW_REQUIRED" as const, reasonCode });

  if (typeof input !== "object" || input === null) {
    return reject("ROLE_EVIDENCE_INPUT_MALFORMED");
  }
  const { roles } = input;
  if (typeof roles !== "object" || roles === null) {
    // Includes `roles: undefined` and `roles: null`, which are indistinguishable
    // as evidence and equally inadmissible as a basis for qualifying anyone.
    return reject(roles === null ? "ROLE_EVIDENCE_NULL" : "ROLE_EVIDENCE_MISSING");
  }

  const mailboxSlot = columnState(input, "mailboxEvidence", isQualifiedMailboxEvidence);
  if (mailboxSlot === "MALFORMED") {
    // Either not the gate's own evidence, or evidence whose digest no longer
    // covers it. Both are unsupported positive verdicts.
    return reject("MAILBOX_GATE_VERDICT_MALFORMED");
  }
  if (mailboxSlot === "MISSING") {
    return reject("MAILBOX_EVIDENCE_MISSING");
  }

  const legal = columnState(roles, "legalRepresentativeEvidence", isLegalRepresentativeEvidence);
  const commercial = columnState(roles, "commercialRoleEvidence", isCommercialRoleEvidence);
  if (legal === "MALFORMED" || commercial === "MALFORMED") {
    return reject("ROLE_EVIDENCE_MALFORMED");
  }
  if (legal === "MISSING" || commercial === "MISSING") {
    // A column that was never stated is not an absence the caller asserted. It
    // is an incomplete input, and `{}` is its most common shape.
    return reject("ROLE_EVIDENCE_INCOMPLETE");
  }

  const hasCommercial = commercial === "PRESENT";
  const hasLegal = legal === "PRESENT";
  if (!hasCommercial && !hasLegal) {
    return reject("NO_ROLE_EVIDENCE");
  }
  if (mailboxSlot === "ABSENT") {
    return reject("NO_QUALIFIED_NAMED_MAILBOX");
  }
  const mailbox = input.mailboxEvidence as NamedMailboxEvidence;

  if (!hasCommercial) {
    // A registered representative with a named mailbox is not automatically a
    // commercial contact: the organization's own document never named them.
    // Whether that mailbox belongs to the registered person is part of what the
    // reviewer decides; see the note above on cross-source name forms.
    return review("LEGAL_ROLE_WITHOUT_COMMERCIAL_AFFILIATION");
  }
  const role = roles.commercialRoleEvidence as CommercialRoleEvidence;

  // The binding. Both sides derive their person key from the same parser over
  // the same kind of source, so equality is the right test and a mismatch means
  // the two pieces of evidence are about two people.
  if (mailbox.personComparisonKey !== role.personComparisonKey) {
    return reject("MAILBOX_PERSON_DIFFERS_FROM_ROLE_PERSON");
  }
  if (!isSameOrganizationHost(mailbox.organizationHost, role.organizationHost)) {
    return reject("MAILBOX_ORGANIZATION_DIFFERS_FROM_ROLE_ORGANIZATION");
  }
  if (mailbox.documentUrl === role.affiliationSourceUrl &&
      (mailbox.documentDigest !== role.documentDigest ||
        mailbox.documentContentDigest !== role.documentContentDigest)) {
    // One URL, two different bodies: the two claims cite the same document and
    // cannot both be reading it. A DIFFERENT document on the same corroborated
    // host is admissible — a contact page and a team page are both the
    // organization's own — and each evidence keeps its own provenance.
    return reject("MAILBOX_DOCUMENT_PROVENANCE_CONFLICT");
  }

  if (mailbox.outcome !== "QUALIFIED") {
    // The gate's own unresolved outcome, with its own reason code: a mailbox on
    // another domain is common and legitimate, and only a human can settle it.
    return review(mailbox.reasonCode);
  }
  return Object.freeze({
    outcome: "QUALIFIED_EVIDENCE" as const,
    reasonCode: "COMMERCIAL_AFFILIATION_AND_NAMED_MAILBOX",
  });
}

/**
 * Mailbox evidence that may be read as a verdict: produced by the gate in this
 * process, and carrying a digest that still covers it.
 *
 * Both checks are needed. The digest catches an object that was edited after
 * the gate built it; the origin check catches one the gate never built, which a
 * caller can otherwise construct complete with a correct digest, because every
 * part of the preimage is a member of the object.
 */
function isQualifiedMailboxEvidence(value: unknown): value is NamedMailboxEvidence {
  return isGateProducedMailboxEvidence(value) && verifyNamedMailboxEvidence(value);
}
