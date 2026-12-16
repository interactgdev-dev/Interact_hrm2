import "server-only";

import { syncVercelCareersApplications } from "./vercel-careers-sync";

/**
 * Pull Vercel careers applications every ~60s (outbound from 10.98).
 * Jobs catalog push stays on /home/hrm/bin/push_open_jobs_to_vercel.py
 * so full JD + form fields are not overwritten by a thin Node push.
 */
export function registerVercelCareersCron(): void {
  if (
    process.env.VERCEL_CAREERS_PULL_ENABLED === "false" ||
    process.env.VERCEL_CAREERS_PULL_ENABLED === "0"
  ) {
    return;
  }
  if (!String(process.env.VERCEL_CAREERS_PULL_URL || "").trim()) {
    return;
  }

  const parsed = Number(process.env.VERCEL_CAREERS_PULL_INTERVAL_MS ?? 60_000);
  const intervalMs =
    Number.isFinite(parsed) && parsed >= 30_000 ? parsed : 60_000;

  const g = globalThis as typeof globalThis & {
    __vercelCareersPullInterval?: ReturnType<typeof setInterval>;
  };
  if (g.__vercelCareersPullInterval) return;

  const tick = () => {
    syncVercelCareersApplications()
      .then((r) => {
        if (r.error && r.error !== "pull disabled") {
          console.warn("[vercel-careers] pull:", r.error);
        } else if (r.imported > 0 || r.deleted > 0) {
          console.log(
            `[vercel-careers] imported=${r.imported} skipped=${r.skipped} deleted=${r.deleted}`,
          );
        }
      })
      .catch((e) => console.error("[vercel-careers] pull failed:", e));
  };

  g.__vercelCareersPullInterval = setInterval(tick, intervalMs);
  console.log(`[vercel-careers] App pull every ${intervalMs / 1000}s`);
  setTimeout(tick, 12_000);
}
