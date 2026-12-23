import { NextRequest, NextResponse } from "next/server";
import path from "path";
import fs from "fs/promises";
import { v4 as uuidv4 } from "uuid";
import type { RowDataPacket, ResultSetHeader } from "mysql2";
import { pool } from "@/lib/db";
import { EMPLOYEE_FILES_DIR } from "@/lib/document-constants";
import {
  logDocumentAudit,
  resolveEmployeeNumericId,
} from "@/lib/employee-documents";
import {
  REQUIRED_DOC_ACCEPT_MIMES,
  REQUIRED_DOC_MAX_BYTES,
  REQUIRED_DOC_TYPE_SET,
  checklistProgress,
  ensureRequiredDocumentsTable,
  loadRequiredDocumentChecklist,
  viewerEmployeeIdFromRequest,
  type RequiredDocType,
} from "@/lib/employee-required-documents";
import { latestDocumentReminderAt } from "@/lib/employee-document-reminders";

async function resolveNumericId(raw: string): Promise<number | null> {
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return n;
  return resolveEmployeeNumericId(raw);
}

async function assertOwnEmployee(
  req: NextRequest,
  employeeIdRaw: string,
): Promise<{ employeeId: number } | NextResponse> {
  const viewerRaw = viewerEmployeeIdFromRequest(req);
  if (!viewerRaw) {
    return NextResponse.json(
      { success: false, error: "Employee login required" },
      { status: 401 },
    );
  }
  const viewerId = await resolveNumericId(viewerRaw);
  const employeeId = await resolveNumericId(employeeIdRaw);
  if (!viewerId || !employeeId) {
    return NextResponse.json(
      { success: false, error: "Invalid employee" },
      { status: 400 },
    );
  }
  if (viewerId !== employeeId) {
    return NextResponse.json(
      { success: false, error: "You can only manage your own documents" },
      { status: 403 },
    );
  }
  return { employeeId };
}

function inferMime(file: File): string {
  const mime = (file.type || "").toLowerCase();
  if (mime) return mime;
  const ext = path.extname(file.name || "").toLowerCase();
  if (ext === ".pdf") return "application/pdf";
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "application/octet-stream";
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const employeeIdParam = String(searchParams.get("employeeId") || "").trim();
    if (!employeeIdParam) {
      return NextResponse.json(
        { success: false, error: "employeeId required" },
        { status: 400 },
      );
    }
    const auth = await assertOwnEmployee(req, employeeIdParam);
    if (auth instanceof NextResponse) return auth;

    const documents = await loadRequiredDocumentChecklist(auth.employeeId);
    const progress = checklistProgress(documents);

    const [nameRows] = await pool.execute<RowDataPacket[]>(
      `SELECT first_name, last_name FROM hrm_employees WHERE id = ? LIMIT 1`,
      [auth.employeeId],
    );
    const firstName = String(nameRows[0]?.first_name || "").trim();
    const fullName = `${nameRows[0]?.first_name || ""} ${nameRows[0]?.last_name || ""}`.trim();

    const lastReminderAt = await latestDocumentReminderAt(auth.employeeId);

    return NextResponse.json({
      success: true,
      employeeId: auth.employeeId,
      firstName,
      fullName,
      documents,
      lastReminderAt,
      ...progress,
    });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Failed to load documents",
      },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    await ensureRequiredDocumentsTable();
    const formData = await req.formData();
    const employeeIdRaw = String(formData.get("employeeId") || "").trim();
    const docType = String(formData.get("docType") || "").trim();
    const actorLogin = String(formData.get("actorLogin") || "");
    const file = formData.get("file");

    if (!employeeIdRaw || !docType || !(file instanceof File)) {
      return NextResponse.json(
        { success: false, error: "employeeId, docType and file are required" },
        { status: 400 },
      );
    }
    if (!REQUIRED_DOC_TYPE_SET.has(docType)) {
      return NextResponse.json(
        { success: false, error: "Unknown document type" },
        { status: 400 },
      );
    }

    const auth = await assertOwnEmployee(req, employeeIdRaw);
    if (auth instanceof NextResponse) return auth;
    const employeeId = auth.employeeId;

    if (file.size <= 0) {
      return NextResponse.json(
        { success: false, error: "Empty file" },
        { status: 400 },
      );
    }
    if (file.size > REQUIRED_DOC_MAX_BYTES) {
      return NextResponse.json(
        { success: false, error: `${file.name} exceeds 15MB limit` },
        { status: 400 },
      );
    }
    const mime = inferMime(file);
    if (!REQUIRED_DOC_ACCEPT_MIMES.has(mime)) {
      return NextResponse.json(
        { success: false, error: "Only PDF, JPG, PNG or WEBP files are allowed" },
        { status: 400 },
      );
    }

    const [existingRows] = await pool.execute<RowDataPacket[]>(
      `SELECT r.id, r.status, r.document_id, d.deleted_at
       FROM hrm_employee_required_documents r
       LEFT JOIN hrm_employee_documents d ON d.id = r.document_id
       WHERE r.employee_id = ? AND r.doc_type = ?
       LIMIT 1`,
      [employeeId, docType],
    );
    const existing = existingRows[0];
    const hasLiveFile =
      existing?.document_id != null && existing?.deleted_at == null;
    const currentStatus = hasLiveFile
      ? String(existing?.status || "submitted")
      : "missing";
    if (currentStatus === "submitted" || currentStatus === "approved") {
      return NextResponse.json(
        {
          success: false,
          error:
            currentStatus === "approved"
              ? "This document is already approved."
              : "This document is waiting for HR review.",
        },
        { status: 409 },
      );
    }

    const uploadRoot = path.join(process.cwd(), "public", "uploads", EMPLOYEE_FILES_DIR);
    await fs.mkdir(uploadRoot, { recursive: true });
    const ext = path.extname(file.name) || (mime === "application/pdf" ? ".pdf" : ".jpg");
    const unique = `${uuidv4()}${ext}`;
    const relPath = `/uploads/${EMPLOYEE_FILES_DIR}/${unique}`;
    const absPath = path.join(uploadRoot, unique);
    const buf = Buffer.from(await file.arrayBuffer());
    await fs.writeFile(absPath, buf);

    const [insert] = await pool.execute<ResultSetHeader>(
      `INSERT INTO hrm_employee_documents
        (employee_id, folder_type, source_type, file_name, file_path, mime_type, file_size,
         uploaded_by_employee_id, uploaded_by_hr, is_readonly)
       VALUES (?, 'personal_upload', 'employee_upload', ?, ?, ?, ?, ?, NULL, 0)`,
      [employeeId, file.name, relPath, mime, file.size, employeeId],
    );
    const documentId = Number(insert.insertId);

    await pool.execute(
      `INSERT INTO hrm_employee_required_documents
        (employee_id, doc_type, document_id, status, review_note, reviewed_by, reviewed_at, submitted_at)
       VALUES (?, ?, ?, 'submitted', NULL, NULL, NULL, NOW())
       ON DUPLICATE KEY UPDATE
         document_id = VALUES(document_id),
         status = 'submitted',
         review_note = NULL,
         reviewed_by = NULL,
         reviewed_at = NULL,
         submitted_at = NOW()`,
      [employeeId, docType, documentId],
    );

    if (existing?.document_id && Number(existing.document_id) !== documentId) {
      await pool.execute(
        `UPDATE hrm_employee_documents
         SET deleted_at = NOW(), deleted_by = ?
         WHERE id = ? AND employee_id = ?`,
        [actorLogin || String(employeeId), Number(existing.document_id), employeeId],
      );
    }

    await logDocumentAudit({
      documentId,
      employeeId,
      action: "upload",
      actorType: "employee",
      actorId: actorLogin || String(employeeId),
      meta: { requiredDocType: docType as RequiredDocType },
    });

    const documents = await loadRequiredDocumentChecklist(employeeId);
    return NextResponse.json({
      success: true,
      documents,
      ...checklistProgress(documents),
    });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Upload failed",
      },
      { status: 500 },
    );
  }
}
