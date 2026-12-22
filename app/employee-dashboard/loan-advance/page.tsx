"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import styles from "./loan-advance.module.css";
import LoanAdvanceRequestsTable, {
  type LoanAdvanceRequestRow,
} from "@/app/components/LoanAdvanceRequestsTable";
import LoanAdvanceRegisterPanel, {
  type RegisterRow,
  type RegisterSummary,
} from "@/app/components/LoanAdvanceRegisterPanel";
import LoanAdvanceEmployeesHistoryPanel from "@/app/components/LoanAdvanceEmployeesHistoryPanel";
import { formatKarachiDateTime } from "@/lib/timezone";

type HistoryScheduleItem = {
  month: string;
  amount: number;
  status: string;
};

type HistoryRow = {
  id: number;
  request_type: string;
  amount: number;
  installments?: number | null;
  start_month?: string | null;
  reason?: string | null;
  status: string;
  requested_at: string;
  admin_remark?: string | null;
  ceo_remarks?: string | null;
  decision_by_name?: string | null;
  decision_at?: string | null;
  approved_amount?: number | null;
  remaining_amount?: number | null;
  installment_amount?: number | null;
  paid_count?: number | null;
  total_installments?: number | null;
  schedule?: HistoryScheduleItem[];
};

type DashTab = "new" | "requests" | "register" | "employees";

/** Flip to true when employees may submit loan/advance requests again. */
const EMPLOYEE_SELF_REQUEST_ENABLED = false;

function nextMonthYm() {
  const d = new Date();
  d.setMonth(d.getMonth() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export default function EmployeeLoanAdvanceRequestPage() {
  const [employeeId, setEmployeeId] = useState("");
  const [employeeName, setEmployeeName] = useState("Employee");
  const [department, setDepartment] = useState("");

  const [canViewInbox, setCanViewInbox] = useState(false);
  const [canApprove, setCanApprove] = useState(false);
  const [isDeptHeadCeo, setIsDeptHeadCeo] = useState(false);
  const [isHrViewer, setIsHrViewer] = useState(false);
  const [isFinanceViewer, setIsFinanceViewer] = useState(false);
  const [ownedChips, setOwnedChips] = useState<string[]>([]);
  /** false until role probe finishes — avoids New Request flash for CEOs */
  const [roleReady, setRoleReady] = useState(false);
  const [tab, setTab] = useState<DashTab>("new");

  const [type, setType] = useState<"advance" | "loan">("advance");
  const [amount, setAmount] = useState("");
  const [installments, setInstallments] = useState("3");
  const [startMonth, setStartMonth] = useState(nextMonthYm);
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [expandedHistoryId, setExpandedHistoryId] = useState<number | null>(
    null,
  );
  const [inbox, setInbox] = useState<LoanAdvanceRequestRow[]>([]);
  const [registerRows, setRegisterRows] = useState<RegisterRow[]>([]);
  const [registerSummary, setRegisterSummary] =
    useState<RegisterSummary | null>(null);
  const [inboxLoading, setInboxLoading] = useState(false);
  const [processingId, setProcessingId] = useState<number | null>(null);

  const installmentAmt = useMemo(() => {
    if (type !== "loan") return "";
    const a = Number(amount);
    const n = Math.max(1, Math.floor(Number(installments) || 0));
    if (!Number.isFinite(a) || a <= 0) return "";
    return (Math.round((a / n) * 100) / 100).toFixed(2);
  }, [type, amount, installments]);

  const loadHistory = useCallback(async (id: string) => {
    if (!id) {
      setHistory([]);
      return;
    }
    try {
      const res = await fetch(
        `/api/financial-requests?employeeId=${encodeURIComponent(id)}&ts=${Date.now()}`,
        { cache: "no-store" },
      );
      const data = await res.json();
      if (data.success) setHistory(data.requests || []);
      else setHistory([]);
    } catch {
      setHistory([]);
    }
  }, []);

  const loadInbox = useCallback(async (viewerId: string) => {
    if (!viewerId) {
      setInbox([]);
      return;
    }
    setInboxLoading(true);
    try {
      const qs = new URLSearchParams({
        inbox: "1",
        viewerId,
        ts: String(Date.now()),
      });
      const res = await fetch(`/api/financial-requests?${qs}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (data.success) {
        setCanViewInbox(Boolean(data.canViewInbox));
        setCanApprove(Boolean(data.canApprove));
        setIsDeptHeadCeo(Boolean(data.isDeptHeadCeo));
        setIsHrViewer(Boolean(data.isHrViewer));
        setIsFinanceViewer(Boolean(data.isFinanceViewer));
        if (Array.isArray(data.ownedChips)) {
          setOwnedChips(data.ownedChips.map(String));
        }
        if (data.viewerName) setEmployeeName(String(data.viewerName));
        const list = (data.requests || []) as RegisterRow[];
        setRegisterRows(list);
        setRegisterSummary(data.summary || null);
        // Requests tab shows all statuses; filters narrow the list.
        setInbox(list);
      } else {
        setInbox([]);
        setRegisterRows([]);
        setRegisterSummary(null);
      }
    } catch {
      setInbox([]);
      setRegisterRows([]);
      setRegisterSummary(null);
    } finally {
      setInboxLoading(false);
    }
  }, []);

  const probeInbox = useCallback(async (id: string) => {
    try {
      const qs = new URLSearchParams({
        inbox: "1",
        viewerId: id,
        ts: String(Date.now()),
      });
      const res = await fetch(`/api/financial-requests?${qs}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (data?.success) {
        const view = Boolean(data.canViewInbox);
        const approve = Boolean(data.canApprove);
        setCanViewInbox(view);
        setCanApprove(approve);
        setIsDeptHeadCeo(Boolean(data.isDeptHeadCeo));
        setIsHrViewer(Boolean(data.isHrViewer));
        setIsFinanceViewer(Boolean(data.isFinanceViewer));
        if (Array.isArray(data.ownedChips)) {
          setOwnedChips(data.ownedChips.map(String));
        }
        if (data.viewerName) setEmployeeName(String(data.viewerName));
        // Hierarchy CEO / HR / Finance: open straight on Requests (CEO: Requests only).
        if (view) {
          setTab("requests");
          const list = (data.requests || []) as RegisterRow[];
          setRegisterRows(list);
          setRegisterSummary(data.summary || null);
          setInbox(list);
        } else {
          setTab("new");
        }
      } else {
        setTab("new");
      }
    } catch {
      setTab("new");
    } finally {
      setRoleReady(true);
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const id =
      localStorage.getItem("employeeId") || localStorage.getItem("loginId") || "";
    const name = localStorage.getItem("employeeName") || "Employee";
    setEmployeeId(id);
    setEmployeeName(name);
    if (!id) {
      setRoleReady(true);
      return;
    }
    void loadHistory(id);
    void probeInbox(id);
    void fetch(`/api/employee-profile?employeeId=${encodeURIComponent(id)}`)
      .then((r) => r.json())
      .then((data) => {
        if (data?.success) {
          if (data.name) setEmployeeName(data.name);
          if (data.department || data.department_name) {
            setDepartment(String(data.department || data.department_name));
          }
        }
      })
      .catch(() => undefined);
  }, [loadHistory, probeInbox]);

  useEffect(() => {
    if (!employeeId || !canViewInbox) return;
    if (tab !== "requests" && tab !== "register" && tab !== "employees") {
      return;
    }
    void loadInbox(employeeId);
  }, [employeeId, canViewInbox, tab, loadInbox]);

  // CEO / mapped head: no New Request form — Requests + Register + History.
  const ceoRequestsOnly = canApprove && canViewInbox;

  const pendingDues = useMemo(() => {
    return history.filter((row) => {
      if (String(row.status).toLowerCase() !== "approved") return false;
      const remaining = Number(row.remaining_amount);
      return Number.isFinite(remaining) ? remaining > 0 : Number(row.amount) > 0;
    });
  }, [history]);

  const pendingDueTotal = useMemo(() => {
    return pendingDues.reduce((sum, row) => {
      const remaining = Number(row.remaining_amount);
      if (Number.isFinite(remaining)) return sum + remaining;
      return sum + (Number(row.amount) || 0);
    }, 0);
  }, [pendingDues]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!EMPLOYEE_SELF_REQUEST_ENABLED) {
      setMsg({
        err: "Loan and advance requests are currently added by admin only.",
      });
      return;
    }
    setMsg({});
    if (!employeeId) {
      setMsg({ err: "Employee session not found. Please log in again." });
      return;
    }
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setMsg({ err: "Enter a valid amount (PKR)." });
      return;
    }
    if (!reason.trim()) {
      setMsg({ err: "Please enter a short reason for this request." });
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/financial-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employee_id: employeeId,
          employee_name: employeeName,
          request_type: type,
          amount: amt,
          installments:
            type === "loan"
              ? Math.max(1, Math.floor(Number(installments) || 0))
              : undefined,
          start_month: type === "loan" ? startMonth : undefined,
          reason: reason.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Could not submit request");
      }
      setMsg({
        ok: `${type === "loan" ? "Loan" : "Advance"} request of PKR ${amt.toLocaleString()} submitted.`,
      });
      setAmount("");
      setReason("");
      setInstallments("3");
      void loadHistory(employeeId);
    } catch (err: unknown) {
      setMsg({ err: err instanceof Error ? err.message : "Submit failed" });
    } finally {
      setSubmitting(false);
    }
  };

  const handleAction = async (
    id: number,
    status: "approved" | "rejected",
    ceoRemarks: string,
  ) => {
    if (!employeeId) return;
    setProcessingId(id);
    try {
      const res = await fetch("/api/financial-requests", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          status,
          viewerId: employeeId,
          ceo_remarks: ceoRemarks,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        throw new Error(data?.error || "Action failed");
      }
      void loadInbox(employeeId);
    } catch (err: unknown) {
      setMsg({ err: err instanceof Error ? err.message : "Action failed" });
    } finally {
      setProcessingId(null);
    }
  };

  const roleChip = canViewInbox
    ? isDeptHeadCeo
      ? "CEO view"
      : isHrViewer
        ? "HR view"
        : isFinanceViewer
          ? "Finance view"
          : "Inbox view"
    : "Requesting as";

  return (
    <div className={styles.page}>
      <header className={styles.topBar}>
        <p className={styles.eyebrow}>
          <span className={styles.eyebrowDot} aria-hidden />
          Requests
        </p>
        <h1 className={styles.heroTitle}>Loan &amp; Advance</h1>
        {roleReady && !ceoRequestsOnly ? (
          <p className={styles.heroSub}>
            {canViewInbox
              ? "Request register."
              : "Request form is visible but disabled for now. Pending dues and your requests stay below."}
          </p>
        ) : null}
        {roleReady ? (
          <div className={styles.viewChip}>
            {roleChip}: <strong>{employeeName}</strong>
            {department ? (
              <>
                <span aria-hidden>·</span>
                {department}
              </>
            ) : null}
          </div>
        ) : null}
      </header>

      {!roleReady ? (
        <LoanAdvanceRequestsTable
          title="Requests"
          rows={[]}
          loading
          emptyHint="Loading…"
        />
      ) : (
        <>
      {roleReady ? (
        <nav className={styles.dashTabs} aria-label="Loan & Advance">
          {!canViewInbox ? (
            <button
              type="button"
              className={`${styles.dashTab} ${
                tab === "new" || tab === "requests"
                  ? styles.dashTabActive
                  : ""
              }`}
              onClick={() => setTab("new")}
            >
              New Request
            </button>
          ) : null}
          {canViewInbox ? (
            <>
              <button
                type="button"
                className={`${styles.dashTab} ${tab === "requests" ? styles.dashTabActive : ""}`}
                onClick={() => setTab("requests")}
              >
                Requests
              </button>
              <button
                type="button"
                className={`${styles.dashTab} ${tab === "register" ? styles.dashTabActive : ""}`}
                onClick={() => setTab("register")}
              >
                Register
              </button>
              <button
                type="button"
                className={`${styles.dashTab} ${tab === "employees" ? styles.dashTabActive : ""}`}
                onClick={() => setTab("employees")}
              >
                Employees History
              </button>
            </>
          ) : null}
        </nav>
      ) : null}

      {tab === "register" && canViewInbox ? (
        <LoanAdvanceRegisterPanel
          rows={registerRows}
          summary={registerSummary}
          loading={inboxLoading}
          emptyHint={
            canApprove && ownedChips.length
              ? `No register rows in your hierarchy yet (${ownedChips.join(" / ")}).`
              : "Nothing here yet."
          }
          onChanged={() => {
            if (employeeId) void loadInbox(employeeId);
          }}
        />
      ) : tab === "employees" && canViewInbox ? (
        <LoanAdvanceEmployeesHistoryPanel
          rows={registerRows}
          loading={inboxLoading}
          emptyHint={
            canApprove && ownedChips.length
              ? `No employees in your hierarchy yet (${ownedChips.join(" / ")}).`
              : "No employees with loan/advance activity yet."
          }
        />
      ) : tab === "requests" && canViewInbox ? (
        <>
          {isHrViewer ? (
            <div className={styles.hrRequestBar}>
              <button
                type="button"
                className={styles.btnPrimary}
                disabled
                title="HR loan and advance requests are disabled for now."
              >
                Request loan / advance
              </button>
              <p className={styles.hrRequestHint}>
                HR can request their own loan or advance here. This is disabled
                for now.
              </p>
            </div>
          ) : null}
        <LoanAdvanceRequestsTable
          title="Requests"
          rows={inbox}
          loading={inboxLoading}
          canApprove={canApprove}
          processingId={processingId}
          emptyHint={
            canApprove
              ? ownedChips.length
                ? `No requests in your hierarchy yet (${ownedChips.join(" / ")} + reports).`
                : "No requests in your hierarchy yet."
              : "No loan or advance requests yet."
          }
          onApprove={(id, remarks) => handleAction(id, "approved", remarks)}
          onReject={(id, remarks) => handleAction(id, "rejected", remarks)}
        />
        </>
      ) : (!canViewInbox || tab === "new" || tab === "requests") &&
        !ceoRequestsOnly ? (
        <>
          <section
            className={`${styles.panel} ${
              EMPLOYEE_SELF_REQUEST_ENABLED ? "" : styles.panelDisabled
            }`}
            aria-disabled={!EMPLOYEE_SELF_REQUEST_ENABLED}
          >
            <h2 className={styles.panelTitle}>New request</h2>
            <p className={styles.panelHint}>
              {EMPLOYEE_SELF_REQUEST_ENABLED
                ? "Choose type, enter amount in PKR, and submit."
                : "Employee loan and advance requests are disabled for now. Admin will add them."}
            </p>
            {msg.ok && <p className={styles.msgOk}>{msg.ok}</p>}
            {msg.err && <p className={styles.msgErr}>{msg.err}</p>}
            <form onSubmit={onSubmit}>
              <fieldset
                className={styles.formLock}
                disabled={!EMPLOYEE_SELF_REQUEST_ENABLED}
              >
              <div className={styles.formGrid}>
                <div className={styles.field}>
                  <label className={styles.label} htmlFor="la-type">
                    Type
                  </label>
                  <select
                    id="la-type"
                    className={styles.select}
                    value={type}
                    onChange={(e) => setType(e.target.value as "advance" | "loan")}
                    disabled={!EMPLOYEE_SELF_REQUEST_ENABLED}
                  >
                    <option value="advance">Salary advance</option>
                    <option value="loan">Loan</option>
                  </select>
                </div>
                <div className={styles.field}>
                  <label className={styles.label} htmlFor="la-amt">
                    Amount (PKR)
                  </label>
                  <input
                    id="la-amt"
                    className={styles.input}
                    type="number"
                    min={1}
                    step="0.01"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="0"
                    required
                    disabled={!EMPLOYEE_SELF_REQUEST_ENABLED}
                  />
                </div>
                <div className={styles.field}>
                  <label className={styles.label}>Repayment</label>
                  {type === "advance" ? (
                    <div className={styles.repayNote}>
                      Advance: one-time deduction from next salary
                    </div>
                  ) : (
                    <input
                      className={styles.input}
                      type="number"
                      min={1}
                      max={60}
                      value={installments}
                      onChange={(e) => setInstallments(e.target.value)}
                      placeholder="Installments"
                      disabled={!EMPLOYEE_SELF_REQUEST_ENABLED}
                    />
                  )}
                </div>
                <div className={styles.field}>
                  <label className={styles.label}>
                    {type === "loan" ? "Installment amount (PKR)" : "Deduction"}
                  </label>
                  {type === "loan" ? (
                    <input
                      className={`${styles.input} ${styles.inputReadonly}`}
                      value={installmentAmt}
                      readOnly
                      disabled={!EMPLOYEE_SELF_REQUEST_ENABLED}
                    />
                  ) : (
                    <div className={styles.repayNote}>Full amount next payroll</div>
                  )}
                </div>
                {type === "loan" && (
                  <div className={styles.field}>
                    <label className={styles.label} htmlFor="la-start">
                      Start month
                    </label>
                    <input
                      id="la-start"
                      className={styles.input}
                      type="month"
                      value={startMonth}
                      onChange={(e) => setStartMonth(e.target.value)}
                      required
                      disabled={!EMPLOYEE_SELF_REQUEST_ENABLED}
                    />
                  </div>
                )}
                <div className={`${styles.field} ${styles.fieldWide}`}>
                  <label className={styles.label} htmlFor="la-reason">
                    Reason
                  </label>
                  <textarea
                    id="la-reason"
                    className={styles.textarea}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Briefly explain why you need this…"
                    required
                    disabled={!EMPLOYEE_SELF_REQUEST_ENABLED}
                  />
                </div>
              </div>
              <div className={styles.actions}>
                <button
                  type="submit"
                  className={styles.btnPrimary}
                  disabled={
                    !EMPLOYEE_SELF_REQUEST_ENABLED || submitting || !employeeId
                  }
                >
                  {submitting ? "Submitting…" : "Submit request"}
                </button>
                <button
                  type="button"
                  className={styles.btnGhost}
                  disabled={!EMPLOYEE_SELF_REQUEST_ENABLED}
                  onClick={() => {
                    setAmount("");
                    setReason("");
                    setMsg({});
                  }}
                >
                  Clear
                </button>
              </div>
              </fieldset>
            </form>
          </section>

          <section className={styles.panel} style={{ marginTop: 16 }}>
            <h2 className={styles.panelTitle}>Pending dues</h2>
            <p className={styles.panelHint}>
              Outstanding loan and advance amounts added by admin.
            </p>
            <div className={styles.statusGrid}>
              <div className={styles.statusChip}>
                <span className={styles.statusLabel}>Pending due</span>
                <strong>PKR {pendingDueTotal.toLocaleString()}</strong>
              </div>
              <div className={styles.statusChip}>
                <span className={styles.statusLabel}>Open items</span>
                <strong>{pendingDues.length}</strong>
              </div>
            </div>
          </section>

          <section className={styles.panel} style={{ marginTop: 16 }}>
            <h2 className={styles.panelTitle}>My requests</h2>
            <p className={styles.panelHint}>
              Admin-added loans and advances, paid installments, and remaining
              balance.
            </p>
            {history.length === 0 ? (
              <p className={styles.panelHint} style={{ marginBottom: 0 }}>
                No requests yet.
              </p>
            ) : (
              <ul className={styles.historyList}>
                {history.map((row) => {
                  const total =
                    row.total_installments ??
                    row.installments ??
                    (Array.isArray(row.schedule) ? row.schedule.length : null);
                  const paid = row.paid_count;
                  const remaining = row.remaining_amount;
                  const schedule = Array.isArray(row.schedule)
                    ? row.schedule
                    : [];
                  const expanded = expandedHistoryId === row.id;
                  const approved =
                    String(row.status).toLowerCase() === "approved";
                  return (
                    <li key={row.id} className={styles.historyItem}>
                      <div className={styles.historyTop}>
                        <span className={styles.historyAmount}>
                          {row.request_type === "loan" ? "Loan" : "Advance"} ·
                          PKR {Number(row.amount).toLocaleString()}
                        </span>
                        <span
                          className={`${styles.badge} ${
                            row.status === "approved"
                              ? styles.badgeOk
                              : row.status === "rejected"
                                ? styles.badgeBad
                                : styles.badgePending
                          }`}
                        >
                          {row.status}
                        </span>
                      </div>
                      <div className={styles.historyMeta}>
                        Requested{" "}
                        {row.requested_at
                          ? formatKarachiDateTime(row.requested_at)
                          : "—"}
                        {row.decision_by_name
                          ? ` · Decision by ${row.decision_by_name}`
                          : ""}
                        {row.ceo_remarks || row.admin_remark
                          ? ` · Note: ${row.ceo_remarks || row.admin_remark}`
                          : ""}
                      </div>
                      {approved ? (
                        <div className={styles.statusGrid}>
                          <div className={styles.statusChip}>
                            <span className={styles.statusLabel}>Approved</span>
                            <strong>
                              PKR{" "}
                              {Number(
                                row.approved_amount ?? row.amount,
                              ).toLocaleString()}
                            </strong>
                          </div>
                          <div className={styles.statusChip}>
                            <span className={styles.statusLabel}>
                              Installments paid
                            </span>
                            <strong>
                              {paid != null && total != null
                                ? `${paid} / ${total}`
                                : "—"}
                            </strong>
                          </div>
                          <div className={styles.statusChip}>
                            <span className={styles.statusLabel}>Remaining</span>
                            <strong>
                              {remaining != null
                                ? `PKR ${Number(remaining).toLocaleString()}`
                                : "—"}
                            </strong>
                          </div>
                          {row.request_type === "loan" &&
                          row.installment_amount != null ? (
                            <div className={styles.statusChip}>
                              <span className={styles.statusLabel}>
                                Per installment
                              </span>
                              <strong>
                                PKR{" "}
                                {Number(row.installment_amount).toLocaleString()}
                              </strong>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                      {approved && schedule.length > 0 ? (
                        <div className={styles.scheduleToggleWrap}>
                          <button
                            type="button"
                            className={styles.scheduleToggle}
                            onClick={() =>
                              setExpandedHistoryId(expanded ? null : row.id)
                            }
                          >
                            {expanded ? "Hide schedule" : "View installment schedule"}
                          </button>
                          {expanded ? (
                            <table className={styles.miniSchedule}>
                              <thead>
                                <tr>
                                  <th>Month</th>
                                  <th>Amount</th>
                                  <th>Status</th>
                                </tr>
                              </thead>
                              <tbody>
                                {schedule.map((s) => (
                                  <tr key={s.month}>
                                    <td>{s.month}</td>
                                    <td>
                                      PKR {Number(s.amount).toLocaleString()}
                                    </td>
                                    <td>
                                      {String(s.status).toLowerCase() === "paid"
                                        ? "Paid"
                                        : String(s.status).toLowerCase() ===
                                            "stop" ||
                                          String(s.status).toLowerCase() ===
                                            "stopped"
                                          ? "Paused"
                                          : "Pending"}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      ) : null}
      {msg.err &&
      (tab === "requests" || tab === "register" || tab === "employees") ? (
        <p className={styles.msgErr}>{msg.err}</p>
      ) : null}
        </>
      )}
    </div>
  );
}
