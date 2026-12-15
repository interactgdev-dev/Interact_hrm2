import { NextResponse } from "next/server";
import type { BiometricAction } from "@/lib/face-types";
import { RECOMMENDED_ENROLLMENT_MAX } from "@/lib/face-types";
import {
  biometricRequiredError,
  consumeBiometricGrant,
  isBiometricEnforcementEnabled,
} from "@/lib/biometric-session";
import {
  isEmployeeFaceSelfEnrollRequired,
  isEmployeeFaceVerificationEnabled,
} from "@/lib/employee-face-verification";
import { countEnrollmentForEmployee } from "@/lib/face-enrollment-table";

export async function enforceBiometricOrRespond(
  biometricToken: string | undefined | null,
  employeeId: string,
  action: BiometricAction,
  employeeName?: string | null
): Promise<NextResponse | null> {
  if (!isBiometricEnforcementEnabled()) return null;
  if (!(await isEmployeeFaceVerificationEnabled(employeeId))) return null;

  // Self-enroll incomplete: allow Clock In without face token so the post-clock-in
  // capture modal can run. Other actions still require verify when Active.
  if (action === "clock_in") {
    try {
      const selfRequired = await isEmployeeFaceSelfEnrollRequired(employeeId);
      if (selfRequired) {
        const photos = await countEnrollmentForEmployee(String(employeeId));
        if (photos < RECOMMENDED_ENROLLMENT_MAX) {
          return null;
        }
      }
    } catch {
      /* fall through to normal enforce */
    }
  }

  if (await consumeBiometricGrant(biometricToken, employeeId, employeeName, action)) {
    return null;
  }
  return NextResponse.json(
    { success: false, error: biometricRequiredError(action) },
    { status: 403 }
  );
}
