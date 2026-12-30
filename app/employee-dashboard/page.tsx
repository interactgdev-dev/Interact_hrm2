"use client";

import { fetchShellBranding } from "../shell-branding-api";
import DashboardHomeView from "./DashboardHomeView";
import {
  getLastAdminMessage,
  hasUnreadAdminReply,
  loadTicketSeenMap,
  saveTicketSeen,
  type TicketThreadMessage,
} from "../../lib/ticket-thread";
import { parseTicketInstant } from "@/lib/ticket-time";
import { ATTENDANCE_DATA_CHANGED } from "../../lib/ui-sync/breakPrayerDataRefresh";
import type { TicketCategory } from "../../lib/ticket-catalog";
import { resolveEventColor } from "../../lib/event-colors";
import {
  getDateStringInTimeZone,
  getParts,
  SERVER_TIMEZONE,
} from "../../lib/timezone";
import {
  aggregateDayPunches,
  classifyDayAttendance,
  isLatePastHalfDayThreshold,
} from "../../lib/monthly-attendance-status";
import { normalizeAttendanceStatus } from "../../lib/attendance-status";
import { useRouter } from "next/navigation";
import React from "react";
import { sanitizeEmployeeDisplayName } from "@/lib/employee-login-lookup";
import { fetchAccessControlMe } from "@/lib/access-control/me-client-cache";
import { useEmployeeSession } from "./employee-session-context";
import { ClockBreakPrayerWidget } from "../components/ClockBreakPrayer";

type AttendanceRow = {
  id?: number;
  date?: string;
  clock_in?: string | null;
  clock_out?: string | null;
  is_late?: boolean;
  late_minutes?: number;
  gender?: string | null;
  shift_start_time?: string | null;
  shift_end_time?: string | null;
};

type DayChart = {
  label: string;
  dateKey: string;
  hours: number;
  status: "onTime" | "tardy" | "absent" | "pending" | "upcoming";
  lateMinutes: number;
  isToday: boolean;
};

type LeaveBalance = {
  annual: number;
  annualAllowance: number;
  bereavement: number;
  bereavementAllowance: number;
  maternity: number;
  maternityAllowance: number;
  paternity: number;
  paternityAllowance: number;
};

type TicketWidgetRow = {
  id: number;
  ticket_number: string;
  subject: string | null;
  status: string;
  category: TicketCategory;
  ticket_type: string;
  employee_name?: string | null;
  employee_id?: string | null;
  messages?: TicketThreadMessage[];
  requested_at?: string;
  updated_at: string;
  approved_by?: string | null;
  approved_by_name?: string | null;
};

function addDaysToDateKey(dateKey: string, daysToAdd: number) {
  const [yearStr, monthStr, dayStr] = dateKey.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (!year || !month || !day) return dateKey;
  const utc = new Date(Date.UTC(year, month - 1, day + daysToAdd));
  return `${utc.getUTCFullYear()}-${String(utc.getUTCMonth() + 1).padStart(2, "0")}-${String(utc.getUTCDate()).padStart(2, "0")}`;
}

function weekdayIndexKarachi(dateKey: string): number {
  const [y, m, d] = dateKey.split("-").map(Number);
  if (!y || !m || !d) return -1;
  const instant = new Date(Date.UTC(y, m - 1, d, 7, 0, 0));
  const label = new Intl.DateTimeFormat("en-US", {
    timeZone: SERVER_TIMEZONE,
    weekday: "short",
  }).format(instant);
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(label);
}

/** Same rule as admin Monthly Attendance (calendar override, else Mon–Fri UTC). */
function isMonthlyWorkingDay(
  dateKey: string,
  calendarOverrides: Record<string, { status?: string }>
): boolean {
  if (!dateKey) return false;
  const override = calendarOverrides[dateKey];
  if (override) return String(override.status || "").toLowerCase() === "working";
  const [yearStr, monthStr, dayStr] = dateKey.split("-");
  const year = Number(yearStr);
  const monthIndex = Number(monthStr) - 1;
  const day = Number(dayStr);
  if (!year || monthIndex < 0 || !day) return false;
  const date = new Date(Date.UTC(year, monthIndex, day));
  const weekday = date.getUTCDay();
  return weekday !== 0 && weekday !== 6;
}

function toLeaveDateKey(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value.slice(0, 10);
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return getDateStringInTimeZone(value, SERVER_TIMEZONE) || "";
  }
  return String(value).slice(0, 10);
}

/** Mon → Fri of the work week containing anchorKey (Karachi). */
function workWeekMonFriKeys(anchorKey: string): string[] {
  const wd = weekdayIndexKarachi(anchorKey);
  if (wd < 0) return [];
  const daysFromMonday = wd === 0 ? 6 : wd - 1;
  const monday = addDaysToDateKey(anchorKey, -daysFromMonday);
  return Array.from({ length: 5 }, (_, i) => addDaysToDateKey(monday, i));
}

function dayLabelFromKey(dateKey: string) {
  const [y, m, d] = dateKey.split("-").map(Number);
  if (!y || !m || !d) return dateKey;
  const instant = new Date(Date.UTC(y, m - 1, d, 7, 0, 0));
  return new Intl.DateTimeFormat("en-US", {
    timeZone: SERVER_TIMEZONE,
    weekday: "short",
  }).format(instant);
}

function recordDateKey(record: AttendanceRow) {
  if (record.clock_in) {
    const fromClock = getDateStringInTimeZone(record.clock_in, SERVER_TIMEZONE);
    if (fromClock) return fromClock;
  }
  if (record.date) {
    const m = /^\d{4}-\d{2}-\d{2}/.exec(String(record.date));
    if (m) return m[0];
  }
  return "";
}

/** Same as Monthly Attendance: Half Day (late > 3h30m) is NOT a tardy. */
function isTardyAttendance(row?: AttendanceRow | null): boolean {
  if (!row) return false;
  const late = Number(row.late_minutes ?? 0);
  const markedLate = Boolean(row.is_late) || late > 0;
  if (!markedLate) return false;
  if (isLatePastHalfDayThreshold(late)) return false;
  return true;
}

function workHours(record: AttendanceRow): number {
  if (!record.clock_in) return 0;
  const inParts = getParts(record.clock_in, SERVER_TIMEZONE);
  if (!inParts) return 0;
  const start = Date.UTC(
    inParts.year,
    inParts.month - 1,
    inParts.day,
    inParts.hour,
    inParts.minute,
    inParts.second
  );
  let end: number;
  if (record.clock_out) {
    const outParts = getParts(record.clock_out, SERVER_TIMEZONE);
    if (!outParts) return 0;
    end = Date.UTC(
      outParts.year,
      outParts.month - 1,
      outParts.day,
      outParts.hour,
      outParts.minute,
      outParts.second
    );
  } else {
    const nowParts = getParts(new Date(), SERVER_TIMEZONE);
    if (!nowParts) return 0;
    end = Date.UTC(
      nowParts.year,
      nowParts.month - 1,
      nowParts.day,
      nowParts.hour,
      nowParts.minute,
      nowParts.second
    );
  }
  return Math.max(0, (end - start) / 3600000);
}

type DashboardEvent = {
  id: number | string;
  title: string;
  description?: string;
  start_at: string;
  location?: string | null;
  color?: string | null;
  source?: string;
};

function eventDateKey(startAt: string) {
  // Holidays use YYYY-MM-DD or YYYY-MM-DDTHH:mm:ss — prefer the date prefix.
  if (/^\d{4}-\d{2}-\d{2}/.test(startAt)) return startAt.slice(0, 10);
  return getDateStringInTimeZone(startAt, SERVER_TIMEZONE) || "";
}

export default function EmployeeDashboardPage() {
  const router = useRouter();
  const [calendarNow, setCalendarNow] = React.useState(() => new Date());
  const [eventsMonthOffset, setEventsMonthOffset] = React.useState(0);
  const eventsYearRef = React.useRef(new Date().getFullYear());
  const [attendance, setAttendance] = React.useState<AttendanceRow[]>([]);
  const [calendarOverrides, setCalendarOverrides] = React.useState<
    Record<string, { date: string; status?: string }>
  >({});
  const [approvedLeaveKeys, setApprovedLeaveKeys] = React.useState<Set<string>>(
    () => new Set()
  );
  const [leaveBalance, setLeaveBalance] = React.useState<LeaveBalance>({
    annual: 0,
    annualAllowance: 20,
    bereavement: 0,
    bereavementAllowance: 3,
    maternity: 0,
    maternityAllowance: 0,
    paternity: 0,
    paternityAllowance: 0,
  });
  const [events, setEvents] = React.useState<DashboardEvent[]>([]);
  const [holidays, setHolidays] = React.useState<DashboardEvent[]>([]);
  const [widgetHeading, setWidgetHeading] = React.useState("Upcoming Events");
  const [reminders, setReminders] = React.useState<
    Array<{ id: number; message: string }>
  >([]);
  const [tickets, setTickets] = React.useState<TicketWidgetRow[]>([]);
  const [loadingTickets, setLoadingTickets] = React.useState(false);
  const [ticketPulseIds, setTicketPulseIds] = React.useState<number[]>([]);
  const [ticketSeenMap, setTicketSeenMap] = React.useState<Record<number, string>>({});
  const [isHrTicketInbox, setIsHrTicketInbox] = React.useState(false);
  const [inboxTickets, setInboxTickets] = React.useState<TicketWidgetRow[]>([]);
  const ticketsRef = React.useRef<TicketWidgetRow[]>([]);
  const ticketTimerRef = React.useRef<number | null>(null);
  // Same name as Welcome Back (layout session) — never a separate local email cache
  const {
    employeeId,
    employeeName,
    setEmployeeId,
    setEmployeeName,
  } = useEmployeeSession();
  const [profilePhoto, setProfilePhoto] = React.useState<string | null>(null);
  const [profileContact, setProfileContact] = React.useState<{
    email: string;
    phone: string;
    location: string;
  }>({ email: "", phone: "", location: "" });

  const todayParts = React.useMemo(() => {
    const parts = getParts(calendarNow, SERVER_TIMEZONE);
    if (parts) return parts;
    const fallback = calendarNow;
    return {
      year: fallback.getFullYear(),
      month: fallback.getMonth() + 1,
      day: fallback.getDate(),
      hour: fallback.getHours(),
      minute: fallback.getMinutes(),
      second: fallback.getSeconds(),
    };
  }, [calendarNow]);

  const todayKey = React.useMemo(
    () => getDateStringInTimeZone(calendarNow, SERVER_TIMEZONE),
    [calendarNow]
  );

  React.useEffect(() => {
    const syncNow = () => setCalendarNow(new Date());
    const interval = setInterval(syncNow, 30000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") syncNow();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", syncNow);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", syncNow);
    };
  }, []);

  React.useLayoutEffect(() => {
    // Prefer layout session; only seed from storage when layout has not resolved yet
    const empId =
      localStorage.getItem("employeeId") || localStorage.getItem("loginId") || "";
    if (empId && /^\d+$/.test(empId)) setEmployeeId(empId);
    const cached = sanitizeEmployeeDisplayName(
      localStorage.getItem("employeeName"),
      "",
    );
    if (cached) setEmployeeName(cached);
    if (empId) setTicketSeenMap(loadTicketSeenMap(empId));
  }, [setEmployeeId, setEmployeeName]);

  // Identity comes from layout EmployeeSessionProvider — no duplicate /hrm_employees.

  React.useEffect(() => {
    if (!employeeId) return;
    let cancelled = false;
    let idleId: number | undefined;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      void Promise.all([
        fetch(`/api/employee_contacts?employeeId=${encodeURIComponent(employeeId)}`, {
          cache: "no-store",
        }).then((r) => r.json()),
        fetchShellBranding().catch(() => null),
      ]).then(([contactData, branding]) => {
        if (cancelled) return;
        const c = contactData?.success ? contactData.contact : null;
        const city = [c?.city, c?.country].filter(Boolean).join(", ");
        setProfileContact({
          email: c?.email_work || c?.email_other || "",
          phone: c?.phone_mobile || c?.phone_work || c?.phone_home || "",
          location: city || "—",
        });
        if (branding?.employeeAvatars?.[employeeId]) {
          setProfilePhoto(branding.employeeAvatars[employeeId]);
        }
      });
    };
    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      idleId = window.requestIdleCallback(load, { timeout: 2500 });
    } else {
      timeoutId = setTimeout(load, 700);
    }
    return () => {
      cancelled = true;
      if (idleId !== undefined && typeof window !== "undefined" && "cancelIdleCallback" in window) {
        window.cancelIdleCallback(idleId);
      }
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [employeeId]);

  const fetchTickets = React.useCallback(async (opts?: { silent?: boolean }) => {
    if (!employeeId) return;
    try {
      if (!opts?.silent) setLoadingTickets(true);
      const res = await fetch(
        `/api/employee-tickets?employeeId=${encodeURIComponent(employeeId)}&limit=20&ts=${Date.now()}`,
        { cache: "no-store" }
      );
      const data = await res.json();
      if (data?.success) {
        const next: TicketWidgetRow[] = data.tickets || [];
        const prev = ticketsRef.current;
        const pulseIds: number[] = [];
        next.forEach((t) => {
          if (t.ticket_type === "leave") return;
          const lastAdmin = getLastAdminMessage(t.messages ?? []);
          const prevTicket = prev.find((p) => p.id === t.id);
          const prevAdmin = prevTicket ? getLastAdminMessage(prevTicket.messages ?? []) : null;
          if (lastAdmin && (!prevAdmin || prevAdmin.id !== lastAdmin.id)) {
            pulseIds.push(t.id);
          }
        });
        setTickets(next);
        ticketsRef.current = next;
        if (pulseIds.length) {
          setTicketPulseIds(pulseIds);
          if (ticketTimerRef.current) window.clearTimeout(ticketTimerRef.current);
          ticketTimerRef.current = window.setTimeout(() => setTicketPulseIds([]), 3500);
        }
      }
    } catch (err) {
      console.error("tickets fetch", err);
    } finally {
      if (!opts?.silent) setLoadingTickets(false);
    }
  }, [employeeId]);

  const fetchHrInboxTickets = React.useCallback(async () => {
    if (!employeeId || !isHrTicketInbox) return;
    try {
      const params = new URLSearchParams({
        status: "open",
        limit: "30",
        inbox: "hr",
        viewerId: employeeId,
        ts: String(Date.now()),
      });
      const res = await fetch(`/api/employee-tickets?${params}`, {
        cache: "no-store",
        headers: {
          "x-employee-id": employeeId,
          "x-hrm-employee-id": employeeId,
        },
      });
      const data = await res.json();
      if (data?.success) {
        setInboxTickets(Array.isArray(data.tickets) ? data.tickets : []);
      }
    } catch (err) {
      console.error("hr inbox tickets fetch", err);
    }
  }, [employeeId, isHrTicketInbox]);

  React.useEffect(() => {
    if (!employeeId || !/^\d+$/.test(employeeId)) {
      setIsHrTicketInbox(false);
      return;
    }
    let cancelled = false;
    fetchAccessControlMe(employeeId)
      .then((data) => {
        if (cancelled || !data?.success) return;
        const perms = Array.isArray(data.permissions) ? data.permissions : [];
        setIsHrTicketInbox(perms.includes("ops.tickets.view"));
      })
      .catch(() => {
        if (!cancelled) setIsHrTicketInbox(false);
      });
    return () => {
      cancelled = true;
    };
  }, [employeeId]);

  React.useEffect(() => {
    if (!isHrTicketInbox) {
      setInboxTickets([]);
      return;
    }
    void fetchHrInboxTickets();
    const id = window.setInterval(() => void fetchHrInboxTickets(), 60_000);
    return () => window.clearInterval(id);
  }, [isHrTicketInbox, fetchHrInboxTickets]);

  const openTicketPage = React.useCallback(
    (ticket?: TicketWidgetRow) => {
      if (ticket && ticket.ticket_type !== "leave") {
        const lastAdmin = getLastAdminMessage(ticket.messages ?? []);
        if (lastAdmin && employeeId) {
          saveTicketSeen(employeeId, ticket.id, lastAdmin.id);
          setTicketSeenMap((prev) => ({ ...prev, [ticket.id]: lastAdmin.id }));
        }
      }
      // Always open My tickets page (full list + replies) — do not auto-open a modal
      router.push("/employee-dashboard/generate-ticket");
    },
    [employeeId, router]
  );

  const fetchAttendance = React.useCallback(async () => {
    if (!employeeId) return;
    try {
      const today = getDateStringInTimeZone(new Date(), SERVER_TIMEZONE);
      const monthStart = `${today.slice(0, 7)}-01`;
      const weekMonday = workWeekMonFriKeys(today)[0] ?? monthStart;
      const fromDate = monthStart < weekMonday ? monthStart : weekMonday;
      const eid = encodeURIComponent(employeeId);
      const [rangeRes, openRes] = await Promise.all([
        fetch(
          `/api/attendance?employeeId=${eid}&fromDate=${fromDate}&toDate=${today}&ts=${Date.now()}`,
          { cache: "no-store" }
        ),
        fetch(
          `/api/attendance?employeeId=${eid}&openOnly=1&summary=1&ts=${Date.now()}`,
          { cache: "no-store" }
        ),
      ]);
      const rangeData = await rangeRes.json();
      const openData = await openRes.json();
      if (!rangeData.success) return;

      const byId = new Map<number, AttendanceRow>();
      for (const row of (rangeData.attendance || []) as AttendanceRow[]) {
        if (row?.id != null) byId.set(Number(row.id), row);
      }
      if (openData.success && Array.isArray(openData.attendance)) {
        for (const row of openData.attendance as AttendanceRow[]) {
          if (row?.id != null) byId.set(Number(row.id), row);
        }
      }
      setAttendance(Array.from(byId.values()));
    } catch (err) {
      console.error("attendance fetch", err);
    }
  }, [employeeId]);

  const fetchMonthAbsentContext = React.useCallback(async () => {
    if (!employeeId) return;
    const today = getDateStringInTimeZone(new Date(), SERVER_TIMEZONE);
    const month = today.slice(0, 7);
    const monthStart = `${month}-01`;
    try {
      const [calRes, leaveRes] = await Promise.all([
        fetch(`/api/calendar?month=${encodeURIComponent(month)}`, { cache: "no-store" }),
        fetch(
          `/api/leaves?employees=${encodeURIComponent(employeeId)}&status=approved&fromDate=${monthStart}&toDate=${today}&dateMatch=overlap`,
          { cache: "no-store" }
        ),
      ]);
      const calData = await calRes.json().catch(() => null);
      const leaveData = await leaveRes.json().catch(() => null);

      if (calData?.success) {
        const map: Record<string, { date: string; status?: string }> = {};
        (calData.days || []).forEach((d: { date: string; status?: string }) => {
          if (d?.date) map[d.date] = d;
        });
        setCalendarOverrides(map);
      }

      const keys = new Set<string>();
      if (leaveData?.success && Array.isArray(leaveData.leaves)) {
        for (const leave of leaveData.leaves) {
          const start = toLeaveDateKey(leave.start_date);
          const end = toLeaveDateKey(leave.end_date) || start;
          if (!start) continue;
          // Start inside this month so long leaves from earlier months still count.
          let cursor = start < monthStart ? monthStart : start;
          for (let i = 0; i < 62; i++) {
            if (cursor >= monthStart && cursor <= today) keys.add(cursor);
            if (cursor >= end) break;
            cursor = addDaysToDateKey(cursor, 1);
          }
        }
      }
      setApprovedLeaveKeys(keys);
    } catch (err) {
      console.error("month absent context fetch", err);
    }
  }, [employeeId]);

  const fetchLeaveBalance = React.useCallback(async () => {
    if (!employeeId) return;
    try {
      const res = await fetch(
        `/api/leave-balance?employee_id=${employeeId}&ts=${Date.now()}`,
        { cache: "no-store" }
      );
      const data = await res.json();
      if (data.success) {
        setLeaveBalance({
          annual: data.annualBalance ?? 0,
          annualAllowance: data.annualAllowance ?? 20,
          bereavement: data.bereavementBalance ?? 0,
          bereavementAllowance: data.bereavementAllowance ?? 3,
          maternity: data.maternityBalance ?? 0,
          maternityAllowance: data.maternityAllowance ?? 0,
          paternity: data.paternityBalance ?? 0,
          paternityAllowance: data.paternityAllowance ?? 0,
        });
      }
    } catch (err) {
      console.error("leave balance fetch", err);
    }
  }, [employeeId]);

  const fetchEvents = React.useCallback(async (year?: number) => {
    try {
      const y = year ?? new Date().getFullYear();
      const res = await fetch(`/api/events?year=${y}`, { cache: "no-store" });
      const data = await res.json();
      if (data?.success) {
        setEvents(data.events || []);
        setHolidays(
          (data.holidays || []).map((h: DashboardEvent) => ({
            ...h,
            source: h.source || "us_holiday",
          }))
        );
        if (data.widgetHeading) setWidgetHeading(data.widgetHeading);
      }
    } catch (err) {
      console.error("events fetch", err);
    }
  }, []);

  const fetchReminders = React.useCallback(async () => {
    try {
      const res = await fetch("/api/reminders", { cache: "no-store" });
      const data = await res.json();
      if (data?.success) setReminders(data.reminders || []);
    } catch (err) {
      console.error("reminders fetch", err);
    }
  }, []);

  React.useEffect(() => {
    if (!employeeId) return;
    // Attendance first for Hours today / week pulse — everything else waits for idle.
    void fetchAttendance();
    const runSecondary = () => {
      void fetchMonthAbsentContext();
      void fetchLeaveBalance();
      void fetchTickets();
      void fetchReminders();
    };
    let idleId: number | undefined;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      idleId = window.requestIdleCallback(runSecondary, { timeout: 2200 });
    } else {
      timeoutId = setTimeout(runSecondary, 250);
    }
    return () => {
      if (idleId !== undefined && typeof window !== "undefined" && "cancelIdleCallback" in window) {
        window.cancelIdleCallback(idleId);
      }
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [
    employeeId,
    fetchAttendance,
    fetchMonthAbsentContext,
    fetchLeaveBalance,
    fetchTickets,
    fetchReminders,
  ]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    let cancelled = false;
    let ws: WebSocket | null = null;
    const connect = () => {
      if (cancelled) return;
      const protocol = window.location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${protocol}://${window.location.host}/api/ws`);
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data.toString());
          if (msg?.type === "events_updated") fetchEvents(eventsYearRef.current);
          if (msg?.type === "reminders_updated") fetchReminders();
          if (msg?.type === "leave_update") {
            fetchLeaveBalance();
            void fetchMonthAbsentContext();
          }
          if (msg?.type === "ticket_update" || msg?.type === "ticket_created") {
            void fetchTickets({ silent: true });
          }
        } catch {
          /* ignore */
        }
      };
    };
    let idleId: number | undefined;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    if ("requestIdleCallback" in window) {
      idleId = window.requestIdleCallback(connect, { timeout: 2500 });
    } else {
      timeoutId = setTimeout(connect, 200);
    }
    return () => {
      cancelled = true;
      if (idleId !== undefined && "cancelIdleCallback" in window) {
        window.cancelIdleCallback(idleId);
      }
      if (timeoutId) clearTimeout(timeoutId);
      ws?.close();
    };
  }, [fetchEvents, fetchReminders, fetchLeaveBalance, fetchMonthAbsentContext, fetchTickets]);

  React.useEffect(() => {
    const onAttendance = () => {
      fetchAttendance();
    };
    window.addEventListener(ATTENDANCE_DATA_CHANGED, onAttendance);
    return () =>
      window.removeEventListener(ATTENDANCE_DATA_CHANGED, onAttendance);
  }, [fetchAttendance]);

  const attendanceByDate = React.useMemo(() => {
    const map = new Map<string, AttendanceRow>();
    attendance.forEach((row) => {
      const key = recordDateKey(row);
      if (!key) return;
      const existing = map.get(key);
      if (!existing || workHours(row) > workHours(existing)) map.set(key, row);
    });
    return map;
  }, [attendance]);

  const weekDayKeys = React.useMemo(() => workWeekMonFriKeys(todayKey), [todayKey]);

  const todayRecord = attendanceByDate.get(todayKey);
  /** Any open session (including prior days) — matches clock-in API guard */
  const openAttendance = React.useMemo(() => {
    const open = attendance.filter(
      (row) => row.clock_in && (row.clock_out == null || row.clock_out === "")
    );
    if (open.length === 0) return null;
    open.sort((a, b) => {
      const ta = a.clock_in ? new Date(a.clock_in).getTime() : 0;
      const tb = b.clock_in ? new Date(b.clock_in).getTime() : 0;
      return tb - ta;
    });
    return open[0];
  }, [attendance]);

  const activeSession = openAttendance ?? todayRecord ?? null;
  const isClockedIn = Boolean(openAttendance);

  // Tick while clocked in so hours stay live — 5s avoids freezing the whole dashboard every second
  const [liveTick, setLiveTick] = React.useState(0);
  React.useEffect(() => {
    if (!isClockedIn) return;
    const id = setInterval(() => setLiveTick((n) => n + 1), 5000);
    return () => clearInterval(id);
  }, [isClockedIn]);

  const weekChart: DayChart[] = React.useMemo(() => {
    return weekDayKeys.map((key) => {
      const isToday = key === todayKey;
      if (key > todayKey) {
        return {
          label: dayLabelFromKey(key),
          dateKey: key,
          hours: 0,
          status: "upcoming" as const,
          lateMinutes: 0,
          isToday,
        };
      }
      const record = attendanceByDate.get(key);
      if (!record?.clock_in) {
        const status = isToday ? ("pending" as const) : ("absent" as const);
        return {
          label: dayLabelFromKey(key),
          dateKey: key,
          hours: 0,
          status,
          lateMinutes: 0,
          isToday,
        };
      }
      const hours = workHours(record);
      const status = isTardyAttendance(record)
        ? ("tardy" as const)
        : ("onTime" as const);
      return {
        label: dayLabelFromKey(key),
        dateKey: key,
        hours,
        status,
        lateMinutes: isTardyAttendance(record) ? record.late_minutes || 0 : 0,
        isToday,
      };
    });
  }, [weekDayKeys, attendanceByDate, todayKey, liveTick]);

  const maxChartHours = Math.max(8, ...weekChart.map((d) => d.hours), 1);

  const todayHours = React.useMemo(() => {
    return activeSession ? workHours(activeSession) : 0;
  }, [activeSession, liveTick]);
  const todayStatus = !activeSession?.clock_in
    ? "Not clocked in"
    : isTardyAttendance(activeSession)
      ? `Late · ${activeSession.late_minutes || 0}m`
      : "On time";

  const monthStart = `${todayParts.year}-${String(todayParts.month).padStart(2, "0")}-01`;

  const attendanceRecordsByDate = React.useMemo(() => {
    const map = new Map<string, AttendanceRow[]>();
    attendance.forEach((row) => {
      const key = recordDateKey(row);
      if (!key) return;
      const list = map.get(key);
      if (list) list.push(row);
      else map.set(key, [row]);
    });
    return map;
  }, [attendance]);

  /** Match Monthly Attendance: only status "Tardy" — Half Day / Absent excluded. */
  const monthTardies = React.useMemo(() => {
    let count = 0;
    const y = todayParts.year;
    const m = todayParts.month;
    for (let d = 1; d <= todayParts.day; d++) {
      const key = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      if (key < monthStart || key > todayKey) continue;
      const dayRecords = attendanceRecordsByDate.get(key) || [];
      if (!dayRecords.length) continue;
      const { clockIn, clockOut, record } = aggregateDayPunches(dayRecords);
      if (!clockIn) continue;
      const dayStatus = classifyDayAttendance({
        dateKey: key,
        clockIn,
        clockOut,
        shiftStart: record?.shift_start_time ?? null,
        shiftEnd: record?.shift_end_time ?? null,
        gender: record?.gender ?? null,
      });
      if (normalizeAttendanceStatus(dayStatus.statusLabel) === "Tardy") count++;
    }
    return count;
  }, [
    attendanceRecordsByDate,
    monthStart,
    todayKey,
    todayParts.year,
    todayParts.month,
    todayParts.day,
    liveTick,
  ]);

  const monthAttendanceStats = React.useMemo(() => {
    let present = 0;
    let absent = 0;
    const y = todayParts.year;
    const m = todayParts.month;

    for (let d = 1; d <= todayParts.day; d++) {
      const key = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      if (!isMonthlyWorkingDay(key, calendarOverrides)) continue;
      if (approvedLeaveKeys.has(key)) continue;

      const dayRecords = attendanceRecordsByDate.get(key) || [];
      const isPast = key < todayKey;
      const isToday = key === todayKey;

      // Future days never count. Today: present only if punched; never absent yet.
      if (!isPast && !isToday) continue;

      if (dayRecords.length === 0) {
        if (isPast) absent++;
        continue;
      }

      const { clockIn, clockOut, record } = aggregateDayPunches(dayRecords);
      if (!clockIn) {
        if (isPast) absent++;
        continue;
      }

      const dayStatus = classifyDayAttendance({
        dateKey: key,
        clockIn,
        clockOut,
        shiftStart: record?.shift_start_time ?? null,
        shiftEnd: record?.shift_end_time ?? null,
        gender: record?.gender ?? null,
      });
      const status = normalizeAttendanceStatus(dayStatus.statusLabel);

      if (status === "Absent") {
        if (isPast) absent++;
      } else {
        present++;
      }
    }

    const total = present + absent;
    const pct = total > 0 ? Math.round((present / total) * 100) : 0;
    return { present, absent, pct };
  }, [
    attendanceRecordsByDate,
    calendarOverrides,
    approvedLeaveKeys,
    todayParts.year,
    todayParts.month,
    todayParts.day,
    todayKey,
    liveTick,
  ]);

  const clockedInLabel = React.useMemo(() => {
    if (!activeSession?.clock_in) return "Not clocked in yet";
    const parts = getParts(activeSession.clock_in, SERVER_TIMEZONE);
    if (!parts) return "Clocked in";
    const h12 = parts.hour % 12 || 12;
    const ampm = parts.hour >= 12 ? "PM" : "AM";
    const time = `${String(h12).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")} ${ampm}`;
    const sessionKey = recordDateKey(activeSession);
    if (sessionKey && sessionKey !== todayKey) {
      return `Open session since ${sessionKey} · ${time}`;
    }
    return `Clocked In: ${time}`;
  }, [activeSession, todayKey]);

  const newReplyCount = React.useMemo(
    () =>
      tickets.filter(
        (t) =>
          t.ticket_type !== "leave" &&
          hasUnreadAdminReply(t.id, t.messages, ticketSeenMap)
      ).length,
    [tickets, ticketSeenMap]
  );

  const ticketWidgetItems = React.useMemo(() => {
    return [...tickets]
      .filter((t) => {
        if (t.ticket_type === "leave") {
          const open = !["resolved", "rejected", "closed"].includes(t.status);
          return open;
        }
        const unread = hasUnreadAdminReply(t.id, t.messages, ticketSeenMap);
        const open = !["resolved", "rejected", "closed"].includes(t.status);
        const hasAdminReply = Boolean(getLastAdminMessage(t.messages ?? []));
        return unread || (open && hasAdminReply) || (open && t.status === "pending");
      })
      .sort((a, b) => {
        const aUnread =
          a.ticket_type !== "leave" && hasUnreadAdminReply(a.id, a.messages, ticketSeenMap)
            ? 1
            : 0;
        const bUnread =
          b.ticket_type !== "leave" && hasUnreadAdminReply(b.id, b.messages, ticketSeenMap)
            ? 1
            : 0;
        if (bUnread !== aUnread) return bUnread - aUnread;
        const aMs =
          parseTicketInstant(a.requested_at)?.getTime() ||
          parseTicketInstant(a.updated_at)?.getTime() ||
          0;
        const bMs =
          parseTicketInstant(b.requested_at)?.getTime() ||
          parseTicketInstant(b.updated_at)?.getTime() ||
          0;
        if (bMs !== aMs) return bMs - aMs;
        return b.id - a.id;
      })
      .slice(0, 1);
  }, [tickets, ticketSeenMap]);

  const inboxTicketItems = React.useMemo(() => {
    return [...inboxTickets]
      .sort((a, b) => {
        const aMs =
          parseTicketInstant(a.requested_at)?.getTime() ||
          parseTicketInstant(a.updated_at)?.getTime() ||
          0;
        const bMs =
          parseTicketInstant(b.requested_at)?.getTime() ||
          parseTicketInstant(b.updated_at)?.getTime() ||
          0;
        if (bMs !== aMs) return bMs - aMs;
        return b.id - a.id;
      })
      .slice(0, 5);
  }, [inboxTickets]);

  const inboxPendingCount = inboxTickets.length;

  const weekStats = React.useMemo(() => {
    let onTime = 0;
    let late = 0;
    let absent = 0;
    let totalHours = 0;
    let present = 0;
    weekChart.forEach((d) => {
      if (d.status === "upcoming") return;
      if (d.status === "onTime") {
        onTime++;
        totalHours += d.hours;
        present++;
      } else if (d.status === "tardy") {
        late++;
        totalHours += d.hours;
        present++;
      } else if (d.status === "absent") {
        absent++;
      }
    });
    const weekScore =
      weekChart.length === 0
        ? 0
        : Math.round(((onTime * 100 + late * 40) / weekChart.length));
    const avgHours = present > 0 ? totalHours / present : 0;
    return { onTime, late, absent, weekScore, avgHours };
  }, [weekChart]);

  const allCalendarEvents = React.useMemo(() => {
    const merged: DashboardEvent[] = [
      ...events.map((ev) => ({ ...ev, source: ev.source || "company" })),
      ...holidays,
    ];
    return merged.sort((a, b) => String(a.start_at).localeCompare(String(b.start_at)));
  }, [events, holidays]);

  const eventsCal = React.useMemo(() => {
    const base = new Date(Date.UTC(todayParts.year, todayParts.month - 1 + eventsMonthOffset, 1, 12, 0, 0));
    const year = base.getUTCFullYear();
    const month = base.getUTCMonth() + 1;
    const monthLabel = new Intl.DateTimeFormat(undefined, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(base);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const leading = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    const byDay = new Map<number, { title: string; color: string; id: string | number }[]>();
    allCalendarEvents.forEach((ev, i) => {
      const key = eventDateKey(ev.start_at);
      if (!key) return;
      const [y, m, d] = key.split("-").map(Number);
      if (y !== year || m !== month) return;
      const list = byDay.get(d) || [];
      list.push({
        id: ev.id,
        title: ev.title || "Event",
        color: resolveEventColor(ev, i),
      });
      byDay.set(d, list);
    });
    const slots = Array.from({ length: leading + daysInMonth }, (_, idx) => {
      if (idx < leading) return null;
      const day = idx - leading + 1;
      const dateKey = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const isTardy = isTardyAttendance(attendanceByDate.get(dateKey));
      return { day, tags: byDay.get(day) || [], isTardy };
    });
    return { year, month, monthLabel, slots };
  }, [todayParts.year, todayParts.month, eventsMonthOffset, allCalendarEvents, attendanceByDate]);

  /** Real upcoming events for the home widget (no placeholder filler). */
  const upcomingEvents = React.useMemo(() => {
    const keyToday = `${todayParts.year}-${String(todayParts.month).padStart(2, "0")}-${String(todayParts.day).padStart(2, "0")}`;
    return allCalendarEvents
      .filter((ev) => {
        const key = eventDateKey(ev.start_at);
        return key && key >= keyToday;
      })
      .slice(0, 4)
      .map((ev, i) => ({
        id: ev.id,
        title: ev.title || "Event",
        start_at: String(ev.start_at || ""),
        color: resolveEventColor(ev, i),
        source: ev.source || undefined,
      }));
  }, [allCalendarEvents, todayParts]);

  const todayLabel = React.useMemo(() => {
    return new Intl.DateTimeFormat("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
      timeZone: SERVER_TIMEZONE,
    }).format(calendarNow);
  }, [calendarNow]);

  React.useEffect(() => {
    eventsYearRef.current = eventsCal.year;
    let idleId: number | undefined;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      void fetchEvents(eventsCal.year);
    };
    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      idleId = window.requestIdleCallback(load, { timeout: 2000 });
    } else {
      timeoutId = setTimeout(load, 100);
    }
    return () => {
      if (idleId !== undefined && typeof window !== "undefined" && "cancelIdleCallback" in window) {
        window.cancelIdleCallback(idleId);
      }
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [eventsCal.year, fetchEvents]);

  const todayClock =
    employeeId && /^\d+$/.test(employeeId) ? (
      <ClockBreakPrayerWidget
        key="emp-clock-widget"
        employeeId={employeeId}
        employeeName={employeeName || "Employee"}
        variant="todayStatus"
      />
    ) : null;

  return (
    <DashboardHomeView
      employeeId={employeeId}
      employeeName={employeeName}
      profilePhoto={profilePhoto}
      onAvatarUpdated={(url) => setProfilePhoto(url)}
      profileContact={profileContact}
      clockedInLabel={clockedInLabel}
      todayStatus={todayStatus}
      todayHours={todayHours}
      sessionClockIn={activeSession?.clock_in ?? null}
      sessionClockOut={openAttendance ? null : activeSession?.clock_out ?? null}
      shiftStart={activeSession?.shift_start_time ?? todayRecord?.shift_start_time ?? null}
      shiftEnd={activeSession?.shift_end_time ?? todayRecord?.shift_end_time ?? null}
      greetingHour={todayParts.hour}
      todayLabel={todayLabel}
      monthAttendanceStats={monthAttendanceStats}
      monthTardies={monthTardies}
      leaveBalance={leaveBalance}
      weekChart={weekChart}
      weekStats={weekStats}
      maxChartHours={maxChartHours}
      upcomingEvents={upcomingEvents}
      reminders={reminders}
      ticketWidgetItems={ticketWidgetItems}
      ticketSeenMap={ticketSeenMap}
      newReplyCount={newReplyCount}
      openTicketPage={openTicketPage}
      isHrTicketInbox={isHrTicketInbox}
      inboxTicketItems={inboxTicketItems}
      inboxPendingCount={inboxPendingCount}
      openTicketInbox={() => router.push("/employee-dashboard/tickets")}
      onNavigate={(path) => router.push(path)}
      todayClock={todayClock}
    />
  );
}