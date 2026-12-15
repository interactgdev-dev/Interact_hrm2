import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * When HRM is reached via the public Cloudflare Tunnel host
 * (e.g. careers.interactglobals.com), only careers + apply API are exposed.
 * Office LAN host (hrm.ig.com / 10.98) is unchanged — full app.
 *
 * Env: CAREERS_PUBLIC_HOSTS=careers.interactglobals.com
 * (comma-separated if more than one)
 */
function careersPublicHosts(): string[] {
  const raw =
    process.env.CAREERS_PUBLIC_HOSTS || "careers.interactglobals.com";
  return raw
    .split(/[\s,]+/)
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

function hostName(req: NextRequest): string {
  const raw = (req.headers.get("host") || "").split(",")[0].trim();
  return raw.split(":")[0].toLowerCase();
}

function isAllowedOnPublicCareersHost(pathname: string): boolean {
  if (pathname === "/" || pathname === "") return true; // redirected
  if (pathname.startsWith("/careers")) return true;
  if (pathname.startsWith("/api/recruitment")) return true;
  if (pathname.startsWith("/_next")) return true;
  if (pathname === "/favicon.ico") return true;
  if (pathname === "/interact-globe-logo.png") return true;
  return false;
}

export function middleware(req: NextRequest) {
  const host = hostName(req);
  if (!careersPublicHosts().includes(host)) {
    return NextResponse.next();
  }

  const { pathname } = req.nextUrl;

  if (pathname === "/" || pathname === "") {
    const url = req.nextUrl.clone();
    url.pathname = "/careers";
    if (!url.searchParams.has("embed")) url.searchParams.set("embed", "1");
    return NextResponse.redirect(url);
  }

  if (!isAllowedOnPublicCareersHost(pathname)) {
    return new NextResponse("Not found", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    /*
     * Run on all paths except static image optimizer internals we do not need
     * to special-case; /_next/static is still checked and allowed above.
     */
    "/((?!monitoring).*)",
  ],
};
