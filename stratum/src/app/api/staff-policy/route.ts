import type { NextRequest } from "next/server";
import {
  staffPolicyPrepare,
  staffPolicyPost,
  staffPolicyMethodDenied,
} from "@/lib/staff-policy-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** CSRF preparation only; no document read or acceptance on GET. */
export function GET(request: NextRequest) {
  return staffPolicyPrepare(request);
}
/** Exact own-identity staff policy requests; private admission remains separate. */
export function POST(request: NextRequest) {
  return staffPolicyPost(request);
}
export const HEAD = staffPolicyMethodDenied;
export const OPTIONS = staffPolicyMethodDenied;
export const PUT = staffPolicyMethodDenied;
export const PATCH = staffPolicyMethodDenied;
export const DELETE = staffPolicyMethodDenied;
