// Synthetic fixtures for the AI99 Phase 3b-A Connecticut offline adapter.
//
// FIXTURE PROVENANCE: every value in this file was written by hand for these
// tests. No Connecticut dataset was queried, nothing was downloaded from any
// register, and there are no real organizations, no real people, no real
// identifiers and no real email addresses here. Entity identifiers use obvious
// placeholder forms and every status, entity-type and formation-jurisdiction
// value carries a `FIXTURE_` prefix, so one of them appearing near real data
// would be self-evidently wrong rather than plausible.
//
// ONE EXCEPTION, AND WHY: `CT_FIXTURE_LOCATOR` is a `data.ct.gov` URL rather
// than a `.invalid` host, because the parser validates a record's source
// locator against the capability's documented official host and a `.invalid`
// locator could not exercise that check at all. It is a STRING in a test.
// Nothing fetches it: the offline isolation tests prove that no module of this
// layer can reach the network, and the adapter refuses every operation.
import { contentDigest } from "../../server/b2b/registry-canonical.ts";
import {
  CT_BUSINESS_MASTER_DATASET_ID,
  CT_FIXTURE_VOCABULARY,
} from "../../server/b2b/registry-ct-dataset.ts";

export const CT_FIXTURE_OBSERVED_AT = "2026-06-01T12:00:00.000Z";
export const CT_FIXTURE_REGISTER_AS_OF = "2026-06-01T00:00:00.000Z";
export const CT_FIXTURE_LOCATOR =
  `https://data.ct.gov/resource/${CT_BUSINESS_MASTER_DATASET_ID}.json`;

/**
 * One synthetic Business Master row, carrying exactly the fifteen projected
 * columns. `omit` removes a column entirely (so the parser sees it absent) and
 * `extra` adds one the projection never named, for the fail-closed test.
 */
export function ctFixtureRow({
  accountnumber = "C1000001",
  id = "S1000001",
  name = "Fixture Connecticut Holdings LLC",
  business_type = "FIXTURE_LLC",
  status = "FIXTURE_ACTIVE",
  sub_status = "FIXTURE_GOOD_STANDING",
  naics_code = "541511",
  naics_sub_code = "541511001",
  billingcity = "Fixture City",
  billingstate = "CT",
  billingpostalcode = "06100",
  date_registration = "2019-03-04",
  state_or_territory_formation = "FIXTURE_CT",
  country_formation = "FIXTURE_US",
  dissolution_date = null,
  omit = [],
  extra = {},
} = {}) {
  const row = {
    accountnumber,
    id,
    name,
    business_type,
    status,
    sub_status,
    naics_code,
    naics_sub_code,
    billingcity,
    billingstate,
    billingpostalcode,
    date_registration,
    state_or_territory_formation,
    country_formation,
    dissolution_date,
    ...extra,
  };
  for (const column of omit) delete row[column];
  return row;
}

/** A page of rows in strictly ascending identifier order. */
export function ctFixturePage(count = 3, overrides = () => ({})) {
  return Array.from({ length: count }, (unused, index) => ctFixtureRow({
    accountnumber: `C100000${index + 1}`,
    id: `S100000${index + 1}`,
    name: `Fixture Connecticut Holdings ${index + 1} LLC`,
    ...overrides(index),
  }));
}

/** The retrieval metadata for a page, with the digest of its own body. */
export function ctFixtureRetrieval(rows, overrides = {}) {
  return {
    observedAt: CT_FIXTURE_OBSERVED_AT,
    registerAsOf: CT_FIXTURE_REGISTER_AS_OF,
    sourceLocator: CT_FIXTURE_LOCATOR,
    responseContentDigest: contentDigest(JSON.stringify(rows)),
    ...overrides,
  };
}

/** A bounded market-definition criteria set: industry plus a locality. */
export function ctFixtureCriteria(overrides = {}) {
  return {
    activityCodes: ["541511"],
    geography: { region: "CT", locality: "Fixture City" },
    maxResults: 50,
    ...overrides,
  };
}

export { CT_FIXTURE_VOCABULARY };
