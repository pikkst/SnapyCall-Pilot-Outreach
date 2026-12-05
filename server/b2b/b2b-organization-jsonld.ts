// Slice 8 — offline Organization JSON-LD extraction and the named-mailbox gate.
//
// Offline by construction: the only input is HTML text a caller already holds.
// This module never fetches, reads a file or resolves a host.
//
// What it does: find `application/ld+json` blocks, parse them, and extract
// Organization nodes and the people those nodes explicitly name, with their
// verbatim job titles and mailboxes.
//
// What it refuses to do, and why:
//
//   - It will not read a mailbox out of a `<script>` that is not
//     `application/ld+json`, nor out of an HTML comment. A block hidden inside
//     a comment is not what the page publishes.
//   - It will not accept a Person whose mailbox is shared with another Person
//     on the same page: the association would be ambiguous.
//   - It will not accept a Person whose name appears twice with different
//     mailboxes or titles: that is a namesake or a conflict, and both are
//     review outcomes.
//   - It will not treat a cross-host `url`, `sameAs` or mailbox domain as
//     corroboration of the organization's host. The caller supplies the host it
//     has already corroborated; nothing in the document can change it.
//   - It never infers a mailbox from a name, and never consults DNS or MX.
//
// This module performs no I/O. It holds exactly one piece of state, and the
// exception is deliberate: a WeakSet of the documents it produced, so the
// commercial-role contract can tell a parsed document from an object literal
// that resembles one. It is weakly held, carries no document content, and is
// not observable except through `isParserProducedDocument`.
import {
  canonicalDigest,
  comparableText,
  comparisonKey,
  contentDigest,
  isCanonicalInstant,
  isSha256Hex,
} from "./registry-canonical.ts";
import {
  type ClassifiedMailbox,
  type MailboxClass,
  MAILBOX_CLASS_POLICY_VERSION,
  classifyMailboxAddress,
  mailboxDomainMatchesOrganizationHost,
  mayProceedToAttribution,
} from "./b2b-mailbox-class.ts";

export const ORGANIZATION_JSONLD_PARSER_VERSION = "b2b-organization-jsonld-v1";

/** Hard bounds, so an untrusted document cannot be unbounded. */
export const MAX_HTML_BYTES = 1_048_576;
export const MAX_JSONLD_BLOCKS = 20;
export const MAX_JSONLD_BLOCK_BYTES = 262_144;
export const MAX_JSONLD_NODES = 500;
export const MAX_PEOPLE = 200;
export const MAX_MAILBOXES = 50;

/** Organization types we accept, including the non-company forms in scope. */
export const ORGANIZATION_TYPES: readonly string[] = Object.freeze([
  "Organization", "Corporation", "LocalBusiness", "NGO", "GovernmentOrganization",
  "EducationalOrganization", "CollegeOrUniversity", "School", "ResearchOrganization",
  "PerformingGroup", "SportsOrganization", "MedicalOrganization", "Consortium",
  "Project", "FundingScheme", "LibrarySystem", "NewsMediaOrganization",
  "Airline", "Dentist", "Physician", "Hospital",
]);

export type JsonLdRejectionCode =
  | "BLOCK_NOT_JSON"
  | "BLOCK_TOO_LARGE"
  | "TOO_MANY_BLOCKS"
  | "TOO_MANY_NODES"
  | "PERSON_WITHOUT_NAME"
  | "PERSON_MAILBOX_UNUSABLE"
  | "PERSON_MAILBOX_SHARED"
  | "PERSON_NAME_CONFLICT"
  | "ORGANIZATION_NAME_UNUSABLE"
  | "MAILBOX_LIMIT_REACHED"
  | "PERSON_LIMIT_REACHED";

export interface JsonLdRejection {
  readonly code: JsonLdRejectionCode;
  readonly detail: string | null;
}

export interface ExtractedPerson {
  readonly name: string;
  readonly comparisonKey: string;
  /** Verbatim, never mapped into a taxonomy. */
  readonly jobTitle: string | null;
  readonly mailbox: ClassifiedMailbox | null;
  /** The JSON-LD property that attached the person to the organization. */
  readonly affiliationProperty: string;
}

export interface ExtractedOrganization {
  readonly parserVersion: typeof ORGANIZATION_JSONLD_PARSER_VERSION;
  readonly name: string | null;
  /** Declared in the document. A claim, never corroboration of a host. */
  readonly declaredUrl: string | null;
  readonly declaredSameAs: readonly string[];
  readonly types: readonly string[];
  /** Organization-level mailboxes, with their classes. Never person evidence. */
  readonly mailboxes: readonly ClassifiedMailbox[];
  readonly people: readonly ExtractedPerson[];
}

export interface JsonLdExtractionResult {
  readonly organizations: readonly ExtractedOrganization[];
  readonly rejections: readonly JsonLdRejection[];
}

const PERSON_PROPERTIES: readonly string[] = Object.freeze([
  "employee", "employees", "founder", "founders", "member", "members",
  "alumni", "director", "ceo", "author", "contactPoint", "contactPoints",
  "memberOf", "parentOrganization", "subOrganization",
]);

/** Properties whose Person values are an affiliation we will consider. */
const AFFILIATION_PROPERTIES: readonly string[] = Object.freeze([
  "employee", "employees", "founder", "founders", "member", "members", "director", "ceo",
]);

function reject(code: JsonLdRejectionCode, detail: string | null = null): JsonLdRejection {
  return Object.freeze({ code, detail });
}

/**
 * Strip HTML comments before scanning, so a JSON-LD block that exists only
 * inside a comment is not read as something the page publishes.
 */
function withoutComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, " ");
}

/** Extract the text of each `application/ld+json` script, in document order. */
export function jsonLdBlocks(html: string): { blocks: readonly string[]; rejections: readonly JsonLdRejection[] } {
  const rejections: JsonLdRejection[] = [];
  const blocks: string[] = [];
  const source = withoutComments(html);
  const pattern = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const attributes = match[1] ?? "";
    const body = match[2] ?? "";
    // Only the JSON-LD media type. Any other script is page behaviour, not data.
    if (!/type\s*=\s*["']?application\/ld\+json["']?/i.test(attributes)) continue;
    if (blocks.length >= MAX_JSONLD_BLOCKS) {
      rejections.push(reject("TOO_MANY_BLOCKS", null));
      break;
    }
    if (Buffer.byteLength(body, "utf8") > MAX_JSONLD_BLOCK_BYTES) {
      rejections.push(reject("BLOCK_TOO_LARGE", null));
      continue;
    }
    blocks.push(body);
  }
  return { blocks: Object.freeze(blocks), rejections: Object.freeze(rejections) };
}

function typesOf(node: Record<string, unknown>): readonly string[] {
  const raw = node["@type"];
  const list = Array.isArray(raw) ? raw : [raw];
  return Object.freeze(list
    .map(value => (typeof value === "string" ? value.split("/").pop() ?? value : null))
    .filter((value): value is string => value !== null));
}

const isOrganizationNode = (node: Record<string, unknown>): boolean =>
  typesOf(node).some(type => ORGANIZATION_TYPES.includes(type));

const isPersonNode = (node: Record<string, unknown>): boolean =>
  typesOf(node).includes("Person");

/** Flatten a JSON-LD document into nodes, bounded and without following links. */
function collectNodes(
  value: unknown,
  nodes: Record<string, unknown>[],
  depth = 0,
): boolean {
  if (depth > 12 || nodes.length >= MAX_JSONLD_NODES) return false;
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (!collectNodes(entry, nodes, depth + 1)) return false;
    }
    return true;
  }
  if (!value || typeof value !== "object") return true;
  const node = value as Record<string, unknown>;
  nodes.push(node);
  for (const [key, child] of Object.entries(node)) {
    if (key === "@context") continue;
    if (child && typeof child === "object") {
      if (!collectNodes(child, nodes, depth + 1)) return false;
    }
  }
  return true;
}

function firstText(node: Record<string, unknown>, keys: readonly string[], max: number): string | null {
  for (const key of keys) {
    const raw = node[key];
    const text = comparableText(Array.isArray(raw) ? raw[0] : raw, max);
    if (text !== null) return text;
  }
  return null;
}

function mailboxesOf(node: Record<string, unknown>): { readonly mailboxes: readonly ClassifiedMailbox[]; readonly unusable: number } {
  const raw = node.email;
  const list = (Array.isArray(raw) ? raw : [raw]).slice(0, MAX_MAILBOXES);
  const mailboxes: ClassifiedMailbox[] = [];
  let unusable = 0;
  for (const entry of list) {
    if (entry === undefined || entry === null) continue;
    const text = typeof entry === "string"
      ? entry.replace(/^mailto:/i, "").trim()
      : null;
    const classified = text === null ? null : classifyMailboxAddress(text);
    if (classified === null) unusable += 1;
    else mailboxes.push(classified);
  }
  return { mailboxes: Object.freeze(mailboxes), unusable };
}

/**
 * Extract Organization nodes and the people they name from one HTML document.
 *
 * `organizations` may be empty: a page with no Organization JSON-LD is a normal
 * outcome, not an error. Every discarded item is reported in `rejections`, so a
 * caller can see what was not used instead of silently receiving less.
 */
export function extractOrganizationJsonLd(html: unknown): JsonLdExtractionResult {
  const rejections: JsonLdRejection[] = [];
  if (typeof html !== "string" || Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) {
    return Object.freeze({
      organizations: Object.freeze([]),
      rejections: Object.freeze([reject("BLOCK_TOO_LARGE", null)]),
    });
  }
  const { blocks, rejections: blockRejections } = jsonLdBlocks(html);
  rejections.push(...blockRejections);

  const organizations: ExtractedOrganization[] = [];
  for (const block of blocks) {
    let document: unknown;
    try {
      document = JSON.parse(block);
    } catch {
      rejections.push(reject("BLOCK_NOT_JSON", null));
      continue;
    }
    const nodes: Record<string, unknown>[] = [];
    if (!collectNodes(document, nodes)) {
      rejections.push(reject("TOO_MANY_NODES", null));
    }
    for (const node of nodes) {
      if (!isOrganizationNode(node)) continue;
      const name = firstText(node, ["name", "legalName", "alternateName"], 200);
      if (name === null) rejections.push(reject("ORGANIZATION_NAME_UNUSABLE", null));

      const { mailboxes, unusable } = mailboxesOf(node);
      if (unusable > 0) rejections.push(reject("PERSON_MAILBOX_UNUSABLE", "organization"));

      const people: ExtractedPerson[] = [];
      const byMailbox = new Map<string, string>();
      const byName = new Map<string, string>();
      for (const property of PERSON_PROPERTIES) {
        const raw = node[property];
        if (raw === undefined || raw === null) continue;
        const entries = (Array.isArray(raw) ? raw : [raw]);
        for (const entry of entries) {
          if (!entry || typeof entry !== "object") continue;
          const candidate = entry as Record<string, unknown>;
          if (!isPersonNode(candidate)) continue;
          if (!AFFILIATION_PROPERTIES.includes(property)) continue;
          if (people.length >= MAX_PEOPLE) {
            rejections.push(reject("PERSON_LIMIT_REACHED", null));
            break;
          }
          const personName = firstText(candidate, ["name"], 200);
          if (personName === null) {
            rejections.push(reject("PERSON_WITHOUT_NAME", null));
            continue;
          }
          const personMailboxes = mailboxesOf(candidate);
          if (personMailboxes.unusable > 0) {
            rejections.push(reject("PERSON_MAILBOX_UNUSABLE", personName));
          }
          const mailbox = personMailboxes.mailboxes[0] ?? null;
          const key = comparisonKey(personName);

          if (mailbox !== null) {
            const owner = byMailbox.get(mailbox.address);
            if (owner !== undefined && owner !== key) {
              // One mailbox, two people: the association is ambiguous and
              // neither person can be attributed to it.
              rejections.push(reject("PERSON_MAILBOX_SHARED", mailbox.address));
              for (let index = people.length - 1; index >= 0; index -= 1) {
                if (people[index]!.mailbox?.address === mailbox.address) people.splice(index, 1);
              }
              continue;
            }
            byMailbox.set(mailbox.address, key);
          }
          const existing = byName.get(key);
          if (existing !== undefined && existing !== (mailbox?.address ?? "")) {
            // The same name twice with different mailboxes: namesake or
            // conflict. Neither row is usable.
            rejections.push(reject("PERSON_NAME_CONFLICT", personName));
            for (let index = people.length - 1; index >= 0; index -= 1) {
              if (people[index]!.comparisonKey === key) people.splice(index, 1);
            }
            continue;
          }
          byName.set(key, mailbox?.address ?? "");

          people.push(Object.freeze({
            name: personName,
            comparisonKey: key,
            jobTitle: firstText(candidate, ["jobTitle", "hasOccupation", "roleName"], 200),
            mailbox,
            affiliationProperty: property,
          }));
        }
      }

      const sameAsRaw = node.sameAs;
      const sameAs = (Array.isArray(sameAsRaw) ? sameAsRaw : [sameAsRaw])
        .map(value => comparableText(value, 2048))
        .filter((value): value is string => value !== null && value.startsWith("https://"))
        .slice(0, MAX_MAILBOXES);

      organizations.push(Object.freeze({
        parserVersion: ORGANIZATION_JSONLD_PARSER_VERSION,
        name,
        declaredUrl: firstText(node, ["url"], 2048),
        declaredSameAs: Object.freeze(sameAs),
        types: typesOf(node),
        mailboxes,
        people: Object.freeze(people),
      }));
    }
  }
  return Object.freeze({
    organizations: Object.freeze(organizations),
    rejections: Object.freeze(rejections),
  });
}

// ---------------------------------------------------------------------------
// Document evidence
//
// `extractOrganizationJsonLd` returns what a document contained, which is not
// the same thing as evidence ABOUT a document. The commercial-role contract
// needs the latter: a person's name and job title are only evidence if they can
// be traced back to a specific document, served by a specific host, whose exact
// body is pinned.
//
// So this layer wraps an extraction with the three facts that make it citable —
// the document URL, its host, and a digest over the exact body parsed — and
// brands the result as parser-produced. Nothing here fetches: the caller still
// supplies the body it already holds, and this module still never resolves a
// host or opens a socket.
// ---------------------------------------------------------------------------

export const ORGANIZATION_DOCUMENT_DIGEST_DOMAIN = "b2b.organization.document";

/**
 * How a document's people were matched. Only the JSON-LD extractor exists in
 * this phase, so `JSONLD_PERSON` is the only value a document can carry; the
 * member is on the document rather than passed by a caller precisely so a
 * later extractor has to declare its own form instead of a caller claiming one.
 */
export type DocumentExtractorForm = "JSONLD_PERSON";

export interface ExtractedOrganizationDocument {
  readonly parserVersion: typeof ORGANIZATION_JSONLD_PARSER_VERSION;
  readonly extractorForm: DocumentExtractorForm;
  /** The https URL whose body the caller supplied. */
  readonly documentUrl: string;
  readonly documentHost: string;
  /** SHA-256 over the exact body that was parsed. */
  readonly contentDigest: string;
  /** Canonical digest over the parser version, the URL and the body digest. */
  readonly documentDigest: string;
  readonly organizations: readonly ExtractedOrganization[];
  readonly rejections: readonly JsonLdRejection[];
}

/**
 * Documents this module actually produced.
 *
 * A digest a caller can recompute proves internal consistency, not origin: an
 * object literal with a matching digest looks identical. This set is the origin
 * check, and it is deliberately not serializable — evidence is built in the
 * same process that parsed the document, and a claim arriving as detached data
 * has to be re-parsed rather than believed.
 */
const parserProducedDocuments = new WeakSet<ExtractedOrganizationDocument>();

export function isParserProducedDocument(value: unknown): value is ExtractedOrganizationDocument {
  return typeof value === "object" && value !== null &&
    parserProducedDocuments.has(value as ExtractedOrganizationDocument);
}

function httpsHost(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    return url.hostname.toLocaleLowerCase("en-US");
  } catch {
    return null;
  }
}

export function organizationDocumentDigest(input: {
  readonly documentUrl: string;
  readonly contentDigest: string;
}): string {
  return canonicalDigest(ORGANIZATION_DOCUMENT_DIGEST_DOMAIN, [
    ORGANIZATION_JSONLD_PARSER_VERSION,
    input.documentUrl,
    input.contentDigest,
  ]);
}

/**
 * Parse one document the caller already holds, and return citable evidence
 * about it. Returns null for an unusable URL or body rather than inventing a
 * document: there is no partial form of "this document said so".
 */
export function extractOrganizationDocument(input: {
  readonly html: unknown;
  readonly documentUrl: unknown;
}): ExtractedOrganizationDocument | null {
  const html = input?.html;
  if (typeof html !== "string" || Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) return null;
  const documentUrl = comparableText(input?.documentUrl, 2048);
  if (documentUrl === null) return null;
  const documentHost = httpsHost(documentUrl);
  if (documentHost === null) return null;
  const { organizations, rejections } = extractOrganizationJsonLd(html);
  const body = contentDigest(html);
  const document: ExtractedOrganizationDocument = Object.freeze({
    parserVersion: ORGANIZATION_JSONLD_PARSER_VERSION,
    extractorForm: "JSONLD_PERSON" as const,
    documentUrl,
    documentHost,
    contentDigest: body,
    documentDigest: organizationDocumentDigest({ documentUrl, contentDigest: body }),
    organizations,
    rejections,
  });
  parserProducedDocuments.add(document);
  return document;
}

/** The document's own digest covers the URL and body digest it carries. */
export function verifyOrganizationDocument(
  document: ExtractedOrganizationDocument,
): boolean {
  if (!document || document.parserVersion !== ORGANIZATION_JSONLD_PARSER_VERSION) return false;
  if (!isSha256Hex(document.contentDigest) || !isSha256Hex(document.documentDigest)) return false;
  if (typeof document.documentUrl !== "string" ||
      httpsHost(document.documentUrl) !== document.documentHost) return false;
  return organizationDocumentDigest({
    documentUrl: document.documentUrl,
    contentDigest: document.contentDigest,
  }) === document.documentDigest;
}

export type DocumentPersonLookup =
  | { readonly ok: true; readonly person: ExtractedPerson }
  | {
      readonly ok: false;
      readonly reason: "PERSON_NOT_IN_DOCUMENT" | "PERSON_AMBIGUOUS_IN_DOCUMENT";
    };

/**
 * Find the one person a document names under a comparison key.
 *
 * Two organization nodes on one page naming the same person is not a match to
 * pick between: which node's affiliation applies is exactly the question, so
 * the lookup refuses. The per-organization extractor already rejects a repeated
 * name within one node as a namesake conflict.
 */
export function findDocumentPerson(
  document: ExtractedOrganizationDocument,
  personComparisonKey: unknown,
): DocumentPersonLookup {
  const key = typeof personComparisonKey === "string" ? personComparisonKey : null;
  const matches: ExtractedPerson[] = [];
  if (key !== null) {
    for (const organization of document?.organizations ?? []) {
      for (const person of organization.people) {
        if (person.comparisonKey === key) matches.push(person);
      }
    }
  }
  if (matches.length === 0) {
    return Object.freeze({ ok: false as const, reason: "PERSON_NOT_IN_DOCUMENT" as const });
  }
  if (matches.length > 1) {
    return Object.freeze({ ok: false as const, reason: "PERSON_AMBIGUOUS_IN_DOCUMENT" as const });
  }
  return Object.freeze({ ok: true as const, person: matches[0]! });
}

// ---------------------------------------------------------------------------
// The named-mailbox gate
// ---------------------------------------------------------------------------

export type MailboxGateOutcome = "QUALIFIED" | "REVIEW_REQUIRED" | "REJECTED";

export const MAILBOX_GATE_REJECTIONS = Object.freeze([
  "NO_MAILBOX_ON_PAGE",
  "GENERIC_ORGANIZATION_MAILBOX",
  "DEPARTMENT_MAILBOX",
  "ROLE_ALIAS_MAILBOX",
  "NO_PERSON_NAME",
  "SOURCE_NOT_ORGANIZATION_HOST",
] as const);

export interface MailboxGateVerdict {
  readonly outcome: MailboxGateOutcome;
  readonly reasonCode: string;
  readonly mailboxClass: MailboxClass | null;
  readonly mailboxDomainMatchesOrganizationHost: boolean | null;
}

/**
 * Decide whether one extracted person's mailbox may proceed as a named
 * decision-maker mailbox.
 *
 * Qualifying requires all of: the document was served by the organization's own
 * corroborated host; the person is named; the mailbox is CANDIDATE_NAMED; and
 * the person-to-mailbox pairing came from that same document. A mailbox on a
 * different domain is REVIEW_REQUIRED, never acceptance and never rejection.
 */
export function gateNamedMailbox(input: {
  readonly person: ExtractedPerson;
  readonly organizationHost: string;
  readonly documentHost: string;
}): MailboxGateVerdict {
  const verdict = (
    outcome: MailboxGateOutcome,
    reasonCode: string,
    mailboxClass: MailboxClass | null,
    domainMatch: boolean | null,
  ): MailboxGateVerdict => Object.freeze({
    outcome, reasonCode, mailboxClass, mailboxDomainMatchesOrganizationHost: domainMatch,
  });

  const hostMatch = mailboxDomainMatchesOrganizationHost(input?.documentHost, input?.organizationHost);
  if (hostMatch !== true) {
    // R-1: only the organization's own corroborated host can carry this.
    return verdict("REJECTED", "SOURCE_NOT_ORGANIZATION_HOST", null, null);
  }
  const person = input.person;
  if (!person || comparableText(person.name, 200) === null) {
    return verdict("REJECTED", "NO_PERSON_NAME", null, null);
  }
  const mailbox = person.mailbox;
  if (mailbox === null) {
    return verdict("REJECTED", "NO_MAILBOX_ON_PAGE", null, null);
  }
  const domainMatch = mailboxDomainMatchesOrganizationHost(mailbox.domain, input.organizationHost);
  if (!mayProceedToAttribution(mailbox.mailboxClass)) {
    const reasonCode = mailbox.mailboxClass === "GENERIC_ORGANIZATION"
      ? "GENERIC_ORGANIZATION_MAILBOX"
      : mailbox.mailboxClass === "DEPARTMENT"
        ? "DEPARTMENT_MAILBOX"
        : "ROLE_ALIAS_MAILBOX";
    return verdict("REJECTED", reasonCode, mailbox.mailboxClass, domainMatch);
  }
  if (domainMatch !== true) {
    return verdict(
      "REVIEW_REQUIRED",
      domainMatch === false
        ? "MAILBOX_DOMAIN_DIFFERS_FROM_ORGANIZATION_HOST"
        : "MAILBOX_DOMAIN_RELATIONSHIP_UNKNOWN",
      mailbox.mailboxClass,
      domainMatch,
    );
  }
  return verdict("QUALIFIED", "NAMED_MAILBOX_ON_ORGANIZATION_HOST", mailbox.mailboxClass, true);
}

/**
 * Organization-level mailboxes, retained separately. They are legitimate
 * organization contact observations and are never decision-maker evidence.
 */
export function organizationLevelMailboxes(
  organization: ExtractedOrganization,
): readonly ClassifiedMailbox[] {
  return Object.freeze(organization.mailboxes.filter(
    mailbox => mailbox.mailboxClass !== "CANDIDATE_NAMED",
  ));
}

// ---------------------------------------------------------------------------
// Named-mailbox evidence
//
// R3-P1-01: `gateNamedMailbox` answers a question — may this person's mailbox
// proceed? — and its verdict is a small record of booleans and codes that names
// nobody. The decision-maker classifier consumed it as exactly that: a
// `namedMailboxQualified: boolean` and a domain relationship. Nothing in that
// boundary said WHOSE mailbox had qualified, at WHICH organization, or out of
// WHICH document, so a true from one person's mailbox combined freely with
// another person's commercial-role evidence, and a caller could simply pass
// `true` and supply no mailbox at all.
//
// This wraps the same gate — the gate decides, this does not re-decide — and
// returns the verdict bound to the three facts the classifier needs to check
// that the two columns are about one person: the person the document names, the
// organization host, and the document the pairing was read out of.
//
// It is still offline and still reads only a document the caller already holds.
// ---------------------------------------------------------------------------

export const NAMED_MAILBOX_EVIDENCE_VERSION = "b2b-named-mailbox-evidence-v1";
export const NAMED_MAILBOX_EVIDENCE_DIGEST_DOMAIN = "b2b.evidence.named-mailbox";

/** Evidence is only produced for a verdict that may proceed; a rejection is not evidence. */
export type NamedMailboxEvidenceOutcome = "QUALIFIED" | "REVIEW_REQUIRED";

export interface NamedMailboxEvidence {
  readonly evidenceVersion: typeof NAMED_MAILBOX_EVIDENCE_VERSION;
  /** The gate's own outcome, carried verbatim. Never re-decided downstream. */
  readonly outcome: NamedMailboxEvidenceOutcome;
  readonly reasonCode: string;
  /** The organization's own independently corroborated host. */
  readonly organizationHost: string;
  readonly personName: string;
  readonly personComparisonKey: string;
  readonly mailboxAddress: string;
  readonly mailboxDomain: string;
  readonly mailboxClass: MailboxClass;
  readonly mailboxPolicyVersion: typeof MAILBOX_CLASS_POLICY_VERSION;
  readonly mailboxDomainMatchesOrganizationHost: boolean | null;
  /** The exact document the person-to-mailbox pairing was read out of. */
  readonly documentUrl: string;
  readonly documentHost: string;
  readonly documentDigest: string;
  readonly documentContentDigest: string;
  readonly observedAt: string;
  readonly evidenceDigest: string;
}

export type NamedMailboxEvidenceRejection =
  | "DOCUMENT_NOT_PARSER_PRODUCED"
  | "SOURCE_URL_UNUSABLE"
  | "OBSERVATION_TIME_UNUSABLE"
  | "PERSON_NOT_IN_DOCUMENT"
  | "PERSON_AMBIGUOUS_IN_DOCUMENT"
  | "NO_IDENTIFIED_PERSON"
  /** One of the gate's own rejections, kept verbatim. */
  | (typeof MAILBOX_GATE_REJECTIONS)[number];

export type NamedMailboxEvidenceResult =
  | { readonly ok: true; readonly evidence: NamedMailboxEvidence }
  | { readonly ok: false; readonly reason: NamedMailboxEvidenceRejection };

/**
 * Evidence this module actually produced, for the same reason as
 * `parserProducedDocuments`: a recomputable digest proves internal consistency,
 * not origin. A hand-built object stating `outcome: "QUALIFIED"` is exactly the
 * unsupported positive verdict this boundary exists to refuse, and it looks
 * identical to real evidence from the outside.
 */
const gateProducedMailboxEvidence = new WeakSet<NamedMailboxEvidence>();

export function isGateProducedMailboxEvidence(value: unknown): value is NamedMailboxEvidence {
  return typeof value === "object" && value !== null &&
    gateProducedMailboxEvidence.has(value as NamedMailboxEvidence);
}

export function namedMailboxEvidenceDigest(evidence: {
  readonly outcome: NamedMailboxEvidenceOutcome;
  readonly reasonCode: string;
  readonly organizationHost: string;
  readonly personComparisonKey: string;
  readonly mailboxAddress: string;
  readonly mailboxClass: MailboxClass;
  readonly mailboxDomainMatchesOrganizationHost: boolean | null;
  readonly documentUrl: string;
  readonly documentDigest: string;
  readonly documentContentDigest: string;
  readonly observedAt: string;
}): string {
  return canonicalDigest(NAMED_MAILBOX_EVIDENCE_DIGEST_DOMAIN, [
    NAMED_MAILBOX_EVIDENCE_VERSION,
    MAILBOX_CLASS_POLICY_VERSION,
    evidence.outcome,
    evidence.reasonCode,
    evidence.organizationHost,
    evidence.personComparisonKey,
    evidence.mailboxAddress,
    evidence.mailboxClass,
    evidence.mailboxDomainMatchesOrganizationHost === null
      ? null
      : String(evidence.mailboxDomainMatchesOrganizationHost),
    evidence.documentUrl,
    evidence.documentDigest,
    evidence.documentContentDigest,
    evidence.observedAt,
  ]);
}

/** True only when the stored digest covers the evidence's own members. */
export function verifyNamedMailboxEvidence(value: unknown): value is NamedMailboxEvidence {
  if (typeof value !== "object" || value === null) return false;
  const evidence = value as Partial<NamedMailboxEvidence>;
  if (evidence.evidenceVersion !== NAMED_MAILBOX_EVIDENCE_VERSION) return false;
  if (evidence.mailboxPolicyVersion !== MAILBOX_CLASS_POLICY_VERSION) return false;
  if (evidence.outcome !== "QUALIFIED" && evidence.outcome !== "REVIEW_REQUIRED") return false;
  if (evidence.mailboxClass !== "CANDIDATE_NAMED") return false;
  if (typeof evidence.reasonCode !== "string" || evidence.reasonCode.length === 0) return false;
  if (typeof evidence.organizationHost !== "string" || evidence.organizationHost.length === 0) {
    return false;
  }
  if (typeof evidence.personName !== "string" || evidence.personName.length === 0) return false;
  if (typeof evidence.personComparisonKey !== "string" ||
      evidence.personComparisonKey.length === 0) return false;
  if (typeof evidence.mailboxAddress !== "string" || typeof evidence.mailboxDomain !== "string") {
    return false;
  }
  if (evidence.mailboxDomainMatchesOrganizationHost !== null &&
      typeof evidence.mailboxDomainMatchesOrganizationHost !== "boolean") return false;
  if (typeof evidence.documentUrl !== "string" ||
      !evidence.documentUrl.startsWith("https://")) return false;
  if (typeof evidence.documentHost !== "string" ||
      httpsHost(evidence.documentUrl) !== evidence.documentHost) return false;
  if (!isSha256Hex(evidence.documentDigest) || !isSha256Hex(evidence.documentContentDigest)) {
    return false;
  }
  if (!isCanonicalInstant(evidence.observedAt)) return false;
  if (!isSha256Hex(evidence.evidenceDigest)) return false;
  let recomputed: string;
  try {
    recomputed = namedMailboxEvidenceDigest(evidence as NamedMailboxEvidence);
  } catch {
    return false;
  }
  return recomputed === evidence.evidenceDigest;
}

/**
 * Run the named-mailbox gate over one person in a parser-produced document and
 * return the verdict bound to that person, that organization and that document.
 *
 * The person is LOOKED UP in the document by the parser's own comparison key,
 * exactly as the commercial-role contract does, so the two columns name the
 * same person in the same way or they do not match at all. A caller holding no
 * such document cannot produce mailbox evidence, and one holding the document
 * cannot claim a mailbox the document does not pair with that person.
 *
 * REVIEW_REQUIRED is evidence as much as QUALIFIED is: a named mailbox on
 * another domain is a real observation whose domain relationship a human must
 * settle. Only the gate's rejections produce no evidence.
 */
export function buildNamedMailboxEvidence(input: {
  readonly document: ExtractedOrganizationDocument;
  /** Which person in that document, by the parser's own comparison key. */
  readonly personComparisonKey: string;
  /** The organization's already-corroborated host. Nothing here can change it. */
  readonly organizationHost: string;
  readonly observedAt: string;
}): NamedMailboxEvidenceResult {
  const fail = (reason: NamedMailboxEvidenceRejection): NamedMailboxEvidenceResult =>
    Object.freeze({ ok: false as const, reason });

  const document = input?.document;
  if (!isParserProducedDocument(document) || !verifyOrganizationDocument(document)) {
    return fail("DOCUMENT_NOT_PARSER_PRODUCED");
  }
  const organizationHost =
    comparableText(input.organizationHost, 253)?.toLocaleLowerCase("en-US") ?? null;
  const documentUrl = comparableText(document.documentUrl, 2048);
  if (organizationHost === null || documentUrl === null) return fail("SOURCE_URL_UNUSABLE");
  if (httpsHost(documentUrl) !== document.documentHost) return fail("SOURCE_URL_UNUSABLE");
  if (!isCanonicalInstant(input.observedAt)) return fail("OBSERVATION_TIME_UNUSABLE");

  const lookup = findDocumentPerson(document, input.personComparisonKey);
  if (!lookup.ok) return fail(lookup.reason);
  const person = lookup.person;
  const personName = comparableText(person.name, 200);
  if (personName === null) return fail("NO_IDENTIFIED_PERSON");
  // The parser's key is authoritative; a key that does not re-derive from the
  // name it is attached to would mean the two were assembled separately.
  if (comparisonKey(personName) !== person.comparisonKey) return fail("NO_IDENTIFIED_PERSON");

  // The gate decides. This function does not second-guess it, and there is no
  // path here that produces evidence the gate rejected.
  const verdict = gateNamedMailbox({
    person,
    organizationHost,
    documentHost: document.documentHost,
  });
  if (verdict.outcome === "REJECTED") {
    return fail(verdict.reasonCode as NamedMailboxEvidenceRejection);
  }
  const mailbox = person.mailbox;
  if (mailbox === null || verdict.mailboxClass === null) {
    // Unreachable through the gate: a non-rejected verdict always carries the
    // classified mailbox it was reached on.
    return fail("NO_MAILBOX_ON_PAGE");
  }

  const claim = {
    outcome: verdict.outcome as NamedMailboxEvidenceOutcome,
    reasonCode: verdict.reasonCode,
    organizationHost,
    personComparisonKey: person.comparisonKey,
    mailboxAddress: mailbox.address,
    mailboxClass: verdict.mailboxClass,
    mailboxDomainMatchesOrganizationHost: verdict.mailboxDomainMatchesOrganizationHost,
    documentUrl,
    documentDigest: document.documentDigest,
    documentContentDigest: document.contentDigest,
    observedAt: input.observedAt,
  };
  const evidence: NamedMailboxEvidence = Object.freeze({
    evidenceVersion: NAMED_MAILBOX_EVIDENCE_VERSION,
    ...claim,
    personName,
    mailboxDomain: mailbox.domain,
    mailboxPolicyVersion: MAILBOX_CLASS_POLICY_VERSION,
    documentHost: document.documentHost,
    evidenceDigest: namedMailboxEvidenceDigest(claim),
  });
  gateProducedMailboxEvidence.add(evidence);
  return Object.freeze({ ok: true as const, evidence });
}
