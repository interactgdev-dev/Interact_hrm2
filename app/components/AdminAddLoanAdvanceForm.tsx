"use client";

import React, { useEffect, useMemo, useState } from "react";
import styles from "./AdminAddLoanAdvanceForm.module.css";
import { toastError, toastSuccess } from "@/lib/app-toast";

type EmpOpt = {
  id: string;
  name: string;
  department?: string;
};

type Props = {
  viewerId: string;
  decidedByName: string;
  onCreated?: () => void;
};

function nextMonthYm() {
  const d = new Date();
  d.setMonth(d.getMonth() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export default function AdminAddLoanAdvanceForm({
  viewerId,
  decidedByName,
  onCreated,
}: Props) {
  const [open, setOpen] = useState(false);
  const [employees, setEmployees] = useState<EmpOpt[]>([]);
  const [empQuery, setEmpQuery] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [type, setType] = useState<"advance" | "loan">("loan");
  const [amount, setAmount] = useState("");
  const [installments, setInstallments] = useState("6");
  const [paidInstallments, setPaidInstallments] = useState("0");
  const [startMonth, setStartMonth] = useState(nextMonthYm);
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/employee-list", { cache: "no-store" })
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        const list = Array.isArray(data?.employees)
          ? data.employees
          : Array.isArray(data)
            ? data
            : [];
        const opts: EmpOpt[] = list
          .map((e: Record<string, unknown>) => {
            const id = String(e.id ?? e.employee_id ?? "").trim();
            if (!id) return null;
            const first = String(e.first_name || "").trim();
            const last = String(e.last_name || "").trim();
            const name =
              String(e.name || e.employee_name || "").trim() ||
              `${first} ${last}`.trim() ||
              `Employee ${id}`;
            return {
              id,
              name,
              department: String(
                e.department || e.department_name || "",
              ).trim(),
            };
          })
          .filter(Boolean) as EmpOpt[];
        opts.sort((a, b) => a.name.localeCompare(b.name));
        setEmployees(opts);
      })
      .catch(() => {
        if (!cancelled) setEmployees([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const filteredEmps = useMemo(() => {
    const q = empQuery.trim().toLowerCase();
    if (!q) return employees.slice(0, 80);
    return employees
      .filter(
        (e) =>
          e.id.includes(q) ||
          e.name.toLowerCase().includes(q) ||
          (e.department || "").toLowerCase().includes(q),
      )
      .slice(0, 80);
  }, [employees, empQuery]);

  const selected = employees.find((e) => e.id === employeeId) || null;

  const totalN =
    type === "loan" ? Math.max(1, Math.floor(Number(installments) || 0)) : 1;
  const paidN = Math.max(
    0,
    Math.min(totalN, Math.floor(Number(paidInstallments) || 0)),
  );
  const remainingN = Math.max(0, totalN - paidN);

  const installmentAmt = useMemo(() => {
    if (type !== "loan") return "";
    const a = Number(amount);
    if (!Number.isFinite(a) || a <= 0 || totalN < 1) return "";
    return (Math.round((a / totalN) * 100) / 100).toFixed(2);
  }, [type, amount, totalN]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!employeeId) {
      toastError("Select an employee");
      return;
    }
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      toastError("Enter a valid amount");
      return;
    }
    if (type === "loan") {
      if (totalN < 1) {
        toastError("Installments required");
        return;
      }
      if (!/^\d{4}-\d{2}$/.test(startMonth)) {
        toastError("Valid start month required");
        return;
      }
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/financial-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employee_id: employeeId,
          employee_name: selected?.name || `Employee ${employeeId}`,
          request_type: type,
          amount: amt,
          installments: type === "loan" ? totalN : undefined,
          start_month: type === "loan" ? startMonth : undefined,
          reason: reason.trim() || "Added by admin",
          create_approved: true,
          asAdmin: true,
          viewerId: viewerId || "admin",
          decidedByName: decidedByName || "Admin",
          paid_installments: paidN,
          admin_remark: reason.trim() || "Added by admin",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Could not add record");
      }
      toastSuccess(
        `${type === "loan" ? "Loan" : "Advance"} added for ${selected?.name || employeeId} · paid ${paidN}/${totalN}`,
      );
      setAmount("");
      setReason("");
      setPaidInstallments("0");
      setInstallments("6");
      setOpen(false);
      onCreated?.();
    } catch (err) {
      toastError(err instanceof Error ? err.message : "Add failed");
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) {
    return (
      <div className={styles.bar}>
        <button
          type="button"
          className={styles.openBtn}
          onClick={() => setOpen(true)}
        >
          + Add loan / advance
        </button>
      </div>
    );
  }

  return (
    <section className={styles.panel}>
      <div className={styles.head}>
        <h2 className={styles.title}>Add loan / advance</h2>
        <button
          type="button"
          className={styles.cancelBtn}
          onClick={() => setOpen(false)}
        >
          Close
        </button>
      </div>
      <form className={styles.form} onSubmit={onSubmit}>
        <div className={styles.grid}>
          <div className={styles.field}>
            <label className={styles.label}>Employee</label>
            <input
              className={styles.input}
              value={empQuery}
              onChange={(e) => setEmpQuery(e.target.value)}
              placeholder="Search name, ID, department…"
            />
            <select
              className={styles.select}
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
              required
              size={Math.min(8, Math.max(4, filteredEmps.length || 4))}
            >
              <option value="">Select employee…</option>
              {filteredEmps.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} (ID {e.id}
                  {e.department ? ` · ${e.department}` : ""})
                </option>
              ))}
            </select>
          </div>

          <div className={styles.field}>
            <label className={styles.label}>Type</label>
            <select
              className={styles.select}
              value={type}
              onChange={(e) => {
                const t = e.target.value as "advance" | "loan";
                setType(t);
                if (t === "advance") {
                  setInstallments("1");
                  setPaidInstallments("0");
                } else if (Number(installments) < 2) {
                  setInstallments("6");
                }
              }}
            >
              <option value="loan">Loan</option>
              <option value="advance">Salary advance</option>
            </select>
          </div>

          <div className={styles.field}>
            <label className={styles.label}>Amount (PKR)</label>
            <input
              className={styles.input}
              type="number"
              min={1}
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
            />
          </div>

          {type === "loan" ? (
            <>
              <div className={styles.field}>
                <label className={styles.label}>Total installments</label>
                <input
                  className={styles.input}
                  type="number"
                  min={1}
                  max={60}
                  value={installments}
                  onChange={(e) => setInstallments(e.target.value)}
                  required
                />
              </div>
              <div className={styles.field}>
                <label className={styles.label}>Start month</label>
                <input
                  className={styles.input}
                  type="month"
                  value={startMonth}
                  onChange={(e) => setStartMonth(e.target.value)}
                  required
                />
              </div>
              <div className={styles.field}>
                <label className={styles.label}>Per installment (PKR)</label>
                <input
                  className={`${styles.input} ${styles.readonly}`}
                  value={installmentAmt}
                  readOnly
                />
              </div>
            </>
          ) : null}

          <div className={styles.field}>
            <label className={styles.label}>
              {type === "loan"
                ? "Installments already paid"
                : "Already recovered?"}
            </label>
            {type === "loan" ? (
              <input
                className={styles.input}
                type="number"
                min={0}
                max={totalN}
                value={paidInstallments}
                onChange={(e) => setPaidInstallments(e.target.value)}
              />
            ) : (
              <select
                className={styles.select}
                value={paidInstallments}
                onChange={(e) => setPaidInstallments(e.target.value)}
              >
                <option value="0">No — still outstanding</option>
                <option value="1">Yes — already deducted / paid</option>
              </select>
            )}
          </div>

          <div className={styles.field}>
            <label className={styles.label}>Remaining</label>
            <div className={styles.statBox}>
              {type === "loan" ? (
                <>
                  <strong>
                    {paidN}/{totalN} paid
                  </strong>
                  <span>{remainingN} remaining</span>
                </>
              ) : (
                <strong>{paidN >= 1 ? "Recovered" : "Outstanding"}</strong>
              )}
            </div>
          </div>

          <div className={`${styles.field} ${styles.wide}`}>
            <label className={styles.label}>Note / reason</label>
            <textarea
              className={styles.textarea}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Optional note (shown on register / employee view)"
              rows={2}
            />
          </div>
        </div>

        <div className={styles.actions}>
          <button
            type="submit"
            className={styles.primary}
            disabled={submitting || !employeeId}
          >
            {submitting ? "Saving…" : "Save approved record"}
          </button>
          <button
            type="button"
            className={styles.ghost}
            onClick={() => setOpen(false)}
            disabled={submitting}
          >
            Cancel
          </button>
        </div>
      </form>
    </section>
  );
}
