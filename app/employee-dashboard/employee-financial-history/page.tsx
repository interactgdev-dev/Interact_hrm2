"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Removed — redirect to Loan & Advance hub. */
export default function EmployeeDashboardFinancialHistoryRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/employee-dashboard/loan-advance");
  }, [router]);
  return null;
}
