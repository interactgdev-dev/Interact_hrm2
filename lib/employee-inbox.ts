import type { RowDataPacket, ResultSetHeader } from "mysql2";
import { pool } from "@/lib/db";
import {
  TUNGSTEN_BREAK_ALERT_KIND,
  type TungstenBreakAlertDetails,
} from "@/lib/tungsten-break-alert-shared";

export const DOCUMENT_REMINDER_KIND = "document_reminder";

export type EmployeeInboxMessage = {
  id: number;
  kind: string;
  title: string;
  body: string;
  linkPath: string | null;
  readAt: string | null;
  createdAt: string | null;
  alert?: TungstenBreakAlertDetails;
};

let ensurePromise: Promise<void> | null = null;

export async function ensureEmployeeInboxTable(): Promise<void> {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      await pool.execute(`
        CREATE TABLE IF NOT EXISTS hrm_employee_inbox (
          id int(10) unsigned NOT NULL AUTO_INCREMENT,
          employee_id int(11) NOT NULL,
          kind varchar(40) NOT NULL DEFAULT 'notice',
          title varchar(180) NOT NULL,
          body varchar(1000) NOT NULL,
          link_path varchar(255) DEFAULT NULL,
          source_id int(10) unsigned DEFAULT NULL,
          read_at timestamp NULL DEFAULT NULL,
          created_at timestamp NOT NULL DEFAULT current_timestamp(),
          PRIMARY KEY (id),
          KEY idx_hrm_emp_inbox_emp (employee_id, created_at),
          KEY idx_hrm_emp_inbox_source (employee_id, kind, source_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
    })().catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  await ensurePromise;
}

function mapMessage(row: RowDataPacket): EmployeeInboxMessage {
  return {
    id: Number(row.id),
    kind: String(row.kind || "notice"),
    title: String(row.title || "Message"),
    body: String(row.body || ""),
    linkPath: row.link_path ? String(row.link_path) : null,
    readAt: row.read_at ? String(row.read_at) : null,
    createdAt: row.created_at ? String(row.created_at) : null,
  };
}

export async function insertInboxMessage(opts: {
  employeeId: number;
  kind: string;
  title: string;
  body: string;
  linkPath?: string | null;
  sourceId?: number | null;
  createdAt?: string | null;
}): Promise<number> {
  await ensureEmployeeInboxTable();
  const createdAt =
    opts.createdAt ||
    new Date().toISOString().slice(0, 19).replace("T", " ");
  const [result] = await pool.execute<ResultSetHeader>(
    `INSERT INTO hrm_employee_inbox
      (employee_id, kind, title, body, link_path, source_id, read_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
    [
      opts.employeeId,
      opts.kind,
      opts.title.slice(0, 180),
      opts.body.slice(0, 1000),
      opts.linkPath || null,
      opts.sourceId ?? null,
      createdAt,
    ],
  );
  return Number(result.insertId || 0);
}

export async function insertDocumentRequestInbox(
  employeeId: number,
  reminderId: number | null,
  docLabel?: string | null,
): Promise<void> {
  const label = String(docLabel || "").trim();
  await insertInboxMessage({
    employeeId,
    kind: DOCUMENT_REMINDER_KIND,
    title: label ? `Please upload ${label}` : "Mandatory documents pending",
    body: label
      ? `Human Resources has asked you to upload your ${label}. Please open My Documents and submit the file.`
      : "Human Resources has asked you to upload your pending mandatory documents. Please open My Documents and submit any missing files.",
    linkPath: "/employee-dashboard/my-documents",
    sourceId: reminderId,
  });
}

export async function insertDocumentReminderInbox(
  employeeId: number,
  reminderId: number | null,
  createdAt?: string | null,
): Promise<void> {
  await insertInboxMessage({
    employeeId,
    kind: DOCUMENT_REMINDER_KIND,
    title: "Mandatory documents pending",
    body: "Human Resources has asked you to upload your pending mandatory documents. Please open My Documents and submit any missing files.",
    linkPath: "/employee-dashboard/my-documents",
    sourceId: reminderId,
    createdAt: createdAt || null,
  });
}

async function backfillDocumentReminders(employeeId: number): Promise<void> {
  await ensureEmployeeInboxTable();
  let reminders: RowDataPacket[] = [];
  try {
    const [rows] = await pool.execute<RowDataPacket[]>(
      `SELECT id, created_at
       FROM hrm_employee_document_reminders
       WHERE employee_id = ?`,
      [employeeId],
    );
    reminders = rows;
  } catch {
    return;
  }
  if (!reminders.length) return;
  const [existing] = await pool.execute<RowDataPacket[]>(
    `SELECT source_id
     FROM hrm_employee_inbox
     WHERE employee_id = ? AND kind = ?`,
    [employeeId, DOCUMENT_REMINDER_KIND],
  );
  const seen = new Set(
    existing
      .map((row) => Number(row.source_id))
      .filter((id) => Number.isFinite(id) && id > 0),
  );
  for (const row of reminders) {
    const reminderId = Number(row.id);
    if (!Number.isFinite(reminderId) || reminderId <= 0 || seen.has(reminderId)) continue;
    await insertDocumentReminderInbox(
      employeeId,
      reminderId,
      row.created_at ? String(row.created_at) : null,
    );
    seen.add(reminderId);
  }
}

export async function listEmployeeInbox(
  employeeId: number,
): Promise<EmployeeInboxMessage[]> {
  await backfillDocumentReminders(employeeId);
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT id, kind, title, body, link_path, source_id, read_at, created_at
     FROM hrm_employee_inbox
     WHERE employee_id = ?
     ORDER BY created_at DESC, id DESC`,
    [employeeId],
  );
  const alertIds = rows
    .filter((row) => row.kind === TUNGSTEN_BREAK_ALERT_KIND)
    .map((row) => Number(row.source_id));
  if (!alertIds.length) return rows.map(mapMessage);

  // Re-check HR/CEO scope on every read; hide alerts if the check fails.
  let visible = new Map<number, TungstenBreakAlertDetails>();
  try {
    const { loadVisibleTungstenAlerts } = await import("@/lib/tungsten-break-alerts");
    visible = await loadVisibleTungstenAlerts(employeeId, alertIds);
  } catch (err) {
    console.error("[tungsten-alerts] could not load alerts:", err);
  }
  const out: EmployeeInboxMessage[] = [];
  for (const row of rows) {
    if (row.kind !== TUNGSTEN_BREAK_ALERT_KIND) {
      out.push(mapMessage(row));
      continue;
    }
    const alert = visible.get(Number(row.source_id));
    if (alert) out.push({ ...mapMessage(row), alert });
  }
  return out;
}

export async function countUnreadInbox(employeeId: number): Promise<number> {
  const messages = await listEmployeeInbox(employeeId);
  return messages.filter((message) => !message.readAt).length;
}

export async function markInboxRead(
  employeeId: number,
  messageId?: number | null,
): Promise<void> {
  await ensureEmployeeInboxTable();
  if (messageId && messageId > 0) {
    await pool.execute(
      `UPDATE hrm_employee_inbox
       SET read_at = NOW()
       WHERE employee_id = ? AND id = ? AND read_at IS NULL`,
      [employeeId, messageId],
    );
    return;
  }
  await pool.execute(
    `UPDATE hrm_employee_inbox
     SET read_at = NOW()
     WHERE employee_id = ? AND read_at IS NULL`,
    [employeeId],
  );
}

export async function markInboxUnread(employeeId: number): Promise<void> {
  await ensureEmployeeInboxTable();
  await pool.execute(
    `UPDATE hrm_employee_inbox
     SET read_at = NULL
     WHERE employee_id = ?`,
    [employeeId],
  );
}
