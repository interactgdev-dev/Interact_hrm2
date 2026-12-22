import { NextRequest, NextResponse } from "next/server";
import { isAdminLoginId } from "@/lib/admin-settings";
import {
  googleRecruitmentCredsStatus,
  setGoogleFormHiringState,
} from "@/lib/google-recruitment-forms";
import { FIELD_PRESETS, type JobFormField } from "@/lib/recruitment-fields";
import {
  createJobOpening,
  deleteJobOpening,
  ensureGoogleFormForJob,
  ensureJobFormFields,
  ensureNetworkAdminJob,
  getApplicationById,
  getJobById,
  listApplications,
  listJobFormFields,
  listJobOpenings,
  reclassifyNearThresholdPending,
  reevaluateLahoreLocationRejects,
  rematchApplicationsForJob,
  reparseApplicationCv,
  syncAllOpenJobGoogleApplications,
  syncGoogleFormApplications,
  uniqueJobSlug,
  updateApplicationMatchStatus,
  updateJobOpening,
  viewerRecruitmentAccess,
} from "@/lib/recruitment";
import { registerWordpressCareersCron } from "@/lib/register-wordpress-careers-cron";
import { registerVercelCareersCron } from "@/lib/register-vercel-careers-cron";
import { pushOpenJobsToVercelCareers } from "@/lib/vercel-careers-jobs-push";

registerWordpressCareersCron();
registerVercelCareersCron();

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Immediate open-positions sync to public Vercel careers (Stop Hiring / create / delete). */
async function syncCareersCatalogNow(): Promise<{
  careers_synced: number;
  careers_sync_error?: string;
}> {
  const r = await pushOpenJobsToVercelCareers();
  if (r.error) {
    console.warn("[vercel-careers] immediate jobs push:", r.error);
    return { careers_synced: 0, careers_sync_error: r.error };
  }
  return { careers_synced: r.count };
}

function viewerIdFrom(req: NextRequest, body?: Record<string, unknown>): string {
  return String(
    body?.viewerId ??
      body?.viewer_id ??
      req.nextUrl.searchParams.get("viewerId") ??
      req.headers.get("x-employee-id") ??
      req.headers.get("x-hrm-employee-id") ??
      "",
  ).trim();
}

function isAdminPortalRequest(
  req: NextRequest,
  body?: Record<string, unknown>,
): boolean {
  if (req.headers.get("x-hrm-portal") === "admin") return true;
  const loginId = String(
    body?.loginId ??
      req.nextUrl.searchParams.get("loginId") ??
      req.headers.get("x-hrm-login-id") ??
      "",
  ).trim();
  return Boolean(loginId && isAdminLoginId(loginId));
}

function parseFields(raw: unknown): JobFormField[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .map((f: any, i: number) => ({
      field_key: String(f.field_key || "").trim(),
      label: String(f.label || "").trim(),
      field_type: String(f.field_type || "short_text").trim() as JobFormField["field_type"],
      required: Boolean(f.required),
      sort_order: Number(f.sort_order) || i,
      is_system: Boolean(f.is_system),
      options_json: f.options_json ? String(f.options_json) : null,
    }))
    .filter((f) => f.field_key && f.label);
}

export async function GET(req: NextRequest) {
  try {
    const viewerId = viewerIdFrom(req);
    const access = await viewerRecruitmentAccess(viewerId, {
      isAdminPortal: isAdminPortalRequest(req),
    });
    if (!access.ok) {
      return NextResponse.json(
        { success: false, error: access.error || "Forbidden" },
        { status: 403 },
      );
    }

    await ensureNetworkAdminJob();
    await reclassifyNearThresholdPending();
    await reevaluateLahoreLocationRejects();

    const { searchParams } = req.nextUrl;
    const view = String(searchParams.get("view") || "overview").toLowerCase();
    const jobId = Number(searchParams.get("job_id") || 0) || undefined;
    const matchStatus = String(searchParams.get("match_status") || "").trim();
    const q = String(searchParams.get("q") || "").trim();

    const jobs = await listJobOpenings();
    const google = googleRecruitmentCredsStatus();

    if (view === "presets") {
      return NextResponse.json({
        success: true,
        presets: FIELD_PRESETS,
        canManage: access.canManage,
      });
    }

    if (view === "job" && jobId) {
      const job = await getJobById(jobId);
      if (!job) {
        return NextResponse.json(
          { success: false, error: "Job not found" },
          { status: 404 },
        );
      }
      const fields = await ensureJobFormFields(job.id);
      return NextResponse.json({
        success: true,
        job,
        fields,
        presets: FIELD_PRESETS,
        canManage: access.canManage,
        googleConfigured: google.configured,
        googleServiceEmail: google.clientEmail || null,
      });
    }

    if (view === "jobs") {
      return NextResponse.json({
        success: true,
        jobs,
        canManage: access.canManage,
      });
    }

    if (view === "application") {
      const appId = Number(searchParams.get("id") || 0);
      if (!appId) {
        return NextResponse.json(
          { success: false, error: "Application id required" },
          { status: 400 },
        );
      }
      let application = await getApplicationById(appId);
      if (!application) {
        return NextResponse.json(
          { success: false, error: "Application not found" },
          { status: 404 },
        );
      }
      const needsCvRead =
        Number(application.resume_match_score || 0) <= 0 ||
        !String(application.resume_about || "").trim() ||
        !String(application.resume_skills || "").trim() ||
        !application.created_at;
      if (needsCvRead && (application.resume_path || application.resume_url)) {
        application = (await reparseApplicationCv(appId)) || application;
      }
      return NextResponse.json({
        success: true,
        application,
        canManage: access.canManage,
      });
    }

    const applications = await listApplications({
      jobId,
      matchStatus: matchStatus || undefined,
      q: q || undefined,
      limit: 150,
    });

    const summary = {
      jobs_open: jobs.filter((j) => j.status === "open").length,
      applications: applications.length,
      best_match: applications.filter((a) => a.match_status === "best_match")
        .length,
      pending_review: applications.filter(
        (a) => a.match_status === "pending_review",
      ).length,
      discarded: applications.filter((a) => a.match_status === "discarded")
        .length,
    };

    let fields: JobFormField[] = [];
    if (jobId) {
      fields = await listJobFormFields(jobId);
    }

    return NextResponse.json({
      success: true,
      jobs,
      applications,
      summary,
      fields,
      presets: FIELD_PRESETS,
      canManage: access.canManage,
      googleConfigured: google.configured,
      googleError: google.configured ? null : google.error || null,
      googleServiceEmail: google.clientEmail || null,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Failed to load recruitment";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const viewerId = viewerIdFrom(req, body);
    const access = await viewerRecruitmentAccess(viewerId, {
      isAdminPortal: isAdminPortalRequest(req, body),
    });
    if (!access.ok || !access.canManage) {
      return NextResponse.json(
        { success: false, error: access.error || "Manage permission required" },
        { status: 403 },
      );
    }

    const action = String(body.action || "").trim();

    if (action === "create_job") {
      const title = String(body.title || "").trim();
      const location = String(body.location || "").trim();
      if (!title || !location) {
        return NextResponse.json(
          { success: false, error: "title and location required" },
          { status: 400 },
        );
      }
      const slug =
        String(body.slug || "").trim() || (await uniqueJobSlug(title));
      const fields = parseFields(body.fields);
      const id = await createJobOpening({
        slug,
        title,
        department: String(body.department || "").trim() || null,
        company: String(body.company || "Interact Global").trim(),
        location,
        location_keywords:
          String(body.location_keywords || "").trim() || null,
        employment_type: String(body.employment_type || "Full-time").trim(),
        min_experience_years: Number(body.min_experience_years) || 0,
        description: String(body.description || "").trim() || null,
        requirements: String(body.requirements || "").trim() || null,
        status: String(body.status || "open").trim() || "open",
        cover_image_url: String(body.cover_image_url || "").trim() || null,
        brand_tagline: String(body.brand_tagline || "").trim() || null,
        match_resume_threshold: Number(body.match_resume_threshold) || 80,
        created_by_employee_id: /^\d+$/.test(viewerId) ? Number(viewerId) : null,
        fields,
      });
      // Careers apply URL is the share link — Google Form is optional (manual retry).
      const job = await getJobById(id);
      const jobFields = await listJobFormFields(id);
      const origin = req.nextUrl.origin;
      const careers_apply_url = job?.slug
        ? `${origin}/careers/apply/${encodeURIComponent(job.slug)}`
        : null;
      const careers = await syncCareersCatalogNow();
      return NextResponse.json({
        success: true,
        job,
        fields: jobFields,
        careers_apply_url,
        google_form_url: job?.google_form_url || null,
        ...careers,
      });
    }

    if (action === "update_job") {
      const jobId = Number(body.job_id || 0);
      if (!jobId) {
        return NextResponse.json(
          { success: false, error: "job_id required" },
          { status: 400 },
        );
      }
      const fields = parseFields(body.fields);
      const ok = await updateJobOpening(jobId, {
        title: body.title != null ? String(body.title) : undefined,
        department:
          body.department !== undefined
            ? String(body.department || "").trim() || null
            : undefined,
        company: body.company != null ? String(body.company) : undefined,
        location: body.location != null ? String(body.location) : undefined,
        location_keywords:
          body.location_keywords !== undefined
            ? String(body.location_keywords || "").trim() || null
            : undefined,
        employment_type:
          body.employment_type != null
            ? String(body.employment_type)
            : undefined,
        min_experience_years:
          body.min_experience_years != null
            ? Number(body.min_experience_years)
            : undefined,
        description:
          body.description !== undefined
            ? String(body.description || "").trim() || null
            : undefined,
        requirements:
          body.requirements !== undefined
            ? String(body.requirements || "").trim() || null
            : undefined,
        status: body.status != null ? String(body.status) : undefined,
        cover_image_url:
          body.cover_image_url !== undefined
            ? String(body.cover_image_url || "").trim() || null
            : undefined,
        brand_tagline:
          body.brand_tagline !== undefined
            ? String(body.brand_tagline || "").trim() || null
            : undefined,
        match_resume_threshold:
          body.match_resume_threshold != null
            ? Number(body.match_resume_threshold)
            : undefined,
        fields,
      });
      if (!ok) {
        return NextResponse.json(
          { success: false, error: "Job not found" },
          { status: 404 },
        );
      }
      // Re-score CVs with updated JD / threshold (score % is threshold-independent;
      // status best/pending/discarded uses the new threshold).
      const rematched = await rematchApplicationsForJob(jobId);
      const job = await getJobById(jobId);
      const jobFields = await listJobFormFields(jobId);
      const origin = req.nextUrl.origin;
      const careers_apply_url = job?.slug
        ? `${origin}/careers/apply/${encodeURIComponent(job.slug)}`
        : null;
      const careers = await syncCareersCatalogNow();
      return NextResponse.json({
        success: true,
        job,
        fields: jobFields,
        careers_apply_url,
        google_form_url: job?.google_form_url || null,
        rematched,
        ...careers,
      });
    }

    if (action === "sync_all_open_jobs") {
      const sync = await syncAllOpenJobGoogleApplications();
      return NextResponse.json({
        success: true,
        jobs: sync.jobs,
        imported: sync.imported,
        updated: sync.updated,
        skipped: sync.skipped,
        errors: sync.errors,
      });
    }

    if (action === "rematch_job") {
      const rid = Number(body.job_id || 0);
      if (!rid) {
        return NextResponse.json(
          { success: false, error: "job_id required" },
          { status: 400 },
        );
      }
      const job = await getJobById(rid);
      if (!job) {
        return NextResponse.json(
          { success: false, error: "Job not found" },
          { status: 404 },
        );
      }
      const rematched = await rematchApplicationsForJob(rid);
      return NextResponse.json({ success: true, rematched, job_id: rid });
    }

    const jobId = Number(body.job_id || 0);
    if (!jobId) {
      return NextResponse.json(
        { success: false, error: "job_id required" },
        { status: 400 },
      );
    }
    const job = await getJobById(jobId);
    if (!job) {
      return NextResponse.json(
        { success: false, error: "Job not found" },
        { status: 404 },
      );
    }

    if (action === "delete_job") {
      const ok = await deleteJobOpening(jobId);
      if (!ok) {
        return NextResponse.json(
          { success: false, error: "Job not found" },
          { status: 404 },
        );
      }
      const careers = await syncCareersCatalogNow();
      return NextResponse.json({ success: true, deleted: jobId, ...careers });
    }

    if (action === "create_google_form") {
      const force = Boolean(body.force);
      const result = await ensureGoogleFormForJob(job, {
        forceRecreate: force,
      });
      if (result.error && !result.job.google_form_url) {
        return NextResponse.json(
          { success: false, error: result.error },
          { status: 400 },
        );
      }
      return NextResponse.json({
        success: true,
        created: result.created,
        job: result.job,
        google_form_url: result.job.google_form_url,
        google_form_edit_url: result.job.google_form_edit_url,
        needs_file_upload: result.needs_file_upload,
        has_file_upload: result.has_file_upload,
        googleServiceEmail: googleRecruitmentCredsStatus().clientEmail || null,
      });
    }

    if (action === "set_hiring_state") {
      const next =
        String(body.state || body.status || "").toLowerCase() === "paused"
          ? "paused"
          : "open";
      const ok = await updateJobOpening(jobId, { status: next });
      if (!ok) {
        return NextResponse.json(
          { success: false, error: "Job not found" },
          { status: 404 },
        );
      }
      const updated = await getJobById(jobId);
      let google_form_warning: string | null = null;
      if (updated?.google_form_id) {
        const g = await setGoogleFormHiringState(
          updated,
          next === "open",
        );
        if (!g.ok) {
          google_form_warning =
            g.error ||
            "Could not update Google Form open/closed state — check form sharing";
        }
      }
      // Immediate: paused jobs drop off Vercel open positions; resume republishes.
      const careers = await syncCareersCatalogNow();
      return NextResponse.json({
        success: true,
        job: updated,
        status: next,
        google_form_warning,
        ...careers,
      });
    }

    if (action === "sync_google_form") {
      if (String(job.status || "").toLowerCase() !== "open") {
        return NextResponse.json(
          {
            success: false,
            error:
              "Hiring is paused for this job — resume Hiring to sync new CVs",
          },
          { status: 400 },
        );
      }
      let working = job;
      if (!working.google_form_id) {
        const created = await ensureGoogleFormForJob(job);
        if (created.error && !created.job.google_form_id) {
          return NextResponse.json(
            { success: false, error: created.error },
            { status: 400 },
          );
        }
        working = created.job;
      }
      const sync = await syncGoogleFormApplications(working);
      if (sync.error) {
        return NextResponse.json(
          { success: false, error: sync.error },
          { status: 400 },
        );
      }
      return NextResponse.json({
        success: true,
        imported: sync.imported,
        skipped: sync.skipped,
        updated: sync.updated || 0,
        google_form_url: working.google_form_url,
      });
    }

    return NextResponse.json(
      { success: false, error: "Unknown action" },
      { status: 400 },
    );
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Action failed";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const viewerId = viewerIdFrom(req, body);
    const access = await viewerRecruitmentAccess(viewerId, {
      isAdminPortal: isAdminPortalRequest(req, body),
    });
    if (!access.ok || !access.canManage) {
      return NextResponse.json(
        { success: false, error: access.error || "Manage permission required" },
        { status: 403 },
      );
    }

    const id = Number(body.id || body.application_id || 0);
    const matchStatus = String(body.match_status || "").trim();
    if (
      !id ||
      !["best_match", "pending_review", "discarded"].includes(matchStatus)
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            "id and match_status (best_match|pending_review|discarded) required",
        },
        { status: 400 },
      );
    }
    const ok = await updateApplicationMatchStatus(id, matchStatus);
    if (!ok) {
      return NextResponse.json(
        { success: false, error: "Application not found" },
        { status: 404 },
      );
    }
    return NextResponse.json({ success: true });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Update failed";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
