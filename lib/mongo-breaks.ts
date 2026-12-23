import type { Document } from "mongodb";
import { getMongoDb } from "./mongo";
import {
  mongoAnyOpenBreak,
  mongoCountOpenBreaks,
  openBreakMessage,
  withEmployeeBreakLock,
} from "./employee-break-guard";
import {
  calendarDay,
  employeeDisplayName,
  employeeIdValues,
  flexibleDayRangeFilter,
  formatSqlDateTime,
  idFilter,
  idKey,
  loadEmployeeLookups,
  mongoNextId,
  pickLatestShift,
  sqlDateToIso,
  toMs,
  ymd,
} from "./mongo-helpers";

type ListOpts = {
  employeeId?: string | null;
  date?: string | null;
  fromDate?: string | null;
  toDate?: string | null;
  openOnly?: boolean;
};

function openEndFilter(endField: string) {
  return {
    $or: [{ [endField]: null }, { [endField]: { $exists: false } }, { [endField]: "" }],
  };
}

async function rejectIfAnyBreakOpen(
  employeeId: string | number,
): Promise<{ ok: false; error: string } | null> {
  const active = await mongoAnyOpenBreak(employeeId);
  if (!active.open) return null;
  return { ok: false, error: openBreakMessage(active.breakType) };
}

async function undoIfMultipleOpen(
  collection: string,
  insertedId: unknown,
  employeeId: string | number,
): Promise<{ ok: false; error: string } | null> {
  const openCount = await mongoCountOpenBreaks(employeeId);
  if (openCount <= 1) return null;
  const db = await getMongoDb();
  await db.collection(collection).deleteOne({ id: insertedId });
  const active = await mongoAnyOpenBreak(employeeId);
  return { ok: false, error: openBreakMessage(active.breakType) };
}

function pickAttendanceSession(
  rows: Document[],
  employeeId: unknown,
  startAt: unknown,
): Document | null {
  const t = toMs(startAt);
  if (t == null) return null;
  const allowed = new Set(employeeIdValues(employeeId as string | number).map(String));
  const matches = rows.filter((a) => {
    if (!allowed.has(String(a.employee_id))) return false;
    const cin = toMs(a.clock_in);
    if (cin == null || t < cin) return false;
    const cout = toMs(a.clock_out);
    if (cout != null && t > cout) return false;
    return true;
  });
  matches.sort(
    (a, b) =>
      (toMs(b.clock_in) || 0) - (toMs(a.clock_in) || 0) || Number(b.id || 0) - Number(a.id || 0),
  );
  return matches[0] || null;
}

async function enrichBreakRows(
  rows: Document[],
  startField: string,
): Promise<Array<Record<string, unknown>>> {
  const empIds = rows.map((r) => r.employee_id).filter((v) => v != null && v !== "");
  const lookups = await loadEmployeeLookups(empIds as Array<string | number>);
  const db = await getMongoDb();
  const attendance = empIds.length
    ? await db
        .collection("employee_attendance")
        .find({
          employee_id: { $in: [...new Set(empIds.flatMap((id) => employeeIdValues(id as string | number)))] },
        })
        .toArray()
    : [];

  return rows.map((row) => {
    const emp = lookups.employees.get(idKey(row.employee_id));
    const contact = lookups.contacts.get(idKey(row.employee_id));
    const job = lookups.jobs.get(idKey(row.employee_id));
    const dept = job ? lookups.departments.get(idKey(job.department_id)) : undefined;
    const sa =
      row.shift_assignment_id != null && row.shift_assignment_id !== ""
        ? lookups.assignments.find((a) => idKey(a.id) === idKey(row.shift_assignment_id))
        : pickLatestShift(lookups.assignments, row.employee_id, ymd(row.date) || ymd(row[startField]));
    const sess = pickAttendanceSession(attendance, row.employee_id, row[startField]);
    const { _id, ...rest } = row;
    return {
      ...rest,
      employee_name: employeeDisplayName(emp, row.employee_name),
      pseudonym: emp?.pseudonym || "",
      department_name: dept?.name || null,
      email_work: contact?.email_work || null,
      email_other: contact?.email_other || null,
      email: contact?.email_work || contact?.email_other || "",
      shift_name: sa?.shift_name || null,
      start_time: sa?.start_time || null,
      end_time: sa?.end_time || null,
      assigned_date: sa?.assigned_date || null,
      attendance_session_id: sess?.id != null ? Number(sess.id) : null,
      session_clock_in: sqlDateToIso(sess?.clock_in),
    };
  });
}

function inCalendarRange(from: string, to: string, dateVal: unknown, startVal: unknown) {
  const key = calendarDay(dateVal) || calendarDay(startVal);
  return Boolean(key) && key >= from && key <= to;
}

export async function mongoListBreaks(opts: ListOpts) {
  const db = await getMongoDb();
  const filter: Document = {};
  if (opts.employeeId) filter.employee_id = { $in: employeeIdValues(opts.employeeId) };
  const from = opts.date || opts.fromDate;
  const to = opts.date || opts.toDate;
  // Date range must be in the query: imported rows are BSON Date, new rows are
  // SQL strings. Sorting mixed types + limit(8000) dropped today's breaks from admin lists.
  if (opts.openOnly) {
    Object.assign(filter, openEndFilter("break_end"));
  } else if (from && to) {
    Object.assign(filter, flexibleDayRangeFilter(from, to, ["date", "break_start"]));
  }
  let rows = await db.collection("breaks").find(filter).sort({ id: -1 }).limit(8000).toArray();
  if (!opts.openOnly && from && to) {
    rows = rows.filter((row) => inCalendarRange(from, to, row.date, row.break_start));
  }
  const enriched = await enrichBreakRows(rows, "break_start");
  return enriched.map((row) => ({
    ...row,
    break_start: sqlDateToIso(row.break_start),
    break_end: sqlDateToIso(row.break_end),
    break_duration: row.break_duration != null && row.break_duration !== "" ? Number(row.break_duration) : null,
  }));
}

export async function mongoListPrayerBreaks(opts: ListOpts) {
  const db = await getMongoDb();
  const filter: Document = {};
  if (opts.employeeId) filter.employee_id = { $in: employeeIdValues(opts.employeeId) };
  const from = opts.date || opts.fromDate;
  const to = opts.date || opts.toDate;
  if (opts.openOnly) {
    Object.assign(filter, openEndFilter("prayer_break_end"));
  } else if (from && to) {
    Object.assign(filter, flexibleDayRangeFilter(from, to, ["date", "prayer_break_start"]));
  }
  let rows = await db.collection("prayer_breaks").find(filter).sort({ id: -1 }).limit(8000).toArray();
  if (!opts.openOnly && from && to) {
    rows = rows.filter((row) => inCalendarRange(from, to, row.date, row.prayer_break_start));
  }
  const enriched = await enrichBreakRows(rows, "prayer_break_start");
  return enriched.map((row) => ({
    ...row,
    prayer_break_start: sqlDateToIso(row.prayer_break_start),
    prayer_break_end: sqlDateToIso(row.prayer_break_end),
    prayer_break_duration:
      row.prayer_break_duration != null && row.prayer_break_duration !== ""
        ? Number(row.prayer_break_duration)
        : null,
  }));
}

export async function mongoStartBreak(opts: {
  employeeId: string | number;
  employeeName?: string | null;
  date: string;
  breakStart: string;
  breakEnd?: string | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const completedEnd = opts.breakEnd ? String(opts.breakEnd) : null;
  try {
    return await withEmployeeBreakLock(opts.employeeId, async () => {
      if (!completedEnd) {
        const blocked = await rejectIfAnyBreakOpen(opts.employeeId);
        if (blocked) return blocked;
      }
      const db = await getMongoDb();
      const ids = employeeIdValues(opts.employeeId);
      const shift = (await loadEmployeeLookups(ids)).assignments;
      const sa = pickLatestShift(shift, opts.employeeId, opts.date);
      const id = await mongoNextId("breaks");
      const startMs = toMs(opts.breakStart);
      const endMs = completedEnd ? toMs(completedEnd) : null;
      const duration =
        completedEnd && startMs != null && endMs != null ? (endMs - startMs) / 1000 : null;
      await db.collection("breaks").insertOne({
        id,
        employee_id: /^\d+$/.test(String(opts.employeeId)) ? Number(opts.employeeId) : opts.employeeId,
        employee_name: opts.employeeName || "",
        shift_assignment_id: sa?.id ?? null,
        date: opts.date,
        break_start: formatSqlDateTime(opts.breakStart),
        break_end: completedEnd ? formatSqlDateTime(completedEnd) : null,
        break_duration: duration,
      });
      if (!completedEnd) {
        const raced = await undoIfMultipleOpen("breaks", id, opts.employeeId);
        if (raced) return raced;
      }
      return { ok: true as const };
    });
  } catch (err) {
    if (err instanceof Error && err.message === "BREAK_LOCK_BUSY") {
      return { ok: false, error: "Break action already in progress. Please try again." };
    }
    throw err;
  }
}

export async function mongoEndBreak(opts: {
  employeeId: string | number;
  breakEnd: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = await getMongoDb();
  const openRows = await db
    .collection("breaks")
    .find({
      employee_id: { $in: employeeIdValues(opts.employeeId) },
      ...openEndFilter("break_end"),
    })
    .toArray();
  if (!openRows.length) return { ok: false, error: "No ongoing lunch break found for this employee." };
  const endMs = toMs(opts.breakEnd);
  for (const open of openRows) {
    const startMs = toMs(open.break_start);
    const duration = startMs != null && endMs != null ? (endMs - startMs) / 1000 : null;
    await db.collection("breaks").updateOne(
      { _id: open._id },
      { $set: { break_end: formatSqlDateTime(opts.breakEnd), break_duration: duration } },
    );
  }
  return { ok: true };
}

export async function mongoUpdateBreak(opts: {
  id: string | number;
  employeeName?: string | null;
  date?: string | null;
  breakStart?: string | null;
  breakEnd?: string | null;
  duration?: number | null;
}) {
  const db = await getMongoDb();
  await db.collection("breaks").updateOne(idFilter(opts.id), {
    $set: {
      employee_name: opts.employeeName || "",
      date: opts.date,
      break_start: opts.breakStart,
      break_end: opts.breakEnd,
      break_duration: opts.duration,
    },
  });
}

export async function mongoDeleteBreak(id: string | number) {
  const db = await getMongoDb();
  await db.collection("breaks").deleteOne(idFilter(id));
}

export async function mongoStartPrayerBreak(opts: {
  employeeId: string | number;
  employeeName?: string | null;
  date: string;
  prayerBreakStart: string;
  prayerBreakEnd?: string | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const completedEnd = opts.prayerBreakEnd ? String(opts.prayerBreakEnd) : null;
  try {
    return await withEmployeeBreakLock(opts.employeeId, async () => {
      if (!completedEnd) {
        const blocked = await rejectIfAnyBreakOpen(opts.employeeId);
        if (blocked) return blocked;
      }
      const db = await getMongoDb();
      const ids = employeeIdValues(opts.employeeId);
      const shift = (await loadEmployeeLookups(ids)).assignments;
      const sa = pickLatestShift(shift, opts.employeeId, opts.date);
      const id = await mongoNextId("prayer_breaks");
      const startMs = toMs(opts.prayerBreakStart);
      const endMs = completedEnd ? toMs(completedEnd) : null;
      const duration =
        completedEnd && startMs != null && endMs != null ? (endMs - startMs) / 1000 : null;
      await db.collection("prayer_breaks").insertOne({
        id,
        employee_id: /^\d+$/.test(String(opts.employeeId)) ? Number(opts.employeeId) : opts.employeeId,
        employee_name: opts.employeeName || "",
        shift_assignment_id: sa?.id ?? null,
        date: opts.date,
        prayer_break_start: formatSqlDateTime(opts.prayerBreakStart),
        prayer_break_end: completedEnd ? formatSqlDateTime(completedEnd) : null,
        prayer_break_duration: duration,
      });
      if (!completedEnd) {
        const raced = await undoIfMultipleOpen("prayer_breaks", id, opts.employeeId);
        if (raced) return raced;
      }
      return { ok: true as const };
    });
  } catch (err) {
    if (err instanceof Error && err.message === "BREAK_LOCK_BUSY") {
      return { ok: false, error: "Break action already in progress. Please try again." };
    }
    throw err;
  }
}

export async function mongoEndPrayerBreak(opts: {
  employeeId: string | number;
  prayerBreakEnd: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = await getMongoDb();
  const openRows = await db
    .collection("prayer_breaks")
    .find({
      employee_id: { $in: employeeIdValues(opts.employeeId) },
      ...openEndFilter("prayer_break_end"),
    })
    .toArray();
  if (!openRows.length) return { ok: false, error: "No ongoing prayer break found for this employee." };
  const endMs = toMs(opts.prayerBreakEnd);
  for (const open of openRows) {
    const startMs = toMs(open.prayer_break_start);
    const duration = startMs != null && endMs != null ? (endMs - startMs) / 1000 : null;
    await db.collection("prayer_breaks").updateOne(
      { _id: open._id },
      {
        $set: {
          prayer_break_end: formatSqlDateTime(opts.prayerBreakEnd),
          prayer_break_duration: duration,
        },
      },
    );
  }
  return { ok: true };
}

export async function mongoUpdatePrayerBreak(opts: {
  id: string | number;
  employeeName?: string | null;
  date?: string | null;
  prayerBreakStart?: string | null;
  prayerBreakEnd?: string | null;
  duration?: number | null;
}) {
  const db = await getMongoDb();
  await db.collection("prayer_breaks").updateOne(idFilter(opts.id), {
    $set: {
      employee_name: opts.employeeName || "",
      date: opts.date,
      prayer_break_start: opts.prayerBreakStart,
      prayer_break_end: opts.prayerBreakEnd,
      prayer_break_duration: opts.duration,
    },
  });
}

export async function mongoDeletePrayerBreak(id: string | number) {
  const db = await getMongoDb();
  await db.collection("prayer_breaks").deleteOne(idFilter(id));
}

function sessionBreakCollection(kind: "refreshment" | "meeting") {
  return kind === "refreshment" ? "refreshment_breaks" : "meeting_breaks";
}

export async function mongoListSessionBreaks(
  config: {
    kind: "refreshment" | "meeting";
    startField: string;
    endField: string;
    durationField: string;
  },
  opts: ListOpts,
) {
  const collection = sessionBreakCollection(config.kind);
  const { startField, endField, durationField } = config;
  const db = await getMongoDb();
  const filter: Document = {};
  if (opts.employeeId) filter.employee_id = { $in: employeeIdValues(opts.employeeId) };
  const from = opts.date || opts.fromDate;
  const to = opts.date || opts.toDate;
  if (opts.openOnly) {
    Object.assign(filter, openEndFilter(endField));
  } else if (from && to) {
    Object.assign(filter, flexibleDayRangeFilter(from, to, ["date", startField]));
  }
  let rows = await db.collection(collection).find(filter).sort({ id: -1 }).limit(8000).toArray();
  if (!opts.openOnly && from && to) {
    rows = rows.filter((row) => inCalendarRange(from, to, row.date, row[startField]));
  }
  const enriched = await enrichBreakRows(rows, startField);
  return enriched.map((row) => ({
    ...row,
    [startField]: sqlDateToIso(row[startField]),
    [endField]: sqlDateToIso(row[endField]),
    [durationField]:
      row[durationField] != null && row[durationField] !== "" ? Number(row[durationField]) : null,
  }));
}

export async function mongoStartSessionBreak(
  config: {
    kind: "refreshment" | "meeting";
    startField: string;
    endField: string;
    durationField: string;
    shortLabel: string;
  },
  opts: {
    employeeId: string | number;
    employeeName?: string | null;
    date: string;
    breakStart: string;
    breakEnd?: string | null;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const collection = sessionBreakCollection(config.kind);
  const { startField, endField, durationField } = config;
  const completedEnd = opts.breakEnd ? String(opts.breakEnd) : null;
  try {
    return await withEmployeeBreakLock(opts.employeeId, async () => {
      if (!completedEnd) {
        const blocked = await rejectIfAnyBreakOpen(opts.employeeId);
        if (blocked) return blocked;
      }
      const db = await getMongoDb();
      const ids = employeeIdValues(opts.employeeId);
      const shift = (await loadEmployeeLookups(ids)).assignments;
      const sa = pickLatestShift(shift, opts.employeeId, opts.date);
      const id = await mongoNextId(collection);
      const startMs = toMs(opts.breakStart);
      const endMs = completedEnd ? toMs(completedEnd) : null;
      const duration =
        completedEnd && startMs != null && endMs != null ? (endMs - startMs) / 1000 : null;
      await db.collection(collection).insertOne({
        id,
        employee_id: /^\d+$/.test(String(opts.employeeId)) ? Number(opts.employeeId) : opts.employeeId,
        employee_name: opts.employeeName || "",
        shift_assignment_id: sa?.id ?? null,
        date: opts.date,
        [startField]: formatSqlDateTime(opts.breakStart),
        [endField]: completedEnd ? formatSqlDateTime(completedEnd) : null,
        [durationField]: duration,
        exceed_minutes: 0,
      });
      if (!completedEnd) {
        const raced = await undoIfMultipleOpen(collection, id, opts.employeeId);
        if (raced) return raced;
      }
      return { ok: true as const };
    });
  } catch (err) {
    if (err instanceof Error && err.message === "BREAK_LOCK_BUSY") {
      return { ok: false, error: "Break action already in progress. Please try again." };
    }
    throw err;
  }
}

export async function mongoEndSessionBreak(
  config: {
    kind: "refreshment" | "meeting";
    startField: string;
    endField: string;
    durationField: string;
    shortLabel: string;
  },
  opts: {
    employeeId: string | number;
    breakEnd: string;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const collection = sessionBreakCollection(config.kind);
  const { startField, endField, durationField, shortLabel } = config;
  const db = await getMongoDb();
  const openRows = await db
    .collection(collection)
    .find({
      employee_id: { $in: employeeIdValues(opts.employeeId) },
      ...openEndFilter(endField),
    })
    .toArray();
  if (!openRows.length) {
    return {
      ok: false,
      error: `No ongoing ${shortLabel.toLowerCase()} found for this employee.`,
    };
  }
  const endMs = toMs(opts.breakEnd);
  for (const open of openRows) {
    const startMs = toMs(open[startField]);
    const duration = startMs != null && endMs != null ? (endMs - startMs) / 1000 : null;
    await db.collection(collection).updateOne(
      { _id: open._id },
      { $set: { [endField]: formatSqlDateTime(opts.breakEnd), [durationField]: duration } },
    );
  }
  return { ok: true };
}

export async function mongoUpdateSessionBreak(
  config: {
    kind: "refreshment" | "meeting";
    startField: string;
    endField: string;
    durationField: string;
  },
  opts: {
    id: string | number;
    employeeName?: string | null;
    date?: string | null;
    breakStart?: string | null;
    breakEnd?: string | null;
    duration?: number | null;
  },
) {
  const collection = sessionBreakCollection(config.kind);
  const { startField, endField, durationField } = config;
  const db = await getMongoDb();
  await db.collection(collection).updateOne(idFilter(opts.id), {
    $set: {
      employee_name: opts.employeeName || "",
      date: opts.date,
      [startField]: opts.breakStart,
      [endField]: opts.breakEnd,
      [durationField]: opts.duration,
    },
  });
}

export async function mongoDeleteSessionBreak(
  kind: "refreshment" | "meeting",
  id: string | number,
) {
  const db = await getMongoDb();
  await db.collection(sessionBreakCollection(kind)).deleteOne(idFilter(id));
}
