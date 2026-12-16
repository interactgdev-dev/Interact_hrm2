import { NextRequest, NextResponse } from "next/server";
import { registerWordpressCareersCron } from "@/lib/register-wordpress-careers-cron";
import { syncWordpressCareersApplications } from "@/lib/wordpress-careers-sync";

registerWordpressCareersCron();

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Manual / cron trigger: pull CF7 applications from WordPress. */
export async function GET(req: NextRequest) {
  const secret = String(process.env.CRON_SECRET || "").trim();
  if (secret) {
    const got =
      req.headers.get("x-cron-secret") ||
      req.nextUrl.searchParams.get("secret") ||
      "";
    if (got !== secret) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
  }

  const result = await syncWordpressCareersApplications();
  return NextResponse.json({ success: !result.error, ...result });
}

export async function POST(req: NextRequest) {
  return GET(req);
}
