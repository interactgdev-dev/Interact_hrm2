"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { isAdminBrowserSession } from "@/lib/access-control/employee-shell";
import styles from "./CommissionIncentivesPanel.module.css";

type AmountKey =
  | "kpi_add"
  | "sales_commission"
  | "existing_client_incentive"
  | "trainer_incentive"
  | "closer_commission"
  | "floor_incentive";

type EmployeeRow = {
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

type Batch = {
  department: string;
  status: "Draft" | "Submitted" | "Returned" | "Approved" | "Processed";
  return_reason: string;
  edited_by_hr: boolean;
  employees: EmployeeRow[];
  team_total: number;
};

type ViewerInfo = {
  kind: "admin" | "hr" | "ceo" | "manager";
  canManagerView: boolean;
  canHrView: boolean;
  canProcess: boolean;
  name: string;
};

const COLS: { key: AmountKey; label: string }[] = [
  { key: "kpi_add", label: "KPI Add" },
  { key: "sales_commission", label: "Sales Commission" },
  { key: "existing_client_incentive", label: "Existing Client Incentive" },
  { key: "trainer_incentive", label: "Trainer Incentive" },
  { key: "closer_commission", label: "Closer Commission" },
  { key: "floor_incentive", label: "Floor Incentive" },
];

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
  return localStorage.getItem("employeeId") || localStorage.getItem("loginId") || "";
}

function viewerHeaders(): HeadersInit {
  if (typeof window === "undefined") return {};
  const admin = isAdminBrowserSession();
  const id = viewerId();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (id) {
    headers["x-employee-id"] = id;
    headers["x-hrm-employee-id"] = id;
  }
  if (admin) headers["x-hrm-portal"] = "admin";
  return headers;
}

function money(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

function rowTotal(row: EmployeeRow): number {
  return COLS.reduce((sum, col) => sum + money(row[col.key]), 0);
}

function fmt(n: number) {
  return Number(n || 0).toLocaleString("en-US");
}

function cloneBatches(batches: Batch[]): Batch[] {
  return batches.map((b) => ({
    ...b,
    employees: b.employees.map((e) => ({ ...e })),
  }));
}

export default function CommissionIncentivesPanel() {
  const [month, setMonth] = useState(currentMonth);
  const [viewer, setViewer] = useState<ViewerInfo | null>(null);
  const [view, setView] = useState<"manager" | "hr">("manager");
  const [department, setDepartment] = useState("");
  const [hrDepartment, setHrDepartment] = useState("");
  const [batches, setBatches] = useState<Batch[]>([]);
  const [departments, setDepartments] = useState<string[]>([]);
  const [csv, setCsv] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [editingDept, setEditingDept] = useState("");
  const [confirmProcess, setConfirmProcess] = useState(false);
  const [returnReason, setReturnReason] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ month, viewerId: viewerId() });
      const res = await fetch(`/api/commission-incentives?${params}`, {
        headers: viewerHeaders(),
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Could not load commissions");
      }
      const nextViewer = data.viewer as ViewerInfo;
      setViewer(nextViewer);
      setDepartments(Array.isArray(data.departments) ? data.departments : []);
      setBatches(cloneBatches(Array.isArray(data.batches) ? data.batches : []));
      setCsv(String(data.csv || ""));
      setView((prev) => {
        if (nextViewer.canManagerView && nextViewer.canHrView) return prev;
        if (nextViewer.canHrView) return "hr";
        return "manager";
      });
      setDepartment((prev) => {
        const list: string[] = Array.isArray(data.departments) ? data.departments : [];
        if (prev && list.includes(prev)) return prev;
        return list[0] || "";
      });
      setHrDepartment((prev) => {
        const list: string[] = Array.isArray(data.departments) ? data.departments : [];
        if (prev && list.includes(prev)) return prev;
        return "";
      });
    } catch (err) {
      toastError(err instanceof Error ? err.message : "Could not load commissions");
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    void load();
  }, [load]);

  const managerBatch = useMemo(
    () => batches.find((b) => b.department === department) || null,
    [batches, department],
  );

  const hrBatches = useMemo(
    () =>
      hrDepartment
        ? batches.filter((b) => b.department === hrDepartment)
        : batches,
    [batches, hrDepartment],
  );

  const approvedWaiting = batches.filter((b) => b.status === "Approved");
  const processed = batches.filter((b) => b.status === "Processed");

  const updateCell = (
    dept: string,
    employeeId: string,
    key: AmountKey | "note",
    value: string,
  ) => {
    setBatches((prev) =>
      prev.map((batch) => {
        if (batch.department !== dept) return batch;
        const employees = batch.employees.map((row) => {
          if (row.employee_id !== employeeId) return row;
          const next = { ...row };
          if (key === "note") next.note = value;
          else next[key] = money(value);
          next.total = rowTotal(next);
          return next;
        });
        return {
          ...batch,
          employees,
          team_total: employees.reduce((sum, r) => sum + r.total, 0),
        };
      }),
    );
  };

  const post = async (body: Record<string, unknown>) => {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/commission-incentives", {
        method: "POST",
        headers: viewerHeaders(),
        body: JSON.stringify({
          ...body,
          month,
          viewerId: viewerId(),
          portal: isAdminBrowserSession() ? "admin" : "employee",
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Request failed");
      }
      if (data.message) {
        setMessage(String(data.message));
        toastSuccess(String(data.message));
      }
      await load();
      return data;
    } catch (err) {
      const text = err instanceof Error ? err.message : "Request failed";
      setMessage(text);
      toastError(text);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const saveDept = async (dept: string, asHr: boolean) => {
    const batch = batches.find((b) => b.department === dept);
    if (!batch) return false;
    const data = await post({
      action: "save",
      department: dept,
      asHr,
      rows: batch.employees,
    });
    return Boolean(data);
  };

  const renderTable = (batch: Batch, edit: boolean) => (
    <div className={styles.wrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th>Employee</th>
            {COLS.map((col) => (
              <th key={col.key}>{col.label}</th>
            ))}
            <th>Note</th>
            <th>Total</th>
          </tr>
        </thead>
        <tbody>
          {batch.employees.map((row) => (
            <tr key={row.employee_id}>
              <td>{row.employee_name}</td>
              {COLS.map((col) => (
                <td key={col.key}>
                  <input
                    type="number"
                    min={0}
                    aria-label={`${col.label}, ${row.employee_name}`}
                    value={row[col.key] || ""}
                    disabled={!edit || busy}
                    onChange={(e) =>
                      updateCell(batch.department, row.employee_id, col.key, e.target.value)
                    }
                  />
                </td>
              ))}
              <td>
                <input
                  className={styles.note}
                  aria-label={`Note, ${row.employee_name}`}
                  value={row.note}
                  disabled={!edit || busy}
                  onChange={(e) =>
                    updateCell(batch.department, row.employee_id, "note", e.target.value)
                  }
                />
              </td>
              <td>{fmt(row.total)}</td>
            </tr>
          ))}
          <tr>
            <th>Team total</th>
            <th colSpan={7} />
            <th>{fmt(batch.team_total)}</th>
          </tr>
        </tbody>
      </table>
    </div>
  );

  const showToggle = Boolean(viewer?.canManagerView && viewer?.canHrView);

  return (
    <div className={styles.page}>
      <div className={styles.inner}>
        <h1 className={styles.title}>Employee Commissions & Incentives</h1>
        <p className={styles.subtitle}>
          Managers enter department amounts, HR approves or returns them, then processes
          approved amounts into payroll.
        </p>

        <div className={styles.bar}>
          {showToggle ? (
            <>
              <button
                type="button"
                className={`${styles.roleBtn} ${view === "manager" ? styles.roleBtnOn : ""}`}
                onClick={() => {
                  setView("manager");
                  setConfirmProcess(false);
                  setEditingDept("");
                }}
              >
                Manager
              </button>
              <button
                type="button"
                className={`${styles.roleBtn} ${view === "hr" ? styles.roleBtnOn : ""}`}
                onClick={() => {
                  setView("hr");
                  setConfirmProcess(false);
                  setEditingDept("");
                }}
              >
                HR
              </button>
            </>
          ) : null}
          <label className={styles.field}>
            Month
            <input
              className={styles.input}
              type="month"
              value={month}
              onChange={(e) => {
                setMonth(e.target.value);
                setConfirmProcess(false);
                setEditingDept("");
              }}
            />
          </label>
          {view === "manager" ? (
            <label className={styles.field}>
              Department
              <select
                className={styles.select}
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
              >
                {departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className={styles.field}>
              Department
              <select
                className={styles.select}
                value={hrDepartment}
                onChange={(e) => {
                  setHrDepartment(e.target.value);
                  setEditingDept("");
                }}
              >
                <option value="">All departments</option>
                {departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {loading ? (
          <div className={styles.empty}>Loading...</div>
        ) : view === "manager" ? (
          managerBatch ? (
            <section className={styles.card}>
              <div className={styles.head}>
                <h2>{managerBatch.department}</h2>
                <span className={styles.tag}>{managerBatch.status}</span>
                {managerBatch.edited_by_hr ? (
                  <span className={styles.tag}>Edited by HR</span>
                ) : null}
              </div>
              {managerBatch.status === "Returned" && managerBatch.return_reason ? (
                <p className={styles.reason}>HR returned this: {managerBatch.return_reason}</p>
              ) : null}
              {renderTable(
                managerBatch,
                managerBatch.status === "Draft" || managerBatch.status === "Returned",
              )}
              {managerBatch.status === "Draft" || managerBatch.status === "Returned" ? (
                <div className={styles.actions}>
                  <button
                    type="button"
                    className={styles.goBtn}
                    disabled={busy}
                    onClick={async () => {
                      const saved = await saveDept(managerBatch.department, false);
                      if (!saved) return;
                      await post({ action: "submit", department: managerBatch.department });
                    }}
                  >
                    Submit to HR
                  </button>
                </div>
              ) : null}
            </section>
          ) : (
            <div className={styles.empty}>No departments in your scope.</div>
          )
        ) : (
          <>
            {hrBatches.length === 0 ? (
              <div className={styles.empty}>No departments match this filter.</div>
            ) : null}
            {hrBatches.map((batch) => {
              const hrEdit =
                editingDept === batch.department &&
                (batch.status === "Submitted" || batch.status === "Approved");
              return (
                <section key={batch.department} className={styles.card}>
                  <div className={styles.head}>
                    <h2>{batch.department}</h2>
                    <span className={styles.tag}>{batch.status}</span>
                    {batch.edited_by_hr ? (
                      <span className={styles.tag}>Edited by HR</span>
                    ) : null}
                  </div>
                  {batch.status === "Returned" && batch.return_reason ? (
                    <p className={styles.reason}>Returned: {batch.return_reason}</p>
                  ) : null}
                  {renderTable(batch, hrEdit)}
                  {batch.status === "Submitted" || batch.status === "Approved" ? (
                    <div className={styles.actions}>
                      <button
                        type="button"
                        className={styles.plainBtn}
                        disabled={busy}
                        onClick={async () => {
                          if (editingDept === batch.department) {
                            const saved = await saveDept(batch.department, true);
                            if (saved) setEditingDept("");
                          } else {
                            setEditingDept(batch.department);
                          }
                        }}
                      >
                        {editingDept === batch.department ? "Save changes" : "Edit amounts"}
                      </button>
                    </div>
                  ) : null}
                  {batch.status === "Submitted" && editingDept !== batch.department ? (
                    <div className={styles.actions}>
                      <button
                        type="button"
                        className={styles.goBtn}
                        disabled={busy}
                        onClick={() =>
                          post({ action: "approve", department: batch.department })
                        }
                      >
                        Approve
                      </button>
                      <input
                        className={styles.input}
                        placeholder="Reason for returning"
                        aria-label="Reason for returning"
                        value={returnReason[batch.department] || ""}
                        onChange={(e) =>
                          setReturnReason((prev) => ({
                            ...prev,
                            [batch.department]: e.target.value,
                          }))
                        }
                      />
                      <button
                        type="button"
                        className={styles.plainBtn}
                        disabled={busy}
                        onClick={() =>
                          post({
                            action: "return",
                            department: batch.department,
                            reason: returnReason[batch.department] || "",
                          })
                        }
                      >
                        Return to manager
                      </button>
                    </div>
                  ) : null}
                </section>
              );
            })}
            <section className={styles.card}>
              <div className={styles.head}>
                <h2>Payroll</h2>
                <span>
                  {approvedWaiting.length} of {batches.length} departments approved and waiting
                </span>
              </div>
              {approvedWaiting.length && viewer?.canProcess ? (
                <button
                  type="button"
                  className={styles.goBtn}
                  disabled={busy}
                  onClick={async () => {
                    if (!confirmProcess) {
                      setConfirmProcess(true);
                      return;
                    }
                    const data = await post({ action: "process" });
                    setConfirmProcess(false);
                    if (data?.csv) setCsv(String(data.csv));
                  }}
                >
                  {confirmProcess
                    ? `Confirm: process and lock ${approvedWaiting
                        .map((b) => b.department)
                        .join(", ")}`
                    : "Process into payroll"}
                </button>
              ) : null}
              {processed.length ? (
                <>
                  <p>Processed data (CSV) for payroll:</p>
                  <textarea className={styles.csv} readOnly value={csv} />
                </>
              ) : null}
            </section>
          </>
        )}
        {message ? <p className={styles.msg}>{message}</p> : null}
      </div>
    </div>
  );
}
