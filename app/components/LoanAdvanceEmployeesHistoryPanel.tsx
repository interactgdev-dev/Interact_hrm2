"use client";

import React, { useEffect, useMemo, useState } from "react";
import type { RegisterRow } from "@/app/components/LoanAdvanceRegisterPanel";
import styles from "./LoanAdvanceEmployeesHistoryPanel.module.css";

type EmpAgg = {
  employee_id: string;
  employee_name: string;
  pseudonym: string | null;
  department_name: string | null;
  employment_status: string | null;
  loanCount: number;
  advanceCount: number;
  requestedTotal: number;
  approvedTotal: number;
  remaining: number;
  pending: number;
  lastStatus: string;
  latestRequestedAt: string | null;
  latestApprovedAt: string | null;
};

const KARACHI_TZ = "Asia/Karachi";

function fmtMoney(n: number) {
  return `PKR ${Number(n || 0).toLocaleString(undefined, {
    maximumFractionDigits: 2,
  })}`;
}

function fmtKarachiDateTime(raw: string | null | undefined) {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return "—";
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

function isLater(a: string | null | undefined, b: string | null | undefined) {
  if (!a) return false;
  if (!b) return true;
  const ta = new Date(a).getTime();
  const tb = new Date(b).getTime();
  if (Number.isNaN(ta)) return false;
  if (Number.isNaN(tb)) return true;
  return ta >= tb;
}

export default function LoanAdvanceEmployeesHistoryPanel({
  rows,
  loading,
  emptyHint = "No employees with loan/advance activity yet.",
}: {
  rows: RegisterRow[];
  loading?: boolean;
  emptyHint?: string;
}) {
  const [empSearch, setEmpSearch] = useState("");
  const [empDepartment, setEmpDepartment] = useState("");
  const [empCategory, setEmpCategory] = useState<"all" | "loan" | "advance">(
    "all",
  );
  const [empStatus, setEmpStatus] = useState<"all" | "pending" | "remaining">(
    "all",
  );
  const [allDepartments, setAllDepartments] = useState<string[]>([]);

  useEffect(() => {
    fetch("/api/departments", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (!data?.success || !Array.isArray(data.departments)) return;
        const names = data.departments
          .map((d: { name?: string }) => String(d.name || "").trim())
          .filter(Boolean)
          .sort((a: string, b: string) => a.localeCompare(b));
        setAllDepartments([...new Set(names)] as string[]);
      })
      .catch(() => setAllDepartments([]));
  }, []);

  const employees = useMemo(() => {
    const map = new Map<string, EmpAgg>();
    for (const r of rows) {
      const id = String(r.employee_id || "").trim();
      if (!id) continue;
      const cur = map.get(id) || {
        employee_id: id,
        employee_name: r.employee_name || "Employee",
        pseudonym: r.pseudonym || null,
        department_name: r.department_name || null,
        employment_status: r.employment_status || null,
        loanCount: 0,
        advanceCount: 0,
        requestedTotal: 0,
        approvedTotal: 0,
        remaining: 0,
        pending: 0,
        lastStatus: r.status,
        latestRequestedAt: null,
        latestApprovedAt: null,
      };
      cur.employee_name = r.employee_name || cur.employee_name;
      cur.pseudonym = r.pseudonym || cur.pseudonym;
      cur.department_name = r.department_name || cur.department_name;
      cur.employment_status = r.employment_status || cur.employment_status;
      cur.requestedTotal += Number(r.amount) || 0;
      if (String(r.request_type) === "loan") cur.loanCount += 1;
      if (String(r.request_type) === "advance") cur.advanceCount += 1;
      if (isLater(r.requested_at, cur.latestRequestedAt)) {
        cur.latestRequestedAt = r.requested_at || cur.latestRequestedAt;
      }
      if (String(r.status) === "approved") {
        cur.approvedTotal += Number(r.approved_amount ?? r.amount) || 0;
        cur.remaining = Math.max(
          cur.remaining,
          Number(r.remaining_amount) || 0,
        );
        if (isLater(r.decision_at, cur.latestApprovedAt)) {
          cur.latestApprovedAt = r.decision_at || cur.latestApprovedAt;
        }
      }
      if (String(r.status) === "pending") cur.pending += 1;
      cur.lastStatus = r.status;
      map.set(id, cur);
    }
    return [...map.values()].sort((a, b) =>
      a.employee_name.localeCompare(b.employee_name),
    );
  }, [rows]);

  const empDepartments = useMemo(() => {
    const fromRows = employees
      .map((e) => String(e.department_name || "").trim())
      .filter(Boolean);
    return [...new Set([...allDepartments, ...fromRows])].sort((a, b) =>
      a.localeCompare(b),
    );
  }, [allDepartments, employees]);

  const filteredEmployees = useMemo(() => {
    const q = empSearch.trim().toLowerCase();
    return employees.filter((e) => {
      if (empDepartment) {
        if (String(e.department_name || "").trim() !== empDepartment) {
          return false;
        }
      }
      if (empCategory === "loan" && !(e.loanCount > 0)) return false;
      if (empCategory === "advance" && !(e.advanceCount > 0)) return false;
      if (empStatus === "pending" && !(e.pending > 0)) return false;
      if (empStatus === "remaining" && !(e.remaining > 0)) return false;
      if (!q) return true;
      const blob = [
        e.employee_id,
        e.employee_name,
        e.pseudonym,
        e.department_name,
      ]
        .map((x) => String(x || "").toLowerCase())
        .join(" ");
      return blob.includes(q);
    });
  }, [employees, empSearch, empDepartment, empCategory, empStatus]);

  const empFiltersActive = Boolean(
    empSearch.trim() ||
      empDepartment ||
      empCategory !== "all" ||
      empStatus !== "all",
  );

  const clearEmpFilters = () => {
    setEmpSearch("");
    setEmpDepartment("");
    setEmpCategory("all");
    setEmpStatus("all");
  };

  return (
    <section className={styles.empPanel}>
      <div className={styles.empHead}>
        <div>
          <h2 className={styles.empTitle}>Employees History</h2>
          <p className={styles.empHint}>
            Anyone who requested a loan or advance — with remaining balance.
          </p>
        </div>
      </div>

      <div className={styles.filterBar}>
        <div className={styles.searchWide}>
          <label htmlFor="emp-hist-search">Search</label>
          <input
            id="emp-hist-search"
            className={styles.filterInput}
            type="search"
            placeholder="name, pseudo, or id…"
            value={empSearch}
            onChange={(e) => setEmpSearch(e.target.value)}
          />
        </div>
        <div className={styles.filterField}>
          <label htmlFor="emp-hist-dept">Department</label>
          <select
            id="emp-hist-dept"
            className={styles.filterSelect}
            value={empDepartment}
            onChange={(e) => setEmpDepartment(e.target.value)}
          >
            <option value="">All departments</option>
            {empDepartments.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <div className={styles.filterField}>
          <label htmlFor="emp-hist-cat">Category</label>
          <select
            id="emp-hist-cat"
            className={styles.filterSelect}
            value={empCategory}
            onChange={(e) =>
              setEmpCategory(e.target.value as "all" | "loan" | "advance")
            }
          >
            <option value="all">Loans &amp; Advances</option>
            <option value="loan">Loans</option>
            <option value="advance">Advances</option>
          </select>
        </div>
        <div className={styles.filterField}>
          <label htmlFor="emp-hist-status">Status</label>
          <select
            id="emp-hist-status"
            className={styles.filterSelect}
            value={empStatus}
            onChange={(e) =>
              setEmpStatus(
                e.target.value as "all" | "pending" | "remaining",
              )
            }
          >
            <option value="all">All</option>
            <option value="pending">Has pending</option>
            <option value="remaining">Has remaining</option>
          </select>
        </div>
        {empFiltersActive ? (
          <button
            type="button"
            className={styles.clearBtn}
            onClick={clearEmpFilters}
          >
            Clear filters
          </button>
        ) : null}
      </div>

      {empFiltersActive ? (
        <p className={styles.filterMeta}>
          Showing {filteredEmployees.length} of {employees.length} employee
          {employees.length === 1 ? "" : "s"}
        </p>
      ) : null}

      <div className={styles.tableScroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>ID</th>
              <th>Name</th>
              <th>Pseudo</th>
              <th>Dept</th>
              <th>Requested Date</th>
              <th>Approved Date</th>
              <th>Loans</th>
              <th>Advances</th>
              <th>Approved total</th>
              <th>Remaining</th>
              <th>Pending</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={11} className={styles.empty}>
                  Loading…
                </td>
              </tr>
            ) : filteredEmployees.length === 0 ? (
              <tr>
                <td colSpan={11} className={styles.empty}>
                  {emptyHint}
                </td>
              </tr>
            ) : (
              filteredEmployees.map((e) => (
                <tr key={e.employee_id}>
                  <td>{e.employee_id}</td>
                  <td>{e.employee_name}</td>
                  <td>{e.pseudonym || "—"}</td>
                  <td>{e.department_name || "—"}</td>
                  <td>{fmtKarachiDateTime(e.latestRequestedAt)}</td>
                  <td>{fmtKarachiDateTime(e.latestApprovedAt)}</td>
                  <td>{e.loanCount}</td>
                  <td>{e.advanceCount}</td>
                  <td>{fmtMoney(e.approvedTotal)}</td>
                  <td>{fmtMoney(e.remaining)}</td>
                  <td>{e.pending}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className={styles.empFooter}>
        <span className={styles.meta}>
          {filteredEmployees.length} employee
          {filteredEmployees.length === 1 ? "" : "s"}
        </span>
      </div>
    </section>
  );
}
