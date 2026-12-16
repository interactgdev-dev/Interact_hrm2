/** WordPress / third-party iframe: keep ?embed=1 on all careers links. */

export function isCareersEmbed(
  searchParams: { get: (k: string) => string | null } | null | undefined,
): boolean {
  if (!searchParams) return false;
  return String(searchParams.get("embed") || "").trim() === "1";
}

export function careersPath(path: string, embed: boolean): string {
  const base = path.startsWith("/") ? path : `/${path}`;
  if (!embed) return base;
  return base.includes("?") ? `${base}&embed=1` : `${base}?embed=1`;
}

/**
 * Public LinkedIn / candidate share URL (Vercel careers open positions).
 * Override with NEXT_PUBLIC_CAREERS_SHARE_URL if needed.
 */
export function publicCareersShareUrl(): string {
  const raw = String(
    process.env.NEXT_PUBLIC_CAREERS_SHARE_URL ||
      process.env.VERCEL_CAREERS_PULL_URL ||
      "https://ig-careers-public.vercel.app/",
  ).trim();
  return raw.endsWith("/") ? raw : `${raw}/`;
}

/** Share link for one role — WP page + ?role=slug (iframe can deep-link). */
export function publicJobApplyShareUrl(slug: string): string {
  const hub = publicCareersShareUrl();
  const s = String(slug || "").trim();
  if (!s) return hub;
  const join = hub.includes("?") ? "&" : "?";
  return `${hub}${join}role=${encodeURIComponent(s)}`;
}

/** Paint iframe chrome white (avoids leftover cyan/gray under short content). */
export const CAREERS_EMBED_ROOT_CSS = `
html, body {
  background: #ffffff !important;
  margin: 0 !important;
  min-height: 100% !important;
}
`;
