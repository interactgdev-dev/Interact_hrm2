"use client";

import OptionalAdminShell from "@/app/components/OptionalAdminShell";
import LoanAdvanceReportPanel from "@/app/components/LoanAdvanceReportPanel";

export default function AdminLoanAdvanceReportPage() {
  return (
    <OptionalAdminShell>
      <LoanAdvanceReportPanel />
    </OptionalAdminShell>
  );
}
