import "server-only";

import { pool } from "@/lib/db";
import {
  EMPLOYEE_TICKETS_TABLE,
  ensureEmployeeTicketsTable,
} from "@/lib/employee-tickets-table";

/** Current + legacy Guard policy ticket types (never touch leave/IT/HR). */
const GUARD_POLICY_TICKET_TYPES = [
  "guard_policy_alert",
  "guard_keyword_alert",
] as const;

/** Days to keep Guard policy tickets (default 7). Recent tickets are never deleted. */
export function policyTicketRetentionDays(): number {
  const n = Number(process.env.GUARD_POLICY_TICKET_RETENTION_DAYS ?? 7);
  if (!Number.isFinite(n)) return 7;
  return Math.max(1, Math.min(90, Math.floor(n)));
}

export type PolicyTicketRetentionResult = {
  deleted: number;
  keptApprox: number;
  retentionDays: number;
  cutoffIso: string;
};

function toMysqlUtcDatetime(d: Date): string {
  return d.toISOString().slice(0, 19).replace("T", " ");
}

/** Parse ticket timestamps the same way dedup does (UTC wall / Z). */
function ticketTimeMs(raw: unknown): number {
  if (raw instanceof Date) return raw.getTime();
  if (raw == null) return NaN;
  const s = String(raw).trim();
  if (!s) return NaN;
  const normalized = s.includes("T") ? s : s.replace(" ", "T");
  const hasTz = /[zZ]|[+-]\d{2}:?\d{2}$/.test(normalized);
  return Date.parse(hasTz ? normalized : `${normalized}Z`);
}

/**
 * Delete Guard policy / keyword alert tickets older than retention days.
 * Never touches leave/IT/HR tickets. Never deletes tickets newer than the cutoff.
 */
export async function sweepGuardPolicyTicketRetention(): Promise<PolicyTicketRetentionResult> {
  await ensureEmployeeTicketsTable();

  const retentionDays = policyTicketRetentionDays();
  const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const cutoffIso = toMysqlUtcDatetime(new Date(cutoffMs));

  // Load only Guard policy types, then age-filter in JS so Mongo string/Date
  // requested_at values compare correctly. Recent rows are never deleted.
  const [rows] = await pool.query(
    `SELECT id, requested_at FROM ${EMPLOYEE_TICKETS_TABLE}
     WHERE ticket_type IN (?, ?)`,
    [GUARD_POLICY_TICKET_TYPES[0], GUARD_POLICY_TICKET_TYPES[1]],
  );

  const staleIds: number[] = [];
  let keptApprox = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    const r = row as { id?: number; requested_at?: unknown };
    const id = Number(r.id);
    if (!Number.isFinite(id) || id <= 0) continue;
    const ts = ticketTimeMs(r.requested_at);
    if (Number.isFinite(ts) && ts < cutoffMs) {
      staleIds.push(id);
    } else {
      keptApprox += 1;
    }
  }

  let deleted = 0;
  const CHUNK = 200;
  for (let i = 0; i < staleIds.length; i += CHUNK) {
    const chunk = staleIds.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => "?").join(",");
    // Re-assert type in DELETE so we never wipe non-policy tickets by id collision.
    const [header] = await pool.execute(
      `DELETE FROM ${EMPLOYEE_TICKETS_TABLE}
       WHERE id IN (${placeholders})
         AND ticket_type IN (?, ?)`,
      [...chunk, GUARD_POLICY_TICKET_TYPES[0], GUARD_POLICY_TICKET_TYPES[1]],
    );
    deleted += Number(
      (header as { affectedRows?: number })?.affectedRows ?? 0,
    );
  }

  return {
    deleted,
    keptApprox,
    retentionDays,
    cutoffIso,
  };
}
