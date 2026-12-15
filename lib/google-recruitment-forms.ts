import crypto from "crypto";
import dns from "dns";
import fs from "fs";
import https from "https";
import path from "path";
import { URL } from "url";
import type { JobOpening } from "@/lib/recruitment";
import {
  defaultFieldsForNewJob,
  googleLabelForField,
  SYSTEM_FIELD_LABELS,
  type JobFormField,
} from "@/lib/recruitment-fields";

// Staging (10.6): undici fetch prefers IPv6 and times out to Google; force IPv4 first.
try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  /* older Node */
}

export type GoogleCredsStatus = {
  configured: boolean;
  error?: string;
  clientEmail?: string;
};

type ServiceAccount = {
  client_email: string;
  private_key: string;
  token_uri?: string;
};

function loadServiceAccount(): ServiceAccount | null {
  const rawJson = String(process.env.GOOGLE_RECRUITMENT_CREDENTIALS_JSON || "").trim();
  const filePath = String(process.env.GOOGLE_RECRUITMENT_CREDENTIALS_FILE || "").trim();
  let parsed: Record<string, unknown> | null = null;
  try {
    if (rawJson) {
      parsed = JSON.parse(rawJson) as Record<string, unknown>;
    } else if (filePath) {
      const abs = path.isAbsolute(filePath)
        ? filePath
        : path.join(process.cwd(), filePath);
      parsed = JSON.parse(fs.readFileSync(abs, "utf8")) as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  if (!parsed) return null;
  const client_email = String(parsed.client_email || "").trim();
  let private_key = String(parsed.private_key || "").trim();
  if (!client_email || !private_key) return null;
  private_key = private_key.replace(/\\n/g, "\n");
  return {
    client_email,
    private_key,
    token_uri: String(parsed.token_uri || "https://oauth2.googleapis.com/token"),
  };
}

export function googleRecruitmentCredsStatus(): GoogleCredsStatus {
  const sa = loadServiceAccount();
  if (!sa) {
    return {
      configured: false,
      error:
        "Google credentials missing. Set GOOGLE_RECRUITMENT_CREDENTIALS_JSON or GOOGLE_RECRUITMENT_CREDENTIALS_FILE (service account with Forms API).",
    };
  }
  return { configured: true, clientEmail: sa.client_email };
}

function b64url(input: Buffer | string) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

/** Prefer Node https over undici fetch — staging IPv6 to Google times out. */
function httpsRequest(
  urlStr: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<{ ok: boolean; status: number; headers: Record<string, string>; buffer: Buffer }> {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const method = init?.method || "GET";
    const body = init?.body || null;
    const headers: Record<string, string> = { ...(init?.headers || {}) };
    if (body != null && !headers["Content-Type"] && !headers["content-type"]) {
      headers["Content-Type"] = "application/json";
    }
    if (body != null) {
      headers["Content-Length"] = String(Buffer.byteLength(body));
    }
    const req = https.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || 443,
        path: `${u.pathname}${u.search}`,
        method,
        headers,
        family: 4,
        timeout: 45000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const outHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === "string") outHeaders[k.toLowerCase()] = v;
            else if (Array.isArray(v) && v[0]) outHeaders[k.toLowerCase()] = v[0];
          }
          resolve({
            ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300,
            status: res.statusCode || 0,
            headers: outHeaders,
            buffer: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("Google API timeout"));
    });
    req.on("error", reject);
    if (body != null) req.write(body);
    req.end();
  });
}

function httpsJson<T>(
  urlStr: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<{ ok: boolean; status: number; data: T }> {
  return httpsRequest(urlStr, init).then((res) => {
    const raw = res.buffer.toString("utf8");
    let data: T;
    try {
      data = (raw ? JSON.parse(raw) : {}) as T;
    } catch {
      data = { raw } as T;
    }
    return { ok: res.ok, status: res.status, data };
  });
}

async function getAccessToken(): Promise<string> {
  const sa = loadServiceAccount();
  if (!sa) {
    throw new Error(googleRecruitmentCredsStatus().error || "Google not configured");
  }
  const subject = String(process.env.GOOGLE_RECRUITMENT_IMPERSONATE_USER || "")
    .trim()
    .toLowerCase();
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claimBody: Record<string, string | number> = {
    iss: sa.client_email,
    scope: [
      "https://www.googleapis.com/auth/forms.body",
      "https://www.googleapis.com/auth/forms.responses.readonly",
      "https://www.googleapis.com/auth/drive.file",
      "https://www.googleapis.com/auth/drive",
    ].join(" "),
    aud: sa.token_uri || "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  };
  if (subject) claimBody.sub = subject;
  const claim = b64url(JSON.stringify(claimBody));
  const unsigned = `${header}.${claim}`;
  const sig = crypto
    .createSign("RSA-SHA256")
    .update(unsigned)
    .sign(sa.private_key);
  const jwt = `${unsigned}.${b64url(sig)}`;

  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion: jwt,
  }).toString();

  const res = await httpsJson<{ access_token?: string; error?: string; error_description?: string }>(
    sa.token_uri || "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    },
  );
  if (!res.ok || !res.data.access_token) {
    throw new Error(
      res.data.error_description ||
        res.data.error ||
        `Google token failed (${res.status})`,
    );
  }
  return res.data.access_token;
}

async function googleFetch<T>(
  url: string,
  init?: RequestInit & { token?: string },
): Promise<T> {
  const token = init?.token || (await getAccessToken());
  const method = String(init?.method || "GET").toUpperCase();
  const body =
    typeof init?.body === "string"
      ? init.body
      : init?.body != null
        ? JSON.stringify(init.body)
        : undefined;
  const res = await httpsJson<T & { error?: { message?: string } }>(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init?.headers as Record<string, string> | undefined),
    },
    body,
  });
  if (!res.ok) {
    throw new Error(res.data?.error?.message || `Google API ${res.status}`);
  }
  return res.data;
}

function textQuestionItem(required: boolean, paragraph: boolean) {
  return {
    question: {
      required,
      textQuestion: paragraph ? { paragraph: true } : {},
    },
  };
}

function actionableGoogleFormError(detail: string): Error {
  const sa = loadServiceAccount()?.client_email || "the HRM service account";
  return new Error(
    `${detail} Fix: open Google Form → Share → add ${sa} as Editor, then Save job & fields again. ` +
      `For NEW forms without sharing: set GOOGLE_RECRUITMENT_IMPERSONATE_USER (Workspace) ` +
      `or GOOGLE_RECRUITMENT_SHARED_DRIVE_ID (Shared Drive where SA is Content manager).`,
  );
}

/**
 * Create empty Google Form.
 * Plain SA has zero Drive quota → needs Shared Drive parent and/or Workspace impersonation.
 * Forms API create often returns 500 for SAs.
 */
async function createBlankForm(
  token: string,
  title: string,
  documentTitle: string,
): Promise<string> {
  try {
    const created = await googleFetch<{ formId?: string }>(
      "https://forms.googleapis.com/v1/forms",
      {
        method: "POST",
        token,
        body: JSON.stringify({
          info: { title, documentTitle },
        }),
      },
    );
    const formId = String(created.formId || "").trim();
    if (formId) return formId;
  } catch (e) {
    console.warn(
      "[google-form] forms.create failed, trying Drive:",
      e instanceof Error ? e.message : e,
    );
  }

  const sharedDriveId = String(
    process.env.GOOGLE_RECRUITMENT_SHARED_DRIVE_ID || "",
  ).trim();
  const body: Record<string, unknown> = {
    name: documentTitle || title,
    mimeType: "application/vnd.google-apps.form",
  };
  if (sharedDriveId) body.parents = [sharedDriveId];

  try {
    const driveFile = await googleFetch<{ id?: string }>(
      `https://www.googleapis.com/drive/v3/files?supportsAllDrives=true`,
      {
        method: "POST",
        token,
        body: JSON.stringify(body),
      },
    );
    const formId = String(driveFile.id || "").trim();
    if (formId) {
      try {
        await googleFetch(
          `https://forms.googleapis.com/v1/forms/${formId}:batchUpdate`,
          {
            method: "POST",
            token,
            body: JSON.stringify({
              requests: [
                {
                  updateFormInfo: {
                    info: { title, documentTitle },
                    updateMask: "title,documentTitle",
                  },
                },
              ],
            }),
          },
        );
      } catch {
        /* title may stay as Drive file name */
      }
      return formId;
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw actionableGoogleFormError(
      `Could not create Google Form (${msg}).`,
    );
  }

  throw actionableGoogleFormError(
    "Could not create Google Form (Forms API + Drive failed).",
  );
}

function jobFormDescription(job: JobOpening): string {
  return [
    job.brand_tagline || "Apply for this role at Interact Global.",
    "",
    `Location: ${job.location}`,
    `Experience: ${job.min_experience_years}+ years`,
    job.employment_type ? `Type: ${job.employment_type}` : "",
    "",
    String(job.description || "").slice(0, 1600),
    "",
    String(job.requirements || "").slice(0, 1000),
    "",
    "Please upload your CV as PDF (preferred). Required fields are marked.",
  ]
    .filter((line) => line !== undefined)
    .join("\n");
}

type FormItem = {
  itemId?: string;
  title?: string;
  questionItem?: {
    question?: {
      questionId?: string;
      fileUploadQuestion?: Record<string, unknown> | null;
    };
  };
};

function isFileUploadItem(item: FormItem): boolean {
  return Boolean(item.questionItem?.question?.fileUploadQuestion);
}

function buildFieldItemRequests(fieldList: JobFormField[]): unknown[] {
  // Google Forms API cannot CREATE native File upload questions.
  // Never emit a text "paste link" resume field — HR adds File upload once in the
  // Form editor; sync preserves that question so phone/PC "Add file" keeps working.
  const itemRequests: unknown[] = [];
  let index = 0;
  for (const f of fieldList) {
    const isFile = f.field_type === "file" || f.field_key === "resume";
    if (isFile) continue;
    const paragraph = f.field_type === "paragraph";
    itemRequests.push({
      createItem: {
        item: {
          title: googleLabelForField(f),
          questionItem: textQuestionItem(Boolean(f.required), paragraph),
        },
        location: { index },
      },
    });
    index += 1;
  }
  return itemRequests;
}

export type GoogleFormSyncResult = {
  formId: string;
  formUrl: string;
  editUrl: string;
  /** True when form has native File upload (phone/PC PDF picker). */
  has_file_upload: boolean;
  /** True when HR still needs to add File upload once in Form editor. */
  needs_file_upload: boolean;
};

/** Replace questions on an existing Google Form (keeps LinkedIn share URL stable). */
export async function syncGoogleFormQuestionsForJob(
  job: JobOpening,
  fields?: JobFormField[],
): Promise<GoogleFormSyncResult> {
  const formId = String(job.google_form_id || "").trim();
  if (!formId) throw new Error("No google_form_id to sync");

  const token = await getAccessToken();
  const fieldList =
    fields && fields.length > 0 ? fields : defaultFieldsForNewJob();

  let existing: {
    items?: FormItem[];
    responderUri?: string;
    info?: { title?: string };
  };
  try {
    existing = await googleFetch<{
      items?: FormItem[];
      responderUri?: string;
      info?: { title?: string };
    }>(`https://forms.googleapis.com/v1/forms/${formId}`, { token });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw actionableGoogleFormError(
      `Cannot read/update existing Google Form (${msg}).`,
    );
  }

  const items = existing.items || [];
  // Keep native File upload questions (phone/PC PDF) — API cannot recreate them.
  const deleteRequests: unknown[] = [];
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (isFileUploadItem(items[i]!)) continue;
    deleteRequests.push({ deleteItem: { location: { index: i } } });
  }

  const createRequests = buildFieldItemRequests(fieldList);
  const title = `${job.company} — ${job.title}`;

  try {
    await googleFetch(
      `https://forms.googleapis.com/v1/forms/${formId}:batchUpdate`,
      {
        method: "POST",
        token,
        body: JSON.stringify({
          requests: [
            {
              updateFormInfo: {
                info: {
                  title,
                  description: jobFormDescription(job),
                },
                updateMask: "title,description",
              },
            },
            ...deleteRequests,
            ...createRequests,
          ],
        }),
      },
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw actionableGoogleFormError(
      `Cannot write questions to Google Form (${msg}).`,
    );
  }

  const got = await googleFetch<{
    responderUri?: string;
    items?: FormItem[];
  }>(`https://forms.googleapis.com/v1/forms/${formId}`, { token });
  const formUrl =
    String(got.responderUri || existing.responderUri || "").trim() ||
    String(job.google_form_url || "").trim() ||
    `https://docs.google.com/forms/d/${formId}/viewform`;
  const editUrl =
    String(job.google_form_edit_url || "").trim() ||
    `https://docs.google.com/forms/d/${formId}/edit`;
  const hasFileUpload = (got.items || []).some(isFileUploadItem);
  return {
    formId,
    formUrl,
    editUrl,
    has_file_upload: hasFileUpload,
    needs_file_upload: !hasFileUpload,
  };
}

/** Create / refresh a public Google Form from Post Builder fields. */
export async function createGoogleFormForJob(
  job: JobOpening,
  fields?: JobFormField[],
): Promise<GoogleFormSyncResult> {
  // Prefer updating existing form (stable LinkedIn URL) when SA is editor.
  // Do NOT fall through to create on sync failure — SA has no Drive quota unless
  // Shared Drive / impersonation is configured; that produces a confusing quota error
  // after the user already shared the form as Editor.
  if (job.google_form_id) {
    return await syncGoogleFormQuestionsForJob(job, fields);
  }

  const token = await getAccessToken();
  const title = `${job.company} — ${job.title}`;
  const formId = await createBlankForm(token, title, `${job.slug}-apply`);

  const fieldList =
    fields && fields.length > 0 ? fields : defaultFieldsForNewJob();

  await googleFetch(
    `https://forms.googleapis.com/v1/forms/${formId}:batchUpdate`,
    {
      method: "POST",
      token,
      body: JSON.stringify({
        requests: [
          {
            updateFormInfo: {
              info: { description: jobFormDescription(job) },
              updateMask: "description",
            },
          },
          ...buildFieldItemRequests(fieldList),
        ],
      }),
    },
  );

  try {
    await googleFetch(
      `https://www.googleapis.com/drive/v3/files/${formId}/permissions`,
      {
        method: "POST",
        token,
        body: JSON.stringify({ role: "reader", type: "anyone" }),
      },
    );
  } catch {
    /* responder URI may still work */
  }

  const got = await googleFetch<{ responderUri?: string; items?: FormItem[] }>(
    `https://forms.googleapis.com/v1/forms/${formId}`,
    { token },
  );
  const formUrl =
    String(got.responderUri || "").trim() ||
    `https://docs.google.com/forms/d/${formId}/viewform`;
  const editUrl = `https://docs.google.com/forms/d/${formId}/edit`;
  const hasFileUpload = (got.items || []).some(isFileUploadItem);
  return {
    formId,
    formUrl,
    editUrl,
    has_file_upload: hasFileUpload,
    needs_file_upload: !hasFileUpload,
  };
}

type GoogleAnswerBag = {
  textAnswers?: { answers?: Array<{ value?: string | null }> | null } | null;
  fileUploadAnswers?: {
    answers?: Array<{
      fileId?: string | null;
      fileName?: string | null;
      mimeType?: string | null;
    }> | null;
  } | null;
};

function answerText(
  response: { answers?: Record<string, GoogleAnswerBag> | null },
  questionIdByTitle: Record<string, string>,
  titles: string | string[],
): string {
  const list = Array.isArray(titles) ? titles : [titles];
  for (const title of list) {
    const qid = questionIdByTitle[title];
    if (!qid || !response.answers?.[qid]) continue;
    const vals = response.answers[qid].textAnswers?.answers || [];
    const text = vals
      .map((a) => String(a.value || "").trim())
      .filter(Boolean)
      .join(" ");
    if (text) return text;
  }
  // Case-insensitive / trimmed title fallback
  const lowerMap: Record<string, string> = {};
  for (const [k, v] of Object.entries(questionIdByTitle)) {
    lowerMap[k.trim().toLowerCase()] = v;
  }
  for (const title of list) {
    const qid = lowerMap[String(title || "").trim().toLowerCase()];
    if (!qid || !response.answers?.[qid]) continue;
    const vals = response.answers[qid].textAnswers?.answers || [];
    const text = vals
      .map((a) => String(a.value || "").trim())
      .filter(Boolean)
      .join(" ");
    if (text) return text;
  }
  return "";
}

export type GoogleResumeFile = {
  fileId: string;
  fileName: string;
  url: string;
};

function fileFromAnswers(
  files: Array<{ fileId?: string | null; fileName?: string | null }> | null | undefined,
): GoogleResumeFile | null {
  const fileId = String(files?.[0]?.fileId || "").trim();
  if (!fileId) return null;
  const fileName = String(files?.[0]?.fileName || "").trim() || "Resume.pdf";
  return {
    fileId,
    fileName,
    url: `https://drive.google.com/file/d/${fileId}/view`,
  };
}

/** Resolve File upload answer by title, then any fileUploadAnswers (empty titles). */
function answerFileMeta(
  response: { answers?: Record<string, GoogleAnswerBag> | null },
  questionIdByTitle: Record<string, string>,
  titles: string[],
): GoogleResumeFile | null {
  for (const title of titles) {
    const qid =
      questionIdByTitle[title] ||
      Object.entries(questionIdByTitle).find(
        ([k]) => k.trim().toLowerCase() === title.trim().toLowerCase(),
      )?.[1];
    if (!qid || !response.answers?.[qid]) continue;
    const hit = fileFromAnswers(response.answers[qid].fileUploadAnswers?.answers);
    if (hit) return hit;
  }
  // File upload questions often have blank titles in the Forms editor.
  for (const ans of Object.values(response.answers || {})) {
    const hit = fileFromAnswers(ans.fileUploadAnswers?.answers);
    if (hit) return hit;
  }
  return null;
}

/** Download a Drive file the service account can read (Forms upload folder). */
export async function downloadGoogleDriveFile(
  fileId: string,
): Promise<{ buffer: Buffer; mimeType: string; name: string }> {
  const token = await getAccessToken();
  const meta = await googleFetch<{ name?: string; mimeType?: string }>(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=name,mimeType`,
    { token },
  );
  const res = await httpsRequest(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
    { method: "GET", headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok || !res.buffer.length) {
    throw new Error(`Drive download failed (${res.status}) for ${fileId}`);
  }
  return {
    buffer: res.buffer,
    mimeType:
      meta.mimeType ||
      res.headers["content-type"] ||
      "application/pdf",
    name: String(meta.name || "Resume.pdf").trim() || "Resume.pdf",
  };
}

export function driveFileIdFromUrl(url: string): string {
  const raw = String(url || "").trim();
  if (!raw) return "";
  const m =
    raw.match(/\/file\/d\/([^/]+)/) ||
    raw.match(/[?&]id=([^&]+)/) ||
    raw.match(/^([a-zA-Z0-9_-]{20,})$/);
  return m ? decodeURIComponent(m[1]) : "";
}

function labelForKey(fields: JobFormField[], key: string, fallback: string): string[] {
  const fromDb = fields
    .filter((f) => f.field_key === key)
    .map((f) => f.label)
    .filter(Boolean);
  return [...new Set([...fromDb, fallback])];
}

export type ParsedGoogleResponse = {
  external_response_id: string;
  full_name: string;
  email: string;
  phone: string;
  city: string;
  location_text: string;
  experience_years: number | null;
  current_title: string;
  cover_note: string;
  resume_url: string;
  resume_file_id: string;
  resume_file_name: string;
  answers_json: string | null;
};

export async function listGoogleFormResponses(
  formId: string,
  fields?: JobFormField[],
): Promise<ParsedGoogleResponse[]> {
  const token = await getAccessToken();
  const form = await googleFetch<{
    items?: Array<{
      title?: string;
      questionItem?: { question?: { questionId?: string } };
    }>;
  }>(`https://forms.googleapis.com/v1/forms/${formId}`, { token });

  const questionIdByTitle: Record<string, string> = {};
  for (const item of form.items || []) {
    const title = String(item.title || "").trim();
    const qid = String(item.questionItem?.question?.questionId || "").trim();
    if (title && qid) questionIdByTitle[title] = qid;
  }

  const fieldList = fields && fields.length ? fields : defaultFieldsForNewJob();
  const Q = SYSTEM_FIELD_LABELS;

  const listed = await googleFetch<{
    responses?: Array<{
      responseId?: string;
      answers?: Record<string, GoogleAnswerBag> | null;
    }>;
  }>(`https://forms.googleapis.com/v1/forms/${formId}/responses`, { token });

  const out: ParsedGoogleResponse[] = [];
  for (const r of listed.responses || []) {
    const id = String(r.responseId || "").trim();
    if (!id) continue;

    const full_name = answerText(r, questionIdByTitle, labelForKey(fieldList, "full_name", Q.full_name));
    const email = answerText(r, questionIdByTitle, labelForKey(fieldList, "email", Q.email));
    if (!full_name || !email) continue;

    const expRaw = answerText(
      r,
      questionIdByTitle,
      labelForKey(fieldList, "experience_years", Q.experience_years),
    );
    const expNum = Number(String(expRaw).replace(/[^\d.]/g, ""));

    const city = answerText(r, questionIdByTitle, labelForKey(fieldList, "city", Q.city));
    const location_text =
      answerText(
        r,
        questionIdByTitle,
        labelForKey(fieldList, "location_text", Q.location_text).concat(["Address"]),
      ) || city;

    const fileMeta = answerFileMeta(r, questionIdByTitle, [
      "Resume / CV (PDF upload)",
      Q.resume,
      "Resume / CV",
      "Resume",
      "CV",
      "File upload",
      "",
    ]);
    const pastedLink = answerText(r, questionIdByTitle, [
      Q.resume_link,
      ...labelForKey(fieldList, "resume", Q.resume_link),
    ]);
    const resume_url = fileMeta?.url || pastedLink || "";
    const resume_file_id =
      fileMeta?.fileId || driveFileIdFromUrl(pastedLink) || "";
    const resume_file_name = fileMeta?.fileName || (resume_url ? "Resume (Google Form)" : "");

    const answers: Record<string, string> = {};
    for (const f of fieldList) {
      if (f.field_type === "file") continue;
      const val = answerText(r, questionIdByTitle, [f.label, googleLabelForField(f)]);
      if (val) answers[f.field_key] = val;
    }

    out.push({
      external_response_id: id,
      full_name,
      email,
      phone: answerText(r, questionIdByTitle, labelForKey(fieldList, "phone", Q.phone)),
      city,
      location_text,
      experience_years: Number.isFinite(expNum) ? expNum : null,
      current_title: answerText(
        r,
        questionIdByTitle,
        labelForKey(fieldList, "current_title", Q.current_title),
      ),
      cover_note: answerText(
        r,
        questionIdByTitle,
        labelForKey(fieldList, "cover_note", Q.cover_note),
      ),
      resume_url,
      resume_file_id,
      resume_file_name,
      answers_json: Object.keys(answers).length
        ? JSON.stringify(answers)
        : null,
    });
  }
  return out;
}

/**
 * Pause / Hiring copy on the Google Form.
 *
 * Do NOT set isAcceptingResponses=false — Google then shows its own closed page
 * ("The form…", "Try contacting the owner…"). Instead keep the form viewable and
 * start title + description with "JOB CLOSED". HRM still blocks sync while paused.
 */
export async function setGoogleFormHiringState(
  job: JobOpening,
  accepting: boolean,
): Promise<{ ok: boolean; error?: string }> {
  const formId = String(job.google_form_id || "").trim();
  if (!formId) {
    return { ok: true };
  }
  try {
    const token = await getAccessToken();

    // Always keep published + accepting so candidates never see Google's default
    // closed page. Pause is communicated only via JOB CLOSED title/description.
    try {
      await googleFetch(
        `https://forms.googleapis.com/v1/forms/${formId}:setPublishSettings`,
        {
          method: "POST",
          token,
          body: JSON.stringify({
            publishSettings: {
              publishState: {
                isPublished: true,
                isAcceptingResponses: true,
              },
            },
            updateMask: "publishState",
          }),
        },
      );
    } catch {
      /* legacy forms may lack publishSettings */
    }

    const closedTitle = `JOB CLOSED — ${job.title}`;
    const closedDescription = [
      "JOB CLOSED",
      "",
      "This position is no longer accepting applications.",
      "Thank you for your interest in Interact Global.",
    ].join("\n");

    await googleFetch(
      `https://forms.googleapis.com/v1/forms/${formId}:batchUpdate`,
      {
        method: "POST",
        token,
        body: JSON.stringify({
          requests: [
            {
              updateFormInfo: {
                info: accepting
                  ? {
                      title: job.title,
                      description: jobFormDescription(job),
                    }
                  : {
                      title: closedTitle,
                      description: closedDescription,
                    },
                updateMask: "title,description",
              },
            },
          ],
        }),
      },
    );
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
