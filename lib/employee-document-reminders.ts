import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "@/lib/db";
import { insertDocumentRequestInbox } from "@/lib/employee-inbox";

let ensurePromise: Promise<void> | null = null;

export async function ensureDocumentRemindersTable(): Promise<void> {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      await pool.execute(`
        CREATE TABLE IF NOT EXISTS hrm_employee_document_reminders (
          id int(10) unsigned NOT NULL AUTO_INCREMENT,
          employee_id int(11) NOT NULL,
          reminded_by varchar(128) DEFAULT NULL,
          created_at timestamp NOT NULL DEFAULT current_timestamp(),
          PRIMARY KEY (id),
          KEY idx_hrm_emp_doc_remind_emp (employee_id, created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
    })().catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  await ensurePromise;
}

export async function latestDocumentReminderAt(
  employeeId: number,
): Promise<string | null> {
  await ensureDocumentRemindersTable();
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT created_at
     FROM hrm_employee_document_reminders
     WHERE employee_id = ?
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [employeeId],
  );
  const raw = rows[0]?.created_at;
  return raw ? String(raw) : null;
}

export async function latestDocumentRemindersByEmployee(
  employeeIds: number[],
): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  if (!employeeIds.length) return map;
  await ensureDocumentRemindersTable();
  const idSet = new Set(employeeIds);
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT employee_id, created_at
     FROM hrm_employee_document_reminders
     ORDER BY created_at DESC, id DESC`,
  );
  for (const row of rows) {
    const id = Number(row.employee_id);
    if (idSet.has(id) && !map.has(id) && row.created_at) {
      map.set(id, String(row.created_at));
    }
  }
  return map;
}

export async function insertDocumentReminders(
  employeeIds: number[],
  remindedBy: string,
  docLabel?: string | null,
): Promise<number> {
  if (!employeeIds.length) return 0;
  await ensureDocumentRemindersTable();
  let inserted = 0;
  for (const employeeId of employeeIds) {
    const [result] = await pool.execute<ResultSetHeader>(
      `INSERT INTO hrm_employee_document_reminders (employee_id, reminded_by)
       VALUES (?, ?)`,
      [employeeId, remindedBy || null],
    );
    const reminderId = Number(result.insertId || 0) || null;
    await insertDocumentRequestInbox(employeeId, reminderId, docLabel);
    inserted += 1;
  }
  return inserted;
}
