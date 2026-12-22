import "server-only";
import { query } from "@/lib/db";
import {
  loadDeptHeadViewer,
  chipOwnedByHead,
} from "@/lib/dept-heads";
import { listDirectReportIds } from "@/lib/employee-hierarchy-table";
import { isManagerOrgRole, isCeoOrgRole } from "@/lib/org-role";
import {
  isFinanceDepartment,
  isHrDepartment,
} from "@/lib/access-control/hr-access";

export type FinancialApproverContext = {
  viewerId: string;
  canViewInbox: boolean;
  canApprove: boolean;
  /**
   * VIEW filter: null = company-wide (HR / Finance / unmapped BOD).
   * Set = hierarchy only (mapped Joe/Max/Mubeen).
   */
  allowedEmployeeIds: Set<string> | null;
  approveEmployeeIds: Set<string> | null;
  /** Mapped CEO hint for dept-chip fallback on rows with dept but odd ids. */
  headHint: string | null;
  isDeptHeadCeo: boolean;
  isHrViewer: boolean;
  isFinanceViewer: boolean;
  isManager: boolean;
  ownedChips: string[];
  viewerName: string;
};

/** All report levels under this manager (Ticket-style hierarchy, not only direct). */
async function listReportTreeIds(managerEmployeeId: string): Promise<string[]> {
  const root = String(managerEmployeeId);
  const out = new Set<string>();
  let frontier = [root];
  for (let depth = 0; depth < 8 && frontier.length; depth++) {
    const next: string[] = [];
    for (const mid of frontier) {
      for (const id of await listDirectReportIds(mid)) {
        if (out.has(id) || id === root) continue;
        out.add(id);
        next.push(id);
      }
    }
    frontier = next;
  }
  return [...out];
}

/**
 * Hierarchy set: owned dept chips (any status) + report tree + employee_code aliases.
 */
async function buildHierarchyIds(
  viewerId: string,
  headHint: string,
): Promise<Set<string>> {
  // Same join as Ticket Inbox / employee-hierarchy (works on Mongo SQL adapter).
  // Do NOT use hrm_employees.department_id — missing on staging Mongo schema.
  const [rows]: any = await query(
    `SELECT e.id,
            e.employee_code,
            d.name AS department_name,
            j.job_category
     FROM hrm_employees e
     LEFT JOIN employee_jobs j ON e.id = j.employee_id
     LEFT JOIN departments d ON j.department_id = d.id`,
  );
  const allowed = new Set<string>();
  for (const r of Array.isArray(rows) ? rows : []) {
    const dept =
      String(r.department_name || "").trim() ||
      String(r.job_category || "").trim() ||
      null;
    if (!chipOwnedByHead(dept, headHint)) continue;
    allowed.add(String(r.id));
    const code = String(r.employee_code || "").trim();
    if (code) allowed.add(code);
  }
  for (const id of await listReportTreeIds(viewerId)) {
    allowed.add(String(id));
  }
  allowed.add(viewerId);
  return allowed;
}

/**
 * Loan/Advance: mapped CEOs see/approve only own hierarchy (chips + reports).
 * HR / Finance: company-wide view, no approve (Register + Employees History).
 */
export async function resolveFinancialApproverContext(
  viewerId: string | null | undefined,
): Promise<FinancialApproverContext | null> {
  const vid = String(viewerId || "").trim();
  if (!vid || !/^\d+$/.test(vid)) return null;

  // Prefer job.department (Mongo staging often has no hrm_employees.department_id).
  const [empRows]: any = await query(
    `SELECT e.id, e.first_name, e.last_name, e.role,
            COALESCE(d.name, d2.name, j.job_category) AS department_name
     FROM hrm_employees e
     LEFT JOIN departments d ON e.department_id = d.id
     LEFT JOIN employee_jobs j ON e.id = j.employee_id
     LEFT JOIN departments d2 ON j.department_id = d2.id
     WHERE e.id = ?
     LIMIT 1`,
    [Number(vid)],
  );
  const emp = Array.isArray(empRows) ? empRows[0] : null;
  if (!emp) return null;

  const viewerName =
    `${String(emp.first_name || "").trim()} ${String(emp.last_name || "").trim()}`.trim() ||
    `Employee ${vid}`;
  const head = await loadDeptHeadViewer(vid);
  const isManager = isManagerOrgRole(emp.role);
  const isCeoRole = isCeoOrgRole(emp.role);
  const isHrViewer = isHrDepartment(emp.department_name);
  const isFinanceViewer = isFinanceDepartment(emp.department_name);

  if (head?.headHint && (head.ownedChips?.length || 0) > 0) {
    const hierarchyIds = await buildHierarchyIds(vid, head.headHint);
    return {
      viewerId: vid,
      canViewInbox: true,
      canApprove: true,
      allowedEmployeeIds: hierarchyIds,
      approveEmployeeIds: hierarchyIds,
      headHint: head.headHint,
      isDeptHeadCeo: true,
      isHrViewer,
      isFinanceViewer,
      isManager,
      ownedChips: head.ownedChips,
      viewerName,
    };
  }

  if (isCeoRole) {
    return {
      viewerId: vid,
      canViewInbox: true,
      canApprove: true,
      allowedEmployeeIds: null,
      approveEmployeeIds: null,
      headHint: null,
      isDeptHeadCeo: true,
      isHrViewer,
      isFinanceViewer,
      isManager,
      ownedChips: [],
      viewerName,
    };
  }

  if (isHrViewer) {
    return {
      viewerId: vid,
      canViewInbox: true,
      canApprove: false,
      allowedEmployeeIds: null,
      approveEmployeeIds: new Set(),
      headHint: null,
      isDeptHeadCeo: false,
      isHrViewer: true,
      isFinanceViewer: false,
      isManager,
      ownedChips: [],
      viewerName,
    };
  }

  // Finance / Accounts staff — same Register + History as HR (view only).
  if (isFinanceViewer) {
    return {
      viewerId: vid,
      canViewInbox: true,
      canApprove: false,
      allowedEmployeeIds: null,
      approveEmployeeIds: new Set(),
      headHint: null,
      isDeptHeadCeo: false,
      isHrViewer: false,
      isFinanceViewer: true,
      isManager,
      ownedChips: [],
      viewerName,
    };
  }

  return {
    viewerId: vid,
    canViewInbox: false,
    canApprove: false,
    allowedEmployeeIds: new Set([vid]),
    approveEmployeeIds: new Set(),
    headHint: null,
    isDeptHeadCeo: false,
    isHrViewer: false,
    isFinanceViewer: false,
    isManager,
    ownedChips: [],
    viewerName,
  };
}

/** May this viewer SEE this request row? */
export function rowInFinancialScope(
  employeeId: string,
  ctx: FinancialApproverContext,
  departmentName?: string | null,
): boolean {
  if (!ctx.canViewInbox) return String(employeeId) === ctx.viewerId;
  if (ctx.allowedEmployeeIds == null) return true;
  const eid = String(employeeId || "").trim();
  if (ctx.allowedEmployeeIds.has(eid)) return true;
  // Dept chip fallback (covers id/code quirks after enrich).
  if (ctx.headHint && chipOwnedByHead(departmentName, ctx.headHint)) {
    return true;
  }
  return false;
}

/** May this viewer Approve/Reject this request row? */
export function rowCanFinancialApprove(
  employeeId: string,
  ctx: FinancialApproverContext,
  departmentName?: string | null,
): boolean {
  if (!ctx.canApprove) return false;
  if (ctx.approveEmployeeIds == null) return true;
  const eid = String(employeeId || "").trim();
  if (ctx.approveEmployeeIds.has(eid)) return true;
  if (ctx.headHint && chipOwnedByHead(departmentName, ctx.headHint)) {
    return true;
  }
  return false;
}
