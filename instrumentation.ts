/**
 * Keep this file free of Node-only imports (fs, path, child_process).
 * Real logic lives in lib/register-zkbio-cron.ts (import "server-only").
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { registerZkbioCron } = await import("./lib/register-zkbio-cron");
  registerZkbioCron();

  const { registerAutoPresenceCron } = await import("./lib/register-auto-presence-cron");
  registerAutoPresenceCron();

  const { registerGuardScreenshotRetentionCron } = await import(
    "./lib/register-guard-screenshot-retention-cron"
  );
  registerGuardScreenshotRetentionCron();

  const { registerGuardPolicyTicketRetentionCron } = await import(
    "./lib/register-guard-policy-ticket-retention-cron"
  );
  registerGuardPolicyTicketRetentionCron();

  // Keep OCR/policy pump alive outside request teardown (missed Harami Kutta tickets).
  const { ensureScreenshotOcrHeartbeat } = await import(
    "./lib/guard-screenshot-ingest"
  );
  ensureScreenshotOcrHeartbeat();

  const { registerGuardOcrBackfill } = await import(
    "./lib/register-guard-ocr-backfill"
  );
  registerGuardOcrBackfill();

  setTimeout(() => {
    void import("./lib/ensure-guard-core-keywords")
      .then((m) => m.ensureGuardCoreKeywordsPersisted())
      .catch(() => {});
  }, 20_000);
}
