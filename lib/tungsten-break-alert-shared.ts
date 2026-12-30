import { SERVER_TIMEZONE } from "./timezone";

export const TUNGSTEN_BREAK_ALERT_KIND = "tungsten_break_alert";
/** System Control → Features master switch. */
export const TUNGSTEN_BREAK_ALERT_FEATURE = "tungsten_break_alerts";

export type TungstenPunchDirection = "entry" | "exit" | "unknown";

export type TungstenAlertPunch = {
  at: string;
  reader: string;
  direction: TungstenPunchDirection;
};

export type TungstenRestrictedBreak = "lunch" | "prayer" | "meeting" | "restroom";
/** What an alert is about: a break marked in HRM, or no break at all. */
export type TungstenAlertCase = "none" | TungstenRestrictedBreak;

const BREAK_LABELS: Record<TungstenRestrictedBreak, string> = {
  lunch: "Lunch",
  prayer: "Prayer",
  meeting: "Meeting",
  restroom: "Rest Room",
};

export function restrictedBreakLabel(kind: TungstenRestrictedBreak): string {
  return BREAK_LABELS[kind] || "Break";
}

/** One System Control switch per case, shown under the master switch. */
export const TUNGSTEN_ALERT_CASES: {
  id: TungstenAlertCase;
  key: string;
  name: string;
  desc: string;
  on: boolean;
}[] = (
  [
    ["none", true],
    ["lunch", false],
    ["prayer", false],
    ["meeting", true],
    ["restroom", true],
  ] as [TungstenAlertCase, boolean][]
).map(([id, on]) => ({
  id,
  key: `${TUNGSTEN_BREAK_ALERT_FEATURE}_${id}`,
  name: id === "none" ? "Without a break" : `${BREAK_LABELS[id]} break`,
  desc:
    id === "none"
      ? "Alert when a clocked-in employee punches on Tungsten with no break marked in HRM."
      : `Alert when a clocked-in employee punches on Tungsten while on a ${BREAK_LABELS[id]} break in HRM.`,
  on,
}));

export const alertCaseOf = (d: { breakType?: TungstenRestrictedBreak | null }): TungstenAlertCase =>
  d.breakType || "none";

export type TungstenBreakAlertDetails = {
  id: number;
  employeeId: string;
  employeeName: string;
  pseudonym: string | null;
  department: string;
  shiftLabel: string | null;
  clockIn: string;
  firstPunch: TungstenAlertPunch;
  returnPunch: TungstenAlertPunch | null;
  /** Break marked in HRM during the trip; empty when none was marked. */
  breakType?: TungstenRestrictedBreak | null;
};

export function formatAlertTime(iso: string | null | undefined, withSeconds = true): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-US", {
    timeZone: SERVER_TIMEZONE,
    hour: "numeric",
    minute: "2-digit",
    ...(withSeconds ? { second: "2-digit" as const } : {}),
    hour12: true,
  });
}

export function formatAlertDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-US", {
    timeZone: SERVER_TIMEZONE,
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function formatAlertDuration(fromIso: string, toIso: string): string {
  const total = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 1000));
  if (!Number.isFinite(total)) return "—";
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function alertDirectionLabel(direction: TungstenPunchDirection): string {
  if (direction === "exit") return "Exit";
  if (direction === "entry") return "Entry";
  return "Punch";
}

export function buildAlertMessage(d: Omit<TungstenBreakAlertDetails, "id">): {
  title: string;
  body: string;
} {
  const who = `${d.employeeName} (${d.department})`;
  const first = formatAlertTime(d.firstPunch.at);
  if (d.breakType) {
    const label = restrictedBreakLabel(d.breakType);
    const title = `${d.employeeName}: punched on Tungsten while on a ${label} break`;
    const during = `while on a ${label} break in HRM.`;
    if (d.returnPunch) {
      const back = formatAlertTime(d.returnPunch.at);
      const away = formatAlertDuration(d.firstPunch.at, d.returnPunch.at);
      return {
        title,
        body: `${who} exited on Tungsten at ${first} and returned at ${back} (${away} outside) ${during}`,
      };
    }
    if (d.firstPunch.direction === "exit") {
      return { title, body: `${who} exited on Tungsten at ${first} ${during} No return punch yet.` };
    }
    const verb = d.firstPunch.direction === "entry" ? "entered" : "punched";
    return { title, body: `${who} ${verb} on Tungsten at ${first} ${during}` };
  }
  if (d.returnPunch) {
    const back = formatAlertTime(d.returnPunch.at);
    const away = formatAlertDuration(d.firstPunch.at, d.returnPunch.at);
    return {
      title: `${d.employeeName}: outside for ${away} without a break`,
      body: `${who} exited on Tungsten at ${first} and returned at ${back} (${away} outside) while clocked in with no break marked in HRM.`,
    };
  }
  if (d.firstPunch.direction === "exit") {
    return {
      title: `${d.employeeName}: exited without a break`,
      body: `${who} exited on Tungsten at ${first} while clocked in with no break marked in HRM. No return punch yet.`,
    };
  }
  if (d.firstPunch.direction === "entry") {
    return {
      title: `${d.employeeName}: entered without a break`,
      body: `${who} entered on Tungsten at ${first} while clocked in with no break marked in HRM.`,
    };
  }
  return {
    title: `${d.employeeName}: Tungsten punch without a break`,
    body: `${who} punched on Tungsten at ${first} while clocked in with no break marked in HRM.`,
  };
}
