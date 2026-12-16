import fs from "fs/promises";
import path from "path";

const STOP = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "of",
  "to",
  "in",
  "for",
  "on",
  "with",
  "at",
  "by",
  "from",
  "as",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "this",
  "that",
  "it",
  "we",
  "you",
  "our",
  "your",
  "will",
  "can",
  "must",
  "have",
  "has",
  "had",
  "not",
  "but",
  "if",
  "into",
  "also",
  "etc",
  "via",
]);

export function tokenize(text: string): Set<string> {
  const tokens = String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9+#.\s-]/g, " ")
    .split(/[\s/_.,;:|()[\]{}]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP.has(t) && !/^\d+$/.test(t));
  return new Set(tokens);
}

/** Jaccard similarity 0–100. */
export function jaccardPercent(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter += 1;
  const union = a.size + b.size - inter;
  if (union <= 0) return 0;
  return Math.round((100 * inter) / union);
}

const ROLE_TITLE_RE =
  /\b(administrator|engineer|developer|specialist|manager|analyst|architect|consultant|officer|executive|designer|technician|lead|intern|associate|director|head|coordinator)\b/i;

/** True when a line looks like a person name (e.g. "Ali Khan"), not a job title. */
function looksLikePersonName(line: string): boolean {
  const t = String(line || "").trim();
  if (!t || t.length > 60) return false;
  if (ROLE_TITLE_RE.test(t)) return false;
  if (/[0-9@/\\|]|https?:/i.test(t)) return false;
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 4) return false;
  // Mostly capitalized name tokens, no job keywords
  const nameLike = words.every(
    (w) =>
      /^[A-Z][a-z'’.-]+$/.test(w) ||
      /^[A-Z]{2,}$/.test(w) ||
      /^(bin|binti|al|el|van|de|da|das|dos)$/i.test(w),
  );
  return nameLike;
}

/** Section labels / skill category lines — not a job title. */
function looksLikeSectionHeader(line: string): boolean {
  const t = String(line || "").trim();
  if (!t) return true;
  // Spaced PDF headers: "C O N T A C T", "T E C H N I C A L"
  if (/^[A-Z](?:\s+[A-Z]){2,}\s*$/.test(t)) return true;
  if (
    /^(contact|technical|skills?|languages?|education|experience|projects?|certifications?|awards?|summary|profile|objective|overview|about(\s+me)?)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /^(frontend|backend|databases?|e-?commerce|cms|tools?(?:\s*&\s*devops)?|devops|mobile|cloud|frameworks?|libraries)\s*:/i.test(
      t,
    )
  ) {
    return true;
  }
  if (/^tools?\s*&?\s*devops\b/i.test(t)) return true;
  return false;
}

/** Common form/CV typos so “Deeveloper” still matches Developer. */
function normalizeRoleTypos(text: string): string {
  return String(text || "")
    .replace(/\bdeeveloper\b/gi, "developer")
    .replace(/\bdevelopper\b/gi, "developer")
    .replace(/\badminstrator\b/gi, "administrator")
    .replace(/\benginering\b/gi, "engineering")
    .replace(/\bfullstack\b/gi, "full stack")
    .replace(/\bfull-stack\b/gi, "full stack");
}

/**
 * Prefer a role/title line near the top of the CV — skip the person name
 * and section headers (CONTACT / Tools & DevOps / Frontend:…).
 */
export function extractResumeTitle(text: string): string {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const candidates: string[] = [];
  for (const line of lines.slice(0, 25)) {
    if (line.length < 4 || line.length > 120) continue;
    if (/@|http|www\.|phone|email|address|resume|curriculum|linkedin|github/i.test(line))
      continue;
    if (/^\+?\d[\d\s()-]{7,}$/.test(line)) continue;
    if (looksLikePersonName(line)) continue;
    if (looksLikeSectionHeader(line)) continue;
    if (
      ROLE_TITLE_RE.test(line) ||
      /network|full[\s-]?stack|software|devops|security|system/i.test(line)
    ) {
      return line.slice(0, 160);
    }
    candidates.push(line);
  }
  return (
    candidates.find((l) => !looksLikeSectionHeader(l))?.slice(0, 160) ||
    ""
  );
}

const CURRENT_ADDR_RE =
  /current\s*(address|location|residence|city)|present\s*(address|location)|currently\s*(living|based|residing)|address\s*\(current\)/i;
const PERMANENT_ADDR_RE =
  /permanent\s*(address|residence|city)|home\s*address|domicile|address\s*\(permanent\)/i;
const GENERIC_ADDR_RE =
  /^(address|location|city|based\s+in|residing\s+in)\b/i;

function blockFromLines(
  lines: string[],
  startIdx: number,
  stopRe?: RegExp,
): string {
  const block: string[] = [];
  for (let i = startIdx; i < Math.min(lines.length, startIdx + 5); i += 1) {
    if (i > startIdx && stopRe && stopRe.test(lines[i])) break;
    if (lines[i]) block.push(lines[i]);
  }
  return block.join(" ").slice(0, 400);
}

/**
 * Location evidence from CV:
 * - Both current + permanent → use current only (permanent other city must not discard).
 * - Only one address field/block → use that single address as-is for accept/discard.
 */
export function extractLocationEvidenceFromResume(text: string): {
  hay: string;
  mode: "current" | "single" | "none";
} {
  const raw = String(text || "");
  if (!raw.trim()) return { hay: "", mode: "none" };

  // Inline labels (PDF often one long line): "Current Location: Kasur …"
  const inlineCurrent = raw.match(
    /current\s*(?:address|location|residence|city)\s*[:\-–—]?\s*([^\n|;]{2,120})/i,
  );
  const inlinePermanent = raw.match(
    /permanent\s*(?:address|residence|city)\s*[:\-–—]?\s*([^\n|;]{2,120})/i,
  );
  if (inlineCurrent?.[1]) {
    return {
      hay: inlineCurrent[1].trim().toLowerCase().slice(0, 200),
      mode: inlinePermanent ? "current" : "single",
    };
  }

  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const currentIdx = lines.findIndex((l) => CURRENT_ADDR_RE.test(l));
  const permanentIdx = lines.findIndex((l) => PERMANENT_ADDR_RE.test(l));
  const genericIdx = lines.findIndex((l) => GENERIC_ADDR_RE.test(l));

  if (currentIdx >= 0 && permanentIdx >= 0) {
    return {
      hay: blockFromLines(lines, currentIdx, PERMANENT_ADDR_RE).toLowerCase(),
      mode: "current",
    };
  }
  if (currentIdx >= 0) {
    return {
      hay: blockFromLines(lines, currentIdx).toLowerCase(),
      mode: "single",
    };
  }
  if (permanentIdx >= 0) {
    return {
      hay: blockFromLines(lines, permanentIdx).toLowerCase(),
      mode: "single",
    };
  }
  if (genericIdx >= 0) {
    return {
      hay: blockFromLines(lines, genericIdx).toLowerCase(),
      mode: "single",
    };
  }

  // No labeled current address — do NOT scan whole header (permanent Lahore
  // would false-pass a Kasur candidate). Require an explicit address signal.
  return { hay: "", mode: "none" };
}

/** @deprecated Prefer extractLocationEvidenceFromResume */
export function extractCurrentAddressFromResume(text: string): string {
  return extractLocationEvidenceFromResume(text).hay;
}

/** Share of required tokens found in hay (better for long JDs than Jaccard). */
export function coveragePercent(needles: Set<string>, hay: Set<string>): number {
  if (!needles.size) return 0;
  let hit = 0;
  for (const t of needles) if (hay.has(t)) hit += 1;
  return Math.round((100 * hit) / needles.size);
}

const TECH_WORD_RE =
  /\b(react\.?js|next\.?js|typescript|javascript|nodejs|node\.?js|laravel|php|python|mysql|mongodb|redis|docker|git|github|tailwind|html|css|shopify|wordpress|vercel|supabase|rest|api|aws|azure|kubernetes|java|spring|angular|vue|django|flask|postgresql|sql|ci\/cd|linux|ubuntu)\b/i;

/** Prose fluff in JDs — including these dilutes resume similarity (false low scores). */
const JD_PROSE_STOP = new Set([
  "hiring",
  "hire",
  "office",
  "role",
  "team",
  "work",
  "working",
  "ability",
  "strong",
  "good",
  "great",
  "must",
  "able",
  "preferred",
  "minimum",
  "experience",
  "years",
  "year",
  "looking",
  "join",
  "across",
  "our",
  "their",
  "using",
  "used",
  "build",
  "building",
  "maintain",
  "maintaining",
  "improve",
  "improving",
  "help",
  "helping",
  "day",
  "daily",
  "position",
  "candidate",
  "candidates",
  "please",
  "required",
  "requirements",
  "responsibilities",
  "key",
  "including",
  "include",
  "well",
  "etc",
  "lahore",
  "wapda",
  "town",
  "phase",
  "onsite",
  "site",
  "global",
  "interact",
  "company",
  "applications",
  "application",
  "features",
  "feature",
  "production",
  "operations",
  "collaborate",
  "collaboration",
  "stakeholders",
  "clarify",
  "assigned",
  "ownership",
  "pull",
  "requests",
  "ready",
  "bachelor",
  "equivalent",
  "practical",
  "professional",
  "solid",
  "comfortable",
  "basics",
  "basic",
  "modern",
  "clean",
  "testable",
  "reliable",
  "quality",
  "page",
  "time",
  "end",
  "degree",
  "related",
  "field",
  "similar",
  "knowledge",
  "skills",
  "plus",
  "keeps",
  "stable",
  "teams",
  "without",
  "interruption",
  "install",
  "configure",
  "maintain",
  "monitor",
  "performance",
  "availability",
  "capacity",
  "resolve",
  "incidents",
  "before",
  "they",
  "impact",
  "manage",
  "implement",
  "rules",
  "issues",
  "users",
  "change",
  "coordinate",
  "vendors",
  "support",
  "when",
  "assist",
  "setup",
  "standards",
  "tasks",
  "information",
  "technology",
  "communication",
  "exposure",
  "preferred",
  "minimum",
  "hands-on",
  "well-documented",
  "day-to-day",
  "after-hours",
  "on-site",
  "secure",
  "connectivity",
  "addressing",
  "controls",
  "access",
  "hardware",
  "software",
  "diagrams",
  "runbooks",
  "workstation",
  "cabling",
  "computer",
  "science",
]);

/** Concrete networking / infra skill tokens (always keep when in JD). */
const NETWORK_SKILL_RE =
  /^(lan|wan|vpn|vlan|vlans|wifi|wi-fi|tcp|ip|tcp\/ip|dns|dhcp|nat|acl|acls|ospf|bgp|stp|firewall|firewalls|router|routers|switch|switches|switching|routing|wireless|cisco|fortigate|fortinet|asa|sophos|ipsec|ssl|ccna|network\+|prtg|zabbix|nagios|wireshark|vmware|hyper-v|active|directory|subnetting|etherchannel|ubiquiti|omada)$/i;

/**
 * Tokens that matter for CV↔JD fit: job title + real skills from requirements.
 * Description only contributes known tech/network tokens (no prose dilution).
 */
export function importantJobTokens(input: {
  jobTitle: string;
  jobDescription?: string | null;
  jobRequirements?: string | null;
}): Set<string> {
  const title = tokenize(input.jobTitle);
  const out = new Set<string>(title);

  const addFrom = (text: string, mode: "requirements" | "description") => {
    for (const t of tokenize(text)) {
      if (JD_PROSE_STOP.has(t)) continue;
      if (TECH_WORD_RE.test(t) || NETWORK_SKILL_RE.test(t)) {
        out.add(t);
        continue;
      }
      if (mode === "requirements") {
        // Keep role nouns + multi-char tech-ish tokens from requirements only
        if (
          /^(administrator|engineer|developer|specialist|analyst|architect|technician|networking|routing|switching|troubleshooting|monitoring|documentation|patching|threat|security|infrastructure|firewall|firewalls|switches|routers|wireless|ccna)$/i.test(
            t,
          )
        ) {
          out.add(t);
        }
      }
    }
  };

  addFrom(String(input.jobRequirements || ""), "requirements");
  addFrom(String(input.jobDescription || ""), "description");
  return out;
}

/** Known CV section labels — PDFs often jam these into one blob. */
const SECTION_LABELS = [
  "profile summary",
  "professional summary",
  "career summary",
  "personal statement",
  "about me",
  "about",
  "summary",
  "objective",
  "career objective",
  "overview",
  "work experience",
  "professional experience",
  "employment history",
  "experience",
  "education",
  "technical skills",
  "key skills",
  "core competencies",
  "skills",
  "technologies",
  "tech stack",
  "projects",
  "certifications",
  "languages",
  "achievements",
  "awards",
  "contact",
];

const ABOUT_KIND = new Set([
  "profile summary",
  "professional summary",
  "career summary",
  "personal statement",
  "about me",
  "about",
  "summary",
  "objective",
  "career objective",
  "overview",
]);

const SKILLS_KIND = new Set([
  "technical skills",
  "key skills",
  "core competencies",
  "skills",
  "technologies",
  "tech stack",
]);

/**
 * Styled PDF fonts often extract as spaced caps: "T E C H N I C A L S K I L LS".
 * Collapse those, then restore known section titles with normal spacing.
 */
export function collapseSpacedCaps(text: string): string {
  const collapsed = String(text || "")
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      const parts = trimmed.split(/\s+/);
      const single = parts.filter((p) => /^[A-Za-z0-9]$/.test(p)).length;
      // Allow last token like "LS" (from "S K I L LS")
      if (parts.length >= 3 && single >= Math.ceil(parts.length * 0.6)) {
        return parts.join("").toUpperCase();
      }
      return line.replace(/\b(?:[A-Z](?:\s+[A-Z0-9]){2,})\b/g, (m) =>
        m.replace(/\s+/g, ""),
      );
    })
    .join("\n");

  // TECHNICALSKILLS → TECHNICAL SKILLS (so header classifiers match)
  let restored = collapsed;
  const pairs = [...SECTION_LABELS]
    .sort((a, b) => b.length - a.length)
    .map((label) => [label.replace(/\s+/g, "").toUpperCase(), label.toUpperCase()] as const);
  for (const [compact, label] of pairs) {
    if (compact.length < 5) continue;
    restored = restored.replace(
      new RegExp(`\\b${compact}\\b`, "g"),
      `\n${label}\n`,
    );
  }
  return restored;
}

/**
 * PDFs often return one long line / glue titles to previous words
 * ("DeveloperPROFILE SUMMARYFull Stack…"). Rebuild readable structure.
 */
export function normalizeResumeText(raw: string): string {
  let t = String(raw || "")
    .replace(/\r/g, "\n")
    .replace(/\u00a0/g, " ");

  t = collapseSpacedCaps(t);

  // Longer labels first so "profile summary" wins over bare "summary".
  const labelAlt = [...SECTION_LABELS]
    .sort((a, b) => b.length - a.length)
    .map((s) => s.replace(/\s+/g, "\\s+"))
    .join("|");

  // Break BEFORE a section label even when glued to previous alnum
  // (word-boundary \b fails on "DeveloperPROFILE").
  t = t.replace(new RegExp(`([A-Za-z0-9.])(?=${labelAlt})`, "gi"), "$1\n");
  // Break AFTER a section label when body is glued on ("SUMMARYFull Stack")
  t = t.replace(new RegExp(`(${labelAlt})(?=[A-Za-z0-9])`, "gi"), "$1\n");

  // Skill category rows common on tech CVs (also when glued / without colon)
  t = t.replace(
    /([a-z0-9.])(?=(?:Frontend|Backend|Databases?|E-?Commerce|CMS|Tools?|DevOps|Mobile|Cloud|Frameworks?|Libraries)\b)/gi,
    "$1\n",
  );
  t = t.replace(
    /\b(Frontend|Backend|Databases?|E-?Commerce(?:\s*\/\s*CMS)?|CMS|Tools?(?:\s*&\s*DevOps)?|DevOps|Mobile|Cloud|Frameworks?|Libraries)\s*:?/gi,
    "\n$1:",
  );

  return t
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function classifyHeader(line: string): "about" | "skills" | "other" | null {
  const t = String(line || "")
    .trim()
    .toLowerCase()
    .replace(/[:\-–—|]+$/g, "")
    .replace(/\s+/g, " ");
  if (!t || t.length > 60) return null;
  const compact = t.replace(/\s+/g, "");
  // Longer labels first ("technical skills" before "skills")
  const labels = [...SECTION_LABELS].sort((a, b) => b.length - a.length);
  for (const label of labels) {
    const labelCompact = label.replace(/\s+/g, "");
    if (
      t === label ||
      t.startsWith(label + " ") ||
      compact === labelCompact
    ) {
      if (ABOUT_KIND.has(label)) return "about";
      if (SKILLS_KIND.has(label)) return "skills";
      return "other";
    }
  }
  // Soft: line is short + ALL CAPS-ish section look
  if (/^[A-Z][A-Z\s/&-]{3,40}$/.test(String(line || "").trim())) {
    if (/summary|about|objective|overview|profile/i.test(t)) return "about";
    if (/skill|technolog|stack|competenc/i.test(t)) return "skills";
    return "other";
  }
  return null;
}

function collectUntilNextSection(
  lines: string[],
  startIdx: number,
  maxChars: number,
): string {
  const out: string[] = [];
  const headerLine = lines[startIdx] || "";
  const kind = classifyHeader(headerLine);
  // Body glued on same line after header
  if (kind) {
    const stripped = headerLine
      .replace(
        /^(about(\s+me)?|profile(\s+summary)?|professional\s+summary|career\s+summary|summary|objective|overview|technical\s+skills?|key\s+skills?|skills?|technologies|tech\s+stack|core\s+competenc(?:y|ies))\s*/i,
        "",
      )
      .replace(/^[:\-–—\s]+/, "")
      .trim();
    if (stripped.length >= 20) out.push(stripped);
  }
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) {
      if (out.length) break;
      continue;
    }
    if (classifyHeader(line)) break;
    out.push(line);
    if (out.join(" ").length >= maxChars) break;
  }
  return out.join(" ").replace(/\s+/g, " ").trim().slice(0, maxChars);
}

function inferAboutFromContent(lines: string[]): string {
  // Long prose near the top that talks like a person introducing themselves.
  const candidates: Array<{ score: number; text: string }> = [];
  for (let i = 0; i < Math.min(lines.length, 40); i += 1) {
    const line = lines[i];
    if (!line || classifyHeader(line)) continue;
    if (/@|https?:\/\/|www\./i.test(line)) continue;
    if (/^\+?\d[\d\s()-]{7,}$/.test(line)) continue;
    if (line.length < 55) continue;
    let score = 0;
    if (
      /\b(years?|experience|developer|engineer|proficient|speciali[sz]ed?|building|applications|focused|passionate|dedicated)\b/i.test(
        line,
      )
    ) {
      score += 3;
    }
    if (/[.!]/.test(line)) score += 1;
    if (line.length > 100) score += 1;
    if (TECH_WORD_RE.test(line)) score += 1;
    // Prefer earlier paragraphs
    score += Math.max(0, 3 - Math.floor(i / 8));
    if (score >= 3) candidates.push({ score, text: line.slice(0, 420) });
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.text || "";
}

function inferSkillsFromContent(lines: string[]): string {
  const cats = lines.filter((l) =>
    /^(frontend|backend|databases?|e-?commerce(?:\s*\/\s*cms)?|cms|tools?(?:\s*&\s*devops)?|devops|mobile|cloud|frameworks?|libraries)\s*[:|-]/i.test(
      l,
    ),
  );
  if (cats.length >= 2) return cats.slice(0, 7).join(" · ").slice(0, 360);

  // Lines dense with known tech tokens
  const techLines = lines.filter((l) => {
    const hits = l.match(
      /\b(react|next\.?js|typescript|javascript|node|laravel|python|mysql|mongo|redis|docker|git|tailwind|shopify|wordpress|php|java|angular|vue|aws|sql)\b/gi,
    );
    return (hits?.length || 0) >= 2 && l.length <= 240;
  });
  if (techLines.length) return techLines.slice(0, 4).join(" · ").slice(0, 360);

  const dense = lines.filter(
    (l) => (l.match(/[,|/•]/g) || []).length >= 2 && l.length <= 220 && !/@/.test(l),
  );
  return dense.slice(0, 3).join(" · ").slice(0, 360);
}

/**
 * Read a CV the way a recruiter would:
 * find what is clearly “about the person” and what is clearly “skills”,
 * even when PDF text has no neat newlines or exact English headers.
 */
export function extractAboutAndSkills(resumeText: string): {
  about: string;
  skills: string;
} {
  const text = normalizeResumeText(resumeText);
  if (!text.trim()) return { about: "", skills: "" };
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  let about = "";
  let skills = "";
  for (let i = 0; i < lines.length; i += 1) {
    const kind = classifyHeader(lines[i]);
    if (kind === "about" && !about) {
      about = collectUntilNextSection(lines, i, 420);
    } else if (kind === "skills" && !skills) {
      skills = collectUntilNextSection(lines, i, 360);
    }
  }

  if (!about) about = inferAboutFromContent(lines);
  if (!skills) skills = inferSkillsFromContent(lines);

  return { about, skills };
}

export function buildMatchHighlight(input: {
  matchStatus: "best_match" | "discarded";
  resumeScore: number;
  threshold: number;
  locationHit: boolean;
  titleSnippet?: string | null;
  skills?: string | null;
  jobTitle?: string | null;
}): string {
  const bits: string[] = [];
  if (input.matchStatus === "best_match") {
    bits.push("Selected as Best match");
  } else {
    bits.push("Rejected overview");
  }
  bits.push(`Resume similarity ${input.resumeScore}% (need ≥${input.threshold}%)`);
  bits.push(
    input.locationHit
      ? "Location OK"
      : "Location did not match job keywords",
  );
  if (input.titleSnippet) bits.push(`CV title: ${input.titleSnippet}`);
  if (input.skills) bits.push(`Skills seen: ${input.skills.slice(0, 180)}`);
  else if (input.resumeScore <= 0) {
    bits.push(
      "CV text could not be read or no overlapping skills with the job title/JD",
    );
  }
  if (input.jobTitle && input.resumeScore > 0 && input.resumeScore < input.threshold) {
    bits.push(`Below threshold vs “${input.jobTitle}”`);
  }
  return bits.join(" · ").slice(0, 600);
}

/** Load PDFParse from Node (not the browser export Next may bundle). */
async function loadPdfParseCtor(): Promise<
  (new (opts: { data: Buffer }) => {
    getText: () => Promise<{ text?: string }>;
    destroy?: () => Promise<void>;
  }) | null
> {
  try {
    const mod = await import("pdf-parse");
    if (typeof mod?.PDFParse === "function") return mod.PDFParse as any;
  } catch (err) {
    console.error("[resume-match] pdf-parse import failed:", err);
  }
  try {
    const { createRequire } = await import("module");
    const req = createRequire(path.join(process.cwd(), "package.json"));
    const mod = req("pdf-parse");
    if (typeof mod?.PDFParse === "function") return mod.PDFParse as any;
  } catch (err) {
    console.error("[resume-match] pdf-parse createRequire failed:", err);
  }
  return null;
}

async function extractTextFromPdfBuffer(buf: Buffer): Promise<string> {
  const PDFParse = await loadPdfParseCtor();
  if (!PDFParse) {
    console.error(
      "[resume-match] PDFParse unavailable — CV text will be empty",
    );
    return "";
  }
  try {
    const parser = new PDFParse({ data: buf });
    const result = await parser.getText();
    try {
      await parser.destroy?.();
    } catch {
      /* ignore */
    }
    return String(result?.text || "").trim();
  } catch (err) {
    console.error("[resume-match] PDF getText failed:", err);
    return "";
  }
}

/** Extract plain text from a resume on disk (PDF / DOCX / best-effort). */
export async function extractTextFromResumeFile(
  absolutePath: string,
): Promise<string> {
  const ext = path.extname(absolutePath).toLowerCase();
  const buf = await fs.readFile(absolutePath);
  return extractTextFromResumeBuffer(buf, ext);
}

/** Same as extractTextFromResumeFile but from an in-memory buffer (apply upload). */
export async function extractTextFromResumeBuffer(
  buf: Buffer,
  extHint = ".pdf",
): Promise<string> {
  const ext = String(extHint || ".pdf").toLowerCase();
  let raw = "";
  if (ext === ".docx") {
    try {
      const mammoth = await import("mammoth");
      const result = await mammoth.extractRawText({ buffer: buf });
      raw = String(result.value || "").trim();
    } catch (err) {
      console.error("[resume-match] mammoth extract failed:", err);
      raw = "";
    }
  } else if (ext === ".pdf") {
    raw = await extractTextFromPdfBuffer(buf);
  } else {
    // .doc or unknown — best-effort UTF-8 strip
    try {
      raw = buf
        .toString("utf8")
        .replace(/[^\x09\x0A\x0D\x20-\x7E]/g, " ")
        .trim();
    } catch {
      raw = "";
    }
  }
  const normalized = normalizeResumeText(raw);
  if (ext === ".pdf" && buf.length > 200 && normalized.length < 40) {
    console.error(
      `[resume-match] PDF extract too short (${normalized.length} chars from ${buf.length} bytes)`,
    );
  }
  return normalized;
}

/** Tech aliases so React / Next.js / Node.js / network variants count as the same skill. */
const TECH_ALIASES: Record<string, string[]> = {
  react: ["reactjs", "react.js"],
  reactjs: ["react", "react.js"],
  "react.js": ["react", "reactjs"],
  next: ["nextjs", "next.js"],
  nextjs: ["next", "next.js"],
  "next.js": ["next", "nextjs"],
  node: ["nodejs", "node.js"],
  nodejs: ["node", "node.js"],
  "node.js": ["node", "nodejs"],
  js: ["javascript"],
  javascript: ["js"],
  ts: ["typescript"],
  typescript: ["ts"],
  mongo: ["mongodb"],
  mongodb: ["mongo"],
  postgres: ["postgresql", "pgsql"],
  postgresql: ["postgres", "pgsql"],
  vue: ["vuejs", "vue.js"],
  vuejs: ["vue", "vue.js"],
  full: ["fullstack", "full-stack"],
  fullstack: ["full-stack", "full"],
  "full-stack": ["fullstack", "full"],
  firewall: ["firewalls"],
  firewalls: ["firewall"],
  switch: ["switches", "switching"],
  switches: ["switch", "switching"],
  switching: ["switch", "switches"],
  router: ["routers", "routing"],
  routers: ["router", "routing"],
  routing: ["router", "routers"],
  vlan: ["vlans"],
  vlans: ["vlan"],
  wifi: ["wi-fi", "wireless"],
  "wi-fi": ["wifi", "wireless"],
  wireless: ["wifi", "wi-fi"],
  administrator: ["admin", "engineer", "specialist"],
  engineer: ["administrator", "specialist"],
  specialist: ["administrator", "engineer"],
};

function expandTechAliases(tokens: Set<string>): Set<string> {
  const out = new Set(tokens);
  for (const t of tokens) {
    const aliases = TECH_ALIASES[t];
    if (aliases) for (const a of aliases) out.add(a);
  }
  return out;
}

/** Softened coverage — alias hits count (React ≈ React.js). */
function softCoveragePercent(needles: Set<string>, hay: Set<string>): number {
  if (!needles.size) return 0;
  const expandedHay = expandTechAliases(hay);
  let hit = 0;
  for (const t of needles) {
    if (expandedHay.has(t)) {
      hit += 1;
      continue;
    }
    const aliases = TECH_ALIASES[t];
    if (aliases?.some((a) => expandedHay.has(a))) hit += 1;
  }
  return Math.round((100 * hit) / needles.size);
}

/** True when candidate title is essentially the posted job title (apply circularity). */
export function titlesLookSame(a: string, b: string): boolean {
  const ta = tokenize(normalizeRoleTypos(a));
  const tb = tokenize(normalizeRoleTypos(b));
  if (!ta.size || !tb.size) return false;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  const coverage = inter / Math.min(ta.size, tb.size);
  return coverage >= 0.6;
}

/** Coarse role family for hard mismatch (e.g. Developer vs BDE). */
export function roleFamilies(text: string): Set<string> {
  const t = normalizeRoleTypos(String(text || "")).toLowerCase();
  const out = new Set<string>();
  if (
    /\b(developer|engineer|programmer|full\s*stack|fullstack|software|devops|frontend|backend|react|laravel)\b/.test(
      t,
    )
  ) {
    out.add("engineering");
  }
  if (
    /\b(bde|bdm|business\s+development|sales|account\s+executive|medical\s+billing|rcm|lead\s+generation|cold\s+call)\b/.test(
      t,
    )
  ) {
    out.add("bd_sales");
  }
  if (
    /\b(network|sysadmin|system\s+admin|infrastructure|ccna|firewall|routing)\b/.test(
      t,
    )
  ) {
    out.add("infra");
  }
  if (/\b(hr|human\s+resources|recruiter|talent\s+acquisition)\b/.test(t)) {
    out.add("hr");
  }
  return out;
}

/** True when CV role family and job family both known and do not overlap. */
export function rolesConflict(jobTitle: string, cvTitle: string): boolean {
  const j = roleFamilies(jobTitle);
  const c = roleFamilies(cvTitle);
  if (!j.size || !c.size) return false;
  for (const f of j) {
    if (c.has(f)) return false;
  }
  return true;
}

export function scoreResumeAgainstJob(input: {
  resumeText: string;
  jobTitle: string;
  jobDescription?: string | null;
  jobRequirements?: string | null;
  candidateTitle?: string | null;
  coverNote?: string | null;
}): {
  resume_score: number;
  title_snippet: string;
  title_score: number;
  body_score: number;
} {
  // Default blend (pre soft-lift): title 35% + body 55% + phrase boost.
  // Soft lift (raw*0.72+22) invented mid scores from empty CV text — removed.
  const resumeText = normalizeRoleTypos(
    normalizeResumeText(String(input.resumeText || "")),
  );
  const formTitle = normalizeRoleTypos(
    String(input.candidateTitle || "").trim(),
  );
  const coverNote = normalizeRoleTypos(String(input.coverNote || "").trim());
  const fallbackBlob = [formTitle, coverNote].join("\n").trim();
  const source = resumeText || fallbackBlob;
  const extracted = extractResumeTitle(source);
  const titleSnippet =
    (extracted && !looksLikeSectionHeader(extracted) ? extracted : "") ||
    formTitle ||
    extracted ||
    "";

  const jobTitleNorm = normalizeRoleTypos(String(input.jobTitle || ""));
  const jobTitleTokens = tokenize(jobTitleNorm);
  const jobImportant = importantJobTokens({
    ...input,
    jobTitle: jobTitleNorm,
    jobDescription: normalizeRoleTypos(String(input.jobDescription || "")),
    jobRequirements: normalizeRoleTypos(String(input.jobRequirements || "")),
  });
  // If form "current title" is basically the job they applied for, ignore it —
  // otherwise every applicant scores ~100% title match (circular).
  const formTitleForScore = titlesLookSame(formTitle, jobTitleNorm)
    ? ""
    : formTitle;
  // Title hay = CV role line + real form title (never name / section header only).
  const headerLines = source
    .split(/\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 12)
    .filter((l) => !looksLikePersonName(l) && !looksLikeSectionHeader(l))
    .join(" ");
  const resumeTitleTokens = tokenize(
    [titleSnippet, formTitleForScore, headerLines].join("\n"),
  );
  const resumeBodyTokens = tokenize(source);
  const resumeAll = new Set<string>([
    ...resumeTitleTokens,
    ...resumeBodyTokens,
  ]);
  const resumeExpanded = expandTechAliases(resumeAll);

  const title_score = softCoveragePercent(
    jobTitleTokens,
    resumeTitleTokens.size ? resumeTitleTokens : resumeAll,
  );
  const bodyCoverage = softCoveragePercent(jobImportant, resumeAll);
  const bodyJaccard = jaccardPercent(jobImportant, resumeExpanded);
  const body_score = Math.round(bodyCoverage * 0.85 + bodyJaccard * 0.15);

  const sourceLower = normalizeRoleTypos(source).toLowerCase();
  const titlePhrase = jobTitleNorm
    .toLowerCase()
    .replace(/[^a-z0-9+#.\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Boost ONLY when THIS job's title (or close spelling) appears in the CV.
  // Never hardcode unrelated roles (e.g. "full stack developer" must not
  // boost a BDE / Medical Billing application).
  let phraseBoost = 0;
  if (titlePhrase.length >= 4 && sourceLower.includes(titlePhrase)) {
    phraseBoost = 15;
  } else if (title_score >= 80) {
    phraseBoost = 8;
  } else if (title_score >= 50) {
    phraseBoost = 4;
  }

  const resume_score = Math.min(
    100,
    Math.max(
      0,
      Math.round(title_score * 0.35 + body_score * 0.55 + phraseBoost),
    ),
  );

  return {
    resume_score,
    title_snippet: titleSnippet.slice(0, 160),
    title_score,
    body_score,
  };
}
