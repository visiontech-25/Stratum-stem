import type { NextRequest } from "next/server";
import {
  customerEligibilityPrepare,
  customerEligibilityPost,
  customerEligibilityMethodDenied,
} from "@/lib/customer-eligibility-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Signed CSRF preparation only; GET never reads customer identities or eligibility. */
export function GET(request: NextRequest) {
  return customerEligibilityPrepare(request);
}
/** Fixed independent cofounder target read, own factors and exact fresh-TOTP review/revocation. */
export function POST(request: NextRequest) {
  return customerEligibilityPost(request);
}
export const HEAD = customerEligibilityMethodDenied;
export const OPTIONS = customerEligibilityMethodDenied;
export const PUT = customerEligibilityMethodDenied;
export const PATCH = customerEligibilityMethodDenied;
export const DELETE = customerEligibilityMethodDenied;
