"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import OptionalAdminShell from "@/app/components/OptionalAdminShell";
import { isAdminBrowserSession } from "@/lib/access-control/employee-shell";
import { toastError } from "@/lib/app-toast";
import styles from "../../recruitment.module.css";

type AppDetail = {
  id: number;
  full_name: string;
  email: string;
  phone?: string | null;
  city?: string | null;
  location_text?: string | null;
  experience_years?: number | null;
  current_title?: string | null;
  cover_note?: string | null;
  resume_file_name?: string | null;
  resume_path?: string | null;
  resume_url?: string | null;
  match_status: string;
  match_score: number;
  resume_match_score?: number | null;
  resume_title_snippet?: string | null;
  resume_about?: string | null;
  resume_skills?: string | null;
  match_highlight?: string | null;
  match_notes?: string | null;
  job_title?: string;
  job_location?: string;
  created_at?: string;
};

function viewerHeaders(): HeadersInit {
  if (typeof window === "undefined") return {};
  const headers: Record<string, string> = {};
  const id = localStorage.getItem("employeeId") || "";
  const loginId = localStorage.getItem("loginId") || "";
  if (/^\d+$/.test(id)) {
    headers["x-employee-id"] = id;
    headers["x-hrm-employee-id"] = id;
  }
  if (loginId) headers["x-hrm-login-id"] = loginId;
  if (isAdminBrowserSession()) headers["x-hrm-portal"] = "admin";
  return headers;
}

function viewerId(): string {
  if (typeof window === "undefined") return "";
  const id = localStorage.getItem("employeeId") || "";
  return /^\d+$/.test(id) ? id : "";
}

function resumeQuery(id: number, download = false): string {
  const parts = [`id=${id}`];
  if (download) parts.push("download=1");
  const vid = viewerId();
  if (vid) parts.push(`viewerId=${encodeURIComponent(vid)}`);
  const loginId =
    typeof window !== "undefined" ? localStorage.getItem("loginId") || "" : "";
  if (loginId) parts.push(`loginId=${encodeURIComponent(loginId)}`);
  if (isAdminBrowserSession()) parts.push("portal=admin");
  return parts.join("&");
}

export default function ApplicationResumeViewPage() {
  const params = useParams();
  const pathname = usePathname() || "";
  const id = Number(params?.id || 0);
  const inboxHref = pathname.includes("/employee-dashboard")
    ? "/employee-dashboard/recruitment"
    : "/recruitment";
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [app, setApp] = useState<AppDetail | null>(null);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState("");

  const load = useCallback(async () => {
    if (!id) {
      setError("Invalid application");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const vid = viewerId();
      const qs = new URLSearchParams({ view: "application", id: String(id) });
      if (vid) qs.set("viewerId", vid);
      const res = await fetch(`/api/recruitment?${qs}`, {
        headers: viewerHeaders(),
      });
      const data = await res.json();
      if (!data.success || !data.application) {
        setError(data.error || "Application not found");
        setApp(null);
        return;
      }
      setApp(data.application as AppDetail);

      if (data.application.resume_path || data.application.resume_url) {
        setPdfError("");
        const fileRes = await fetch(
          `/api/recruitment/resume?${resumeQuery(id)}`,
          { headers: viewerHeaders() },
        );
        if (!fileRes.ok) {
          const errBody = await fileRes.json().catch(() => null);
          setPdfError(
            errBody?.error || `Resume load failed (${fileRes.status})`,
          );
          setPdfUrl(null);
        } else {
          const blob = await fileRes.blob();
          const url = URL.createObjectURL(blob);
          setPdfUrl((prev) => {
            if (prev) URL.revokeObjectURL(prev);
            return url;
          });
        }
      }
    } catch {
      setError("Failed to load application");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
    return () => {
      setPdfUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    };
  }, [load]);

  async function downloadResume() {
    if (!app) return;
    try {
      const res = await fetch(
        `/api/recruitment/resume?${resumeQuery(app.id, true)}`,
        { headers: viewerHeaders() },
      );
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        toastError(errBody?.error || "Download failed");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = app.resume_file_name || "Resume.pdf";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      toastError("Download failed");
    }
  }

  return (
    <OptionalAdminShell>
      <div className={styles.page}>
        <div className={styles.topBar}>
          <div className={styles.topInner}>
            <p className={styles.eyebrow}>Recruitment</p>
            <h1 className={styles.title}>
              {app ? app.full_name : "Candidate resume"}
            </h1>
            <p className={styles.subtitle}>
              {app?.job_title
                ? `${app.job_title}${app.job_location ? ` · ${app.job_location}` : ""}`
                : "Full CV view with about / skills overview"}
            </p>
          </div>
        </div>

        <div className={styles.inner} style={{ paddingTop: 20 }}>
          <div className={styles.actions} style={{ marginBottom: 14 }}>
            <Link className={styles.miniBtn} href={inboxHref}>
              ← Back to inbox
            </Link>
            {app?.resume_path || app?.resume_url ? (
              <button
                type="button"
                className={styles.miniBtnPrimary}
                onClick={() => void downloadResume()}
              >
                Download CV
              </button>
            ) : null}
          </div>

          {loading ? <p className={styles.muted}>Loading…</p> : null}
          {error ? <p className={styles.errorText}>{error}</p> : null}

          {app ? (
            <div className={styles.detailGrid}>
              <section className={styles.detailCard}>
                <h2 className={styles.detailHeading}>Candidate</h2>
                <p>
                  <b>{app.full_name}</b>
                </p>
                <p className={styles.muted}>{app.email}</p>
                <p className={styles.muted}>
                  {app.phone || "—"}
                  {app.current_title ? ` · ${app.current_title}` : ""}
                </p>
                <p className={styles.muted}>
                  {app.location_text || app.city || "—"}
                  {app.experience_years != null
                    ? ` · ${app.experience_years} yrs`
                    : ""}
                </p>
                <p style={{ marginTop: 10 }}>
                  <span
                    className={`${styles.badge} ${
                      app.match_status === "best_match"
                        ? styles.badgeBest
                        : styles.badgeDiscard
                    }`}
                  >
                    {app.match_status === "best_match"
                      ? "Best match"
                      : "Discarded"}
                  </span>
                  <span className={styles.muted}>
                    {" "}
                    score {app.match_score}
                    {app.resume_match_score != null
                      ? ` · resume ${app.resume_match_score}%`
                      : ""}
                  </span>
                </p>
              </section>

              <section className={styles.detailCard}>
                <h2 className={styles.detailHeading}>About me</h2>
                <p className={styles.detailBody}>
                  {app.resume_about ||
                    app.cover_note ||
                    "No About / Summary section found on the CV."}
                </p>
              </section>

              <section className={styles.detailCard}>
                <h2 className={styles.detailHeading}>Skills / overview</h2>
                <p className={styles.detailBody}>
                  {app.resume_skills || "No skills block detected on the CV."}
                </p>
                {app.match_highlight ? (
                  <>
                    <h3 className={styles.detailSub}>
                      Why {app.match_status === "best_match" ? "accepted" : "rejected"}
                    </h3>
                    <p className={styles.highlightBox}>{app.match_highlight}</p>
                  </>
                ) : null}
                {app.match_notes ? (
                  <p className={styles.muted} style={{ marginTop: 8 }}>
                    {app.match_notes}
                  </p>
                ) : null}
              </section>

              <section className={`${styles.detailCard} ${styles.detailResume}`}>
                <h2 className={styles.detailHeading}>
                  Resume{" "}
                  <span className={styles.muted}>
                    {app.resume_file_name || ""}
                  </span>
                </h2>
                {pdfError ? (
                  <p className={styles.errorText}>{pdfError}</p>
                ) : pdfUrl ? (
                  <iframe
                    title="Resume PDF"
                    src={pdfUrl}
                    className={styles.resumeFrame}
                  />
                ) : (
                  <p className={styles.muted}>No resume file available.</p>
                )}
              </section>
            </div>
          ) : null}
        </div>
      </div>
    </OptionalAdminShell>
  );
}
