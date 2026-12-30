import { NextRequest, NextResponse } from "next/server";
import { withPayrollWorkflowLock } from "@/lib/payroll-workflow-scope";
import {
  buildProcessedCsv,
  currentPayrollMonth,
  decideCommissionBatch,
  isPayrollMonth,
  loadCommissionIncentiveBoard,
  processCommissionBatches,
  resolveCommissionViewer,
  saveCommissionAmounts,
  submitCommissionBatch,
} from "@/lib/commission-incentives";

const ADMIN_LOGIN_IDS = new Set(["admin@interact.com", "interactadmin", "admin"]);

function viewerFrom(req: NextRequest, body?: Record<string, unknown>) {
  return (
    req.headers.get("x-hrm-employee-id") ||
    req.headers.get("x-employee-id") ||
    req.nextUrl.searchParams.get("viewerId") ||
    String(body?.viewerId || "")
  ).trim();
}

function isAdminViewer(req: NextRequest, body?: Record<string, unknown>) {
  const portal = String(
    req.headers.get("x-hrm-portal") || body?.portal || "",
  ).toLowerCase();
  const viewer = viewerFrom(req, body).toLowerCase();
  return portal === "admin" || ADMIN_LOGIN_IDS.has(viewer);
}

function errorStatus(err: unknown): number {
  const status = Number((err as { status?: number })?.status);
  return status >= 400 && status < 600 ? status : 500;
}

export async function GET(req: NextRequest) {
  try {
    const month = String(req.nextUrl.searchParams.get("month") || currentPayrollMonth()).trim();
    if (!isPayrollMonth(month)) {
      return NextResponse.json(
        { success: false, error: "month (YYYY-MM) is required" },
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
    const viewer = await resolveCommissionViewer({
      viewerId: viewerId || "admin",
      adminViewer,
    });
    if (!viewer) {
      return NextResponse.json({ success: false, error: "Not allowed" }, { status: 403 });
    }
    const board = await loadCommissionIncentiveBoard({ month, viewer });
    return NextResponse.json({
      success: true,
      month,
      viewer: {
        kind: viewer.kind,
        canManagerView: viewer.canManagerView,
        canHrView: viewer.canHrView,
        canProcess: viewer.canProcess,
        name: viewer.viewerName,
      },
      departments: board.departments,
      batches: board.batches,
      csv: buildProcessedCsv(month, board.batches),
    });
  } catch (error) {
    console.error("commission-incentives GET", error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : "Failed to load" },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  return withPayrollWorkflowLock("commission-incentives", () => handlePost(req));
}

async function handlePost(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const month = String(body.month || currentPayrollMonth()).trim();
    if (!isPayrollMonth(month)) {
      return NextResponse.json(
        { success: false, error: "month (YYYY-MM) is required" },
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
    const viewer = await resolveCommissionViewer({
      viewerId: viewerId || "admin",
      adminViewer,
    });
    if (!viewer) {
      return NextResponse.json({ success: false, error: "Not allowed" }, { status: 403 });
    }

    const action = String(body.action || "").trim();
    const department = String(body.department || "").trim();

    if (action === "save") {
      if (!department) {
        return NextResponse.json(
          { success: false, error: "department is required" },
          { status: 400 },
        );
      }
      const asHr = Boolean(body.asHr);
      const rows = Array.isArray(body.rows) ? body.rows : [];
      const batch = await saveCommissionAmounts({
        month,
        department,
        viewer,
        asHr,
        rows: rows as Array<{ employee_id: string }>,
      });
      return NextResponse.json({ success: true, batch });
    }

    if (action === "submit") {
      if (!department) {
        return NextResponse.json(
          { success: false, error: "department is required" },
          { status: 400 },
        );
      }
      const batch = await submitCommissionBatch({ month, department, viewer });
      return NextResponse.json({ success: true, batch, message: "Submitted to HR." });
    }

    if (action === "approve" || action === "return") {
      if (!department) {
        return NextResponse.json(
          { success: false, error: "department is required" },
          { status: 400 },
        );
      }
      const batch = await decideCommissionBatch({
        month,
        department,
        viewer,
        decision: action,
        reason: String(body.reason || ""),
      });
      return NextResponse.json({
        success: true,
        batch,
        message: action === "approve" ? "Approved." : "Returned to manager.",
      });
    }

    if (action === "process") {
      const result = await processCommissionBatches({ month, viewer });
      const board = await loadCommissionIncentiveBoard({ month, viewer });
      return NextResponse.json({
        success: true,
        processed: result.processed,
        csv: result.csv,
        batches: board.batches,
        message: "Processed into payroll.",
      });
    }

    return NextResponse.json({ success: false, error: "Unknown action" }, { status: 400 });
  } catch (error) {
    if (errorStatus(error) >= 500) console.error("commission-incentives POST", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Request failed",
      },
      { status: errorStatus(error) },
    );
  }
}
