import {
  AUTO_PRESENCE_GRACE_MS,
  AUTO_PRESENCE_POPUP_MS,
  computeShiftEndEpochMs,
  computeShiftStartEpochMs,
  type ShiftAssignmentTiming,
} from "./shift-timing";
import { getDateStringInTimeZone, SERVER_TIMEZONE } from "./timezone";
import { addDaysToDateKey } from "./tungsten-punch-pairing";
import type { TungstenPunchDirection, TungstenRestrictedBreak } from "./tungsten-break-alert-shared";

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

/** Device and server clocks can drift, and people mark breaks a moment early or late. */
export const BREAK_GRACE_MS = 2 * MIN;
/** Repeated reads in the same direction within this window count once. */
export const REPEAT_PUNCH_MS = MIN;
/** First entry this soon after clock-in (with none before it) is the arrival punch. */
export const ARRIVAL_WINDOW_MS = 15 * MIN;
/** An unpaired exit this close to shift end is treated as going home. */
export const EARLY_LEAVE_MS = 15 * MIN;
/** Longer gaps between an exit and the next entry are not one trip. */
export const MAX_TRIP_MS = 6 * HOUR;
/** How far from a lone punch an alerting break is still named in the alert. */
const LONE_PUNCH_BREAK_MS = 15 * MIN;
const PRIOR_PUNCH_LOOKBACK_MS = 4 * HOUR;
const EARLY_ARRIVAL_MS = 3 * HOUR;
const NO_SHIFT_SESSION_MS = 8 * HOUR;
const NO_SHIFT_MAX_MS = 14 * HOUR;

export type RulePunch = {
  atMs: number;
  reader: string;
  direction: TungstenPunchDirection;
};

/** `restricted` marks a break with alerts on; without it the break excuses the trip. */
export type RuleBreak = { startMs: number; endMs: number | null; restricted?: TungstenRestrictedBreak };

export type RuleSession = {
  clockInMs: number;
  clockOutMs: number | null;
  autoClockOut: boolean;
  lastAckMs: number | null;
  nextClockInMs: number | null;
  shift: ShiftAssignmentTiming | null;
  /** Approved leave on this day: an unpaired exit is expected. */
  onLeave?: boolean;
};

export type RuleTrip = {
  first: RulePunch;
  back: RulePunch | null;
  status: "alert" | "covered" | "pending";
  breakType: TungstenRestrictedBreak | null;
};

/**
 * All four office readers are named "*-In". Observed traffic: 1 and 3 are entry,
 * 2 and 4 are exit. Override with TUNGSTEN_ENTRY_READERS / TUNGSTEN_EXIT_READERS.
 */
function readerSet(raw: string | undefined, fallback: string): Set<string> {
  return new Set(
    (raw || fallback)
      .split(",")
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function punchDirection(reader: string): TungstenPunchDirection {
  const r = String(reader || "").trim().toLowerCase();
  if (!r) return "unknown";
  const num = /^(\d+)\s*[-_ ]/.exec(r)?.[1] || "";
  const entry = readerSet(process.env.TUNGSTEN_ENTRY_READERS, "1,3");
  const exit = readerSet(process.env.TUNGSTEN_EXIT_READERS, "2,4");
  if (entry.has(r)) return "entry";
  if (exit.has(r)) return "exit";
  if (/(^|[^a-z])(out|exit)([^a-z]|$)/.test(r)) return "exit";
  if (/(^|[^a-z])(entry|entrance)([^a-z]|$)/.test(r)) return "entry";
  if (num && entry.has(num)) return "entry";
  if (num && exit.has(num)) return "exit";
  return "unknown";
}

export function isRealPunchEvent(eventName: unknown): boolean {
  const e = String(eventName ?? "").trim().toLowerCase();
  if (!e) return true;
  if (/unregistered|denied|disabled|invalid|fail|expired|illegal|forbidden|interval too short|duress|superuser|remote/.test(e)) {
    return false;
  }
  return /verify|open|punch|check/.test(e);
}

export function collapseRepeatedPunches(punches: RulePunch[]): RulePunch[] {
  const sorted = [...punches].sort((a, b) => a.atMs - b.atMs);
  const out: RulePunch[] = [];
  let lastMs = 0;
  for (const p of sorted) {
    const prev = out[out.length - 1];
    if (prev && prev.direction === p.direction && p.atMs - lastMs <= REPEAT_PUNCH_MS) {
      lastMs = p.atMs;
      continue;
    }
    out.push(p);
    lastMs = p.atMs;
  }
  return out;
}

/** Shift occurrence this clock-in belongs to (handles overnight and early arrival). */
export function resolveSessionShift(
  shift: ShiftAssignmentTiming | null,
  clockInMs: number,
): { startMs: number; endMs: number } | null {
  if (!shift) return null;
  const day = getDateStringInTimeZone(clockInMs, SERVER_TIMEZONE);
  for (const offset of [-1, 0, 1]) {
    const key = addDaysToDateKey(day, offset);
    const startMs = computeShiftStartEpochMs(shift, key);
    const endMs = computeShiftEndEpochMs(shift, key);
    if (startMs == null || endMs == null) continue;
    if (clockInMs >= startMs - EARLY_ARRIVAL_MS && clockInMs < endMs) {
      return { startMs, endMs };
    }
  }
  return null;
}

/** Day the session belongs to, for leave lookups. */
export function sessionDayKey(shift: ShiftAssignmentTiming | null, clockInMs: number): string {
  const occ = resolveSessionShift(shift, clockInMs);
  return getDateStringInTimeZone(occ ? occ.startMs : clockInMs, SERVER_TIMEZONE);
}

export function sessionBounds(s: RuleSession): { endMs: number; leaveFromMs: number } {
  const occ = resolveSessionShift(s.shift, s.clockInMs);
  // Without a known shift end, any unpaired exit may be the trip home.
  const leaveFromMs = occ && !s.onLeave ? occ.endMs - EARLY_LEAVE_MS : s.clockInMs;

  let deadline = s.shift
    ? Math.max(
        (occ ? occ.endMs : s.clockInMs) + AUTO_PRESENCE_GRACE_MS,
        s.lastAckMs != null ? s.lastAckMs + AUTO_PRESENCE_GRACE_MS : 0,
      )
    : s.clockInMs + NO_SHIFT_SESSION_MS;
  deadline += AUTO_PRESENCE_POPUP_MS;

  // Sessions left open into the next day must not absorb the next arrival.
  // The presence ack is cleared on clock-out, so allow extra room for overtime.
  const cap = s.shift ? deadline + AUTO_PRESENCE_GRACE_MS : s.clockInMs + NO_SHIFT_MAX_MS;
  let endMs: number;
  if (s.clockOutMs == null) endMs = s.shift ? deadline : cap;
  else if (s.autoClockOut) endMs = Math.min(Math.max(s.clockOutMs, deadline), cap);
  else endMs = Math.min(s.clockOutMs - 1, cap);
  if (s.nextClockInMs != null) endMs = Math.min(endMs, s.nextClockInMs - 1);
  return { endMs, leaveFromMs };
}

export function evaluateSessionTrips(
  session: RuleSession,
  punches: RulePunch[],
  breaks: RuleBreak[],
  nowMs: number,
  alertWithoutBreak = true,
): RuleTrip[] {
  const { endMs, leaveFromMs } = sessionBounds(session);
  const all = collapseRepeatedPunches(punches);
  const before = all.filter(
    (p) => p.atMs <= session.clockInMs && p.atMs >= session.clockInMs - PRIOR_PUNCH_LOOKBACK_MS,
  );
  let inSession = all.filter((p) => p.atMs > session.clockInMs && p.atMs <= endMs);

  const lead = inSession[0];
  if (lead?.direction === "entry") {
    const gap = lead.atMs - session.clockInMs;
    const wasInside = before.length > 0 && before[before.length - 1].direction !== "exit";
    const occ = resolveSessionShift(session.shift, session.clockInMs);
    const arrivalEnd = Math.max(session.clockInMs, occ?.startMs ?? 0) + ARRIVAL_WINDOW_MS;
    if (gap <= BREAK_GRACE_MS || (!wasInside && lead.atMs <= arrivalEnd)) {
      inSession = inSession.slice(1);
    }
  }

  // A break left open from before clock-in still blocks new breaks in HRM.
  const spans = breaks
    .filter(
      (b) =>
        b.startMs <= endMs + BREAK_GRACE_MS &&
        (b.startMs >= session.clockInMs - BREAK_GRACE_MS ||
          b.endMs == null ||
          b.endMs > session.clockInMs),
    )
    .map((b) => {
      // Auto clock-out can close a break before it started; treat that as still open.
      const end = b.endMs == null || b.endMs < b.startMs ? Math.max(endMs, b.startMs) : b.endMs;
      return {
        from: b.startMs - BREAK_GRACE_MS,
        to: end + BREAK_GRACE_MS,
        start: b.startMs,
        end,
        restricted: b.restricted ?? null,
      };
    });
  type Span = { from: number; to: number };
  const sessionBreaks = spans.filter((b) => !b.restricted);
  const restrictedBreaks = spans.filter(
    (b) => b.restricted && b.start >= session.clockInMs - BREAK_GRACE_MS,
  );
  const overlaps = (b: Span, fromMs: number, toMs: number) => b.from <= toMs && b.to >= fromMs;

  type Pair = { first: RulePunch; back: RulePunch | null; fromMs: number; toMs: number };
  const pairs: Pair[] = [];
  let open: Pair | null = null;
  let prevMs = session.clockInMs;
  for (const p of inSession) {
    if (open && p.direction === "entry" && p.atMs - open.first.atMs <= MAX_TRIP_MS) {
      open.back = p;
      open.toMs = p.atMs;
      open = null;
      prevMs = p.atMs;
      continue;
    }
    // The missing half of an unpaired trip lies somewhere between neighbouring punches.
    if (open) open.toMs = Math.min(p.atMs, open.first.atMs + MAX_TRIP_MS);
    const fromMs =
      p.direction === "entry" ? Math.max(prevMs, p.atMs - MAX_TRIP_MS) : p.atMs;
    const toMs = p.direction === "unknown" ? Math.min(endMs, p.atMs + HOUR) : p.atMs;
    const trip: Pair = { first: p, back: null, fromMs, toMs };
    pairs.push(trip);
    open = p.direction === "exit" ? trip : null;
    prevMs = p.atMs;
  }
  if (open) open.toMs = Math.min(Math.max(nowMs, open.first.atMs), endMs, open.first.atMs + MAX_TRIP_MS);

  // A break that already explains a complete trip does not explain a separate lone punch.
  const unused = (b: Span) => !pairs.some((t) => t.back && overlaps(b, t.first.atMs, t.back.atMs));
  const spare = sessionBreaks.filter(unused);
  const spareRestricted = restrictedBreaks.filter(unused);

  /** The alerting break sharing the most time with the trip. */
  const restrictedFor = (fromMs: number, toMs: number, pool: typeof spans) => {
    let best: (typeof spans)[number] | null = null;
    let bestScore = -Infinity;
    for (const b of pool) {
      if (!overlaps(b, fromMs, toMs)) continue;
      const score = Math.min(b.end, toMs) - Math.max(b.start, fromMs);
      if (score > bestScore) {
        best = b;
        bestScore = score;
      }
    }
    return best?.restricted ?? null;
  };

  return pairs.map(({ first, back, fromMs, toMs }) => {
    const lastMs = back ? back.atMs : first.atMs;
    const covered =
      sessionBreaks.some((b) => overlaps(b, first.atMs, lastMs)) ||
      (!back && spare.some((b) => overlaps(b, fromMs, toMs)));
    const breakType = covered
      ? null
      : restrictedFor(first.atMs, lastMs, restrictedBreaks) ??
        (back
          ? null
          : restrictedFor(
              Math.max(fromMs, first.atMs - LONE_PUNCH_BREAK_MS),
              Math.min(toMs, first.atMs + LONE_PUNCH_BREAK_MS),
              spareRestricted,
            ));
    let status: RuleTrip["status"] = "alert";
    if (covered || (!breakType && !alertWithoutBreak)) status = "covered";
    else if (!back && first.direction !== "entry" && first.atMs >= leaveFromMs) status = "pending";
    else if (nowMs < lastMs + BREAK_GRACE_MS) status = "pending";
    return { first, back, status, breakType };
  });
}

/* ---------- PIN → employee matching ---------- */

export type MatchEmployee = {
  id: string;
  code: string;
  name: string;
  department: string;
  isCeo: boolean;
};

export type MatchPin = { pin: string; name: string; department: string };

export function normalizePin(pin: unknown): string {
  const s = String(pin ?? "").trim();
  return /^\d+$/.test(s) ? String(Number(s)) : s.toLowerCase();
}

function tokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

/** 3 exact, 2 one name contained in the other, 1 small spelling difference, 0 none. */
export function nameMatchScore(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  const ja = ta.join(" ");
  const jb = tb.join(" ");
  if (ja === jb) return 3;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  if (short.length >= 2 && short.every((t) => long.includes(t))) return 2;
  if (
    ta.length === tb.length &&
    ta.length >= 2 &&
    ta[0] === tb[0] &&
    ta.every((t, i) => t === tb[i] || (t.length >= 5 && editDistance(t, tb[i]) <= 1))
  ) {
    return 1;
  }
  return 0;
}

function deptKey(d: string): string {
  return d.toLowerCase().replace(/[^a-z]/g, "");
}

/** "Production I (HIT)" → ["productioni", "hit"]. */
function deptAliases(d: string): string[] {
  const m = /^(.*?)\(([^)]+)\)\s*$/.exec(d);
  return (m ? [m[1], m[2]] : [d]).map(deptKey).filter(Boolean);
}

export function sameDepartment(a: string, b: string): boolean {
  const other = deptAliases(b);
  return deptAliases(a).some((k) => other.includes(k));
}

/** When the PIN already equals the employee id, accept a one-letter typo in one name part. */
function nameCloseEnoughForId(a: string, b: string): boolean {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.length < 2 || ta.length !== tb.length) return false;
  const diff = ta.filter((t, i) => t !== tb[i]).length;
  return diff === 1 && ta.every((t, i) => t === tb[i] || (t.length >= 4 && editDistance(t, tb[i]) <= 1));
}

export function isAdminStaffDepartment(d: string | null | undefined): boolean {
  return /^admin(istration|istrative)?(\s*(staff|dept|department|team))?$/i.test(
    String(d || "").trim(),
  );
}

/**
 * One PIN belongs to at most one employee. employee_code wins; employees without
 * a code are matched by name. Ambiguous matches are dropped.
 */
export function matchPinsToEmployees(pins: MatchPin[], employees: MatchEmployee[]): Map<string, string> {
  const result = new Map<string, string>();
  const byCode = new Map<string, MatchEmployee[]>();
  for (const e of employees) {
    const code = normalizePin(e.code);
    if (!code) continue;
    byCode.set(code, [...(byCode.get(code) || []), e]);
  }
  const uncoded = employees.filter((e) => !normalizePin(e.code));
  const claimed = new Map<string, { pin: string; score: number }[]>();

  for (const p of pins) {
    const pin = normalizePin(p.pin);
    if (!pin) continue;
    const coded = byCode.get(pin);
    if (coded) {
      if (coded.length === 1) result.set(pin, coded[0].id);
      continue;
    }
    if (isAdminStaffDepartment(p.department)) continue;
    const executive = /executive/i.test(p.department);
    const pool = uncoded.filter((e) => !executive || e.isCeo);
    const hasName = tokens(p.name).length > 0;

    const byId = pool.find((e) => e.id === pin);
    if (
      byId &&
      (!hasName || nameMatchScore(byId.name, p.name) > 0 || nameCloseEnoughForId(byId.name, p.name))
    ) {
      claimed.set(byId.id, [...(claimed.get(byId.id) || []), { pin, score: 4 }]);
      continue;
    }
    if (!hasName) continue;

    const scored = pool
      .map((e) => ({ e, score: nameMatchScore(e.name, p.name) }))
      .filter((c) => c.score > 0);
    if (!scored.length) continue;
    const best = Math.max(...scored.map((c) => c.score));
    let top = scored.filter((c) => c.score === best);
    if (top.length > 1) {
      top = top.filter((c) => sameDepartment(c.e.department, p.department));
    }
    if (top.length !== 1) continue;
    // A partial name match loses to an equally good match among coded employees.
    if (best < 3 && employees.some((e) => normalizePin(e.code) && nameMatchScore(e.name, p.name) >= best)) {
      continue;
    }
    const id = top[0].e.id;
    claimed.set(id, [...(claimed.get(id) || []), { pin, score: best }]);
  }

  for (const [id, list] of claimed) {
    const best = Math.max(...list.map((c) => c.score));
    const top = list.filter((c) => c.score === best);
    if (top.length === 1) result.set(top[0].pin, id);
  }
  return result;
}
