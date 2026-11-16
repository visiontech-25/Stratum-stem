import type { NextRequest } from "next/server";
import { legalPrepare, legalPost, legalMethodDenied } from "@/lib/legal-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Fixed staff-publication CSRF preparation only; no staff document read on GET. */
export function GET(request: NextRequest) {
  return legalPrepare(request, "staff");
}
/** Native admitted-cofounder staff draft/approval/replacement; no acceptance or customer-publication authority. */
export function POST(request: NextRequest) {
  return legalPost(request, "staff");
}
export const HEAD = legalMethodDenied;
export const OPTIONS = legalMethodDenied;
export const PUT = legalMethodDenied;
export const PATCH = legalMethodDenied;
export const DELETE = legalMethodDenied;
