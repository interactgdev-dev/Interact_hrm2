"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { BackToDashboard } from "../components/BackToDashboard";
import { useEmployeeSession } from "../employee-session-context";
import styles from "./my-documents.module.css";

type DocStatus = "missing" | "submitted" | "approved" | "rejected";

type ChecklistItem = {
  type: string;
  label: string;
  status: DocStatus;
  documentId: number | null;
  fileName: string | null;
  mimeType: string | null;
  reviewNote: string | null;
};

const STATUS_LABEL: Record<DocStatus, string> = {
  missing: "Not uploaded",
  submitted: "Waiting for review",
  approved: "Approved",
  rejected: "Re-upload needed",
};

function statusClass(status: DocStatus) {
  if (status === "approved") return styles.approved;
  if (status === "submitted") return styles.submitted;
  if (status === "rejected") return styles.rejected;
  return styles.missing;
}

function storedEmployeeId() {
  if (typeof window === "undefined") return "";
  return (
    localStorage.getItem("employeeId") ||
    sessionStorage.getItem("employeeId") ||
    ""
  );
}

function storedLogin() {
  if (typeof window === "undefined") return "";
  return (
    localStorage.getItem("employeeLogin") ||
    localStorage.getItem("loginId") ||
    localStorage.getItem("username") ||
    ""
  );
}

export default function MyDocumentsPage() {
  const session = useEmployeeSession();
  const [employeeId, setEmployeeId] = useState("");
  const [items, setItems] = useState<ChecklistItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [uploadingType, setUploadingType] = useState("");
  const [viewer, setViewer] = useState<ChecklistItem | null>(null);
  const [reminded, setReminded] = useState(false);

  const headers = useMemo(
    () => ({
      "x-employee-id": employeeId,
      "x-hrm-employee-id": employeeId,
    }),
    [employeeId],
  );

  const load = useCallback(async (empId: string) => {
    if (!empId) {
      setError("Employee session not found. Please log in again.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await fetch(
        `/api/employee-required-documents?employeeId=${encodeURIComponent(empId)}`,
        {
          cache: "no-store",
          headers: {
            "x-employee-id": empId,
            "x-hrm-employee-id": empId,
          },
        },
      );
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Could not load documents");
      }
      setItems(Array.isArray(data.documents) ? data.documents : []);
      setReminded(Boolean(data.lastReminderAt));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load documents");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const id = session.employeeId || storedEmployeeId();
    setEmployeeId(id);
    void load(id);
  }, [session.employeeId, load]);

  const submittedCount = items.filter(
    (i) => i.status === "submitted" || i.status === "approved",
  ).length;
  const missingCount = items.filter(
    (i) => i.status === "missing" || i.status === "rejected",
  ).length;

  async function upload(docType: string, file: File | undefined) {
    if (!file || !employeeId) return;
    setUploadingType(docType);
    setError("");
    try {
      const fd = new FormData();
      fd.set("employeeId", employeeId);
      fd.set("docType", docType);
      fd.set("actorLogin", storedLogin());
      fd.set("file", file);
      const res = await fetch("/api/employee-required-documents", {
        method: "POST",
        headers,
        body: fd,
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Upload failed");
      }
      setItems(Array.isArray(data.documents) ? data.documents : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploadingType("");
    }
  }

  function previewUrl(item: ChecklistItem) {
    if (!item.documentId) return "";
    return `/api/employee-documents/${item.documentId}?action=preview&employeeId=${encodeURIComponent(employeeId)}&actorLogin=${encodeURIComponent(storedLogin())}`;
  }

  return (
    <div className={styles.page}>
      <div className={styles.topBar}>
        <BackToDashboard />
        <h1 className={styles.title}>My Documents</h1>
        <p className={styles.sub}>
          These documents are mandatory for every employee. Choose a file to
          upload.
        </p>
      </div>

      <div className={styles.hint}>
        Choose file dabayein, document select karein, aur wo HR review ke liye
        chali jaayegi.
      </div>

      {missingCount > 0 ? (
        <div className={styles.bannerWarn}>
          {missingCount} required document{missingCount === 1 ? "" : "s"} still
          need{missingCount === 1 ? "s" : ""} to be uploaded.
        </div>
      ) : null}

      <p className={styles.progress}>
        {loading
          ? "Loading documents…"
          : `${submittedCount} of ${items.length || 7} documents submitted`}
      </p>

      {error ? <p className={styles.error}>{error}</p> : null}

      <div className={styles.list}>
        {items.map((item) => {
          const canUpload = item.status === "missing" || item.status === "rejected";
          const busy = uploadingType === item.type;
          const isImage = Boolean(item.mimeType && item.mimeType.startsWith("image/"));
          return (
            <article key={item.type} className={styles.card}>
              <div className={styles.thumb}>
                {item.documentId && isImage ? (
                  <img alt="" src={previewUrl(item)} />
                ) : item.documentId ? (
                  "PDF"
                ) : (
                  "—"
                )}
              </div>
              <div className={styles.meta}>
                <b>{item.label}</b>
                <span className={`${styles.pill} ${statusClass(item.status)}`}>
                  {STATUS_LABEL[item.status]}
                </span>
                {item.reviewNote ? (
                  <div className={styles.note}>{item.reviewNote}</div>
                ) : null}
              </div>
              <div className={styles.acts}>
                {item.documentId ? (
                  <button
                    type="button"
                    className={styles.viewBtn}
                    onClick={() => setViewer(item)}
                  >
                    View
                  </button>
                ) : null}
                {canUpload ? (
                  <label className={`${styles.btn} ${styles.btnPri} ${styles.up}`}>
                    {busy ? "Uploading…" : "Choose file"}
                    <input
                      type="file"
                      accept="image/*,application/pdf"
                      disabled={busy}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        void upload(item.type, file);
                      }}
                    />
                  </label>
                ) : null}
              </div>
            </article>
          );
        })}
      </div>

      {viewer?.documentId ? (
        <div
          className={styles.modal}
          role="dialog"
          aria-modal="true"
          onClick={() => setViewer(null)}
        >
          <div className={styles.mbox} onClick={(e) => e.stopPropagation()}>
            <div className={styles.mboxHead}>
              <div>
                <b>{viewer.label}</b>
                <div className={styles.sub}>{viewer.fileName || ""}</div>
              </div>
              <button
                type="button"
                className={styles.btn}
                onClick={() => setViewer(null)}
              >
                Close
              </button>
            </div>
            {viewer.mimeType?.startsWith("image/") ? (
              <img className={styles.vimg} alt={viewer.label} src={previewUrl(viewer)} />
            ) : (
              <iframe
                className={styles.pdfFrame}
                title={viewer.label}
                src={previewUrl(viewer)}
              />
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
