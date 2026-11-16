import type { NextRequest } from "next/server";
import { auditPrepare, auditPost, auditMethodDenied } from "@/lib/audit-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Fixed audit CSRF preparation; private reads require POST. */
export function GET(request: NextRequest) {
  return auditPrepare(request);
}
/** Explicit finite redacted audit page read. */
export function POST(request: NextRequest) {
  return auditPost(request);
}
export const HEAD = auditMethodDenied;
export const OPTIONS = auditMethodDenied;
export const PUT = auditMethodDenied;
export const PATCH = auditMethodDenied;
export const DELETE = auditMethodDenied;
