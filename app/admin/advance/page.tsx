"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Removed — use Loan & Advance → Register tab. */
export default function AdvancePageRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/admin/financial-requests?tab=register");
  }, [router]);
  return null;
}
