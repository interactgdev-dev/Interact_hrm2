import { getDateStringInTimeZone, SERVER_TIMEZONE } from "@/lib/timezone";

/**
 * How GET /api/leaves matches leaves against fromDate/toDate.
 * - "overlap": any leave with at least one day inside the range. Required by
 *   attendance and payroll, which look up each day separately.
 * - "start": only leaves that begin inside the range. Used by the Manage Leaves
 *   lists so each request is counted in one month.
 */
export type LeaveRangeMatch = "overlap" | "start";

export function resolveLeaveRangeMatch(
  raw: string | null | undefined,
  status: string | null | undefined,
): LeaveRangeMatch {
  const v = String(raw || "").trim().toLowerCase();
  if (v === "overlap" || v === "start") return v;
  // Pages opened before this option existed: attendance and payroll ask for approved leaves.
  return String(status || "").trim().toLowerCase() === "approved" ? "overlap" : "start";
}

export function leaveDayKey(value: unknown): string {
  if (value == null || value === "") return "";
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "" : getDateStringInTimeZone(value, SERVER_TIMEZONE) || "";
  }
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return getDateStringInTimeZone(s, SERVER_TIMEZONE) || s.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return getDateStringInTimeZone(s, SERVER_TIMEZONE) || "";
}

/** True when the leave covers at least one day in [from, to]. Either bound may be empty. */
export function leaveOverlapsRange(
  leave: { start_date?: unknown; end_date?: unknown },
  from: string | null | undefined,
  to: string | null | undefined,
): boolean {
  const start = leaveDayKey(leave.start_date);
  if (!start) return false;
  const rawEnd = leaveDayKey(leave.end_date);
  const end = rawEnd && rawEnd > start ? rawEnd : start;
  const lo = leaveDayKey(from);
  const hi = leaveDayKey(to);
  if (hi && start > hi) return false;
  if (lo && end < lo) return false;
  return true;
}
