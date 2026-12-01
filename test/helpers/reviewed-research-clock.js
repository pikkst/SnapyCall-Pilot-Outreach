import { after, mock } from "node:test";

// Reproduce the reviewed November 2026 tariff cohort in isolated test files.
// Never import this helper from production code. Mock only Date: real timers,
// database connections and PostgreSQL transaction locking remain untouched.
export const REVIEWED_RESEARCH_TIME = Date.parse("2026-11-18T18:00:00Z");

export function useReviewedResearchClock() {
  mock.timers.enable({ apis: ["Date"], now: REVIEWED_RESEARCH_TIME });
  after(() => mock.timers.reset());
}
