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
import { type RegistryCapability } from "./registry-capability.ts";
import { type RegistryPersonRecord } from "./registry-record.ts";
import {
  type LegalRepresentationRefusal,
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
  if (!roleRead.ok) return fail("NO_REGISTERED_ROLE");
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

  const evidenceDigest = canonicalDigest(LEGAL_EVIDENCE_DIGEST_DOMAIN, [
    LEGAL_REPRESENTATIVE_EVIDENCE_VERSION,
    input.organizationRegistryKey,
    capability.jurisdiction,
    capability.registerCode,
    capability.channel,
    comparisonKey(personName),
    roleCode,
    roleText,
    roleRead.role.category,
    roleRead.role.roleDigest,
    rightsText,
    rights.status,
    appointedOn,
    terminatedOn,
    sourceLocator,
    input.observedAt,
    representative.evidenceDigest,
  ]);

  return Object.freeze({
    ok: true as const,
    evidence: Object.freeze({
      evidenceVersion: LEGAL_REPRESENTATIVE_EVIDENCE_VERSION,
      roleDimension: "LEGAL_REPRESENTATIVE" as const,
      organizationRegistryKey: input.organizationRegistryKey,
      jurisdiction: capability.jurisdiction,
      registerCode: capability.registerCode,
      channel: capability.channel,
      personName,
      personComparisonKey: comparisonKey(personName),
      registeredRoleCode: roleCode,
      registeredRoleText: roleText,
      roleCategory: roleRead.role.category,
      roleDigest: roleRead.role.roleDigest,
      representationRightsText: rightsText,
      representationRightsStatus: rights.status,
      appointedOn,
      terminatedOn,
      representationCurrent: terminatedOn === null,
      sourceLocator,
      observedAt: input.observedAt,
      representativeEvidenceDigest: representative.evidenceDigest,
      evidenceDigest,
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
  | "OBSERVATION_TIME_UNUSABLE";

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
  readonly observedAt: string;
  readonly evidenceDigest: string;
}

export type CommercialEvidenceResult =
  | { readonly ok: true; readonly evidence: CommercialRoleEvidence }
  | { readonly ok: false; readonly reason: CommercialEvidenceRejection };

export const COMMERCIAL_EVIDENCE_DIGEST_DOMAIN = "b2b.evidence.commercial-role";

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
 * `organizationHost` is the host already corroborated for the organization.
 * A third-party directory, member page, aggregator or marketplace URL fails the
 * host check, so bulk extraction of directory members has no path through here.
 * A registry role cannot be supplied: there is no parameter for one.
 */
export function buildCommercialRoleEvidence(input: {
  readonly roleDimension: CommercialRoleDimension;
  readonly organizationHost: string;
  readonly personName: string;
  readonly jobTitle: string;
  readonly affiliationSourceUrl: string;
  readonly matchedForm: AffiliationMatchedForm;
  readonly observedAt: string;
}): CommercialEvidenceResult {
  const fail = (reason: CommercialEvidenceRejection): CommercialEvidenceResult =>
    Object.freeze({ ok: false as const, reason });

  if (!(COMMERCIAL_ROLE_DIMENSIONS as readonly string[]).includes(input?.roleDimension)) {
    return fail("MATCHED_FORM_UNUSABLE");
  }
  if (!(AFFILIATION_MATCHED_FORMS as readonly string[]).includes(input.matchedForm)) {
    return fail("MATCHED_FORM_UNUSABLE");
  }
  const organizationHost = comparableText(input.organizationHost, 253)?.toLocaleLowerCase("en-US") ?? null;
  const sourceUrl = comparableText(input.affiliationSourceUrl, 2048);
  if (organizationHost === null || sourceUrl === null) return fail("SOURCE_URL_UNUSABLE");
  const host = hostOfHttpsUrl(sourceUrl);
  if (host === null) return fail("SOURCE_URL_UNUSABLE");
  if (!isSameOrganizationHost(host, organizationHost)) {
    return fail("SOURCE_NOT_ORGANIZATION_HOST");
  }
  const personName = comparableText(input.personName, 200);
  if (personName === null) return fail("NO_IDENTIFIED_PERSON");
  const jobTitle = comparableText(input.jobTitle, 200);
  if (jobTitle === null) return fail("NO_VERBATIM_TITLE");
  if (!isCanonicalInstant(input.observedAt)) return fail("OBSERVATION_TIME_UNUSABLE");

  const evidenceDigest = canonicalDigest(COMMERCIAL_EVIDENCE_DIGEST_DOMAIN, [
    COMMERCIAL_ROLE_EVIDENCE_VERSION,
    input.roleDimension,
    organizationHost,
    comparisonKey(personName),
    jobTitle,
    sourceUrl,
    input.matchedForm,
    input.observedAt,
  ]);

  return Object.freeze({
    ok: true as const,
    evidence: Object.freeze({
      evidenceVersion: COMMERCIAL_ROLE_EVIDENCE_VERSION,
      roleDimension: input.roleDimension,
      organizationHost,
      personName,
      personComparisonKey: comparisonKey(personName),
      jobTitle,
      affiliationSourceUrl: sourceUrl,
      matchedForm: input.matchedForm,
      observedAt: input.observedAt,
      evidenceDigest,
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
  if (legal !== null && legal.roleDimension !== "LEGAL_REPRESENTATIVE") {
    throw new TypeError("The legal column accepts only legal-representative evidence");
  }
  if (commercial !== null &&
      !(COMMERCIAL_ROLE_DIMENSIONS as readonly string[]).includes(commercial.roleDimension)) {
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
 * The machine verdict for a person, from the two independent columns plus the
 * mailbox gate's verdict. Discovering a lawful public email never advances past
 * QUALIFIED_EVIDENCE, and nothing here can accept a contact or enable sending.
 */
export function classifyDecisionMakerEvidence(input: {
  readonly roles: PersonRoleEvidence;
  /** From the slice-8 mailbox gate. A gate that did not qualify is not a role. */
  readonly namedMailboxQualified: boolean;
  readonly mailboxDomainMatchesOrganizationHost: boolean | null;
}): { readonly outcome: DecisionMakerOutcome; readonly reasonCode: string } {
  const { roles, namedMailboxQualified, mailboxDomainMatchesOrganizationHost } = input;
  const hasCommercial = roles?.commercialRoleEvidence !== null;
  const hasLegal = roles?.legalRepresentativeEvidence !== null;
  if (!hasCommercial && !hasLegal) {
    return Object.freeze({ outcome: "REJECTED" as const, reasonCode: "NO_ROLE_EVIDENCE" });
  }
  if (!namedMailboxQualified) {
    return Object.freeze({ outcome: "REJECTED" as const, reasonCode: "NO_QUALIFIED_NAMED_MAILBOX" });
  }
  if (!hasCommercial) {
    // A registered representative with a named mailbox is not automatically a
    // commercial contact: the organization's own document never named them.
    return Object.freeze({
      outcome: "REVIEW_REQUIRED" as const,
      reasonCode: "LEGAL_ROLE_WITHOUT_COMMERCIAL_AFFILIATION",
    });
  }
  if (mailboxDomainMatchesOrganizationHost === false) {
    // Common and legitimate, and only a human can settle it.
    return Object.freeze({
      outcome: "REVIEW_REQUIRED" as const,
      reasonCode: "MAILBOX_DOMAIN_DIFFERS_FROM_ORGANIZATION_HOST",
    });
  }
  if (mailboxDomainMatchesOrganizationHost === null) {
    return Object.freeze({
      outcome: "REVIEW_REQUIRED" as const,
      reasonCode: "MAILBOX_DOMAIN_RELATIONSHIP_UNKNOWN",
    });
  }
  return Object.freeze({
    outcome: "QUALIFIED_EVIDENCE" as const,
    reasonCode: "COMMERCIAL_AFFILIATION_AND_NAMED_MAILBOX",
  });
}
