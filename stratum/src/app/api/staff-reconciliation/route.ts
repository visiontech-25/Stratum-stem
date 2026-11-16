import type { NextRequest } from "next/server";
import {
  staffReconciliationPrepare,
  staffReconciliationPost,
  staffReconciliationMethodDenied,
} from "@/lib/staff-reconciliation-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** CSRF preparation only, never silent cleanup/admission. */
export function GET(request: NextRequest) {
  return staffReconciliationPrepare(request);
}
/** Explicit own current native session read/denial and supported local Auth sign-out. */
export function POST(request: NextRequest) {
  return staffReconciliationPost(request);
}
export const HEAD = staffReconciliationMethodDenied;
export const OPTIONS = staffReconciliationMethodDenied;
export const PUT = staffReconciliationMethodDenied;
export const PATCH = staffReconciliationMethodDenied;
export const DELETE = staffReconciliationMethodDenied;
