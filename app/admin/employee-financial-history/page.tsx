"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Removed — redirect to Loan & Advance Employees tab. */
export default function EmployeeFinancialHistoryRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/admin/financial-requests?tab=employees");
  }, [router]);
  return null;
}
