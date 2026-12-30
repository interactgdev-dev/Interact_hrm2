import { NextRequest, NextResponse } from "next/server";
import { ADMIN_ACTOR_COOKIE } from "@/lib/admin-activity-log";
import { isAdminLoginId } from "@/lib/admin-settings";
import {
  listAdminTungstenInbox,
  markAdminTungstenInboxRead,
  markAdminTungstenInboxUnread,
} from "@/lib/tungsten-break-alerts";

export const runtime = "nodejs";

/** Same admin check as the other admin APIs; the login cookie alone expires after 14 days. */
function isAdminRequest(req: NextRequest): boolean {
  if (req.headers.get("x-hrm-portal") !== "admin") return false;
  const cookie = req.cookies.get(ADMIN_ACTOR_COOKIE)?.value || "";
  return isAdminLoginId(cookie) || isAdminLoginId(req.headers.get("x-login-id") || "");
}

const denied = () =>
  NextResponse.json({ success: false, error: "Please log in as admin to view this inbox." }, { status: 403 });

const failed = (err: unknown, fallback: string) => {
  console.error("[admin-inbox]", err);
  return NextResponse.json({ success: false, error: fallback }, { status: 500 });
};

export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) return denied();
  try {
    const messages = await listAdminTungstenInbox();
    return NextResponse.json({
      success: true,
      messages,
      unreadCount: messages.filter((m) => !m.readAt).length,
    });
  } catch (err) {
    return failed(err, "Could not load inbox");
  }
}

export async function PATCH(req: NextRequest) {
  if (!isAdminRequest(req)) return denied();
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "").trim();
    const messageId = Number(body?.messageId);
    if (action === "markAllUnread") {
      await markAdminTungstenInboxUnread();
    } else if (action === "markAllRead") {
      await markAdminTungstenInboxRead();
    } else if (Number.isFinite(messageId) && messageId > 0) {
      await markAdminTungstenInboxRead(messageId);
    } else {
      return NextResponse.json({ success: false, error: "messageId is required" }, { status: 400 });
    }
    return NextResponse.json({ success: true });
  } catch (err) {
    return failed(err, "Could not update inbox");
  }
}
