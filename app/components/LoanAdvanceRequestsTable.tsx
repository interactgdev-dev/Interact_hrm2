"use client";

import React, { useMemo, useState } from "react";
import styles from "./LoanAdvanceRequestsTable.module.css";

export type LoanAdvanceRequestRow = {
  id: number;
  employee_id: string;
  employee_code?: string | null;
  employee_name: string;
  pseudonym?: string | null;
  department_name?: string | null;
  employment_status?: string | null;
  request_type: string;
  amount: number;
  installments?: number | null;
  installment_amount?: number | null;
  start_month?: string | null;
  reason?: string | null;
  status: string;
  admin_remark?: string | null;
  ceo_remarks?: string | null;
  decision_by_name?: string | null;
  decision_at?: string | null;
  requested_at: string;
  /** Server: this viewer may approve this row (hierarchy CEO + in scope). */
  viewer_can_approve?: boolean;
};

type Props = {
  title?: string;
  rows: LoanAdvanceRequestRow[];
  loading?: boolean;
  canApprove?: boolean;
  processingId?: number | null;
  onApprove?: (id: number, ceoRemarks: string) => void | Promise<void>;
  onReject?: (id: number, ceoRemarks: string) => void | Promise<void>;
  emptyHint?: string;
};

const KARACHI_TZ = "Asia/Karachi";

function fmtDate(raw: string | null | undefined) {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw);
  return d.toLocaleString("en-GB", {
    timeZone: KARACHI_TZ, // Asia/Karachi
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

function fmtMoney(n: number | null | undefined) {
  if (n == null || !Number.isFinite(Number(n))) return "—";
  return `PKR ${Number(n).toLocaleString()}`;
}

function ymdLocal(raw: string | null | undefined) {
  if (!raw) return "";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export default function LoanAdvanceRequestsTable({
  title = "Pending requests",
  rows,
  loading,
  canApprove = false,
  processingId = null,
  onApprove,
  onReject,
  emptyHint = "Nothing here yet.",
}: Props) {
  const [search, setSearch] = useState("");
  const [filterDate, setFilterDate] = useState("");
  const [departmentFilter, setDepartmentFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<"all" | "loan" | "advance">(
    "all",
  );
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [remarksById, setRemarksById] = useState<Record<number, string>>({});
  const [openActionId, setOpenActionId] = useState<number | null>(null);
  const [departments, setDepartments] = useState<string[]>([]);

  React.useEffect(() => {
    fetch("/api/departments", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (!data?.success || !Array.isArray(data.departments)) return;
        const names = data.departments
          .map((d: { name?: string }) => String(d.name || "").trim())
          .filter(Boolean)
          .sort((a: string, b: string) => a.localeCompare(b));
        const fromRows = rows
          .map((r) => String(r.department_name || "").trim())
          .filter(Boolean);
        setDepartments(
          [...new Set([...names, ...fromRows])].sort((a, b) =>
            a.localeCompare(b),
          ),
        );
      })
      .catch(() => {
        const fromRows = [
          ...new Set(
            rows
              .map((r) => String(r.department_name || "").trim())
              .filter(Boolean),
          ),
        ].sort((a, b) => a.localeCompare(b));
        setDepartments(fromRows);
      });
  }, [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (categoryFilter !== "all" && String(r.request_type) !== categoryFilter) {
        return false;
      }
      if (statusFilter !== "all") {
        if (statusFilter === "awaiting_ceo" && r.status !== "pending") return false;
        if (
          statusFilter === "pending" &&
          r.status !== "pending"
        ) {
          return false;
        }
        if (statusFilter === "approved" && r.status !== "approved") return false;
        if (statusFilter === "rejected" && r.status !== "rejected") return false;
      }
      if (departmentFilter) {
        if (String(r.department_name || "").trim() !== departmentFilter) {
          return false;
        }
      }
      if (filterDate) {
        if (ymdLocal(r.requested_at) !== filterDate) return false;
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
        r.ceo_remarks,
        r.admin_remark,
      ]
        .map((x) => String(x || "").toLowerCase())
        .join(" ");
      return blob.includes(q);
    });
  }, [rows, search, categoryFilter, statusFilter, departmentFilter, filterDate]);

  const hasActiveFilters = Boolean(
    search.trim() ||
      filterDate ||
      departmentFilter ||
      categoryFilter !== "all" ||
      (statusFilter !== "all" && statusFilter),
  );

  const clearFilters = () => {
    setSearch("");
    setFilterDate("");
    setDepartmentFilter("");
    setCategoryFilter("all");
    setStatusFilter("all");
  };

  return (
    <div className={styles.wrap}>
      <div className={styles.headRow}>
        <h2 className={styles.title}>{title}</h2>
      </div>

      <div className={styles.filterBar}>
        <div className={styles.searchWide}>
          <label htmlFor="la-req-search">Search</label>
          <input
            id="la-req-search"
            className={styles.input}
            type="search"
            placeholder="Search by name, pseudo name, or code…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className={styles.filterField}>
          <label htmlFor="la-req-date">Date</label>
          <input
            id="la-req-date"
            className={styles.input}
            type="date"
            value={filterDate}
            onChange={(e) => setFilterDate(e.target.value)}
          />
        </div>
        <div className={styles.filterField}>
          <label htmlFor="la-req-dept">Department</label>
          <select
            id="la-req-dept"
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
          <label htmlFor="la-req-cat">Category</label>
          <select
            id="la-req-cat"
            className={styles.select}
            value={categoryFilter}
            onChange={(e) =>
              setCategoryFilter(e.target.value as "all" | "loan" | "advance")
            }
          >
            <option value="all">Loans &amp; Advances</option>
            <option value="loan">Loans</option>
            <option value="advance">Advances</option>
          </select>
        </div>
        <div className={styles.filterField}>
          <label htmlFor="la-req-status">Status</label>
          <select
            id="la-req-status"
            className={styles.select}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All</option>
            <option value="pending">Pending</option>
            <option value="awaiting_ceo">Awaiting</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
          </select>
        </div>
        {hasActiveFilters ? (
          <button
            type="button"
            className={styles.clearBtn}
            onClick={clearFilters}
          >
            Clear filters
          </button>
        ) : null}
      </div>

      {hasActiveFilters ? (
        <p className={styles.filterMeta}>
          Showing {filtered.length} of {rows.length} request
          {rows.length === 1 ? "" : "s"}
        </p>
      ) : rows.length > 0 ? (
        <p className={styles.filterMeta}>
          Showing {filtered.length} request{filtered.length === 1 ? "" : "s"}.
        </p>
      ) : null}

      <div className={styles.tableScroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Employee ID</th>
              <th>Employee Name</th>
              <th>Pseudo Name</th>
              <th>Department</th>
              <th>Employment Status</th>
              <th>Type</th>
              <th>Request Date</th>
              <th>Requested Amount</th>
              <th>Total Installments #</th>
              <th>Installment Amount</th>
              <th>Reason</th>
              <th>Decision</th>
              <th>Remarks</th>
              {canApprove ? (
                <th className={styles.stickyAction}>Action</th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={canApprove ? 14 : 13} className={styles.empty}>
                  Loading…
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={canApprove ? 14 : 13} className={styles.empty}>
                  {emptyHint}
                </td>
              </tr>
            ) : (
              filtered.map((r) => {
                const decisionLabel =
                  r.status === "pending"
                    ? "Awaiting"
                    : r.status === "approved"
                      ? "Approved"
                      : r.status === "rejected"
                        ? "Rejected"
                        : r.status;
                const remarks =
                  remarksById[r.id] ??
                  String(r.ceo_remarks || r.admin_remark || "");
                return (
                  <tr key={r.id}>
                    <td>{r.employee_id}</td>
                    <td>{r.employee_name}</td>
                    <td>{r.pseudonym || "—"}</td>
                    <td>{r.department_name || "—"}</td>
                    <td>{r.employment_status || "—"}</td>
                    <td className={styles.cap}>
                      {r.request_type === "loan" ? "Loan" : "Advance"}
                    </td>
                    <td>{fmtDate(r.requested_at)}</td>
                    <td>{fmtMoney(r.amount)}</td>
                    <td>
                      {r.request_type === "loan"
                        ? r.installments ?? "—"
                        : "—"}
                    </td>
                    <td>
                      {r.request_type === "loan"
                        ? fmtMoney(r.installment_amount)
                        : "—"}
                    </td>
                    <td className={styles.reason}>{r.reason || "—"}</td>
                    <td>
                      <div className={styles.decisionStack}>
                        <span
                          className={`${styles.decisionTop} ${
                            r.status === "approved"
                              ? styles.ok
                              : r.status === "rejected"
                                ? styles.bad
                                : styles.pending
                          }`}
                        >
                          {decisionLabel}
                        </span>
                        <span className={styles.decisionMid}>
                          {r.decision_by_name ||
                            (r.status === "pending" ? "Hierarchy CEO" : "—")}
                        </span>
                        <span className={styles.decisionBot}>
                          {r.decision_at ? fmtDate(r.decision_at) : "—"}
                        </span>
                      </div>
                    </td>
                    <td className={styles.remarksCell}>
                      {r.status === "pending" && canApprove ? (
                        <textarea
                          className={styles.remarksInput}
                          rows={2}
                          placeholder="Remarks…"
                          value={remarks}
                          onChange={(e) =>
                            setRemarksById((prev) => ({
                              ...prev,
                              [r.id]: e.target.value,
                            }))
                          }
                        />
                      ) : (
                        <span className={styles.remarksText}>
                          {r.ceo_remarks || r.admin_remark || "—"}
                        </span>
                      )}
                    </td>
                    {canApprove ? (
                      <td className={styles.stickyAction}>
                        {r.status === "pending" &&
                        r.viewer_can_approve !== false ? (
                          <div className={styles.actions}>
                            <button
                              type="button"
                              className={styles.btnOk}
                              disabled={processingId === r.id}
                              onClick={() => void onApprove?.(r.id, remarks)}
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              className={styles.btnBad}
                              disabled={processingId === r.id}
                              onClick={() => {
                                if (openActionId === r.id) {
                                  void onReject?.(r.id, remarks);
                                } else {
                                  setOpenActionId(r.id);
                                }
                              }}
                            >
                              {openActionId === r.id
                                ? "Confirm reject"
                                : "Reject"}
                            </button>
                          </div>
                        ) : r.status === "pending" ? (
                          <span className={styles.remarksText}>
                            Other dept CEO
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                    ) : null}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
