import type { RowDataPacket } from "mysql2";
import { pool } from "@/lib/db";

export const REQUIRED_DOC_TYPES = [
  { type: "resume", label: "Resume" },
  { type: "cnic_front", label: "CNIC (front)" },
  { type: "cnic_back", label: "CNIC (back)" },
  { type: "photo", label: "Photo" },
  { type: "experience_letter", label: "Experience letter" },
  { type: "degree", label: "Educational / latest degree" },
  { type: "utility_bill", label: "Utility bill" },
] as const;

export type RequiredDocType = (typeof REQUIRED_DOC_TYPES)[number]["type"];
export type RequiredDocStatus = "missing" | "submitted" | "approved" | "rejected";

export const REQUIRED_DOC_TYPE_SET = new Set<string>(
  REQUIRED_DOC_TYPES.map((d) => d.type),
);

export const REQUIRED_DOC_ACCEPT_MIMES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
]);

export const REQUIRED_DOC_MAX_BYTES = 15 * 1024 * 1024;

let ensurePromise: Promise<void> | null = null;

export async function ensureRequiredDocumentsTable(): Promise<void> {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      await pool.execute(`
        CREATE TABLE IF NOT EXISTS hrm_employee_required_documents (
          id int(10) unsigned NOT NULL AUTO_INCREMENT,
          employee_id int(11) NOT NULL,
          doc_type varchar(32) NOT NULL,
          document_id int(10) unsigned DEFAULT NULL,
          status enum('submitted','approved','rejected') NOT NULL DEFAULT 'submitted',
          review_note varchar(500) DEFAULT NULL,
          reviewed_by varchar(128) DEFAULT NULL,
          reviewed_at timestamp NULL DEFAULT NULL,
          submitted_at timestamp NULL DEFAULT NULL,
          created_at timestamp NOT NULL DEFAULT current_timestamp(),
          updated_at timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
          PRIMARY KEY (id),
          UNIQUE KEY uq_hrm_emp_required_doc (employee_id, doc_type),
          KEY idx_hrm_emp_required_status (status),
          KEY idx_hrm_emp_required_document (document_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
    })().catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  await ensurePromise;
}

export type RequiredDocChecklistItem = {
  type: RequiredDocType;
  label: string;
  status: RequiredDocStatus;
  documentId: number | null;
  fileName: string | null;
  mimeType: string | null;
  reviewNote: string | null;
  submittedAt: string | null;
};

export async function loadRequiredDocumentChecklist(
  employeeId: number,
): Promise<RequiredDocChecklistItem[]> {
  await ensureRequiredDocumentsTable();
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT r.doc_type, r.document_id, r.status, r.review_note, r.submitted_at,
            d.file_name, d.mime_type, d.deleted_at
     FROM hrm_employee_required_documents r
     LEFT JOIN hrm_employee_documents d ON d.id = r.document_id
     WHERE r.employee_id = ?`,
    [employeeId],
  );

  const byType = new Map<string, RowDataPacket>();
  for (const row of rows) {
    byType.set(String(row.doc_type), row);
  }

  return REQUIRED_DOC_TYPES.map((def) => {
    const row = byType.get(def.type);
    const deleted = row?.deleted_at != null;
    const hasFile = row?.document_id != null && !deleted;
    let status: RequiredDocStatus = "missing";
    if (hasFile) {
      const raw = String(row?.status || "submitted");
      status =
        raw === "approved" || raw === "rejected" || raw === "submitted"
          ? raw
          : "submitted";
    }
    return {
      type: def.type,
      label: def.label,
      status,
      documentId: hasFile ? Number(row?.document_id) : null,
      fileName: hasFile && row?.file_name ? String(row.file_name) : null,
      mimeType: hasFile && row?.mime_type ? String(row.mime_type) : null,
      reviewNote: hasFile && row?.review_note ? String(row.review_note) : null,
      submittedAt:
        hasFile && row?.submitted_at ? String(row.submitted_at) : null,
    };
  });
}

export function checklistProgress(items: RequiredDocChecklistItem[]) {
  const requiredCount = items.length;
  const missingCount = items.filter(
    (i) => i.status === "missing" || i.status === "rejected",
  ).length;
  const submittedCount = requiredCount - missingCount;
  const approvedCount = items.filter((i) => i.status === "approved").length;
  return { requiredCount, missingCount, submittedCount, approvedCount };
}

export function viewerEmployeeIdFromRequest(req: {
  headers: Headers;
  url?: string;
}): string {
  return (
    req.headers.get("x-hrm-employee-id") ||
    req.headers.get("x-employee-id") ||
    ""
  ).trim();
}
