"use client";

import OptionalAdminShell from "@/app/components/OptionalAdminShell";
import React from "react";
import { useSearchParams } from "next/navigation";
import adminStyles from "../admin-page.module.css";
import LoanAdvanceRequestsTable from "@/app/components/LoanAdvanceRequestsTable";
import LoanAdvanceRegisterPanel, {
  type RegisterRow,
  type RegisterSummary,
} from "@/app/components/LoanAdvanceRegisterPanel";
import LoanAdvanceEmployeesHistoryPanel from "@/app/components/LoanAdvanceEmployeesHistoryPanel";
import AdminAddLoanAdvanceForm from "@/app/components/AdminAddLoanAdvanceForm";
import { toastError } from "@/lib/app-toast";
import styles from "./financial-requests.module.css";

type Tab = "requests" | "register" | "employees";

function tabFromQuery(raw: string | null): Tab {
  const t = String(raw || "").trim().toLowerCase();
  // "history" opens Employees History (last tab)
  if (t === "history") return "employees";
  if (t === "requests" || t === "register" || t === "employees") return t;
  return "register";
}

export default function AdminFinancialRequestsPage() {
  const searchParams = useSearchParams();
  const [tab, setTab] = React.useState<Tab>(() =>
    tabFromQuery(searchParams?.get("tab") ?? null),
  );
  const [registerRows, setRegisterRows] = React.useState<RegisterRow[]>([]);
  const [summary, setSummary] = React.useState<RegisterSummary | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [processingId, setProcessingId] = React.useState<number | null>(null);
  const [viewerId, setViewerId] = React.useState("");
  const [decidedByName, setDecidedByName] = React.useState("Admin");

  React.useEffect(() => {
    setTab(tabFromQuery(searchParams?.get("tab") ?? null));
  }, [searchParams]);

  const fetchAll = React.useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        company: "1",
        ts: String(Date.now()),
      });
      if (viewerId) qs.set("viewerId", viewerId);
      const res = await fetch(`/api/financial-requests?${qs}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (data.success) {
        const list = (data.requests || []) as RegisterRow[];
        setRegisterRows(list);
        setSummary(data.summary || null);
      }
    } finally {
      setLoading(false);
    }
  }, [viewerId]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const id =
      localStorage.getItem("employeeId") ||
      localStorage.getItem("loginId") ||
      "admin";
    const name =
      localStorage.getItem("employeeName") ||
      localStorage.getItem("loginId") ||
      "Admin";
    setViewerId(id);
    setDecidedByName(name);
  }, []);

  React.useEffect(() => {
    void fetchAll();
  }, [fetchAll]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const protocol = window.location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${protocol}://${window.location.host}/api/ws`);
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data.toString());
        if (msg?.type === "financial_request_update") void fetchAll();
      } catch {
        /* ignore */
      }
    };
    return () => ws.close();
  }, [fetchAll]);

  const handleAction = async (
    id: number,
    status: "approved" | "rejected",
    ceoRemarks: string,
  ) => {
    setProcessingId(id);
    try {
      const res = await fetch("/api/financial-requests", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          status,
          asAdmin: true,
          viewerId: viewerId || "admin",
          decidedByName: decidedByName || "Admin",
          ceo_remarks: ceoRemarks,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        toastError(data.error || "Action failed");
        return;
      }
      void fetchAll();
    } catch {
      toastError("Action failed");
    } finally {
      setProcessingId(null);
    }
  };

  return (
    <OptionalAdminShell>
      <div className={adminStyles.page}>
        <div className={adminStyles.inner}>
          <h1 className={adminStyles.title}>Loan &amp; Advance</h1>
          <p className={adminStyles.subtitle}>
            Company register — add loans/advances, approvals, paid vs remaining
            installments.
          </p>

          <div className={adminStyles.tabRow} role="tablist" aria-label="Loan & Advance">
            {(
              [
                ["requests", "Requests"],
                ["register", "Register"],
                ["employees", "Employees History"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                className={`${adminStyles.tabBtn} ${
                  tab === key ? adminStyles.tabBtnActive : ""
                }`}
                onClick={() => {
                  setTab(key);
                  if (typeof window !== "undefined") {
                    const url = new URL(window.location.href);
                    url.searchParams.set("tab", key);
                    window.history.replaceState({}, "", url.toString());
                  }
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <div className={styles.tabBody}>
            {tab === "requests" ? (
              <LoanAdvanceRequestsTable
                title="Requests"
                rows={registerRows}
                loading={loading}
                canApprove
                processingId={processingId}
                emptyHint="No loan or advance requests yet."
                onApprove={(id, remarks) =>
                  handleAction(id, "approved", remarks)
                }
                onReject={(id, remarks) =>
                  handleAction(id, "rejected", remarks)
                }
              />
            ) : null}

            {tab === "register" ? (
              <>
                <AdminAddLoanAdvanceForm
                  viewerId={viewerId || "admin"}
                  decidedByName={decidedByName || "Admin"}
                  onCreated={() => void fetchAll()}
                />
                <LoanAdvanceRegisterPanel
                  rows={registerRows}
                  summary={summary}
                  loading={loading}
                  emptyHint="Nothing here yet."
                  allowDelete
                  onChanged={() => void fetchAll()}
                />
              </>
            ) : null}

            {tab === "employees" ? (
              <LoanAdvanceEmployeesHistoryPanel
                rows={registerRows}
                loading={loading}
              />
            ) : null}
          </div>
        </div>
      </div>
    </OptionalAdminShell>
  );
}
