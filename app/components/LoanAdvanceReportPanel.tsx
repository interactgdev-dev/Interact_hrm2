"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import adminStyles from "@/app/admin/admin-page.module.css";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { isAdminBrowserSession } from "@/lib/access-control/employee-shell";
import styles from "./LoanAdvanceReportPanel.module.css";

type ReportRow = {
  employee_id: string;
  employee_code: string | null;
  employee_name: string;
  pseudonym: string | null;
  department_name: string | null;
  payroll_month: string;
  item_type: "advance" | "loan";
  amount: number;
  status: "Pending" | "Processed";
  processed: boolean;
};

function fmtAmount(n: number) {
  if (!Number.isFinite(n)) return "—";
  return `PKR ${Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

function currentMonth() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const year = parts.find((p) => p.type === "year")?.value || "";
  const month = parts.find((p) => p.type === "month")?.value || "";
  return `${year}-${month}`;
}

function viewerId() {
  if (typeof window === "undefined") return "";
  if (isAdminBrowserSession()) {
    return localStorage.getItem("loginId") || "admin";
  }
  return (
    localStorage.getItem("employeeId") ||
    localStorage.getItem("loginId") ||
    ""
  );
}

function viewerHeaders(): HeadersInit {
  if (typeof window === "undefined") return {};
  const admin = isAdminBrowserSession();
  const id = viewerId();
  const headers: Record<string, string> = {};
  if (id) {
    headers["x-employee-id"] = id;
    headers["x-hrm-employee-id"] = id;
  }
  if (admin) headers["x-hrm-portal"] = "admin";
  return headers;
}

function pendingRows(raw: unknown): ReportRow[] {
  return (Array.isArray(raw) ? raw : []).filter(
    (row: ReportRow) => !row.processed && Number(row.amount) > 0,
  );
}

export default function LoanAdvanceReportPanel() {
  const thisMonth = currentMonth();
  const [month, setMonth] = useState(thisMonth);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [rows, setRows] = useState<ReportRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [canProcess, setCanProcess] = useState(false);
  const [processedCount, setProcessedCount] = useState(0);
  const [search, setSearch] = useState("");
  const [departmentFilter, setDepartmentFilter] = useState("");
  const [category, setCategory] = useState<"all" | "loan" | "advance">("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [departments, setDepartments] = useState<string[]>([]);
  const [loadedMonth, setLoadedMonth] = useState("");
  const [earlierPending, setEarlierPending] = useState("");
  const [confirming, setConfirming] = useState(false);
  const requestRef = useRef(0);

  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get("month") || "";
    if (/^\d{4}-\d{2}$/.test(wanted)) setMonth(wanted);
  }, []);

  const load = useCallback(async () => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setConfirming(false);
    try {
      const id = viewerId() || "admin";
      const params = new URLSearchParams({
        month,
        viewerId: id,
        ts: String(Date.now()),
      });
      if (fromDate) params.set("from", fromDate);
      if (toDate) params.set("to", toDate);
      const res = await fetch(
        `/api/reports/loan-advance?${params.toString()}`,
        { cache: "no-store", headers: viewerHeaders() },
      );
      const data = await res.json();
      if (requestId !== requestRef.current) return;
      if (!data.success) {
        toastError(data.error || "Could not load report");
        setRows([]);
        setCanProcess(false);
        setProcessedCount(0);
        return;
      }
      const nextRows = pendingRows(data.rows);
      setRows(nextRows);
      setCanProcess(Boolean(data.canProcess) && nextRows.length > 0);
      setProcessedCount(Number(data.processedCount) || 0);
      setLoadedMonth(String(data.month || ""));
      setEarlierPending(String(data.earlierPendingMonth || ""));
    } catch {
      if (requestId !== requestRef.current) return;
      toastError("Could not load report");
      setRows([]);
      setCanProcess(false);
      setProcessedCount(0);
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }, [month, fromDate, toDate]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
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
    return rows.filter((row) => {
      if (category !== "all" && row.item_type !== category) return false;
      if (
        statusFilter !== "all" &&
        String(row.status || "").toLowerCase() !== statusFilter
      ) {
        return false;
      }
      if (
        departmentFilter &&
        String(row.department_name || "").trim() !== departmentFilter
      ) {
        return false;
      }
      if (!q) return true;
      const blob = [
        row.employee_id,
        row.employee_code,
        row.employee_name,
        row.pseudonym,
        row.department_name,
        row.payroll_month,
        row.item_type,
        row.status,
      ]
        .map((value) => String(value || "").toLowerCase())
        .join(" ");
      return blob.includes(q);
    });
  }, [rows, search, departmentFilter, category, statusFilter]);

  const departmentOptions = useMemo(() => {
    const names = new Set(departments);
    for (const row of rows) {
      const name = String(row.department_name || "").trim();
      if (name) names.add(name);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [departments, rows]);

  const hasActiveFilters = Boolean(
    search.trim() ||
      departmentFilter ||
      category !== "all" ||
      statusFilter !== "all" ||
      month !== thisMonth ||
      fromDate ||
      toDate,
  );

  const onProcess = async () => {
    if (!canProcess || processing || !loadedMonth) return;
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    setProcessing(true);
    try {
      const id = viewerId() || "admin";
      const res = await fetch("/api/reports/loan-advance", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...viewerHeaders(),
        },
        body: JSON.stringify({
          month: loadedMonth,
          viewerId: id,
          portal: isAdminBrowserSession() ? "admin" : undefined,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        toastError(data.error || "Process failed");
        return;
      }
      const nextRows = pendingRows(data.rows);
      setRows(nextRows);
      setCanProcess(Boolean(data.canProcess) && nextRows.length > 0);
      setProcessedCount(Number(data.processedCount) || 0);
      setEarlierPending(String(data.earlierPendingMonth || ""));
      toastSuccess(
        `${loadedMonth} installments are Paid on Loan & Advance, and the values are in Monthly Payroll.`,
      );
    } catch {
      toastError("Process failed");
    } finally {
      setProcessing(false);
    }
  };

  const processed = !loading && !canProcess && processedCount > 0;

  return (
    <div className={adminStyles.page}>
      <div className={`${adminStyles.inner} ${styles.reportInner}`}>
        <h1 className={adminStyles.title}>Loan and Advance</h1>
        <p className={adminStyles.subtitle}>
          Pending loan installments and advances for the selected month or date
          range. Process marks the selected month Paid on Loan & Advance and
          sends the values to Monthly Payroll.
        </p>

        <div className={styles.card}>
          <div className={styles.filterBar}>
            <div className={styles.searchWide}>
              <label htmlFor="la-report-search">Search</label>
              <input
                id="la-report-search"
                className={styles.input}
                type="search"
                placeholder="name, pseudo name or code"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className={styles.filterField}>
              <label htmlFor="la-report-month">Month</label>
              <input
                id="la-report-month"
                className={styles.input}
                type="month"
                value={month}
                onChange={(e) => {
                  setMonth(e.target.value || thisMonth);
                  setFromDate("");
                  setToDate("");
                }}
              />
            </div>
            <div className={styles.filterField}>
              <label htmlFor="la-report-from">From date</label>
              <input
                id="la-report-from"
                className={styles.input}
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
              />
            </div>
            <div className={styles.filterField}>
              <label htmlFor="la-report-to">To date</label>
              <input
                id="la-report-to"
                className={styles.input}
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
              />
            </div>
            <div className={styles.filterField}>
              <label htmlFor="la-report-dept">Department</label>
              <select
                id="la-report-dept"
                className={styles.select}
                value={departmentFilter}
                onChange={(e) => setDepartmentFilter(e.target.value)}
              >
                <option value="">All departments</option>
                {departmentOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            <div className={styles.filterField}>
              <label htmlFor="la-report-cat">Category</label>
              <select
                id="la-report-cat"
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
              <label htmlFor="la-report-status">Status</label>
              <select
                id="la-report-status"
                className={styles.select}
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                <option value="all">All</option>
                <option value="pending">Pending</option>
              </select>
            </div>
            {hasActiveFilters ? (
              <button
                type="button"
                className={styles.clearBtn}
                onClick={() => {
                  setSearch("");
                  setDepartmentFilter("");
                  setCategory("all");
                  setStatusFilter("all");
                  setMonth(thisMonth);
                  setFromDate("");
                  setToDate("");
                }}
              >
                Clear
              </button>
            ) : null}
          </div>
          {earlierPending && earlierPending !== loadedMonth ? (
            <div className={styles.notice}>
              <span>{earlierPending} still has pending loan or advance items.</span>
              <button
                type="button"
                className={styles.clearBtn}
                onClick={() => {
                  setMonth(earlierPending);
                  setFromDate("");
                  setToDate("");
                }}
              >
                Open {earlierPending}
              </button>
            </div>
          ) : null}
          <div className={styles.tableScroll}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Name</th>
                  <th>Dept</th>
                  <th>Month</th>
                  <th>Loan or Advance</th>
                  <th>Amount</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={7} className={styles.empty}>
                      Loading…
                    </td>
                  </tr>
                ) : filtered.length === 0 ? (
                  <tr>
                    <td colSpan={7} className={styles.empty}>
                      {rows.length === 0
                        ? "No pending loan installment or advance for this month or date range."
                        : "No rows match these filters."}
                    </td>
                  </tr>
                ) : (
                  filtered.map((row) => (
                    <tr key={`${row.payroll_month}-${row.employee_id}-${row.item_type}`}>
                      <td>{row.employee_id}</td>
                      <td>
                        {row.employee_name}
                        {row.pseudonym ? (
                          <div className={styles.pseudo}>{row.pseudonym}</div>
                        ) : null}
                      </td>
                      <td>{row.department_name || "—"}</td>
                      <td>{row.payroll_month || "—"}</td>
                      <td>{row.item_type === "loan" ? "Loan" : "Advance"}</td>
                      <td>{fmtAmount(row.amount)}</td>
                      <td>
                        <span
                          className={
                            row.processed ? styles.badgeOk : styles.badgePending
                          }
                        >
                          {row.status}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className={styles.footer}>
            {confirming ? (
              <button
                type="button"
                className={styles.clearBtn}
                onClick={() => setConfirming(false)}
              >
                Cancel
              </button>
            ) : null}
            <button
              type="button"
              className={styles.processBtn}
              onClick={() => void onProcess()}
              disabled={!canProcess || processing || loading}
            >
              {processing
                ? "Processing…"
                : processed
                  ? "Processed"
                  : confirming
                    ? `Confirm: process all ${rows.length} for ${loadedMonth}`
                    : "Process"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
