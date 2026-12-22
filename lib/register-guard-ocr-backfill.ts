import "server-only";

import fs from "fs/promises";
import path from "path";
import { enforcePolicyAfterOcr } from "@/lib/guard-keyword-watch";
import { GUARD_SCREENSHOTS_ROOT } from "@/lib/guard-screenshots";

type FileEntry = { abs: string; rel: string; mtimeMs: number };

async function listRecentScreenshots(
  root: string,
  limit: number,
): Promise<FileEntry[]> {
  const out: FileEntry[] = [];
  async function walk(dir: string, relBase: string, depth: number) {
    if (depth > 5 || out.length >= limit * 4) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      const rel = relBase ? `${relBase}/${e.name}` : e.name;
      if (e.isDirectory()) {
        await walk(abs, rel, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      const lower = e.name.toLowerCase();
      if (
        !lower.endsWith(".jpg") &&
        !lower.endsWith(".jpeg") &&
        !lower.endsWith(".png")
      ) {
        continue;
      }
      try {
        const st = await fs.stat(abs);
        out.push({ abs, rel: rel.replace(/\\/g, "/"), mtimeMs: st.mtimeMs });
      } catch {
        /* ignore */
      }
    }
  }
  await walk(root, "", 0);
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out.slice(0, limit);
}

/**
 * After deploy/restart, re-scan recent screenshots so a missed policy hit
 * (e.g. Harami Kutta visible on screen) still gets a ticket.
 * Runs sequentially (not via the capped live OCR queue) so older frames
 * in the window are not dropped.
 */
export function registerGuardOcrBackfill(): void {
  if (
    process.env.GUARD_SS_OCR_BACKFILL === "0" ||
    process.env.GUARD_SS_OCR_BACKFILL === "false"
  ) {
    return;
  }
  const g = globalThis as typeof globalThis & {
    __guardOcrBackfillDone?: boolean;
  };
  if (g.__guardOcrBackfillDone) return;
  g.__guardOcrBackfillDone = true;

  const limit = Math.max(
    1,
    Math.min(40, Number(process.env.GUARD_SS_OCR_BACKFILL_N || 16) || 16),
  );

  setTimeout(() => {
    void (async () => {
      try {
        const files = await listRecentScreenshots(GUARD_SCREENSHOTS_ROOT, limit);
        if (!files.length) return;
        // Oldest first within the recent window — recover the missed hit sooner.
        files.reverse();
        console.log(
          `[guard-ss-ingest] OCR backfill scanning ${files.length} recent screenshot(s)`,
        );
        for (const f of files) {
          const employeeId = f.rel.split("/")[0] || "";
          if (!employeeId) continue;
          try {
            const result = await enforcePolicyAfterOcr({
              absolutePath: f.abs,
              relativePath: f.rel,
              employeeId,
            });
            if (!result.ok) {
              console.warn(
                "[guard-ss-ingest] backfill failed:",
                f.rel,
                result.error,
              );
            } else if (!result.skipped) {
              console.log(
                "[guard-ss-ingest] backfill ticket",
                result.ticketNumber,
                result.matched,
                f.rel,
              );
            } else {
              console.log(
                "[guard-ss-ingest] backfill skipped:",
                result.reason,
                f.rel,
              );
            }
          } catch (e) {
            console.warn("[guard-ss-ingest] backfill error:", f.rel, e);
          }
        }
      } catch (e) {
        console.warn("[guard-ss-ingest] OCR backfill failed:", e);
      }
    })();
  }, 45_000);
}
