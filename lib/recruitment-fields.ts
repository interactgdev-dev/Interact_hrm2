/** JD-relevant field presets + helpers for Post Builder / Google Form / apply. */

export type JobFieldType =
  | "short_text"
  | "paragraph"
  | "email"
  | "phone"
  | "number"
  | "file"
  | "url";

export type JobFormField = {
  id?: number;
  job_id?: number;
  field_key: string;
  label: string;
  field_type: JobFieldType;
  required: boolean;
  sort_order: number;
  is_system: boolean;
  options_json?: string | null;
};

export type FieldPreset = {
  field_key: string;
  label: string;
  field_type: JobFieldType;
  required: boolean;
  is_system: boolean;
  google_label?: string;
};

/** Canonical system labels used for Google Form sync mapping. */
export const SYSTEM_FIELD_LABELS = {
  full_name: "Full name",
  email: "Email",
  phone: "Phone",
  city: "City",
  location_text: "Current Address",
  experience_years: "Years of experience",
  current_title: "Current / last job title",
  cover_note: "Cover note / why you are a fit",
  resume: "Resume / CV",
  resume_link: "Resume link (Google Drive / Dropbox PDF link)",
} as const;

export const FIELD_PRESETS: FieldPreset[] = [
  {
    field_key: "full_name",
    label: SYSTEM_FIELD_LABELS.full_name,
    field_type: "short_text",
    required: true,
    is_system: true,
  },
  {
    field_key: "email",
    label: SYSTEM_FIELD_LABELS.email,
    field_type: "email",
    required: true,
    is_system: true,
  },
  {
    field_key: "phone",
    label: SYSTEM_FIELD_LABELS.phone,
    field_type: "phone",
    required: false,
    is_system: true,
  },
  {
    field_key: "city",
    label: SYSTEM_FIELD_LABELS.city,
    field_type: "short_text",
    required: true,
    is_system: true,
  },
  {
    field_key: "location_text",
    label: SYSTEM_FIELD_LABELS.location_text,
    field_type: "short_text",
    required: true,
    is_system: true,
  },
  {
    field_key: "experience_years",
    label: SYSTEM_FIELD_LABELS.experience_years,
    field_type: "number",
    required: true,
    is_system: true,
  },
  {
    field_key: "current_title",
    label: SYSTEM_FIELD_LABELS.current_title,
    field_type: "short_text",
    required: false,
    is_system: true,
  },
  {
    field_key: "cover_note",
    label: SYSTEM_FIELD_LABELS.cover_note,
    field_type: "paragraph",
    required: false,
    is_system: true,
  },
  {
    field_key: "resume",
    label: SYSTEM_FIELD_LABELS.resume,
    field_type: "file",
    required: true,
    is_system: true,
    google_label: SYSTEM_FIELD_LABELS.resume_link,
  },
];

export function defaultFieldsForNewJob(): JobFormField[] {
  return FIELD_PRESETS.map((p, i) => ({
    field_key: p.field_key,
    label: p.label,
    field_type: p.field_type,
    required: p.required,
    sort_order: i,
    is_system: p.is_system,
  }));
}

export function slugifyFieldKey(label: string): string {
  const base = String(label || "custom")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 60);
  return base || `custom_${Date.now().toString(36)}`;
}

export function googleLabelForField(field: JobFormField): string {
  if (field.field_key === "resume" || field.field_type === "file") {
    // Forms API cannot create native File upload questions — use Drive PDF link.
    return "Resume / CV (PDF — upload to Drive, paste share link)";
  }
  return field.label;
}
