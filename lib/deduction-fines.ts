import "server-only";
import { query } from "@/lib/db";
import { uniqueEmployeesById } from "@/lib/payroll-workflow-scope";
import {
  currentPayrollMonth,
  isPayrollMonth,
  resolveCommissionViewer,
  type CommissionViewer,
} from "@/lib/commission-incentives";

export { currentPayrollMonth, isPayrollMonth };

export const DEDUCTION_STATUSES = [
  "Draft",
  "Submitted",
  "Returned",
  "Approved",
  "Processed",
] as const;

export type DeductionStatus = (typeof DEDUCTION_STATUSES)[number];

export type DeductionViewer = CommissionViewer;

export type DeductionAmountRow = {
  employee_id: string;
  employee_code: string | null;
  employee_name: string;
  pseudonym: string | null;
  break_exceed_ded: number;
  kpis_ded: number;
  fine: number;
  other_ded: number;
  note: string;
  total: number;
};

export type DeductionBatchView = {
  department: string;
  status: DeductionStatus;
  return_reason: string;
  edited_by_hr: boolean;
  employees: DeductionAmountRow[];
  team_total: number;
};

type EmpRow = {
  id: number;
  employee_code?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  pseudonym?: string | null;
  department_name?: string | null;
};

function asRows<T>(result: unknown): T[] {
  if (Array.isArray(result) && Array.isArray((result as unknown[])[0])) {
    return (result as unknown[])[0] as T[];
  }
  if (Array.isArray(result)) return result as T[];
  return [];
}

function money(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100) / 100;
}

function nowStamp(): string {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

function normDept(name: string | null | undefined): string {
  return String(name || "").trim() || "Unassigned";
}

function rowTotal(row: {
  break_exceed_ded?: unknown;
  kpis_ded?: unknown;
  fine?: unknown;
  other_ded?: unknown;
}): number {
  return (
    money(row.break_exceed_ded) +
    money(row.kpis_ded) +
    money(row.fine) +
    money(row.other_ded)
  );
}

let tablesReady = false;

async function ensureAdjustmentColumn(column: string, ddl: string) {
  const allowed = new Set(["break_exceed_ded", "kpis_ded", "fine", "other_ded"]);
  if (!allowed.has(column)) return;
  try {
    const cols = asRows<{ Field?: string }>(
      await query(`SHOW COLUMNS FROM monthly_payroll_adjustments LIKE '${column}'`),
    );
    if (!cols.length) {
      await query(ddl);
    }
  } catch {
    /* payroll table may be missing on a fresh DB */
  }
}

export async function ensureDeductionFineTables(): Promise<void> {
  if (tablesReady) return;
  await query(`
    CREATE TABLE IF NOT EXISTS deduction_fine_batches (
      id int(10) unsigned NOT NULL AUTO_INCREMENT,
      payroll_month varchar(7) NOT NULL,
      department_name varchar(191) NOT NULL,
      status varchar(32) NOT NULL DEFAULT 'Draft',
      return_reason varchar(500) DEFAULT NULL,
      edited_by_hr tinyint(1) NOT NULL DEFAULT 0,
      submitted_by varchar(64) DEFAULT NULL,
      submitted_at varchar(32) DEFAULT NULL,
      decided_by varchar(64) DEFAULT NULL,
      decided_at varchar(32) DEFAULT NULL,
      processed_by varchar(64) DEFAULT NULL,
      processed_at varchar(32) DEFAULT NULL,
      updated_at varchar(32) DEFAULT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uniq_dfb_month_dept (payroll_month, department_name),
      KEY idx_dfb_month (payroll_month)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS deduction_fine_rows (
      id int(10) unsigned NOT NULL AUTO_INCREMENT,
      batch_id int(10) unsigned NOT NULL,
      employee_id varchar(64) NOT NULL,
      break_exceed_ded decimal(12,2) NOT NULL DEFAULT 0,
      kpis_ded decimal(12,2) NOT NULL DEFAULT 0,
      fine decimal(12,2) NOT NULL DEFAULT 0,
      other_ded decimal(12,2) NOT NULL DEFAULT 0,
      note varchar(500) DEFAULT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uniq_dfr_batch_emp (batch_id, employee_id),
      KEY idx_dfr_employee (employee_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await ensureAdjustmentColumn(
    "break_exceed_ded",
    `ALTER TABLE monthly_payroll_adjustments ADD COLUMN break_exceed_ded decimal(12,2) DEFAULT NULL AFTER medical_claims`,
  );
  await ensureAdjustmentColumn(
    "kpis_ded",
    `ALTER TABLE monthly_payroll_adjustments ADD COLUMN kpis_ded decimal(12,2) DEFAULT NULL AFTER break_exceed_ded`,
  );
  await ensureAdjustmentColumn(
    "fine",
    `ALTER TABLE monthly_payroll_adjustments ADD COLUMN fine decimal(12,2) DEFAULT NULL AFTER kpis_ded`,
  );
  await ensureAdjustmentColumn(
    "other_ded",
    `ALTER TABLE monthly_payroll_adjustments ADD COLUMN other_ded decimal(12,2) DEFAULT NULL AFTER fine`,
  );
  tablesReady = true;
}

async function loadActiveEmployees(): Promise<EmpRow[]> {
  const [rows] = await query(
    `SELECT e.id, e.employee_code, e.first_name, e.last_name, e.pseudonym,
            COALESCE(d.name, j.job_category) AS department_name
     FROM hrm_employees e
     LEFT JOIN employee_jobs j ON e.id = j.employee_id
     LEFT JOIN departments d ON j.department_id = d.id
     WHERE e.status IS NULL OR e.status IN ('enabled', 'active', 'Enabled', 'Active')
     ORDER BY e.first_name ASC, e.last_name ASC, e.id ASC`,
  );
  return uniqueEmployeesById(asRows<EmpRow>(rows));
}

function employeeName(row: EmpRow): string {
  return (
    `${String(row.first_name || "").trim()} ${String(row.last_name || "").trim()}`.trim() ||
    `Employee ${row.id}`
  );
}

export async function resolveDeductionViewer(opts: {
  viewerId: string;
  adminViewer: boolean;
}): Promise<DeductionViewer | null> {
  return resolveCommissionViewer(opts);
}

function departmentAllowed(viewer: DeductionViewer, department: string): boolean {
  if (viewer.allowedDepartments == null) return true;
  const want = normDept(department).toLowerCase();
  return viewer.allowedDepartments.some((d) => d.toLowerCase() === want);
}

async function loadBatch(month: string, department: string) {
  const [rows] = await query(
    `SELECT * FROM deduction_fine_batches
     WHERE payroll_month = ? AND department_name = ?
     LIMIT 1`,
    [month, department],
  );
  return asRows<Record<string, unknown>>(rows)[0] || null;
}

async function ensureBatch(month: string, department: string) {
  const existing = await loadBatch(month, department);
  if (existing) return existing;
  await query(
    `INSERT INTO deduction_fine_batches
      (payroll_month, department_name, status, edited_by_hr, updated_at)
     VALUES (?, ?, 'Draft', 0, ?)`,
    [month, department, nowStamp()],
  );
  const created = await loadBatch(month, department);
  if (!created) throw new Error("Could not create department batch");
  return created;
}

function statusOf(raw: unknown): DeductionStatus {
  const s = String(raw || "Draft");
  return (DEDUCTION_STATUSES as readonly string[]).includes(s)
    ? (s as DeductionStatus)
    : "Draft";
}

export async function loadDeductionFineBoard(opts: {
  month: string;
  viewer: DeductionViewer;
}): Promise<{
  departments: string[];
  batches: DeductionBatchView[];
}> {
  await ensureDeductionFineTables();
  const employees = await loadActiveEmployees();
  const visible = employees.filter((emp) => {
    const dept = normDept(emp.department_name);
    return departmentAllowed(opts.viewer, dept);
  });

  const departments = [...new Set(visible.map((e) => normDept(e.department_name)))].sort(
    (a, b) => a.localeCompare(b),
  );

  const [batchRows] = await query(
    `SELECT * FROM deduction_fine_batches WHERE payroll_month = ?`,
    [opts.month],
  );
  const batchesByDept = new Map<string, Record<string, unknown>>();
  for (const row of asRows<Record<string, unknown>>(batchRows)) {
    batchesByDept.set(normDept(String(row.department_name || "")), row);
  }

  const batchIds = [...batchesByDept.values()]
    .map((b) => Number(b.id))
    .filter((id) => Number.isFinite(id) && id > 0);
  const savedByBatch = new Map<number, Map<string, Record<string, unknown>>>();
  if (batchIds.length) {
    const placeholders = batchIds.map(() => "?").join(",");
    const [saved] = await query(
      `SELECT * FROM deduction_fine_rows WHERE batch_id IN (${placeholders})`,
      batchIds,
    );
    for (const row of asRows<Record<string, unknown>>(saved)) {
      const bid = Number(row.batch_id);
      if (!savedByBatch.has(bid)) savedByBatch.set(bid, new Map());
      savedByBatch.get(bid)!.set(String(row.employee_id), row);
    }
  }

  const batches: DeductionBatchView[] = [];
  for (const department of departments) {
    const batch = batchesByDept.get(department);
    const saved = batch ? savedByBatch.get(Number(batch.id)) : undefined;
    const deptEmployees = visible.filter((e) => normDept(e.department_name) === department);
    const rows: DeductionAmountRow[] = deptEmployees.map((emp) => {
      const stored = saved?.get(String(emp.id));
      const amounts = {
        break_exceed_ded: money(stored?.break_exceed_ded),
        kpis_ded: money(stored?.kpis_ded),
        fine: money(stored?.fine),
        other_ded: money(stored?.other_ded),
      };
      return {
        employee_id: String(emp.id),
        employee_code: emp.employee_code ? String(emp.employee_code) : null,
        employee_name: employeeName(emp),
        pseudonym: emp.pseudonym ? String(emp.pseudonym).trim() || null : null,
        ...amounts,
        note: stored?.note ? String(stored.note) : "",
        total: rowTotal(amounts),
      };
    });
    batches.push({
      department,
      status: statusOf(batch?.status),
      return_reason: batch?.return_reason ? String(batch.return_reason) : "",
      edited_by_hr: Boolean(Number(batch?.edited_by_hr || 0)),
      employees: rows,
      team_total: rows.reduce((sum, r) => sum + r.total, 0),
    });
  }

  return { departments, batches };
}

function managerCanEdit(status: DeductionStatus): boolean {
  return status === "Draft" || status === "Returned";
}

function hrCanEdit(status: DeductionStatus): boolean {
  return status === "Submitted" || status === "Approved";
}

export async function saveDeductionAmounts(opts: {
  month: string;
  department: string;
  viewer: DeductionViewer;
  asHr: boolean;
  rows: Array<Partial<DeductionAmountRow> & { employee_id: string }>;
}): Promise<DeductionBatchView> {
  await ensureDeductionFineTables();
  const department = normDept(opts.department);
  if (!departmentAllowed(opts.viewer, department)) {
    throw Object.assign(new Error("Not allowed for this department"), { status: 403 });
  }
  if (opts.asHr) {
    if (!opts.viewer.canHrView) {
      throw Object.assign(new Error("HR view required"), { status: 403 });
    }
  } else if (!opts.viewer.canManagerView) {
    throw Object.assign(new Error("Manager view required"), { status: 403 });
  }

  const batch = await ensureBatch(opts.month, department);
  const status = statusOf(batch.status);
  if (opts.asHr) {
    if (!hrCanEdit(status)) {
      throw Object.assign(new Error("HR can edit only Submitted or Approved amounts"), {
        status: 400,
      });
    }
  } else if (!managerCanEdit(status)) {
    throw Object.assign(new Error("Amounts are locked after submit"), { status: 400 });
  }

  const board = await loadDeductionFineBoard({
    month: opts.month,
    viewer: opts.viewer,
  });
  const current = board.batches.find((b) => b.department === department);
  const allowedIds = new Set((current?.employees || []).map((e) => e.employee_id));
  const batchId = Number(batch.id);

  for (const row of opts.rows) {
    const employeeId = String(row.employee_id || "").trim();
    if (!employeeId || !allowedIds.has(employeeId)) {
      throw Object.assign(new Error("Employee is outside this department"), { status: 403 });
    }
    await query(
      `INSERT INTO deduction_fine_rows
        (batch_id, employee_id, break_exceed_ded, kpis_ded, fine, other_ded, note)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         break_exceed_ded = VALUES(break_exceed_ded),
         kpis_ded = VALUES(kpis_ded),
         fine = VALUES(fine),
         other_ded = VALUES(other_ded),
         note = VALUES(note)`,
      [
        batchId,
        employeeId,
        money(row.break_exceed_ded),
        money(row.kpis_ded),
        money(row.fine),
        money(row.other_ded),
        String(row.note || "").slice(0, 500),
      ],
    );
  }

  await query(
    `UPDATE deduction_fine_batches
     SET edited_by_hr = ?, updated_at = ?
     WHERE id = ?`,
    [opts.asHr ? 1 : Number(batch.edited_by_hr || 0), nowStamp(), batchId],
  );

  const refreshed = await loadDeductionFineBoard({
    month: opts.month,
    viewer: opts.viewer,
  });
  const next = refreshed.batches.find((b) => b.department === department);
  if (!next) throw new Error("Department not found after save");
  return next;
}

export async function submitDeductionBatch(opts: {
  month: string;
  department: string;
  viewer: DeductionViewer;
}): Promise<DeductionBatchView> {
  if (!opts.viewer.canManagerView) {
    throw Object.assign(new Error("Manager view required"), { status: 403 });
  }
  const department = normDept(opts.department);
  if (!departmentAllowed(opts.viewer, department)) {
    throw Object.assign(new Error("Not allowed for this department"), { status: 403 });
  }
  const board = await loadDeductionFineBoard({
    month: opts.month,
    viewer: opts.viewer,
  });
  const current = board.batches.find((b) => b.department === department);
  if (!current) {
    throw Object.assign(new Error("Department not found"), { status: 404 });
  }
  if (!managerCanEdit(current.status)) {
    throw Object.assign(new Error("This department is already submitted"), { status: 400 });
  }
  const batch = await ensureBatch(opts.month, department);
  await query(
    `UPDATE deduction_fine_batches
     SET status = 'Submitted', return_reason = NULL, submitted_by = ?, submitted_at = ?, updated_at = ?
     WHERE id = ?`,
    [opts.viewer.viewerId, nowStamp(), nowStamp(), Number(batch.id)],
  );
  const refreshed = await loadDeductionFineBoard({
    month: opts.month,
    viewer: opts.viewer,
  });
  return refreshed.batches.find((b) => b.department === department)!;
}

export async function decideDeductionBatch(opts: {
  month: string;
  department: string;
  viewer: DeductionViewer;
  decision: "approve" | "return";
  reason?: string;
}): Promise<DeductionBatchView> {
  if (!opts.viewer.canHrView) {
    throw Object.assign(new Error("HR view required"), { status: 403 });
  }
  const department = normDept(opts.department);
  if (!departmentAllowed(opts.viewer, department)) {
    throw Object.assign(new Error("Not allowed for this department"), { status: 403 });
  }
  const batch = await loadBatch(opts.month, department);
  if (!batch) {
    throw Object.assign(new Error("Department has not been submitted"), { status: 400 });
  }
  if (statusOf(batch.status) !== "Submitted") {
    throw Object.assign(new Error("Only Submitted departments can be approved or returned"), {
      status: 400,
    });
  }
  if (opts.decision === "return") {
    const reason = String(opts.reason || "").trim();
    if (!reason) {
      throw Object.assign(new Error("Write a reason so the manager knows what to fix."), {
        status: 400,
      });
    }
    await query(
      `UPDATE deduction_fine_batches
       SET status = 'Returned', return_reason = ?, decided_by = ?, decided_at = ?, updated_at = ?
       WHERE id = ?`,
      [reason.slice(0, 500), opts.viewer.viewerId, nowStamp(), nowStamp(), Number(batch.id)],
    );
  } else {
    await query(
      `UPDATE deduction_fine_batches
       SET status = 'Approved', return_reason = NULL, decided_by = ?, decided_at = ?, updated_at = ?
       WHERE id = ?`,
      [opts.viewer.viewerId, nowStamp(), nowStamp(), Number(batch.id)],
    );
  }
  const refreshed = await loadDeductionFineBoard({
    month: opts.month,
    viewer: opts.viewer,
  });
  return refreshed.batches.find((b) => b.department === department)!;
}

async function upsertPayrollDeductions(opts: {
  month: string;
  employeeId: string;
  row: DeductionAmountRow;
}) {
  await ensureDeductionFineTables();
  await query(
    `INSERT INTO monthly_payroll_adjustments
      (employee_id, month, break_exceed_ded, kpis_ded, fine, other_ded)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       break_exceed_ded = VALUES(break_exceed_ded),
       kpis_ded = VALUES(kpis_ded),
       fine = VALUES(fine),
       other_ded = VALUES(other_ded)`,
    [
      opts.employeeId,
      opts.month,
      opts.row.break_exceed_ded,
      opts.row.kpis_ded,
      opts.row.fine,
      opts.row.other_ded,
    ],
  );
}

export async function processDeductionBatches(opts: {
  month: string;
  viewer: DeductionViewer;
}): Promise<{ processed: string[] }> {
  if (!opts.viewer.canProcess) {
    throw Object.assign(new Error("Only HR can process deductions into payroll"), {
      status: 403,
    });
  }
  const board = await loadDeductionFineBoard({
    month: opts.month,
    viewer: opts.viewer,
  });
  const ready = board.batches.filter((b) => b.status === "Approved");
  if (!ready.length) {
    throw Object.assign(new Error("No approved departments are waiting for payroll"), {
      status: 400,
    });
  }

  const processed: string[] = [];
  for (const batch of ready) {
    if (!departmentAllowed(opts.viewer, batch.department)) continue;
    for (const row of batch.employees) {
      if (!(row.total > 0)) continue;
      await upsertPayrollDeductions({
        month: opts.month,
        employeeId: row.employee_id,
        row,
      });
    }
    await query(
      `UPDATE deduction_fine_batches
       SET status = 'Processed', processed_by = ?, processed_at = ?, updated_at = ?
       WHERE payroll_month = ? AND department_name = ?`,
      [opts.viewer.viewerId, nowStamp(), nowStamp(), opts.month, batch.department],
    );
    processed.push(batch.department);
  }

  return { processed };
}
