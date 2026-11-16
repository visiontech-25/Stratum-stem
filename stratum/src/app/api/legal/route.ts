import type { NextRequest } from "next/server";
import { legalPrepare, legalPost, legalMethodDenied } from "@/lib/legal-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Fixed legal CSRF preparation only; GET never reads or accepts documents. */
export function GET(request: NextRequest) {
  return legalPrepare(request);
}
/** Cofounder customer-legal operations only; not staff acceptance or customer policy activation. */
export function POST(request: NextRequest) {
  return legalPost(request);
}
export const HEAD = legalMethodDenied;
export const OPTIONS = legalMethodDenied;
export const PUT = legalMethodDenied;
export const PATCH = legalMethodDenied;
export const DELETE = legalMethodDenied;
