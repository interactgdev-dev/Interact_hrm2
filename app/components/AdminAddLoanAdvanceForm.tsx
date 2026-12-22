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

function roundPkr(n: number) {
  return Math.round(Number(n) || 0);
}

function digitsOnly(raw: string) {
  return String(raw || "").replace(/[^\d]/g, "");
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
  const [installments, setInstallments] = useState("");
  const [perInstallment, setPerInstallment] = useState("");
  const [paidInstallments, setPaidInstallments] = useState("0");
  const [startMonth, setStartMonth] = useState(nextMonthYm);
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const lastLoanEdit = useRef<"count" | "per" | "">("");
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

  const amountN = roundPkr(Number(amount));
  const typedCount = Math.floor(Number(installments) || 0);
  const typedPer = roundPkr(Number(perInstallment));
  const derivedCount =
    typedCount > 0
      ? typedCount
      : amountN > 0 && typedPer > 0
        ? Math.min(60, Math.max(1, Math.ceil(amountN / typedPer)))
        : 0;
  const totalN = type === "loan" ? derivedCount : 1;
  const paidN = Math.max(
    0,
    Math.min(Math.max(totalN, 0), Math.floor(Number(paidInstallments) || 0)),
  );
  const remainingN = Math.max(0, totalN - paidN);
  const lastInstallment =
    type === "loan" && amountN > 0 && typedPer > 0 && totalN > 0
      ? amountN - typedPer * (totalN - 1)
      : null;

  const fillPerFromCount = (nextAmount: string, nextCount: string) => {
    const a = roundPkr(Number(nextAmount));
    const n = Math.floor(Number(nextCount) || 0);
    if (!(a > 0) || !(n > 0)) return;
    const per = Math.floor(a / n);
    if (per > 0) setPerInstallment(String(per));
  };

  const fillCountFromPer = (nextAmount: string, nextPer: string) => {
    const a = roundPkr(Number(nextAmount));
    const p = roundPkr(Number(nextPer));
    if (!(a > 0) || !(p > 0)) return;
    const n = Math.min(60, Math.max(1, Math.ceil(a / p)));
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
    const amt = roundPkr(Number(amount));
    if (!Number.isFinite(amt) || amt <= 0) {
      toastError("Enter a valid amount");
      return;
    }
    let loanCount = typedCount;
    let preferredPer: number | undefined;
    if (type === "loan") {
      if (loanCount < 1 && typedPer > 0) {
        loanCount = Math.min(60, Math.max(1, Math.ceil(amt / typedPer)));
        preferredPer = typedPer;
      } else if (loanCount >= 1 && typedPer > 0 && lastLoanEdit.current === "per") {
        preferredPer = typedPer;
      }
      if (loanCount < 1) {
        toastError("Enter installment count or per installment amount");
        return;
      }
      if (loanCount > 60) {
        toastError("Installments cannot exceed 60");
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
          installments: type === "loan" ? loanCount : undefined,
          installment_amount:
            type === "loan" && preferredPer ? preferredPer : undefined,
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
        `${type === "loan" ? "Loan" : "Advance"} added for ${selected?.name || employeeId} · paid ${paidN}/${type === "loan" ? loanCount : totalN}`,
      );
      setAmount("");
      setReason("");
      setPaidInstallments("0");
      setInstallments("");
      setPerInstallment("");
      lastLoanEdit.current = "";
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
          onClick={() => {
            setAmount("");
            setInstallments("");
            setPerInstallment("");
            setPaidInstallments("0");
            setReason("");
            setEmployeeId("");
            setEmpQuery("");
            lastLoanEdit.current = "";
            setOpen(true);
          }}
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
                  setPaidInstallments("0");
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
              step="1"
              value={amount}
              onChange={(e) => {
                const next = digitsOnly(e.target.value);
                setAmount(next);
                if (type !== "loan") return;
                if (lastLoanEdit.current === "per") fillCountFromPer(next, perInstallment);
                else if (lastLoanEdit.current === "count") fillPerFromCount(next, installments);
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
                    const next = digitsOnly(e.target.value);
                    lastLoanEdit.current = "count";
                    setInstallments(next);
                    fillPerFromCount(amount, next);
                  }}
                  placeholder="e.g. 5"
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
                  min={1}
                  step="1"
                  value={perInstallment}
                  onChange={(e) => {
                    const next = digitsOnly(e.target.value);
                    lastLoanEdit.current = "per";
                    setPerInstallment(next);
                    fillCountFromPer(amount, next);
                  }}
                  placeholder="e.g. 2000"
                />
                <p className={styles.pickerHint}>
                  Enter installment count or per-installment amount. The other
                  field fills automatically.
                  {lastInstallment != null &&
                  typedPer > 0 &&
                  lastInstallment !== typedPer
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
                    {totalN > 0 ? `${paidN}/${totalN} paid` : "—"}
                  </strong>
                  <span>
                    {totalN > 0 ? `${remainingN} remaining` : "Enter count or amount"}
                  </span>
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
