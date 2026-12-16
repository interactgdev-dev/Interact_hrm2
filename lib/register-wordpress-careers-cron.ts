import "server-only";

import { syncWordpressCareersApplications } from "./wordpress-careers-sync";

/**
 * Pull CF7 applications from interactglobals.com every ~60s (outbound from 10.98).
 */
export function registerWordpressCareersCron(): void {
  if (
    process.env.WORDPRESS_CAREERS_PULL_ENABLED === "false" ||
    process.env.WORDPRESS_CAREERS_PULL_ENABLED === "0"
  ) {
    return;
  }

  const parsed = Number(process.env.WORDPRESS_CAREERS_PULL_INTERVAL_MS ?? 60_000);
  const intervalMs = Number.isFinite(parsed) && parsed >= 30_000 ? parsed : 60_000;

  const g = globalThis as typeof globalThis & {
    __wordpressCareersPullInterval?: ReturnType<typeof setInterval>;
  };
  if (g.__wordpressCareersPullInterval) return;

  const tick = () => {
    syncWordpressCareersApplications()
      .then((r) => {
        if (r.error && r.error !== "pull disabled") {
          console.warn("[wp-careers] pull:", r.error);
        } else if (r.imported > 0 || r.deleted > 0) {
          console.log(
            `[wp-careers] imported=${r.imported} skipped=${r.skipped} deleted=${r.deleted}`,
          );
        }
      })
      .catch((e) => console.error("[wp-careers] pull failed:", e));
  };

  g.__wordpressCareersPullInterval = setInterval(tick, intervalMs);
  console.log(`[wp-careers] Pull every ${intervalMs / 1000}s from WordPress`);
  setTimeout(tick, 8_000);
}
