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
// This module performs no I/O and holds no state.
import { comparableText, comparisonKey } from "./registry-canonical.ts";
import {
  type ClassifiedMailbox,
  type MailboxClass,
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
