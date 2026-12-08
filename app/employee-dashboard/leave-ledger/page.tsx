"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { BackToDashboard } from "../components/BackToDashboard";
import {
  employeeDisplayNameFromRecord,
  sanitizeEmployeeDisplayName,
} from "@/lib/employee-login-lookup";
import { toastError, toastSuccess } from "@/lib/app-toast";
import {
  halfDayPartFromDuration,
  LEAVE_DURATION_OPTIONS,
  type LeaveDuration,
} from "@/lib/leave-duration";
import {
  BEREAVEMENT_ALLOWANCE,
  computeEncashment,
  countWorkingDaysYmd,
  ENCASH_MAX_DAYS,
  formatLeaveLedgerDate,
  getLeaveCycleEndYmd,
  getLeaveCycleStartYmd,
} from "@/lib/leave-ledger";
import {
  leaveCategoriesForEmployeeGender,
  normalizeEmployeeGender,
  type LeaveCategoryValue,
} from "@/lib/leave-categories";
import { LeaveDateInput } from "./LeaveDateInput";
import styles from "./leave-ledger.module.css";

type TabId = "overview" | "apply" | "requests";

type LeaveRow = {
  id: number;
  leave_category?: string;
  start_date?: string;
  end_date?: string;
  total_days?: number;
  status?: string;
  reason?: string;
  requested_at?: string;
};

function initials(name: string) {
  return name
    .replace(/\(.*\)/, "")
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || "")
    .join("");
}

function fmtDays(n: number) {
  const x = Math.round(n * 10) / 10;
  return String(x);
}

function formatRange(from?: string, to?: string) {
  const a = formatLeaveLedgerDate(from);
  const b = formatLeaveLedgerDate(to);
  if (!from) return "—";
  if (!to || from === to) return a;
  return `${a} – ${b}`;
}

/** Submitted / applied-on timestamp → same day label as leave dates. */
function formatAppliedOn(raw?: string | null) {
  const s = String(raw || "").trim();
  if (!s) return "—";
  const ymd = s.includes("T") ? s.slice(0, 10) : s.replace(" ", "T").slice(0, 10);
  return formatLeaveLedgerDate(ymd);
}

const LEGACY_TAB_STORAGE_KEY = "leave-ledger-tab";

function isTabId(v: string | null | undefined): v is TabId {
  return v === "overview" || v === "apply" || v === "requests";
}

/** Hide synced ticket markers like [ticket:317] from the employee note. */
function displayNote(reason?: string | null) {
  const cleaned = String(reason || "")
    .replace(/\s*\[ticket:\s*\d+\]\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "—";
}

function titleCat(raw?: string) {
  const s = String(raw || "annual").toLowerCase();
  if (s === "bereavement") return "Bereavement";
  if (s === "maternity") return "Maternity";
  if (s === "paternity") return "Paternity";
  return "Annual";
}

function statusClass(status?: string) {
  const s = String(status || "").toLowerCase();
  if (s === "approved") return styles.badgeApproved;
  if (s === "rejected" || s === "cancelled") return styles.badgeRejected;
  return styles.badgePending;
}

function LeaveLedgerPageInner() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // URL is source of truth: sidebar → no ?tab= → Overview; refresh keeps ?tab=.
  const tab: TabId = (() => {
    const q = searchParams?.get("tab");
    if (isTabId(q)) return q;
    return "overview";
  })();

  const selectTab = useCallback(
    (next: TabId) => {
      const params = new URLSearchParams(searchParams?.toString() || "");
      if (next === "overview") params.delete("tab");
      else params.set("tab", next);
      const qs = params.toString();
      const base = pathname || "/employee-dashboard/leave-ledger";
      router.replace(qs ? `${base}?${qs}` : base, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  // Drop legacy sessionStorage / migrate old #hash → ?tab= (once).
  useEffect(() => {
    try {
      sessionStorage.removeItem(LEGACY_TAB_STORAGE_KEY);
    } catch {
      /* ignore */
    }
    if (typeof window === "undefined") return;
    const hash = window.location.hash.replace(/^#/, "").trim();
    if (!isTabId(hash)) return;
    const params = new URLSearchParams(window.location.search);
    if (!params.get("tab")) params.set("tab", hash);
    const qs = params.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${qs ? `?${qs}` : ""}`,
    );
    const base = pathname || "/employee-dashboard/leave-ledger";
    router.replace(qs ? `${base}?${qs}` : base, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only migrate
  }, []);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [employeeName, setEmployeeName] = useState("");
  const [pseudonym, setPseudonym] = useState("");
  const [department, setDepartment] = useState("");
  const [employmentStatus, setEmploymentStatus] = useState("Permanent");
  const [joinedDate, setJoinedDate] = useState<string | null>(null);
  const [annualAllowance, setAnnualAllowance] = useState(20);
  const [annualBalance, setAnnualBalance] = useState(20);
  const [bereavementBalance, setBereavementBalance] = useState(3);
  const [maternityBalance, setMaternityBalance] = useState(0);
  const [maternityAllowance, setMaternityAllowance] = useState(0);
  const [paternityBalance, setPaternityBalance] = useState(0);
  const [paternityAllowance, setPaternityAllowance] = useState(0);
  const [employeeGender, setEmployeeGender] = useState("");
  const [leaves, setLeaves] = useState<LeaveRow[]>([]);

  const [leaveType, setLeaveType] = useState<LeaveCategoryValue>("annual");
  const leaveTypeOptions = useMemo(
    () => leaveCategoriesForEmployeeGender(employeeGender),
    [employeeGender],
  );
  const [duration, setDuration] = useState<LeaveDuration>("full");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const isHalfDuration =
    duration === "first_half" || duration === "second_half";

  const load = useCallback(async () => {
    setError("");
    let empId = localStorage.getItem("employeeId") || "";
    let empName = sanitizeEmployeeDisplayName(
      localStorage.getItem("employeeName"),
      ""
    );
    let pseudo = String(
      localStorage.getItem("pseudonym") ||
        localStorage.getItem("employeePseudonym") ||
        "",
    ).trim();
    let dept =
      localStorage.getItem("department") ||
      localStorage.getItem("employeeDepartment") ||
      "";

    // Paint shell immediately from session — don't block tabs on network.
    if (empId) {
      setEmployeeId(empId);
      setEmployeeName(empName || `Employee ${empId}`);
      setPseudonym(pseudo);
      setDepartment(dept);
    }

    if (!empId) {
      const loginId = localStorage.getItem("loginId");
      if (loginId) {
        try {
          const res = await fetch(`/api/hrm_employees?employeeId=${loginId}`);
          const data = await res.json();
          if (data.success && data.employee) {
            const e = data.employee as Record<string, unknown>;
            empId = String(e.id || e.employee_id || loginId);
            empName = employeeDisplayNameFromRecord(e, empName || "Employee");
            pseudo = String(e.pseudonym || pseudo || "").trim();
            dept = String(
              e.department_name || e.department || dept || ""
            ).trim();
          }
        } catch {
          /* soft */
        }
      }
    }

    if (!empId) {
      setError("Employee session not found. Please sign in again.");
      setLoading(false);
      return;
    }

    setEmployeeId(empId);
    setEmployeeName(empName || `Employee ${empId}`);
    setPseudonym(pseudo);
    setDepartment(dept);

    try {
      // Balance first (overview cards); leaves in parallel — no ticket backfill.
      const balPromise = fetch(
        `/api/leave-balance?employee_id=${encodeURIComponent(empId)}`,
        { cache: "no-store" },
      ).then((r) => r.json());
      const leavePromise = fetch(
        `/api/leaves?employees=${encodeURIComponent(empId)}&viewerId=${encodeURIComponent(empId)}&skipSync=1`,
        { cache: "no-store" },
      ).then((r) => r.json());

      const bal = await balPromise;
      if (!bal.success) {
        setError(bal.error || "Could not load leave balance");
      } else {
        setEmploymentStatus(String(bal.employment_status || "Permanent"));
        setJoinedDate(bal.joinedDate ? String(bal.joinedDate).slice(0, 10) : null);
        setAnnualAllowance(Number(bal.annualAllowance) || 20);
        setAnnualBalance(Number(bal.annualBalance) || 0);
        setBereavementBalance(Number(bal.bereavementBalance) || 0);
        setMaternityBalance(Number(bal.maternityBalance) || 0);
        setMaternityAllowance(Number(bal.maternityAllowance) || 0);
        setPaternityBalance(Number(bal.paternityBalance) || 0);
        setPaternityAllowance(Number(bal.paternityAllowance) || 0);
        if (bal.gender) setEmployeeGender(String(bal.gender).trim());
      }
      // Unblock Overview as soon as balances land.
      setLoading(false);

      const leaveData = await leavePromise;
      const rows = Array.isArray(leaveData?.leaves)
        ? (leaveData.leaves as LeaveRow[])
        : [];
      setLeaves(rows);
    } catch {
      setError("Network error loading leave ledger");
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!leaveTypeOptions.some((c) => c.value === leaveType)) {
      setLeaveType(leaveTypeOptions[0]?.value || "annual");
    }
  }, [leaveTypeOptions, leaveType]);

  const genderNorm = normalizeEmployeeGender(employeeGender);
  const showMaternity = genderNorm === "female" && maternityAllowance > 0;
  const showPaternity = genderNorm === "male" && paternityAllowance > 0;
  const maternityUsedDisplay = Math.max(
    0,
    Math.round((maternityAllowance - maternityBalance) * 2) / 2,
  );
  const paternityUsedDisplay = Math.max(
    0,
    Math.round((paternityAllowance - paternityBalance) * 2) / 2,
  );

  const cycleStart =
    getLeaveCycleStartYmd(joinedDate) ||
    null;
  const cycleEnd = getLeaveCycleEndYmd(joinedDate);

  const pendingPoolDays = useMemo(() => {
    return leaves
      .filter((l) => {
        const st = String(l.status || "").toLowerCase();
        if (st !== "pending") return false;
        const cat = String(l.leave_category || "annual").toLowerCase();
        return cat === "annual" || cat === "bereavement";
      })
      .reduce((s, l) => s + (Number(l.total_days) || 0), 0);
  }, [leaves]);

  const poolLeftDisplay = Math.max(0, annualBalance - pendingPoolDays);
  /** Keep Used in sync with the remaining number shown above (allowance − left). */
  const poolUsedDisplay = Math.max(
    0,
    Math.round((annualAllowance - poolLeftDisplay) * 2) / 2,
  );
  const annualUsedDisplay = Math.max(
    0,
    Math.round((annualAllowance - annualBalance) * 2) / 2,
  );
  const bereavementUsedDisplay = Math.max(
    0,
    Math.round((BEREAVEMENT_ALLOWANCE - bereavementBalance) * 2) / 2,
  );

  const encash = useMemo(
    () =>
      computeEncashment({
        employmentStatus,
        daysLeft: annualBalance,
        leaveCycleEndYmd: cycleEnd,
      }),
    [employmentStatus, annualBalance, cycleEnd]
  );

  const recent = useMemo(() => {
    return [...leaves]
      .sort((a, b) =>
        String(b.start_date || b.requested_at || "").localeCompare(
          String(a.start_date || a.requested_at || "")
        )
      )
      .slice(0, 4);
  }, [leaves]);

  const requestCount = leaves.length;

  const barAnnual = Math.min(
    100,
    (annualUsedDisplay / Math.max(1, annualAllowance)) * 100,
  );
  const barBer = Math.min(
    100 - barAnnual,
    (bereavementUsedDisplay / Math.max(1, annualAllowance)) * 100,
  );
  const barPend = Math.min(
    100 - barAnnual - barBer,
    (pendingPoolDays / Math.max(1, annualAllowance)) * 100,
  );

  const leftClass =
    poolLeftDisplay < 2 ? styles.low : poolLeftDisplay < 5 ? styles.mid : "";

  const statusBadge =
    encash.status === "eligible" ? (
      <span className={`${styles.badge} ${styles.badgeOk}`}>Eligible</span>
    ) : (
      <span className={`${styles.badge} ${styles.badgeMuted}`}>Not permanent</span>
    );

  const empStatusLabel =
    employmentStatus === "Probation" ? "Probation" : "Confirmed";

  const applyPreview = useMemo(() => {
    if (!fromDate || !toDate) {
      return {
        ok: false as const,
        message: "Pick your dates to see the impact on your balance.",
        days: 0,
      };
    }
    if (toDate < fromDate) {
      return {
        ok: false as const,
        message: "The end date is before the start date.",
        days: 0,
        err: true as const,
      };
    }
    if (isHalfDuration && fromDate !== toDate) {
      return {
        ok: false as const,
        message: "Half day applies to a single date only.",
        days: 0,
        err: true as const,
      };
    }
    const workDays = countWorkingDaysYmd(fromDate, toDate);
    if (!workDays) {
      return {
        ok: false as const,
        message: "That range only covers weekends — nothing to apply for.",
        days: 0,
        err: true as const,
      };
    }
    const days = isHalfDuration ? 0.5 : workDays;

    const pendingSame = leaves
      .filter((l) => {
        const st = String(l.status || "").toLowerCase();
        if (!(st === "pending" || st === "approved")) return false;
        const a = String(l.start_date || "").slice(0, 10);
        const b = String(l.end_date || "").slice(0, 10);
        if (!a || !b) return false;
        return a <= toDate && b >= fromDate;
      })
      .slice(0, 1)[0];
    if (pendingSame) {
      return {
        ok: false as const,
        message: `You already have a ${String(pendingSame.status).toLowerCase()} ${titleCat(pendingSame.leave_category)} request on ${formatRange(pendingSame.start_date, pendingSame.end_date)}.`,
        days,
        err: true as const,
      };
    }

    if (leaveType === "bereavement") {
      const pendingBer = leaves
        .filter(
          (l) =>
            String(l.status || "").toLowerCase() === "pending" &&
            String(l.leave_category || "").toLowerCase() === "bereavement"
        )
        .reduce((s, l) => s + (Number(l.total_days) || 0), 0);
      const avail = Math.max(0, bereavementBalance - pendingBer);
      if (days > avail) {
        return {
          ok: false as const,
          message: `Only ${fmtDays(avail)} bereavement day(s) left (cap ${BEREAVEMENT_ALLOWANCE}).`,
          days,
          err: true as const,
        };
      }
      return {
        ok: true as const,
        days,
        message: `${fmtDays(days)} day${days === 1 ? "" : "s"} · after this you'll have ${fmtDays(avail - days)} of ${BEREAVEMENT_ALLOWANCE} bereavement days.`,
      };
    }

    if (leaveType === "maternity") {
      const pendingMat = leaves
        .filter(
          (l) =>
            String(l.status || "").toLowerCase() === "pending" &&
            String(l.leave_category || "").toLowerCase() === "maternity",
        )
        .reduce((s, l) => s + (Number(l.total_days) || 0), 0);
      const avail = Math.max(0, maternityBalance - pendingMat);
      if (days > avail) {
        return {
          ok: false as const,
          message: `Only ${fmtDays(avail)} maternity day(s) left.`,
          days,
          err: true as const,
        };
      }
      return {
        ok: true as const,
        days,
        message: `${fmtDays(days)} day${days === 1 ? "" : "s"} · after this you'll have ${fmtDays(avail - days)} of ${fmtDays(maternityAllowance)} maternity days.`,
      };
    }

    if (leaveType === "paternity") {
      const pendingPat = leaves
        .filter(
          (l) =>
            String(l.status || "").toLowerCase() === "pending" &&
            String(l.leave_category || "").toLowerCase() === "paternity",
        )
        .reduce((s, l) => s + (Number(l.total_days) || 0), 0);
      const avail = Math.max(0, paternityBalance - pendingPat);
      if (days > avail) {
        return {
          ok: false as const,
          message: `Only ${fmtDays(avail)} paternity day(s) left.`,
          days,
          err: true as const,
        };
      }
      return {
        ok: true as const,
        days,
        message: `${fmtDays(days)} day${days === 1 ? "" : "s"} · after this you'll have ${fmtDays(avail - days)} of ${fmtDays(paternityAllowance)} paternity days.`,
      };
    }

    const avail = Math.max(0, annualBalance - pendingPoolDays);
    if (days > avail) {
      return {
        ok: false as const,
        message: `Only ${fmtDays(avail)} annual day(s) left (including pending).`,
        days,
        err: true as const,
      };
    }
    return {
      ok: true as const,
      days,
      message: `${fmtDays(days)} day${days === 1 ? "" : "s"} · after this you'll have ${fmtDays(avail - days)} of ${fmtDays(annualAllowance)} annual days.`,
    };
  }, [
    fromDate,
    toDate,
    isHalfDuration,
    leaveType,
    leaves,
    bereavementBalance,
    maternityBalance,
    maternityAllowance,
    paternityBalance,
    paternityAllowance,
    annualBalance,
    annualAllowance,
    pendingPoolDays,
  ]);

  async function submitLeave() {
    if (!applyPreview.ok || !employeeId || submitting) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/leaves", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employee_id: employeeId,
          employee_name: employeeName,
          leave_category: leaveType,
          start_date: fromDate,
          end_date: toDate,
          total_days: applyPreview.days,
          reason: reason.trim(),
          half_day_part: halfDayPartFromDuration(duration),
        }),
      });
      const data = await res.json();
      if (!data.success) {
        toastError(data.error || "Could not submit leave request");
        return;
      }
      toastSuccess("Request submitted — pending approval");
      setDuration("full");
      setFromDate("");
      setToDate("");
      setReason("");
      setLeaveType("annual");
      await load();
      selectTab("requests");
    } catch {
      toastError("Network error submitting leave");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className={styles.page}>
      <BackToDashboard />
      <div className={styles.tabs} role="tablist">
        <button
          type="button"
          role="tab"
          className={`${styles.tab}${tab === "overview" ? ` ${styles.tabOn}` : ""}`}
          aria-selected={tab === "overview"}
          onClick={() => selectTab("overview")}
        >
          Overview
        </button>
        <button
          type="button"
          role="tab"
          className={`${styles.tab}${tab === "apply" ? ` ${styles.tabOn}` : ""}`}
          aria-selected={tab === "apply"}
          onClick={() => selectTab("apply")}
        >
          Apply for leave
        </button>
        <button
          type="button"
          role="tab"
          className={`${styles.tab}${tab === "requests" ? ` ${styles.tabOn}` : ""}`}
          aria-selected={tab === "requests"}
          onClick={() => selectTab("requests")}
        >
          My requests
          {requestCount > 0 ? (
            <span className={styles.tabCount}>{requestCount}</span>
          ) : null}
        </button>
      </div>

      <div className={styles.main}>
        {error ? <p className={styles.error}>{error}</p> : null}
        {loading ? (
          <div className={styles.loading}>Loading leave ledger…</div>
        ) : null}

        {!loading && tab === "overview" ? (
          <>
            <div className={`${styles.card} ${styles.hero}`}>
              <div className={styles.avatar} aria-hidden>
                {initials(employeeName) || "E"}
              </div>
              <div className={styles.heroText}>
                <p className={styles.welcome}>Welcome, {employeeName}</p>
                {pseudonym ? (
                  <p className={styles.pseudo}>{pseudonym}</p>
                ) : null}
                <p className={styles.meta}>
                  ID {employeeId}
                  {department ? ` · ${department}` : ""}
                  {joinedDate ? ` · Joined ${formatLeaveLedgerDate(joinedDate)}` : ""}
                </p>
              </div>
              <div className={styles.heroRight}>
                <span
                  className={`${styles.badge} ${
                    employmentStatus === "Probation"
                      ? styles.badgeWarn
                      : styles.badgeOk
                  }`}
                >
                  {empStatusLabel}
                </span>
                <div className={styles.cycleCap}>
                  Leave year {formatLeaveLedgerDate(cycleStart)} –{" "}
                  {formatLeaveLedgerDate(cycleEnd)}
                </div>
              </div>
            </div>

            <div className={`${styles.card} ${styles.poolCard}`}>
              <div className={styles.lbl}>Annual + bereavement pool</div>
              <div className={`${styles.big} ${leftClass}`}>
                {fmtDays(poolLeftDisplay)}
                <small> of {fmtDays(annualAllowance)} days left</small>
              </div>
              <div className={styles.bar} aria-hidden>
                <i className={styles.segAnnual} style={{ width: `${barAnnual}%` }} />
                <i
                  className={styles.segBereavement}
                  style={{ width: `${barBer}%` }}
                />
                <i className={styles.segPending} style={{ width: `${barPend}%` }} />
              </div>
              <div className={styles.cap}>
                Used <b>{fmtDays(poolUsedDisplay)}</b>
                {" · "}
                Bereavement{" "}
                <b>
                  {fmtDays(bereavementBalance)}/{BEREAVEMENT_ALLOWANCE}
                </b>
              </div>
            </div>

            <div className={styles.two}>
              <div className={styles.card}>
                <div className={styles.lbl}>Year-end encashment</div>
                <div style={{ marginTop: 8 }}>
                  <div className={styles.row}>
                    <span>Status</span>
                    {statusBadge}
                  </div>
                  <div className={styles.row}>
                    <span>Remaining days</span>
                    <b className={styles.mono}>{fmtDays(encash.daysLeft)}</b>
                  </div>
                  <div className={styles.row}>
                    <span>Encashable days (max {ENCASH_MAX_DAYS})</span>
                    <b className={styles.mono} style={{ color: "#2c8058" }}>
                      {fmtDays(encash.encashableDays)}
                    </b>
                  </div>
                  <div className={styles.row}>
                    <span>Forfeited at year end</span>
                    <b
                      className={`${styles.mono}${
                        encash.forfeitedAtYearEnd ? ` ${styles.low}` : ""
                      }`}
                    >
                      {fmtDays(encash.forfeitedAtYearEnd)}
                    </b>
                  </div>
                  <div className={styles.row}>
                    <span>Leave year closes in</span>
                    <b
                      className={`${styles.mono}${
                        encash.daysUntilClose <= 60 ? ` ${styles.mid}` : ""
                      }`}
                    >
                      {encash.daysUntilClose} days
                    </b>
                  </div>
                </div>
              </div>

              <div className={styles.card}>
                <div className={styles.lbl}>Recent requests</div>
                <div style={{ marginTop: 6 }}>
                  {recent.length === 0 ? (
                    <div className={styles.empty}>No requests yet.</div>
                  ) : (
                    recent.map((r) => (
                      <div key={r.id} className={styles.listItem}>
                        <div>
                          <b>
                            {titleCat(r.leave_category)} · {fmtDays(Number(r.total_days) || 0)}
                            d
                          </b>
                          <div className={styles.listDates}>
                            {formatRange(r.start_date, r.end_date)}
                          </div>
                        </div>
                        <span
                          className={`${styles.badge} ${statusClass(r.status)}`}
                        >
                          {String(r.status || "pending").replace(/^./, (c) =>
                            c.toUpperCase()
                          )}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </>
        ) : null}

        {!loading && tab === "apply" ? (
          <>
            <h1 className={styles.applyTitle}>Apply for leave</h1>
            <p className={styles.applySub}>
              Weekends aren&apos;t counted. At year close, up to {ENCASH_MAX_DAYS}{" "}
              remaining annual days may be encashed; the rest are forfeited.
            </p>
            <div
              className={`${styles.balanceRow}${
                showMaternity || showPaternity ? ` ${styles.balanceRow3}` : ""
              }`}
            >
              <div className={styles.balanceCard}>
                <div className={styles.lbl}>Annual leave</div>
                <div className={styles.balanceValue}>
                  {fmtDays(Math.max(0, annualBalance - pendingPoolDays))}
                  <small> / {fmtDays(annualAllowance)} left</small>
                </div>
                <div className={styles.cap}>
                  Used <b>{fmtDays(annualUsedDisplay)}</b> · Pending{" "}
                  <b>{fmtDays(pendingPoolDays)}</b>
                </div>
              </div>
              <div className={`${styles.balanceCard} ${styles.balanceCardBer}`}>
                <div className={styles.lbl}>Bereavement</div>
                <div className={styles.balanceValue}>
                  {fmtDays(bereavementBalance)}
                  <small> / {BEREAVEMENT_ALLOWANCE} left</small>
                </div>
                <div className={styles.cap}>
                  Used <b>{fmtDays(bereavementUsedDisplay)}</b>
                </div>
              </div>
              {showMaternity ? (
                <div className={`${styles.balanceCard} ${styles.balanceCardMat}`}>
                  <div className={styles.lbl}>Maternity</div>
                  <div className={styles.balanceValue}>
                    {fmtDays(maternityBalance)}
                    <small> / {fmtDays(maternityAllowance)} left</small>
                  </div>
                  <div className={styles.cap}>
                    Used <b>{fmtDays(maternityUsedDisplay)}</b>
                  </div>
                </div>
              ) : null}
              {showPaternity ? (
                <div className={`${styles.balanceCard} ${styles.balanceCardPat}`}>
                  <div className={styles.lbl}>Paternity</div>
                  <div className={styles.balanceValue}>
                    {fmtDays(paternityBalance)}
                    <small> / {fmtDays(paternityAllowance)} left</small>
                  </div>
                  <div className={styles.cap}>
                    Used <b>{fmtDays(paternityUsedDisplay)}</b>
                  </div>
                </div>
              ) : null}
            </div>
            <div className={styles.card}>
              <div className={styles.formGrid}>
                <div className={styles.field}>
                  <label className={styles.fieldLabel} htmlFor="ll-cat">
                    Leave type
                  </label>
                  <select
                    id="ll-cat"
                    className={styles.select}
                    value={leaveType}
                    onChange={(e) =>
                      setLeaveType(e.target.value as LeaveCategoryValue)
                    }
                  >
                    {leaveTypeOptions.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className={styles.field}>
                  <span className={styles.fieldLabel} id="ll-duration-label">
                    Duration
                  </span>
                  <div
                    className={styles.durationRadios}
                    role="radiogroup"
                    aria-labelledby="ll-duration-label"
                  >
                    {LEAVE_DURATION_OPTIONS.map((o) => {
                      const id = `ll-duration-${o.value}`;
                      const checked = duration === o.value;
                      const label =
                        o.value === "full"
                          ? "Full day"
                          : o.value === "first_half"
                            ? "First half"
                            : "Second half";
                      return (
                        <label
                          key={o.value}
                          htmlFor={id}
                          className={`${styles.durationOption}${
                            checked ? ` ${styles.durationOptionOn}` : ""
                          }`}
                        >
                          <input
                            id={id}
                            type="radio"
                            name="ll-duration"
                            value={o.value}
                            checked={checked}
                            onChange={() => {
                              setDuration(o.value);
                              if (
                                (o.value === "first_half" ||
                                  o.value === "second_half") &&
                                fromDate
                              ) {
                                setToDate(fromDate);
                              }
                            }}
                          />
                          <span className={styles.durationDot} aria-hidden />
                          <span>{label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
                <div className={styles.field}>
                  <label className={styles.fieldLabel} htmlFor="ll-from">
                    From
                  </label>
                  <LeaveDateInput
                    id="ll-from"
                    value={fromDate}
                    onChange={(v) => {
                      setFromDate(v);
                      if (isHalfDuration) setToDate(v);
                    }}
                  />
                </div>
                <div className={styles.field}>
                  <label className={styles.fieldLabel} htmlFor="ll-to">
                    To
                  </label>
                  <LeaveDateInput
                    id="ll-to"
                    value={toDate}
                    disabled={isHalfDuration}
                    min={fromDate || undefined}
                    onChange={setToDate}
                  />
                </div>
                <div className={`${styles.field} ${styles.fieldFull}`}>
                  <label className={styles.fieldLabel} htmlFor="ll-why">
                    Reason
                  </label>
                  <textarea
                    id="ll-why"
                    className={styles.textarea}
                    placeholder="Short note for your manager"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </div>
                <div
                  className={`${styles.preview}${
                    applyPreview.err ? ` ${styles.previewErr}` : ""
                  }`}
                >
                  {applyPreview.message}
                </div>
                <div className={styles.fieldFull}>
                  <button
                    type="button"
                    className={styles.submitBtn}
                    disabled={!applyPreview.ok || submitting}
                    onClick={() => void submitLeave()}
                  >
                    {submitting ? "Submitting…" : "Submit request"}
                  </button>
                </div>
              </div>
            </div>
          </>
        ) : null}

        {!loading && tab === "requests" ? (
          <>
            <h1 className={styles.applyTitle}>My requests</h1>
            <p className={styles.applySub}>
              Leave dates = days you took off. Applied on = when you submitted the
              request.
            </p>
            <div className={styles.card} style={{ padding: 0 }}>
              {leaves.length === 0 ? (
                <div className={styles.empty}>No requests yet.</div>
              ) : (
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 560 }}>
                    <thead>
                      <tr>
                        {[
                          "Type",
                          "Leave dates",
                          "Days",
                          "Applied on",
                          "Status",
                          "Note",
                        ].map((h) => (
                          <th
                            key={h}
                            style={{
                              textAlign: "left",
                              fontSize: 10.5,
                              textTransform: "uppercase",
                              letterSpacing: "0.05em",
                              color: "#94a3b8",
                              padding: "11px 14px",
                              background: "#fafbfc",
                              borderBottom: "1px solid #e8edf3",
                            }}
                          >
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {[...leaves]
                        .sort((a, b) =>
                          String(b.requested_at || b.start_date || "").localeCompare(
                            String(a.requested_at || a.start_date || "")
                          )
                        )
                        .map((r) => (
                          <tr key={r.id}>
                            <td style={{ padding: "12px 14px", borderBottom: "1px solid #e8edf3", fontSize: 13 }}>
                              <span className={`${styles.badge} ${styles.badgeMuted}`}>
                                {titleCat(r.leave_category)}
                              </span>
                            </td>
                            <td
                              className={styles.mono}
                              style={{
                                padding: "12px 14px",
                                borderBottom: "1px solid #e8edf3",
                                fontSize: 12,
                                fontWeight: 500,
                              }}
                            >
                              {formatRange(r.start_date, r.end_date)}
                            </td>
                            <td
                              className={styles.mono}
                              style={{
                                padding: "12px 14px",
                                borderBottom: "1px solid #e8edf3",
                                fontSize: 13,
                              }}
                            >
                              {fmtDays(Number(r.total_days) || 0)}
                            </td>
                            <td
                              className={styles.mono}
                              style={{
                                padding: "12px 14px",
                                borderBottom: "1px solid #e8edf3",
                                fontSize: 12,
                                fontWeight: 500,
                                color: "#475569",
                              }}
                            >
                              {formatAppliedOn(r.requested_at)}
                            </td>
                            <td style={{ padding: "12px 14px", borderBottom: "1px solid #e8edf3" }}>
                              <span className={`${styles.badge} ${statusClass(r.status)}`}>
                                {String(r.status || "pending").replace(/^./, (c) =>
                                  c.toUpperCase()
                                )}
                              </span>
                            </td>
                            <td
                              style={{
                                padding: "12px 14px",
                                borderBottom: "1px solid #e8edf3",
                                fontSize: 12,
                                color: "#64748b",
                                maxWidth: 260,
                              }}
                            >
                              {displayNote(r.reason)}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

export default function LeaveLedgerPage() {
  return (
    <Suspense
      fallback={
        <div className={styles.page}>
          <BackToDashboard />
          <div className={styles.loading}>Loading leave ledger…</div>
        </div>
      }
    >
      <LeaveLedgerPageInner />
    </Suspense>
  );
}
