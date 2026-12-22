"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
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

function roundMoney(n: number) {
  return Math.round(n * 100) / 100;
}

function empLabel(e: EmpOpt) {
  return `${e.name} (ID ${e.id}${e.department ? ` · ${e.department}` : ""})`;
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
  const [listOpen, setListOpen] = useState(false);
  const [type, setType] = useState<"advance" | "loan">("loan");
  const [amount, setAmount] = useState("");
  const [installments, setInstallments] = useState("6");
  const [perInstallment, setPerInstallment] = useState("");
  const [paidInstallments, setPaidInstallments] = useState("0");
  const [startMonth, setStartMonth] = useState(nextMonthYm);
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const lastLoanEdit = useRef<"count" | "per">("count");
  const pickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    const qs = viewerId
      ? `?viewerId=${encodeURIComponent(viewerId)}`
      : "";
    fetch(`/api/employee-list${qs}`, {
      cache: "no-store",
      headers: viewerId
        ? {
            "x-employee-id": viewerId,
            "x-hrm-employee-id": viewerId,
          }
        : undefined,
    })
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
  }, [viewerId]);

  useEffect(() => {
    if (!listOpen) return;
    const onDoc = (ev: MouseEvent) => {
      if (!pickerRef.current?.contains(ev.target as Node)) {
        setListOpen(false);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [listOpen]);

  const filteredEmps = useMemo(() => {
    const q = empQuery.trim().toLowerCase();
    const selected = employees.find((e) => e.id === employeeId);
    const searchingSelected =
      selected && empQuery.trim() === empLabel(selected);
    if (!q || searchingSelected) return employees.slice(0, 80);
    return employees
      .filter(
        (e) =>
          e.id.includes(q) ||
          e.name.toLowerCase().includes(q) ||
          (e.department || "").toLowerCase().includes(q),
      )
      .slice(0, 80);
  }, [employees, empQuery, employeeId]);

  const selected = employees.find((e) => e.id === employeeId) || null;

  const totalN =
    type === "loan" ? Math.max(1, Math.floor(Number(installments) || 0)) : 1;
  const paidN = Math.max(
    0,
    Math.min(totalN, Math.floor(Number(paidInstallments) || 0)),
  );
  const remainingN = Math.max(0, totalN - paidN);
  const perN = Number(perInstallment);
  const amountN = Number(amount);
  const lastInstallment =
    type === "loan" &&
    Number.isFinite(amountN) &&
    amountN > 0 &&
    Number.isFinite(perN) &&
    perN > 0 &&
    totalN > 0
      ? roundMoney(amountN - perN * (totalN - 1))
      : null;

  const syncFromCount = (nextAmount: string, nextCount: string) => {
    const a = Number(nextAmount);
    const n = Math.max(1, Math.floor(Number(nextCount) || 0));
    if (!Number.isFinite(a) || a <= 0 || n < 1) return;
    setPerInstallment(roundMoney(a / n).toFixed(2));
  };

  const syncFromPer = (nextAmount: string, nextPer: string) => {
    const a = Number(nextAmount);
    const p = Number(nextPer);
    if (!Number.isFinite(a) || a <= 0 || !Number.isFinite(p) || p <= 0) return;
    const n = Math.min(60, Math.max(1, Math.ceil(roundMoney(a) / roundMoney(p))));
    setInstallments(String(n));
  };

  const pickEmployee = (e: EmpOpt) => {
    setEmployeeId(e.id);
    setEmpQuery(empLabel(e));
    setListOpen(false);
  };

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
      const resolvedPer =
        Number.isFinite(perN) && perN > 0
          ? perN
          : roundMoney(amt / totalN);
      if (!Number.isFinite(resolvedPer) || resolvedPer <= 0) {
        toastError("Enter installment count or per installment amount");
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
          installment_amount:
            type === "loan" && lastLoanEdit.current === "per"
              ? Number.isFinite(perN) && perN > 0
                ? perN
                : undefined
              : undefined,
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
      setPerInstallment("");
      setEmployeeId("");
      setEmpQuery("");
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
          <div className={`${styles.field} ${styles.pickerField}`} ref={pickerRef}>
            <label className={styles.label}>Employee</label>
            <div className={styles.pickerBox}>
            <input
              className={styles.input}
              value={empQuery}
              onChange={(e) => {
                const next = e.target.value;
                setEmpQuery(next);
                setListOpen(true);
                if (selected && next !== empLabel(selected)) {
                  setEmployeeId("");
                }
              }}
              onFocus={() => setListOpen(true)}
              placeholder="Search name, ID, department…"
              autoComplete="off"
            />
            {listOpen ? (
              <div className={styles.pickerList} role="listbox">
                {filteredEmps.length === 0 ? (
                  <div className={styles.pickerEmpty}>No employee found</div>
                ) : (
                  filteredEmps.map((e) => (
                    <button
                      key={e.id}
                      type="button"
                      role="option"
                      aria-selected={e.id === employeeId}
                      className={`${styles.pickerOption} ${
                        e.id === employeeId ? styles.pickerOptionActive : ""
                      }`}
                      onClick={() => pickEmployee(e)}
                    >
                      {empLabel(e)}
                    </button>
                  ))
                )}
              </div>
            ) : null}
            </div>
            {selected ? (
              <p className={styles.pickerPicked}>Selected: {empLabel(selected)}</p>
            ) : (
              <p className={styles.pickerHint}>Select an employee from the list.</p>
            )}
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
              onChange={(e) => {
                const next = e.target.value;
                setAmount(next);
                if (type !== "loan") return;
                if (lastLoanEdit.current === "per") syncFromPer(next, perInstallment);
                else syncFromCount(next, installments);
              }}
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
                  onChange={(e) => {
                    const next = e.target.value;
                    lastLoanEdit.current = "count";
                    setInstallments(next);
                    syncFromCount(amount, next);
                  }}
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
                  className={styles.input}
                  type="number"
                  min={0.01}
                  step="0.01"
                  value={perInstallment}
                  onChange={(e) => {
                    const next = e.target.value;
                    lastLoanEdit.current = "per";
                    setPerInstallment(next);
                    syncFromPer(amount, next);
                  }}
                  placeholder="e.g. 2"
                />
                <p className={styles.pickerHint}>
                  Enter count or per-installment amount. The other value is
                  calculated automatically.
                  {lastInstallment != null &&
                  Number.isFinite(perN) &&
                  lastInstallment !== perN
                    ? ` Last installment will be PKR ${lastInstallment.toLocaleString()}.`
                    : ""}
                </p>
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
