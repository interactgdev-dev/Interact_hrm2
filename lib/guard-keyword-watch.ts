import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import path from "node:path";
import { pool } from "@/lib/db";
import { ensureAdminSettingsTable } from "@/lib/admin-settings";
import {
  EMPLOYEE_TICKETS_TABLE,
  buildTicketNumber,
  ensureEmployeeTicketsTable,
  rowToTicket,
} from "@/lib/employee-tickets-table";
import { broadcastWsEvent } from "@/lib/ws-broadcast";
import { getEmployeePseudonym } from "@/lib/ticket-employee-meta";
import { seedEmployeeMessage } from "@/lib/ticket-thread";
import { getLatestAppActivity } from "@/lib/guard-app-activity";
import { formatDateTimeInServerTz } from "@/lib/timezone";

const require = createRequire(path.join(process.cwd(), "package.json"));
const { cleanOcrText } = require(path.join(
  process.cwd(),
  "image-to-text",
  "lib",
  "cleanText.js"
)) as { cleanOcrText: (raw: string, mode?: string) => string };

function clearEvidenceText(raw: string): string {
  const cleaned = cleanOcrText(String(raw || ""), "clean");
  return (cleaned || String(raw || ""))
    .replace(/[^\S\n]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 2500);
}

const TABLE = "hrm_admin_settings";
const KEY_ENABLED = "guard_keyword_watch_enabled";
const KEY_KEYWORDS = "guard_keyword_watch_keywords";
const KEY_WEBSITES = "guard_policy_websites";
const KEY_APPS = "guard_policy_apps";
const KEY_UPLOADS = "guard_policy_uploads";
const KEY_DEDUP = "guard_keyword_watch_dedup_minutes";

export const GUARD_KEYWORD_TICKET_TYPE = "guard_policy_alert";

export type GuardPolicyKind = "keyword" | "website" | "app" | "upload";

/** Starter OCR / language list — editable in Guard Policy tab. */
export const DEFAULT_GUARD_KEYWORDS = [
  "fuck",
  "fucking",
  "fucked",
  "shit",
  "bitch",
  "bastard",
  "asshole",
  "idiot",
  "stupid",
  "porn",
  "pornhub",
  "xxx",
  "nude",
  "nudes",
  "sex video",
  "onlyfans",
  "hentai",
  "xvideos",
  "xnxx",
  "adult video",
  "harassment",
  // Roman Urdu / Hindi workplace abuse (Notepad / chat often uses these)
  "besharam",
  "bagairat",
  "baghairat",
  "kutta",
  "kutte",
  "kutti",
  "harami",
  "haramzada",
  "randi",
  "chutiya",
  "gandu",
];

/** Always kept even if an older saved Words list omitted them. */
const CORE_KEYWORD_VARIANTS = [
  "fuck",
  "fucking",
  "fucked",
  "besharam",
  "kutta",
  "kutte",
  "harami",
] as const;

export const DEFAULT_GUARD_WEBSITES = [
  "pornhub.com",
  "xvideos.com",
  "xnxx.com",
  "xhamster.com",
  "onlyfans.com",
  "chaturbate.com",
  "redtube.com",
];

export const DEFAULT_GUARD_APPS: string[] = [];

export const DEFAULT_GUARD_UPLOADS = [
  ".torrent",
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".zip",
  ".rar",
  "upload files",
  "open file",
  "choose file",
  "select files to upload",
];

export type GuardKeywordWatchSettings = {
  enabled: boolean;
  keywords: string[];
  websites: string[];
  apps: string[];
  uploads: string[];
  dedupMinutes: number;
};

async function getRaw(key: string): Promise<string | null> {
  await ensureAdminSettingsTable();
  const [rows] = await pool.execute(
    `SELECT setting_value FROM ${TABLE} WHERE setting_key = ? LIMIT 1`,
    [key]
  );
  const list = rows as { setting_value: string }[];
  return list[0]?.setting_value ?? null;
}

async function setRaw(key: string, value: string): Promise<void> {
  await ensureAdminSettingsTable();
  await pool.execute(
    `INSERT INTO ${TABLE} (setting_key, setting_value) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
    [key, value]
  );
}

function normalizeList(raw: unknown, maxLen = 120): string[] {
  const list = Array.isArray(raw)
    ? raw.map((v) => String(v || "").trim())
    : String(raw || "")
        .split(/\r?\n|,/)
        .map((v) => v.trim());
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || item.length < 2) continue;
    // Single-token length < 3 (bc, ok, hr…) causes constant OCR false tickets.
    // Allow short phrases ("sex video") and domains (x.com style with a dot).
    const isPhraseOrDomain = /\s/.test(item) || item.includes(".");
    if (!isPhraseOrDomain && item.length < 3) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item.slice(0, maxLen));
    if (out.length >= 400) break;
  }
  return out;
}

function parseListOrDefault(
  raw: string | null,
  fallback: string[],
  allowEmptyDefault = false
): string[] {
  if (raw == null) return [...fallback];
  if (!String(raw).trim()) return allowEmptyDefault ? [] : [...fallback];
  try {
    const parsed = JSON.parse(raw);
    const list = normalizeList(parsed);
    if (!list.length && !allowEmptyDefault) return [...fallback];
    return list;
  } catch {
    const list = normalizeList(raw);
    if (!list.length && !allowEmptyDefault) return [...fallback];
    return list;
  }
}

export async function getGuardKeywordWatchSettings(): Promise<GuardKeywordWatchSettings> {
  const [enabledRaw, keywordsRaw, websitesRaw, appsRaw, uploadsRaw, dedupRaw] =
    await Promise.all([
      getRaw(KEY_ENABLED),
      getRaw(KEY_KEYWORDS),
      getRaw(KEY_WEBSITES),
      getRaw(KEY_APPS),
      getRaw(KEY_UPLOADS),
      getRaw(KEY_DEDUP),
    ]);

  const dedup = Math.min(
    24 * 60,
    Math.max(5, Number.parseInt(String(dedupRaw || "10"), 10) || 10)
  );

  const keywords = parseListOrDefault(keywordsRaw, DEFAULT_GUARD_KEYWORDS);
  // Ensure core variants exist even if an older saved list omitted them.
  for (const must of CORE_KEYWORD_VARIANTS) {
    if (!keywords.some((k) => k.toLowerCase() === must)) keywords.push(must);
  }

  return {
    enabled:
      enabledRaw == null
        ? true
        : !/^(0|false|no|off)$/i.test(String(enabledRaw).trim()),
    keywords,
    websites: parseListOrDefault(websitesRaw, DEFAULT_GUARD_WEBSITES),
    apps: parseListOrDefault(appsRaw, DEFAULT_GUARD_APPS, true),
    uploads: parseListOrDefault(uploadsRaw, DEFAULT_GUARD_UPLOADS),
    dedupMinutes: dedup,
  };
}

export async function saveGuardKeywordWatchSettings(
  input: Partial<GuardKeywordWatchSettings>
): Promise<GuardKeywordWatchSettings> {
  const current = await getGuardKeywordWatchSettings();
  const next: GuardKeywordWatchSettings = {
    enabled:
      typeof input.enabled === "boolean" ? input.enabled : current.enabled,
    keywords:
      input.keywords != null
        ? normalizeList(input.keywords)
        : current.keywords,
    websites:
      input.websites != null
        ? normalizeList(input.websites)
        : current.websites,
    apps: input.apps != null ? normalizeList(input.apps) : current.apps,
    uploads:
      input.uploads != null ? normalizeList(input.uploads) : current.uploads,
    dedupMinutes: Math.min(
      24 * 60,
      Math.max(
        5,
        Number(input.dedupMinutes ?? current.dedupMinutes) ||
          current.dedupMinutes
      )
    ),
  };
  if (!next.keywords.length) next.keywords = DEFAULT_GUARD_KEYWORDS;
  for (const must of CORE_KEYWORD_VARIANTS) {
    if (!next.keywords.some((k) => k.toLowerCase() === must)) {
      next.keywords.push(must);
    }
  }

  await Promise.all([
    setRaw(KEY_ENABLED, next.enabled ? "1" : "0"),
    setRaw(KEY_KEYWORDS, JSON.stringify(next.keywords)),
    setRaw(KEY_WEBSITES, JSON.stringify(next.websites)),
    setRaw(KEY_APPS, JSON.stringify(next.apps)),
    setRaw(KEY_UPLOADS, JSON.stringify(next.uploads)),
    setRaw(KEY_DEDUP, String(next.dedupMinutes)),
  ]);
  // Re-read so UI + matcher share the same persisted list.
  return getGuardKeywordWatchSettings();
}

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const EVIDENCE_CONTEXT_CHARS = 140;
const EVIDENCE_MAX_SNIPPETS = 4;

/**
 * Build ticket evidence from text BEFORE + AFTER each matched word/phrase
 * (not just the isolated keyword). Marks the hit with «word» for admin review.
 */
export function buildEvidenceAroundMatches(
  fullText: string,
  matched: string[],
  opts?: { contextChars?: number; maxSnippets?: number },
): string {
  const source = String(fullText || "");
  if (!source.trim()) return "";
  const needles = (matched || [])
    .map((m) => String(m || "").trim())
    .filter((m) => m.length >= 2);
  if (!needles.length) return source.slice(0, 1600);

  const ctx = Math.max(40, opts?.contextChars ?? EVIDENCE_CONTEXT_CHARS);
  const maxSnippets = Math.max(1, opts?.maxSnippets ?? EVIDENCE_MAX_SNIPPETS);
  const snippets: string[] = [];
  const lower = source.toLowerCase();

  for (const needle of needles) {
    if (snippets.length >= maxSnippets) break;
    const n = needle.toLowerCase();
    let from = 0;
    let localHits = 0;
    while (localHits < 2 && snippets.length < maxSnippets) {
      const idx = lower.indexOf(n, from);
      if (idx < 0) break;
      const beforeCh = idx === 0 ? "" : source[idx - 1];
      const afterCh =
        idx + needle.length >= source.length
          ? ""
          : source[idx + needle.length];
      // Prefer word-ish boundaries for single tokens (skip mid-word noise)
      const boundaryOk =
        /\s/.test(needle) ||
        needle.includes(".") ||
        ((!beforeCh || /[^a-z0-9_]/i.test(beforeCh)) &&
          (!afterCh || /[^a-z0-9_]/i.test(afterCh)));
      if (boundaryOk) {
        const start = Math.max(0, idx - ctx);
        const end = Math.min(source.length, idx + needle.length + ctx);
        let piece = source.slice(start, end).replace(/[^\S\n]+/g, " ").trim();
        if (start > 0) piece = `…${piece}`;
        if (end < source.length) piece = `${piece}…`;
        // Highlight every occurrence of this needle inside the window
        const marked = piece.replace(
          new RegExp(escapeRegExp(needle), "ig"),
          (m) => `«${m}»`,
        );
        snippets.push(marked);
        localHits += 1;
      }
      from = idx + Math.max(1, needle.length);
    }
  }

  if (!snippets.length) {
    // Match may only exist in collapsed haystack — fall back to head of OCR
    return source.slice(0, 1600);
  }

  return snippets
    .map((s, i) => {
      const label =
        snippets.length === 1
          ? "Context (before «match» after)"
          : `Context ${i + 1} (before «match» after)`;
      return `${label}:\n${s}`;
    })
    .join("\n\n");
}

/**
 * Same character repeated (xxx, xx, aaa). OCR often invents these from
 * Chrome tab × close icons / UI chrome — never treat as slang flex-match.
 */
function isMonoLetterRepeat(s: string): boolean {
  const t = String(s || "").trim();
  return t.length >= 2 && /^(.)\1+$/i.test(t);
}

/** Adult / indecent cues — required near ambiguous short hits like "xxx". */
const ADULT_OCR_CUES = [
  "porn",
  "pornhub",
  "xvideos",
  "xnxx",
  "xhamster",
  "onlyfans",
  "chaturbate",
  "redtube",
  "hentai",
  "nsfw",
  "nude",
  "nudes",
  "erotic",
  "webcam",
  "escort",
  "sex video",
  "adult video",
  "adult content",
];

/** Short adult tokens that OCR often invents from UI chrome. */
const AMBIGUOUS_ADULT_TOKENS = new Set([
  "xxx",
  "xx",
  "sex",
  "nude",
  "porn",
]);

/** Interact HRM chrome fingerprints (incl. typical OCR garble). */
const HRM_UI_OCR_SIGNALS = [
  "interact hrm",
  "loan & advance",
  "loan and advance",
  "financial request",
  "financial-requests",
  "employees history",
  "awaiting manager",
  "monthly payroll",
  "monthly deduction",
  "employee-dashboard",
  "guard-screenshots",
  "welcome back",
  "today's desk",
  "todays desk",
  "punch status",
  "hours today",
  "clock out",
  "policy inbox",
  "laan & aiviece",
  "laan &",
  "aiviece",
  "feancial",
  "192.168.",
];

/** Tokens OCR often invents from UI chrome — never trust soft OCR-word path alone. */
const SOFT_TRUST_BLOCKED = new Set([
  ...AMBIGUOUS_ADULT_TOKENS,
  "shit",
  "xnxx",
  "xnx",
  "fuck",
]);

/**
 * Dashboard “Shift starts/ends” is routinely OCR’d as “Shit …” — never ticket that.
 */
export function looksLikeShitFromShiftMisread(
  rawText: string,
  needle: string,
): boolean {
  if (String(needle || "").trim().toLowerCase() !== "shit") return false;
  const raw = String(rawText || "");
  for (const { win, slice } of windowsAroundNeedle(raw, "shit")) {
    // Capital “Shit” next to shift/attendance chrome ≈ misread of “Shift”.
    if (
      /shift|starts|ends|punch|attendance|hours today|clock out|on time|working|late|absent|avg hours|this week|today.?s desk/i.test(
        win,
      )
    ) {
      return true;
    }
    if (
      slice[0] === "S" &&
      /start|end|punch|time|hour|desk|week|status/i.test(win)
    ) {
      return true;
    }
  }
  return false;
}

function wordBoundaryHit(source: string, needle: string): boolean {
  const re = new RegExp(
    `(?:^|[^a-z0-9_])${escapeRegExp(needle)}(?:[^a-z0-9_]|$)`,
    "i",
  );
  return re.test(source);
}

/** Window around a case-insensitive hit of needle inside source. */
function windowsAroundNeedle(
  source: string,
  needle: string,
  radius = 120,
): Array<{ slice: string; win: string; idx: number }> {
  const raw = String(source || "");
  const n = String(needle || "");
  if (!raw || !n) return [];
  const lower = raw.toLowerCase();
  const needleLower = n.toLowerCase();
  const out: Array<{ slice: string; win: string; idx: number }> = [];
  let from = 0;
  while (from < lower.length && out.length < 8) {
    const idx = lower.indexOf(needleLower, from);
    if (idx < 0) break;
    out.push({
      slice: raw.slice(idx, idx + n.length),
      win: lower.slice(Math.max(0, idx - radius), idx + n.length + radius),
      idx,
    });
    from = idx + Math.max(1, n.length);
  }
  return out;
}

function hasAdultCorroboration(winLower: string): boolean {
  if (ADULT_OCR_CUES.some((c) => winLower.includes(c))) return true;
  return /(?:^|[^a-z0-9])xxx\s*\.|\/xxx(?:[^a-z0-9]|$)|xxx\s*com/i.test(
    winLower,
  );
}

/**
 * OCR garbage around a hit (Chrome tabs, garbled UI) — not readable prose.
 */
export function looksLikeOcrGibberishWindow(win: string): boolean {
  const t = String(win || "").toLowerCase().replace(/[^\S\n]+/g, " ").trim();
  if (!t) return true;
  const tokens = t.match(/[a-z0-9]{2,}/g) || [];
  if (tokens.length < 2) return true;
  let weird = 0;
  for (const tok of tokens) {
    const noVowel = tok.length >= 4 && !/[aeiou]/.test(tok);
    const xHeavy = /^(?:x+|0x|x{2,})$/i.test(tok);
    const mixedDigitJunk = /\d/.test(tok) && /[a-z]/.test(tok) && tok.length <= 4;
    const triple = /(.)\1{2,}/.test(tok);
    if (noVowel || xHeavy || mixedDigitJunk || triple) weird += 1;
  }
  return weird / tokens.length >= 0.45;
}

/** Screenshot is clearly our HRM app UI (OCR may garble labels). */
export function isInteractHrmUiOcr(text: string): boolean {
  const t = String(text || "").toLowerCase();
  if (!t.trim()) return false;
  let hits = 0;
  for (const s of HRM_UI_OCR_SIGNALS) {
    if (t.includes(s)) hits += 1;
  }
  // OCR often keeps "admin" + loan/register even when labels are mangled.
  if (/admin/.test(t) && /(loan|register|payroll|advance|feancial|laan)/.test(t)) {
    hits += 1;
  }
  if (/chrome/.test(t) && /interact|hrm|192\.168\./.test(t)) hits += 1;
  return hits >= 2;
}

/**
 * True when a mono-repeat keyword (e.g. xxx) looks intentional — not OCR
 * garbage like mixed-case "XxX" from browser tab close buttons.
 */
export function monoRepeatKeywordIsCredible(
  source: string,
  needle: string,
): boolean {
  const n = String(needle || "").trim();
  if (!isMonoLetterRepeat(n)) return false;
  for (const { slice, win } of windowsAroundNeedle(source, n)) {
    const uniformCase =
      slice === slice.toLowerCase() || slice === slice.toUpperCase();
    if (uniformCase && hasAdultCorroboration(win)) return true;
  }
  return false;
}

/**
 * Final authenticity gate — prefer missing a weak OCR hit over a false ticket.
 * Real typed abuse / adult pages still pass (clear contiguous word + readable context).
 * NEVER invent words by joining spaced OCR letters (B + C → BC).
 */
export function keywordHitIsAuthentic(
  rawText: string,
  haystack: string,
  needle: string,
): boolean {
  const raw = String(rawText || "");
  const hay = String(haystack || raw);
  const n = String(needle || "").trim();
  if (!n || n.length < 2) return false;

  // Phrases / domains: must appear as written in RAW OCR (not collapsed fiction).
  if (/\s/.test(n) || n.includes(".")) {
    return raw.toLowerCase().includes(n.toLowerCase());
  }

  // 2-letter tokens (bc, ok, hr, it…) — OCR invents these constantly. Never ticket.
  if (n.length < 3 && !n.includes(".")) {
    return false;
  }

  // xxx / xx — adult context required (never Chrome × icons / Policy inbox subjects).
  if (isMonoLetterRepeat(n)) {
    return monoRepeatKeywordIsCredible(raw, n);
  }

  // “Shift” → “Shit” on employee dashboard — never authentic.
  if (looksLikeShitFromShiftMisread(raw, n)) {
    return false;
  }

  // Contiguous word-boundary match in RAW OCR only (no letter-join haystack).
  if (!wordBoundaryHit(raw, n)) {
    return false;
  }

  const windows = windowsAroundNeedle(raw, n).filter((w) => {
    const before = w.idx === 0 ? "" : raw[w.idx - 1];
    const after =
      w.idx + n.length >= raw.length ? "" : raw[w.idx + n.length];
    return (
      (!before || /[^a-z0-9_]/i.test(before)) &&
      (!after || /[^a-z0-9_]/i.test(after))
    );
  });
  if (!windows.length) return false;

  const hrmUi = isInteractHrmUiOcr(raw);
  const ambiguousAdult = AMBIGUOUS_ADULT_TOKENS.has(n.toLowerCase());
  const nLower = n.toLowerCase();

  for (const { slice, win } of windows) {
    // Mixed-case short junk (XxX) on short needles.
    if (
      n.length <= 4 &&
      slice !== slice.toLowerCase() &&
      slice !== slice.toUpperCase()
    ) {
      continue;
    }
    if (n.length <= 4 && looksLikeOcrGibberishWindow(win) && !hasAdultCorroboration(win)) {
      continue;
    }
    if (hrmUi && ambiguousAdult && !hasAdultCorroboration(win)) {
      continue;
    }
    // Dashboard / Policy UI: short swear tokens are almost always OCR noise.
    if (hrmUi && (nLower === "shit" || nLower === "fuck") && !hasAdultCorroboration(win)) {
      continue;
    }
    if (hrmUi && n.length <= 4 && looksLikeOcrGibberishWindow(win)) {
      continue;
    }
    return true;
  }
  return false;
}

/**
 * Haystack for websites/files — raw OCR + extracted URLs/filenames.
 * Does NOT join spaced letters (that invented false "BC" / "xxx" tickets).
 */
export function preparePolicyHaystack(text: string): string {
  const raw = String(text || "");
  if (!raw.trim()) return "";

  const urls =
    raw.match(
      /https?:\/\/[^\s"'<>]+|www\.[^\s"'<>]+|[a-z0-9][a-z0-9.-]{1,60}\.(?:com|net|org|pk|io|co|info|tv|me|app|xyz)(?:\/[^\s"'<>]*)?/gi
    ) || [];
  const files =
    raw.match(
      /\b[\w.-]+\.(?:pdf|docx?|xlsx?|pptx?|zip|rar|7z|torrent|txt|csv|rtf)\b/gi
    ) || [];

  return [raw, urls.join("\n"), files.join("\n")]
    .filter((p) => p && p.trim())
    .join("\n");
}

export type OcrTrustedWord = { text: string; confidence: number };

/** Whole-screenshot OCR/vision must look readable before we raise a keyword ticket. */
export function ocrScanLooksReliable(
  text: string,
  opts?: {
    quality?: number | null;
    trustedWords?: OcrTrustedWord[];
    /** True when a vision model also read the screenshot (not OCR-only). */
    visionAssisted?: boolean;
  },
): boolean {
  const raw = String(text || "").trim();
  if (raw.length < 8) return false;
  const letters = (raw.match(/[A-Za-z\u0600-\u06FF]/g) || []).length;
  if (letters / raw.length < 0.28) return false;
  // Do NOT judge only the first 400 chars (browser chrome is often gibberish while
  // Notepad / chat text later is clear). Sample a few windows across the scan.
  const samples = [
    raw.slice(0, 400),
    raw.slice(Math.max(0, Math.floor(raw.length / 2) - 200), Math.floor(raw.length / 2) + 200),
    raw.slice(Math.max(0, raw.length - 400)),
  ];
  const anyReadable = samples.some((s) => s.trim() && !looksLikeOcrGibberishWindow(s));
  if (!anyReadable) return false;
  const vision = Boolean(opts?.visionAssisted);
  const q = opts?.quality;
  // Vision-read text can be clean even when Tesseract quality is poor.
  if (!vision && q != null && Number.isFinite(q) && q < 28) return false;
  const trusted = opts?.trustedWords || [];
  // Dual-pass OCR should usually yield a few trusted tokens on a real desktop.
  if (!vision && trusted.length === 0 && raw.length < 40) return false;
  return true;
}

/**
 * High-confidence OCR word list proves the token was visibly read (not invented).
 */
export function keywordInTrustedOcrWords(
  needle: string,
  trustedWords: OcrTrustedWord[] | null | undefined,
  minConf = 55,
): boolean {
  const n = String(needle || "").trim().toLowerCase();
  if (!n || !trustedWords?.length) return false;
  for (const w of trustedWords) {
    if (Number(w.confidence) < minConf) continue;
    const t = String(w.text || "").trim().toLowerCase();
    if (!t) continue;
    if (t === n) return true;
    // Phrase: all tokens present as trusted words
    if (/\s/.test(n)) {
      const parts = n.split(/\s+/).filter(Boolean);
      if (parts.length && parts.every((p) => trustedWords.some((x) => String(x.text || "").toLowerCase() === p && Number(x.confidence) >= minConf))) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Visible proof for a keyword on a scan that already passed ocrScanLooksReliable:
 * contiguous authentic match in RAW OCR text is enough (screenshot + readable OCR).
 * High-confidence token match is a bonus path, never a blocker that drops real hits
 * like "besharam" when Tesseract trusted other UI words but scored this token lower.
 * Soft path is BLOCKED for xxx/shit/etc — trusted OCR alone invented Policy inbox + Shift FPs.
 */
function hasVisibleKeywordProof(
  raw: string,
  source: string,
  needle: string,
  trustedWords: OcrTrustedWord[] | null | undefined,
): boolean {
  if (keywordHitIsAuthentic(raw, source, needle)) return true;
  const n = String(needle || "").trim().toLowerCase();
  if (
    !n ||
    isMonoLetterRepeat(n) ||
    SOFT_TRUST_BLOCKED.has(n) ||
    looksLikeShitFromShiftMisread(raw, needle)
  ) {
    return false;
  }
  // Soft path: exact high-confidence OCR word even if surrounding text is messy.
  return keywordInTrustedOcrWords(needle, trustedWords, 55);
}

/**
 * Word-aware match against the saved Words list (OCR + vision text).
 * Authentic contiguous proof → ticket. No flex gaps / letter-join fiction.
 * If any authentic hit exists, do not drop the whole scan for messy chrome OCR.
 */
export function findMatchedKeywords(
  text: string,
  keywords: string[],
  trustedWords?: OcrTrustedWord[] | null,
  visionAssisted?: boolean,
  quality?: number | null,
): string[] {
  const raw = String(text || "");
  const source = preparePolicyHaystack(raw);
  if (!source.trim()) return [];

  const hits: string[] = [];
  for (const kw of keywords) {
    const needle = String(kw || "").trim();
    if (needle.length < 2) continue;

    if (/\s/.test(needle) || needle.includes(".")) {
      if (
        raw.toLowerCase().includes(needle.toLowerCase()) &&
        hasVisibleKeywordProof(raw, source, needle, trustedWords)
      ) {
        hits.push(needle);
      }
      continue;
    }

    // Single tokens: length ≥ 3 and contiguous raw boundary hit.
    if (needle.length < 3) continue;

    if (
      wordBoundaryHit(raw, needle) &&
      hasVisibleKeywordProof(raw, source, needle, trustedWords)
    ) {
      hits.push(needle);
    }
  }

  if (!hits.length) return [];

  // Authentic list hits found — keep them even if overall chrome OCR looks messy.
  // Still require a minimally readable scan so empty/garbage buffers never ticket.
  const reliable = ocrScanLooksReliable(raw, {
    quality: quality ?? null,
    trustedWords: trustedWords || [],
    visionAssisted: Boolean(visionAssisted),
  });
  if (reliable) return [...new Set(hits)];

  // Soft fallback: keep authentic contiguous hits when vision helped or text is long.
  if (visionAssisted || raw.trim().length >= 40) {
    return [...new Set(hits)];
  }
  return [];
}

function normalizeLoose(s: string) {
  return String(s || "")
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .trim();
}

/** Substring match for sites/apps/upload phrases. */
export function findMatchedLoose(haystack: string, needles: string[]): string[] {
  const source = normalizeLoose(preparePolicyHaystack(haystack));
  if (!source) return [];
  const hits: string[] = [];
  for (const item of needles) {
    const needle = normalizeLoose(item);
    if (needle.length < 2) continue;
    if (source.includes(needle)) hits.push(item.trim());
  }
  return [...new Set(hits)];
}

export type PolicyMatch = {
  kind: GuardPolicyKind;
  matched: string[];
  evidence: string;
};

/**
 * OCR of our own Policy admin UI / Policy inbox — do not raise alerts for the
 * word list itself or for prior ticket subjects (“xxx on screen”) on that page.
 * Must NOT treat normal chat that merely mentions "Guard policy" / tickets as a
 * self-scan (that previously swallowed real hits like “Harami Kutta” in Cursor).
 */
export function isPolicySettingsSelfScan(text: string): boolean {
  const t = String(text || "").toLowerCase();
  if (!t.trim()) return false;

  // Strong single cues that belong to the Policy settings / inbox chrome.
  if (
    /enable policy alerts|words \(ocr\)|save policy|restricted words|policy inbox/.test(
      t,
    )
  ) {
    return true;
  }

  // Reading an existing Policy alert ticket (subjects re-trigger matched words).
  if (
    /policy alert/.test(t) &&
    (/restricted word/.test(t) ||
      /on screen/.test(t) ||
      /word matched/.test(t) ||
      /tkt-\d{4}-\d+/i.test(t))
  ) {
    return true;
  }

  // Policy tab strip even when OCR garbles “inbox” / “Words”.
  if (
    /websites/.test(t) &&
    /uploads/.test(t) &&
    (/apps/.test(t) || /appt/.test(t)) &&
    (/policy|guard|dedup|settings|satine/.test(t) || /tkt-\d+/i.test(t))
  ) {
    return true;
  }

  // Weaker admin cues — need two together (never "guard policy" alone in chat).
  const adminCues = [
    "policy inbox",
    "guard-screenshots",
    "guard policy",
    "keyword watch",
    "dedup minutes",
    "ocr reads the screenshot",
  ];
  const cueHits = adminCues.filter((c) => t.includes(c)).length;
  if (cueHits >= 2) return true;

  // Dense dump of many policy keywords = reading the Words textarea.
  const markers = [
    "adult video",
    "harassment",
    "bagairat",
    "besharam",
    "pornhub",
    "onlyfans",
  ];
  const hits = markers.filter((m) => t.includes(m)).length;
  return hits >= 3;
}

/**
 * Keep only the word/phrase the employee most likely used — not the whole policy list.
 */
export function pickPrimaryMatches(
  text: string,
  matched: string[],
  max = 1
): string[] {
  const uniq = [...new Set(matched.map((m) => String(m || "").trim()).filter(Boolean))];
  if (uniq.length <= max) return uniq;
  if (isPolicySettingsSelfScan(text)) return [];

  const source = preparePolicyHaystack(text).toLowerCase();
  const scored = uniq.map((word) => {
    const needle = word.toLowerCase();
    const idx = source.indexOf(needle);
    let neighborHits = 0;
    if (idx >= 0) {
      const win = source.slice(Math.max(0, idx - 60), idx + needle.length + 60);
      for (const other of uniq) {
        if (other === word) continue;
        if (win.includes(other.toLowerCase())) neighborHits += 1;
      }
    }
    return {
      word,
      // Prefer isolated + longer phrases (e.g. "adult video" over noise).
      score: neighborHits * 10 - word.length,
    };
  });
  scored.sort((a, b) => a.score - b.score || b.word.length - a.word.length);
  return scored.slice(0, max).map((s) => s.word);
}

export type PolicyEvalOptions = {
  /** High-confidence Tesseract / vision words — proof for keyword tickets. */
  trustedWords?: OcrTrustedWord[] | null;
  /** 0–100 scan quality from dual-pass OCR. */
  quality?: number | null;
  /** Vision model also looked at the screenshot (OCR + image read). */
  visionAssisted?: boolean;
};

/**
 * RULE (mandatory): every OCR / Image→Text result must evaluate ALL Policy tabs:
 * Words + Websites + Uploads + Apps. Never skip a category because another matched.
 * Callers may still skip ticket create (disabled / dedup / no_match).
 */
export function evaluateAllPolicyMatches(
  text: string,
  settings: GuardKeywordWatchSettings,
  opts?: PolicyEvalOptions,
): PolicyMatch[] {
  const source = String(text || "");
  if (!source.trim()) return [];
  if (isPolicySettingsSelfScan(source)) return [];

  const hay = preparePolicyHaystack(source);
  const trustedWords = opts?.trustedWords || null;
  const quality = opts?.quality ?? null;
  const visionAssisted = Boolean(opts?.visionAssisted);
  const out: PolicyMatch[] = [];

  const sites = pickPrimaryMatches(
    source,
    findMatchedLoose(hay, settings.websites),
    2,
  );
  if (sites.length) {
    out.push({
      kind: "website",
      matched: sites,
      evidence: buildEvidenceAroundMatches(source, sites),
    });
  }

  const uploads = pickPrimaryMatches(
    source,
    findMatchedLoose(hay, settings.uploads),
    2,
  );
  if (uploads.length) {
    out.push({
      kind: "upload",
      matched: uploads,
      evidence: buildEvidenceAroundMatches(source, uploads),
    });
  }

  const apps = pickPrimaryMatches(
    source,
    findMatchedLoose(hay, settings.apps),
    2,
  );
  if (apps.length) {
    out.push({
      kind: "app",
      matched: apps,
      evidence: buildEvidenceAroundMatches(source, apps),
    });
  }

  // Words: every saved list entry + authentic contiguous proof.
  const words = pickPrimaryMatches(
    source,
    findMatchedKeywords(
      source,
      settings.keywords,
      trustedWords,
      visionAssisted,
      quality,
    ),
    1,
  );
  if (words.length) {
    out.push({
      kind: "keyword",
      matched: words,
      evidence: buildEvidenceAroundMatches(source, words),
    });
  }

  return out;
}

/**
 * Single best match (compat for audio / older callers).
 * Preference: keyword → website → upload → app.
 */
export function evaluateTextPolicy(
  text: string,
  settings: GuardKeywordWatchSettings,
  opts?: PolicyEvalOptions,
): PolicyMatch | null {
  const all = evaluateAllPolicyMatches(text, settings, opts);
  if (!all.length) return null;
  const order: GuardPolicyKind[] = ["keyword", "website", "upload", "app"];
  for (const kind of order) {
    const hit = all.find((m) => m.kind === kind);
    if (hit) return hit;
  }
  return all[0] || null;
}

/** App-activity: scan Apps + Websites + Uploads — never skip a category. */
export function evaluateAllAppActivityMatches(
  appName: string,
  appPath: string | null | undefined,
  caption: string | null | undefined,
  settings: GuardKeywordWatchSettings,
): PolicyMatch[] {
  const appHay = [appName, appPath || ""].filter(Boolean).join("\n");
  const captionHay = String(caption || "");
  const combined = [appHay, captionHay].filter(Boolean).join("\n");
  const out: PolicyMatch[] = [];

  const apps = findMatchedLoose(appHay, settings.apps);
  if (apps.length) {
    out.push({
      kind: "app",
      matched: apps,
      evidence: buildEvidenceAroundMatches(combined, apps),
    });
  }

  const sites = findMatchedLoose(combined, settings.websites);
  if (sites.length) {
    out.push({
      kind: "website",
      matched: sites,
      evidence: buildEvidenceAroundMatches(combined, sites),
    });
  }

  const uploads = findMatchedLoose(combined, settings.uploads);
  if (uploads.length) {
    out.push({
      kind: "upload",
      matched: uploads,
      evidence: buildEvidenceAroundMatches(combined, uploads),
    });
  }

  return out;
}

export function evaluateAppActivityPolicy(
  appName: string,
  appPath: string | null | undefined,
  caption: string | null | undefined,
  settings: GuardKeywordWatchSettings
): PolicyMatch | null {
  const all = evaluateAllAppActivityMatches(appName, appPath, caption, settings);
  if (!all.length) return null;
  const order: GuardPolicyKind[] = ["app", "website", "upload"];
  for (const kind of order) {
    const hit = all.find((m) => m.kind === kind);
    if (hit) return hit;
  }
  return all[0] || null;
}

export type OcrScanFileResult = {
  text: string;
  words: OcrTrustedWord[];
  quality: number | null;
  meanConfidence: number | null;
  passes: number;
  darkUi: boolean;
  visionAssisted: boolean;
  visionText: string;
  provider: string;
};

type PolicyScanVisionMode = "off" | "only" | "always" | "if_weak";

function policyVisionModeFromEnv(): "off" | "on_miss" | "always" | "if_weak" {
  const raw = String(process.env.GUARD_VISION_POLICY || "on_miss")
    .trim()
    .toLowerCase();
  if (raw === "0" || raw === "off" || raw === "false" || raw === "never") {
    return "off";
  }
  if (raw === "always" || raw === "1" || raw === "on" || raw === "true") {
    return "always";
  }
  if (raw === "if_weak" || raw === "weak") return "if_weak";
  return "on_miss";
}

function ocrScanFromFile(
  absPath: string,
  vision: PolicyScanVisionMode = "off",
): Promise<OcrScanFileResult> {
  const script = path.join(process.cwd(), "image-to-text", "run-scan.js");
  return new Promise((resolve, reject) => {
    // Staging is ~2GB RAM — keep OCR child heap modest (override via env).
    const ocrHeap = Math.max(
      128,
      Math.min(448, Number(process.env.GUARD_SS_OCR_HEAP_MB || 256) || 256),
    );
    // Vision-only child needs almost no heap (cloud API + small JPEG).
    const heap = vision === "only" ? Math.min(192, ocrHeap) : ocrHeap;
    execFile(
      process.execPath,
      [`--max-old-space-size=${heap}`, script, absPath, vision],
      {
        cwd: process.cwd(),
        env: process.env,
        // OCR alone ~90s; vision-only cloud call usually <30s.
        timeout: vision === "only" ? 45_000 : 100_000,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout) => {
        const raw = String(stdout || "").trim();
        try {
          const parsed = JSON.parse(raw) as {
            ok?: boolean;
            text?: string;
            words?: OcrTrustedWord[];
            quality?: number | null;
            meanConfidence?: number | null;
            passes?: number;
            darkUi?: boolean;
            visionAssisted?: boolean;
            visionText?: string;
            provider?: string;
            error?: string;
          };
          if (!parsed.ok) {
            reject(new Error(parsed.error || "OCR failed"));
            return;
          }
          const words = Array.isArray(parsed.words)
            ? parsed.words
                .map((w) => ({
                  text: String(w?.text || "").trim(),
                  confidence: Number(w?.confidence) || 0,
                }))
                .filter((w) => w.text.length >= 2 && w.confidence > 0)
            : [];
          resolve({
            text: String(parsed.text || ""),
            words,
            quality:
              parsed.quality == null || !Number.isFinite(Number(parsed.quality))
                ? null
                : Number(parsed.quality),
            meanConfidence:
              parsed.meanConfidence == null ||
              !Number.isFinite(Number(parsed.meanConfidence))
                ? null
                : Number(parsed.meanConfidence),
            passes: Number(parsed.passes) || 1,
            darkUi: Boolean(parsed.darkUi),
            visionAssisted: Boolean(parsed.visionAssisted),
            visionText: String(parsed.visionText || ""),
            provider: String(parsed.provider || "tesseract"),
          });
          return;
        } catch {
          /* fall through */
        }
        reject(
          new Error(err ? "OCR process failed" : "OCR returned an invalid response")
        );
      }
    );
  });
}

function mergeTrustedWords(
  a: OcrTrustedWord[],
  b: OcrTrustedWord[],
): OcrTrustedWord[] {
  const map = new Map<string, OcrTrustedWord>();
  for (const w of [...a, ...b]) {
    const key = String(w.text || "").trim().toLowerCase();
    if (!key) continue;
    const prev = map.get(key);
    if (!prev || Number(w.confidence) > Number(prev.confidence)) {
      map.set(key, {
        text: String(w.text || "").trim(),
        confidence: Number(w.confidence) || 0,
      });
    }
  }
  return [...map.values()];
}

export type KeywordAlertInput = {
  absolutePath: string;
  relativePath: string;
  employeeId: string;
  employeeName?: string;
  pseudonym?: string;
  ocrText?: string;
  /** Trusted high-confidence OCR / vision tokens (visible proof). */
  ocrWords?: OcrTrustedWord[];
  ocrQuality?: number | null;
  visionAssisted?: boolean;
};

export type KeywordAlertResult =
  | { ok: true; skipped: true; reason: string }
  | {
      ok: true;
      skipped?: false;
      ticketId: number;
      ticketNumber: string;
      matched: string[];
      kind: GuardPolicyKind;
    }
  | { ok: false; error: string };

function kindLabel(kind: GuardPolicyKind) {
  if (kind === "website") return "restricted website";
  if (kind === "app") return "restricted app";
  if (kind === "upload") return "restricted upload / file action";
  return "abusive / indecent wording";
}

function buildProfessionalSummary(input: {
  kind: GuardPolicyKind;
  matched: string[];
  employeeName: string;
  appName?: string | null;
  caption?: string | null;
}): { subject: string; summary: string; detailLines: string[] } {
  const word = input.matched[0] || "restricted content";
  const app = String(input.appName || "").trim();
  const caption = String(input.caption || "").trim();
  const whereApp = app || "an unknown application";
  const whereCaption = caption ? ` (“${caption.slice(0, 120)}”)` : "";

  let summary: string;
  if (input.kind === "website") {
    summary = `Employee accessed or viewed a restricted website/link “${word}” while using ${whereApp}${whereCaption}.`;
  } else if (input.kind === "upload") {
    summary = `Employee performed a restricted file/upload action involving “${word}” while using ${whereApp}${whereCaption}.`;
  } else if (input.kind === "app") {
    summary = `Employee used a restricted application “${word}”${caption ? ` — window: “${caption.slice(0, 120)}”` : ""}.`;
  } else {
    summary = `Restricted word “${word}” was detected on a screenshot while ${whereApp} was active${whereCaption}. This is OCR of on-screen text (not proof the employee typed it).`;
  }

  const subject =
    input.kind === "keyword"
      ? `Policy alert — ${input.employeeName} · “${word}” on screen · ${whereApp}`
      : `Policy alert — ${input.employeeName} · ${kindLabel(input.kind)} · ${word}`;

  const detailLines = [
    summary,
    "",
    `Employee: ${input.employeeName}`,
    app ? `Application: ${app}` : null,
    caption ? `Window title: ${caption.slice(0, 200)}` : null,
    `Matched: ${input.matched.join(", ")}`,
    `Detected: ${formatDateTimeInServerTz(new Date())}`,
  ].filter((line): line is string => line != null);

  return { subject, summary, detailLines };
}

/** Silent: inbox only — no manager toast popup. */
function broadcastSilentTicket(ticket: Record<string, unknown>) {
  broadcastWsEvent({
    type: "ticket_update",
    ticket,
    silent: true,
  });
}

export async function createGuardPolicyTicket(input: {
  employeeId: string;
  employeeName?: string;
  pseudonym?: string;
  kind: GuardPolicyKind;
  matched: string[];
  evidence: string;
  relativePath?: string;
  sourceDetail?: string;
  appName?: string | null;
  caption?: string | null;
}): Promise<KeywordAlertResult> {
  await ensureEmployeeTicketsTable();
  const settings = await getGuardKeywordWatchSettings();
  if (!settings.enabled) {
    return { ok: true, skipped: true, reason: "disabled" };
  }
  const primaryMatched = pickPrimaryMatches(
    input.evidence,
    input.matched,
    input.kind === "keyword" ? 1 : 2
  );
  if (!primaryMatched.length) {
    return { ok: true, skipped: true, reason: "no_match" };
  }

  // Keyword alerts must attach a screenshot path — visible proof only.
  if (input.kind === "keyword" && !String(input.relativePath || "").trim()) {
    return { ok: true, skipped: true, reason: "no_screenshot_proof" };
  }
  // Evidence must still contain the matched token (contiguous).
  if (input.kind === "keyword") {
    const ev = String(input.evidence || "").toLowerCase();
    const okProof = primaryMatched.every((m) =>
      ev.includes(String(m).toLowerCase()),
    );
    if (!okProof) {
      return { ok: true, skipped: true, reason: "evidence_missing_word" };
    }
  }

  const employeeId = String(input.employeeId || "").trim();
  if (!employeeId) {
    return { ok: false, error: "employee_id required" };
  }

  let employeeName = String(input.employeeName || "").trim();
  let pseudonym = String(input.pseudonym || "").trim();
  try {
    const [rows] = await pool.query(
      `SELECT first_name, last_name, pseudonym FROM hrm_employees WHERE id = ? LIMIT 1`,
      [employeeId]
    );
    const emp = (
      rows as { first_name?: string; last_name?: string; pseudonym?: string }[]
    )[0];
    if (emp) {
      const n = `${emp.first_name || ""} ${emp.last_name || ""}`.trim();
      if (n) employeeName = n;
      if (emp.pseudonym?.trim()) pseudonym = emp.pseudonym.trim();
    }
  } catch {
    /* keep */
  }
  if (!pseudonym) {
    pseudonym = (await getEmployeePseudonym(employeeId)) || "";
  }
  if (!employeeName) employeeName = `Employee ${employeeId}`;

  let appName = String(input.appName || "").trim();
  let caption = String(input.caption || "").trim();
  if (!appName) {
    try {
      const latest = await getLatestAppActivity(employeeId);
      if (latest) {
        appName = latest.appName || "";
        if (!caption) caption = latest.caption || "";
      }
    } catch {
      /* optional context */
    }
  }

  const dedupMs = settings.dedupMinutes * 60 * 1000;
  // Dedup ONLY the same kind + same primary matched token — never block a new
  // restricted word (e.g. harami) because an earlier kutta ticket is still open.
  try {
    const [dupRows] = await pool.query(
      `SELECT id, ticket_number, requested_at, status, form_data, subject
       FROM ${EMPLOYEE_TICKETS_TABLE}
       WHERE employee_id = ?
         AND ticket_type = ?
         AND status IN ('pending', 'in_progress')
       ORDER BY id DESC
       LIMIT 40`,
      [employeeId, GUARD_KEYWORD_TICKET_TYPE]
    );
    const cutoff = Date.now() - dedupMs;
    const primaryKey = String(primaryMatched[0] || "")
      .trim()
      .toLowerCase();
    const recent = (Array.isArray(dupRows) ? dupRows : []).find((row) => {
      const r = row as {
        id?: number;
        requested_at?: string | Date;
        form_data?: unknown;
        subject?: string;
      };
      const raw = r.requested_at;
      let ts = 0;
      if (raw instanceof Date) ts = raw.getTime();
      else if (raw != null) {
        const s = String(raw).trim();
        // Naive DB times are UTC wall clock (Mongo sqlNow).
        const normalized = s.includes("T") ? s : s.replace(" ", "T");
        const hasTz = /[zZ]|[+-]\d{2}:?\d{2}$/.test(normalized);
        ts = Date.parse(hasTz ? normalized : `${normalized}Z`);
      }
      if (!Number.isFinite(ts) || ts < cutoff) return false;

      let fd: Record<string, unknown> = {};
      const rawFd = r.form_data;
      if (rawFd && typeof rawFd === "object") {
        fd = rawFd as Record<string, unknown>;
      } else if (typeof rawFd === "string" && rawFd.trim()) {
        try {
          fd = JSON.parse(rawFd) as Record<string, unknown>;
        } catch {
          fd = {};
        }
      }
      const kind = String(fd.policy_kind || "keyword").toLowerCase();
      if (kind !== String(input.kind).toLowerCase()) return false;
      const matched = Array.isArray(fd.matched)
        ? (fd.matched as unknown[]).map((m) => String(m || "").trim().toLowerCase())
        : [];
      if (primaryKey && matched.some((m) => m === primaryKey)) return true;
      // Fallback: subject still quotes the word when form_data matched was empty.
      if (
        primaryKey &&
        String(r.subject || "")
          .toLowerCase()
          .includes(`“${primaryKey}”`)
      ) {
        return true;
      }
      if (
        primaryKey &&
        String(r.subject || "")
          .toLowerCase()
          .includes(`"${primaryKey}"`)
      ) {
        return true;
      }
      return false;
    }) as { id: number } | undefined;
    if (recent?.id) {
      return { ok: true, skipped: true, reason: "deduped" };
    }
  } catch {
    /* continue */
  }

  const displayName = pseudonym
    ? `${employeeName} (${pseudonym})`
    : employeeName;
  // Prefer contextual before/after snippets around the matched word(s).
  const contextual = buildEvidenceAroundMatches(
    input.evidence,
    primaryMatched,
  );
  const evidenceClear = clearEvidenceText(contextual || input.evidence);
  const { subject, summary, detailLines } = buildProfessionalSummary({
    kind: input.kind,
    matched: primaryMatched,
    employeeName: displayName,
    appName,
    caption,
  });
  const description = [
    ...detailLines,
    "",
    "Context around match (before «word» after):",
    evidenceClear,
    `HRM ID: ${employeeId}`,
    input.relativePath
      ? `${String(input.sourceDetail || "").toLowerCase().includes("audio") ? "Audio" : "Screenshot"}: ${input.relativePath}`
      : null,
    input.sourceDetail ? `Source: ${input.sourceDetail}` : null,
  ]
    .filter((line) => line != null)
    .join("\n");

  const screenshotPath = String(input.sourceDetail || "")
    .toLowerCase()
    .includes("audio")
    ? null
    : input.relativePath || null;
  const formJson = JSON.stringify({
    employee_id: employeeId,
    employee_name: employeeName,
    pseudonym: pseudonym || null,
    policy_kind: input.kind,
    matched: primaryMatched,
    summary,
    app_name: appName || null,
    caption: caption || null,
    evidence: evidenceClear,
    evidence_has_context: true,
    screenshot_path: screenshotPath,
    audio_path: String(input.sourceDetail || "").toLowerCase().includes("audio")
      ? input.relativePath || null
      : null,
    /** Admin inbox: ticket only when screenshot + OCR evidence exist. */
    authentic_proof: Boolean(
      input.kind !== "keyword" || (screenshotPath && evidenceClear),
    ),
    proof_type:
      input.kind === "keyword"
        ? "screenshot_ocr"
        : input.kind === "website"
          ? "ocr_url"
          : input.kind,
    source: "guard_policy_watch",
    silent: true,
    secret_inbox: true,
  });

  const [result]: any = await pool.query(
    `INSERT INTO ${EMPLOYEE_TICKETS_TABLE}
     (ticket_number, employee_id, employee_name, category, ticket_type, is_custom,
      subject, description, form_data, priority, status, requested_at, updated_at)
     VALUES ('PENDING', ?, ?, 'HR', ?, 0,
      ?, ?, ?, 'high', 'pending', NOW(), NOW())`,
    [
      employeeId,
      employeeName,
      GUARD_KEYWORD_TICKET_TYPE,
      subject,
      description,
      formJson,
    ]
  );

  const id = Number(result?.insertId);
  const ticketNumber = buildTicketNumber(id);
  await pool.query(
    `UPDATE ${EMPLOYEE_TICKETS_TABLE} SET ticket_number = ? WHERE id = ?`,
    [ticketNumber, id]
  );

  const messages = seedEmployeeMessage("Interact Guard", description);
  try {
    await pool.query(
      `UPDATE ${EMPLOYEE_TICKETS_TABLE} SET messages = ? WHERE id = ?`,
      [JSON.stringify(messages), id]
    );
  } catch {
    /* optional */
  }

  const [rows]: any = await pool.query(
    `SELECT * FROM ${EMPLOYEE_TICKETS_TABLE} WHERE id = ? LIMIT 1`,
    [id]
  );
  const ticket = rowToTicket(rows[0]);
  try {
    broadcastSilentTicket({
      ...ticket,
      employee_pseudonym: pseudonym || null,
    } as any);
  } catch {
    /* inbox can still load on refresh */
  }

  return {
    ok: true,
    ticketId: id,
    ticketNumber,
    matched: primaryMatched,
    kind: input.kind,
  };
}

/** @deprecated use createGuardPolicyTicket */
export async function createGuardKeywordTicket(input: {
  employeeId: string;
  employeeName?: string;
  pseudonym?: string;
  matched: string[];
  relativePath: string;
  ocrExcerpt: string;
}): Promise<KeywordAlertResult> {
  return createGuardPolicyTicket({
    employeeId: input.employeeId,
    employeeName: input.employeeName,
    pseudonym: input.pseudonym,
    kind: "keyword",
    matched: input.matched,
    evidence: input.ocrExcerpt,
    relativePath: input.relativePath,
    sourceDetail: "screenshot OCR",
  });
}

const scanning = new Set<string>();

export async function scanScreenshotForKeywordAlerts(
  input: KeywordAlertInput
): Promise<KeywordAlertResult> {
  try {
    const settings = await getGuardKeywordWatchSettings();
    if (!settings.enabled) {
      return { ok: true, skipped: true, reason: "disabled" };
    }

    const abs = String(input.absolutePath || "").trim();
    const employeeId = String(input.employeeId || "").trim();
    if (!abs || !employeeId) {
      return { ok: false, error: "path and employee_id required" };
    }
    if (!String(input.relativePath || "").trim()) {
      return { ok: true, skipped: true, reason: "no_screenshot_proof" };
    }

    const scanKey = `${employeeId}:${abs}`;
    if (scanning.has(scanKey)) {
      return { ok: true, skipped: true, reason: "busy" };
    }
    scanning.add(scanKey);
    try {
      // Light path: local OCR first. Cloud vision only on miss (free Gemini/Groq).
      let text = typeof input.ocrText === "string" ? input.ocrText : "";
      let trustedWords = Array.isArray(input.ocrWords) ? input.ocrWords : [];
      let quality =
        input.ocrQuality == null || !Number.isFinite(Number(input.ocrQuality))
          ? null
          : Number(input.ocrQuality);
      let visionAssisted = Boolean(input.visionAssisted);
      const visionMode = policyVisionModeFromEnv();

      const needsFreshScan =
        input.ocrText == null || !String(text || "").trim();
      if (needsFreshScan) {
        const firstVision: PolicyScanVisionMode =
          visionMode === "always"
            ? "always"
            : visionMode === "if_weak"
              ? "if_weak"
              : "off";
        const scanned = await ocrScanFromFile(abs, firstVision);
        text = scanned.text || text;
        trustedWords = scanned.words.length ? scanned.words : trustedWords;
        if (quality == null) quality = scanned.quality;
        visionAssisted = visionAssisted || scanned.visionAssisted;
      }

      const evalOpts = (): PolicyEvalOptions => ({
        trustedWords,
        quality,
        visionAssisted,
      });

      // Always scan Words + Websites + Uploads + Apps (no category short-circuit).
      let hits = evaluateAllPolicyMatches(text, settings, evalOpts());

      // Vision on miss: if Words list did not hit, try cloud read (sites/uploads
      // alone must not skip keyword scanning).
      const needsVisionForWords =
        !hits.some((h) => h.kind === "keyword") &&
        !visionAssisted &&
        (visionMode === "on_miss" || visionMode === "if_weak");
      if (needsVisionForWords) {
        try {
          const visionScan = await ocrScanFromFile(abs, "only");
          if (visionScan.visionText || visionScan.text) {
            text = [text, visionScan.visionText || visionScan.text]
              .filter((p) => String(p || "").trim())
              .join("\n\n");
            trustedWords = mergeTrustedWords(trustedWords, visionScan.words);
            visionAssisted = true;
            hits = evaluateAllPolicyMatches(text, settings, evalOpts());
          }
        } catch {
          /* keep OCR-only hits */
        }
      }

      if (!hits.length) {
        return { ok: true, skipped: true, reason: "no_match" };
      }
      let appName: string | null = null;
      let caption: string | null = null;
      try {
        const latest = await getLatestAppActivity(employeeId);
        if (latest) {
          appName = latest.appName || null;
          caption = latest.caption || null;
        }
      } catch {
        /* optional */
      }

      const sourceDetail = visionAssisted
        ? "screenshot OCR + vision"
        : "screenshot OCR";

      // One ticket per matched kind so Words is never skipped because .pdf / URL hit first.
      let last: KeywordAlertResult = { ok: true, skipped: true, reason: "no_match" };
      let created: KeywordAlertResult | null = null;
      for (const hit of hits) {
        const result = await createGuardPolicyTicket({
          employeeId,
          employeeName: input.employeeName,
          pseudonym: input.pseudonym,
          kind: hit.kind,
          matched: hit.matched,
          evidence: hit.evidence,
          relativePath: input.relativePath,
          sourceDetail,
          appName,
          caption,
        });
        last = result;
        if (result.ok && !result.skipped) created = result;
      }
      return created || last;
    } finally {
      scanning.delete(scanKey);
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Keyword scan failed",
    };
  }
}

/**
 * RULE entry: Image→Text + screenshot upload must call this — never skip.
 * Evaluates Policy words, websites/links, uploads/docs, apps against OCR text.
 */
export async function enforcePolicyAfterOcr(
  input: KeywordAlertInput
): Promise<KeywordAlertResult> {
  return scanScreenshotForKeywordAlerts(input);
}

export async function scanAppActivityForPolicyAlerts(input: {
  employeeId: string;
  employeeName?: string | null;
  pseudonym?: string | null;
  appName: string;
  appPath?: string | null;
  caption?: string | null;
}): Promise<KeywordAlertResult> {
  try {
    const settings = await getGuardKeywordWatchSettings();
    if (!settings.enabled) {
      return { ok: true, skipped: true, reason: "disabled" };
    }
    const employeeId = String(input.employeeId || "").trim();
    if (!employeeId || !input.appName) {
      return { ok: false, error: "employee_id and app_name required" };
    }
    const hits = evaluateAllAppActivityMatches(
      input.appName,
      input.appPath,
      input.caption,
      settings,
    );
    if (!hits.length) {
      return { ok: true, skipped: true, reason: "no_match" };
    }
    let last: KeywordAlertResult = { ok: true, skipped: true, reason: "no_match" };
    let created: KeywordAlertResult | null = null;
    for (const hit of hits) {
      const result = await createGuardPolicyTicket({
        employeeId,
        employeeName: input.employeeName || undefined,
        pseudonym: input.pseudonym || undefined,
        kind: hit.kind,
        matched: hit.matched,
        evidence: hit.evidence,
        sourceDetail: `app activity · ${input.appName}`,
        appName: input.appName,
        caption: input.caption || null,
      });
      last = result;
      if (result.ok && !result.skipped) created = result;
    }
    return created || last;
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "App policy scan failed",
    };
  }
}
