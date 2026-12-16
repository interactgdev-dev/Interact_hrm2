import "server-only";
import path from "path";
import fs from "fs/promises";
import { randomUUID } from "crypto";
import {
  createApplication,
  createJobOpening,
  ensureJobFormFields,
  getApplicationByExternal,
  getJobBySlug,
  listJobOpenings,
  scoreApplicationMatch,
  type JobOpening,
} from "@/lib/recruitment";
import { extractTextFromResumeBuffer } from "@/lib/resume-match";

const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads", "recruitment");

type CloudApp = {
  id: string;
  external_id: string;
  full_name: string;
  email: string;
  phone?: string;
  position?: string;
  job_slug?: string;
  answers?: Record<string, string>;
  /** legacy inbox keys */
  cnic?: string;
  experience?: string;
  notice?: string;
  linkedin?: string;
  portfolio?: string;
  resume_name?: string | null;
  resume_download_path?: string | null;
};

function pullEnabled(): boolean {
  const v = String(process.env.VERCEL_CAREERS_PULL_ENABLED || "true").trim();
  return v !== "0" && v.toLowerCase() !== "false";
}

function pullBase(): string {
  return String(process.env.VERCEL_CAREERS_PULL_URL || "")
    .trim()
    .replace(/\/$/, "");
}

function pullKey(): string {
  return String(process.env.VERCEL_CAREERS_PULL_KEY || "").trim();
}

function parseExperienceYears(raw: string | undefined): number | null {
  const s = String(raw || "").toLowerCase();
  if (!s) return null;
  if (s.includes("5+")) return 5;
  if (s.includes("3-5") || s.includes("3–5")) return 4;
  if (s.includes("1-3") || s.includes("1–3")) return 2;
  if (s.includes("0-1") || s.includes("0–1")) return 1;
  const n = Number(s.replace(/[^\d.]/g, ""));
  return Number.isFinite(n) ? n : null;
}

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

async function resolveJobForApp(app: CloudApp): Promise<JobOpening> {
  const slug = String(app.job_slug || "").trim();
  if (slug && slug !== "website-careers-inbox") {
    const bySlug = await getJobBySlug(slug);
    if (bySlug && String(bySlug.status || "") === "open") {
      await ensureJobFormFields(bySlug.id);
      return bySlug;
    }
  }

  const position = String(app.position || "");
  const open = await listJobOpenings({ status: "open" });
  const p = norm(position);
  if (p) {
    let best: JobOpening | null = null;
    let bestScore = 0;
    for (const j of open) {
      const title = norm(String(j.title || ""));
      const dept = norm(String(j.department || ""));
      let score = 0;
      if (title === p || dept === p) score = 100;
      else if (title.includes(p) || p.includes(title)) score = 80;
      else {
        const tokens = p.split(" ").filter((t) => t.length > 2);
        const hits = tokens.filter((t) => title.includes(t) || dept.includes(t));
        score = hits.length * 15;
      }
      if (score > bestScore) {
        bestScore = score;
        best = j;
      }
    }
    if (best && bestScore >= 30) return best;
  }

  const inboxSlug = "website-careers-inbox";
  let inbox = await getJobBySlug(inboxSlug);
  if (!inbox) {
    await createJobOpening({
      slug: inboxSlug,
      title: "Website Careers Applications",
      department: "Careers",
      company: "Interact Global",
      location: "Lahore",
      location_keywords: "lahore",
      employment_type: "Full-time",
      min_experience_years: 0,
      description:
        "Inbox for public Vercel / website career applications.",
      requirements: "",
      status: "open",
      brand_tagline: "Website form inbox",
      match_resume_threshold: 80,
    });
    inbox = await getJobBySlug(inboxSlug);
  }
  if (!inbox) throw new Error("Could not create website-careers-inbox job");
  await ensureJobFormFields(inbox.id);
  return inbox;
}

async function fetchJson<T>(pathname: string, init?: RequestInit): Promise<T> {
  const key = pullKey();
  const base = pullBase();
  if (!key || !base) throw new Error("VERCEL_CAREERS_PULL_URL/KEY not set");
  const url = `${base}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      Accept: "application/json",
      "X-IG-HRM-Key": key,
      ...(init?.headers || {}),
    },
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Vercel careers ${res.status}: ${text.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

async function downloadResume(
  app: CloudApp,
): Promise<{ buffer: Buffer; fileName: string; ext: string } | null> {
  if (!app.resume_download_path) return null;
  const key = pullKey();
  const res = await fetch(app.resume_download_path, {
    headers: { "X-IG-HRM-Key": key },
    cache: "no-store",
  });
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) return null;
  const name = app.resume_name || "resume.pdf";
  const ext = path.extname(name).toLowerCase() || ".pdf";
  return { buffer: buf, fileName: name, ext };
}

export async function syncVercelCareersApplications(): Promise<{
  imported: number;
  skipped: number;
  deleted: number;
  error?: string;
}> {
  if (!pullEnabled()) {
    return { imported: 0, skipped: 0, deleted: 0, error: "pull disabled" };
  }
  if (!pullBase() || !pullKey()) {
    return {
      imported: 0,
      skipped: 0,
      deleted: 0,
      error: "VERCEL_CAREERS_PULL_URL/KEY missing",
    };
  }
  try {
    const list = await fetchJson<{ applications?: CloudApp[] }>(
      "/api/inbox?limit=20",
    );
    const apps = Array.isArray(list.applications) ? list.applications : [];
    if (!apps.length) return { imported: 0, skipped: 0, deleted: 0 };

    let imported = 0;
    let skipped = 0;
    const ackIds: string[] = [];
    await fs.mkdir(UPLOAD_DIR, { recursive: true });

    for (const app of apps) {
      const externalId = String(app.external_id || "").trim();
      if (!externalId || !app.email || !app.full_name) {
        skipped += 1;
        if (app.id) ackIds.push(app.id);
        continue;
      }
      const job = await resolveJobForApp(app);
      const existing = await getApplicationByExternal(job.id, externalId);
      if (existing) {
        skipped += 1;
        ackIds.push(app.id);
        continue;
      }

      let resume_file_name: string | null = null;
      let resume_path: string | null = null;
      let resume_size: number | null = null;
      let resumeText = "";
      const file = await downloadResume(app);
      if (file) {
        const uniqueName = `vc-${randomUUID()}${file.ext}`;
        const abs = path.join(UPLOAD_DIR, uniqueName);
        await fs.writeFile(abs, file.buffer);
        resume_file_name = file.fileName;
        resume_path = `/uploads/recruitment/${uniqueName}`;
        resume_size = file.buffer.length;
        try {
          resumeText = await extractTextFromResumeBuffer(file.buffer, file.ext);
        } catch {
          resumeText = "";
        }
      }

      const answers: Record<string, string> = {
        ...(app.answers || {}),
      };
      if (app.phone && !answers.phone) answers.phone = app.phone;
      if (app.experience && !answers.experience_years) {
        answers.experience_years = app.experience;
      }
      if (app.cnic) answers.cnic = app.cnic;
      if (app.notice) answers.notice = app.notice;
      if (app.linkedin) answers.linkedin = app.linkedin;
      if (app.portfolio) answers.portfolio = app.portfolio;

      const experienceYears = parseExperienceYears(
        answers.experience_years || answers.experience || app.experience,
      );
      const city = answers.city || "Lahore";
      const locationText = answers.location_text || city;
      // Do NOT fall back to app.position (applied job) — that circularly
      // makes every applicant look like a title match for the role.
      const currentTitle = answers.current_title || null;
      const coverNote =
        answers.cover_note ||
        [
          app.position ? `Position: ${app.position}` : "",
          answers.notice ? `Notice: ${answers.notice}` : "",
          answers.cnic ? `CNIC: ${answers.cnic}` : "",
          answers.linkedin ? `LinkedIn: ${answers.linkedin}` : "",
          answers.portfolio ? `Portfolio: ${answers.portfolio}` : "",
        ]
          .filter(Boolean)
          .join("\n") || null;

      const match = scoreApplicationMatch({
        locationText,
        city,
        experienceYears,
        jobLocation: job.location,
        locationKeywords: job.location_keywords,
        minExperienceYears: Number(job.min_experience_years) || 0,
        jobTitle: job.title,
        jobDescription: job.description,
        jobRequirements: job.requirements,
        resumeText,
        candidateTitle: currentTitle || "",
        coverNote: coverNote || "",
        resumeThreshold: Number(job.match_resume_threshold) || 80,
      });

      await createApplication({
        job_id: job.id,
        full_name: app.full_name,
        email: app.email,
        phone: answers.phone || app.phone || null,
        city,
        location_text: locationText,
        experience_years: experienceYears,
        current_title: currentTitle,
        cover_note: coverNote,
        answers_json: JSON.stringify({
          source: "vercel_careers",
          position: app.position,
          cloud_id: app.id,
          ...answers,
        }),
        resume_file_name,
        resume_path,
        resume_size,
        external_response_id: externalId,
        match_status: match.match_status,
        match_score: match.match_score,
        resume_match_score: match.resume_match_score,
        resume_title_snippet: match.resume_title_snippet,
        resume_about: match.resume_about,
        resume_skills: match.resume_skills,
        match_highlight: match.match_highlight,
        match_notes: match.match_notes,
        source: "vercel_careers",
      });

      imported += 1;
      ackIds.push(app.id);
    }

    let deleted = 0;
    if (ackIds.length) {
      const ack = await fetchJson<{ deleted?: number }>("/api/inbox/ack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: ackIds }),
      });
      deleted = Number(ack.deleted || 0);
    }
    return { imported, skipped, deleted };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { imported: 0, skipped: 0, deleted: 0, error: msg };
  }
}
