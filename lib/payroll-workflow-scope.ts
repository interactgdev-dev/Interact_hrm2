import { chipOwnedByHead } from "@/lib/dept-heads";

/** CEO ownership for payroll workflows. HRM names the HIT department "Production I (HIT)". */
export function payrollDeptOwnedByHead(
  departmentName: string | null | undefined,
  headHint: string | null | undefined,
): boolean {
  if (!headHint) return false;
  const name = String(departmentName || "").trim();
  if (!name) return false;
  if (chipOwnedByHead(name, headHint)) return true;
  const alias = /\(([^)]+)\)\s*$/.exec(name)?.[1]?.trim();
  return Boolean(alias && chipOwnedByHead(alias, headHint));
}

/** One row per employee when the jobs join returns duplicates; prefer a row with a department. */
export function uniqueEmployeesById<T extends { id: unknown; department_name?: string | null }>(
  rows: T[],
): T[] {
  const byId = new Map<string, T>();
  for (const row of rows) {
    const id = String(row.id ?? "").trim();
    if (!id) continue;
    const prev = byId.get(id);
    if (prev && (String(prev.department_name || "").trim() || !String(row.department_name || "").trim())) {
      continue;
    }
    byId.set(id, row);
  }
  return [...byId.values()];
}

const locks = new Map<string, Promise<unknown>>();

/** Run writes for the same key one at a time so double clicks cannot create duplicate rows. */
export async function withPayrollWorkflowLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) || Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  locks.set(key, run);
  try {
    return await run;
  } finally {
    if (locks.get(key) === run) locks.delete(key);
  }
}
