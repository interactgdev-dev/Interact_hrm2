"use client";

import React, { useEffect, useMemo, useState } from "react";
import leaveStyles from "../../leave/leave.module.css";
import { EmployeeTableNameCell } from "../../components/EmployeeTableNameCell";
import { useEmployeeDetailPopup } from "../../components/use-employee-detail-popup";
import {
  ENCASH_MAX_DAYS,
  computeEncashment,
  formatLeaveLedgerDate,
  getLeaveCycleEndYmd,
  getLeaveCycleStartYmd,
} from "@/lib/leave-ledger";
import { leaveDateToYmd } from "@/lib/leave-cycle";
import { getDateStringInTimeZone, SERVER_TIMEZONE } from "@/lib/timezone";
import { leaveEmployeeDisplayNames } from "@/lib/display-pseudonym";

type RawEmp = {
  id: number;
  first_name?: string;
  last_name?: string;
  employee_code?: string;
  employment_status?: string;
  joined_date?: string | Date | null;
  department_name?: string | null;
  annual_allowance?: number;
  annual_used?: number;
  annual_current_balance?: number;
  leave_cycle_start?: string | null;
  pseudonym?: string;
};

type EncashRow = {
  id: number;
  name: string;
  pseudonym: string;
  department: string;
  employmentStatus: string;
  dojYmd: string | null;
  cycleStart: string | null;
  cycleEnd: string | null;
  daysUsed: number;
  allowance: number;
  balance: number;
  status: "eligible" | "not_permanent";
  encashable: number;
  forfeited: number;
  daysUntilClose: number;
};

type EligibilityFilter = "all" | "eligible" | "not_permanent" | "year_end_soon";

function asOfDate(ymd: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return new Date();
  return new Date(
    Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0),
  );
}

function fmtDays(n: number): string {
  const x = Math.round(n * 10) / 10;
  return Number.isInteger(x) ? String(x) : x.toFixed(1);
}

function todayYmd(): string {
  return getDateStringInTimeZone(new Date(), SERVER_TIMEZONE);
}

export default function LeaveEncashmentPanel() {
  const { openFromRow, popup, getPhoto } = useEmployeeDetailPopup();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [rows, setRows] = useState<EncashRow[]>([]);
  const [asOf, setAsOf] = useState(todayYmd);
  const [search, setSearch] = useState("");
  const [department, setDepartment] = useState("");
  const [eligibility, setEligibility] = useState<EligibilityFilter>("all");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setError("");
      try {
        const viewerId = String(localStorage.getItem("employeeId") || "").trim();
        const viewerQs = viewerId
          ? `&viewerId=${encodeURIComponent(viewerId)}`
          : "";
        const headers: HeadersInit = viewerId
          ? { "x-employee-id": viewerId, "x-hrm-employee-id": viewerId }
          : {};
        const [balRes, listRes] = await Promise.all([
          fetch(`/api/employee-leave-allowances?ts=${Date.now()}${viewerQs}`, {
            cache: "no-store",
            headers,
          }),
          fetch(`/api/employee-list?ts=${Date.now()}${viewerQs}`, {
            cache: "no-store",
            headers,
          }),
        ]);
        const balData = await balRes.json();
        const listData = await listRes.json().catch(() => null);
        if (cancelled) return;
        if (!balData?.success || !Array.isArray(balData.employees)) {
          setError(balData?.error || "Could not load leave balances");
          setRows([]);
          return;
        }

        const detailById = new Map<
          number,
          { pseudonym: string; department_name: string }
        >();
        const list = Array.isArray(listData?.employees)
          ? listData.employees
          : Array.isArray(listData)
            ? listData
            : [];
        for (const row of list) {
          const id = Number(row.id);
          if (!Number.isFinite(id)) continue;
          detailById.set(id, {
            pseudonym: String(row.pseudonym || "").trim(),
            department_name: String(row.department_name || "").trim(),
          });
        }

        const now = asOfDate(asOf);
        const next: EncashRow[] = (balData.employees as RawEmp[]).map((emp) => {
          const id = Number(emp.id);
          const detail = detailById.get(id);
          const name =
            `${String(emp.first_name || "").trim()} ${String(emp.last_name || "").trim()}`.trim() ||
            `Employee ${id}`;
          const dojYmd = leaveDateToYmd(emp.joined_date);
          const cycleStart =
            getLeaveCycleStartYmd(emp.joined_date || null, now) ||
            String(emp.leave_cycle_start || "").slice(0, 10) ||
            null;
          const cycleEnd = getLeaveCycleEndYmd(emp.joined_date || null, now);
          const balance = Math.max(0, Number(emp.annual_current_balance) || 0);
          const allowance = Math.max(0, Number(emp.annual_allowance) || 0);
          const daysUsed = Math.max(0, Number(emp.annual_used) || 0);
          const snap = computeEncashment({
            employmentStatus: emp.employment_status || "Permanent",
            daysLeft: balance,
            leaveCycleEndYmd: cycleEnd,
            now,
          });
          return {
            id,
            name,
            pseudonym:
              detail?.pseudonym ||
              String(emp.pseudonym || "").trim() ||
              "—",
            department:
              String(emp.department_name || "").trim() ||
              detail?.department_name ||
              "—",
            employmentStatus:
              String(emp.employment_status || "").trim() || "Permanent",
            dojYmd,
            cycleStart,
            cycleEnd,
            daysUsed,
            allowance,
            balance,
            status: snap.status,
            encashable: snap.encashableDays,
            forfeited: snap.forfeitedAtYearEnd,
            daysUntilClose: snap.daysUntilClose,
          };
        });

        next.sort((a, b) => {
          if (a.daysUntilClose !== b.daysUntilClose) {
            return a.daysUntilClose - b.daysUntilClose;
          }
          return a.name.localeCompare(b.name);
        });
        setRows(next);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Network error");
          setRows([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [asOf]);

  const departments = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) {
      if (r.department && r.department !== "—") set.add(r.department);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (department && r.department !== department) return false;
      if (eligibility === "eligible" && r.status !== "eligible") return false;
      if (eligibility === "not_permanent" && r.status !== "not_permanent") {
        return false;
      }
      if (
        eligibility === "year_end_soon" &&
        !(r.status === "eligible" && r.daysUntilClose <= 30)
      ) {
        return false;
      }
      if (!q) return true;
      const hay =
        `${r.id} ${r.name} ${r.pseudonym} ${r.department}`.toLowerCase();
      return hay.includes(q);
    });
  }, [rows, search, department, eligibility]);

  const stats = useMemo(() => {
    const eligible = filtered.filter((r) => r.status === "eligible");
    const notPermanent = filtered.filter((r) => r.status === "not_permanent");
    return {
      eligibleCount: eligible.length,
      daysToEncash: eligible.reduce((s, r) => s + r.encashable, 0),
      daysForfeited: eligible.reduce((s, r) => s + r.forfeited, 0),
      notEligibleCount: notPermanent.length,
      yearEndSoon: eligible.filter((r) => r.daysUntilClose <= 30).length,
      yearEndToday: eligible.filter((r) => r.daysUntilClose === 0).length,
    };
  }, [filtered]);

  return (
    <>
      {popup}

      <div className={leaveStyles.statRow}>
        <div className={`${leaveStyles.statCard} ${leaveStyles.statCardGreen}`}>
          <p className={leaveStyles.statLabel}>Eligible</p>
          <p className={leaveStyles.statValue}>{stats.eligibleCount}</p>
          <p className={leaveStyles.statSub}>
            {stats.yearEndToday} at year end today · {stats.yearEndSoon} within
            30 days
          </p>
        </div>
        <div className={`${leaveStyles.statCard} ${leaveStyles.statCardPurple}`}>
          <p className={leaveStyles.statLabel}>Days to encash</p>
          <p className={leaveStyles.statValue}>{fmtDays(stats.daysToEncash)}</p>
          <p className={leaveStyles.statSub}>
            Cap {ENCASH_MAX_DAYS} days per employee
          </p>
        </div>
        <div className={`${leaveStyles.statCard} ${leaveStyles.statCardGold}`}>
          <p className={leaveStyles.statLabel}>Days forfeited</p>
          <p className={leaveStyles.statValue}>{fmtDays(stats.daysForfeited)}</p>
          <p className={leaveStyles.statSub}>
            Unused above the {ENCASH_MAX_DAYS}-day cap
          </p>
        </div>
        <div className={`${leaveStyles.statCard} ${leaveStyles.statCardRed}`}>
          <p className={leaveStyles.statLabel}>Not eligible</p>
          <p className={leaveStyles.statValue}>{stats.notEligibleCount}</p>
          <p className={leaveStyles.statSub}>On probation</p>
        </div>
      </div>

      <div className={leaveStyles.toolbar}>
        <div className={leaveStyles.filterField}>
          <label htmlFor="encash-as-of">Calculate as of</label>
          <input
            id="encash-as-of"
            type="date"
            className={leaveStyles.toolbarSelect}
            value={asOf}
            onChange={(e) => setAsOf(e.target.value || todayYmd())}
            aria-label="Calculate as of"
          />
        </div>
        <div className={`${leaveStyles.filterField} ${leaveStyles.searchField}`}>
          <label htmlFor="encash-search">Search</label>
          <div className={leaveStyles.searchWrap}>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden
            >
              <circle cx="11" cy="11" r="7" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              id="encash-search"
              type="search"
              className={leaveStyles.toolbarSearch}
              placeholder="Search by name, pseudo name, or ID"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              autoComplete="off"
            />
          </div>
        </div>
        <div className={leaveStyles.filterField}>
          <label htmlFor="encash-filter-dept">Department</label>
          <select
            id="encash-filter-dept"
            className={leaveStyles.toolbarSelect}
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            aria-label="Filter by department"
          >
            <option value="">All departments</option>
            {departments.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>
        <div className={leaveStyles.filterField}>
          <label htmlFor="encash-filter-elig">Eligibility</label>
          <select
            id="encash-filter-elig"
            className={leaveStyles.toolbarSelect}
            value={eligibility}
            onChange={(e) =>
              setEligibility(e.target.value as EligibilityFilter)
            }
            aria-label="Filter by eligibility"
          >
            <option value="all">All eligibility</option>
            <option value="eligible">Eligible</option>
            <option value="year_end_soon">Year ending (30 days or less)</option>
            <option value="not_permanent">Not permanent</option>
          </select>
        </div>
      </div>

      <div className={`${leaveStyles.reqTableShell} ${leaveStyles.sumTableShell}`}>
        <div className={leaveStyles.reqTableScroll}>
          <table
            className={`${leaveStyles.reqTable} ${leaveStyles.balTable} ${leaveStyles.sumTable} ${leaveStyles.encashTable}`}
          >
            <thead>
              <tr>
                <th>ID</th>
                <th>Employee</th>
                <th>Department</th>
                <th>Working year</th>
                <th>Days used</th>
                <th>Balance</th>
                <th>Eligibility</th>
                <th>Encashable</th>
                <th>Forfeited</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={9} className={leaveStyles.reqEmpty}>
                    Loading…
                  </td>
                </tr>
              ) : error ? (
                <tr>
                  <td
                    colSpan={9}
                    className={leaveStyles.reqEmpty}
                    style={{ color: "#bc3a3a" }}
                  >
                    {error}
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={9} className={leaveStyles.reqEmpty}>
                    No employees match these filters.
                  </td>
                </tr>
              ) : (
                filtered.map((r) => {
                  return (
                    <tr key={r.id}>
                      <td className={leaveStyles.reqId}>{r.id}</td>
                      <td>
                        <div className={leaveStyles.personCell}>
                          {(() => {
                            const d = leaveEmployeeDisplayNames(
                              r.name,
                              r.pseudonym,
                            );
                            return (
                              <EmployeeTableNameCell
                                name={d.primary}
                                secondary={d.secondary}
                                avatarName={d.avatarName}
                                employeeId={r.id}
                                photo={getPhoto(r.id)}
                                onOpen={() =>
                                  openFromRow({
                                    employee_id: r.id,
                                    employee_name: r.name,
                                    first_name: r.name.split(" ")[0] || r.name,
                                    last_name: r.name
                                      .split(" ")
                                      .slice(1)
                                      .join(" "),
                                    pseudonym: d.secondary ? d.primary : "",
                                    department_name: r.department,
                                  })
                                }
                              />
                            );
                          })()}
                        </div>
                      </td>
                      <td
                        className={leaveStyles.sumDeptCell}
                        title={r.department}
                      >
                        {r.department}
                      </td>
                      <td className={leaveStyles.encashYearCell}>
                        <div className={leaveStyles.encashYearMeta}>
                          <span>
                            DOJ {r.dojYmd ? formatLeaveLedgerDate(r.dojYmd) : "—"}
                          </span>
                          <span>
                            {formatLeaveLedgerDate(r.cycleStart)} –{" "}
                            {formatLeaveLedgerDate(r.cycleEnd)}
                          </span>
                        </div>
                      </td>
                      <td>
                        {fmtDays(r.daysUsed)} / {fmtDays(r.allowance)}
                      </td>
                      <td className={leaveStyles.sumTotal}>
                        {fmtDays(r.balance)}
                      </td>
                      <td>
                        {r.status === "eligible" ? (
                          <span
                            className={`${leaveStyles.badge} ${leaveStyles.badgeApproved}`}
                          >
                            Eligible
                          </span>
                        ) : (
                          <span
                            className={`${leaveStyles.badge} ${leaveStyles.badgeRejected}`}
                          >
                            Not permanent
                          </span>
                        )}
                      </td>
                      <td className={leaveStyles.sumOk}>
                        {r.status === "eligible"
                          ? fmtDays(r.encashable)
                          : "—"}
                      </td>
                      <td
                        className={
                          r.status === "eligible" && r.forfeited > 0
                            ? leaveStyles.sumBad
                            : leaveStyles.sumWarn
                        }
                      >
                        {r.status === "eligible"
                          ? fmtDays(r.forfeited)
                          : "—"}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
