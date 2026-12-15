"use client";

import React, { Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import {
  CAREERS_EMBED_ROOT_CSS,
  careersPath,
  isCareersEmbed,
} from "@/lib/careers-embed";
import styles from "./apply.module.css";

type PublicJob = {
  id: number;
  slug: string;
  title: string;
  company: string;
  department?: string | null;
  location: string;
  employment_type: string;
  min_experience_years: number;
  description?: string | null;
  requirements?: string | null;
  cover_image_url?: string | null;
  brand_tagline?: string | null;
};

type FormField = {
  field_key: string;
  label: string;
  field_type: string;
  required: boolean;
  sort_order: number;
  is_system: boolean;
};

function PublicApplyInner() {
  const params = useParams();
  const searchParams = useSearchParams();
  const embed = isCareersEmbed(searchParams);
  const slug = String(params?.slug || "").trim();
  const [job, setJob] = useState<PublicJob | null>(null);
  const [fields, setFields] = useState<FormField[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [closed, setClosed] = useState(false);
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [resume, setResume] = useState<File | null>(null);
  const successRef = useRef<HTMLParagraphElement | null>(null);

  /** After submit, jump to the thank-you line at the top (iframe + page). */
  function scrollSuccessIntoView() {
    const goTop = () => {
      try {
        window.scrollTo({ top: 0, left: 0, behavior: "auto" });
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
      } catch {
        /* ignore */
      }
      try {
        window.parent?.postMessage(
          { type: "hrm-careers-scroll-top" },
          "*",
        );
      } catch {
        /* cross-origin parent — WP snippet listens if installed */
      }
      successRef.current?.scrollIntoView({
        behavior: "auto",
        block: "start",
      });
    };
    goTop();
    requestAnimationFrame(goTop);
    window.setTimeout(goTop, 50);
    window.setTimeout(goTop, 200);
  }

  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError("");
      setClosed(false);
      try {
        const res = await fetch(
          `/api/recruitment/apply?slug=${encodeURIComponent(slug)}`,
          { cache: "no-store" },
        );
        const data = await res.json();
        if (cancelled) return;
        if (!data.success) {
          if (data.closed && data.job) {
            setClosed(true);
            setJob(data.job);
            setError("");
            setFields([]);
            return;
          }
          setError(data.error || "Job not found");
          setJob(null);
          setFields([]);
          return;
        }
        setJob(data.job);
        const fl: FormField[] = Array.isArray(data.fields) ? data.fields : [];
        setFields(fl);
        const init: Record<string, string> = {};
        for (const f of fl) {
          if (f.field_type !== "file") init[f.field_key] = "";
        }
        setValues(init);
      } catch {
        if (!cancelled) setError("Could not load job");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [slug]);

  const sortedFields = useMemo(
    () => [...fields].sort((a, b) => a.sort_order - b.sort_order),
    [fields],
  );

  const coverStyle = useMemo(() => {
    if (job?.cover_image_url) {
      return {
        backgroundImage: `linear-gradient(135deg, rgba(11,31,46,0.88), rgba(15,95,107,0.82)), url(${job.cover_image_url})`,
        backgroundSize: "cover",
        backgroundPosition: "center",
      } as React.CSSProperties;
    }
    return undefined;
  }, [job?.cover_image_url]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!job || busy) return;
    setBusy(true);
    setError("");
    setDone("");
    try {
      const fd = new FormData();
      fd.set("slug", job.slug);
      for (const f of sortedFields) {
        if (f.field_type === "file") continue;
        fd.set(f.field_key, values[f.field_key] || "");
      }
      // Back-compat keys for older parsers
      if (values.full_name) fd.set("full_name", values.full_name);
      if (values.email) fd.set("email", values.email);
      if (resume) {
        fd.set("resume", resume);
        const resumeKey =
          sortedFields.find((f) => f.field_type === "file")?.field_key ||
          "resume";
        fd.set(resumeKey, resume);
      }
      const res = await fetch("/api/recruitment/apply", {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!data.success) {
        setError(data.error || "Submit failed");
        return;
      }
      setDone(
        data.message || "Application received. Thank you for applying.",
      );
      const cleared: Record<string, string> = {};
      for (const f of sortedFields) {
        if (f.field_type !== "file") cleared[f.field_key] = "";
      }
      setValues(cleared);
      setResume(null);
      scrollSuccessIntoView();
    } catch {
      setError("Network error — try again");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!done) return;
    scrollSuccessIntoView();
  }, [done]);

  function renderInput(f: FormField) {
    if (f.field_type === "file") {
      return (
        <div className={styles.fileBox}>
          <strong>Upload CV / Resume (PDF preferred)</strong>
          <span>
            {resume
              ? `Selected: ${resume.name}`
              : "Max 8MB · PDF, DOC, or DOCX"}
          </span>
          <input
            type="file"
            accept=".pdf,.doc,.docx,application/pdf"
            required={f.required}
            onChange={(e) => setResume(e.target.files?.[0] || null)}
          />
        </div>
      );
    }
    if (f.field_type === "paragraph") {
      return (
        <textarea
          className={styles.textarea}
          rows={4}
          required={f.required}
          value={values[f.field_key] || ""}
          onChange={(e) =>
            setValues((v) => ({ ...v, [f.field_key]: e.target.value }))
          }
        />
      );
    }
    const type =
      f.field_type === "email"
        ? "email"
        : f.field_type === "number"
          ? "number"
          : f.field_type === "url"
            ? "url"
            : f.field_type === "phone"
              ? "tel"
              : "text";
    return (
      <input
        className={styles.input}
        type={type}
        required={f.required}
        min={f.field_type === "number" ? 0 : undefined}
        step={f.field_type === "number" ? 0.5 : undefined}
        value={values[f.field_key] || ""}
        onChange={(e) =>
          setValues((v) => ({ ...v, [f.field_key]: e.target.value }))
        }
      />
    );
  }

  return (
    <div className={`${styles.page}${embed ? ` ${styles.embed}` : ""}`}>
      {embed ? (
        <style dangerouslySetInnerHTML={{ __html: CAREERS_EMBED_ROOT_CSS }} />
      ) : null}
      {!embed ? (
        <div className={styles.hero} style={coverStyle}>
          <div className={styles.heroInner}>
            <Link
              href={careersPath("/careers", embed)}
              className={styles.backLink}
            >
              <span className={styles.backArrow} aria-hidden>
                ←
              </span>
              Back to Careers
            </Link>
            <div className={styles.brandRow}>
              <div className={styles.logoWrap}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  className={styles.logo}
                  src="/interact-globe-logo.png"
                  alt={job?.company || "Interact Global"}
                  width={54}
                  height={54}
                  draggable={false}
                />
              </div>
              <div className={styles.brandText}>
                <p className={styles.eyebrow}>Careers</p>
                <h1 className={styles.brand}>
                  {job?.company || "Interact Global"}
                </h1>
              </div>
            </div>
            <p className={styles.tagline}>
              {job?.brand_tagline ||
                "Apply online — your details go to our hiring team."}
            </p>
          </div>
        </div>
      ) : (
        <div className={styles.embedBar}>
          <Link
            href={careersPath("/careers", embed)}
            className={styles.embedBack}
          >
            ← Back to open positions
          </Link>
        </div>
      )}

      <div className={styles.shell}>
        {loading ? <p className={styles.muted}>Loading role…</p> : null}
        {error ? <p className={styles.error}>{error}</p> : null}
        {done ? (
          <p ref={successRef} className={styles.success} role="status">
            {done}
          </p>
        ) : null}

        {closed && job ? (
          <div className={styles.closedCard}>
            <p className={styles.closedEyebrow}>Hiring</p>
            <h2 className={styles.closedTitle}>Job Closed</h2>
            <p className={styles.closedRole}>{job.title}</p>
            <p className={styles.closedBody}>
              This position is no longer accepting applications. Thank you for
              your interest
              {job.company ? ` in ${job.company}` : ""}.
            </p>
            {job.location ? (
              <p className={styles.closedMeta}>{job.location}</p>
            ) : null}
          </div>
        ) : null}

        {job && !done && !closed ? (
          <div className={styles.grid}>
            <section className={styles.jobCard}>
              <h2 className={styles.jobTitle}>{job.title}</h2>
              <p className={styles.meta}>
                {job.company}
                {job.department ? ` · ${job.department}` : ""}
              </p>
              <div className={styles.chips}>
                <span className={styles.chip}>{job.location}</span>
                <span className={styles.chip}>
                  {job.min_experience_years}+ years
                </span>
                <span className={styles.chip}>{job.employment_type}</span>
              </div>
              {job.description ? (
                <>
                  <p className={styles.sectionLabel}>About the role</p>
                  <div className={styles.body}>
                    {job.description
                      .split(/\n+/)
                      .map((line) => line.trim())
                      .filter(Boolean)
                      .map((line, i) => (
                        <p key={i}>{line}</p>
                      ))}
                  </div>
                </>
              ) : null}
              {job.requirements ? (
                <>
                  <p className={styles.sectionLabel}>Requirements</p>
                  <div className={styles.body}>
                    {job.requirements
                      .split(/\n+/)
                      .map((line) => line.trim())
                      .filter(Boolean)
                      .map((line, i) => (
                        <p key={`r-${i}`}>{line}</p>
                      ))}
                  </div>
                </>
              ) : null}
            </section>

            <form className={styles.formCard} onSubmit={(e) => void submit(e)}>
              <h3 className={styles.formTitle}>Application</h3>
              {sortedFields.map((f) => (
                <label key={f.field_key} className={styles.label}>
                  {f.label}
                  {f.required ? " *" : ""}
                  {renderInput(f)}
                </label>
              ))}
              <button type="submit" className={styles.submit} disabled={busy}>
                {busy ? "Submitting…" : "Submit application"}
              </button>
            </form>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default function PublicApplyPage() {
  return (
    <Suspense
      fallback={
        <div className={styles.page}>
          <div className={styles.shell}>
            <p className={styles.muted}>Loading role…</p>
          </div>
        </div>
      }
    >
      <PublicApplyInner />
    </Suspense>
  );
}
