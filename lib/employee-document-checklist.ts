import type { RowDataPacket } from "mysql2";
import { pool } from "@/lib/db";
import {
  REQUIRED_DOC_TYPES,
  ensureRequiredDocumentsTable,
  type RequiredDocStatus,
  type RequiredDocType,
} from "@/lib/employee-required-documents";
import { latestDocumentRemindersByEmployee } from "@/lib/employee-document-reminders";
import {
  resolveViewerDataScope,
  rowInViewerScope,
} from "@/lib/access-control/data-scope";
import { ADMIN_ACTOR_COOKIE } from "@/lib/admin-activity-log";
import { isAdminLoginId } from "@/lib/admin-settings";

export type ChecklistViewer = {
  admin: boolean;
  viewerId: string;
  actor: string;
};

export type ChecklistDocCell = {
  type: RequiredDocType;
  label: string;
  status: RequiredDocStatus;
  documentId: number | null;
  fileName: string | null;
  mimeType: string | null;
  reviewNote: string | null;
};

export type ChecklistLetter = {
  issued: boolean;
  documentId: number | null;
  fileName: string | null;
  mimeType: string | null;
  count: number;
};

export type ChecklistEmployeeRow = {
  id: number;
  name: string;
  employeeCode: string | null;
  department: string | null;
  docs: ChecklistDocCell[];
  approvedCount: number;
  submittedCount: number;
  missingCount: number;
  rejectedCount: number;
  status: "complete" | "review" | "incomplete";
  hrLettersPending: boolean;
  contract: ChecklistLetter;
  openingLetter: ChecklistLetter;
  evaluation: ChecklistLetter;
  warnings: ChecklistLetter;
  lastReminderAt: string | null;
};

type EmpRow = {
  id: number;
  first_name: string | null;
  last_name: string | null;
  employee_code: string | null;
  status?: string | null;
  department_name: string | null;
};

function employeeIsListed(status: unknown): boolean {
  const raw = String(status ?? "").trim().toLowerCase();
  return !raw || raw === "active" || raw === "enabled";
}

function emptyLetter(): ChecklistLetter {
  return {
    issued: false,
    documentId: null,
    fileName: null,
    mimeType: null,
    count: 0,
  };
}

function addLetter(target: ChecklistLetter, doc: {
  id: number;
  fileName: string | null;
  mimeType: string | null;
}) {
  target.issued = true;
  target.count += 1;
  if (!target.documentId) {
    target.documentId = doc.id;
    target.fileName = doc.fileName;
    target.mimeType = doc.mimeType;
  }
}

function nameHas(fileName: string, patterns: RegExp[]) {
  const n = fileName.toLowerCase();
  return patterns.some((re) => re.test(n));
}

export function adminActorFromChecklistRequest(req: {
  cookies?: { get?: (name: string) => { value?: string } | undefined };
}): string {
  const cookie = String(req.cookies?.get?.(ADMIN_ACTOR_COOKIE)?.value || "").trim();
  return cookie && isAdminLoginId(cookie) ? cookie : "";
}

export function resolveChecklistViewer(req: {
  headers: Headers;
  cookies?: { get?: (name: string) => { value?: string } | undefined };
  nextUrl?: { searchParams: URLSearchParams };
  url?: string;
}): ChecklistViewer | null {
  const admin = adminActorFromChecklistRequest(req);
  if (admin) {
    return { admin: true, viewerId: "", actor: admin };
  }
  const viewerId = viewerIdFromChecklistRequest(req);
  if (/^\d+$/.test(viewerId)) {
    return { admin: false, viewerId, actor: viewerId };
  }
  return null;
}

export function viewerIdFromChecklistRequest(req: {
  headers: Headers;
  nextUrl?: { searchParams: URLSearchParams };
  url?: string;
}): string {
  const fromQuery =
    req.nextUrl?.searchParams.get("viewerId") ||
    (req.url ? new URL(req.url).searchParams.get("viewerId") : "") ||
    "";
  return (
    req.headers.get("x-hrm-employee-id") ||
    req.headers.get("x-employee-id") ||
    fromQuery ||
    ""
  ).trim();
}

export async function employeeInViewerScope(
  viewer: ChecklistViewer,
  employeeId: number,
): Promise<boolean> {
  if (viewer.admin) return true;
  const scope = await resolveViewerDataScope(viewer.viewerId);
  if (scope.mode === "all") return true;
  const [deptRows] = await pool.execute<RowDataPacket[]>(
    `SELECT d.name AS department_name
     FROM hrm_employees e
     LEFT JOIN employee_jobs j ON e.id = j.employee_id
     LEFT JOIN departments d ON j.department_id = d.id
     WHERE e.id = ?
     LIMIT 1`,
    [employeeId],
  );
  const dept = deptRows[0]?.department_name ?? null;
  return rowInViewerScope(scope, {
    employeeId,
    departmentName: dept != null ? String(dept) : null,
  });
}

export async function loadEmployeeDocumentChecklist(
  viewer: ChecklistViewer,
): Promise<ChecklistEmployeeRow[]> {
  await ensureRequiredDocumentsTable();

  // Staging runs the Mongo SQL adapter, which drops WHERE ... IN (...) GROUP BY
  // queries. Load plain rows and join department names in JS.
  const [empRows] = await pool.execute<RowDataPacket[]>(
    `SELECT id, first_name, last_name, employee_code, status
     FROM hrm_employees`,
  );
  const [jobRows] = await pool.execute<RowDataPacket[]>(
    `SELECT employee_id, department_id FROM employee_jobs`,
  );
  const [deptRows] = await pool.execute<RowDataPacket[]>(
    `SELECT id, name FROM departments`,
  );
  const deptNameById = new Map<number, string>();
  for (const row of deptRows) {
    const id = Number(row.id);
    if (Number.isFinite(id) && row.name) deptNameById.set(id, String(row.name));
  }
  const deptByEmployee = new Map<number, string>();
  for (const row of jobRows) {
    const empId = Number(row.employee_id);
    const deptId = Number(row.department_id);
    const name = deptNameById.get(deptId);
    if (Number.isFinite(empId) && name && !deptByEmployee.has(empId)) {
      deptByEmployee.set(empId, name);
    }
  }

  const seen = new Set<number>();
  let employees = (empRows as EmpRow[])
    .filter((row) => employeeIsListed(row.status))
    .map((row) => ({
      ...row,
      department_name: deptByEmployee.get(Number(row.id)) || null,
    }))
    .filter((row) => {
      const id = Number(row.id);
      if (!Number.isFinite(id) || id <= 0 || seen.has(id)) return false;
      seen.add(id);
      return true;
    });

  if (!viewer.admin) {
    const scope = await resolveViewerDataScope(viewer.viewerId);
    if (scope.mode !== "all") {
      employees = employees.filter((row) =>
        rowInViewerScope(scope, {
          employeeId: row.id,
          departmentName: row.department_name,
        }),
      );
    }
  }

  const ids = employees.map((row) => Number(row.id));
  if (!ids.length) return [];
  const idSet = new Set(ids);

  const [docRowsRaw] = await pool.execute<RowDataPacket[]>(
    `SELECT r.employee_id, r.doc_type, r.document_id, r.status, r.review_note,
            d.file_name, d.mime_type, d.deleted_at
     FROM hrm_employee_required_documents r
     LEFT JOIN hrm_employee_documents d ON d.id = r.document_id`,
  );
  const docRows = docRowsRaw.filter((row) => idSet.has(Number(row.employee_id)));

  const docsByEmp = new Map<number, Map<string, RowDataPacket>>();
  for (const row of docRows) {
    const empId = Number(row.employee_id);
    let byType = docsByEmp.get(empId);
    if (!byType) {
      byType = new Map();
      docsByEmp.set(empId, byType);
    }
    byType.set(String(row.doc_type), row);
  }

  const [hrDocsRaw] = await pool.execute<RowDataPacket[]>(
    `SELECT id, employee_id, file_name, mime_type, source_type, folder_type, template_id, deleted_at
     FROM hrm_employee_documents`,
  );
  const hrDocs = hrDocsRaw.filter((row) => {
    if (!idSet.has(Number(row.employee_id)) || row.deleted_at != null) return false;
    const folder = String(row.folder_type || "");
    const source = String(row.source_type || "");
    return (
      folder === "hr_issued" ||
      source === "hr_upload" ||
      source === "warning" ||
      source === "appraisal" ||
      source === "form_submission"
    );
  });

  const templateCategory = new Map<number, string>();
  const [templates] = await pool.execute<RowDataPacket[]>(
    `SELECT id, category, title FROM hrm_form_templates`,
  );
  for (const row of templates) {
    templateCategory.set(Number(row.id), String(row.category || "").toLowerCase());
  }

  const lettersByEmp = new Map<
    number,
    {
      contract: ChecklistLetter;
      openingLetter: ChecklistLetter;
      evaluation: ChecklistLetter;
      warnings: ChecklistLetter;
    }
  >();
  const lettersFor = (empId: number) => {
    let row = lettersByEmp.get(empId);
    if (!row) {
      row = {
        contract: emptyLetter(),
        openingLetter: emptyLetter(),
        evaluation: emptyLetter(),
        warnings: emptyLetter(),
      };
      lettersByEmp.set(empId, row);
    }
    return row;
  };

  for (const row of hrDocs) {
    const empId = Number(row.employee_id);
    const fileName = String(row.file_name || "");
    const category = templateCategory.get(Number(row.template_id)) || "";
    const source = String(row.source_type || "");
    const bucket = lettersFor(empId);
    const doc = {
      id: Number(row.id),
      fileName: fileName || null,
      mimeType: row.mime_type ? String(row.mime_type) : null,
    };
    if (source === "warning" || category === "warning") {
      addLetter(bucket.warnings, doc);
      continue;
    }
    if (source === "appraisal" || category === "appraisal") {
      addLetter(bucket.evaluation, doc);
      continue;
    }
    if (nameHas(fileName, [/contract/, /\bagreement\b/])) {
      addLetter(bucket.contract, doc);
      continue;
    }
    if (nameHas(fileName, [/opening/, /account\s*open/, /bank\s*letter/])) {
      addLetter(bucket.openingLetter, doc);
    }
  }

  const [assignmentRows] = await pool.execute<RowDataPacket[]>(
    `SELECT id, employee_id, template_id, status, result_document_id
     FROM hrm_form_assignments`,
  );
  const assignments = assignmentRows.filter((row) => {
    const status = String(row.status || "");
    return (
      idSet.has(Number(row.employee_id)) &&
      (status === "submitted" || status === "archived")
    );
  });
  for (const row of assignments) {
    const category = templateCategory.get(Number(row.template_id)) || "";
    if (category !== "warning" && category !== "appraisal") continue;
    const empId = Number(row.employee_id);
    const bucket = lettersFor(empId);
    const target = category === "warning" ? bucket.warnings : bucket.evaluation;
    if (target.issued) continue;
    const resultId = Number(row.result_document_id);
    addLetter(target, {
      id: Number.isFinite(resultId) && resultId > 0 ? resultId : 0,
      fileName: null,
      mimeType: null,
    });
    if (!target.documentId) target.documentId = null;
  }

  const reminders = await latestDocumentRemindersByEmployee(ids);

  return employees.map((emp) => {
    const empId = Number(emp.id);
    const byType = docsByEmp.get(empId) || new Map<string, RowDataPacket>();
    const docs: ChecklistDocCell[] = REQUIRED_DOC_TYPES.map((def) => {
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
      };
    });
    const approvedCount = docs.filter((d) => d.status === "approved").length;
    const submittedCount = docs.filter((d) => d.status === "submitted").length;
    const rejectedCount = docs.filter((d) => d.status === "rejected").length;
    const missingCount = docs.filter(
      (d) => d.status === "missing" || d.status === "rejected",
    ).length;
    const status: ChecklistEmployeeRow["status"] =
      approvedCount === docs.length
        ? "complete"
        : submittedCount > 0
          ? "review"
          : "incomplete";
    const letters = lettersByEmp.get(empId) || {
      contract: emptyLetter(),
      openingLetter: emptyLetter(),
      evaluation: emptyLetter(),
      warnings: emptyLetter(),
    };
    const name = `${emp.first_name || ""} ${emp.last_name || ""}`.trim() || `Employee ${empId}`;
    return {
      id: empId,
      name,
      employeeCode: emp.employee_code ? String(emp.employee_code) : null,
      department: emp.department_name ? String(emp.department_name) : null,
      docs,
      approvedCount,
      submittedCount,
      missingCount,
      rejectedCount,
      status,
      hrLettersPending: !letters.contract.issued || !letters.openingLetter.issued,
      contract: letters.contract,
      openingLetter: letters.openingLetter,
      evaluation: letters.evaluation,
      warnings: letters.warnings,
      lastReminderAt: reminders.get(empId) || null,
    };
  });
}
