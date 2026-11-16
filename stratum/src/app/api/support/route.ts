import type { NextRequest } from "next/server";
import { supportPrepare, supportPost, supportMethodDenied } from "@/lib/support-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Prepares CSRF only; no report read on GET. */
export function GET(request: NextRequest) {
  return supportPrepare(request);
}
/** Exact explicit permission-filtered reads and fresh-own-TOTP handling commands. */
export function POST(request: NextRequest) {
  return supportPost(request);
}
export const HEAD = supportMethodDenied;
export const OPTIONS = supportMethodDenied;
export const PUT = supportMethodDenied;
export const PATCH = supportMethodDenied;
export const DELETE = supportMethodDenied;
