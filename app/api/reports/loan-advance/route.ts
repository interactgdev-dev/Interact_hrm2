import { NextRequest, NextResponse } from "next/server";
import {
  buildLoanAdvanceReport,
  buildLoanAdvanceReportForMonths,
  currentPayrollMonth,
  monthCanBeProcessed,
  previousPendingMonth,
  processLoanAdvanceReport,
  resolveLoanAdvanceReportMonths,
} from "@/lib/loan-advance-payroll-report";
import { resolveFinancialApproverContext } from "@/lib/financial-request-scope";
import { withPayrollWorkflowLock } from "@/lib/payroll-workflow-scope";

async function viewerMayUseReport(viewerId: string, adminViewer: boolean) {
  if (adminViewer) return true;
  const ctx = await resolveFinancialApproverContext(viewerId);
  return Boolean(ctx?.canViewInbox);
}

function viewerFrom(req: NextRequest, body?: Record<string, unknown>) {
  return (
    req.headers.get("x-hrm-employee-id") ||
    req.headers.get("x-employee-id") ||
    req.nextUrl.searchParams.get("viewerId") ||
    String(body?.viewerId || "")
  ).trim();
}

const ADMIN_LOGIN_IDS = new Set(["admin@interact.com", "interactadmin", "admin"]);

function isAdminViewer(req: NextRequest, body?: Record<string, unknown>) {
  const portal = String(
    req.headers.get("x-hrm-portal") || body?.portal || "",
  ).toLowerCase();
  const viewer = viewerFrom(req, body).toLowerCase();
  return portal === "admin" || ADMIN_LOGIN_IDS.has(viewer);
}

export async function GET(req: NextRequest) {
  try {
    const month =
      req.nextUrl.searchParams.get("month") || currentPayrollMonth();
    const fromDate = String(req.nextUrl.searchParams.get("from") || "").trim();
    const toDate = String(req.nextUrl.searchParams.get("to") || "").trim();
    const months = resolveLoanAdvanceReportMonths({ month, fromDate, toDate });
    if (!months.length) {
      return NextResponse.json(
        { success: false, error: "month (YYYY-MM) or from/to date required" },
        { status: 400 },
      );
    }
    const viewerId = viewerFrom(req);
    const adminViewer = isAdminViewer(req);
    if (!viewerId && !adminViewer) {
      return NextResponse.json(
        { success: false, error: "viewerId is required" },
        { status: 401 },
      );
    }
    if (!(await viewerMayUseReport(viewerId || "admin", adminViewer))) {
      return NextResponse.json(
        { success: false, error: "Not allowed" },
        { status: 403 },
      );
    }
    const viewer = { viewerId: viewerId || "admin", adminViewer };
    const report = await buildLoanAdvanceReportForMonths({ months, ...viewer });
    const canProcess =
      months.length === 1 &&
      monthCanBeProcessed(months[0]) &&
      report.pendingCount > 0;
    const earlierPendingMonth = await previousPendingMonth(viewer);
    return NextResponse.json({
      success: true,
      month: months.length === 1 ? months[0] : month,
      months,
      from: fromDate || null,
      to: toDate || null,
      rows: report.rows,
      pendingCount: report.pendingCount,
      processedCount: report.processedCount,
      canProcess,
      earlierPendingMonth,
    });
  } catch (error) {
    console.error("reports/loan-advance GET", error);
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
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const month = String(body.month || currentPayrollMonth());
    if (!/^\d{4}-\d{2}$/.test(month)) {
      return NextResponse.json(
        { success: false, error: "month (YYYY-MM) required" },
        { status: 400 },
      );
    }
    const viewerId = viewerFrom(req, body);
    const adminViewer = isAdminViewer(req, body);
    if (!viewerId && !adminViewer) {
      return NextResponse.json(
        { success: false, error: "viewerId is required" },
        { status: 401 },
      );
    }
    if (!(await viewerMayUseReport(viewerId || "admin", adminViewer))) {
      return NextResponse.json(
        { success: false, error: "Not allowed" },
        { status: 403 },
      );
    }
    const opts = { month, viewerId: viewerId || "admin", adminViewer };
    const result = await withPayrollWorkflowLock(`loan-advance:${month}`, () =>
      processLoanAdvanceReport(opts),
    );
    const report = await buildLoanAdvanceReport(opts);
    return NextResponse.json({
      success: true,
      month,
      processed: result.processed,
      rows: report.rows,
      pendingCount: report.pendingCount,
      processedCount: report.processedCount,
      canProcess: report.pendingCount > 0,
      earlierPendingMonth: await previousPendingMonth(opts),
    });
  } catch (error) {
    const status = Number((error as { status?: number })?.status) || 500;
    if (status >= 500) console.error("reports/loan-advance POST", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      },
      { status },
    );
  }
}
