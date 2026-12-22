import { pool } from "@/lib/db";
import { broadcastWsEvent } from "@/lib/ws-broadcast";

export const FINANCIAL_REQUESTS_TABLE = "employee_financial_requests";

export type FinancialRequestType = "advance" | "loan";
export type FinancialRequestStatus = "pending" | "approved" | "rejected";

export type FinancialRequestRow = {
  id: number;
  employee_id: string;
  employee_name: string;
  request_type: FinancialRequestType;
  amount: number;
  installments: number | null;
  start_month: string | null;
  reason: string | null;
  status: FinancialRequestStatus;
  admin_remark: string | null;
  ceo_remarks: string | null;
  decision_by_employee_id: string | null;
  decision_by_name: string | null;
  decision_at: string | null;
  requested_at: string;
  updated_at: string;
};

async function columnExists(
  conn: Awaited<ReturnType<typeof pool.getConnection>>,
  table: string,
  column: string,
): Promise<boolean> {
  const [rows] = await conn.execute(
    `SELECT 1 AS ok
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = ?
       AND COLUMN_NAME = ?
     LIMIT 1`,
    [table, column],
  );
  return Array.isArray(rows) && rows.length > 0;
}

export async function ensureFinancialRequestsTable() {
  const conn = await pool.getConnection();
  try {
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS ${FINANCIAL_REQUESTS_TABLE} (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        employee_id VARCHAR(64) NOT NULL,
        employee_name VARCHAR(255) NOT NULL,
        request_type ENUM('advance', 'loan') NOT NULL,
        amount DECIMAL(12,2) NOT NULL,
        installments INT UNSIGNED NULL,
        start_month VARCHAR(7) NULL,
        reason TEXT NULL,
        status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
        admin_remark TEXT NULL,
        ceo_remarks TEXT NULL,
        decision_by_employee_id VARCHAR(64) NULL,
        decision_by_name VARCHAR(255) NULL,
        decision_at TIMESTAMP NULL,
        requested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_efr_status (status),
        KEY idx_efr_employee (employee_id),
        KEY idx_efr_type (request_type)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    const alters: Array<[string, string]> = [
      ["ceo_remarks", `ALTER TABLE ${FINANCIAL_REQUESTS_TABLE} ADD COLUMN ceo_remarks TEXT NULL`],
      [
        "decision_by_employee_id",
        `ALTER TABLE ${FINANCIAL_REQUESTS_TABLE} ADD COLUMN decision_by_employee_id VARCHAR(64) NULL`,
      ],
      [
        "decision_by_name",
        `ALTER TABLE ${FINANCIAL_REQUESTS_TABLE} ADD COLUMN decision_by_name VARCHAR(255) NULL`,
      ],
      [
        "decision_at",
        `ALTER TABLE ${FINANCIAL_REQUESTS_TABLE} ADD COLUMN decision_at TIMESTAMP NULL`,
      ],
    ];
    for (const [col, ddl] of alters) {
      if (!(await columnExists(conn, FINANCIAL_REQUESTS_TABLE, col))) {
        await conn.execute(ddl);
      }
    }
  } finally {
    conn.release();
  }
}

export function broadcastFinancialRequestUpdate() {
  broadcastWsEvent({ type: "financial_request_update" });
}
