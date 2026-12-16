import { NextRequest, NextResponse } from "next/server";
import { registerVercelCareersCron } from "@/lib/register-vercel-careers-cron";
import { syncVercelCareersApplications } from "@/lib/vercel-careers-sync";

registerVercelCareersCron();

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const secret = String(process.env.CRON_SECRET || "").trim();
  if (secret) {
    const got =
      req.headers.get("x-cron-secret") ||
      req.nextUrl.searchParams.get("secret") ||
      "";
    if (got !== secret) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 },
      );
    }
  }
  const result = await syncVercelCareersApplications();
  return NextResponse.json({ success: !result.error, ...result });
}

export async function POST(req: NextRequest) {
  return GET(req);
}
