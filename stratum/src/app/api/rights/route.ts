import type { NextRequest } from "next/server";
import { rightsPrepare, rightsPost, rightsMethodDenied } from "@/lib/rights-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Fixed CSRF-only preparation; opening a route never reads customer rights records. */
export function GET(request: NextRequest) {
  return rightsPrepare(request);
}
/** Explicit cofounder reads/factors and fresh-own-TOTP triage/correction/data-page/retention/bounded-support-redaction; no status-only completion or provider delivery. */
export function POST(request: NextRequest) {
  return rightsPost(request);
}
export const HEAD = rightsMethodDenied;
export const OPTIONS = rightsMethodDenied;
export const PUT = rightsMethodDenied;
export const PATCH = rightsMethodDenied;
export const DELETE = rightsMethodDenied;
