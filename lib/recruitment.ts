import crypto from "crypto";
import { getDbDriver, pool, query } from "@/lib/db";
import { getEmployeeAccessPayload } from "@/lib/access-control/store";
import { permissionSetHas } from "@/lib/access-control/permission-scope";
import {
  defaultFieldsForNewJob,
  type JobFormField,
} from "@/lib/recruitment-fields";
import {
  buildMatchHighlight,
  extractAboutAndSkills,
  extractLocationEvidenceFromResume,
  rolesConflict,
  scoreResumeAgainstJob,
} from "@/lib/resume-match";
import {
  jobLooksLikeLahore,
  lahoreJobLocationHit,
} from "@/lib/recruitment-location";

export const RECRUITMENT_VIEW_PERM = "people.recruitment.view";
export const RECRUITMENT_MANAGE_PERM = "people.recruitment.manage";

export type JobOpening = {
  id: number;
  slug: string;
  title: string;
  department: string | null;
  company: string;
  location: string;
  location_keywords: string | null;
  employment_type: string;
  min_experience_years: number;
  description: string | null;
  requirements: string | null;
  status: string;
  apply_token: string;
  google_form_id?: string | null;
  google_form_url?: string | null;
  google_form_edit_url?: string | null;
  google_last_sync_at?: string | null;
  cover_image_url?: string | null;
  brand_tagline?: string | null;
  match_resume_threshold?: number | null;
  form_fields_version?: number | null;
  applications_total?: number;
  applications_best?: number;
  applications_discarded?: number;
};

export type JobApplication = {
  id: number;
  job_id: number;
  full_name: string;
  email: string;
  phone: string | null;
  city: string | null;
  location_text: string | null;
  experience_years: number | null;
  current_title: string | null;
  cover_note: string | null;
  answers_json?: string | null;
  resume_file_name: string | null;
  resume_path: string | null;
  resume_size: number | null;
  resume_url?: string | null;
  external_response_id?: string | null;
  match_status: string;
  match_score: number;
  resume_match_score?: number | null;
  resume_title_snippet?: string | null;
  resume_about?: string | null;
  resume_skills?: string | null;
  match_highlight?: string | null;
  match_notes: string | null;
  source: string;
  created_at?: string;
  job_title?: string;
  job_slug?: string;
  job_location?: string;
};

export async function viewerRecruitmentAccess(
  viewerId: string,
  opts?: { isAdminPortal?: boolean },
): Promise<{
  ok: boolean;
  canView: boolean;
  canManage: boolean;
  error?: string;
}> {
  if (opts?.isAdminPortal) {
    return { ok: true, canView: true, canManage: true };
  }
  if (!viewerId || !/^\d+$/.test(viewerId)) {
    return {
      ok: false,
      canView: false,
      canManage: false,
      error: "viewerId required",
    };
  }
  try {
    const access = await getEmployeeAccessPayload(viewerId);
    const perms = new Set(access.permissions || []);
    const canManage = permissionSetHas(perms, RECRUITMENT_MANAGE_PERM);
    const canView =
      canManage || permissionSetHas(perms, RECRUITMENT_VIEW_PERM);
    if (!canView) {
      return {
        ok: false,
        canView: false,
        canManage: false,
        error: "Recruitment permission required",
      };
    }
    return { ok: true, canView: true, canManage };
  } catch {
    return {
      ok: false,
      canView: false,
      canManage: false,
      error: "Access check failed",
    };
  }
}

function newToken() {
  return crypto.randomBytes(16).toString("hex");
}

export function scoreApplicationMatch(input: {
  locationText: string;
  city: string;
  experienceYears: number | null;
  jobLocation: string;
  locationKeywords: string | null;
  minExperienceYears: number;
  jobTitle: string;
  jobDescription?: string | null;
  jobRequirements?: string | null;
  resumeText?: string | null;
  candidateTitle?: string | null;
  coverNote?: string | null;
  resumeThreshold?: number | null;
}): {
  match_status: "best_match" | "pending_review" | "discarded";
  match_score: number;
  match_notes: string;
  resume_match_score: number;
  resume_title_snippet: string;
  resume_about: string;
  resume_skills: string;
  match_highlight: string;
} {
  // Location rules for Lahore jobs:
  // 1) Any Lahore city / Lahore area / local street with City=Lahore passes.
  // 2) Another city (Karachi, Kasur, Islamabad, …) is rejected.
  // 3) Form Current Address still wins over City when that address names another city.
  // 4) If form address is empty, use CV current address.
  const loc = String(input.locationText || "").trim();
  const city = String(input.city || "").trim();
  const formHay = (loc || city).toLowerCase();
  const formSource = loc
    ? "form_current_address"
    : city
      ? "form_city"
      : "none";

  const resumeLoc = extractLocationEvidenceFromResume(
    String(input.resumeText || ""),
  );
  const keywords = String(input.locationKeywords || input.jobLocation || "")
    .split(/[,|;/]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const keywordHit = (hay: string) =>
    Boolean(hay) && keywords.some((k) => k.length >= 3 && hay.includes(k));

  const lahoreJob = jobLooksLikeLahore(
    String(input.jobLocation || ""),
    input.locationKeywords,
  );
  const locationOk = (hay: string) => {
    if (!lahoreJob) return keywordHit(hay);
    return lahoreJobLocationHit({
      address: loc || hay,
      city,
      jobKeywordsHit: keywordHit(hay) || keywordHit(city.toLowerCase()),
    });
  };

  let locationHit = false;
  let locationNote = "Location did not match job requirement";
  if (formHay) {
    if (locationOk(formHay)) {
      locationHit = true;
      locationNote =
        formSource === "form_current_address"
          ? "Location matched (Current Address on form)"
          : "Location matched (City on form)";
    } else {
      locationHit = false;
      locationNote = `Location rejected — form says “${(loc || city).slice(0, 80)}” (not job area)`;
    }
  } else if (resumeLoc.hay) {
    const cvOk = lahoreJob
      ? lahoreJobLocationHit({
          address: resumeLoc.hay,
          city,
          jobKeywordsHit: keywordHit(resumeLoc.hay),
        })
      : keywordHit(resumeLoc.hay);
    if (cvOk) {
      locationHit = true;
      locationNote =
        resumeLoc.mode === "current"
          ? "Location matched via current address on CV"
          : "Location matched via address on CV";
    } else {
      locationHit = false;
      locationNote = `Location rejected — CV current address not in job area`;
    }
  } else {
    locationHit = false;
    locationNote = "Location rejected — no Current Address on form or CV";
  }

  const expOk =
    input.experienceYears == null
      ? false
      : Number(input.experienceYears) >= Number(input.minExperienceYears || 0);

  const resume = scoreResumeAgainstJob({
    resumeText: String(input.resumeText || ""),
    jobTitle: input.jobTitle,
    jobDescription: input.jobDescription,
    jobRequirements: input.jobRequirements,
    candidateTitle: input.candidateTitle,
    coverNote: input.coverNote,
  });
  const threshold = Math.min(
    100,
    Math.max(1, Number(input.resumeThreshold) || 80),
  );
  const resumeOk = resume.resume_score >= threshold;

  const notes: string[] = [];
  if (resume.title_snippet) {
    notes.push(`CV title: ${resume.title_snippet}`);
  }
  // Overall score = resume similarity % (threshold does not change the number).
  const score = resume.resume_score;
  notes.push(`need ≥${threshold}% for Best`);
  if (!String(input.resumeText || "").trim()) {
    notes.push(
      "CV text could not be read — score from form title only (re-upload or Refresh after fix)",
    );
  }
  if (locationHit) {
    notes.push(locationNote);
  } else {
    notes.push(locationNote);
  }
  if (expOk) {
    notes.push(`Experience OK (≥ ${input.minExperienceYears} yrs)`);
  } else if (input.experienceYears != null) {
    notes.push(
      `Experience below requirement (${input.experienceYears} < ${input.minExperienceYears})`,
    );
  } else {
    notes.push("Experience not provided");
  }

  // Best = score ≥ threshold + location OK + experience OK + role family OK.
  // Pending = location OK but below Best (score/exp soft miss).
  // Discard = location fail OR score < 50 OR hard role mismatch (e.g. Developer vs BDE).
  const DISCARD_FLOOR = 50;
  const cvRoleLine =
    resume.title_snippet || String(input.candidateTitle || "").trim();
  const roleMismatch = rolesConflict(String(input.jobTitle || ""), cvRoleLine);
  if (roleMismatch) {
    notes.push(
      `Role mismatch — CV “${cvRoleLine.slice(0, 80)}” vs job “${String(input.jobTitle || "").slice(0, 80)}”`,
    );
  }

  let match_status: "best_match" | "pending_review" | "discarded";
  if (!locationHit) {
    match_status = "discarded";
    notes.push("Rejected — wrong location");
  } else if (roleMismatch) {
    match_status = "discarded";
    notes.push("Rejected — CV role does not match this job");
  } else if (resumeOk && expOk) {
    match_status = "best_match";
  } else if (resumeOk && !expOk) {
    match_status = "pending_review";
    notes.push("Pending — resume OK but experience below requirement");
  } else if (resume.resume_score >= DISCARD_FLOOR) {
    match_status = "pending_review";
    notes.push(
      `Pending review (${resume.resume_score}% · Best needs ≥${threshold}%)`,
    );
  } else {
    match_status = "discarded";
    notes.push(`Rejected — score ${resume.resume_score}% below 50%`);
  }
  const overview = extractAboutAndSkills(String(input.resumeText || ""));
  const match_highlight = buildMatchHighlight({
    matchStatus: match_status === "best_match" ? "best_match" : "discarded",
    resumeScore: resume.resume_score,
    threshold,
    locationHit,
    titleSnippet: resume.title_snippet,
    skills: overview.skills,
    jobTitle: input.jobTitle,
  });
  return {
    match_status,
    match_score: Math.min(100, score),
    match_notes: notes.join("; "),
    resume_match_score: resume.resume_score,
    resume_title_snippet: resume.title_snippet,
    resume_about: overview.about,
    resume_skills: overview.skills,
    match_highlight,
  };
}

export async function listJobOpenings(opts?: {
  status?: string;
}): Promise<JobOpening[]> {
  const params: unknown[] = [];
  let where = "WHERE 1=1";
  if (opts?.status) {
    where += " AND status = ?";
    params.push(opts.status);
  }
  // Keep this SQL adapter-simple (no correlated SELECT counts) — Mongo on 10.98
  // cannot evaluate subqueries in the SELECT list.
  const [rows] = (await query(
    `SELECT * FROM job_openings
     ${where}
     ORDER BY created_at DESC, id DESC`,
    params,
  )) as any;
  const openings = Array.isArray(rows) ? (rows as JobOpening[]) : [];
  if (!openings.length) return openings;

  const [appRows] = (await query(
    `SELECT job_id, match_status FROM job_applications`,
  )) as any;
  const totals = new Map<number, { total: number; best: number; discarded: number }>();
  if (Array.isArray(appRows)) {
    for (const a of appRows as { job_id: number; match_status?: string }[]) {
      const jobId = Number(a.job_id);
      if (!Number.isFinite(jobId)) continue;
      const cur = totals.get(jobId) || { total: 0, best: 0, discarded: 0 };
      cur.total += 1;
      if (a.match_status === "best_match") cur.best += 1;
      if (a.match_status === "discarded") cur.discarded += 1;
      totals.set(jobId, cur);
    }
  }

  return openings.map((job) => {
    const c = totals.get(Number(job.id)) || { total: 0, best: 0, discarded: 0 };
    return {
      ...job,
      applications_total: c.total,
      applications_best: c.best,
      applications_discarded: c.discarded,
    };
  });
}

export async function getJobBySlug(slug: string): Promise<JobOpening | null> {
  const [rows] = (await query(
    `SELECT * FROM job_openings WHERE slug = ? LIMIT 1`,
    [slug],
  )) as any;
  return Array.isArray(rows) && rows[0] ? (rows[0] as JobOpening) : null;
}

export async function getJobById(id: number): Promise<JobOpening | null> {
  const [rows] = (await query(
    `SELECT * FROM job_openings WHERE id = ? LIMIT 1`,
    [id],
  )) as any;
  return Array.isArray(rows) && rows[0] ? (rows[0] as JobOpening) : null;
}

export async function listApplications(opts?: {
  jobId?: number;
  matchStatus?: string;
  q?: string;
  limit?: number;
}): Promise<JobApplication[]> {
  const params: unknown[] = [];
  let where = "WHERE 1=1";
  if (opts?.jobId) {
    where += " AND a.job_id = ?";
    params.push(opts.jobId);
  }
  if (opts?.matchStatus) {
    where += " AND a.match_status = ?";
    params.push(opts.matchStatus);
  }
  if (opts?.q?.trim()) {
    where +=
      " AND (a.full_name LIKE ? OR a.email LIKE ? OR a.phone LIKE ? OR a.city LIKE ? OR a.location_text LIKE ?)";
    const like = `%${opts.q.trim()}%`;
    params.push(like, like, like, like, like);
  }
  const limit = Math.min(Math.max(Number(opts?.limit) || 100, 1), 300);
  params.push(limit);
  const [rows] = (await query(
    `SELECT a.*, j.title AS job_title, j.slug AS job_slug, j.location AS job_location
     FROM job_applications a
     JOIN job_openings j ON j.id = a.job_id
     ${where}
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT ?`,
    params,
  )) as any;
  if (!Array.isArray(rows)) return [];
  return (rows as JobApplication[]).map((row) => {
    const raw =
      (row as any).created_at ??
      (row as any).createdAt ??
      undefined;
    let created_at: string | undefined;
    if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
      created_at = raw.toISOString();
    } else if (raw != null && String(raw).trim()) {
      const d = new Date(raw);
      created_at = Number.isNaN(d.getTime())
        ? String(raw)
        : d.toISOString();
    }
    return { ...row, created_at: created_at || row.created_at };
  });
}

export async function createJobOpening(input: {
  slug: string;
  title: string;
  department?: string | null;
  company?: string;
  location: string;
  location_keywords?: string | null;
  employment_type?: string;
  min_experience_years?: number;
  description?: string | null;
  requirements?: string | null;
  status?: string;
  cover_image_url?: string | null;
  brand_tagline?: string | null;
  match_resume_threshold?: number | null;
  created_by_employee_id?: number | null;
  fields?: JobFormField[];
}): Promise<number> {
  const token = newToken();
  const [result] = (await pool.execute(
    `INSERT INTO job_openings
      (slug, title, department, company, location, location_keywords, employment_type,
       min_experience_years, description, requirements, status, apply_token, created_by_employee_id,
       cover_image_url, brand_tagline, match_resume_threshold, form_fields_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    [
      input.slug,
      input.title,
      input.department || null,
      input.company || "Interact Global",
      input.location,
      input.location_keywords || null,
      input.employment_type || "Full-time",
      Number(input.min_experience_years) || 0,
      input.description || null,
      input.requirements || null,
      input.status || "open",
      token,
      input.created_by_employee_id ?? null,
      input.cover_image_url || null,
      input.brand_tagline || null,
      Math.min(100, Math.max(1, Number(input.match_resume_threshold) || 80)),
    ],
  )) as any;
  const id = Number(result?.insertId) || 0;
  if (id) {
    await replaceJobFormFields(id, input.fields || defaultFieldsForNewJob());
  }
  return id;
}

export async function updateJobOpening(
  jobId: number,
  input: {
    title?: string;
    department?: string | null;
    company?: string;
    location?: string;
    location_keywords?: string | null;
    employment_type?: string;
    min_experience_years?: number;
    description?: string | null;
    requirements?: string | null;
    status?: string;
    cover_image_url?: string | null;
    brand_tagline?: string | null;
    match_resume_threshold?: number | null;
    fields?: JobFormField[];
  },
): Promise<boolean> {
  const existing = await getJobById(jobId);
  if (!existing) return false;
  // Compute version in JS — Mongo adapter cannot eval `col = col + 1`.
  const nextVersion =
    (Number(existing.form_fields_version) || 0) + (input.fields ? 1 : 0);
  await pool.execute(
    `UPDATE job_openings SET
      title = ?, department = ?, company = ?, location = ?, location_keywords = ?,
      employment_type = ?, min_experience_years = ?, description = ?, requirements = ?,
      status = ?, cover_image_url = ?, brand_tagline = ?, match_resume_threshold = ?,
      form_fields_version = ?
     WHERE id = ?`,
    [
      input.title ?? existing.title,
      input.department !== undefined ? input.department : existing.department,
      input.company ?? existing.company,
      input.location ?? existing.location,
      input.location_keywords !== undefined
        ? input.location_keywords
        : existing.location_keywords,
      input.employment_type ?? existing.employment_type,
      input.min_experience_years !== undefined
        ? Number(input.min_experience_years) || 0
        : existing.min_experience_years,
      input.description !== undefined ? input.description : existing.description,
      input.requirements !== undefined
        ? input.requirements
        : existing.requirements,
      input.status ?? existing.status,
      input.cover_image_url !== undefined
        ? input.cover_image_url
        : existing.cover_image_url || null,
      input.brand_tagline !== undefined
        ? input.brand_tagline
        : existing.brand_tagline || null,
      input.match_resume_threshold !== undefined
        ? Math.min(100, Math.max(1, Number(input.match_resume_threshold) || 80))
        : Number(existing.match_resume_threshold) || 80,
      nextVersion || Number(existing.form_fields_version) || 0,
      jobId,
    ],
  );
  if (input.fields) {
    await replaceJobFormFields(jobId, input.fields);
  }
  return true;
}

export async function listJobFormFields(jobId: number): Promise<JobFormField[]> {
  const [rows] = (await query(
    `SELECT id, job_id, field_key, label, field_type, required, sort_order, is_system, options_json
     FROM job_form_fields WHERE job_id = ? ORDER BY sort_order ASC, id ASC`,
    [jobId],
  )) as any;
  if (!Array.isArray(rows) || rows.length === 0) {
    return defaultFieldsForNewJob();
  }
  return rows.map((r: any) => ({
    id: Number(r.id),
    job_id: Number(r.job_id),
    field_key: String(r.field_key),
    label: String(r.label),
    field_type: String(r.field_type) as JobFormField["field_type"],
    required: Boolean(Number(r.required)),
    sort_order: Number(r.sort_order) || 0,
    is_system: Boolean(Number(r.is_system)),
    options_json: r.options_json ?? null,
  }));
}

export async function replaceJobFormFields(
  jobId: number,
  fields: JobFormField[],
): Promise<void> {
  await pool.execute(`DELETE FROM job_form_fields WHERE job_id = ?`, [jobId]);
  const list = (fields || []).length ? fields : defaultFieldsForNewJob();
  let order = 0;
  for (const f of list) {
    const key = String(f.field_key || "").trim().slice(0, 80);
    const label = String(f.label || "").trim().slice(0, 255);
    if (!key || !label) continue;
    await pool.execute(
      `INSERT INTO job_form_fields
        (job_id, field_key, label, field_type, required, sort_order, is_system, options_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        jobId,
        key,
        label,
        String(f.field_type || "short_text").slice(0, 40),
        f.required ? 1 : 0,
        order++,
        f.is_system ? 1 : 0,
        f.options_json || null,
      ],
    );
  }
}

/** Hard-delete job, its form fields, applications, and local CV files. */
export async function deleteJobOpening(jobId: number): Promise<boolean> {
  const existing = await getJobById(jobId);
  if (!existing) return false;

  const apps = await listApplications({ jobId, limit: 300 });
  try {
    const path = await import("path");
    const fs = await import("fs/promises");
    for (const app of apps) {
      const rel = String(app.resume_path || "");
      if (!rel.startsWith("/uploads/recruitment/")) continue;
      const abs = path.join(process.cwd(), "public", rel.replace(/^\//, ""));
      try {
        await fs.unlink(abs);
      } catch {
        /* file may already be gone */
      }
    }
  } catch {
    /* keep DB delete even if disk cleanup fails */
  }

  await pool.execute(`DELETE FROM job_applications WHERE job_id = ?`, [jobId]);
  await pool.execute(`DELETE FROM job_form_fields WHERE job_id = ?`, [jobId]);
  const [result] = (await pool.execute(
    `DELETE FROM job_openings WHERE id = ?`,
    [jobId],
  )) as any;
  return Number(result?.affectedRows || 0) > 0;
}

/** Hiring = open (fetch CVs). Pause fetching = paused (no sync / no new apply). */
export function isJobHiringOpen(job: { status?: string | null }): boolean {
  return String(job?.status || "").toLowerCase() === "open";
}

export async function ensureJobFormFields(jobId: number): Promise<JobFormField[]> {
  const existing = await listJobFormFields(jobId);
  const [countRows] = (await query(
    `SELECT COUNT(*) AS c FROM job_form_fields WHERE job_id = ?`,
    [jobId],
  )) as any;
  const c = Number(countRows?.[0]?.c || 0);
  if (c === 0) {
    await replaceJobFormFields(jobId, defaultFieldsForNewJob());
    return listJobFormFields(jobId);
  }
  return existing;
}

function slugFromTitle(title: string): string {
  const base = String(title || "job")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
  return base || `job-${Date.now().toString(36)}`;
}

export async function uniqueJobSlug(title: string): Promise<string> {
  let slug = slugFromTitle(title);
  let n = 0;
  while (await getJobBySlug(n ? `${slug}-${n}` : slug)) {
    n += 1;
    if (n > 50) {
      slug = `${slugFromTitle(title)}-${newToken().slice(0, 6)}`;
      break;
    }
  }
  return n ? `${slug}-${n}` : slug;
}

export async function createApplication(input: {
  job_id: number;
  full_name: string;
  email: string;
  phone?: string | null;
  city?: string | null;
  location_text?: string | null;
  experience_years?: number | null;
  current_title?: string | null;
  cover_note?: string | null;
  answers_json?: string | null;
  resume_file_name?: string | null;
  resume_path?: string | null;
  resume_size?: number | null;
  resume_url?: string | null;
  external_response_id?: string | null;
  match_status: string;
  match_score: number;
  resume_match_score?: number | null;
  resume_title_snippet?: string | null;
  resume_about?: string | null;
  resume_skills?: string | null;
  match_highlight?: string | null;
  match_notes?: string | null;
  source?: string;
  ip_address?: string | null;
}): Promise<number> {
  const createdAt = new Date().toISOString();
  const [result] = (await pool.execute(
    `INSERT INTO job_applications
      (job_id, full_name, email, phone, city, location_text, experience_years, current_title,
       cover_note, answers_json, resume_file_name, resume_path, resume_size, resume_url, external_response_id,
       match_status, match_score, resume_match_score, resume_title_snippet, resume_about, resume_skills,
       match_highlight, match_notes, source, ip_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.job_id,
      input.full_name,
      input.email,
      input.phone || null,
      input.city || null,
      input.location_text || null,
      input.experience_years ?? null,
      input.current_title || null,
      input.cover_note || null,
      input.answers_json || null,
      input.resume_file_name || null,
      input.resume_path || null,
      input.resume_size ?? null,
      input.resume_url || null,
      input.external_response_id || null,
      input.match_status,
      input.match_score,
      input.resume_match_score ?? null,
      input.resume_title_snippet || null,
      input.resume_about || null,
      input.resume_skills || null,
      input.match_highlight || null,
      input.match_notes || null,
      input.source || "public_apply",
      input.ip_address || null,
      createdAt,
    ],
  )) as any;
  return Number(result?.insertId) || 0;
}

export async function attachGoogleFormToJob(
  jobId: number,
  input: { formId: string; formUrl: string; editUrl: string },
): Promise<void> {
  const fields = {
    google_form_id: input.formId,
    google_form_url: input.formUrl,
    google_form_edit_url: input.editUrl,
  };
  // Staging (10.6) uses Mongo — write directly so LinkedIn share URL never sticks only in MySQL.
  if (getDbDriver() === "mongo") {
    const { getMongoDb } = await import("@/lib/mongo");
    const db = await getMongoDb();
    const res = await db.collection("job_openings").updateOne(
      { $or: [{ id: jobId }, { id: String(jobId) }, { id: Number(jobId) }] },
      { $set: fields },
    );
    if (!res.matchedCount) {
      throw new Error(`job_openings id=${jobId} not found (Mongo)`);
    }
    return;
  }
  await pool.execute(
    `UPDATE job_openings
     SET google_form_id = ?, google_form_url = ?, google_form_edit_url = ?
     WHERE id = ?`,
    [input.formId, input.formUrl, input.editUrl, jobId],
  );
}

export async function markJobGoogleSynced(jobId: number): Promise<void> {
  if (getDbDriver() === "mongo") {
    const { getMongoDb } = await import("@/lib/mongo");
    const db = await getMongoDb();
    await db.collection("job_openings").updateOne(
      { $or: [{ id: jobId }, { id: String(jobId) }, { id: Number(jobId) }] },
      { $set: { google_last_sync_at: new Date() } },
    );
    return;
  }
  await pool.execute(
    `UPDATE job_openings SET google_last_sync_at = NOW() WHERE id = ?`,
    [jobId],
  );
}

export async function applicationExistsByExternal(
  jobId: number,
  externalResponseId: string,
): Promise<boolean> {
  const [rows] = (await query(
    `SELECT id FROM job_applications
     WHERE job_id = ? AND external_response_id = ?
     LIMIT 1`,
    [jobId, externalResponseId],
  )) as any;
  return Array.isArray(rows) && rows.length > 0;
}

export async function getApplicationByExternal(
  jobId: number,
  externalResponseId: string,
): Promise<JobApplication | null> {
  const [rows] = (await query(
    `SELECT * FROM job_applications
     WHERE job_id = ? AND external_response_id = ?
     LIMIT 1`,
    [jobId, externalResponseId],
  )) as any;
  return Array.isArray(rows) && rows[0] ? (rows[0] as JobApplication) : null;
}

export async function updateApplicationResume(
  id: number,
  input: {
    resume_file_name?: string | null;
    resume_path?: string | null;
    resume_size?: number | null;
    resume_url?: string | null;
    resume_match_score?: number | null;
    resume_title_snippet?: string | null;
    resume_about?: string | null;
    resume_skills?: string | null;
    match_highlight?: string | null;
    match_status?: string | null;
    match_score?: number | null;
    match_notes?: string | null;
    created_at?: string | Date | null;
  },
): Promise<boolean> {
  const sets: string[] = [];
  const params: unknown[] = [];
  const put = (col: string, val: unknown) => {
    if (val === undefined) return;
    sets.push(`${col} = ?`);
    params.push(val);
  };
  put("resume_file_name", input.resume_file_name);
  put("resume_path", input.resume_path);
  put("resume_size", input.resume_size);
  put("resume_url", input.resume_url);
  put("resume_match_score", input.resume_match_score);
  put("resume_title_snippet", input.resume_title_snippet);
  put("resume_about", input.resume_about);
  put("resume_skills", input.resume_skills);
  put("match_highlight", input.match_highlight);
  put("match_status", input.match_status);
  put("match_score", input.match_score);
  put("match_notes", input.match_notes);
  put("created_at", input.created_at);
  if (!sets.length) return false;
  params.push(id);
  const [result] = (await pool.execute(
    `UPDATE job_applications SET ${sets.join(", ")} WHERE id = ?`,
    params,
  )) as any;
  return Number(result?.affectedRows || 0) > 0;
}

/** Create Google Form for job if missing; returns updated job. */
export async function ensureGoogleFormForJob(
  job: JobOpening,
  opts?: { forceRecreate?: boolean },
): Promise<{
  job: JobOpening;
  created: boolean;
  error?: string;
  has_file_upload?: boolean;
  needs_file_upload?: boolean;
}> {
  if (job.google_form_id && job.google_form_url && !opts?.forceRecreate) {
    return { job, created: false };
  }
  try {
    const fields = await ensureJobFormFields(job.id);
    const { createGoogleFormForJob } = await import(
      "@/lib/google-recruitment-forms"
    );
    const created = await createGoogleFormForJob(job, fields);
    await attachGoogleFormToJob(job.id, {
      formId: created.formId,
      formUrl: created.formUrl,
      editUrl: created.editUrl,
    });
    const refreshed = await getJobById(job.id);
    return {
      job: refreshed || job,
      created: true,
      has_file_upload: created.has_file_upload,
      needs_file_upload: created.needs_file_upload,
    };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Google Form create failed";
    return { job, created: false, error: msg };
  }
}

async function materializeGoogleResume(input: {
  resume_file_id?: string;
  resume_url?: string;
  resume_file_name?: string;
}): Promise<{
  resume_url: string | null;
  resume_file_name: string | null;
  resume_path: string | null;
  resume_size: number | null;
  resumeText: string;
}> {
  const empty = {
    resume_url: input.resume_url || null,
    resume_file_name: input.resume_file_name || (input.resume_url ? "Resume (Google Form)" : null),
    resume_path: input.resume_url || null,
    resume_size: null as number | null,
    resumeText: "",
  };
  const fileId = String(input.resume_file_id || "").trim();
  if (!fileId) return empty;

  try {
    const fs = await import("fs/promises");
    const path = await import("path");
    const {
      downloadGoogleDriveFile,
    } = await import("@/lib/google-recruitment-forms");
    const { extractTextFromResumeFile } = await import("@/lib/resume-match");

    const downloaded = await downloadGoogleDriveFile(fileId);
    const ext =
      path.extname(downloaded.name || "").toLowerCase() ||
      (downloaded.mimeType.includes("pdf") ? ".pdf" : ".bin");
    const uniqueName = `gform-${fileId.slice(0, 12)}-${Date.now()}${ext}`;
    const dir = path.join(process.cwd(), "public", "uploads", "recruitment");
    await fs.mkdir(dir, { recursive: true });
    const abs = path.join(dir, uniqueName);
    await fs.writeFile(abs, downloaded.buffer);

    let resumeText = "";
    try {
      resumeText = await extractTextFromResumeFile(abs);
    } catch {
      resumeText = "";
    }

    const localPath = `/uploads/recruitment/${uniqueName}`;
    return {
      resume_url: `https://drive.google.com/file/d/${fileId}/view`,
      resume_file_name: downloaded.name || input.resume_file_name || "Resume.pdf",
      resume_path: localPath,
      resume_size: downloaded.buffer.length,
      resumeText,
    };
  } catch {
    return empty;
  }
}

/** Pull Google Form responses into job_applications (Best/Discarded). */
export async function syncGoogleFormApplications(
  job: JobOpening,
): Promise<{ imported: number; skipped: number; updated: number; error?: string }> {
  if (!job.google_form_id) {
    return {
      imported: 0,
      skipped: 0,
      updated: 0,
      error: "No Google Form linked to this job",
    };
  }
  try {
    const { listGoogleFormResponses } = await import(
      "@/lib/google-recruitment-forms"
    );
    const fields = await ensureJobFormFields(job.id);
    const rows = await listGoogleFormResponses(job.google_form_id, fields);
    let imported = 0;
    let skipped = 0;
    let updated = 0;
    for (const r of rows) {
      const existing = await getApplicationByExternal(
        job.id,
        r.external_response_id,
      );

      if (existing) {
        const hasLocal =
          !!existing.resume_path &&
          String(existing.resume_path).startsWith("/uploads/");
        const missingResume = !(hasLocal || existing.resume_url);
        // Re-read CV on Refresh when About/Skills missing or resume score is still 0.
        const aboutBlank = !String(existing.resume_about || "").trim();
        const skillsBlank = !String(existing.resume_skills || "").trim();
        const needsOverview =
          Number(existing.resume_match_score || 0) <= 0 ||
          aboutBlank ||
          skillsBlank ||
          /^no about/i.test(String(existing.resume_about || "").trim());
        const missingApplied = !(
          (existing as any).created_at || (existing as any).createdAt
        );
        const hasGoogleFile = Boolean(r.resume_file_id || r.resume_url);

        let resumeText = "";
        let filePatch: {
          resume_file_name?: string | null;
          resume_path?: string | null;
          resume_size?: number | null;
          resume_url?: string | null;
        } = {};

        if (missingResume && hasGoogleFile) {
          const materialized = await materializeGoogleResume({
            resume_file_id: r.resume_file_id,
            resume_url: r.resume_url,
            resume_file_name: r.resume_file_name,
          });
          resumeText = materialized.resumeText;
          filePatch = {
            resume_file_name: materialized.resume_file_name,
            resume_path: materialized.resume_path,
            resume_size: materialized.resume_size,
            resume_url: materialized.resume_url,
          };
        } else if (needsOverview && hasLocal) {
          try {
            const path = await import("path");
            const { extractTextFromResumeFile } = await import(
              "@/lib/resume-match"
            );
            const abs = path.join(
              process.cwd(),
              "public",
              String(existing.resume_path).replace(/^\//, ""),
            );
            resumeText = await extractTextFromResumeFile(abs);
          } catch {
            resumeText = "";
          }
        } else if (needsOverview && hasGoogleFile && !hasLocal) {
          const materialized = await materializeGoogleResume({
            resume_file_id: r.resume_file_id,
            resume_url: r.resume_url,
            resume_file_name: r.resume_file_name,
          });
          resumeText = materialized.resumeText;
          filePatch = {
            resume_file_name: materialized.resume_file_name,
            resume_path: materialized.resume_path,
            resume_size: materialized.resume_size,
            resume_url: materialized.resume_url,
          };
        }

        if (missingResume || needsOverview || missingApplied) {
          const textOk = Boolean(String(resumeText || "").trim());
          // Never rematch with empty CV text — that wiped About/Skills on Refresh.
          if ((missingResume || needsOverview) && !textOk) {
            if (Object.keys(filePatch).length) {
              await updateApplicationResume(existing.id, {
                ...filePatch,
                created_at: missingApplied
                  ? new Date().toISOString()
                  : undefined,
              });
              updated += 1;
              continue;
            }
            if (missingApplied) {
              await updateApplicationResume(existing.id, {
                created_at: new Date().toISOString(),
              });
              updated += 1;
              continue;
            }
            skipped += 1;
            continue;
          }
          const rematch = scoreApplicationMatch({
            locationText: r.location_text || existing.location_text || "",
            city: r.city || existing.city || "",
            experienceYears:
              r.experience_years ?? existing.experience_years ?? null,
            jobLocation: job.location,
            locationKeywords: job.location_keywords,
            minExperienceYears: Number(job.min_experience_years) || 0,
            jobTitle: job.title,
            jobDescription: job.description,
            jobRequirements: job.requirements,
            resumeText,
            candidateTitle: r.current_title || existing.current_title,
            coverNote: r.cover_note || existing.cover_note,
            resumeThreshold: Number(job.match_resume_threshold) || 80,
          });
          const nextAbout =
            String(rematch.resume_about || "").trim() ||
            existing.resume_about ||
            null;
          const nextSkills =
            String(rematch.resume_skills || "").trim() ||
            existing.resume_skills ||
            null;
          await updateApplicationResume(existing.id, {
            ...filePatch,
            resume_match_score: rematch.resume_match_score,
            resume_title_snippet:
              rematch.resume_title_snippet ||
              existing.resume_title_snippet ||
              null,
            resume_about: nextAbout,
            resume_skills: nextSkills,
            match_highlight:
              rematch.match_highlight || existing.match_highlight || null,
            match_status:
              existing.match_status === "best_match"
                ? "best_match"
                : rematch.match_status,
            match_score: rematch.match_score,
            match_notes: rematch.match_notes,
            created_at: missingApplied
              ? new Date().toISOString()
              : undefined,
          });
          updated += 1;
          continue;
        }
        skipped += 1;
        continue;
      }

      const materialized = await materializeGoogleResume({
        resume_file_id: r.resume_file_id,
        resume_url: r.resume_url,
        resume_file_name: r.resume_file_name,
      });
      const match = scoreApplicationMatch({
        locationText: r.location_text,
        city: r.city,
        experienceYears: r.experience_years,
        jobLocation: job.location,
        locationKeywords: job.location_keywords,
        minExperienceYears: Number(job.min_experience_years) || 0,
        jobTitle: job.title,
        jobDescription: job.description,
        jobRequirements: job.requirements,
        resumeText: materialized.resumeText,
        candidateTitle: r.current_title,
        coverNote: r.cover_note,
        resumeThreshold: Number(job.match_resume_threshold) || 80,
      });
      await createApplication({
        job_id: job.id,
        full_name: r.full_name,
        email: r.email,
        phone: r.phone || null,
        city: r.city || null,
        location_text: r.location_text || null,
        experience_years: r.experience_years,
        current_title: r.current_title || null,
        cover_note: r.cover_note || null,
        answers_json: r.answers_json || null,
        resume_url: materialized.resume_url,
        resume_file_name: materialized.resume_file_name,
        resume_path: materialized.resume_path,
        resume_size: materialized.resume_size,
        external_response_id: r.external_response_id,
        match_status: match.match_status,
        match_score: match.match_score,
        resume_match_score: match.resume_match_score,
        resume_title_snippet: match.resume_title_snippet,
        resume_about: match.resume_about || null,
        resume_skills: match.resume_skills || null,
        match_highlight: match.match_highlight || null,
        match_notes: match.match_notes,
        source: "google_form",
      });
      imported += 1;
    }
    await markJobGoogleSynced(job.id);
    return { imported, skipped, updated };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Google sync failed";
    return { imported: 0, skipped: 0, updated: 0, error: msg };
  }
}

/** Sync Google Form CVs for every open (Hiring) job that has a linked form. */
export async function syncAllOpenJobGoogleApplications(): Promise<{
  jobs: number;
  imported: number;
  updated: number;
  skipped: number;
  errors: string[];
}> {
  const openJobs = await listJobOpenings({ status: "open" });
  let imported = 0;
  let updated = 0;
  let skipped = 0;
  let jobs = 0;
  const errors: string[] = [];
  for (const job of openJobs) {
    if (!job.google_form_id) continue;
    jobs += 1;
    const sync = await syncGoogleFormApplications(job);
    if (sync.error) {
      errors.push(`${job.title || job.id}: ${sync.error}`);
      continue;
    }
    imported += sync.imported;
    updated += sync.updated;
    skipped += sync.skipped;
  }
  return { jobs, imported, updated, skipped, errors };
}

/** Move near-threshold auto-discards into pending_review for HR. */
export async function reclassifyNearThresholdPending(): Promise<number> {
  const [rows] = (await query(
    `SELECT a.id, a.resume_match_score,
            COALESCE(j.match_resume_threshold, 80) AS thr
     FROM job_applications a
     JOIN job_openings j ON j.id = a.job_id
     WHERE a.match_status = 'discarded'`,
  )) as any;
  if (!Array.isArray(rows) || !rows.length) return 0;
  let moved = 0;
  for (const r of rows) {
    const score = Number(r.resume_match_score || 0);
    // Only auto-reject below 50; 50+ stay in pending for HR.
    if (score < 50) continue;
    const [result] = (await pool.execute(
      `UPDATE job_applications
       SET match_status = ?
       WHERE id = ? AND match_status = 'discarded'`,
      ["pending_review", r.id],
    )) as any;
    if (Number(result?.affectedRows || 0) > 0) moved += 1;
  }
  return moved;
}

let lahoreLocationRepairDone = false;

/** Re-score pending CVs that were held only because a Lahore street/area missed the word Lahore. */
export async function reevaluateLahoreLocationRejects(): Promise<number> {
  if (lahoreLocationRepairDone) return 0;
  const [rows] = (await query(
    `SELECT a.id, a.match_status, a.match_notes
     FROM job_applications a
     WHERE a.match_status = 'pending_review'`,
  )) as any;
  if (!Array.isArray(rows) || !rows.length) {
    lahoreLocationRepairDone = true;
    return 0;
  }
  let updated = 0;
  for (const r of rows) {
    const notes = String(r.match_notes || "");
    if (!/wrong location|Location rejected|not job area/i.test(notes)) continue;
    const next = await reparseApplicationCv(Number(r.id));
    if (next && next.match_status !== "pending_review") updated += 1;
    else if (
      next &&
      !/wrong location|Location rejected|not job area/i.test(
        String(next.match_notes || ""),
      )
    ) {
      updated += 1;
    }
  }
  lahoreLocationRepairDone = true;
  return updated;
}

export async function updateApplicationMatchStatus(
  id: number,
  match_status: string,
): Promise<boolean> {
  const [result] = (await pool.execute(
    `UPDATE job_applications SET match_status = ? WHERE id = ?`,
    [match_status, id],
  )) as any;
  return Number(result?.affectedRows || 0) > 0;
}

export async function getApplicationById(
  id: number,
): Promise<JobApplication | null> {
  const [rows] = (await query(
    `SELECT a.*, j.title AS job_title, j.slug AS job_slug, j.location AS job_location
     FROM job_applications a
     JOIN job_openings j ON j.id = a.job_id
     WHERE a.id = ?
     LIMIT 1`,
    [id],
  )) as any;
  return Array.isArray(rows) && rows[0] ? (rows[0] as JobApplication) : null;
}

/** Re-score every application for a job (e.g. after JD / threshold edit). */
export async function rematchApplicationsForJob(
  jobId: number,
): Promise<number> {
  const apps = await listApplications({ jobId, limit: 500 });
  let n = 0;
  for (const app of apps) {
    const next = await reparseApplicationCv(app.id);
    if (next) n += 1;
  }
  return n;
}

/** Re-read local/Drive PDF and refresh About/Skills/match + Applied date. */
export async function reparseApplicationCv(
  appId: number,
): Promise<JobApplication | null> {
  const app = await getApplicationById(appId);
  if (!app) return null;
  const job = await getJobById(app.job_id);
  if (!job) return app;

  let resumeText = "";
  let filePatch: {
    resume_file_name?: string | null;
    resume_path?: string | null;
    resume_size?: number | null;
    resume_url?: string | null;
  } = {};

  const localRel = String(app.resume_path || "");
  if (localRel.startsWith("/uploads/recruitment/")) {
    try {
      const path = await import("path");
      const { extractTextFromResumeFile } = await import("@/lib/resume-match");
      const abs = path.join(
        process.cwd(),
        "public",
        localRel.replace(/^\//, ""),
      );
      resumeText = await extractTextFromResumeFile(abs);
    } catch {
      resumeText = "";
    }
  }

  if (!resumeText && app.resume_url) {
    try {
      const { driveFileIdFromUrl, downloadGoogleDriveFile } = await import(
        "@/lib/google-recruitment-forms"
      );
      const { extractTextFromResumeFile } = await import("@/lib/resume-match");
      const path = await import("path");
      const fs = await import("fs/promises");
      const fileId = driveFileIdFromUrl(String(app.resume_url));
      if (fileId) {
        const downloaded = await downloadGoogleDriveFile(fileId);
        const ext =
          path.extname(downloaded.name || "").toLowerCase() || ".pdf";
        const uniqueName = `gform-${fileId.slice(0, 12)}-${Date.now()}${ext}`;
        const dir = path.join(process.cwd(), "public", "uploads", "recruitment");
        await fs.mkdir(dir, { recursive: true });
        const abs = path.join(dir, uniqueName);
        await fs.writeFile(abs, downloaded.buffer);
        resumeText = await extractTextFromResumeFile(abs);
        filePatch = {
          resume_file_name: downloaded.name || app.resume_file_name,
          resume_path: `/uploads/recruitment/${uniqueName}`,
          resume_size: downloaded.buffer.length,
          resume_url: app.resume_url,
        };
      }
    } catch {
      /* keep empty */
    }
  }

  const textOk = Boolean(String(resumeText || "").trim());
  const missingApplied = !(app.created_at || (app as any).createdAt);

  // If CV text could not be read, keep existing About/Skills (do not wipe).
  if (!textOk) {
    if (Object.keys(filePatch).length || missingApplied) {
      await updateApplicationResume(app.id, {
        ...filePatch,
        ...(missingApplied ? { created_at: new Date().toISOString() } : {}),
      });
    }
    return getApplicationById(appId);
  }

  const match = scoreApplicationMatch({
    locationText: app.location_text || "",
    city: app.city || "",
    experienceYears: app.experience_years,
    jobLocation: job.location,
    locationKeywords: job.location_keywords,
    minExperienceYears: Number(job.min_experience_years) || 0,
    jobTitle: job.title,
    jobDescription: job.description,
    jobRequirements: job.requirements,
    resumeText,
    candidateTitle: app.current_title,
    coverNote: app.cover_note,
    resumeThreshold: Number(job.match_resume_threshold) || 80,
  });

  await updateApplicationResume(app.id, {
    ...filePatch,
    resume_match_score: match.resume_match_score,
    resume_title_snippet:
      match.resume_title_snippet || app.resume_title_snippet || null,
    resume_about:
      String(match.resume_about || "").trim() || app.resume_about || null,
    resume_skills:
      String(match.resume_skills || "").trim() || app.resume_skills || null,
    match_highlight:
      match.match_highlight || app.match_highlight || null,
    match_score: match.match_score,
    match_notes: match.match_notes,
    match_status: match.match_status,
    ...(missingApplied ? { created_at: new Date().toISOString() } : {}),
  });

  return getApplicationById(appId);
}

/**
 * After seed job was overwritten then recreated, CVs stayed on the old row
 * (now Full Stack). Move them back onto Network Admin when Network has none.
 */
async function reassignOrphanedNetworkApplications(
  networkJobId: number,
): Promise<number> {
  const [netRows] = (await query(
    `SELECT COUNT(*) AS c FROM job_applications WHERE job_id = ?`,
    [networkJobId],
  )) as any;
  const netCount = Number(netRows?.[0]?.c || 0);
  if (netCount > 0) return 0;

  // Prefer the known overwritten slug; else any older open job that still holds CVs.
  const candidates: JobOpening[] = [];
  const fsd = await getJobBySlug("full-stack-developer");
  if (fsd && fsd.id !== networkJobId) candidates.push(fsd);
  const all = await listJobOpenings();
  for (const j of all) {
    if (j.id === networkJobId) continue;
    if (j.id < networkJobId) candidates.push(j);
  }

  const seen = new Set<number>();
  for (const j of candidates) {
    if (seen.has(j.id)) continue;
    seen.add(j.id);
    const [rows] = (await query(
      `SELECT COUNT(*) AS c FROM job_applications WHERE job_id = ?`,
      [j.id],
    )) as any;
    const c = Number(rows?.[0]?.c || 0);
    if (c <= 0) continue;
    // Only reclaim when this older row is clearly the overwritten seed
    // (Full Stack / non-network title) — never steal a real second role's CVs
    // if Network already had a chance to collect (netCount===0 above).
    const title = String(j.title || "").toLowerCase();
    const isNetworkish =
      title.includes("network") || title.includes("administrator");
    if (isNetworkish) continue;
    const [result] = (await pool.execute(
      `UPDATE job_applications SET job_id = ? WHERE job_id = ?`,
      [networkJobId, j.id],
    )) as any;
    return Number(result?.affectedRows || 0);
  }
  return 0;
}

/** Seed Interact Global — IT Network Administrator (idempotent by slug). */
export async function ensureNetworkAdminJob(): Promise<JobOpening | null> {
  const slug = "it-network-administrator";
  const seedTitle = "IT Network Administrator";
  let appsFromJobId: number | null = null;
  const existing = await getJobBySlug(slug);
  if (existing) {
    // If someone edited this seed row into another role (Save instead of New),
    // move their post to a fresh slug and recreate the Network Admin listing.
    if (String(existing.title || "").trim() !== seedTitle) {
      appsFromJobId = existing.id;
      const movedSlug = await uniqueJobSlug(String(existing.title || "job"));
      await pool.execute(`UPDATE job_openings SET slug = ? WHERE id = ?`, [
        movedSlug,
        existing.id,
      ]);
    } else {
      await ensureJobFormFields(existing.id);
      await reassignOrphanedNetworkApplications(existing.id);
      return existing;
    }
  }

  const description = `Interact Global is hiring an IT Network Administrator for our Lahore office (WAPDA Town Phase 1).

You will own day-to-day network operations: LAN/WAN/Wi‑Fi, firewalls, VPN, switches/routers, and secure connectivity for BPO / IT operations. The role keeps the office network stable, secure, and well-documented so teams can work without interruption.

Key responsibilities:
• Install, configure, and maintain network hardware and software (routers, switches, firewalls, wireless APs, VPN).
• Monitor network performance, availability, and capacity; resolve incidents before they impact operations.
• Manage VLANs, DNS/DHCP, IP addressing, and access controls.
• Implement and maintain network security (firewall rules, VPN, patching, threat monitoring).
• Troubleshoot connectivity, hardware, and software issues for end users and infrastructure.
• Maintain network diagrams, runbooks, and change documentation.
• Coordinate with vendors/ISPs and support on-site / after-hours incidents when required.
• Assist with workstation network setup, cabling standards, and related IT infrastructure tasks.`;

  const requirements = `Requirements:
• Bachelor's degree in Computer Science, Information Technology, or related field (or equivalent practical experience).
• Minimum 3 years hands-on experience as Network Administrator / Network Engineer (or similar).
• Strong knowledge of routing/switching, LAN/WAN, wireless, and TCP/IP.
• Hands-on experience with firewalls, VPN, VLANs, DNS, and DHCP.
• Solid troubleshooting, documentation, and communication skills.
• Preferred: CCNA / Network+ (or equivalent); exposure to VMware/Hyper-V or cloud networking is a plus.
• Must be able to work on-site at WAPDA Town Phase 1, Lahore.`;

  await createJobOpening({
    slug,
    title: "IT Network Administrator",
    department: "IT",
    company: "Interact Global",
    location: "WAPDA Town Phase 1, Lahore",
    location_keywords: "lahore,wapda,wapda town,phase 1,phase-1",
    employment_type: "Full-time",
    min_experience_years: 3,
    description,
    requirements,
    status: "open",
    brand_tagline: "On-site · WAPDA Town Phase 1, Lahore · 3+ years",
    match_resume_threshold: 80,
  });
  const created = await getJobBySlug(slug);
  if (created) {
    await ensureJobFormFields(created.id);
    if (appsFromJobId) {
      await pool.execute(
        `UPDATE job_applications SET job_id = ? WHERE job_id = ?`,
        [created.id, appsFromJobId],
      );
    } else {
      await reassignOrphanedNetworkApplications(created.id);
    }
  }
  return created;
}

/** Compact Full Stack JD so apply form stays parallel (not a tall empty-line wall). */
export async function ensureFullStackJdCompact(): Promise<JobOpening | null> {
  const job = await getJobBySlug("full-stack-developer");
  if (!job) return null;

  const description = `We are hiring a Full Stack Developer (1–2 years) for Interact Global, Lahore (WAPDA Town Phase 1). You will build and maintain modern, scalable web applications across frontend and backend.

Key responsibilities:
• Develop reusable UI components and clean, maintainable code
• Build/support APIs, integrations, and database work
• Troubleshoot bugs and performance issues; ship fixes quickly
• Collaborate with designers, PMs, and other developers
• Use Git/GitHub; help with testing, deployment, and improvements`;

  const requirements = `Required skills:
• Solid HTML, CSS, JavaScript; React (or similar) preferred
• Backend exposure (Node.js, PHP, or equivalent) and SQL basics
• Git, debugging, and clear communication
• Able to work on-site at WAPDA Town Phase 1, Lahore`;

  const marker = "We are hiring a Full Stack Developer (1–2 years)";
  if (String(job.description || "").includes(marker)) {
    await ensureJobFormFields(job.id);
    return job;
  }

  // Simple SET — more reliable than full updateJobOpening on mongo-sql adapter.
  await pool.execute(
    `UPDATE job_openings
     SET description = ?, requirements = ?, brand_tagline = ?, min_experience_years = ?
     WHERE id = ?`,
    [
      description,
      requirements,
      "On-site · WAPDA Town Phase 1, Lahore · 1–2 years",
      1,
      job.id,
    ],
  );
  await ensureJobFormFields(job.id);
  return (await getJobById(job.id)) || job;
}
