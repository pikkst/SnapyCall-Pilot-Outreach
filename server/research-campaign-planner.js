// Deterministic planning only: never calls a provider, crawls a URL or sends mail.
import { createHash } from "node:crypto";
import { z } from "zod";

export const campaignInput = z.object({
  query: z.string().trim().min(12).max(240),
  targetCount: z.number().int().min(20).max(200).default(100),
  idempotencyKey: z.string().uuid(),
}).strict();

const regions = Object.freeze([
  "United States and Canada",
  "United Kingdom and Ireland",
  "Northern and Western Europe",
  "Southern and Eastern Europe",
  "Australia and New Zealand",
  "Asia and international remote professionals",
]);
const facets = Object.freeze([
  "independent consultants and freelance practitioners",
  "specialist advisors and professional educators",
  "agency founders and professional service experts",
  "speakers, authors and community experts",
]);

export const LEGACY_CAMPAIGN_PLAN_VERSION = "ai62-planner-v1";
export const CURRENT_CAMPAIGN_PLAN_VERSION = "ai98-contact-evidence-planner-v2";

export function matchesResearchCampaignRequest(existing, input) {
  return !!existing &&
    [LEGACY_CAMPAIGN_PLAN_VERSION, CURRENT_CAMPAIGN_PLAN_VERSION].includes(existing.planVersion) &&
    existing.idempotencyKey === input.idempotencyKey &&
    existing.query === input.query && existing.targetCount === input.targetCount;
}

// 24 independent bounded tasks allow retry and saturation without a single
// huge model response. A 100-result goal is NOT a guarantee of 100 contacts.
// The optional version is SERVER-owned persisted metadata, never client input.
export function planResearchCampaign(value, {
  planVersion = CURRENT_CAMPAIGN_PLAN_VERSION,
} = {}) {
  const input = campaignInput.parse(value);
  if (![LEGACY_CAMPAIGN_PLAN_VERSION, CURRENT_CAMPAIGN_PLAN_VERSION].includes(planVersion)) {
    throw new TypeError("Known campaign planner version required");
  }
  const legacy = planVersion === LEGACY_CAMPAIGN_PLAN_VERSION;
  // Preserve v1 byte-for-byte, including the task order and keys. In v2,
  // cover all six regions before moving to the next professional facet.
  // Independent consultants and agency founders lead the bounded prefix.
  const partitions = legacy
    ? regions.flatMap(region => facets.map(facet => ({ region, facet })))
    : [facets[0], facets[2], facets[1], facets[3]]
      .flatMap(facet => regions.map(region => ({ region, facet })));
  const tasks = [];
  for (const { region, facet } of partitions) {
    const query = legacy ? [
      input.query,
      "Find verified public professional profiles in",
      region + "; focus on", facet,
      "and exclude unsupported claims.",
    ].join(" ") : [
      input.query, region, facet,
      "official contact/team pages; public named business email",
    ].join("; ");
    if (query.length > 350) {
      throw new TypeError("Campaign criteria too long to partition safely");
    }
    const index = tasks.length;
    tasks.push(Object.freeze({
      index,
      limit: 10,
      query,
      region,
      facet,
      // A stable task key supports idempotent resumption after a crash.
      key: createHash("sha256").update(JSON.stringify(
        legacy ? [index, query] : [planVersion, index, query],
      )).digest("hex"),
    }));
  }
  return Object.freeze({
    query: input.query,
    targetCount: input.targetCount,
    idempotencyKey: input.idempotencyKey,
    planVersion,
    tasks: Object.freeze(tasks),
    maxTasks: tasks.length,
    maxCandidateObservations: tasks.reduce((n, t) => n + t.limit, 0),
    // The executor must independently enforce spend/quota on every search.
    providerCallsAuthorized: false,
    sendEnabled: false,
  });
}
