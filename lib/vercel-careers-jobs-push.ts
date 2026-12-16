import "server-only";
import {
  ensureJobFormFields,
  listJobOpenings,
} from "@/lib/recruitment";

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

/**
 * Replace Vercel open-positions catalog with current HRM open jobs only
 * (full JD + form fields). Stop Hiring → job omitted → removed on public site.
 */
export async function pushOpenJobsToVercelCareers(): Promise<{
  count: number;
  error?: string;
}> {
  if (!pullEnabled()) return { count: 0, error: "pull disabled" };
  const base = pullBase();
  const key = pullKey();
  if (!base || !key) {
    return { count: 0, error: "VERCEL_CAREERS_PULL_URL/KEY missing" };
  }

  try {
    const open = await listJobOpenings({ status: "open" });
    const jobs = [];
    for (const j of open) {
      const slug = String(j.slug || "").trim();
      if (!slug || slug === "website-careers-inbox") continue;
      const fields = await ensureJobFormFields(j.id);
      jobs.push({
        id: j.id,
        slug,
        title: j.title,
        company: j.company || "Interact Global",
        department: j.department || null,
        location: j.location || "",
        employment_type: j.employment_type || null,
        min_experience_years: j.min_experience_years ?? 0,
        brand_tagline: j.brand_tagline || null,
        description: j.description || null,
        requirements: j.requirements || null,
        cover_image_url: j.cover_image_url || null,
        fields: fields.map((f) => ({
          field_key: f.field_key,
          label: f.label,
          field_type: f.field_type,
          required: f.required,
          sort_order: f.sort_order,
          is_system: f.is_system,
        })),
      });
    }

    const res = await fetch(`${base}/api/jobs/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-IG-HRM-Key": key,
      },
      body: JSON.stringify({ jobs }),
      cache: "no-store",
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`jobs sync ${res.status}: ${text.slice(0, 200)}`);
    }
    const data = (await res.json()) as { count?: number };
    return { count: Number(data.count ?? jobs.length) };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { count: 0, error: msg };
  }
}
