"use client";

import React, { useMemo, useState } from "react";
import styles from "./LoanAdvanceRegisterPanel.module.css";
import type { LoanAdvanceRequestRow } from "./LoanAdvanceRequestsTable";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { formatKarachiDateTime } from "@/lib/timezone";

export type RegisterSummary = {
  awaitingHr?: number;
  awaitingManager?: number;
  activeLoans?: number;
  activeAdvances?: number;
  totalDisbursed?: number;
  outstanding?: number;
  monthlyDeductionDue?: number;
};

export type ScheduleItem = {
  month: string;
  amount: number;
  status: string;
};

export type RegisterRow = LoanAdvanceRequestRow & {
  approved_amount?: number | null;
  remaining_amount?: number | null;
  schedule?: ScheduleItem[];
  paid_count?: number | null;
  total_installments?: number | null;
};

type Props = {
  rows: RegisterRow[];
  summary?: RegisterSummary | null;
  loading?: boolean;
  emptyHint?: string;
  onChanged?: () => void;
  allowDelete?: boolean;
};

function fmtMoney(n: number | null | undefined) {
  if (n == null || !Number.isFinite(Number(n))) return "—";
  return `PKR ${Number(n).toLocaleString(undefined, {
    maximumFractionDigits: 2,
  })}`;
}

function fmtKarachiDateTime(raw: string | null | undefined) {
  return formatKarachiDateTime(raw);
}

function decisionLabel(status: string) {
  const s = String(status || "").toLowerCase();
  if (s === "pending") return "Awaiting";
  if (s === "approved") return "Approved";
  if (s === "rejected") return "Rejected";
  return status || "—";
}

function badgeClass(status: string) {
  const s = String(status || "").toLowerCase();
  if (s === "approved") return styles.badgeOk;
  if (s === "rejected") return styles.badgeBad;
  return styles.badgePending;
}

function isPaused(st: string) {
  const s = String(st || "").toLowerCase();
  return s === "stop" || s === "stopped";
}

/** Next unpaid schedule amount (after Edit), else equal-split fallback. */
function liveInstallmentAmount(r: RegisterRow): number | null | undefined {
  const schedule = Array.isArray(r.schedule) ? r.schedule : [];
  if (schedule.length) {
    const next =
      schedule.find((s) => s.status === "pending") ||
      schedule.find((s) => isPaused(s.status)) ||
      schedule[schedule.length - 1];
    if (next && Number.isFinite(Number(next.amount))) return Number(next.amount);
  }
  return r.installment_amount;
}

async function patchInstallment(
  employeeId: string,
  month: string,
  body: {
    status?: "stop" | "pending" | "paid";
    payable_this_month?: number;
    adjust_remaining?: boolean;
  },
) {
  const res = await fetch("/api/loan-installments", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ employee_id: employeeId, month, ...body }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) {
    throw new Error(data.error || data.message || "Update failed");
  }
}

export default function LoanAdvanceRegisterPanel({
  rows,
  summary,
  loading,
  emptyHint = "Nothing here yet.",
  onChanged,
  allowDelete = false,
}: Props) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<"all" | "loan" | "advance">("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [departmentFilter, setDepartmentFilter] = useState("");
  const [departments, setDepartments] = useState<string[]>([]);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  /** `${requestId}:${month}` while editing amount — locked again after Save. */
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState("");

  React.useEffect(() => {
    fetch("/api/departments", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (!data?.success || !Array.isArray(data.departments)) return;
        const names = data.departments
          .map((d: { name?: string }) => String(d.name || "").trim())
          .filter(Boolean)
          .sort((a: string, b: string) => a.localeCompare(b));
        setDepartments([...new Set(names)] as string[]);
      })
      .catch(() => setDepartments([]));
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (category !== "all" && String(r.request_type) !== category) return false;
      if (statusFilter !== "all" && String(r.status) !== statusFilter) return false;
      if (departmentFilter) {
        if (String(r.department_name || "").trim() !== departmentFilter) {
          return false;
        }
      }
      if (!q) return true;
      const blob = [
        r.employee_id,
        r.employee_code,
        r.employee_name,
        r.pseudonym,
        r.department_name,
        r.request_type,
        r.status,
        r.reason,
        r.decision_by_name,
      ]
        .map((x) => String(x || "").toLowerCase())
        .join(" ");
      return blob.includes(q);
    });
  }, [rows, search, category, statusFilter, departmentFilter]);

  const stats = useMemo(() => {
    const s = summary || {};
    const awaiting =
      Number(s.awaitingManager ?? 0) + Number(s.awaitingHr ?? 0);
    return [
      { label: "Awaiting Manager", value: String(awaiting) },
      { label: "Active loans", value: String(s.activeLoans ?? 0) },
      { label: "Active advances", value: String(s.activeAdvances ?? 0) },
      { label: "Total disbursed", value: fmtMoney(s.totalDisbursed ?? 0) },
      { label: "Outstanding", value: fmtMoney(s.outstanding ?? 0) },
      {
        label: "Monthly deduction due",
        value: fmtMoney(s.monthlyDeductionDue ?? 0),
      },
    ];
  }, [summary]);

  const runPauseResume = async (
    r: RegisterRow,
    months: string[],
    status: "stop" | "pending",
    key: string,
  ) => {
    if (!months.length) return;
    setBusyKey(key);
    try {
      for (const month of months) {
        await patchInstallment(String(r.employee_id), month, { status });
      }
      toastSuccess(
        status === "stop"
          ? "Paused — that month will not deduct in Monthly Payroll."
          : "Resumed — installment will deduct in Monthly Payroll.",
      );
      onChanged?.();
    } catch (e) {
      toastError(e instanceof Error ? e.message : "Update failed");
    } finally {
      setBusyKey(null);
    }
  };

  const markInstallmentPaid = async (
    r: RegisterRow,
    month: string,
    key: string,
  ) => {
    setBusyKey(key);
    try {
      await patchInstallment(String(r.employee_id), month, { status: "paid" });
      toastSuccess(`${month} marked paid.`);
      onChanged?.();
    } catch (e) {
      toastError(e instanceof Error ? e.message : "Mark paid failed");
    } finally {
      setBusyKey(null);
    }
  };

  const startEditAmount = (key: string, current: number) => {
    setEditingKey(key);
    setEditAmount(String(Number(current) || 0));
  };

  const cancelEditAmount = () => {
    setEditingKey(null);
    setEditAmount("");
  };

  const saveEditAmount = async (r: RegisterRow, month: string, key: string) => {
    const val = Number(editAmount);
    if (!Number.isFinite(val) || val < 0) {
      toastError("Enter a valid amount (0 or more).");
      return;
    }
    setBusyKey(key);
    try {
      await patchInstallment(String(r.employee_id), month, {
        payable_this_month: Math.round(val * 100) / 100,
        adjust_remaining: true,
      });
      toastSuccess(
        "Amount saved. Any unpaid remainder stays on the loan as a later installment.",
      );
      setEditingKey(null);
      setEditAmount("");
      onChanged?.();
    } catch (e) {
      toastError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusyKey(null);
    }
  };

  const deleteRow = async (r: RegisterRow) => {
    const kind = r.request_type === "loan" ? "loan" : "advance";
    const ok = window.confirm(
      `Delete this ${kind} for ${r.employee_name}? This removes the register row and its payroll deductions.`,
    );
    if (!ok) return;
    setBusyKey(`${r.id}:delete`);
    try {
      const res = await fetch("/api/financial-requests", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: r.id,
          employee_id: r.employee_id,
          request_type: r.request_type,
          start_month: r.start_month,
          installments: r.total_installments ?? r.installments,
          asAdmin: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Delete failed");
      }
      toastSuccess(`${kind === "loan" ? "Loan" : "Advance"} deleted`);
      if (expandedId === r.id) setExpandedId(null);
      onChanged?.();
    } catch (e) {
      toastError(e instanceof Error ? e.message : "Delete failed");
    } finally {
      setBusyKey(null);
    }
  };

  const downloadCsv = () => {
    const headers = [
      "Employee ID",
      "Employee Name",
      "Pseudo Name",
      "Department",
      "Type",
      "Request Date",
      "Requested Amount",
      "Approved Amount",
      "Total Installments",
      "Installment Amount",
      "Paid",
      "Balance",
      "Status",
      "Decision By",
      "Decision Date",
      "Remarks",
      "Reason",
    ];
    const lines = filtered.map((r) => {
      const total = r.total_installments ?? r.installments ?? "";
      const paid =
        r.paid_count != null && total !== ""
          ? `${r.paid_count}/${total}`
          : "";
      return [
        r.employee_id,
        r.employee_name,
        r.pseudonym || "",
        r.department_name || "",
        r.request_type,
        r.requested_at ? formatKarachiDateTime(r.requested_at) : "",
        r.amount,
        r.approved_amount ?? "",
        total,
        liveInstallmentAmount(r) ?? "",
        paid,
        r.remaining_amount ?? "",
        r.status,
        r.decision_by_name || "",
        r.decision_at ? formatKarachiDateTime(r.decision_at) : "",
        r.ceo_remarks || r.admin_remark || "",
        (r.reason || "").replace(/\s+/g, " ").trim(),
      ]
        .map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`)
        .join(",");
    });
    const blob = new Blob([[headers.join(","), ...lines].join("\n")], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `loan-advance-register-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const colCount = 12;
  const hasActiveFilters = Boolean(
    search.trim() ||
      departmentFilter ||
      category !== "all" ||
      statusFilter !== "all",
  );

  return (
    <div className={styles.wrap}>
      <div className={styles.stats}>
        {stats.map((s) => (
          <div key={s.label} className={styles.statCard}>
            <p className={styles.statValue}>{s.value}</p>
            <p className={styles.statLabel}>{s.label}</p>
          </div>
        ))}
      </div>

      <section className={styles.panel}>
        <h2 className={styles.title}>Loan / advance register</h2>

        <div className={styles.filterBar}>
          <div className={styles.searchWide}>
            <label htmlFor="la-reg-search">Search</label>
            <input
              id="la-reg-search"
              className={styles.input}
              type="search"
              placeholder="name or code"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className={styles.filterField}>
            <label htmlFor="la-reg-dept">Department</label>
            <select
              id="la-reg-dept"
              className={styles.select}
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
            >
              <option value="">All departments</option>
              {departments.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className={styles.filterField}>
            <label htmlFor="la-reg-cat">Category</label>
            <select
              id="la-reg-cat"
              className={styles.select}
              value={category}
              onChange={(e) =>
                setCategory(e.target.value as "all" | "loan" | "advance")
              }
            >
              <option value="all">Loans &amp; Advances</option>
              <option value="loan">Loans</option>
              <option value="advance">Advances</option>
            </select>
          </div>
          <div className={styles.filterField}>
            <label htmlFor="la-reg-status">Status</label>
            <select
              id="la-reg-status"
              className={styles.select}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="all">All</option>
              <option value="pending">Pending</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
            </select>
          </div>
          {hasActiveFilters ? (
            <button
              type="button"
              className={styles.csvBtn}
              onClick={() => {
                setSearch("");
                setDepartmentFilter("");
                setCategory("all");
                setStatusFilter("all");
              }}
            >
              Clear filters
            </button>
          ) : null}
        </div>

        <div className={styles.tableScroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Employee</th>
                <th>Request Date</th>
                <th>Requested Amount</th>
                <th>Approved Amount</th>
                <th>Total Installments #</th>
                <th>Installment Amount</th>
                <th>Paid</th>
                <th>Progress</th>
                <th>Balance</th>
                <th>Decision</th>
                <th>Remarks</th>
                <th>Manage</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={colCount} className={styles.empty}>
                    Loading…
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={colCount} className={styles.empty}>
                    {emptyHint}
                  </td>
                </tr>
              ) : (
                filtered.map((r) => {
                  const schedule = Array.isArray(r.schedule) ? r.schedule : [];
                  const total =
                    r.total_installments ??
                    r.installments ??
                    (schedule.length || null);
                  const paid = r.paid_count;
                  const paidLabel =
                    paid != null && total != null ? `${paid}/${total}` : "—";
                  const pct =
                    paid != null && total != null && Number(total) > 0
                      ? Math.min(100, Math.round((Number(paid) / Number(total)) * 100))
                      : 0;
                  const pendingMonths = schedule
                    .filter((s) => s.status === "pending")
                    .map((s) => s.month);
                  const pausedMonths = schedule
                    .filter((s) => isPaused(s.status))
                    .map((s) => s.month);
                  const canManage =
                    String(r.status).toLowerCase() === "approved" &&
                    String(r.request_type).toLowerCase() === "loan" &&
                    schedule.length > 0;
                  const expanded = expandedId === r.id;
                  const rowBusy = busyKey?.startsWith(`${r.id}:`);

                  return (
                    <React.Fragment key={r.id}>
                      <tr>
                        <td>
                          <div className={styles.empCell}>
                            <strong>{r.employee_name}</strong>
                            <span className={styles.empMeta}>
                              ID {r.employee_id}
                              {r.pseudonym ? ` · ${r.pseudonym}` : ""}
                              {r.department_name
                                ? ` · ${r.department_name}`
                                : ""}
                              {" · "}
                              {r.request_type === "loan" ? "Loan" : "Advance"}
                            </span>
                          </div>
                        </td>
                        <td>{fmtKarachiDateTime(r.requested_at)}</td>
                        <td>{fmtMoney(r.amount)}</td>
                        <td>{fmtMoney(r.approved_amount)}</td>
                        <td>{total ?? "—"}</td>
                        <td>
                          {r.request_type === "loan"
                            ? fmtMoney(liveInstallmentAmount(r))
                            : fmtMoney(
                                String(r.status).toLowerCase() === "approved"
                                  ? r.amount
                                  : null,
                              )}
                        </td>
                        <td>{paidLabel}</td>
                        <td>
                          {total != null && Number(total) > 0 ? (
                            <div
                              className={styles.progressTrack}
                              title={`${pct}%`}
                            >
                              <div
                                className={styles.progressFill}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td>{fmtMoney(r.remaining_amount)}</td>
                        <td>
                          <div className={styles.decisionStack}>
                            <span
                              className={`${styles.decisionTop} ${badgeClass(r.status)}`}
                            >
                              {decisionLabel(r.status)}
                            </span>
                            <span className={styles.decisionMid}>
                              {r.decision_by_name || "—"}
                            </span>
                            <span className={styles.decisionBot}>
                              {String(r.status).toLowerCase() === "pending"
                                ? "—"
                                : fmtKarachiDateTime(r.decision_at)}
                            </span>
                          </div>
                        </td>
                        <td>{r.ceo_remarks || r.admin_remark || "—"}</td>
                        <td>
                          {canManage || allowDelete ? (
                            <div className={styles.manageCell}>
                              {canManage ? (
                                <>
                              <button
                                type="button"
                                className={styles.linkish}
                                disabled={!!rowBusy}
                                onClick={() => {
                                  if (expanded) {
                                    setExpandedId(null);
                                    cancelEditAmount();
                                  } else {
                                    setExpandedId(r.id);
                                  }
                                }}
                              >
                                {expanded ? "Hide" : "Installments"}
                              </button>
                              {pendingMonths.length > 0 ? (
                                <button
                                  type="button"
                                  className={styles.pauseBtn}
                                  disabled={!!rowBusy}
                                  onClick={() =>
                                    void runPauseResume(
                                      r,
                                      pendingMonths,
                                      "stop",
                                      `${r.id}:all-pause`,
                                    )
                                  }
                                >
                                  Pause
                                </button>
                              ) : null}
                              {pausedMonths.length > 0 ? (
                                <button
                                  type="button"
                                  className={styles.resumeBtn}
                                  disabled={!!rowBusy}
                                  onClick={() =>
                                    void runPauseResume(
                                      r,
                                      pausedMonths,
                                      "pending",
                                      `${r.id}:all-resume`,
                                    )
                                  }
                                >
                                  Resume
                                </button>
                              ) : null}
                                </>
                              ) : null}
                              {allowDelete ? (
                                <button
                                  type="button"
                                  className={styles.deleteBtn}
                                  disabled={!!rowBusy}
                                  onClick={() => void deleteRow(r)}
                                >
                                  Delete
                                </button>
                              ) : null}
                            </div>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                      {expanded && canManage ? (
                        <tr className={styles.scheduleRow}>
                          <td colSpan={colCount}>
                            <div className={styles.scheduleBox}>
                              <p className={styles.scheduleHint}>
                                Edit amount, Mark paid, or Pause/Resume. Paid
                                months count toward progress; Pause skips
                                Monthly Payroll deduction.
                              </p>
                              <table className={styles.scheduleTable}>
                                <thead>
                                  <tr>
                                    <th>Month</th>
                                    <th>Installment Amount</th>
                                    <th>Status</th>
                                    <th>Action</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {schedule.map((s) => {
                                    const key = `${r.id}:${s.month}`;
                                    const paused = isPaused(s.status);
                                    const paidRow = s.status === "paid";
                                    const isEditing = editingKey === key;
                                    const canEditAmount = !paidRow;
                                    return (
                                      <tr key={s.month}>
                                        <td>{s.month}</td>
                                        <td>
                                          {isEditing ? (
                                            <div className={styles.amountEdit}>
                                              <span className={styles.currencyPrefix}>
                                                PKR
                                              </span>
                                              <input
                                                className={styles.amountInput}
                                                type="number"
                                                min={0}
                                                step="1"
                                                value={editAmount}
                                                autoFocus
                                                disabled={busyKey === key}
                                                onChange={(e) =>
                                                  setEditAmount(e.target.value)
                                                }
                                                onKeyDown={(e) => {
                                                  if (e.key === "Enter") {
                                                    e.preventDefault();
                                                    void saveEditAmount(
                                                      r,
                                                      s.month,
                                                      key,
                                                    );
                                                  }
                                                  if (e.key === "Escape") {
                                                    cancelEditAmount();
                                                  }
                                                }}
                                                aria-label={`Installment amount for ${s.month}`}
                                              />
                                            </div>
                                          ) : (
                                            fmtMoney(s.amount)
                                          )}
                                        </td>
                                        <td>
                                          <span
                                            className={`${styles.badge} ${
                                              paidRow
                                                ? styles.badgeOk
                                                : paused
                                                  ? styles.badgePaused
                                                  : styles.badgePending
                                            }`}
                                          >
                                            {paidRow
                                              ? "Paid"
                                              : paused
                                                ? "Paused"
                                                : "Pending"}
                                          </span>
                                        </td>
                                        <td>
                                          <div className={styles.manageCell}>
                                            {isEditing ? (
                                              <>
                                                <button
                                                  type="button"
                                                  className={styles.resumeBtn}
                                                  disabled={busyKey === key}
                                                  onClick={() =>
                                                    void saveEditAmount(
                                                      r,
                                                      s.month,
                                                      key,
                                                    )
                                                  }
                                                >
                                                  Save
                                                </button>
                                                <button
                                                  type="button"
                                                  className={styles.linkish}
                                                  disabled={busyKey === key}
                                                  onClick={cancelEditAmount}
                                                >
                                                  Cancel
                                                </button>
                                              </>
                                            ) : (
                                              <>
                                                {canEditAmount ? (
                                                  <button
                                                    type="button"
                                                    className={styles.linkish}
                                                    disabled={
                                                      !!busyKey ||
                                                      editingKey != null
                                                    }
                                                    onClick={() =>
                                                      startEditAmount(
                                                        key,
                                                        s.amount,
                                                      )
                                                    }
                                                  >
                                                    Edit
                                                  </button>
                                                ) : null}
                                                {paidRow ? (
                                                  <span className={styles.empMeta}>
                                                    Paid
                                                  </span>
                                                ) : (
                                                  <>
                                                    <button
                                                      type="button"
                                                      className={styles.resumeBtn}
                                                      disabled={
                                                        busyKey === key ||
                                                        editingKey != null
                                                      }
                                                      onClick={() =>
                                                        void markInstallmentPaid(
                                                          r,
                                                          s.month,
                                                          key,
                                                        )
                                                      }
                                                    >
                                                      Mark paid
                                                    </button>
                                                    {paused ? (
                                                      <button
                                                        type="button"
                                                        className={styles.resumeBtn}
                                                        disabled={
                                                          busyKey === key ||
                                                          editingKey != null
                                                        }
                                                        onClick={() =>
                                                          void runPauseResume(
                                                            r,
                                                            [s.month],
                                                            "pending",
                                                            key,
                                                          )
                                                        }
                                                      >
                                                        Resume
                                                      </button>
                                                    ) : (
                                                      <button
                                                        type="button"
                                                        className={styles.pauseBtn}
                                                        disabled={
                                                          busyKey === key ||
                                                          editingKey != null
                                                        }
                                                        onClick={() =>
                                                          void runPauseResume(
                                                            r,
                                                            [s.month],
                                                            "stop",
                                                            key,
                                                          )
                                                        }
                                                      >
                                                        Pause
                                                      </button>
                                                    )}
                                                  </>
                                                )}
                                              </>
                                            )}
                                          </div>
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className={styles.footer}>
          <button type="button" className={styles.csvBtn} onClick={downloadCsv}>
            Download CSV
          </button>
          <p className={styles.meta}>
            Showing {filtered.length} of {rows.length} record
            {rows.length === 1 ? "" : "s"}
          </p>
        </div>
      </section>
    </div>
  );
}
