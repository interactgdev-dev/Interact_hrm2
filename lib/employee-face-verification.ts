import { getDbDriver, pool } from "@/lib/db";
import { ensureFaceEnrollmentTable } from "@/lib/face-enrollment-table";
import { isFaceVerificationEnabled } from "@/lib/face-matching";
import { resolveEmployeeDbId } from "@/lib/resolve-employee-id";

const columnPresence = new Map<string, boolean>();
let verifyEnsure: Promise<void> | null = null;
let selfEnrollEnsure: Promise<void> | null = null;

async function hasHrmEmployeeColumn(columnName: string): Promise<boolean> {
  // Mongo is schemaless (information_schema probe returns no rows) — treat as present.
  if (getDbDriver() === "mongo") return true;
  const cached = columnPresence.get(columnName);
  if (cached != null) return cached;
  try {
    const [rows] = await pool.query(
      `SELECT 1 AS ok
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = 'hrm_employees'
         AND COLUMN_NAME = ?
       LIMIT 1`,
      [columnName],
    );
    const ok = Array.isArray(rows) && rows.length > 0;
    columnPresence.set(columnName, ok);
    return ok;
  } catch {
    // If schema probe fails, assume present and let SELECT/UPDATE soft-fail.
    return true;
  }
}

async function addHrmEmployeeColumn(
  columnName: string,
  alterSql: string,
): Promise<void> {
  if (await hasHrmEmployeeColumn(columnName)) return;
  try {
    await pool.execute(alterSql);
    columnPresence.set(columnName, true);
  } catch {
    // Already exists / migration raced — re-check.
    columnPresence.delete(columnName);
    await hasHrmEmployeeColumn(columnName);
  }
}

export async function ensureFaceVerificationColumn(): Promise<void> {
  if (verifyEnsure) return verifyEnsure;
  verifyEnsure = addHrmEmployeeColumn(
    "face_verification_enabled",
    `ALTER TABLE hrm_employees
     ADD COLUMN face_verification_enabled TINYINT(1) NOT NULL DEFAULT 0`,
  );
  return verifyEnsure;
}

/** Require self face capture after clock-in (photos only — does not activate verification). */
export async function ensureFaceSelfEnrollColumn(): Promise<void> {
  if (selfEnrollEnsure) return selfEnrollEnsure;
  selfEnrollEnsure = addHrmEmployeeColumn(
    "face_self_enroll_required",
    `ALTER TABLE hrm_employees
     ADD COLUMN face_self_enroll_required TINYINT(1) NOT NULL DEFAULT 0`,
  );
  return selfEnrollEnsure;
}

export async function isEmployeeFaceVerificationEnabled(
  employeeId: string,
): Promise<boolean> {
  if (!isFaceVerificationEnabled()) return false;

  const id =
    (await resolveEmployeeDbId(employeeId)) || String(employeeId).trim();
  if (!id) return false;
  if (!(await hasHrmEmployeeColumn("face_verification_enabled"))) return false;

  try {
    const [rows] = await pool.execute(
      `SELECT face_verification_enabled FROM hrm_employees WHERE id = ? LIMIT 1`,
      [id],
    );
    const row = (rows as Array<{ face_verification_enabled?: number }>)[0];
    if (!row) return false;
    return Number(row.face_verification_enabled ?? 0) === 1;
  } catch {
    return false;
  }
}

export async function setEmployeeFaceVerificationEnabled(
  employeeId: string,
  enabled: boolean,
): Promise<boolean> {
  await ensureFaceVerificationColumn();
  const id =
    (await resolveEmployeeDbId(employeeId)) || String(employeeId).trim();
  if (!id) return false;

  try {
    const [result] = await pool.execute(
      `UPDATE hrm_employees SET face_verification_enabled = ? WHERE id = ?`,
      [enabled ? 1 : 0, id],
    );
    return Number((result as { affectedRows?: number }).affectedRows ?? 0) > 0;
  } catch {
    return false;
  }
}

/** Bulk Active / Inactive for face verification. */
export async function setEmployeesFaceVerificationEnabled(
  employeeIds: Array<string | number>,
  enabled: boolean,
): Promise<number> {
  await ensureFaceVerificationColumn();
  const ids = [
    ...new Set(
      employeeIds
        .map((v) => String(v ?? "").trim())
        .filter((v) => v.length > 0 && /^\d+$/.test(v)),
    ),
  ];
  if (ids.length === 0) return 0;

  const placeholders = ids.map(() => "?").join(",");
  try {
    const [result] = await pool.execute(
      `UPDATE hrm_employees SET face_verification_enabled = ? WHERE id IN (${placeholders})`,
      [enabled ? 1 : 0, ...ids],
    );
    return Number((result as { affectedRows?: number }).affectedRows ?? 0);
  } catch {
    return 0;
  }
}

export type EmployeeFaceVerificationRow = {
  id: number;
  name: string;
  pseudonym: string | null;
  employee_code: string | null;
  department: string | null;
  face_verification_enabled: boolean;
  face_self_enroll_required: boolean;
  photo_count: number;
  descriptor_count: number;
};

export async function isEmployeeFaceSelfEnrollRequired(
  employeeId: string,
): Promise<boolean> {
  const id =
    (await resolveEmployeeDbId(employeeId)) || String(employeeId || "").trim();
  if (!id) return false;
  if (!(await hasHrmEmployeeColumn("face_self_enroll_required"))) return false;
  try {
    const [rows] = await pool.execute(
      `SELECT face_self_enroll_required FROM hrm_employees WHERE id = ? LIMIT 1`,
      [id],
    );
    const row = (rows as Array<{ face_self_enroll_required?: number }>)[0];
    return Number(row?.face_self_enroll_required ?? 0) === 1;
  } catch {
    return false;
  }
}

export async function setEmployeeFaceSelfEnrollRequired(
  employeeId: string,
  required: boolean,
): Promise<boolean> {
  await ensureFaceSelfEnrollColumn();
  const id =
    (await resolveEmployeeDbId(employeeId)) || String(employeeId || "").trim();
  if (!id) return false;
  try {
    const [result] = await pool.execute(
      `UPDATE hrm_employees SET face_self_enroll_required = ? WHERE id = ?`,
      [required ? 1 : 0, id],
    );
    return Number((result as { affectedRows?: number }).affectedRows ?? 0) > 0;
  } catch {
    return false;
  }
}

export async function setEmployeesFaceSelfEnrollRequired(
  employeeIds: Array<string | number>,
  required: boolean,
): Promise<number> {
  await ensureFaceSelfEnrollColumn();
  const ids = [
    ...new Set(
      employeeIds
        .map((v) => String(v ?? "").trim())
        .filter((v) => v.length > 0 && /^\d+$/.test(v)),
    ),
  ];
  if (ids.length === 0) return 0;
  const placeholders = ids.map(() => "?").join(",");
  try {
    const [result] = await pool.execute(
      `UPDATE hrm_employees SET face_self_enroll_required = ? WHERE id IN (${placeholders})`,
      [required ? 1 : 0, ...ids],
    );
    return Number((result as { affectedRows?: number }).affectedRows ?? 0);
  } catch {
    return 0;
  }
}

async function loadEnrollmentCounts(): Promise<
  Map<number, { photo_count: number; descriptor_count: number }>
> {
  const map = new Map<number, { photo_count: number; descriptor_count: number }>();
  try {
    await ensureFaceEnrollmentTable();
    const [rows] = await pool.query(`
      SELECT
        employee_id,
        COUNT(*) AS photo_count,
        SUM(CASE WHEN face_descriptor IS NOT NULL THEN 1 ELSE 0 END) AS descriptor_count
      FROM employee_face_enrollment
      GROUP BY employee_id
    `);
    for (const raw of rows as Array<Record<string, unknown>>) {
      const id = Number(raw.employee_id);
      if (!id) continue;
      map.set(id, {
        photo_count: Number(raw.photo_count ?? 0),
        descriptor_count: Number(raw.descriptor_count ?? 0),
      });
    }
  } catch {
    // no enrollment data yet
  }
  return map;
}

/**
 * Fast list for Face Enrollment admin:
 * - no blocking ALTER (schema probe only; migrations own DDL)
 * - parallel employee + enrollment aggregate queries
 */
export async function listEmployeesFaceVerification(): Promise<
  EmployeeFaceVerificationRow[]
> {
  const [hasVerify, hasSelf] = await Promise.all([
    hasHrmEmployeeColumn("face_verification_enabled"),
    hasHrmEmployeeColumn("face_self_enroll_required"),
  ]);

  // Ensure enrollment table exists without blocking on employee ALTER locks.
  const enrollmentPromise = loadEnrollmentCounts();

  const verifySelect = hasVerify
    ? "COALESCE(e.face_verification_enabled, 0) AS face_verification_enabled"
    : "0 AS face_verification_enabled";
  const selfSelect = hasSelf
    ? "COALESCE(e.face_self_enroll_required, 0) AS face_self_enroll_required"
    : "0 AS face_self_enroll_required";

  const empSql = `
      SELECT
        e.id,
        e.first_name,
        e.last_name,
        e.pseudonym,
        e.employee_code,
        ${verifySelect},
        ${selfSelect},
        d.name AS department_name
      FROM hrm_employees e
      LEFT JOIN employee_jobs j ON e.id = j.employee_id
      LEFT JOIN departments d ON j.department_id = d.id
      WHERE e.status IS NULL OR e.status IN ('enabled', 'active', 'Enabled', 'Active')
      ORDER BY e.id ASC
    `;

  const [empResult, enrollmentCounts] = await Promise.all([
    pool.query(empSql).catch(async () => {
      // Column missing despite probe (or adapter quirk) — retry without optional flags.
      columnPresence.set("face_self_enroll_required", false);
      return pool.query(`
        SELECT
          e.id,
          e.first_name,
          e.last_name,
          e.pseudonym,
          e.employee_code,
          0 AS face_verification_enabled,
          0 AS face_self_enroll_required,
          d.name AS department_name
        FROM hrm_employees e
        LEFT JOIN employee_jobs j ON e.id = j.employee_id
        LEFT JOIN departments d ON j.department_id = d.id
        WHERE e.status IS NULL OR e.status IN ('enabled', 'active', 'Enabled', 'Active')
        ORDER BY e.id ASC
      `);
    }),
    enrollmentPromise,
  ]);

  // Kick DDL in background only when missing (migrations normally already applied).
  if (!hasVerify) void ensureFaceVerificationColumn();
  if (!hasSelf) void ensureFaceSelfEnrollColumn();

  const [rows] = empResult;
  const seen = new Set<number>();
  const out: EmployeeFaceVerificationRow[] = [];

  for (const raw of rows as Array<Record<string, unknown>>) {
    const id = Number(raw.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = [raw.first_name, raw.last_name]
      .map((v) => String(v || "").trim())
      .filter(Boolean)
      .join(" ");
    const counts = enrollmentCounts.get(id) ?? {
      photo_count: 0,
      descriptor_count: 0,
    };
    out.push({
      id,
      name: name || `Employee ${id}`,
      pseudonym: raw.pseudonym != null ? String(raw.pseudonym) : null,
      employee_code:
        raw.employee_code != null ? String(raw.employee_code) : null,
      department:
        raw.department_name != null ? String(raw.department_name) : null,
      face_verification_enabled:
        Number(raw.face_verification_enabled ?? 0) === 1,
      face_self_enroll_required:
        Number(raw.face_self_enroll_required ?? 0) === 1,
      photo_count: counts.photo_count,
      descriptor_count: counts.descriptor_count,
    });
  }
  return out;
}
