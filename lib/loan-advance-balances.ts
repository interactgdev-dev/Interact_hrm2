import "server-only";
import { query } from "@/lib/db";

export type EmployeeBalances = {
  loanRemaining: number;
  advanceRemaining: number;
  /** Unpaid installment amount due this payroll month (or next upcoming). */
  monthlyDeduction: number;
};

function idKey(v: unknown): string {
  return String(v ?? "").trim();
}

function isClosedStatus(status: unknown): boolean {
  const s = String(status || "")
    .trim()
    .toLowerCase();
  return ["paid", "cancelled", "canceled", "closed", "cleared"].includes(s);
}

function isPausedStatus(status: unknown): boolean {
  const s = String(status || "")
    .trim()
    .toLowerCase();
  return s === "stop" || s === "stopped";
}

function installmentDue(row: {
  payable_this_month?: unknown;
  original_amount?: unknown;
  paid_amount?: unknown;
}): number {
  const payable =
    Number(row.payable_this_month ?? row.original_amount ?? 0) || 0;
  const paid = Number(row.paid_amount ?? 0) || 0;
  return Math.max(0, Math.round((payable - paid) * 100) / 100);
}

function currentYm(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** Outstanding loan installments + unpaid advances per employee id. */
export async function loadEmployeeBalances(
  employeeIds: string[],
): Promise<Map<string, EmployeeBalances>> {
  const map = new Map<string, EmployeeBalances>();
  const ids = [
    ...new Set(employeeIds.map(idKey).filter((id) => /^\d+$/.test(id))),
  ];
  for (const id of ids) {
    map.set(id, {
      loanRemaining: 0,
      advanceRemaining: 0,
      monthlyDeduction: 0,
    });
  }
  if (!ids.length) return map;

  // Pass both string + number so Mongo adapter matches either storage shape.
  const idParams = ids.flatMap((id) => [id, Number(id)]);
  const placeholders = idParams.map(() => "?").join(",");
  const ym = currentYm();

  try {
    const [loanRows]: any = await query(
      `SELECT employee_id, month, original_amount, paid_amount, payable_this_month, status
       FROM loan_installments
       WHERE employee_id IN (${placeholders})`,
      idParams,
    );
    const byEmp = new Map<
      string,
      { remaining: number; byMonth: Map<string, number> }
    >();
    for (const row of Array.isArray(loanRows) ? loanRows : []) {
      const id = idKey(row.employee_id);
      if (!ids.includes(id)) continue;
      if (isClosedStatus(row.status)) continue;
      const due = installmentDue(row);
      if (!(due > 0)) continue;
      const cur = byEmp.get(id) || { remaining: 0, byMonth: new Map() };
      cur.remaining = Math.round((cur.remaining + due) * 100) / 100;
      const month = String(row.month || "").trim();
      // Pause keeps remaining outstanding, but that month is not deducted.
      if (month && !isPausedStatus(row.status)) {
        cur.byMonth.set(
          month,
          Math.round(((cur.byMonth.get(month) || 0) + due) * 100) / 100,
        );
      }
      byEmp.set(id, cur);
    }
    for (const [id, cur] of byEmp) {
      const entry = map.get(id) || {
        loanRemaining: 0,
        advanceRemaining: 0,
        monthlyDeduction: 0,
      };
      entry.loanRemaining = cur.remaining;
      // Prefer this month; else earliest upcoming unpaid month.
      let monthly = cur.byMonth.get(ym) || 0;
      if (!(monthly > 0)) {
        const upcoming = [...cur.byMonth.keys()].filter((m) => m >= ym).sort();
        if (upcoming.length) monthly = cur.byMonth.get(upcoming[0]) || 0;
        else {
          const past = [...cur.byMonth.keys()].sort();
          if (past.length) monthly = cur.byMonth.get(past[past.length - 1]) || 0;
        }
      }
      entry.monthlyDeduction =
        Math.round((entry.monthlyDeduction + monthly) * 100) / 100;
      map.set(id, entry);
    }
  } catch {
    /* table may be missing */
  }

  try {
    const [advRows]: any = await query(
      `SELECT employee_id, advance_amount, status
       FROM advance_salary
       WHERE employee_id IN (${placeholders})`,
      idParams,
    );
    for (const row of Array.isArray(advRows) ? advRows : []) {
      const id = idKey(row.employee_id);
      if (!ids.includes(id)) continue;
      if (isClosedStatus(row.status || "active") || isPausedStatus(row.status))
        continue;
      const amt = Number(row.advance_amount) || 0;
      if (!(amt > 0)) continue;
      const cur = map.get(id) || {
        loanRemaining: 0,
        advanceRemaining: 0,
        monthlyDeduction: 0,
      };
      cur.advanceRemaining =
        Math.round((cur.advanceRemaining + amt) * 100) / 100;
      // Advances typically deduct in full next payroll — count toward monthly due.
      cur.monthlyDeduction =
        Math.round((cur.monthlyDeduction + amt) * 100) / 100;
      map.set(id, cur);
    }
  } catch {
    /* ignore */
  }

  return map;
}

export function remainingForRequest(
  row: {
    status?: string;
    request_type?: string;
    amount?: number;
    employee_id?: string;
  },
  balances: Map<string, EmployeeBalances>,
): number | null {
  const status = String(row.status || "").toLowerCase();
  const amount = Number(row.amount) || 0;
  if (status === "rejected") return 0;
  if (status === "pending") return null;
  if (status !== "approved") return null;
  const bal = balances.get(idKey(row.employee_id));
  if (!bal) return amount;
  if (String(row.request_type || "").toLowerCase() === "loan") {
    return bal.loanRemaining;
  }
  return bal.advanceRemaining;
}

export function totalMonthlyDeduction(
  balances: Map<string, EmployeeBalances>,
  employeeIds?: string[],
): number {
  const ids = employeeIds?.length
    ? employeeIds.map(idKey)
    : [...balances.keys()];
  let sum = 0;
  for (const id of ids) {
    sum += balances.get(id)?.monthlyDeduction || 0;
  }
  return Math.round(sum * 100) / 100;
}

export type InstallmentScheduleItem = {
  month: string;
  amount: number;
  status: string;
};

/** All loan installment rows keyed by employee id (string). */
export async function loadLoanInstallmentSchedules(
  employeeIds: string[],
): Promise<Map<string, InstallmentScheduleItem[]>> {
  const map = new Map<string, InstallmentScheduleItem[]>();
  const ids = [
    ...new Set(employeeIds.map(idKey).filter((id) => /^\d+$/.test(id))),
  ];
  for (const id of ids) map.set(id, []);
  if (!ids.length) return map;

  const idParams = ids.flatMap((id) => [id, Number(id)]);
  const placeholders = idParams.map(() => "?").join(",");
  try {
    const [rows]: any = await query(
      `SELECT employee_id, month, original_amount, paid_amount, payable_this_month, status
       FROM loan_installments
       WHERE employee_id IN (${placeholders})
       ORDER BY month ASC`,
      idParams,
    );
    for (const row of Array.isArray(rows) ? rows : []) {
      const id = idKey(row.employee_id);
      if (!ids.includes(id)) continue;
      const payable =
        Number(row.payable_this_month ?? row.original_amount ?? 0) || 0;
      const st = String(row.status || "pending").toLowerCase();
      const list = map.get(id) || [];
      list.push({
        month: String(row.month || "").trim(),
        amount: Math.round(payable * 100) / 100,
        status: st || "pending",
      });
      map.set(id, list);
    }
  } catch {
    /* table may be missing */
  }
  return map;
}

/** Slice consecutive installments for one approved loan request. */
export function scheduleForLoanRequest(
  all: InstallmentScheduleItem[],
  startMonth: string | null | undefined,
  installmentCount: number | null | undefined,
): InstallmentScheduleItem[] {
  const count = Number(installmentCount) || 0;
  if (!(count > 0) || !all.length) return [];
  const sorted = [...all]
    .filter((x) => x.month)
    .sort((a, b) => a.month.localeCompare(b.month));
  const start = String(startMonth || "").trim();
  let idx = start ? sorted.findIndex((x) => x.month === start) : -1;
  if (idx < 0) {
    // Fallback: first consecutive block of `count` months
    for (let i = 0; i <= sorted.length - count; i++) {
      let ok = true;
      for (let j = 1; j < count; j++) {
        const [y, m] = sorted[i + j - 1].month.split("-").map(Number);
        const expect = new Date(y, m - 1 + 1, 1);
        const expectYm = `${expect.getFullYear()}-${String(expect.getMonth() + 1).padStart(2, "0")}`;
        if (sorted[i + j].month !== expectYm) {
          ok = false;
          break;
        }
      }
      if (ok) {
        idx = i;
        break;
      }
    }
  }
  if (idx < 0) return sorted.slice(0, count);
  const sliced = sorted.slice(idx, idx + count);
  // Leftover remainder installments are appended after the original count.
  let cursor = sliced[sliced.length - 1]?.month;
  for (let i = idx + sliced.length; i < sorted.length && cursor; i++) {
    const [y, m] = cursor.split("-").map(Number);
    const expect = new Date(y, m, 1);
    const expectYm = `${expect.getFullYear()}-${String(expect.getMonth() + 1).padStart(2, "0")}`;
    if (sorted[i].month !== expectYm) break;
    sliced.push(sorted[i]);
    cursor = sorted[i].month;
  }
  return sliced;
}

export function installmentProgress(schedule: InstallmentScheduleItem[]) {
  const total = schedule.length;
  const paid = schedule.filter((s) => s.status === "paid").length;
  const paused = schedule.filter(
    (s) => s.status === "stop" || s.status === "stopped",
  ).length;
  const pending = schedule.filter((s) => s.status === "pending").length;
  return { total, paid, paused, pending };
}

export type OpenAdvanceLedgerRow = {
  id: number;
  employee_id: string;
  employee_name: string;
  amount: number;
  created_at: string;
};

/** Unpaid advance_salary rows (amount > 0, not closed). */
export async function loadOpenAdvanceLedger(
  employeeIds?: string[] | null,
): Promise<OpenAdvanceLedgerRow[]> {
  const ids = employeeIds
    ? [...new Set(employeeIds.map(idKey).filter((id) => /^\d+$/.test(id)))]
    : null;
  if (ids && !ids.length) return [];

  try {
    let sql = `SELECT id, employee_id, employee_name, advance_amount, status, created_at
               FROM advance_salary`;
    const params: (string | number)[] = [];
    if (ids) {
      const idParams = ids.flatMap((id) => [id, Number(id)]);
      sql += ` WHERE employee_id IN (${idParams.map(() => "?").join(",")})`;
      params.push(...idParams);
    }
    const [rows]: any = await query(sql, params);
    const out: OpenAdvanceLedgerRow[] = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const id = idKey(row.employee_id);
      if (ids && !ids.includes(id)) continue;
      if (isClosedStatus(row.status || "active") || isPausedStatus(row.status))
        continue;
      const amount = Number(row.advance_amount) || 0;
      if (!(amount > 0)) continue;
      out.push({
        id: Number(row.id) || 0,
        employee_id: id,
        employee_name: String(row.employee_name || "").trim() || `Employee ${id}`,
        amount,
        created_at: String(row.created_at || ""),
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** Employees who still have unpaid loan installments. */
export async function loadOpenLoanEmployeeIds(
  employeeIds?: string[] | null,
): Promise<string[]> {
  const ids = employeeIds
    ? [...new Set(employeeIds.map(idKey).filter((id) => /^\d+$/.test(id)))]
    : null;
  if (ids && !ids.length) return [];
  try {
    let sql = `SELECT employee_id, original_amount, paid_amount, payable_this_month, status
               FROM loan_installments`;
    const params: (string | number)[] = [];
    if (ids) {
      const idParams = ids.flatMap((id) => [id, Number(id)]);
      sql += ` WHERE employee_id IN (${idParams.map(() => "?").join(",")})`;
      params.push(...idParams);
    }
    const [rows]: any = await query(sql, params);
    const open = new Set<string>();
    for (const row of Array.isArray(rows) ? rows : []) {
      const id = idKey(row.employee_id);
      if (!/^\d+$/.test(id)) continue;
      if (ids && !ids.includes(id)) continue;
      if (isClosedStatus(row.status)) continue;
      if (installmentDue(row) > 0) open.add(id);
    }
    return [...open];
  } catch {
    return [];
  }
}
