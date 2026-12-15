import { NextRequest, NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import { isAdminLoginId } from "@/lib/admin-settings";
import {
  driveFileIdFromUrl,
  downloadGoogleDriveFile,
} from "@/lib/google-recruitment-forms";
import {
  getApplicationById,
  viewerRecruitmentAccess,
} from "@/lib/recruitment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function viewerIdFrom(req: NextRequest): string {
  return String(
    req.nextUrl.searchParams.get("viewerId") ??
      req.headers.get("x-employee-id") ??
      req.headers.get("x-hrm-employee-id") ??
      "",
  ).trim();
}

function isAdminPortalRequest(req: NextRequest): boolean {
  if (req.headers.get("x-hrm-portal") === "admin") return true;
  if (req.nextUrl.searchParams.get("portal") === "admin") return true;
  const loginId = String(
    req.nextUrl.searchParams.get("loginId") ??
      req.headers.get("x-hrm-login-id") ??
      "",
  ).trim();
  return Boolean(loginId && isAdminLoginId(loginId));
}

function contentTypeForName(name: string): string {
  const ext = path.extname(name || "").toLowerCase();
  if (ext === ".pdf") return "application/pdf";
  if (ext === ".doc") return "application/msword";
  if (ext === ".docx") {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  return "application/octet-stream";
}

export async function GET(req: NextRequest) {
  try {
    const viewerId = viewerIdFrom(req);
    const access = await viewerRecruitmentAccess(viewerId, {
      isAdminPortal: isAdminPortalRequest(req),
    });
    if (!access.ok) {
      return NextResponse.json(
        { success: false, error: access.error || "Forbidden" },
        { status: 403 },
      );
    }

    const id = Number(req.nextUrl.searchParams.get("id") || 0);
    if (!id) {
      return NextResponse.json(
        { success: false, error: "Application id required" },
        { status: 400 },
      );
    }

    const app = await getApplicationById(id);
    if (!app) {
      return NextResponse.json(
        { success: false, error: "Application not found" },
        { status: 404 },
      );
    }

    const download = req.nextUrl.searchParams.get("download") === "1";
    const fileName =
      String(app.resume_file_name || "").trim() || "Resume.pdf";
    const disposition = `${download ? "attachment" : "inline"}; filename="${fileName.replace(/"/g, "")}"`;

    const localRel = String(app.resume_path || "").trim();
    if (localRel.startsWith("/uploads/recruitment/")) {
      const abs = path.join(process.cwd(), "public", localRel.replace(/^\//, ""));
      try {
        const buf = await fs.readFile(abs);
        return new NextResponse(new Uint8Array(buf), {
          status: 200,
          headers: {
            "Content-Type": contentTypeForName(fileName),
            "Content-Disposition": disposition,
            "Cache-Control": "private, max-age=60",
          },
        });
      } catch {
        /* fall through to Drive */
      }
    }

    const driveId =
      driveFileIdFromUrl(String(app.resume_url || "")) ||
      driveFileIdFromUrl(String(app.resume_path || ""));
    if (driveId) {
      const file = await downloadGoogleDriveFile(driveId);
      const name = file.name || fileName;
      return new NextResponse(new Uint8Array(file.buffer), {
        status: 200,
        headers: {
          "Content-Type": file.mimeType || contentTypeForName(name),
          "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${name.replace(/"/g, "")}"`,
          "Cache-Control": "private, max-age=60",
        },
      });
    }

    if (app.resume_url && /^https?:\/\//i.test(app.resume_url)) {
      return NextResponse.redirect(app.resume_url, 302);
    }

    return NextResponse.json(
      { success: false, error: "No resume on file for this application" },
      { status: 404 },
    );
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Resume fetch failed";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
