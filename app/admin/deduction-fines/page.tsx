"use client";

import OptionalAdminShell from "@/app/components/OptionalAdminShell";
import DeductionFinesPanel from "@/app/components/DeductionFinesPanel";

export default function AdminDeductionFinesPage() {
  return (
    <OptionalAdminShell>
      <DeductionFinesPanel />
    </OptionalAdminShell>
  );
}
