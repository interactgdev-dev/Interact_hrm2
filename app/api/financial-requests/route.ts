import { NextRequest, NextResponse } from "next/server";
import { pool, query } from "@/lib/db";
import { clearProcessedLoanAdvance } from "@/lib/loan-advance-payroll-report";
import {
  ensureFinancialRequestsTable,
  broadcastFinancialRequestUpdate,
  FINANCIAL_REQUESTS_TABLE,
} from "@/lib/financial-requests-table";
import {
  employeeInitials,
  loadEmployeePhotoMaps,
  resolveEmployeePhoto,
} from "@/lib/employee-photo";
import {
  resolveFinancialApproverContext,
  rowInFinancialScope,
  rowCanFinancialApprove,
} from "@/lib/financial-request-scope";
import {
  loadEmployeeBalances,
  loadLoanInstallmentSchedules,
  remainingForRequest,
  scheduleForLoanRequest,
  installmentProgress,
  totalMonthlyDeduction,
  loadOpenAdvanceLedger,
  loadOpenLoanEmployeeIds,
} from "@/lib/loan-advance-balances";
import {
  markMonthDeductionsPaid,
  syncAdvanceLedger,
  syncLoanInstallmentFromLegacy,
  syncNewLoanFromLegacy,
} from "@/lib/employee-financial-history";
import {
  EMPLOYEE_ADVANCE_SELF_REQUEST_ENABLED,
  EMPLOYEE_LOAN_SELF_REQUEST_ENABLED,
} from "@/lib/employee-self-request";

function nextMonth(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(y, m, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function karachiYm(): string {
  return new Date()
    .toLocaleString("en-CA", { timeZone: "Asia/Karachi" })
    .slice(0, 7);
}

async function enrichRows(list: Record<string, unknown>[]) {
  const maps = await loadEmployeePhotoMaps();
  const ids = [
    ...new Set(
      list
        .map((r) => String(r.employee_id || "").trim())
        .filter((id) => /^\d+$/.test(id)),
    ),
  ];
  const metaById = new Map<
    string,
    {
      employee_code: string | null;
      pseudonym: string | null;
      department_name: string | null;
      employment_status: string | null;
      full_name: string | null;
    }
  >();
  if (ids.length) {
    // String + number ids for Mongo employee_id / id shape differences.
    const idParams = ids.flatMap((id) => [id, Number(id)]);
    const placeholders = idParams.map(() => "?").join(",");
    const [metaRows]: any = await query(
      `SELECT e.id,
              e.employee_code,
              e.pseudonym,
              e.first_name,
              e.last_name,
              e.middle_name,
              e.status AS employment_status,
              d.name AS department_name,
              j.job_category
       FROM hrm_employees e
       LEFT JOIN employee_jobs j ON e.id = j.employee_id
       LEFT JOIN departments d ON j.department_id = d.id
       WHERE e.id IN (${placeholders})`,
      idParams,
    );
    for (const m of Array.isArray(metaRows) ? metaRows : []) {
      const id = String(m.id);
      const dept =
        (m.department_name ? String(m.department_name) : "") ||
        (m.job_category ? String(m.job_category) : "") ||
        null;
      const fullName = `${m.first_name || ""} ${m.middle_name || ""} ${m.last_name || ""}`
        .replace(/\s+/g, " ")
        .trim();
      // Prefer row that already has a department when jobs join duplicates.
      const prev = metaById.get(id);
      if (prev?.department_name && !dept) continue;
      metaById.set(id, {
        employee_code: m.employee_code ? String(m.employee_code) : null,
        pseudonym: m.pseudonym ? String(m.pseudonym) : null,
        department_name: dept,
        employment_status: m.employment_status
          ? String(m.employment_status)
          : null,
        full_name: fullName || null,
      });
    }
  }

  return list.map((row) => {
    const eid = String(row.employee_id || "");
    const meta = metaById.get(eid);
    const amount = Number(row.amount) || 0;
    const installments = row.installments != null ? Number(row.installments) : null;
    const installmentAmount =
      row.request_type === "loan" && installments && installments > 0
        ? Math.round((amount / installments) * 100) / 100
        : null;
    const storedName = String(row.employee_name || "").trim();
    const metaName = String(meta?.full_name || "").trim();
    const placeholder =
      !storedName || storedName.toLowerCase() === "employee";
    const name =
      (!placeholder ? storedName : "") ||
      metaName ||
      String(meta?.pseudonym || "").trim() ||
      storedName ||
      "Employee";
    return {
      ...row,
      employee_name: name,
      employee_code: meta?.employee_code || eid,
      pseudonym: meta?.pseudonym || null,
      department_name: meta?.department_name || null,
      employment_status: meta?.employment_status || null,
      installment_amount: installmentAmount,
      photo: resolveEmployeePhoto(eid, maps.employeePhotos, maps.shellAvatars),
      initials: employeeInitials(name),
    };
  });
}

async function fetchEmployeePayrollMeta(employeeId: string) {
  const [rows]: any = await query(
    `SELECT e.id, e.pseudonym,
            d.name AS department_name,
            j.job_category,
            TRIM(CONCAT(COALESCE(e.first_name,''), ' ', COALESCE(e.last_name,''))) AS employee_name
     FROM hrm_employees e
     LEFT JOIN employee_jobs j ON e.id = j.employee_id
     LEFT JOIN departments d ON j.department_id = d.id
     WHERE CAST(e.id AS CHAR) = ? OR e.employee_code = ?
     LIMIT 1`,
    [employeeId, employeeId],
  );
  const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
  if (!row) return null;
  if (!row.department_name && row.job_category) {
    row.department_name = row.job_category;
  }
  return row;
}

function roundPkr(n: number) {
  return Math.round(Number(n) || 0);
}

/** Build installment amounts so the full loan principal is scheduled. */
function splitLoanInstallments(
  loanAmount: number,
  installments: number,
  preferredPer?: number | null,
): number[] {
  const count = Math.max(1, Math.floor(installments) || 1);
  const total = roundPkr(loanAmount);
  const preferred =
    preferredPer != null && Number.isFinite(preferredPer) && preferredPer > 0
      ? roundPkr(preferredPer)
      : null;
  const amounts: number[] = [];
  let left = total;
  for (let i = 0; i < count; i++) {
    if (i === count - 1) {
      amounts.push(Math.max(0, left));
      break;
    }
    const equalSlice = Math.max(1, Math.floor(total / count));
    const slice = preferred ? Math.min(preferred, left) : Math.min(equalSlice, left);
    amounts.push(Math.max(0, slice));
    left = Math.max(0, left - slice);
  }
  return amounts;
}

async function createLoanInstallments(
  employeeId: string,
  loanAmount: number,
  installments: number,
  startMonth: string,
  paidCount = 0,
  preferredPer?: number | null,
) {
  const empIdNum = Number(employeeId);
  const empId = Number.isFinite(empIdNum) ? empIdNum : employeeId;
  const amounts = splitLoanInstallments(loanAmount, installments, preferredPer);
  const perMonth = amounts[0] || roundPkr(loanAmount / Math.max(1, installments));
  const paidN = Math.max(0, Math.min(installments, Math.floor(paidCount) || 0));
  const [y, m] = startMonth.split("-").map(Number);
  const months: string[] = [];
  for (let i = 0; i < installments; i++) {
    const d = new Date(y, m - 1 + i, 1);
    const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const amt = amounts[i] ?? perMonth;
    months.push(month);
    const isPaid = i < paidN;
    await pool.query(
      `INSERT INTO loan_installments
       (employee_id, month, original_amount, paid_amount, payable_this_month, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [
        empId,
        month,
        amt,
        isPaid ? amt : 0,
        amt,
        isPaid ? "paid" : "pending",
      ],
    );
  }
  await syncNewLoanFromLegacy({
    employeeId: empId,
    principal: loanAmount,
    installmentCount: installments,
    startMonth,
    perMonth,
    amounts,
  });
  // Mirror paid months into history ledger (syncNewLoan always inserts pending).
  for (let i = 0; i < paidN; i++) {
    const amt = amounts[i] ?? perMonth;
    await syncLoanInstallmentFromLegacy({
      employeeId: empId,
      month: months[i],
      payable: amt,
      status: "paid",
      paidAmount: amt,
    });
  }
}

export async function GET(req: NextRequest) {
  try {
    await ensureFinancialRequestsTable();
    const { searchParams } = new URL(req.url);
    const employeeId = searchParams.get("employeeId");
    const viewerId = searchParams.get("viewerId");
    const inbox =
      searchParams.get("inbox") === "1" || searchParams.get("inbox") === "true";
    const companyWide =
      searchParams.get("company") === "1" ||
      searchParams.get("company") === "true";
    const status = searchParams.get("status");
    const requestType = searchParams.get("requestType");

    // Never return the company-wide list unless the caller asked for inbox or admin company view.
    if (!employeeId && !inbox && !companyWide) {
      return NextResponse.json(
        { success: false, error: "employeeId, inbox, or company scope required" },
        { status: 400 },
      );
    }
    if (inbox && !viewerId && !companyWide) {
      return NextResponse.json({
        success: true,
        requests: [],
        canViewInbox: false,
        canApprove: false,
      });
    }

    let sql = `SELECT * FROM ${FINANCIAL_REQUESTS_TABLE} WHERE 1=1`;
    const params: (string | number)[] = [];

    if (employeeId && !inbox && !companyWide) {
      sql += " AND employee_id = ?";
      params.push(employeeId);
    }
    if (status && status !== "all") {
      sql += " AND status = ?";
      params.push(status);
    }
    if (requestType) {
      sql += " AND request_type = ?";
      params.push(requestType);
    }

    sql += " ORDER BY requested_at DESC";
    const [rows]: any = await query(sql, params);
    let list: Record<string, unknown>[] = Array.isArray(rows) ? rows : [];

    let approver: Awaited<
      ReturnType<typeof resolveFinancialApproverContext>
    > = null;

    if (viewerId) {
      approver = await resolveFinancialApproverContext(viewerId);
    }

    // Enrich first so hierarchy filter can use live department_name.
    let enriched = await enrichRows(list);

    // Scoped inbox (CEO/HR employee dashboard). Admin company=1 keeps full list.
    if (inbox && viewerId && !companyWide) {
      if (!approver?.canViewInbox) {
        return NextResponse.json({
          success: true,
          requests: [],
          canViewInbox: false,
          canApprove: false,
          isDeptHeadCeo: false,
          isHrViewer: false,
          isFinanceViewer: false,
        });
      }
      enriched = enriched.filter((r) =>
        rowInFinancialScope(
          String((r as { employee_id?: string }).employee_id || ""),
          approver!,
          (r as { department_name?: string | null }).department_name,
        ),
      );
    }

    const requestEmpIds = enriched.map((r) =>
      String((r as { employee_id?: string }).employee_id || ""),
    );

    // Register/history must also list unpaid ledger advances/loans that never
    // went through employee_financial_requests (otherwise cards show amounts
    // with no rows underneath).
    const includeLedger =
      !status || status === "all" || status === "approved";
    const companyLedger =
      companyWide ||
      Boolean(
        inbox &&
          approver?.canViewInbox &&
          approver.allowedEmployeeIds == null,
      );
    let ledgerEmpFilter: string[] | null = null;
    if (employeeId && !inbox && !companyWide) ledgerEmpFilter = [employeeId];
    else if (!companyLedger && inbox && approver?.allowedEmployeeIds) {
      ledgerEmpFilter = [...approver.allowedEmployeeIds].filter((id) =>
        /^\d+$/.test(String(id)),
      );
    } else if (!companyLedger && inbox && viewerId) {
      ledgerEmpFilter = requestEmpIds;
    }

    const scopedLedgerIds = companyLedger ? null : ledgerEmpFilter ?? [];
    const openAdvances = includeLedger
      ? await loadOpenAdvanceLedger(scopedLedgerIds)
      : [];
    const openLoanEmpIds = includeLedger
      ? await loadOpenLoanEmployeeIds(scopedLedgerIds)
      : [];

    const employeeIds = [
      ...new Set(
        [
          ...requestEmpIds,
          ...openAdvances.map((a) => a.employee_id),
          ...openLoanEmpIds,
          ...(employeeId && !inbox && !companyWide ? [employeeId] : []),
        ].filter((id) => /^\d+$/.test(String(id))),
      ),
    ];
    const balances = await loadEmployeeBalances(employeeIds);
    const schedulesByEmp = await loadLoanInstallmentSchedules(employeeIds);

    const requests = enriched.map((r) => {
      const eid = String((r as { employee_id?: string }).employee_id || "");
      const dept = (r as { department_name?: string | null }).department_name;
      const status = String((r as { status?: string }).status || "").toLowerCase();
      const requestType = String(
        (r as { request_type?: string }).request_type || "",
      ).toLowerCase();
      const amount = Number((r as { amount?: number }).amount) || 0;
      const remaining = remainingForRequest(
        {
          status,
          request_type: requestType,
          amount,
          employee_id: eid,
        },
        balances,
      );

      let schedule: ReturnType<typeof scheduleForLoanRequest> = [];
      let paid_count: number | null = null;
      let total_installments: number | null =
        (r as { installments?: number | null }).installments != null
          ? Number((r as { installments?: number | null }).installments)
          : null;

      let installmentAmount =
        (r as { installment_amount?: number | null }).installment_amount ??
        null;

      if (status === "approved" && requestType === "loan") {
        schedule = scheduleForLoanRequest(
          schedulesByEmp.get(eid) || [],
          (r as { start_month?: string | null }).start_month,
          total_installments,
        );
        const prog = installmentProgress(schedule);
        paid_count = prog.paid;
        if (prog.total > 0) total_installments = prog.total;
        // Prefer live schedule (after Edit) over equal-split amount/installments.
        const nextDue =
          schedule.find((s) => s.status === "pending") ||
          schedule.find(
            (s) => s.status === "stop" || s.status === "stopped",
          ) ||
          schedule[schedule.length - 1];
        if (nextDue && Number.isFinite(Number(nextDue.amount))) {
          installmentAmount = Number(nextDue.amount);
        }
      } else if (status === "approved" && requestType === "advance") {
        total_installments = 1;
        paid_count = remaining != null && remaining <= 0 ? 1 : 0;
        schedule = [];
      }

      return {
        ...r,
        approved_amount: status === "approved" ? amount : null,
        remaining_amount: remaining,
        installment_amount: installmentAmount,
        schedule,
        paid_count,
        total_installments,
        // Admin company register may approve any pending row.
        viewer_can_approve: companyWide
          ? true
          : Boolean(
              approver && rowCanFinancialApprove(eid, approver, dept),
            ),
      };
    });

    const approvedAdvEmp = new Set(
      requests
        .filter(
          (r) =>
            String((r as { status?: string }).status || "").toLowerCase() ===
              "approved" &&
            String((r as { request_type?: string }).request_type || "").toLowerCase() ===
              "advance",
        )
        .map((r) => String((r as { employee_id?: string }).employee_id || "")),
    );
    const approvedLoanEmp = new Set(
      requests
        .filter(
          (r) =>
            String((r as { status?: string }).status || "").toLowerCase() ===
              "approved" &&
            String((r as { request_type?: string }).request_type || "").toLowerCase() ===
              "loan",
        )
        .map((r) => String((r as { employee_id?: string }).employee_id || "")),
    );

    const ledgerRaw: Record<string, unknown>[] = [];
    if (!requestType || requestType === "advance") {
      for (const adv of openAdvances) {
        if (approvedAdvEmp.has(adv.employee_id)) continue;
        ledgerRaw.push({
          id: -Math.abs(adv.id || 0) || -Number(adv.employee_id),
          employee_id: adv.employee_id,
          employee_name: adv.employee_name,
          request_type: "advance",
          amount: adv.amount,
          installments: 1,
          start_month: null,
          reason: "Outstanding advance",
          status: "approved",
          requested_at: adv.created_at,
          ledger_source: "advance_salary",
        });
      }
    }
    if (!requestType || requestType === "loan") {
      for (const eid of openLoanEmpIds) {
        if (approvedLoanEmp.has(eid)) continue;
        const bal = balances.get(eid);
        const remaining = Number(bal?.loanRemaining || 0);
        if (!(remaining > 0)) continue;
        const schedule = schedulesByEmp.get(eid) || [];
        ledgerRaw.push({
          id: -1000000 - Number(eid),
          employee_id: eid,
          employee_name: `Employee ${eid}`,
          request_type: "loan",
          amount: remaining,
          installments: schedule.length || null,
          start_month: schedule[0]?.month || null,
          reason: "Outstanding loan",
          status: "approved",
          requested_at: "",
          ledger_source: "loan_installments",
        });
      }
    }

    if (ledgerRaw.length) {
      let ledgerEnriched = await enrichRows(ledgerRaw);
      if (inbox && viewerId && !companyWide && approver) {
        ledgerEnriched = ledgerEnriched.filter((r) =>
          rowInFinancialScope(
            String((r as { employee_id?: string }).employee_id || ""),
            approver,
            (r as { department_name?: string | null }).department_name,
          ),
        );
      }
      for (const r of ledgerEnriched) {
        const eid = String((r as { employee_id?: string }).employee_id || "");
        const requestTypeLed = String(
          (r as { request_type?: string }).request_type || "",
        ).toLowerCase();
        const amount = Number((r as { amount?: number }).amount) || 0;
        const remaining = remainingForRequest(
          {
            status: "approved",
            request_type: requestTypeLed,
            amount,
            employee_id: eid,
          },
          balances,
        );
        let schedule: ReturnType<typeof scheduleForLoanRequest> = [];
        let paid_count: number | null = null;
        let total_installments: number | null =
          (r as { installments?: number | null }).installments != null
            ? Number((r as { installments?: number | null }).installments)
            : null;
        let installmentAmount: number | null = null;
        if (requestTypeLed === "loan") {
          schedule = schedulesByEmp.get(eid) || [];
          const prog = installmentProgress(schedule);
          paid_count = prog.paid;
          if (prog.total > 0) total_installments = prog.total;
          const nextDue =
            schedule.find((s) => s.status === "pending") ||
            schedule[schedule.length - 1];
          if (nextDue && Number.isFinite(Number(nextDue.amount))) {
            installmentAmount = Number(nextDue.amount);
          }
        } else {
          total_installments = 1;
          paid_count = remaining != null && remaining <= 0 ? 1 : 0;
        }
        requests.push({
          ...r,
          approved_amount: amount,
          remaining_amount:
            requestTypeLed === "advance" ? amount : remaining,
          installment_amount: installmentAmount,
          schedule,
          paid_count,
          total_installments,
          viewer_can_approve: false,
        } as (typeof requests)[number]);
      }
    }

    type SummaryRow = {
      id?: number;
      employee_id?: string;
      status?: string;
      request_type?: string;
      amount?: number;
      remaining_amount?: number | null;
      ledger_source?: string;
    };
    const forSummary = requests as SummaryRow[];
    const outstandingSeen = new Set<string>();
    let outstandingTotal = 0;
    const activeLoanEmps = new Set<string>();
    const activeAdvEmps = new Set<string>();
    for (const r of forSummary) {
      if (String(r.status) !== "approved") continue;
      const eid = String(r.employee_id || "").trim();
      const type = String(r.request_type || "").toLowerCase();
      const key = r.ledger_source
        ? `ledger:${r.ledger_source}:${r.id}`
        : `${eid}:${type}`;
      if (!outstandingSeen.has(key)) {
        outstandingSeen.add(key);
        outstandingTotal += Number(r.remaining_amount) || 0;
      }
      if (type === "loan" && Number(r.remaining_amount) > 0) {
        activeLoanEmps.add(eid);
      }
      if (type === "advance" && Number(r.remaining_amount) > 0) {
        activeAdvEmps.add(eid);
      }
    }
    const pendingCount = forSummary.filter(
      (r) => String(r.status) === "pending",
    ).length;
    const summary = {
      // UI shows a single "Awaiting Manager" card (HR card removed).
      awaitingHr: 0,
      awaitingManager: pendingCount,
      activeLoans: activeLoanEmps.size,
      activeAdvances: activeAdvEmps.size,
      totalDisbursed: forSummary
        .filter((r) => String(r.status) === "approved")
        .reduce((sum, r) => sum + (Number(r.amount) || 0), 0),
      outstanding: Math.round(outstandingTotal * 100) / 100,
      monthlyDeductionDue: totalMonthlyDeduction(balances),
    };

    return NextResponse.json({
      success: true,
      requests,
      summary,
      canViewInbox: companyWide
        ? true
        : Boolean(approver?.canViewInbox ?? !inbox),
      // Admin portal (company=1) always gets Approve/Reject.
      canApprove: companyWide ? true : Boolean(approver?.canApprove),
      isDeptHeadCeo: Boolean(approver?.isDeptHeadCeo),
      isHrViewer: Boolean(approver?.isHrViewer),
      isFinanceViewer: Boolean(approver?.isFinanceViewer),
      ownedChips: approver?.ownedChips || [],
      viewerName: approver?.viewerName || null,
      // backward-compat for previous UI
      canModerate: companyWide ? true : Boolean(approver?.canApprove),
    });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    await ensureFinancialRequestsTable();
    const body = await req.json();
    const {
      employee_id,
      employee_name,
      request_type,
      amount,
      installments,
      start_month,
      reason,
      create_approved,
      createApproved,
      asAdmin,
      viewerId,
      decidedByName,
      paid_installments,
      paidInstallments,
      installment_amount,
      installmentAmount,
      admin_remark,
      ceo_remarks,
    } = body;

    if (!employee_id || !request_type || !amount) {
      return NextResponse.json(
        { success: false, error: "Missing required fields" },
        { status: 400 },
      );
    }
    if (!["advance", "loan"].includes(request_type)) {
      return NextResponse.json(
        { success: false, error: "Invalid request type" },
        { status: 400 },
      );
    }
    const parsedAmount = parseFloat(String(amount));
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      return NextResponse.json(
        { success: false, error: "Invalid amount" },
        { status: 400 },
      );
    }

    const preferredPerRaw = Number(installment_amount ?? installmentAmount);
    const preferredPer =
      request_type === "loan" &&
      Number.isFinite(preferredPerRaw) &&
      preferredPerRaw > 0
        ? roundPkr(preferredPerRaw)
        : null;
    let loanInstallmentCount =
      request_type === "loan" ? parseInt(String(installments), 10) : 1;
    if (request_type === "loan") {
      if (
        (isNaN(loanInstallmentCount) || loanInstallmentCount < 1) &&
        preferredPer
      ) {
        loanInstallmentCount = Math.max(
          1,
          Math.ceil(parsedAmount / preferredPer),
        );
      }
      if (isNaN(loanInstallmentCount) || loanInstallmentCount < 1) {
        return NextResponse.json(
          { success: false, error: "Installments required for loan" },
          { status: 400 },
        );
      }
      if (loanInstallmentCount > 60) {
        return NextResponse.json(
          { success: false, error: "Installments cannot exceed 60" },
          { status: 400 },
        );
      }
      if (!start_month || !/^\d{4}-\d{2}$/.test(start_month)) {
        return NextResponse.json(
          { success: false, error: "Valid start month (YYYY-MM) required" },
          { status: 400 },
        );
      }
    }

    const adminCreate =
      create_approved === true ||
      create_approved === 1 ||
      create_approved === "1" ||
      createApproved === true ||
      createApproved === 1 ||
      createApproved === "1";
    const adminFlag =
      asAdmin === true || asAdmin === 1 || asAdmin === "1" || asAdmin === "true";

    if (adminCreate && !adminFlag) {
      return NextResponse.json(
        { success: false, error: "Admin create requires asAdmin" },
        { status: 403 },
      );
    }

    const paidN = Math.max(
      0,
      Math.floor(
        Number(
          paid_installments ??
            paidInstallments ??
            0,
        ) || 0,
      ),
    );
    if (request_type === "loan" && paidN > loanInstallmentCount) {
      return NextResponse.json(
        {
          success: false,
          error: "Paid installments cannot exceed total installments",
        },
        { status: 400 },
      );
    }
    if (request_type === "advance" && paidN > 1) {
      return NextResponse.json(
        { success: false, error: "Advance has only one recovery" },
        { status: 400 },
      );
    }

    const empName = String(employee_name || "Employee").trim() || "Employee";
    const reasonText = String(reason || "").trim();
    const remarks = String(ceo_remarks ?? admin_remark ?? "").trim();
    const decisionById =
      String(viewerId || "admin").trim() || "admin";
    const decisionByName =
      String(decidedByName || "").trim() ||
      (decisionById === "admin" ? "Admin" : decisionById);

    if (!adminCreate) {
      if (request_type === "loan" && !EMPLOYEE_LOAN_SELF_REQUEST_ENABLED) {
        return NextResponse.json(
          {
            success: false,
            error: "Loan requests are currently added by admin only.",
          },
          { status: 403 },
        );
      }
      if (request_type === "advance" && !EMPLOYEE_ADVANCE_SELF_REQUEST_ENABLED) {
        return NextResponse.json(
          {
            success: false,
            error: "Advance requests are currently added by admin only.",
          },
          { status: 403 },
        );
      }
      if (!reasonText) {
        return NextResponse.json(
          { success: false, error: "Please enter a short reason for this request." },
          { status: 400 },
        );
      }
      await query(
        `INSERT INTO ${FINANCIAL_REQUESTS_TABLE}
         (employee_id, employee_name, request_type, amount, installments, start_month, reason, status, requested_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NOW(), NOW())`,
        [
          String(employee_id),
          empName,
          request_type,
          parsedAmount,
          request_type === "loan" ? loanInstallmentCount : null,
          request_type === "loan" ? start_month : null,
          reasonText,
        ],
      );
      broadcastFinancialRequestUpdate();
      return NextResponse.json({ success: true });
    }

    // Admin: create already-approved loan/advance (with optional paid progress).
    const [insertResult]: any = await query(
      `INSERT INTO ${FINANCIAL_REQUESTS_TABLE}
       (employee_id, employee_name, request_type, amount, installments, start_month, reason, status,
        admin_remark, ceo_remarks, decision_by_employee_id, decision_by_name, decision_at,
        requested_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, NOW(), NOW(), NOW())`,
      [
        String(employee_id),
        empName,
        request_type,
        parsedAmount,
        request_type === "loan" ? loanInstallmentCount : null,
        request_type === "loan" ? start_month : null,
        reasonText || "Added by admin",
        remarks || "Added by admin",
        remarks || "Added by admin",
        decisionById,
        decisionByName,
      ],
    );
    const newId = Number(insertResult?.insertId) || null;

    const meta = await fetchEmployeePayrollMeta(String(employee_id));
    if (request_type === "advance") {
      const empIdNum = Number(employee_id);
      const empId = Number.isFinite(empIdNum) ? empIdNum : String(employee_id);
      const payrollMonth = karachiYm();
      await query(
        `INSERT INTO advance_salary (employee_id, employee_name, pseudonym, department, advance_amount, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NOW(), NOW())`,
        [
          empId,
          empName || meta?.employee_name || "Employee",
          meta?.pseudonym || null,
          meta?.department_name || "—",
          parsedAmount,
        ],
      );
      await syncAdvanceLedger({
        employeeId: empId,
        payrollMonth,
        amount: parsedAmount,
      });
      if (paidN >= 1) {
        // Already recovered — clear live payroll advance and mark ledger paid.
        await query(
          `UPDATE advance_salary SET advance_amount = 0, updated_at = NOW()
           WHERE employee_id = ?`,
          [empId],
        ).catch(() => undefined);
        await markMonthDeductionsPaid(empId, payrollMonth);
      }
    } else if (request_type === "loan") {
      const startMonth = String(start_month || "").trim();
      if (!/^\d{4}-\d{2}$/.test(startMonth)) {
        return NextResponse.json(
          { success: false, error: "Valid start month (YYYY-MM) required" },
          { status: 400 },
        );
      }
      await createLoanInstallments(
        String(employee_id),
        parsedAmount,
        loanInstallmentCount,
        startMonth,
        paidN,
        preferredPer,
      );
    }

    broadcastFinancialRequestUpdate();
    return NextResponse.json({ success: true, id: newId, paid_installments: paidN });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    await ensureFinancialRequestsTable();
    const body = await req.json();
    const {
      id,
      status,
      admin_remark,
      ceo_remarks,
      viewerId,
      asAdmin,
      decidedByName,
    } = body;
    if (!id || !["approved", "rejected"].includes(status)) {
      return NextResponse.json(
        { success: false, error: "Invalid data" },
        { status: 400 },
      );
    }

    const [existingRows]: any = await query(
      `SELECT * FROM ${FINANCIAL_REQUESTS_TABLE} WHERE id = ? LIMIT 1`,
      [id],
    );
    const existing = Array.isArray(existingRows) ? existingRows[0] : null;
    if (!existing) {
      return NextResponse.json(
        { success: false, error: "Request not found" },
        { status: 404 },
      );
    }
    if (existing.status !== "pending") {
      return NextResponse.json(
        { success: false, error: "Request already processed" },
        { status: 400 },
      );
    }

    const adminDecision =
      asAdmin === true || asAdmin === 1 || asAdmin === "1" || asAdmin === "true";

    let decisionById = "";
    let decisionByName = "";

    if (adminDecision) {
      // Admin portal may approve/reject any pending request.
      decisionById = String(viewerId || "admin").trim() || "admin";
      decisionByName =
        String(decidedByName || "").trim() ||
        (decisionById === "admin" ? "Admin" : decisionById);
    } else {
      // Employee dashboard: hierarchy CEO only (not HR).
      if (!viewerId) {
        return NextResponse.json(
          { success: false, error: "viewerId required for decision" },
          { status: 400 },
        );
      }
      const approver = await resolveFinancialApproverContext(String(viewerId));
      const existingMeta = await fetchEmployeePayrollMeta(
        String(existing.employee_id),
      );
      if (
        !approver ||
        !rowCanFinancialApprove(
          String(existing.employee_id),
          approver,
          existingMeta?.department_name,
        )
      ) {
        return NextResponse.json(
          {
            success: false,
            error:
              "Only the department hierarchy CEO can approve this request",
          },
          { status: 403 },
        );
      }
      decisionById = approver.viewerId;
      decisionByName = approver.viewerName;
    }

    if (status === "approved") {
      const meta = await fetchEmployeePayrollMeta(String(existing.employee_id));
      if (existing.request_type === "advance") {
        const empIdNum = Number(existing.employee_id);
        const empId = Number.isFinite(empIdNum)
          ? empIdNum
          : String(existing.employee_id);
        const payrollMonth = karachiYm();
        await query(
          `INSERT INTO advance_salary (employee_id, employee_name, pseudonym, department, advance_amount, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, NOW(), NOW())`,
          [
            empId,
            existing.employee_name || meta?.employee_name || "Employee",
            meta?.pseudonym || null,
            meta?.department_name || "—",
            existing.amount,
          ],
        );
        await syncAdvanceLedger({
          employeeId: empId,
          payrollMonth,
          amount: parseFloat(String(existing.amount)),
        });
      } else if (existing.request_type === "loan") {
        const installments = Number(existing.installments) || 1;
        const startMonth =
          existing.start_month ||
          nextMonth(karachiYm());
        await createLoanInstallments(
          String(existing.employee_id),
          parseFloat(String(existing.amount)),
          installments,
          startMonth,
          0,
        );
      }
    }

    const remarks = String(ceo_remarks ?? admin_remark ?? "").trim();
    await query(
      `UPDATE ${FINANCIAL_REQUESTS_TABLE}
       SET status = ?,
           admin_remark = ?,
           ceo_remarks = ?,
           decision_by_employee_id = ?,
           decision_by_name = ?,
           decision_at = NOW(),
           updated_at = NOW()
       WHERE id = ?`,
      [status, remarks, remarks, decisionById, decisionByName, id],
    );

    broadcastFinancialRequestUpdate();
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}

function employeeIdParams(employeeId: string): Array<string | number> {
  const empIdNum = Number(employeeId);
  return Number.isFinite(empIdNum)
    ? [String(employeeId), empIdNum]
    : [String(employeeId)];
}

async function deleteLoanMonths(employeeId: string, months: string[]) {
  const ids = employeeIdParams(employeeId);
  const idPlaceholders = ids.map(() => "?").join(",");
  for (const month of months) {
    if (!month) continue;
    await query(
      `DELETE FROM loan_installments WHERE employee_id IN (${idPlaceholders}) AND month = ?`,
      [...ids, month],
    );
    try {
      const [loanRows]: any = await query(
        `SELECT id FROM employee_loans WHERE employee_id IN (${idPlaceholders})`,
        ids,
      );
      for (const loan of Array.isArray(loanRows) ? loanRows : []) {
        const [instRows]: any = await query(
          `SELECT id FROM employee_loan_installments WHERE loan_id = ? AND due_month = ?`,
          [loan.id, month],
        );
        for (const row of Array.isArray(instRows) ? instRows : []) {
          await query(`DELETE FROM employee_loan_installments WHERE id = ?`, [
            row.id,
          ]);
        }
        const [left]: any = await query(
          `SELECT COUNT(*) AS c FROM employee_loan_installments WHERE loan_id = ?`,
          [loan.id],
        );
        if (!(Number(left?.[0]?.c ?? left?.[0]?.n ?? left?.[0]?.count) > 0)) {
          await query(`DELETE FROM employee_loans WHERE id = ?`, [loan.id]);
        }
      }
    } catch {
      /* history tables may be missing */
    }
  }
}

async function deleteAdvanceForEmployee(employeeId: string) {
  const ids = employeeIdParams(employeeId);
  const idPlaceholders = ids.map(() => "?").join(",");
  await query(
    `DELETE FROM advance_salary WHERE employee_id IN (${idPlaceholders})`,
    ids,
  ).catch(() => undefined);
  await query(
    `DELETE FROM employee_advances WHERE employee_id IN (${idPlaceholders})`,
    ids,
  ).catch(() => undefined);
}

export async function DELETE(req: NextRequest) {
  try {
    await ensureFinancialRequestsTable();
    const body = await req.json().catch(() => ({}));
    const asAdmin =
      body?.asAdmin === true ||
      body?.asAdmin === 1 ||
      body?.asAdmin === "1" ||
      body?.asAdmin === "true";
    if (!asAdmin) {
      return NextResponse.json(
        { success: false, error: "Admin delete required" },
        { status: 403 },
      );
    }

    const id = Number(body?.id);
    let employeeId = String(body?.employee_id || "").trim();
    let requestType = String(body?.request_type || "").trim().toLowerCase();
    let startMonth = String(body?.start_month || "").trim();
    let installmentCount = Number(body?.installments) || 0;
    let requestStatus = "";
    const ledgerOnly = !(Number.isFinite(id) && id > 0);

    if (!ledgerOnly) {
      const [rows]: any = await query(
        `SELECT * FROM ${FINANCIAL_REQUESTS_TABLE} WHERE id = ? LIMIT 1`,
        [id],
      );
      const existing = Array.isArray(rows) ? rows[0] : null;
      if (!existing) {
        return NextResponse.json(
          { success: false, error: "Request not found" },
          { status: 404 },
        );
      }
      employeeId = String(existing.employee_id || employeeId);
      requestType = String(existing.request_type || requestType).toLowerCase();
      startMonth = String(existing.start_month || startMonth);
      installmentCount = Number(existing.installments) || installmentCount;
      requestStatus = String(existing.status || "").toLowerCase();
      await query(`DELETE FROM ${FINANCIAL_REQUESTS_TABLE} WHERE id = ?`, [id]);
      // Pending / rejected rows never created payroll deductions.
      if (requestStatus !== "approved") {
        broadcastFinancialRequestUpdate();
        return NextResponse.json({ success: true });
      }
    }

    if (!employeeId) {
      return NextResponse.json(
        { success: false, error: "employee_id required" },
        { status: 400 },
      );
    }

    if (requestType === "loan") {
      const schedules = await loadLoanInstallmentSchedules([employeeId]);
      const all = schedules.get(employeeId) || [];
      const months = ledgerOnly
        ? all.map((s) => s.month).filter(Boolean)
        : scheduleForLoanRequest(
            all,
            startMonth || null,
            installmentCount || null,
          )
            .map((s) => s.month)
            .filter(Boolean);
      if (months.length) {
        await deleteLoanMonths(employeeId, months);
        await clearProcessedLoanAdvance(employeeId, "loan", { deletedMonths: months });
      }
    } else if (requestType === "advance") {
      const empIds = employeeIdParams(employeeId);
      const empPlaceholders = empIds.map(() => "?").join(",");
      const [otherAdv]: any = await query(
        `SELECT id FROM ${FINANCIAL_REQUESTS_TABLE}
         WHERE employee_id IN (${empPlaceholders})
           AND request_type = 'advance' AND status = 'approved'
         LIMIT 1`,
        empIds,
      );
      if (!Array.isArray(otherAdv) || otherAdv.length === 0) {
        await deleteAdvanceForEmployee(employeeId);
        await clearProcessedLoanAdvance(employeeId, "advance");
      }
    }

    broadcastFinancialRequestUpdate();
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}
