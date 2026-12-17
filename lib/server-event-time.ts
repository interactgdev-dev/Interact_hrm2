import { getDateStringInTimeZone, SERVER_TIMEZONE } from "@/lib/timezone";

/**
 * Authoritative clock for employee self-service attendance / break events.
 * Never trust the browser/PC clock for persisted timestamps or attendance dates.
 * Display and date keys are Asia/Karachi via SERVER_TIMEZONE.
 */

export function serverEventInstant(): Date {
  return new Date();
}

/** ISO-8601 UTC instant (e.g. for JSON responses / comparisons). */
export function serverEventIso(at: Date = serverEventInstant()): string {
  return at.toISOString();
}

/**
 * DB DATETIME string — UTC wall clock without Z, matching existing storage
 * convention (readers append Z then format in Asia/Karachi).
 */
export function serverEventDbUtc(at: Date = serverEventInstant()): string {
  return at.toISOString().slice(0, 19).replace("T", " ");
}

/** Attendance / break `date` column: calendar day in Asia/Karachi. */
export function serverEventDateKey(at: Date = serverEventInstant()): string {
  return getDateStringInTimeZone(at, SERVER_TIMEZONE);
}

export { SERVER_TIMEZONE };
