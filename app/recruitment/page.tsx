"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import OptionalAdminShell from "@/app/components/OptionalAdminShell";
import { isAdminBrowserSession } from "@/lib/access-control/employee-shell";
import { toastError, toastSuccess } from "@/lib/app-toast";
import { publicCareersShareUrl } from "@/lib/careers-embed";
import { formatDateTimeInServerTz } from "@/lib/timezone";
import styles from "./recruitment.module.css";

type JobRow = {
  id: number;
  slug: string;
  title: string;
  company: string;
  department?: string | null;
  location: string;
  location_keywords?: string | null;
  employment_type?: string;
  min_experience_years: number;
  status: string;
  description?: string | null;
  requirements?: string | null;
  apply_token?: string;
  google_form_id?: string | null;
  google_form_url?: string | null;
  google_form_edit_url?: string | null;
  google_last_sync_at?: string | null;
  cover_image_url?: string | null;
  brand_tagline?: string | null;
  match_resume_threshold?: number | null;
  applications_total?: number;
  applications_best?: number;
  applications_discarded?: number;
};

type FieldRow = {
  field_key: string;
  label: string;
  field_type: string;
  required: boolean;
  sort_order: number;
  is_system: boolean;
};

type Preset = FieldRow & { google_label?: string };

type AppRow = {
  id: number;
  job_id: number;
  full_name: string;
  email: string;
  phone?: string | null;
  city?: string | null;
  location_text?: string | null;
  experience_years?: number | null;
  current_title?: string | null;
  resume_path?: string | null;
  resume_url?: string | null;
  resume_file_name?: string | null;
  resume_about?: string | null;
  resume_skills?: string | null;
  match_highlight?: string | null;
  match_status: string;
  match_score: number;
  resume_match_score?: number | null;
  resume_title_snippet?: string | null;
  match_notes?: string | null;
  created_at?: string;
  job_title?: string;
};

type TabId =
  | "best_match"
  | "pending_review"
  | "discarded"
  | "all"
  | "job"
  | "builder";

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

function resumeAuthQuery(id: number, download = false): string {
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

async function downloadResumeFile(a: {
  id: number;
  resume_file_name?: string | null;
}) {
  const res = await fetch(`/api/recruitment/resume?${resumeAuthQuery(a.id, true)}`, {
    headers: viewerHeaders(),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => null);
    throw new Error(err?.error || "Download failed");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = a.resume_file_name || "Resume.pdf";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Open only the CV PDF in a new tab (no extra HRM page). */
/** Open the CV PDF in a real browser new tab (auth via query params). */
function openResumeInNewTab(a: { id: number }) {
  const url = `/api/recruitment/resume?${resumeAuthQuery(a.id)}`;
  const win = window.open(url, "_blank", "noopener,noreferrer");
  if (!win) {
    throw new Error("Popup blocked — allow popups to view CV in a new tab");
  }
}

/** Short 2–3 line gist for inbox; full text is in the CV View. */
function summarizeAbout(text: string): string {
  const cleaned = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const sentences = cleaned.split(/(?<=[.!?])\s+/).filter(Boolean);
  const maxChars = 220;
  if (sentences.length) {
    let out = "";
    let count = 0;
    for (const s of sentences) {
      if (count >= 3) break;
      const next = out ? `${out} ${s}` : s;
      if (next.length > maxChars && out) break;
      out = next.length > maxChars ? `${s.slice(0, maxChars)}…` : next;
      count += 1;
      if (out.endsWith("…")) break;
    }
    if (out.length < cleaned.length && !out.endsWith("…")) out += "…";
    return out;
  }
  return cleaned.length > maxChars
    ? `${cleaned.slice(0, maxChars)}…`
    : cleaned;
}

function summarizeSkills(text: string): string {
  const cleaned = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned.length > 110 ? `${cleaned.slice(0, 110)}…` : cleaned;
}

const DEFAULT_JOB_LOCATION = "Wapda Town Phase 1 Lahore Pakistan";

/** Build match keywords from the single Location field (no separate keywords UI). */
function locationKeywordsFromAddress(loc: string): string {
  const raw = String(loc || "").trim();
  if (!raw) return "";
  const lower = raw.toLowerCase().replace(/\s+/g, " ");
  const bits = new Set<string>([lower]);
  for (const p of lower.split(/[\s,/|;.-]+/)) {
    if (p.length >= 3) bits.add(p);
  }
  if (lower.includes("wapda")) {
    bits.add("wapda");
    bits.add("wapda town");
  }
  if (lower.includes("phase")) {
    bits.add("phase 1");
    bits.add("phase-1");
  }
  if (lower.includes("lahore")) bits.add("lahore");
  return [...bits].join(",");
}

function emptyBuilder() {
  return {
    job_id: 0,
    title: "",
    company: "Interact Global",
    department: "",
    location: DEFAULT_JOB_LOCATION,
    location_keywords: locationKeywordsFromAddress(DEFAULT_JOB_LOCATION),
    employment_type: "Full-time",
    min_experience_years: 3,
    description: "",
    requirements: "",
    status: "open",
    cover_image_url: "",
    brand_tagline: "",
    match_resume_threshold: 80,
  };
}

/** Sample JD for creating / testing a Software Engineer post. */
function softwareEngineerBuilderDraft() {
  return {
    ...emptyBuilder(),
    title: "Software Engineer",
    department: "Engineering",
    location: DEFAULT_JOB_LOCATION,
    location_keywords: locationKeywordsFromAddress(DEFAULT_JOB_LOCATION),
    employment_type: "Full-time",
    min_experience_years: 2,
    brand_tagline: "On-site · Lahore · Full-stack · 2+ years",
    match_resume_threshold: 80,
    description: `Interact Global is hiring a Software Engineer for our Lahore office (WAPDA Town Phase 1).

You will build and maintain production web applications used across our operations — from internal HR / ops tools to customer-facing features. You will work with product and senior engineers to ship reliable features, fix bugs, and improve performance.

Key responsibilities:
• Design, develop, and maintain full-stack features (frontend + backend APIs).
• Write clean, testable code in modern JavaScript/TypeScript and/or PHP (Laravel).
• Integrate REST APIs, databases, and third-party services.
• Participate in code reviews, debugging, and production incident resolution.
• Improve UI/UX quality, accessibility, and page performance.
• Collaborate with QA and stakeholders to clarify requirements and ship on time.
• Document technical decisions and keep pull requests review-ready.`,
    requirements: `Requirements:
• Bachelor's in Computer Science / Software Engineering (or equivalent practical experience).
• Minimum 2 years professional experience as a Software Engineer / Full Stack Developer.
• Strong with at least one modern frontend stack (React.js / Next.js) and JavaScript/TypeScript.
• Backend experience with Node.js and/or Laravel (PHP); solid SQL / relational DB skills.
• Comfortable with Git, REST APIs, debugging, and basic testing.
• Good communication and ownership of assigned features end-to-end.
• Preferred: Tailwind CSS, MongoDB/MySQL, Docker, CI basics.
• Must be able to work on-site at WAPDA Town Phase 1, Lahore.`,
  };
}

export default function RecruitmentPage() {
  const [tab, setTab] = useState<TabId>("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [canManage, setCanManage] = useState(false);
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [applications, setApplications] = useState<AppRow[]>([]);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [fields, setFields] = useState<FieldRow[]>([]);
  const [summary, setSummary] = useState({
    jobs_open: 0,
    applications: 0,
    best_match: 0,
    pending_review: 0,
    discarded: 0,
  });
  const [q, setQ] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [googleConfigured, setGoogleConfigured] = useState(false);
  const [googleError, setGoogleError] = useState<string | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [builder, setBuilder] = useState(emptyBuilder());
  const [customLabel, setCustomLabel] = useState("");
  const [customType, setCustomType] = useState("short_text");
  const [customRequired, setCustomRequired] = useState(false);
  const [showAddField, setShowAddField] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState({
    label: "",
    field_type: "short_text",
    required: false,
  });
  const [selectedJobId, setSelectedJobId] = useState<number>(0);
  /** When true, Post builder stays blank (create mode) — do not auto-fill from a job. */
  const creatingNewRef = useRef(false);

  const primaryJob = useMemo(() => {
    if (selectedJobId) {
      return jobs.find((j) => j.id === selectedJobId) || null;
    }
    return null;
  }, [jobs, selectedJobId]);

  const hiringOpen = String(primaryJob?.status || "").toLowerCase() === "open";

  const googleApplyUrl = primaryJob?.google_form_url || "";
  // LinkedIn / WP share — one Careers open-positions page only.
  const careersHubUrl = publicCareersShareUrl();

  const load = useCallback(async () => {
    setError("");
    try {
      const params = new URLSearchParams({ view: "overview" });
      const vid = viewerId();
      if (vid) params.set("viewerId", vid);
      if (q.trim()) params.set("q", q.trim());
      // Always scope CVs to the selected job post (never mix all jobs).
      if (selectedJobId > 0) params.set("job_id", String(selectedJobId));
      const res = await fetch(`/api/recruitment?${params}`, {
        cache: "no-store",
        headers: viewerHeaders(),
      });
      const data = await res.json();
      if (!data.success) {
        setError(data.error || "Could not load recruitment");
        setJobs([]);
        setApplications([]);
        return;
      }
      const nextJobs: JobRow[] = Array.isArray(data.jobs) ? data.jobs : [];
      setCanManage(Boolean(data.canManage));
      setGoogleConfigured(Boolean(data.googleConfigured));
      setGoogleError(data.googleError ? String(data.googleError) : null);
      setJobs(nextJobs);
      setPresets(Array.isArray(data.presets) ? data.presets : []);

      let activeId = selectedJobId;
      if (creatingNewRef.current && !activeId) {
        // Creating a new post — keep selection cleared so the form stays blank
        activeId = 0;
      } else if (!activeId || !nextJobs.some((j) => j.id === activeId)) {
        activeId = nextJobs[0]?.id || 0;
        if (activeId !== selectedJobId) setSelectedJobId(activeId);
      }

      let apps: AppRow[] = Array.isArray(data.applications)
        ? data.applications
        : [];
      if (activeId) {
        apps = apps.filter((a) => Number(a.job_id) === activeId);
      } else {
        apps = [];
      }
      setApplications(apps);
      setSummary({
        jobs_open: nextJobs.filter(
          (j) => String(j.status || "").toLowerCase() === "open",
        ).length,
        applications: apps.length,
        best_match: apps.filter((a) => a.match_status === "best_match").length,
        pending_review: apps.filter(
          (a) => a.match_status === "pending_review",
        ).length,
        discarded: apps.filter((a) => a.match_status === "discarded").length,
      });
    } catch {
      setError("Network error loading recruitment");
    } finally {
      setLoading(false);
    }
  }, [q, selectedJobId]);

  const loadJobBuilder = useCallback(async (jobId: number) => {
    if (!jobId) return;
    try {
      const params = new URLSearchParams({
        view: "job",
        job_id: String(jobId),
      });
      const vid = viewerId();
      if (vid) params.set("viewerId", vid);
      const res = await fetch(`/api/recruitment?${params}`, {
        cache: "no-store",
        headers: viewerHeaders(),
      });
      const data = await res.json();
      if (!data.success || !data.job) return;
      const j = data.job as JobRow;
      setBuilder({
        job_id: j.id,
        title: j.title || "",
        company: j.company || "Interact Global",
        department: j.department || "",
        location: j.location || "",
        location_keywords: j.location_keywords || "",
        employment_type: j.employment_type || "Full-time",
        min_experience_years: Number(j.min_experience_years) || 0,
        description: j.description || "",
        requirements: j.requirements || "",
        status: j.status || "open",
        cover_image_url: j.cover_image_url || "",
        brand_tagline: j.brand_tagline || "",
        match_resume_threshold: Number(j.match_resume_threshold) || 80,
      });
      creatingNewRef.current = false;
      setFields(Array.isArray(data.fields) ? data.fields : []);
      if (Array.isArray(data.presets)) setPresets(data.presets);
      setSelectedJobId(j.id);
    } catch {
      toastError("Could not load job for builder");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    // Never overwrite a blank "New job post" form with the previously selected job
    if (creatingNewRef.current || builder.job_id === 0) return;
    if (tab === "builder" && primaryJob?.id && builder.job_id !== primaryJob.id) {
      void loadJobBuilder(primaryJob.id);
    }
  }, [tab, primaryJob?.id, builder.job_id, loadJobBuilder]);

  const filtered = useMemo(() => {
    if (tab === "best_match") {
      return applications.filter((a) => a.match_status === "best_match");
    }
    if (tab === "pending_review") {
      return applications.filter((a) => a.match_status === "pending_review");
    }
    if (tab === "discarded") {
      return applications.filter((a) => a.match_status === "discarded");
    }
    return applications;
  }, [applications, tab]);

  async function setMatch(
    id: number,
    match_status: "best_match" | "pending_review" | "discarded",
  ) {
    setBusyId(id);
    try {
      const res = await fetch("/api/recruitment", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...viewerHeaders(),
        },
        body: JSON.stringify({
          id,
          match_status,
          viewerId: viewerId() || undefined,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        toastError(data.error || "Update failed");
        return;
      }
      toastSuccess("Updated");
      await load();
    } catch {
      toastError("Update failed");
    } finally {
      setBusyId(null);
    }
  }

  async function copyText(text: string, okMsg: string) {
    if (!text) {
      toastError("Nothing to copy");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toastSuccess(okMsg);
    } catch {
      toastError("Copy failed — select the link manually");
    }
  }

  async function createGoogleForm(force = false) {
    if (!primaryJob || formBusy) return;
    setFormBusy(true);
    try {
      const res = await fetch("/api/recruitment", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...viewerHeaders(),
        },
        body: JSON.stringify({
          action: "create_google_form",
          job_id: primaryJob.id,
          force,
          viewerId: viewerId() || undefined,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        toastError(data.error || "Google Form create failed");
        return;
      }
      toastSuccess(
        data.created ? "Google Form created" : "Google Form already linked",
      );
      await load();
    } catch {
      toastError("Google Form create failed");
    } finally {
      setFormBusy(false);
    }
  }

  async function syncGoogleForm() {
    if (!primaryJob || formBusy) return;
    if (!hiringOpen) {
      toastError("Hiring is paused — press Hiring to fetch new CVs");
      return;
    }
    setFormBusy(true);
    try {
      const res = await fetch("/api/recruitment", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...viewerHeaders(),
        },
        body: JSON.stringify({
          action: "sync_google_form",
          job_id: primaryJob.id,
          viewerId: viewerId() || undefined,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        toastError(data.error || "Sync failed");
        return;
      }
      toastSuccess(
        `Synced: ${data.imported || 0} new, ${data.updated || 0} resumes filled, ${data.skipped || 0} already imported`,
      );
      await load();
    } catch {
      toastError("Sync failed");
    } finally {
      setFormBusy(false);
    }
  }

  async function toggleHiringState() {
    if (!primaryJob || formBusy || !canManage) return;
    const next = hiringOpen ? "paused" : "open";
    setFormBusy(true);
    try {
      const res = await fetch("/api/recruitment", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...viewerHeaders(),
        },
        body: JSON.stringify({
          action: "set_hiring_state",
          job_id: primaryJob.id,
          state: next,
          viewerId: viewerId() || undefined,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        toastError(data.error || "Could not update hiring state");
        return;
      }
      toastSuccess(
        next === "paused"
          ? data.careers_sync_error
            ? "Paused in HRM — careers site sync failed (retry Stop Hiring)"
            : "Stop Hiring — post removed from public open positions"
          : data.careers_sync_error
            ? "Hiring resumed in HRM — careers site sync failed (retry Hiring)"
            : "Hiring resumed — post live on public open positions",
      );
      if (data.careers_sync_error) {
        toastError(String(data.careers_sync_error));
      }
      if (data.google_form_warning) {
        toastError(String(data.google_form_warning));
      }
      await load();
    } catch {
      toastError("Could not update hiring state");
    } finally {
      setFormBusy(false);
    }
  }

  async function deleteJobPost() {
    if (!primaryJob || formBusy || !canManage) return;
    const ok = window.confirm(
      `Delete job post "${primaryJob.title}"?\n\nThis removes the job, form fields, all CVs/applications for this post, and local resume files. This cannot be undone.`,
    );
    if (!ok) return;
    setFormBusy(true);
    try {
      const res = await fetch("/api/recruitment", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...viewerHeaders(),
        },
        body: JSON.stringify({
          action: "delete_job",
          job_id: primaryJob.id,
          viewerId: viewerId() || undefined,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        toastError(data.error || "Delete failed");
        return;
      }
      toastSuccess("Job post deleted");
      setSelectedJobId(0);
      setBuilder(emptyBuilder());
      setFields([]);
      setTab("all");
      await load();
    } catch {
      toastError("Delete failed");
    } finally {
      setFormBusy(false);
    }
  }

  function addPreset(p: Preset) {
    if (fields.some((f) => f.field_key === p.field_key)) {
      toastError("Field already added");
      return;
    }
    setFields((prev) => [
      ...prev,
      {
        field_key: p.field_key,
        label: p.label,
        field_type: p.field_type,
        required: p.required,
        sort_order: prev.length,
        is_system: p.is_system,
      },
    ]);
  }

  function addCustomField() {
    const label = customLabel.trim();
    if (!label) {
      toastError("Field label required");
      return;
    }
    const key = `custom_${label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 40)}_${Date.now().toString(36).slice(-4)}`;
    setFields((prev) => [
      ...prev,
      {
        field_key: key,
        label,
        field_type: customType,
        required: customRequired,
        sort_order: prev.length,
        is_system: false,
      },
    ]);
    setCustomLabel("");
    setCustomType("short_text");
    setCustomRequired(false);
    setShowAddField(false);
    toastSuccess("Field added");
  }

  function startEditField(f: FieldRow) {
    setEditingKey(f.field_key);
    setEditDraft({
      label: f.label,
      field_type: f.field_type,
      required: f.required,
    });
  }

  function saveEditField() {
    if (!editingKey) return;
    const label = editDraft.label.trim();
    if (!label) {
      toastError("Field label required");
      return;
    }
    setFields((prev) =>
      prev.map((x) =>
        x.field_key === editingKey
          ? {
              ...x,
              label,
              field_type: editDraft.field_type,
              required: editDraft.required,
            }
          : x,
      ),
    );
    setEditingKey(null);
    toastSuccess("Field updated");
  }

  function moveField(index: number, dir: -1 | 1) {
    setFields((prev) => {
      const next = [...prev];
      const j = index + dir;
      if (j < 0 || j >= next.length) return prev;
      const t = next[index];
      next[index] = next[j];
      next[j] = t;
      return next.map((f, i) => ({ ...f, sort_order: i }));
    });
  }

  async function saveBuilder(asNew: boolean) {
    if (!canManage || formBusy) return;
    if (!builder.title.trim() || !builder.location.trim()) {
      toastError("Title and location are required");
      return;
    }
    if (fields.length === 0) {
      toastError("Add at least one form field");
      return;
    }
    setFormBusy(true);
    try {
      const action = asNew || !builder.job_id ? "create_job" : "update_job";
      const res = await fetch("/api/recruitment", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...viewerHeaders(),
        },
        body: JSON.stringify({
          action,
          ...builder,
          location_keywords: locationKeywordsFromAddress(builder.location),
          job_id: builder.job_id || undefined,
          fields,
          viewerId: viewerId() || undefined,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        toastError(data.error || "Save failed");
        return;
      }
      const link = publicCareersShareUrl();
      if (asNew || !builder.job_id) {
        toastSuccess("Job created — open positions link ready");
      } else {
        toastSuccess("Saved — open positions link ready");
      }
      try {
        await navigator.clipboard.writeText(link);
        toastSuccess("Open positions link copied");
      } catch {
        /* ignore — link still shown on job card */
      }
      await load();
      if (data.job?.id) {
        setSelectedJobId(data.job.id);
        await loadJobBuilder(data.job.id);
      }
    } catch {
      toastError("Save failed");
    } finally {
      setFormBusy(false);
    }
  }

  function startNewJob() {
    creatingNewRef.current = true;
    setBuilder(emptyBuilder());
    setFields(
      presets.length
        ? presets.map((p, i) => ({
            field_key: p.field_key,
            label: p.label,
            field_type: p.field_type,
            required: p.required,
            sort_order: i,
            is_system: p.is_system,
          }))
        : [],
    );
    setSelectedJobId(0);
    setEditingKey(null);
    setShowAddField(false);
    setTab("builder");
  }

  return (
    <OptionalAdminShell>
      <div className={styles.page}>
        <header className={styles.topBar}>
          <div className={styles.topInner}>
            <p className={styles.eyebrow}>People · Hiring</p>
            <h1 className={styles.title}>Recruitment</h1>
            <p className={styles.subtitle}>
              Post builder, apply form, Best match, and Pending review (near
              threshold CVs for HR decision).
            </p>
          </div>
        </header>

        <div className={styles.inner}>
          <div className={styles.kpiRow}>
            <div className={styles.kpi}>
              <div className={styles.kpiLabel}>Open jobs</div>
              <div className={styles.kpiValue}>{summary.jobs_open}</div>
            </div>
            <div className={styles.kpi}>
              <div className={styles.kpiLabel}>Applications</div>
              <div className={styles.kpiValue}>{summary.applications}</div>
            </div>
            <div className={styles.kpi}>
              <div className={styles.kpiLabel}>Best match</div>
              <div className={styles.kpiValue}>{summary.best_match}</div>
            </div>
            <div className={styles.kpi}>
              <div className={styles.kpiLabel}>Pending review</div>
              <div className={styles.kpiValue}>
                {summary.pending_review || 0}
              </div>
            </div>
            <div className={styles.kpi}>
              <div className={styles.kpiLabel}>Discarded</div>
              <div className={styles.kpiValue}>{summary.discarded}</div>
            </div>
          </div>

          {error ? <p className={styles.error}>{error}</p> : null}

          {tab !== "builder" ? (
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <div>
                  <h2 className={styles.cardTitle}>Job posts</h2>
                  <p className={styles.muted}>
                    Click a job to see only that post&apos;s CVs below.
                  </p>
                </div>
                {canManage ? (
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    onClick={() => startNewJob()}
                  >
                    New job post
                  </button>
                ) : null}
              </div>
              {jobs.length ? (
                <div className={styles.jobPicker}>
                  {jobs.map((j) => {
                    const on = j.id === (primaryJob?.id || selectedJobId);
                    const open =
                      String(j.status || "").toLowerCase() === "open";
                    return (
                      <button
                        key={j.id}
                        type="button"
                        className={`${styles.jobPick}${on ? ` ${styles.jobPickOn}` : ""}`}
                        onClick={() => {
                          creatingNewRef.current = false;
                          setSelectedJobId(j.id);
                          setTab("all");
                        }}
                      >
                        <span className={styles.jobPickTitle}>{j.title}</span>
                        <span className={styles.jobPickMeta}>
                          {j.location} · {j.applications_total ?? 0} CVs
                        </span>
                        <span
                          className={`${styles.jobPickState}${
                            open ? ` ${styles.jobPickHiring}` : ` ${styles.jobPickPaused}`
                          }`}
                        >
                          {open ? "Hiring" : "Stop Hiring"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className={styles.muted}>No job posts yet.</p>
              )}
            </div>
          ) : null}

          {primaryJob && tab !== "builder" ? (
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <div>
                  <h2 className={styles.cardTitle}>{primaryJob.title}</h2>
                  <p className={styles.muted}>
                    {primaryJob.company} · {primaryJob.location} ·{" "}
                    {primaryJob.min_experience_years}+ years ·{" "}
                    {hiringOpen ? "Hiring" : "Stop Hiring"}
                  </p>
                </div>
                {canManage ? (
                  <div className={styles.applyBox}>
                    <button
                      type="button"
                      className={`${styles.btn} ${
                        hiringOpen ? styles.btnWarn : styles.btnPrimary
                      }`}
                      disabled={formBusy}
                      onClick={() => void toggleHiringState()}
                      title={
                        hiringOpen
                          ? "Stop hiring for this job"
                          : "Resume hiring and accept applications"
                      }
                    >
                      {hiringOpen ? "Stop Hiring" : "Hiring"}
                    </button>
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnDanger}`}
                      disabled={formBusy}
                      onClick={() => void deleteJobPost()}
                    >
                      Delete job post
                    </button>
                  </div>
                ) : null}
              </div>

              <p className={styles.muted} style={{ marginTop: 10 }}>
                <b>Share / LinkedIn</b> — website Careers open positions page.
                Candidate list se job choose karke apply karega.
              </p>
              <div className={styles.applyBox}>
                <input
                  className={styles.applyInput}
                  readOnly
                  value={careersHubUrl}
                  onFocus={(e) => e.currentTarget.select()}
                />
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  onClick={() =>
                    void copyText(
                      careersHubUrl,
                      "Open positions link copied",
                    )
                  }
                >
                  Copy open positions link
                </button>
                <a
                  className={`${styles.btn} ${styles.btnGhost}`}
                  href={careersHubUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open positions
                </a>
              </div>

              {canManage ? (
                <div className={styles.applyBox} style={{ marginTop: 10 }}>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnGhost}`}
                    onClick={() => {
                      creatingNewRef.current = false;
                      setTab("builder");
                      if (primaryJob) void loadJobBuilder(primaryJob.id);
                    }}
                  >
                    Edit in Post builder
                  </button>
                </div>
              ) : null}

              {canManage ? (
                <details style={{ marginTop: 12 }}>
                  <summary className={styles.muted}>
                    Optional Google Form (not for LinkedIn / WordPress)
                  </summary>
                  {googleApplyUrl ? (
                    <div className={styles.applyBox} style={{ marginTop: 8 }}>
                      <input
                        className={styles.applyInput}
                        readOnly
                        value={googleApplyUrl}
                        onFocus={(e) => e.currentTarget.select()}
                      />
                      <a
                        className={`${styles.btn} ${styles.btnGhost}`}
                        href={googleApplyUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open Google Form
                      </a>
                    </div>
                  ) : null}
                  <div className={styles.applyBox} style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnGhost}`}
                      disabled={formBusy}
                      onClick={() =>
                        void createGoogleForm(Boolean(googleApplyUrl))
                      }
                    >
                      {googleApplyUrl
                        ? "Refresh Google Form"
                        : "Generate Google Form"}
                    </button>
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnGhost}`}
                      disabled={formBusy || !googleApplyUrl || !hiringOpen}
                      onClick={() => void syncGoogleForm()}
                    >
                      Sync responses → HRM
                    </button>
                  </div>
                  {!googleConfigured ? (
                    <p className={styles.muted} style={{ marginTop: 8 }}>
                      Google API not configured
                      {googleError ? ` — ${googleError}` : ""}.
                    </p>
                  ) : null}
                </details>
              ) : null}
            </div>
          ) : null}

          <div className={styles.tabs}>
            {(
              [
                ["best_match", "Best match"],
                ["pending_review", "Pending review"],
                ["discarded", "Discarded"],
                ["all", "All applications"],
                ["job", "Job details"],
                ["builder", "Post builder"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`${styles.tab}${tab === id ? ` ${styles.tabOn}` : ""}`}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              className={`${styles.btn} ${styles.btnGhost}`}
              disabled={formBusy}
              onClick={() => {
                void (async () => {
                  if (canManage && selectedJobId > 0) {
                    setFormBusy(true);
                    try {
                      const res = await fetch("/api/recruitment", {
                        method: "POST",
                        headers: {
                          "Content-Type": "application/json",
                          ...viewerHeaders(),
                        },
                        body: JSON.stringify({
                          action: "rematch_job",
                          job_id: selectedJobId,
                          viewerId: viewerId() || undefined,
                        }),
                      });
                      const data = await res.json().catch(() => null);
                      if (data?.success) {
                        toastSuccess(
                          `Scores refreshed for ${data.rematched || 0} CV(s)`,
                        );
                      }
                    } catch {
                      /* still reload */
                    } finally {
                      setFormBusy(false);
                    }
                  }
                  await load();
                })();
              }}
              title="Re-score CVs for this job (threshold only changes Best/Pending/Discarded — not the Match % formula)"
            >
              Refresh
            </button>
          </div>

          {tab !== "job" && tab !== "builder" ? (
            <div className={styles.toolbar}>
              <input
                className={styles.search}
                placeholder={
                  primaryJob
                    ? `Search in “${primaryJob.title}”…`
                    : "Search name, email, phone, city…"
                }
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
          ) : null}

          {loading ? <div className={styles.empty}>Loading…</div> : null}

          {!loading && tab === "builder" && canManage ? (
            <div className={styles.builder}>
              <div className={styles.card}>
                <div className={styles.cardHead}>
                  <h2 className={styles.cardTitle}>
                    {builder.job_id ? "Edit job post" : "Create job post"}
                  </h2>
                  <div className={styles.applyBox}>
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnGhost}`}
                      onClick={() => {
                        creatingNewRef.current = false;
                        setTab("all");
                      }}
                      title="Back to Recruitment main page"
                    >
                      ← Back
                    </button>
                    {!builder.job_id ? (
                      <button
                        type="button"
                        className={`${styles.btn} ${styles.btnGhost}`}
                        onClick={() => {
                          setBuilder(softwareEngineerBuilderDraft());
                          setFields([]);
                          setSelectedJobId(0);
                          toastSuccess(
                            "Software Engineer JD filled — review & Save & create link",
                          );
                        }}
                      >
                        Fill Software Engineer JD
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnPrimary}`}
                      onClick={() => startNewJob()}
                      title="Blank form for a NEW listing (does not overwrite the selected job)"
                    >
                      New job post
                    </button>
                  </div>
                </div>
                {builder.job_id ? (
                  <p className={styles.muted} style={{ marginTop: 8 }}>
                    You are editing an existing post. Save updates this job only.
                    For another listing, click <b>New job post</b> first.
                  </p>
                ) : null}

                <div className={styles.formGrid}>
                  <label className={styles.label}>
                    Job title
                    <input
                      className={styles.input}
                      value={builder.title}
                      onChange={(e) =>
                        setBuilder((b) => ({ ...b, title: e.target.value }))
                      }
                    />
                  </label>
                  <label className={styles.label}>
                    Company
                    <input
                      className={styles.input}
                      value={builder.company}
                      onChange={(e) =>
                        setBuilder((b) => ({ ...b, company: e.target.value }))
                      }
                    />
                  </label>
                  <label className={styles.label}>
                    Department
                    <input
                      className={styles.input}
                      value={builder.department}
                      onChange={(e) =>
                        setBuilder((b) => ({
                          ...b,
                          department: e.target.value,
                        }))
                      }
                    />
                  </label>
                  <label className={styles.label}>
                    Location
                    <input
                      className={styles.input}
                      value={builder.location}
                      onChange={(e) => {
                        const location = e.target.value;
                        setBuilder((b) => ({
                          ...b,
                          location,
                          location_keywords: locationKeywordsFromAddress(location),
                        }));
                      }}
                      placeholder={DEFAULT_JOB_LOCATION}
                    />
                  </label>
                  <label className={styles.label}>
                    Employment type
                    <input
                      className={styles.input}
                      value={builder.employment_type}
                      onChange={(e) =>
                        setBuilder((b) => ({
                          ...b,
                          employment_type: e.target.value,
                        }))
                      }
                    />
                  </label>
                  <label className={styles.label}>
                    Min experience (years)
                    <input
                      className={styles.input}
                      type="number"
                      min={0}
                      value={builder.min_experience_years}
                      onChange={(e) =>
                        setBuilder((b) => ({
                          ...b,
                          min_experience_years: Number(e.target.value) || 0,
                        }))
                      }
                    />
                  </label>
                  <label className={styles.label}>
                    Resume match threshold (%)
                    <input
                      className={styles.input}
                      type="number"
                      min={1}
                      max={100}
                      value={builder.match_resume_threshold}
                      onChange={(e) =>
                        setBuilder((b) => ({
                          ...b,
                          match_resume_threshold: Number(e.target.value) || 80,
                        }))
                      }
                    />
                  </label>
                  <label className={styles.label}>
                    Brand tagline
                    <input
                      className={styles.input}
                      value={builder.brand_tagline}
                      onChange={(e) =>
                        setBuilder((b) => ({
                          ...b,
                          brand_tagline: e.target.value,
                        }))
                      }
                      placeholder="On-site · Lahore · Full-time"
                    />
                  </label>
                  <label className={styles.label}>
                    Cover image URL (optional)
                    <input
                      className={styles.input}
                      value={builder.cover_image_url}
                      onChange={(e) =>
                        setBuilder((b) => ({
                          ...b,
                          cover_image_url: e.target.value,
                        }))
                      }
                      placeholder="https://…"
                    />
                  </label>
                  <label className={styles.label} style={{ gridColumn: "1 / -1" }}>
                    Description
                    <textarea
                      className={styles.textarea}
                      rows={5}
                      value={builder.description}
                      onChange={(e) =>
                        setBuilder((b) => ({
                          ...b,
                          description: e.target.value,
                        }))
                      }
                    />
                  </label>
                  <label className={styles.label} style={{ gridColumn: "1 / -1" }}>
                    Requirements
                    <textarea
                      className={styles.textarea}
                      rows={4}
                      value={builder.requirements}
                      onChange={(e) =>
                        setBuilder((b) => ({
                          ...b,
                          requirements: e.target.value,
                        }))
                      }
                    />
                  </label>
                </div>
              </div>

              <div className={styles.card}>
                <div className={styles.cardHead}>
                  <div>
                    <h2 className={styles.cardTitle}>Form fields</h2>
                    <p className={styles.muted}>
                      Edit labels/types, toggle Required, or add new fields.
                      These appear on the public careers apply page.
                    </p>
                  </div>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    onClick={() => setShowAddField((v) => !v)}
                  >
                    {showAddField ? "Close add field" : "+ Add field"}
                  </button>
                </div>

                <div className={styles.presetRow}>
                  {presets.map((p) => (
                    <button
                      key={p.field_key}
                      type="button"
                      className={styles.chip}
                      onClick={() => addPreset(p)}
                      disabled={fields.some((f) => f.field_key === p.field_key)}
                    >
                      + {p.label}
                    </button>
                  ))}
                </div>

                {showAddField ? (
                  <div className={styles.addFieldPanel}>
                    <p className={styles.addFieldTitle}>Add new field</p>
                    <div className={styles.customAdd}>
                      <input
                        className={styles.input}
                        placeholder="Field label (e.g. LinkedIn profile)"
                        value={customLabel}
                        onChange={(e) => setCustomLabel(e.target.value)}
                      />
                      <select
                        className={styles.input}
                        value={customType}
                        onChange={(e) => setCustomType(e.target.value)}
                      >
                        <option value="short_text">Short text</option>
                        <option value="paragraph">Paragraph</option>
                        <option value="number">Number</option>
                        <option value="email">Email</option>
                        <option value="phone">Phone</option>
                        <option value="url">URL</option>
                        <option value="file">File upload</option>
                      </select>
                      <label className={styles.reqToggle}>
                        <input
                          type="checkbox"
                          checked={customRequired}
                          onChange={(e) => setCustomRequired(e.target.checked)}
                        />
                        Required
                      </label>
                      <button
                        type="button"
                        className={`${styles.btn} ${styles.btnPrimary}`}
                        onClick={() => addCustomField()}
                      >
                        Add field
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className={styles.fieldList}>
                  {fields.map((f, i) => (
                    <div key={f.field_key} className={styles.fieldRow}>
                      {editingKey === f.field_key ? (
                        <>
                          <div className={styles.editFieldGrid}>
                            <input
                              className={styles.input}
                              value={editDraft.label}
                              onChange={(e) =>
                                setEditDraft((d) => ({
                                  ...d,
                                  label: e.target.value,
                                }))
                              }
                              placeholder="Field label"
                            />
                            <select
                              className={styles.input}
                              value={editDraft.field_type}
                              onChange={(e) =>
                                setEditDraft((d) => ({
                                  ...d,
                                  field_type: e.target.value,
                                }))
                              }
                            >
                              <option value="short_text">Short text</option>
                              <option value="paragraph">Paragraph</option>
                              <option value="number">Number</option>
                              <option value="email">Email</option>
                              <option value="phone">Phone</option>
                              <option value="url">URL</option>
                              <option value="file">File upload</option>
                            </select>
                            <label className={styles.reqToggle}>
                              <input
                                type="checkbox"
                                checked={editDraft.required}
                                onChange={(e) =>
                                  setEditDraft((d) => ({
                                    ...d,
                                    required: e.target.checked,
                                  }))
                                }
                              />
                              Required
                            </label>
                          </div>
                          <div className={styles.fieldActions}>
                            <button
                              type="button"
                              className={`${styles.miniBtn} ${styles.miniBtnPrimary}`}
                              onClick={() => saveEditField()}
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              className={styles.miniBtn}
                              onClick={() => setEditingKey(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className={styles.fieldMeta}>
                            <b>{f.label}</b>
                            <span className={styles.muted}>
                              {f.field_type}
                              {f.is_system ? " · system" : " · custom"}
                            </span>
                          </div>
                          <label className={styles.reqToggle}>
                            <input
                              type="checkbox"
                              checked={f.required}
                              onChange={(e) =>
                                setFields((prev) =>
                                  prev.map((x, idx) =>
                                    idx === i
                                      ? { ...x, required: e.target.checked }
                                      : x,
                                  ),
                                )
                              }
                            />
                            Required
                          </label>
                          <div className={styles.fieldActions}>
                            <button
                              type="button"
                              className={styles.miniBtn}
                              onClick={() => startEditField(f)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className={styles.miniBtn}
                              onClick={() => moveField(i, -1)}
                            >
                              Up
                            </button>
                            <button
                              type="button"
                              className={styles.miniBtn}
                              onClick={() => moveField(i, 1)}
                            >
                              Down
                            </button>
                            <button
                              type="button"
                              className={styles.miniBtn}
                              onClick={() => {
                                if (editingKey === f.field_key) {
                                  setEditingKey(null);
                                }
                                setFields((prev) =>
                                  prev
                                    .filter((_, idx) => idx !== i)
                                    .map((x, idx) => ({
                                      ...x,
                                      sort_order: idx,
                                    })),
                                );
                              }}
                            >
                              Remove
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                  {fields.length === 0 ? (
                    <div className={styles.empty}>
                      No fields yet — use + Add field or presets above.
                    </div>
                  ) : null}
                </div>

                <div className={styles.applyBox} style={{ marginTop: 16 }}>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    disabled={formBusy}
                    onClick={() => void saveBuilder(false)}
                  >
                    {formBusy
                      ? "Saving…"
                      : builder.job_id
                        ? "Save & create link"
                        : "Save & create link"}
                  </button>
                  {builder.job_id ? (
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnGhost}`}
                      disabled={formBusy}
                      onClick={() => void saveBuilder(true)}
                      title="Always creates a separate new job (keeps the old listing)"
                    >
                      Save as new job
                    </button>
                  ) : null}
                  {builder.job_id ? (
                    <a
                      className={`${styles.btn} ${styles.btnGhost}`}
                      href={`/careers/apply/${primaryJob?.slug || ""}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Preview apply page
                    </a>
                  ) : null}
                  {builder.job_id ? (
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnDanger}`}
                      disabled={formBusy}
                      onClick={() => void deleteJobPost()}
                    >
                      Delete job post
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}

          {!loading && tab === "builder" && !canManage ? (
            <div className={styles.empty}>
              Post builder requires recruitment manage permission.
            </div>
          ) : null}

          {!loading && tab === "job" && primaryJob ? (
            <div className={styles.card}>
              <h2 className={styles.cardTitle}>Job description</h2>
              <div className={styles.jobBody}>
                {primaryJob.description}
                {"\n\n"}
                {primaryJob.requirements}
              </div>
            </div>
          ) : null}

          {!loading && tab !== "job" && tab !== "builder" ? (
            <div className={styles.card} style={{ padding: 0 }}>
              <div className={styles.tableWrap}>
                {filtered.length === 0 ? (
                  <div className={styles.empty}>
                    {primaryJob
                      ? `No applications for “${primaryJob.title}” in this view.`
                      : "Select a job post to see its CVs."}
                  </div>
                ) : (
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th>Candidate</th>
                        <th>Location</th>
                        <th>Exp</th>
                        <th>Match</th>
                        <th>About / Skills</th>
                        <th>Applied</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((a) => (
                        <tr key={a.id}>
                          <td>
                            <b>{a.full_name}</b>
                            <div className={styles.muted}>{a.email}</div>
                            <div className={styles.muted}>
                              {a.phone || "—"}
                              {a.current_title ? ` · ${a.current_title}` : ""}
                            </div>
                            {a.resume_title_snippet ? (
                              <div className={styles.muted}>
                                CV: {a.resume_title_snippet}
                              </div>
                            ) : null}
                            {a.resume_file_name ? (
                              <div className={styles.muted}>
                                {a.resume_file_name}
                              </div>
                            ) : null}
                          </td>
                          <td>
                            {a.location_text || a.city || "—"}
                            <div className={styles.muted}>{a.city || ""}</div>
                          </td>
                          <td>
                            {a.experience_years != null
                              ? `${a.experience_years} yrs`
                              : "—"}
                          </td>
                          <td>
                            <span
                              className={`${styles.badge} ${
                                a.match_status === "best_match"
                                  ? styles.badgeBest
                                  : a.match_status === "pending_review"
                                    ? styles.badgePending
                                    : styles.badgeDiscard
                              }`}
                            >
                              {a.match_status === "best_match"
                                ? "Best match"
                                : a.match_status === "pending_review"
                                  ? "Pending review"
                                  : "Discarded"}
                            </span>
                            <div className={styles.muted}>
                              <b>
                                Score{" "}
                                {a.resume_match_score != null
                                  ? a.resume_match_score
                                  : a.match_score}
                                %
                              </b>
                              {primaryJob?.match_resume_threshold != null
                                ? ` · Best needs ≥${primaryJob.match_resume_threshold}%`
                                : ""}
                              {a.resume_title_snippet
                                ? ` · CV title: ${a.resume_title_snippet}`
                                : ""}
                              {a.match_notes ? ` · ${a.match_notes}` : ""}
                            </div>
                          </td>
                          <td>
                            <div className={styles.overviewCell}>
                              {a.resume_about ? (
                                <div>{summarizeAbout(a.resume_about)}</div>
                              ) : (
                                <div className={styles.muted}>No About Me</div>
                              )}
                              {a.resume_skills ? (
                                <div className={styles.overviewSkills}>
                                  Skills: {summarizeSkills(a.resume_skills)}
                                </div>
                              ) : null}
                            </div>
                          </td>
                          <td className={styles.muted}>
                            {formatDateTimeInServerTz(a.created_at)}
                          </td>
                          <td>
                            <div className={styles.actions}>
                              {a.resume_url || a.resume_path ? (
                                <>
                                  <button
                                    type="button"
                                    className={styles.miniBtn}
                                    onClick={() => {
                                      try {
                                        openResumeInNewTab(a);
                                      } catch (err) {
                                        toastError(
                                          err instanceof Error
                                            ? err.message
                                            : "Resume open failed",
                                        );
                                      }
                                    }}
                                    title="Open CV in a new tab"
                                  >
                                    View
                                  </button>
                                  <button
                                    type="button"
                                    className={styles.miniBtn}
                                    onClick={() => {
                                      void downloadResumeFile(a).catch((err) =>
                                        toastError(
                                          err instanceof Error
                                            ? err.message
                                            : "Download failed",
                                        ),
                                      );
                                    }}
                                  >
                                    Download
                                  </button>
                                </>
                              ) : null}
                              {canManage && a.match_status !== "best_match" ? (
                                <button
                                  type="button"
                                  className={styles.miniBtn}
                                  disabled={busyId === a.id}
                                  onClick={() =>
                                    void setMatch(a.id, "best_match")
                                  }
                                >
                                  Best
                                </button>
                              ) : null}
                              {canManage && a.match_status !== "discarded" ? (
                                <button
                                  type="button"
                                  className={styles.miniBtn}
                                  disabled={busyId === a.id}
                                  onClick={() =>
                                    void setMatch(a.id, "discarded")
                                  }
                                >
                                  Discard
                                </button>
                              ) : null}
                              {!canManage &&
                              !(a.resume_url || a.resume_path) ? (
                                <span className={styles.muted}>—</span>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </OptionalAdminShell>
  );
}
