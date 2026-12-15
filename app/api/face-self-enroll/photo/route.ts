import { NextRequest, NextResponse } from "next/server";
import fs from "fs/promises";
import {
  deleteEnrollmentRowById,
  getEnrollmentRowById,
} from "@/lib/face-enrollment-table";
import { isEmployeeFaceSelfEnrollRequired } from "@/lib/employee-face-verification";
import { resolveEnrollmentPhotoDiskPath } from "@/lib/enrollment-photo-disk";
import { resolveEmployeeDbId } from "@/lib/resolve-employee-id";

export const runtime = "nodejs";

/** DELETE ?id=&employeeId= — employee may remove own self-enroll photo only. */
export async function DELETE(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const id = Number(url.searchParams.get("id"));
    const employeeIdRaw = String(url.searchParams.get("employeeId") || "").trim();
    if (!id || !employeeIdRaw) {
      return NextResponse.json(
        { success: false, error: "id and employeeId are required" },
        { status: 400 },
      );
    }

    const empId =
      (await resolveEmployeeDbId(employeeIdRaw)) || employeeIdRaw;
    const required = await isEmployeeFaceSelfEnrollRequired(empId);
    if (!required) {
      return NextResponse.json(
        { success: false, error: "Self enrollment not enabled for this employee." },
        { status: 403 },
      );
    }

    const existing = await getEnrollmentRowById(id);
    if (!existing) {
      return NextResponse.json(
        { success: false, error: "Photo not found" },
        { status: 404 },
      );
    }
    if (String(existing.employee_id) !== String(empId)) {
      return NextResponse.json(
        { success: false, error: "Not your enrollment photo." },
        { status: 403 },
      );
    }

    const row = await deleteEnrollmentRowById(id);
    if (!row) {
      return NextResponse.json(
        { success: false, error: "Photo not found" },
        { status: 404 },
      );
    }
    if (row.local_path) {
      const diskPath = resolveEnrollmentPhotoDiskPath(row.local_path);
      if (diskPath) {
        try {
          await fs.unlink(diskPath);
        } catch {
          /* ignore */
        }
      }
    }

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Delete failed";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
