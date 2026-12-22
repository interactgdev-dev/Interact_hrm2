import "server-only";

import { sweepGuardPolicyTicketRetention } from "@/lib/guard-policy-ticket-retention";

/**
 * Hourly (default) purge of old Guard policy tickets so Policy inbox
 * never piles up thousands of stale alerts. Recent tickets are never deleted.
 */
export function registerGuardPolicyTicketRetentionCron(): void {
  if (
    process.env.GUARD_POLICY_TICKET_RETENTION_ENABLED === "false" ||
    process.env.GUARD_POLICY_TICKET_RETENTION_ENABLED === "0"
  ) {
    console.log(
      "[guard-policy-ticket-retention] Off (GUARD_POLICY_TICKET_RETENTION_ENABLED=false).",
    );
    return;
  }

  const parsed = Number(
    process.env.GUARD_POLICY_TICKET_RETENTION_INTERVAL_MS ?? 60 * 60 * 1000,
  );
  const intervalMs =
    Number.isFinite(parsed) && parsed >= 5 * 60 * 1000
      ? parsed
      : 60 * 60 * 1000;

  const g = globalThis as typeof globalThis & {
    __guardPolicyTicketRetentionInterval?: ReturnType<typeof setInterval>;
  };
  if (g.__guardPolicyTicketRetentionInterval) return;

  const tick = () => {
    sweepGuardPolicyTicketRetention()
      .then((r) => {
        if (r.deleted > 0) {
          console.log(
            `[guard-policy-ticket-retention] deleted ${r.deleted} old ticket(s) · kept≈${r.keptApprox} · retention=${r.retentionDays}d · cutoff=${r.cutoffIso}`,
          );
        }
      })
      .catch((e) => {
        console.error("[guard-policy-ticket-retention] Sweep failed:", e);
      });
  };

  g.__guardPolicyTicketRetentionInterval = setInterval(tick, intervalMs);
  console.log(
    `[guard-policy-ticket-retention] Auto-purge every ${Math.round(intervalMs / 60000)} min (age ≥ retention days; recent never deleted).`,
  );
  // First sweep shortly after boot so staging backlog clears without waiting an hour.
  setTimeout(tick, 35_000);
}
