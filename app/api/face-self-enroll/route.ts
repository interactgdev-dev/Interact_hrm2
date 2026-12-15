import { NextRequest, NextResponse } from "next/server";
import path from "path";
import fs from "fs/promises";
import { v4 as uuidv4 } from "uuid";
import { pool } from "@/lib/db";
import { ATTENDANCE_TABLE } from "@/lib/attendance-table";
import {
  isEmployeeFaceSelfEnrollRequired,
} from "@/lib/employee-face-verification";
import {
  countEnrollmentForEmployee,
  getEnrollmentRowsForEmployee,
  insertEnrollmentRow,
} from "@/lib/face-enrollment-table";
import { isValidDescriptor } from "@/lib/face-matching";
import {
  defaultSubjectForEmployee,
  RECOMMENDED_ENROLLMENT_MAX,
} from "@/lib/face-verify";
import { RECOMMENDED_ENROLLMENT_MIN } from "@/lib/face-types";
import { computeClockInLateStatus } from "@/lib/monthly-attendance-status";
import { getTardyNoteByAttendanceId } from "@/lib/tardy-notes-table";
import { resolveEmployeeDbId } from "@/lib/resolve-employee-id";
import { findOpenSessionBreak } from "@/lib/open-session-break";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UPLOAD_ROOT = path.join(
  process.cwd(),
  "public",
  "uploads",
  "face-enrollment",
);

async function resolveEmployee(employeeIdRaw: string) {
  const resolved =
    (await resolveEmployeeDbId(employeeIdRaw)) ||
    String(employeeIdRaw || "").trim();
  if (!resolved) return null;
  const [rows] = await pool.execute(
    `SELECT id, first_name, last_name FROM hrm_employees WHERE id = ? LIMIT 1`,
    [resolved],
  );
  const emp = (rows as Array<Record<string, unknown>>)[0];
  if (!emp) return null;
  const name = [emp.first_name, emp.last_name]
    .map((v) => String(v || "").trim())
    .filter(Boolean)
    .join(" ");
  return { id: String(emp.id), name: name || `Employee ${emp.id}` };
}

async function getClockInGate(employeeId: string) {
  const [rows] = await pool.execute(
    `SELECT ea.id AS attendance_id, ea.clock_in, ea.clock_out, e.gender, sa.start_time AS shift_start_time
     FROM ${ATTENDANCE_TABLE} ea
     LEFT JOIN hrm_employees e ON ea.employee_id = e.id
     LEFT JOIN shift_assignments sa
       ON sa.employee_id = ea.employee_id
      AND sa.assigned_date = (
        SELECT MAX(sa2.assigned_date)
        FROM shift_assignments sa2
        WHERE sa2.employee_id = ea.employee_id
          AND sa2.assigned_date <= ea.date
      )
     WHERE ea.employee_id = ? AND ea.clock_in IS NOT NULL AND ea.clock_out IS NULL
     ORDER BY ea.clock_in DESC
     LIMIT 1`,
    [employeeId],
  );
  const row = (
    rows as Array<{
      attendance_id?: number;
      clock_in?: string | null;
      gender?: string | null;
      shift_start_time?: string | null;
    }>
  )[0];
  if (!row?.clock_in) {
    return {
      isClockedIn: false,
      isLate: false,
      tardyPending: false,
      attendanceId: 0,
    };
  }
  const late = computeClockInLateStatus(
    row.clock_in,
    row.shift_start_time,
    row.gender,
  );
  const attendanceId = Number(row.attendance_id) || 0;
  let tardyPending = false;
  if (late.isLate && attendanceId) {
    const note = await getTardyNoteByAttendanceId(attendanceId);
    tardyPending = !note;
  }
  return {
    isClockedIn: true,
    isLate: late.isLate,
    tardyPending,
    attendanceId,
  };
}

/** GET ?employeeId= — whether self-enroll modal should show + current photos. */
export async function GET(req: NextRequest) {
  try {
    const employeeIdRaw =
      new URL(req.url).searchParams.get("employeeId")?.trim() || "";
    const emp = await resolveEmployee(employeeIdRaw);
    if (!emp) {
      return NextResponse.json(
        { success: false, error: "Employee not found" },
        { status: 404 },
      );
    }

    const required = await isEmployeeFaceSelfEnrollRequired(emp.id);
    const photos = await getEnrollmentRowsForEmployee(emp.id);
    const photoCount = photos.length;
    const needsEnrollment =
      required && photoCount < RECOMMENDED_ENROLLMENT_MAX;
    const gate = await getClockInGate(emp.id);
    const openBreak = await findOpenSessionBreak(emp.id);
    // Hide while on break/prayer/refreshment/meeting; show again when break ends.
    const showModal =
      needsEnrollment &&
      gate.isClockedIn &&
      !gate.tardyPending &&
      !openBreak.active;

    return NextResponse.json({
      success: true,
      employeeId: emp.id,
      employeeName: emp.name,
      required,
      photoCount,
      recommendedMax: RECOMMENDED_ENROLLMENT_MAX,
      recommendedMin: RECOMMENDED_ENROLLMENT_MIN,
      needsEnrollment,
      isClockedIn: gate.isClockedIn,
      isLate: gate.isLate,
      tardyPending: gate.tardyPending,
      breakActive: openBreak.active,
      breakKind: openBreak.kind,
      showModal,
      photos: photos.map((p) => ({
        id: p.id,
        local_path: p.local_path,
        source: p.source,
        created_at: p.created_at,
        has_descriptor: Boolean(p.face_descriptor),
      })),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Failed to load status";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

/** POST multipart — employee self-captures a face photo (never activates verification). */
export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();
    const employeeIdRaw = String(form.get("employee_id") || "").trim();
    const emp = await resolveEmployee(employeeIdRaw);
    if (!emp) {
      return NextResponse.json(
        { success: false, error: "Employee not found" },
        { status: 404 },
      );
    }

    const required = await isEmployeeFaceSelfEnrollRequired(emp.id);
    if (!required) {
      return NextResponse.json(
        {
          success: false,
          error: "Self face enrollment is not required for this employee.",
        },
        { status: 403 },
      );
    }

    const file = form.get("file");
    if (!file || !(file instanceof Blob) || file.size === 0) {
      return NextResponse.json(
        { success: false, error: "Image file is required" },
        { status: 400 },
      );
    }

    let descriptor: number[] | null = null;
    const descriptorRaw = form.get("descriptor");
    if (descriptorRaw) {
      try {
        const parsed = JSON.parse(String(descriptorRaw)) as number[];
        if (isValidDescriptor(parsed)) descriptor = parsed;
      } catch {
        /* ignore */
      }
    }
    if (!descriptor) {
      return NextResponse.json(
        {
          success: false,
          error:
            "No face detected. Face the camera, improve lighting, and try again.",
        },
        { status: 400 },
      );
    }

    const currentCount = await countEnrollmentForEmployee(emp.id);
    if (currentCount >= RECOMMENDED_ENROLLMENT_MAX) {
      return NextResponse.json(
        {
          success: false,
          error: `Maximum ${RECOMMENDED_ENROLLMENT_MAX} photos. Delete one to replace.`,
        },
        { status: 400 },
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const subject = defaultSubjectForEmployee(emp.id, emp.name);
    const imageId = uuidv4();
    const dir = path.join(UPLOAD_ROOT, emp.id);
    await fs.mkdir(dir, { recursive: true });
    const localName = `${uuidv4()}.jpg`;
    await fs.writeFile(path.join(dir, localName), buffer);
    const localUrl = `/uploads/face-enrollment/${emp.id}/${localName}`;

    await insertEnrollmentRow({
      employeeId: emp.id,
      subject,
      imageId,
      localPath: localUrl,
      descriptor,
      source: "webcam",
      enrolledBy: `self:${emp.id}`,
    });

    const photos = await getEnrollmentRowsForEmployee(emp.id);
    return NextResponse.json({
      success: true,
      photoCount: photos.length,
      complete: photos.length >= RECOMMENDED_ENROLLMENT_MAX,
      // Explicit: self-enroll never flips face_verification_enabled.
      activated: false,
      photos: photos.map((p) => ({
        id: p.id,
        local_path: p.local_path,
        source: p.source,
        created_at: p.created_at,
      })),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Enrollment failed";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
