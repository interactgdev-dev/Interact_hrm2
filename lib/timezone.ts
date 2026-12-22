export const SERVER_TIMEZONE = "Asia/Karachi";

type DateInput = Date | string | number;

function toDate(value: DateInput) {
  return value instanceof Date ? value : new Date(value);
}

/** Reuse formatters — getParts is called on every clock tick and must stay cheap. */
const partsFormatterByTz = new Map<string, Intl.DateTimeFormat>();
const timeFormatterByTz = new Map<string, Intl.DateTimeFormat>();

function getPartsFormatter(timeZone: string) {
  let formatter = partsFormatterByTz.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    partsFormatterByTz.set(timeZone, formatter);
  }
  return formatter;
}

function getTimeFormatter(timeZone: string) {
  let formatter = timeFormatterByTz.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-PK", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    });
    timeFormatterByTz.set(timeZone, formatter);
  }
  return formatter;
}

export function getParts(value: DateInput, timeZone: string = SERVER_TIMEZONE) {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return null;

  const parts = getPartsFormatter(timeZone).formatToParts(date);
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  const day = Number(parts.find((part) => part.type === "day")?.value);
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  const minute = Number(parts.find((part) => part.type === "minute")?.value);
  const second = Number(parts.find((part) => part.type === "second")?.value);

  if (
    [year, month, day, hour, minute, second].some((num) => Number.isNaN(num))
  ) {
    return null;
  }

  return { year, month, day, hour, minute, second };
}

export function getDateStringInTimeZone(
  value: DateInput,
  timeZone: string = SERVER_TIMEZONE
) {
  const parts = getParts(value, timeZone);
  if (!parts) return "";
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

export function getTimeStringInTimeZone(
  value: DateInput,
  timeZone: string = SERVER_TIMEZONE
) {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return "";

  return getTimeFormatter(timeZone).format(date);
}

export function getTimeInMinutesInTimeZone(
  value: DateInput,
  timeZone: string = SERVER_TIMEZONE
) {
  const parts = getParts(value, timeZone);
  if (!parts) return null;
  return parts.hour * 60 + parts.minute;
}

export function getDateTimeLocalInTimeZone(
  value: DateInput,
  timeZone: string = SERVER_TIMEZONE
) {
  const parts = getParts(value, timeZone);
  if (!parts) return "";
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}T${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

export function dateTimeLocalToIsoInTimeZone(
  dateTimeLocal: string,
  timeZone: string = SERVER_TIMEZONE
) {
  if (!dateTimeLocal) return "";
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?$/.exec(
    dateTimeLocal
  );
  if (!match) return "";

  const datePart = match[1];
  const timePart = match[2];
  const seconds = match[3] || "00";

  if (timeZone === SERVER_TIMEZONE) {
    const parsed = new Date(`${datePart}T${timePart}:${seconds}+05:00`);
    return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString();
  }

  const fallback = new Date(`${datePart}T${timePart}:${seconds}`);
  return Number.isNaN(fallback.getTime()) ? "" : fallback.toISOString();
}

/**
 * Parse DB / API timestamps.
 * Naive "YYYY-MM-DD HH:mm:ss" from Mongo sqlNow() is UTC wall clock.
 * ISO values with Z or offset are treated as true instants.
 */
export function parseDbDateTime(value: unknown): Date | null {
  if (value == null || value === "") return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  const s = String(value).trim();
  if (!s || s === "null") return null;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s)) {
    const iso = (s.includes("T") ? s : s.replace(" ", "T")).replace(/\.\d+$/, "");
    const d = new Date(`${iso}Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Loan/Advance tables: show requested/approved time in Asia/Karachi. */
export function formatKarachiDateTime(value: unknown): string {
  const date = parseDbDateTime(value);
  if (!date) return value == null || value === "" ? "—" : String(value);
  return date.toLocaleString("en-GB", {
    timeZone: SERVER_TIMEZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

export function karachiYmdFromDb(value: unknown): string {
  const date = parseDbDateTime(value);
  if (!date) return "";
  return getDateStringInTimeZone(date, SERVER_TIMEZONE);
}

/**
 * Format ticket / DB timestamps for UI in Asia/Karachi.
 * Naive "YYYY-MM-DD HH:mm:ss" from Mongo sqlNow() is UTC wall clock.
 */
export function formatDateTimeInServerTz(value: unknown): string {
  if (value == null || value === "") return "—";
  let date: Date;
  if (value instanceof Date) {
    date = value;
  } else {
    const s = String(value).trim();
    const normalized = s.includes("T") ? s : s.replace(" ", "T");
    const hasTz = /[zZ]|[+-]\d{2}:?\d{2}$/.test(normalized);
    date = new Date(hasTz ? normalized : `${normalized}Z`);
  }
  if (Number.isNaN(date.getTime())) return String(value);

  return new Intl.DateTimeFormat("en-PK", {
    timeZone: SERVER_TIMEZONE,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(date);
}