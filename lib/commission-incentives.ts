import "server-only";
import { query } from "@/lib/db";
import { loadDeptHeadViewer } from "@/lib/dept-heads";
import { payrollDeptOwnedByHead, uniqueEmployeesById } from "@/lib/payroll-workflow-scope";
import { isCeoOrgRole, isManagerOrgRole } from "@/lib/org-role";
import {
  isFinanceDepartment,
  isHrDepartment,
} from "@/lib/access-control/hr-access";

export const COMMISSION_STATUSES = [
  "Draft",
  "Submitted",
  "Returned",
  "Approved",
  "Processed",
] as const;

export type CommissionStatus = (typeof COMMISSION_STATUSES)[number];

export type CommissionViewerKind = "admin" | "hr" | "ceo" | "manager";

export type CommissionViewer = {
  viewerId: string;
  kind: CommissionViewerKind;
  canManagerView: boolean;
  canHrView: boolean;
  canProcess: boolean;
  /** null = company-wide */
  allowedDepartments: string[] | null;
  viewerName: string;
};

export type CommissionAmountRow = {
  employee_id: string;
  employee_code: string | null;
  employee_name: string;
  pseudonym: string | null;
  kpi_add: number;
  sales_commission: number;
  existing_client_incentive: number;
  trainer_incentive: number;
  closer_commission: number;
  floor_incentive: number;
  note: string;
  total: number;
};

export type CommissionBatchView = {
  department: string;
  status: CommissionStatus;
  return_reason: string;
  edited_by_hr: boolean;
  employees: CommissionAmountRow[];
  team_total: number;
};

type EmpRow = {
  id: number;
  employee_code?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  pseudonym?: string | null;
  role?: string | null;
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
  kpi_add?: unknown;
  sales_commission?: unknown;
  existing_client_incentive?: unknown;
  trainer_incentive?: unknown;
  closer_commission?: unknown;
  floor_incentive?: unknown;
}): number {
  return (
    money(row.kpi_add) +
    money(row.sales_commission) +
    money(row.existing_client_incentive) +
    money(row.trainer_incentive) +
    money(row.closer_commission) +
    money(row.floor_incentive)
  );
}

export function currentPayrollMonth(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const year = parts.find((p) => p.type === "year")?.value || "";
  const month = parts.find((p) => p.type === "month")?.value || "";
  return `${year}-${month}`;
}

export function isPayrollMonth(value: string): boolean {
  return /^\d{4}-\d{2}$/.test(value);
}

let tablesReady = false;

export async function ensureCommissionIncentiveTables(): Promise<void> {
  if (tablesReady) return;
  await query(`
    CREATE TABLE IF NOT EXISTS commission_incentive_batches (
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
      UNIQUE KEY uniq_cib_month_dept (payroll_month, department_name),
      KEY idx_cib_month (payroll_month)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS commission_incentive_rows (
      id int(10) unsigned NOT NULL AUTO_INCREMENT,
      batch_id int(10) unsigned NOT NULL,
      employee_id varchar(64) NOT NULL,
      kpi_add decimal(12,2) NOT NULL DEFAULT 0,
      sales_commission decimal(12,2) NOT NULL DEFAULT 0,
      existing_client_incentive decimal(12,2) NOT NULL DEFAULT 0,
      trainer_incentive decimal(12,2) NOT NULL DEFAULT 0,
      closer_commission decimal(12,2) NOT NULL DEFAULT 0,
      floor_incentive decimal(12,2) NOT NULL DEFAULT 0,
      note varchar(500) DEFAULT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uniq_cir_batch_emp (batch_id, employee_id),
      KEY idx_cir_employee (employee_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  try {
    const cols = asRows<{ Field?: string; COLUMN_NAME?: string }>(
      await query(`SHOW COLUMNS FROM employee_commissions LIKE 'closer_commission'`),
    );
    if (!cols.length) {
      await query(
        `ALTER TABLE employee_commissions ADD COLUMN closer_commission decimal(10,2) DEFAULT 0.00 AFTER commission`,
      );
    }
  } catch {
    /* payroll table may be missing on a fresh DB */
  }
  tablesReady = true;
}

async function loadActiveEmployees(): Promise<EmpRow[]> {
  const [rows] = await query(
    `SELECT e.id, e.employee_code, e.first_name, e.last_name, e.pseudonym, e.role,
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

export async function resolveCommissionViewer(opts: {
  viewerId: string;
  adminViewer: boolean;
}): Promise<CommissionViewer | null> {
  if (opts.adminViewer) {
    return {
      viewerId: opts.viewerId || "admin",
      kind: "admin",
      canManagerView: true,
      canHrView: true,
      canProcess: true,
      allowedDepartments: null,
      viewerName: "Admin",
    };
  }

  const vid = String(opts.viewerId || "").trim();
  if (!vid || !/^\d+$/.test(vid)) return null;

  const employees = await loadActiveEmployees();
  const self = employees.find((e) => String(e.id) === vid);
  if (!self) return null;

  const viewerName = employeeName(self);
  const dept = String(self.department_name || "").trim();
  const head = await loadDeptHeadViewer(vid);
  const isHr = isHrDepartment(dept);
  const isFinance = isFinanceDepartment(dept);
  const isCeo = Boolean(head?.isDeptHeadCeo) || isCeoOrgRole(self.role);
  const isManager = isManagerOrgRole(self.role);

  if (isCeo) {
    const allowed = new Set<string>();
    if (head?.headHint) {
      for (const emp of employees) {
        const name = normDept(emp.department_name);
        if (payrollDeptOwnedByHead(emp.department_name, head.headHint)) allowed.add(name);
      }
    } else if (dept) {
      allowed.add(normDept(dept));
    }
    return {
      viewerId: vid,
      kind: "ceo",
      canManagerView: true,
      canHrView: false,
      canProcess: false,
      allowedDepartments: [...allowed].sort((a, b) => a.localeCompare(b)),
      viewerName,
    };
  }

  if (isHr) {
    return {
      viewerId: vid,
      kind: "hr",
      canManagerView: false,
      canHrView: true,
      canProcess: true,
      allowedDepartments: null,
      viewerName,
    };
  }

  if (isManager && dept) {
    return {
      viewerId: vid,
      kind: "manager",
      canManagerView: true,
      canHrView: false,
      canProcess: false,
      allowedDepartments: [normDept(dept)],
      viewerName,
    };
  }

  if (isFinance) {
    return {
      viewerId: vid,
      kind: "hr",
      canManagerView: false,
      canHrView: true,
      canProcess: true,
      allowedDepartments: null,
      viewerName,
    };
  }

  return null;
}

function departmentAllowed(viewer: CommissionViewer, department: string): boolean {
  if (viewer.allowedDepartments == null) return true;
  const want = normDept(department).toLowerCase();
  return viewer.allowedDepartments.some((d) => d.toLowerCase() === want);
}

async function loadBatch(month: string, department: string) {
  const [rows] = await query(
    `SELECT * FROM commission_incentive_batches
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
    `INSERT INTO commission_incentive_batches
      (payroll_month, department_name, status, edited_by_hr, updated_at)
     VALUES (?, ?, 'Draft', 0, ?)`,
    [month, department, nowStamp()],
  );
  const created = await loadBatch(month, department);
  if (!created) throw new Error("Could not create department batch");
  return created;
}

function statusOf(raw: unknown): CommissionStatus {
  const s = String(raw || "Draft");
  return (COMMISSION_STATUSES as readonly string[]).includes(s)
    ? (s as CommissionStatus)
    : "Draft";
}

export async function loadCommissionIncentiveBoard(opts: {
  month: string;
  viewer: CommissionViewer;
}): Promise<{
  departments: string[];
  batches: CommissionBatchView[];
}> {
  await ensureCommissionIncentiveTables();
  const employees = await loadActiveEmployees();
  const visible = employees.filter((emp) => {
    const dept = normDept(emp.department_name);
    return departmentAllowed(opts.viewer, dept);
  });

  const departments = [...new Set(visible.map((e) => normDept(e.department_name)))].sort(
    (a, b) => a.localeCompare(b),
  );

  const [batchRows] = await query(
    `SELECT * FROM commission_incentive_batches WHERE payroll_month = ?`,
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
      `SELECT * FROM commission_incentive_rows WHERE batch_id IN (${placeholders})`,
      batchIds,
    );
    for (const row of asRows<Record<string, unknown>>(saved)) {
      const bid = Number(row.batch_id);
      if (!savedByBatch.has(bid)) savedByBatch.set(bid, new Map());
      savedByBatch.get(bid)!.set(String(row.employee_id), row);
    }
  }

  const batches: CommissionBatchView[] = [];
  for (const department of departments) {
    const batch = batchesByDept.get(department);
    const saved = batch ? savedByBatch.get(Number(batch.id)) : undefined;
    const deptEmployees = visible.filter((e) => normDept(e.department_name) === department);
    const rows: CommissionAmountRow[] = deptEmployees.map((emp) => {
      const stored = saved?.get(String(emp.id));
      const amounts = {
        kpi_add: money(stored?.kpi_add),
        sales_commission: money(stored?.sales_commission),
        existing_client_incentive: money(stored?.existing_client_incentive),
        trainer_incentive: money(stored?.trainer_incentive),
        closer_commission: money(stored?.closer_commission),
        floor_incentive: money(stored?.floor_incentive),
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

function managerCanEdit(status: CommissionStatus): boolean {
  return status === "Draft" || status === "Returned";
}

function hrCanEdit(status: CommissionStatus): boolean {
  return status === "Submitted" || status === "Approved";
}

export async function saveCommissionAmounts(opts: {
  month: string;
  department: string;
  viewer: CommissionViewer;
  asHr: boolean;
  rows: Array<Partial<CommissionAmountRow> & { employee_id: string }>;
}): Promise<CommissionBatchView> {
  await ensureCommissionIncentiveTables();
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

  const board = await loadCommissionIncentiveBoard({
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
      `INSERT INTO commission_incentive_rows
        (batch_id, employee_id, kpi_add, sales_commission, existing_client_incentive,
         trainer_incentive, closer_commission, floor_incentive, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         kpi_add = VALUES(kpi_add),
         sales_commission = VALUES(sales_commission),
         existing_client_incentive = VALUES(existing_client_incentive),
         trainer_incentive = VALUES(trainer_incentive),
         closer_commission = VALUES(closer_commission),
         floor_incentive = VALUES(floor_incentive),
         note = VALUES(note)`,
      [
        batchId,
        employeeId,
        money(row.kpi_add),
        money(row.sales_commission),
        money(row.existing_client_incentive),
        money(row.trainer_incentive),
        money(row.closer_commission),
        money(row.floor_incentive),
        String(row.note || "").slice(0, 500),
      ],
    );
  }

  await query(
    `UPDATE commission_incentive_batches
     SET edited_by_hr = ?, updated_at = ?
     WHERE id = ?`,
    [opts.asHr ? 1 : Number(batch.edited_by_hr || 0), nowStamp(), batchId],
  );

  const refreshed = await loadCommissionIncentiveBoard({
    month: opts.month,
    viewer: opts.viewer,
  });
  const next = refreshed.batches.find((b) => b.department === department);
  if (!next) throw new Error("Department not found after save");
  return next;
}

export async function submitCommissionBatch(opts: {
  month: string;
  department: string;
  viewer: CommissionViewer;
}): Promise<CommissionBatchView> {
  if (!opts.viewer.canManagerView) {
    throw Object.assign(new Error("Manager view required"), { status: 403 });
  }
  const department = normDept(opts.department);
  if (!departmentAllowed(opts.viewer, department)) {
    throw Object.assign(new Error("Not allowed for this department"), { status: 403 });
  }
  const board = await loadCommissionIncentiveBoard({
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
  if (!current.employees.some((e) => e.total > 0)) {
    throw Object.assign(new Error("Enter at least one amount before submitting."), {
      status: 400,
    });
  }
  const batch = await ensureBatch(opts.month, department);
  await query(
    `UPDATE commission_incentive_batches
     SET status = 'Submitted', return_reason = NULL, submitted_by = ?, submitted_at = ?, updated_at = ?
     WHERE id = ?`,
    [opts.viewer.viewerId, nowStamp(), nowStamp(), Number(batch.id)],
  );
  const refreshed = await loadCommissionIncentiveBoard({
    month: opts.month,
    viewer: opts.viewer,
  });
  return refreshed.batches.find((b) => b.department === department)!;
}

export async function decideCommissionBatch(opts: {
  month: string;
  department: string;
  viewer: CommissionViewer;
  decision: "approve" | "return";
  reason?: string;
}): Promise<CommissionBatchView> {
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
      `UPDATE commission_incentive_batches
       SET status = 'Returned', return_reason = ?, decided_by = ?, decided_at = ?, updated_at = ?
       WHERE id = ?`,
      [reason.slice(0, 500), opts.viewer.viewerId, nowStamp(), nowStamp(), Number(batch.id)],
    );
  } else {
    await query(
      `UPDATE commission_incentive_batches
       SET status = 'Approved', return_reason = NULL, decided_by = ?, decided_at = ?, updated_at = ?
       WHERE id = ?`,
      [opts.viewer.viewerId, nowStamp(), nowStamp(), Number(batch.id)],
    );
  }
  const refreshed = await loadCommissionIncentiveBoard({
    month: opts.month,
    viewer: opts.viewer,
  });
  return refreshed.batches.find((b) => b.department === department)!;
}

async function upsertPayrollCommission(opts: {
  month: string;
  employeeId: string;
  row: CommissionAmountRow;
}) {
  const [year, monthNumber] = opts.month.split("-").map(Number);
  await ensureCommissionIncentiveTables();
  await query(
    `INSERT INTO employee_commissions
      (employee_id, month, year, month_number, kpi_add, commission, closer_commission,
       existing_client_incentive, trainer_incentive, floor_incentive)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       kpi_add = VALUES(kpi_add),
       commission = VALUES(commission),
       closer_commission = VALUES(closer_commission),
       existing_client_incentive = VALUES(existing_client_incentive),
       trainer_incentive = VALUES(trainer_incentive),
       floor_incentive = VALUES(floor_incentive),
       updated_at = CURRENT_TIMESTAMP`,
    [
      Number(opts.employeeId) || opts.employeeId,
      opts.month,
      year,
      monthNumber,
      opts.row.kpi_add,
      opts.row.sales_commission,
      opts.row.closer_commission,
      opts.row.existing_client_incentive,
      opts.row.trainer_incentive,
      opts.row.floor_incentive,
    ],
  );
}

export async function processCommissionBatches(opts: {
  month: string;
  viewer: CommissionViewer;
}): Promise<{ processed: string[]; csv: string }> {
  if (!opts.viewer.canProcess) {
    throw Object.assign(new Error("Only HR can process commissions into payroll"), {
      status: 403,
    });
  }
  const board = await loadCommissionIncentiveBoard({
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
      await upsertPayrollCommission({
        month: opts.month,
        employeeId: row.employee_id,
        row,
      });
    }
    await query(
      `UPDATE commission_incentive_batches
       SET status = 'Processed', processed_by = ?, processed_at = ?, updated_at = ?
       WHERE payroll_month = ? AND department_name = ?`,
      [opts.viewer.viewerId, nowStamp(), nowStamp(), opts.month, batch.department],
    );
    processed.push(batch.department);
  }

  const after = await loadCommissionIncentiveBoard({
    month: opts.month,
    viewer: opts.viewer,
  });
  return { processed, csv: buildProcessedCsv(opts.month, after.batches) };
}

export function buildProcessedCsv(month: string, batches: CommissionBatchView[]): string {
  const header = [
    "Month",
    "Department",
    "Employee ID",
    "Name",
    "KPI Add",
    "Sales Commission",
    "Existing Client Incentive",
    "Trainer Incentive",
    "Closer Commission",
    "Floor Incentive",
    "Total",
  ];
  const lines = [header.join(",")];
  for (const batch of batches.filter((b) => b.status === "Processed")) {
    for (const row of batch.employees) {
      lines.push(
        [
          month,
          `"${batch.department.replace(/"/g, '""')}"`,
          row.employee_id,
          `"${row.employee_name.replace(/"/g, '""')}"`,
          row.kpi_add,
          row.sales_commission,
          row.existing_client_incentive,
          row.trainer_incentive,
          row.closer_commission,
          row.floor_incentive,
          row.total,
        ].join(","),
      );
    }
  }
  return lines.join("\n");
}
