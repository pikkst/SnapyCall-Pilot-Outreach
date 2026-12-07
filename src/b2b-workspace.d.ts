// Types for the AI99 B2B workspace view contract. The runtime module is plain
// JavaScript so it can be asserted in a Node test without a bundler; these
// declarations are what the React component compiles against.
export type B2bSectionId =
  | "overview" | "discovery" | "campaigns" | "results" | "decision-makers";

export interface B2bSection {
  readonly id: B2bSectionId;
  readonly label: string;
  readonly available: boolean;
  readonly unavailableReason?: string;
}

export type B2bViewState =
  | "IDLE" | "LOADING" | "ERROR" | "EMPTY" | "PARTIAL" | "RESULTS"
  | "AMBIGUOUS" | "FAILED";

export interface B2bCampaignView {
  id: string;
  query: string;
  queryCanonical?: string;
  queryDigest?: string;
  status: string;
  attempt: number;
  maxOrganizations: number;
  organizationsFound: number;
  httpRequestsIssued: number;
  registerCode: string;
  capabilityVersion: string;
  discoveryVersion: string;
  failureCode: string | null;
  refusalCode: string | null;
  retryClass: string | null;
  runDigest: string | null;
  funnel: Record<string, number> | null;
  reasonCounts: Record<string, number> | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  retryable: boolean;
  contactCollectionAuthorized: false;
  sendingEnabled: false;
}

export interface B2bPostalAddress {
  country: string | null;
  region: string | null;
  locality: string | null;
  street: string | null;
  postalCode: string | null;
  formatted: string | null;
}

export interface B2bOrganizationView {
  id: string;
  organizationName: string;
  organizationNameFieldStatus: string;
  entityType: string | null;
  entityTypeFieldStatus: string;
  registrationStatus: string | null;
  registrationStatusFieldStatus: string;
  registeredAddress: B2bPostalAddress | null;
  registeredAddressFieldStatus: string;
  verifiedOfficialWebsiteFieldStatus: string;
  jurisdiction: string;
  registerCode: string;
  supplementaryReference: {
    kind: string;
    value: string;
    mayEstablishRegistryIdentity: boolean;
  };
  registryIdentifier: string | null;
  registryIdentifierStatus: string;
  registryIdentified: boolean;
  sourceUrl: string;
  observedAt: string;
  responseContentDigest: string;
  evidenceDigest: string;
  deduplicationKey: string;
  qualificationOutcome: string;
  qualificationPolicyVersion: string;
  projectionPolicyVersion: string;
  capabilityVersion: string;
  stateOfIncorporationHint: string | null;
}

export const B2B_SECTIONS: readonly B2bSection[];
export const B2B_SECTION_IDS: readonly B2bSectionId[];
export const B2B_VIEW_STATES: readonly B2bViewState[];
export const B2B_FUNNEL_ROWS: readonly { readonly key: string; readonly label: string }[];

export function b2bSection(id: string): B2bSection | null;
export function b2bSelectableSection(id: string): B2bSectionId;
export function b2bViewState(input: {
  requestState?: "idle" | "loading" | "ready" | "error";
  campaign?: B2bCampaignView | null;
  organizations?: readonly B2bOrganizationView[] | null;
}): B2bViewState;
export function b2bRetryAvailable(campaign: B2bCampaignView | null | undefined): boolean;
export function b2bFieldStatusText(status: string | null | undefined): string;
export function b2bField(value: string | null | undefined, status: string): {
  value: string | null;
  unavailableText: string | null;
};
export function b2bAddressLine(address: B2bPostalAddress | null | undefined): string | null;
export function b2bCampaignSummary(campaign: B2bCampaignView | null | undefined): string;
export function b2bFailureText(failureCode: string | null | undefined): string | null;
export function b2bFunnelRows(funnel: Record<string, number> | null | undefined):
  Array<{ key: string; label: string; count: number | null; measured: boolean }>;

/** A pending idempotency key, bound to the logical query it identifies. */
export interface B2bPendingSubmission {
  readonly key: string;
  readonly comparison: string;
}

export interface B2bSubmission {
  readonly key: string;
  /** The logical identity of the query, or null if it has none. */
  readonly comparison: string | null;
  /** True when `key` came from `pending` rather than from `mintKey`. */
  readonly reused: boolean;
}

export const MAX_B2B_PENDING_SUBMISSIONS: number;
export const B2B_NO_PENDING_SUBMISSIONS: readonly B2bPendingSubmission[];

export function b2bQueryComparison(query: unknown): string | null;
export function b2bSubmissionKey(
  pending: readonly B2bPendingSubmission[] | null | undefined,
  query: unknown,
  mintKey: () => string,
): B2bSubmission;
export function b2bRememberSubmission(
  pending: readonly B2bPendingSubmission[] | null | undefined,
  submission: B2bSubmission | null | undefined,
): readonly B2bPendingSubmission[];
export function b2bForgetSubmission(
  pending: readonly B2bPendingSubmission[] | null | undefined,
  submission: B2bSubmission | null | undefined,
): readonly B2bPendingSubmission[];
