import { NextRequest, NextResponse } from "next/server";
import path from "path";
import fs from "fs/promises";
import { v4 as uuidv4 } from "uuid";
import {
  createApplication,
  ensureJobFormFields,
  ensureFullStackJdCompact,
  ensureNetworkAdminJob,
  getJobBySlug,
  listJobOpenings,
  scoreApplicationMatch,
} from "@/lib/recruitment";
import {
  extractTextFromResumeBuffer,
  extractTextFromResumeFile,
} from "@/lib/resume-match";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_RESUME_BYTES = 8 * 1024 * 1024;
const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads", "recruitment");

export async function GET(req: NextRequest) {
  try {
    const list = String(req.nextUrl.searchParams.get("list") || "").trim();
    if (list === "open" || list === "1") {
      // Reclaim seed Network Admin listing if it was overwritten via Save-as-edit.
      await ensureNetworkAdminJob();
      await ensureFullStackJdCompact();
      const jobs = await listJobOpenings({ status: "open" });
      return NextResponse.json({
        success: true,
        jobs: jobs.map((j) => ({
          id: j.id,
          slug: j.slug,
          title: j.title,
          company: j.company,
          department: j.department,
          location: j.location,
          employment_type: j.employment_type,
          min_experience_years: j.min_experience_years,
          brand_tagline: j.brand_tagline || null,
          cover_image_url: j.cover_image_url || null,
          description: String(j.description || "").slice(0, 280),
        })),
      });
    }

    const slug = String(req.nextUrl.searchParams.get("slug") || "").trim();
    if (!slug) {
      return NextResponse.json(
        { success: false, error: "slug required" },
        { status: 400 },
      );
    }
    if (slug === "full-stack-developer") {
      await ensureFullStackJdCompact();
    }
    const job = await getJobBySlug(slug);
    if (!job) {
      return NextResponse.json(
        { success: false, error: "Job not found" },
        { status: 404 },
      );
    }
    if (String(job.status || "").toLowerCase() !== "open") {
      return NextResponse.json({
        success: false,
        closed: true,
        error: "Job Closed",
        job: {
          id: job.id,
          slug: job.slug,
          title: job.title,
          company: job.company,
          department: job.department,
          location: job.location,
          employment_type: job.employment_type,
          min_experience_years: job.min_experience_years,
          cover_image_url: job.cover_image_url || null,
          brand_tagline: job.brand_tagline || null,
        },
      });
    }
    const fields = await ensureJobFormFields(job.id);
    return NextResponse.json({
      success: true,
      job: {
        id: job.id,
        slug: job.slug,
        title: job.title,
        company: job.company,
        department: job.department,
        location: job.location,
        employment_type: job.employment_type,
        min_experience_years: job.min_experience_years,
        description: job.description,
        requirements: job.requirements,
        cover_image_url: job.cover_image_url || null,
        brand_tagline: job.brand_tagline || null,
        apply_token: job.apply_token,
      },
      fields: fields.map((f) => ({
        field_key: f.field_key,
        label: f.label,
        field_type: f.field_type,
        required: f.required,
        sort_order: f.sort_order,
        is_system: f.is_system,
      })),
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Failed to load job";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();
    const slug = String(form.get("slug") || "").trim();
    if (!slug) {
      return NextResponse.json(
        { success: false, error: "Job is required" },
        { status: 400 },
      );
    }

    const job = await getJobBySlug(slug);
    if (!job) {
      return NextResponse.json(
        { success: false, error: "Job not found" },
        { status: 404 },
      );
    }
    if (String(job.status || "").toLowerCase() !== "open") {
      return NextResponse.json(
        { success: false, closed: true, error: "Job Closed" },
        { status: 403 },
      );
    }

    const fields = await ensureJobFormFields(job.id);
    const answers: Record<string, string> = {};
    for (const f of fields) {
      if (f.field_type === "file") continue;
      answers[f.field_key] = String(form.get(f.field_key) || "").trim();
    }

    const fullName =
      answers.full_name || String(form.get("full_name") || "").trim();
    const email = answers.email || String(form.get("email") || "").trim();
    const phone = answers.phone || String(form.get("phone") || "").trim();
    const city = answers.city || String(form.get("city") || "").trim();
    const locationText =
      answers.location_text ||
      String(form.get("location_text") || "").trim() ||
      city;
    const currentTitle =
      answers.current_title ||
      String(form.get("current_title") || "").trim();
    const coverNote =
      answers.cover_note || String(form.get("cover_note") || "").trim();
    const expRaw =
      answers.experience_years ||
      String(form.get("experience_years") || "").trim();
    const experienceYears = expRaw === "" ? null : Number(expRaw);

    for (const f of fields) {
      if (!f.required || f.field_type === "file") continue;
      if (!answers[f.field_key]) {
        return NextResponse.json(
          { success: false, error: `${f.label} is required` },
          { status: 400 },
        );
      }
    }

    if (!fullName || !email) {
      return NextResponse.json(
        { success: false, error: "Name and email are required" },
        { status: 400 },
      );
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { success: false, error: "Valid email required" },
        { status: 400 },
      );
    }

    const resumeField = fields.find(
      (f) => f.field_key === "resume" || f.field_type === "file",
    );
    let resume_file_name: string | null = null;
    let resume_path: string | null = null;
    let resume_size: number | null = null;
    let resumeText = "";
    const resume = form.get("resume") || (resumeField ? form.get(resumeField.field_key) : null);
    if (resume && resume instanceof File && resume.size > 0) {
      if (resume.size > MAX_RESUME_BYTES) {
        return NextResponse.json(
          { success: false, error: "Resume must be 8MB or smaller" },
          { status: 400 },
        );
      }
      const ext = path.extname(resume.name || "").toLowerCase() || ".pdf";
      if (![".pdf", ".doc", ".docx"].includes(ext)) {
        return NextResponse.json(
          { success: false, error: "Resume must be PDF, DOC, or DOCX" },
          { status: 400 },
        );
      }
      await fs.mkdir(UPLOAD_DIR, { recursive: true });
      const uniqueName = `${uuidv4()}${ext}`;
      const filePath = path.join(UPLOAD_DIR, uniqueName);
      const buf = Buffer.from(await resume.arrayBuffer());
      await fs.writeFile(filePath, buf);
      resume_file_name = resume.name || uniqueName;
      resume_path = `/uploads/recruitment/${uniqueName}`;
      resume_size = resume.size;

      // Prefer in-memory extract (same bytes as upload), then path re-read.
      try {
        resumeText = await extractTextFromResumeBuffer(buf, ext);
      } catch (err) {
        console.error("[apply] buffer CV extract failed:", err);
        resumeText = "";
      }
      if (!String(resumeText || "").trim()) {
        try {
          resumeText = await extractTextFromResumeFile(filePath);
        } catch (err) {
          console.error("[apply] path CV extract failed:", err);
          resumeText = "";
        }
      }
      if (!String(resumeText || "").trim()) {
        console.error(
          `[apply] empty CV text after extract (file=${resume_file_name}, bytes=${buf.length})`,
        );
      }
    } else if (resumeField?.required) {
      return NextResponse.json(
        { success: false, error: "Resume / CV is required" },
        { status: 400 },
      );
    }

    const match = scoreApplicationMatch({
      locationText,
      city,
      experienceYears:
        experienceYears != null && Number.isFinite(experienceYears)
          ? experienceYears
          : null,
      jobLocation: job.location,
      locationKeywords: job.location_keywords,
      minExperienceYears: Number(job.min_experience_years) || 0,
      jobTitle: job.title,
      jobDescription: job.description,
      jobRequirements: job.requirements,
      resumeText,
      candidateTitle: currentTitle,
      coverNote,
      resumeThreshold: Number(job.match_resume_threshold) || 80,
    });

    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip") ||
      null;

    const customAnswers: Record<string, string> = {};
    for (const f of fields) {
      if (f.is_system || f.field_type === "file") continue;
      if (answers[f.field_key]) customAnswers[f.field_key] = answers[f.field_key];
    }

    const id = await createApplication({
      job_id: job.id,
      full_name: fullName,
      email,
      phone: phone || null,
      city: city || null,
      location_text: locationText || null,
      experience_years:
        experienceYears != null && Number.isFinite(experienceYears)
          ? experienceYears
          : null,
      current_title: currentTitle || null,
      cover_note: coverNote || null,
      answers_json:
        Object.keys(customAnswers).length > 0
          ? JSON.stringify(customAnswers)
          : null,
      resume_file_name,
      resume_path,
      resume_size,
      match_status: match.match_status,
      match_score: match.match_score,
      resume_match_score: match.resume_match_score,
      resume_title_snippet: match.resume_title_snippet,
      resume_about: match.resume_about || null,
      resume_skills: match.resume_skills || null,
      match_highlight: match.match_highlight || null,
      match_notes: match.match_notes,
      source: "public_apply",
      ip_address: ip,
    });

    return NextResponse.json({
      success: true,
      id,
      match_status: match.match_status,
      resume_match_score: match.resume_match_score,
      message:
        match.match_status === "best_match"
          ? "Application received. Our team will review matching profiles."
          : "Application received. Thank you for applying.",
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Application failed";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
