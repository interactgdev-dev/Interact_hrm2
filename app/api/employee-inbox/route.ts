import { NextRequest, NextResponse } from "next/server";
import { resolveEmployeeNumericId } from "@/lib/employee-documents";
import { viewerEmployeeIdFromRequest } from "@/lib/employee-required-documents";
import {
  countUnreadInbox,
  listEmployeeInbox,
  markInboxRead,
  markInboxUnread,
} from "@/lib/employee-inbox";

async function resolveViewerEmployeeId(req: NextRequest): Promise<number | null> {
  const raw = viewerEmployeeIdFromRequest(req);
  if (!raw) return null;
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  return resolveEmployeeNumericId(raw);
}

export async function GET(req: NextRequest) {
  try {
    const employeeId = await resolveViewerEmployeeId(req);
    if (!employeeId) {
      return NextResponse.json(
        { success: false, error: "Employee login required" },
        { status: 401 },
      );
    }
    const messages = await listEmployeeInbox(employeeId);
    const unreadCount = messages.filter((message) => !message.readAt).length;
    return NextResponse.json({ success: true, messages, unreadCount });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Could not load inbox",
      },
      { status: 500 },
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const employeeId = await resolveViewerEmployeeId(req);
    if (!employeeId) {
      return NextResponse.json(
        { success: false, error: "Employee login required" },
        { status: 401 },
      );
    }
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "").trim();
    const messageId = body?.messageId != null ? Number(body.messageId) : null;
    if (action === "markAllUnread") {
      await markInboxUnread(employeeId);
    } else if (action === "markAllRead") {
      await markInboxRead(employeeId, null);
    } else if (messageId && Number.isFinite(messageId) && messageId > 0) {
      await markInboxRead(employeeId, messageId);
    } else {
      return NextResponse.json(
        { success: false, error: "messageId is required" },
        { status: 400 },
      );
    }
    const unreadCount = await countUnreadInbox(employeeId);
    return NextResponse.json({ success: true, unreadCount });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Could not update inbox",
      },
      { status: 500 },
    );
  }
}
