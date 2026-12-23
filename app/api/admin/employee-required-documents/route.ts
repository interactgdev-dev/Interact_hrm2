import { NextRequest, NextResponse } from "next/server";
import path from "path";
import fs from "fs/promises";
import { v4 as uuidv4 } from "uuid";
import type { RowDataPacket, ResultSetHeader } from "mysql2";
import { pool } from "@/lib/db";
import { EMPLOYEE_FILES_DIR } from "@/lib/document-constants";
import { logDocumentAudit } from "@/lib/employee-documents";
import {
  REQUIRED_DOC_ACCEPT_MIMES,
  REQUIRED_DOC_MAX_BYTES,
  REQUIRED_DOC_TYPE_SET,
  checklistProgress,
  ensureRequiredDocumentsTable,
  loadRequiredDocumentChecklist,
  type RequiredDocType,
} from "@/lib/employee-required-documents";
import {
  employeeInViewerScope,
  resolveChecklistViewer,
} from "@/lib/employee-document-checklist";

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

export async function POST(req: NextRequest) {
  try {
    const viewer = resolveChecklistViewer(req);
    if (!viewer) {
      return NextResponse.json(
        { success: false, error: "Viewer login required" },
        { status: 401 },
      );
    }

    const formData = await req.formData();
    const employeeId = Number(formData.get("employeeId"));
    const docType = String(formData.get("docType") || "").trim();
    const actorLogin = String(formData.get("actorLogin") || viewer.actor).slice(0, 128);
    const file = formData.get("file");

    if (!Number.isFinite(employeeId) || employeeId <= 0 || !docType || !(file instanceof File)) {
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

    const inScope = await employeeInViewerScope(viewer, employeeId);
    if (!inScope) {
      return NextResponse.json(
        { success: false, error: "Out of scope for this employee" },
        { status: 403 },
      );
    }

    if (file.size <= 0) {
      return NextResponse.json({ success: false, error: "Empty file" }, { status: 400 });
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

    await ensureRequiredDocumentsTable();
    const [existingRows] = await pool.execute<RowDataPacket[]>(
      `SELECT r.id, r.document_id
       FROM hrm_employee_required_documents r
       WHERE r.employee_id = ? AND r.doc_type = ?
       LIMIT 1`,
      [employeeId, docType],
    );
    const existing = existingRows[0];

    const uploadRoot = path.join(process.cwd(), "public", "uploads", EMPLOYEE_FILES_DIR);
    await fs.mkdir(uploadRoot, { recursive: true });
    const ext = path.extname(file.name) || (mime === "application/pdf" ? ".pdf" : ".jpg");
    const unique = `${uuidv4()}${ext}`;
    const relPath = `/uploads/${EMPLOYEE_FILES_DIR}/${unique}`;
    const absPath = path.join(uploadRoot, unique);
    await fs.writeFile(absPath, Buffer.from(await file.arrayBuffer()));

    const [insert] = await pool.execute<ResultSetHeader>(
      `INSERT INTO hrm_employee_documents
        (employee_id, folder_type, source_type, file_name, file_path, mime_type, file_size,
         uploaded_by_employee_id, uploaded_by_hr, is_readonly)
       VALUES (?, 'personal_upload', 'hr_required', ?, ?, ?, ?, NULL, ?, 1)`,
      [employeeId, file.name, relPath, mime, file.size, actorLogin || "hr"],
    );
    const documentId = Number(insert.insertId);
    if (!Number.isFinite(documentId) || documentId <= 0) {
      return NextResponse.json(
        { success: false, error: "Could not save the uploaded file" },
        { status: 500 },
      );
    }

    await pool.execute(
      `INSERT INTO hrm_employee_required_documents
        (employee_id, doc_type, document_id, status, review_note, reviewed_by, reviewed_at, submitted_at)
       VALUES (?, ?, ?, 'approved', NULL, ?, NOW(), NOW())
       ON DUPLICATE KEY UPDATE
         document_id = VALUES(document_id),
         status = 'approved',
         review_note = NULL,
         reviewed_by = VALUES(reviewed_by),
         reviewed_at = NOW(),
         submitted_at = NOW()`,
      [employeeId, docType, documentId, actorLogin || "hr"],
    );

    if (existing?.document_id && Number(existing.document_id) !== documentId) {
      await pool.execute(
        `UPDATE hrm_employee_documents
         SET deleted_at = NOW(), deleted_by = ?
         WHERE id = ? AND employee_id = ?`,
        [actorLogin || "hr", Number(existing.document_id), employeeId],
      );
    }

    await logDocumentAudit({
      documentId,
      employeeId,
      action: "upload",
      actorType: "hr",
      actorId: actorLogin || "hr",
      meta: { requiredDocType: docType as RequiredDocType, uploadedByHr: true },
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

export async function PATCH(req: NextRequest) {
  try {
    const viewer = resolveChecklistViewer(req);
    if (!viewer) {
      return NextResponse.json(
        { success: false, error: "Viewer login required" },
        { status: 401 },
      );
    }

    const body = await req.json().catch(() => ({}));
    const employeeId = Number(body?.employeeId);
    const docType = String(body?.docType || "").trim();
    const action = String(body?.action || "").trim();
    const note = String(body?.note || "").trim().slice(0, 500);
    const actorLogin = String(body?.actorLogin || viewer.actor).slice(0, 128);

    if (!Number.isFinite(employeeId) || employeeId <= 0 || !docType) {
      return NextResponse.json(
        { success: false, error: "employeeId and docType are required" },
        { status: 400 },
      );
    }
    if (!REQUIRED_DOC_TYPE_SET.has(docType)) {
      return NextResponse.json(
        { success: false, error: "Unknown document type" },
        { status: 400 },
      );
    }
    if (action !== "approve" && action !== "reject") {
      return NextResponse.json(
        { success: false, error: "action must be approve or reject" },
        { status: 400 },
      );
    }
    if (action === "reject" && !note) {
      return NextResponse.json(
        { success: false, error: "Please enter a reason the employee will see" },
        { status: 400 },
      );
    }

    const inScope = await employeeInViewerScope(viewer, employeeId);
    if (!inScope) {
      return NextResponse.json(
        { success: false, error: "Out of scope for this employee" },
        { status: 403 },
      );
    }

    await ensureRequiredDocumentsTable();
    const [rows] = await pool.execute<RowDataPacket[]>(
      `SELECT r.id, r.status, r.document_id, d.deleted_at
       FROM hrm_employee_required_documents r
       LEFT JOIN hrm_employee_documents d ON d.id = r.document_id
       WHERE r.employee_id = ? AND r.doc_type = ?
       LIMIT 1`,
      [employeeId, docType],
    );
    const row = rows[0];
    const hasFile = row?.document_id != null && row?.deleted_at == null;
    if (!hasFile) {
      return NextResponse.json(
        { success: false, error: "No uploaded file to review" },
        { status: 404 },
      );
    }

    const current = String(row.status || "submitted");
    if (action === "approve" && current !== "submitted") {
      return NextResponse.json(
        {
          success: false,
          error:
            current === "approved"
              ? "This document is already approved."
              : "Only a submitted document can be approved.",
        },
        { status: 409 },
      );
    }

    const nextStatus = action === "approve" ? "approved" : "rejected";
    await pool.execute(
      `UPDATE hrm_employee_required_documents
       SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = NOW()
       WHERE id = ?`,
      [nextStatus, action === "reject" ? note : null, actorLogin, Number(row.id)],
    );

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
        error: err instanceof Error ? err.message : "Review failed",
      },
      { status: 500 },
    );
  }
}
