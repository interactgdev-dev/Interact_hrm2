import "server-only";

import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { getDbDriver, pool } from "@/lib/db";
import { getMongoDb } from "@/lib/mongo";
import { calendarDay, flexibleDayRangeFilter, mixedIdValues, mongoNextId, toMs } from "@/lib/mongo-helpers";
import { ATTENDANCE_TABLE } from "@/lib/attendance-table";
import { isAutoClockOutRecord } from "@/lib/attendance-auto-clock-out";
import {
  normalizeDateKey,
  normalizeShiftTimeString,
  parseAttendanceDateTimeMs,
  type ShiftAssignmentTiming,
} from "@/lib/shift-timing";
import { getDateStringInTimeZone, SERVER_TIMEZONE } from "@/lib/timezone";
import { parseZkbioDateTimeMs } from "@/lib/zkbio-time";
import { PUNCH_ONLY_EMPLOYEES, punchOnlyRosterApplies } from "@/lib/punch-only-employees";
import { chipOwnedByHead, detectDeptHeadHint } from "@/lib/dept-heads";
import { isCeoOrgRole, isManagerOrgRole, isTeamLeadOrgRole } from "@/lib/org-role";
import { isHrDepartment } from "@/lib/access-control/hr-access";
import { sameOrgDeptFamily } from "@/lib/access-control/data-scope";
import { HIERARCHY_TABLE } from "@/lib/employee-hierarchy-table";
import {
  ensureEmployeeInboxTable,
  insertInboxMessage,
  type EmployeeInboxMessage,
} from "@/lib/employee-inbox";
import {
  evaluateSessionTrips,
  isAdminStaffDepartment,
  isRealPunchEvent,
  matchPinsToEmployees,
  normalizePin,
  punchDirection,
  sessionDayKey,
  type MatchPin,
  type RuleBreak,
  type RulePunch,
} from "@/lib/tungsten-break-alert-rules";
import {
  alertCaseOf,
  buildAlertMessage,
  TUNGSTEN_ALERT_CASES,
  type TungstenAlertCase,
  TUNGSTEN_BREAK_ALERT_FEATURE,
  TUNGSTEN_BREAK_ALERT_KIND,
  type TungstenAlertPunch,
  type TungstenBreakAlertDetails,
  type TungstenRestrictedBreak,
} from "@/lib/tungsten-break-alert-shared";

const LOOKBACK_MS = 48 * 60 * 60 * 1000;
const TABLE = "tungsten_break_alerts";
const STATE_TABLE = "tungsten_break_alert_state";

const BREAK_TABLES: [string, string, TungstenRestrictedBreak][] = [
  ["breaks", "break", "lunch"],
  ["prayer_breaks", "prayer_break", "prayer"],
  ["refreshment_breaks", "refreshment_break", "restroom"],
  ["meeting_breaks", "meeting_break", "meeting"],
];

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Details = Omit<TungstenBreakAlertDetails, "id">;

type Employee = {
  id: string;
  code: string;
  name: string;
  first: string;
  last: string;
  pseudonym: string | null;
  role: string;
  department: string;
};

type Recipient = {
  id: string;
  kind: "hr" | "ceo" | "manager";
  headHint: string | null;
  department: string;
  directReports: Set<string>;
  hrRouting: HrRouting;
};

/** Who receives alerts about HR staff. Shared by all recipients. */
type HrRouting = {
  /** HR employee id → reporting manager id. */
  managerOf: Map<string, string>;
  /** Used when no specific manager is known, e.g. for deactivated staff. */
  fallbackId: string;
  /** CEOs filed under HR keep the normal routing. */
  ceoIds: Set<string>;
};

const str = (v: unknown) => String(v ?? "").trim();
const isMongo = () => getDbDriver() === "mongo";
const sqlStamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const iso = (ms: number) => new Date(ms).toISOString();

async function rows(sql: string, params: unknown[] = []): Promise<Row[]> {
  const [r] = await pool.query<RowDataPacket[]>(sql, params);
  return (r as Row[]) || [];
}

let ready: Promise<void> | null = null;
function ensureTables(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      if (isMongo()) {
        const db = await getMongoDb();
        await db.collection(TABLE).createIndex({ alert_key: 1 }, { unique: true });
        await db.collection(TABLE).createIndex({ id: 1 });
        return;
      }
      await pool.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
        id int(10) unsigned NOT NULL AUTO_INCREMENT,
        alert_key varchar(100) NOT NULL,
        employee_id varchar(64) NOT NULL,
        department_name varchar(191) DEFAULT NULL,
        punch_at varchar(32) NOT NULL,
        details text NOT NULL,
        created_at varchar(32) NOT NULL,
        updated_at varchar(32) NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uniq_tba_alert_key (alert_key),
        KEY idx_tba_punch_at (punch_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
      await pool.query(`CREATE TABLE IF NOT EXISTS ${STATE_TABLE} (
        state_key varchar(40) NOT NULL,
        state_value varchar(64) NOT NULL,
        PRIMARY KEY (state_key)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

export type TungstenAlertSettings = { on: boolean; cases: Record<TungstenAlertCase, boolean> };

/** System Control switches. Read directly so inbox polling stays cheap; missing rows use defaults. */
export async function loadTungstenAlertSettings(): Promise<TungstenAlertSettings> {
  const keys = [TUNGSTEN_BREAK_ALERT_FEATURE, ...TUNGSTEN_ALERT_CASES.map((c) => c.key)];
  let list: Row[] = [];
  if (isMongo()) {
    list = await (await getMongoDb())
      .collection("hrm_global_features")
      .find({ feature_key: { $in: keys } })
      .toArray();
  } else {
    try {
      list = await rows(
        `SELECT feature_key, is_enabled FROM hrm_global_features WHERE feature_key IN (${keys.map(() => "?").join(",")})`,
        keys,
      );
    } catch (err) {
      if ((err as { code?: string })?.code !== "ER_NO_SUCH_TABLE") throw err;
    }
  }
  const saved = new Map(
    list.map((r) => [str(r.feature_key), r.is_enabled === true || r.is_enabled === 1 || r.is_enabled === "1"]),
  );
  return {
    on: saved.get(TUNGSTEN_BREAK_ALERT_FEATURE) ?? true,
    cases: Object.fromEntries(
      TUNGSTEN_ALERT_CASES.map((c) => [c.id, saved.get(c.key) ?? c.on]),
    ) as Record<TungstenAlertCase, boolean>,
  };
}

async function readState(key: string): Promise<number | null> {
  const row = (await rows(`SELECT state_value FROM ${STATE_TABLE} WHERE state_key = ? LIMIT 1`, [key]))[0];
  const ms = Date.parse(str(row?.state_value));
  return Number.isFinite(ms) ? ms : null;
}

async function writeState(key: string, ms: number) {
  await pool.query(`DELETE FROM ${STATE_TABLE} WHERE state_key = ?`, [key]);
  await pool.query(`INSERT INTO ${STATE_TABLE} (state_key, state_value) VALUES (?, ?)`, [key, iso(ms)]);
}

/** Punches made while the switch was OFF are never turned into alerts later. */
async function recordSwitch(suffix: string, isOn: boolean, nowMs: number) {
  if (isOn) {
    await writeState(`resumed_at${suffix}`, nowMs);
    await pool.query(`DELETE FROM ${STATE_TABLE} WHERE state_key = ?`, [`paused_at${suffix}`]);
  } else {
    await writeState(`paused_at${suffix}`, nowMs);
  }
}

export async function recordTungstenAlertSwitch(
  before: TungstenAlertSettings,
  after: TungstenAlertSettings,
  nowMs = Date.now(),
) {
  const changed = TUNGSTEN_ALERT_CASES.filter((c) => before.cases[c.id] !== after.cases[c.id]);
  if (before.on === after.on && !changed.length) return;
  await ensureTables();
  if (before.on !== after.on) await recordSwitch("", after.on, nowMs);
  for (const c of changed) await recordSwitch(`_${c.id}`, after.cases[c.id], nowMs);
}

/** Earliest punch time each enabled case may alert on. */
async function caseStartTimes(settings: TungstenAlertSettings, nowMs: number) {
  const state = new Map(
    (await rows(`SELECT state_key, state_value FROM ${STATE_TABLE}`)).map((r) => [
      str(r.state_key),
      Date.parse(str(r.state_value)),
    ]),
  );
  const starts = new Map<TungstenAlertCase, number>();
  for (const { id } of TUNGSTEN_ALERT_CASES) {
    const on = settings.cases[id];
    const paused = state.has(`paused_at_${id}`);
    // Covers switches changed outside the System Control save.
    if (on === paused) {
      await recordSwitch(`_${id}`, on, nowMs);
      if (on) starts.set(id, nowMs);
    } else if (on) {
      starts.set(id, state.get(`resumed_at_${id}`) || 0);
    }
  }
  return starts;
}

/** Only punches after the feature first ran are checked. */
async function activationMs(nowMs: number): Promise<number> {
  const read = async () =>
    (await rows(`SELECT state_value FROM ${STATE_TABLE} WHERE state_key = ? LIMIT 1`, ["activated_at"]))[0];
  let row = await read();
  if (!row) {
    await pool.query(
      `INSERT INTO ${STATE_TABLE} (state_key, state_value) VALUES (?, ?)`,
      ["activated_at", iso(nowMs)],
    );
    row = await read();
  }
  const ms = Date.parse(str(row?.state_value));
  return Number.isFinite(ms) ? ms : nowMs;
}

/** Mongo ids are max+1, so keep a high-water mark to never reuse a withdrawn alert's id. */
async function nextMongoAlertId(): Promise<number> {
  const db = await getMongoDb();
  const state = db.collection(STATE_TABLE);
  const floor = (await mongoNextId(TABLE)) - 1;
  await state.updateOne(
    { state_key: "last_alert_id" },
    { $max: { seq: floor } },
    { upsert: true },
  );
  const doc = await state.findOneAndUpdate(
    { state_key: "last_alert_id" },
    { $inc: { seq: 1 } },
    { returnDocument: "after" },
  );
  return Number(doc?.seq) || floor + 1;
}

/* ---------- people ---------- */

async function loadEmployees(): Promise<Map<string, Employee>> {
  const list = await rows(
    `SELECT e.id, e.employee_code, e.first_name, e.last_name, e.pseudonym, e.role,
            COALESCE(d.name, j.job_category) AS department_name
     FROM hrm_employees e
     LEFT JOIN employee_jobs j ON e.id = j.employee_id
     LEFT JOIN departments d ON j.department_id = d.id
     WHERE e.status IS NULL OR e.status IN ('enabled', 'active', 'Enabled', 'Active')
     ORDER BY e.first_name ASC, e.last_name ASC, e.id ASC`,
  );
  const map = new Map<string, Employee>();
  for (const r of list) {
    const id = str(r.id);
    if (!id) continue;
    const department = str(r.department_name);
    const existing = map.get(id);
    if (existing) {
      if (!existing.department && department) existing.department = department;
      continue;
    }
    const first = str(r.first_name);
    const last = str(r.last_name);
    const pseudonym = str(r.pseudonym);
    map.set(id, {
      id,
      code: str(r.employee_code),
      first,
      last,
      name: `${first} ${last}`.replace(/\s+/g, " ").trim() || `Employee ${id}`,
      pseudonym: pseudonym && !/^(na|n\/a|-)$/i.test(pseudonym) ? pseudonym : null,
      role: str(r.role),
      department,
    });
  }
  return map;
}

/** employee id → assigned reporting manager id. */
async function loadReportsTo(): Promise<Map<string, string>> {
  let list: Row[] = [];
  if (isMongo()) {
    list = await (await getMongoDb()).collection(HIERARCHY_TABLE).find({}).toArray();
  } else {
    try {
      list = await rows(`SELECT employee_id, reports_to_employee_id FROM ${HIERARCHY_TABLE}`);
    } catch (err) {
      if ((err as { code?: string })?.code !== "ER_NO_SUCH_TABLE") throw err;
    }
  }
  const map = new Map<string, string>();
  for (const r of list) {
    const id = str(r.employee_id);
    const boss = str(r.reports_to_employee_id);
    if (id && boss && id !== boss) map.set(id, boss);
  }
  return map;
}

const isHrStaff = (e: Employee) => !isCeoOrgRole(e.role) && isHrDepartment(e.department);
const hrRank = (e: Employee) => (isManagerOrgRole(e.role) ? 2 : isTeamLeadOrgRole(e.role) ? 3 : 4);

async function loadRecipients(employees: Map<string, Employee>): Promise<Recipient[]> {
  const reportsTo = await loadReportsTo();
  const out = new Map<string, Recipient>();
  const hrRouting: HrRouting = {
    managerOf: new Map(),
    fallbackId: "",
    ceoIds: new Set([...employees.values()].filter((e) => isCeoOrgRole(e.role)).map((e) => e.id)),
  };
  const add = (e: Employee, kind: Recipient["kind"]) => {
    const r: Recipient = {
      id: e.id,
      kind,
      headHint: kind === "ceo" ? detectDeptHeadHint(e.first, e.last) : null,
      department: e.department,
      directReports: new Set(),
      hrRouting,
    };
    out.set(e.id, r);
    return r;
  };
  const hrStaff: Employee[] = [];
  for (const e of employees.values()) {
    if (isCeoOrgRole(e.role)) add(e, "ceo");
    else if (isHrStaff(e)) {
      add(e, "hr");
      hrStaff.push(e);
    }
  }
  for (const [id, boss] of reportsTo) {
    const r = out.get(boss);
    if (r?.kind === "ceo") r.directReports.add(id);
  }

  // Alerts about HR staff skip HR entirely and go to their reporting manager.
  hrStaff.sort((a, b) => hrRank(a) - hrRank(b) || Number(a.id) - Number(b.id));
  const ceos = [...out.values()].filter((r) => r.kind === "ceo");
  const hrCeo =
    ceos.find((r) => chipOwnedByHead("HR", r.headHint)) ||
    ceos.find((r) => !r.headHint && isHrDepartment(r.department));
  const managerFor = (id: string, rank: number): Employee | null => {
    const seen = new Set<string>();
    while (!seen.has(id)) {
      seen.add(id);
      const boss = employees.get(reportsTo.get(id) || "");
      if (boss && !isHrStaff(boss)) return boss;
      // Staff without their own assignment follow the HR manager's reporting line.
      const next = boss || (rank > 2 ? hrStaff.find((h) => hrRank(h) === 2 && !seen.has(h.id)) : undefined);
      if (!next) break;
      id = next.id;
      rank = hrRank(next);
    }
    return hrCeo ? employees.get(hrCeo.id) || null : null;
  };
  const route = (boss: Employee | null) => (boss ? (out.get(boss.id) || add(boss, "manager")).id : "");
  hrRouting.fallbackId = route(managerFor("", 4));
  // Also cover people whose assignment is known but who have left or lack an HRM department.
  for (const id of new Set([...hrStaff.map((e) => e.id), ...reportsTo.keys()])) {
    const e = employees.get(id);
    if (e && !isHrStaff(e) && (e.department || isCeoOrgRole(e.role))) continue;
    hrRouting.managerOf.set(id, route(managerFor(id, e ? hrRank(e) : 4)));
  }
  return [...out.values()];
}

function canSee(r: Recipient, employeeId: string, department: string): boolean {
  if (r.id === employeeId) return false;
  const { managerOf, fallbackId, ceoIds } = r.hrRouting;
  if (isHrDepartment(department) && !ceoIds.has(employeeId)) {
    return (managerOf.get(employeeId) ?? fallbackId) === r.id;
  }
  if (r.kind === "manager") return false;
  if (r.kind === "hr") return true;
  if (r.directReports.has(employeeId)) return true;
  if (r.headHint) {
    // HRM names the HIT department "Production I (HIT)".
    const alias = /\(([^)]+)\)\s*$/.exec(department)?.[1]?.trim();
    return chipOwnedByHead(department, r.headHint) || Boolean(alias && chipOwnedByHead(alias, r.headHint));
  }
  return Boolean(r.department && department && sameOrgDeptFamily(r.department, department));
}

/* ---------- source data ---------- */

function timeMs(v: unknown): number | null {
  return isMongo() ? toMs(v) : parseAttendanceDateTimeMs(v);
}

const dayKey = (v: unknown) => (isMongo() ? calendarDay(v) : normalizeDateKey(v)) || "";
const missingTable = (err: unknown) => (err as { code?: string })?.code === "ER_NO_SUCH_TABLE";

type IdResolver = (raw: unknown) => string;

/** Attendance keeps the raw id sent by the client; breaks keep the numeric id. */
async function loadIdResolver(): Promise<IdResolver> {
  const list = await rows(`SELECT id, employee_code, username FROM hrm_employees`);
  const ids = new Set(list.map((r) => str(r.id)));
  const alias = new Map<string, string>();
  for (const r of list) {
    for (const a of [normalizePin(r.employee_code), str(r.username).toLowerCase()]) {
      if (a && !alias.has(a)) alias.set(a, str(r.id));
    }
  }
  return (raw) => {
    const id = normalizePin(raw);
    return ids.has(id) ? id : alias.get(id) || id;
  };
}

async function loadRange(
  table: string,
  startCol: string,
  endCol: string,
  extra: string[],
  fromMs: number,
  toMsValue: number,
): Promise<Row[]> {
  if (isMongo()) {
    const db = await getMongoDb();
    const from = getDateStringInTimeZone(fromMs, SERVER_TIMEZONE);
    const to = getDateStringInTimeZone(toMsValue, SERVER_TIMEZONE);
    return db
      .collection(table)
      .find(flexibleDayRangeFilter(from, to, ["date", startCol]))
      .toArray();
  }
  const cols = ["id", "employee_id", startCol, endCol, ...extra].join(", ");
  return rows(`SELECT ${cols} FROM ${table} WHERE ${startCol} >= ?`, [sqlStamp(fromMs)]);
}

async function loadBreaks(
  fromMs: number,
  nowMs: number,
  ids: string[],
  resolveId: IdResolver,
  cases: TungstenAlertSettings["cases"],
): Promise<Map<string, RuleBreak[]>> {
  const map = new Map<string, RuleBreak[]>();
  for (const [table, prefix, kind] of BREAK_TABLES) {
    const restricted = cases[kind] ? kind : undefined;
    const startCol = `${prefix}_start`;
    const endCol = `${prefix}_end`;
    let list: Row[] = [];
    try {
      list = await loadRange(table, startCol, endCol, [], fromMs, nowMs);
      // Older breaks that are still open keep blocking the employee from starting a new one.
      const older = restricted
        ? []
        : isMongo()
        ? await (await getMongoDb())
            .collection(table)
            .find({
              employee_id: { $in: mixedIdValues(ids) },
              $or: [{ [endCol]: null }, { [endCol]: "" }],
            })
            .toArray()
        : await rows(
            `SELECT id, employee_id, ${startCol}, ${endCol} FROM ${table}
             WHERE ${endCol} IS NULL AND ${startCol} < ?`,
            [sqlStamp(fromMs)],
          );
      list = [...list, ...older.filter((r) => (timeMs(r[startCol]) ?? fromMs) < fromMs)];
    } catch (err) {
      // A missing table is fine; any other failure must stop the run to avoid false alerts.
      if (!missingTable(err)) throw err;
    }
    for (const r of list) {
      const startMs = timeMs(r[startCol]);
      if (startMs == null) continue;
      const id = resolveId(r.employee_id);
      const arr = map.get(id) || [];
      arr.push({ startMs, endMs: timeMs(r[endCol]), restricted });
      map.set(id, arr);
    }
  }
  return map;
}

/** Approved leave ranges per employee, as [startDay, endDay]. */
async function loadLeaves(
  ids: string[],
  fromMs: number,
  resolveId: IdResolver,
): Promise<Map<string, [string, string][]>> {
  const map = new Map<string, [string, string][]>();
  const fromDay = getDateStringInTimeZone(fromMs, SERVER_TIMEZONE);
  let list: Row[] = [];
  try {
    list = isMongo()
      ? await (await getMongoDb())
          .collection("employee_leaves")
          .find({ employee_id: { $in: mixedIdValues(ids) } })
          .toArray()
      : await rows(
          `SELECT employee_id, start_date, end_date, status FROM employee_leaves
           WHERE status = 'approved' AND end_date >= ?`,
          [fromDay],
        );
  } catch (err) {
    if (!missingTable(err)) throw err;
  }
  for (const r of list) {
    if (str(r.status).toLowerCase() !== "approved") continue;
    const start = dayKey(r.start_date);
    const end = dayKey(r.end_date) || start;
    if (!start || end < fromDay) continue;
    const id = resolveId(r.employee_id);
    map.set(id, [...(map.get(id) || []), [start, end]]);
  }
  return map;
}

async function loadPunches(fromMs: number, nowMs: number): Promise<Row[]> {
  if (isMongo()) {
    const db = await getMongoDb();
    return db
      .collection("zkbio_punch_log")
      .find({
        $or: [
          { event_time: { $gte: new Date(fromMs - 6 * 3600000), $lte: new Date(nowMs + 6 * 3600000) } },
          { event_time: { $gte: sqlStamp(fromMs - 6 * 3600000) } },
        ],
      })
      .toArray();
  }
  return rows(
    `SELECT id, log_id, DATE_FORMAT(event_time, '%Y-%m-%d %H:%i:%s') AS event_time, pin,
            first_name, last_name, event_name, reader_name, dept_name, raw_json
     FROM zkbio_punch_log WHERE event_time >= ?`,
    [sqlStamp(fromMs)],
  );
}

function punchMs(r: Row): number | null {
  // Without a device time in raw_json, MySQL keeps the Karachi wall clock and Mongo keeps UTC.
  const fromDevice = r.raw_json ? parseZkbioDateTimeMs({ raw_json: r.raw_json }) : null;
  if (fromDevice != null) return fromDevice;
  return isMongo() ? toMs(r.event_time) : parseZkbioDateTimeMs(r.event_time);
}

async function loadShifts(ids: string[]): Promise<Map<string, Row[]>> {
  const map = new Map<string, Row[]>();
  if (!ids.length) return map;
  let list: Row[];
  if (isMongo()) {
    const db = await getMongoDb();
    list = await db.collection("shift_assignments").find({ employee_id: { $in: mixedIdValues(ids) } }).toArray();
  } else {
    list = await rows(
      `SELECT id, employee_id, shift_name, start_time, end_time, assigned_date
       FROM shift_assignments WHERE employee_id IN (${ids.map(() => "?").join(",")})`,
      ids,
    );
  }
  for (const r of list) {
    const id = str(r.employee_id);
    map.set(id, [...(map.get(id) || []), r]);
  }
  return map;
}

function shiftLabelTime(t: string): string {
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
}

function pickShift(list: Row[] | undefined, clockInMs: number) {
  const day = getDateStringInTimeZone(clockInMs, SERVER_TIMEZONE);
  const usable = (list || [])
    .map((r) => ({
      id: Number(r.id) || 0,
      name: str(r.shift_name),
      shift: {
        start_time: normalizeShiftTimeString(r.start_time) || "",
        end_time: normalizeShiftTimeString(r.end_time) || "",
        assigned_date: (isMongo() ? calendarDay(r.assigned_date) : normalizeDateKey(r.assigned_date)) || "",
      } as ShiftAssignmentTiming,
    }))
    .filter((s) => s.shift.start_time && s.shift.end_time && s.shift.assigned_date && s.shift.assigned_date <= day)
    .sort((a, b) => b.shift.assigned_date.localeCompare(a.shift.assigned_date) || b.id - a.id);
  const s = usable[0];
  if (!s) return null;
  const span = `${shiftLabelTime(s.shift.start_time)} – ${shiftLabelTime(s.shift.end_time)}`;
  return { shift: s.shift, label: s.name ? `${s.name} (${span})` : span };
}

/* ---------- storage ---------- */

function parseDetails(r: Row): TungstenBreakAlertDetails | null {
  try {
    const d = (typeof r.details === "string" ? JSON.parse(r.details) : r.details) as Details;
    if (!d?.firstPunch) return null;
    return { ...d, id: Number(r.id) };
  } catch {
    return null;
  }
}

function toAlertPunch(p: RulePunch): TungstenAlertPunch {
  return { at: iso(p.atMs), reader: p.reader, direction: p.direction };
}

async function deliver(alertId: number, d: Details, recipients: Recipient[]) {
  const targets = recipients.filter((r) => canSee(r, d.employeeId, d.department));
  if (!targets.length) return 0;
  const existing = await rows(
    `SELECT employee_id FROM hrm_employee_inbox WHERE kind = ? AND source_id = ?`,
    [TUNGSTEN_BREAK_ALERT_KIND, alertId],
  );
  const have = new Set(existing.map((r) => str(r.employee_id)));
  const { title, body } = buildAlertMessage(d);
  let sent = 0;
  for (const r of targets) {
    if (have.has(r.id)) continue;
    await insertInboxMessage({
      employeeId: Number(r.id),
      kind: TUNGSTEN_BREAK_ALERT_KIND,
      title,
      body,
      linkPath: `/employee-dashboard/inbox?alert=${alertId}`,
      sourceId: alertId,
    });
    sent++;
  }
  return sent;
}

async function insertAlert(key: string, d: Details, nowMs: number): Promise<number> {
  const json = JSON.stringify(d);
  if (isMongo()) {
    const id = await nextMongoAlertId();
    await (await getMongoDb()).collection(TABLE).insertOne({
      id,
      alert_key: key,
      employee_id: d.employeeId,
      department_name: d.department,
      punch_at: d.firstPunch.at,
      details: json,
      created_at: iso(nowMs),
      updated_at: iso(nowMs),
    });
    return id;
  }
  const [ins] = await pool.query<ResultSetHeader>(
    `INSERT INTO ${TABLE} (alert_key, employee_id, department_name, punch_at, details, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [key, d.employeeId, d.department, d.firstPunch.at, json, iso(nowMs), iso(nowMs)],
  );
  return Number(ins.insertId);
}

async function withdrawAlert(id: number) {
  await pool.query(`DELETE FROM hrm_employee_inbox WHERE kind = ? AND source_id = ?`, [TUNGSTEN_BREAK_ALERT_KIND, id]);
  await pool.query(`DELETE FROM ${TABLE} WHERE id = ?`, [id]);
}

async function updateAlert(id: number, d: Details, nowMs: number): Promise<string> {
  const json = JSON.stringify({ ...d, id: undefined });
  await pool.query(
    `UPDATE ${TABLE} SET details = ?, department_name = ?, updated_at = ? WHERE id = ?`,
    [json, d.department, iso(nowMs), id],
  );
  const { title, body } = buildAlertMessage(d);
  await pool.query(
    `UPDATE hrm_employee_inbox SET title = ?, body = ? WHERE kind = ? AND source_id = ?`,
    [title.slice(0, 180), body.slice(0, 1000), TUNGSTEN_BREAK_ALERT_KIND, id],
  );
  return json;
}

const alertShape = (d: Details) =>
  JSON.stringify([
    d.employeeName, d.pseudonym, d.department, d.shiftLabel, d.clockIn,
    d.firstPunch.at, d.firstPunch.reader, d.firstPunch.direction,
    d.returnPunch?.at ?? null, d.returnPunch?.reader ?? null,
    d.breakType ?? null,
  ]);

export type TungstenAlertRunResult = { created: number; updated: number; withdrawn: number; delivered: number };

async function runOnce(nowMs: number): Promise<TungstenAlertRunResult> {
  const result = { created: 0, updated: 0, withdrawn: 0, delivered: 0 };
  await ensureTables();
  await ensureEmployeeInboxTable();
  const activeFrom = await activationMs(nowMs);
  const paused = (await readState("paused_at")) != null;
  const settings = await loadTungstenAlertSettings();
  const caseStarts = await caseStartTimes(settings, nowMs);
  if (!settings.on) {
    if (!paused) await recordSwitch("", false, nowMs);
    return result;
  }
  // Switched back on outside the System Control save.
  if (paused) await recordSwitch("", true, nowMs);
  if (!caseStarts.size) return result;
  const resumedAt = (await readState("resumed_at")) ?? 0;
  const checkFrom = Math.max(activeFrom, resumedAt, nowMs - LOOKBACK_MS);
  if (nowMs <= checkFrom) return result;
  const loadFrom = checkFrom - 24 * 3600000;

  const stored = await rows(`SELECT * FROM ${TABLE} WHERE punch_at >= ?`, [iso(loadFrom)]);
  const storedByKey = new Map(stored.map((r) => [str(r.alert_key), r]));
  const liveStored = stored.filter((r) => Date.parse(str(r.punch_at)) >= checkFrom);

  const rawAttendance = await loadRange(
    ATTENDANCE_TABLE, "clock_in", "clock_out", ["auto_clock_out", "last_presence_ack_at"], loadFrom, nowMs,
  );
  const parsed = rawAttendance
    .map((r) => ({
      employeeId: str(r.employee_id),
      clockInMs: timeMs(r.clock_in),
      clockOutMs: timeMs(r.clock_out),
      autoClockOut: isAutoClockOutRecord(r.auto_clock_out),
      lastAckMs: timeMs(r.last_presence_ack_at),
    }))
    .filter((s): s is typeof s & { clockInMs: number } => s.clockInMs != null && s.clockInMs >= loadFrom && s.clockInMs <= nowMs)
    .sort((a, b) => a.clockInMs - b.clockInMs);
  if (
    !liveStored.length &&
    !parsed.some((s) => s.autoClockOut || s.clockOutMs == null || s.clockOutMs >= checkFrom)
  ) return result;

  const pinInfo = new Map<string, MatchPin>();
  const pinPunches = new Map<string, RulePunch[]>();
  const adminPins = new Set(PUNCH_ONLY_EMPLOYEES.map((e) => normalizePin(e.pin)));
  for (const r of await loadPunches(loadFrom, nowMs)) {
    const pin = normalizePin(r.pin);
    if (!pin || adminPins.has(pin) || !isRealPunchEvent(r.event_name)) continue;
    const atMs = punchMs(r);
    if (atMs == null || atMs < loadFrom || atMs > nowMs + 5 * 60000) continue;
    const info = pinInfo.get(pin) || { pin, name: "", department: "" };
    const name = `${str(r.first_name)} ${str(r.last_name)}`.trim();
    if (name) info.name = name;
    if (str(r.dept_name)) info.department = str(r.dept_name);
    pinInfo.set(pin, info);
    const reader = str(r.reader_name);
    const arr = pinPunches.get(pin) || [];
    arr.push({ atMs, reader, direction: punchDirection(reader) });
    pinPunches.set(pin, arr);
  }
  if (!pinInfo.size) return result;

  const [employees, resolveId] = await Promise.all([loadEmployees(), loadIdResolver()]);
  const attendance = parsed.map((s) => ({ ...s, employeeId: resolveId(s.employeeId) }));

  const mapping = matchPinsToEmployees(
    [...pinInfo.values()],
    [...employees.values()].map((e) => ({ ...e, isCeo: isCeoOrgRole(e.role) })),
  );
  const byEmployee = new Map<string, { punches: RulePunch[]; zkDept: string }>();
  for (const [pin, id] of mapping) {
    const zkDept = pinInfo.get(pin)?.department || "";
    const emp = employees.get(id);
    if (!emp || punchOnlyRosterApplies(id, emp.name) || isAdminStaffDepartment(emp.department) || isAdminStaffDepartment(zkDept)) continue;
    const cur = byEmployee.get(id) || { punches: [], zkDept };
    cur.punches.push(...(pinPunches.get(pin) || []));
    byEmployee.set(id, cur);
  }

  const sessions = attendance.filter((s) => byEmployee.has(s.employeeId));
  const ids = [...new Set(sessions.map((s) => s.employeeId))];
  const [breaks, shifts, leaves, recipients] = await Promise.all([
    ids.length ? loadBreaks(loadFrom, nowMs, ids, resolveId, settings.cases) : new Map<string, RuleBreak[]>(),
    loadShifts(ids),
    ids.length ? loadLeaves(ids, loadFrom, resolveId) : new Map<string, [string, string][]>(),
    loadRecipients(employees),
  ]);

  // A switch may have changed while data was loading; the next run picks it up.
  if (JSON.stringify(await loadTungstenAlertSettings()) !== JSON.stringify(settings)) return result;

  const keep = new Set<string>();
  // Alerts of a switched-off case stay stored but hidden, like with the master switch.
  for (const r of liveStored) {
    const d = parseDetails(r);
    if (d && !caseStarts.has(alertCaseOf(d))) keep.add(str(r.alert_key));
  }
  const seenSessions = new Set<string>();
  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    const sessionKey = `${s.employeeId}:${s.clockInMs}`;
    if (seenSessions.has(sessionKey)) continue;
    seenSessions.add(sessionKey);
    const emp = employees.get(s.employeeId)!;
    const src = byEmployee.get(s.employeeId)!;
    const next = sessions.slice(i + 1).find((n) => n.employeeId === s.employeeId && n.clockInMs > s.clockInMs);
    const shift = pickShift(shifts.get(s.employeeId), s.clockInMs);
    const day = sessionDayKey(shift?.shift ?? null, s.clockInMs);
    const trips = evaluateSessionTrips(
      {
        ...s,
        nextClockInMs: next?.clockInMs ?? null,
        shift: shift?.shift ?? null,
        onLeave: (leaves.get(s.employeeId) || []).some(([a, b]) => a <= day && day <= b),
      },
      src.punches,
      breaks.get(s.employeeId) || [],
      nowMs,
      settings.cases.none,
    );
    const zkDept = /^department name$/i.test(src.zkDept) ? "" : src.zkDept;
    const department = emp.department || zkDept || "Unassigned";

    for (const trip of trips) {
      if (trip.first.atMs < checkFrom || trip.status !== "alert") continue;
      const key = `${emp.id}:${trip.first.atMs}`;
      if (keep.has(key)) continue;
      const existing = storedByKey.get(key);
      // Turning a case on applies to later punches only.
      if (!existing && trip.first.atMs < (caseStarts.get(alertCaseOf(trip)) ?? Infinity)) continue;
      keep.add(key);

      const details: Details = {
        employeeId: emp.id,
        employeeName: emp.name,
        pseudonym: emp.pseudonym,
        department,
        shiftLabel: shift?.label ?? null,
        clockIn: iso(s.clockInMs),
        firstPunch: toAlertPunch(trip.first),
        returnPunch: trip.back ? toAlertPunch(trip.back) : null,
        breakType: trip.breakType,
      };

      if (existing) {
        const id = Number(existing.id);
        const prev = parseDetails(existing);
        if (!prev || alertShape(prev) !== alertShape(details)) {
          existing.details = await updateAlert(id, details, nowMs);
          result.updated++;
        }
        result.delivered += await deliver(id, details, recipients);
        continue;
      }

      try {
        const id = await insertAlert(key, details, nowMs);
        storedByKey.set(key, { id, alert_key: key, details: JSON.stringify(details) });
        result.created++;
        result.delivered += await deliver(id, details, recipients);
      } catch (err) {
        const code = (err as { code?: unknown })?.code;
        if (code !== "ER_DUP_ENTRY" && code !== 11000) throw err;
      }
    }
  }

  // Withdraw alerts that no longer hold: a break was added later, attendance or
  // leave was edited, or a late-arriving punch changed how the trip pairs up.
  for (const r of liveStored) {
    if (keep.has(str(r.alert_key))) continue;
    const d = parseDetails(r);
    const src = d ? byEmployee.get(d.employeeId) : undefined;
    if (!d || !src) continue;
    const atMs = Date.parse(d.firstPunch.at);
    // Only trust the re-evaluation while the source punch is still there.
    if (!src.punches.some((p) => p.atMs === atMs)) continue;
    await withdrawAlert(d.id);
    result.withdrawn++;
  }
  return result;
}

type GlobalRun = typeof globalThis & { __tungstenAlertRun?: Promise<TungstenAlertRunResult> | null };

export function tungstenAlertsEnabled(): boolean {
  const v = str(process.env.TUNGSTEN_BREAK_ALERTS_ENABLED).toLowerCase();
  return v !== "false" && v !== "0";
}

export function runTungstenBreakAlerts(nowMs: number = Date.now()): Promise<TungstenAlertRunResult> {
  const g = globalThis as GlobalRun;
  if (!g.__tungstenAlertRun) {
    g.__tungstenAlertRun = runOnce(nowMs).finally(() => {
      g.__tungstenAlertRun = null;
    });
  }
  return g.__tungstenAlertRun;
}

export async function runTungstenBreakAlertsSafely(): Promise<void> {
  if (!tungstenAlertsEnabled()) return;
  try {
    const r = await runTungstenBreakAlerts();
    if (r.created || r.updated || r.withdrawn || r.delivered) {
      console.log(`[tungsten-alerts] created=${r.created} updated=${r.updated} withdrawn=${r.withdrawn} delivered=${r.delivered}`);
    }
  } catch (err) {
    console.error("[tungsten-alerts] run failed:", err);
  }
}

/* ---------- reading ---------- */

let scopeCache: { at: number; employees: Map<string, Employee>; recipients: Recipient[] } | null = null;

async function loadScope() {
  if (scopeCache && Date.now() - scopeCache.at < 60_000) return scopeCache;
  const employees = await loadEmployees();
  const recipients = await loadRecipients(employees);
  scopeCache = { at: Date.now(), employees, recipients };
  return scopeCache;
}

const ADMIN_INBOX_LIMIT = 500;
/** Reserved inbox owner that keeps the admin portal's own read state. */
const ADMIN_INBOX_OWNER = 0;

/** Newest alerts from every department, for the admin portal. */
export async function listAdminTungstenInbox(): Promise<EmployeeInboxMessage[]> {
  const settings = await loadTungstenAlertSettings();
  if (!settings.on) return [];
  await ensureTables();
  await ensureEmployeeInboxTable();
  const [list, reads] = await Promise.all([
    rows(`SELECT * FROM ${TABLE} ORDER BY id DESC LIMIT ${ADMIN_INBOX_LIMIT}`),
    rows(
      `SELECT source_id, read_at FROM hrm_employee_inbox WHERE employee_id = ? AND kind = ?`,
      [ADMIN_INBOX_OWNER, TUNGSTEN_BREAK_ALERT_KIND],
    ),
  ]);
  const readAt = new Map(reads.filter((r) => r.read_at).map((r) => [Number(r.source_id), String(r.read_at)]));
  const out: EmployeeInboxMessage[] = [];
  for (const r of list) {
    const d = parseDetails(r);
    if (!d || !settings.cases[alertCaseOf(d)]) continue;
    const { title, body } = buildAlertMessage(d);
    out.push({
      id: d.id,
      kind: TUNGSTEN_BREAK_ALERT_KIND,
      title,
      body,
      linkPath: `/admin/inbox?alert=${d.id}`,
      readAt: readAt.get(d.id) ?? null,
      createdAt: str(r.created_at) || d.firstPunch.at,
      alert: d,
    });
  }
  return out.sort(
    (a, b) => (Date.parse(b.createdAt || "") || 0) - (Date.parse(a.createdAt || "") || 0) || b.id - a.id,
  );
}

/** Marks one alert, or all of them when `alertId` is omitted, as read for admin. */
export async function markAdminTungstenInboxRead(alertId?: number): Promise<void> {
  const unread = (await listAdminTungstenInbox()).filter(
    (m) => !m.readAt && (alertId == null || m.id === alertId),
  );
  if (!unread.length) return;
  const now = sqlStamp(Date.now());
  const values = unread.map((m) => [
    ADMIN_INBOX_OWNER,
    TUNGSTEN_BREAK_ALERT_KIND,
    m.title.slice(0, 180),
    m.body.slice(0, 1000),
    m.linkPath,
    m.id,
    now,
    now,
  ]);
  if (isMongo()) {
    const first = await mongoNextId("hrm_employee_inbox");
    await (await getMongoDb()).collection("hrm_employee_inbox").insertMany(
      values.map((v, i) => ({
        id: first + i,
        employee_id: v[0],
        kind: v[1],
        title: v[2],
        body: v[3],
        link_path: v[4],
        source_id: v[5],
        read_at: v[6],
        created_at: v[7],
      })),
    );
    return;
  }
  await pool.query(
    `INSERT INTO hrm_employee_inbox (employee_id, kind, title, body, link_path, source_id, read_at, created_at)
     VALUES ${values.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}`,
    values.flat(),
  );
}

export async function markAdminTungstenInboxUnread(): Promise<void> {
  await ensureEmployeeInboxTable();
  await pool.query(`DELETE FROM hrm_employee_inbox WHERE employee_id = ? AND kind = ?`, [
    ADMIN_INBOX_OWNER,
    TUNGSTEN_BREAK_ALERT_KIND,
  ]);
}

/** Alerts among `ids` that this viewer may currently see. */
export async function loadVisibleTungstenAlerts(
  viewerId: number | string,
  ids: number[],
): Promise<Map<number, TungstenBreakAlertDetails>> {
  const out = new Map<number, TungstenBreakAlertDetails>();
  const wanted = [...new Set(ids.filter((id) => Number.isFinite(id) && id > 0))];
  if (!wanted.length) return out;
  const settings = await loadTungstenAlertSettings();
  if (!settings.on) return out;
  const { employees, recipients } = await loadScope();
  const viewer = recipients.find((r) => r.id === str(viewerId));
  if (!viewer) return out;
  await ensureTables();
  const list = await rows(`SELECT * FROM ${TABLE} WHERE id IN (${wanted.map(() => "?").join(",")})`, wanted);
  for (const r of list) {
    const d = parseDetails(r);
    if (!d || !settings.cases[alertCaseOf(d)]) continue;
    const department = employees.get(d.employeeId)?.department || d.department;
    if (canSee(viewer, d.employeeId, department)) out.set(d.id, d);
  }
  return out;
}
