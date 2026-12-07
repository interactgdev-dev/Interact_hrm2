/**
 * Leave Ledger overview helpers — annual pool + bereavement cap + year-end encashment.
 */

import { getLeaveCycleStartYmd } from "@/lib/leave-cycle";
import { getDateStringInTimeZone, SERVER_TIMEZONE } from "@/lib/timezone";
import { BEREAVEMENT_ALLOWANCE } from "@/lib/leave-categories";

/** Year-close: up to this many remaining annual days may be encashed; rest forfeited. */
export const ENCASH_MAX_DAYS = 11;

export type EncashmentStatus = "eligible" | "not_permanent";

export type EncashmentSnapshot = {
  status: EncashmentStatus;
  daysLeft: number;
  encashableDays: number;
  forfeitedAtYearEnd: number;
  daysUntilClose: number;
};

function addYearsYmd(ymd: string, years: number): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  let y = Number(m[1]) + years;
  const mo = Number(m[2]);
  let d = Number(m[3]);
  if (mo === 2 && d === 29) {
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    if (!leap) d = 28;
  }
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function ymdMinusOneDay(ymd: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function daysBetweenYmd(fromYmd: string, toYmd: string): number {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromYmd);
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toYmd);
  if (!a || !b) return 0;
  const t0 = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const t1 = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  return Math.round((t1 - t0) / 864e5);
}

export function getLeaveCycleEndYmd(
  joinedDate: string | Date | null | undefined,
  now: Date = new Date()
): string | null {
  const start = getLeaveCycleStartYmd(joinedDate, now);
  if (!start) return null;
  const nextStart = addYearsYmd(start, 1);
  if (!nextStart) return null;
  return ymdMinusOneDay(nextStart);
}

export function formatLeaveLedgerDate(ymd: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || "").trim());
  if (!m) return "—";
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  return `${Number(m[3])} ${months[Number(m[2]) - 1]} ${m[1]}`;
}

/**
 * Confirmed employees: remaining annual days at year close →
 * encash up to ENCASH_MAX_DAYS (11), anything above that is forfeited.
 * No minimum-usage gate.
 */
export function computeEncashment(input: {
  employmentStatus: string;
  /** Annual days still left. */
  daysLeft: number;
  leaveCycleEndYmd: string | null;
  now?: Date;
}): EncashmentSnapshot {
  const now = input.now || new Date();
  const today = getDateStringInTimeZone(now, SERVER_TIMEZONE);
  const permanent =
    String(input.employmentStatus || "").trim() !== "Probation";
  const left = Math.max(0, Number(input.daysLeft) || 0);
  const encashableDays = permanent ? Math.min(left, ENCASH_MAX_DAYS) : 0;
  const forfeitedAtYearEnd = permanent
    ? Math.max(0, left - ENCASH_MAX_DAYS)
    : 0;
  let daysUntilClose = 0;
  if (input.leaveCycleEndYmd) {
    daysUntilClose = Math.max(0, daysBetweenYmd(today, input.leaveCycleEndYmd));
  }
  return {
    status: permanent ? "eligible" : "not_permanent",
    daysLeft: left,
    encashableDays,
    forfeitedAtYearEnd,
    daysUntilClose,
  };
}

/** Count Mon–Fri days inclusive (UTC date parts from YYYY-MM-DD). */
export function countWorkingDaysYmd(fromYmd: string, toYmd: string): number {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fromYmd || "").trim());
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(toYmd || "").trim());
  if (!a || !b) return 0;
  let cur = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const end = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  if (end < cur) return 0;
  let n = 0;
  while (cur <= end) {
    const w = new Date(cur).getUTCDay();
    if (w !== 0 && w !== 6) n += 1;
    cur += 864e5;
  }
  return n;
}

export { BEREAVEMENT_ALLOWANCE, getLeaveCycleStartYmd };
