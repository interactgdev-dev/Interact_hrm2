"use client";

import OptionalAdminShell from "@/app/components/OptionalAdminShell";
import CommissionIncentivesPanel from "@/app/components/CommissionIncentivesPanel";

export default function AdminCommissionIncentivesPage() {
  return (
    <OptionalAdminShell>
      <CommissionIncentivesPanel />
    </OptionalAdminShell>
  );
}
