import type { NextRequest } from "next/server";
import {
  staffEnrollmentPrepare,
  staffEnrollmentPost,
  staffEnrollmentMethodDenied,
} from "@/lib/staff-enrollment-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Signed CSRF preparation only; no factor/identity/setup read occurs on GET. */
export function GET(request: NextRequest) {
  return staffEnrollmentPrepare(request);
}
/** Initial own TOTP enrollment with durable reservation and exact native settlement, never factor reset. */
export function POST(request: NextRequest) {
  return staffEnrollmentPost(request);
}
export const HEAD = staffEnrollmentMethodDenied;
export const OPTIONS = staffEnrollmentMethodDenied;
export const PUT = staffEnrollmentMethodDenied;
export const PATCH = staffEnrollmentMethodDenied;
export const DELETE = staffEnrollmentMethodDenied;
