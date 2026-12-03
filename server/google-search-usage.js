import { countReportedGoogleSearchQueries } from "./gemini3-one-shot.js";

// Application-observed native Search calls only. Never represents project-wide
// quota, free allowance, or a provider-enforced spending limit.
export async function observeGoogleSearch(db, { ownerId, reservationId }, invoke) {
  let queries = null;
  try {
    return await invoke(raw => { queries = countReportedGoogleSearchQueries(raw); });
  } finally {
    // Usage telemetry must not mask a provider outcome or cause a paid
    // request to be replayed. Keep the existing settlement path authoritative.
    try {
      await db.$transaction(tx => tx.auditEvent.create({ data: {
        actorId: ownerId, action: "research.google-search.usage",
        entityId: reservationId, metadata: { searchQueries: queries },
      } }));
    } catch {
      console.warn("[research] Google Search usage audit unavailable");
    }
  }
}

export function summarizeGoogleSearchUsage(rows, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  const result = { dayUtc: day, monthUtc: month,
    dailyQueries: 0, monthlyQueries: 0, dailyUnknown: 0, monthlyUnknown: 0,
    scope: "application-observed", completeProjectUsage: false };
  for (const row of rows) {
    const date = new Date(row.createdAt).toISOString().slice(0, 10);
    if (!date.startsWith(month) || date > day) continue;
    const n = row.metadata?.searchQueries;
    const known = Number.isSafeInteger(n) && n >= 0 && n <= 100;
    if (known) result.monthlyQueries += n;
    else result.monthlyUnknown++;
    if (date === day) {
      if (known) result.dailyQueries += n;
      else result.dailyUnknown++;
    }
  }
  return result;
}

export async function readGoogleSearchUsage(db, ownerId, now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const rows = await db.auditEvent.findMany({
    where: { actorId: ownerId, action: { in: [
      "research.google-search.usage", "ai.gemini3-one-shot.finished",
    ] }, createdAt: { gte: start, lte: now } },
    select: { createdAt: true, metadata: true },
    take: 10001,
  });
  if (rows.length > 10000) return null;
  return summarizeGoogleSearchUsage(rows, now);
}

export const GOOGLE_SEARCH_DAILY_LIMIT = 1500;
export const GOOGLE_SEARCH_MONTHLY_LIMIT = 5000;

// A conservative application reservation, NOT a provider-enforced query cap.
// Unknown or interrupted calls retain their entire reservation.
export const GOOGLE_SEARCH_RESERVATION_QUERIES = 100;
export function googleSearchQuotaDecision({ dailyUsed, monthlyUsed }) {
  if (![dailyUsed, monthlyUsed].every(n => Number.isSafeInteger(n) && n >= 0)) {
    return { allowed: false, code: "GOOGLE_SEARCH_USAGE_UNKNOWN" };
  }
  if (dailyUsed + GOOGLE_SEARCH_RESERVATION_QUERIES > GOOGLE_SEARCH_DAILY_LIMIT) {
    return { allowed: false, code: "GOOGLE_SEARCH_DAILY_LIMIT" };
  }
  if (monthlyUsed + GOOGLE_SEARCH_RESERVATION_QUERIES > GOOGLE_SEARCH_MONTHLY_LIMIT) {
    return { allowed: false, code: "GOOGLE_SEARCH_MONTHLY_LIMIT" };
  }
  return { allowed: true, code: null };
}
