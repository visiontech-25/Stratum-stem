import type { NextRequest } from "next/server";
import { policyPrepare, policyPost, policyMethodDenied } from "@/lib/policy-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Fixed customer-policy CSRF preparation; no read, acceptance or eligibility grant on GET. */
export function GET(request: NextRequest) {
  return policyPrepare(request);
}
/** Dedicated cofounder policy commands only; not customer identity/consent administration. */
export function POST(request: NextRequest) {
  return policyPost(request);
}
export const HEAD = policyMethodDenied;
export const OPTIONS = policyMethodDenied;
export const PUT = policyMethodDenied;
export const PATCH = policyMethodDenied;
export const DELETE = policyMethodDenied;
