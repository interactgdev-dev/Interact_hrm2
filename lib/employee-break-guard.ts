import { getMongoDb } from "./mongo";
import { employeeIdValues } from "./mongo-helpers";
import { mongoHasActiveBreak } from "./mongo-attendance";
import { breakTypeLabel } from "./session-break-config";

type BreakLockDoc = {
  _id: string;
  token: string;
  expiresAt: Date;
  createdAt: Date;
};

const LOCK_COLLECTION = "employee_break_locks";
const LOCK_MS = 20000;

export function openBreakMessage(breakType: string | null | undefined): string {
  const label = breakTypeLabel(breakType);
  return `End your ${label} first. Only one break can run at a time.`;
}

export async function mongoAnyOpenBreak(employeeId: string | number): Promise<{
  open: boolean;
  breakType: string | null;
}> {
  const status = await mongoHasActiveBreak(employeeId);
  return { open: status.hasActiveBreak, breakType: status.breakType };
}

export async function mongoCountOpenBreaks(employeeId: string | number): Promise<number> {
  const db = await getMongoDb();
  const ids = employeeIdValues(employeeId);
  const open = (endField: string) => ({
    employee_id: { $in: ids },
    $or: [{ [endField]: null }, { [endField]: { $exists: false } }, { [endField]: "" }],
  });
  const [breaks, prayer, rest, meeting] = await Promise.all([
    db.collection("breaks").countDocuments(open("break_end")),
    db.collection("prayer_breaks").countDocuments(open("prayer_break_end")),
    db.collection("refreshment_breaks").countDocuments(open("refreshment_break_end")),
    db.collection("meeting_breaks").countDocuments(open("meeting_break_end")),
  ]);
  return breaks + prayer + rest + meeting;
}

export async function withEmployeeBreakLock<T>(
  employeeId: string | number,
  fn: () => Promise<T>,
): Promise<T> {
  const db = await getMongoDb();
  const id = String(employeeId ?? "").trim();
  if (!id) throw new Error("Missing employee id");
  const col = db.collection<BreakLockDoc>(LOCK_COLLECTION);
  const now = new Date();
  const token = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  await col.deleteMany({ _id: id, expiresAt: { $lte: now } });
  try {
    await col.insertOne({
      _id: id,
      token,
      expiresAt: new Date(now.getTime() + LOCK_MS),
      createdAt: now,
    });
  } catch (err) {
    const code = (err as { code?: number })?.code;
    if (code === 11000) {
      const busy = new Error("BREAK_LOCK_BUSY");
      throw busy;
    }
    throw err;
  }
  try {
    return await fn();
  } finally {
    await col.deleteOne({ _id: id, token }).catch(() => undefined);
  }
}

type SqlConn = {
  execute: (sql: string, params?: unknown[]) => Promise<unknown>;
};

export async function sqlAnyOpenBreakLabel(
  conn: SqlConn,
  employeeId: string | number,
): Promise<string | null> {
  const checks: Array<[string, string, string]> = [
    ["breaks", "break_end", "Break"],
    ["prayer_breaks", "prayer_break_end", "Prayer Break"],
    ["refreshment_breaks", "refreshment_break_end", "Rest Room Break"],
    ["meeting_breaks", "meeting_break_end", "Meeting"],
  ];
  for (const [table, endCol, label] of checks) {
    const [rows] = (await conn.execute(
      `SELECT id FROM ${table} WHERE employee_id = ? AND ${endCol} IS NULL LIMIT 1`,
      [employeeId],
    )) as [Array<{ id: number }>, unknown];
    if (rows?.length) return label;
  }
  return null;
}
