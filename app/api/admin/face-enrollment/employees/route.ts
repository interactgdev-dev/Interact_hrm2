import { NextRequest, NextResponse } from "next/server";
import {
  listEmployeesFaceVerification,
  setEmployeeFaceSelfEnrollRequired,
  setEmployeeFaceVerificationEnabled,
  setEmployeesFaceSelfEnrollRequired,
  setEmployeesFaceVerificationEnabled,
} from "@/lib/employee-face-verification";
import { isFaceVerificationEnabled } from "@/lib/face-matching";

export const runtime = "nodejs";

export async function GET() {
  try {
    const employees = await listEmployeesFaceVerification();
    return NextResponse.json({
      success: true,
      globalEnabled: isFaceVerificationEnabled(),
      employees,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Failed to load employees";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      employeeId?: string | number;
      employeeIds?: Array<string | number>;
      enabled?: boolean;
      selfEnrollRequired?: boolean;
    };

    const hasSelf = typeof body.selfEnrollRequired === "boolean";
    const hasEnabled = typeof body.enabled === "boolean";
    if (!hasSelf && !hasEnabled) {
      return NextResponse.json(
        {
          success: false,
          error: "enabled and/or selfEnrollRequired (boolean) required.",
        },
        { status: 400 },
      );
    }

    if (hasEnabled && !isFaceVerificationEnabled()) {
      return NextResponse.json(
        {
          success: false,
          error: "Face verification is disabled globally in settings.",
        },
        { status: 400 },
      );
    }

    const ids =
      Array.isArray(body.employeeIds) && body.employeeIds.length > 0
        ? body.employeeIds
        : body.employeeId != null
          ? [body.employeeId]
          : [];
    if (!ids.length) {
      return NextResponse.json(
        { success: false, error: "employeeId or employeeIds required." },
        { status: 400 },
      );
    }

    let updated = 0;
    if (hasEnabled) {
      updated = Math.max(
        updated,
        ids.length === 1
          ? (await setEmployeeFaceVerificationEnabled(
              String(ids[0]),
              body.enabled!,
            ))
            ? 1
            : 0
          : await setEmployeesFaceVerificationEnabled(ids, body.enabled!),
      );
    }
    if (hasSelf) {
      updated = Math.max(
        updated,
        ids.length === 1
          ? (await setEmployeeFaceSelfEnrollRequired(
              String(ids[0]),
              body.selfEnrollRequired!,
            ))
            ? 1
            : 0
          : await setEmployeesFaceSelfEnrollRequired(
              ids,
              body.selfEnrollRequired!,
            ),
      );
    }

    if (!updated && ids.length === 1) {
      return NextResponse.json(
        { success: false, error: "Employee not found." },
        { status: 404 },
      );
    }

    return NextResponse.json({
      success: true,
      updated,
      ...(hasEnabled ? { face_verification_enabled: body.enabled } : {}),
      ...(hasSelf
        ? { face_self_enroll_required: body.selfEnrollRequired }
        : {}),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Update failed";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
