"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  CAREERS_EMBED_ROOT_CSS,
  careersPath,
  isCareersEmbed,
} from "@/lib/careers-embed";
import styles from "./careers.module.css";

type PublicJob = {
  id: number;
  slug: string;
  title: string;
  company: string;
  department?: string | null;
  location: string;
  employment_type?: string;
  min_experience_years: number;
  brand_tagline?: string | null;
  description?: string | null;
};

function CareersHubInner() {
  const searchParams = useSearchParams();
  const embed = isCareersEmbed(searchParams);
  const deepJob = String(
    searchParams?.get("job") || searchParams?.get("role") || "",
  ).trim();
  const [jobs, setJobs] = useState<PublicJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!deepJob) return;
    // WP ?role=slug → iframe ?job=slug → open that apply form
    const href = careersPath(
      `/careers/apply/${encodeURIComponent(deepJob)}`,
      embed,
    );
    window.location.replace(href);
  }, [deepJob, embed]);

  useEffect(() => {
    if (deepJob) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError("");
      try {
        const res = await fetch("/api/recruitment/apply?list=open", {
          cache: "no-store",
        });
        const data = await res.json();
        if (cancelled) return;
        if (!data.success) {
          setError(data.error || "Could not load open roles");
          setJobs([]);
          return;
        }
        setJobs(Array.isArray(data.jobs) ? data.jobs : []);
      } catch {
        if (!cancelled) setError("Could not load open roles");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [deepJob]);

  const company = jobs[0]?.company || "Interact Global";

  return (
    <div className={`${styles.page}${embed ? ` ${styles.embed}` : ""}`}>
      {embed ? (
        <style dangerouslySetInnerHTML={{ __html: CAREERS_EMBED_ROOT_CSS }} />
      ) : null}
      {/* WP site already has brand header — hide HRM hero in iframe embed */}
      {!embed ? (
        <div className={styles.hero}>
          <div className={styles.heroInner}>
            <div className={styles.brandRow}>
              <div className={styles.logoWrap}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  className={styles.logo}
                  src="/interact-globe-logo.png"
                  alt={company}
                  width={58}
                  height={58}
                  draggable={false}
                />
              </div>
              <div className={styles.brandText}>
                <p className={styles.eyebrow}>Careers</p>
                <h1 className={styles.brand}>{company}</h1>
              </div>
            </div>
            <p className={styles.tagline}>
              Open roles — pick a position, fill the form, and submit your CV.
              New job posts appear here when hiring is open.
            </p>
          </div>
        </div>
      ) : (
        <div className={styles.embedIntro}>
          <h1 className={styles.embedTitle}>Open positions</h1>
          <p className={styles.embedHint}>
            Pick a role, fill the form, and submit your CV.
          </p>
        </div>
      )}

      <div className={styles.shell}>
        {loading ? <p className={styles.muted}>Loading open roles…</p> : null}
        {error ? <p className={styles.error}>{error}</p> : null}
        {!loading && !error && !jobs.length ? (
          <p className={styles.empty}>
            No open positions right now. Please check back soon.
          </p>
        ) : null}

        {!loading && jobs.length ? (
          <div className={styles.list}>
            {jobs.map((j) => (
              <Link
                key={j.id}
                href={careersPath(
                  `/careers/apply/${encodeURIComponent(j.slug)}`,
                  embed,
                )}
                className={styles.card}
              >
                <h2 className={styles.cardTitle}>{j.title}</h2>
                <p className={styles.meta}>
                  {j.company}
                  {j.department ? ` · ${j.department}` : ""}
                  {j.brand_tagline ? ` · ${j.brand_tagline}` : ""}
                </p>
                <div className={styles.chips}>
                  {j.location ? (
                    <span className={styles.chip}>{j.location}</span>
                  ) : null}
                  <span className={styles.chip}>
                    {j.min_experience_years}+ years
                  </span>
                  {j.employment_type ? (
                    <span className={styles.chip}>{j.employment_type}</span>
                  ) : null}
                </div>
                {j.description ? (
                  <p className={styles.blurb}>
                    {j.description}
                    {j.description.length >= 280 ? "…" : ""}
                  </p>
                ) : null}
                <p className={styles.cta}>Apply now →</p>
              </Link>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default function CareersHubPage() {
  return (
    <Suspense
      fallback={
        <div className={styles.page}>
          <div className={styles.shell}>
            <p className={styles.muted}>Loading open roles…</p>
          </div>
        </div>
      }
    >
      <CareersHubInner />
    </Suspense>
  );
}
