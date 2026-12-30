import { getDbDriver, pool, query } from "@/lib/db";
import { getDateStringInTimeZone } from "@/lib/timezone";
import {
  resolveFinancialApproverContext,
  rowInFinancialScope,
  type FinancialApproverContext,
} from "@/lib/financial-request-scope";
import { broadcastFinancialRequestUpdate } from "@/lib/financial-requests-table";
import { payrollDeptOwnedByHead } from "@/lib/payroll-workflow-scope";

export const PAYROLL_LOAN_ADVANCE_PROCESSED_TABLE =
  "payroll_loan_advance_processed";

/** First payroll month that waits for Reports → Process. Earlier months keep the old calculation. */
export const LOAN_ADVANCE_PROCESS_START_MONTH = "2026-12";

export type LoanAdvanceReportType = "advance" | "loan";

export type LoanAdvanceReportRow = {
  employee_id: string;
  employee_code: string | null;
  employee_name: string;
  pseudonym: string | null;
  department_name: string | null;
  payroll_month: string;
  item_type: LoanAdvanceReportType;
  amount: number;
  status: "Pending" | "Processed";
  processed: boolean;
};

type AmountMaps = {
  advances: Map<string, number>;
  loans: Map<string, number>;
};

type Row = Record<string, unknown>;

function asRows<T>(result: unknown): T[] {
  if (Array.isArray(result) && Array.isArray((result as unknown[])[0])) {
    return (result as unknown[])[0] as T[];
  }
  if (Array.isArray(result)) return result as T[];
  return [];
}

async function select(sql: string, params: unknown[] = []): Promise<Row[]> {
  const [rows] = await query(sql, params);
  return asRows<Row>(rows);
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function statusOf(v: unknown, fallback: string) {
  return String(v || fallback).trim().toLowerCase() || fallback;
}

const CLOSED = new Set(["paid", "stop", "stopped", "cancelled", "canceled", "closed", "cleared"]);

function canonicalId(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (/^\d+$/.test(s)) return String(Number(s));
  return s;
}

export function currentPayrollMonth(): string {
  return getDateStringInTimeZone(new Date()).slice(0, 7);
}

function isYearMonth(value: string) {
  return /^\d{4}-\d{2}$/.test(value);
}

function isYearMonthDay(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function shiftMonth(ym: string, by: number) {
  const [year, month] = ym.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1 + by, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** DB timestamps are UTC; payroll months follow Pakistan time. */
function monthOfTimestamp(value: unknown): string {
  if (!value) return "";
  if (value instanceof Date) return getDateStringInTimeZone(value).slice(0, 7);
  const s = String(value).trim();
  if (!/^\d{4}-\d{2}/.test(s)) return "";
  if (getDbDriver() !== "mongo") return s.slice(0, 7);
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(s);
  if (!m) return s.slice(0, 7);
  const d = new Date(`${m[1]}T${m[2]}Z`);
  return Number.isNaN(d.getTime()) ? s.slice(0, 7) : getDateStringInTimeZone(d).slice(0, 7);
}

export function monthsOverlappingDateRange(fromDate: string, toDate: string): string[] {
  let start = String(fromDate || "").trim();
  let end = String(toDate || "").trim();
  if (start && !isYearMonthDay(start)) start = "";
  if (end && !isYearMonthDay(end)) end = "";
  if (!start && !end) return [];
  if (!start) start = end;
  if (!end) end = start;
  if (start > end) {
    const swap = start;
    start = end;
    end = swap;
  }
  const months: string[] = [];
  let cursor = start.slice(0, 7);
  const last = end.slice(0, 7);
  while (cursor <= last && months.length < 36) {
    months.push(cursor);
    cursor = shiftMonth(cursor, 1);
  }
  return months;
}

export function resolveLoanAdvanceReportMonths(opts: {
  month?: string;
  fromDate?: string;
  toDate?: string;
}): string[] {
  const fromDate = String(opts.fromDate || "").trim();
  const toDate = String(opts.toDate || "").trim();
  if (fromDate || toDate) {
    return monthsOverlappingDateRange(fromDate, toDate);
  }
  const month = String(opts.month || "").trim() || currentPayrollMonth();
  return isYearMonth(month) ? [month] : [];
}

let tableReady = false;

export async function ensurePayrollLoanAdvanceProcessedTable() {
  if (tableReady) return;
  const conn = await pool.getConnection();
  try {
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS ${PAYROLL_LOAN_ADVANCE_PROCESSED_TABLE} (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        payroll_month VARCHAR(7) NOT NULL,
        employee_id VARCHAR(64) NOT NULL,
        item_type VARCHAR(16) NOT NULL,
        amount DECIMAL(12,2) NOT NULL DEFAULT 0,
        processed_at VARCHAR(32) NOT NULL,
        processed_by VARCHAR(64) NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uniq_pla_processed (payroll_month, employee_id, item_type),
        KEY idx_pla_processed_month (payroll_month)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    try {
      await conn.execute(
        `ALTER TABLE ${PAYROLL_LOAN_ADVANCE_PROCESSED_TABLE}
         ADD COLUMN amount DECIMAL(12,2) NOT NULL DEFAULT 0 AFTER item_type`,
      );
    } catch {
      /* column already exists */
    }
    tableReady = true;
  } finally {
    conn.release();
  }
}

function idVariants(employeeId: string): Array<string | number> {
  const id = canonicalId(employeeId);
  if (/^\d+$/.test(id)) return [id, Number(id)];
  return id ? [id] : [];
}

function marks(list: unknown[]) {
  return list.map(() => "?").join(",");
}

/** Months from go-live onward only reach payroll after Process, and stay that way after month end. */
export function monthRequiresLoanAdvanceProcess(month: string): boolean {
  return isYearMonth(month) && month >= LOAN_ADVANCE_PROCESS_START_MONTH;
}

/** Payroll is often finalized early next month, so earlier gated months can still be processed. */
export function monthCanBeProcessed(month: string): boolean {
  return monthRequiresLoanAdvanceProcess(month) && month <= currentPayrollMonth();
}

export async function loadProcessedLoanAdvanceMaps(month: string): Promise<AmountMaps> {
  const advances = new Map<string, number>();
  const loans = new Map<string, number>();
  await ensurePayrollLoanAdvanceProcessedTable();
  const rows = await select(
    `SELECT employee_id, item_type, amount
     FROM ${PAYROLL_LOAN_ADVANCE_PROCESSED_TABLE}
     WHERE payroll_month = ?`,
    [month],
  );
  for (const row of rows) {
    const id = canonicalId(row.employee_id);
    const type = String(row.item_type || "").toLowerCase();
    const amount = num(row.amount);
    if (!id || !(amount > 0)) continue;
    const target = type === "advance" ? advances : type === "loan" ? loans : null;
    // One processed amount per employee, month and type.
    if (target && !target.has(id)) target.set(id, amount);
  }
  return { advances, loans };
}

/** Monthly Payroll source for gated months: only processed amounts. */
export async function loadPayrollLoanAdvanceMaps(month: string): Promise<{
  advances: Record<string, number>;
  loans: Record<string, number>;
}> {
  const maps = await loadProcessedLoanAdvanceMaps(month);
  return {
    advances: Object.fromEntries(maps.advances),
    loans: Object.fromEntries(maps.loans),
  };
}

/**
 * Drop a processed amount when its installment or advance is reopened or deleted.
 * Deleting whole loans/advances only clears the current and previous month.
 */
export async function clearProcessedLoanAdvance(
  employeeId: string | number,
  itemType: LoanAdvanceReportType,
  opts: { month?: string; deletedMonths?: string[] } = {},
) {
  const id = canonicalId(employeeId);
  if (!id) return;
  const current = currentPayrollMonth();
  const months = opts.month
    ? [opts.month]
    : [current, shiftMonth(current, -1)].filter(
        (m) => !opts.deletedMonths || opts.deletedMonths.includes(m),
      );
  try {
    await ensurePayrollLoanAdvanceProcessedTable();
    for (const m of months) {
      if (!monthRequiresLoanAdvanceProcess(m)) continue;
      await query(
        `DELETE FROM ${PAYROLL_LOAN_ADVANCE_PROCESSED_TABLE}
         WHERE payroll_month = ? AND employee_id = ? AND item_type = ?`,
        [m, id, itemType],
      );
    }
  } catch (error) {
    console.error("clearProcessedLoanAdvance", error);
  }
}

type EmployeeMeta = {
  name: string;
  pseudonym: string | null;
  code: string | null;
  department: string | null;
};

async function loadEmployeeMeta(ids: string[]) {
  const meta = new Map<string, EmployeeMeta>();
  const clean = [...new Set(ids.map(canonicalId).filter(Boolean))];
  if (!clean.length) return meta;
  const idParams = clean.flatMap(idVariants);
  const rows = await select(
    `SELECT e.id, e.employee_code, e.first_name, e.last_name, e.pseudonym,
            d.name AS department_name, j.job_category
     FROM hrm_employees e
     LEFT JOIN employee_jobs j ON e.id = j.employee_id
     LEFT JOIN departments d ON j.department_id = d.id
     WHERE e.id IN (${marks(idParams)})`,
    idParams,
  );
  for (const row of rows) {
    const id = canonicalId(row.id);
    const legal = `${String(row.first_name || "").trim()} ${String(row.last_name || "").trim()}`.trim();
    const pseudo = String(row.pseudonym || "").trim();
    const department =
      String(row.department_name || "").trim() ||
      String(row.job_category || "").trim() ||
      null;
    if (meta.get(id)?.department && !department) continue;
    meta.set(id, {
      name: legal || pseudo || `Employee ${id}`,
      pseudonym: pseudo || null,
      code: String(row.employee_code || "").trim() || null,
      department,
    });
  }
  return meta;
}

function loanPayable(row: Row) {
  return num(row.payable_this_month ?? row.original_amount);
}

async function loadLegacyAdvances(employeeId?: string): Promise<Row[]> {
  const ids = employeeId ? idVariants(employeeId) : [];
  const where = ids.length ? ` WHERE employee_id IN (${marks(ids)})` : "";
  const rows = await select(`SELECT * FROM advance_salary${where}`, ids);
  return rows.sort((a, b) => num(b.id) - num(a.id));
}

async function loadLedgerAdvances(month: string, employeeId?: string): Promise<Row[]> {
  const ids = employeeId ? idVariants(employeeId) : [];
  const extra = ids.length ? ` AND employee_id IN (${marks(ids)})` : "";
  const rows = await select(
    `SELECT id, employee_id, amount, status FROM employee_advances WHERE payroll_month = ?${extra}`,
    [month, ...ids],
  );
  return rows.sort((a, b) => num(b.id) - num(a.id));
}

/**
 * Pending rows for one month, read from the same installment and advance
 * records the Loan & Advance page shows.
 */
export async function loadPendingLoanAdvanceForMonth(month: string): Promise<AmountMaps> {
  const advances = new Map<string, number>();
  const loans = new Map<string, number>();

  const installments = await select(
    `SELECT employee_id, original_amount, payable_this_month, status
     FROM loan_installments WHERE month = ?`,
    [month],
  );
  for (const row of installments) {
    const id = canonicalId(row.employee_id);
    if (!id || CLOSED.has(statusOf(row.status, "pending"))) continue;
    const amount = loanPayable(row);
    if (amount > 0) loans.set(id, round2((loans.get(id) || 0) + amount));
  }

  const [ledger, legacy] = await Promise.all([loadLedgerAdvances(month), loadLegacyAdvances()]);
  const inLedger = new Set<string>();
  for (const row of ledger) {
    const id = canonicalId(row.employee_id);
    if (!id) continue;
    inLedger.add(id);
    if (CLOSED.has(statusOf(row.status, "active"))) continue;
    const amount = num(row.amount);
    if (amount > 0) advances.set(id, Math.max(advances.get(id) || 0, amount));
  }
  for (const row of legacy) {
    const id = canonicalId(row.employee_id);
    if (!id || inLedger.has(id) || monthOfTimestamp(row.created_at) !== month) continue;
    if (CLOSED.has(statusOf(row.status, "active"))) continue;
    const amount = num(row.advance_amount);
    if (amount > 0) advances.set(id, Math.max(advances.get(id) || 0, amount));
  }

  return { advances, loans };
}

/** Number of loan/advance items still waiting for Process in a gated month. */
export async function countPendingLoanAdvance(month: string): Promise<number> {
  if (!monthRequiresLoanAdvanceProcess(month)) return 0;
  const [pending, done] = await Promise.all([
    loadPendingLoanAdvanceForMonth(month),
    loadProcessedLoanAdvanceMaps(month),
  ]);
  let count = 0;
  for (const id of pending.advances.keys()) if (!done.advances.has(id)) count += 1;
  for (const id of pending.loans.keys()) if (!done.loans.has(id)) count += 1;
  return count;
}

type Viewer = { viewerId: string; adminViewer: boolean };

function inScope(
  viewer: Viewer,
  ctx: FinancialApproverContext | null,
  employeeId: string,
  department: string | null,
) {
  if (viewer.adminViewer) return true;
  if (!ctx?.canViewInbox) return false;
  return (
    rowInFinancialScope(employeeId, ctx, department) ||
    payrollDeptOwnedByHead(department, ctx.headHint)
  );
}

export async function buildLoanAdvanceReport(opts: Viewer & { month: string }): Promise<{
  rows: LoanAdvanceReportRow[];
  pendingCount: number;
  processedCount: number;
}> {
  const month = opts.month;
  let ctx: FinancialApproverContext | null = null;
  if (!opts.adminViewer) {
    ctx = await resolveFinancialApproverContext(opts.viewerId);
    if (!ctx?.canViewInbox) {
      return { rows: [], pendingCount: 0, processedCount: 0 };
    }
  }

  const pending = await loadPendingLoanAdvanceForMonth(month);
  const done = await loadProcessedLoanAdvanceMaps(month);
  const meta = await loadEmployeeMeta([
    ...pending.advances.keys(),
    ...pending.loans.keys(),
    ...done.advances.keys(),
    ...done.loans.keys(),
  ]);

  const rows: LoanAdvanceReportRow[] = [];
  let processedCount = 0;
  const collect = (itemType: LoanAdvanceReportType, open: Map<string, number>, closed: Map<string, number>) => {
    for (const [employeeId, amount] of open) {
      if (closed.has(employeeId)) continue;
      const info = meta.get(employeeId);
      if (!inScope(opts, ctx, employeeId, info?.department || null)) continue;
      rows.push({
        employee_id: employeeId,
        employee_code: info?.code || null,
        employee_name: info?.name || `Employee ${employeeId}`,
        pseudonym: info?.pseudonym || null,
        department_name: info?.department || null,
        payroll_month: month,
        item_type: itemType,
        amount,
        status: "Pending",
        processed: false,
      });
    }
    for (const employeeId of closed.keys()) {
      if (inScope(opts, ctx, employeeId, meta.get(employeeId)?.department || null)) {
        processedCount += 1;
      }
    }
  };
  collect("advance", pending.advances, done.advances);
  collect("loan", pending.loans, done.loans);

  rows.sort((a, b) => {
    const dept = String(a.department_name || "").localeCompare(String(b.department_name || ""));
    if (dept) return dept;
    return a.employee_name.localeCompare(b.employee_name);
  });

  return { rows, pendingCount: rows.length, processedCount };
}

export async function buildLoanAdvanceReportForMonths(opts: Viewer & { months: string[] }): Promise<{
  rows: LoanAdvanceReportRow[];
  pendingCount: number;
  processedCount: number;
}> {
  const months = [...new Set(opts.months.filter(isYearMonth))].sort();
  const rows: LoanAdvanceReportRow[] = [];
  let processedCount = 0;
  for (const month of months) {
    const report = await buildLoanAdvanceReport({ ...opts, month });
    rows.push(...report.rows);
    processedCount += report.processedCount;
  }
  return { rows, pendingCount: rows.length, processedCount };
}

/** Previous month, when it still has items this viewer can process. */
export async function previousPendingMonth(viewer: Viewer): Promise<string | null> {
  const prev = shiftMonth(currentPayrollMonth(), -1);
  if (!monthRequiresLoanAdvanceProcess(prev)) return null;
  const report = await buildLoanAdvanceReport({ ...viewer, month: prev });
  return report.pendingCount > 0 ? prev : null;
}

async function markLoanInstallmentPaid(employeeId: string, month: string, amount: number) {
  const ids = idVariants(employeeId);
  const rows = await select(
    `SELECT id, original_amount, payable_this_month, status
     FROM loan_installments
     WHERE employee_id IN (${marks(ids)}) AND month = ?`,
    [...ids, month],
  );
  for (const row of rows) {
    if (CLOSED.has(statusOf(row.status, "pending"))) continue;
    await query(
      `UPDATE loan_installments
       SET status = 'paid', paid_amount = ?, updated_at = NOW()
       WHERE id = ?`,
      [loanPayable(row), row.id],
    );
  }
  // Mirror into Financial History without a join, which the Mongo adapter cannot filter.
  try {
    const loans = await select(
      `SELECT id FROM employee_loans WHERE employee_id IN (${marks(ids)})`,
      ids,
    );
    for (const loan of loans) {
      const hist = await select(
        `SELECT id, due_month, payable_amount, status FROM employee_loan_installments WHERE loan_id = ?`,
        [loan.id],
      );
      const due = hist.filter(
        (row) => row.due_month === month && !CLOSED.has(statusOf(row.status, "pending")),
      );
      for (const row of due) {
        const paid = hist.filter((x) => x.due_month === month).length === 1 && loans.length === 1
          ? amount
          : num(row.payable_amount);
        await query(
          `UPDATE employee_loan_installments
           SET status = 'paid', payable_amount = ?, paid_amount = ?, paid_at = NOW(), updated_at = NOW()
           WHERE id = ?`,
          [paid, paid, row.id],
        );
      }
      const stillOpen = hist.some(
        (row) => !due.includes(row) && !CLOSED.has(statusOf(row.status, "pending")),
      );
      const paused = hist.some((row) => ["stop", "stopped"].includes(statusOf(row.status, "")));
      if (due.length && !stillOpen && !paused) {
        await query(`UPDATE employee_loans SET status = 'closed', updated_at = NOW() WHERE id = ?`, [
          loan.id,
        ]);
      }
    }
  } catch (error) {
    console.error("loan history sync", error);
  }
}

async function markAdvancePaid(employeeId: string, month: string, amount: number) {
  const note = "Marked paid from Loan and Advance report Process";
  const ledger = await loadLedgerAdvances(month, employeeId);
  for (const row of ledger) {
    if (CLOSED.has(statusOf(row.status, "active"))) continue;
    await query(
      `UPDATE employee_advances SET status = 'paid', notes = ?, updated_at = NOW() WHERE id = ?`,
      [note, row.id],
    );
  }
  if (!ledger.length) {
    // Keep the amount in history before the live balance is cleared.
    await query(
      `INSERT INTO employee_advances (employee_id, payroll_month, amount, status, notes, created_at, updated_at)
       VALUES (?, ?, ?, 'paid', ?, NOW(), NOW())`,
      [Number(employeeId) || employeeId, month, amount, note],
    );
  }

  // The Loan & Advance page reads the live advance balance from advance_salary.
  const legacy = await loadLegacyAdvances(employeeId);
  const open = legacy.filter(
    (row) => num(row.advance_amount) > 0 && !CLOSED.has(statusOf(row.status, "active")),
  );
  for (const row of open) {
    if (monthOfTimestamp(row.created_at) !== month) continue;
    await query(
      getDbDriver() === "mongo"
        ? `UPDATE advance_salary SET status = 'paid', updated_at = NOW() WHERE id = ?`
        : `UPDATE advance_salary SET advance_amount = 0, updated_at = NOW() WHERE id = ?`,
      [row.id],
    );
  }
}

export async function processLoanAdvanceReport(opts: Viewer & { month: string }): Promise<{
  processed: number;
}> {
  if (!monthCanBeProcessed(opts.month)) {
    throw Object.assign(
      new Error(
        `Only months from ${LOAN_ADVANCE_PROCESS_START_MONTH} up to ${currentPayrollMonth()} can be processed.`,
      ),
      { status: 400 },
    );
  }
  const report = await buildLoanAdvanceReport(opts);
  const nowIso = new Date().toISOString().slice(0, 19).replace("T", " ");
  let count = 0;
  for (const row of report.rows) {
    // Record the payroll amount first so a failure can never mark Paid without deducting.
    await query(
      `INSERT INTO ${PAYROLL_LOAN_ADVANCE_PROCESSED_TABLE}
        (payroll_month, employee_id, item_type, amount, processed_at, processed_by)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE amount = VALUES(amount)`,
      [opts.month, row.employee_id, row.item_type, row.amount, nowIso, opts.viewerId || null],
    );
    if (row.item_type === "loan") {
      await markLoanInstallmentPaid(row.employee_id, opts.month, row.amount);
    } else {
      await markAdvancePaid(row.employee_id, opts.month, row.amount);
    }
    count += 1;
  }
  if (count > 0) broadcastFinancialRequestUpdate();
  return { processed: count };
}
