"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Legacy path — CEO/HR Requests live on Loan & Advance. */
export default function EmployeeFinancialRequestsRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/employee-dashboard/loan-advance");
  }, [router]);
  return null;
}
