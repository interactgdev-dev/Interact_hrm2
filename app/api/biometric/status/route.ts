import { NextRequest, NextResponse } from "next/server";
import {
  getFaceVerificationStatus,
  getSimilarityMin,
  isFaceVerificationEnabled,
  RECOMMENDED_ENROLLMENT_MIN,
} from "@/lib/face-verify";
import {
  countDescriptorsForEmployee,
  countEnrollmentForEmployee,
  getDescriptorsForEmployee,
} from "@/lib/face-enrollment-table";
import { resolveEmployeeDbId } from "@/lib/resolve-employee-id";
import {
  isEmployeeFaceSelfEnrollRequired,
  isEmployeeFaceVerificationEnabled,
} from "@/lib/employee-face-verification";
import { RECOMMENDED_ENROLLMENT_MAX } from "@/lib/face-types";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const rawEmployeeId = searchParams.get("employeeId")?.trim() || "";

  const config = await getFaceVerificationStatus();
  const globalEnabled = isFaceVerificationEnabled();

  let selfEnrollRequired = false;
  let selfEnrollComplete = false;
  let enrollmentCount = 0;
  let descriptorCount = 0;
  let resolvedEmployeeId: string | null = null;
  let canonicalSubject: string | null = null;
  let needsDescriptorRefresh = false;

  try {
    if (rawEmployeeId) {
      resolvedEmployeeId = await resolveEmployeeDbId(rawEmployeeId);
      const id = resolvedEmployeeId || rawEmployeeId;
      selfEnrollRequired = await isEmployeeFaceSelfEnrollRequired(id);
      const enrollment = await getDescriptorsForEmployee(id);
      canonicalSubject = enrollment.subject;
      enrollmentCount = await countEnrollmentForEmployee(id);
      descriptorCount = await countDescriptorsForEmployee(id);
      selfEnrollComplete = enrollmentCount >= RECOMMENDED_ENROLLMENT_MAX;
      needsDescriptorRefresh =
        enrollmentCount >= RECOMMENDED_ENROLLMENT_MIN &&
        descriptorCount < RECOMMENDED_ENROLLMENT_MIN;
    }
  } catch (err) {
    console.error("biometric/status error:", err);
  }

  if (!globalEnabled) {
    return NextResponse.json({
      ...config,
      enforcementRequired: false,
      enabled: false,
      connected: true,
      enrolled: false,
      enrollmentCount,
      descriptorCount,
      faceVerificationEnabledForEmployee: false,
      selfEnrollRequired,
      selfEnrollComplete,
      allowClockInWithoutFace: selfEnrollRequired && !selfEnrollComplete,
    });
  }

  const enrolled = descriptorCount >= RECOMMENDED_ENROLLMENT_MIN;

  let faceVerificationEnabledForEmployee = false;
  if (rawEmployeeId) {
    const id = resolvedEmployeeId || rawEmployeeId;
    faceVerificationEnabledForEmployee = await isEmployeeFaceVerificationEnabled(id);
  }

  // Self-enroll (photos only) must never force face-verify before clock-in.
  // Employee clocks in first; FaceSelfEnrollWidget shows after.
  const allowClockInWithoutFace = selfEnrollRequired && !selfEnrollComplete;
  const enforcementRequired =
    globalEnabled &&
    faceVerificationEnabledForEmployee &&
    !allowClockInWithoutFace;

  return NextResponse.json({
    ...config,
    enforcementRequired,
    enabled: globalEnabled,
    connected: true,
    enrolled,
    needsDescriptorRefresh,
    resolvedEmployeeId,
    canonicalSubject,
    enrollmentCount,
    descriptorCount,
    faceVerificationEnabledForEmployee,
    selfEnrollRequired,
    selfEnrollComplete,
    allowClockInWithoutFace,
    similarityMin: getSimilarityMin(),
  });
}
