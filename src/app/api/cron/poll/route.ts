import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { isDemoMode, serverEnv } from "@/lib/env";
import { pollAll } from "@/lib/poller";
import { supabaseAdmin } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(req: NextRequest): boolean {
  const { cronSecret } = serverEnv();
  if (!cronSecret) return false;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${cronSecret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Vercel Cron calls this every 5 minutes with `Authorization: Bearer $CRON_SECRET`. */
export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (isDemoMode()) return NextResponse.json({ skipped: "demo mode: Supabase is not configured" });
  const started = Date.now();
  const results = await pollAll(supabaseAdmin());
  return NextResponse.json({ ms: Date.now() - started, results });
}
