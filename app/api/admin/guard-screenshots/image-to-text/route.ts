import { execFile } from "node:child_process";
import path from "node:path";
import fs from "fs/promises";
import { NextRequest, NextResponse } from "next/server";
import {
  isGalleryUnlocked,
  resolveScreenshotFile,
} from "@/lib/guard-screenshots";
import { enforcePolicyAfterOcr } from "@/lib/guard-keyword-watch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 15 * 1024 * 1024;
const TEXT_CACHE_ROOT = path.join(process.cwd(), "uploads", "guard-screenshot-text");

function cachePathFor(relativePath: string): string {
  const parts = relativePath.replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.some((p) => p === "." || p === "..")) {
    throw new Error("Invalid path");
  }
  const file = path.join(TEXT_CACHE_ROOT, ...parts) + ".ocr.json";
  const root = path.resolve(TEXT_CACHE_ROOT);
  const abs = path.resolve(file);
  if (!abs.startsWith(root + path.sep)) throw new Error("Invalid path");
  return abs;
}

const SCAN_CACHE_VERSION = 2; // OCR + vision read

type OcrCachePayload = {
  text: string;
  words?: { text: string; confidence: number }[];
  quality?: number | null;
  visionAssisted?: boolean;
  provider?: string;
  scanVersion?: number;
  mtimeMs: number;
};

async function readCache(
  relativePath: string,
  imageMtimeMs: number,
): Promise<OcrCachePayload | null> {
  try {
    const raw = await fs.readFile(cachePathFor(relativePath), "utf8");
    const saved = JSON.parse(raw) as OcrCachePayload;
    if (saved.mtimeMs !== imageMtimeMs || !saved.text) return null;
    // Drop pre-vision OCR-only caches so policy can re-read the screenshot.
    if (Number(saved.scanVersion) !== SCAN_CACHE_VERSION) return null;
    return saved;
  } catch {
    return null;
  }
}

async function writeCache(
  relativePath: string,
  imageMtimeMs: number,
  payload: Omit<OcrCachePayload, "mtimeMs">,
) {
  const file = cachePathFor(relativePath);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(
    file,
    JSON.stringify({ mtimeMs: imageMtimeMs, ...payload }),
    "utf8",
  );
}

type ScanResult = {
  text: string;
  mode: string;
  provider: string;
  note?: string;
  words?: { text: string; confidence: number }[];
  quality?: number | null;
  visionAssisted?: boolean;
};

function scanInChild(absPath: string): Promise<ScanResult> {
  const script = path.join(process.cwd(), "image-to-text", "run-scan.js");
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ["--max-old-space-size=448", script, absPath],
      {
        cwd: process.cwd(),
        env: process.env,
        timeout: 120_000,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout) => {
        const raw = String(stdout || "").trim();
        try {
          const parsed = JSON.parse(raw) as {
            ok?: boolean;
            text?: string;
            mode?: string;
            provider?: string;
            words?: { text: string; confidence: number }[];
            quality?: number | null;
            visionAssisted?: boolean;
            error?: string;
          };
          if (!parsed.ok) {
            reject(new Error(parsed.error || "Scan failed"));
            return;
          }
          resolve({
            text: parsed.text || "",
            mode: parsed.mode || "lines",
            provider: parsed.provider || "tesseract",
            words: Array.isArray(parsed.words) ? parsed.words : [],
            quality: parsed.quality ?? null,
            visionAssisted: Boolean(parsed.visionAssisted),
          });
          return;
        } catch {
          /* child crashed before printing JSON */
        }
        const killed = Boolean(
          err && (err as NodeJS.ErrnoException & { killed?: boolean }).killed
        );
        reject(
          new Error(
            killed
              ? "Scan stopped because the server was low on memory. Try again."
              : "Image to text failed. Try again."
          )
        );
      }
    );
  });
}

/** RULE: never skip Policy check after Image→Text (words / sites / links / docs). */
function runMandatoryPolicyCheck(input: {
  abs: string;
  rel: string;
  employeeId: string;
  ocrText: string;
  ocrWords?: { text: string; confidence: number }[];
  ocrQuality?: number | null;
  visionAssisted?: boolean;
}) {
  if (!input.employeeId) return;
  void enforcePolicyAfterOcr({
    absolutePath: input.abs,
    relativePath: input.rel,
    employeeId: input.employeeId,
    ocrText: input.ocrText || "",
    ocrWords: input.ocrWords || [],
    ocrQuality: input.ocrQuality ?? null,
    visionAssisted: Boolean(input.visionAssisted),
  }).then((result) => {
    if (!result.ok) {
      console.warn("[image-to-text] policy check failed:", result.error);
      return;
    }
    if (!result.skipped) {
      console.log(
        "[image-to-text] policy ticket",
        result.ticketNumber,
        result.matched
      );
    }
  });
}

export async function POST(req: NextRequest) {
  try {
    if (!isGalleryUnlocked(req)) {
      return NextResponse.json(
        { success: false, error: "Gallery locked", locked: true },
        { status: 401 }
      );
    }

    const body = (await req.json().catch(() => null)) as {
      path?: string;
    } | null;
    const rel = String(body?.path || "").trim();
    if (!rel) {
      return NextResponse.json(
        { success: false, error: "path required" },
        { status: 400 }
      );
    }

    const abs = await resolveScreenshotFile(rel);
    const stat = await fs.stat(abs);
    if (stat.size > MAX_BYTES) {
      return NextResponse.json(
        { success: false, error: "Screenshot is too large to scan" },
        { status: 413 }
      );
    }

    const employeeId =
      rel.replace(/\\/g, "/").split("/").filter(Boolean)[0] || "";

    const cached = await readCache(rel, stat.mtimeMs);
    if (cached != null) {
      runMandatoryPolicyCheck({
        abs,
        rel,
        employeeId,
        ocrText: cached.text,
        ocrWords: cached.words || [],
        ocrQuality: cached.quality ?? null,
        visionAssisted: Boolean(cached.visionAssisted),
      });
      return NextResponse.json({
        success: true,
        text: cached.text,
        mode: "lines",
        provider: cached.provider || "cache",
        words: cached.words || [],
        quality: cached.quality ?? null,
        visionAssisted: Boolean(cached.visionAssisted),
        note: null,
        fileName: path.basename(abs),
        policyChecked: true,
      });
    }

    const scanned = await scanInChild(abs);
    const text = scanned.text || "";
    const words = scanned.words || [];
    const quality = scanned.quality ?? null;
    const visionAssisted = Boolean(scanned.visionAssisted);

    if (text) {
      await writeCache(rel, stat.mtimeMs, {
        text,
        words,
        quality,
        visionAssisted,
        provider: scanned.provider,
        scanVersion: SCAN_CACHE_VERSION,
      });
    }

    // Always run — even when OCR text is empty (evaluate returns no_match).
    runMandatoryPolicyCheck({
      abs,
      rel,
      employeeId,
      ocrText: text,
      ocrWords: words,
      ocrQuality: quality,
      visionAssisted,
    });

    return NextResponse.json({
      success: true,
      text,
      mode: scanned.mode,
      provider: scanned.provider,
      words,
      quality,
      visionAssisted,
      note: null,
      fileName: path.basename(abs),
      policyChecked: true,
    });
  } catch (err) {
    const raw = err instanceof Error ? err.message : "Scan failed";
    const msg = raw.replace(/key=[^&\s]+/gi, "key=redacted").slice(0, 300);
    const status = msg === "Not found" || msg === "Invalid path" ? 404 : 500;
    return NextResponse.json({ success: false, error: msg }, { status });
  }
}
