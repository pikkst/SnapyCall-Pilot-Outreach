// Slice 8 — deterministic mailbox classification.
//
// The existing B2C personal-mailbox pattern excludes a short list of generic
// local parts and admits `sales@`, `procurement@`, `press@`, `membership@` and
// others. Reusing it for B2B would admit exactly what the approved scope rules
// out: "treating generic company inboxes as verified decision-maker emails".
// This module is a separate, versioned gate; the B2C classifier is untouched.
//
// Four classes, from the directive's categories:
//
//   GENERIC_ORGANIZATION  category A — info@, hello@, office@, contact@
//   DEPARTMENT            category B — sales@, procurement@, press@, hr@
//   ROLE_ALIAS            a role, not a person — ceo@, director@, chair@
//   CANDIDATE_NAMED       none of the above
//
// Only category C — a named decision-maker mailbox — can qualify, so only
// CANDIDATE_NAMED proceeds. ROLE_ALIAS is called out separately because
// `ceo@example.invalid` is the tempting case and is still not a named person:
// it cannot satisfy "exact person-to-mailbox association".
//
// CANDIDATE_NAMED means only "not generic, not a department, not a role alias".
// It is NOT evidence of ownership. In particular a local part shaped like
// `firstname.lastname@` is never treated as evidence: that is permutation
// inference, which the evidence contract forbids. Association always requires
// an explicit person-to-mailbox pairing in the organization's own document.
//
// This module performs no I/O, holds no state, and never performs DNS, MX or
// deliverability checks: none of those establish who owns a mailbox.
export const MAILBOX_CLASS_POLICY_VERSION = "b2b-mailbox-class-v1";

export const MAILBOX_CLASSES = Object.freeze([
  "GENERIC_ORGANIZATION",
  "DEPARTMENT",
  "ROLE_ALIAS",
  "CANDIDATE_NAMED",
] as const);

export type MailboxClass = (typeof MAILBOX_CLASSES)[number];

/** Category A. A mailbox addressed to the organization as a whole. */
const GENERIC_ORGANIZATION_LOCAL_PARTS: readonly string[] = Object.freeze([
  "info", "contact", "contacts", "hello", "hi", "office", "mail", "email", "general",
  "team", "enquiries", "enquiry", "inquiries", "inquiry", "ask", "question", "questions",
  "support", "help", "helpdesk", "service", "services", "customerservice", "business",
  "booking", "bookings", "reservations", "partners", "partnerships", "welcome",
  "noreply", "no-reply", "donotreply", "do-not-reply", "postmaster", "webmaster",
  "abuse", "hostmaster", "admin", "administration", "administrator", "root",
]);

/** Category B. A mailbox addressed to a function inside the organization. */
const DEPARTMENT_LOCAL_PARTS: readonly string[] = Object.freeze([
  "sales", "presales", "newbusiness", "marketing", "comms", "communications",
  "procurement", "purchasing", "purchase", "buying", "orders", "order", "tenders",
  "accounts", "accounting", "accountspayable", "accountsreceivable", "billing",
  "invoice", "invoices", "finance", "payments", "treasury",
  "hr", "humanresources", "recruitment", "recruiting", "jobs", "job", "careers",
  "career", "hiring", "talent", "people",
  "press", "media", "pr", "publicrelations", "newsroom", "news",
  "legal", "compliance", "privacy", "gdpr", "dpo", "dataprotection", "security",
  "membership", "members", "member", "secretariat", "registrar", "registry",
  "admissions", "enrolment", "enrollment", "education", "training", "courses",
  "events", "conference", "conferences", "sponsorship", "sponsors",
  "it", "ict", "tech", "technical", "engineering", "operations", "ops", "logistics",
  "warehouse", "shipping", "delivery", "quality", "qa", "research", "rnd",
  "volunteer", "volunteers", "donations", "donate", "fundraising", "grants",
  "studyadvice", "studentservices", "alumni", "library", "reception", "frontdesk",
]);

/** A role, not a person. Never category C, however senior it sounds. */
const ROLE_ALIAS_LOCAL_PARTS: readonly string[] = Object.freeze([
  "ceo", "cfo", "coo", "cto", "cio", "cmo", "cro", "cco", "ciso", "cdo",
  "director", "directors", "managingdirector", "md", "gm", "generalmanager",
  "manager", "management", "owner", "founder", "founders", "cofounder",
  "president", "vicepresident", "vp", "chair", "chairman", "chairwoman", "chairperson",
  "board", "boardmembers", "executive", "executives", "leadership", "head",
  "principal", "partner", "dean", "rector", "chancellor", "superintendent",
  "treasurer", "secretary", "generalsecretary", "trustee", "trustees",
]);

const EXACT_SETS: readonly { readonly label: MailboxClass; readonly values: ReadonlySet<string> }[] =
  Object.freeze([
    Object.freeze({
      label: "GENERIC_ORGANIZATION" as const,
      values: new Set(GENERIC_ORGANIZATION_LOCAL_PARTS),
    }),
    Object.freeze({ label: "DEPARTMENT" as const, values: new Set(DEPARTMENT_LOCAL_PARTS) }),
    Object.freeze({ label: "ROLE_ALIAS" as const, values: new Set(ROLE_ALIAS_LOCAL_PARTS) }),
  ]);

/**
 * Normalize a local part for comparison: lowercase, with separators and any
 * trailing numeric suffix removed, so `sales-2`, `sales.uk` and `Sales_EE` all
 * compare as department mailboxes rather than slipping through as "named".
 *
 * Plus-addressing is cut at the "+": `sales+lead@` is still the sales mailbox.
 */
export function comparableLocalPart(localPart: string): string {
  const withoutTag = localPart.split("+")[0] ?? "";
  return withoutTag
    .toLocaleLowerCase("en-US")
    .replace(/[._\-\s]/g, "")
    .replace(/[0-9]+$/, "");
}

/**
 * Classify a local part. Deterministic, order-independent, and conservative:
 * anything recognizable as an organization, department or role mailbox is
 * classified as such, and only what is left over is a candidate.
 */
export function classifyOrganizationMailbox(localPart: unknown): MailboxClass | null {
  if (typeof localPart !== "string" || !localPart || localPart.length > 64) return null;
  // Deliberately strict: a local part with quoting or exotic characters is not
  // something we will reason about.
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._%+-]*$/.test(localPart)) return null;
  const comparable = comparableLocalPart(localPart);
  if (!comparable) return null;
  for (const { label, values } of EXACT_SETS) {
    if (values.has(comparable)) return label;
  }
  // A compound such as `sales-eu`, `info.ee` or `ceo-office` is still the same
  // kind of mailbox: a departmental or role prefix is checked against the
  // separated segments as well as the compacted form.
  const segments = (localPart.split("+")[0] ?? "")
    .toLocaleLowerCase("en-US")
    .split(/[._\-]/)
    .filter(segment => segment.length > 0)
    .map(segment => segment.replace(/[0-9]+$/, ""));
  if (segments.length > 1) {
    // Most specific first: in "sales_team" the department segment decides, and
    // in "ceo-office" the role does. Every one of the three is blocked either
    // way, so this only affects which reason code a reviewer sees.
    for (const label of ["DEPARTMENT", "ROLE_ALIAS", "GENERIC_ORGANIZATION"] as const) {
      const set = EXACT_SETS.find(entry => entry.label === label)!;
      if (segments.some(segment => set.values.has(segment))) return label;
    }
  }
  return "CANDIDATE_NAMED";
}

/** Only category C may proceed to attribution. */
export function mayProceedToAttribution(mailboxClass: MailboxClass | null): boolean {
  return mailboxClass === "CANDIDATE_NAMED";
}

export interface ClassifiedMailbox {
  readonly address: string;
  readonly localPart: string;
  readonly domain: string;
  readonly mailboxClass: MailboxClass;
  readonly policyVersion: typeof MAILBOX_CLASS_POLICY_VERSION;
}

const DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/**
 * Parse and classify a whole address. Returns null for anything we will not
 * reason about, rather than guessing at a repair.
 */
export function classifyMailboxAddress(address: unknown): ClassifiedMailbox | null {
  if (typeof address !== "string" || address.length < 6 || address.length > 254) return null;
  const trimmed = address.trim();
  if (trimmed !== address || /\s/.test(address)) return null;
  const at = address.lastIndexOf("@");
  if (at <= 0 || at === address.length - 1) return null;
  const localPart = address.slice(0, at);
  const domain = address.slice(at + 1).toLocaleLowerCase("en-US");
  if (!DOMAIN.test(domain) || domain.length > 253) return null;
  const mailboxClass = classifyOrganizationMailbox(localPart);
  if (mailboxClass === null) return null;
  return Object.freeze({
    address: `${localPart}@${domain}`,
    localPart,
    domain,
    mailboxClass,
    policyVersion: MAILBOX_CLASS_POLICY_VERSION,
  });
}

const bareHost = (host: string): string => (host.startsWith("www.") ? host.slice(4) : host);

/**
 * Whether the mailbox domain is the organization's own host.
 *
 * Returns null when either side is unusable, because "we cannot tell" is a
 * distinct answer from "no": a mismatch is a review outcome, not a rejection,
 * and an unknown relationship must not be rendered as a match.
 *
 * This is a string comparison. It is not, and must never become, a DNS, MX or
 * deliverability check: none of those say who owns a mailbox.
 */
export function mailboxDomainMatchesOrganizationHost(
  mailboxDomain: unknown,
  organizationHost: unknown,
): boolean | null {
  if (typeof mailboxDomain !== "string" || typeof organizationHost !== "string") return null;
  const left = bareHost(mailboxDomain.toLocaleLowerCase("en-US"));
  const right = bareHost(organizationHost.toLocaleLowerCase("en-US"));
  if (!DOMAIN.test(left) || !DOMAIN.test(right)) return null;
  return left === right;
}

/**
 * Constant false, by contract: a local part that resembles a person's name is
 * not evidence that the person owns it. Exists so the prohibition is testable.
 */
export function localPartShapeIsEvidenceOfOwnership(): false {
  return false;
}
