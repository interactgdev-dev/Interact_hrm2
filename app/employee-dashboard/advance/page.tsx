"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Removed — Loan & Advance hub. */
export default function EmployeeAdvanceRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/employee-dashboard/loan-advance");
  }, [router]);
  return null;
}
